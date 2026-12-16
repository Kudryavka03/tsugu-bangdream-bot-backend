import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

import requests

import reference_data as ref


def fixtures():
    return (
        {'10': dict(characterId=3, rarity=4, type='limited',
                    releasedAt=['1700000000000', None, None, None], prefix=['花', None, None, None])},
        {'3': dict(bandId=1, characterName=['花名', None, None, None])},
        {'42': dict(degreeType=['event_point', None, None, None],
                    rank=['500', None, None, None], degreeName=['称号', None, None, None],
                    baseImageName=['degree_event332_point', None, None, None])},
    )


class ReferencesTest(unittest.TestCase):
    def setUp(self):
        root = TemporaryDirectory(dir=ref.ROOT)
        self.addCleanup(root.cleanup)
        self.api = Path(root.name) / 'api'
        self.data = Path(root.name) / 'data'
        self.rows = dict(zip(ref.FILES, fixtures()))

    def fetch(self, url, timeout):
        self.assertEqual(timeout, (3, 8))
        file = url.split('/api/')[1]
        return Mock(content=json.dumps(self.rows[file]).encode())

    def test_cold_start_refresh_ttl_and_offline(self):
        with patch.object(ref.requests, 'get', side_effect=self.fetch) as get:
            self.assertEqual(ref.load(self.api, self.data), ({},{},{}))
            get.assert_not_called()
            self.assertFalse(self.data.exists())
            self.assertEqual(ref.load(self.api, self.data, True), fixtures())
            self.assertEqual(ref.load(self.api, self.data, True), fixtures())
            self.assertEqual(get.call_count, 3)
            char = self.data / 'reference' / ref.FILES[1]
            os.utime(char, (1, 1))
            self.rows[ref.FILES[1]]['3']['characterName'][3] = '花名国服'
            self.assertEqual(ref.load(self.api, self.data), fixtures())
            new = ref.load(self.api, self.data, True)
            self.assertEqual(get.call_count, 4)
            self.assertEqual(ref.display_name(new[1]['3'], 'characterName'), '花名国服')

    def test_failure_never_overwrites_valid_cache(self):
        with patch.object(ref.requests, 'get', side_effect=self.fetch):
            ref.load(self.api, self.data, True)
        for name in ref.FILES:
            os.utime(self.data / 'reference' / name, (1, 1))
        self.rows[ref.FILES[0]] = {'9': fixtures()[0]['10']}
        self.rows[ref.FILES[1]] = {'3': {}}
        self.rows[ref.FILES[2]] = []
        with self.assertLogs(ref.LOG, level='WARNING'), patch.object(ref.requests, 'get', side_effect=self.fetch):
            self.assertEqual(ref.load(self.api, self.data, True), fixtures())
        with self.assertLogs(ref.LOG, level='WARNING'), patch.object(ref.requests, 'get', side_effect=requests.Timeout()):
            self.assertEqual(ref.load(self.api, self.data, True), fixtures())
        self.assertEqual(ref.load(self.api, self.data), fixtures())
        self.assertFalse(list(self.data.rglob('*.part')))

    def test_repository_fallback_and_no_cross_server_rewards(self):
        for name, table in self.rows.items():
            path = self.api / name
            path.parent.mkdir(parents=True)
            path.write_text(json.dumps(table), encoding='utf8')
        corrupt = self.data / 'reference' / ref.FILES[2]
        corrupt.parent.mkdir(parents=True)
        corrupt.write_bytes(b'not JSON')
        with self.assertLogs(ref.LOG, level='WARNING'):
            cards, chars, degrees = ref.load(self.api, self.data)
        self.assertEqual(ref.display_name(cards['10'], 'prefix'), '花')
        self.assertEqual(ref.display_name(chars['3'], 'characterName'), '花名')
        self.assertEqual(ref.display_name(degrees['42'], 'degreeName'), '称号')
        for row, field in [(cards['10'],'releasedAt'),(degrees['42'],'rank'),
                           (degrees['42'],'degreeType'),(degrees['42'],'baseImageName')]:
            with self.assertRaises(ValueError):
                ref.display_name(row, field)
            self.assertIsNone(row[field][3])
        self.assertEqual((cards, chars, degrees), fixtures())


if __name__ == '__main__':
    unittest.main()
