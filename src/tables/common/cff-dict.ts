import { DataReader } from '../../data-reader.ts';

/**
 * The DICT operators used by this library. Two-byte operators, which
 * start with the escape byte 12, are represented as `0x0c00 | byte2`.
 */
export const CffOperators = {
  charset: 15,
  encoding: 16,
  charStrings: 17,
  private: 18,
  subrs: 19,
  charstringType: 0x0c06,
  ros: 0x0c1e,
  fdArray: 0x0c24,
  fdSelect: 0x0c25,
} as const;

/**
 * The entries of a DICT, mapping operators to their operands. The
 * entries keep the order in which they appear in the font.
 */
export type CffDict = ReadonlyMap<number, readonly number[]>;

const ESCAPE = 12;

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

const NIBBLE_CHARS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.', 'E', 'E-', undefined, '-'];
const END_OF_NUMBER = 0xf;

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
