import test from 'node:test';
import assert from 'node:assert/strict';
import {matchStations} from '../../src/simulation/network.js';
import {DAY_TYPES, validateBastData, assignBastProfiles, observationAt, observationState, bastSegmentState} from '../../src/data/bast.js';

const hour = (vehicles = 1000, heavyShare = .1) => ({vehicles, samples: vehicles === null ? 0 : 20,
  heavyShare, heavyMethod: 'sv', heavySamples: 20});
const direction = (n = 1) => ({direction: n, bearing: n === 1 ? 90 : 270, lanes: 2,
  profiles: Object.fromEntries(DAY_TYPES.map(day => [day, Array.from({length: 24}, () => hour())]))});
const station = () => ({id: '12345678', name: 'Test', road: 'A5', lat: 50, lon: 8.005,
  directions: [direction(1), direction(2)]});
const segment = (id, fromNode, toNode, start, end, extra = {}) => ({id, fromNode, toNode,
  geometry: [[start, 50], [end, 50]], road: 'A 5', kind: 'motorway', length: 700, lanes: 2, ...extra});
const data = () => ({schemaVersion: 1, year: 2025, stations: [station()], quality: {regionalRows: 100}});

test('validated profiles preserve measured zero and reject invalid volumes', () => {
  const valid = data();
  valid.stations[0].directions[0].profiles.weekday[0] = hour(0);
  assert.equal(validateBastData(valid), valid);
  valid.stations[0].directions[0].profiles.weekday[0].vehicles = -1;
  assert.throws(() => validateBastData(valid), /Stundenwert/);
});

test('missing hour arrays and duplicate station IDs are rejected', () => {
  const missing = data();
  missing.stations[0].directions[0].profiles.weekday.pop();
  assert.throws(() => validateBastData(missing), /24 Werte/);
  const duplicate = data();
  duplicate.stations.push(station());
  assert.throws(() => validateBastData(duplicate), /Zählstelle/);
});

test('malformed station metadata and missing provenance counts fail validation', () => {
  const invalid = data();
  invalid.stations[0].road = null;
  assert.throws(() => validateBastData(invalid), /Zählstelle/);
  const missing = data();
  delete missing.quality;
  assert.throws(() => validateBastData(missing), /Datenformat/);
  assert.throws(() => validateBastData(null), /Datenformat/);
});

test('missing station bearing is not matched to an arbitrary carriageway', () => {
  const s = station();
  const [unmatched] = matchStations([{...s, bearing: null}], [segment('a', 1, 2, 8, 8.01)]);
  assert.equal(unmatched.segmentId, null);
});

test('opposite directions map to distinct carriageways and retain their observations', () => {
  const a = assignBastProfiles([segment('east', 1, 2, 8, 8.01), segment('west', 3, 4, 8.01, 8)], [station()]);
  assert.equal(a.directions[0].segmentId, 'east');
  assert.equal(a.directions[1].segmentId, 'west');
  assert.equal(a.segments[0].bastId, '12345678-R1');
  assert.equal(a.segments[1].bastId, '12345678-R2');
});

test('profiles propagate along the same carriageway but stop at a ramp junction', () => {
  const network = [segment('seed', 1, 2, 8, 8.01), segment('next', 2, 3, 8.01, 8.02),
    segment('after-ramp', 3, 4, 8.02, 8.03),
    segment('ramp', 3, 5, 8.02, 8.025, {kind: 'motorway_link'})];
  const a = assignBastProfiles(network, [station()]);
  assert.ok(a.segments[0].bastId);
  assert.ok(a.segments[1].bastId);
  assert.equal(a.segments[2].bastId, null);
  assert.equal(a.segments[3].bastId, null);
});

test('upstream merges, distance limit, and road changes stop profile propagation', () => {
  const network = [segment('upstream', 0, 1, 7.99, 8), segment('seed', 1, 2, 8, 8.01),
    segment('long', 2, 3, 8.01, 8.02, {length: 20000}),
    segment('merge', 10, 1, 7.995, 8, {kind: 'motorway_link'})];
  const a = assignBastProfiles(network, [station()]);
  assert.equal(a.segments[0].bastId, null);
  assert.equal(a.segments[2].bastId, null);
  const b = assignBastProfiles([network[1], {...network[2], road: 'A3', length: 100}], [station()]);
  assert.equal(b.segments[1].bastId, null);
});

test('hourly observations remain constant within their source interval', () => {
  const d = direction();
  d.profiles.weekday[1] = hour(2000);
  assert.equal(observationAt(d, 'weekday', .999).vehicles, 1000);
  assert.equal(observationAt(d, 'weekday', 1).vehicles, 2000);
  assert.equal(observationAt(d, 'weekday', 1.99).vehicles, 2000);
  assert.equal(observationAt(d, 'weekday', 24), null);
});

test('measured input and heavy share drive capacity, discharge and conserved queue', () => {
  const d = direction();
  d.profiles.weekday[0] = hour(5000, 0);
  const state = observationState(d, 'weekday', .5);
  assert.equal(state.demand, 5000);
  assert.equal(state.capacity, 4000);
  assert.equal(state.flow, 4000);
  assert.equal(state.queue, 500);
  assert.equal(state.demand*.5, state.flow*.5+state.queue);
  const closure = observationState(d, 'weekday', .5, 2, 2);
  assert.equal(closure.flow, 0);
  assert.equal(closure.queue, 2500);
});

test('a prior missing hour makes queue and discharge unknown without inventing data', () => {
  const d = direction();
  d.profiles.weekday[0] = hour(null);
  assert.equal(observationState(d, 'weekday', .5), null);
  const later = observationState(d, 'weekday', 1.5);
  assert.equal(later.demand, 1000);
  assert.equal(later.queue, null);
  assert.equal(later.flow, null);
});

test('missing heavy share is an explicit assumption; unknown lanes stay unmodelled', () => {
  const d = direction();
  d.profiles.weekday[0] = hour(1000, null);
  const state = observationState(d, 'weekday', .5);
  assert.equal(state.assumedHeavyShare, true);
  assert.equal(state.observation.heavyShare, null);
  assert.equal(state.capacity, 4000/1.15);
  assert.equal(observationState(d, 'weekday', .5, null), null);
});

test('day selection changes segment simulation and missing coverage stays unmodelled', () => {
  const d = direction();
  d.profiles.sunday[0] = hour(200);
  const directions = new Map([['sensor', d]]);
  const s = {...segment('one', 1, 2, 8, 8.01), bastId: 'sensor'};
  assert.equal(bastSegmentState(s, directions, 'sunday', .5).demand, 200);
  assert.equal(bastSegmentState(s, directions, 'weekday', .5).demand, 1000);
  assert.equal(bastSegmentState({...s, bastId: null}, directions, 'weekday', .5), null);
});
