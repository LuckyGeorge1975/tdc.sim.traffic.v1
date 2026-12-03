// Conservative network cell-transmission model (triangular fundamental diagram).
// Units: metres, seconds, passenger-car equivalents (PCE); heavy vehicles use 2 PCE.
import {restrictionPlan, mergeDischarge} from './restriction.js';
export {mergeDischarge} from './restriction.js';
const EPS = 1e-10;
const normalizedRoad = road => road.replace(/\s/g, '');

// Reduced service-time scenario, not an empirically calibrated capacity multiplier.
// A merging vehicle can cross several staggered drops; trucks occupy two PCE.

function speedOf(segment) {
  const text = String(segment.maxspeed ?? '');
  const value = /^\d+(?:\.\d+)?(?:\s*mph)?$/.test(text) ? parseFloat(text)*(text.includes('mph') ? 1.609344 : 1) : null;
  return Math.min(130, Math.max(10, value || (segment.kind === 'motorway_link' ? 60 : 130)))/3.6;
}

export function buildFlowGraph(segments, {cellLength = 500, jamDensity = .15, waveSpeed = 15/3.6} = {}) {
  if (!(cellLength > 0) || !(jamDensity > 0) || !(waveSpeed > 0)) throw Error('Ungültige Netzparameter.');
  const incoming = new Map(), outgoing = new Map(), ids = new Set();
  segments.forEach((s, i) => {
    if (ids.has(s.id) || !Number.isFinite(s.length) || s.length <= 0 || s.fromNode == null || s.toNode == null) {
      throw Error('Ungültiges Straßensegment.');
    }
    ids.add(s.id);
    for (const [map, node] of [[incoming, s.toNode], [outgoing, s.fromNode]]) {
      if (!map.has(node)) map.set(node, []);
      map.get(node).push(i);
    }
  });
  // An immediate reversal of the preceding segment is not a motorway turning movement.
  const next = segments.map(s => (outgoing.get(s.toNode) || []).filter(j => segments[j].toNode !== s.fromNode));
  const prev = segments.map(s => (incoming.get(s.fromNode) || []).filter(j => segments[j].fromNode !== s.toNode));
  const seen = new Uint8Array(segments.length), chains = [];
  function trace(first) {
    const members = [];
    let i = first;
    while (!seen[i]) {
      seen[i] = 1;
      members.push(i);
      if (next[i].length !== 1 || prev[next[i][0]].length !== 1) break;
      i = next[i][0];
    }
    chains.push(members);
  }
  segments.forEach((s, i) => { if (prev[i].length !== 1 || next[prev[i][0]].length !== 1) trace(i); });
  segments.forEach((s, i) => { if (!seen[i]) trace(i); });

  const cells = [], pairs = [], locations = {}, firstCell = new Int32Array(segments.length), lastCell = new Int32Array(segments.length);
  for (const members of chains) {
    const total = members.reduce((sum, i) => sum + segments[i].length, 0);
    const count = Math.max(1, Math.ceil(total/cellLength)), length = total/count, base = cells.length;
    for (let c = 0; c < count; c++) cells.push({id: cells.length, length, lanes: Infinity, maxLanes: Infinity, storage: 0,
      travelTime: 0, assumedLanes: false, road: '', kind: 'motorway_link', members: []});
    let offset = 0;
    for (const index of members) {
      const segment = segments[index], start = offset, end = offset+segment.length;
      const assumedLanes = !Number.isInteger(segment.lanes) || segment.lanes < 1;
      const lanes = assumedLanes ? (segment.kind === 'motorway_link' ? 1 : 2) : segment.lanes;
      const from = Math.min(count-1, Math.floor((start+EPS)/length));
      const to = Math.min(count-1, Math.floor((end-EPS)/length));
      const parts = [];
      for (let c = from; c <= to; c++) {
        const overlap = Math.min(end, (c+1)*length)-Math.max(start, c*length), cell = cells[base+c];
        if (overlap <= 0) continue;
        cell.lanes = Math.min(cell.lanes, lanes);
        cell.maxLanes = Math.min(cell.maxLanes, Number.isInteger(segment.maxLanes) ? Math.max(lanes, segment.maxLanes) : lanes);
        // Use the narrowest cross section throughout a cell: no artificial extra storage at a bottleneck.
        cell.travelTime += overlap/speedOf(segment);
        cell.assumedLanes ||= assumedLanes;
        cell.members.push(segment.id);
        if (segment.kind === 'motorway') cell.kind = 'motorway';
        if (!cell.road && segment.road) cell.road = normalizedRoad(segment.road);
        parts.push({cell: base+c, weight: overlap/segment.length});
      }
      locations[segment.id] = parts;
      firstCell[index] = base+from;
      lastCell[index] = base+to;
      offset = end;
    }
    for (let c = 0; c < count; c++) {
      const cell = cells[base+c];
      cell.speed = cell.length/cell.travelTime;
      cell.waveSpeed = waveSpeed;
      cell.storage = cell.length*cell.lanes*jamDensity;
      cell.optionalLanes = cell.maxLanes-cell.lanes;
      cell.maxStorage = cell.storage*cell.maxLanes/cell.lanes;
      cell.capacity = cell.lanes*Math.min(2000/3600, jamDensity*cell.speed*waveSpeed/(cell.speed+waveSpeed));
      if (c) pairs.push([base+c-1, base+c]);
    }
  }
  const links = cells.map(() => []), predecessors = cells.map(() => []);
  const connect = (a, b) => { if (!links[a].includes(b)) { links[a].push(b); predecessors[b].push(a); } };
  for (const [a, b] of pairs) connect(a, b);
  const endNodes = new Map();
  for (const members of chains) {
    const tail = members.at(-1), cell = lastCell[tail], node = segments[tail].toNode;
    for (const other of next[tail]) connect(cell, firstCell[other]);
    if (!endNodes.has(node)) endNodes.set(node, []);
    endNodes.get(node).push(cell);
  }
  const junctions = [];
  for (const inputs of endNodes.values()) {
    const active = inputs.filter(i => links[i].length);
    if (active.length === 1 && links[active[0]].length === 1 && predecessors[links[active[0]][0]].length === 1) {
      pairs.push([active[0], links[active[0]][0]]);
      continue;
    }
    if (!active.length) continue;
    const outputs = [...new Set(active.flatMap(i => links[i]))], rows = [];
    for (const input of active) {
      const targets = links[input];
      const main = targets.filter(j => cells[j].kind === 'motorway'), ramp = targets.filter(j => cells[j].kind !== 'motorway');
      const weights = targets.map(j => {
        const group = cells[j].kind === 'motorway' ? main : ramp;
        const fraction = main.length && ramp.length ? (cells[j].kind === 'motorway' ? .9 : .1) : 1;
        return fraction*cells[j].capacity/group.reduce((sum, k) => sum+cells[k].capacity, 0);
      });
      rows.push({input, priority: cells[input].capacity,
        turns: targets.map((target, k) => ({target, beta: weights[k]}))});
    }
    junctions.push({outputs, rows});
  }
  const sources = cells.filter(c => !predecessors[c.id].length).map(c => c.id);
  const sinks = cells.filter(c => !links[c.id].length).map(c => c.id);
  const step = cells.length ? Math.min(5, ...cells.map(c => .95*Math.min(c.length/c.speed, c.length/c.waveSpeed))) : 1;
  return {cells, pairs, junctions, sources, sinks, links, predecessors, locations, step,
    parameters: {cellLength, jamDensity, waveSpeed, defaultMainlineLanes: 2, defaultRampLanes: 1, heavyPCE: 2}};
}

