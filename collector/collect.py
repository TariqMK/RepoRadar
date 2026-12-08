#!/usr/bin/env python3
"""RepoRadar collector: saves a daily snapshot of traffic, stars and downloads for each public GitHub repo.

Requirements: Python 3.9+, standard library only. Set the REPORADAR_TOKEN environment variable to a
read-only fine-grained token (Administration, Contents, Metadata: read). Usage: python collect.py [--data-dir DIR]
"""

from __future__ import annotations  # Allows "str | None" type hints on Python 3.9

# ============================================================================
# CONFIG: edit these values
# ============================================================================
GITHUB_USER = "TariqMK"  # GitHub account whose repos are collected. Example: "octocat"
PUBLIC_ONLY = True  # Safety: the dashboard is public. Keep True so private repos never appear
INCLUDE_FORKS = False  # True also collects repos you forked from other people
INCLUDE_ARCHIVED = False  # True also collects archived repos
EXCLUDE_REPOS = []  # Repo names to skip. Example: ["dotfiles", "TariqMK"]
DATA_DIR = "data"  # Output folder. The workflow overrides this with --data-dir
# ============================================================================

import argparse
import datetime as dt
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

API = "https://api.github.com"
TOKEN_ENV = "REPORADAR_TOKEN"
SCHEMA_VERSION = 1
MAX_RETRIES = 4
MAX_WAIT_SECONDS = 900  # Longest wait for a rate-limit reset before the run gives up


# ----------------------------------------------------------------------------
# Logging
# ----------------------------------------------------------------------------
class RunLog:
    """Writes each line to stdout and keeps it for the run log file."""

    def __init__(self) -> None:
        self.lines: list[str] = []

    def __call__(self, msg: str, level: str = "INFO") -> None:
        stamp = dt.datetime.now(dt.timezone.utc).strftime("%H:%M:%SZ")
        line = f"{stamp} {level:<5} {msg}"
        self.lines.append(line)
        print(line, flush=True)
        if level in ("WARN", "ERROR") and os.environ.get("GITHUB_ACTIONS"):
            kind = "warning" if level == "WARN" else "error"
            print(f"::{kind}::{msg}", flush=True)

    def save(self, data_dir: Path, today: str) -> Path:
        path = data_dir / "logs" / f"{today}.log"
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8") as f:
            f.write("\n".join(self.lines) + "\n\n")
        return path


log = RunLog()


# ----------------------------------------------------------------------------
# GitHub API client
# ----------------------------------------------------------------------------
class ApiError(Exception):
    def __init__(self, status: int, url: str, message: str) -> None:
        super().__init__(f"HTTP {status} for {url}: {message}")
        self.status = status


