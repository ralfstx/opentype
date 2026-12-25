import { DataReader, subDataView } from '../../data-reader.ts';

/**
 * An INDEX is the list structure used throughout the CFF format. It
 * holds a sequence of variable-sized objects, e.g. the charstrings of all
 * glyphs.
 */
export class CffIndex {
  private readonly data: DataView;
  // Start of each object in `data`, plus the end of the last object
  private readonly offsets: readonly number[];

  /** The total size of the INDEX in bytes, including its header. */
  readonly byteLength: number;

  /**
   * Reads an INDEX that starts at the given offset. The data may extend
   * beyond the end of the INDEX.
   */
  static read(data: DataView, offset = 0): CffIndex {
    const reader = new DataReader(subDataView(data, offset));
    const count = reader.readUint16();
    if (count === 0) {
      // An empty INDEX consists of the count field only
      return new CffIndex(reader.data, [0], 2);
    }
    const offSize = reader.readUint8();
    const readOffset = getOffsetReader(reader, offSize);
    // Offsets are relative to the byte preceding the object data
    const offsetBase = 3 + (count + 1) * offSize - 1;
    const offsets = Array.from({ length: count + 1 }, () => offsetBase + readOffset());
    validateOffsets(offsets, offsetBase + 1, reader.data.byteLength);
    return new CffIndex(reader.data, offsets, offsets[count]);
  }

  private constructor(data: DataView, offsets: readonly number[], byteLength: number) {
    this.data = data;
    this.offsets = offsets;
    this.byteLength = byteLength;
  }

  /** The number of objects in this INDEX. */
  get count(): number {
    return this.offsets.length - 1;
  }

  /** Returns the data of the object at the given position. */
  get(index: number): DataView {
    if (!Number.isInteger(index) || index < 0 || index >= this.count) {
      throw new RangeError(`INDEX position out of range: ${index}`);
    }
    const start = this.offsets[index];
    return subDataView(this.data, start, this.offsets[index + 1] - start);
  }
}

function getOffsetReader(reader: DataReader, offSize: number): () => number {
  if (offSize === 1) return () => reader.readUint8();
  if (offSize === 2) return () => reader.readUint16();
  if (offSize === 3) return () => reader.readUint24();
  if (offSize === 4) return () => reader.readUint32();
  throw new Error(`Invalid INDEX offset size: ${offSize}`);
}

function validateOffsets(offsets: readonly number[], dataStart: number, dataLength: number): void {
  if (offsets[0] !== dataStart) {
    throw new Error('Invalid INDEX: first offset must be 1');
  }
  for (let i = 1; i < offsets.length; i++) {
    if (offsets[i] < offsets[i - 1]) {
      throw new Error('Invalid INDEX: offsets must not decrease');
    }
  }
  if (offsets[offsets.length - 1] > dataLength) {
    throw new Error('Invalid INDEX: offset exceeds the available data');
  }
}
