"""Draws every brand picture. From brand/: python3 src/build.py  (needs rsvg-convert, fonttools, uharfbuzz)."""
import json
import subprocess
from pathlib import Path

from text import text, width

ROOT = Path(__file__).resolve().parent.parent
PLUM, PINK, TINT, INK, MUTED, WHITE = "#8A1C6B", "#F2B8DE", "#F9E8F3", "#1C0B17", "#5E4A58", "#FFFFFF"
NAME = "samecount"
LINE = "Your bot and your Solana program compute the same number."

# The sign: a tally stick in two halves on a 16 grid. The upper half (your bot) carries a V that fits
# the lower half (the program). The cut is at mid height and two whole pixels wide at 16; the shape is
# taller than wide, so it is a stick and not an envelope.
TOP = "M4 0H12Q13 0 13 1V6H11L8 10L5 6H3V1Q3 0 4 0Z"
BOTTOM = "M3 8H5L8 12L11 8H13V15Q13 16 12 16H4Q3 16 3 15Z"


def svg(w, h, body, view=None, label=None):
    title = f"<title>{label}</title>" if label else ""
    role = ' role="img"' if label else ""
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="{view or f"0 0 {w} {h}"}"{role}>'
            f"{title}{body}</svg>\n")


def sign(x, y, size, fill):
    return (f'<g transform="translate({x} {y}) scale({size / 16:.5f})" fill="{fill}">'
            f'<path d="{TOP}"/><path d="{BOTTOM}"/></g>')


def save(name, content):
    path = ROOT / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content)
    return path


def png(source, target, w, h):
    subprocess.run(["rsvg-convert", "-w", str(w), "-h", str(h), "-o", str(ROOT / target), str(ROOT / source)], check=True)


def word(x, y, size, fill):
    return text(NAME, x, y, size, fill, weight=800, tracking=-0.03)


def marks():
    paths = f'<path d="{TOP}"/><path d="{BOTTOM}"/>'
    save("sign.svg", svg(16, 16, f'<g fill="{PLUM}">{paths}</g>', label="Samecount"))
    save("sign-mono.svg", svg(16, 16, f'<g fill="currentColor">{paths}</g>', label="Samecount"))
    style = f"<style>path{{fill:{PLUM}}}@media (prefers-color-scheme:dark){{path{{fill:{PINK}}}}}</style>"
    save("favicon.svg", svg(16, 16, style + paths))
    name_w = width(NAME, size=64, weight=800, tracking=-0.03)
    save("wordmark.svg", svg(round(name_w) + 8, 80, word(4, 56, 64, INK), label=NAME))
    lock_w = round(name_w) + 64 + 6
    for file, mark, ink in (("lockup.svg", PLUM, INK), ("lockup-on-dark.svg", PINK, WHITE)):
        save(file, svg(lock_w, 80, sign(-8, 8, 64, mark) + word(64, 56, 64, ink), label=NAME))


def icons():
    # 16 and 32: the sign alone, on whole pixels. From 48 up: a plum tile.
    for size in (16, 32):
        png("sign.svg", f"icon-{size}.png", size, size)
    for size in (48, 180, 512):
        inner = {48: 32, 180: 112, 512: 320}[size]  # multiples of 16
        inset = (size - inner) // 2
        radius = 0 if size == 180 else round(size * 0.22)
        body = f'<rect width="{size}" height="{size}" rx="{radius}" fill="{PLUM}"/>' + sign(inset, inset, inner, WHITE)
        save(f"src/icon-{size}.svg", svg(size, size, body))
        png(f"src/icon-{size}.svg", f"icon-{size}.png", size, size)


def recorded():
    """The last swap of the ladder as each side answered it, and how far apart the answers are."""
    pool = json.loads((ROOT.parent / "clmm/out/vectors.json").read_text())[-1]
    last = [a for a in pool["actions"] if a["kind"] == 4][-1]
    got = 1 if last["flags"] & 1 else 0
    values = [int(json.loads((ROOT / f"src/record/{side}.json").read_text())[-1]["amounts"][got])
              for side in ("native", "chain")]
    return values[0], values[1], abs(values[0] - values[1]), last["ticks"]


def cover(name, w, h, lines, size, cut, margin, number_size, notch_x, depth, below):
    bot, chain, diff, ticks = recorded()
    half = depth * 0.75  # the same V as in the sign: 6 wide, 4 deep
    edge = f"M0 0H{w}V{cut}H{notch_x + half}L{notch_x} {cut + depth}L{notch_x - half} {cut}H0Z"
    gap = depth * 0.2
    lower = f"M0 {cut + gap}H{notch_x - half}L{notch_x} {cut + depth + gap}L{notch_x + half} {cut + gap}H{w}V{h}H0Z"
    mark = size * 0.82
    number = lambda n, y, fill: text(f"{n:,}", margin, y, number_size, fill, "monob", 600, -0.045)
    label = min(w, h) * 0.033
    small = min(w, h) * 0.027
    upper_base = cut - margin * 0.42
    lower_base = cut + gap + margin * 0.42 + number_size * 0.70
    body = [f'<rect width="{w}" height="{h}" fill="{WHITE}"/><path fill="{PLUM}" d="{edge}"/><path fill="{TINT}" d="{lower}"/>',
            sign(margin - mark * 3 / 16, margin * 0.8, mark, WHITE),
            word(margin + mark * 0.98, margin * 0.8 + mark * 0.78, mark, WHITE)]
    first = margin * 0.8 + mark + size * 1.5
    body += [text(line, margin - size * 0.04, first + i * size * 1.06, size, WHITE, weight=800, tracking=-0.03)
             for i, line in enumerate(lines)]
    body += [text("Your bot", margin, upper_base - number_size * 0.70 - label * 0.9, label, PINK, weight=700),
             number(bot, upper_base, WHITE), number(chain, lower_base, PLUM),
             text("Solana program", margin, lower_base + label * 2.0, label, INK, weight=700)]
    if below:  # square: under both numbers
        body.append(text(f"= {diff:,} difference", margin, lower_base + label * 2.0 + number_size * 1.15,
                         number_size * 0.82, PLUM, weight=800, tracking=-0.03))
    else:  # wide: beside them, past the notch
        x = notch_x + half + margin * 0.6
        body += [text(f"= {diff:,}", x, lower_base, number_size * 1.15, PLUM, weight=800, tracking=-0.03),
                 text("difference", x, lower_base + label * 2.0, label, INK, weight=700)]
    note = f"One recorded swap across {ticks} ticks, in base units. " + ("Not audited." if below else "Local simulator, not audited.")
    body.append(text(note, margin, h - margin * (0.5 if below else 0.55), small, MUTED))
    save(f"covers/{name}.svg", svg(w, h, "".join(body), label=f"Samecount: {LINE}"))
    png(f"covers/{name}.svg", f"covers/{name}.png", w, h)


def covers():
    two = ["Your bot and your Solana program", "compute the same number."]
    cover("cover-16x9", 1600, 900, two, 82, 580, 96, 104, 1056, 92, False)
    cover("cover-1200x630", 1200, 630, two, 54, 400, 72, 72, 756, 66, False)
    cover("cover-1x1", 1080, 1080, ["Your bot and your", "Solana program", "compute the", "same number."], 78, 696, 72, 88, 916, 72, True)


if __name__ == "__main__":
    marks()
    icons()
    covers()
    print("drawn")
