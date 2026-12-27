import { type Font } from './font.ts';
import { type GlyphRun } from './glyph-run.ts';

const SPACE = 0x20;

/**
 * The widths of special spaces that are missing in the font, based on the
 * width of the normal space or on other metrics of the font. They are the
 * same as in HarfBuzz.
 */
const SPACE_WIDTHS: ReadonlyMap<number, (normalWidth: number, font: Font) => number> = new Map([
  [0x00a0, (normalWidth) => normalWidth], // no-break space
  [0x2000, emFraction(2)], // en quad
  [0x2001, emFraction(1)], // em quad
  [0x2002, emFraction(2)], // en space
  [0x2003, emFraction(1)], // em space
  [0x2004, emFraction(3)], // three-per-em space
  [0x2005, emFraction(4)], // four-per-em space
  [0x2006, emFraction(6)], // six-per-em space
  [0x2007, (normalWidth, font) => getFirstWidth('0123456789', font) ?? normalWidth], // figure space
  [0x2008, (normalWidth, font) => getFirstWidth('.,', font) ?? normalWidth], // punctuation space
  [0x2009, emFraction(5)], // thin space
  [0x200a, emFraction(16)], // hair space
  [0x202f, (normalWidth) => Math.floor(normalWidth / 2)], // narrow no-break space
  [0x205f, (_, font) => Math.floor((font.unitsPerEm * 4) / 18)], // medium mathematical space
  [0x3000, emFraction(1)], // ideographic space
]);

/** Spaces that Unicode defines as equivalent to another one, which is used if they are missing. */
const EQUIVALENT_SPACES: ReadonlyMap<number, number> = new Map([
  [0x2000, 0x2002], // en quad -> en space
  [0x2001, 0x2003], // em quad -> em space
]);

/**
 * Returns the glyph to use for a special space, such as a thin space,
 * that is missing in the font. This is the glyph of an equivalent space,
 * or else of the normal space, whose width must then be adjusted by
 * `adjustFallbackSpaces()`. Returns undefined for other characters, and if
 * the font has none of these glyphs.
 */
export function getSpaceFallback(codePoint: number, font: Font): number | undefined {
  if (!SPACE_WIDTHS.has(codePoint)) return undefined;
  return findSpaceGlyph(codePoint, font) || font.glyphMapping.get(SPACE);
}

/**
 * Sets the advance of spaces that are missing in the font and shown using
 * the glyph of the normal space. Must be called after substitution, which
 * resets advances, and before positioning.
 */
export function adjustFallbackSpaces(glyphRun: GlyphRun, font: Font): void {
  for (const glyph of glyphRun.glyphs) {
    if (glyph.glyphId === 0 || glyph.codePoints.length !== 1) continue;
    const codePoint = glyph.codePoints[0];
    const getWidth = SPACE_WIDTHS.get(codePoint);
    if (!getWidth || findSpaceGlyph(codePoint, font)) continue;
    glyph.advance = getWidth(glyph.advance, font);
  }
}

/** Returns the font's own glyph for the given space or an equivalent one. */
function findSpaceGlyph(codePoint: number, font: Font): number | undefined {
  const equivalent = EQUIVALENT_SPACES.get(codePoint);
  return font.glyphMapping.get(codePoint) || (equivalent && font.glyphMapping.get(equivalent));
}

function emFraction(denominator: number) {
  return (_: number, font: Font) => Math.round(font.unitsPerEm / denominator);
}

/** Returns the width of the first of the given characters that is included in the font. */
function getFirstWidth(chars: string, font: Font): number | undefined {
  for (const char of chars) {
    const glyphId = font.glyphMapping.get(char.codePointAt(0)!);
    if (glyphId) return font.tables.hmtx?.getMetric(glyphId)?.advanceWidth;
  }
}
