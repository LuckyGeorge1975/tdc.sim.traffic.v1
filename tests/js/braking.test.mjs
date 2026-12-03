import test from 'node:test';
import assert from 'node:assert/strict';
import {MergeView} from '../../src/visualization/merge-view.js';
import {trafficLayout} from '../../src/simulation/traffic-layout.js';
import {advanceVehicle} from '../../src/visualization/driver-motion.js';

const scene=strategy=>{
  const view=Object.create(MergeView.prototype);
  view.data={...trafficLayout({regular:3,open:2}),strategy,heavyShare:0,length:500,vehicles:0,waiting:0,
    inflow:0,flow:2400,freeSpeed:130/3.6,speed:130/3.6,mergeDelay:1};view.reset();return view;
};

test('zipper matches the receiving speed smoothly; late braking begins later and is stronger',()=>{
  const run=(strategy,ordinal=1)=>{
    const view=scene(strategy);view.mergeOrdinals[0]=ordinal-1;
    const car=view.createVehicle(0);car.x=0;car.v=130/3.6;view.queues[0].push(car);
    let first=null,peak=0;
    for(let i=0;i<2000;i++){
      view.step(.05);const current=view.queues.flat().concat(view.moving).find(c=>c.id===car.id);
      if(!current)break;peak=Math.max(peak,-(current.acceleration||0));
      if(!first&&current.braking)first=current.x;
      if(view.moving.includes(current)&&current.x>=current.gate)return {first,peak,speed:current.v,gate:current.gate,early:current.earlyMerge};
    }
    assert.fail('vehicle did not merge');
  };
  const zipper=run('zipper'),late=run('late'),early=run('early',5),ordinary=run('early',4);
  for(const entry of [zipper,late,early,ordinary])assert.ok(Math.abs(entry.speed*3.6-110)<4,'match receiving lane before crossing');
  assert.ok(late.first>zipper.first+50);assert.ok(late.peak>zipper.peak*1.5);
  assert.ok(late.peak<=4.001);assert.ok(early.gate<zipper.gate-100);
  assert.equal(ordinary.early,false);assert.equal(ordinary.gate,zipper.gate);
  assert.ok(Math.abs(ordinary.first-zipper.first)<1);
});

test('exactly every fifth member of an ending stream receives an early merge plan',()=>{
  const view=scene('early'),stage=view.stages[0];
  for(let i=1;i<=50;i++){
    const car=view.createVehicle(0),plan=view.assignMerge(car,stage);
    assert.equal(plan.ordinal,i);assert.equal(plan.early,i%5===0);
    assert.equal(view.assignMerge(car,stage),plan,'a plan is assigned once per physical drop');
  }
  assert.equal(view.earlyAssigned,10);
});

test('a braking wave reaches followers after reaction delays and can amplify without exceeding physical bounds',()=>{
  const wave=reaction=>{
    const speed=20,desired=30,gap=(2+speed*1.2)/Math.sqrt(1-(speed/desired)**4);
    const cars=Array.from({length:8},(_,id)=>({id,x:-id*(4.5+gap),v:speed,length:4.5,truck:false}));
    const first=Array(8).fill(null),peak=Array(8).fill(0);
    for(let i=0;i<600;i++){
      const time=i*.05;
      if(time>=2&&time<4){cars[0].v-=.1;first[0]??=time;peak[0]=2;}
      cars[0].x+=cars[0].v*.05;
      for(let j=1;j<cars.length;j++){
        advanceVehicle(cars[j],.05,desired,cars[j-1].x-cars[j-1].length/2,cars[j-1].v,{time,comfort:1.5,jerk:3,reaction});
        peak[j]=Math.max(peak[j],-cars[j].acceleration);
        if(cars[j].braking)first[j]??=time;
        assert.ok(cars[j].v>=0&&cars[j-1].x-cars[j].x>=4.5);
        assert.ok(cars[j].acceleration>=-4.001&&cars[j].acceleration<=1.501);
      }
    }
    return {first,peak};
  };
  const delayed=wave(.8),attentive=wave(.2);
  assert.ok(delayed.first[1]>delayed.first[0]+.6);
  assert.ok(delayed.first.every((time,i)=>i===0||time>delayed.first[i-1]));
  assert.ok(delayed.peak[2]>delayed.peak[1]&&delayed.peak[1]>delayed.peak[0]);
  assert.ok(attentive.peak.at(-1)<delayed.peak.at(-1),'amplification is caused by following dynamics, not a forced multiplier');
});

test('planned braking changes acceleration gradually and illuminates brake lights',()=>{
  const car={id:1,x:0,v:30,length:4.5,truck:false};let previous=0,braked=false;
  for(let i=0;i<100;i++){
    advanceVehicle(car,.05,25,Infinity,0,{time:i*.05,jerk:2,reaction:.7});
    assert.ok(Math.abs(car.acceleration-previous)<=2*.05+1e-8);
    previous=car.acceleration;braked||=car.braking;
  }
  assert.ok(braked&&car.v<30);
});

test('three successive drops anticipate future braking even before an earlier continuing lane ends',()=>{
  for(const side of ['left','right'])for(const strategy of ['late','zipper','early']){
    const view=scene(strategy);view.data={...view.data,...trafficLayout({regular:4,open:1,side}),
      heavyShare:.25,vehicles:20,inflow:1500,flow:1500};view.reset();
    for(let i=0;i<2400;i++){
      const old=new Map(view.queues.flat().concat(view.moving).map(car=>[car.id,car.v]));view.step(.05);
      for(const car of view.queues.flat().concat(view.moving))if(old.has(car.id))assert.ok((old.get(car.id)-car.v)/.05<=4.001);
      for(let lane=0;lane<view.approach;lane++){
        const cars=view.queues[lane].concat(view.moving.filter(car=>car.from===lane||car.target===lane)).sort((a,b)=>a.x-b.x);
        for(let j=1;j<cars.length;j++)assert.ok(cars[j].x-cars[j-1].x>=(cars[j].length+cars[j-1].length)/2-.001);
      }
    }
    assert.ok(view.completedMerges>10);
  }
});
