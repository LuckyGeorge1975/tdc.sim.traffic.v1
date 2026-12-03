import {TrafficMap} from '../map/traffic-map.js';
import {cellAtFraction} from '../map/map-interaction.js';
import {fetchGzip, PREPARED_VERSION} from '../data/prepared-data.js';
import {dayWeights, dayLabel, meanObservation, laneChoices} from '../simulation/day-selection.js';
import {MERGE_STRATEGIES, laneComposition} from '../simulation/merging.js';
import {trafficLayout, laneLabel} from '../simulation/traffic-layout.js';
import {restrictionPlan} from '../simulation/restriction.js';
import {MergeView} from '../visualization/merge-view.js';
import {laneSpeedKmh} from '../visualization/lane-speed.js';
import {timeSeconds} from '../simulation/scenario-time.js';

const $ = id => document.getElementById(id);
const nf = new Intl.NumberFormat('de-DE', {maximumFractionDigits: 0});
const decimal = new Intl.NumberFormat('de-DE', {maximumFractionDigits: 1});
const animationFormat = new Intl.NumberFormat('de-DE', {maximumFractionDigits: 2});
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
let mergeStrategy = 'zipper', heavyShareOverride = null, latestSnapshot = null;
const mergeView = new MergeView($('merge-canvas'),({active,completed,braking,running,reducedMotion,flow}) => {
  const toggle = $('toggle-animation'); toggle.textContent = running ? 'Pause' : 'Start';
  toggle.setAttribute('aria-label',running ? 'Animation pausieren' : 'Animation starten');
  const text = reducedMotion ? 'Reduzierte Bewegung: Animation pausiert. Mit „Start“ abspielen.'
    : !running ? 'Animation pausiert.' : flow <= 0 ? 'Animation: kein Abfluss am gewählten Zeitpunkt; kein Einfädeln freigegeben.'
    : `Animation: ${braking} ${braking === 1 ? 'Fahrzeug bremst' : 'Fahrzeuge bremsen'} · ${active} ${active === 1 ? 'Einfädelvorgang' : 'Einfädelvorgänge'} aktiv · ${completed} Spurwechsel abgeschlossen.`;
  if ($('merge-activity').textContent !== text) $('merge-activity').textContent = text;
});
const clock = seconds => String(Math.floor(seconds/3600)).padStart(2, '0')+':'+String(Math.floor(seconds/60)%60).padStart(2, '0');
// Every navigation/reload starts at browser-local time; subsequent manual changes stay put.
const openedAt = new Date();
$('time').value = String(openedAt.getHours()*60+openedAt.getMinutes());
$('clock').textContent = clock(+$('time').value*60);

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
  const markers = stations.map(station => ({...station,
    available: station.directions.some(d => {
      const direction = directions.get(`${station.id}-R${d.direction}`);
      return direction?.segmentId && meanObservation(direction, weights, hour)?.vehicles != null;
    }),
  }));
  const selected = sections.get(closureCells.get($('bottleneck').value));
  const lines=activeRestriction ? restrictionPlan(graph,activeRestriction).cells.flatMap(config=>sections.get(config.id)?.lines || []) : selected?.lines ?? [];
  mapView.setTraffic(localStates,markers,lines);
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
  $('clock').textContent = clock(+$('time').value*60);
  $('data-tag').textContent = `BASt ${bast.year} · Messwerte ohne Netzsimulation`;
  $('table-title').textContent = 'BASt-Messwerte · Netzberechnung ohne OSM nicht verfügbar';
  for (const id of ['flow', 'queue', 'over']) $(id).textContent = '—';
  $('rows').replaceChildren(...[...directions.values()].map(direction => {
    const obs = meanObservation(direction, dayWeights(selectedDays), hour);
    return appendRow([`${direction.road} · ${direction.name} (R${direction.direction})`, '—', format(obs?.vehicles), '—', '—', format(obs?.samples)]);
  }));
}

