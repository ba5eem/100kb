// Lux sender: shows a file as one still picture of 380 x 380 pixels, for the camera of an iPhone.

import './old-browsers.js';
import { screenKeeper } from '../../../sender/src/awake.js';
import { utf8 } from '../../../sender/src/core/bytes.js';
import { MAX_CONTENT_LENGTH } from '../../../sender/src/core/envelope.js';
import { CLASSES, SIDE, drawPicture } from '../../js/lux.js';
import { MAX_PAYLOAD, packPayload, toHex } from '../../js/payload.js';
import { deflateRaw } from './deflate.js';
import { demand, drawingNote, grouped, inBytes, pictureName, shownName, tooLarge } from './describe.js';
import { fit, inset, isZoomed } from './placement.js';
import { encodePng } from './png.js';
import { savePicture } from './save.js';
import { EASY_FILE_NAME, EASY_FILE_SIZE, TEST_FILE_NAME, testBytes } from './test-file.js';

const PLAIN = 'application/octet-stream';
/** What takes longer than this gets a word of explanation. */
const SHORT_WAIT_MS = 300;
/** The second click of a double-click must not undo what the first one did. */
const DOUBLE_CLICK_MS = 500;

const $ = (id) => document.getElementById(id);
const els = {
  field: $('field'), masthead: $('masthead'), pick: $('pick'), stage: $('stage'), name: $('name'), size: $('size'), demand: $('demand'),
  note: $('note'), only: $('only'), more: $('more'), back: $('back'), file: $('file'), textToggle: $('text-toggle'), textBox: $('text-box'),
  text: $('text'), textShow: $('text-show'), testFile: $('test-file'), easyFile: $('easy-file'), busy: $('busy'), error: $('error'), scanTitle: $('scan-title'),
  onMac: $('on-mac'), onSamsung: $('on-samsung'), onTelevision: $('on-television'), hash: $('hash'), save: $('save'), saveNote: $('save-note'), figures: $('figures'), ruler: $('ruler'),
};

/** What the picture on the screen holds; null until there is one. */
let shown = null;
/** The <img>. Each picture gets a new one, so that the old one stays until the new one is complete. */
let image = null;
/** How the picture is drawn at the moment, see fit(). */
let drawn = null;
/** Counts what has been chosen. Only the latest choice gets onto the screen, however long an older one takes. */
let latest = 0;
/** Whether the picture has the window to itself. */
let isAlone = false;

/**
 * Many Macs draw everything larger than the panel is, and shrink the finished image, a MacBook Air even as it comes out of the box. That
 * blurs the picture, and no page gets to know it: one can only say what to do. An iPad calls itself a Mac, too, but can be touched.
 */
const isMac = /^Mac/.test(navigator.platform) && !(navigator.maxTouchPoints > 0);

/** Whether this is a computer rather than a phone or a tablet. */
const hasMouse = window.matchMedia('(pointer: fine)').matches;

/** Leaves the text alone when it is the same, or a screen reader would say it again. */
function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

// ---------- where the picture stands ----------

function pixelRatio() {
  return window.devicePixelRatio || 1;
}

/** Puts the picture onto whole pixels of the screen. Costs little when it is there already, so it is called whenever it may not be. */
function place() {
  const ratio = pixelRatio();
  const stage = els.stage.getBoundingClientRect();
  const height = (isAlone ? els.stage : els.ruler).getBoundingClientRect().height;
  drawn = fit(ratio, Math.min(stage.width, height));
  const size = `${drawn.size}px`;
  if (els.field.style.getPropertyValue('--picture') !== size) els.field.style.setProperty('--picture', size);
  if (image) {
    const box = els.stage.getBoundingClientRect(); // measured again: it is at least as high as the picture
    const left = inset(box.left, box.width, drawn.size, ratio);
    const top = inset(box.top, box.height, drawn.size, ratio);
    image.style.left = `${left}px`;
    image.style.top = `${top}px`;
  }
  const { innerWidth: inner, outerWidth, screen, visualViewport } = window;
  setText(els.note, drawingNote(drawn, {
    isZoomed: isZoomed({ ratio, inner, outer: hasMouse ? outerWidth : 0, isMac }), // on phones and tablets, it may be anything
    isLow: height < stage.width,
    isWholeScreen: inner > 0.8 * screen.width, // the frame of another page may take a little of it
    pinch: visualViewport ? visualViewport.scale : 1,
  }));
  els.note.hidden = !els.note.textContent;
  // beside the panel, it stays in view, unless it is so high that one has to scroll to its lower end
  els.field.classList.toggle('fits', els.field.offsetHeight <= window.innerHeight);
  renderFigures();
}

