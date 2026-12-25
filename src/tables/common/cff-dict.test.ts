import { describe, expect, it } from 'vitest';

import { DataWriter } from '../../data-writer.ts';
import { fromHexString, toHexString } from '../../test-utils.ts';
import { type CffDict, CffOperators, readCffDict, writeCffDict } from './cff-dict.ts';

describe('CffOperators', () => {
  it('has a different number for each operator', () => {
    const numbers = Object.values(CffOperators);

    expect(new Set(numbers).size).toBe(numbers.length);
  });
});

describe('readCffDict', () => {
  it('reads an empty DICT', () => {
    const dict = readCffDict(fromHexString(''));

    expect(dict.size).toBe(0);
  });

  it('reads entries in the order of the font', () => {
    const data = fromHexString(
      '8b 11', // 0 CharStrings
      '8c 8d 12', // 1 2 Private
      '8e 0f', // 3 charset
    );

    const dict = readCffDict(data);

    expect([...dict]).toEqual([
      [CffOperators.charStrings, [0]],
      [CffOperators.private, [1, 2]],
      [CffOperators.charset, [3]],
    ]);
  });

  it('reads two-byte operators', () => {
    const data = fromHexString(
      '8b 8c 8d 0c 1e', // 0 1 2 ROS
      '8d 0c 06', // 2 CharstringType
    );

    const dict = readCffDict(data);

    expect(dict.get(CffOperators.ros)).toEqual([0, 1, 2]);
    expect(dict.get(CffOperators.charstringType)).toEqual([2]);
  });

  it('reads operators without operands', () => {
    const dict = readCffDict(fromHexString('11'));

    expect(dict.get(CffOperators.charStrings)).toEqual([]);
  });

  // Examples from table 4 of the CFF specification (Adobe TN #5176)
  it.each([
    { bytes: '8b', value: 0 },
    { bytes: 'ef', value: 100 },
    { bytes: '27', value: -100 },
    { bytes: '20', value: -107 },
    { bytes: 'f6', value: 107 },
    { bytes: 'f7 00', value: 108 },
    { bytes: 'fa 7c', value: 1000 },
    { bytes: 'fa ff', value: 1131 },
    { bytes: 'fb 00', value: -108 },
    { bytes: 'fe 7c', value: -1000 },
    { bytes: 'fe ff', value: -1131 },
    { bytes: '1c 27 10', value: 10000 },
    { bytes: '1c d8 f0', value: -10000 },
    { bytes: '1d 00 01 86 a0', value: 100000 },
    { bytes: '1d ff fe 79 60', value: -100000 },
  ])('reads the integer $value', ({ bytes, value }) => {
    const dict = readCffDict(fromHexString(bytes, '11'));

    expect(dict.get(CffOperators.charStrings)).toEqual([value]);
  });

  it.each([
    { bytes: '1e e2 a2 5f', value: -2.25 },
    { bytes: '1e 0a 14 05 41 c3 ff', value: 0.140541e-3 },
    { bytes: '1e 1b 3f', value: 1e3 },
    { bytes: '1e a0 01 ff', value: 0.001 },
    { bytes: '1e 5f', value: 5 },
  ])('reads the real number $value', ({ bytes, value }) => {
    const dict = readCffDict(fromHexString(bytes, '11'));

    expect(dict.get(CffOperators.charStrings)).toEqual([value]);
  });

  it('throws for operands without operator', () => {
    expect(() => readCffDict(fromHexString('8b 11 8c'))).toThrow('Invalid DICT: operands without operator');
  });

  it('throws for reserved bytes', () => {
    expect(() => readCffDict(fromHexString('16 11'))).toThrow('Invalid DICT: reserved byte 22');
    expect(() => readCffDict(fromHexString('ff 11'))).toThrow('Invalid DICT: reserved byte 255');
  });

  it('throws for malformed real numbers', () => {
    expect(() => readCffDict(fromHexString('1e 1d 2f 11'))).toThrow('Invalid DICT: reserved nibble in real number');
    expect(() => readCffDict(fromHexString('1e ff 11'))).toThrow("Invalid DICT: malformed real number ''");
    expect(() => readCffDict(fromHexString('1e 1e 2f 11'))).toThrow("Invalid DICT: malformed real number '1-2'");
    expect(() => readCffDict(fromHexString('1e 1b 99 9f 11'))).toThrow("Invalid DICT: malformed real number '1E999'");
  });

  it('throws for truncated operands', () => {
    expect(() => readCffDict(fromHexString('1d 00 01'))).toThrow(RangeError);
    expect(() => readCffDict(fromHexString('1e 12'))).toThrow(RangeError);
  });
});

