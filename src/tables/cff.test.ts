import { readFile } from 'node:fs/promises';

import { beforeAll, describe, expect, it } from 'vitest';

import { subDataView } from '../data-reader.ts';
import { DataWriter } from '../data-writer.ts';
import { Font } from '../font.ts';
import { fromHexString, toHexString } from '../test-utils.ts';
import { CffTable, CffTableBuilder, findComponentGlyphs } from './cff.ts';
import { type CffDict, CffOperators, readCffDict } from './common/cff-dict.ts';
import { CffIndex } from './common/cff-index.ts';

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

    it('treats fonts with font DICTs but without ROS entry as CID-keyed', () => {
      const withFdArray = CffTable.read(createCffData({ topDictPrefix: '8b 0c 24' })); // 0 FDArray
      const withFdSelect = CffTable.read(createCffData({ topDictPrefix: '8b 0c 25' })); // 0 FDSelect

      expect(withFdArray.isCidKeyed).toBe(true);
      expect(withFdSelect.isCidKeyed).toBe(true);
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

      expect(table.topDict.get(CffOperators.fontBBox)).toEqual([xMin, yMin, xMax, yMax]);
    });

    it('reads the stem widths and glyph widths from the Private DICT', () => {
      expect(table.privateDict!.get(CffOperators.stdHW)).toEqual([73]);
      expect(table.privateDict!.get(CffOperators.stdVW)).toEqual([84]);
      expect(table.privateDict!.get(CffOperators.nominalWidthX)).toEqual([518]);
    });

    it('does not fill in defaults for missing entries', () => {
      expect(table.privateDict!.has(CffOperators.defaultWidthX)).toBe(false);
    });

    it('reads the alignment zones as differences', () => {
      // The zones are -12 0 486 498 518 530 574 586 638 650 656 668 712 724
      expect(table.privateDict!.get(CffOperators.blueValues)).toEqual([
        -12, 12, 486, 12, 20, 12, 44, 12, 52, 12, 6, 12, 44, 12,
      ]);
    });

    it('has a name for all entries of the DICTs', () => {
      const operators = new Set<number>(Object.values(CffOperators));

      const unknown = [...table.topDict.keys(), ...table.privateDict!.keys()].filter((key) => !operators.has(key));

      expect(unknown).toEqual([]);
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

describe('findComponentGlyphs', () => {
  const parts = {
    // Glyph 3 consists of the glyphs with the character codes 65 and 194
    charStrings: ['0e', '8b 0e', '8c 0e', '8b 8b cc f7 56 0e'],
    charset: ['00', '00 22 00 7d 00 ab'], // string IDs 34 (A), 125 (acute), 171 (Aacute)
  };

  it('returns the glyphs that an accented glyph is built from', () => {
    const table = CffTable.read(createCffData(parts));

    expect(findComponentGlyphs(table, 3)).toEqual([1, 2]);
  });

  it('returns an empty list for other glyphs', () => {
    const table = CffTable.read(createCffData(parts));

    expect(findComponentGlyphs(table, 0)).toEqual([]);
    expect(findComponentGlyphs(table, 1)).toEqual([]);
  });

  it('skips glyphs that are missing in the font', () => {
    // String ID 126 (circumflex) instead of 125 (acute)
    const table = CffTable.read(createCffData({ ...parts, charset: ['00', '00 22 00 7e 00 ab'] }));

    expect(findComponentGlyphs(table, 3)).toEqual([1]);
  });

  it('skips character codes that are not used by the standard encoding', () => {
    // The character codes 31 and 176
    const table = CffTable.read(createCffData({ ...parts, charStrings: ['0e', '0e', '0e', '8b 8b aa f7 44 0e'] }));

    expect(findComponentGlyphs(table, 3)).toEqual([]);
  });

  it('skips character codes that are not integers', () => {
    // The character codes 65.5 and 194
    const table = CffTable.read(
      createCffData({ ...parts, charStrings: ['0e', '0e', '0e', '8b 8b ff 00 41 80 00 f7 56 0e'] }),
    );

    expect(findComponentGlyphs(table, 3)).toEqual([2]);
  });

  it('returns an empty list for charstrings that cannot be analyzed', () => {
    // 0 0 add
    const table = CffTable.read(createCffData({ ...parts, charStrings: ['0e', '0e', '0e', '8b 8b 0c 0a 0e'] }));

    expect(findComponentGlyphs(table, 3)).toEqual([]);
  });

  it('returns an empty list for CID-keyed fonts', () => {
    const table = CffTable.read(createCffData({ ...parts, topDictPrefix: '8b 8b 8b 0c 1e' })); // 0 0 0 ROS

    expect(findComponentGlyphs(table, 3)).toEqual([]);
  });

  it('throws for a glyph ID out of range', () => {
    const table = CffTable.read(createCffData(parts));

    expect(() => findComponentGlyphs(table, 4)).toThrow('Glyph ID out of range: 4');
  });
});

describe('CffTableBuilder', () => {
  const parts = {
    strings: ['41 42'],
    globalSubrs: ['0b', '0e 0b'],
    charStrings: ['0e', '8b 0e', '8c 8d 0e'],
    charset: ['00', '00 05 01 87'], // string IDs 5 and 391
    privateDict: '8b 14', // 0 defaultWidthX
    localSubrs: ['0b', '8b 0b'],
  };

  it('writes only the given glyphs', () => {
    const table = CffTable.read(createCffData(parts));

    const result = build(table, [0, 2]);

    expect(result.numGlyphs).toBe(2);
    expect(toHexString(result.readCharString(0))).toBe('0e');
    expect(toHexString(result.readCharString(1))).toBe('8c 8d 0e');
    expect(result.charset).toEqual([0, 391]);
  });

  it('writes the glyphs in the given order', () => {
    const table = CffTable.read(createCffData(parts));

    const result = build(table, [0, 2, 1]);

    expect(toHexString(result.readCharString(1))).toBe('8c 8d 0e');
    expect(toHexString(result.readCharString(2))).toBe('8b 0e');
    expect(result.charset).toEqual([0, 391, 5]);
  });

  it('includes only the strings in use, with new string IDs', () => {
    const table = CffTable.read(
      createCffData({
        strings: ['41', '42', '43', '44'], // string IDs 391 to 394
        topDictPrefix: 'f8 1c 02', // 392 FullName
        charStrings: ['0e', '0e', '0e'],
        charset: ['00', '01 8a 01 87'], // string IDs 394 and 391
      }),
    );

    const result = build(table, [0, 1]);

    expect(result.strings.count).toBe(2);
    expect(toHexString(result.strings.get(0))).toBe('42');
    expect(toHexString(result.strings.get(1))).toBe('44');
    expect(result.topDict.get(2)).toEqual([391]);
    expect(result.charset).toEqual([0, 392]);
  });

  it('includes a string only once', () => {
    const table = CffTable.read(
      createCffData({
        strings: ['41'],
        topDictPrefix: 'f8 1b 02 f8 1b 03', // 391 FullName, 391 FamilyName
        charStrings: ['0e', '0e'],
        charset: ['00', '01 87'], // string ID 391
      }),
    );

    const result = build(table, [0, 1]);

    expect(result.strings.count).toBe(1);
    expect(result.topDict.get(2)).toEqual([391]);
    expect(result.topDict.get(3)).toEqual([391]);
    expect(result.charset).toEqual([0, 391]);
  });

  it('throws for a string ID without string', () => {
    const table = CffTable.read(createCffData({ ...parts, strings: [] }));

    expect(() => new CffTableBuilder(table, [0, 2])).toThrow('Invalid string ID: 391');
  });

  it('throws for an invalid string ID in the Top DICT', () => {
    const negative = CffTable.read(createCffData({ ...parts, topDictPrefix: '86 02' })); // -5 FullName
    const fractional = CffTable.read(createCffData({ ...parts, topDictPrefix: '1e 1a 5f 02' })); // 1.5 FullName

    expect(() => new CffTableBuilder(negative, [0])).toThrow('Invalid string ID: -5');
    expect(() => new CffTableBuilder(fractional, [0])).toThrow('Invalid string ID: 1.5');
  });

  it('copies a font name with non-ASCII bytes unchanged', () => {
    const table = CffTable.read(createCffData({ ...parts, names: ['41 80 e9 42'] }));

    const result = build(table, [0]);

    expect(toHexString(result.names.get(0))).toBe('41 80 e9 42');
  });

  it('copies the font name', () => {
    const table = CffTable.read(createCffData(parts));

    const result = build(table, [0]);

    expect(result.fontName).toBe('Test');
  });

  describe('subroutines', () => {
    const subrParts = {
      // Glyph 1 calls local subroutine 0, glyph 2 calls global subroutine 1
      charStrings: ['0e', '20 0a 0e', '21 1d 0e'],
      charset: ['00', '00 01 00 02'],
      // Local subroutine 0 calls global subroutine 2
      localSubrs: ['22 1d 0b', '8b 0b'],
      globalSubrs: ['0b', '8c 0b', '8d 0b'],
    };
    const subrs = (index: CffIndex | undefined) =>
      Array.from({ length: index!.count }, (_, position) => toHexString(index!.get(position)));

    it('includes the subroutines called by the glyphs', () => {
      const table = CffTable.read(createCffData(subrParts));

      const result = build(table, [0, 2]);

      expect(subrs(result.globalSubrs)).toEqual(['', '8c 0b', '']);
    });

    it('omits the local subroutines if none is called', () => {
      const table = CffTable.read(createCffData({ ...subrParts, privateDict: '8b 14' }));

      const result = build(table, [0, 2]);

      expect(result.localSubrs).toBeUndefined();
      expect([...result.privateDict!]).toEqual([[CffOperators.defaultWidthX, [0]]]);
    });

    it('writes an empty list of global subroutines if none is called', () => {
      const table = CffTable.read(createCffData({ ...subrParts, localSubrs: ['0b', '8b 0b'] }));

      const result = build(table, [0, 1]);

      expect(toHexString(result.globalSubrs.data)).toBe('00 00');
      expect(subrs(result.localSubrs)).toEqual(['0b', '']);
    });

    it('includes the subroutines called by other subroutines', () => {
      const table = CffTable.read(createCffData(subrParts));

      const result = build(table, [0, 1]);

      expect(subrs(result.localSubrs)).toEqual(['22 1d 0b', '']);
      expect(subrs(result.globalSubrs)).toEqual(['', '', '8d 0b']);
    });

    it('includes all subroutines if all are called', () => {
      const table = CffTable.read(
        createCffData({ ...subrParts, charStrings: ['21 0a 20 1d 0e', '20 0a 0e', '21 1d 0e'] }),
      );

      const result = build(table, [0, 1, 2]);

      expect(toHexString(result.localSubrs!.data)).toBe(toHexString(table.localSubrs!.data));
      expect(toHexString(result.globalSubrs.data)).toBe(toHexString(table.globalSubrs.data));
    });

    it('includes all subroutines if a glyph uses arithmetic operators', () => {
      // 0 0 add
      const table = CffTable.read(createCffData({ ...subrParts, charStrings: ['0e', '20 0a 0e', '8b 8b 0c 0a 0e'] }));

      const result = build(table, [0, 2]);

      expect(toHexString(result.localSubrs!.data)).toBe(toHexString(table.localSubrs!.data));
      expect(toHexString(result.globalSubrs.data)).toBe(toHexString(table.globalSubrs.data));
    });

    it('includes all subroutines if a glyph calls a subroutine that does not exist', () => {
      const table = CffTable.read(createCffData({ ...subrParts, charStrings: ['0e', '20 0a 0e', '24 1d 0e'] }));

      const result = build(table, [0, 2]);

      expect(toHexString(result.localSubrs!.data)).toBe(toHexString(table.localSubrs!.data));
      expect(toHexString(result.globalSubrs.data)).toBe(toHexString(table.globalSubrs.data));
    });

    it('ignores invalid glyphs that are not included', () => {
      const table = CffTable.read(createCffData({ ...subrParts, charStrings: ['0e', '20 0a 0e', '24 1d 0e'] }));

      const result = build(table, [0, 1]);

      expect(subrs(result.localSubrs)).toEqual(['22 1d 0b', '']);
    });

    it('supports fonts without subroutines', () => {
      const table = CffTable.read(createCffData({ charStrings: ['0e', '8b 0e'], charset: ['00', '00 01'] }));

      const result = build(table, [0, 1]);

      expect(result.globalSubrs.count).toBe(0);
      expect(result.localSubrs).toBeUndefined();
    });
  });

  it('copies the Private DICT', () => {
    const table = CffTable.read(createCffData(parts));

    const result = build(table, [0]);

    expect(result.privateDict?.get(20)).toEqual([0]); // defaultWidthX
  });

  it('supports a Private DICT without local subroutines', () => {
    const table = CffTable.read(createCffData({ ...parts, localSubrs: undefined }));

    const result = build(table, [0]);

    expect([...result.privateDict!]).toEqual([[20, [0]]]);
    expect(result.localSubrs).toBeUndefined();
  });

  it('supports a font without Private DICT', () => {
    const table = CffTable.read(createCffData({ topDictEntries: { private: '' } }));

    const result = build(table, [0]);

    expect(result.privateDict).toBeUndefined();
  });

  it('copies other entries of the Top DICT', () => {
    const topDictPrefix = '8b 8c 8d 8e 05'; // 0 1 2 3 FontBBox
    const table = CffTable.read(createCffData({ ...parts, topDictPrefix }));

    const result = build(table, [0]);

    expect(result.topDict.get(5)).toEqual([0, 1, 2, 3]);
  });

  it('omits the encoding and the unique IDs', () => {
    const topDictPrefix = [
      '8c 10', // 1 Encoding
      '8b 0d', // 0 UniqueID
      '8b 8c 0e', // 0 1 XUID
    ].join('');
    const table = CffTable.read(createCffData({ ...parts, topDictPrefix }));

    const result = build(table, [0]);

    expect([...result.topDict.keys()]).toEqual([15, 17, 18]); // charset, CharStrings, Private
  });

  it('writes a charset for fonts without charset entry', () => {
    const table = CffTable.read(createCffData({ charStrings: ['0e', '0e', '0e'], topDictEntries: { charset: '' } }));

    const result = build(table, [0, 2]);

    expect(result.topDict.has(15)).toBe(true);
    expect(result.charset).toEqual([0, 2]);
  });

  it('writes an explicit charset for fonts with a predefined charset', () => {
    const table = CffTable.read(createCffData({ charStrings: ['0e', '0e', '0e', '0e'], charset: 1 }));

    const result = build(table, [0, 3]);

    expect(result.charset).toEqual([0, 230]);
  });

  it('writes the table at the current position', () => {
    // Glyph 2 calls local subroutine 1
    const table = CffTable.read(createCffData({ ...parts, charStrings: ['0e', '8b 0e', '21 0a 0e'] }));
    const writer = new DataWriter();
    writer.writeBytes([0xff, 0xff, 0xff]);

    new CffTableBuilder(table, [0, 2]).writeTable(writer);

    const data = writer.getData();
    const result = CffTable.read(new DataView(data.buffer, data.byteOffset + 3, data.byteLength - 3));
    expect(result.numGlyphs).toBe(2);
    expect(toHexString(result.readCharString(1))).toBe('21 0a 0e');
    expect(result.localSubrs!.count).toBe(2);
  });

  it('provides the number of glyphs', () => {
    const table = CffTable.read(createCffData(parts));

    expect(new CffTableBuilder(table, [0, 2]).numGlyphs).toBe(2);
  });

  it('throws for CID-keyed fonts', () => {
    const table = CffTable.read(createCffData({ topDictPrefix: '8b 8b 8b 0c 1e' })); // 0 0 0 ROS

    expect(() => new CffTableBuilder(table, [0])).toThrow('CID-keyed CFF fonts are not supported');
  });

  it('throws if the first glyph is not the .notdef glyph', () => {
    const table = CffTable.read(createCffData(parts));

    expect(() => new CffTableBuilder(table, [1, 0])).toThrow('The first glyph must be the .notdef glyph (ID 0)');
    expect(() => new CffTableBuilder(table, [])).toThrow('The first glyph must be the .notdef glyph (ID 0)');
  });

  it('throws for a glyph ID out of range', () => {
    const table = CffTable.read(createCffData(parts));

    expect(() => new CffTableBuilder(table, [0, 3])).toThrow('Glyph ID out of range: 3');
  });

  it('throws for duplicate glyph IDs', () => {
    const table = CffTable.read(createCffData(parts));

    expect(() => new CffTableBuilder(table, [0, 1, 1])).toThrow('Glyph IDs must be unique');
  });

  describe('with option cidKeyed', () => {
    it('marks the table as CID-keyed', () => {
      const table = CffTable.read(createCffData(parts));

      const { result } = buildCidKeyed(table, [0, 2]);

      expect(result.isCidKeyed).toBe(true);
      const [operator, [registry, ordering, supplement]] = [...result.topDict][0];
      expect(operator).toBe(CffOperators.ros);
      expect(getString(result, registry)).toBe('Adobe');
      expect(getString(result, ordering)).toBe('Identity');
      expect(supplement).toBe(0);
      expect(result.topDict.get(CffOperators.cidCount)).toEqual([2]);
    });

    it('uses the new glyph IDs as CIDs', () => {
      const table = CffTable.read(createCffData(parts));

      const { result } = buildCidKeyed(table, [0, 2, 1]);

      expect(result.charset).toEqual([0, 1, 2]);
      expect(toHexString(result.readCharString(1))).toBe('8c 8d 0e');
      expect(toHexString(result.readCharString(2))).toBe('8b 0e');
    });

    it('supports a table with only the .notdef glyph', () => {
      const table = CffTable.read(createCffData(parts));

      const { result } = buildCidKeyed(table, [0]);

      expect(result.charset).toEqual([0]);
      expect(result.topDict.get(CffOperators.cidCount)).toEqual([1]);
    });

    it('does not include the names of the glyphs', () => {
      const table = CffTable.read(createCffData(parts));

      const { result } = buildCidKeyed(table, [0, 1, 2]);

      expect(result.strings.count).toBe(2); // Adobe, Identity
    });

    it('keeps the strings of the Top DICT', () => {
      const table = CffTable.read(createCffData({ ...parts, topDictPrefix: 'f8 1b 02' })); // 391 FullName

      const { result } = buildCidKeyed(table, [0]);

      expect(getString(result, result.topDict.get(CffOperators.fullName)![0])).toBe('AB');
    });

    it('assigns all glyphs to a single font DICT', () => {
      const table = CffTable.read(createCffData(parts));

      const { result, data } = buildCidKeyed(table, [0, 1, 2]);

      const fdSelectOffset = result.topDict.get(CffOperators.fdSelect)![0];
      // Format 3, one range from glyph 0 for font DICT 0, up to glyph 3
      expect(toHexString(subDataView(data, fdSelectOffset, 8))).toBe('03 00 01 00 00 00 00 03');
      const { fdArray } = readFontDict(result, data);
      expect(fdArray.count).toBe(1);
    });

    it('moves the Private DICT and the local subroutines to the font DICT', () => {
      // Glyph 0 calls local subroutine 1
      const table = CffTable.read(createCffData({ ...parts, charStrings: ['21 0a 0e', '8b 0e', '8c 8d 0e'] }));

      const { result, data } = buildCidKeyed(table, [0]);

      expect(result.topDict.has(CffOperators.private)).toBe(false);
      const { fontDict, privateDict, localSubrs } = readFontDict(result, data);
      expect([...fontDict.keys()]).toEqual([CffOperators.private]);
      expect(privateDict.get(CffOperators.defaultWidthX)).toEqual([0]);
      expect(localSubrs?.count).toBe(2);
    });

    it('supports a Private DICT without local subroutines', () => {
      const table = CffTable.read(createCffData({ ...parts, localSubrs: undefined }));

      const { result, data } = buildCidKeyed(table, [0]);

      const { privateDict, localSubrs } = readFontDict(result, data);
      expect([...privateDict]).toEqual([[CffOperators.defaultWidthX, [0]]]);
      expect(localSubrs).toBeUndefined();
    });

    it('writes an empty Private DICT for a font without one', () => {
      const table = CffTable.read(createCffData({ topDictEntries: { private: '' } }));

      const { result, data } = buildCidKeyed(table, [0]);

      const { fontDict, privateDict } = readFontDict(result, data);
      expect(fontDict.get(CffOperators.private)).toEqual([0, data.byteLength]);
      expect(privateDict.size).toBe(0);
    });

    it('includes only the subroutines called by the glyphs', () => {
      const table = CffTable.read(
        createCffData({
          // Glyph 1 calls local subroutine 0, which calls global subroutine 2
          charStrings: ['0e', '20 0a 0e', '21 1d 0e'],
          charset: ['00', '00 01 00 02'],
          localSubrs: ['22 1d 0b', '8b 0b'],
          globalSubrs: ['0b', '8c 0b', '8d 0b'],
        }),
      );

      const { result, data } = buildCidKeyed(table, [0, 1]);

      const subrs = (index: CffIndex) =>
        Array.from({ length: index.count }, (_, position) => toHexString(index.get(position)));
      expect(subrs(readFontDict(result, data).localSubrs!)).toEqual(['22 1d 0b', '']);
      expect(subrs(result.globalSubrs)).toEqual(['', '', '8d 0b']);
    });

    it('omits the local subroutines if none is called', () => {
      const table = CffTable.read(createCffData(parts));

      const { result, data } = buildCidKeyed(table, [0]);

      const { privateDict, localSubrs } = readFontDict(result, data);
      expect(localSubrs).toBeUndefined();
      expect([...privateDict]).toEqual([[CffOperators.defaultWidthX, [0]]]);
    });

    it('omits the encoding', () => {
      const table = CffTable.read(createCffData({ ...parts, topDictPrefix: '8c 10' })); // 1 Encoding

      const { result } = buildCidKeyed(table, [0]);

      expect(result.topDict.has(CffOperators.encoding)).toBe(false);
    });

    it('writes the table at the current position', () => {
      // Glyph 1 calls local subroutine 1
      const table = CffTable.read(createCffData({ ...parts, charStrings: ['0e', '21 0a 0e', '8c 8d 0e'] }));
      const writer = new DataWriter();
      writer.writeUint32(0);

      new CffTableBuilder(table, [0, 1], { cidKeyed: true }).writeTable(writer);

      const data = subDataView(writer.getData(), 4);
      const result = CffTable.read(data);
      expect(readFontDict(result, data).localSubrs?.count).toBe(2);
    });

    it('throws for glyphs that are built from other glyphs', () => {
      const table = CffTable.read(
        createCffData({
          // Glyph 3 consists of the glyphs with the character codes 65 and 194
          charStrings: ['0e', '8b 0e', '8c 0e', '8b 8b cc f7 56 0e'],
          charset: ['00', '00 22 00 7d 00 ab'],
        }),
      );

      expect(() => new CffTableBuilder(table, [0, 1, 2, 3], { cidKeyed: true })).toThrow(
        'Glyph 3 is built from other glyphs, which is not supported in CID-keyed tables',
      );
      expect(() => new CffTableBuilder(table, [0, 1, 2], { cidKeyed: true })).not.toThrow();
    });

    it('throws for CID-keyed fonts', () => {
      const table = CffTable.read(createCffData({ topDictPrefix: '8b 8b 8b 0c 1e' })); // 0 0 0 ROS

      expect(() => new CffTableBuilder(table, [0], { cidKeyed: true })).toThrow(
        'CID-keyed CFF fonts are not supported',
      );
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

    it('builds a table with a few glyphs', () => {
      const glyphIds = [0, ...[...'Helo'].map((char) => font.glyphMapping.get(char.codePointAt(0)!)!)];

      const result = build(table, glyphIds);

      expect(result.fontName).toBe(table.fontName);
      expect(result.numGlyphs).toBe(5);
      expect(result.charset).toEqual([0, 41, 70, 77, 80]); // .notdef H e l o
      glyphIds.forEach((glyphId, index) => {
        expect(toHexString(result.readCharString(index))).toBe(toHexString(table.readCharString(glyphId)));
      });
    });

    it('includes only the subroutines called by the glyphs', () => {
      const glyphIds = [0, ...[...'Helo'].map((char) => font.glyphMapping.get(char.codePointAt(0)!)!)];
      const numUsed = (index: CffIndex) =>
        Array.from({ length: index.count }, (_, position) => index.get(position)).filter((subr) => subr.byteLength > 0)
          .length;

      const result = build(table, glyphIds);

      expect(result.globalSubrs.count).toBe(table.globalSubrs.count);
      expect(result.localSubrs!.count).toBe(table.localSubrs!.count);
      expect(numUsed(table.globalSubrs)).toBe(738);
      expect(numUsed(table.localSubrs!)).toBe(648);
      expect(numUsed(result.globalSubrs)).toBeLessThan(20);
      expect(numUsed(result.localSubrs!)).toBeLessThan(20);
      expect(numUsed(result.globalSubrs) + numUsed(result.localSubrs!)).toBeGreaterThan(0);
    });

    it('does not write lists of subroutines without any data', () => {
      // Font readers may reject the entire font in this case
      const hasNoData = (index: CffIndex) =>
        index.count > 0 && Array.from({ length: index.count }, (_, i) => index.get(i)).every((s) => s.byteLength === 0);
      const glyphIds = Array.from({ length: table.numGlyphs - 1 }, (_, i) => i + 1);

      const invalid = glyphIds.filter((glyphId) => {
        const { globalSubrs, localSubrs } = build(table, [0, glyphId]);
        return hasNoData(globalSubrs) || (localSubrs && hasNoData(localSubrs));
      });

      expect(invalid).toEqual([]);
    });

    it('includes the names of the glyphs and the strings of the Top DICT', () => {
      const glyphId = table.charset.findIndex((stringId) => getString(table, stringId) === 'f_f');

      const result = build(table, [0, glyphId]);

      expect(getString(result, result.charset[1])).toBe('f_f');
      expect(getString(result, result.topDict.get(3)![0])).toBe('Source Sans 3'); // FamilyName
      // version, Notice, Copyright, FamilyName, Weight, and one glyph name
      expect(result.strings.count).toBe(6);
      expect(table.strings.count).toBe(2250);
    });

    it('keeps the entries of the DICTs except for offsets and string IDs', () => {
      const without = (dict: ReadonlyMap<number, readonly number[]>, operators: number[]) =>
        [...dict].filter(([operator]) => !operators.includes(operator));
      const others = [0, 1, 3, 4, 0x0c00, 15, 17, 18]; // strings, charset, CharStrings, Private

      const result = build(table, [0, 1, 2]);

      expect(without(result.topDict, others)).toEqual(without(table.topDict, others));
      expect(without(result.privateDict!, [19])).toEqual(without(table.privateDict!, [19]));
    });

    it('builds a CID-keyed table with a few glyphs', () => {
      const glyphIds = [0, ...[...'Helo'].map((char) => font.glyphMapping.get(char.codePointAt(0)!)!)];

      const { result, data } = buildCidKeyed(table, glyphIds);

      expect(result.fontName).toBe(table.fontName);
      expect(result.isCidKeyed).toBe(true);
      expect(result.charset).toEqual([0, 1, 2, 3, 4]);
      glyphIds.forEach((glyphId, index) => {
        expect(toHexString(result.readCharString(index))).toBe(toHexString(table.readCharString(glyphId)));
      });
      const { privateDict, localSubrs } = readFontDict(result, data);
      expect(privateDict.get(CffOperators.stdVW)).toEqual(table.privateDict!.get(CffOperators.stdVW));
      expect(localSubrs?.count).toBe(table.localSubrs!.count);
    });

    it('builds an equivalent table with all glyphs', () => {
      const glyphIds = Array.from({ length: table.numGlyphs }, (_, glyphId) => glyphId);

      const result = build(table, glyphIds);

      const names = (cff: CffTable) => cff.charset.map((stringId) => getString(cff, stringId));
      expect(names(result)).toEqual(names(table));
      expect(result.strings.count).toBe(table.strings.count);
      expect(toHexString(result.charStrings.data)).toBe(toHexString(table.charStrings.data));
      expect(toHexString(result.localSubrs!.data)).toBe(toHexString(table.localSubrs!.data));
    });
  });
});

/** Returns the string with the given ID, or the ID itself for standard strings. */
function getString(table: CffTable, stringId: number): string | number {
  if (stringId < 391) return stringId;
  const data = table.strings.get(stringId - 391);
  return new TextDecoder('ascii').decode(data);
}

function build(table: CffTable, glyphIds: number[]): CffTable {
  const writer = new DataWriter();
  new CffTableBuilder(table, glyphIds).writeTable(writer);
  return CffTable.read(writer.getData());
}

function buildCidKeyed(table: CffTable, glyphIds: number[]): { result: CffTable; data: DataView } {
  const writer = new DataWriter();
  new CffTableBuilder(table, glyphIds, { cidKeyed: true }).writeTable(writer);
  const data = writer.getData();
  return { result: CffTable.read(data), data };
}

type FontDictParts = {
  fdArray: CffIndex;
  fontDict: CffDict;
  privateDict: CffDict;
  localSubrs: CffIndex | undefined;
};

/** Reads the first font DICT of a CID-keyed table, with its Private DICT. */
function readFontDict(table: CffTable, data: DataView): FontDictParts {
  const fdArray = CffIndex.read(data, table.topDict.get(CffOperators.fdArray)![0]);
  const fontDict = readCffDict(fdArray.get(0));
  const [privateSize, privateOffset] = fontDict.get(CffOperators.private)!;
  const privateDict = readCffDict(subDataView(data, privateOffset, privateSize));
  const subrsOffset = privateDict.get(CffOperators.subrs)?.[0];
  const localSubrs = subrsOffset === undefined ? undefined : CffIndex.read(data, privateOffset + subrsOffset);
  return { fdArray, fontDict, privateDict, localSubrs };
}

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
