# Traffic Lab Rhein-Main v0.12.0

Node 22+ runs the preparation, local server and tests. Python 3.11+ is needed only for data imports. No third-party packages are required. Live site: https://luckygeorge1975.github.io/tdc.sim.traffic.v1/

```powershell
npm run prepare
npm start
```

## Project layout

```text
src/
  app/         UI controls, rendering and application startup
  map/         Map rendering, picking and camera geometry
  styles/      Stylesheets
  visualization/ Animated lane view and merge illustration
  simulation/  Network model, solver, worker and day averaging
  data/        BASt assignment and prepared-data format/loading
  imports/     Python importers and the on-demand import runner
  build/       Offline preparation and static-site packaging
  dev/         Local HTTP server
tests/
  js/          JavaScript model and integration tests
  python/      Offline importer tests
data/          Versioned datasets and ignored raw/prepared caches
```

The root retains the static `index.html` entry point, package configuration and documentation. Run npm/Python commands from the project root. Importers are Python modules, for example `python -m src.imports.import_osm`; their output and cache paths remain under the root `data/` directory.

Open http://127.0.0.1:8000. Opening index.html directly from Explorer does not work because browsers block module/data loading on file URLs; the page displays a startup hint. The normalized BASt 2025 profiles, OSM network and geography are versioned in data/. Preparation runs once and skips unchanged inputs on subsequent invocations. Select time and weekdays. BASt is the sole traffic source. To study spillback, choose an "Engstellenabschnitt" on the map or in the combobox, the number of open lanes, and the change's start/end times (default 00:00–24:00, active all day). The end field accepts 24:00 explicitly. The chosen road section is highlighted in yellow. All scenarios start empty at midnight.

## Weekdays and open lanes

Seven toggle buttons select Mo, Di, Mi, Do, Fr, Sa and So. Mo–Fr are selected initially; at least one day remains selected. BASt provides a shared Mo–Fr profile, a Saturday profile and a Sunday/holiday profile, rather than distinct measured Monday–Friday profiles. The measurement details identify these shared profiles. Results are the equally weighted mean of the selected calendar days: selecting Mo–Fr plus Sa assigns 5/6 to the weekday run and 1/6 to Saturday. The worker averages the independently simulated outcomes, including queues and conserved vehicle balances; it does not simulate an artificial averaged demand. Standard combinations reuse the existing prepared runs. Custom lane scenarios apply identically to each selected profile before averaging. Detector means use the same calendar weights; sample counts include each underlying profile once, and missing observations stay unknown.

"Fahrstreifen" uses toggle buttons for every integer from 0 to the selected cell's maximum. The 0 button is red and means full closure; optional additions are yellow and identified by tooltip and accessible label. The active count has a highlighted outline. A 3+1 section offers 0, 1, 2, 3 and the optional 4. Selecting another section rebuilds the buttons and defaults to its regular count. Using the regular count with an unexpanded approach reuses the unchanged prepared run. Other counts apply only during the selected interval. The importer distinguishes `access:lanes=...|variable` and greater `lanes:conditional` counts from permanently available lanes; the A5's documented variable fourth lane is retained as an optional lane. A physical shoulder alone never implies a usable extra lane. Optional availability is shown only where present in the imported data, which may be incomplete. Each cell retains the narrowest regular and maximum cross section of its members. Selecting an optional lane explicitly increases capacity and available storage; it is not activated automatically by density. Closing/reverting lanes preserves vehicles already present and limits subsequent entry until sufficient space is available.

## Merge strategies, vehicle mix and visualization

Below the lane buttons, select late merging, zipper merging (default), or early merging. Under “Strecke und Modellannahmen”, configure worksite length, an independent upstream early-merge length, speed, optional PCE capacity per lane and congestion capacity drop. Lengths are rounded up to whole model cells; the actual lengths and truncation are shown. Restrictions follow the unique continuation of the same motorway only, ending at an ambiguous branch. Ramps are not included in the worksite mask, although network spillback can still affect them. The mixed early zone retains all approach lanes: only every fifth ending-stream vehicle moves early. An explicitly configured capacity per lane applies throughout both zones; the speed limit applies only to the worksite. Every strategy retains approach width at the entry; subsequent worksite cells use the remaining lanes. A full closure blocks entry and preserves vehicles already present.

