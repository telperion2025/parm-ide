# Copyright (c) 2026 Andrew Christison. MIT licence, see LICENSE.
"""Makes the fonts of the Lisa theme from glyphs.txt. Usage: python3 font.py [folder]

It needs fonttools. The fonts are in the repository, so the build doesn't run this.
"""
import sys
from pathlib import Path
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

PIXEL = 100
EM = 13  # At this size a pixel of the font is a pixel of the screen
ASCENT, DESCENT = 10, 3
CELL = 8  # The width of a character of the fixed font

here = Path(__file__).parent
out = Path(sys.argv[1]) if len(sys.argv) > 1 else here.parent / 'browser' / 'media'


def read():
    fixed, wide, bold = {}, {}, {}
    for line in (here / 'glyphs.txt').read_text('utf-8').splitlines()[4:]:
        parts = line.split()
        target = fixed
        if len(parts[0]) == 4:
            target = {'wide': wide, 'bold': bold}[parts[0]]
            parts = parts[1:]
        name, below, rows = parts[0], int(parts[1]), parts[2:]
        assert len({len(row) for row in rows}) == 1, line
        target[name] = below, rows
    return fixed, {**fixed, **wide}, bold


def draw(below, rows, left, strike):
    """Draws every run of pixels as a rectangle."""
    pen = TTGlyphPen(None)
    for index, row in enumerate(rows):
        dots = [dot == '#' for dot in row] + [False]
        if strike:
            dots = [dot or (at > 0 and row[at - 1] == '#') for at, dot in enumerate(dots)]
        y = (len(rows) - index - below) * PIXEL
        at = 0
        while at < len(dots):
            if not dots[at]:
                at += 1
                continue
            end = at
            while end < len(dots) and dots[end]:
                end += 1
            x0, x1 = (left + at) * PIXEL, (left + end) * PIXEL
            pen.moveTo((x0, y))
            pen.lineTo((x1, y))
            pen.lineTo((x1, y - PIXEL))
            pen.lineTo((x0, y - PIXEL))
            pen.closePath()
            at = end
    return pen.glyph()


def build(family, glyphs, fixed, bold, drawn_bold):
    style = 'Bold' if bold else 'Regular'
    names = {char: f'uni{ord(char):04X}' for char in glyphs}
    order = ['.notdef', 'space', *names.values()]
    empty = TTGlyphPen(None).glyph()
    space = CELL if fixed else 5
    outlines, widths = {'.notdef': empty, 'space': empty}, {'.notdef': space, 'space': space}
    for char, (below, rows) in glyphs.items():
        strike = bold and char not in drawn_bold
        if bold and not strike:
            below, rows = drawn_bold[char]
        width = len(rows[0])
        assert not fixed or width + strike < CELL, char
        if fixed:
            left, advance = (CELL - width) // 2, CELL
        else:
            left, advance = 1, width + 2 + bold
        outlines[names[char]] = draw(below, rows, left, strike)
        widths[names[char]] = advance
    font = FontBuilder(EM * PIXEL, isTTF=True)
    font.setupGlyphOrder(order)
    font.setupCharacterMap({32: 'space', 160: 'space', **{ord(char): name for char, name in names.items()}})
    font.setupGlyf(outlines)
    glyf = font.font['glyf']
    font.setupHorizontalMetrics({name: (width * PIXEL, getattr(glyf[name], 'xMin', 0)) for name, width in widths.items()})
    font.setupHorizontalHeader(ascent=ASCENT * PIXEL, descent=-DESCENT * PIXEL)
    font.setupNameTable({'familyName': family, 'styleName': style, 'psName': f'{family.replace(" ", "")}-{style}',
                         'copyright': 'Part of PARMA IDE, under the MIT licence'})
    font.setupOS2(sTypoAscender=ASCENT * PIXEL, sTypoDescender=-DESCENT * PIXEL, usWinAscent=ASCENT * PIXEL, usWinDescent=DESCENT * PIXEL,
                  usWeightClass=700 if bold else 400, sxHeight=6 * PIXEL, sCapHeight=8 * PIXEL, fsSelection=0x20 if bold else 0x40)
    font.setupPost(isFixedPitch=int(fixed))
    font.font['head'].macStyle = int(bold)
    font.font.recalcTimestamp = False
    font.save(out / f'{family.lower().replace(" ", "-")}{"-bold" if bold else ""}.ttf')


fixed_glyphs, proportional_glyphs, bold_glyphs = read()
for bold in (False, True):
    build('Pascal Office', proportional_glyphs, False, bold, {})
    build('Pascal Workshop', fixed_glyphs, True, bold, bold_glyphs)