function render() {
  const hour = +$('time').value/60, weights = dayWeights(selectedDays);
  $('clock').textContent = clock(+$('time').value*60);
  const label = dayLabel(selectedDays);
  $('results-title').textContent = `Simulationsergebnisse · ${selectedDays.size > 1 ? 'Durchschnitt ' : ''}${label}`;
  const manualMix = heavyShareOverride != null && closureCells.has($('bottleneck').value);
  $('data-tag').textContent = `BASt ${bast.year} · Netzsimulation`
    + (manualMix ? ` · LKW ${Math.round(heavyShareOverride*100)} % (Szenario)` : '');
  $('subtitle').textContent = 'Autobahnverkehr · Verkehrsströme und Rückstau im verbundenen Netz';
  $('station-legend').hidden = false;
  updateScenarioControls();
  updateSectionView();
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
  if (manualMix) $('quality').textContent += ` Modell-LKW-Anteil manuell: ${Math.round(heavyShareOverride*100)} %. Die Messwertspalten bleiben unverändert.`;

  $('rows').replaceChildren(...rows);
  draw();
}

function syncLaneChoices() {
  const id = closureCells.get($('bottleneck').value), cell = graph?.cells[id];
  if (!cell) { laneCell = null; $('open-lanes').replaceChildren(); delete $('open-lanes').dataset.value; $('lane-note').textContent = 'Zuerst einen Autobahnabschnitt auswählen.'; return; }
  if (laneCell === id) return;
  laneCell = id;
  $('shoulder-enabled').checked = false;
  if ((cell.maxLanes ?? cell.lanes) === cell.lanes) $('traffic-layout').value = 'workzone';
  $('open-lanes').replaceChildren(...laneChoices(cell).map(({open, label}) => {
    const button = document.createElement('button'); button.type = 'button'; button.textContent = String(open);
    button.dataset.open = String(open); button.dataset.optional = String(open > cell.lanes);
    button.title = label; button.setAttribute('aria-label', `${open} offene Fahrstreifen${open === 0 ? ': Vollsperrung' : open > cell.lanes ? ' (optional)' : ''}`);
    button.setAttribute('aria-pressed', String(open === cell.lanes)); return button;
  }));
  $('open-lanes').dataset.value = String(cell.lanes);
  $('lane-note').textContent = `${cell.lanes} regulär${cell.optionalLanes ? ' + '+cell.optionalLanes+' optional' : ''} in dieser Richtung.`
    + (cell.assumedLanes ? ' Reguläre Zahl mangels OSM-Angabe angenommen.' : '');
}

function selectedLayout(cell) {
  return trafficLayout({regular: cell.lanes, maximum: cell.maxLanes ?? cell.lanes,
    open: Number($('open-lanes').dataset.value), kind: $('traffic-layout').value,
    side: $('closure-side').value, shift: $('road-shift').value, shoulderEnabled: $('shoulder-enabled').checked});
}

