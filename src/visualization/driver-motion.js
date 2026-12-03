export const BRAKE = 4, GAP = 2, HEADWAY = 1;

export function safeSpeed(vehicle,dt,rear,leaderSpeed) {
  const gap = Math.max(0,rear-vehicle.length/2-GAP-vehicle.x), response = dt/2;
  return Math.max(0,-BRAKE*response+Math.sqrt(Math.max(0,(BRAKE*response)**2+leaderSpeed**2+2*BRAKE*gap-BRAKE*dt*vehicle.v)));
}

// Delayed car-following command, with finite acceleration, jerk and an immediate
// collision-avoidance envelope. Parameters are illustrative, not calibrated.
export function advanceVehicle(vehicle,dt,desired,rear=Infinity,leaderSpeed=0,{time,comfort=1.5,jerk=2,reaction=.7,constraints=[]}={}) {
  time ??= (vehicle.motionTime ?? 0)+dt;vehicle.motionTime=time;
  const acceleration = vehicle.truck ? .8 : 1.5;
  const gap = Math.max(0,rear-vehicle.length/2-GAP-vehicle.x);
  const closing = vehicle.v-leaderSpeed;
  const wantedGap = GAP+vehicle.v*1.2+Math.max(0,vehicle.v*closing/(2*Math.sqrt(acceleration*comfort)));
  const raw = acceleration*(1-(vehicle.v/Math.max(.1,desired))**4-(Number.isFinite(gap) ? (wantedGap/Math.max(.1,gap+GAP))**2 : 0));
  const command = Math.max(-BRAKE,Math.min(acceleration,raw));
  const history = vehicle.commands ??= [];
  history.push({time,command});
  while(history.length>1&&history[1].time<=time-reaction)history.shift();
  const perceived = history[0].time<=time-reaction ? history[0].command : 0;
  // The driver can anticipate the planned lane speed; responses to a leader's
  // changing motion arrive through the delayed command history.
  const tracking = Math.max(-BRAKE,Math.min(acceleration,(desired-vehicle.v)/.35));
  const requested = Math.min(perceived,tracking);
  const previous = vehicle.acceleration ?? 0;
  const applied = Math.max(previous-jerk*dt,Math.min(previous+jerk*dt,requested));
  let safe = Number.isFinite(gap) ? safeSpeed(vehicle,dt,rear,leaderSpeed) : Infinity;
  for(const constraint of constraints)safe=Math.min(safe,safeSpeed(vehicle,dt,constraint.rear,constraint.speed));
  let next = Math.max(0,vehicle.v-BRAKE*dt,Math.min(vehicle.v+applied*dt,safe));
  let travel = (vehicle.v+next)/2*dt;
  if(travel>gap){travel=gap;next=Math.max(0,Math.min(next,gap/dt));}
  vehicle.acceleration=(next-vehicle.v)/dt;vehicle.braking=vehicle.acceleration<-.3;
  vehicle.x+=travel;vehicle.v=next;
}
