import { type CffIndex } from './cff-index.ts';

/** The subroutines that a charstring can call. */
export type CharStringSubrs = {
  readonly globalSubrs: CffIndex;
  readonly localSubrs: CffIndex | undefined;
};

/** The positions of the subroutines that are called by charstrings. */
export type CharStringUsage = {
  readonly globalSubrs: Set<number>;
  readonly localSubrs: Set<number>;
};

/**
 * The two glyphs that an accented glyph is built from, given as their
 * character codes in the standard encoding.
 */
export type AccentedGlyph = {
  readonly base: number;
  readonly accent: number;
};

// A charstring may call subroutines up to this depth
const MAX_SUBR_DEPTH = 10;

// Nested subroutines that call each other many times can keep a tiny
// charstring running forever. Real glyphs need a few thousand steps.
const MAX_STEPS = 100_000;

const OP_HSTEM = 1;
const OP_VSTEM = 3;
const OP_CALLSUBR = 10;
const OP_RETURN = 11;
const OP_ESCAPE = 12;
const OP_ENDCHAR = 14;
const OP_HSTEMHM = 18;
const OP_HINTMASK = 19;
const OP_CNTRMASK = 20;
const OP_VSTEMHM = 23;
const OP_SHORTINT = 28;
const OP_CALLGSUBR = 29;

// vmoveto, rlineto, hlineto, vlineto, rrcurveto, rmoveto, hmoveto,
// rcurveline, rlinecurve, vvcurveto, hhcurveto, vhcurveto, hvcurveto
const PATH_OPERATORS: ReadonlySet<number> = new Set([4, 5, 6, 7, 8, 21, 22, 24, 25, 26, 27, 30, 31]);

// Two-byte operators: dotsection (deprecated, to be ignored), hflex,
// flex, hflex1, flex1
const ESCAPE_OPERATORS: ReadonlySet<number> = new Set([0, 34, 35, 36, 37]);

type State = {
  // The operands of the next operator
  readonly stack: number[];
  // The number of stem hints declared so far
  numStems: number;
  // The number of operands and operators read so far
  numSteps: number;
  accentedGlyph?: AccentedGlyph;
};

/**
 * Walks through a Type 2 charstring, i.e. the program that draws a
 * glyph, and through the subroutines it calls, without drawing anything.
 *
 * The subroutines that are called are added to the given usage. If the
 * glyph is built from two other glyphs, these are returned.
 *
 * Throws for charstrings that are invalid or take too many steps, and
 * for those that use arithmetic operators, since these could compute
 * the number of a subroutine.
 */
export function scanCharString(
  charString: DataView,
  subrs: CharStringSubrs,
  usage: CharStringUsage,
): AccentedGlyph | undefined {
  const state: State = { stack: [], numStems: 0, numSteps: 0 };
  run(charString, subrs, usage, state, 0);
  return state.accentedGlyph;
}

/**
 * Runs a charstring or a subroutine. Returns true if it ends the glyph,
 * as opposed to returning to its caller.
 */
function run(data: DataView, subrs: CharStringSubrs, usage: CharStringUsage, state: State, depth: number): boolean {
  const { stack } = state;
  let pos = 0;
  while (pos < data.byteLength) {
    if (++state.numSteps > MAX_STEPS) {
      throw new Error('Charstring takes too many steps');
    }
    const b0 = data.getUint8(pos++);
    if (b0 >= 32 && b0 <= 246) {
      stack.push(b0 - 139);
    } else if (b0 >= 247 && b0 <= 250) {
      stack.push((b0 - 247) * 256 + data.getUint8(pos++) + 108);
    } else if (b0 >= 251 && b0 <= 254) {
      stack.push(-(b0 - 251) * 256 - data.getUint8(pos++) - 108);
    } else if (b0 === 255) {
      // Fixed-point number with 16 fractional bits
      stack.push(data.getInt32(pos) / 0x10000);
      pos += 4;
    } else if (b0 === OP_SHORTINT) {
      stack.push(data.getInt16(pos));
      pos += 2;
    } else if (b0 === OP_CALLSUBR || b0 === OP_CALLGSUBR) {
      const index = b0 === OP_CALLSUBR ? subrs.localSubrs : subrs.globalSubrs;
      const used = b0 === OP_CALLSUBR ? usage.localSubrs : usage.globalSubrs;
      if (depth >= MAX_SUBR_DEPTH) {
        throw new Error('Subroutine calls nested too deeply in charstring');
      }
      const operand = stack.pop();
      if (!index || operand === undefined) {
        throw new Error('Invalid subroutine call in charstring');
      }
      // Subroutine numbers are stored with an offset to make them smaller
      const position = operand + getSubrBias(index.count);
      const subr = index.get(position);
      used.add(position);
      if (run(subr, subrs, usage, state, depth + 1)) return true;
    } else if (b0 === OP_RETURN) {
      return false;
    } else if (b0 === OP_ENDCHAR) {
      // With four operands, plus an optional width, the glyph consists
      // of two other glyphs (adx ady bchar achar)
      if (stack.length >= 4) {
        state.accentedGlyph = { base: stack[stack.length - 2], accent: stack[stack.length - 1] };
      }
      return true;
    } else if (b0 === OP_HSTEM || b0 === OP_VSTEM || b0 === OP_HSTEMHM || b0 === OP_VSTEMHM) {
      state.numStems += stack.length >> 1;
      stack.length = 0;
    } else if (b0 === OP_HINTMASK || b0 === OP_CNTRMASK) {
      // Operands before the first mask are vertical stems. The operator
      // is followed by one bit per stem.
      state.numStems += stack.length >> 1;
      stack.length = 0;
      pos += Math.ceil(state.numStems / 8);
      if (pos > data.byteLength) {
        throw new Error('Hint mask exceeds the charstring');
      }
    } else if (PATH_OPERATORS.has(b0)) {
      stack.length = 0;
    } else if (b0 === OP_ESCAPE) {
      const b1 = data.getUint8(pos++);
      if (!ESCAPE_OPERATORS.has(b1)) {
        throw new Error(`Unsupported charstring operator 12 ${b1}`);
      }
      stack.length = 0;
    } else {
      throw new Error(`Unsupported charstring operator ${b0}`);
    }
  }
  return false;
}

function getSubrBias(count: number): number {
  if (count < 1240) return 107;
  if (count < 33900) return 1131;
  return 32768;
}
