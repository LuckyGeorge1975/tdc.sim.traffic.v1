export const PREPARED_VERSION = 1;
const arrays = ['n', 'heavy', 'queue', 'heavyQueue', 'minuteOut', 'lastOut'];
const scalars = ['time', 'minuteSeconds', 'generated', 'exited', 'initialVehicles', 'generatedPCE', 'exitedPCE', 'initialPCE'];
const magic = 0x544c4350;

export function packCheckpoints(frames, cells, sources, startMinute) {
  const stride = cells*4+sources*2+scalars.length;
  const buffer = new ArrayBuffer(24+frames.length*stride*8), header = new DataView(buffer);
  [magic, PREPARED_VERSION, cells, sources, startMinute, frames.length].forEach((n, i) => header.setUint32(i*4, n, true));
  const values = new Float64Array(buffer, 24);
  let offset = 0;
  for (const frame of frames) {
    for (const key of arrays) { values.set(frame[key], offset); offset += frame[key].length; }
    for (const key of scalars) values[offset++] = frame[key];
  }
  return buffer;
}

export function unpackCheckpoint(buffer, minute, cells, sources) {
  if (buffer.byteLength < 24) throw Error('Unvollständige vorberechnete Daten.');
  const header = new DataView(buffer), read = i => header.getUint32(i*4, true);
  const start = read(4), count = read(5), stride = cells*4+sources*2+scalars.length;
  if (read(0) !== magic || read(1) !== PREPARED_VERSION || read(2) !== cells || read(3) !== sources
    || !Number.isInteger(minute) || minute < start || minute >= start+count
    || buffer.byteLength !== 24+count*stride*8) throw Error('Vorberechnete Daten passen nicht zum Netz oder zur Tageszeit.');
  let offset = (minute-start)*stride;
  const values = new Float64Array(buffer, 24), result = {};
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
