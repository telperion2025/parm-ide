#!/usr/bin/env python3
# Copyright (c) 2026 Andrew Christison. MIT licence, see LICENSE.
"""Draws PARMA IDE's icon into resources/, laid out like the VS Code source. Needs Pillow."""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).parent / "resources"
TOP, BOTTOM, DOT = (22, 104, 150), (11, 52, 92), (255, 184, 77)
# The letter P and the full stop of Pascal's "end.", in a 1024 box
P = "M330 265H525A157 157 0 0 1 525 579H440V760H330ZM440 370V474H525A52 52 0 0 0 525 370Z"


def letter(draw, scale, ink, dot, hole):
    s = lambda *v: [x * scale for x in v]
    draw.rectangle(s(330, 265, 440, 760), fill=ink)
    draw.rectangle(s(330, 265, 525, 579), fill=ink)
    draw.ellipse(s(368, 265, 682, 579), fill=ink)
    draw.rectangle(s(440, 370, 525, 474), fill=hole)
    draw.pieslice(s(473, 370, 577, 474), -90, 90, fill=hole)
    draw.ellipse(s(602, 644, 718, 760), fill=dot)


def app_icon(size=1024):
    """Draws at twice the size, then scales down for smooth edges."""
    big = size * 2
    k = big / 1024
    fade = Image.linear_gradient("L").resize((big, big))
    back = Image.composite(Image.new("RGB", (big, big), BOTTOM), Image.new("RGB", (big, big), TOP), fade)
    mask = Image.new("L", (big, big), 0)
    letter(ImageDraw.Draw(mask), k, 255, 0, 0)
    back.paste((255, 255, 255), mask=mask)
    ImageDraw.Draw(back).ellipse([x * k for x in (602, 644, 718, 760)], fill=DOT)
    shape = Image.new("L", (big, big), 0)
    ImageDraw.Draw(shape).rounded_rectangle([x * k for x in (100, 100, 924, 924)], 185 * k, fill=255)
    back.putalpha(shape)
    return back.resize((size, size), Image.LANCZOS)


def document_icon(app, size=1024):
    page = Image.new("RGBA", (size * 2, size * 2), (0, 0, 0, 0))
    d = ImageDraw.Draw(page)
    s = lambda pts: [(x * 2, y * 2) for x, y in pts]
    d.polygon(s([(200, 60), (640, 60), (824, 244), (824, 964), (200, 964)]), fill=(250, 251, 252), outline=(190, 198, 206), width=8)
    d.polygon(s([(640, 60), (824, 244), (640, 244)]), fill=(214, 221, 228), outline=(190, 198, 206), width=8)
    page = page.resize((size, size), Image.LANCZOS)
    page.alpha_composite(app.resize((460, 460), Image.LANCZOS), (282, 400))
    return page


def save(image, name, size=None, **options):
    file = OUT / name
    file.parent.mkdir(parents=True, exist_ok=True)
    (image.resize((size, size), Image.LANCZOS) if size else image).save(file, **options)


app = app_icon()
tight = app.crop((100, 100, 924, 924)).resize((1024, 1024), Image.LANCZOS)  # no margin, as Windows and Linux expect
save(app, "resources/darwin/code.icns")
save(document_icon(app), "resources/darwin/pascal.icns")
save(tight, "resources/linux/code.png")
save(tight, "resources/win32/code.ico", sizes=[(n, n) for n in (16, 24, 32, 48, 64, 128, 256)])
save(tight, "resources/win32/code_70x70.png", 70)
save(tight, "resources/win32/code_150x150.png", 150)
save(tight, "resources/server/code-192.png", 192)
save(tight, "resources/server/code-512.png", 512)
save(tight, "resources/server/favicon.ico", sizes=[(n, n) for n in (16, 24, 32, 48)])

(OUT / "src/vs/workbench/browser/media").mkdir(parents=True, exist_ok=True)
(OUT / "src/vs/workbench/browser/media/code-icon.svg").write_text(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="100 100 824 824"><defs><linearGradient id="g" x2="0" y2="1">'
    '<stop stop-color="#166896"/><stop offset="1" stop-color="#0b345c"/></linearGradient></defs>'
    '<rect x="100" y="100" width="824" height="824" rx="185" fill="url(#g)"/>'
    f'<path fill="#fff" fill-rule="evenodd" d="{P}"/><circle cx="660" cy="702" r="58" fill="#ffb84d"/></svg>\n')
folder = OUT / "src/vs/workbench/browser/parts/editor/media"
folder.mkdir(parents=True, exist_ok=True)
for theme, colour, opacity in (("light", "#000", 0.1), ("dark", "#fff", 0.06), ("hcLight", "#000", 0.2), ("hcDark", "#fff", 0.2)):
    (folder / f"letterpress-{theme}.svg").write_text(
        f'<svg width="260" height="260" viewBox="262 250 520 520" opacity="{opacity}" fill="{colour}" xmlns="http://www.w3.org/2000/svg">'
        f'<path fill-rule="evenodd" d="{P}"/><circle cx="660" cy="702" r="58"/></svg>\n')
