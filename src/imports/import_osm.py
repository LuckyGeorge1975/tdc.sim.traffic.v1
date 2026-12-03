"""Import the Rhein-Main motorway graph using only the Python standard library."""

import argparse
import hashlib
import http.client
import json
import math
import pathlib
import re
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

P = pathlib.Path(__file__).resolve().parents[2]
BOX = (49.82, 8.15, 50.38, 9.12)
ENDPOINTS = (
    'https://ovp.dresel.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
    'https://overpass-api.de/api/interpreter',
)
RETRYABLE = {408, 429, 500, 502, 503, 504}


class ImportFailure(Exception):
    """An incomplete or unavailable dataset must never replace a good import."""


def validate(raw):
    if not isinstance(raw, dict) or not isinstance(raw.get('elements'), list):
        raise ImportFailure('Keine gültige Overpass-Antwort (elements fehlt).')
    if raw.get('remark'):
        raise ImportFailure('Unvollständige Overpass-Antwort: ' + str(raw['remark'])[:300])
    return raw


def atomic_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent,
                                         prefix=path.name + '.', suffix='.tmp', delete=False) as out:
            temporary = pathlib.Path(out.name)
            json.dump(data, out, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
        temporary.replace(path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def tiles(count):
    south, west, north, east = BOX
    for row in range(count):
        for col in range(count):
            yield (south + (north-south)*row/count, west + (east-west)*col/count,
                   south + (north-south)*(row+1)/count, west + (east-west)*(col+1)/count)


def query_for(box, timeout):
    bounds = ','.join(f'{value:.6f}' for value in box)
    seconds = max(1, int(timeout) - 10)
    return f'[out:json][timeout:{seconds}];way["highway"~"^motorway(_link)?$"]({bounds});out body geom;'


def fetch_tile(query, endpoints, attempts, timeout, cache_dir, refresh=False):
    cache = cache_dir / (hashlib.sha256(query.encode()).hexdigest() + '.json')
    if cache.exists() and not refresh:
        try:
            raw = validate(json.loads(cache.read_text(encoding='utf-8-sig')))
            print(f'  Cache: {cache.name[:12]}', flush=True)
            return raw
        except (ValueError, ImportFailure):
            print('  Cache ungültig; lade diesen Teilbereich erneut.', file=sys.stderr, flush=True)
    last_error = None
    for attempt in range(attempts):
        for endpoint in endpoints:
            print(f'  Abruf {attempt+1}/{attempts}: {endpoint}', flush=True)
            request = urllib.request.Request(
                endpoint, data=urllib.parse.urlencode({'data': query}).encode(),
                headers={'User-Agent': 'TrafficLabRheinMain/0.2 (local OSM import)',
                         'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json'})
            try:
                with urllib.request.urlopen(request, timeout=timeout) as response:
                    raw = validate(json.load(response))
            except urllib.error.HTTPError as error:
                if error.code not in RETRYABLE:
                    raise ImportFailure(f'{endpoint}: HTTP {error.code}; Anfrage oder Endpunkt prüfen.') from error
                last_error = f'HTTP {error.code} ({endpoint})'
                retry_after = error.headers.get('Retry-After', '') if error.headers else ''
                if retry_after.isdigit():
                    time.sleep(min(int(retry_after), 60))
            except (urllib.error.URLError, OSError, http.client.HTTPException,
                    ValueError, ImportFailure) as error:
                last_error = f'{endpoint}: {error}'
            else:
                atomic_json(cache, raw)
                return raw
            print(f'  Fehlgeschlagen: {last_error}', file=sys.stderr, flush=True)
        if attempt + 1 < attempts:
            delay = min(2 ** (attempt + 1), 30)
            print(f'  Neuer Versuch in {delay} Sekunden …', flush=True)
            time.sleep(delay)
    raise ImportFailure(f'Alle Abrufversuche fehlgeschlagen. Letzter Fehler: {last_error}')


def download(endpoints, attempts, timeout, tile_count, cache_dir, refresh=False):
    elements, timestamps = {}, set()
    for index, box in enumerate(tiles(tile_count), 1):
        print(f'Teilbereich {index}/{tile_count ** 2}', flush=True)
        raw = fetch_tile(query_for(box, timeout), endpoints, attempts, timeout, cache_dir, refresh)
        for element in raw['elements']:
            # Complete ways can cross several tile boundaries; retain each OSM object once.
            elements.setdefault((element['type'], element['id']), element)
        stamp = raw.get('osm3s', {}).get('timestamp_osm_base')
        if stamp:
            timestamps.add(stamp)
    stamps = sorted(timestamps)
    return {'elements': list(elements.values()),
            'osm3s': {'timestamp_osm_base': stamps[0] if stamps else None},
            'timestampRange': stamps}


def lanes(tags, direction, one):
    key = 'lanes:forward' if direction == 1 else 'lanes:backward'
    value = tags.get(key) or (tags.get('lanes') if one else None)
    return int(value) if value and value.isdigit() and int(value) > 0 else None


def lane_configuration(tags, direction, one):
    total = lanes(tags, direction, one)
    suffix = 'forward' if direction == 1 else 'backward'
    access = tags.get('access:lanes:' + suffix, tags.get('access:lanes', '') if one else '')
    entries = access.split('|')
    optional = entries.count('variable') if total and len(entries) == total else 0
    regular = total - optional if total and optional < total else total
    conditional = tags.get('lanes:' + suffix + ':conditional', tags.get('lanes:conditional', '') if one else '')
    additional = [int(n) for n in re.findall(r'(?:^|;)\s*(\d+)\s*@', conditional)]
    maximum = max([total or 0, *additional]) or None
    return dict(lanes=regular, maxLanes=maximum,
                optionalLanes=maximum-regular if maximum and regular else 0)


def build(raw):
    validate(raw)
    segments = []
    for way in raw['elements']:
        if way.get('type') != 'way':
            continue
        tags = way.get('tags', {})
        if tags.get('highway') not in ('motorway', 'motorway_link'):
            continue
        ids, geometry = way.get('nodes', []), way.get('geometry', [])
        if len(ids) < 2 or len(ids) != len(geometry):
            raise ImportFailure(f'Unvollständige Geometrie für OSM-Way {way.get("id")}.')
        one = tags.get('oneway', 'yes' if tags['highway'] == 'motorway' else 'no')
        directions = [-1] if one == '-1' else [1] if one in ('yes', '1', 'true') else [1, -1]
        for index in range(len(ids) - 1):
            a, b = geometry[index:index+2]
            p, q = [a['lon'], a['lat']], [b['lon'], b['lat']]
            if not all(math.isfinite(value) for value in p + q):
                raise ImportFailure(f'Ungültige Koordinaten für OSM-Way {way["id"]}.')
            length = math.hypot((q[0]-p[0])*111320*math.cos(math.radians((p[1]+q[1])/2)),
                                (q[1]-p[1])*111320)
            if length < .1:
                continue
            for direction in directions:
                segments.append(dict(
                    id=f'{way["id"]}:{index}:{direction}', way=way['id'],
                    fromNode=ids[index if direction == 1 else index+1],
                    toNode=ids[index+1 if direction == 1 else index],
                    geometry=[p, q] if direction == 1 else [q, p], length=round(length, 1),
                    road=tags.get('ref', ''), kind=tags['highway'],
                    **lane_configuration(tags, direction, len(directions) == 1),
                    maxspeed=tags.get('maxspeed:forward' if direction == 1 else 'maxspeed:backward',
                                      tags.get('maxspeed')), name=tags.get('name', '')))
    if not segments:
        raise ImportFailure('Keine Autobahnsegmente in den Eingabedaten gefunden.')
    return dict(source='OpenStreetMap contributors', license='ODbL 1.0',
                timestamp=raw.get('osm3s', {}).get('timestamp_osm_base'),
                timestampRange=raw.get('timestampRange', []), bbox=list(BOX), segments=segments)


def positive_int(value):
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError('muss mindestens 1 sein')
    return number


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input', type=pathlib.Path, help='Gespeicherte Overpass-JSON, ohne Netzwerkzugriff')
    parser.add_argument('--endpoint', action='append', help='Overpass-URL, mehrfach für eigene Ersatzserver')
    parser.add_argument('--attempts', type=positive_int, default=2, help='Versuche je Endpunkt (Standard: 2)')
    parser.add_argument('--timeout', type=positive_int, default=60, help='HTTP-Timeout in Sekunden (Standard: 60)')
    parser.add_argument('--tiles', type=positive_int, default=2, help='Teilbereiche je Achse (Standard: 2, also 4 Abfragen)')
    parser.add_argument('--cache-dir', type=pathlib.Path, default=P / 'data' / 'osm-cache')
    parser.add_argument('--refresh', action='store_true', help='Cache erneuern statt vorhandene Rohdaten zu verwenden')
    parser.add_argument('--output', type=pathlib.Path, default=P / 'data' / 'network.json')
    args = parser.parse_args(argv)
    try:
        raw = (json.loads(args.input.read_text(encoding='utf-8-sig')) if args.input else
               download(args.endpoint or ENDPOINTS, args.attempts, args.timeout,
                        args.tiles, args.cache_dir, args.refresh))
        network = build(raw)
        atomic_json(args.output, network)
    except (ImportFailure, OSError, ValueError, KeyError, TypeError) as error:
        print(f'OSM-Import fehlgeschlagen: {error}\n'
              'Ein vorhandenes network.json bleibt erhalten. Erfolgreiche Teilbereiche sind im Cache.\n'
              'Erneut starten oder --tiles 4 für kleinere Abfragen verwenden; '
              '--input overpass.json ermöglicht den Offline-Import.', file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print('\nImport abgebrochen. Vorhandenes Netz und Cache bleiben erhalten.', file=sys.stderr)
        return 130
    print(f'{len(network["segments"]):,} gerichtete Segmente: {args.output}', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
