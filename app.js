import {TrafficMap} from './traffic-map.js';
import {cellAtFraction} from './map-interaction.js';
import {fetchGzip, PREPARED_VERSION} from './prepared-data.js';
import {dayWeights, dayLabel, meanObservation, laneChoices} from './day-selection.js';

const $ = id => document.getElementById(id);
const nf = new Intl.NumberFormat('de-DE', {maximumFractionDigits: 0});
const decimal = new Intl.NumberFormat('de-DE', {maximumFractionDigits: 1});
const format = value => value === null || value === undefined ? '—' : nf.format(value);
const canvas = $('map');
let net = [], stations = [], directions = new Map(), bast = null, networkStamp = '', loadingError = '';
let graph = null, worker = null, ready = false, requestId = 0, snapshot = null, activeRestriction = null;
let localStates = new Map();
const closureCells = new Map();
const optionByCell = new Map();
let sections = new Map();
const selectedDays = new Set([0, 1, 2, 3, 4]);
let laneCell = null;
const clock = seconds => String(Math.floor(seconds/3600)).padStart(2, '0')+':'+String(Math.floor(seconds/60)%60).padStart(2, '0');

const mapView = new TrafficMap(canvas, {
  onScale: ({pixels, label, zoom, minZoom, maxZoom}) => {
    $('scale-label').textContent = label; $('scale-line').style.width = pixels+'px';
    canvas.dataset.zoom = String(zoom);
    $('zoom-in').disabled = zoom >= maxZoom;
    $('zoom-out').disabled = zoom <= minZoom;
    $('zoom-in').title = zoom >= maxZoom ? 'Maximale Vergrößerung erreicht (12×)' : 'Vergrößern';
  },
  onSegmentSelect: hit => {
    if (!graph) return;
    const cell = cellAtFraction(graph.locations[hit.segmentId], hit.fraction);
    const current = $('bottleneck').value;
    const value = closureCells.get(current) === cell ? current : optionByCell.get(cell);
    if (!value) return;
    if (!matchMedia('(max-width:760px)').matches) showOptions(true);
    if (value === current) { focusSelectedSection(); draw(); return; }
    $('bottleneck').value = value;
    $('bottleneck').dispatchEvent(new Event('input', {bubbles: true}));
  },
  occlusions: () => {
    const canvasRect = canvas.getBoundingClientRect();
    return [...document.querySelectorAll('.map-tools,.options-panel,.toggle-options,.map-legend,.map-scale,.north')]
      .filter(element => !element.hidden).map(element => element.getBoundingClientRect()).filter(rect => rect.width && rect.height)
      .map(rect => ({x: rect.left-canvasRect.left, y: rect.top-canvasRect.top, w: rect.width, h: rect.height}));
  },
});

function showOptions(open, remember = false) {
  const panel = $('options-panel'), toggle = $('toggle-options');
  if (!open && panel.contains(document.activeElement)) toggle.focus();
  panel.hidden = !open; toggle.setAttribute('aria-expanded', String(open));
  toggle.setAttribute('aria-label', open ? 'Optionen ausblenden' : 'Optionen anzeigen');
  toggle.textContent = open ? 'Ausblenden ›' : '‹ Optionen';
  if (remember) try { localStorage.setItem('traffic-lab-options', String(open)); } catch {}
  mapView.draw();
}
let initialOptions = !matchMedia('(max-width:760px)').matches;
if (initialOptions) try { initialOptions = localStorage.getItem('traffic-lab-options') !== 'false'; } catch {}
showOptions(initialOptions);
$('toggle-options').addEventListener('click', () => showOptions($('options-panel').hidden, true));
$('zoom-in').addEventListener('click', () => mapView.zoomAt(1.35));
$('zoom-out').addEventListener('click', () => mapView.zoomAt(1/1.35));
$('reset-view').addEventListener('click', () => mapView.reset());
$('show-geography').addEventListener('input', () => mapView.showGeography($('show-geography').checked));

function focusSelectedSection() {
  const section = sections.get(closureCells.get($('bottleneck').value));
  if (!section) return;
  const narrow = matchMedia('(max-width:760px)').matches;
  if (narrow) showOptions(false);
  const panel = $('options-panel');
  const rightInset = panel.hidden ? 0 : panel.getBoundingClientRect().width+24;
  mapView.focus(section.bounds, rightInset);
}

