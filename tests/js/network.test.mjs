import test from 'node:test';import assert from 'node:assert/strict';import {attachProfiles,matchStations,segmentState,states} from '../../src/simulation/network.js';
const e={id:'1:0:1',road:'A 5',kind:'motorway',geometry:[[8.63,50.18],[8.60,50.13]],lanes:3};
test('directional corridor assignment',()=>{const [a,b]=attachProfiles([e,{...e,geometry:[...e.geometry].reverse()}]);assert.ok(a.profileId);assert.ok(b.profileId);assert.notEqual(a.profileId,b.profileId);});
test('station direction and distance',()=>{const [s]=matchStations([{road:'A5',lon:8.615,lat:50.155,bearing:201}], [e]);assert.equal(s.segmentId,e.id);});
test('closure lowers capacity',()=>{const [s]=attachProfiles([e]);const p=states(8);assert.ok(segmentState(s,p,1).capacity<segmentState(s,p).capacity);assert.equal(segmentState({...s,lanes:null},p),null);});
