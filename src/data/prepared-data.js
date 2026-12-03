export const PREPARED_VERSION = 2;
const arrays = ['n', 'heavy', 'queue', 'heavyQueue', 'minuteOut', 'lastOut', 'minuteIn', 'lastIn'];
const scalars = ['time', 'minuteSeconds', 'generated', 'exited', 'initialVehicles', 'generatedPCE', 'exitedPCE', 'initialPCE', 'systemVehicleSeconds'];
const magic = 0x544c4350;

export function packCheckpoints(frames, cells, sources, startMinute, intervalMinutes = 1) {
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < 1) throw Error('Ungültiger Checkpoint-Abstand.');
  const stride = cells*6+sources*2+scalars.length;
  const buffer = new ArrayBuffer(32+frames.length*stride*8), header = new DataView(buffer);
  [magic, PREPARED_VERSION, cells, sources, startMinute, frames.length, intervalMinutes, 0].forEach((n, i) => header.setUint32(i*4, n, true));
  const values = new Float64Array(buffer, 32);
  let offset = 0;
  for (const frame of frames) {
    for (const key of arrays) { values.set(frame[key], offset); offset += frame[key].length; }
    for (const key of scalars) values[offset++] = frame[key];
  }
  return buffer;
}

export function unpackCheckpoint(buffer, minute, cells, sources) {
  if (buffer.byteLength < 32) throw Error('Unvollständige vorberechnete Daten.');
  const header = new DataView(buffer), read = i => header.getUint32(i*4, true);
  const start = read(4), count = read(5), interval = read(6), stride = cells*6+sources*2+scalars.length;
  if (read(0) !== magic || read(1) !== PREPARED_VERSION || read(2) !== cells || read(3) !== sources
    || !interval || !Number.isInteger(minute) || minute < start || minute >= start+count*interval
    || (minute-start)%interval || buffer.byteLength !== 32+count*stride*8) throw Error('Vorberechnete Daten passen nicht zum Netz oder zur Tageszeit.');
  let offset = (minute-start)/interval*stride;
  const values = new Float64Array(buffer, 32), result = {};
  for (const key of arrays) {
    const size = key === 'queue' || key === 'heavyQueue' ? sources : cells;
    result[key] = values.subarray(offset, offset+size); offset += size;
  }
  for (const key of scalars) result[key] = values[offset++];
  if (result.time !== minute*60) throw Error('Falscher Zeitpunkt in vorberechneten Daten.');
  return result;
}

export async function fetchGzip(url, json = false) {
  const response = await fetch(url);
  if (!response.ok) throw Error(`Vorbereitete Daten fehlen (HTTP ${response.status}). Bitte npm run prepare ausführen.`);
  if (!response.body || typeof DecompressionStream === 'undefined') throw Error('Dieser Browser unterstützt keine komprimierten Simulationsdaten. Bitte einen aktuellen Browser verwenden.');
  const decoded = new Response(response.body.pipeThrough(new DecompressionStream('gzip')));
  return json ? decoded.json() : decoded.arrayBuffer();
}