class GitHub:
    def __init__(self, token: str) -> None:
        self._token = token  # Never logged
        self.calls = 0
        self.remaining: str | None = None
        self.limit: str | None = None

    def _request(self, url: str) -> tuple[object, dict]:
        headers = {
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {self._token}",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "RepoRadar-collector",
        }
        for attempt in range(1, MAX_RETRIES + 1):
            req = urllib.request.Request(url, headers=headers)
            try:
                with urllib.request.urlopen(req, timeout=30) as resp:
                    self.calls += 1
                    self._note_quota(resp.headers)
                    body = resp.read().decode("utf-8")
                    return (json.loads(body) if body else None), dict(resp.headers)
            except urllib.error.HTTPError as e:
                self.calls += 1
                self._note_quota(e.headers)
                body = e.read().decode("utf-8", "replace")
                try:
                    message = json.loads(body).get("message", body)
                except ValueError:
                    message = body[:200]
                wait = self._retry_wait(e.code, e.headers, message, attempt)
                if wait is None or attempt == MAX_RETRIES:
                    raise ApiError(e.code, _safe_url(url), message) from None
                log(f"HTTP {e.code} on {_safe_url(url)}. Retry {attempt}/{MAX_RETRIES - 1} in {wait}s", "WARN")
                time.sleep(wait)
            except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
                if attempt == MAX_RETRIES:
                    raise ApiError(0, _safe_url(url), str(e)) from None
                wait = 2**attempt
                log(f"Network error on {_safe_url(url)}: {e}. Retry in {wait}s", "WARN")
                time.sleep(wait)
        raise AssertionError("unreachable")

    def _note_quota(self, headers) -> None:
        if headers and headers.get("X-RateLimit-Remaining") is not None:
            self.remaining = headers.get("X-RateLimit-Remaining")
            self.limit = headers.get("X-RateLimit-Limit")

    @staticmethod
    def _retry_wait(status: int, headers, message: str, attempt: int) -> int | None:
        """Seconds to wait before a retry, or None if the error is not worth retrying."""
        headers = headers or {}
        if status in (403, 429):
            if headers.get("Retry-After"):  # Secondary rate limit
                return min(int(headers["Retry-After"]), MAX_WAIT_SECONDS)
            if headers.get("X-RateLimit-Remaining") == "0":  # Primary rate limit
                reset = int(headers.get("X-RateLimit-Reset", "0"))
                wait = max(reset - int(time.time()), 0) + 5
                if wait > MAX_WAIT_SECONDS:
                    return None
                return wait
            if "rate limit" in message.lower():
                return 60 * attempt
            return None  # Permission problem: retrying will not help
        if status >= 500:
            return 2**attempt
        return None

    def get(self, path: str, params: dict | None = None) -> object:
        url = API + path + ("?" + urllib.parse.urlencode(params) if params else "")
        data, _ = self._request(url)
        return data

    def get_all(self, path: str, params: dict | None = None) -> list:
        """GET every page of a list endpoint, following the Link header."""
        params = dict(params or {}, per_page=100)
        url: str | None = API + path + "?" + urllib.parse.urlencode(params)
        items: list = []
        while url:
            data, headers = self._request(url)
            items.extend(data or [])
            url = _next_link(headers.get("Link") or headers.get("link") or "")
        return items

    def quota(self) -> str:
        if self.remaining is None:
            return "unknown"
        return f"{self.remaining}/{self.limit}"


def _next_link(link_header: str) -> str | None:
    for part in link_header.split(","):
        m = re.search(r'<([^>]+)>;\s*rel="next"', part)
        if m:
            return m.group(1)
    return None


def _safe_url(url: str) -> str:
    return url.replace(API, "")


# ----------------------------------------------------------------------------
# Repo discovery
# ----------------------------------------------------------------------------
def discover_repos(gh: GitHub) -> list[dict]:
    """Return the repos to collect. With PUBLIC_ONLY, only the public listing is read."""
    if PUBLIC_ONLY:
        repos = gh.get_all(f"/users/{GITHUB_USER}/repos", {"type": "owner"})
    else:
        repos = gh.get_all("/user/repos", {"affiliation": "owner", "visibility": "all"})

    selected, skipped = [], {"private": 0, "fork": 0, "archived": 0, "excluded": 0, "other owner": 0}
    for r in repos:
        if r["owner"]["login"].lower() != GITHUB_USER.lower():
            skipped["other owner"] += 1
        elif PUBLIC_ONLY and (r.get("private") or r.get("visibility", "public") != "public"):
            skipped["private"] += 1  # Names are never logged: the log is public
        elif r.get("fork") and not INCLUDE_FORKS:
            skipped["fork"] += 1
        elif r.get("archived") and not INCLUDE_ARCHIVED:
            skipped["archived"] += 1
        elif r["name"] in EXCLUDE_REPOS:
            skipped["excluded"] += 1
        else:
            selected.append(r)
    detail = ", ".join(f"{v} {k}" for k, v in skipped.items() if v)
    log(f"Found {len(repos)} repos. Collecting {len(selected)}." + (f" Skipped: {detail}." if detail else ""))
    return sorted(selected, key=lambda r: r["name"].lower())