function draw() {
  const hour = +$('time').value/60, weights = dayWeights(selectedDays);
  const markers = $('source').value !== 'bast' ? [] : stations.map(station => ({...station,
    available: station.directions.some(d => {
      const direction = directions.get(`${station.id}-R${d.direction}`);
      return direction?.segmentId && meanObservation(direction, weights, hour)?.vehicles != null;
    }),
  }));
  const selected = sections.get(closureCells.get($('bottleneck').value));
  mapView.setTraffic(localStates, markers, selected?.lines ?? []);
}

function appendRow(values, detail = '') {
  const tr = document.createElement('tr');
  if (detail) tr.title = detail;
  for (const value of values) {
    const td = document.createElement('td'); td.textContent = value; tr.append(td);
  }
  return tr;
}

function primaryCell(segmentId) {
  const parts = graph?.locations[segmentId];
  return parts?.reduce((a, b) => a.weight >= b.weight ? a : b)?.cell;
}

function renderMeasurementsOnly() {
  const hour = +$('time').value/60;
  $('clock').textContent = clock(hour*3600);
  $('data-tag').textContent = `BASt ${bast.year} · Messwerte ohne Netzsimulation`;
  $('table-title').textContent = 'BASt-Messwerte · Netzberechnung ohne OSM nicht verfügbar';
  for (const id of ['flow', 'queue', 'over']) $(id).textContent = '—';
  $('rows').replaceChildren(...[...directions.values()].map(direction => {
    const obs = meanObservation(direction, dayWeights(selectedDays), hour);
    return appendRow([`${direction.road} · ${direction.name} (R${direction.direction})`, '—', format(obs?.vehicles), '—', '—', format(obs?.samples)]);
  }));
}

