// wasm32 (wasi p1) C ABI toolkit: type descriptors, C struct layout
// computation with padding/alignment, and linear-memory read/write.

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

/** Linear memory access helpers. Views are re-created per call because the
 *  underlying buffer is detached whenever memory.grow() happens. */
export class MemIO {
  constructor(readonly memory: WebAssembly.Memory) {}

  u8(ptr: number): number {
    return new Uint8Array(this.memory.buffer)[ptr];
  }
  i32(ptr: number): number {
    return new DataView(this.memory.buffer).getInt32(ptr, true);
  }
  u32(ptr: number): number {
    return new DataView(this.memory.buffer).getUint32(ptr, true);
  }
  f32(ptr: number): number {
    return new DataView(this.memory.buffer).getFloat32(ptr, true);
  }
  f64(ptr: number): number {
    return new DataView(this.memory.buffer).getFloat64(ptr, true);
  }
  i64(ptr: number): bigint {
    return new DataView(this.memory.buffer).getBigInt64(ptr, true);
  }
  u64(ptr: number): bigint {
    return new DataView(this.memory.buffer).getBigUint64(ptr, true);
  }

  setI32(ptr: number, v: number): void {
    new DataView(this.memory.buffer).setInt32(ptr, v, true);
  }
  setU32(ptr: number, v: number): void {
    new DataView(this.memory.buffer).setUint32(ptr, v >>> 0, true);
  }
  setF32(ptr: number, v: number): void {
    new DataView(this.memory.buffer).setFloat32(ptr, v, true);
  }
  setF64(ptr: number, v: number): void {
    new DataView(this.memory.buffer).setFloat64(ptr, v, true);
  }
  setI64(ptr: number, v: bigint | number): void {
    new DataView(this.memory.buffer).setBigInt64(ptr, BigInt(v), true);
  }

  bytes(ptr: number, len: number): Uint8Array {
    return new Uint8Array(this.memory.buffer.slice(ptr, ptr + len));
  }
  setBytes(ptr: number, data: ArrayLike<number>): void {
    new Uint8Array(this.memory.buffer, ptr, data.length).set(
      data as ArrayLike<number> & Uint8Array
    );
  }

  cstring(ptr: number, maxLen = 4096): string {
    const mem = new Uint8Array(this.memory.buffer);
    let end = ptr;
    const limit = Math.min(ptr + maxLen, mem.length);
    while (end < limit && mem[end] !== 0) end++;
    return TEXT_DECODER.decode(mem.subarray(ptr, end));
  }
}

function roundUp(v: number, align: number): number {
  return Math.ceil(v / align) * align;
}

export interface TypeDesc<T = unknown> {
  /** Byte stride of one value; already padded up to `align`. */
  readonly size: number;
  readonly align: number;
  read(mem: MemIO, ptr: number): T;
  write(mem: MemIO, ptr: number, value: T): void;
}

export interface FieldInfo {
  name: string;
  type: TypeDesc;
  offset: number;
}

export class StructType<T extends Record<string, unknown>>
  implements TypeDesc<T>
{
  readonly fields: FieldInfo[];
  readonly size: number;
  readonly align: number;

  constructor(spec: Record<string, TypeDesc>) {
    this.fields = [];
    let offset = 0;
    let align = 1;
    for (const [name, type] of Object.entries(spec)) {
      offset = roundUp(offset, type.align);
      this.fields.push({ name, type, offset });
      offset += type.size;
      align = Math.max(align, type.align);
    }
    this.size = roundUp(offset, align);
    this.align = align;
  }

  field(name: string): FieldInfo {
    const f = this.fields.find((f) => f.name === name);
    if (!f) throw new Error(`no such field: ${name}`);
    return f;
  }

  offsetOf(name: string): number {
    return this.field(name).offset;
  }

  read(mem: MemIO, ptr: number): T {
    const out: Record<string, unknown> = {};
    for (const f of this.fields) out[f.name] = f.type.read(mem, ptr + f.offset);
    return out as T;
  }

  write(mem: MemIO, ptr: number, value: Partial<T>): void {
    for (const f of this.fields) {
      const v = (value as Record<string, unknown>)[f.name];
      if (v !== undefined) f.type.write(mem, ptr + f.offset, v);
    }
  }
}

export class UnionType<T extends Record<string, unknown>>
  implements TypeDesc<T>
{
  readonly size: number;
  readonly align: number;
  private members: { name: string; type: TypeDesc }[];

  constructor(spec: Record<string, TypeDesc>) {
    this.members = Object.entries(spec).map(([name, type]) => ({ name, type }));
    this.align = Math.max(1, ...this.members.map((m) => m.type.align));
    this.size = roundUp(Math.max(...this.members.map((m) => m.type.size)), this.align);
  }

  read(mem: MemIO, ptr: number): T {
    const out: Record<string, unknown> = {};
    for (const m of this.members) out[m.name] = m.type.read(mem, ptr);
    return out as T;
  }

  write(mem: MemIO, ptr: number, value: Partial<T>): void {
    for (const m of this.members) {
      const v = (value as Record<string, unknown>)[m.name];
      if (v !== undefined) m.type.write(mem, ptr, v);
    }
  }
}

