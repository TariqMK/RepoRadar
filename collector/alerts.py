#!/usr/bin/env python3
"""RepoRadar spike alerts: opens an issue in the RepoRadar repo when a repo's daily views jump.

Requirements: Python 3.9+, standard library only. Reads the files written by collect.py. To open issues, set
GH_TOKEN (a token with issues: write on this repo) and GITHUB_REPOSITORY (owner/name). Use --dry-run to only print.
"""

from __future__ import annotations  # Allows "str | None" type hints on Python 3.9

# ============================================================================
# CONFIG: edit these values
# ============================================================================
SPIKE_FACTOR = 3  # A spike is more than this many times the average daily views. Example: 3
SPIKE_MIN_VIEWS = 10  # ...and at least this many views on that day, so quiet repos do not alert. Example: 10
BASELINE_DAYS = 14  # Number of days before the spike used for the average. Example: 14
DAYS_TO_CHECK = 3  # Complete days checked on each run. GitHub can fill in a day's traffic late. Example: 3
LABEL = "spike"  # Label put on alert issues. Also used to find alerts that already exist
DASHBOARD_URL = "https://tariqmk.github.io/RepoRadar/"  # Linked from each alert issue
# ============================================================================

import argparse
import datetime as dt
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

API = "https://api.github.com"


# ----------------------------------------------------------------------------
# Spike detection (pure functions, unit-tested)
# ----------------------------------------------------------------------------
def _day(iso: str, offset: int) -> str:
    return (dt.date.fromisoformat(iso) + dt.timedelta(days=offset)).isoformat()