function readRestriction() {
  const cell = closureCells.get($('bottleneck').value), selected = cell !== undefined;
  syncLaneChoices();
  for (const id of ['closure-start', 'closure-end']) $(id).disabled = !selected;
  $('open-lanes').setAttribute('aria-disabled', String(!selected));
  updateScenarioControls();
  if (!selected) return null;
  const start = timeSeconds($('closure-start').value), end = timeSeconds($('closure-end').value,true);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw Error('Das Sperrende muss nach dem Sperrbeginn liegen.');
  const {open, approach, regular, side} = selectedLayout(graph.cells[cell]);
  const lengthMeters = +$('work-length').value, earlyZoneMeters = +$('early-length').value, speedKmh = +$('work-speed').value;
  const capacityDrop = +$('capacity-drop').value/100, capacityPerLane = +$('lane-capacity').value;
  if (!(lengthMeters > 0 && lengthMeters <= 50000) || !(earlyZoneMeters >= 0 && earlyZoneMeters <= 10000)
    || !(capacityDrop >= 0 && capacityDrop <= .3) || !(capacityPerLane === 0 || capacityPerLane >= 500 && capacityPerLane <= 2500)) throw Error('Ungültige Strecken- oder Kapazitätsparameter.');
  const restriction = {cell,open,approach,side,start,end,strategy:mergeStrategy,mergeDelay:mergeStrategy === 'early' ? 1 : +$('merge-delay').value,lengthMeters,earlyZoneMeters,speedKmh,capacityDrop,capacityPerLane};
  const plan = restrictionPlan(graph,restriction);
  $('restriction-extent').textContent = `Erfasste Baustelle: ${format(plan.workLength)} m · Früh-Zone davor: ${format(plan.earlyLength)} m. `
    + 'Auf Rechenabschnitte gerundet; folgt nur der eindeutigen Autobahnfortsetzung.'
    + (plan.workTruncated || plan.earlyTruncated ? ' An einer uneindeutigen Fortsetzung begrenzt.' : '');
  return open === regular && approach === regular && !capacityDrop && !capacityPerLane && (!speedKmh || speedKmh >= graph.cells[cell].speed*3.6) ? null : restriction;
}

function currentHeavyShare(cell) {
  if (heavyShareOverride != null) return heavyShareOverride;
  const contents = latestSnapshot?.contents[cell?.id], heavy = latestSnapshot?.heavy[cell?.id];
  return contents-heavy > 1e-8 ? Math.max(0, Math.min(1, heavy/(contents-heavy))) : .15;
}

function updateScenarioControls() {
  const cell = graph?.cells[closureCells.get($('bottleneck').value)], enabled = Boolean(cell);
  const optional = enabled && (cell.maxLanes ?? cell.lanes) > cell.lanes;
  const shoulderEnd = enabled && $('traffic-layout').value === 'shoulder-end';
  $('traffic-layout').disabled = !enabled;
  $('traffic-layout').querySelector('[value="shoulder-end"]').disabled = !optional;
  $('shoulder-control').hidden = !optional;
  $('shoulder-enabled').disabled = !optional || shoulderEnd;
  $('closure-side').disabled = !enabled || shoulderEnd;
  $('road-shift').disabled = !enabled;
  for (const id of ['work-length','early-length','work-speed','capacity-drop','lane-capacity','calculate-band']) $(id).disabled = !enabled;
  if (shoulderEnd) {
    $('shoulder-enabled').checked = true; $('closure-side').value = 'right';
    $('open-lanes').dataset.value = String(cell.lanes);
  }
  if (enabled) $('lane-note').textContent = shoulderEnd
    ? `${cell.maxLanes} → ${cell.lanes} Fahrstreifen · optionaler rechter Streifen endet.`
    : `${cell.lanes} regulär${optional ? ' + '+cell.optionalLanes+' optional' : ''} in dieser Richtung.`
      + (cell.assumedLanes ? ' Reguläre Zahl mangels OSM-Angabe angenommen.' : '');
  for (const button of $('open-lanes').querySelectorAll('button')) {
    button.disabled = !enabled || shoulderEnd;
    button.setAttribute('aria-pressed', String(button.dataset.open === $('open-lanes').dataset.value));
  }
  for (const button of $('merge-strategies').querySelectorAll('button')) button.disabled = !enabled;
  $('merge-delay-field').hidden = mergeStrategy !== 'late';
  $('merge-delay').disabled = !enabled || mergeStrategy !== 'late';
  $('merge-delay-label').textContent = animationFormat.format(+$('merge-delay').value)+' s';
  $('strategy-description').textContent = mergeStrategy === 'late' ? 'Spät und kräftig auf die Geschwindigkeit der Zielspur bremsen.'
    : mergeStrategy === 'zipper' ? 'Geschwindigkeiten vorher abstimmen und abwechselnd einfädeln.'
    : 'Jedes fünfte Fahrzeug fädelt früh ein; die übrigen nutzen Reißverschluss am Spurende.';
  $('heavy-share').disabled = !enabled; $('visualize').disabled = !enabled;
  const percentage = Math.round(currentHeavyShare(cell)*100);
  $('heavy-share').value = String(percentage);
  const label = `${heavyShareOverride == null ? '≈ ' : ''}${percentage} % LKW · ${100-percentage} % PKW`;
  $('heavy-share-label').textContent = label; $('heavy-share').setAttribute('aria-valuetext', label);
  $('reset-heavy').hidden = heavyShareOverride == null;
}