# ----------------------------------------------------------------------------
# Storage helpers (pure functions, unit-tested)
# ----------------------------------------------------------------------------
def empty_repo_record(name: str, repo_id: int, today: str) -> dict:
    return {
        "schema": SCHEMA_VERSION,
        "name": name,
        "id": repo_id,
        "first_seen": today,
        "meta": {},
        "views": {},
        "clones": {},
        "referrers": {},
        "paths": {},
        "stats": {},
        "releases": {},
        "downloads": {},
    }


def merge_traffic(existing: dict, api_items: list[dict]) -> int:
    """Merge daily traffic by date. A newer value for the same date replaces the old one.

    Returns the number of dates added or changed.
    """
    changed = 0
    for item in api_items or []:
        day = item["timestamp"][:10]
        value = {"count": int(item.get("count", 0)), "uniques": int(item.get("uniques", 0))}
        if existing.get(day) != value:
            existing[day] = value
            changed += 1
    return changed


def stats_snapshot(repo: dict) -> dict:
    return {
        "stars": repo.get("stargazers_count", 0),
        "forks": repo.get("forks_count", 0),
        "watchers": repo.get("subscribers_count", 0),
        "open_issues": repo.get("open_issues_count", 0),
        "size_kb": repo.get("size", 0),
        "language": repo.get("language"),
        "pushed_at": repo.get("pushed_at"),
    }


def repo_meta(repo: dict) -> dict:
    return {
        "description": repo.get("description"),
        "html_url": repo.get("html_url"),
        "homepage": repo.get("homepage") or None,
        "created_at": repo.get("created_at"),
        "topics": repo.get("topics", []),
        "archived": repo.get("archived", False),
        "fork": repo.get("fork", False),
    }


def releases_snapshot(releases: list[dict]) -> tuple[dict, dict]:
    """Split releases into metadata (by tag) and cumulative download totals (tag -> asset -> count).

    Draft releases are skipped: they are not public.
    """
    meta, downloads = {}, {}
    for rel in releases:
        if rel.get("draft"):
            continue
        tag = rel.get("tag_name") or str(rel.get("id"))
        meta[tag] = {
            "name": rel.get("name") or tag,
            "published_at": rel.get("published_at") or rel.get("created_at"),
            "prerelease": bool(rel.get("prerelease")),
            "html_url": rel.get("html_url"),
        }
        downloads[tag] = {a["name"]: int(a.get("download_count", 0)) for a in rel.get("assets", [])}
    return meta, downloads


def load_json(path: Path, default):
    if not path.exists():
        return default
    with path.open("r", encoding="utf-8-sig") as f:
        return json.load(f)


