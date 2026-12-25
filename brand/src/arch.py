"""ARCHITECTURE.svg: one core, three builds, what each is checked against. From brand/: python3 src/arch.py"""
from build import INK, MUTED, PLUM, WHITE, save, sign, svg
from text import text

SOFT, LINE, EDGE, TINT = "#F6E7F1", "#E6DAE2", "#8A7884", "#F8E3F1"
W, H = 1440, 900
LEFT, GAP = 72, 24


def box(x, y, w, h, fill, stroke="none"):
    return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="12" fill="{fill}" stroke="{stroke}"/>'


def card(x, y, w, h, title, lines, fill=WHITE, stroke=LINE, ink=INK, sub=MUTED):
    out = [box(x, y, w, h, fill, stroke), text(title, x + 24, y + 40, 21, ink, weight=700)]
    out += [text(line, x + 24, y + 72 + i * 26, 15, sub, "mono") for i, line in enumerate(lines)]
    return "".join(out)


def arrow(x, y1, y2):
    return (f'<path d="M{x} {y1}V{y2 - 8}" stroke="{PLUM}" stroke-width="2" fill="none"/>'
            f'<path d="M{x - 6} {y2 - 9}L{x} {y2}L{x + 6} {y2 - 9}Z" fill="{PLUM}"/>')


def draw():
    full = W - 2 * LEFT
    core_w, col_w = (full - 3 * GAP) / 4, (full - 2 * GAP) / 3
    body = [f'<rect width="{W}" height="{H}" fill="{WHITE}"/>', sign(LEFT, 50, 34, PLUM),
            text("How Samecount is built", LEFT + 52, 77, 30, INK, weight=800, tracking=-0.02),
            text("1  Maths, written once in Blood", LEFT, 138, 17, INK, weight=700)]
    cores = [("clmm/core", ["concentrated liquidity", "after Raydium", "needs { Store }"]),
             ("bins/core", ["price-bin pool", "variable fee", "needs nothing"]),
             ("perp/core", ["margin, funding,", "liquidation, mandate", "needs nothing"]),
             ("num", ["256-bit integers", "mul_div, sqrt", "refuses, never wraps"])]
    for i, (title, lines) in enumerate(cores):
        body.append(card(LEFT + i * (core_w + GAP), 156, core_w, 160, title, lines, PLUM, PLUM, WHITE, TINT))
    centres = [LEFT + i * (col_w + GAP) + col_w / 2 for i in range(3)]
    body += [arrow(LEFT + i * (core_w + GAP) + core_w / 2, 316, 360) for i in range(4)]
    body += [box(LEFT, 360, full, 64, SOFT),
             text("tool/build.py", LEFT + 24, 399, 19, INK, "monob", 600),
             text("one source, three targets", LEFT + full - 24, 399, 16, INK, anchor="end")]
    body += [arrow(x, 424, 480) for x in centres]
    body.append(text("2  Three builds", LEFT, 454, 17, INK, weight=700))
    targets = [("Native", "your bot", ["maker/  paper market maker", "clmm/native  C library", "bins/native  replay program"]),
               ("Solana program", "runs in litesvm", ["clmm/sbf", "bins/sol, perp/venue/sol", "chain/sol  rights"]),
               ("Arbitrum Stylus", "runs on a mock host", ["clmm/stylus", "bins/stylus, perp/venue/stylus", "chain/stylus  rights"])]
    for i, (title, where, lines) in enumerate(targets):
        x = LEFT + i * (col_w + GAP)
        body.append(card(x, 480, col_w, 156, title, lines))
        body.append(text(where, x + col_w - 24, 520, 14, MUTED, anchor="end"))
    body.append(text("3  Checked against something we did not write, or wrote separately", LEFT, 680, 17, INK, weight=700))
    checks = [("Raydium's own code", ["clmm: same answers, same pool", "after every action"]),
              ("A BigInt reference", ["bins: written separately from", "the published formulas"]),
              ("protocol-v2's functions", ["perp: byte for byte, margin,", "funding, liquidation, oracle"])]
    for i, (title, lines) in enumerate(checks):
        body.append(card(LEFT + i * (col_w + GAP), 698, col_w, 128, title, lines, WHITE, EDGE))
    body.append(text("Local simulators and test networks only. Nothing is audited.", LEFT, 866, 14, MUTED))
    save("ARCHITECTURE.svg", svg(W, H, "".join(body), label="Samecount architecture: one maths core, three builds, three references"))


if __name__ == "__main__":
    draw()
