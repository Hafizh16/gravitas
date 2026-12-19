"""Subset Iosevka (the numerals face, DESIGN §4.4) to the characters the HUD uses.

The @fontsource latin file carries ~5 700 glyphs (about 1 MB per weight). The HUD needs digits,
Latin letters, punctuation, superscripts and a few symbols, which subset to a few tens of KB.
Iosevka has no ☉ (U+2609); its ⊙ (U+2299) is the same drawing, so ☉ is mapped to that glyph.

Requires:  pip install fonttools brotli
Run from the repository root after `npm install`:  python scripts/subset-fonts.py
"""

from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

SRC = Path("node_modules/@fontsource/iosevka/files")
OUT = Path("src/ui/fonts")

TEXT = (
    "".join(chr(c) for c in range(0x20, 0x7F))
    + "⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺·×−–—…∞≈±°′″‖◆▴▾←→↑↓√"
    + "ηεΔτμωθφνσρλαβγδ"
    + "⊕⊙☉"
    + "\u2009\u00a0"
)


def build(weight: int) -> None:
    src = SRC / f"iosevka-latin-{weight}-normal.woff2"
    font = TTFont(src)
    # ☉ → the ⊙ glyph, before subsetting so the glyph is kept.
    for table in font["cmap"].tables:
        if table.isUnicode() and 0x2299 in table.cmap:
            table.cmap[0x2609] = table.cmap[0x2299]
    opts = subset.Options()
    opts.flavor = "woff2"
    opts.layout_features = ["kern", "tnum", "zero"]
    opts.name_IDs = ["*"]
    opts.notdef_outline = True
    sub = subset.Subsetter(opts)
    sub.populate(unicodes=[ord(c) for c in TEXT])
    sub.subset(font)
    OUT.mkdir(parents=True, exist_ok=True)
    out = OUT / f"iosevka-{weight}.woff2"
    font.flavor = "woff2"
    font.save(out)
    print(out, out.stat().st_size, "bytes")


if __name__ == "__main__":
    for w in (300, 400):
        build(w)
