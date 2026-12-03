import test from 'node:test';
import assert from 'node:assert/strict';
import {timeSeconds} from '../../src/simulation/scenario-time.js';

test('a whole-day restriction includes midnight through 23:59 and ends exactly at the next midnight',()=>{
  const start=timeSeconds('00:00'),end=timeSeconds('24:00',true);
  assert.equal(start,0);assert.equal(end,86400);
  for(const time of [0,7*3600,19*3600+52*60,86399])assert.ok(time>=start&&time<end);
  assert.equal(86400<end,false);
  for(const value of ['24:01','25:00','12:60','','2:00'])assert.throws(()=>timeSeconds(value,true));
  assert.throws(()=>timeSeconds('24:00'));
});
