"""Import official BASt hourly motorway counts as regional mean daily profiles.

No third-party packages. Stream the national ZIP instead of extracting its ~2 GB TXT.
Only regular/irregular measured counts (-/u) enter the profiles, never estimates.
"""

import argparse
import collections
import csv
import datetime as dt
import hashlib
import io
import json
import math
import pathlib
import sys
import time
import urllib.error
import urllib.request
import zipfile

from .import_osm import BOX, ImportFailure, atomic_json, positive_int

ROOT = pathlib.Path(__file__).resolve().parents[2]
BASE = 'https://www.bast.de/DE/Themen/Digitales/HF_1/Massnahmen/verkehrszaehlung/'
COMPASS = {'N': 0, 'NO': 45, 'O': 90, 'SO': 135, 'S': 180, 'SW': 225, 'W': 270, 'NW': 315}
DAY_TYPES = ('weekday', 'saturday', 'sunday')
ACCEPTED_FLAGS = {'-', 'u'}


def number(value):
    value = (value or '').strip().replace('.', '').replace(',', '.')
    return float(value) if value else None


def heading(a, b):
    return math.degrees(math.atan2((b['lon']-a['lon'])*math.cos(math.radians(a['lat'])),
                                   b['lat']-a['lat'])) % 360


def station_metadata(stream, bbox=BOX):
    reader = csv.DictReader(stream, delimiter=';')
    required = {'TK_Nr', 'DZ_Nr', 'Str_Kl', 'Str_Nr', 'Koor_WGS84_N', 'Koor_WGS84_E',
                'Betriebs_km', 'Hi_Ri1', 'Hi_Ri2'}
    if not required.issubset(reader.fieldnames or []):
        raise ImportFailure('Unbekanntes BASt-Zählstellenformat; erforderliche Spalten fehlen.')
    all_stations = []
    for row in reader:
        if (row.get('Str_Kl') or '').strip() != 'A':
            continue
        lat, lon, km = (number(row.get(k)) for k in ('Koor_WGS84_N', 'Koor_WGS84_E', 'Betriebs_km'))
        if lat is None or lon is None or not math.isfinite(lat+lon):
            continue
        station = dict(id=row['TK_Nr'].strip().zfill(4)+row['DZ_Nr'].strip().zfill(4),
                       name=(row.get('DZ_Name') or '').strip(), road='A'+row['Str_Nr'].strip(),
                       state=(row.get('Land_Code') or row.get('Land_Nr') or '').strip(),
                       lat=lat, lon=lon, km=km, directions=[])
        for direction in (1, 2):
            suffix = f'Ri{direction}'
            station['directions'].append(dict(
                direction=direction, bearing=None, compass=(row.get('Hi_'+suffix) or '').strip(),
                destination=(row.get('Fernziel_'+suffix) or '').strip(),
                localDestination=(row.get('Nahziel_'+suffix) or '').strip(),
                lanes=number(row.get('Anz_Fs_'+suffix))))
        all_stations.append(station)
    # Hi_Ri is the motorway's general direction, not the local tangent (e.g. A3).
    # Infer kilometre orientation from distant reference stations, then use local neighbours.
    roads = collections.defaultdict(list)
    for station in all_stations:
        if station['km'] is not None:
            # Kilometre sequences can restart across state boundaries.
            roads[(station['road'], station['state'])].append(station)
    for road_stations in roads.values():
        road_stations.sort(key=lambda s: s['km'])
        first, last = road_stations[0], road_stations[-1]
        for station in road_stations:
            local = [s for s in road_stations if .003 < abs(s['lat']-station['lat'])+abs(s['lon']-station['lon']) < .5]
            lower = max((s for s in local if s['km'] < station['km']-.25), key=lambda s: s['km'], default=station)
            upper = min((s for s in local if s['km'] > station['km']+.25), key=lambda s: s['km'], default=station)
            for direction in station['directions']:
                compass = COMPASS.get(direction['compass'])
                if compass is None or first['km'] == last['km']:
                    direction['bearing'] = None
                    continue
                alignment = math.cos(math.radians(heading(first, last)-compass))
                if abs(alignment) < .15 or lower is upper:
                    direction['bearing'] = None
                    continue
                sign = 1 if alignment > 0 else -1
                direction['bearing'] = round((heading(lower, upper) + (180 if sign < 0 else 0)) % 360, 2)
                direction['directionMethod'] = 'BASt kilometre order and neighbouring station coordinates'
    south, west, north, east = bbox
    regional = [s for s in all_stations if south <= s['lat'] <= north and west <= s['lon'] <= east]
    if not regional:
        raise ImportFailure('Keine Autobahnzählstellen im Simulationsgebiet gefunden.')
    if len({s['id'] for s in regional}) != len(regional):
        raise ImportFailure('Doppelte Zählstellenkennungen in den Metadaten.')
    return regional


