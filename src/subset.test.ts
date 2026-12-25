import { readFile } from 'node:fs/promises';

import { beforeAll, describe, expect, it, vi } from 'vitest';

import { Font } from './font.ts';
import { createCffSubsetTable, createSubset } from './subset.ts';
import { CffTable } from './tables/cff.ts';
import { fromHexString } from './test-utils.ts';

describe('createSubset', () => {
  let font: Font;

  beforeAll(async () => {
    const fileName = new URL('../fonts/gentium/Gentium-Regular.ttf', import.meta.url).pathname;
    const fontData = await readFile(fileName);
    font = Font.fromData(fontData);
  });

  describe('hinting', () => {
    const hintingTables = ['cvt ', 'fpgm', 'prep', 'gasp'];

    it('copies the tables required by glyph instructions when keeping hinting', () => {
      const glyphIds = [...'Hello'].map((char) => font.glyphMapping.get(char.codePointAt(0)!)!);

      const { fontData } = createSubset(font, glyphIds, { keepHinting: true });

      const subset = Font.fromData(fontData);
      for (const tag of hintingTables) {
        expect(toBytes(subset.tables.getTableData(tag)), tag).toEqual(toBytes(font.tables.getTableData(tag)));
      }
    });

    it('omits these tables by default', () => {
      const glyphIds = [...'Hello'].map((char) => font.glyphMapping.get(char.codePointAt(0)!)!);

      const { fontData } = createSubset(font, glyphIds);

      const subset = Font.fromData(fontData);
      for (const tag of hintingTables) {
        expect(subset.tables.getTableData(tag), tag).toBeUndefined();
      }
    });
  });

  it('returns font data without trailing slack from the write buffer', () => {
    const glyphIds = [...'Hello World'].map((char) => font.glyphMapping.get(char.codePointAt(0)!)!);

    const { fontData } = createSubset(font, glyphIds);

    const subset = Font.fromData(fontData);
    const end = Math.max(...subset.tableRecords.map((record) => record.offset + record.length));
    expect(fontData.byteLength).toBe(end + ((4 - (end % 4)) % 4));
  });

  it('writes a single cmap subtable', () => {
    const glyphIds = [...'Hello World'].map((char) => font.glyphMapping.get(char.codePointAt(0)!)!);

    const { fontData } = createSubset(font, glyphIds);

    const cmap = Font.fromData(fontData).tables.cmap!;
    expect(cmap.encodingRecords).toHaveLength(1);
    expect(cmap.encodingRecords[0]).toMatchObject({ platformID: 3, encodingID: 10 });
  });

  it('maps all requested code points to their subset glyph IDs', () => {
    const codePoints = [...'Hello World'].map((char) => char.codePointAt(0)!);
    const glyphIds = codePoints.map((codePoint) => font.glyphMapping.get(codePoint)!);

    const { fontData, glyphIdMapping } = createSubset(font, glyphIds);

    const subsetMapping = Font.fromData(fontData).glyphMapping;
    for (const codePoint of codePoints) {
      expect(subsetMapping.get(codePoint)).toBe(glyphIdMapping.get(font.glyphMapping.get(codePoint)!));
    }
  });

  it('keeps the order of the requested glyphs', () => {
    const glyphIds = [...'olleH'].map((char) => font.glyphMapping.get(char.codePointAt(0)!)!);

    const { glyphIdMapping } = createSubset(font, [...glyphIds, 0]);

    // .notdef comes first, the second "l" does not get another ID
    expect(glyphIds.map((glyphId) => glyphIdMapping.get(glyphId))).toEqual([1, 2, 2, 3, 4]);
    expect(glyphIdMapping.get(0)).toBe(0);
  });

  it('places the parts of composite glyphs after the requested glyphs', () => {
    const [glyphEacute, glyphE, glyphX] = [...'éex'].map((char) => font.glyphMapping.get(char.codePointAt(0)!)!);
    const parts = font.tables.glyf!.readGlyph(glyphEacute);

    const { fontData, glyphIdMapping } = createSubset(font, [glyphEacute, glyphX, glyphE]);

    expect(parts).toMatchObject({ type: 'composite', glyphIds: [glyphE, expect.any(Number)] });
    expect([...glyphIdMapping]).toEqual([
      [glyphEacute, 1],
      [glyphX, 2],
      [glyphE, 3],
    ]);
    const subset = Font.fromData(fontData);
    expect(subset.numGlyphs).toBe(5);
    // The accent was not requested, so it is the last glyph
    expect(subset.tables.glyf!.readGlyph(1)).toMatchObject({ type: 'composite', glyphIds: [3, 4] });
  });

  it('returns font data that can be parsed again', () => {
    const glyphIds = [...'Hello World'].map((char) => font.glyphMapping.get(char.codePointAt(0)!)!);

    const { fontData, glyphIdMapping } = createSubset(font, glyphIds);

    const subset = Font.fromData(fontData);
    expect(subset.type).toBe('TrueType');
    for (const [originalId, subsetId] of glyphIdMapping) {
      expect(subset.tables.glyf?.readGlyph(subsetId)).toEqual(font.tables.glyf?.readGlyph(originalId));
    }
  });

  describe('for a font with CFF outlines', () => {
    let cffFontData: Uint8Array;
    let cffFont: Font;
    let codePoints: number[];
    let glyphIds: number[];

    beforeAll(async () => {
      const fileName = new URL('../fonts/source-sans/SourceSans3-Regular.otf', import.meta.url).pathname;
      cffFontData = await readFile(fileName);
      cffFont = Font.fromData(cffFontData);
      codePoints = [...new Set('Hello World')].map((char) => char.codePointAt(0)!);
      glyphIds = codePoints.map((codePoint) => cffFont.glyphMapping.get(codePoint)!);
    });

    it('returns a CFF font that can be parsed again', () => {
      const { fontData } = createSubset(cffFont, glyphIds);

      const subset = Font.fromData(fontData);
      expect(subset.type).toBe('CFF');
      expect(subset.tableRecords.map((record) => record.tableTag).toSorted()).toEqual(
        ['CFF ', 'OS/2', 'cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'post'].toSorted(),
      );
    });

    it('includes the .notdef glyph and the requested glyphs', () => {
      const { fontData, glyphIdMapping } = createSubset(cffFont, glyphIds);

      const subset = Font.fromData(fontData);
      expect(subset.tables.maxp).toMatchObject({ version: 0.5, numGlyphs: glyphIds.length + 1 });
      expect(subset.tables.CFF!.numGlyphs).toBe(glyphIds.length + 1);
      expect(subset.tables.hhea!.numberOfHMetrics).toBe(glyphIds.length + 1);
      expect([...glyphIdMapping]).toEqual(glyphIds.map((glyphId, index) => [glyphId, index + 1]));
    });

    it('does not include a glyph twice', () => {
      const { fontData, glyphIdMapping } = createSubset(cffFont, [glyphIds[0], 0, glyphIds[0]]);

      expect(Font.fromData(fontData).numGlyphs).toBe(2);
      expect([...glyphIdMapping]).toEqual([
        [glyphIds[0], 1],
        [0, 0],
      ]);
    });

    it('maps all requested code points to their subset glyph IDs', () => {
      const { fontData, glyphIdMapping } = createSubset(cffFont, glyphIds);

      const subsetMapping = Font.fromData(fontData).glyphMapping;
      for (const codePoint of codePoints) {
        expect(subsetMapping.get(codePoint)).toBe(glyphIdMapping.get(cffFont.glyphMapping.get(codePoint)!));
      }
    });

    it('keeps the advance widths and glyph programs', () => {
      const { fontData, glyphIdMapping } = createSubset(cffFont, glyphIds);

      const subset = Font.fromData(fontData);
      for (const [originalId, subsetId] of [[0, 0], ...glyphIdMapping]) {
        expect(subset.tables.hmtx!.getMetric(subsetId)).toEqual(cffFont.tables.hmtx!.getMetric(originalId));
        expect(toBytes(subset.tables.CFF!.readCharString(subsetId))).toEqual(
          toBytes(cffFont.tables.CFF!.readCharString(originalId)),
        );
      }
    });

    it('includes the glyphs that an accented glyph is built from', () => {
      const accentedFont = Font.fromData(cffFontData);
      const cffTable = accentedFont.tables.CFF!;
      const [glyphH, glyphA, glyphAcute] = [...'HA´'].map((char) => cffFont.glyphMapping.get(char.codePointAt(0)!)!);
      // Replace the glyph H by one that consists of the glyphs with the
      // character codes 65 (A) and 194 (acute) in the standard encoding
      const readCharString = cffTable.readCharString.bind(cffTable);
      vi.spyOn(cffTable, 'readCharString').mockImplementation((glyphId) =>
        glyphId === glyphH ? fromHexString('8b 8b cc f7 56 0e') : readCharString(glyphId),
      );

      const { fontData, glyphIdMapping } = createSubset(accentedFont, [glyphH]);

      const subset = Font.fromData(fontData);
      expect([...glyphIdMapping]).toEqual([[glyphH, 1]]);
      expect(subset.numGlyphs).toBe(4);
      expect(subset.glyphMapping.get('A'.codePointAt(0)!)).toBe(2);
      expect(subset.glyphMapping.get('´'.codePointAt(0)!)).toBe(3);
      expect(toBytes(subset.tables.CFF!.readCharString(2))).toEqual(toBytes(readCharString(glyphA)));
      expect(toBytes(subset.tables.CFF!.readCharString(3))).toEqual(toBytes(readCharString(glyphAcute)));
    });

    it('ignores the keepHinting option', () => {
      const { fontData } = createSubset(cffFont, glyphIds);

      const result = createSubset(cffFont, glyphIds, { keepHinting: true });

      const subset = Font.fromData(fontData);
      const subsetWithHinting = Font.fromData(result.fontData);
      expect(tableTags(subsetWithHinting)).toEqual(tableTags(subset));
      expect(toBytes(subsetWithHinting.tables.getTableData('CFF '))).toEqual(
        toBytes(subset.tables.getTableData('CFF ')),
      );
    });

    it('throws for CID-keyed fonts', () => {
      const cidFont = Font.fromData(cffFontData);
      vi.spyOn(cidFont.tables.CFF!, 'isCidKeyed', 'get').mockReturnValue(true);

      expect(() => createSubset(cidFont, glyphIds)).toThrow('CID-keyed CFF fonts are not supported');
    });

    it('throws if the glyph counts of the CFF and maxp tables differ', () => {
      const data = cffFontData.slice();
      const maxp = cffFont.tableRecords.find((record) => record.tableTag === 'maxp')!;
      const numGlyphs = cffFont.numGlyphs;
      new DataView(data.buffer).setUint16(maxp.offset + 4, numGlyphs - 1);

      expect(() => createSubset(Font.fromData(data), glyphIds)).toThrow(
        `Number of glyphs in CFF table (${numGlyphs}) does not match maxp table (${numGlyphs - 1})`,
      );
    });
  });

  it('throws for fonts without glyph outlines', async () => {
    // Hide the glyf table by changing its tag in the table directory
    const data = new Uint8Array(await readFile(new URL('../fonts/gentium/Gentium-Regular.ttf', import.meta.url)));
    const numTables = new DataView(data.buffer).getUint16(4);
    for (let offset = 12; offset < 12 + numTables * 16; offset += 16) {
      if (String.fromCharCode(...data.subarray(offset, offset + 4)) === 'glyf') {
        data[offset + 3] = 'x'.charCodeAt(0);
      }
    }

    expect(() => createSubset(Font.fromData(data), [1])).toThrow(
      'Font has no supported glyph outlines (glyf or CFF table)',
    );
  });
});

describe('createCffSubsetTable', () => {
  let ttfFont: Font;
  let cffFont: Font;
  let glyphIds: number[];

  beforeAll(async () => {
    const ttfFileName = new URL('../fonts/noto-sans/NotoSans-Regular.ttf', import.meta.url).pathname;
    ttfFont = Font.fromData(await readFile(ttfFileName));
    const cffFileName = new URL('../fonts/source-sans/SourceSans3-Regular.otf', import.meta.url).pathname;
    cffFont = Font.fromData(await readFile(cffFileName));
    glyphIds = [...'Hello'].map((char) => cffFont.glyphMapping.get(char.codePointAt(0)!)!);
  });

  it('returns a CID-keyed CFF table', () => {
    const { tableData } = createCffSubsetTable(cffFont, glyphIds);

    const table = CffTable.read(toDataView(tableData));
    expect(table.isCidKeyed).toBe(true);
    expect(table.fontName).toBe(cffFont.tables.CFF!.fontName);
  });

  it('includes the .notdef glyph and each requested glyph once', () => {
    const { tableData, glyphIdMapping } = createCffSubsetTable(cffFont, glyphIds);

    const table = CffTable.read(toDataView(tableData));
    expect(table.numGlyphs).toBe(5); // .notdef H e l o
    expect(glyphIds.map((glyphId) => glyphIdMapping.get(glyphId))).toEqual([1, 2, 3, 3, 4]);
  });

  it('uses the new glyph IDs as CIDs', () => {
    const { tableData } = createCffSubsetTable(cffFont, glyphIds);

    expect(CffTable.read(toDataView(tableData)).charset).toEqual([0, 1, 2, 3, 4]);
  });

  it('copies the charstrings of the glyphs', () => {
    const { tableData, glyphIdMapping } = createCffSubsetTable(cffFont, glyphIds);

    const table = CffTable.read(toDataView(tableData));
    expect(toBytes(table.readCharString(0))).toEqual(toBytes(cffFont.tables.CFF!.readCharString(0)));
    for (const [originalId, subsetId] of glyphIdMapping) {
      expect(toBytes(table.readCharString(subsetId))).toEqual(toBytes(cffFont.tables.CFF!.readCharString(originalId)));
    }
  });

  it('maps the .notdef glyph to itself if requested', () => {
    const { glyphIdMapping } = createCffSubsetTable(cffFont, [glyphIds[0], 0]);

    expect([...glyphIdMapping]).toEqual([
      [glyphIds[0], 1],
      [0, 0],
    ]);
  });

  it('is smaller than a subset font file', () => {
    const { tableData } = createCffSubsetTable(cffFont, glyphIds);

    expect(tableData.byteLength).toBeLessThan(createSubset(cffFont, glyphIds).fontData.byteLength);
  });

  it('throws for fonts without CFF outlines', () => {
    expect(() => createCffSubsetTable(ttfFont, [1])).toThrow('CFF table not found in font');
  });

  it('throws for a glyph ID out of range', () => {
    expect(() => createCffSubsetTable(cffFont, [cffFont.numGlyphs])).toThrow(
      `Glyph ID out of range: ${cffFont.numGlyphs}`,
    );
  });
});

function toDataView(data: Uint8Array): DataView {
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}

function tableTags(font: Font): string[] {
  return font.tableRecords.map((record) => record.tableTag);
}

function toBytes(data: DataView | undefined): Uint8Array | undefined {
  return data && new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}
