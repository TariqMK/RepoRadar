"""Unit tests for the RepoRadar collector: traffic merge, snapshots, idempotency and failure handling.

Run from the repo root: python3 -m unittest discover tests
"""

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "collector"))
import collect  # noqa: E402


def day(d, count, uniques):
    return {"timestamp": f"{d}T00:00:00Z", "count": count, "uniques": uniques}


class MergeTrafficTests(unittest.TestCase):
    def test_newer_value_replaces_same_day(self):
        store = {"2026-12-01": {"count": 3, "uniques": 1}}
        changed = collect.merge_traffic(store, [day("2026-12-01", 9, 4), day("2026-12-02", 1, 1)])
        self.assertEqual(store["2026-12-01"], {"count": 9, "uniques": 4})
        self.assertEqual(store["2026-12-02"], {"count": 1, "uniques": 1})
        self.assertEqual(changed, 2)

    def test_days_outside_window_are_kept(self):
        store = {"2026-11-01": {"count": 5, "uniques": 2}}
        collect.merge_traffic(store, [day("2026-12-01", 1, 1)])
        self.assertIn("2026-11-01", store)

    def test_empty_traffic(self):
        store = {}
        self.assertEqual(collect.merge_traffic(store, []), 0)
        self.assertEqual(collect.merge_traffic(store, None), 0)
        self.assertEqual(store, {})

    def test_same_data_twice_changes_nothing(self):
        store = {}
        items = [day("2026-12-01", 2, 2)]
        collect.merge_traffic(store, items)
        self.assertEqual(collect.merge_traffic(store, items), 0)


class ReleasesTests(unittest.TestCase):
    def test_drafts_skipped_and_assets_counted(self):
        releases = [
            {"tag_name": "v1.0", "name": "One", "published_at": "2026-01-01T00:00:00Z",
             "assets": [{"name": "a.zip", "download_count": 7}, {"name": "b.dmg", "download_count": 3}]},
            {"tag_name": "v2.0-draft", "draft": True, "assets": [{"name": "x", "download_count": 1}]},
            {"tag_name": "v0.9", "assets": []},
        ]
        meta, dl = collect.releases_snapshot(releases)
        self.assertEqual(set(meta), {"v1.0", "v0.9"})
        self.assertEqual(dl["v1.0"], {"a.zip": 7, "b.dmg": 3})
        self.assertEqual(dl["v0.9"], {})

    def test_no_releases(self):
        self.assertEqual(collect.releases_snapshot([]), ({}, {}))


class FakeGitHub:
    """Stands in for the API. Repos named in `broken` raise on every call."""

    def __init__(self, repos, broken=(), views=None):
        self.repos, self.broken, self.views = repos, set(broken), views or []
        self.calls, self.remaining, self.limit = 0, "4999", "5000"

    def quota(self):
        return "4999/5000"

    def get_all(self, path, params=None):
        if path.startswith("/users/"):
            return self.repos
        return []  # releases

    def get(self, path, params=None):
        name = path.split("/")[3]
        if name in self.broken:
            raise collect.ApiError(403, path, "Resource not accessible")
        if path.endswith("/traffic/views"):
            return {"views": self.views}
        if path.endswith("/traffic/clones"):
            return {"clones": []}
        if "/traffic/popular/" in path:
            return []
        repo = next(r for r in self.repos if r["name"] == name)
        return dict(repo, stargazers_count=5, subscribers_count=2)


def listed(name, rid, **kw):
    return dict({"name": name, "id": rid, "owner": {"login": collect.GITHUB_USER}, "private": False,
                 "visibility": "public", "fork": False, "archived": False}, **kw)


class RunTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.data = Path(self.tmp.name)
        collect.log.lines.clear()

    def tearDown(self):
        self.tmp.cleanup()

    def run_with(self, fake):
        with mock.patch.object(collect, "GitHub", return_value=fake), mock.patch("builtins.print"):
            return collect.run(self.data, "token")

    def test_filters_private_forks_archived(self):
        fake = FakeGitHub([listed("good", 1), listed("secret", 2, private=True, visibility="private"),
                           listed("forked", 3, fork=True), listed("old", 4, archived=True)])
        self.assertEqual(self.run_with(fake), 0)
        files = sorted(p.name for p in (self.data / "repos").iterdir())
        self.assertEqual(files, ["good.json"])
        log_text = (self.data / "logs").glob("*.log").__next__().read_text()
        self.assertNotIn("secret", log_text)  # Private names never reach the public log

    def test_one_failed_repo_does_not_stop_run(self):
        fake = FakeGitHub([listed("a", 1), listed("b", 2)], broken={"a"})
        self.assertEqual(self.run_with(fake), 0)
        self.assertTrue((self.data / "repos" / "b.json").exists())
        self.assertFalse((self.data / "repos" / "a.json").exists())

    def test_all_failed_returns_error(self):
        fake = FakeGitHub([listed("a", 1)], broken={"a"})
        self.assertEqual(self.run_with(fake), 1)

    def test_idempotent_second_run(self):
        fake = FakeGitHub([listed("a", 1)], views=[day("2026-12-01", 4, 2)])
        self.run_with(fake)
        first = (self.data / "repos" / "a.json").read_text()
        self.run_with(fake)
        self.assertEqual((self.data / "repos" / "a.json").read_text(), first)

    def test_rename_keeps_history(self):
        self.run_with(FakeGitHub([listed("old-name", 7)], views=[day("2026-11-20", 1, 1)]))
        self.run_with(FakeGitHub([listed("new-name", 7)], views=[day("2026-12-01", 2, 2)]))
        rec = json.loads((self.data / "repos" / "new-name.json").read_text())
        self.assertIn("2026-11-20", rec["views"])
        self.assertFalse((self.data / "repos" / "old-name.json").exists())

    def test_removed_repo_marked_inactive(self):
        self.run_with(FakeGitHub([listed("a", 1), listed("b", 2)]))
        self.run_with(FakeGitHub([listed("a", 1)]))
        index = json.loads((self.data / "index.json").read_text())
        self.assertFalse(index["repos"]["2"]["active"])
        self.assertTrue(index["repos"]["1"]["active"])


class LinkHeaderTests(unittest.TestCase):
    def test_next_link(self):
        h = '<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=5>; rel="last"'
        self.assertEqual(collect._next_link(h), "https://api.github.com/x?page=2")
        self.assertIsNone(collect._next_link('<https://api.github.com/x?page=1>; rel="prev"'))


if __name__ == "__main__":
    unittest.main()