def write_json(path: Path, data) -> None:
    """Write JSON atomically with stable key order, so git diffs stay small."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8") as f:
        json.dump(data, f, indent=1, sort_keys=True, ensure_ascii=False)
        f.write("\n")
    os.replace(tmp, path)


def safe_filename(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]", "_", name) + ".json"


# ----------------------------------------------------------------------------
# Collection
# ----------------------------------------------------------------------------
def collect_repo(gh: GitHub, listed: dict, record: dict, today: str) -> None:
    """Fetch all data for one repo and merge it into its record. Raises on failure."""
    owner, name = GITHUB_USER, listed["name"]
    base = f"/repos/{owner}/{name}"

    repo = gh.get(base)  # Full object: includes subscribers_count (real watchers)
    if PUBLIC_ONLY and repo.get("private"):
        raise RuntimeError("repo is not public")  # Should never happen; checked in discovery too

    views = gh.get(f"{base}/traffic/views", {"per": "day"}) or {}
    clones = gh.get(f"{base}/traffic/clones", {"per": "day"}) or {}
    referrers = gh.get(f"{base}/traffic/popular/referrers") or []
    paths = gh.get(f"{base}/traffic/popular/paths") or []
    releases = gh.get_all(f"{base}/releases")

    record["name"] = name
    record["meta"] = repo_meta(repo)
    v = merge_traffic(record["views"], views.get("views", []))
    c = merge_traffic(record["clones"], clones.get("clones", []))
    record["referrers"][today] = referrers
    record["paths"][today] = paths
    record["stats"][today] = stats_snapshot(repo)

    rel_meta, downloads = releases_snapshot(releases)
    record["releases"].update(rel_meta)  # Keep deleted releases' metadata for history
    if downloads:
        record["downloads"][today] = downloads

    total_dl = sum(sum(a.values()) for a in downloads.values())
    log(
        f"{name}: {v} view days and {c} clone days updated, "
        f"{len(referrers)} referrers, {len(paths)} paths, "
        f"{record['stats'][today]['stars']} stars, {len(rel_meta)} releases, {total_dl} downloads"
    )


def run(data_dir: Path, token: str) -> int:
    start = time.time()
    now = dt.datetime.now(dt.timezone.utc)
    today = now.strftime("%Y-%m-%d")
    log(f"RepoRadar collector started for {GITHUB_USER}. Snapshot date {today} (UTC).")

    gh = GitHub(token)
    repos_dir = data_dir / "repos"
    index_path = data_dir / "index.json"
    index = load_json(index_path, {"schema": SCHEMA_VERSION, "user": GITHUB_USER, "data_since": today, "repos": {}})

    try:
        listed = discover_repos(gh)
    except ApiError as e:
        log(f"Cannot list repos: {e}", "ERROR")
        log.save(data_dir, today)
        return 1
    log(f"API quota after discovery: {gh.quota()}")

    by_id = {int(k): v for k, v in index["repos"].items()}
    seen_ids, failed = set(), []
    for r in listed:
        rid, name = r["id"], r["name"]
        seen_ids.add(rid)
        entry = by_id.get(rid)
        path = repos_dir / safe_filename(name)

        if entry and entry["name"] != name:  # Repo was renamed: keep its history
            old = repos_dir / safe_filename(entry["name"])
            if old.exists() and not path.exists():
                old.rename(path)
            log(f"{name}: renamed from {entry['name']}. History kept.")

        try:
            record = load_json(path, None) or empty_repo_record(name, rid, today)
            collect_repo(gh, r, record, today)
            write_json(path, record)
        except Exception as e:  # One failed repo must not stop the run
            failed.append(name)
            log(f"{name}: FAILED: {e}", "ERROR")
            if entry is None:
                continue  # Not in the index yet; try again next run
        by_id[rid] = {
            "name": name,
            "file": f"repos/{safe_filename(name)}",
            "first_seen": (entry or {}).get("first_seen", today),
            "last_seen": today if name not in failed else (entry or {}).get("last_seen", today),
            "active": True,
        }

    for rid, entry in by_id.items():  # Deleted, made private, archived or excluded
        if rid not in seen_ids and entry.get("active"):
            entry["active"] = False
            log(f"Repo id {rid} is no longer collected. Hidden from the dashboard. History kept.")

    index.update(
        {
            "schema": SCHEMA_VERSION,
            "user": GITHUB_USER,
            "last_run": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "repos": {str(k): v for k, v in sorted(by_id.items())},
        }
    )
    index.setdefault("data_since", today)
    write_json(index_path, index)

    elapsed = time.time() - start
    ok = len(listed) - len(failed)
    log(f"Done in {elapsed:.1f}s. {ok}/{len(listed)} repos OK. {gh.calls} API calls. Quota left: {gh.quota()}.")
    if failed:
        log(f"Failed repos: {', '.join(failed)}", "WARN")
    saved = log.save(data_dir, today)
    print(f"Run log: {saved}")

    if listed and ok == 0:
        return 1  # Every repo failed: likely a token problem
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--data-dir", default=DATA_DIR, help=f"Output folder (default: {DATA_DIR})")
    args = parser.parse_args()

    token = os.environ.get(TOKEN_ENV, "").strip()
    if not token:
        print(f"ERROR: set the {TOKEN_ENV} environment variable.", file=sys.stderr)
        return 2
    return run(Path(args.data_dir), token)


if __name__ == "__main__":
    sys.exit(main())
