import { DataReader } from '../../data-reader.ts';
import { type DataWriter } from '../../data-writer.ts';

/**
 * The operators of the Top DICT and the Private DICT, as defined by the
 * CFF specification (Adobe TN #5176). Two-byte operators, which start
 * with the escape byte 12, are represented as `0x0c00 | byte2`.
 *
 * A DICT only contains the entries that are set in the font, defaults
 * are not filled in. The operands are given as stored: string values
 * as string IDs, and the values of `baseFontBlend`, `blueValues`,
 * `otherBlues`, `familyBlues`, `familyOtherBlues`, `stemSnapH`, and
 * `stemSnapV` as differences to the previous value.
 */
export const CffOperators = {
  // Top DICT
  version: 0,
  notice: 1,
  fullName: 2,
  familyName: 3,
  weight: 4,
  fontBBox: 5,
  uniqueID: 13,
  xuid: 14,
  charset: 15,
  encoding: 16,
  charStrings: 17,
  private: 18,
  copyright: 0x0c00,
  isFixedPitch: 0x0c01,
  italicAngle: 0x0c02,
  underlinePosition: 0x0c03,
  underlineThickness: 0x0c04,
  paintType: 0x0c05,
  charstringType: 0x0c06,
  fontMatrix: 0x0c07,
  strokeWidth: 0x0c08,
  syntheticBase: 0x0c14,
  postScript: 0x0c15,
  baseFontName: 0x0c16,
  baseFontBlend: 0x0c17,

  // Top DICT of CID-keyed fonts
  ros: 0x0c1e,
  cidFontVersion: 0x0c1f,
  cidFontRevision: 0x0c20,
  cidFontType: 0x0c21,
  cidCount: 0x0c22,
  uidBase: 0x0c23,
  fdArray: 0x0c24,
  fdSelect: 0x0c25,
  // The name of a font DICT. For the name of the font, see `CffTable.fontName`.
  fontName: 0x0c26,

  // Private DICT
  blueValues: 6,
  otherBlues: 7,
  familyBlues: 8,
  familyOtherBlues: 9,
  stdHW: 10,
  stdVW: 11,
  subrs: 19,
  defaultWidthX: 20,
  nominalWidthX: 21,
  blueScale: 0x0c09,
  blueShift: 0x0c0a,
  blueFuzz: 0x0c0b,
  stemSnapH: 0x0c0c,
  stemSnapV: 0x0c0d,
  forceBold: 0x0c0e,
  languageGroup: 0x0c11,
  expansionFactor: 0x0c12,
  initialRandomSeed: 0x0c13,
} as const;

/**
 * The entries of a DICT, mapping operators to their operands. The
 * entries keep the order in which they appear in the font.
 */
export type CffDict = ReadonlyMap<number, readonly number[]>;

const ESCAPE = 12;

// The meaning of the half bytes that make up a real number
const NIBBLE_CHARS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.', 'E', 'E-', undefined, '-'];
const END_OF_NUMBER = 0xf;

/**
 * Reads a DICT, the key-value structure of the CFF format. Each entry
 * consists of a list of operands, followed by an operator.
 */
export function readCffDict(data: DataView): CffDict {
  const reader = new DataReader(data);
  const dict = new Map<number, number[]>();
  let operands: number[] = [];
  while (reader.position < data.byteLength) {
    const b0 = reader.readUint8();
    if (b0 <= 21) {
      const operator = b0 === ESCAPE ? (ESCAPE << 8) | reader.readUint8() : b0;
      dict.set(operator, operands);
      operands = [];
    } else {
      operands.push(readOperand(reader, b0));
    }
  }
  if (operands.length > 0) {
    throw new Error('Invalid DICT: operands without operator');
  }
  return dict;
}

function readOperand(reader: DataReader, b0: number): number {
  if (b0 >= 32 && b0 <= 246) return b0 - 139;
  if (b0 >= 247 && b0 <= 250) return (b0 - 247) * 256 + reader.readUint8() + 108;
  if (b0 >= 251 && b0 <= 254) return -(b0 - 251) * 256 - reader.readUint8() - 108;
  if (b0 === 28) return reader.readInt16();
  if (b0 === 29) return reader.readInt32();
  if (b0 === 30) return readRealNumber(reader);
  throw new Error(`Invalid DICT: reserved byte ${b0}`);
}

