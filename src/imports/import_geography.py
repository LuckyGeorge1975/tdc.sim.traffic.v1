"""Import local OSM orientation layers: rivers, water, forests, towns and peaks."""

import argparse
import math
import pathlib
import sys

from .import_osm import ENDPOINTS, ImportFailure, atomic_json, fetch_tile, validate, positive_int

ROOT = pathlib.Path(__file__).resolve().parents[2]
BOX = (49.65, 7.6, 50.6, 9.65)


def query_for(box):
    bounds = ','.join(f'{value:.6f}' for value in box)
    return ('[out:json][timeout:50];('
            f'way[waterway=river]({bounds});'
            f'way[natural=water][name]({bounds});'
            f'way[landuse=forest]({bounds});'
            f'way[natural=wood]({bounds});'
            f'way[landuse=residential]({bounds});'
            f'node[place~"^(city|town)$"][name]({bounds});'
            f'node[natural=peak][name][ele]({bounds});'
            ');out body geom;')


def projected(point):
    lon, lat = point
    return (6378137*math.radians(lon), 6378137*math.log(math.tan(math.pi/4+math.radians(lat)/2)))


def simplify(points, tolerance=20):
    """Douglas-Peucker in local ground metres; keep polygon closure and endpoints."""
    if len(points) < 4:
        return points
    xy = [projected(point) for point in points]
    scale = math.cos(math.radians(points[0][1]))
    threshold = (tolerance/scale)**2
    keep, stack = {0, len(points)-1}, [(0, len(points)-1)]
    while stack:
        first, last = stack.pop()
        ax, ay = xy[first]
        bx, by = xy[last]
        dx, dy = bx-ax, by-ay
        largest, candidate = threshold, None
        for i in range(first+1, last):
            px, py = xy[i]
            t = max(0, min(1, ((px-ax)*dx+(py-ay)*dy)/(dx*dx+dy*dy or 1)))
            distance = (px-ax-t*dx)**2+(py-ay-t*dy)**2
            if distance > largest:
                largest, candidate = distance, i
        if candidate is not None:
            keep.add(candidate)
            stack.extend([(first, candidate), (candidate, last)])
    return [points[i] for i in sorted(keep)]


def area(points):
    xy = [projected(point) for point in points]
    # Translate before the shoelace sum to avoid subtracting large global coordinates.
    origin = xy[0]
    xy = [(x-origin[0], y-origin[1]) for x, y in xy]
    return abs(sum(a[0]*b[1]-b[0]*a[1] for a, b in zip(xy, xy[1:])))/2*math.cos(math.radians(points[0][1]))**2


def build(raw):
    validate(raw)
    features, seen = [], set()
    for element in raw['elements']:
        key = (element.get('type'), element.get('id'))
        if key in seen:
            continue
        seen.add(key)
        tags = element.get('tags', {})
        props = {'name': tags.get('name', ''), 'osmId': element['id']}
        if element['type'] == 'node':
            point = [element['lon'], element['lat']]
            if tags.get('place') in ('city', 'town'):
                props.update(kind='place', place=tags['place'])
                population = tags.get('population', '').replace(' ', '').replace('.', '')
                props['population'] = int(population) if population.isdigit() else 0
            elif tags.get('natural') == 'peak':
                try:
                    elevation = float(tags['ele'].replace(',', '.'))
                except (KeyError, ValueError):
                    continue
                if not math.isfinite(elevation) or elevation < 250:
                    continue
                props.update(kind='peak', elevation=elevation)
            else:
                continue
            geometry = {'type': 'Point', 'coordinates': point}
        elif element['type'] == 'way':
            points = [[p['lon'], p['lat']] for p in element.get('geometry', [])]
            if len(points) < 2:
                continue
            if tags.get('waterway') == 'river':
                props['kind'] = 'river'
                geometry = {'type': 'LineString', 'coordinates': simplify(points)}
            else:
                if points[0] != points[-1] or len(points) < 4:
                    continue
                kind = ('water' if tags.get('natural') == 'water' else
                        'forest' if tags.get('landuse') == 'forest' or tags.get('natural') == 'wood' else
                        'urban' if tags.get('landuse') == 'residential' else None)
                if kind is None or area(points) < {'forest': 150000, 'water': 30000, 'urban': 300000}[kind]:
                    continue
                ring = simplify(points)
                if len(ring) < 4:
                    continue
                props['kind'] = kind
                geometry = {'type': 'Polygon', 'coordinates': [ring]}
        else:
            continue
        features.append({'type': 'Feature', 'properties': props, 'geometry': geometry})
    if not any(f['properties']['kind'] == 'river' for f in features) or not any(f['properties']['kind'] == 'place' for f in features):
        raise ImportFailure('Orientierungsdaten enthalten keine Flüsse oder Orte.')
    return {'type': 'FeatureCollection', 'source': 'OpenStreetMap contributors', 'license': 'ODbL 1.0',
            'timestamp': raw.get('osm3s', {}).get('timestamp_osm_base'), 'bbox': list(BOX), 'features': features,
            'description': 'Selected OSM ways and nodes, simplified by 20 m; incomplete orientation layers, not a full base map.'}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input', type=pathlib.Path, help='Gespeicherte Overpass-JSON ohne Netzwerkabruf')
    parser.add_argument('--endpoint', action='append')
    parser.add_argument('--refresh', action='store_true')
    parser.add_argument('--tiles', type=positive_int, default=4, help='Teilbereiche je Achse (Standard: 4)')
    parser.add_argument('--output', type=pathlib.Path, default=ROOT/'data'/'geography.json')
    args = parser.parse_args(argv)
    try:
        if args.input:
            import json
            raw = json.loads(args.input.read_text(encoding='utf-8-sig'))
        else:
            elements, stamps = {}, set()
            south, west, north, east = BOX
            for row in range(args.tiles):
                for col in range(args.tiles):
                    print(f'Orientierungsdaten: Teilbereich {row*args.tiles+col+1}/{args.tiles**2}', flush=True)
                    box = (south+(north-south)*row/args.tiles, west+(east-west)*col/args.tiles,
                           south+(north-south)*(row+1)/args.tiles, west+(east-west)*(col+1)/args.tiles)
                    part = fetch_tile(query_for(box), args.endpoint or ENDPOINTS, 2, 60,
                                      ROOT/'data'/'geography-cache', args.refresh)
                    for element in part['elements']:
                        elements.setdefault((element['type'], element['id']), element)
                    stamp = part.get('osm3s', {}).get('timestamp_osm_base')
                    if stamp:
                        stamps.add(stamp)
            raw = {'elements': list(elements.values()), 'osm3s': {'timestamp_osm_base': min(stamps) if stamps else None}}
        result = build(raw)
        atomic_json(args.output, result)
        counts = {}
        for feature in result['features']:
            kind = feature['properties']['kind']
            counts[kind] = counts.get(kind, 0)+1
        print(f'{len(result["features"])} Orientierungsmerkmale: {counts} → {args.output}')
        return 0
    except (ImportFailure, OSError, ValueError, KeyError, TypeError) as error:
        print(f'Geografie-Import fehlgeschlagen: {error}. Vorhandene geography.json bleibt erhalten.', file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print('Geografie-Import abgebrochen.', file=sys.stderr)
        return 130


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
    sys.exit(main())