// Weighted progressive filling. Each incoming stream keeps its fixed turning proportions
// (FIFO), and a saturated receiving road blocks just the incoming streams that need it.
export function allocateJunction(rows, sending, receiving, callback) {
  const remaining = rows.map(row => sending[row.input]), amounts = rows.map(() => 0);
  const supply = new Map();
  for (const row of rows) for (const turn of row.turns) if (!supply.has(turn.target)) supply.set(turn.target, receiving[turn.target]);
  let active = rows.map((row, i) => i).filter(i => remaining[i] > EPS);
  while (active.length) {
    const pressure = new Map();
    let step = Infinity;
    for (const i of active) {
      const row = rows[i];
      step = Math.min(step, remaining[i]/row.priority);
      for (const turn of row.turns) pressure.set(turn.target, (pressure.get(turn.target) || 0)+row.priority*turn.beta);
    }
    for (const [target, weight] of pressure) if (weight > 0) step = Math.min(step, Math.max(0, supply.get(target))/weight);
    if (!Number.isFinite(step)) break;
    for (const i of active) {
      const amount = Math.min(remaining[i], Math.max(0, step)*rows[i].priority);
      amounts[i] += amount;
      remaining[i] -= amount;
      for (const turn of rows[i].turns) supply.set(turn.target, supply.get(turn.target)-amount*turn.beta);
    }
    const next = active.filter(i => remaining[i] > EPS && rows[i].turns.every(t => t.beta === 0 || supply.get(t.target) > EPS));
    if (next.length === active.length) break;
    active = next;
  }
  rows.forEach((row, i) => { for (const turn of row.turns) if (amounts[i] > 0) callback(row.input, turn.target, amounts[i]*turn.beta); });
}

