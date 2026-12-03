import test from 'node:test';
import assert from 'node:assert/strict';
import {MIN_MAP_ZOOM, MAX_MAP_ZOOM, nearestOnLine, hitTestMotorway, cellAtFraction, sliceLine, sectionGeometry, focusCamera} from '../../src/map/map-interaction.js';

test('road picking chooses the nearest carriageway and ignores ramps and empty map space', () => {
  const roads = [
    {id: 'north', kind: 'motorway', worldGeometry: [[0, 0], [100, 0]]},
    {id: 'south', kind: 'motorway', worldGeometry: [[100, 10], [0, 10]]},
    {id: 'ramp', kind: 'motorway_link', worldGeometry: [[0, 5], [100, 5]]},
  ];
  assert.equal(hitTestMotorway(roads, [60, 6], 7).segmentId, 'south');
  assert.equal(hitTestMotorway(roads, [60, 1], 7).segmentId, 'north');
  assert.equal(hitTestMotorway(roads, [60, 40], 7), null);
});

test('picking fractions follow the complete polyline length, including bends', () => {
  const hit = nearestOnLine([90, 75], [[0, 0], [100, 0], [100, 100]]);
  assert.equal(hit.distance, 10);
  assert.equal(hit.fraction, .875);
  assert.deepEqual(hit.point, [100, 75]);
  assert.equal(nearestOnLine([0, 0], [[0, 0], [0, 0]]), null);
});

test('a click selects the actual model section within a geometry spanning several sections', () => {
  const parts = [{cell: 7, weight: .3}, {cell: 8, weight: .4}, {cell: 9, weight: .3}];
  assert.equal(cellAtFraction(parts, .1), 7);
  assert.equal(cellAtFraction(parts, .5), 8);
  assert.equal(cellAtFraction(parts, .9), 9);
  assert.equal(cellAtFraction(parts, 1), 9);
  assert.equal(cellAtFraction([], .5), null);
  assert.equal(cellAtFraction(parts, NaN), null);
});

test('highlight clipping keeps only the selected fraction and preserves bends', () => {
  assert.deepEqual(sliceLine([[0, 0], [100, 0], [100, 100]], .25, .75), [[50, 0], [100, 0], [100, 50]]);
  assert.deepEqual(sliceLine([[0, 0], [100, 0]], .8, .2), []);
  const sections = sectionGeometry([{id: 'long', geometry: [[8, 50], [8.02, 50]]}], {
    long: [{cell: 1, weight: .5}, {cell: 2, weight: .5}],
  });
  const left = sections.get(1), right = sections.get(2);
  assert.deepEqual(left.lines[0].at(-1), right.lines[0][0]);
  assert.equal(left.bounds[2], right.bounds[0]);
  assert.ok(left.bounds[0] < left.bounds[2] && right.bounds[0] < right.bounds[2]);
});

test('focus framing reserves space for the right options panel', () => {
  const bounds = [-50000, -40000, 50000, 40000], width = 1000, height = 700, baseScale = .01;
  const camera = focusCamera(bounds, {width, height, baseScale, rightInset: 320});
  const project = ([x, y]) => [(x-camera.center[0])*baseScale*camera.zoom+width/2,
    (camera.center[1]-y)*baseScale*camera.zoom+height/2];
  for (const point of [[bounds[0], bounds[1]], [bounds[2], bounds[3]]]) {
    const [x, y] = project(point);
    assert.ok(x >= 59 && x <= 621, `section is obscured by panel: ${x}`);
    assert.ok(y >= 59 && y <= height-59);
  }
});

test('automatic focus obeys the same maximum and minimum zoom as manual controls', () => {
  const viewport = {width: 1000, height: 700, baseScale: .005};
  assert.equal(focusCamera([0, 0, 5, 5], viewport).zoom, MAX_MAP_ZOOM);
  assert.equal(focusCamera([-1e9, -1e9, 1e9, 1e9], viewport).zoom, MIN_MAP_ZOOM);
});

test('mobile focus centers the target when the options overlay is closed', () => {
  const bounds = [1000, 2000, 1100, 2500];
  const camera = focusCamera(bounds, {width: 375, height: 460, baseScale: .003, rightInset: 0});
  assert.deepEqual(camera.center, [1050, 2250]);
  assert.ok(camera.zoom <= MAX_MAP_ZOOM);
});
