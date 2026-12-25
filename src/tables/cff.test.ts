import { readFile } from 'node:fs/promises';

import { beforeAll, describe, expect, it } from 'vitest';

import { Font } from '../font.ts';
import { fromHexString, toHexString } from '../test-utils.ts';
import { CffTable } from './cff.ts';
import { CffOperators } from './common/cff-dict.ts';

describe('CffTable', () => {
  describe('read', () => {
    it('reads the font name and the Top DICT', () => {
      const table = CffTable.read(createCffData());

      expect(table.fontName).toBe('Test');
      expect(table.topDict.get(CffOperators.charStrings)).toEqual([45]);
      expect(table.isCidKeyed).toBe(false);
    });

    it('reads the strings and global subroutines', () => {
      const table = CffTable.read(createCffData({ strings: ['41 42'], globalSubrs: ['0b', '0e 0b'] }));

      expect(table.strings.count).toBe(1);
      expect(toHexString(table.strings.get(0))).toBe('41 42');
      expect(table.globalSubrs.count).toBe(2);
      expect(toHexString(table.globalSubrs.get(1))).toBe('0e 0b');
    });

    it('reads the charstrings', () => {
      const table = CffTable.read(createCffData({ charStrings: ['0e', '8b 0e', '8c 8d 0e'], charset: 0 }));

      expect(table.numGlyphs).toBe(3);
      expect(toHexString(table.readCharString(0))).toBe('0e');
      expect(toHexString(table.readCharString(2))).toBe('8c 8d 0e');
    });

    it('reads a charset in format 0', () => {
      const charset = [
        '00', // format
        '00 05 01 87', // string IDs of glyphs 1 and 2
      ];

      const table = CffTable.read(createCffData({ charStrings: ['0e', '0e', '0e'], charset }));

      expect(table.charset).toEqual([0, 5, 391]);
    });

    it('reads a charset in format 1', () => {
      const charset = [
        '01', // format
        '00 05 02', // first string ID, glyphs left
        '01 87 00',
      ];

      const table = CffTable.read(createCffData({ charStrings: ['0e', '0e', '0e', '0e', '0e'], charset }));

      expect(table.charset).toEqual([0, 5, 6, 7, 391]);
    });

    it('reads a charset in format 2', () => {
      const charset = [
        '02', // format
        '00 05 00 02', // first string ID, glyphs left
        '01 87 00 00',
      ];

      const table = CffTable.read(createCffData({ charStrings: ['0e', '0e', '0e', '0e', '0e'], charset }));

      expect(table.charset).toEqual([0, 5, 6, 7, 391]);
    });

    it('ignores charset ranges beyond the number of glyphs', () => {
      const charset = ['01', '00 05 ff'];

      const table = CffTable.read(createCffData({ charStrings: ['0e', '0e', '0e'], charset }));

      expect(table.charset).toEqual([0, 5, 6]);
    });

    it.each([
      { name: 'ISOAdobe', id: 0, charset: [0, 1, 2, 3] },
      { name: 'Expert', id: 1, charset: [0, 1, 229, 230] },
      { name: 'ExpertSubset', id: 2, charset: [0, 1, 231, 232] },
    ])('supports the predefined charset $name', ({ id, charset }) => {
      const table = CffTable.read(createCffData({ charStrings: ['0e', '0e', '0e', '0e'], charset: id }));

      expect(table.charset).toEqual(charset);
    });

    it('reads the Private DICT and local subroutines', () => {
      const table = CffTable.read(createCffData({ privateDict: '8b 14', localSubrs: ['0b', '0e 0b'] }));

      expect(table.privateDict?.get(20)).toEqual([0]); // defaultWidthX
      expect(table.localSubrs?.count).toBe(2);
      expect(toHexString(table.localSubrs!.get(1))).toBe('0e 0b');
    });

    it('supports a Private DICT without local subroutines', () => {
      const table = CffTable.read(createCffData({ privateDict: '8b 14' }));

      expect(table.privateDict?.get(20)).toEqual([0]);
      expect(table.localSubrs).toBeUndefined();
    });

    it('recognizes CID-keyed fonts', () => {
      const table = CffTable.read(createCffData({ topDictPrefix: '8b 8b 8b 0c 1e' })); // 0 0 0 ROS

      expect(table.isCidKeyed).toBe(true);
    });

    it('respects the header size', () => {
      const table = CffTable.read(createCffData({ header: '01 00 06 01 ff ff' }));

      expect(table.fontName).toBe('Test');
      expect(table.numGlyphs).toBe(1);
    });

    it('throws for an unsupported version', () => {
      expect(() => CffTable.read(createCffData({ header: '02 00 04 01' }))).toThrow('Unsupported CFF version 2');
    });

    it('throws for an unsupported charstring type', () => {
      const data = createCffData({ topDictPrefix: '8c 0c 06' }); // 1 CharstringType

      expect(() => CffTable.read(data)).toThrow('Unsupported charstring type 1');
    });

    it('throws if the table contains more than one font', () => {
      expect(() => CffTable.read(createCffData({ names: ['41', '42'] }))).toThrow(
        'CFF table must contain exactly one font',
      );
    });

    it('throws for an unsupported charset format', () => {
      expect(() => CffTable.read(createCffData({ charset: ['03'] }))).toThrow('Unsupported charset format 3');
    });

    it('throws if a predefined charset has less glyphs than the font', () => {
      const charStrings = Array.from({ length: 88 }, () => '0e');

      expect(() => CffTable.read(createCffData({ charStrings, charset: 2 }))).toThrow(
        'Predefined charset 2 has less than 88 glyphs',
      );
    });

    it('throws if the Top DICT has no CharStrings entry', () => {
      const data = createCffData({ topDictEntries: { charStrings: '' } });

      expect(() => CffTable.read(data)).toThrow('CharStrings entry not found in Top DICT');
    });

    it('throws if the font has no glyphs', () => {
      expect(() => CffTable.read(createCffData({ charStrings: [] }))).toThrow(
        'CFF table must contain at least one glyph',
      );
    });

    it.each([
      { name: 'negative', entry: '86 0f' }, // -5 charset
      { name: 'fractional', entry: '1e 1a 5f 0f' }, // 1.5 charset
      { name: 'missing', entry: '0f' }, // charset without operand
    ])('throws for a $name charset offset', ({ entry }) => {
      const data = createCffData({ topDictEntries: { charset: entry } });

      expect(() => CffTable.read(data)).toThrow('Invalid charset entry in DICT');
    });

    it('throws for a Private entry without offset', () => {
      const data = createCffData({ topDictEntries: { private: '8b 12' } }); // 0 Private

      expect(() => CffTable.read(data)).toThrow('Invalid Private entry in DICT');
    });

    it('throws for an invalid offset of the local subroutines', () => {
      const data = createCffData({ privateDict: '86 13' }); // -5 Subrs

      expect(() => CffTable.read(data)).toThrow('Invalid Subrs entry in DICT');
    });

    it('throws if a charset range exceeds the range of string IDs', () => {
      const charset = ['02', 'ff ff 00 01']; // first string ID 65535, 1 glyph left

      expect(() => CffTable.read(createCffData({ charStrings: ['0e', '0e', '0e'], charset }))).toThrow(
        'Invalid charset: string ID out of range',
      );
    });

    it('throws for a truncated charset', () => {
      const charset = ['00', '00 05']; // string ID of glyph 1 only

      expect(() => CffTable.read(createCffData({ charStrings: ['0e', '0e', '0e'], charset }))).toThrow(RangeError);
    });

    it('throws for truncated data', () => {
      const data = createCffData();
      const truncated = new DataView(data.buffer, 0, data.byteLength - 10);

      expect(() => CffTable.read(truncated)).toThrow(RangeError);
    });
  });

  describe('readCharString', () => {
    it('throws for a glyph ID out of range', () => {
      const table = CffTable.read(createCffData());

      expect(() => table.readCharString(-1)).toThrow('Glyph ID out of range: -1');
      expect(() => table.readCharString(1)).toThrow('Glyph ID out of range: 1');
    });
  });

  describe('with a TrueType font', () => {
    it('is not available', async () => {
      const fileName = new URL('../../fonts/gentium/Gentium-Regular.ttf', import.meta.url).pathname;
      const font = Font.fromData(await readFile(fileName));

      expect(font.tables.CFF).toBeUndefined();
    });
  });

  describe('with Source Sans 3', () => {
    let font: Font;
    let table: CffTable;

    beforeAll(async () => {
      const fileName = new URL('../../fonts/source-sans/SourceSans3-Regular.otf', import.meta.url).pathname;
      font = Font.fromData(await readFile(fileName));
      table = font.tables.CFF!;
    });

    it('reads the font name', () => {
      expect(table.fontName).toBe('SourceSans3-Regular');
      expect(table.isCidKeyed).toBe(false);
    });

    it('reads as many charstrings as the font has glyphs', () => {
      expect(table.numGlyphs).toBe(font.numGlyphs);
      expect(table.charset).toHaveLength(font.numGlyphs);
    });

    it('reads the font bounding box from the Top DICT', () => {
      const { xMin, yMin, xMax, yMax } = font.bbox;

      expect(table.topDict.get(5)).toEqual([xMin, yMin, xMax, yMax]); // FontBBox
    });

    it('reads the charset', () => {
      const glyphId = font.glyphMapping.get('A'.codePointAt(0)!)!;

      expect(table.charset[0]).toBe(0); // .notdef
      expect(table.charset[glyphId]).toBe(34); // standard string "A"
    });

    it('reads the charstrings', () => {
      // Every charstring ends with endchar (14) or with a call (10, 29)
      // of a subroutine that ends the glyph
      for (let glyphId = 0; glyphId < table.numGlyphs; glyphId++) {
        const charString = table.readCharString(glyphId);
        expect([14, 10, 29]).toContain(charString.getUint8(charString.byteLength - 1));
      }
    });

    it('reads the Private DICT and the subroutines', () => {
      expect(table.privateDict?.get(21)).toEqual([518]); // nominalWidthX
      expect(table.globalSubrs.count).toBe(738);
      expect(table.localSubrs?.count).toBe(648);
    });
  });
});