In this app, **zipper** adapts speed smoothly to the receiving lane and alternates at each staggered drop. **Late** preserves approach speed longer, then adapts more sharply near the lane end; it does not force a full stop when a suitable gap exists. **Early** assigns exactly every fifth member of each ending stream an upstream merge point; the other 80% follow the ordinary zipper procedure. Early insertions can disturb the receiving lane and the following cars. These are explicit experimental definitions, not mutually exclusive legal procedures or calibrated predictions. Physical braking distances constrain all three.

Congestion capacity drop applies to every strategy (default 0%, adjustable 0–30%). Activation considers the worksite entry, the front of the early zone and its immediate upstream motorway cell, so a queue outside the early zone also activates it. Pressure increases linearly between nominal critical occupancy and 1.5 times that occupancy. The common drop is applied once to each affected cross section, never multiplied along the route. Late merging additionally assumes an aggregate braking/adaptation loss (default 1 s per car event, twice that service loss for trucks). All these are explicit scenario assumptions, not BASt calibration. Queue thresholds use the nominal, speed-adjusted capacity, independently of the drop. Downstream receiving supply still limits the actual transfer. Mixed early merging uses the same service-loss mechanism with 20% of the event delay (default 1 s before weighting). Zipper has no added strategy loss by default; congestion and supply still constrain it. These losses enter network flows and queues. Individual animation accelerations and reaction histories do not feed back into the macroscopic solver.

