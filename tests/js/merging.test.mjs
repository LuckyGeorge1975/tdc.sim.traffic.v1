import test from 'node:test';
import assert from 'node:assert/strict';
import {laneComposition, chooseMergeOrigin} from '../../src/simulation/merging.js';
import {trafficLayout, roadwayOffset, mergeStages} from '../../src/simulation/traffic-layout.js';
import {MergeView} from '../../src/visualization/merge-view.js';
import {laneLabel} from '../../src/simulation/traffic-layout.js';
import {laneSpeedKmh} from '../../src/visualization/lane-speed.js';

test('all strategies preserve continuing traffic and bounded braking under light mixed demand on either side',()=>{
  for(const side of ['left','right'])for(const strategy of ['late','zipper','early']){
    const view=Object.create(MergeView.prototype);
    view.data={...trafficLayout({regular:3,open:2,side}),strategy,heavyShare:.25,length:500,vehicles:10,waiting:0,
      inflow:1200,flow:1200,freeSpeed:36.1,speed:36.1,mergeDelay:1};view.reset();
    for(let i=0;i<4800;i++){
      const old=new Map(view.queues.flat().concat(view.moving).map(car=>[car.id,car.v]));view.step(.05);
      for(const car of view.queues.flat().concat(view.moving))if(old.has(car.id))assert.ok((old.get(car.id)-car.v)/.05<=4.001,'unbounded braking');
      for(let lane=0;lane<view.approach;lane++){
        const cars=[...view.queues[lane],...view.moving.filter(car=>car.from===lane||car.target===lane)].sort((a,b)=>a.x-b.x);
        for(let j=1;j<cars.length;j++)assert.ok(cars[j].x-cars[j-1].x>=(cars[j].length+cars[j-1].length)/2-.001,'overlap');
      }
    }
    assert.ok(view.queues.flat().length<25,'a low-volume merge must not grow an artificial large queue');
    assert.ok(view.arrivals.every(value=>value<=2));
  }
});

test('flowing initial stock is distributed, high arrival rates work and rate updates preserve the scene',()=>{
  const view=Object.create(MergeView.prototype);view.canvas={style:{}};view.draw=()=>{};
  const data={...trafficLayout({regular:4,open:4}),id:1,time:60,strategy:'zipper',heavyShare:0,length:500,
    vehicles:4,waiting:0,inflow:8000,flow:8000,freeSpeed:36,speed:36};
  view.setData(data);
  for(const [lane,queue] of view.queues.entries()) assert.ok(queue.every(car=>Math.abs(car.v-Math.min(36,laneSpeedKmh(lane,data)/3.6))<1e-10));
  const original=view.queues[0][0];view.clock=7;view.setData({...data,time:120,flow:7900});
  assert.equal(view.clock,7);assert.equal(view.queues[0][0],original);
  for(let i=0;i<2400;i++)view.step(.05);
  assert.ok(view.nextVehicleId>=250,'insertion must support about 2000 vehicles per lane and hour');
  assert.equal(laneLabel(2,{regular:3,maximum:4}),'Spur 1');
  assert.equal(laneLabel(3,{regular:3,maximum:4}),'Seitenstreifen');
});

test('dense three-to-one queues keep merging at every stage without collisions or emergency jumps',()=>{
  for(const side of ['left','right'])for(const strategy of ['late','zipper','early']){
    const view=Object.create(MergeView.prototype);
    view.data={...trafficLayout({regular:3,open:1,side}),strategy,heavyShare:.36,length:500,
      vehicles:131,waiting:124,inflow:1784,flow:1784,freeSpeed:130/3.6,speed:1.75,mergeDelay:1};view.reset();
    const crossed=view.stages.map(()=>new Set()),first=[];
    for(let tick=0;tick<6000;tick++){
      const old=new Map(view.queues.flat().concat(view.moving).map(car=>[car.id,car.v]));view.step(.05);
      for(const car of view.queues.flat().concat(view.moving))if(old.has(car.id))assert.ok((old.get(car.id)-car.v)/.05<=4.001);
      for(const car of view.moving)if(car.x>car.gate+.1){
        if(!crossed[car.passed].size)first[car.passed]=view.clock;crossed[car.passed].add(car.id);
      }
      for(let lane=0;lane<view.approach;lane++){
        const cars=view.queues[lane].concat(view.moving.filter(car=>car.from===lane||car.target===lane)).sort((a,b)=>a.x-b.x);
        for(let i=1;i<cars.length;i++)assert.ok(cars[i].x-cars[i-1].x>=(cars[i].length+cars[i-1].length)/2-.001);
      }
    }
    assert.ok(first.length===2&&first.every(time=>time<90),`${side}/${strategy}: every drop must start serving`);
    assert.ok(crossed.every(cars=>cars.size>=3),`${side}/${strategy}: merging must continue beyond the initial gap`);
    assert.ok(view.activity().completed>=4);
  }
});

