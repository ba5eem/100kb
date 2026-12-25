// The reader of still pictures: the C core of ../core, compiled to WebAssembly, behind a small class. It runs in a worker of the
// scanner page and in Node. One reader reads one picture at a time: photos of it are added up until its content comes out.

/** What `add…` returns. After POOR and SEEN `info` says why, see below. */
export const NOTHING = 0; // no picture found
export const SEEN = 1; // the corner marks are there, but the rest is too small or too blurred
export const ADDED = 2; // added: try solve()
export const POOR = 3; // the picture is there, but this photo is too poor to help

const BT601 = 1;
const LIMITED = 2;
const PAGE = 65536;

export class StillReader {
  /** @param {BufferSource | Response | Promise<Response>} wasm  the bytes of core/lux.wasm */
  static async create(wasm) {
    const signs = { onTurn: null }; // the core gives a sign of life while it solves: see solve()
    const { instance } = await WebAssembly.instantiate(wasm, { env: { lux_turn: (turn) => signs.onTurn && signs.onTurn(turn) } });
    return new StillReader(instance.exports, signs);
  }

  #signs;
  #count = 0; // how many photos had been added after the last one
  #solvedAt = 0; // how many there were at the last solve(), 0 when this picture has not been tried yet

  constructor(core, signs = { onTurn: null }) {
    this.core = core;
    this.#signs = signs;
    this.start = Math.ceil(core.__heap_base.value / 16) * 16; // free memory begins here
    core.lux_reset();
  }

  /** Forgets everything that has been added. */
  reset() {
    this.core.lux_reset();
    this.#count = this.#solvedAt = 0;
  }

  #counted(state) {
    if (state === ADDED) {
      const { count } = this.info;
      if (count <= this.#count) this.#solvedAt = 0; // the reader has started over, see `count` below
      this.#count = count;
    }
    return state;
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
    return this.#counted(this.core.lux_add(this.#place(data), width, height, stride));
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
    return this.#counted(this.core.lux_add_planes(
      at + y.offset, width, height, y.stride,
      at + cb.offset, inTurns ? at + cb.offset + 1 : at + cr.offset, cb.stride, inTurns ? 2 : 1,
      (bt601 ? BT601 : 0) | (limited ? LIMITED : 0),
    ));
  }

  /**
   * Whether solve() has a chance now. It takes longer than adding a photo, so it pays to add several first when the last try was far
   * from enough: twice the photos are worth 3 dB at best, and 2 dB are one bit per module.
   */
  get isTimeToSolve() {
    const { count, bits, need } = this.info;
    if (!count || count === this.#solvedAt) return false;
    if (!this.#solvedAt) return true;
    const missing = Math.max(0, need - bits);
    return count >= Math.min(this.#solvedAt + 4, Math.ceil(this.#solvedAt * 10 ** (0.2 * missing)));
  }

  /**
   * Tries to get the content out of what has been added. Returns false soon when that is hopeless. A sharp photo takes a few
   * seconds, a blurred one that can just be read several times as long.
   * @param {number} effort 3: more photos will follow, so a try that is not getting there fast is given up. 4: nothing else will
   *        come, so it goes on for as long as it gets anywhere at all. 1 and 2 are 3 with at most 3 and 7 turns
   * @param {((turn: number) => void) | null} onTurn  called while it works, once it knows that there is a chance: first with 0, then
   *        after each of the up to 31 turns that the filter and the error correction take. `info.bits` is up to date then
   */
  solve(effort = 3, onTurn = null) {
    this.#solvedAt = this.info.count;
    this.#signs.onTurn = onTurn;
    try {
      return this.core.lux_solve(effort) === 1;
    } finally {
      this.#signs.onTurn = null;
    }
  }

  /**
   * What the reader has seen.
   * scale: camera pixels per module of the picture; 4 and more are wanted, below 2.5 there is little hope
   * sharpness: for red, green and blue, how much of the fine contrast has arrived, 0 … 1. Low in all three: out of focus or shaken.
   *            Low in blue only: a night mode takes the blue light out of the screen
   * corners: the middles of the four corner marks in the last photo, clockwise from its upper left, in pixels of the photo
   * count: photos added. It goes back to 1 as soon as another picture has come into view, or a photo that shows more than those so far
   *        but cannot be put together with them: the reader starts over by itself
   * bits, need: bits per module that got through at the last solve(), and how many the content takes. bits / need is the progress.
   *        A blurred photo starts up to a fifth below, and gets there while solve() works. A try can also end a little above 1
   *        without the content: the error correction takes some percent more than the least. And well above 1, when much of the
   *        picture is hidden
   * hidden: 0 … 1, the share of the reference modules that the last solve() took for hidden behind something: a finger, a glare
   * match: 0 … 1, how well the last photo fits what is known of every picture. Low when it is blurred, or taken from too far away
   */
  get info() {
    const n = new Float32Array(this.core.memory.buffer, this.core.lux_info(), 32);
    return {
      state: n[0], scale: n[1], match: n[2], bits: n[3], count: n[4], rounds: n[5], classIndex: n[6], turn: n[7],
      corners: [0, 1, 2, 3].map((i) => ({ x: n[10 + 2 * i], y: n[11 + 2 * i] })), need: n[18], failing: n[19],
      sharpness: { red: n[21], green: n[22], blue: n[23] },
      hidden: n[24],
    };
  }

  /** The content of the picture, after solve() has returned true. */
  payload() {
    const length = this.core.lux_class_bytes(this.info.classIndex);
    return new Uint8Array(this.core.memory.buffer, this.core.lux_payload(), length).slice();
  }
}
