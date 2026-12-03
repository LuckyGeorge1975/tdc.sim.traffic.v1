import test from 'node:test';import assert from 'node:assert/strict';import {simulate,edges,profile} from '../../src/simulation/model.js';
test('valid flow and queues',()=>{for(const h of [0,6,8,12,17,23.99])for(const e of simulate(h)){assert.ok(e.flow>=0&&e.flow<=e.cap);assert.ok(e.queue>=0);assert.ok(Number.isFinite(e.arrivals));}});
test('deterministic',()=>assert.deepEqual(simulate(8),simulate(8)));
test('closure reduces capacity and increases queue',()=>{const id=edges[0].id,a=simulate(8).find(e=>e.id===id),b=simulate(8,{[id]:edges[0].lanes}).find(e=>e.id===id);assert.equal(b.flow,0);assert.ok(b.queue>a.queue);});
test('rush hour exceeds night',()=>assert.ok(profile(8)>profile(2)));