test('zero discharge does not fabricate merging events in a stopped queue',()=>{
  const view=Object.create(MergeView.prototype);
  view.data={...trafficLayout({regular:3,open:1}),strategy:'late',heavyShare:.36,length:500,
    vehicles:60,waiting:60,inflow:1000,flow:0,freeSpeed:130/3.6,speed:0,mergeDelay:1};view.reset();
  for(let tick=0;tick<1200;tick++)view.step(.05);
  assert.equal(view.moving.length,0);assert.equal(view.activity().completed,0);
});

test('slow rendering preserves elapsed animation time and reduced motion requires explicit Start',()=>{
  const originalRequest=globalThis.requestAnimationFrame,originalCancel=globalThis.cancelAnimationFrame,callbacks=[];
  globalThis.requestAnimationFrame=callback=>{callbacks.push(callback);return callbacks.length;};globalThis.cancelAnimationFrame=()=>{};
  try{
    const view=Object.create(MergeView.prototype);view.draw=()=>{};view.running=false;view.reducedMotion=true;view.playbackRate=4;
    view.data={...trafficLayout({regular:3,open:2}),strategy:'zipper',heavyShare:.25,length:500,
      vehicles:10,waiting:0,inflow:1200,flow:1200,freeSpeed:36.1,speed:36.1};view.reset();
    view.start();callbacks.shift()(0);assert.equal(view.clock,0);assert.equal(callbacks.length,0);
    view.start(true);callbacks.shift()(0);callbacks.shift()(250);
    assert.ok(Math.abs(view.clock-1)<1e-8,'4x speed must advance one second for a 250 ms rendering frame');
    assert.equal(view.reducedMotion,false);view.stop();
  }finally{
    if(originalRequest===undefined)delete globalThis.requestAnimationFrame;else globalThis.requestAnimationFrame=originalRequest;
    if(originalCancel===undefined)delete globalThis.cancelAnimationFrame;else globalThis.cancelAnimationFrame=originalCancel;
  }
});

test('a scene opened during calculation initializes from the finished scenario instead of hiding added stock offscreen',()=>{
  const view=Object.create(MergeView.prototype);view.canvas={style:{}};view.draw=()=>{};
  const data={...trafficLayout({regular:3,open:1}),id:1,time:3600,strategy:'late',heavyShare:.36,length:500,
    vehicles:7,waiting:0,inflow:1784,flow:1784,freeSpeed:130/3.6,speed:1.75,pending:true};
  view.setData(data);view.clock=10;
  view.setData({...data,pending:false,vehicles:131,waiting:124});
  assert.equal(view.clock,0);assert.equal(view.queues.flat().length,131);
  assert.ok(view.queues[1][0].x>view.stages[0].end);
  view.clock=12;const original=view.queues[0][0];
  view.setData({...data,pending:false,time:3660,vehicles:132,waiting:124});
  assert.equal(view.clock,12);assert.equal(view.queues[0][0],original);
  view.setData({...data,pending:true,time:7200,vehicles:132,waiting:124});
  view.setData({...data,pending:false,time:7200,vehicles:7,waiting:0});
  assert.equal(view.clock,0);assert.equal(view.queues.flat().length,7);
});

test('lane display speeds differ in free traffic, respect limits and slow down for congestion',()=>{
  const data={...trafficLayout({regular:4,open:4}),strategy:'zipper',heavyShare:0,length:1000,vehicles:4,
    waiting:0,inflow:8000,flow:8000,freeSpeed:130/3.6,speed:130/3.6};
  const view=Object.create(MergeView.prototype);view.data=data;view.reset();
  const original=view.queues.map(queue=>queue[0]);const positions=original.map(car=>car.x);
  for(let i=0;i<20;i++)view.step(.05);
  for(const [lane,car] of original.entries())assert.ok(Math.abs((car.x-positions[lane])*3.6-[130,130,110,90][lane])<1e-7);
  assert.equal(laneSpeedKmh(3,{regular:3,freeSpeed:130/3.6}),90,'optional shoulder uses the right-hand corridor speed');
  assert.equal(laneSpeedKmh(0,{regular:3,freeSpeed:80/3.6}),80);

});