class Heap {
  constructor() { this.items = []; }
  push(item) {
    let i = this.items.length;
    this.items.push(item);
    while (i) {
      const p = (i-1)>>1;
      if (this.items[p][0] <= item[0]) break;
      this.items[i] = this.items[p]; i = p;
    }
    this.items[i] = item;
  }
  pop() {
    const first = this.items[0], last = this.items.pop();
    if (this.items.length) {
      let i = 0;
      while (i*2+1 < this.items.length) {
        let child = i*2+1;
        if (child+1 < this.items.length && this.items[child+1][0] < this.items[child][0]) child++;
        if (this.items[child][0] >= last[0]) break;
        this.items[i] = this.items[child]; i = child;
      }
      this.items[i] = last;
    }
    return first;
  }
}

export function bindBoundaryDemand(graph, detectors, day, maxDistance = 30000, {calibrate = false} = {}) {
  const distance = new Float64Array(graph.cells.length).fill(Infinity), labels = new Int32Array(graph.cells.length).fill(-1);
  const heap = new Heap();
  detectors.forEach((detector, i) => {
    if (!detector.profiles?.[day]?.some(h => h.vehicles !== null)) return;
    const cell = graph.locations[detector.segmentId]?.[0]?.cell;
    if (cell === undefined || distance[cell] === 0) return;
    distance[cell] = 0; labels[cell] = i; heap.push([0, cell]);
  });
  while (heap.items.length) {
    const [cost, cell] = heap.pop();
    if (cost !== distance[cell]) continue;
    for (const previous of graph.predecessors[cell]) {
      const candidate = cost+graph.cells[previous].length;
      if (candidate < distance[previous] && candidate <= maxDistance) {
        distance[previous] = candidate; labels[previous] = labels[cell]; heap.push([candidate, previous]);
      }
    }
  }
  const weights = new Map();
  for (const cell of graph.sources) if (labels[cell] >= 0) {
    const id = detectors[labels[cell]].id;
    weights.set(id, (weights.get(id) || 0)+graph.cells[cell].capacity);
  }
  const sources = graph.sources.map(cell => {
    const detector = detectors[labels[cell]];
    return {cell, detectorId: detector?.id ?? null,
      share: detector ? graph.cells[cell].capacity/weights.get(detector.id) : 0,
      distance: Number.isFinite(distance[cell]) ? distance[cell] : null,
      hours: Array.from({length: 24}, (_, h) => detector?.profiles?.[day]?.[h] ?? null)};
  });
  const supported = new Uint8Array(graph.cells.length), stack = sources.filter(s => s.detectorId).map(s => s.cell);
  while (stack.length) {
    const cell = stack.pop();
    if (supported[cell]) continue;
    supported[cell] = 1;
    for (const next of graph.links[cell]) if (!supported[next]) stack.push(next);
  }
  const result = {sources, supported, day, maxDistance, measuredSources: sources.filter(s => s.detectorId).length};
  if (calibrate && sources.some(s => s.detectorId)) fitBoundaryDemand(graph, detectors, result);
  return result;
}