Each staggered lane drop has a separate candidate service capacity, using its remaining lane count and the PCE-weighted fraction crossing at that stage. Network discharge uses the minimum candidate, capped at nominal capacity. Losses across serial stages are not summed onto a single final server. This aggregate approximation assumes a common pressure and does not resolve independent lane-level queues or inter-stage interactions. For 4→1 left, 15% trucks, 1 s delay and full pressure, the candidate limit is about 1,468 PCE/h rather than the old summed-loss value of 1,160. A single drop is unchanged. The physical mechanism is discussed by [Laval and Daganzo](https://escholarship.org/content/qt8w70q261/qt8w70q261.pdf); that research does not validate our chosen parameter values.

The LKW/PKW slider initially follows the selected section's modelled composition, rounded for display. Moving it explicitly overrides the truck share at all network entries for this scenario while retaining the fitted vehicle volumes. Source observations and measurement-table values remain untouched. Light/heavy vehicles and PCE remain conserved. `Profilwerte` clears the override. A different composition must be computed from midnight rather than restored from checkpoints with another vehicle mixture. The worker caches a composition-specific unrestricted run and forks restrictions from its state before their start, so subsequent strategy changes can reuse that work.

Lane composition is derived, never separately editable. Assuming equal vehicle counts per active approach lane, truck share fills right to left: `truckFraction[i] = clamp(lanes * share - (lanes - 1 - i), 0, 1)` with indices from left to right. Thus 4 lanes and 25% trucks yield `[0, 0, 0, 1]`; 37.5% yields `[0, 0, 0.5, 1]`.

Traffic layout separates three choices: a lane drop, a roadway shift and the end of optional-lane availability. Workzones default to a left-side drop, preserving the right truck corridor. A right-side drop is selectable. A shift moves every road boundary and vehicle path together without changing lane identity. For a four-to-three left drop the routes are `[1, 1, 2, 3]`, ordered from left to right: the truck stream in lane 3 stays there. A right drop uses `[0, 1, 2, 2]`, requiring that stream to merge left. These are configurable schematic scenarios, not imported worksite layouts or a claim that all real workzones close left lanes.

Where OSM identifies optional lanes, `Zusatzstreifen in der Zufahrt freigegeben` controls approach width independently of the outlet count. Selecting the optional fourth lane enables it; subsequently choosing three retains the four-lane approach until explicitly unchecked. This allows a left workzone drop while preserving the optional right corridor. `Ende der Zusatzstreifenfreigabe` instead fixes the outlet at the regular count and drops the optional right lane(s). Other lane buttons are disabled in that mode. Switching to a section without optional lanes resets to workzone mode. All scenario widths and graphics revert to regular traffic outside a custom selected period, with an explicit inactive-period notice. The default is the entire day, 00:00–24:00. A physical shoulder alone never enables this option.

The network restriction carries separate approach and outlet lane counts. All three strategies use approach-width storage and inlet capacity, including an enabled optional approach. The early zone remains full-width; it is not modelled as if every vehicle had already left the ending lanes. Nominal outlet capacity follows open lanes. Roadway shift affects illustrated paths only. Drop side also determines which vehicle classes incur the assumed late braking loss. Accurate side-specific forecasts would require calibration and a lane-level transport model.

Multiple lane drops are staggered longitudinally. Each stage merges exactly two adjacent lanes, then traffic approaches the next stage on the continuing lane. Four-to-one from the left therefore follows `0 → 1`, then `1 → 2`, then `2 → 3`; it never jumps three lanes at one point. Each stage has its own queue, alternating/priority state and transition zone. Closed-area shading starts at different positions for each removed lane. Early merging happens ahead of each physical closure. Stage spacing is schematic, not imported workzone geometry. A full closure has no outlet and stops all traffic; it is not shown as a zipper merge. The network restriction spans the configured motorway cells; illustrative stage spacing remains schematic.

`Visualisierung` uses the selected strategy as its heading. It seeds vehicle stock, waiting share and initial speed from the macro snapshot, then animates a separate lane-level illustration with fixed target speeds of 90/110/130 km/h (Spur 1/2/3+, capped by road/worksite limits). The network mean is not imposed as the speed of every moving car. Source demand supplies bounded arrivals; measured outflow supplies PCE budgets at the merge stages and at all outlets. Pending arrivals outside the displayed road are bounded, so the cartoon is not a second exact vehicle-balance calculation. Lane identity, mix and staggered closures remain visible. Early and regular events share each physical drop, allowing a fifth car to leave before four preceding cars reach the lane end.

Car following is inspired by the [IDM](https://traffic-simulation.de/info/info_IDM.html), with delayed interaction commands (illustrative reaction times 0.6–0.8 s at default settings), planned speed adaptation, finite acceleration (1.5 m/s² for cars, 0.8 for trucks), bounded changes in acceleration and a 4 m/s² emergency braking bound. Planning deceleration is 1.2 m/s² for zipper and 3.5 for late adaptation; early exceptions use 2. Braking lights become red, stronger braking brighter; changing vehicles stay yellow. A collision-avoidance envelope considers the nearest rear bumper and every upcoming stopping constraint, including later drops. These parameters are assumptions, not a calibrated human-driver model. Reaction delays can amplify a braking wave, but amplification is not forced for every follower; see [Treiber, Kesting and Helbing](https://arxiv.org/abs/cond-mat/0404736).

The activity line counts braking vehicles, actual lateral motion and completed changes, independently of network metrics. Start/Pause preserves the scene; reduced-motion preferences initially pause it and explicit Start enables playback. The 0.25×–4× rate changes graphics only; elapsed time is integrated in at most 50 ms steps with bounded catch-up. Numeric updates preserve the scene, except new strategies or large stock/queue changes after calculation, which seed the new snapshot once. At most 150 initial particles represent the stock. Queue positions and initial alternating phases are schematic because the macro snapshot contains no lane-level positions. Speeds, truck shares and lane labels appear on three lines; optional right lanes are labelled Seitenstreifen. Physical glyph lengths have a 2 px visibility minimum. This remains an idealized illustration, not a microscopic forecast.

## Preparation and deployment

`npm run prepare` builds the graph, station assignment, clipped sections and fitted boundary demands. Three BASt standard days are saved every five minutes: weekday, Saturday and Sunday/holiday. Requests between checkpoints resume the exact simulation for at most four additional minutes; no state interpolation or Float32 rounding is used. The synthetic demonstration mode and its legacy model have been removed. Uniform manual truck shares of 10/15/20/25/30% additionally receive exact Float64 checkpoints every 15 minutes. A different share uses a fresh unrestricted trajectory, cached for later reuse; no interpolation between truck-share states occurs. Format v2 includes minute inflow, last-minute inflow and integrated system vehicle time. Files are compressed by hour. Existing one-minute trajectories are thinned losslessly when migrating to five-minute storage. A complete variant is reused on the next run; failed preparation leaves the previous manifest intact. When preparation metadata changes, existing BASt trajectories can be copied only after verifying the solver/format fingerprint and exact graph and day-demand equality. After successful preparation, unused generated files are removed from the cache. With all five truck presets, 18 day variants remain instead of 24. Small artificial networks remain confined to tests. Source/calibration/core-model hashes control base states, while scenario rules have a separate cache namespace. Geography-only changes do not regenerate traffic histories. `--heavy-shares=none` skips optional share presets; `--heavy-shares=0.1,0.25` selects a subset. Default preparation includes all five. No import runs at page startup.

The browser loads the prepared graph and required hour only. For a custom restriction, the worker first restores the nearest compatible scenario checkpoint at or before the target, then uses a common unrestricted prefix only if needed. Quarter-hour checkpoints and recent exact targets are retained. The complete Float64 state is saved in a versioned, bounded 128 MiB IndexedDB cache; scenario checkpoint memory is bounded separately to 64 MiB with at most eight contexts. Cache unavailability, eviction or quota errors fall back to computation. Keys include the dataset/model namespace and all effective scenario parameters. Irrelevant parameters are deduplicated. After a worksite reopens, its remaining queue is simulated rather than replaced by the unrestricted baseline.

```powershell
# Only when source data should change (downloads can take several minutes):
npm run import:data -- --refresh
npm run prepare
# Static output for GitHub Pages:
npm run build
```

The GitHub Actions workflow `.github/workflows/pages.yml` tests, prepares and deploys `dist/` on pushes to main. Pages must use GitHub Actions as its publishing source. Only explicitly allowed frontend assets are copied; import caches, raw national archives and local configuration are excluded. Relative module/data URLs also work under the repository subpath. No hosting backend is needed. See [GitHub's Pages workflow documentation](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages).

To import during deployment, open Actions → Prepare and deploy Traffic Lab → Run workflow and enable **BASt und OSM vor dem Deploy neu importieren** (`refresh_data`). The Linux runner runs the same Python importers, then tests and prepares all results. After success it commits the three normalized source files back to main, retains a source-data artifact for 30 days and publishes the refreshed site. Failed imports stop deployment and preserve the currently published site. The refresh is manual, with no scheduled external requests, and intentionally downloads current responses. Local importer runs without `--refresh` reuse raw download caches. There is no need to reimport for normal code/layout deployments. External BASt/Overpass availability and their response times still apply; the workflow has a 90-minute limit.

## Scenario ranges and interpretation

“Parameterbandbreiten berechnen” explicitly runs independent combinations of 0/8/15% congestion drop and, for late merging, 0/1/2 s braking delay. Early and zipper cases deduplicate their irrelevant braking-delay values, giving 15 distinct cases per underlying day. Inputs cancel the background run. The table shows min/max waiting vehicles, summed congested cell length, selected-cell outlet flow and vehicle hours accumulated since midnight, including external entry queues. These are scenario ranges, not statistical confidence intervals or proof that a strategy ranks best in reality. Vehicle hours include ordinary travel time; they are not labelled as pure delay.

Fixed 90/10 mainline/ramp turns and FIFO junction allocation remain documented assumptions. Unknown turning fractions are not jointly inferred without sufficient observations, and no unsupported fraction of traffic bypasses a queue. Hourly BASt means remain piecewise constant; finer within-hour traffic is not fabricated. Discretionary lane redistribution after a merge is not added to the illustration.

## Map and layout

On every page load and reload, the time slider and clock initialize from the browser's current local hour and minute. Manual time selections stay in place during the session; reloading returns to current time. This does not turn the historical traffic profiles into live measurements or advance the slider automatically.

The time slider sits above the map, which uses the full browser width. Day selection, closures and the background-layer switch are in the collapsible right panel. It opens by default on desktop and starts closed on narrow screens; the desktop preference is stored locally. Simulation results, the detector table, diagnostics and model assumptions appear below the map. A link below the map jumps to results.

traffic-map.js renders local OSM orientation layers behind the traffic: Rhine, Main and other rivers, named water areas, forest/residential polygons, cities/towns and named peaks with source elevations. Major motorway numbers are labelled directly on the network. Mercator projection preserves local geographic proportions. A scale, north indication, zoom buttons and "Gesamtes Gebiet" reset support navigation. The canvas adapts to viewport size and device pixel ratio. Collapsing options, resizing or changing map layers does not recalculate the traffic model.

Manual wheel/button zoom and automatic section focus share limits of 0.5× to 12× the overview scale. The zoom-in button is disabled at the maximum. Clicking/tapping a motorway carriageway selects its actual model cell in the combobox, including sections without BASt stations. If a geometry edge crosses several model cells, the click position determines the cell; only that cell's clipped geometry is highlighted. Dragging, cancelled pointer gestures, right clicks and clicks on empty map areas do not select a section. Picking tolerance is in CSS pixels and works independently of display pixel ratio. Combobox selection centers and zooms to the section, reserving room for the open desktop options panel. On narrow screens the options overlay closes after selection to expose the focused road. Resetting the view does not remove a chosen restriction.

The supplied data/geography.json contains 5,373 OSM features over a wider context around the simulation area: 162 places, 1,843 peaks, 1,140 forest polygons, 1,072 residential polygons, 1,007 river ways and 149 water polygons (source timestamp 2026-12-01T20:58:13Z). Labels are selected by priority and available space. This is a selected orientation layer, not a complete topographic survey or an elevation/shaded-relief model; multipolygon relations are not assembled. Only closed way polygons exceeding minimum area are included, and linework is simplified with a 20 m ground tolerance. Foreground traffic and stations use the same projection as the background.

```powershell
python -m src.imports.import_geography
python -m src.imports.import_geography --refresh
python -m src.imports.import_geography --input saved-overpass.json
```

The geography importer makes 16 sequential cached queries to avoid large Overpass responses timing out. --tiles changes the number per axis; --endpoint can be repeated to replace the fallback list. Raw responses are stored in data/geography-cache and excluded from Git. The derived geography.json is intended to be versioned. Failed or partial imports preserve the existing output. No online map tiles or external frontend libraries are required; once imported, the orientation layers work offline. Missing geography does not block the simulation. Attribution: [OpenStreetMap contributors, ODbL](https://www.openstreetmap.org/copyright).

## Connected traffic and spillback model

traffic-flow.js implements a conservative, two-class network cell-transmission model, following the [sending/receiving approach described by Daganzo](https://its.berkeley.edu/publications/cell-transmission-model-network-traffic). This is a new JavaScript implementation, not a SUMO integration. Each cell has finite physical storage. Its outflow becomes inflow to connected cells at shared OSM node IDs. High downstream density reduces receiving supply and therefore upstream discharge. Queues can propagate through merges, diverges, interchange ramps and successive motorway sections. Blocked origin demand remains in external entry queues and is never discarded.

Consecutive OSM segments are combined only where the legal directed path has a unique successor and predecessor. Immediate U-turns along the reverse of the preceding segment are excluded. The initial mesh divides these paths into cells no longer than 500 m, retaining actual total length. A second pass combines adjacent cells into sections up to 1,000 m, only along simple one-to-one connections with equal road, kind, regular/optional lane counts, assumed-lane status, capacity and free-flow speed. All existing junctions and changes between model cells stay separate. Very short junction connectors remain separate too; the CFL time-step bound is not relaxed. Each initial cell uses the narrowest member lane count for capacity and storage and a length-weighted free-flow travel time. Aggregation retains total length, storage, travel time and the geometry-to-cell weights, so map picking and focus use the new sections. A restriction applies to the whole selected cell, rather than a single original geometry edge. Network links with different node IDs remain disconnected even if their coordinates coincide.

Run `npm run benchmark:aggregation` to compare the original mesh with 1 km and 1.5 km aggregation using the imported real OSM/BASt data. Optional `-- --hours=8 --repeats=1` covers the morning peak. On the development machine, the one-hour comparison (median of three timed runs after warm-up) decreased runtime from 1,266 to 1,090 ms (14%) and packed state size from 180,144 to 140,112 bytes (22%). These timings depend on hardware and load. A 1.5 km target took 1,051 ms; the small additional gain did not justify its lower spatial resolution. Coarser cells change transient queue locations and smooth their fronts, so trajectories are recalculated rather than reused or converted from the fine mesh. Neither cell count nor numerical resolution validates congestion against reality.

In the separate eight-hour weekday comparison, runtime decreased from 10,715 to 9,726 ms (9%). Cumulative exits changed by 0.25% and accumulated vehicle hours by −1.3%. Waiting vehicles including external queues changed from 7,390 to 6,657 (−9.9%), while summed congested cell length changed from 19.4 to 21.6 km. These grid-sensitive queue metrics are not numerically identical: coarsening averages density over a longer section and shifts the point where excess occupancy is classified as waiting. The coarser mesh is a deliberate performance/resolution tradeoff, not a result-preserving compression.

Units are metres, seconds and passenger-car equivalents (PCE). A light vehicle occupies one PCE; a heavy vehicle occupies two. Both actual vehicle count and PCE have independent conservation checks. Heavy vehicles move with their upstream mixture and are not recreated at observation points.

For length L, free speed v, backward wave speed w, occupancy n, jam storage N and capacity Q:

- Sending rate: min(Q, v × n / L).
- Receiving rate: min(Q, w × (N − n) / L).
- A one-to-one connection transfers the minimum sending/receiving volume.
- Cell occupancy changes by the sum of incoming transfers minus outgoing transfers.
- The time step satisfies the CFL bound for every cell. Minute, hour, closure and checkpoint boundaries split steps exactly.

Defaults: backward wave speed 15 km/h; jam density 150 PCE/km/lane; capacity per lane min(2,000 PCE/hour, triangular fundamental-diagram maximum). Numeric OSM speed limits are used up to 130 km/h; mph is converted. Missing/non-numeric speed limits assume 130 km/h on mainlines and 60 km/h on ramps. Missing lane counts assume two on mainlines and one on ramps. These are explicit model assumptions, not measured operating characteristics. Reducing open lanes lowers capacity without deleting vehicles already on the road.

Merges share downstream supply by incoming capacity priority and redistribute unused shares. At diverges, each incoming stream keeps fixed turning proportions (FIFO). If mainline and ramp alternatives both exist, 90% is assigned to mainlines and 10% to ramps, divided within each group by capacity; otherwise alternatives share by capacity. A saturated branch therefore blocks incoming streams requiring that branch. This whole-stream FIFO assumption can overstate blockage where real traffic has separate turn lanes. There is no individual route choice, destination assignment or lane-changing model.

## BASt boundary-flow estimation

Internal BASt stations are observation/comparison points, not independent injection points. For each graph entry, the first reachable profile within 30 km is found on the directed graph. Entries associated with the same profile initially share its total flow by entry capacity. Missing profiles or missing hourly observations remain identifiable; their unknown input is assumed zero without substituting invented traffic.

In BASt mode, boundary strengths are then estimated jointly. Unit source groups are routed through the uncongested network using the same fixed turning fractions. Their expected detector counts form a nonnegative linear response matrix. Regularized nonnegative least squares fits the hourly source strengths to all available internal counts, avoiding additional full-volume injection based on successive downstream meters. Original BASt observations remain unchanged. The UI reports the relative absolute residual of this uncongested fit for the selected hour.

This estimates boundary flows under assumed routing. It does not calibrate a full origin-destination matrix, turn fractions, congestion parameters or driver behaviour. Dynamic detector flows may differ substantially from measured hourly counts. The model cannot infer traffic demand suppressed by historical congestion. Results are scenarios, not validated predictions of actual queues.


## Map, counts and diagnostics

- "Fahrzeuge im Netz" sums actual vehicles once across simulation cells.
- "Wartende Fahrzeuge" combines the modelled excess above critical density within cells and vehicles waiting outside graph entries. It is not a count of individually stopped vehicles.
- "Strecke mit Rückstau" sums entire directional cells with more than 0.1 excess vehicle above critical density. Its spatial resolution is the mesh, now up to 1,000 m on uniform stretches; it is not a measured physical queue tail.
- The map is red above critical density, orange above 75% of critical occupancy, and green otherwise. Gray means no reachable profile-supported boundary inflow. Interchange/ramp traffic can be inferred through graph propagation without a local observation.
- Detector table outflows are mean actual vehicles/hour during the preceding simulation minute; BASt values are means for the displayed clock hour starting at the selected hour. These different time windows are labelled in the table explanation. Counts in multiple detector rows must not be summed as unique vehicles.
- The vehicle balance is initial stock + requested arrivals = exits + on-road stock + external queues. The UI shows its floating-point residual.

Every scenario starts empty at 00:00, without carry-over from the preceding day. Early-hour transients are therefore initial-condition effects. Historical day types are representative averages and are not replayed individual dates. Sources with insufficient evidence, inferred lanes/speeds, coarse bottleneck location, fixed turning fractions and FIFO assumptions limit interpretation.

## BASt sources and reproducible import

The importer downloads the official [2025 motorway hourly archive](https://www.bast.de/videos/2025_A_S.zip) (267,533,108 bytes compressed; about 1.9 GB uncompressed) and [2025 station/year-result export](https://www.bast.de/DE/Themen/Digitales/HF_1/Massnahmen/verkehrszaehlung/Daten/2025_1/Jawe2025.csv?view=renderTcDataExportCSV). Sources: Bundesanstalt für Straßen- und Verkehrswesen (BASt), [hourly data page](https://www.bast.de/DE/Themen/Digitales/HF_1/Massnahmen/verkehrszaehlung/Stundenwerte.html), [CC BY 4.0 usage terms](https://www.bast.de/DE/Themen/Digitales/HF_1/Massnahmen/verkehrszaehlung/Nutzungsbedingungen.html).

The CP1252, semicolon-separated national TXT is streamed without extraction. Stations are selected by official WGS84 coordinates in the OSM bounding box. Eight-digit station IDs combine TKNR and Zst. data/bast.json records coordinates, destinations, lane metadata, sample counts, profiles, source URLs, SHA-256 hashes, processing rules and import timestamp. Raw downloads are cached in data/bast-cache, excluded from Git. The compact derived JSON is intended to be versioned.

```powershell
python -m src.imports.import_bast --year 2025
python -m src.imports.import_bast --refresh
python -m src.imports.import_bast --input data/bast-cache/2025_A_S.zip --metadata data/bast-cache/stations-2025.csv
```

Offline imports require both --input and --metadata. --cache-dir and --output select alternative paths. Failed imports preserve an existing bast.json; output is replaced atomically after processing succeeds. Downloads retry transient failures up to three times. Cache has no automatic expiry. Other --year values require the same published schema and URL layout; 2025 is verified.

The [official format description](https://www.bast.de/DE/Themen/Digitales/HF_1/Massnahmen/verkehrszaehlung/pdf-dateien/datensatzbeschreibung-Stundendaten.pdf?__blob=publicationFile) governs hour numbering and quality flags:

- Hour 01 means 00:00–01:00, and 24 means 23:00–24:00, Europe/Berlin local time.
- Hourly means are separated into Mo–Fr excluding BASt-marked holidays, Saturdays excluding holidays, and Sundays/BASt-marked holidays. Vacation workdays remain in their corresponding weekday group. Values are constant within an hour.
- Only measured flags '-' (regular) and 'u' (irregular but valid) enter profiles. Estimates ('s'/'k'), missing/error values, unavailable classes and time-change hours ('z') are excluded. Negative values are not converted to zero. Missing bins remain null; measured zeros stay zero. No imputation. Duplicate station/date/hour records use the first record and are counted in quality.duplicates.
- Heavy traffic is Bus + LoA + Lzg when available; Lzg already includes Sat. Otherwise the device-specific BASt Lkw group is labelled separately. Heavy shares use paired Kfz observations from the same hours; heavySamples can be smaller than total-traffic samples. Missing heavy composition assumes 15% for model boundary traffic.

Live import on 2026-12-03: 8,348,280 national rows scanned; 718,320 regional rows; 118 station metadata records; 164 of 236 directions contain measured profiles. Of these metadata directions, 232 match OSM geometry. Both Mainflingen A45 directions are more than 300 m from eligible geometry; both Schiersteiner Kreuz (N) A643 directions lack enough local kilometre references to derive a direction. Station matching uses road reference, distance at most 300 m and heading difference at most 60 degrees. Bearings are derived from station coordinates ordered by Betriebskilometer within the same road/state, since general compass directions are not local tangents and kilometre sequences can restart across states. Automatic assignment is not manually verified for every station.

## OSM import

The importer downloads motorway and motorway_link ways, including whole ways crossing the Rhein-Main bounding box. data/network.json stores OSM IDs, directed nodes, actual geometry, lanes (null when missing), speed tags and length. Shared OSM node IDs preserve connectivity. [OSM attribution and ODbL](https://www.openstreetmap.org/copyright) apply. No external map tiles are loaded.

The importer queries four tiles sequentially and deduplicates whole ways by OSM ID. Public Overpass instances provide fallback, up to two attempts per endpoint and 60-second HTTP timeouts. See the [instance list and usage policies](https://wiki.openstreetmap.org/wiki/Overpass_API#Public_Overpass_API_instances). Successful responses are cached in data/osm-cache; restarting reuses them. --refresh requests newer data. Responses may have differing OSM timestamps; the output records the oldest and all distinct timestamps. Partial responses are rejected; failed/interrupted imports preserve an existing network.json. The normalized network is versioned; raw cache files are excluded from Git.

```powershell
python -m src.imports.import_osm --tiles 4
python -m src.imports.import_osm --endpoint https://your-overpass-server/api/interpreter --attempts 3 --timeout 90
python -m src.imports.import_osm --input overpass.json
```

--endpoint can be repeated to replace the fallback list. --tiles 4 makes 16 smaller queries with separate cache entries. --cache-dir and --output select paths. Offline input must be Overpass JSON with full way geometry; PBF is not supported. The live import produced 29,469 unique directed segments, source timestamp 2026-12-01T20:58:13Z. The v0.12 mesh contains 2,804 cells instead of 3,638, with all 1,149 junctions, 340 origins and 309 exits retained. Short junction connectors still set the global time step to about 0.225 s. Weekday BASt boundary fitting is rerun against the coarser graph; source profiles are not injected at interior observations. The boundary-fit residual is not a validation error for predicted real congestion.

## Verification

```powershell
npm test
python -m unittest discover -s tests/python -p "test_*.py"
```

JavaScript and Python tests cover the existing import, network, conservation and map behaviour, plus physical worksite/early-zone extents, ambiguous branches, congestion-drop activation, coarse Float64 replay, inflow/outflow stock balance, system vehicle hours, nearest-checkpoint backward seeking, independent sensitivity combinations, whole-day restrictions and explicit 24:00 handling, lane-specific display speeds, lossless checkpoint thinning, bounded braking, collision-free merging, realistic insertion throughput, preserved scenes on rate updates and optional shoulder labels. Browser tests also cover persistent-cache reload, eviction, namespace isolation and disabled storage.

An independent pass over the national BASt archive recomputed 54 hourly bins and sample counts (three stations, both directions, three day types, 00:00/08:00/17:00); all agreed exactly after rounding. For example, Heusenstamm A3 R1 has 5,195.096 vehicles/hour from 230 valid 08:00 weekday observations; R2 has 3,797.068 from 234 observations. Missing Rödelheim observations stayed null.

The full real-network weekday scenario at 08:00 conserves actual vehicles and PCE to within 0.00001 vehicle/PCE in the tested run. A complete Heusenstamm R1 closure from 07:00 to 09:00 reduces its simulated outlet to zero and increases upstream congestion. Browser checks cover day/time selection, rapid seeking, closure controls, map interaction, mobile layout and calculation errors. Outputs are model scenarios; these checks do not establish correspondence to observed real queues.