function updateSectionView() {
  const dialog = $('merge-dialog'); if (!dialog.open) return;
  $('merge-title').textContent = MERGE_STRATEGIES[mergeStrategy].label;
  const cell = graph?.cells[closureCells.get($('bottleneck').value)];
  if (!cell) { dialog.close(); return; }
  const state = snapshot ?? latestSnapshot;
  if (!state) return;
  const time = snapshot?.time ?? +$('time').value*60;
  let start, end;
  try { start = timeSeconds($('closure-start').value); end = timeSeconds($('closure-end').value,true); }
  catch { $('merge-status').textContent = 'Sperrzeiten prüfen: HH:MM, Sperrende bis 24:00.'; return; }
  const inPeriod = time >= start && time < end;
  const layout = inPeriod ? selectedLayout(cell) : trafficLayout({regular: cell.lanes, maximum: cell.maxLanes ?? cell.lanes});
  const {open, approach, maximum} = layout;
  const vehicles = Math.max(0,state.contents[cell.id]-state.heavy[cell.id]);
  const flow = state.flow[cell.id] ?? null, inflow = state.inflow?.[cell.id] ?? flow;
  const speed = vehicles > 1e-8 ? Math.min(cell.speed,inPeriod && +$('work-speed').value ? +$('work-speed').value/3.6 : cell.speed,cell.length*flow/vehicles/3600) : null;
  $('merge-section-name').textContent = $('bottleneck').selectedOptions[0]?.textContent || cell.road;
  $('merge-status').textContent = snapshot
    ? `${clock(time)} · ${dayLabel(selectedDays)} · ${MERGE_STRATEGIES[mergeStrategy].label} · ${open} ${open === 1 ? 'offener Fahrstreifen' : 'offene Fahrstreifen'}`
    : $('compute-status').textContent;
  $('section-vehicles').textContent = format(vehicles); $('section-flow').textContent = format(flow);
  $('section-inflow').textContent = format(inflow);
  $('section-queue').textContent = format(state.queue[cell.id]);
  $('section-speed').textContent = speed == null ? '—' : decimal.format(speed*3.6)+' km/h';
  $('merge-layout-description').textContent = !inPeriod ? `Sperrung ${$('closure-start').value}–${$('closure-end').value} aktuell nicht aktiv · reguläre Verkehrsführung.`
    : `${layout.kind === 'shoulder-end' ? 'Ende der Zusatzstreifenfreigabe' : 'Baustelle'} · ${approach} → ${open} Fahrstreifen`
      + (open === 0 ? ' · Vollsperrung' : open < approach ? ` · Einzug von ${layout.side === 'left' ? 'links' : 'rechts'}` : '')
      + (open > 0 && approach-open > 1 ? ` · ${approach-open} versetzte Einzüge` : '')
      + (layout.shift === 'none' ? '' : ` · Fahrbahn nach ${layout.shift === 'left' ? 'links' : 'rechts'} verschwenkt`);
  const mix = laneComposition(approach, currentHeavyShare(cell));
  const freeSpeed = Math.min(cell.speed,inPeriod && +$('work-speed').value ? +$('work-speed').value/3.6 : cell.speed);
  $('lane-mix').replaceChildren(...Array.from({length: maximum}, (_, index) => {
    const item = document.createElement('div'); item.setAttribute('role', 'listitem');
    const values = [laneLabel(index,layout)+(layout.closed.includes(index) ? ' · endet' : ''),
      mix[index] ? `${Math.round(mix[index].trucks*100)} % LKW` : 'optional, nicht freigegeben',
      mix[index] ? `${Math.round(laneSpeedKmh(index,{...layout,freeSpeed}))} km/h` : '—'];
    for (const [line,value] of values.entries()) { const element = document.createElement(line === 0 ? 'strong' : 'span'); element.textContent = value; item.append(element); }
    return item;
  }));
  mergeView.setData({id: cell.id, time, regular: cell.lanes, maximum: cell.maxLanes ?? cell.lanes,
    ...layout,strategy:mergeStrategy,heavyShare:currentHeavyShare(cell),compositionKey:heavyShareOverride == null ? 'profile' : 'manual:'+heavyShareOverride,length:cell.length,
    mergeDelay:+$('merge-delay').value, freeSpeed,
    speed,vehicles,waiting:state.queue[cell.id],flow,inflow,pending:!snapshot});
}