describe('writeCffDict', () => {
  it('writes an empty DICT', () => {
    expect(write(new Map())).toBe('');
  });

  it('writes entries in the given order', () => {
    const dict = new Map([
      [CffOperators.charStrings, [0]],
      [CffOperators.private, [1, 2]],
      [CffOperators.charset, [3]],
    ]);

    expect(write(dict)).toBe('8b 11 8c 8d 12 8e 0f');
  });

  it('writes two-byte operators', () => {
    const dict = new Map([[CffOperators.ros, [0, 1, 2]]]);

    expect(write(dict)).toBe('8b 8c 8d 0c 1e');
  });

  it('writes operators without operands', () => {
    expect(write(new Map([[CffOperators.charStrings, []]]))).toBe('11');
  });

  // Examples from table 4 of the CFF specification (Adobe TN #5176)
  it.each([
    { value: 0, bytes: '8b' },
    { value: 100, bytes: 'ef' },
    { value: -100, bytes: '27' },
    { value: -107, bytes: '20' },
    { value: 107, bytes: 'f6' },
    { value: 108, bytes: 'f7 00' },
    { value: 1000, bytes: 'fa 7c' },
    { value: 1131, bytes: 'fa ff' },
    { value: 1132, bytes: '1c 04 6c' },
    { value: -108, bytes: 'fb 00' },
    { value: -1000, bytes: 'fe 7c' },
    { value: -1131, bytes: 'fe ff' },
    { value: -1132, bytes: '1c fb 94' },
    { value: 10000, bytes: '1c 27 10' },
    { value: -10000, bytes: '1c d8 f0' },
    { value: 32767, bytes: '1c 7f ff' },
    { value: -32768, bytes: '1c 80 00' },
    { value: 100000, bytes: '1d 00 01 86 a0' },
    { value: -100000, bytes: '1d ff fe 79 60' },
    { value: 2147483647, bytes: '1d 7f ff ff ff' },
    { value: -2147483648, bytes: '1d 80 00 00 00' },
  ])('writes the integer $value in its shortest form', ({ value, bytes }) => {
    expect(write(new Map([[CffOperators.charStrings, [value]]]))).toBe(`${bytes} 11`);
  });

  it.each([
    { value: -2.25, bytes: '1e e2 a2 5f' },
    { value: 0.0625, bytes: '1e 0a 06 25 ff' },
    { value: 0.001, bytes: '1e 0a 00 1f' },
    { value: 1e-7, bytes: '1e 1c 7f' },
    { value: 1.5e21, bytes: '1e 1a 5b 21 ff' },
  ])('writes the real number $value', ({ value, bytes }) => {
    expect(write(new Map([[CffOperators.charStrings, [value]]]))).toBe(`${bytes} 11`);
  });

  it.each([-2.25, 0.0625, 0.001, 0.140541e-3, 1e-7, 1e21, 1.5e21, -1e-300, 2 ** 31, 0.1 + 0.2])(
    'writes the number %d so that it is read back unchanged',
    (value) => {
      const writer = new DataWriter();

      writeCffDict(writer, new Map([[CffOperators.charStrings, [value]]]));

      expect(readCffDict(writer.getData()).get(CffOperators.charStrings)).toEqual([value]);
    },
  );

  it('writes the operands of the given operators with a fixed size', () => {
    const dict = new Map([
      [CffOperators.charset, [3]],
      [CffOperators.private, [1, 2]],
    ]);

    const result = write(dict, new Set([CffOperators.private]));

    expect(result).toBe('8e 0f 1d 00 00 00 01 1d 00 00 00 02 12');
  });

  it('throws for invalid operators', () => {
    expect(() => write(new Map([[12, [0]]]))).toThrow('Invalid DICT operator: 12');
    expect(() => write(new Map([[22, [0]]]))).toThrow('Invalid DICT operator: 22');
    expect(() => write(new Map([[-1, [0]]]))).toThrow('Invalid DICT operator: -1');
    expect(() => write(new Map([[0x0d00, [0]]]))).toThrow('Invalid DICT operator: 3328');
  });

  it('throws for numbers that are not finite', () => {
    expect(() => write(new Map([[17, [Infinity]]]))).toThrow('Invalid DICT operand: Infinity');
    expect(() => write(new Map([[17, [NaN]]]))).toThrow('Invalid DICT operand: NaN');
  });

  it('throws for fixed-size operands that are not 32-bit integers', () => {
    const fixed = new Set([17]);

    expect(() => write(new Map([[17, [1.5]]]), fixed)).toThrow('Invalid DICT operand: 1.5');
    expect(() => write(new Map([[17, [2 ** 31]]]), fixed)).toThrow('Invalid DICT operand: 2147483648');
  });
});

function write(dict: CffDict, fixedSizeOperators?: ReadonlySet<number>): string {
  const writer = new DataWriter();
  writeCffDict(writer, dict, fixedSizeOperators);
  return toHexString(writer.getData());
}
