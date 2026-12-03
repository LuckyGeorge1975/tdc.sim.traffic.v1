export const EARTH_RADIUS = 6378137;
export const MIN_MAP_ZOOM = .5;
export const MAX_MAP_ZOOM = 12;
const radians = Math.PI/180;
export const worldPoint = ([lon, lat]) => [EARTH_RADIUS*lon*radians,
  EARTH_RADIUS*Math.log(Math.tan(Math.PI/4+Math.max(-85, Math.min(85, lat))*radians/2))];

const length = (a, b) => Math.hypot(b[0]-a[0], b[1]-a[1]);

export function nearestOnLine(point, points) {
  const total = points.slice(1).reduce((sum, p, i) => sum+length(points[i], p), 0);
  if (!total) return null;
  let best = null, before = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i-1], b = points[i], dx = b[0]-a[0], dy = b[1]-a[1], size = length(a, b);
    if (!size) continue;
    const t = Math.max(0, Math.min(1, ((point[0]-a[0])*dx+(point[1]-a[1])*dy)/(size*size)));
    const closest = [a[0]+t*dx, a[1]+t*dy], distance = length(point, closest);
    if (!best || distance < best.distance) best = {distance, fraction: (before+t*size)/total, point: closest};
    before += size;
  }
  return best;
}

export function hitTestMotorway(segments, point, tolerance) {
  let best = null;
  for (const segment of segments) {
    if (segment.kind !== 'motorway') continue;
    const b = segment.worldBounds;
    if (b && (point[0] < b[0]-tolerance || point[0] > b[2]+tolerance || point[1] < b[1]-tolerance || point[1] > b[3]+tolerance)) continue;
    const hit = nearestOnLine(point, segment.worldGeometry || segment.geometry.map(worldPoint));
    if (hit && hit.distance <= tolerance && (!best || hit.distance < best.distance)) best = {...hit, segmentId: segment.id};
  }
  return best;
}

export function cellAtFraction(parts, fraction) {
  if (!parts?.length || !Number.isFinite(fraction)) return null;
  const t = Math.max(0, Math.min(1, fraction));
  let end = 0;
  for (const part of parts) {
    end += part.weight;
    if (t < end || part === parts.at(-1)) return part.cell;
  }
  return null;
}

export function sliceLine(points, from, to) {
  const lengths = points.slice(1).map((point, i) => length(points[i], point));
  const total = lengths.reduce((a, b) => a+b, 0), start = Math.max(0, from)*total, end = Math.min(1, to)*total;
  if (!total || end <= start) return [];
  const result = [];
  let offset = 0;
  for (let i = 0; i < lengths.length; i++) {
    const size = lengths[i], low = Math.max(start, offset), high = Math.min(end, offset+size);
    if (size && high > low) {
      const a = points[i], b = points[i+1];
      const at = distance => [a[0]+(b[0]-a[0])*(distance-offset)/size, a[1]+(b[1]-a[1])*(distance-offset)/size];
      if (!result.length) result.push(at(low));
      result.push(at(high));
    }
    offset += size;
  }
  return result;
}

export function sectionGeometry(segments, locations) {
  const sections = new Map();
  for (const segment of segments) {
    const points = segment.geometry.map(worldPoint);
    let start = 0;
    for (const part of locations[segment.id] || []) {
      const line = sliceLine(points, start, start+part.weight);
      start += part.weight;
      if (line.length < 2) continue;
      if (!sections.has(part.cell)) sections.set(part.cell, {lines: [], bounds: [Infinity, Infinity, -Infinity, -Infinity], dx: 0, dy: 0});
      const section = sections.get(part.cell);
      section.lines.push(line);
      section.dx += line.at(-1)[0]-line[0][0]; section.dy += line.at(-1)[1]-line[0][1];
      for (const [x, y] of line) {
        section.bounds[0] = Math.min(section.bounds[0], x); section.bounds[1] = Math.min(section.bounds[1], y);
        section.bounds[2] = Math.max(section.bounds[2], x); section.bounds[3] = Math.max(section.bounds[3], y);
      }
    }
  }
  return sections;
}

export function focusCamera(bounds, {width, height, baseScale, rightInset = 0}) {
  const padding = Math.min(60, width*.1, height*.15), available = Math.max(100, width-rightInset);
  const fit = Math.min(Math.max(60, available-2*padding)/Math.max(100, bounds[2]-bounds[0]),
    Math.max(60, height-2*padding)/Math.max(100, bounds[3]-bounds[1]));
  const zoom = Math.max(MIN_MAP_ZOOM, Math.min(MAX_MAP_ZOOM, fit/baseScale)), scale = baseScale*zoom;
  return {zoom, center: [(bounds[0]+bounds[2])/2+(width-available)/2/scale, (bounds[1]+bounds[3])/2]};
}