function watchPlace() {
  let timer = 0;
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(place, 150);
  };
  const nowAndLater = () => {
    place();
    later(); // turning and zooming take a moment, and what is measured on the way need not be the end
  };
  window.addEventListener('resize', nowAndLater);
  window.addEventListener('orientationchange', nowAndLater);
  window.addEventListener('scroll', later, { passive: true }); // it may stop between two pixels of the screen
  if (window.visualViewport) window.visualViewport.addEventListener('resize', nowAndLater);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(nowAndLater);
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(() => requestAnimationFrame(place));
    for (const element of [els.stage, els.masthead, els.ruler]) observer.observe(element);
  }
  // Not every browser announces that the window has moved to a screen with other pixels, and a blurred picture does not tell why it
  // cannot be read.
  setInterval(place, 1000);
}

// ---------- what the picture holds ----------

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const element = new Image();
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error('the picture cannot be loaded'));
    element.src = url;
  });
}

/** The PNG file as an <img> that is ready to be shown. */
function imageOf(png) {
  let text = '';
  for (let i = 0; i < png.length; i += 8192) text += String.fromCharCode.apply(null, png.subarray(i, i + 8192));
  // With an address that contains the file, apps that show web pages can also save the picture when it is touched and held.
  // Where such an address is forbidden, the other kind does.
  return loadImage(`data:image/png;base64,${btoa(text)}`)
    .catch(() => loadImage(URL.createObjectURL(new Blob([png], { type: 'image/png' }))));
}

/**
 * Puts something into the picture, unless it does not fit, or something else has been chosen by the time it is ready.
 * @param {{name: string, mime: string, bytes: Uint8Array}} item
 * @param {string} what  how to call it within a sentence
 * @param {number} choice  the value of `latest` when it was chosen
 */
async function show({ name, mime, bytes }, what, choice) {
  const deflated = await deflateRaw(bytes, MAX_PAYLOAD);
  if (choice !== latest) return;
  // the check sum of a very large file takes long, so what cannot fit is turned away before
  const canFit = (deflated || bytes).length <= MAX_PAYLOAD;
  const packed = canFit ? packPayload({ content: bytes, name, mime, deflated }) : { fits: false };
  if (!packed.fits) {
    refuse(tooLarge(what, bytes.length, deflated && deflated.length));
    return;
  }
  const png = encodePng(drawPicture(packed.classIndex, packed.payload), SIDE, SIDE);
  const next = await imageOf(png);
  if (choice !== latest) return;
  next.id = 'picture';
  next.alt = `The picture that holds ${shownName(name) || 'the file'}`;
  next.draggable = false; // dragged, it would look like a file to be dropped
  if (image) els.stage.replaceChild(next, image);
  else els.stage.appendChild(next);
  image = next;
  shown = {
    name, png, size: bytes.length, compressed: packed.compressed ? deflated.length : null, needed: packed.needed,
    classIndex: packed.classIndex, hash: toHex(packed.sha256),
  };
  render();
  place();
}

function render() {
  const { grade, needs } = demand(shown.classIndex);
  setText(els.name, shownName(shown.name) || '(no name)');
  setText(els.size, inBytes(shown.size));
  els.demand.textContent = '';
  els.demand.appendChild(document.createElement('b')).textContent = `${grade}.`;
  els.demand.appendChild(document.createTextNode(` ${needs}`));
  els.hash.textContent = '';
  els.hash.appendChild(document.createElement('b')).textContent = shown.hash.slice(0, 8); // the part that people compare
  els.hash.appendChild(document.createTextNode(shown.hash.slice(8)));
  setText(els.saveNote, '');
}

