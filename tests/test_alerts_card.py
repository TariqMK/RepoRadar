"""Unit tests for spike alerts (alerts.py) and the SVG stats card (card.py).

Run from the repo root: python3 -m unittest discover tests
"""

import sys
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "collector"))
import alerts  # noqa: E402
import card  # noqa: E402


def views_series(start, counts):
    """{date: {count, uniques}} for consecutive days from `start`."""
    out = {}
    for i, c in enumerate(counts):
        out[alerts._day(start, i)] = {"count": c, "uniques": max(c // 2, 0)}
    return out


class FindSpikesTests(unittest.TestCase):
    def test_spike_found(self):
        v = views_series("2026-11-01", [2] * 14 + [20])
        spikes = alerts.find_spikes(v, ["2026-11-15"])
        self.assertEqual(len(spikes), 1)
        self.assertEqual(spikes[0]["views"], 20)
        self.assertEqual(spikes[0]["average"], 2.0)
        self.assertEqual(spikes[0]["ratio"], 10.0)

    def test_below_minimum_is_ignored(self):
        v = views_series("2026-11-01", [0] * 14 + [9])  # 9 < SPIKE_MIN_VIEWS, though far above the average
        self.assertEqual(alerts.find_spikes(v, ["2026-11-15"]), [])

    def test_not_enough_above_average(self):
        v = views_series("2026-11-01", [5] * 14 + [15])  # exactly 3x is not more than 3x
        self.assertEqual(alerts.find_spikes(v, ["2026-11-15"]), [])

    def test_zero_average_gives_no_ratio(self):
        v = views_series("2026-11-01", [0] * 14 + [12])
        spikes = alerts.find_spikes(v, ["2026-11-15"])
        self.assertEqual(len(spikes), 1)
        self.assertIsNone(spikes[0]["ratio"])

    def test_short_history_is_skipped(self):
        v = views_series("2026-11-12", [0, 0, 0, 30])  # only 3 days before the spike
        self.assertEqual(alerts.find_spikes(v, ["2026-11-15"]), [])

    def test_days_to_check_leaves_out_today(self):
        self.assertEqual(alerts.days_to_check("2026-12-09"), ["2026-12-08", "2026-12-07", "2026-12-06"])

    def test_issue_body_mentions_nearby_release(self):
        record = {
            "name": "Demo",
            "releases": {"v1.2.0": {"published_at": "2026-11-14T10:00:00Z"}},
            "referrers": {"2026-11-15": [{"referrer": "Google", "count": 8, "uniques": 6}]},
            "paths": {},
        }
        spike = {"date": "2026-11-15", "views": 20, "uniques": 10, "average": 2.0, "ratio": 10.0}
        body = alerts.issue_body(record, spike, "someone")
        self.assertIn("v1.2.0", body)
        self.assertIn("| Google | 8 | 6 |", body)
        self.assertIn("#repo=Demo&range=30d", body)


class CardTests(unittest.TestCase):
    def setUp(self):
        self.index = {"user": "someone", "last_run": "2026-12-08T06:20:00Z"}
        self.records = [
            {
                "views": views_series("2026-11-25", [3] * 14),  # 25 Nov .. 8 Dec; 8 Dec is today
                "stats": {"2026-12-08": {"stars": 7}},
                "downloads": {"2026-12-08": {"v1": {"a.zip": 4, "b.dmg": 6}}},
            },
            {"views": {}, "stats": {"2026-12-08": {"stars": 1}}, "downloads": {}},
        ]

    def test_summary_leaves_out_today_and_unknown_days(self):
        s = card.summarise(self.index, self.records)
        self.assertEqual(s["days"][0], "2026-11-25")  # No made-up zero days before history starts
        self.assertEqual(s["days"][-1], "2026-12-07")  # Today is still counting
        self.assertEqual(s["views"], 13 * 3)
        self.assertEqual(s["stars"], 8)
        self.assertEqual(s["downloads"], 10)
        self.assertEqual(s["repos"], 2)

    def test_render_is_valid_svg(self):
        svg = card.render(card.summarise(self.index, self.records))
        root = ET.fromstring(svg)
        self.assertTrue(root.tag.endswith("svg"))
        self.assertIn("last 13 days", svg)

    def test_no_traffic_raises(self):
        with self.assertRaises(ValueError):
            card.summarise(self.index, [{"views": {}}])

    def test_compact_numbers(self):
        self.assertEqual(card.compact(1057), "1,057")
        self.assertEqual(card.compact(12345), "12.3k")
        self.assertEqual(card.compact(20000), "20k")


if __name__ == "__main__":
    unittest.main()