def find_spikes(views: dict, days: list[str]) -> list[dict]:
    """Return a spike record for each day in `days` whose views are a spike against the days before it."""
    known = sorted(views)
    spikes = []
    for d in days:
        count = views.get(d, {}).get("count", 0)
        if count < SPIKE_MIN_VIEWS:
            continue
        before = [_day(d, -i) for i in range(1, BASELINE_DAYS + 1)]
        # Need history covering at least half the window, or the average means little
        if not known or known[0] > before[BASELINE_DAYS // 2]:
            continue
        average = sum(views.get(x, {}).get("count", 0) for x in before) / BASELINE_DAYS
        if count > SPIKE_FACTOR * average:
            spikes.append(
                {
                    "date": d,
                    "views": count,
                    "uniques": views.get(d, {}).get("uniques", 0),
                    "average": round(average, 1),
                    "ratio": None if average == 0 else round(count / average, 1),
                }
            )
    return spikes


def days_to_check(today: str) -> list[str]:
    """The last complete UTC days. Today is still counting, so it is left out."""
    return [_day(today, -i) for i in range(1, DAYS_TO_CHECK + 1)]


def issue_title(repo: str, date: str) -> str:
    return f"Views spike: {repo} on {date}"


def issue_body(record: dict, spike: dict, user: str) -> str:
    name = record["name"]
    ratio = "from no views on average" if spike["ratio"] is None else f"{spike['ratio']}× the {BASELINE_DAYS}-day average"
    lines = [
        f"**{name}** had **{spike['views']} views** from {spike['uniques']} visitors on **{spike['date']}** (UTC).",
        f"That is {ratio} of {spike['average']} views a day.",
        "",
    ]
    # Releases published on the spike day or the day before
    near = [
        tag
        for tag, m in (record.get("releases") or {}).items()
        if (m.get("published_at") or "")[:10] in (spike["date"], _day(spike["date"], -1))
    ]
    if near:
        lines += [f"Released around that day: {', '.join(near)}.", ""]
    refs = _snapshot_after(record.get("referrers") or {}, spike["date"])
    if refs:
        lines += ["**Where visitors came from** (14-day totals)", "", "| Site | Views | Visitors |", "|---|---:|---:|"]
        lines += [f"| {r['referrer']} | {r['count']} | {r['uniques']} |" for r in refs[:5]]
        lines.append("")
    paths = _snapshot_after(record.get("paths") or {}, spike["date"])
    if paths:
        prefix = f"/{user}/{name}"
        lines += ["**Most visited pages** (14-day totals)", "", "| Page | Views |", "|---|---:|"]
        for p in paths[:5]:
            label = p["path"][len(prefix):] if p["path"].startswith(prefix) else p["path"]
            lines.append(f"| `{label or '/'}` | {p['count']} |")
        lines.append("")
    link = DASHBOARD_URL + "#" + urllib.parse.urlencode({"repo": name, "range": "30d"})
    lines += [f"[Open {name} on the dashboard]({link})", "", "_Opened by RepoRadar. Close this issue when you have read it._"]
    return "\n".join(lines)


def _snapshot_after(series: dict, date: str):
    """The first daily snapshot on or after `date`, else the latest one."""
    keys = sorted(series)
    for k in keys:
        if k >= date:
            return series[k]
    return series[keys[-1]] if keys else None


# ----------------------------------------------------------------------------
# GitHub issues
# ----------------------------------------------------------------------------
class Issues:
    def __init__(self, token: str, repo: str) -> None:
        self._token = token  # Never logged
        self.repo = repo

    def _call(self, method: str, path: str, body: dict | None = None):
        req = urllib.request.Request(
            API + path,
            method=method,
            data=json.dumps(body).encode() if body is not None else None,
            headers={
                "Accept": "application/vnd.github+json",
                "Authorization": f"Bearer {self._token}",
                "X-GitHub-Api-Version": "2022-11-28",
                "User-Agent": "RepoRadar-alerts",
            },
        )
        with urllib.request.urlopen(req, timeout=30) as resp:
            text = resp.read().decode()
            return json.loads(text) if text else None

    def existing_titles(self) -> set[str]:
        titles, page = set(), 1
        while True:
            q = urllib.parse.urlencode({"labels": LABEL, "state": "all", "per_page": 100, "page": page})
            items = self._call("GET", f"/repos/{self.repo}/issues?{q}") or []
            titles.update(i["title"] for i in items)
            if len(items) < 100:
                return titles
            page += 1

    def ensure_label(self) -> None:
        try:
            self._call("POST", f"/repos/{self.repo}/labels", {"name": LABEL, "color": "C9A96E", "description": "Views spike found by RepoRadar"})
        except urllib.error.HTTPError as e:
            if e.code != 422:  # 422: the label exists already
                raise

    def open(self, title: str, body: str) -> int:
        issue = self._call("POST", f"/repos/{self.repo}/issues", {"title": title, "body": body, "labels": [LABEL]})
        return issue["number"]


# ----------------------------------------------------------------------------
# Main
# ----------------------------------------------------------------------------
def collect_spikes(data_dir: Path, today: str) -> tuple[list[tuple[dict, dict]], str]:
    index = json.loads((data_dir / "index.json").read_text(encoding="utf-8-sig"))
    found = []
    for entry in index["repos"].values():
        if not entry.get("active"):
            continue
        path = data_dir / entry["file"]
        if not path.exists():
            continue
        record = json.loads(path.read_text(encoding="utf-8-sig"))
        for spike in find_spikes(record.get("views") or {}, days_to_check(today)):
            found.append((record, spike))
    return found, index.get("user", "")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--data-dir", default="data", help="Folder written by collect.py (default: data)")
    parser.add_argument("--dry-run", action="store_true", help="Print spikes instead of opening issues")
    parser.add_argument("--today", help="Run as if today were this UTC date (YYYY-MM-DD). For testing")
    args = parser.parse_args()

    today = args.today or dt.datetime.now(dt.timezone.utc).date().isoformat()
    found, user = collect_spikes(Path(args.data_dir), today)
    checked = ", ".join(reversed(days_to_check(today)))
    print(f"Checked {checked} (UTC). Rule: views > {SPIKE_FACTOR}x the {BASELINE_DAYS}-day average and at least {SPIKE_MIN_VIEWS}. Spikes: {len(found)}.")
    if not found:
        return 0

    issues = None
    existing: set[str] = set()
    if not args.dry_run:
        token, repo = os.environ.get("GH_TOKEN", "").strip(), os.environ.get("GITHUB_REPOSITORY", "").strip()
        if not token or not repo:
            print("ERROR: set GH_TOKEN and GITHUB_REPOSITORY, or use --dry-run.", file=sys.stderr)
            return 2
        issues = Issues(token, repo)
        issues.ensure_label()
        existing = issues.existing_titles()

    for record, spike in found:
        title = issue_title(record["name"], spike["date"])
        if title in existing:
            print(f"Already reported: {title}")
            continue
        if args.dry_run:
            print(f"Would open: {title}\n\n{issue_body(record, spike, user)}\n")
        else:
            number = issues.open(title, issue_body(record, spike, user))
            print(f"Opened issue #{number}: {title}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