/** The folded details: what helps to find out from afar why a scan does not work. */
function renderFigures() {
  if (!shown) return;
  const { bits, bytes, index } = CLASSES[shown.classIndex];
  const ratio = pixelRatio();
  const rounded = (number) => String(Math.round(number * 1000) / 1000);
  const figures = [
    ['Room used', `${grouped(shown.needed)} of ${grouped(bytes)} bytes, with name and check sum`],
    ['Compression', shown.compressed === null ? 'none' : `${grouped(shown.size)} to ${grouped(shown.compressed)} bytes`],
    ['Class', `${index}, of 0 (fullest) to ${CLASSES.length - 1}`],
    ['Levels', `${1 << bits} for each colour, ${bits * 3} bits per module`],
    ['Width here', `${rounded(drawn.size)} px, ${drawn.pixels} × ${drawn.pixels} screen pixels per module`],
    ['Screen', `${window.screen.width} × ${window.screen.height} px, pixel ratio ${rounded(ratio)}`],
    ['Window', `${window.innerWidth} × ${window.innerHeight} px`],
    ['Page', '__BUILD__'],
  ];
  while (els.figures.children.length < 2 * figures.length) {
    els.figures.appendChild(document.createElement(els.figures.children.length % 2 ? 'dd' : 'dt'));
  }
  figures.forEach(([term, value], i) => {
    setText(els.figures.children[2 * i], term);
    setText(els.figures.children[2 * i + 1], value);
  });
}

/** Says why something is not in the picture, and what is there instead. */
function refuse(why) {
  setText(els.error, shown ? `${why} The picture still shows ${shownName(shown.name) || 'what it did before'}.` : why);
  els.error.scrollIntoView({ block: 'nearest' });
}

/** Refuses something before any work has begun. An older choice that is still on its way is dropped: it would make the message wrong. */
function refuseAtOnce(why) {
  latest++;
  setText(els.busy, '');
  refuse(why);
}

// ---------- choosing ----------

function readFile(file) {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });
}

/** Lets `work` put a new choice into the picture. Says so when that takes long, and shows the picture when it is done. */
async function choose(what, work) {
  const choice = ++latest;
  setText(els.error, '');
  setText(els.busy, '');
  const waiting = setTimeout(() => {
    if (choice === latest) setText(els.busy, `Working on ${what}`);
  }, SHORT_WAIT_MS);
  const before = shown;
  try {
    await work(choice);
  } catch (error) {
    if (choice === latest) refuse(`The picture of ${what} could not be made. Try again, or use another browser.`);
  }
  clearTimeout(waiting);
  if (choice !== latest) return;
  setText(els.busy, '');
  if (shown === before) return; // the reason stands beside the controls
  els.text.blur(); // puts the keyboard of a phone away
  const { top, bottom } = image.getBoundingClientRect();
  if (top < 0 || bottom > window.innerHeight) image.scrollIntoView({ block: 'center' });
}

function chooseFile(file) {
  if (!file) return;
  const what = shownName(file.name) || 'this file';
  choose(what, async (choice) => {
    if (file.size > MAX_CONTENT_LENGTH) {
      refuse(tooLarge(what, file.size));
      return;
    }
    let bytes;
    try {
      bytes = new Uint8Array(await readFile(file));
    } catch (error) {
      if (choice === latest) refuse(`Cannot read ${what}. Choose it again. If it is a folder, make a ZIP file of it first.`);
      return;
    }
    if (choice === latest) await show({ name: file.name, mime: file.type || PLAIN, bytes }, what, choice);
  });
}

function chooseText() {
  const text = els.text.value;
  if (!text) {
    refuseAtOnce('Type or paste some text first.');
    els.text.focus();
    return;
  }
  choose('this text', (choice) => show({ name: 'message.txt', mime: 'text/plain;charset=utf-8', bytes: utf8(text) }, 'this text', choice));
}

function chooseTestFile() {
  return choose('the test file', (choice) => show({ name: TEST_FILE_NAME, mime: PLAIN, bytes: testBytes() }, 'the test file', choice));
}

function chooseEasyFile() {
  choose('the test file', (choice) => show({ name: EASY_FILE_NAME, mime: PLAIN, bytes: testBytes(EASY_FILE_SIZE) }, 'the test file', choice));
}

/** Whether a folder is among what is dropped. Browsers hand it over like a file, and not all of them fail to read it. */
function hasFolder(transfer) {
  return Array.from(transfer.items || []).some((item) => {
    const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
    return !!entry && entry.isDirectory;
  });
}

