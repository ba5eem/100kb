// The page's end of the line to the reader, which works in a thread of its own: see worker.js for what is said on it.

/** The reader is there within a second or two, or never. */
const LATE_MS = 20000;

export class RemoteReader {
  #waiting = new Map();
  #unfinished = new Set(); // the numbers of the photos that it works on, or will work on

  /**
   * @param {object} p
   * @param {string} p.source                      the worker's script
   * @param {ArrayBuffer} p.wasm                   the reader itself. It is handed over
   * @param {(answer: object) => void} p.onAnswer  gets every answer, before those who wait for one of them
   * @param {(reason: string) => void} p.onGone    the reader did not start, or it has broken down
   */
  constructor({ source, wasm, onAnswer, onGone }) {
    /** Resolves with true when the reader is there, and with false when it did not start. */
    this.loaded = new Promise((resolve) => {
      const gone = (reason) => {
        clearTimeout(late);
        resolve(false);
        onGone(reason);
      };
      const late = setTimeout(() => gone('no answer'), LATE_MS);
      try {
        this.worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
      } catch (error) {
        gone(String(error));
        return;
      }
      this.worker.onerror = (event) => gone(event.message || 'it did not start');
      this.worker.onmessage = ({ data }) => {
        if (data.type === 'broken') gone(data.message);
        else if (data.type === 'loaded') {
          clearTimeout(late);
          resolve(true);
        } else {
          if (!data.isSolving) this.#unfinished.delete(data.id); // otherwise there is one more answer to come
          onAnswer(data);
          const key = `${data.type} ${data.id}`;
          const waiting = this.#waiting.get(key);
          this.#waiting.delete(key);
          if (waiting) waiting(data);
        }
      };
      this.worker.postMessage({ type: 'load', wasm }, [wasm]);
    });
  }

  /** Sends a message, and hands over the pixels of the photo in it. */
  send(message) {
    if (message.id) this.#unfinished.add(message.id);
    this.worker.postMessage(message, message.picture ? [message.picture.data] : []);
  }

  /** Whether it is still busy with a photo that is older than the one with this number. */
  isBehind(id) {
    return Array.from(this.#unfinished).some((unfinished) => unfinished < id);
  }

  /** The answer of that type to the photo with that number, once it is there. */
  answer(type, id) {
    return new Promise((resolve) => this.#waiting.set(`${type} ${id}`, resolve));
  }

  /** Ends the reader's work, whatever it is doing. */
  end() {
    if (this.worker) this.worker.terminate();
  }
}