let debounce = null;
function requestSimulation() {
  if (!ready) { if (bast && !graph) renderMeasurementsOnly(); return; }
  clearTimeout(debounce);
  const id = ++requestId;
  worker.postMessage({type: 'cancel'});
  snapshot = null;
  $('vehicle-hours').textContent = '';
  $('band-results').hidden = true;
  try { activeRestriction = readRestriction(); }
  catch (error) {
    $('compute-status').textContent = error.message; $('sim-progress').hidden = true; render(); return;
  }
  render();
  const heavyShare = closureCells.has($('bottleneck').value) ? heavyShareOverride : null;
  $('compute-status').textContent = activeRestriction || heavyShare != null ? 'Berechne Netzszenario …' : 'Lade vorberechneten Tagesverlauf …';
  $('sim-progress').hidden = false; $('sim-progress').value = 0;
  $('status').textContent = 'Berechnung mit Fahrzeugerhaltung und begrenztem Stauraum. Karte und Tabelle werden danach aktualisiert.';
  debounce = setTimeout(() => worker.postMessage({type: 'compute', id,
    seconds: +$('time').value*60, source: 'bast', days: dayWeights(selectedDays), restriction: activeRestriction, heavyShare}), 100);
}

for (const id of ['time','open-lanes','closure-start','closure-end','merge-delay','work-length','early-length','work-speed','capacity-drop','lane-capacity']) $(id).addEventListener('input',requestSimulation);
$('bottleneck').addEventListener('input', () => { focusSelectedSection(); requestSimulation(); });
$('open-lanes').addEventListener('click', event => {
  const button = event.target.closest('button[data-open]');
  if (!button || button.disabled || $('open-lanes').getAttribute('aria-disabled') === 'true' || button.dataset.open === $('open-lanes').dataset.value) return;
  $('open-lanes').dataset.value = button.dataset.open;
  const cell = graph.cells[laneCell];
  if (Number(button.dataset.open) > cell.lanes) $('shoulder-enabled').checked = true;
  for (const item of $('open-lanes').querySelectorAll('button')) item.setAttribute('aria-pressed', String(item === button));
  $('open-lanes').dispatchEvent(new Event('input', {bubbles: true}));
});
$('traffic-layout').addEventListener('input', () => {
  if ($('traffic-layout').value === 'workzone') $('closure-side').value = 'left';
  requestSimulation();
});
$('shoulder-enabled').addEventListener('input', () => {
  if (!$('shoulder-enabled').checked) $('open-lanes').dataset.value = String(Math.min(Number($('open-lanes').dataset.value), graph.cells[laneCell].lanes));
  requestSimulation();
});
$('closure-side').addEventListener('input', requestSimulation);
$('road-shift').addEventListener('input', updateSectionView);
for (const button of $('day-buttons').querySelectorAll('button')) button.addEventListener('click', () => {
  const day = Number(button.dataset.day);
  if (selectedDays.has(day)) { if (selectedDays.size === 1) return; selectedDays.delete(day); }
  else selectedDays.add(day);
  for (const item of $('day-buttons').querySelectorAll('button')) item.setAttribute('aria-pressed', String(selectedDays.has(Number(item.dataset.day))));
  requestSimulation();
});
$('merge-strategies').addEventListener('click', event => {
  const button = event.target.closest('button[data-strategy]');
  if (!button || button.disabled || button.dataset.strategy === mergeStrategy) return;
  mergeStrategy = button.dataset.strategy;
  for (const item of $('merge-strategies').querySelectorAll('button')) item.setAttribute('aria-pressed', String(item === button));
  requestSimulation();
});
$('heavy-share').addEventListener('input', () => { heavyShareOverride = +$('heavy-share').value/100; requestSimulation(); });
$('reset-heavy').addEventListener('click', () => { heavyShareOverride = null; requestSimulation(); });
$('calculate-band').addEventListener('click', () => {
  if (!ready) return;
  try { activeRestriction = readRestriction(); if (!activeRestriction) throw Error('Zuerst eine wirksame Engstelle wählen.'); }
  catch(error) { $('compute-status').textContent = error.message; return; }
  clearTimeout(debounce); worker.postMessage({type:'cancel'});
  const id = ++requestId; $('sim-progress').hidden = false; $('band-results').hidden = true;
  worker.postMessage({type:'band',id,seconds:+$('time').value*60,source:'bast',days:dayWeights(selectedDays),restriction:activeRestriction,heavyShare:heavyShareOverride});
});
$('visualize').addEventListener('click', () => { $('merge-dialog').showModal(); updateSectionView(); mergeView.start(); });
$('close-merge').addEventListener('click', () => $('merge-dialog').close());
$('merge-dialog').addEventListener('close', () => mergeView.stop());
$('toggle-animation').addEventListener('click', () => {
  if (mergeView.running && !mergeView.reducedMotion) mergeView.stop(); else mergeView.start(true);
  mergeView.draw();
});
$('animation-speed').addEventListener('input', () => {
  const rate = +$('animation-speed').value; mergeView.setPlaybackRate(rate);
  $('animation-speed-label').textContent = animationFormat.format(rate)+'×';
  $('animation-speed').setAttribute('aria-valuetext', animationFormat.format(rate)+'-fache Animationsgeschwindigkeit');
});
$('merge-dialog').addEventListener('click', event => {
  const rect = $('merge-dialog').getBoundingClientRect();
  if (event.target === $('merge-dialog') && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)) $('merge-dialog').close();
});

