// The slip on which the page hands over the file that it has read.

import { formatBytes, formatSeconds } from '../../../scanner/src/describe.js';
import { copyText, saveFile, waysToSave } from '../../../scanner/src/save.js';

/** Another file is scanned after a tap. When this one has not been saved, only after a second one, and not before so many ms. */
const SECOND_TAP_MS = 600;
/** What a browser says of a file that it does not know. It would tell a person nothing. */
const UNKNOWN_TYPE = 'application/octet-stream';

const $ = (id) => document.getElementById(id);

const element = (name, text) => Object.assign(document.createElement(name), { textContent: text });

export class Slip {
  #file = null;
  #mayForget = false; // the file has been saved, or the person does not want it
  #imageUrl = '';
  #els = {
    title: $('result-title'), name: $('r-name'), facts: $('r-facts'), image: $('r-image'), text: $('r-text'), partial: $('r-partial'),
    note: $('r-note'), hash: $('r-hash'), save: $('save'), download: $('download'), copy: $('copy'), again: $('again'),
  };

  /** @param {{onAgain: () => void}} p  the person wants to scan another picture */
  constructor({ onAgain }) {
    this.#els.copy.addEventListener('click', () => this.#copy());
    this.#els.image.addEventListener('error', () => (this.#els.image.hidden = true)); // it says that it is an image, and is none
    this.#els.again.addEventListener('click', () => this.#again(onAgain));
  }

  /** @param {{name: string, type: string, bytes: ArrayBuffer, sha256: string, text: {preview: string, partial: boolean} | null, photos: number, seconds: number}} file */
  show(file) {
    const { name, facts, image, text, partial, save, download, copy, note, hash } = this.#els;
    this.#file = file;
    name.textContent = file.name;
    facts.textContent = [
      formatBytes(file.bytes.byteLength),
      file.type !== UNKNOWN_TYPE && file.type.split(';')[0],
      `${file.photos} ${file.photos === 1 ? 'photo' : 'photos'}`,
      file.seconds && formatSeconds(file.seconds),
    ].filter(Boolean).map((fact) => fact.replaceAll(' ', '\u00a0')).join(' · ');

    if (this.#imageUrl) URL.revokeObjectURL(this.#imageUrl);
    this.#imageUrl = /^image\/(png|jpeg|gif|webp)$/.test(file.type) ? URL.createObjectURL(new Blob([file.bytes], { type: file.type })) : '';
    image.hidden = !this.#imageUrl;
    if (this.#imageUrl) image.src = this.#imageUrl;
    else image.removeAttribute('src');

    text.hidden = !file.text;
    text.textContent = file.text ? file.text.preview : '';
    partial.hidden = !(file.text && file.text.partial);
    copy.hidden = !file.text;
    copy.textContent = 'Copy text';
    const [way, other] = waysToSave(file);
    save.onclick = () => this.#save(way);
    download.hidden = !other;
    download.onclick = () => this.#save(other);
    note.textContent = `${way === 'share' ? 'Tap Save file, then choose Save to Files. ' : ''}This page forgets the file when you close it.`;
    this.#setMayForget(false);

    // in groups, the first one marked: that is what people compare
    hash.replaceChildren(...file.sha256.match(/.{8}/g).flatMap((group, i) => (i ? [' ', group] : [element('b', group)])));
  }

  /** So that VoiceOver reads it, and nobody has to look for it. */
  focus() {
    this.#els.title.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  async #save(way) {
    // The call comes first: the browser only allows it directly after a tap.
    const { isSaved, note } = await saveFile(this.#file, way);
    if (isSaved) this.#setMayForget(true);
    if (note) this.#els.note.textContent = note;
  }

  async #copy() {
    const isCopied = await copyText(new TextDecoder().decode(this.#file.bytes));
    this.#els.copy.textContent = isCopied ? 'Copied' : 'Copy text';
    if (isCopied) this.#setMayForget(true);
    else this.#els.note.textContent = 'The text could not be copied. Select it above instead.';
  }

  #setMayForget(may) {
    this.#mayForget = may;
    this.#els.again.textContent = 'Scan another picture';
  }

  #again(onAgain) {
    const { again } = this.#els;
    if (this.#mayForget) {
      this.#file = null;
      onAgain();
      return;
    }
    this.#setMayForget(true);
    again.textContent = 'Not saved yet. Tap again to forget it';
    again.disabled = true; // for the second tap of a double tap
    setTimeout(() => (again.disabled = false), SECOND_TAP_MS);
  }
}