// Approximate boundary-flow estimation, not an OD/routing calibration. Unit source
// groups are routed through the uncongested network to predict ALL internal meters.
// Nonnegative least squares then fits the hourly source strengths jointly. This
// prevents a downstream meter being interpreted as an additional full-volume source.
export function fitBoundaryDemand(graph, detectors, demand) {
  const groups = [...new Set(demand.sources.map(s => s.detectorId).filter(Boolean))];
  const groupIndex = new Map(groups.map((id, i) => [id, i]));
  const meters = detectors.filter(d => d.profiles?.[demand.day]?.some(h => h.vehicles !== null)
    && graph.locations[d.segmentId]?.length);
  const meterCells = meters.map(d => graph.locations[d.segmentId].reduce((a, b) => a.weight >= b.weight ? a : b).cell);
  const routes = graph.links.map(targets => targets.map(target => ({target, beta: 1})));
  for (const junction of graph.junctions) for (const row of junction.rows) routes[row.input] = row.turns;
  const matrix = Array.from({length: groups.length}, () => new Float64Array(meters.length));
  let truncatedGroups = 0;
  for (let g = 0; g < groups.length; g++) {
    const pending = new Float64Array(graph.cells.length), visits = new Float64Array(graph.cells.length);
    const enqueued = new Uint8Array(graph.cells.length), queue = [];
    for (const source of demand.sources) if (source.detectorId === groups[g]) {
      pending[source.cell] += source.share;
      if (!enqueued[source.cell]) { enqueued[source.cell] = 1; queue.push(source.cell); }
    }
    let head = 0;
    const limit = Math.max(10000, graph.cells.length*500);
    while (head < queue.length && head < limit) {
      const cell = queue[head++], amount = pending[cell];
      pending[cell] = 0; enqueued[cell] = 0; visits[cell] += amount;
      for (const turn of routes[cell]) {
        pending[turn.target] += amount*turn.beta;
        if (pending[turn.target] > 1e-9 && !enqueued[turn.target]) {
          enqueued[turn.target] = 1; queue.push(turn.target);
        }
      }
    }
    if (head < queue.length) truncatedGroups++;
    for (let m = 0; m < meters.length; m++) matrix[g][m] = visits[meterCells[m]];
  }
  const originals = demand.sources.map(s => s.hours), profiles = new Map(detectors.map(d => [d.id, d.profiles?.[demand.day]]));
  const fitted = groups.map(() => new Float64Array(24)), hourlyError = [];
  for (let hour = 0; hour < 24; hour++) {
    const target = Float64Array.from(meters, d => d.profiles[demand.day][hour].vehicles ?? 0);
    const weights = Float64Array.from(meters, (d, m) => d.profiles[demand.day][hour].vehicles === null ? 0 : 1/Math.max(500, target[m])**2);
    const residual = Float64Array.from(target, y => -y), x = new Float64Array(groups.length);
    const prior = groups.map(id => profiles.get(id)?.[hour]?.vehicles ?? null);
    const diagonal = matrix.map((column, g) => column.reduce((sum, a, m) => sum+weights[m]*a*a, 0)+1e-4/Math.max(500, prior[g] ?? 0)**2);
    for (let iteration = 0; iteration < 200; iteration++) {
      let change = 0;
      for (let g = 0; g < groups.length; g++) {
        if (prior[g] === null) continue;
        const ridge = 1e-4/Math.max(500, prior[g])**2, column = matrix[g];
        let gradient = ridge*(x[g]-prior[g]);
        for (let m = 0; m < meters.length; m++) gradient += weights[m]*column[m]*residual[m];
        const next = Math.max(0, x[g]-gradient/diagonal[g]), delta = next-x[g];
        x[g] = next; change = Math.max(change, Math.abs(delta));
        for (let m = 0; m < meters.length; m++) residual[m] += column[m]*delta;
      }
      if (change < .01) break;
    }
    for (let g = 0; g < groups.length; g++) fitted[g][hour] = x[g];
    let absolute = 0, volume = 0;
    for (let m = 0; m < meters.length; m++) if (weights[m]) { absolute += Math.abs(residual[m]); volume += target[m]; }
    hourlyError.push(volume ? absolute/volume : null);
  }
  demand.sources.forEach((source, i) => {
    const group = groupIndex.get(source.detectorId);
    if (group === undefined) return;
    source.hours = originals[i].map((obs, h) => obs?.vehicles == null ? obs :
      {...obs, observedVehicles: obs.vehicles, vehicles: fitted[group][h], estimatedBoundary: true});
  });
  demand.calibration = {method: 'regularized nonnegative boundary fit to uncongested routing counts',
    sourceGroups: groups.length, meters: meters.length, hourlyRelativeError: hourlyError, truncatedGroups};
}

