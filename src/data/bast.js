import {matchStations} from '../simulation/network.js';

export const DAY_TYPES = ['weekday', 'saturday', 'sunday'];
const sameRoad = (segment, road) => segment.road.split(';').some(ref => ref.replace(/\s/g, '') === road);

export function validateBastData(data) {
  if (!data || data.schemaVersion !== 1 || !Number.isInteger(data.year)
    || !Array.isArray(data.stations) || !data.stations.length
    || !Number.isSafeInteger(data.quality?.regionalRows) || data.quality.regionalRows < 0) {
    throw Error('Unbekanntes BASt-Datenformat.');
  }
  const ids = new Set();
  for (const station of data.stations) {
    if (typeof station.id !== 'string' || !/^\d{8}$/.test(station.id) || ids.has(station.id)
      || typeof station.road !== 'string' || !/^A\d+$/.test(station.road) || typeof station.name !== 'string'
      || ![station.lat, station.lon].every(Number.isFinite)
      || !Array.isArray(station.directions) || station.directions.length !== 2) throw Error('Ungültige BASt-Zählstelle.');
    ids.add(station.id);
    if (new Set(station.directions.map(d => d.direction)).size !== 2) throw Error('Doppelte BASt-Richtung.');
    for (const direction of station.directions) {
      if (![1, 2].includes(direction.direction)
        || (direction.bearing !== null && !Number.isFinite(direction.bearing))) throw Error('Ungültige BASt-Richtung.');
      for (const day of DAY_TYPES) {
        const hours = direction.profiles?.[day];
        if (!Array.isArray(hours) || hours.length !== 24) throw Error('BASt-Stundenprofil muss 24 Werte haben.');
        for (const hour of hours) {
          if (!Number.isInteger(hour.samples) || hour.samples < 0
            || (hour.vehicles === null ? hour.samples !== 0 : (!Number.isFinite(hour.vehicles) || hour.vehicles < 0 || !hour.samples))
            || !Number.isInteger(hour.heavySamples) || hour.heavySamples < 0 || hour.heavySamples > hour.samples
            || ![null, 'sv', 'lkw'].includes(hour.heavyMethod)
            || (hour.heavyShare !== null && (!Number.isFinite(hour.heavyShare) || hour.heavyShare < 0 || hour.heavyShare > 1))) {
            throw Error('Ungültiger BASt-Stundenwert.');
          }
        }
      }
    }
  }
  return data;
}

export function flattenDirections(stations) {
  return stations.flatMap(station => station.directions.map(direction => ({
    ...direction, id: `${station.id}-R${direction.direction}`, stationId: station.id,
    name: station.name, road: station.road, lon: station.lon, lat: station.lat,
  })));
}

// Extend a station's boundary-flow assumption only on its own continuous carriageway.
// Stop at every ramp, merge, split or road change, and at most 5 km from the sensor.
export function assignBastProfiles(segments, stations, maxDistance = 5000) {
  const directions = matchStations(flattenDirections(stations), segments);
  const byId = new Map(segments.map(segment => [segment.id, segment]));
  const incoming = new Map(), outgoing = new Map(), assignments = new Map();
  for (const segment of segments) {
    for (const [map, node] of [[incoming, segment.toNode], [outgoing, segment.fromNode]]) {
      if (!map.has(node)) map.set(node, []);
      map.get(node).push(segment);
    }
  }
  const assign = (segment, station, distanceM) => {
    const previous = assignments.get(segment.id);
    if (!previous || distanceM < previous.distanceM) assignments.set(segment.id, {id: station.id, distanceM});
  };
  for (const station of directions) {
    const seed = byId.get(station.segmentId);
    if (!seed) continue;
    assign(seed, station, 0);
    for (const forward of [true, false]) {
      let segment = seed, distanceM = seed.length / 2;
      const visited = new Set([seed.id]);
      while (distanceM <= maxDistance) {
        const node = forward ? segment.toNode : segment.fromNode;
        const ins = incoming.get(node) || [], outs = outgoing.get(node) || [];
        if (ins.length !== 1 || outs.length !== 1) break;
        const next = forward ? outs[0] : ins[0];
        if (visited.has(next.id) || next.kind !== 'motorway' || !sameRoad(next, station.road)) break;
        const midpointDistance = distanceM + next.length / 2;
        if (!Number.isFinite(midpointDistance) || midpointDistance > maxDistance) break;
        assign(next, station, midpointDistance);
        visited.add(next.id);
        distanceM += next.length;
        segment = next;
      }
    }
  }
  return {directions, segments: segments.map(segment => ({...segment,
    bastId: assignments.get(segment.id)?.id ?? null,
    bastDistanceM: assignments.get(segment.id)?.distanceM ?? null,
  }))};
}

export function observationAt(direction, day, hour) {
  // Hourly count means are piecewise constant, preserving the original hourly volumes.
  return direction.profiles?.[day]?.[Math.floor(hour)] ?? null;
}

export function observationState(direction, day, hour, lanes = direction.lanes, closed = 0) {
  const observation = observationAt(direction, day, hour);
  if (!observation || observation.vehicles === null || !Number.isFinite(lanes) || lanes < 1) return null;
  // Missing heavy composition is an explicit capacity assumption, never a fake observation.
  const capFor = obs => Math.max(0, lanes - closed) * 2000 / (1 + (obs.heavyShare ?? .15));
  const capacity = capFor(observation);
  let queue = 0;
  for (let h = 0; h <= Math.floor(hour); h++) {
    const elapsed = Math.min(1, hour - h);
    if (elapsed <= 0) break;
    const previous = observationAt(direction, day, h);
    if (!previous || previous.vehicles === null) { queue = null; break; }
    queue = Math.max(0, queue + (previous.vehicles - capFor(previous)) * elapsed);
  }
  return {
    observation, demand: observation.vehicles, capacity, queue,
    flow: queue === null ? null : queue > 0 ? capacity : Math.min(capacity, observation.vehicles),
    load: capacity ? observation.vehicles / capacity : observation.vehicles > 0 ? Infinity : 0,
    assumedHeavyShare: observation.heavyShare === null,
    source: 'BASt',
  };
}

export function bastSegmentState(segment, directions, day, hour, closed = 0) {
  const direction = directions.get(segment.bastId);
  return direction ? observationState(direction, day, hour, segment.lanes, closed) : null;
}
