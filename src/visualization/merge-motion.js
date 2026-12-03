import {chooseMergeOrigin} from '../simulation/merging.js';
import {desiredLaneSpeed} from './lane-speed.js';
import {advanceVehicle,BRAKE,GAP,HEADWAY} from './driver-motion.js';
export {advanceVehicle,BRAKE,GAP,HEADWAY} from './driver-motion.js';

export function stepMergeView(dt) {
  const d=this.data;if(!d||!(dt>0))return;this.clock+=dt;
  const inflow=Math.max(0,d.inflow??d.flow??0)/3600/this.particleWeight;
  const outflow=Math.max(0,d.flow||0)/3600/this.particleWeight;
  const drive=car=>({time:this.clock,comfort:d.strategy==='late'?3.5:1.5,
    jerk:d.strategy==='late'?8:2,reaction:(d.strategy==='late'?.4+.2*(d.mergeDelay??1):.6)+(car.id%3)*.1});
  const receivingSpeed=stage=>{
    const near=this.queues[stage.continuing].filter(car=>Math.abs(car.x-stage.gate)<60).sort((a,b)=>Math.abs(a.x-stage.gate)-Math.abs(b.x-stage.gate))[0];
    return Math.min(desiredLaneSpeed(d,stage.continuing),near?.v??Infinity);
  };
  // Assign stream ordinals before selecting: an early fifth car can leave from
  // behind four cars that continue to the normal end of their lane.
  for(let lane=0;lane<this.approach;lane++)for(const car of this.queues[lane]){
    const stage=this.stages.find(stage=>stage.closing===lane&&stage.index>car.passed);if(stage)this.assignMerge(car,stage);
  }
  const fronts=new Map();
  for(const stage of this.stages){
    const {index,closing,continuing}=stage;
    const first=d.side==='left'?0:this.approach-2-index,last=d.side==='left'?index+1:this.approach-1;
    const pce=this.mix.slice(first,last+1).reduce((sum,lane)=>sum+1+lane.trucks,0);
    const rate=outflow/this.approach*pce;this.tokens[index]=Math.min(3,this.tokens[index]+rate*dt);
    const candidates=this.queues[closing].filter(car=>this.nextStage(car,closing)===stage);
    const early=candidates.find(car=>{const event=this.mergeEvent(car,stage);return event.early&&car.x+car.length/2>=event.gate-Math.max(20,car.v**2/(2*1.2)+2*car.v);});
    const normal=candidates.find(car=>!this.assignMerge(car,stage).early);
    for(const choice of [{car:normal,early:false},{car:early,early:true}]){
      const closingCar=choice.car,key=choice.early?index+':early':String(index);
      if(!closingCar){this.gapRequests[key]=null;this.waitSince[key]=null;continue;}
      const event=closingCar?this.mergeEvent(closingCar,stage):stage;
      fronts.set(key,closingCar);
      const through=this.queues[continuing].find(car=>car.passed<index&&car.x<event.gate+20);
      const waiting=[{lane:closing,vehicle:closingCar},{lane:continuing,vehicle:through}];
      const near=waiting.filter(({vehicle:car})=>car&&event.gate-car.x-car.length/2<Math.max(20,car.v**2/(2*1.2)+2*car.v));
      const strategy=d.strategy==='early'?'zipper':d.strategy;
      const origin=chooseMergeOrigin(strategy,near.map(item=>item.lane).sort((a,b)=>a-b),
        {continuing,last:this.turn[index],burst:this.burst[index],born:lane=>waiting.find(item=>item.lane===lane).vehicle.born});
      const nearClosing=near.some(item=>item.lane===closing);
      if(!nearClosing)this.waitSince[key]=null;
      else if(this.waitSince[key]?.id!==closingCar.id)this.waitSince[key]={id:closingCar.id,time:this.clock};
      const aged=d.strategy==='late'&&nearClosing&&this.clock-this.waitSince[key].time>=8;
      const priority=event.early||origin===closing||!near.some(item=>item.lane===continuing)||aged;
      let request=this.gapRequests[key];
      if(!priority||!closingCar||request?.closing!==closingCar.id||!this.queues[continuing].some(car=>car.id===request?.follower))request=null;
      if(!request&&priority&&closingCar&&nearClosing&&outflow>0){
        const follower=this.queues[continuing].find(car=>{
          if(car.x>=closingCar.x)return false;
          const gap=closingCar.x-car.x-(car.length+closingCar.length)/2-GAP;
          return gap>=car.v*HEADWAY+Math.max(0,(car.v**2-closingCar.v**2)/(2*BRAKE));
        });
        if(follower)request={closing:closingCar.id,follower:follower.id};
      }
      this.gapRequests[key]=request;
      if(!closingCar||!priority||!nearClosing)continue;
      const car=closingCar,cost=car.truck?2:1;
      const targetCars=this.queues[continuing].concat(this.moving.filter(other=>other.target===continuing||other.from===continuing));
      const clear=targetCars.every(other=>{
        const gap=Math.abs(other.x-car.x)-(other.length+car.length)/2;
        const follower=other.x>car.x?car:other,leader=other.x>car.x?other:car;
        return gap>=GAP+follower.v*HEADWAY+Math.max(0,(follower.v**2-leader.v**2)/(2*BRAKE));
      });
      const arrival=Math.max(0,event.gate-car.x)/Math.max(1,car.v);
      if(clear&&this.tokens[index]+rate*arrival>=cost){
        this.tokens[index]=Math.max(-2,this.tokens[index]-cost);
        this.queues[closing].splice(this.queues[closing].indexOf(car),1);
        this.turn[index]=closing;this.burst[index]=0;this.served[index].add(closing);
        this.moving.push({...car,readySince:undefined,from:closing,target:continuing,passed:index,
          gate:event.gate,end:event.end,earlyMerge:event.early});
      }
  }
  }
  // Measured macro outflow supplies an aggregate PCE budget. It applies to all
  // outlet lanes, so a standing queue cannot disappear through unmetered lanes.
  const exitRate=outflow*(1+d.heavyShare),exitGate=this.length*.96;
  this.exitTokens=Math.min(Math.max(3,d.open*2),this.exitTokens+exitRate*dt);
  for(let lane=0;lane<this.approach;lane++){
    const desired=desiredLaneSpeed(d,lane),queue=this.queues[lane];queue.sort((a,b)=>b.x-a.x);
    this.arrivals[lane]=Math.min(2,this.arrivals[lane]+inflow*dt/this.approach);
    if(this.arrivals[lane]>=1&&queue.length<80){
      const car=this.pendingVehicles[lane]??=this.createVehicle(lane);
      const last=queue.concat(this.moving.filter(other=>other.from===lane||other.target===lane)).sort((a,b)=>a.x-b.x)[0];
      const speed=Math.min(desired,last?.v??desired);
      if(!last||last.x-last.length/2>GAP+speed*HEADWAY){
        car.x=-car.length/2;car.v=speed;queue.push(car);
        const stage=this.stages.find(stage=>stage.closing===lane&&stage.index>car.passed);
        if(stage?.closing===lane){const event=this.mergeEvent(car,stage);car.v=Math.min(car.v,Math.sqrt(2*BRAKE*Math.max(0,event.gate-GAP)));}
        this.arrivals[lane]--;this.pendingVehicles[lane]=null;
      }
    }
    let front=null;
    for(const car of queue){
      const stage=this.nextStage(car,lane),closingStage=this.stages.find(item=>item.closing===lane&&item.index>car.passed);
      const event=closingStage?this.mergeEvent(car,closingStage):stage;
      let target=desired,rear=front?front.x-front.length/2:Infinity,leaderSpeed=front?.v??desired;
      const consider=other=>{if(other!==car&&other.x>car.x&&other.x-other.length/2<rear){rear=other.x-other.length/2;leaderSpeed=other.v;}};
      for(const other of this.moving)if(other.target===lane||other.from===lane)consider(other);
      if(closingStage){
        const adapted=receivingSpeed(event),comfort=d.strategy==='late'?3.5:event.early?2:1.2;
        const distance=Math.max(0,event.gate-car.x-car.length/2-GAP-car.v*drive(car).reaction);
        target=Math.min(target,Math.sqrt(adapted**2+2*comfort*distance));
      }
      const constraints=[];
      for(const [key,request] of Object.entries(this.gapRequests))if(request?.follower===car.id){
        const closing=fronts.get(key);
        if(closing){constraints.push({rear:closing.x-closing.length/2,speed:closing.v});consider(closing);}
      }
      let wall=closingStage?event.gate:d.open?Infinity:this.length*.86;
      if(d.outlets.includes(lane)&&!car.exitGranted){
        const distance=exitGate-car.x-car.length/2,cost=car.truck?2:1;
        if(distance<Math.max(12,car.v*2+car.v**2/(2*BRAKE))&&this.exitTokens>=cost){car.exitGranted=true;this.exitTokens-=cost;}
        else if(this.exitTokens<cost){
          wall=Math.min(wall,exitGate);
          const wait=exitRate>0?Math.max(0,(cost-this.exitTokens)/exitRate):Infinity;
          if(wait>0)target=Math.min(target,Math.max(0,distance)/Math.max(.1,wait));
        }
      }
      if(wall<rear){rear=wall;leaderSpeed=0;}
      if(Number.isFinite(wall))constraints.push({rear:wall,speed:0});
      advanceVehicle(car,dt,target,rear,leaderSpeed,{...drive(car),constraints});
      if(stage?.continuing===lane&&car.x-car.length/2>=stage.gate){
        car.passed=stage.index;this.turn[stage.index]=lane;this.burst[stage.index]++;
        this.served[stage.index].add(lane);this.tokens[stage.index]=Math.max(-2,this.tokens[stage.index]-(car.truck?2:1));
      }
      front=car;
    }
  }
  this.moving.sort((a,b)=>b.x-a.x);
  for(const car of this.moving){
    const candidates=this.queues[car.target].concat(this.queues[car.from],this.moving.filter(other=>other.target===car.target||other.from===car.target||other.from===car.from||other.target===car.from));
    const front=candidates.filter(other=>other!==car&&other.x>car.x).sort((a,b)=>(a.x-a.length/2)-(b.x-b.length/2))[0];
    const next=this.nextStage(car,car.target),wall=next?.closing===car.target?this.mergeEvent(car,next).gate:Infinity;
    const rear=Math.min(front?front.x-front.length/2:Infinity,wall);
    const comfort=d.strategy==='late'?3.5:car.earlyMerge?2:1.2;
    const adapted=desiredLaneSpeed(d,car.target);
    const distance=Math.max(0,car.gate-car.x-car.length/2-GAP-car.v*drive(car).reaction);
    const speed=Math.min(desiredLaneSpeed(d,car.from),Math.sqrt(adapted**2+2*comfort*distance));
    advanceVehicle(car,dt,speed,rear,rear===wall?0:front?.v??speed,
      {...drive(car),constraints:Number.isFinite(wall)?[{rear:wall,speed:0}]:[]});
  }
  const transitioning=[];
  for(const car of this.moving){if(car.x>=car.end){this.queues[car.target].push(car);this.completedMerges++;}else transitioning.push(car);}
  this.moving=transitioning;
  for(const queue of this.queues){queue.sort((a,b)=>b.x-a.x);while(queue.length&&queue[0].x-queue[0].length/2>this.length)queue.shift();}
}