/** Files may be dropped anywhere. Text goes into the text box as usual; anything else would open in place of this page. */
function watchDrops() {
  const hasFiles = (event) => !!event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files');
  const isTextForTheBox = (event) => !hasFiles(event) && event.target === els.text;
  let timer = 0;
  const showFrame = (isOver) => {
    clearTimeout(timer);
    document.documentElement.classList.toggle('dragging', isOver);
    // while a file is over the page, this is called several times a second; not every browser says when it has gone
    if (isOver) timer = setTimeout(() => showFrame(false), 600);
  };
  const allow = (event) => {
    if (isTextForTheBox(event)) return;
    event.preventDefault();
    if (hasFiles(event)) showFrame(true);
  };
  window.addEventListener('dragenter', allow);
  window.addEventListener('dragover', allow);
  window.addEventListener('drop', (event) => {
    if (isTextForTheBox(event)) return;
    event.preventDefault();
    showFrame(false);
    if (!hasFiles(event)) return;
    const { files } = event.dataTransfer;
    setAlone(false); // a message would not be seen
    if (!files.length) refuseAtOnce('That was not a file. Save it as one first, then choose it.'); // such as a picture of another page
    else if (files.length > 1) refuseAtOnce('One picture holds one file. Put several into one ZIP file first.');
    else if (hasFolder(event.dataTransfer)) refuseAtOnce('A folder does not fit into a picture. Make a ZIP file of it first.');
    else chooseFile(files[0]);
  });
}

// ---------- picture only ----------

let aloneSince = 0;
let scrolledTo = 0;

function setAlone(alone) {
  if (alone === isAlone) return;
  isAlone = alone;
  if (alone) {
    aloneSince = Date.now();
    scrolledTo = window.pageYOffset;
  }
  document.documentElement.classList.toggle('alone', alone);
  els.back.hidden = !alone;
  if (!alone) window.scrollTo(0, scrolledTo);
  (alone ? els.back : els.only).focus({ preventScroll: true });
  place();
}

function watchAlone() {
  const bringBack = () => {
    if (Date.now() - aloneSince > DOUBLE_CLICK_MS) setAlone(false);
  };
  els.only.addEventListener('click', () => setAlone(true));
  els.back.addEventListener('click', bringBack);
  els.stage.addEventListener('click', bringBack);
  document.addEventListener('keydown', (event) => {
    // held down, the key would press the button again and again, and the page would come and go
    if (event.repeat && event.key === 'Enter' && event.target.tagName === 'BUTTON') event.preventDefault();
    if (!isAlone || (event.key !== 'Escape' && event.key !== 'Esc')) return;
    event.preventDefault();
    setAlone(false);
  });
}

// ---------- start ----------

function start() {
  els.file.addEventListener('change', () => {
    chooseFile(els.file.files[0]);
    els.file.value = ''; // so that the same file can be chosen again
  });
  els.pick.addEventListener('click', () => els.file.click());
  els.textToggle.addEventListener('click', () => {
    els.textBox.hidden = !els.textBox.hidden;
    els.textToggle.setAttribute('aria-expanded', String(!els.textBox.hidden));
    if (!els.textBox.hidden) els.text.focus();
  });
  els.textShow.addEventListener('click', chooseText);
  els.testFile.addEventListener('click', chooseTestFile);
  els.easyFile.addEventListener('click', chooseEasyFile);
  els.more.addEventListener('click', (event) => {
    event.preventDefault(); // some frames do not let their pages follow such a link
    els.scanTitle.scrollIntoView();
    els.scanTitle.focus({ preventScroll: true });
  });
  els.save.addEventListener('click', async () => {
    if (!shown) return;
    const { png, name } = shown;
    setText(els.saveNote, '');
    setText(els.saveNote, await savePicture(png, pictureName(name)));
  });
  watchDrops();
  watchAlone();
  watchPlace();
  setText(els.demand, '\u00a0'); // this browser is not too old
  els.onMac.hidden = !isMac;
  els.onSamsung.hidden = !/Android/.test(navigator.userAgent);
  els.onTelevision.hidden = !hasMouse;
  place();
  screenKeeper(() => true)(); // whoever scans the picture does not touch this screen meanwhile
  return chooseTestFile();
}

const ready = start();

/** For automated tests. */
window.luxSender = {
  ready,
  load(bytes, name = 'file.bin', mime = PLAIN) {
    return choose(name, (choice) => show({ name, mime, bytes: new Uint8Array(bytes) }, name, choice));
  },
  info() {
    const { left, top } = image ? image.getBoundingClientRect() : {};
    const { name, size, compressed, needed, classIndex, hash } = shown || {};
    return {
      name, size, compressed, needed, classIndex, hash, isAlone,
      ratio: pixelRatio(), pixels: drawn.pixels, width: drawn.size, left, top, // CSS pixels, from the corner of the window
      note: els.note.textContent, error: els.error.textContent, busy: els.busy.textContent,
    };
  },
};