export class NetworkSimulation {
  constructor(graph, demand, {restriction = null, initial = null} = {}) {
    if (restriction && (!Number.isInteger(restriction.cell) || !graph.cells[restriction.cell]
      || (restriction.open !== undefined
        ? !Number.isInteger(restriction.open) || restriction.open < 0 || restriction.open > (graph.cells[restriction.cell].maxLanes ?? graph.cells[restriction.cell].lanes)
        : !Number.isFinite(restriction.closed) || restriction.closed < 0)
      || (restriction.strategy !== undefined && !['early', 'late', 'zipper'].includes(restriction.strategy))
      || (restriction.side !== undefined && !['left', 'right'].includes(restriction.side))
      || (restriction.mergeDelay !== undefined && (!Number.isFinite(restriction.mergeDelay) || restriction.mergeDelay < 0 || restriction.mergeDelay > 3))
      || (restriction.capacityDrop !== undefined && (!Number.isFinite(restriction.capacityDrop) || restriction.capacityDrop < 0 || restriction.capacityDrop > .3))
      || ['lengthMeters', 'earlyZoneMeters'].some(key => restriction[key] !== undefined && (!Number.isFinite(restriction[key]) || restriction[key] < 0 || restriction[key] > 50000))
      || (restriction.lengthMeters === 0)
      || (restriction.speedKmh !== undefined && restriction.speedKmh !== 0 && (!Number.isFinite(restriction.speedKmh) || restriction.speedKmh < 10 || restriction.speedKmh > 130))
      || (restriction.capacityPerLane !== undefined && restriction.capacityPerLane !== 0 && (!Number.isFinite(restriction.capacityPerLane) || restriction.capacityPerLane < 500 || restriction.capacityPerLane > 2500))
      || (restriction.approach !== undefined && (!Number.isInteger(restriction.approach)
        || restriction.approach < graph.cells[restriction.cell].lanes
        || restriction.approach > (graph.cells[restriction.cell].maxLanes ?? graph.cells[restriction.cell].lanes)
        || restriction.open > restriction.approach))
      || !Number.isFinite(restriction.start) || !Number.isFinite(restriction.end)
      || restriction.start < 0 || restriction.end <= restriction.start)) throw Error('Ungültige Engstelle.');
    this.graph = graph; this.demand = demand; this.restriction = restriction;
    const count = graph.cells.length;
    this.plan = restrictionPlan(graph, restriction);
    this.affected = new Uint8Array(count); this.configurations = new Map();
    this.restrictedCapacities = Float64Array.from(graph.cells, c => c.capacity);
    this.restrictedSpeeds = Float64Array.from(graph.cells, c => c.speed);
    for (const config of this.plan.cells) {
      const road = graph.cells[config.id], speed = config.early ? road.speed : Math.min(road.speed, restriction.speedKmh ? restriction.speedKmh/3.6 : road.speed);
      const perLane = restriction.speedKmh || restriction.capacityPerLane
        ? Math.min((restriction.capacityPerLane || 2000)/3600, road.storage/road.length/road.lanes*speed*road.waveSpeed/(speed+road.waveSpeed))
        : road.capacity/road.lanes;
      this.affected[config.id] = 1; this.configurations.set(config.id, config);
      this.restrictedCapacities[config.id] = perLane*config.open;
      this.restrictedSpeeds[config.id] = speed;
    }
    this.n = new Float64Array(count); this.heavy = new Float64Array(count);
    this.sending = new Float64Array(count); this.receiving = new Float64Array(count);
    this.delta = new Float64Array(count); this.heavyDelta = new Float64Array(count);
    this.queue = new Float64Array(demand.sources.length); this.heavyQueue = new Float64Array(demand.sources.length);
    this.minuteOut = new Float64Array(count); this.lastOut = new Float64Array(count);
    this.minuteIn = new Float64Array(count); this.lastIn = new Float64Array(count);
    this.vOverLength = Float64Array.from(graph.cells, c => c.speed/c.length);
    this.wOverLength = Float64Array.from(graph.cells, c => c.waveSpeed/c.length);
    this.storage = Float64Array.from(graph.cells, c => c.storage);
    this.capacities = Float64Array.from(graph.cells, c => c.capacity);
    this.pairs = Int32Array.from(graph.pairs.flat());
    this.diverges = []; this.merges = []; this.general = [];
    for (const junction of graph.junctions) {
      if (junction.rows.length === 1) this.diverges.push(junction.rows[0]);
      else if (junction.outputs.length === 1 && junction.rows.length === 2) this.merges.push(junction);
      else {
        const rows = junction.rows.length, cols = junction.outputs.length;
        this.general.push({...junction, beta: Float64Array.from(junction.rows.flatMap(row => junction.outputs.map(j => row.turns.find(t => t.target === j)?.beta ?? 0))),
          remaining: new Float64Array(rows), amounts: new Float64Array(rows), active: new Uint8Array(rows),
          supply: new Float64Array(cols)});
      }
    }
    this.sourceVehicles = new Float64Array(demand.sources.length*24);
    this.sourceHeavy = new Float64Array(demand.sources.length*24);
    demand.sources.forEach((source, i) => source.hours.forEach((obs, h) => {
      const rate = (obs?.vehicles ?? 0)*source.share/3600;
      this.sourceVehicles[h*demand.sources.length+i] = rate;
      this.sourceHeavy[h*demand.sources.length+i] = rate*(obs?.heavyShare ?? .15);
    }));
    this.minuteSeconds = 0; this.time = 0; this.generated = 0; this.exited = 0; this.initialVehicles = 0;
    this.generatedPCE = 0; this.exitedPCE = 0; this.initialPCE = 0;
    this.systemVehicleSeconds = 0;
    if (initial) initial.forEach((value, i) => {
      if (!Number.isFinite(value) || value < 0 || value > graph.cells[i].storage) throw Error('Ungültiger Anfangsbestand.');
      this.n[i] = value; this.initialPCE += value; this.initialVehicles += value;
    });
    this.transfer = (from, to, pce) => {
      const heavy = this.n[from] > EPS ? pce*this.heavy[from]/this.n[from] : 0;
      this.delta[from] -= pce; this.delta[to] += pce;
      this.heavyDelta[from] -= heavy; this.heavyDelta[to] += heavy;
      this.minuteOut[from] += pce-heavy;
      this.minuteIn[to] += pce-heavy;
    };
  }

