import {EARTH_RADIUS as R, MIN_MAP_ZOOM, MAX_MAP_ZOOM, worldPoint, hitTestMotorway, focusCamera} from './map-interaction.js';
export {worldPoint} from './map-interaction.js';
const radians = Math.PI/180;
const intersects = (a, b) => a.x < b.x+b.w && a.x+a.w > b.x && a.y < b.y+b.h && a.y+a.h > b.y;

function pathFor(coordinates, closed = false) {
  const path = new Path2D();
  coordinates.forEach((point, i) => { const p = worldPoint(point); if (i) path.lineTo(...p); else path.moveTo(...p); });
  if (closed) path.closePath();
  return path;
}

export class TrafficMap {
  constructor(canvas, {onScale = () => {}, occlusions = () => [], onSegmentSelect = () => {}} = {}) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d');
    this.background = document.createElement('canvas'); this.backgroundCtx = this.background.getContext('2d');
    this.onScale = onScale; this.occlusions = occlusions; this.onSegmentSelect = onSegmentSelect;
    this.width = 1000; this.height = 650; this.zoom = 1; this.drag = null;
    this.bounds = [worldPoint([8.15, 49.82]), worldPoint([9.12, 50.38])];
    this.resetCenter = [(this.bounds[0][0]+this.bounds[1][0])/2, (this.bounds[0][1]+this.bounds[1][1])/2];
    this.center = [...this.resetCenter]; this.network = []; this.geography = []; this.markers = [];
    this.geographyVisible = true; this.backgroundDirty = true; this.buckets = new Map();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    canvas.addEventListener('wheel', event => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      this.zoomAt(Math.exp(-event.deltaY*.001), [event.clientX-rect.left, event.clientY-rect.top]);
    }, {passive: false});
    canvas.addEventListener('pointerdown', event => {
      if (event.button !== 0 || event.isPrimary === false || this.drag) return;
      this.drag = {pointerId: event.pointerId, start: [event.clientX, event.clientY], last: [event.clientX, event.clientY], moved: false};
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', event => {
      if (!this.drag) {
        canvas.classList.toggle('road-hover', Boolean(this.hitAt(event)));
        return;
      }
      if (this.drag.pointerId !== event.pointerId) return;
      if (!this.drag.moved && Math.hypot(event.clientX-this.drag.start[0], event.clientY-this.drag.start[1]) <= 5) return;
      this.drag.moved = true; canvas.classList.add('dragging');
      this.center[0] -= (event.clientX-this.drag.last[0])/this.scale;
      this.center[1] += (event.clientY-this.drag.last[1])/this.scale;
      this.drag.last = [event.clientX, event.clientY]; this.changed();
    });
    canvas.addEventListener('pointerup', event => {
      if (!this.drag || this.drag.pointerId !== event.pointerId) return;
      const gesture = this.drag;
      this.drag = null; canvas.classList.remove('dragging');
      if (gesture.moved || Math.hypot(event.clientX-gesture.start[0], event.clientY-gesture.start[1]) > 5) return;
      const hit = this.hitAt(event);
      if (hit) this.onSegmentSelect(hit);
    });
    for (const event of ['pointercancel', 'lostpointercapture']) canvas.addEventListener(event, () => {
      this.drag = null; canvas.classList.remove('dragging', 'road-hover');
    });
    canvas.addEventListener('pointerleave', () => canvas.classList.remove('road-hover'));
    this.resize();
  }

  get scale() {
    return .9*Math.min(this.width/(this.bounds[1][0]-this.bounds[0][0]), this.height/(this.bounds[1][1]-this.bounds[0][1]))*this.zoom;
  }
  hitAt(event) {
    const rect = this.canvas.getBoundingClientRect(), x = event.clientX-rect.left, y = event.clientY-rect.top;
    if (x < 0 || y < 0 || x > this.width || y > this.height) return null;
    const point = [this.center[0]+(x-this.width/2)/this.scale, this.center[1]-(y-this.height/2)/this.scale];
    return hitTestMotorway(this.network, point, (event.pointerType === 'touch' ? 12 : 7)/this.scale);
  }
  project(point) {
    const [x, y] = worldPoint(point);
    return [(x-this.center[0])*this.scale+this.width/2, (this.center[1]-y)*this.scale+this.height/2];
  }
  resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    this.width = rect.width; this.height = rect.height; this.ratio = Math.min(2, window.devicePixelRatio || 1);
    for (const canvas of [this.canvas, this.background]) {
      canvas.width = Math.round(this.width*this.ratio); canvas.height = Math.round(this.height*this.ratio);
    }
    this.changed();
  }
  zoomAt(factor, point = [this.width/2, this.height/2]) {
    const previous = this.scale, next = Math.max(MIN_MAP_ZOOM, Math.min(MAX_MAP_ZOOM, this.zoom*factor));
    if (next === this.zoom) return;
    const world = [this.center[0]+(point[0]-this.width/2)/previous, this.center[1]-(point[1]-this.height/2)/previous];
    this.zoom = next;
    this.center = [world[0]-(point[0]-this.width/2)/this.scale, world[1]+(point[1]-this.height/2)/this.scale];
    this.changed();
  }
  reset() { this.zoom = 1; this.center = [...this.resetCenter]; this.changed(); }
  focus(bounds, rightInset = 0) {
    const camera = focusCamera(bounds, {width: this.width, height: this.height, baseScale: this.scale/this.zoom, rightInset});
    this.zoom = camera.zoom; this.center = camera.center; this.changed();
  }
  changed() { this.backgroundDirty = true; this.draw(); }
  setNetwork(segments) {
    this.network = segments.map(segment => {
      const worldGeometry = segment.geometry.map(worldPoint);
      const worldBounds = worldGeometry.reduce((b, p) => [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])],
        [Infinity, Infinity, -Infinity, -Infinity]);
      return {...segment, path: pathFor(segment.geometry), worldGeometry, worldBounds};
    });
    this.setTraffic(new Map());
  }
  setGeography(data) {
    if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features)) throw Error('Ungültige Orientierungsdaten.');
    this.geography = data.features.map(feature => {
      if (feature.geometry.type === 'Point') return feature;
      const polygon = feature.geometry.type === 'Polygon';
      const coordinates = polygon ? feature.geometry.coordinates[0] : feature.geometry.coordinates;
      return {...feature, path: pathFor(coordinates, polygon)};
    });
    this.changed();
  }
  showGeography(visible) { this.geographyVisible = visible; this.changed(); }
  setTraffic(states, markers = [], selectedLines = []) {
    this.markers = markers;
    this.buckets = new Map();
    const styles = {selected: ['#fbbf24', 4], unknown: ['#64748b', 1.5], jam: ['#f16b66', 2.4], busy: ['#f5ba55', 1.9], free: ['#48c9a0', 1.6]};
    for (const segment of this.network) {
      const state = states.get(segment.id);
      const key = !state ? 'unknown' : state.congested ? 'jam' : state.load > .75 ? 'busy' : 'free';
      if (!this.buckets.has(key)) this.buckets.set(key, {path: new Path2D(), style: styles[key]});
      this.buckets.get(key).path.addPath(segment.path);
    }
    if (selectedLines.length) {
      const path = new Path2D();
      for (const line of selectedLines) line.forEach((point, i) => { if (i) path.lineTo(...point); else path.moveTo(...point); });
      this.buckets.set('selected', {path, style: styles.selected});
    }
    this.draw();
  }
  transform(ctx) {
    const s = this.scale, d = this.ratio;
    ctx.setTransform(d*s, 0, 0, -d*s, d*(this.width/2-this.center[0]*s), d*(this.height/2+this.center[1]*s));
  }
  drawBackground() {
    const ctx = this.backgroundCtx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#101b28'; ctx.fillRect(0, 0, this.background.width, this.background.height);
    if (!this.geographyVisible) return;
    this.transform(ctx);
    const layers = [['forest', '#48c9a017'], ['urban', '#a7bacb10'], ['water', '#8fd8ff28']];
    for (const [kind, fill] of layers) {
      ctx.fillStyle = fill;
      for (const feature of this.geography) if (feature.properties.kind === kind && feature.path) ctx.fill(feature.path);
    }
    ctx.strokeStyle = '#8fd8ff80'; ctx.lineWidth = 2/this.scale; ctx.lineJoin = 'round';
    for (const feature of this.geography) if (feature.properties.kind === 'river' && feature.path) {
      ctx.lineWidth = (['Main', 'Rhein'].includes(feature.properties.name) ? 4 : 1.5)/this.scale;
      ctx.stroke(feature.path);
    }
  }
  drawLabels(ctx) {
    const occupied = this.occlusions(), visible = p => p[0] > 24 && p[0] < this.width-24 && p[1] > 24 && p[1] < this.height-24;
    const text = (value, point, {font = '12px system-ui', color = '#a7bacb', dot = false, peak = false} = {}) => {
      if (!visible(point)) return false;
      ctx.font = font;
      const width = ctx.measureText(value).width;
      const candidates = [[point[0]+7, point[1]-12], [point[0]-width-12, point[1]-12],
        [point[0]-width/2, point[1]-31], [point[0]-width/2, point[1]+10]];
      const rect = candidates.map(([x, y]) => ({x, y, w: width+6, h: 19}))
        .find(box => box.x > 5 && box.x+box.w < this.width-5 && box.y > 5 && box.y+box.h < this.height-5
          && !occupied.some(other => intersects(box, other)));
      if (!rect) return false;
      occupied.push(rect);
      if (dot) { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(point[0], point[1], 2.5, 0, Math.PI*2); ctx.fill(); }
      if (peak) {
        ctx.strokeStyle = color; ctx.lineWidth = 1.2; ctx.beginPath();
        ctx.moveTo(point[0], point[1]-4); ctx.lineTo(point[0]-3.5, point[1]+3);
        ctx.lineTo(point[0]+3.5, point[1]+3); ctx.closePath(); ctx.stroke();
      }
      ctx.strokeStyle = '#101b28'; ctx.lineWidth = 4; ctx.lineJoin = 'round';
      ctx.strokeText(value, rect.x+2, rect.y+14); ctx.fillStyle = color; ctx.fillText(value, rect.x+2, rect.y+14);
      return true;
    };
    if (this.geographyVisible) {
      const places = this.geography.filter(f => f.properties.kind === 'place').sort((a, b) =>
        (b.properties.place === 'city')-(a.properties.place === 'city') || b.properties.population-a.properties.population);
      let drawn = 0;
      for (const feature of places) {
        if (drawn >= (this.zoom < 1.5 ? 22 : 55)) break;
        const city = feature.properties.place === 'city';
        if (text(feature.properties.name, this.project(feature.geometry.coordinates),
          {font: city ? '600 14px system-ui' : '12px system-ui', color: city ? '#e5edf5' : '#a7bacb', dot: true})) drawn++;
      }
      const peaks = this.geography.filter(f => f.properties.kind === 'peak').sort((a, b) => b.properties.elevation-a.properties.elevation);
      let peaksDrawn = 0;
      for (const feature of peaks) {
        if (peaksDrawn >= (this.zoom < 1.5 ? 4 : 12)) break;
        if (text(`${feature.properties.name} · ${Math.round(feature.properties.elevation)} m`, this.project(feature.geometry.coordinates),
          {font: '11px system-ui', peak: true})) peaksDrawn++;
      }
      const rivers = new Map(), primaryRivers = ['Main', 'Rhein', 'Nidda', 'Kinzig', 'Wetter', 'Nahe'];
      for (const feature of this.geography.filter(f => f.properties.kind === 'river')) {
        const name = feature.properties.name;
        if (!name || (this.zoom < 1.7 && !primaryRivers.includes(name))) continue;
        if (!rivers.has(name)) rivers.set(name, []);
        const coordinates = feature.geometry.coordinates;
        for (const index of [Math.floor(coordinates.length/2), 0, coordinates.length-1]) {
          const point = this.project(coordinates[index]);
          if (visible(point)) rivers.get(name).push(point);
        }
      }
      let riversDrawn = 0;
      for (const [name, points] of [...rivers].sort((a, b) => {
        const rank = name => primaryRivers.includes(name) ? primaryRivers.indexOf(name) : 100;
        return rank(a[0])-rank(b[0]);
      })) {
        if (riversDrawn >= 16) break;
        points.sort((a, b) => Math.hypot(a[0]-this.width/2, a[1]-this.height/2)-Math.hypot(b[0]-this.width/2, b[1]-this.height/2));
        for (const point of points) {
          if (text(name, point, {font: 'italic 12px system-ui', color: '#8fd8ff'})) { riversDrawn++; break; }
        }
      }
    }
    const candidates = new Map();
    for (const segment of this.network) {
      if (segment.kind !== 'motorway') continue;
      const road = segment.road.replace(/\s/g, '');
      if (!/^A\d+$/.test(road)) continue;
      const [a, b] = segment.geometry, p = this.project([(a[0]+b[0])/2, (a[1]+b[1])/2]);
      if (!visible(p)) continue;
      if (!candidates.has(road)) candidates.set(road, []);
      candidates.get(road).push(p);
    }
    for (const [road, points] of candidates) {
      points.sort((a, b) => Math.hypot(a[0]-this.width/2, a[1]-this.height/2)-Math.hypot(b[0]-this.width/2, b[1]-this.height/2));
      ctx.font = '600 11px system-ui';
      const width = ctx.measureText(road).width+14;
      for (const point of points) {
        const rect = {x: point[0]-width/2, y: point[1]-10, w: width, h: 20};
        if (occupied.some(other => intersects(rect, other))) continue;
        occupied.push(rect); ctx.fillStyle = '#192a3b'; ctx.strokeStyle = '#597287'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.roundRect(rect.x, rect.y, rect.w, rect.h, 4); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#e5edf5'; ctx.fillText(road, rect.x+7, rect.y+14); break;
      }
    }
  }
  draw() {
    if (!this.ratio || this.frame) return;
    this.frame = requestAnimationFrame(() => { this.frame = null; this.paint(); });
  }
  paint() {
    const ctx = this.ctx;
    if (this.backgroundDirty) { this.drawBackground(); this.backgroundDirty = false; }
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(this.background, 0, 0);
    this.transform(ctx); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const key of ['unknown', 'free', 'busy', 'jam', 'selected']) {
      const bucket = this.buckets.get(key);
      if (!bucket) continue;
      ctx.strokeStyle = bucket.style[0]; ctx.lineWidth = bucket.style[1]/this.scale; ctx.stroke(bucket.path);
    }
    ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    for (const marker of this.markers) {
      const [x, y] = this.project([marker.lon, marker.lat]);
      ctx.fillStyle = marker.available ? '#8fd8ff' : '#fbbf24';
      ctx.beginPath(); ctx.arc(x, y, 2.5, 0, Math.PI*2); ctx.fill();
    }
    this.drawLabels(ctx);
    const latitude = (2*Math.atan(Math.exp(this.center[1]/R))-Math.PI/2)/radians;
    const metresPerPixel = Math.cos(latitude*radians)/this.scale, target = metresPerPixel*110;
    const magnitude = 10**Math.floor(Math.log10(target));
    const metres = [1, 2, 5, 10].map(n => n*magnitude).filter(n => n <= target).at(-1);
    this.onScale({pixels: metres/metresPerPixel, label: metres >= 1000 ? `${metres/1000} km` : `${metres} m`,
      zoom: this.zoom, minZoom: MIN_MAP_ZOOM, maxZoom: MAX_MAP_ZOOM});
  }
}
