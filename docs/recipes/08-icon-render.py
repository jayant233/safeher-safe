#!/usr/bin/env python3
"""Render icons/icon-180|192|512.png from docs/recipes/08-icon.svg with Playwright (no SVG libs). Run: python3 docs/recipes/08-icon-render.py"""
import io, pathlib
from playwright.sync_api import sync_playwright
from PIL import Image

root = pathlib.Path(__file__).resolve().parents[2]
svg = (root / 'docs/recipes/08-icon.svg').read_text()
tpl = '<!doctype html><meta charset=utf-8><style>html,body{{margin:0;padding:0;background:transparent;overflow:hidden}}svg{{display:block;width:{s}px;height:{s}px}}</style>{svg}'
with sync_playwright() as p:
    b = p.chromium.launch()
    for s in (180, 192, 512):
        pg = b.new_page(viewport={'width': s, 'height': s}, device_scale_factor=1)
        pg.set_content(tpl.format(s=s, svg=svg))
        png = pg.screenshot(omit_background=True, clip={'x': 0, 'y': 0, 'width': s, 'height': s})
        im = Image.open(io.BytesIO(png))
        amin = im.getchannel('A').getextrema()[0] if im.mode == 'RGBA' else 255
        if amin == 255:
            im = im.convert('RGB')  # fully opaque: drop alpha (smaller, iOS-safe)
        im.save(root / f'icons/icon-{s}.png', optimize=True)
        print(s, im.size, im.mode, 'alpha_min', amin)
        pg.close()
    b.close()
