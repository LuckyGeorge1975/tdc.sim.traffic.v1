import {EARLY_SHARE} from './merging.js';
// Follow only an unambiguous continuation of the same motorway. Ramps stay open.
function continuation(graph, id, reverse) {
  const road = graph.cells[id];
  const candidates = (reverse ? graph.predecessors[id] : graph.links[id])
    .filter(next => graph.cells[next].kind === 'motorway' && graph.cells[next].road === road.road);
  return candidates.length === 1 ? candidates[0] : null;
}

export function restrictionPlan(graph, restriction) {
  if (!restriction) return {cells: [], pressureCells: [], workLength: 0, earlyLength: 0};
  const r = restriction, first = graph.cells[r.cell], entries = new Map(), seen = new Set();
  const selectedOpen = r.open ?? Math.max(0, first.lanes-r.closed);
  let workLength = 0, earlyLength = 0, id = r.cell;
  const length = r.lengthMeters ?? first.length;
  while (id != null && !seen.has(id) && workLength < length) {
    seen.add(id);
    const road = graph.cells[id], open = Math.min(selectedOpen, road.maxLanes ?? road.lanes);
    const approach = Math.min(road.maxLanes ?? road.lanes, Math.max(road.lanes, r.approach ?? selectedOpen));
    entries.set(id, {id, open, approach, early: false, entry: id === r.cell});
    workLength += road.length; id = continuation(graph, id, false);
  }
  let front = r.cell;
  if (r.strategy === 'early' && selectedOpen > 0) {
    id = continuation(graph, r.cell, true);
    while (id != null && !seen.has(id) && earlyLength < (r.earlyZoneMeters ?? 0)) {
      seen.add(id); const road = graph.cells[id];
      entries.set(id, {id, open: road.lanes, approach: road.lanes, early: true, entry: false});
      earlyLength += road.length; front = id; id = continuation(graph, id, true);
    }
  }
  const previous = continuation(graph, front, true);
  return {cells: [...entries.values()], pressureCells: [...new Set([r.cell, front, ...(previous == null ? [] : [previous])])],
    workLength, earlyLength, workTruncated: workLength < length,
    earlyTruncated: r.strategy === 'early' && selectedOpen > 0 && earlyLength < (r.earlyZoneMeters ?? 0)};
}

export const mergeLossDelay = restriction => restriction.strategy === 'early' ? EARLY_SHARE*(restriction.mergeDelay ?? 1)
  : restriction.strategy === 'late' ? restriction.mergeDelay ?? 1 : 0;

// Independent serial service stages: bottleneck flow is the minimum stage flow.
// This remains an aggregate scenario assumption, not a lane-level calibration.
export function mergeDischarge({nominal, approach, open, occupancy, critical, heavyShare, side = 'left', delay = 1, pressure}) {
  if (!open || open >= approach || !delay) return nominal;
  pressure ??= critical > 0 ? Math.max(0, Math.min(1, (occupancy/critical-1)/.5)) : 0;
  if (!pressure) return nominal;
  const pce = 1+heavyShare, perLane = nominal/open;
  let events = 0, best = nominal;
  for (let k = 0; k < approach-open; k++) {
    const lane = side === 'left' ? k : approach-1-k;
    const trucks = Math.max(0, Math.min(1, heavyShare*approach-(approach-1-lane)));
    events += (1+trucks)/approach;
    best = Math.min(best, (approach-1-k)*pce/(pce/perLane+pressure*delay*events));
  }
  return best;
}
