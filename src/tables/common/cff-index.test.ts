import { describe, expect, it } from 'vitest';

import { DataWriter } from '../../data-writer.ts';
import { fromHexString, toHexString } from '../../test-utils.ts';
import { CffIndex, writeCffIndex } from './cff-index.ts';

describe('CffIndex', () => {
  describe('read', () => {
    it('reads an empty INDEX', () => {
      const data = fromHexString(
        '00 00', // count
        'ff ff', // data after the INDEX
      );

      const index = CffIndex.read(data);

      expect(index.count).toBe(0);
      expect(index.byteLength).toBe(2);
    });

    it('reads objects with 1-byte offsets', () => {
      const data = fromHexString(
        '00 03', // count
        '01', // offSize
        '01 03 03 06', // offsets
        'a1 a2', // object 0
        // object 1 is empty
        'c1 c2 c3', // object 2
        'ff ff', // data after the INDEX
      );

      const index = CffIndex.read(data);

      expect(index.count).toBe(3);
      expect(index.byteLength).toBe(12);
      expect(toHexString(index.data)).toBe('00 03 01 01 03 03 06 a1 a2 c1 c2 c3');
      expect(toHexString(index.get(0))).toBe('a1 a2');
      expect(toHexString(index.get(1))).toBe('');
      expect(toHexString(index.get(2))).toBe('c1 c2 c3');
    });

    it.each([
      { offSize: 2, offsets: '00 01 00 03 00 04', byteLength: 12 },
      { offSize: 3, offsets: '00 00 01 00 00 03 00 00 04', byteLength: 15 },
      { offSize: 4, offsets: '00 00 00 01 00 00 00 03 00 00 00 04', byteLength: 18 },
    ])('reads objects with $offSize-byte offsets', ({ offSize, offsets, byteLength }) => {
      const data = fromHexString(
        '00 02', // count
        `0${offSize}`, // offSize
        offsets,
        'a1 a2', // object 0
        'b1', // object 1
      );

      const index = CffIndex.read(data);

      expect(index.byteLength).toBe(byteLength);
      expect(toHexString(index.get(0))).toBe('a1 a2');
      expect(toHexString(index.get(1))).toBe('b1');
    });

    it('reads an INDEX at the given offset', () => {
      const data = fromHexString(
        'ff ff ff', // data in front of the INDEX
        '00 01', // count
        '01', // offSize
        '01 03', // offsets
        'a1 a2', // object 0
      );

      const index = CffIndex.read(data, 3);

      expect(index.byteLength).toBe(7);
      expect(toHexString(index.get(0))).toBe('a1 a2');
    });

    it('throws for an invalid offset size', () => {
      const zero = fromHexString('00 01', '00', '01 02', 'a1');
      const five = fromHexString('00 01', '05', '01 02', 'a1');

      expect(() => CffIndex.read(zero)).toThrow('Invalid INDEX offset size: 0');
      expect(() => CffIndex.read(five)).toThrow('Invalid INDEX offset size: 5');
    });

    it('throws if the first offset is not 1', () => {
      const data = fromHexString('00 01', '01', '02 03', 'a1 a2');

      expect(() => CffIndex.read(data)).toThrow('Invalid INDEX: first offset must be 1');
    });

    it('throws if the offsets decrease', () => {
      const data = fromHexString('00 02', '01', '01 03 02', 'a1 a2');

      expect(() => CffIndex.read(data)).toThrow('Invalid INDEX: offsets must not decrease');
    });

    it('throws if an offset exceeds the data', () => {
      const data = fromHexString('00 01', '01', '01 04', 'a1 a2');

      expect(() => CffIndex.read(data)).toThrow('Invalid INDEX: offset exceeds the available data');
    });

    it('throws if the offset array is truncated', () => {
      const data = fromHexString('00 03', '01', '01 02');

      expect(() => CffIndex.read(data)).toThrow(RangeError);
    });
  });

  describe('get', () => {
    it('throws for a position out of range', () => {
      const index = CffIndex.read(fromHexString('00 01', '01', '01 02', 'a1'));

      expect(() => index.get(-1)).toThrow('INDEX position out of range: -1');
      expect(() => index.get(1)).toThrow('INDEX position out of range: 1');
    });
  });
});

describe('writeCffIndex', () => {
  it('writes an empty INDEX', () => {
    const writer = new DataWriter();

    writeCffIndex(writer, []);

    expect(toHexString(writer.getData())).toBe('00 00');
  });

  it('writes objects with 1-byte offsets', () => {
    const writer = new DataWriter();

    writeCffIndex(writer, [fromHexString('a1 a2'), fromHexString(''), fromHexString('c1 c2 c3')]);

    expect(toHexString(writer.getData())).toBe('00 03 01 01 03 03 06 a1 a2 c1 c2 c3');
  });

  it('writes at the current position', () => {
    const writer = new DataWriter();
    writer.writeUint8(0xff);

    writeCffIndex(writer, [fromHexString('a1')]);

    expect(toHexString(writer.getData())).toBe('ff 00 01 01 01 02 a1');
  });

  it.each([
    { offSize: 1, size: 0xfe },
    { offSize: 2, size: 0xff },
    { offSize: 2, size: 0xfffe },
    { offSize: 3, size: 0xffff },
  ])('uses $offSize-byte offsets for $size bytes of data', ({ offSize, size }) => {
    const writer = new DataWriter();
    // Together with the first object, the data has the given size
    const object = new DataView(new Uint8Array(size - 1).fill(0xaa).buffer);

    writeCffIndex(writer, [fromHexString('a1'), object]);

    const data = writer.getData();
    expect(data.getUint8(2)).toBe(offSize);
    const index = CffIndex.read(data);
    expect(index.byteLength).toBe(data.byteLength);
    expect(index.count).toBe(2);
    expect(toHexString(index.get(0))).toBe('a1');
    expect(index.get(1).byteLength).toBe(size - 1);
  });

  it('respects the byte offset of the given objects', () => {
    const writer = new DataWriter();
    const object = subView(fromHexString('ff a1 a2'), 1);

    writeCffIndex(writer, [object]);

    expect(toHexString(writer.getData())).toBe('00 01 01 01 03 a1 a2');
  });

  it('throws for too many objects', () => {
    const objects = Array.from({ length: 0x10000 }, () => fromHexString(''));

    expect(() => writeCffIndex(new DataWriter(), objects)).toThrow('Too many objects for an INDEX: 65536');
  });
});

function subView(data: DataView, offset: number): DataView {
  return new DataView(data.buffer, data.byteOffset + offset, data.byteLength - offset);
}
