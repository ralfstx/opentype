import { DataReader, subDataView } from '../data-reader.ts';
import { type CffDict, CffOperators, readCffDict } from './common/cff-dict.ts';
import { CffIndex } from './common/cff-index.ts';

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
    const names = CffIndex.read(data, headerSize);
    const topDicts = CffIndex.read(data, headerSize + names.byteLength);
    this.strings = CffIndex.read(data, headerSize + names.byteLength + topDicts.byteLength);
    this.globalSubrs = CffIndex.read(
      data,
      headerSize + names.byteLength + topDicts.byteLength + this.strings.byteLength,
    );

    // CFF data in OpenType fonts must contain exactly one font
    if (names.count !== 1 || topDicts.count !== 1) {
      throw new Error('CFF table must contain exactly one font');
    }
    this.fontName = new DataReader(names.get(0)).readAscii(names.get(0).byteLength);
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
    return this.topDict.has(CffOperators.ros);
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
