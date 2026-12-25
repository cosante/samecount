"""Text as outlines, so that every picture renders the same anywhere. Needs fonttools and uharfbuzz."""
from functools import lru_cache
from io import BytesIO
from pathlib import Path

import uharfbuzz as hb
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

FONTS = Path(__file__).resolve().parent.parent / "fonts"
FILES = {"sans": "SchibstedGrotesk.ttf", "mono": "IBMPlexMono-Regular.ttf", "monob": "IBMPlexMono-SemiBold.ttf"}


@lru_cache(maxsize=None)
def face(family, weight):
    font = TTFont(FONTS / FILES[family])
    if "fvar" in font:
        font = instantiateVariableFont(font, {"wght": weight})
    data = BytesIO()
    font.save(data)
    shaper = hb.Font(hb.Face(data.getvalue()))
    return font, shaper


def shape(string, family, size, weight, tracking):
    font, shaper = face(family, weight)
    buffer = hb.Buffer()
    buffer.add_str(string)
    buffer.guess_segment_properties()
    hb.shape(shaper, buffer, {"kern": True, "liga": False})
    scale = size / font["head"].unitsPerEm
    order = font.getGlyphOrder()
    pen_x, glyphs = 0.0, []
    for info, pos in zip(buffer.glyph_infos, buffer.glyph_positions):
        glyphs.append((order[info.codepoint], pen_x + pos.x_offset * scale))
        pen_x += pos.x_advance * scale + tracking * size
    return font, scale, glyphs, pen_x - tracking * size


def width(string, family="sans", size=16, weight=500, tracking=0.0):
    return shape(string, family, size, weight, tracking)[3]


def text(string, x, y, size, fill, family="sans", weight=500, tracking=0.0, anchor="start"):
    """One <path> with the baseline at y."""
    font, scale, glyphs, total = shape(string, family, size, weight, tracking)
    x -= {"start": 0, "middle": total / 2, "end": total}[anchor]
    glyph_set = font.getGlyphSet()
    pen = SVGPathPen(glyph_set, lambda v: f"{v:.1f}".rstrip("0").rstrip("."))
    for name, offset in glyphs:
        glyph_set[name].draw(TransformPen(pen, (scale, 0, 0, -scale, x + offset, y)))
    return f'<path fill="{fill}" d="{pen.getCommands()}"/>'
