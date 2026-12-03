import test from 'node:test';import assert from 'node:assert/strict';import {matchStations} from '../../src/simulation/network.js';
const e={id:'1:0:1',road:'A 5',kind:'motorway',geometry:[[8.63,50.18],[8.60,50.13]],lanes:3};
test('station direction and distance',()=>{const [s]=matchStations([{road:'A5',lon:8.615,lat:50.155,bearing:201}], [e]);assert.equal(s.segmentId,e.id);});
