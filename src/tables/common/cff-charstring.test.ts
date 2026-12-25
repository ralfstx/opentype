import { describe, expect, it } from 'vitest';

import { DataWriter } from '../../data-writer.ts';
import { fromHexString } from '../../test-utils.ts';
import { type CharStringUsage, scanCharString } from './cff-charstring.ts';
import { CffIndex, writeCffIndex } from './cff-index.ts';

// Operands in hex: subroutines 0 and 1 of an INDEX with less than 1240
// subroutines (numbers -107 and -106), and the number 0
const SUBR_0 = '20';
const SUBR_1 = '21';
const ZERO = '8b';

describe('scanCharString', () => {
  it('finds no subroutines in a charstring without calls', () => {
    const { usage, result } = scan('0e');

    expect(usage.localSubrs.size).toBe(0);
    expect(usage.globalSubrs.size).toBe(0);
    expect(result).toBeUndefined();
  });

  it('finds calls to local subroutines', () => {
    const { usage } = scan(`${SUBR_1} 0a 0e`, { localSubrs: ['0b', '0b', '0b'] });

    expect([...usage.localSubrs]).toEqual([1]);
    expect([...usage.globalSubrs]).toEqual([]);
  });

  it('finds calls to global subroutines', () => {
    const { usage } = scan(`${SUBR_0} 1d ${SUBR_1} 1d 0e`, { globalSubrs: ['0b', '0b', '0b'] });

    expect([...usage.localSubrs]).toEqual([]);
    expect([...usage.globalSubrs]).toEqual([0, 1]);
  });

  it('follows calls in subroutines', () => {
    const { usage } = scan(`${SUBR_0} 0a 0e`, {
      localSubrs: [`${SUBR_1} 1d 0b`, '0b'],
      globalSubrs: ['0b', `${SUBR_1} 0a 0b`],
    });

    expect([...usage.localSubrs]).toEqual([0, 1]);
    expect([...usage.globalSubrs]).toEqual([1]);
  });

  it('continues after a subroutine that ends without return', () => {
    const { usage } = scan(`${SUBR_0} 0a ${SUBR_1} 0a 0e`, { localSubrs: ['', '0b'] });

    expect([...usage.localSubrs]).toEqual([0, 1]);
  });

  it('stops at an endchar in a subroutine', () => {
    const { usage } = scan(`${SUBR_0} 0a ${SUBR_1} 0a`, { localSubrs: ['0e', '0b'] });

    expect([...usage.localSubrs]).toEqual([0]);
  });

  it('stops at a return outside of a subroutine', () => {
    const { usage } = scan(`0b ${SUBR_0} 0a 0e`, { localSubrs: ['0b'] });

    expect(usage.localSubrs.size).toBe(0);
  });

  it('accepts an empty charstring', () => {
    const { usage, result } = scan('');

    expect(usage.localSubrs.size).toBe(0);
    expect(usage.globalSubrs.size).toBe(0);
    expect(result).toBeUndefined();
  });

  it('adds to the given usage', () => {
    const usage = { localSubrs: new Set([2]), globalSubrs: new Set([3]) };

    scan(`${SUBR_0} 0a 0e`, { localSubrs: ['0b'] }, usage);

    expect([...usage.localSubrs]).toEqual([2, 0]);
    expect([...usage.globalSubrs]).toEqual([3]);
  });

  describe('subroutine numbers', () => {
    it('have an offset of 107 for less than 1240 subroutines', () => {
      const localSubrs = Array.from({ length: 1239 }, () => '0b');

      // -107 and 1131 as 16-bit integers
      const { usage } = scan('1c ff 95 0a 1c 04 6b 0a 0e', { localSubrs });

      expect([...usage.localSubrs]).toEqual([0, 1238]);
    });

    it('have an offset of 1131 for 1240 subroutines or more', () => {
      const globalSubrs = Array.from({ length: 1240 }, () => '0b');

      // -1131 and 108 as 16-bit integers
      const { usage } = scan('1c fb 95 1d 1c 00 6c 1d 0e', { globalSubrs });

      expect([...usage.globalSubrs]).toEqual([0, 1239]);
    });

    it('have an offset of 32768 for 33900 subroutines or more', () => {
      const localSubrs = Array.from({ length: 33900 }, () => '0b');

      // -32768 and 1131 as 16-bit integers
      const { usage } = scan('1c 80 00 0a 1c 04 6b 0a 0e', { localSubrs });

      expect([...usage.localSubrs]).toEqual([0, 33899]);
    });
  });

  describe('numbers', () => {
    it('skips the bytes of all number formats', () => {
      // Each number contains the byte 0a, which is also the operator callsubr
      const numbers = ['1c 00 0a', 'f7 0a', 'fb 0a', 'ff 00 0a 00 0a'];

      const { usage } = scan(`${numbers.join(' ')} 05 0e`);

      expect(usage.localSubrs.size).toBe(0);
    });

    it('reads all number formats', () => {
      const localSubrs = Array.from({ length: 1240 }, () => '0b');
      // The subroutines 1031, 1239, and 1132 as numbers -100, 108, and 1
      const numbers = ['27 0a', 'f7 00 0a', 'ff 00 01 00 00 0a'];

      const { usage } = scan(`fe ff 0a ${numbers.join(' ')} 0e`, { localSubrs });

      // fe ff is the number -1131, i.e. subroutine 0
      expect([...usage.localSubrs]).toEqual([0, 1031, 1239, 1132]);
    });
  });

  describe('hint masks', () => {
    it('skips a mask byte for up to 8 stems', () => {
      // One horizontal stem, one vertical stem given before the mask
      const { usage } = scan(`${ZERO} ${ZERO} 12 ${ZERO} ${ZERO} 13 0a 0e`);

      expect(usage.localSubrs.size).toBe(0);
    });

    it('skips two mask bytes for 9 stems', () => {
      const stems = ZERO.repeat(18);

      const { usage } = scan(`${stems} 01 13 0a 0a 14 0a 0a 0e`);

      expect(usage.localSubrs.size).toBe(0);
    });

    it('ignores the width before the first stem', () => {
      // An odd number of operands includes the width of the glyph
      const stems = ZERO.repeat(17);

      const { usage } = scan(`${stems} 03 13 0a ${SUBR_0} 0a 0e`, { localSubrs: ['0b'] });

      expect([...usage.localSubrs]).toEqual([0]);
    });

    it('counts stems of all stem operators', () => {
      const stem = `${ZERO} ${ZERO}`;

      // 8 stems from operators, a ninth before the mask
      const { usage } = scan(
        `${stem} ${stem} 01 ${stem} ${stem} 03 ${stem} ${stem} 12 ${stem} ${stem} 17 ${stem} 14 0a 0a 0e`,
      );

      expect(usage.localSubrs.size).toBe(0);
    });

    it('counts stems that are declared in subroutines', () => {
      const stems = ZERO.repeat(18);

      const { usage } = scan(`${SUBR_0} 0a 13 0a 0a 0e`, { localSubrs: [`${stems} 12 0b`] });

      expect([...usage.localSubrs]).toEqual([0]);
    });

    it('counts stems whose operands are given before a subroutine call', () => {
      const stems = ZERO.repeat(18);

      const { usage } = scan(`${stems} ${SUBR_0} 0a 0e`, { localSubrs: ['13 0a 0a 0b'] });

      expect([...usage.localSubrs]).toEqual([0]);
    });

    it('accepts a mask at the end of the charstring', () => {
      const { usage } = scan(`${ZERO} ${ZERO} 13 0a`);

      expect(usage.localSubrs.size).toBe(0);
    });

    it('throws if the mask exceeds the charstring', () => {
      expect(() => scan(`${ZERO.repeat(18)} 13 0a`)).toThrow('Hint mask exceeds the charstring');
    });
  });

  describe('accented glyphs', () => {
    // The character codes 65 and 194
    const codes = 'cc f7 56';

    it('returns the two glyphs of an accented glyph', () => {
      const { result } = scan(`${ZERO} ${ZERO} ${codes} 0e`);

      expect(result).toEqual({ base: 65, accent: 194 });
    });

    it('returns the two glyphs of an accented glyph with a width', () => {
      const { result } = scan(`${ZERO} ${ZERO} ${ZERO} ${codes} 0e`);

      expect(result).toEqual({ base: 65, accent: 194 });
    });

    it('returns the two glyphs if the glyph ends in a subroutine', () => {
      const { result } = scan(`${ZERO} ${ZERO} ${codes} ${SUBR_0} 0a`, { localSubrs: ['0e'] });

      expect(result).toEqual({ base: 65, accent: 194 });
    });

    it('returns undefined for a glyph that ends with a width only', () => {
      const { result } = scan(`${ZERO} 0e`);

      expect(result).toBeUndefined();
    });

    it('returns undefined for operands that were used by a path operator', () => {
      const { result } = scan(`${ZERO} ${ZERO} ${codes} 05 0e`);

      expect(result).toBeUndefined();
    });
  });

  describe('operators', () => {
    it('accepts all path operators', () => {
      const operators = ['04', '05', '06', '07', '08', '15', '16', '18', '19', '1a', '1b', '1e', '1f'];

      const { usage } = scan(`${operators.map((operator) => `${SUBR_0} ${operator}`).join(' ')} 0e`);

      expect(usage.localSubrs.size).toBe(0);
    });

    it('accepts the flex operators', () => {
      const { usage } = scan(`${SUBR_0} 0c 22 ${SUBR_0} 0c 23 ${SUBR_0} 0c 24 ${SUBR_0} 0c 25 0e`);

      expect(usage.localSubrs.size).toBe(0);
    });

    it('ignores the deprecated operator dotsection', () => {
      const { usage } = scan(`0c 00 ${SUBR_0} 0a 0e`, { localSubrs: ['0b'] });

      expect([...usage.localSubrs]).toEqual([0]);
    });

    it('throws for arithmetic operators', () => {
      // 0c 0a is the operator add
      expect(() => scan(`${ZERO} ${ZERO} 0c 0a 0a 0e`, { localSubrs: ['0b'] })).toThrow(
        'Unsupported charstring operator 12 10',
      );
    });

    it('throws for a two-byte operator that exceeds the charstring', () => {
      expect(() => scan('0c')).toThrow(RangeError);
    });

    it('throws for reserved operators', () => {
      expect(() => scan('00 0e')).toThrow('Unsupported charstring operator 0');
      expect(() => scan('10 0e')).toThrow('Unsupported charstring operator 16');
    });
  });

  describe('invalid subroutine calls', () => {
    it('throws for a call without a subroutine number', () => {
      expect(() => scan('0a 0e', { localSubrs: ['0b'] })).toThrow('Invalid subroutine call in charstring');
    });

    it('throws for a call to a local subroutine in a font without local subroutines', () => {
      expect(() => scan(`${SUBR_0} 0a 0e`)).toThrow('Invalid subroutine call in charstring');
    });

    it('throws for a subroutine that does not exist', () => {
      expect(() => scan(`${SUBR_1} 0a 0e`, { localSubrs: ['0b'] })).toThrow(RangeError);
      expect(() => scan(`${SUBR_0} 1d 0e`)).toThrow(RangeError);
    });

    it('throws for a subroutine number that is not an integer', () => {
      // The fixed-point number -106.5
      expect(() => scan('ff ff 95 80 00 0a 0e', { localSubrs: ['0b', '0b'] })).toThrow(RangeError);
    });

    it('throws for calls that are nested more than 10 levels deep', () => {
      expect(() => scan(`${SUBR_0} 0a 0e`, { localSubrs: [`${SUBR_0} 0a 0b`] })).toThrow(
        'Subroutine calls nested too deeply in charstring',
      );
    });

    it('accepts calls that are nested 10 levels deep', () => {
      // Each subroutine calls the next one
      const globalSubrs = Array.from({ length: 10 }, (_, index) =>
        index < 9 ? `${(0x21 + index).toString(16)} 1d 0b` : '0b',
      );

      const { usage } = scan(`${SUBR_0} 1d 0e`, { globalSubrs });

      expect(usage.globalSubrs.size).toBe(10);
    });
  });

  it('throws for a charstring that takes too many steps', () => {
    // Each of 10 subroutines calls the next one 8 times, which results
    // in more than a hundred million calls
    const call = (position: number) => `${(0x20 + position).toString(16)} 1d `;
    const globalSubrs = Array.from({ length: 10 }, (_, index) => (index < 9 ? call(index + 1).repeat(8) : '') + '0b');

    expect(() => scan(`${call(0)} 0e`, { globalSubrs })).toThrow('Charstring takes too many steps');
  });

  it('throws for a number that exceeds the charstring', () => {
    expect(() => scan('1c 00')).toThrow(RangeError);
    expect(() => scan('f7')).toThrow(RangeError);
    expect(() => scan('ff 00 00 00')).toThrow(RangeError);
  });
});

type Subrs = { localSubrs?: string[]; globalSubrs?: string[] };

function scan(
  charString: string,
  subrs: Subrs = {},
  usage: CharStringUsage = { localSubrs: new Set(), globalSubrs: new Set() },
) {
  const result = scanCharString(
    fromHexString(charString),
    {
      localSubrs: subrs.localSubrs && createIndex(subrs.localSubrs),
      globalSubrs: createIndex(subrs.globalSubrs ?? []),
    },
    usage,
  );
  return { usage, result };
}

function createIndex(objects: string[]): CffIndex {
  const writer = new DataWriter();
  writeCffIndex(
    writer,
    objects.map((object) => fromHexString(object)),
  );
  return CffIndex.read(writer.getData());
}
