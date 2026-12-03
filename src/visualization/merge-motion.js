import {chooseMergeOrigin} from '../simulation/merging.js';
import {desiredLaneSpeed} from './lane-speed.js';
export const BRAKE = 4, GAP = 2, HEADWAY = 1;

function safeSpeed(vehicle,dt,rear,leaderSpeed) {
  const gap = Math.max(0,rear-vehicle.length/2-GAP-vehicle.x), response = HEADWAY+dt/2;
  return Math.max(0,-BRAKE*response+Math.sqrt(Math.max(0,(BRAKE*response)**2+leaderSpeed**2+2*BRAKE*gap-BRAKE*dt*vehicle.v)));
}
export function advanceVehicle(vehicle, dt, desired, rear = Infinity, leaderSpeed = 0) {
  const gap = Math.max(0,rear-vehicle.length/2-GAP-vehicle.x);
  const safe = Number.isFinite(gap) ? safeSpeed(vehicle,dt,rear,leaderSpeed) : desired;
  const next = Math.max(0,vehicle.v-BRAKE*dt,Math.min(desired,vehicle.v+(vehicle.truck ? .8 : 1.5)*dt,Math.max(0,safe)));
  const travel = (vehicle.v+next)/2*dt;
  if (travel > gap) { vehicle.x += gap; vehicle.v = Math.max(0,Math.min(next,gap/dt)); }
  else { vehicle.x += travel; vehicle.v = next; }
}