/**
 * Reads a real number, which is stored as a sequence of half bytes,
 * each standing for a digit or another part of a decimal number.
 */
function readRealNumber(reader: DataReader): number {
  let text = '';
  for (;;) {
    const byte = reader.readUint8();
    for (const nibble of [byte >> 4, byte & 0xf]) {
      if (nibble === END_OF_NUMBER) return parseRealNumber(text);
      const char = NIBBLE_CHARS[nibble];
      if (char === undefined) {
        throw new Error('Invalid DICT: reserved nibble in real number');
      }
      text += char;
    }
  }
}

function parseRealNumber(text: string): number {
  const value = Number(text);
  if (text === '' || !Number.isFinite(value)) {
    throw new Error(`Invalid DICT: malformed real number '${text}'`);
  }
  return value;
}

/**
 * Writes a DICT with the given entries. Integers are written in their
 * shortest form, except for the operands of the given operators, which
 * always take 5 bytes. Such a fixed size allows to write offsets whose
 * values depend on the size of the DICT itself.
 */
export function writeCffDict(writer: DataWriter, dict: CffDict, fixedSizeOperators?: ReadonlySet<number>): void {
  for (const [operator, operands] of dict) {
    for (const operand of operands) {
      if (fixedSizeOperators?.has(operator)) {
        writeInt32Operand(writer, operand);
      } else if (Number.isInteger(operand) && operand >= -0x80000000 && operand <= 0x7fffffff) {
        writeIntegerOperand(writer, operand);
      } else {
        writeRealNumber(writer, operand);
      }
    }
    writeOperator(writer, operator);
  }
}

function writeOperator(writer: DataWriter, operator: number): void {
  const isInteger = Number.isInteger(operator);
  if (isInteger && operator >= 0 && operator <= 21 && operator !== ESCAPE) {
    writer.writeUint8(operator);
  } else if (isInteger && operator >> 8 === ESCAPE) {
    writer.writeUint8(ESCAPE).writeUint8(operator & 0xff);
  } else {
    throw new Error(`Invalid DICT operator: ${operator}`);
  }
}

function writeIntegerOperand(writer: DataWriter, value: number): void {
  if (value >= -107 && value <= 107) {
    writer.writeUint8(value + 139);
  } else if (value >= 108 && value <= 1131) {
    writer.writeUint8(((value - 108) >> 8) + 247).writeUint8((value - 108) & 0xff);
  } else if (value >= -1131 && value <= -108) {
    writer.writeUint8(((-value - 108) >> 8) + 251).writeUint8((-value - 108) & 0xff);
  } else if (value >= -0x8000 && value <= 0x7fff) {
    writer.writeUint8(28).writeInt16(value);
  } else {
    writeInt32Operand(writer, value);
  }
}

function writeInt32Operand(writer: DataWriter, value: number): void {
  if (!Number.isInteger(value) || value < -0x80000000 || value > 0x7fffffff) {
    throw new Error(`Invalid DICT operand: ${value}`);
  }
  writer.writeUint8(29).writeInt32(value);
}

/**
 * Writes a real number as a sequence of half bytes, see `readRealNumber`.
 */
function writeRealNumber(writer: DataWriter, value: number): void {
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid DICT operand: ${value}`);
  }
  // The shortest text that is read back as the same number, e.g. "-2.25" or "1e-7"
  const text = String(value).replace('e+', 'e');
  const nibbles: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === 'e' && text[i + 1] === '-') {
      nibbles.push(NIBBLE_CHARS.indexOf('E-'));
      i++;
    } else {
      nibbles.push(NIBBLE_CHARS.indexOf(text[i].toUpperCase()));
    }
  }
  // Fill up to a full byte, with at least one end marker
  nibbles.push(END_OF_NUMBER);
  if (nibbles.length % 2) nibbles.push(END_OF_NUMBER);
  writer.writeUint8(30);
  for (let i = 0; i < nibbles.length; i += 2) {
    writer.writeUint8((nibbles[i] << 4) | nibbles[i + 1]);
  }
}
