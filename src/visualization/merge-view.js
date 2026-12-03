import {laneComposition, MERGE_STRATEGIES, chooseMergeOrigin} from '../simulation/merging.js';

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
    this.approach = Math.max(d.regular, d.open);
    this.mix = laneComposition(this.approach, d.heavyShare);
    const policy = MERGE_STRATEGIES[d.strategy];
    this.gate = this.length*(d.open > 0 && d.open < this.approach ? policy.start : .86);
    this.mergeEnd = this.length*(d.open > 0 && d.open < this.approach ? policy.end : .86);
    this.queues = Array.from({length: this.approach}, () => []); this.moving = [];
    this.arrivals = Array(this.approach).fill(0); this.truckCounter = Array(this.approach).fill(0);
    this.tokens = Array(d.open).fill(0); this.turn = Array(d.open).fill(-1); this.burst = Array(d.open).fill(0);
    const stock = Math.min(150, Math.max(0, Math.round(d.vehicles || 0)));
    for (let lane = 0; lane < this.approach; lane++) {
      const count = Math.floor(stock/this.approach)+(lane < stock%this.approach ? 1 : 0);
      let end = this.gate-2;
      for (let k = 0; k < count; k++) {
        const vehicle = this.createVehicle(lane); vehicle.born = -count+k;
        vehicle.x = end-vehicle.length/2;
        end = vehicle.x-vehicle.length/2-Math.max(3, this.gate/(count+1)-vehicle.length);
        this.queues[lane].push(vehicle);
      }
    }
  }
  createVehicle(origin) {
    this.truckCounter[origin] += this.mix[origin].trucks;
    const truck = this.truckCounter[origin] >= 1-1e-9;
    if (truck) this.truckCounter[origin] -= 1;
    return {origin, truck, length: truck ? 16.5 : 4.5, x: -20, v: 0, born: this.clock};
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
    for (let lane = 0; lane < this.approach; lane++) {
      const queue = this.queues[lane]; this.arrivals[lane] += rate*dt/this.approach;
      if (this.arrivals[lane] >= 1 && queue.length < 36 && (!queue.length || queue.at(-1).x > 5)) {
        this.arrivals[lane] -= 1; queue.push(this.createVehicle(lane));
      }
      let end = this.gate-1;
      for (const v of queue) {
        const limit = end-v.length/2;
        v.v = Math.max(0, Math.min(desired, v.v+(v.truck ? .8 : 1.5)*dt, (limit-v.x)/dt));
        v.x += v.v*dt; end = v.x-v.length/2-3;
      }
    }
    for (let lane = 0; lane < d.open; lane++) {
      this.tokens[lane] = Math.min(3, this.tokens[lane]+rate*(1+d.heavyShare)*dt/d.open);
      const origins = lane === d.open-1 ? Array.from({length: this.approach-lane}, (_, k) => lane+k) : [lane];
      const candidates = origins.filter(i => this.queues[i][0] && this.queues[i][0].x+this.queues[i][0].length/2 >= this.gate-2);
      if (!candidates.length) continue;
      const origin = chooseMergeOrigin(d.strategy, candidates, {continuing: lane, last: this.turn[lane],
        burst: this.burst[lane], born: i => this.queues[i][0].born});
      const v = this.queues[origin][0], cost = v.truck ? 2 : 1;
      const clear = this.moving.filter(v => v.target === lane).every(other => other.x-other.length/2 > this.gate+v.length+4);
      if (clear && this.tokens[lane] >= cost) {
        this.tokens[lane] -= cost; this.queues[origin].shift();
        this.turn[lane] = origin; this.burst[lane] = origin === lane ? this.burst[lane]+1 : 0;
        this.moving.push({...v, target: lane, x: this.gate, v: Math.min(desired, 5)});
      }
    }
    this.moving.sort((a, b) => b.x-a.x);
    const fronts = new Map();
    for (const v of this.moving) {
      const front = fronts.get(v.target), gap = front ? front.x-front.length/2-v.length/2-3-v.x : Infinity;
      v.v = Math.max(0, Math.min(desired, v.v+dt*1.5, gap/dt)); v.x += v.v*dt;
      fronts.set(v.target, v);
    }
    this.moving = this.moving.filter(v => v.x-v.length/2 <= this.length);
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
    const left = Math.min(110, w*.28), right = 18, top = 38, row = (h-top-18)/d.maximum, roadWidth = w-left-right;
    const x = value => left+value/this.length*roadWidth, y = lane => top+(lane+.5)*row;
    ctx.font = '12px system-ui'; ctx.fillStyle = '#a7bacb'; ctx.fillText('Fahrtrichtung →', left, 22);
    for (let lane = 0; lane < d.maximum; lane++) {
      ctx.fillStyle = lane%2 ? '#273747' : '#223241'; ctx.fillRect(left, top+lane*row, roadWidth, row);
      ctx.strokeStyle = '#a7bacb'; ctx.setLineDash([12, 9]); ctx.beginPath(); ctx.moveTo(left, top+lane*row); ctx.lineTo(w-right, top+lane*row); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = '#e5edf5'; ctx.font = '12px system-ui'; ctx.fillText(`Spur ${d.maximum-lane}`, 6, y(lane)-5);
      ctx.font = '10px system-ui'; ctx.fillStyle = '#a7bacb';
      const mix = this.mix?.[lane];
      ctx.fillText(mix ? `${Math.round(mix.trucks*100)} % LKW` : 'optional', 6, y(lane)+11);
      if (lane >= this.approach || lane >= d.open) {
        const start = lane >= this.approach ? left : left+roadWidth*.86;
        ctx.fillStyle = lane >= this.approach ? '#51431e' : '#562832'; ctx.fillRect(start, top+lane*row+1, w-right-start, row-2);
        ctx.strokeStyle = lane >= this.approach ? '#fbbf24' : '#f16b66'; ctx.save();
        ctx.beginPath(); ctx.rect(start, top+lane*row+1, w-right-start, row-2); ctx.clip();
        for (let stripe = start-row; stripe < w; stripe += 20) { ctx.beginPath(); ctx.moveTo(stripe, top+lane*row); ctx.lineTo(stripe+row, top+(lane+1)*row); ctx.stroke(); }
        ctx.restore();
      }
    }
    const vehicle = (v, lane) => {
      if (v.x < -v.length || v.x > this.length+v.length) return;
      const px = x(v.x), py = y(lane), length = Math.max(v.truck ? 17 : 9, v.length/this.length*roadWidth), height = Math.min(v.truck ? 15 : 11, row*.5);
      ctx.fillStyle = v.truck ? '#8fd8ff' : '#65dac4'; ctx.fillRect(px-length/2, py-height/2, length, height);
      ctx.fillStyle = '#192a3b'; ctx.fillRect(px+length/2-4, py-height/2+2, 2, height-4);
      if (v.truck) ctx.fillRect(px+length/2-7, py-height/2, 1, height);
    };
    ctx.save(); ctx.beginPath(); ctx.rect(left, top, roadWidth, row*d.maximum); ctx.clip();
    for (let lane = 0; lane < this.approach; lane++) for (const v of this.queues?.[lane] || []) vehicle(v, lane);
    for (const v of this.moving || []) {
      const t = this.mergeEnd > this.gate ? Math.max(0, Math.min(1, (v.x-this.gate)/(this.mergeEnd-this.gate))) : 1;
      const smooth = t*t*(3-2*t); vehicle(v, v.origin+(v.target-v.origin)*smooth);
    }
    ctx.restore();
  }
}
