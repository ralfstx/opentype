import { DataReader, subDataView } from '../data-reader.ts';
import { DataWriter } from '../data-writer.ts';
import { TableBuilder } from '../table-builder.ts';
import { type AccentedGlyph, type CharStringUsage, scanCharString } from './common/cff-charstring.ts';
import { type CffDict, CffOperators, readCffDict, writeCffDict } from './common/cff-dict.ts';
import { CffIndex, writeCffIndex } from './common/cff-index.ts';

// String IDs of the predefined charsets as ranges, see appendix C of the
// CFF specification (Adobe TN #5176)
const PREDEFINED_CHARSETS: readonly (readonly [first: number, last: number][])[] = [
  // ISOAdobe
  [[0, 228]],
  // Expert
  [
    [0, 1],
    [229, 238],
    [13, 15],
    [99, 99],
    [239, 248],
    [27, 28],
    [249, 266],
    [109, 110],
    [267, 318],
    [158, 158],
    [155, 155],
    [163, 163],
    [319, 326],
    [150, 150],
    [164, 164],
    [169, 169],
    [327, 378],
  ],
  // ExpertSubset
  [
    [0, 1],
    [231, 232],
    [235, 238],
    [13, 15],
    [99, 99],
    [239, 248],
    [27, 28],
    [249, 251],
    [253, 266],
    [109, 110],
    [267, 270],
    [272, 272],
    [300, 302],
    [305, 305],
    [314, 315],
    [158, 158],
    [155, 155],
    [163, 163],
    [320, 326],
    [150, 150],
    [164, 164],
    [169, 169],
    [327, 346],
  ],
];

// The character codes of the standard encoding as ranges, each with the
// string ID of its first code, see appendix B of the CFF specification
const STANDARD_ENCODING: readonly (readonly [firstCode: number, lastCode: number, firstStringId: number])[] = [
  [32, 126, 1],
  [161, 175, 96],
  [177, 180, 111],
  [182, 189, 115],
  [191, 191, 123],
  [193, 200, 124],
  [202, 203, 132],
  [205, 208, 134],
  [225, 225, 138],
  [227, 227, 139],
  [232, 235, 140],
  [241, 241, 144],
  [245, 245, 145],
  [248, 251, 146],
];

/**
 * The 'CFF ' table contains the glyph outlines of fonts in the Compact
 * Font Format, version 1.
 *
 * This class reads the structure of the table. It does not interpret
 * the charstrings, i.e. the programs that draw the glyphs. For
 * CID-keyed fonts, the font DICTs (`FDArray`, `FDSelect`) are not read.
 */
export class CffTable {
  /** The PostScript name of the font. */
  readonly fontName: string;

  /** The Name INDEX, which contains the name of the font. */
  readonly names: CffIndex;

  /** The Top DICT with the font-level entries. */
  readonly topDict: CffDict;

  /** The strings referred to by string IDs beyond the standard strings. */
  readonly strings: CffIndex;

  /** The subroutines shared by all charstrings. */
  readonly globalSubrs: CffIndex;

  /** The charstrings of all glyphs, in the order of their glyph IDs. */
  readonly charStrings: CffIndex;

  /**
   * The string ID of the name of each glyph, in the order of the glyph
   * IDs. In CID-keyed fonts, the list contains CIDs instead.
   */
  readonly charset: readonly number[];

  /** The Private DICT. CID-keyed fonts do not have one at this level. */
  readonly privateDict: CffDict | undefined;

  /** The subroutines that belong to the Private DICT, if any. */
  readonly localSubrs: CffIndex | undefined;

  static read(data: DataView): CffTable {
    return new CffTable(data);
  }