async function loadJSON(path) {
  const response = await fetch(path, {cache: 'no-cache'});
  if (!response.ok) throw Error(`HTTP ${response.status}`);
  return response.json();
}
void loadJSON('./data/geography.json').then(data => {
  mapView.setGeography(data);
  $('geography-status').textContent = `Flüsse, Wälder, Orte und Höhenpunkte · OSM ${data.timestamp?.slice(0, 10) || ''}`;
}).catch(error => {
  $('geography-status').textContent = 'Orientierungsdaten nicht verfügbar. python -m src.imports.import_geography ausführen.';
  $('geography-status').title = error.message;
});
try {
  $('compute-status').textContent = 'Lade vorbereitetes Netz und Verkehrsdaten …';
  const manifest = await loadJSON('./data/prepared/manifest.json');
  const data = await fetchGzip(new URL('../../data/prepared/'+manifest.network, import.meta.url), true);
  if (manifest.version !== PREPARED_VERSION || data.version !== PREPARED_VERSION || manifest.id !== data.id) throw Error('Vorbereitung passt nicht zur Anwendung. Bitte npm run prepare ausführen.');
  net = data.segments; graph = data.graph; sections = new Map(data.sections);
  bast = data.bast; stations = bast.stations; networkStamp = data.networkStamp;
  directions = new Map(data.directions.map(direction => [direction.id, direction]));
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
  worker = new Worker(new URL('../simulation/traffic-worker.js', import.meta.url), {type: 'module'});
  worker.onmessage = event => {
    const data = event.data;
    if (data.type === 'ready') { ready = true; requestSimulation(); return; }
    if (data.id !== requestId) return;
    if (data.type === 'progress') {
      if (data.phase === 'band') { $('compute-status').textContent = `Parameterbandbreiten: ${data.completed || 0}/${data.total} Kombinationen · Eingaben brechen die Berechnung ab`;
        $('sim-progress').value = (data.completed || 0)/data.total*100; return; }
      if ($('merge-dialog').open) $('merge-status').textContent = 'Netzszenario wird berechnet …';
      if (data.phase === 'preparing') {
        $('compute-status').textContent = 'Lade Tagesverlauf …'; return;
      }
      $('sim-progress').value = data.target ? data.computed/data.target*100 : 100;
      $('compute-status').textContent = `Berechnet bis ${clock(data.computed)} von ${clock(data.target)} · Bedienung bleibt verfügbar`;
    } else if (data.type === 'result') {
      snapshot = data.snapshot; latestSnapshot = snapshot; $('sim-progress').hidden = true;
      $('compute-status').textContent = data.mode === 'precomputed'
        ? `Vorberechneter Tagesverlauf · ${clock(snapshot.time)} · Start um 00:00 mit leerem Netz`
        : data.mode === 'cached' ? `Gespeichertes Netzszenario bis ${clock(snapshot.time)} geladen · Start um 00:00 mit leerem Netz`
        : `Netzszenario bis ${clock(snapshot.time)} berechnet · Start um 00:00 mit leerem Netz`;
      render();
      $('vehicle-hours').textContent = `Fahrzeugstunden im System seit 00:00: ${decimal.format(snapshot.totals.systemVehicleHours)} · einschließlich normaler Fahrzeit und Warten vor Einfahrten; keine reinen Verzögerungsstunden.`;
    } else if (data.type === 'bandResult') {
      const range = (values,key,scale=1) => decimal.format(Math.min(...values.map(v=>v[key]))*scale)+' – '+decimal.format(Math.max(...values.map(v=>v[key]))*scale);
      $('band-rows').replaceChildren(...data.rows.map(({strategy,values}) => appendRow([MERGE_STRATEGIES[strategy].label,range(values,'waiting'),range(values,'jamKm')+' km',range(values,'outflow'),range(values,'vehicleHours')])));
      $('band-results').hidden = false; $('sim-progress').hidden = true; $('compute-status').textContent = 'Parameterbandbreiten berechnet · Szenariospannen, keine Messunsicherheit.';
    } else if (data.type === 'error') {
      $('sim-progress').hidden = true; $('compute-status').textContent = 'Netzberechnung fehlgeschlagen: '+data.message;
    }
  };
  worker.onerror = event => {
    $('compute-status').textContent = 'Der Simulationsprozess ist fehlgeschlagen: '+event.message;
    $('sim-progress').hidden = true;
  };
  worker.postMessage({type: 'init', graph, demands: data.demands,cacheNamespace:manifest.scenarioId,baseline: {scenarios:manifest.scenarios,intervalMinutes:manifest.intervalSeconds/60,heavyScenarios:manifest.heavyScenarios,scenarioId:manifest.scenarioId,
    baseUrl: new URL('../../data/prepared/'+manifest.id+'/', import.meta.url).href}});
  render();
} catch (error) {
  $('compute-status').textContent = 'Vorbereitete Daten konnten nicht geladen werden: '+error.message+' Lokal: npm run prepare ausführen und über npm start öffnen.';
  $('status').textContent = error.message;
  if (bast && !graph) {
    renderMeasurementsOnly();
  }
}
