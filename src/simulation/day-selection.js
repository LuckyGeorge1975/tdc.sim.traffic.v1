export const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const profileDay = index => index < 5 ? 'weekday' : index === 5 ? 'saturday' : 'sunday';

export function dayWeights(selected) {
  const days = [...new Set(selected)].sort((a, b) => a-b);
  if (!days.length || days.some(d => !Number.isInteger(d) || d < 0 || d > 6)) throw Error('Mindestens einen gültigen Wochentag auswählen.');
  const counts = new Map();
  for (const day of days) counts.set(profileDay(day), (counts.get(profileDay(day)) || 0)+1);
  return [...counts].map(([day, count]) => ({day, weight: count/days.length}));
}

export function dayLabel(selected) {
  const days = [...selected].sort((a, b) => a-b);
  return days.join(',') === '0,1,2,3,4' ? 'Mo–Fr' : days.map(d => WEEKDAYS[d]).join(', ');
}

export function meanObservation(direction, weights, hour) {
  const values = weights.map(({day, weight}) => ({value: direction.profiles?.[day]?.[Math.floor(hour)], weight}));
  if (values.some(({value}) => value?.vehicles == null)) return null;
  if (values.length === 1) return values[0].value;
  const vehicles = values.reduce((sum, {value, weight}) => sum+value.vehicles*weight, 0);
  const methods = new Set(values.map(({value}) => value.heavyMethod));
  const heavyShare = methods.size === 1 && values.every(({value}) => value.heavyShare != null)
    ? vehicles ? values.reduce((sum, {value, weight}) => sum+value.vehicles*value.heavyShare*weight, 0)/vehicles
      : values.reduce((sum, {value, weight}) => sum+value.heavyShare*weight, 0) : null;
  return {...values[0].value, vehicles, heavyShare,
    samples: values.reduce((sum, {value}) => sum+(value.samples || 0), 0),
    heavySamples: values.reduce((sum, {value}) => sum+(value.heavySamples || 0), 0)};
}

export function meanSnapshots(entries) {
  if (entries.length === 1) return entries[0].snapshot;
  const first = entries[0].snapshot;
  if (entries.some(({snapshot}) => snapshot.time !== first.time || snapshot.contents.length !== first.contents.length)) throw Error('Tagesverläufe passen nicht zusammen.');
  const result = {time: first.time};
  for (const key of ['density', 'load', 'queue', 'flow', 'contents', 'heavy', 'inflow']) {
    if (!first[key]) continue;
    result[key] = Float64Array.from(first[key], (_, i) => entries.reduce((sum, {snapshot, weight}) => sum+snapshot[key][i]*weight, 0));
  }
  result.supported = Uint8Array.from(first.supported, (_, i) => Number(entries.some(({snapshot}) => snapshot.supported[i])));
  for (const key of ['totals', 'sourceCoverage']) result[key] = Object.fromEntries(Object.keys(first[key]).map(field =>
    [field, entries.reduce((sum, {snapshot, weight}) => sum+snapshot[key][field]*weight, 0)]));
  result.calibration = entries.every(({snapshot}) => snapshot.calibration) ? {
    ...first.calibration,
    hourlyRelativeError: Array.from({length: 24}, (_, h) => entries.every(({snapshot}) => snapshot.calibration.hourlyRelativeError[h] != null)
      ? entries.reduce((sum, {snapshot, weight}) => sum+snapshot.calibration.hourlyRelativeError[h]*weight, 0) : null),
  } : null;
  return result;
}

export function laneChoices(cell) {
  const maximum = cell.maxLanes ?? cell.lanes;
  return Array.from({length: maximum+1}, (_, open) => ({open,
    label: open === 0 ? '0 = Vollsperrung' : `${open}${open > cell.lanes ? ' (optional)' : ''}`}));
}
