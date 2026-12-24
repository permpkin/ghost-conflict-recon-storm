/** Reads the building blocks of Red Storm's binary files, and throws rather than read past the end. */
export class Reader {
  at = 0;
  readonly bytes: Uint8Array;
  private readonly view: DataView;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  skip(size: number): number {
    if (size < 0 || this.at + size > this.bytes.length) throw new Error("The file ends too early");
    this.at += size;
    return this.at - size;
  }

  int(): number {
    return this.view.getUint32(this.skip(4), true);
  }

  float(): number {
    const v = this.view.getFloat32(this.skip(4), true);
    if (!Number.isFinite(v)) throw new Error("The file holds a broken number");
    return v;
  }

  floats(count: number): number[] {
    this.check(count, 4);
    return Array.from({ length: count }, () => this.float());
  }

  /** Numbers that only matter for looks. Broken ones become 0. */
  looseFloats(count: number): number[] {
    this.check(count, 4);
    return Array.from({ length: count }, () => this.view.getFloat32(this.skip(4), true)).map((v) => (Number.isFinite(v) ? v : 0));
  }

  shorts(count: number): number[] {
    this.check(count, 2);
    return Array.from({ length: count }, () => this.view.getUint16(this.skip(2), true));
  }

  /** A count of things that take up at least `size` bytes each. */
  count(size: number): number {
    const n = this.int();
    this.check(n, size);
    return n;
  }

  text(): string {
    const length = this.int();
    if (length > 256) throw new Error("A name is too long");
    const from = this.skip(length);
    return new TextDecoder("latin1").decode(this.bytes.subarray(from, from + length)).replace(/\0.*$/s, "");
  }

  /** Start of a section. `end` is where the next one begins. */
  section(): { id: number; version: number; name: string; end: number } {
    const size = this.int();
    const id = this.int();
    if (this.text() !== "Version") throw new Error("Expected a section");
    const version = this.int();
    const name = this.text();
    this.check(size, 1);
    return { id, version, name, end: this.at + size };
  }

  private check(count: number, size: number): void {
    if (count * size > this.bytes.length - this.at) throw new Error("The file ends too early");
  }
}