def bucket():
    return dict(total=0, samples=0, sv=0, svTotal=0, svSamples=0,
                lkw=0, lkwTotal=0, lkwSamples=0)


def measured(value, flag):
    try:
        count = int(value.strip())
    except ValueError:
        return None
    return count if count >= 0 and flag.strip() in ACCEPTED_FLAGS else None


def aggregate(stream, stations, year):
    header = next((line.strip() for line in stream if line.strip()), '')
    columns = {name.strip().upper(): i for i, name in enumerate(header.split(';'))}
    required = {'TKNR', 'ZST', 'STRKLAS', 'STRNUM', 'DATUM', 'STUNDE', 'FAHRTZW'}
    for direction in (1, 2):
        required.update({f'KFZ_R{direction}', f'K_KFZ_R{direction}'})
    if not required.issubset(columns):
        raise ImportFailure('Unbekanntes BASt-Stundenformat; erforderliche Spalten fehlen.')
    wanted = {s['id']: s for s in stations}
    accum = {s['id']: {str(d): {day: [bucket() for _ in range(24)] for day in DAY_TYPES}
                          for d in (1, 2)} for s in stations}
    seen = collections.defaultdict(set)
    stats = dict(scannedRows=0, regionalRows=0, duplicates=0, invalidRows=0, flags={})
    flags = collections.Counter()
    for line in stream:
        if not line.strip():
            continue
        stats['scannedRows'] += 1
        if stats['scannedRows'] % 1000000 == 0:
            print(f'  {stats["scannedRows"]:,} nationale Stundenzeilen gelesen …', flush=True)
        start = line.split(';', 2)
        if len(start) < 3:
            raise ImportFailure('Beschädigte Stundenzeile ohne Stationskennung.')
        key = start[0].strip().zfill(4) + start[1].strip().zfill(4)
        if key not in wanted:
            continue
        values = line.rstrip('\r\n').split(';')
        if len(values) < len(columns):
            raise ImportFailure(f'Unvollständige Stundenzeile für {key}.')
        def field(name):
            index = columns.get(name.upper())
            return values[index].strip() if index is not None else ''
        if field('Strklas') != 'A' or 'A'+field('Strnum') != wanted[key]['road']:
            raise ImportFailure(f'Widersprüchliche Straße für Zählstelle {key}.')
        try:
            date = dt.datetime.strptime(field('Datum'), '%y%m%d').date()
            hour = int(field('Stunde')) - 1
            if date.year != year or not 0 <= hour < 24:
                raise ValueError('Jahr/Stunde außerhalb des erwarteten Bereichs')
        except ValueError as error:
            raise ImportFailure(f'Ungültiges Datum/Stunde für {key}: {error}') from error
        slot = date.toordinal()*24 + hour
        if slot in seen[key]:
            stats['duplicates'] += 1
            continue
        seen[key].add(slot)
        stats['regionalRows'] += 1
        day = ('sunday' if date.weekday() == 6 or field('Fahrtzw').lower() == 's' else
               'saturday' if date.weekday() == 5 else 'weekday')
        for direction in (1, 2):
            suffix = f'_R{direction}'
            flag = field('K_KFZ'+suffix)
            flags[flag or '(empty)'] += 1
            total = measured(field('KFZ'+suffix), flag)
            if total is None:
                stats['invalidRows'] += 1
                continue
            item = accum[key][str(direction)][day][hour]
            item['total'] += total
            item['samples'] += 1
            # Lzg already includes articulated vehicles; Sat must not be added again.
            heavy = [measured(field(kind+suffix), field('K_'+kind+suffix))
                     for kind in ('Bus', 'LoA', 'Lzg')]
            if all(value is not None for value in heavy) and sum(heavy) <= total:
                item['sv'] += sum(heavy)
                item['svTotal'] += total
                item['svSamples'] += 1
            lkw = measured(field('Lkw'+suffix), field('K_Lkw'+suffix))
            if lkw is not None and lkw <= total:
                item['lkw'] += lkw
                item['lkwTotal'] += total
                item['lkwSamples'] += 1
    for station in stations:
        for direction in station['directions']:
            profiles = accum[station['id']][str(direction['direction'])]
            direction['profiles'] = {}
            for day, hours in profiles.items():
                result = []
                for item in hours:
                    method = 'sv' if item['svSamples'] else 'lkw' if item['lkwSamples'] else None
                    total = item[method+'Total'] if method else 0
                    result.append(dict(
                        vehicles=round(item['total']/item['samples'], 3) if item['samples'] else None,
                        samples=item['samples'],
                        heavyShare=round(item[method]/total, 6) if total else None,
                        heavySamples=item[method+'Samples'] if method else 0,
                        heavyMethod=method))
                direction['profiles'][day] = result
    stats['flags'] = dict(sorted(flags.items()))
    if not stats['regionalRows']:
        raise ImportFailure('Keine Stundenwerte für die regionalen Zählstellen gefunden.')
    return stations, stats


