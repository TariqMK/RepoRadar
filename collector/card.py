#!/usr/bin/env python3
"""RepoRadar stats card: writes an SVG with 30-day views, stars, downloads and a daily views line, for a profile README.

Requirements: Python 3.9+, standard library only. Reads the files written by collect.py.
Usage: python card.py --data-dir data --out card.svg
"""

from __future__ import annotations  # Allows "str | None" type hints on Python 3.9

# ============================================================================
# CONFIG: edit these values
# ============================================================================
CARD_DAYS = 30  # Days covered by the views figure and the line (fewer while history is shorter). Example: 30
# ============================================================================

import argparse
import datetime as dt
import json
import sys
from pathlib import Path
from xml.sax.saxutils import escape

W, H = 480, 200
BG, TEXT, TEXT2, TEXT3, ACCENT = "#0c0c0e", "#e4e4e8", "#a2a2ab", "#85858e", "#6ea8fe"
SANS = "'Segoe UI', -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif"
MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"


def _day(iso: str, offset: int) -> str:
    return (dt.date.fromisoformat(iso) + dt.timedelta(days=offset)).isoformat()


def _latest(series: dict):
    return series[max(series)] if series else None


def compact(n: int) -> str:
    """1,057 below 10,000; 12.3k above."""
    if n >= 10_000:
        return f"{n / 1000:.1f}k".replace(".0k", "k")
    return f"{n:,}"


def short_date(iso: str) -> str:
    d = dt.date.fromisoformat(iso)
    return f"{d.day} {d.strftime('%b')}"


def summarise(index: dict, records: list[dict]) -> dict:
    """Totals and the daily views line. Today's unfinished day is left out of the line and the total."""
    all_days = sorted({d for r in records for d in (r.get("views") or {})})
    if not all_days:
        raise ValueError("no traffic data")
    end = all_days[-1]
    if (index.get("last_run") or "")[:10] == end:
        end = _day(end, -1)  # Today is still counting
    # Days before the first saved day are unknown, not zero, so they are left out
    days = [d for d in (_day(end, -i) for i in range(CARD_DAYS - 1, -1, -1)) if d >= all_days[0]]
    if len(days) < 2:
        raise ValueError("fewer than 2 complete days of traffic")
    daily = [sum((r.get("views") or {}).get(d, {}).get("count", 0) for r in records) for d in days]
    stars = sum((_latest(r.get("stats") or {}) or {}).get("stars", 0) for r in records)
    downloads = sum(
        sum(sum(assets.values()) for assets in (_latest(r.get("downloads") or {}) or {}).values()) for r in records
    )
    return {
        "user": index.get("user", ""),
        "repos": len(records),
        "views": sum(daily),
        "stars": stars,
        "downloads": downloads,
        "days": days,
        "daily": daily,
        "updated": (index.get("last_run") or end)[:10],
    }


def render(s: dict) -> str:
    # Line geometry
    x0, x1, y0, y1 = 24, W - 24, 124, 166
    n = len(s["daily"])
    top = max(max(s["daily"]), 1)
    pts = [(x0 + (x1 - x0) * i / (n - 1), y1 - (v / top) * (y1 - y0)) for i, v in enumerate(s["daily"])]
    line = " ".join(f"{x:.1f},{y:.1f}" for x, y in pts)
    area = f"M{x0},{y1} L" + " L".join(f"{x:.1f},{y:.1f}" for x, y in pts) + f" L{x1},{y1} Z"

    stats = [("Views", compact(s["views"]), ACCENT), ("Stars", compact(s["stars"]), TEXT),
             ("Downloads", compact(s["downloads"]), TEXT), ("Repos", compact(s["repos"]), TEXT)]
    col = (W - 48) / 4  # Four equal columns; each label and value is centred in its own column
    stat_svg = "".join(
        f'<text x="{24 + (i + 0.5) * col:.0f}" y="66" class="label" text-anchor="middle">{label}</text>'
        f'<text x="{24 + (i + 0.5) * col:.0f}" y="98" class="value" fill="{color}" text-anchor="middle">{escape(value)}</text>'
        for i, (label, value, color) in enumerate(stats)
    )
    span = f"{short_date(s['days'][0])} – {short_date(s['days'][-1])}"
    n_days = len(s["days"])
    title = f"RepoRadar: {s['user']}. Last {n_days} days: {s['views']:,} views. {s['stars']:,} stars, {s['downloads']:,} downloads, {s['repos']} public repos."

    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" role="img" aria-labelledby="t">
<title id="t">{escape(title)}</title>
<style>
text {{ font-family: {SANS}; }}
.brand {{ font-size: 15px; font-weight: 500; fill: {TEXT}; }}
.meta {{ font-family: {MONO}; font-size: 11px; fill: {TEXT3}; }}
.label {{ font-size: 12px; fill: {TEXT2}; }}
.value {{ font-size: 26px; font-weight: 450; font-variant-numeric: tabular-nums; }}
</style>
<rect x="0.5" y="0.5" width="{W - 1}" height="{H - 1}" rx="14" fill="{BG}" stroke="#e4e4e8" stroke-opacity="0.12"/>
<g transform="translate(24 17)" fill="none" stroke="{ACCENT}" stroke-width="1.6" stroke-linecap="round">
<path d="M3 17A14 14 0 0 1 17 3M6.5 17A10.5 10.5 0 0 1 17 6.5M10 17a7 7 0 0 1 7-7"/>
<circle cx="17" cy="17" r="1.8" fill="{ACCENT}" stroke="none"/>
</g>
<text x="52" y="33" class="brand">RepoRadar</text>
<text x="{W - 24}" y="32" class="meta" text-anchor="end">{escape(s['user'])} · last {n_days} days</text>
{stat_svg}
<line x1="{x0}" y1="{y1 + 0.5}" x2="{x1}" y2="{y1 + 0.5}" stroke="#e4e4e8" stroke-opacity="0.10"/>
<path d="{area}" fill="{ACCENT}" fill-opacity="0.10"/>
<polyline points="{line}" fill="none" stroke="{ACCENT}" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round"/>
<text x="{x0}" y="186" class="meta">Daily views · {escape(span)}</text>
<text x="{x1}" y="186" class="meta" text-anchor="end">Updated {escape(short_date(s['updated']))}</text>
</svg>
"""


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--data-dir", default="data", help="Folder written by collect.py (default: data)")
    parser.add_argument("--out", default="card.svg", help="Output SVG file (default: card.svg)")
    args = parser.parse_args()

    data_dir = Path(args.data_dir)
    index = json.loads((data_dir / "index.json").read_text(encoding="utf-8-sig"))
    records = []
    for entry in index["repos"].values():
        path = data_dir / entry["file"]
        if entry.get("active") and path.exists():
            records.append(json.loads(path.read_text(encoding="utf-8-sig")))
    try:
        summary = summarise(index, records)
    except ValueError as e:
        print(f"ERROR: cannot make the card: {e}", file=sys.stderr)
        return 1
    Path(args.out).write_text(render(summary), encoding="utf-8")
    print(f"Wrote {args.out}: {summary['views']:,} views in {len(summary['days'])} days, {summary['stars']:,} stars, {summary['downloads']:,} downloads.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
