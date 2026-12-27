import { describe, expect, it } from 'vitest';

import { type Font } from './font.ts';
import { type GlyphRun } from './glyph-run.ts';
import { adjustFallbackSpaces, getSpaceFallback } from './space-fallback.ts';

describe('getSpaceFallback', () => {
  it('returns the glyph of the normal space for special spaces', () => {
    const font = createFont({ ' ': 250 });

    expect(getSpaceFallback(0xa0, font)).toBe(1);
    expect(getSpaceFallback(0x2009, font)).toBe(1);
    expect(getSpaceFallback(0x202f, font)).toBe(1);
  });

  it('prefers the en and em space for the en and em quad', () => {
    const font = createFont({ ' ': 250, '\u2002': 455, '\u2003': 910 });

    expect(getSpaceFallback(0x2000, font)).toBe(2);
    expect(getSpaceFallback(0x2001, font)).toBe(3);
  });

  it('does not use the en and em quad for the en and em space', () => {
    const font = createFont({ ' ': 250, '\u2000': 455, '\u2001': 910 });

    expect(getSpaceFallback(0x2002, font)).toBe(1);
    expect(getSpaceFallback(0x2003, font)).toBe(1);
  });

  it('returns undefined for other characters', () => {
    const font = createFont({ ' ': 250 });

    expect(getSpaceFallback(0x41, font)).toBeUndefined();
    expect(getSpaceFallback(0x200b, font)).toBeUndefined(); // zero-width space
  });

  it('returns undefined if the font has no space', () => {
    expect(getSpaceFallback(0x202f, createFont({ A: 600 }))).toBeUndefined();
  });
});

describe('adjustFallbackSpaces', () => {
  it.each([
    ['no-break space', 0xa0, 251],
    ['en quad', 0x2000, 500],
    ['em quad', 0x2001, 1000],
    ['en space', 0x2002, 500],
    ['em space', 0x2003, 1000],
    ['three-per-em space', 0x2004, 333],
    ['four-per-em space', 0x2005, 250],
    ['six-per-em space', 0x2006, 167],
    ['figure space', 0x2007, 560],
    ['punctuation space', 0x2008, 240],
    ['thin space', 0x2009, 200],
    ['hair space', 0x200a, 63],
    ['narrow no-break space', 0x202f, 125],
    ['medium mathematical space', 0x205f, 222],
    ['ideographic space', 0x3000, 1000],
  ])('sets the width of a missing %s', (_, codePoint, advance) => {
    const font = createFont({ ' ': 251, '0': 560, '.': 240 });
    const glyphRun: GlyphRun = { glyphs: [{ glyphId: 1, codePoints: [codePoint], advance: 251 }] };

    adjustFallbackSpaces(glyphRun, font);

    expect(glyphRun.glyphs).toEqual([{ glyphId: 1, codePoints: [codePoint], advance }]);
  });

  it('keeps the normal width if the font has no digits or punctuation', () => {
    const glyphRun: GlyphRun = {
      glyphs: [
        { glyphId: 1, codePoints: [0x2007], advance: 251 },
        { glyphId: 1, codePoints: [0x2008], advance: 251 },
      ],
    };

    adjustFallbackSpaces(glyphRun, createFont({ ' ': 251 }));

    expect(glyphRun.glyphs.map((glyph) => glyph.advance)).toEqual([251, 251]);
  });

  it('keeps other glyphs', () => {
    const font = createFont({ ' ': 251, '\u2002': 455, '\u2009': 180 });
    const glyphs = [
      { glyphId: 1, codePoints: [0x20], advance: 251 },
      { glyphId: 2, codePoints: [0x2000], advance: 455 }, // equivalent to U+2002
      { glyphId: 3, codePoints: [0x2009], advance: 180 }, // included in the font
      { glyphId: 0, codePoints: [0x202f], advance: 500 }, // .notdef
      { glyphId: 4, codePoints: [0x202f, 0x41], advance: 700 }, // ligature
    ];
    const glyphRun: GlyphRun = { glyphs: structuredClone(glyphs) };

    adjustFallbackSpaces(glyphRun, font);

    expect(glyphRun.glyphs).toEqual(glyphs);
  });
});

/** Creates a font with the given characters and widths. Glyph IDs start at 1. */
function createFont(widths: Record<string, number>): Font {
  const chars = Object.keys(widths).sort();
  return {
    unitsPerEm: 1000,
    glyphMapping: new Map(chars.map((char, i) => [char.codePointAt(0)!, i + 1])),
    tables: { hmtx: { getMetric: (glyphId: number) => ({ advanceWidth: widths[chars[glyphId - 1]] }) } },
  } as unknown as Font;
}
