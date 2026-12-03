import {laneComposition} from '../simulation/merging.js';
import {roadwayOffset, mergeStages, laneLabel} from '../simulation/traffic-layout.js';

import {BRAKE,GAP,HEADWAY,stepMergeView} from './merge-motion.js';
import {desiredLaneSpeed, laneSpeedKmh} from './lane-speed.js';
export {advanceVehicle} from './merge-motion.js';

export class MergeView {
  constructor(canvas, onActivity) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d'); this.running = false; this.frame = null; this.playbackRate = 1;
    this.onActivity = onActivity;
    this.observer = new ResizeObserver(() => this.draw()); this.observer.observe(canvas);
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  setData(data) {
    const previous = this.data;
    this.data = data;
    this.canvas.style.height = Math.min(410, Math.max(210, data.maximum*52+56))+'px';
    const signature = JSON.stringify([data.id,data.maximum,data.approach,data.open,data.kind,data.side,data.shift,data.strategy,data.compositionKey]);
    const changedStock = previous?.pending && !data.pending && ['vehicles','waiting'].some(key =>
      Math.abs((data[key] || 0)-(previous[key] || 0)) > Math.max(10,(previous[key] || 0)*.5));
    if (signature !== this.signature) { this.signature = signature; this.awaitingScenario = Boolean(data.pending); this.reset(); }
    else if (!data.pending && (this.awaitingScenario || changedStock)) { this.awaitingScenario = false; this.reset(); }
    else {
      this.mix = laneComposition(this.approach,data.heavyShare);
      if (!data.pending && (previous?.time !== data.time || previous?.vehicles !== data.vehicles)) this.reconcileStock();
    }
    this.draw();
  }
  reconcileStock() {
    const target=Math.min(150,Math.max(0,Math.round(this.data.vehicles || 0)));
    this.particleWeight=Math.max(1,(this.data.vehicles || 0)/Math.max(1,target));
    let count=this.queues.reduce((sum,queue)=>sum+queue.length,0)+this.moving.length;
    while(count>target) {
      const queues=this.queues.filter(queue=>queue.length).sort((a,b)=>b[0].x-a[0].x);
      if(queues.length)queues[0].shift();else this.moving.shift(); count--;
    }
    while(count<target) {
      const lane=this.queues.reduce((best,queue,i)=>queue.length<this.queues[best].length?i:best,0),queue=this.queues[lane];
      const vehicle=this.createVehicle(lane),last=queue.at(-1);
      vehicle.x=last ? last.x-(last.length+vehicle.length)/2-GAP : -vehicle.length/2;
      vehicle.v=Math.min(desiredLaneSpeed(this.data,lane),last?.v ?? Infinity);
      queue.push(vehicle);count++;
    }
  }
  reset() {
    if (!this.data) return;
    const d = this.data;
    this.clock = 0; this.last = null; this.nextVehicleId = 0; this.completedMerges = 0; this.length = Math.max(500, d.length);
    this.approach = d.approach;
    this.mix = laneComposition(this.approach, d.heavyShare);
    this.stages = mergeStages(d, d.strategy).map(stage => ({...stage, gate: stage.gate*this.length, end: stage.end*this.length,
      earlyGate:stage.earlyGate*this.length,earlyEnd:stage.earlyEnd*this.length}));
    this.queues = Array.from({length: this.approach}, () => []); this.moving = [];
    this.arrivals = Array(this.approach).fill(0); this.truckCounter = Array(this.approach).fill(0); this.pendingVehicles = Array(this.approach).fill(null);
    this.tokens = this.stages.map(() => 0); this.turn = this.stages.map(() => -1); this.burst = this.stages.map(() => 0);
    this.gapRequests = {};
    this.waitSince = {};
    this.mergeOrdinals = this.stages.map(() => 0); this.earlyAssigned = 0;
    this.exitTokens = d.flow > 0 ? Math.max(2,d.open) : 0;
    this.served = this.stages.map(() => new Set());
    const stock = Math.min(150, Math.max(0, Math.round(d.vehicles || 0)));
    this.particleWeight = Math.max(1,(d.vehicles || 0)/Math.max(1,stock));
    const waiting = Math.min(stock,Math.round((d.waiting || 0)/this.particleWeight));
    for (let lane = 0; lane < this.approach; lane++) {
      const initialSpeed = Math.min(desiredLaneSpeed(d,lane),Math.max(0,d.speed ?? d.freeSpeed));
      const count = Math.floor(stock/this.approach)+(lane < stock%this.approach ? 1 : 0);
      const gate = this.stages.find(stage => stage.closing === lane)?.gate
        ?? this.stages.at(-1)?.gate ?? (d.open ? this.length : this.length*.86);
      const stopped = Math.min(count,Math.floor(waiting/this.approach)+(lane < waiting%this.approach ? 1 : 0));
      let end = gate-2;
      for (let k = 0; k < stopped; k++) {
        const vehicle = this.createVehicle(lane); vehicle.born = -count+k;
        vehicle.x = end-vehicle.length/2;
        end = vehicle.x-vehicle.length/2-GAP;
        this.queues[lane].push(vehicle);
      }
      for (let k = 0; k < count-stopped; k++) {
        const vehicle = this.createVehicle(lane); vehicle.born = -count+stopped+k;
        vehicle.x = Math.max(0,end)*(k+.5)/Math.max(1,count-stopped);
        const stage = this.stages.find(stage=>stage.closing===lane);
        vehicle.v = stage?.closing === lane ? Math.min(initialSpeed,Math.sqrt(2*BRAKE*Math.max(0,gate-vehicle.x-vehicle.length/2-GAP))) : initialSpeed;
        this.queues[lane].push(vehicle);
      }
      this.queues[lane].sort((a,b) => b.x-a.x);
    }
    // The macro snapshot has no per-lane positions or alternation phase. Start a
    // queued scene with one usable receiving gap at each merge, rather than a
    // perfectly packed grid that must first propagate a release wave for minutes.
    if (waiting && d.flow > 0) for (const stage of [...this.stages].reverse()) {
      const closing = this.queues[stage.closing][0]; if (!closing) continue;
      let rear = Infinity;
      for (const vehicle of this.queues[stage.continuing]) {
        const inGap = vehicle.x-vehicle.length/2 < closing.x+closing.length/2+GAP;
        const limit = Math.min(rear,inGap ? closing.x-closing.length/2-GAP : Infinity);
        vehicle.x = Math.min(vehicle.x,limit-vehicle.length/2);
        rear = vehicle.x-vehicle.length/2-GAP;
      }
      this.turn[stage.index] = stage.continuing; this.burst[stage.index] = 3;
    }
    for (let lane=0;lane<this.approach;lane++) {
      let front = null;
      for (const vehicle of this.queues[lane]) {
        if (front) {
          vehicle.x = Math.min(vehicle.x,front.x-(front.length+vehicle.length)/2-GAP);
          const gap = Math.max(0,front.x-(front.length+vehicle.length)/2-GAP-vehicle.x);
          vehicle.v = Math.min(vehicle.v,Math.max(0,-BRAKE*HEADWAY+Math.sqrt((BRAKE*HEADWAY)**2+front.v**2+2*BRAKE*gap)));
        }
        // Stock already downstream of a merge has passed it before the scene starts.
        vehicle.passed = this.stages.filter(stage => stage.continuing === lane && vehicle.x-vehicle.length/2 >= stage.gate).at(-1)?.index ?? -1;
        const stage = this.stages.find(stage=>stage.closing===lane&&stage.index>vehicle.passed);
        if(stage?.closing===lane){
          const event=this.mergeEvent(vehicle,stage);
          vehicle.v=Math.min(vehicle.v,Math.sqrt(2*BRAKE*Math.max(0,event.gate-vehicle.x-vehicle.length/2-GAP)));
        }
        front = vehicle;
      }
    }
  }
  createVehicle(origin) {
    this.truckCounter[origin] += this.mix[origin].trucks;
    const truck = this.truckCounter[origin] >= 1-1e-9;
    if (truck) this.truckCounter[origin] -= 1;
    return {id:this.nextVehicleId++,origin,passed:-1,truck,length:truck ? 16.5 : 4.5,x:-20,v:0,born:this.clock};
  }
  nextStage(vehicle, lane) {
    return this.stages.find(stage => stage.index > vehicle.passed && (stage.closing === lane || stage.continuing === lane));
  }
  assignMerge(vehicle,stage) {
    vehicle.plans ??= {};
    if(vehicle.plans[stage.index])return vehicle.plans[stage.index];
    const ordinal=++this.mergeOrdinals[stage.index];
    const early=this.data.strategy==='early'&&ordinal%5===0;
    if(early)this.earlyAssigned++;
    return vehicle.plans[stage.index]={ordinal,early};
  }
  mergeEvent(vehicle,stage) {
    const plan=this.assignMerge(vehicle,stage);
    if(!plan.early)return {...stage,early:false};
    plan.gate ??= Math.min(stage.gate-5,Math.max(stage.earlyGate,vehicle.x+3));
    return {...stage,gate:plan.gate,end:Math.min(stage.end,plan.gate+stage.earlyEnd-stage.earlyGate),early:true};
  }
  activity() {
    const vehicles=this.queues.flat().concat(this.moving);
    return {active:this.moving.filter(car=>car.x>car.gate&&car.x<car.end).length,completed:this.completedMerges,
      braking:vehicles.filter(car=>car.braking).length,
      running:this.running&&!this.reducedMotion,reducedMotion:this.reducedMotion,flow:this.data?.flow ?? 0};
  }
  start(forceMotion = false) {
    if (forceMotion && this.reducedMotion) { this.stop(); this.reducedMotion = false; }
    if (this.running) return;
    this.running = true; this.last = null;
    const tick = now => {
      if (!this.running) return;
      // Keep elapsed time at low frame rates; integrate it in safe .05 s steps.
      const dt = this.last == null ? 0 : Math.min(1, Math.max(0,(now-this.last)/1000)); this.last = now;
      if (!this.reducedMotion) {
        let remaining = dt*this.playbackRate;
        while (remaining > 1e-8) { const step = Math.min(.05, remaining); this.step(step); remaining -= step; }
      }
      this.draw();
      if (!this.reducedMotion) this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }
  stop() { this.running = false; cancelAnimationFrame(this.frame); this.frame = null; }
  setPlaybackRate(rate) { if (Number.isFinite(rate)) this.playbackRate = Math.max(.25, Math.min(4, rate)); }
  step(dt) { stepMergeView.call(this,dt); }

  draw() {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const ratio = Math.min(2, devicePixelRatio || 1);
    if (this.canvas.width !== Math.round(rect.width*ratio) || this.canvas.height !== Math.round(rect.height*ratio)) {
      this.canvas.width = Math.round(rect.width*ratio); this.canvas.height = Math.round(rect.height*ratio);
    }
    const ctx = this.ctx, w = rect.width, h = rect.height;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0); ctx.fillStyle = '#101b28'; ctx.fillRect(0, 0, w, h);
    const d = this.data; if (!d) return;
    const left = Math.min(110, w*.28), right = 18, row = (h-56)/(d.maximum+.8), top = 38+.4*row, roadWidth = w-left-right;
    const x = value => left+value/this.length*roadWidth;
    const y = (lane, fraction = 0) => top+(lane+.5+roadwayOffset(d.shift, fraction))*row;
    const ribbon = (lane, start = 0) => {
      ctx.beginPath();
      for (let k = 0; k <= 32; k++) { const t = start+(1-start)*k/32; ctx[k ? 'lineTo' : 'moveTo'](left+t*roadWidth, y(lane-.5, t)); }
      for (let k = 32; k >= 0; k--) { const t = start+(1-start)*k/32; ctx.lineTo(left+t*roadWidth, y(lane+.5, t)); }
      ctx.closePath();
    };
    ctx.font = '12px system-ui'; ctx.fillStyle = '#a7bacb'; ctx.fillText('Fahrtrichtung →', left, 22);
    for (let lane = 0; lane < d.maximum; lane++) {
      ctx.fillStyle = lane%2 ? '#273747' : '#223241'; ribbon(lane); ctx.fill();
      ctx.strokeStyle = '#a7bacb'; ctx.setLineDash([12, 9]); ctx.beginPath();
      for (let k = 0; k <= 32; k++) ctx[k ? 'lineTo' : 'moveTo'](left+k/32*roadWidth, y(lane-.5, k/32));
      ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = '#e5edf5'; ctx.font = '12px system-ui'; ctx.fillText(laneLabel(lane,d),6,y(lane)-13);
      ctx.font = '10px system-ui'; ctx.fillStyle = '#a7bacb';
      const mix = this.mix?.[lane];
      ctx.fillText(mix ? `${Math.round(mix.trucks*100)} % LKW` : 'optional', 6, y(lane)+1);
      ctx.fillText(mix ? `${Math.round(laneSpeedKmh(lane,d))} km/h` : 'nicht freigegeben',6,y(lane)+15);
      if (lane >= this.approach || d.closed.includes(lane)) {
        const fraction = lane >= this.approach ? 0 : this.stages.find(stage => stage.closing === lane)?.closure ?? .86;
        const start = left+roadWidth*fraction;
        ctx.fillStyle = lane >= this.approach ? '#51431e' : '#562832'; ribbon(lane, fraction); ctx.fill();
        ctx.strokeStyle = lane >= this.approach ? '#fbbf24' : '#f16b66'; ctx.save();
        ribbon(lane, fraction); ctx.clip();
        for (let stripe = start-row; stripe < w; stripe += 20) { ctx.beginPath(); ctx.moveTo(stripe, 0); ctx.lineTo(stripe+h, h); ctx.stroke(); }
        ctx.restore();
      }
    }
    const vehicle = (v, lane, merging = false) => {
      if (v.x < -v.length || v.x > this.length+v.length) return;
      const px = x(v.x), py = y(lane, v.x/this.length), length = Math.max(2,v.length/this.length*roadWidth), height = Math.min(v.truck ? 15 : 11,row*.5);
      ctx.fillStyle = merging ? '#fbbf24' : v.truck ? '#8fd8ff' : '#65dac4'; ctx.fillRect(px-length/2, py-height/2, length, height);
      ctx.fillStyle = '#192a3b'; if(length>=6)ctx.fillRect(px+length/2-4,py-height/2+2,2,height-4);
      if(v.truck&&length>=10)ctx.fillRect(px+length/2-7,py-height/2,1,height);
      if(v.braking){ctx.fillStyle=v.acceleration<-2.5?'#ff3030':'#ff7474';
        ctx.fillRect(px-length/2,py-height/2,Math.min(2,length),height);}
    };
    ctx.save(); ctx.beginPath(); ctx.rect(left, top-.4*row, roadWidth, row*(d.maximum+.8)); ctx.clip();
    for (let lane = 0; lane < this.approach; lane++) for (const v of this.queues?.[lane] || []) vehicle(v, lane);
    for (const v of this.moving || []) {
      const t = Math.max(0, Math.min(1, (v.x-v.gate)/(v.end-v.gate)));
      const smooth = t*t*(3-2*t); vehicle(v, v.from+(v.target-v.from)*smooth,t>0&&t<1);
    }
    ctx.restore();
    this.onActivity?.(this.activity());
  }
}