def cached_download(url, path, refresh=False):
    if path.exists() and not refresh:
        print(f'Cache: {path.name}', flush=True)
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix+'.part')
    try:
        for attempt in range(3):
            print(f'Download: {url} (Versuch {attempt+1}/3)', flush=True)
            try:
                request = urllib.request.Request(url, headers={'User-Agent': 'TrafficLabRheinMain/0.3'})
                with urllib.request.urlopen(request, timeout=90) as response, temporary.open('wb') as out:
                    while chunk := response.read(1024*1024):
                        out.write(chunk)
                if path.suffix == '.zip' and not zipfile.is_zipfile(temporary):
                    raise ImportFailure('Server hat kein ZIP-Archiv geliefert.')
                temporary.replace(path)
                return path
            except (OSError, ImportFailure) as error:
                if isinstance(error, urllib.error.HTTPError) and error.code not in (408, 429, 500, 502, 503, 504):
                    raise
                if attempt == 2:
                    raise
                print(f'  Download fehlgeschlagen: {error}', file=sys.stderr, flush=True)
                time.sleep(2**(attempt+1))
    finally:
        temporary.unlink(missing_ok=True)


def sha256(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        while chunk := stream.read(1024*1024):
            digest.update(chunk)
    return digest.hexdigest()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--year', type=positive_int, default=2025)
    parser.add_argument('--input', type=pathlib.Path, help='Lokales BASt-Autobahn-Stundenarchiv (.zip)')
    parser.add_argument('--metadata', type=pathlib.Path, help='Lokaler BASt-Jahresergebnisexport (.csv)')
    parser.add_argument('--cache-dir', type=pathlib.Path, default=ROOT/'data'/'bast-cache')
    parser.add_argument('--output', type=pathlib.Path, default=ROOT/'data'/'bast.json')
    parser.add_argument('--refresh', action='store_true')
    args = parser.parse_args(argv)
    archive_url = f'https://www.bast.de/videos/{args.year}_A_S.zip'
    metadata_url = BASE+f'Daten/{args.year}_1/Jawe{args.year}.csv?view=renderTcDataExportCSV'
    try:
        if bool(args.input) != bool(args.metadata):
            raise ImportFailure('--input und --metadata für einen Offline-Import gemeinsam angeben.')
        archive = args.input or cached_download(archive_url, args.cache_dir/f'{args.year}_A_S.zip', args.refresh)
        metadata = args.metadata or cached_download(metadata_url, args.cache_dir/f'stations-{args.year}.csv', args.refresh)
        with metadata.open(encoding='cp1252', newline='') as stream:
            stations = station_metadata(stream)
        print(f'{len(stations)} regionale Zählstellen; lese Stundenwerte …', flush=True)
        with zipfile.ZipFile(archive) as source:
            members = [name for name in source.namelist() if pathlib.PurePosixPath(name).name == f'{args.year}_A_S.txt']
            if len(members) != 1:
                raise ImportFailure('Das ZIP enthält keine eindeutige Autobahn-Stundendatei für dieses Jahr.')
            with source.open(members[0]) as data, io.TextIOWrapper(data, encoding='cp1252', newline='') as stream:
                stations, stats = aggregate(stream, stations, args.year)
        result = dict(schemaVersion=1, year=args.year, bbox=list(BOX), stations=stations, quality=stats,
                      source='Bundesanstalt für Straßen- und Verkehrswesen (BASt)', license='CC BY 4.0',
                      sourceUrls={'hourly': archive_url, 'metadata': metadata_url,
                                  'terms': BASE+'Nutzungsbedingungen.html',
                                  'format': BASE+'pdf-dateien/datensatzbeschreibung-Stundendaten.pdf?__blob=publicationFile'},
                      sourceHashes={'hourly': sha256(archive), 'metadata': sha256(metadata)},
                      importedAt=dt.datetime.now(dt.timezone.utc).isoformat(),
                      method={'acceptedFlags': sorted(ACCEPTED_FLAGS), 'hour01': '00:00-01:00 Europe/Berlin',
                              'aggregation': 'arithmetic mean by day type and hour; no imputation',
                              'dayTypes': {'weekday': 'Mon-Fri excluding holidays marked by BASt',
                                           'saturday': 'Saturday excluding holidays marked by BASt',
                                           'sunday': 'Sundays and holidays marked by BASt'},
                              'heavy': 'Bus+LoA+Lzg (SV); otherwise device-specific Lkw group, separately labelled'})
        atomic_json(args.output, result)
        print(f'{len(stations)} Zählstellen, {stats["regionalRows"]:,} regionale Stundenzeilen → {args.output}', flush=True)
        return 0
    except (ImportFailure, OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile) as error:
        print(f'BASt-Import fehlgeschlagen: {error}\nEine vorhandene bast.json bleibt erhalten.', file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print('\nImport abgebrochen. Vorhandene Profildaten bleiben erhalten.', file=sys.stderr)
        return 130


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
    sys.exit(main())
