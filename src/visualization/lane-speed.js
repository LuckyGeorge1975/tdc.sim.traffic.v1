// Display assumptions only; these values never enter the network solver.
export function laneSpeedKmh(index, {regular, freeSpeed = 130/3.6}) {
  const number = Math.max(1,regular-index);
  return Math.min(number === 1 ? 90 : number === 2 ? 110 : 130,freeSpeed*3.6);
}
export const desiredLaneSpeed = (data,index) => Math.max(0,laneSpeedKmh(index,data)/3.6);