  private constructor(data: DataView) {
    const reader = new DataReader(data);
    const major = reader.readUint8();
    if (major !== 1) {
      throw new Error(`Unsupported CFF version ${major}`);
    }
    reader.readUint8(); // minor version
    const headerSize = reader.readUint8();

    // The header is followed by four INDEX structures in a fixed order
    this.names = CffIndex.read(data, headerSize);
    const topDicts = CffIndex.read(data, headerSize + this.names.byteLength);
    this.strings = CffIndex.read(data, headerSize + this.names.byteLength + topDicts.byteLength);
    this.globalSubrs = CffIndex.read(
      data,
      headerSize + this.names.byteLength + topDicts.byteLength + this.strings.byteLength,
    );

    // CFF data in OpenType fonts must contain exactly one font
    if (this.names.count !== 1 || topDicts.count !== 1) {
      throw new Error('CFF table must contain exactly one font');
    }
    this.fontName = new DataReader(this.names.get(0)).readAscii(this.names.get(0).byteLength);
    this.topDict = readCffDict(topDicts.get(0));

    const charstringType = this.topDict.get(CffOperators.charstringType)?.[0] ?? 2;
    if (charstringType !== 2) {
      throw new Error(`Unsupported charstring type ${charstringType}`);
    }

    const charStringsOffset = getOffsets(this.topDict, CffOperators.charStrings, 1, 'CharStrings')?.[0];
    if (charStringsOffset === undefined) {
      throw new Error('CharStrings entry not found in Top DICT');
    }
    this.charStrings = CffIndex.read(data, charStringsOffset);
    if (this.charStrings.count === 0) {
      throw new Error('CFF table must contain at least one glyph');
    }

    const charsetOffset = getOffsets(this.topDict, CffOperators.charset, 1, 'charset')?.[0] ?? 0;
    this.charset = readCharset(data, charsetOffset, this.charStrings.count);

    const privateEntry = getOffsets(this.topDict, CffOperators.private, 2, 'Private');
    if (privateEntry) {
      const [privateSize, privateOffset] = privateEntry;
      this.privateDict = readCffDict(subDataView(data, privateOffset, privateSize));
      // The offset of the local subroutines is relative to the Private DICT
      const subrsOffset = getOffsets(this.privateDict, CffOperators.subrs, 1, 'Subrs')?.[0];
      if (subrsOffset !== undefined) {
        this.localSubrs = CffIndex.read(data, privateOffset + subrsOffset);
      }
    }
  }

  /** The number of glyphs in the font. */
  get numGlyphs(): number {
    return this.charStrings.count;
  }

  /**
   * Whether the font is CID-keyed. In these fonts, glyphs are identified
   * by CIDs instead of names, and the Private DICTs and local subroutines
   * are stored per font DICT.
   */
  get isCidKeyed(): boolean {
    // Only fonts with a ROS entry are valid CID-keyed fonts, but a font
    // that has font DICTs without it must not be taken for a name-keyed one
    return [CffOperators.ros, CffOperators.fdArray, CffOperators.fdSelect].some((operator) =>
      this.topDict.has(operator),
    );
  }

  /** Returns the charstring of the given glyph. */
  readCharString(glyphId: number): DataView {
    if (!Number.isInteger(glyphId) || glyphId < 0 || glyphId >= this.numGlyphs) {
      throw new RangeError(`Glyph ID out of range: ${glyphId}`);
    }
    return this.charStrings.get(glyphId);
  }
}

/**
 * Returns the IDs of the glyphs that the given glyph is built from.
 *
 * Charstrings can build an accented glyph from two other glyphs, a
 * technique taken over from Type 1 fonts that is deprecated, but still
 * valid. Returns an empty list for all other glyphs, and for glyphs
 * whose charstrings cannot be analyzed.
 */
export function findComponentGlyphs(table: CffTable, glyphId: number): number[] {
  // Read first, so that an invalid glyph ID throws for all fonts
  const charString = table.readCharString(glyphId);
  // The glyphs are referred to by names, which CID-keyed fonts do not have
  if (table.isCidKeyed) return [];
  let accentedGlyph: AccentedGlyph | undefined;
  try {
    accentedGlyph = scanCharString(charString, table, { globalSubrs: new Set(), localSubrs: new Set() });
  } catch {
    return [];
  }
  if (!accentedGlyph) return [];
  return [accentedGlyph.base, accentedGlyph.accent]
    .map((code) => table.charset.indexOf(getStandardEncodingStringId(code)))
    .filter((componentId) => componentId > 0);
}

/**
 * Returns the string ID of the glyph name for a character code in the
 * standard encoding, or 0, the ID of `.notdef`, for unused codes.
 */
function getStandardEncodingStringId(code: number): number {
  const range = STANDARD_ENCODING.find(([firstCode, lastCode]) => code >= firstCode && code <= lastCode);
  return range && Number.isInteger(code) ? range[2] + code - range[0] : 0;
}

// Entries whose values depend on the layout of the table. They are
// written with a fixed size, so that their values do not affect the layout.
const TOP_DICT_OFFSETS = new Set<number>([
  CffOperators.charset,
  CffOperators.charStrings,
  CffOperators.private,
  CffOperators.fdArray,
  CffOperators.fdSelect,
]);
const PRIVATE_DICT_OFFSETS = new Set<number>([CffOperators.subrs]);

// Entries of the Top DICT whose values are string IDs
const TOP_DICT_STRINGS: readonly number[] = [
  CffOperators.version,
  CffOperators.notice,
  CffOperators.fullName,
  CffOperators.familyName,
  CffOperators.weight,
  CffOperators.copyright,
  CffOperators.postScript,
  CffOperators.baseFontName,
  CffOperators.fontName,
];

