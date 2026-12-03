import {laneComposition, chooseMergeOrigin} from '../simulation/merging.js';
import {roadwayOffset, mergeStages} from '../simulation/traffic-layout.js';

export class MergeView {
  constructor(canvas) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d'); this.running = false; this.frame = null; this.playbackRate = 1;
    this.observer = new ResizeObserver(() => this.draw()); this.observer.observe(canvas);
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  setData(data) {
    this.data = data;
    this.canvas.style.height = Math.min(410, Math.max(210, data.maximum*52+56))+'px';
    const signature = JSON.stringify(data);
    if (signature !== this.signature) { this.signature = signature; this.reset(); }
    this.draw();
  }
  reset() {
    if (!this.data) return;
    const d = this.data;
    this.clock = 0; this.last = null; this.length = Math.max(500, d.length);
    this.approach = d.approach;
    this.mix = laneComposition(this.approach, d.heavyShare);
    this.stages = mergeStages(d, d.strategy).map(stage => ({...stage, gate: stage.gate*this.length, end: stage.end*this.length}));
    this.queues = Array.from({length: this.approach}, () => []); this.moving = [];
    this.arrivals = Array(this.approach).fill(0); this.truckCounter = Array(this.approach).fill(0);
    this.tokens = this.stages.map(() => 0); this.turn = this.stages.map(() => -1); this.burst = this.stages.map(() => 0);
    const stock = Math.min(150, Math.max(0, Math.round(d.vehicles || 0)));
    for (let lane = 0; lane < this.approach; lane++) {
      const count = Math.floor(stock/this.approach)+(lane < stock%this.approach ? 1 : 0);
      const gate = this.nextStage({passed: -1}, lane)?.gate ?? (d.open ? this.length : this.length*.86);
      let end = gate-2;
      for (let k = 0; k < count; k++) {
        const vehicle = this.createVehicle(lane); vehicle.born = -count+k;
        vehicle.x = end-vehicle.length/2;
        end = vehicle.x-vehicle.length/2-Math.max(3, gate/(count+1)-vehicle.length);
        this.queues[lane].push(vehicle);
      }
    }
  }
  createVehicle(origin) {
    this.truckCounter[origin] += this.mix[origin].trucks;
    const truck = this.truckCounter[origin] >= 1-1e-9;
    if (truck) this.truckCounter[origin] -= 1;
    return {origin, passed: -1, truck, length: truck ? 16.5 : 4.5, x: -20, v: 0, born: this.clock};
  }
  nextStage(vehicle, lane) {
    return this.stages.find(stage => stage.index > vehicle.passed && (stage.closing === lane || stage.continuing === lane));
  }
  start() {
    if (this.running) return;
    this.running = true; this.last = null;
    const tick = now => {
      if (!this.running) return;
      const dt = this.last == null ? 0 : Math.min(.05, (now-this.last)/1000); this.last = now;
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
  step(dt) {
    const d = this.data;
    if (!d || !dt) return;
    this.clock += dt;
    const rate = Math.max(0, d.flow || 0)/3600;
    const desired = Math.max(1, Math.min(d.freeSpeed, d.speed > 0 ? d.speed*1.5 : d.freeSpeed));
    const coordinated = new Map();
    if (d.strategy === 'zipper') for (const stage of this.stages) {
      const fronts = [stage.closing, stage.continuing].map(lane => ({lane,
        vehicle: this.queues[lane].find(v => this.nextStage(v, lane) === stage)})).filter(item => item.vehicle);
      if (fronts.length !== 2) continue;
      fronts.sort((a,b) => a.lane-b.lane);
      const firstLane = chooseMergeOrigin('zipper', fronts.map(item => item.lane), {continuing: stage.continuing, last: this.turn[stage.index]});
      const first = fronts.find(item => item.lane === firstLane).vehicle;
      const headway = Math.max(1, (first.truck ? 2 : 1)/(rate*(stage.index+2)/this.approach || 1));
      const arrival = Math.max(.1, (stage.gate-first.x-first.length/2)/desired);
      for (const {lane, vehicle} of fronts) {
        const distance = stage.gate-vehicle.x-vehicle.length/2;
        if (distance > 0 && distance < this.length*.25) coordinated.set(vehicle, Math.min(desired, distance/(arrival+(lane === firstLane ? 0 : headway))));
      }
    }
    for (let lane = 0; lane < this.approach; lane++) {
      const queue = this.queues[lane]; this.arrivals[lane] += rate*dt/this.approach;
      if (this.arrivals[lane] >= 1 && queue.length < 36 && (!queue.length || queue.at(-1).x > 5)) {
        this.arrivals[lane] -= 1; queue.push(this.createVehicle(lane));
      }
      queue.sort((a, b) => b.x-a.x);
      let end = Infinity;
      for (const v of queue) {
        const stage = this.nextStage(v, lane), gate = stage?.gate ?? (d.open ? Infinity : this.length*.86);
        const movingFront = this.moving.filter(other => (other.target === lane || other.from === lane) && other.x > v.x)
          .reduce((nearest, other) => Math.min(nearest, other.x-other.length/2-3), Infinity);
        const limit = Math.min(end, movingFront, gate-1)-v.length/2;
        v.v = Math.max(0, Math.min(coordinated.get(v) ?? desired, v.v+(v.truck ? .8 : 1.5)*dt, (limit-v.x)/dt));
        v.x += v.v*dt; end = v.x-v.length/2-3;
      }
    }
    for (const stage of this.stages) {
      const {index, closing, continuing, gate} = stage;
      this.tokens[index] = Math.min(3, this.tokens[index]+rate*(1+d.heavyShare)*(index+2)/this.approach*dt);
      const waiting = new Map([closing, continuing].map(lane => [lane, this.queues[lane].find(v => this.nextStage(v, lane) === stage)]));
      const candidates = [closing, continuing].sort((a,b) => a-b).filter(lane => {
        const v = waiting.get(lane); return v && v.x+v.length/2 >= gate-2;
      });
      if (!candidates.length) continue;
      const from = chooseMergeOrigin(d.strategy, candidates, {continuing, last: this.turn[index],
        burst: this.burst[index], born: lane => waiting.get(lane).born});
      const v = waiting.get(from), cost = v.truck ? 2 : 1;
      const braking = d.strategy === 'late' && from === closing && d.speed < d.freeSpeed*.8;
      if (braking) { v.readySince ??= this.clock; if (this.clock-v.readySince < (d.mergeDelay ?? 1)*cost) continue; }
      const downstream = [...this.queues[continuing], ...this.moving.filter(other => other.target === continuing || other.from === continuing)];
      const clear = downstream.filter(other => other !== v && other.x >= gate).every(other => other.x-other.length/2 > gate+v.length+4);
      if (clear && this.tokens[index] >= cost) {
        this.tokens[index] -= cost; this.queues[from].splice(this.queues[from].indexOf(v), 1);
        this.turn[index] = from; this.burst[index] = from === continuing ? this.burst[index]+1 : 0;
        this.moving.push({...v, readySince: undefined, from, target: continuing, passed: index, gate, end: stage.end, x: gate,
          v: braking ? 0 : Math.min(desired, d.strategy === 'zipper' ? v.v : 5)});
      }
    }
    this.moving.sort((a, b) => b.x-a.x);
    for (const v of this.moving) {
      const leaders = [...this.queues[v.target], ...this.moving.filter(other => other.target === v.target || other.from === v.target)];
      const rear = leaders.filter(other => other !== v && other.x > v.x).reduce((nearest, other) => Math.min(nearest, other.x-other.length/2), Infinity);
      const next = this.nextStage(v, v.target), limit = next ? next.gate-1 : Infinity;
      const gap = Math.min(rear-3, limit)-v.length/2-v.x;
      v.v = Math.max(0, Math.min(desired, v.v+dt*1.5, gap/dt)); v.x += v.v*dt;
    }
    const transitioning = [];
    for (const v of this.moving) {
      if (v.x >= v.end) this.queues[v.target].push(v);
      else transitioning.push(v);
    }
    this.moving = transitioning;
    for (const queue of this.queues) {
      queue.sort((a, b) => b.x-a.x);
      while (queue.length && queue[0].x-queue[0].length/2 > this.length) queue.shift();
    }
  }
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
      ctx.fillStyle = '#e5edf5'; ctx.font = '12px system-ui'; ctx.fillText(`Spur ${d.maximum-lane}`, 6, y(lane)-5);
      ctx.font = '10px system-ui'; ctx.fillStyle = '#a7bacb';
      const mix = this.mix?.[lane];
      ctx.fillText(mix ? `${Math.round(mix.trucks*100)} % LKW` : 'optional', 6, y(lane)+11);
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
    const vehicle = (v, lane) => {
      if (v.x < -v.length || v.x > this.length+v.length) return;
      const px = x(v.x), py = y(lane, v.x/this.length), length = Math.max(v.truck ? 17 : 9, v.length/this.length*roadWidth), height = Math.min(v.truck ? 15 : 11, row*.5);
      ctx.fillStyle = v.truck ? '#8fd8ff' : '#65dac4'; ctx.fillRect(px-length/2, py-height/2, length, height);
      ctx.fillStyle = '#192a3b'; ctx.fillRect(px+length/2-4, py-height/2+2, 2, height-4);
      if (v.truck) ctx.fillRect(px+length/2-7, py-height/2, 1, height);
    };
    ctx.save(); ctx.beginPath(); ctx.rect(left, top-.4*row, roadWidth, row*(d.maximum+.8)); ctx.clip();
    for (let lane = 0; lane < this.approach; lane++) for (const v of this.queues?.[lane] || []) vehicle(v, lane);
    for (const v of this.moving || []) {
      const t = Math.max(0, Math.min(1, (v.x-v.gate)/(v.end-v.gate)));
      const smooth = t*t*(3-2*t); vehicle(v, v.from+(v.target-v.from)*smooth);
    }
    ctx.restore();
  }
}
