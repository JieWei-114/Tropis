"""python -m unittest discover data/watch/tests"""

import os
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent.parent))
import lake_metrics  # noqa: E402


class LakeMetricsTest(unittest.TestCase):
    def test_reads_the_time_in_a_token_debezium_stored(self):
        # Taken from Connect's /connectors/outbox/offsets.
        stored = "MQAAAAJfZGF0YQAhAAAAODI2QjJEMjQzNDAwMDAwMDAxMkIwNDI5Mjk2RTE0MDQAAA=="
        self.assertEqual(lake_metrics.resume_token_seconds(stored), 1798120500)

    def test_a_quiet_source_is_not_a_late_lake(self):
        self.assertEqual(lake_metrics.behind(None, None), 0)
        self.assertEqual(lake_metrics.behind(100, 100), 0)
        self.assertEqual(lake_metrics.behind(160, 100), 60)
        self.assertEqual(lake_metrics.behind(160, None), 160)

    def test_one_dead_source_leaves_the_others(self):
        def dead():
            yield "lake_cdc_running", {}, 1
            raise ConnectionError

        def well():
            yield "lake_table_files", {"table": "t"}, 3

        with self.assertLogs("lake_metrics", "WARNING"):
            page = lake_metrics.collect({"a": dead, "b": well})
        self.assertIn('lake_source_up{source="a"} 0\n', page)
        self.assertIn('lake_source_up{source="b"} 1\n', page)
        self.assertIn('lake_table_files{table="t"} 3\n', page)
        self.assertIn("lake_cdc_running 1\n", page)

    @mock.patch.dict(os.environ, WATCH_MONGODB_URI="mongodb://none")
    def test_a_dead_trino_is_not_blamed_on_mongodb(self):
        client = mock.MagicMock()
        client.__enter__.return_value = client
        client.local["oplog.rs"].find_one.return_value = {"ts": mock.Mock(time=7)}
        client.tropis.outbox.find_one.return_value = None
        with (
            mock.patch.object(lake_metrics, "MongoClient", return_value=client),
            mock.patch.object(lake_metrics, "sql", side_effect=ConnectionError),
            self.assertLogs("lake_metrics", "WARNING"),
        ):
            page = lake_metrics.collect({"mongodb": lake_metrics.mongodb})
        self.assertIn('lake_source_up{source="mongodb"} 1\n', page)
        self.assertIn("lake_oplog_newest_timestamp_seconds 7\n", page)


if __name__ == "__main__":
    unittest.main()
