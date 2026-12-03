export function timeSeconds(value, endOfDay = false) {
  if (endOfDay && value === '24:00') return 86400;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw Error('Uhrzeit als HH:MM angeben; 24:00 ist nur als Sperrende erlaubt.');
  const [hours,minutes] = value.split(':').map(Number);
  return hours*3600+minutes*60;
}