export function stepMergeView(dt) {
  const d = this.data; if (!d || !(dt > 0)) return;
  this.clock += dt;
  const desired = Math.max(0,Math.min(d.freeSpeed,d.speed ?? d.freeSpeed));
  const inflow = Math.max(0,d.inflow ?? d.flow ?? 0)/3600/this.particleWeight;
  const outflow = Math.max(0,d.flow || 0)/3600/this.particleWeight;
  const fronts = new Map();
  for (const stage of this.stages) {
    const {index,closing,continuing} = stage;
    const first = d.side === 'left' ? 0 : this.approach-2-index;
    const last = d.side === 'left' ? index+1 : this.approach-1;
    const pce = this.mix.slice(first,last+1).reduce((sum,lane) => sum+1+lane.trucks,0);
    const rate = outflow/this.approach*pce;
    this.tokens[index] = Math.min(3,this.tokens[index]+rate*dt);
    const waiting = [closing,continuing].map(lane => ({lane,vehicle:this.queues[lane].find(v => this.nextStage(v,lane) === stage)}));
    const near = waiting.filter(({vehicle:v}) => v && stage.gate-v.x-v.length/2 < Math.max(20,desired*3));
    const origin = chooseMergeOrigin(d.strategy,near.map(item=>item.lane).sort((a,b)=>a-b),
      {continuing,last:this.turn[index],burst:this.burst[index],born:lane=>waiting.find(item=>item.lane===lane).vehicle.born});
    const closingCar = waiting.find(item=>item.lane===closing).vehicle;
    if (closingCar) fronts.set(index,closingCar);
    const nearClosing = near.some(item=>item.lane===closing);
    if (!nearClosing) this.waitSince[index] = null;
    else if (this.waitSince[index]?.id !== closingCar.id) this.waitSince[index] = {id:closingCar.id,time:this.clock};
    // A downstream queue can prevent the three preferred through cars from
    // passing. Their priority must not permanently starve a waiting lane.
    const aged = d.strategy === 'late' && nearClosing && this.clock-this.waitSince[index].time >= 8;
    const priority = origin === closing || !near.some(item=>item.lane===continuing) || aged;
    // Commit a safely reachable follower to opening the gap. Rechecking only the
    // immediate gap lets a dense platoon pass forever without ever yielding.
    let request = this.gapRequests[index];
    if (!priority || !closingCar || request?.closing !== closingCar.id
      || !this.queues[continuing].some(car => car.id === request?.follower)) request = null;
    if (!request && priority && closingCar && outflow > 0) {
      const follower = this.queues[continuing].find(car => {
        if (car.x >= closingCar.x || this.nextStage(car,continuing) !== stage) return false;
        const gap = closingCar.x-car.x-(car.length+closingCar.length)/2-GAP;
        return gap >= car.v*HEADWAY+Math.max(0,(car.v**2-closingCar.v**2)/(2*BRAKE));
      });
      if (follower) request = {closing:closingCar.id,follower:follower.id};
    }
    this.gapRequests[index] = request;
    if (!closingCar || !priority || !near.some(item=>item.lane===closing)) continue;
    const v = closingCar, cost = v.truck ? 2 : 1;
    const braking = d.strategy === 'late' && (d.waiting > 0 || d.speed < d.freeSpeed*.8);
    if (braking) {
      if (v.v >= .5) continue;
      v.readySince ??= this.clock;
      if (this.clock-v.readySince < (d.mergeDelay ?? 1)*cost) continue;
    }
    const targetCars = [...this.queues[continuing],...this.moving.filter(other => other.target === continuing || other.from === continuing)];
    const clear = targetCars.every(other => {
      const gap = Math.abs(other.x-v.x)-(other.length+v.length)/2;
      const following = other.x > v.x ? v : other, leading = other.x > v.x ? other : v;
      return gap >= GAP+following.v*HEADWAY+Math.max(0,(following.v**2-leading.v**2)/(2*BRAKE));
    });
    const arrival = Math.max(0,stage.gate-v.x)/Math.max(1,desired);
    if (clear && this.tokens[index]+rate*arrival >= cost) {
      this.tokens[index] = Math.max(-2,this.tokens[index]-cost);
      this.queues[closing].splice(this.queues[closing].indexOf(v),1);
      this.turn[index] = closing; this.burst[index] = 0; this.served[index].add(closing);
      this.moving.push({...v,readySince:undefined,from:closing,target:continuing,passed:index,gate:stage.gate,end:stage.end});
    }
  }
  for (let lane=0;lane<this.approach;lane++) {
    const desired = desiredLaneSpeed(d,lane);
    const queue = this.queues[lane]; queue.sort((a,b)=>b.x-a.x);
    this.arrivals[lane] = Math.min(2,this.arrivals[lane]+inflow*dt/this.approach);
    if (this.arrivals[lane] >= 1 && queue.length < 80) {
      const vehicle = this.pendingVehicles[lane] ??= this.createVehicle(lane);
      const last = [...queue,...this.moving.filter(car=>car.from===lane||car.target===lane)].sort((a,b)=>a.x-b.x)[0];
      const speed = Math.min(desired,last?.v ?? desired);
      if (!last || last.x-last.length/2 > GAP+speed*HEADWAY) {
        vehicle.x = -vehicle.length/2; vehicle.v = speed; queue.push(vehicle);
        const stage = this.nextStage(vehicle,lane);
        if (stage?.closing === lane) vehicle.v = Math.min(vehicle.v,Math.sqrt(2*BRAKE*Math.max(0,stage.gate-GAP)));
        this.arrivals[lane]--; this.pendingVehicles[lane] = null;
      }
    }
    let front = null;
    for (const v of queue) {
      let target = desired;
      const stage = this.nextStage(v,lane);
      let rear = front ? front.x-front.length/2 : Infinity, leaderSpeed = front?.v ?? desired;
      const consider = other => {
        if (other !== v && other.x > v.x && other.x-other.length/2 < rear) { rear=other.x-other.length/2; leaderSpeed=other.v; }
      };
      for (const other of this.moving) if (other.target === lane || other.from === lane) consider(other);
      if (stage?.continuing === lane && this.gapRequests[stage.index]?.follower === v.id) {
        const closing = fronts.get(stage.index);
        if (closing) {
          // Plan braking even while another moving vehicle is still closer.
          target = Math.min(target,safeSpeed(v,dt,closing.x-closing.length/2,closing.v));
          consider(closing);
        }
      }
      const wall = stage?.closing === lane ? stage.gate : d.open ? Infinity : this.length*.86;
      if (wall < rear) { rear=wall; leaderSpeed=0; }
      advanceVehicle(v,dt,target,rear,leaderSpeed);
      if (stage?.continuing === lane && v.x-v.length/2 >= stage.gate) {
        v.passed=stage.index; this.turn[stage.index]=lane; this.burst[stage.index]++;
        this.served[stage.index].add(lane); this.tokens[stage.index]=Math.max(-2,this.tokens[stage.index]-(v.truck?2:1));
      }
      front=v;
    }
  }
  this.moving.sort((a,b)=>b.x-a.x);
  for (const v of this.moving) {
    const candidates=[...this.queues[v.target],...this.queues[v.from],...this.moving.filter(other=>other.target===v.target||other.from===v.target||other.from===v.from)];
    const front=candidates.filter(other=>other!==v&&other.x>v.x).sort((a,b)=>a.x-b.x)[0];
    const next=this.nextStage(v,v.target), wall=next?.closing===v.target ? next.gate : Infinity;
    const rear=Math.min(front ? front.x-front.length/2 : Infinity,wall);
    const mergeSpeed = Math.min(desiredLaneSpeed(d,v.from),desiredLaneSpeed(d,v.target));
    advanceVehicle(v,dt,mergeSpeed,rear,rear===wall ? 0 : front?.v ?? mergeSpeed);
  }
  const transitioning=[];
  for(const v of this.moving) { if(v.x>=v.end){this.queues[v.target].push(v);this.completedMerges++;}else transitioning.push(v); }
  this.moving=transitioning;
  for(const queue of this.queues) {queue.sort((a,b)=>b.x-a.x);while(queue.length&&queue[0].x-queue[0].length/2>this.length)queue.shift();}
}
