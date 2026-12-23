// How a received file gets out of the page: the share sheet, whose "Save to Files" takes any file, or a download.
// In a page hosted on claude.ai, whose frame allows neither, the save function that claude.ai offers its pages.

import { zipOf } from './zip.js';

/** What claude.ai saves by extension. Every other file goes into a zip, which keeps its name. */
const SAVED_BY_CLAUDE = new Set(
  ('gif png jpg jpeg webp mp4 webm txt json md docx pptx epub csv ttf html svg pdf xlsx zip fig ics mp3 m4a tif tiff otf woff2 ' +
    'psd ai sketch step stp stl 3mf').split(' '),
);

/** True in a page that claude.ai shows in its frame. */
export const inClaude = !!(window.claude && typeof window.claude.use === 'function');

let claudeDownloads = null;
if (inClaude) {
  window.claude
    .use('downloads')
    .then((downloads) => (claudeDownloads = downloads))
    .catch(() => {});
}

/** Opened from the Home Screen. A download there covers the page with a file view that has no way back. */
const isHomeScreenApp = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

// Always as plain bytes: with a real type, Safari may add or change the extension.
const PLAIN = 'application/octet-stream';

function shareable({ bytes, name }) {
  return { files: [new File([bytes], name, { type: PLAIN })] };
}

function canShare(file) {
  if (inClaude || typeof navigator.canShare !== 'function' || typeof File !== 'function') return false;
  try {
    return navigator.canShare(shareable(file));
  } catch {
    return false;
  }
}

/** The ways out for this file, best first: 'claude', 'share' and 'download'. */
export function waysToSave(file) {
  if (inClaude) return ['claude'];
  const ways = canShare(file) ? ['share'] : [];
  if (!isHomeScreenApp || !ways.length) ways.push('download');
  return ways;
}

/** Call from a tap. Resolves with a sentence that says what happened, or '' when there is nothing to say. */
export function saveFile(file, way) {
  if (way === 'claude') return saveInClaude(file);
  if (way === 'share') return share(file);
  return download(file);
}

async function share(file) {
  try {
    await navigator.share(shareable(file));
    return '';
  } catch (error) {
    if (error && error.name === 'AbortError') return ''; // the sheet was closed
    return 'The share sheet did not open. Tap again, or use Download.';
  }
}

async function download(file) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([file.bytes], { type: PLAIN })); // kept until the page closes: Safari reads it late
  link.download = file.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  return 'Look for it in Downloads, in the Files app.';
}

async function saveInClaude(file) {
  if (!claudeDownloads) return 'Claude is not ready to save files yet. Try again in a moment.';
  const extension = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase();
  const plain = file.name.includes('.') && SAVED_BY_CLAUDE.has(extension);
  const filename = plain ? file.name : `${file.name}.zip`;
  const data = plain ? new Blob([file.bytes], { type: file.type || PLAIN }) : new Blob([zipOf(file.name, new Uint8Array(file.bytes))], { type: 'application/zip' });
  try {
    await claudeDownloads.save({ filename, data });
    return plain ? `Saved as ${filename}.` : `Saved as ${filename}. Tap it in the Files app to unpack it.`;
  } catch (error) {
    const code = error && error.code;
    if (code === 'declined') return 'Not saved.';
    if (code === 'rate_limited') return 'Claude is still busy with the last file. Try again in a moment.';
    if (code === 'too_large') return 'Claude does not save files of this size.';
    return 'Claude cannot save files here. Open this page in Safari and scan again.';
  }
}

/** Call from a tap. Resolves with true when the text is on the clipboard. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const box = Object.assign(document.createElement('textarea'), { value: text, readOnly: true });
    box.style.cssText = 'position:fixed;top:0;opacity:0';
    document.body.appendChild(box);
    box.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    box.remove();
    return copied;
  }
}