function render() {
  const hour = +$('time').value/60, weights = dayWeights(selectedDays), empirical = $('source').value === 'bast' && bast;
  $('clock').textContent = clock(hour*3600);
  const label = dayLabel(selectedDays);
  $('results-title').textContent = `Simulationsergebnisse · ${selectedDays.size > 1 ? 'Durchschnitt ' : ''}${label}`;
  $('day-summary').textContent = `${label} ausgewählt · ${selectedDays.size > 1 ? 'Durchschnitt aus '+selectedDays.size+' Tagen' : 'ein Tag'}`;
  $('day-note').textContent = empirical ? 'BASt: Mo–Fr teilen ein gemeinsames Profil; Sa und So/Feiertage haben eigene Profile.'
    : 'Die synthetischen Profile sind an allen Wochentagen gleich.';
  $('data-tag').textContent = empirical ? `BASt ${bast.year} · Netzsimulation` : 'Synthetische Netzsimulation';
  $('subtitle').textContent = 'Autobahnverkehr · Verkehrsströme und Rückstau im verbundenen Netz';
  $('station-legend').hidden = !empirical;
  if (!snapshot) {
    for (const id of ['flow', 'queue', 'over']) $(id).textContent = '…';
    $('balance').textContent = '';
    $('rows').replaceChildren();
    localStates.clear(); draw(); return;
  }
  localStates = new Map();
  for (const segment of net) {
    const parts = graph.locations[segment.id];
    if (!parts?.some(p => snapshot.supported?.[p.cell] || snapshot.contents[p.cell] > 1e-8)) continue;
    localStates.set(segment.id, {
      congested: parts.some(p => snapshot.queue[p.cell] > .1),
      load: parts.reduce((sum, p) => sum+snapshot.load[p.cell]*p.weight, 0),
    });
  }
  const totals = snapshot.totals;
  $('flow').textContent = format(totals.vehicles);
  $('queue').textContent = format(totals.waiting+totals.outside);
  $('over').textContent = decimal.format(totals.jamLength/1000)+' km';
  $('coverage-label').textContent = `Davon ${format(totals.outside)} vor den Netzeinfahrten`;
  $('balance').textContent = `Fahrzeugbilanz seit 00:00: ${format(totals.generated)} angefordert = `
    + `${format(totals.exited)} ausgefahren + ${format(totals.vehicles)} im Netz + ${format(totals.outside)} vor Einfahrten. `
    + `Rechenabweichung: ${totals.balanceError.toExponential(1)} Fahrzeuge.`;
  $('status').textContent = `OSM: ${format(net.length)} Segmente · ${format(graph.cells.length)} Rechenabschnitte · `
    + `Stand ${networkStamp} · ${decimal.format(snapshot.sourceCoverage.assigned)}/${snapshot.sourceCoverage.total} Randzuflüsse mit Profil (Tagesmittel); `
    + `${decimal.format(snapshot.sourceCoverage.missing)} für diese Stunde ohne Messgrundlage (Nullzufluss angenommen). ${loadingError}`;
  if (snapshot.calibration) {
    const error = snapshot.calibration.hourlyRelativeError[Math.floor(hour)];
    $('status').textContent += ` Randzuflüsse gemeinsam angenähert; Abweichung der freien Verkehrsverteilung zu Messwerten: ${error == null ? 'unbekannt' : decimal.format(error*100)+' %'}.`;
  }
  const rows = [];
  if (empirical) {
    $('table-title').textContent = 'BASt-Messwerte und Netzsimulation';
    $('input-heading').textContent = 'Messmittel/h'; $('sample-heading').textContent = 'Gültige Stunden';
    const values = [...directions.values()].map(direction => ({direction, cell: primaryCell(direction.segmentId),
      observation: meanObservation(direction, weights, hour)}));
    values.sort((a, b) => (snapshot.queue[b.cell] ?? -1)-(snapshot.queue[a.cell] ?? -1) || a.direction.id.localeCompare(b.direction.id));
    for (const {direction, observation, cell} of values) {
      const heavy = observation?.heavyShare;
      rows.push(appendRow([
        `${direction.road} · ${direction.name} → ${direction.destination || direction.compass} (R${direction.direction})`,
        heavy == null ? '—' : `${format(100*heavy)} % ${observation.heavyMethod === 'sv' ? 'SV' : 'Lkw-Gr.'}`,
        format(observation?.vehicles), format(cell === undefined ? null : snapshot.flow[cell]),
        format(cell === undefined ? null : snapshot.queue[cell]), format(observation?.samples ?? 0),
      ], `${direction.stationId} · ${cell === undefined ? 'keine Netzzuordnung' : 'Rechenabschnitt '+(cell+1)} · `
        + `Schwerverkehr aus ${format(observation?.heavySamples ?? 0)} gepaarten Stunden. `
        + 'Modellabfluss: letzte Simulationsminute. Stauanteil: Fahrzeuge oberhalb kritischer Dichte im zugeordneten Abschnitt.'));
    }
    $('quality').textContent = `Tagesauswahl: ${label}. ${format(stations.length)} Zählstellen · `
      + `${values.filter(v => v.observation?.vehicles != null).length}/${values.length} Richtungen mit Messwert für diese Stunde. `
      + `Messmittel: Stunde ab ${clock(Math.floor(hour)*3600)}; Netzabfluss: letzte Minute vor ${clock(hour*3600)}. `
      + 'Messungen werden mit dem weitergereichten Netzverkehr verglichen; interne Zählstellen erzeugen keine zusätzlichen Fahrzeuge. '
      + 'Abweichungen zeigen auch die vereinfachten Randzuflüsse und Abbiegeanteile. „—“ bedeutet fehlende Messdaten.';
  } else {
    $('table-title').textContent = 'Netzabschnitte nach Rückstau · erste 100';
    $('input-heading').textContent = 'Fahrzeuge'; $('sample-heading').textContent = 'Belegung';
    const cells = graph.cells.filter(c => snapshot.supported?.[c.id] || snapshot.contents[c.id] > 1e-8)
      .sort((a, b) => snapshot.queue[b.id]-snapshot.queue[a.id] || snapshot.load[b.id]-snapshot.load[a.id]).slice(0, 100);
    for (const cell of cells) {
      const n = snapshot.contents[cell.id], heavy = snapshot.heavy[cell.id], vehicles = n-heavy;
      rows.push(appendRow([`${cell.road || 'Rampe'} · Abschnitt ${cell.id+1}`, vehicles > 0 ? `${format(100*heavy/vehicles)} %` : '—',
        format(vehicles), format(snapshot.flow[cell.id]), format(snapshot.queue[cell.id]), `${format(100*snapshot.density[cell.id])} %`]));
    }
    $('quality').textContent = 'Synthetische Profile schätzen ausschließlich die Netzeinfahrten. Die weitere Verteilung und Staubildung berechnet das verbundene Netzmodell.';
  }
  $('rows').replaceChildren(...rows);
  draw();
}