  capacity(cell, time = this.time) {
    const nominal = this.nominalCapacity(cell, time), restriction = this.restriction;
    if (!this.isRestricted(cell, time)) return nominal;
    const pressure = this.restrictionPressure(time), reduced = nominal*(1-(restriction.capacityDrop ?? 0)*pressure);
    if (restriction.strategy !== 'late' || restriction.cell !== cell) return reduced;
    const road = this.graph.cells[cell], vehicles = this.n[cell]-this.heavy[cell];
    return mergeDischarge({nominal: reduced, approach: this.approachLanes(cell, time), open: this.openLanes(cell, time),
      occupancy: this.n[cell], critical: nominal/road.speed*road.length,
      heavyShare: vehicles > EPS ? this.heavy[cell]/vehicles : 0,
      side: restriction.side ?? 'left', delay: restriction.mergeDelay ?? 1, pressure});
  }

  isRestricted(cell, time = this.time) { return this.affected[cell] && time >= this.restriction.start && time < this.restriction.end; }

  restrictionPressure(time = this.time) {
    if (!this.restriction || time < this.restriction.start || time >= this.restriction.end) return 0;
    let pressure = 0;
    for (const id of this.plan.pressureCells) {
      const road = this.graph.cells[id], nominal = this.nominalCapacity(id, time);
      const critical = nominal/(this.isRestricted(id,time) ? this.restrictedSpeeds[id] : road.speed)*road.length;
      if (critical > EPS) pressure = Math.max(pressure, Math.min(1, Math.max(0, (this.n[id]/critical-1)/.5)));
    }
    return pressure;
  }

  nominalCapacity(cell, time = this.time) {
    const road = this.graph.cells[cell], restriction = this.restriction;
    return this.isRestricted(cell, time) ? this.restrictedCapacities[cell] : road.capacity;
  }

  openLanes(cell, time = this.time) {
    const road = this.graph.cells[cell], restriction = this.restriction;
    return this.isRestricted(cell, time) ? this.configurations.get(cell).open : road.lanes;
  }

  approachLanes(cell, time = this.time) {
    const road = this.graph.cells[cell], restriction = this.restriction;
    return this.isRestricted(cell, time) ? this.configurations.get(cell).approach : road.lanes;
  }

  availableStorage(cell, time = this.time) {
    const road = this.graph.cells[cell], open = this.openLanes(cell, time);
    const approach = this.approachLanes(cell, time);
    const config = this.isRestricted(cell,time) ? this.configurations.get(cell) : null;
    const early = config && (config.early || !config.entry || this.restriction.strategy === 'early');
    const factor = (early && open > 0 && open < approach ? open : approach)/road.lanes;
    return road.storage*factor;
  }