// String IDs below this number refer to the standard strings, which are
// not stored in the font
const NUM_STANDARD_STRINGS = 391;

type CffLayout = {
  charset: number;
  charStrings: number;
  private: number;
  privateSize: number;
  // Only used in CID-keyed tables
  fdSelect: number;
  fdArray: number;
};

export type CffTableBuilderOptions = {
  /**
   * Whether to build a CID-keyed table. In such a table, the glyphs
   * have no names. They are identified by CIDs, which equal their glyph
   * IDs in the built table.
   */
  readonly cidKeyed?: boolean;
};

/**
 * Builds a 'CFF ' table that contains only the given glyphs of an
 * existing table.
 *
 * The charstrings are copied unchanged. Subroutines that are not called
 * by the given glyphs are replaced by empty ones, so that the others
 * keep their numbers. If none of the local or global subroutines is
 * called, that entire list is omitted. Of the strings, only those in use
 * are included, e.g. the names of the given glyphs.
 *
 * If the charstrings cannot be analyzed, all subroutines are copied.
 *
 * The built table is name-keyed like the existing one, or optionally
 * CID-keyed. A CID-keyed table has no glyph names. Its Private DICT and
 * local subroutines belong to a font DICT that is used by all glyphs.
 */
export class CffTableBuilder extends TableBuilder {
  private readonly table: CffTable;
  private readonly glyphIds: readonly number[];
  private readonly cidKeyed: boolean;
  private readonly topDict: CffDict;
  private readonly charset: readonly number[];
  // The strings in use, in the order of their new string IDs
  private readonly strings: DataView[] = [];
  private readonly stringIds = new Map<number, number>();
  // The subroutines in use, or undefined to include all of them
  private readonly usedSubrs: CharStringUsage | undefined;

  /**
   * @param table The table to take the glyphs from
   * @param glyphIds The IDs of the glyphs to include, in the order of
   * their new glyph IDs. The first one must be 0, the `.notdef` glyph.
   */
  constructor(table: CffTable, glyphIds: readonly number[], options?: CffTableBuilderOptions) {
    super('CFF ');
    if (table.isCidKeyed) {
      throw new Error('CID-keyed CFF fonts are not supported');
    }
    if (glyphIds[0] !== 0) {
      throw new Error('The first glyph must be the .notdef glyph (ID 0)');
    }
    for (const glyphId of glyphIds) {
      if (!Number.isInteger(glyphId) || glyphId < 0 || glyphId >= table.numGlyphs) {
        throw new RangeError(`Glyph ID out of range: ${glyphId}`);
      }
    }
    if (new Set(glyphIds).size !== glyphIds.length) {
      throw new Error('Glyph IDs must be unique');
    }
    this.table = table;
    this.glyphIds = [...glyphIds];
    this.cidKeyed = options?.cidKeyed ?? false;
    this.topDict = this.createTopDict();
    // The charset of a CID-keyed table does not refer to strings
    this.charset = this.cidKeyed ? [] : glyphIds.map((glyphId) => this.addString(table.charset[glyphId]));
    this.usedSubrs = this.findUsedSubrs();
  }

  /** The number of glyphs in the built table. */
  get numGlyphs(): number {
    return this.glyphIds.length;
  }

  writeTable(writer: DataWriter): void {
    // The Top DICT contains offsets to parts that follow it. Since these
    // offsets have a fixed size, a first pass with dummy values yields
    // the real ones.
    const layout = this.write(new DataWriter(), {
      charset: 0,
      charStrings: 0,
      private: 0,
      privateSize: 0,
      fdSelect: 0,
      fdArray: 0,
    });
    this.write(writer, layout);
  }