function syncLaneChoices() {
  const id = closureCells.get($('bottleneck').value), cell = graph?.cells[id];
  if (!cell) { laneCell = null; $('open-lanes').replaceChildren(); $('lane-note').textContent = 'Zuerst einen Autobahnabschnitt auswählen.'; return; }
  if (laneCell === id) return;
  laneCell = id;
  $('open-lanes').replaceChildren(...laneChoices(cell).map(({open, label}) => new Option(label, String(open))));
  $('open-lanes').value = String(cell.lanes);
  $('lane-note').textContent = `${cell.lanes} regulär${cell.optionalLanes ? ' + '+cell.optionalLanes+' optional' : ''} in dieser Richtung.`
    + (cell.assumedLanes ? ' Reguläre Zahl mangels OSM-Angabe angenommen.' : '')
    + (cell.optionalLanes ? ' Optional nur bei Freigabe; keine automatische Aktivierung.' : '');
}

function readRestriction() {
  const cell = closureCells.get($('bottleneck').value), selected = cell !== undefined;
  syncLaneChoices();
  for (const id of ['open-lanes', 'closure-start', 'closure-end']) $(id).disabled = !selected;
  if (!selected) return null;
  const toSeconds = value => { const [h, m] = value.split(':').map(Number); return h*3600+m*60; };
  const start = toSeconds($('closure-start').value), end = toSeconds($('closure-end').value);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw Error('Das Sperrende muss nach dem Sperrbeginn liegen.');
  const open = Number($('open-lanes').value), maximum = graph.cells[cell].maxLanes ?? graph.cells[cell].lanes;
  if (!Number.isInteger(open) || open < 0 || open > maximum) throw Error('Ungültige Zahl offener Fahrstreifen.');
  return open === graph.cells[cell].lanes ? null : {cell, open, start, end};
}

let debounce = null;
function requestSimulation() {
  if (!ready) { if (bast && !graph) renderMeasurementsOnly(); return; }
  clearTimeout(debounce);
  const id = ++requestId;
  worker.postMessage({type: 'cancel'});
  snapshot = null;
  try { activeRestriction = readRestriction(); }
  catch (error) {
    $('compute-status').textContent = error.message; $('sim-progress').hidden = true; render(); return;
  }
  render();
  $('compute-status').textContent = activeRestriction ? 'Berechne Fahrstreifenszenario …' : 'Lade vorberechneten Tagesverlauf …';
  $('sim-progress').hidden = false; $('sim-progress').value = 0;
  $('status').textContent = 'Berechnung mit Fahrzeugerhaltung und begrenztem Stauraum. Karte und Tabelle werden danach aktualisiert.';
  debounce = setTimeout(() => worker.postMessage({type: 'compute', id,
    seconds: +$('time').value*60, source: $('source').value, days: dayWeights(selectedDays), restriction: activeRestriction}), 100);
}

for (const id of ['time', 'source', 'open-lanes', 'closure-start', 'closure-end']) $(id).addEventListener('input', requestSimulation);
$('bottleneck').addEventListener('input', () => { focusSelectedSection(); requestSimulation(); });
for (const button of $('day-buttons').querySelectorAll('button')) button.addEventListener('click', () => {
  const day = Number(button.dataset.day);
  if (selectedDays.has(day)) { if (selectedDays.size === 1) return; selectedDays.delete(day); }
  else selectedDays.add(day);
  for (const item of $('day-buttons').querySelectorAll('button')) item.setAttribute('aria-pressed', String(selectedDays.has(Number(item.dataset.day))));
  requestSimulation();
});