  step(seconds = this.graph.step) {
    const graph = this.graph, endHour = (Math.floor(this.time/3600)+1)*3600;
    let dt = Math.min(seconds, graph.step, endHour-this.time, 60-this.minuteSeconds);
    const restriction = this.restriction;
    if (restriction) for (const event of [restriction.start, restriction.end]) if (event > this.time+EPS) dt = Math.min(dt, event-this.time);
    if (!(dt > EPS)) throw Error('Ungültiger Simulationszeitschritt.');
    this.delta.fill(0); this.heavyDelta.fill(0);
    const systemBefore = this.initialVehicles+this.generated-this.exited;
    const closedCell = restriction && this.time >= restriction.start && this.time < restriction.end ? restriction.cell : -1;
    const pressure = closedCell >= 0 ? this.restrictionPressure() : 0;
    const dropFactor = 1-(restriction?.capacityDrop ?? 0)*pressure;
    for (let i = 0; i < graph.cells.length; i++) {
      const changed = closedCell >= 0 && this.affected[i];
      const cap = changed ? (i === closedCell ? this.capacity(i) : this.restrictedCapacities[i]*dropFactor) : this.capacities[i];
      const limit = cap*dt;
      this.sending[i] = Math.min(this.n[i]*(changed ? this.restrictedSpeeds[i]/graph.cells[i].length : this.vOverLength[i])*dt, limit);
      const storage = changed ? this.availableStorage(i) : this.storage[i];
      // With late/zipper merging, the approach remains full-width up to the partial narrowing.
      // A full closure still blocks entry; early merging narrows the approach itself.
      const open = i === closedCell ? this.openLanes(i) : 0;
      const approach = i === closedCell ? this.approachLanes(i) : graph.cells[i].lanes;
      const fullApproach = i === closedCell && open > 0 && open < approach && restriction.strategy !== 'early';
      const inputLimit = fullApproach ? this.capacities[i]*approach/graph.cells[i].lanes*dt : limit;
      this.receiving[i] = Math.min(Math.max(0, storage-this.n[i])*this.wOverLength[i]*dt, inputLimit);
    }
    for (let p = 0; p < this.pairs.length; p += 2) {
      const from = this.pairs[p], to = this.pairs[p+1];
      this.transfer(from, to, Math.min(this.sending[from], this.receiving[to]));
    }
    for (const row of this.diverges) {
      let amount = this.sending[row.input];
      for (const turn of row.turns) if (turn.beta) amount = Math.min(amount, this.receiving[turn.target]/turn.beta);
      for (const turn of row.turns) this.transfer(row.input, turn.target, amount*turn.beta);
    }
    for (const junction of this.merges) {
      const [a, b] = junction.rows, total = Math.min(this.receiving[junction.outputs[0]], this.sending[a.input]+this.sending[b.input]);
      const first = Math.min(this.sending[a.input], Math.max(total*a.priority/(a.priority+b.priority), total-this.sending[b.input]));
      this.transfer(a.input, junction.outputs[0], first);
      this.transfer(b.input, junction.outputs[0], total-first);
    }
    for (const junction of this.general) this.generalJunction(junction);
    for (const cell of graph.sinks) {
      const pce = this.sending[cell], heavy = this.n[cell] > EPS ? pce*this.heavy[cell]/this.n[cell] : 0;
      this.delta[cell] -= pce; this.heavyDelta[cell] -= heavy;
      this.exited += pce-heavy; this.exitedPCE += pce;
      this.minuteOut[cell] += pce-heavy;
    }
    const hour = Math.min(23, Math.floor(this.time/3600));
    for (let i = 0; i < this.demand.sources.length; i++) {
      const source = this.demand.sources[i], index = hour*this.demand.sources.length+i;
      const vehicles = this.sourceVehicles[index]*dt, heavy = this.sourceHeavy[index]*dt, pce = vehicles+heavy;
      this.queue[i] += pce; this.heavyQueue[i] += heavy;
      this.generated += vehicles; this.generatedPCE += pce;
      const enter = Math.min(this.queue[i], this.receiving[source.cell]);
      const enterHeavy = this.queue[i] > EPS ? enter*this.heavyQueue[i]/this.queue[i] : 0;
      this.queue[i] -= enter; this.heavyQueue[i] -= enterHeavy;
      this.delta[source.cell] += enter; this.heavyDelta[source.cell] += enterHeavy;
      this.minuteIn[source.cell] += enter-enterHeavy;
    }
    for (let i = 0; i < graph.cells.length; i++) {
      this.n[i] += this.delta[i]; this.heavy[i] += this.heavyDelta[i];
      // Only remove floating-point roundoff, never clip a physically invalid state.
      if (Math.abs(this.n[i]) < EPS) this.n[i] = 0;
      if (Math.abs(this.heavy[i]) < EPS) this.heavy[i] = 0;
    }
    this.systemVehicleSeconds += (systemBefore+this.initialVehicles+this.generated-this.exited)/2*dt;
    this.time += dt; this.minuteSeconds += dt;
    if (60-this.minuteSeconds < EPS) {
      this.time = Math.round(this.time/60)*60;
      this.lastOut.set(this.minuteOut);
      this.lastIn.set(this.minuteIn); this.minuteIn.fill(0);
      this.minuteOut.fill(0); this.minuteSeconds = 0;
    }
    return dt;
  }