  private write(writer: DataWriter, layout: CffLayout): CffLayout {
    const { table } = this;
    const start = writer.position;

    writer.writeUint8(1); // major version
    writer.writeUint8(0); // minor version
    writer.writeUint8(4); // header size
    writer.writeUint8(4); // offset size
    writer.writeData(table.names.data);
    writeCffIndex(writer, [encodeDict(this.addOffsets(this.topDict, layout), TOP_DICT_OFFSETS)]);
    writeCffIndex(writer, this.strings);
    writeSubrs(writer, table.globalSubrs, this.usedSubrs?.globalSubrs);

    const charset = writer.position - start;
    this.writeCharset(writer);

    const fdSelect = writer.position - start;
    if (this.cidKeyed) this.writeFdSelect(writer);

    const charStrings = writer.position - start;
    writeCffIndex(
      writer,
      this.glyphIds.map((glyphId) => table.readCharString(glyphId)),
    );

    const fdArray = writer.position - start;
    if (this.cidKeyed) {
      // A single font DICT, which only refers to the Private DICT
      const fontDict = new Map([[CffOperators.private, [layout.privateSize, layout.private]]]);
      writeCffIndex(writer, [encodeDict(fontDict, TOP_DICT_OFFSETS)]);
    }

    const privateOffset = writer.position - start;
    const privateDict = this.createPrivateDict();
    if (privateDict) {
      writer.writeData(privateDict);
      // The local subroutines directly follow the Private DICT
      if (this.includesLocalSubrs()) writeSubrs(writer, table.localSubrs!, this.usedSubrs?.localSubrs);
    }

    return {
      charset,
      charStrings,
      private: privateOffset,
      privateSize: privateDict?.byteLength ?? 0,
      fdSelect,
      fdArray,
    };
  }

  private writeCharset(writer: DataWriter): void {
    if (this.cidKeyed) {
      writer.writeUint8(2); // format
      // A single range that assigns CIDs 1, 2, ... to the glyphs after .notdef
      if (this.numGlyphs > 1) {
        writer.writeUint16(1);
        writer.writeUint16(this.numGlyphs - 2);
      }
      return;
    }
    writer.writeUint8(0); // format
    for (const stringId of this.charset.slice(1)) {
      writer.writeUint16(stringId);
    }
  }

  /** Writes an FDSelect that assigns all glyphs to the first font DICT. */
  private writeFdSelect(writer: DataWriter): void {
    writer.writeUint8(3); // format
    writer.writeUint16(1); // number of ranges
    writer.writeUint16(0); // first glyph of the range
    writer.writeUint8(0); // font DICT
    writer.writeUint16(this.numGlyphs); // end of the last range
  }

  private findUsedSubrs(): CharStringUsage | undefined {
    const { table } = this;
    const usage: CharStringUsage = { globalSubrs: new Set(), localSubrs: new Set() };
    let analyzed = true;
    for (const glyphId of this.glyphIds) {
      let accentedGlyph: AccentedGlyph | undefined;
      try {
        accentedGlyph = scanCharString(table.readCharString(glyphId), table, usage);
      } catch {
        // A subset with all subroutines is larger, but as valid as the font
        analyzed = false;
      }
      // These glyphs refer to their parts by names, which get lost.
      // Not detected in charstrings that cannot be analyzed.
      if (accentedGlyph && this.cidKeyed) {
        throw new Error(`Glyph ${glyphId} is built from other glyphs, which is not supported in CID-keyed tables`);
      }
    }
    return analyzed ? usage : undefined;
  }

  private createTopDict(): CffDict {
    const topDict = new Map<number, readonly number[]>();
    if (this.cidKeyed) {
      // The ROS entry marks a font as CID-keyed and must come first.
      // With the ordering "Identity", CIDs have no predefined meaning.
      topDict.set(CffOperators.ros, [this.addNewString('Adobe'), this.addNewString('Identity'), 0]);
      topDict.set(CffOperators.cidCount, [this.numGlyphs]);
    }
    for (const [operator, operands] of this.table.topDict) {
      topDict.set(operator, operands);
    }
    // In a CID-keyed table, the font DICT refers to the Private DICT
    if (this.cidKeyed) topDict.delete(CffOperators.private);
    // OpenType fonts do not use the encoding, so its data is not copied
    topDict.delete(CffOperators.encoding);
    // The unique IDs identify the original font, not a modified one
    topDict.delete(CffOperators.uniqueID);
    topDict.delete(CffOperators.xuid);
    for (const operator of TOP_DICT_STRINGS) {
      const operands = topDict.get(operator);
      if (operands) {
        topDict.set(
          operator,
          operands.map((stringId) => this.addString(stringId)),
        );
      }
    }
    return topDict;
  }

  /**
   * Includes the string with the given ID in the built table and returns
   * its new ID.
   */
  private addString(stringId: number): number {
    const index = stringId - NUM_STANDARD_STRINGS;
    if (!Number.isInteger(stringId) || stringId < 0 || index >= this.table.strings.count) {
      throw new Error(`Invalid string ID: ${stringId}`);
    }
    if (index < 0) return stringId;
    let newId = this.stringIds.get(stringId);
    if (newId === undefined) {
      newId = NUM_STANDARD_STRINGS + this.strings.length;
      this.strings.push(this.table.strings.get(index));
      this.stringIds.set(stringId, newId);
    }
    return newId;
  }