async function loadJSON(path) {
  const response = await fetch(path);
  if (!response.ok) throw Error(`HTTP ${response.status}`);
  return response.json();
}
void loadJSON('./data/geography.json').then(data => {
  mapView.setGeography(data);
  $('geography-status').textContent = `Flüsse, Wälder, Orte und Höhenpunkte · OSM ${data.timestamp?.slice(0, 10) || ''}`;
}).catch(error => {
  $('geography-status').textContent = 'Orientierungsdaten nicht verfügbar. python import_geography.py ausführen.';
  $('geography-status').title = error.message;
});
try {
  $('compute-status').textContent = 'Lade vorbereitetes Netz und Verkehrsdaten …';
  const manifest = await loadJSON('./data/prepared/manifest.json');
  const data = await fetchGzip(new URL('./data/prepared/'+manifest.network, import.meta.url), true);
  if (manifest.version !== PREPARED_VERSION || data.version !== PREPARED_VERSION || manifest.id !== data.id) throw Error('Vorbereitung passt nicht zur Anwendung. Bitte npm run prepare ausführen.');
  net = data.segments; graph = data.graph; sections = new Map(data.sections);
  bast = data.bast; stations = bast.stations; networkStamp = data.networkStamp;
  directions = new Map(data.directions.map(direction => [direction.id, direction]));
  $('source').value = 'bast';
  mapView.setNetwork(net);
  if (!net.length) throw Error(loadingError);
  const choices = [...directions.values()].filter(d => primaryCell(d.segmentId) !== undefined)
    .sort((a, b) => a.road.localeCompare(b.road, 'de', {numeric: true}) || a.name.localeCompare(b.name));
  const stationOptions = document.createElement('optgroup'); stationOptions.label = 'Bei Zählstellen';
  for (const direction of choices) {
    const cell = primaryCell(direction.segmentId);
    closureCells.set(direction.id, cell);
    if (!optionByCell.has(cell)) optionByCell.set(cell, direction.id);
    stationOptions.append(new Option(`${direction.road} · ${direction.name} → ${direction.destination || direction.compass} (R${direction.direction})`, direction.id));
  }
  if (choices.length) $('bottleneck').append(stationOptions);
  const roadOptions = document.createElement('optgroup'); roadOptions.label = 'Weitere Autobahnabschnitte';
  const compass = ['Norden', 'Nordosten', 'Osten', 'Südosten', 'Süden', 'Südwesten', 'Westen', 'Nordwesten'];
  for (const cell of graph.cells.filter(c => c.kind === 'motorway').sort((a, b) => a.road.localeCompare(b.road, 'de', {numeric: true}) || a.id-b.id)) {
    if (optionByCell.has(cell.id)) continue;
    const section = sections.get(cell.id);
    if (!section) continue;
    const bearing = (Math.atan2(section.dx, section.dy)*180/Math.PI+360)%360;
    const key = 'cell:'+cell.id; closureCells.set(key, cell.id); optionByCell.set(cell.id, key);
    roadOptions.append(new Option(`${cell.road || 'Autobahn'} · Richtung ${compass[Math.round(bearing/45)%8]} · Abschnitt ${cell.id+1}`, key));
  }
  if (roadOptions.children.length) $('bottleneck').append(roadOptions);
  worker = new Worker(new URL('./traffic-worker.js', import.meta.url), {type: 'module'});
  worker.onmessage = event => {
    const data = event.data;
    if (data.type === 'ready') { ready = true; requestSimulation(); return; }
    if (data.id !== requestId) return;
    if (data.type === 'progress') {
      if (data.phase === 'preparing') {
        $('compute-status').textContent = 'Lade Tagesverlauf …'; return;
      }
      $('sim-progress').value = data.target ? data.computed/data.target*100 : 100;
      $('compute-status').textContent = `Berechnet bis ${clock(data.computed)} von ${clock(data.target)} · Bedienung bleibt verfügbar`;
    } else if (data.type === 'result') {
      snapshot = data.snapshot; $('sim-progress').hidden = true;
      $('compute-status').textContent = data.mode === 'precomputed'
        ? `Vorberechneter Tagesverlauf · ${clock(snapshot.time)} · Start um 00:00 mit leerem Netz`
        : `Fahrstreifenszenario bis ${clock(snapshot.time)} berechnet · Start um 00:00 mit leerem Netz`;
      render();
    } else if (data.type === 'error') {
      $('sim-progress').hidden = true; $('compute-status').textContent = 'Netzberechnung fehlgeschlagen: '+data.message;
    }
  };
  worker.onerror = event => {
    $('compute-status').textContent = 'Der Simulationsprozess ist fehlgeschlagen: '+event.message;
    $('sim-progress').hidden = true;
  };
  worker.postMessage({type: 'init', graph, demands: data.demands, baseline: {scenarios: manifest.scenarios,
    baseUrl: new URL('./data/prepared/'+manifest.id+'/', import.meta.url).href}});
  render();
} catch (error) {
  $('compute-status').textContent = 'Vorbereitete Daten konnten nicht geladen werden: '+error.message+' Lokal: npm run prepare ausführen und über npm start öffnen.';
  $('status').textContent = error.message;
  if (bast && !graph) {
    renderMeasurementsOnly();
  }
}
