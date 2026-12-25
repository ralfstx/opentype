import { describe, expect, it } from 'vitest';

import { fromHexString } from '../../test-utils.ts';
import { CffOperators, readCffDict } from './cff-dict.ts';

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