  /** Includes a string that is not part of the existing table. */
  private addNewString(text: string): number {
    this.strings.push(new DataView(new TextEncoder().encode(text).buffer));
    return NUM_STANDARD_STRINGS + this.strings.length - 1;
  }

  private addOffsets(dict: CffDict, layout: CffLayout): CffDict {
    const topDict = new Map(dict);
    topDict.set(CffOperators.charset, [layout.charset]);
    topDict.set(CffOperators.charStrings, [layout.charStrings]);
    if (this.cidKeyed) {
      topDict.set(CffOperators.fdArray, [layout.fdArray]);
      topDict.set(CffOperators.fdSelect, [layout.fdSelect]);
    } else if (this.table.privateDict) {
      topDict.set(CffOperators.private, [layout.privateSize, layout.private]);
    }
    return topDict;
  }

  private createPrivateDict(): DataView | undefined {
    const { privateDict } = this.table;
    if (!privateDict) return undefined;
    if (!this.includesLocalSubrs()) {
      const dict = new Map(privateDict);
      dict.delete(CffOperators.subrs);
      return encodeDict(dict);
    }
    // The offset of the local subroutines is the size of the Private
    // DICT, which does not depend on the value of the offset
    const size = encodeDict(new Map(privateDict).set(CffOperators.subrs, [0]), PRIVATE_DICT_OFFSETS).byteLength;
    return encodeDict(new Map(privateDict).set(CffOperators.subrs, [size]), PRIVATE_DICT_OFFSETS);
  }

  private includesLocalSubrs(): boolean {
    return !!this.table.localSubrs && this.usedSubrs?.localSubrs.size !== 0;
  }
}

const EMPTY = new DataView(new ArrayBuffer(0));

/**
 * Writes the given subroutines. If a set of positions is given, all
 * other subroutines are written as empty objects. If none is used, the
 * INDEX is empty, since some font readers reject an INDEX that has
 * objects but no data.
 */
function writeSubrs(writer: DataWriter, subrs: CffIndex, used: ReadonlySet<number> | undefined): void {
  if (!used) {
    writer.writeData(subrs.data);
    return;
  }
  if (used.size === 0) {
    writeCffIndex(writer, []);
    return;
  }
  writeCffIndex(
    writer,
    Array.from({ length: subrs.count }, (_, position) => (used.has(position) ? subrs.get(position) : EMPTY)),
  );
}

function encodeDict(dict: CffDict, fixedSizeOperators?: ReadonlySet<number>): DataView {
  const writer = new DataWriter();
  writeCffDict(writer, dict, fixedSizeOperators);
  return writer.getData();
}

/**
 * Returns the operands of a DICT entry that holds offsets or sizes, or
 * undefined if the DICT does not contain this entry.
 */
function getOffsets(dict: CffDict, operator: number, count: number, name: string): readonly number[] | undefined {
  const operands = dict.get(operator);
  if (!operands) return undefined;
  if (operands.length !== count || !operands.every((value) => Number.isInteger(value) && value >= 0)) {
    throw new Error(`Invalid ${name} entry in DICT`);
  }
  return operands;
}

/**
 * Reads the charset, which assigns a string ID to each glyph. Glyph 0
 * is always `.notdef` (string ID 0) and is not included in the data.
 */
function readCharset(data: DataView, offset: number, numGlyphs: number): number[] {
  // Offsets 0 to 2 stand for predefined charsets instead of charset data
  if (offset <= 2) {
    return getPredefinedCharset(offset, numGlyphs);
  }
  const reader = new DataReader(subDataView(data, offset));
  const format = reader.readUint8();
  if (format === 0) {
    return [0, ...Array.from({ length: numGlyphs - 1 }, () => reader.readUint16())];
  }
  if (format === 1 || format === 2) {
    const charset = [0];
    while (charset.length < numGlyphs) {
      const first = reader.readUint16();
      const numLeft = format === 1 ? reader.readUint8() : reader.readUint16();
      if (first + numLeft > 0xffff) {
        throw new Error('Invalid charset: string ID out of range');
      }
      for (let i = 0; i <= numLeft && charset.length < numGlyphs; i++) {
        charset.push(first + i);
      }
    }
    return charset;
  }
  throw new Error(`Unsupported charset format ${format}`);
}

function getPredefinedCharset(id: number, numGlyphs: number): number[] {
  const charset = PREDEFINED_CHARSETS[id].flatMap(([first, last]) =>
    Array.from({ length: last - first + 1 }, (_, i) => first + i),
  );
  if (numGlyphs > charset.length) {
    throw new Error(`Predefined charset ${id} has less than ${numGlyphs} glyphs`);
  }
  return charset.slice(0, numGlyphs);
}