  generalJunction(junction) {
    const {rows, outputs, beta, remaining, amounts, active, supply} = junction;
    const nr = rows.length, nc = outputs.length;
    let activeCount = 0;
    amounts.fill(0);
    for (let r = 0; r < nr; r++) {
      remaining[r] = this.sending[rows[r].input];
      active[r] = remaining[r] > EPS ? 1 : 0; activeCount += active[r];
    }
    for (let c = 0; c < nc; c++) supply[c] = this.receiving[outputs[c]];
    while (activeCount) {
      let step = Infinity;
      for (let r = 0; r < nr; r++) if (active[r]) step = Math.min(step, remaining[r]/rows[r].priority);
      for (let c = 0; c < nc; c++) {
        let pressure = 0;
        for (let r = 0; r < nr; r++) if (active[r]) pressure += rows[r].priority*beta[r*nc+c];
        if (pressure > 0) step = Math.min(step, Math.max(0, supply[c])/pressure);
      }
      if (!Number.isFinite(step)) break;
      for (let r = 0; r < nr; r++) if (active[r]) {
        const amount = Math.min(remaining[r], Math.max(0, step)*rows[r].priority);
        amounts[r] += amount; remaining[r] -= amount;
        for (let c = 0; c < nc; c++) supply[c] -= amount*beta[r*nc+c];
      }
      let nextCount = 0;
      for (let r = 0; r < nr; r++) if (active[r]) {
        if (remaining[r] <= EPS) active[r] = 0;
        for (let c = 0; c < nc; c++) if (beta[r*nc+c] > 0 && supply[c] <= EPS) active[r] = 0;
        nextCount += active[r];
      }
      if (nextCount === activeCount) break;
      activeCount = nextCount;
    }
    for (let r = 0; r < nr; r++) if (amounts[r]) for (let c = 0; c < nc; c++) {
      if (beta[r*nc+c]) this.transfer(rows[r].input, outputs[c], amounts[r]*beta[r*nc+c]);
    }
  }

  advanceTo(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) throw Error('Ungültige Simulationszeit.');
    if (seconds < this.time-EPS) throw Error('Für Rückwärtswechsel einen früheren Checkpoint verwenden.');
    while (seconds-this.time > EPS) this.step(seconds-this.time);
    return this.snapshot();
  }

  checkpoint() {
    const arrays = ['n', 'heavy', 'queue', 'heavyQueue', 'minuteOut', 'lastOut', 'minuteIn', 'lastIn'];
    const checkpoint = Object.fromEntries(arrays.map(key => [key, this[key].slice()]));
    for (const key of ['time', 'minuteSeconds', 'generated', 'exited', 'initialVehicles', 'generatedPCE', 'exitedPCE', 'initialPCE', 'systemVehicleSeconds']) checkpoint[key] = this[key];
    return checkpoint;
  }

  restore(checkpoint) {
    for (const [key, value] of Object.entries(checkpoint)) {
      if (ArrayBuffer.isView(value)) this[key].set(value); else this[key] = value;
    }
  }

  snapshot() {
    const density = new Float64Array(this.n.length), load = new Float64Array(this.n.length);
    const queue = new Float64Array(this.n.length), flow = new Float64Array(this.n.length);
    const inflow = new Float64Array(this.n.length);
    let vehicles = 0, waiting = 0, jamLength = 0, outside = 0;
    for (let i = 0; i < this.n.length; i++) {
      const road = this.graph.cells[i], ratio = this.n[i] > EPS ? (this.n[i]-this.heavy[i])/this.n[i] : 1;
      density[i] = this.n[i]/this.availableStorage(i);
      // Keep the density threshold common to all strategies; do not inflate the
      // reported queue merely by lowering the late-merge discharge rate.
      const critical = this.nominalCapacity(i)/(this.isRestricted(i) ? this.restrictedSpeeds[i] : road.speed)*road.length;
      load[i] = critical > EPS ? this.n[i]/critical : this.n[i] > EPS ? Infinity : 0;
      queue[i] = Math.max(0, this.n[i]-critical)*ratio;
      flow[i] = this.minuteSeconds > EPS ? this.minuteOut[i]/this.minuteSeconds*3600 : this.lastOut[i]*60;
      inflow[i] = this.minuteSeconds > EPS ? this.minuteIn[i]/this.minuteSeconds*3600 : this.lastIn[i]*60;
      vehicles += this.n[i]-this.heavy[i]; waiting += queue[i];
      if (queue[i] > .1) jamLength += road.length;
    }
    this.queue.forEach((value, i) => outside += Math.max(0, value-this.heavyQueue[i]));
    const pceOnRoad = this.n.reduce((a, b) => a+b, 0), pceOutside = this.queue.reduce((a, b) => a+b, 0);
    return {time: this.time, density, load, queue, flow, inflow, supported: this.demand.supported,
      contents: this.n.slice(), heavy: this.heavy.slice(),
      totals: {vehicles, waiting, outside, jamLength, systemVehicleHours: this.systemVehicleSeconds/3600, generated: this.generated, exited: this.exited,
        balanceError: this.initialVehicles+this.generated-this.exited-vehicles-outside,
        pceBalanceError: this.initialPCE+this.generatedPCE-this.exitedPCE-pceOnRoad-pceOutside},
      sourceCoverage: {total: this.demand.sources.length, assigned: this.demand.measuredSources,
        missing: this.demand.sources.filter(s => s.hours[Math.min(23, Math.floor(this.time/3600))]?.vehicles == null).length},
      calibration: this.demand.calibration ?? null};
  }
}