class PrimitiveType<T extends number | bigint> implements TypeDesc<T> {
  constructor(
    readonly size: number,
    readonly align: number,
    private get: (mem: MemIO, ptr: number) => T,
    private set: (mem: MemIO, ptr: number, v: T) => void
  ) {}
  read(mem: MemIO, ptr: number): T {
    return this.get(mem, ptr);
  }
  write(mem: MemIO, ptr: number, v: T): void {
    this.set(mem, ptr, v);
  }
}

class PointerType implements TypeDesc<number> {
  readonly size = 4;
  readonly align = 4;
  read(mem: MemIO, ptr: number): number {
    return mem.u32(ptr);
  }
  write(mem: MemIO, ptr: number, v: number): void {
    mem.setU32(ptr, v);
  }
}

/** char* : reads/writes NUL-terminated strings. write needs an allocator. */
export class CStringType implements TypeDesc<string> {
  readonly size = 4;
  readonly align = 4;
  constructor(private alloc?: (len: number) => number) {}
  read(mem: MemIO, ptr: number): string {
    return ptr ? mem.cstring(ptr) : "";
  }
  write(mem: MemIO, ptr: number, s: string): void {
    if (!this.alloc) throw new Error("cstring.write requires an allocator");
    const bytes = TEXT_ENCODER.encode(s + "\0");
    mem.setBytes(this.alloc(bytes.length), bytes);
  }
}

class FixedStringType implements TypeDesc<string> {
  constructor(readonly size: number) {}
  readonly align = 1;
  read(mem: MemIO, ptr: number): string {
    return mem.cstring(ptr, this.size);
  }
  write(mem: MemIO, ptr: number, s: string): void {
    const bytes = TEXT_ENCODER.encode(s);
    const mem8 = new Uint8Array(mem.memory.buffer, ptr, this.size);
    mem8.fill(0);
    mem8.set(bytes.subarray(0, this.size - 1));
  }
}

class ArrayType<T> implements TypeDesc<T[]> {
  readonly size: number;
  readonly align: number;
  constructor(readonly elem: TypeDesc<T>, readonly length: number) {
    this.size = elem.size * length;
    this.align = elem.align;
  }
  read(mem: MemIO, ptr: number): T[] {
    return Array.from({ length: this.length }, (_, i) =>
      this.elem.read(mem, ptr + i * this.elem.size)
    );
  }
  write(mem: MemIO, ptr: number, values: T[]): void {
    values.forEach((v, i) => this.elem.write(mem, ptr + i * this.elem.size, v));
  }
}

// Primitives sized/aligned per the wasm32-wasi ABI.
export const u8 = new PrimitiveType<number>(1, 1, (m, p) => m.u8(p), (m, p, v) =>
  new Uint8Array(m.memory.buffer, p, 1)[0] = v & 0xff
);
export const i8 = new PrimitiveType<number>(1, 1, (m, p) => m.u8(p) << 24 >> 24, (m, p, v) =>
  (new Uint8Array(m.memory.buffer, p, 1)[0] = v & 0xff));
export const u16 = new PrimitiveType<number>(2, 2,
  (m, p) => new DataView(m.memory.buffer).getUint16(p, true),
  (m, p, v) => new DataView(m.memory.buffer).setUint16(p, v, true));
export const i16 = new PrimitiveType<number>(2, 2,
  (m, p) => new DataView(m.memory.buffer).getInt16(p, true),
  (m, p, v) => new DataView(m.memory.buffer).setInt16(p, v, true));
export const i32 = new PrimitiveType<number>(4, 4, (m, p) => m.i32(p), (m, p, v) => m.setI32(p, v));
export const u32 = new PrimitiveType<number>(4, 4, (m, p) => m.u32(p), (m, p, v) => m.setU32(p, v));
export const f32t = new PrimitiveType<number>(4, 4, (m, p) => m.f32(p), (m, p, v) => m.setF32(p, v));
export const f64t = new PrimitiveType<number>(8, 8, (m, p) => m.f64(p), (m, p, v) => m.setF64(p, v));
// long long / uint64_t are 8-byte aligned under wasm32-wasi clang
export const i64 = new PrimitiveType<bigint>(8, 8, (m, p) => m.i64(p), (m, p, v) => m.setI64(p, v));
export const u64 = new PrimitiveType<bigint>(8, 8, (m, p) => m.u64(p), (m, p, v) => m.setI64(p, BigInt.asUintN(64, BigInt(v))));

/** A raw pointer value. */
export const ptr = new PointerType();

/** char* backed by a host allocator for writes. */
export const cstring = (alloc?: (len: number) => number) => new CStringType(alloc);

/** Fixed-capacity inline char array (char[N]). */
export const fixedString = (n: number) => new FixedStringType(n);

export function array<T>(elem: TypeDesc<T>, length: number): ArrayType<T> {
  return new ArrayType(elem, length);
}

export function struct<S extends Record<string, TypeDesc<unknown>>>(
  spec: S
): StructType<{ [K in keyof S]: S[K] extends TypeDesc<infer V> ? V : never }> {
  return new StructType(spec as never);
}

export function union<S extends Record<string, TypeDesc<unknown>>>(
  spec: S
): UnionType<{ [K in keyof S]: S[K] extends TypeDesc<infer V> ? V : never }> {
  return new UnionType(spec as never);
}
