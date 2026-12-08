#!/usr/bin/env python3
"""RepoRadar brand images: writes assets/social-card.png (1280 x 640 px GitHub social preview) from the icon master.

Requirements: Python 3.9+ with PySide6 (pip install PySide6). Not needed by the collector or the dashboard.
Usage, from the repo root: python assets/make_assets.py [--guides <file.png>]
"""

from __future__ import annotations  # Allows "list[str]" type hints on Python 3.9

# ============================================================================
# CONFIG: edit these values
# ============================================================================
NAME = "RepoRadar"  # Product name, as written on the dashboard
TAGLINE = "Every view, clone and star, day by day."  # The one tagline for every brand image
SUBLINE = ""  # Optional small line under the tagline. Empty: a website needs no platform list
# ============================================================================

import argparse
import sys
from pathlib import Path

from PySide6.QtCore import QByteArray, QPointF, QRectF
from PySide6.QtGui import QColor, QFont, QFontDatabase, QFontMetrics, QGuiApplication, QImage, QPainter, QPen
from PySide6.QtSvg import QSvgRenderer

ROOT = Path(__file__).resolve().parents[1]
ICON = ROOT / "assets" / "icon" / "reporadar.svg"
OUT = ROOT / "assets" / "social-card.png"
FONTS = [ROOT / "site" / "fonts" / "instrument-sans-latin-wght-normal.woff2", ROOT / "site" / "fonts" / "jetbrains-mono-latin-wght-normal.woff2"]

# Palette, from the dashboard theme (site/styles.css)
BG, TEXT, TEXT2, TEXT3 = "#161616", "#D4D0C8", "#A5A29B", "#8C8A84"

# Fixed social card layout (GitHub's repo card template). The same values in every project.
WIDTH, HEIGHT = 1280, 640
SAFE = 80  # Nothing important closer than this to an edge
ICON_SIZE, ICON_TOP, ICON_GAP = 168, 150, 40
NAME_PX, NAME_SPACING = 112, 98  # Name size; letter spacing in percent
TAGLINE_PX, TAGLINE_BASELINE = 34, 420
SUBLINE_PX, SUBLINE_BASELINE = 24, 476


def font(family: str, pixel_size: int, weight: QFont.Weight) -> QFont:
    f = QFont(family)
    f.setPixelSize(pixel_size)
    f.setWeight(weight)
    return f


def fit(base: QFont, text: str, max_width: float) -> QFont:
    """Shrink the font 2 px at a time until the text, ink included, fits."""
    result = QFont(base)

    def width(f: QFont) -> int:
        m = QFontMetrics(f)
        ink = m.tightBoundingRect(text)
        return max(m.horizontalAdvance(text), ink.right()) - min(0, ink.left())

    while width(result) > max_width - 8 and result.pixelSize() > 12:
        result.setPixelSize(result.pixelSize() - 2)
    if result.pixelSize() < base.pixelSize():
        print(f'Warning: "{text}" shrank from {base.pixelSize()} to {result.pixelSize()} px to fit. A shorter text looks better.')
    return result


def social_card() -> QImage:
    image = QImage(WIDTH, HEIGHT, QImage.Format.Format_ARGB32)
    image.fill(QColor(BG))  # Full bleed: GitHub and social sites crop and round the card themselves
    p = QPainter(image)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    p.setRenderHint(QPainter.RenderHint.TextAntialiasing)
    safe_width = WIDTH - 2 * SAFE

    name_font = font("Instrument Sans", NAME_PX, QFont.Weight.DemiBold)
    name_font.setLetterSpacing(QFont.SpacingType.PercentageSpacing, NAME_SPACING)
    icon_part = ICON_SIZE + ICON_GAP
    name_font = fit(name_font, NAME, safe_width - icon_part)
    name_width = QFontMetrics(name_font).horizontalAdvance(NAME)
    left = (WIDTH - (icon_part + name_width)) / 2

    renderer = QSvgRenderer(QByteArray(ICON.read_bytes()))
    if not renderer.isValid():
        sys.exit(f"Cannot read the icon: {ICON}")
    renderer.render(p, QRectF(left, ICON_TOP, ICON_SIZE, ICON_SIZE))

    cap = QFontMetrics(name_font).capHeight()  # Centre the name's cap height on the icon
    p.setFont(name_font)
    p.setPen(QColor(TEXT))
    p.drawText(QPointF(left + icon_part - name_font.pixelSize() * 0.035, ICON_TOP + ICON_SIZE / 2 + cap / 2), NAME)

    def centred(text: str, px: int, color: str, y: float) -> None:
        f = fit(font("JetBrains Mono", px, QFont.Weight.Normal), text, safe_width)
        p.setFont(f)
        p.setPen(QColor(color))
        p.drawText(QPointF((WIDTH - QFontMetrics(f).horizontalAdvance(text)) / 2, y), text)

    if TAGLINE:
        centred(TAGLINE, TAGLINE_PX, TEXT2, TAGLINE_BASELINE)
    if SUBLINE:
        centred(SUBLINE, SUBLINE_PX, TEXT3, SUBLINE_BASELINE)
    p.end()
    return image


def content_bounds(image: QImage, background: QColor):
    xs, ys = [], []
    for y in range(image.height()):
        for x in range(image.width()):
            if image.pixelColor(x, y) != background:
                xs.append(x)
                ys.append(y)
    return (min(xs), min(ys), max(xs), max(ys)) if xs else None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--guides", help="Also write a copy with the 80 px safe area drawn on, for checking")
    args = parser.parse_args()

    app = QGuiApplication(sys.argv[:1])  # noqa: F841 - Qt needs an application object for fonts
    for f in FONTS:
        if QFontDatabase.addApplicationFont(str(f)) < 0:
            sys.exit(f"Cannot load the font: {f}")

    image = social_card()
    image.save(str(OUT))
    print(f"Wrote {OUT.relative_to(ROOT)} ({WIDTH} x {HEIGHT} px, {OUT.stat().st_size // 1024} KB)")
    if args.guides:
        guides = image.copy()
        p = QPainter(guides)
        p.setPen(QPen(QColor("#d1242f"), 2))
        p.drawRect(SAFE, SAFE, WIDTH - 2 * SAFE, HEIGHT - 2 * SAFE)
        p.end()
        guides.save(args.guides)
        print(f"Wrote {args.guides} (safe area drawn in red)")

    bounds = content_bounds(image, QColor(BG))
    if bounds is None:
        print("Card is empty")
        return 1
    x0, y0, x1, y1 = bounds
    print(f"Content: x {x0}-{x1}, y {y0}-{y1}. Safe area: x {SAFE}-{WIDTH - SAFE}, y {SAFE}-{HEIGHT - SAFE}")
    if x0 < SAFE or y0 < SAFE or x1 > WIDTH - SAFE or y1 > HEIGHT - SAFE:
        print("Content is outside the safe area")
        return 1
    print("Safe area check passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
