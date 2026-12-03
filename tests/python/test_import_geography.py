import io
import json
import pathlib
import tempfile
import unittest
from contextlib import redirect_stdout, redirect_stderr

from src.imports.import_geography import build, main, simplify
from src.imports.import_osm import ImportFailure


def way(osm_id, tags, points):
    return {'type': 'way', 'id': osm_id, 'tags': tags,
            'geometry': [{'lon': p[0], 'lat': p[1]} for p in points]}


RING = [[8, 50], [8.02, 50], [8.02, 50.02], [8, 50.02], [8, 50]]
BASE = [way(1, {'waterway': 'river', 'name': 'Testfluss'}, [[8, 50], [8.1, 50.1]]),
        {'type': 'node', 'id': 2, 'lon': 8.1, 'lat': 50.1,
         'tags': {'place': 'city', 'name': 'Teststadt', 'population': '12.345'}}]


class GeographyTests(unittest.TestCase):
    def test_layer_classification_keeps_source_names_coordinates_and_elevation(self):
        raw = {'elements': BASE+[way(3, {'landuse': 'forest'}, RING),
               way(4, {'natural': 'water', 'name': 'Testsee'}, RING),
               way(5, {'landuse': 'residential'}, RING),
               {'type': 'node', 'id': 6, 'lon': 8.2, 'lat': 50.2,
                'tags': {'natural': 'peak', 'ele': '879,5', 'name': 'Testgipfel'}}]}
        result = build(raw)
        self.assertEqual({f['properties']['kind'] for f in result['features']},
                         {'river', 'place', 'forest', 'water', 'urban', 'peak'})
        peak = next(f for f in result['features'] if f['properties']['kind'] == 'peak')
        self.assertEqual(peak['properties']['elevation'], 879.5)
        self.assertEqual(peak['geometry']['coordinates'], [8.2, 50.2])
        self.assertEqual(result['license'], 'ODbL 1.0')

    def test_duplicates_open_polygons_and_tiny_landcover_are_not_invented(self):
        raw = {'elements': BASE+BASE+[way(3, {'landuse': 'forest'}, RING[:-1]),
              way(4, {'natural': 'water'}, [[8, 50], [8.00001, 50], [8.00001, 50.00001], [8, 50]])]}
        self.assertEqual(len(build(raw)['features']), 2)

    def test_simplification_preserves_endpoints_polygon_closure_and_large_bends(self):
        points = [[8, 50], [8.0001, 50], [8.0002, 50], [8.0003, 50], [8.02, 50.02]]
        simplified = simplify(points)
        self.assertEqual(simplified[0], points[0])
        self.assertEqual(simplified[-1], points[-1])
        polygon = simplify(RING)
        self.assertEqual(polygon[0], polygon[-1])
        self.assertGreaterEqual(len(polygon), 4)

    def test_partial_or_empty_responses_are_rejected(self):
        for raw in [{'elements': BASE, 'remark': 'Query timed out'}, {'elements': []}]:
            with self.assertRaises(ImportFailure):
                build(raw)

    def test_failed_offline_import_preserves_existing_geography(self):
        with tempfile.TemporaryDirectory() as root:
            source, output = pathlib.Path(root)/'partial.json', pathlib.Path(root)/'geography.json'
            source.write_text(json.dumps({'elements': BASE, 'remark': 'timeout'}), encoding='utf-8')
            output.write_text('existing geography', encoding='utf-8')
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                result = main(['--input', str(source), '--output', str(output)])
            self.assertEqual(result, 1)
            self.assertEqual(output.read_text(encoding='utf-8'), 'existing geography')


if __name__ == '__main__':
    unittest.main()