type CffParts = {
  header?: string;
  names?: string[];
  topDictPrefix?: string;
  strings?: string[];
  globalSubrs?: string[];
  charStrings?: string[];
  /** Charset data, or the ID of a predefined charset. */
  charset?: string[] | number;
  privateDict?: string;
  localSubrs?: string[];
  /** Replacements for the generated Top DICT entries, empty to omit an entry. */
  topDictEntries?: { charset?: string; charStrings?: string; private?: string };
};

/**
 * Creates the data of a CFF table from the given parts, all in hex. The
 * parts that are referred to by offsets are laid out in the order
 * CharStrings, charset, Private DICT, local subroutines.
 */
function createCffData(parts: CffParts = {}): DataView {
  const header = parts.header ?? '01 00 04 01';
  const names = createIndex(parts.names ?? ['54 65 73 74']); // "Test"
  const strings = createIndex(parts.strings ?? []);
  const globalSubrs = createIndex(parts.globalSubrs ?? []);
  const charStrings = createIndex(parts.charStrings ?? ['0e']);
  const charset = typeof parts.charset === 'number' ? '' : (parts.charset ?? ['00']).join('');
  const localSubrs = parts.localSubrs ? createIndex(parts.localSubrs) : '';
  // The local subroutines follow the Private DICT, with a Subrs entry of 6 bytes
  const privateLength = byteLength(parts.privateDict ?? '') + (parts.localSubrs ? 6 : 0);
  const privateDict = (parts.privateDict ?? '') + (parts.localSubrs ? int32(privateLength) + '13' : '');

  // The generated Top DICT entries have a fixed size of 6, 6, and 11 bytes.
  // The Top DICT is wrapped in an INDEX of 5 bytes plus data.
  const entries = parts.topDictEntries ?? {};
  const topDictLength =
    byteLength(parts.topDictPrefix ?? '') +
    byteLength(entries.charset ?? '00'.repeat(6)) +
    byteLength(entries.charStrings ?? '00'.repeat(6)) +
    byteLength(entries.private ?? '00'.repeat(11));
  const charStringsOffset =
    byteLength(header) + byteLength(names) + 5 + topDictLength + byteLength(strings) + byteLength(globalSubrs);
  const charsetOffset = charStringsOffset + byteLength(charStrings);
  const privateOffset = charsetOffset + byteLength(charset);
  const topDict = [
    parts.topDictPrefix ?? '',
    entries.charset ?? int32(typeof parts.charset === 'number' ? parts.charset : charsetOffset) + '0f',
    entries.charStrings ?? int32(charStringsOffset) + '11',
    entries.private ?? int32(privateLength) + int32(privateOffset) + '12',
  ].join('');

  return fromHexString(
    header,
    names,
    createIndex([topDict]),
    strings,
    globalSubrs,
    charStrings,
    charset,
    privateDict,
    localSubrs,
  );
}

function createIndex(objects: string[]): string {
  if (objects.length === 0) return '0000';
  let offset = 1;
  const offsets = [offset, ...objects.map((object) => (offset += byteLength(object)))];
  return [hex(objects.length, 2), '01', ...offsets.map((value) => hex(value, 1)), ...objects].join('');
}

function int32(value: number): string {
  return '1d' + hex(value, 4);
}

function hex(value: number, bytes: number): string {
  return value.toString(16).padStart(bytes * 2, '0');
}

function byteLength(hexString: string): number {
  return hexString.replace(/\s/g, '').length / 2;
}
