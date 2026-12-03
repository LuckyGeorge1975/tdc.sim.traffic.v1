"""Offline regression tests for download recovery and graph integrity."""

import copy
import io
import json
import pathlib
import tempfile
import unittest
import urllib.error
from contextlib import redirect_stderr, redirect_stdout
from unittest.mock import patch

from src.imports import import_osm as osm


WAY = {'type': 'way', 'id': 42, 'nodes': [101, 102, 103],
       'geometry': [{'lon': 8.6, 'lat': 50.1}, {'lon': 8.61, 'lat': 50.11},
                    {'lon': 8.62, 'lat': 50.12}],
       'tags': {'highway': 'motorway', 'ref': 'A 5', 'lanes': '3'}}
RAW = {'elements': [WAY], 'osm3s': {'timestamp_osm_base': '2026-01-01T00:00:00Z'}}


def response(data=RAW):
    return io.BytesIO(json.dumps(data).encode())


class ImportTests(unittest.TestCase):
    def test_variable_access_lane_is_optional_not_permanently_open(self):
        way = copy.deepcopy(WAY)
        way['tags'].update({'lanes': '4', 'access:lanes': 'yes|yes|yes|variable'})
        segment = osm.build({'elements': [way]})['segments'][0]
        self.assertEqual((segment['lanes'], segment['maxLanes'], segment['optionalLanes']), (3, 4, 1))

    def test_conditional_and_directional_lanes_do_not_create_extra_lanes_from_a_shoulder(self):
        self.assertEqual(osm.lane_configuration({'lanes': '3', 'shoulder': 'right'}, 1, True),
                         {'lanes': 3, 'maxLanes': 3, 'optionalLanes': 0})
        self.assertEqual(osm.lane_configuration({'lanes': '3', 'lanes:conditional': '4 @ (signals)'}, 1, True),
                         {'lanes': 3, 'maxLanes': 4, 'optionalLanes': 1})
        tags = {'lanes:forward': '4', 'access:lanes:forward': 'yes|yes|yes|variable', 'lanes:backward': '2'}
        self.assertEqual(osm.lane_configuration(tags, 1, False)['optionalLanes'], 1)
        self.assertEqual(osm.lane_configuration(tags, -1, False)['maxLanes'], 2)

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = pathlib.Path(self.temporary.name)
        self.output = self.enterContext(redirect_stdout(io.StringIO()))
        self.errors = self.enterContext(redirect_stderr(io.StringIO()))
        self.sleep = self.enterContext(patch.object(osm.time, 'sleep'))
        self.http = self.enterContext(patch.object(osm.urllib.request, 'urlopen'))

    def fetch(self, **kwargs):
        return osm.fetch_tile('query', ['https://first', 'https://second'],
                              kwargs.get('attempts', 1), 60, self.root,
                              refresh=kwargs.get('refresh', False))

    def test_gateway_failure_uses_next_endpoint_and_caches_success(self):
        self.http.side_effect = [urllib.error.HTTPError('https://first', 502, 'Bad Gateway', {}, None),
                                 response()]
        self.assertEqual(self.fetch(), RAW)
        self.assertEqual([call.args[0].full_url for call in self.http.call_args_list],
                         ['https://first', 'https://second'])
        self.http.reset_mock()
        self.assertEqual(self.fetch(), RAW)
        self.http.assert_not_called()

    def test_timeouts_are_retried_after_backoff(self):
        self.http.side_effect = [TimeoutError('timed out'), TimeoutError('timed out'), response()]
        self.assertEqual(self.fetch(attempts=2), RAW)
        self.sleep.assert_called_once_with(2)

    def test_partial_overpass_response_uses_fallback(self):
        self.http.side_effect = [response({**RAW, 'remark': 'runtime error: Query timed out'}), response()]
        self.assertEqual(self.fetch(), RAW)
        self.assertEqual(self.http.call_count, 2)

    def test_non_json_response_uses_fallback(self):
        self.http.side_effect = [io.BytesIO(b'<html>Bad Gateway</html>'), response()]
        self.assertEqual(self.fetch(), RAW)

    def test_bad_request_stops_without_retrying(self):
        self.http.side_effect = urllib.error.HTTPError('https://first', 400, 'Bad Request', {}, None)
        with self.assertRaises(osm.ImportFailure):
            self.fetch(attempts=2)
        self.assertEqual(self.http.call_count, 1)

    def test_rate_limit_respects_retry_after(self):
        self.http.side_effect = [urllib.error.HTTPError('https://first', 429, 'Busy',
                                                       {'Retry-After': '3'}, None), response()]
        self.fetch()
        self.sleep.assert_called_once_with(3)

    def test_failed_refresh_keeps_valid_cache(self):
        self.http.return_value = response()
        self.fetch()
        self.http.side_effect = TimeoutError('offline')
        with self.assertRaises(osm.ImportFailure):
            self.fetch(refresh=True)
        self.http.reset_mock()
        self.assertEqual(self.fetch(), RAW)
        self.http.assert_not_called()

    def test_corrupt_cache_is_replaced(self):
        self.http.return_value = response()
        self.fetch()
        next(self.root.glob('*.json')).write_text('broken', encoding='utf-8')
        self.http.return_value = response()
        self.assertEqual(self.fetch(), RAW)
        self.assertIn('Cache ungültig', self.errors.getvalue())

    def test_tiles_cover_original_box(self):
        boxes = list(osm.tiles(2))
        self.assertEqual(len(boxes), 4)
        self.assertEqual(boxes[0][:2], osm.BOX[:2])
        self.assertEqual(boxes[-1][2:], osm.BOX[2:])
        self.assertEqual(boxes[0][3], boxes[1][1])
        self.assertEqual(boxes[0][2], boxes[2][0])

    def test_failed_download_resumes_tiles_and_deduplicates_whole_ways(self):
        self.http.side_effect = [response(), TimeoutError('offline')]
        with self.assertRaises(osm.ImportFailure):
            osm.download(['https://first'], 1, 60, 2, self.root)
        self.http.reset_mock()
        self.http.side_effect = [response(), response(), response()]
        raw = osm.download(['https://first'], 1, 60, 2, self.root)
        self.assertEqual(self.http.call_count, 3)
        self.assertEqual(raw['elements'], [WAY])
        self.assertEqual(len(osm.build(raw)['segments']), 2)

    def test_graph_keeps_shared_nodes_and_directional_lane_counts(self):
        way = copy.deepcopy(WAY)
        way['tags'].update({'oneway': 'no', 'lanes:forward': '2', 'lanes:backward': '1'})
        segments = osm.build({'elements': [way]})['segments']
        self.assertEqual(len(segments), 4)
        self.assertEqual((segments[0]['fromNode'], segments[0]['toNode']), (101, 102))
        self.assertEqual((segments[1]['fromNode'], segments[1]['toNode']), (102, 101))
        self.assertEqual(segments[0]['toNode'], segments[2]['fromNode'])
        self.assertEqual([s['lanes'] for s in segments], [2, 1, 2, 1])
        self.assertEqual(segments[1]['geometry'], list(reversed(segments[0]['geometry'])))

    def test_reversed_oneway_and_unknown_lanes(self):
        way = copy.deepcopy(WAY)
        way['tags'].update({'oneway': '-1', 'lanes': 'unknown'})
        segment = osm.build({'elements': [way]})['segments'][0]
        self.assertEqual((segment['fromNode'], segment['toNode']), (102, 101))
        self.assertIsNone(segment['lanes'])

    def test_partial_geometry_is_rejected(self):
        way = {**WAY, 'geometry': WAY['geometry'][:1]}
        with self.assertRaises(osm.ImportFailure):
            osm.build({'elements': [way]})

    def test_failed_import_leaves_existing_network_untouched(self):
        output = self.root / 'network.json'
        output.write_text('existing network', encoding='utf-8')
        source = self.root / 'partial.json'
        source.write_text(json.dumps({**RAW, 'remark': 'timeout'}), encoding='utf-8')
        self.assertEqual(osm.main(['--input', str(source), '--output', str(output)]), 1)
        self.assertEqual(output.read_text(encoding='utf-8'), 'existing network')
        self.http.assert_not_called()

    def test_offline_input_accepts_utf8_bom(self):
        source, output = self.root / 'input.json', self.root / 'network.json'
        source.write_text(json.dumps(RAW), encoding='utf-8-sig')
        self.assertEqual(osm.main(['--input', str(source), '--output', str(output)]), 0)
        self.assertEqual(len(json.loads(output.read_text(encoding='utf-8'))['segments']), 2)
        self.http.assert_not_called()

    def test_failed_atomic_write_leaves_existing_output_and_no_tempfile(self):
        output = self.root / 'network.json'
        output.write_text('existing network', encoding='utf-8')
        with self.assertRaises(ValueError):
            osm.atomic_json(output, {'bad': float('nan')})
        self.assertEqual(output.read_text(encoding='utf-8'), 'existing network')
        self.assertEqual(list(self.root.glob('*.tmp')), [])


if __name__ == '__main__':
    unittest.main()
