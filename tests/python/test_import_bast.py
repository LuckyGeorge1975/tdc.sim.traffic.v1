"""Regression tests using small fixtures with the actual BASt column layout."""

import copy
import io
import json
import pathlib
import tempfile
import unittest
import zipfile
from contextlib import redirect_stdout, redirect_stderr
from unittest.mock import patch

from src.imports import import_bast as bast


METADATA_COLUMNS = ['TK_Nr', 'DZ_Nr', 'DZ_Name', 'Str_Kl', 'Str_Nr', 'Koor_WGS84_N',
                    'Koor_WGS84_E', 'Betriebs_km', 'Hi_Ri1', 'Hi_Ri2', 'Land_Code',
                    'Anz_Fs_Ri1', 'Anz_Fs_Ri2']
COLUMNS = ['TKNR', 'Zst', 'Strklas', 'Strnum', 'Datum', 'Stunde', 'Fahrtzw']
for direction in (1, 2):
    for kind in ('KFZ', 'Lkw', 'Bus', 'LoA', 'Lzg', 'Sat'):
        COLUMNS.extend([f'{kind}_R{direction}', f'K_{kind}_R{direction}'])


def table(columns, rows):
    return io.StringIO(';'.join(columns)+'\r\n'+'\r\n'.join(';'.join(str(r.get(k, '')) for k in columns) for r in rows))


def metadata_row(number=1, km=1, lat='50,1', lon='8,5', **extra):
    return {'TK_Nr': '5817', 'DZ_Nr': str(number).zfill(4), 'DZ_Name': 'Test',
            'Str_Kl': 'A', 'Str_Nr': '5', 'Koor_WGS84_N': lat, 'Koor_WGS84_E': lon,
            'Betriebs_km': str(km), 'Hi_Ri1': 'N', 'Hi_Ri2': 'S', 'Land_Code': 'HE',
            'Anz_Fs_Ri1': '3', 'Anz_Fs_Ri2': '3', **extra}


def hourly_row(**extra):
    row = {'TKNR': '5817', 'Zst': '0001', 'Strklas': 'A', 'Strnum': '5',
           'Datum': '250106', 'Stunde': '01', 'Fahrtzw': 'w'}
    for direction in (1, 2):
        for kind in ('KFZ', 'Lkw', 'Bus', 'LoA', 'Lzg', 'Sat'):
            row[f'{kind}_R{direction}'] = '100' if kind == 'KFZ' else '10' if kind == 'Lkw' else '-1'
            row[f'K_{kind}_R{direction}'] = '-' if kind in ('KFZ', 'Lkw') else 'x'
    return {**row, **extra}


class BastTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = pathlib.Path(self.temporary.name)
        self.enterContext(redirect_stdout(io.StringIO()))
        self.enterContext(redirect_stderr(io.StringIO()))
        self.stations = bast.station_metadata(table(METADATA_COLUMNS, [metadata_row(),
            metadata_row(2, 10, lat='50,0')]))

    def aggregate(self, rows):
        stations, stats = bast.aggregate(table(COLUMNS, rows), copy.deepcopy(self.stations), 2025)
        return stations[0]['directions'][0]['profiles'], stats

    def test_metadata_filters_region_and_preserves_full_station_id(self):
        self.assertEqual(self.stations[0]['id'], '58170001')
        self.assertEqual(self.stations[0]['lat'], 50.1)
        self.assertEqual(self.stations[0]['directions'][0]['bearing'], 0)
        self.assertEqual(self.stations[0]['directions'][1]['bearing'], 180)
        stations = bast.station_metadata(table(METADATA_COLUMNS, [metadata_row(),
            metadata_row(2, 10, lat='50,0'), metadata_row(3, 20, lat='51,0')]))
        self.assertEqual(len(stations), 2)

    def test_local_bearing_follows_kilometre_sequence_on_east_west_motorway(self):
        rows = [metadata_row(1, 1, lat='50,3', lon='8,0', Str_Nr='3'),
                metadata_row(2, 20, lat='50,1', lon='8,4', Str_Nr='3'),
                metadata_row(3, 30, lat='50,1', lon='8,6', Str_Nr='3'),
                metadata_row(4, 40, lat='50,1', lon='8,8', Str_Nr='3'),
                metadata_row(5, 80, lat='49,9', lon='9,1', Str_Nr='3'),
                metadata_row(6, 25, lat='49,5', lon='12,5', Str_Nr='3', Land_Code='BY')]
        stations = bast.station_metadata(table(METADATA_COLUMNS, rows))
        middle = next(s for s in stations if s['id'] == '58170003')
        self.assertAlmostEqual(middle['directions'][0]['bearing'], 270, delta=1)
        self.assertAlmostEqual(middle['directions'][1]['bearing'], 90, delta=1)

    def test_insufficient_direction_evidence_is_left_unmatched(self):
        station = bast.station_metadata(table(METADATA_COLUMNS, [metadata_row()]))[0]
        self.assertIsNone(station['directions'][0]['bearing'])

    def test_hour01_is_midnight_and_hour24_is_23_to_24(self):
        profiles, _ = self.aggregate([hourly_row(), hourly_row(Stunde='24', KFZ_R1='240')])
        self.assertEqual(profiles['weekday'][0]['vehicles'], 100)
        self.assertEqual(profiles['weekday'][23]['vehicles'], 240)
        self.assertIsNone(profiles['weekday'][1]['vehicles'])

    def test_sunday_and_official_holidays_use_the_holiday_profile(self):
        profiles, _ = self.aggregate([hourly_row(Datum='250104'), hourly_row(Datum='250105'),
                                     hourly_row(Datum='250101', Fahrtzw='s', KFZ_R1='300')])
        self.assertEqual(profiles['saturday'][0]['vehicles'], 100)
        self.assertEqual(profiles['sunday'][0]['vehicles'], 200)
        self.assertEqual(profiles['sunday'][0]['samples'], 2)
        self.assertIsNone(profiles['weekday'][0]['vehicles'])

    def test_estimates_errors_missing_and_dst_are_not_counted_as_measurements(self):
        rows = [hourly_row(Stunde=str(i+1), K_KFZ_R1=flag)
                for i, flag in enumerate(['-', 'u', 's', 'k', 'a', 'd', 'x', 'z', ''])]
        rows.append(hourly_row(Stunde='10', KFZ_R1='-1'))
        profiles, _ = self.aggregate(rows)
        self.assertEqual([x['samples'] for x in profiles['weekday'][:10]], [1, 1, 0, 0, 0, 0, 0, 0, 0, 0])

    def test_measured_zero_is_preserved_and_missing_remains_null(self):
        profiles, _ = self.aggregate([hourly_row(KFZ_R1='0', Lkw_R1='0')])
        self.assertEqual(profiles['weekday'][0]['vehicles'], 0)
        self.assertEqual(profiles['weekday'][0]['samples'], 1)
        self.assertIsNone(profiles['weekday'][1]['vehicles'])

    def test_sv_is_bus_plus_loa_plus_lzg_without_adding_sat_twice(self):
        row = hourly_row(Bus_R1='1', K_Bus_R1='-', LoA_R1='5', K_LoA_R1='-',
                         Lzg_R1='10', K_Lzg_R1='-', Sat_R1='8', K_Sat_R1='-')
        profiles, _ = self.aggregate([row])
        hour = profiles['weekday'][0]
        self.assertEqual(hour['heavyShare'], .16)
        self.assertEqual(hour['heavyMethod'], 'sv')

    def test_heavy_share_uses_paired_vehicle_totals_and_labels_lkw_fallback(self):
        profiles, _ = self.aggregate([hourly_row(KFZ_R1='100', Lkw_R1='10'),
                                     hourly_row(Datum='250107', KFZ_R1='300', Lkw_R1='60'),
                                     hourly_row(Datum='250108', KFZ_R1='500', Lkw_R1='-1', K_Lkw_R1='x')])
        hour = profiles['weekday'][0]
        self.assertEqual(hour['vehicles'], 300)
        self.assertEqual(hour['heavyShare'], .175)
        self.assertEqual(hour['samples'], 3)
        self.assertEqual(hour['heavySamples'], 2)
        self.assertEqual(hour['heavyMethod'], 'lkw')

    def test_duplicates_do_not_inflate_sample_counts(self):
        profiles, stats = self.aggregate([hourly_row(), hourly_row()])
        self.assertEqual(profiles['weekday'][0]['samples'], 1)
        self.assertEqual(stats['duplicates'], 1)

    def test_road_mismatch_and_wrong_year_fail_import(self):
        for row in [hourly_row(Strnum='3'), hourly_row(Datum='240106')]:
            with self.assertRaises(bast.ImportFailure):
                self.aggregate([row])

    def test_offline_cli_produces_profiles_and_source_hashes_without_network(self):
        archive, metadata, output = self.root/'hours.zip', self.root/'stations.csv', self.root/'bast.json'
        metadata.write_text(table(METADATA_COLUMNS, [metadata_row(), metadata_row(2, 10, lat='50,0')]).getvalue(), encoding='cp1252')
        with zipfile.ZipFile(archive, 'w') as stream:
            stream.writestr('2025_A_S.txt', table(COLUMNS, [hourly_row()]).getvalue().encode('cp1252'))
        with patch.object(bast.urllib.request, 'urlopen') as http:
            self.assertEqual(bast.main(['--input', str(archive), '--metadata', str(metadata), '--output', str(output)]), 0)
            http.assert_not_called()
        data = json.loads(output.read_text(encoding='utf-8'))
        self.assertEqual(data['stations'][0]['directions'][0]['profiles']['weekday'][0]['vehicles'], 100)
        self.assertEqual(data['sourceHashes']['hourly'], bast.sha256(archive))
        self.assertEqual(data['license'], 'CC BY 4.0')

    def test_failed_import_preserves_existing_profiles(self):
        archive, metadata, output = self.root/'hours.zip', self.root/'stations.csv', self.root/'bast.json'
        archive.write_text('broken', encoding='utf-8')
        metadata.write_text(table(METADATA_COLUMNS, [metadata_row()]).getvalue(), encoding='cp1252')
        output.write_text('previous profiles', encoding='utf-8')
        self.assertEqual(bast.main(['--input', str(archive), '--metadata', str(metadata), '--output', str(output)]), 1)
        self.assertEqual(output.read_text(encoding='utf-8'), 'previous profiles')


if __name__ == '__main__':
    unittest.main()
