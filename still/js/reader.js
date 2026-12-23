// The reader of still pictures: the C core of ../core, compiled to WebAssembly, behind a small class. It runs in a worker of the
// scanner page and in Node. One reader reads one picture at a time: photos of it are added up until its content comes out.

/** What `add…` returns. */
export const NOTHING = 0; // no picture found
export const SEEN = 1; // the corner marks are there, but the rest is too small or too blurred
export const ADDED = 2; // added: try solve()
export const POOR = 3; // the picture is there, but this photo does not fit what was added before, or is too poor to help

const BT601 = 1;
const LIMITED = 2;
const PAGE = 65536;

export class StillReader {
  /** @param {BufferSource | Response | Promise<Response>} wasm  the bytes of core/lux.wasm */
  static async create(wasm) {
    const { instance } = await WebAssembly.instantiate(wasm, {});
    return new StillReader(instance.exports);
  }

  constructor(core) {
    this.core = core;
    this.start = Math.ceil(core.__heap_base.value / 16) * 16; // free memory begins here
    core.lux_reset();
  }

  /** Forgets everything that has been added. */
  reset() {
    this.core.lux_reset();
  }

  /**
   * Room for a photo inside the reader's memory. Fill it, then pass the same view to addRgba or addPlanes: nothing is copied then.
   * The view is only good until the next call of `room` with more bytes.
   */
  room(bytes) {
    const { memory } = this.core;
    const missing = this.start + bytes - memory.buffer.byteLength;
    if (missing > 0) memory.grow(Math.ceil(missing / PAGE));
    return new Uint8Array(memory.buffer, this.start, bytes);
  }

  #place(data) {
    if (data.buffer === this.core.memory.buffer) return data.byteOffset;
    this.room(data.byteLength).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    return this.start;
  }

  /** Adds a photo or screenshot: 8-bit RGBA. */
  addRgba(data, width, height, stride = width * 4) {
    return this.core.lux_add(this.#place(data), width, height, stride);
  }

  /**
   * Adds a camera frame as the camera delivers it. That reads better than the same frame converted to RGB.
   * @param {Uint8Array} data
   * @param {{format: 'NV12' | 'I420', width: number, height: number, layout: {offset: number, stride: number}[],
   *          bt601?: boolean, limited?: boolean}} frame  as VideoFrame.copyTo describes it
   */
  addPlanes(data, { format, width, height, layout, bt601 = false, limited = false }) {
    const at = this.#place(data);
    const [y, cb, cr] = layout;
    const inTurns = format === 'NV12';
    return this.core.lux_add_planes(
      at + y.offset, width, height, y.stride,
      at + cb.offset, inTurns ? at + cb.offset + 1 : at + cr.offset, cb.stride, inTurns ? 2 : 1,
      (bt601 ? BT601 : 0) | (limited ? LIMITED : 0),
    );
  }

  /** Tries to get the content out of what has been added. @param {number} loops 1: quick … 4: thorough */
  solve(loops = 3) {
    return this.core.lux_solve(loops) === 1;
  }

  /** What the reader has seen; the names are explained in ../core/lux.h. */
  get info() {
    const n = new Float32Array(this.core.memory.buffer, this.core.lux_info(), 32);
    return {
      state: n[0], scale: n[1], match: n[2], bits: n[3], count: n[4], rounds: n[5], classIndex: n[6], turn: n[7],
      corners: [0, 1, 2, 3].map((i) => ({ x: n[10 + 2 * i], y: n[11 + 2 * i] })), need: n[18], failing: n[19],
    };
  }

  /** The content of the picture, after solve() has returned true. */
  payload() {
    const length = this.core.lux_class_bytes(this.info.classIndex);
    return new Uint8Array(this.core.memory.buffer, this.core.lux_payload(), length).slice();
  }
}