test('a reported queue stays visible when inflow exceeds outflow',()=>{
  const view=Object.create(MergeView.prototype);
  view.data={...trafficLayout({regular:4,open:3}),strategy:'early',heavyShare:.15,length:500,
    vehicles:150,waiting:120,inflow:5000,flow:3000,freeSpeed:36,speed:2.8};view.reset();
  for(let i=0;i<4800;i++)view.step(.05);
  assert.ok(view.queues.flat().concat(view.moving).filter(car=>car.x>0&&car.v<=3).length>=60,'dense creeping traffic must remain visible');
  assert.ok(view.queues.flat().length+view.moving.length>=75,'the congested view must not become an empty road');
  assert.ok(view.arrivals.every(value=>value<=2));
});

test('neither strategy forces a complete stop with an available receiving gap', () => {
  const entrySpeed = strategy => {
    const view = Object.create(MergeView.prototype);
    view.data = {...trafficLayout({regular: 2, open: 1}), strategy, heavyShare: 0, mergeDelay: 1,
      length: 600, vehicles: 0, flow: 3600, freeSpeed: 30, speed: 10};
    view.reset(); const gate = view.stages[0].gate;
    view.queues[0].push({...view.createVehicle(0), x: gate-40, v: 8});
    view.queues[1].push({...view.createVehicle(1), x: gate-100, v: 8});
    view.tokens[0] = 3;
    for (let i = 0; i < 1000; i++) {
      view.step(.05);
      const merged = view.moving.find(v => v.from === 0);
      if (merged) return {speed: merged.v, clock: view.clock};
    }
    throw Error('Vehicle was not served');
  };
  const zipper = entrySpeed('zipper'), late = entrySpeed('late');
  assert.ok(zipper.speed > 5); assert.ok(late.speed > 1);
  assert.ok(Number.isFinite(late.clock)&&Number.isFinite(zipper.clock));
});

test('multiple drops are staggered and each stage joins only two adjacent lanes', () => {
  for (const side of ['left', 'right']) for (const strategy of ['early', 'late', 'zipper']) {
    const plan = trafficLayout({regular: 4, open: 1, side}), stages = mergeStages(plan, strategy);
    assert.equal(stages.length, 3);
    for (const [i, stage] of stages.entries()) {
      assert.equal(Math.abs(stage.closing-stage.continuing), 1);
      assert.ok(stage.gate < stage.end && stage.end <= stage.closure);
      if (i) { assert.ok(stage.gate > stages[i-1].end); assert.ok(stage.closure > stages[i-1].closure);
        assert.ok((stage.earlyGate-stages[i-1].end)*500>16.5/2+2,'a truck can finish its previous lane change before the next early stop point'); }
    }
    assert.deepEqual(stages.map(s => s.closing), side === 'left' ? [0, 1, 2] : [3, 2, 1]);
  }
  assert.deepEqual(mergeStages(trafficLayout({regular: 4, open: 4})), []);
  assert.deepEqual(mergeStages(trafficLayout({regular: 4, open: 0})), []);
});

test('animated traffic passes every successive merge without jumping over lanes', () => {
  for (const side of ['left', 'right']) {
    const view = Object.create(MergeView.prototype);
    view.data = {...trafficLayout({regular: 4, open: 1, side}), strategy: 'zipper', heavyShare: .25,
      length:600,vehicles:32,waiting:23,inflow:1200,flow:1200,freeSpeed:30,speed:6.25};
    view.reset();
    const changes = new Set(), served = view.stages.map(() => new Set());
    let truckChangedLane = false, finalTruckSeen = false;
    for (let i = 0; i < 6000; i++) {
      view.step(.05);
      for (const v of view.moving) {
        served[v.passed].add(v.from);
        if (v.from !== v.target) changes.add(`${v.from}→${v.target}`);
        if (v.truck && v.from !== v.target) truckChangedLane = true;
      }
      const lastLane = side === 'left' ? 3 : 0;
      if (view.queues[lastLane].some(v => v.truck && v.x > view.stages.at(-1).end+20)) finalTruckSeen = true;
      for (const [lane, queue] of view.queues.entries()) for (const v of queue) {
        assert.ok(Number.isFinite(v.x));
        const closedAt = view.stages.find(s => s.closing === lane)?.closure*view.length;
        if (closedAt) assert.ok(v.x < closedAt, 'vehicle entered a closed lane');
      }
    }
    assert.deepEqual([...changes].sort(), side === 'left' ? ['0→1', '1→2', '2→3'] : ['1→0', '2→1', '3→2']);
    for (const streams of view.served) assert.equal(streams.size,2,'both streams must be served at every merge');
    assert.equal(truckChangedLane, side === 'right');
    assert.equal(finalTruckSeen, true, 'trucks must reach the outlet');
  }
});

test('default left workzone drop preserves the right truck corridor', () => {
  const plan = trafficLayout({regular: 4, open: 3});
  assert.deepEqual(plan.targets, [1, 1, 2, 3]);
  assert.deepEqual(plan.closed, [0]);
  assert.deepEqual(plan.groups, [{continuing: 1, origins: [0, 1]}, {continuing: 2, origins: [2]}, {continuing: 3, origins: [3]}]);
  assert.equal(laneComposition(plan.approach, .25)[3].trucks, 1);
  assert.equal(plan.targets[3], 3, 'truck lane must not be forced left');
});

test('right drop and shoulder ending explicitly merge the rightmost stream', () => {
  assert.deepEqual(trafficLayout({regular: 4, open: 3, side: 'right'}).targets, [0, 1, 2, 2]);
  const end = trafficLayout({regular: 3, maximum: 4, open: 0, kind: 'shoulder-end'});
  assert.equal(end.approach, 4); assert.equal(end.open, 3); assert.equal(end.side, 'right');
  assert.deepEqual(end.targets, [0, 1, 2, 2]);
  assert.throws(() => trafficLayout({regular: 3, kind: 'shoulder-end'}));
});

test('an optional approach lane remains available independently of a workzone outlet count', () => {
  const base = {regular: 3, maximum: 4};
  assert.equal(trafficLayout({...base, open: 4}).approach, 4);
  const plan = trafficLayout({...base, open: 3, shoulderEnabled: true});
  assert.equal(plan.approach, 4); assert.deepEqual(plan.targets, [1, 1, 2, 3]);
  assert.equal(trafficLayout({...base, open: 3}).approach, 3);
  assert.deepEqual(trafficLayout({...base, open: 0}).closed, [0, 1, 2]);
  assert.deepEqual(trafficLayout({...base, open: 0}).groups, []);
});

test('a roadway shift changes the road and vehicle coordinates without changing lane routes', () => {
  const base = trafficLayout({regular: 3, open: 2});
  for (const shift of ['left', 'right']) {
    const plan = trafficLayout({regular: 3, open: 2, shift});
    assert.deepEqual(plan.targets, base.targets); assert.deepEqual(plan.groups, base.groups);
    assert.equal(roadwayOffset(shift, .86), 0);
    assert.equal(roadwayOffset(shift, 1), shift === 'left' ? -.4 : .4);
  }
  assert.equal(roadwayOffset('none', 1), 0);
});

test('four lanes with 25 percent trucks place trucks entirely on the right lane', () => {
  assert.deepEqual(laneComposition(4, .25).map(lane => lane.trucks), [0, 0, 0, 1]);
  assert.deepEqual(laneComposition(4, .25).map(lane => lane.cars), [1, 1, 1, 0]);
  assert.deepEqual(laneComposition(4, .5).map(lane => lane.trucks), [0, 0, 1, 1]);
  assert.deepEqual(laneComposition(4, .375).map(lane => lane.trucks), [0, 0, .5, 1]);
});

test('right-first lane allocation preserves the total truck share including extremes', () => {
  for (const lanes of [1, 2, 3, 4, 6]) for (const share of [0, .1, .25, .6, 1]) {
    const mix = laneComposition(lanes, share);
    assert.ok(Math.abs(mix.reduce((sum, lane) => sum+lane.trucks, 0)/lanes-share) < 1e-12);
    assert.ok(mix.every(lane => lane.cars+lane.trucks === 1));
  }
  assert.throws(() => laneComposition(0, .25)); assert.throws(() => laneComposition(4, 1.1));
});

test('zipper alternates; late priority still serves the closing lane; ordinary early-mode traffic also alternates', () => {
  const sequence = strategy => {
    const result = []; let last = -1, burst = 0;
    for (let k = 0; k < 6; k++) {
      last = chooseMergeOrigin(strategy, [0, 1], {continuing: 0, last, burst, born: () => 0});
      burst = last === 0 ? burst+1 : 0; result.push(last);
    }
    return result;
  };
  assert.deepEqual(sequence('zipper'), [0, 1, 0, 1, 0, 1]);
  assert.deepEqual(sequence('late'), [0, 0, 0, 1, 0, 0]);
  assert.deepEqual(sequence('early'),sequence('zipper'));
  assert.equal(chooseMergeOrigin('zipper', [0], {continuing: 0, last: 0}), 0);
});
