// How the picture gets out of the page as a file: a download, or on an iPhone or iPad the share sheet, because its "Save Image" puts
// the picture among the photos, where the scanner can open it.

import { inClaude as isHosted, saveFile as saveByHost } from '../../../scanner/src/save.js';

const TYPE = 'image/png';

const isInFrame = window.self !== window.top;
/** Only Safari's engine on an iPhone or iPad has this property. */
const hasPhotos = 'standalone' in navigator && navigator.maxTouchPoints > 1;

const BY_HAND = 'touch and hold the picture, or right-click it, and save it from there';

function canShare(file) {
  try {
    return typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });
  } catch (error) {
    return false;
  }
}

function download(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob); // kept until the page closes: Safari reads it late
  link.download = name;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // some frames, and some apps that show web pages on a phone, save nothing and do not tell the page
  return `Look for ${name} in your downloads.${isInFrame || hasPhotos ? ` If it is not there, ${BY_HAND}.` : ''}`;
}

/**
 * Call from a tap.
 * @param {Uint8Array} png
 * @returns {Promise<string>} what to tell the person, '' when there is nothing to say
 */
export async function savePicture(png, name) {
  if (isHosted) {
    const { isSaved, note } = await saveByHost({ bytes: png, name, type: TYPE }, 'claude');
    return isSaved ? note : `The picture was not saved. You can also ${BY_HAND}, or take a screenshot.`;
  }
  const blob = new Blob([png], { type: TYPE });
  const file = hasPhotos && typeof File === 'function' ? new File([blob], name, { type: TYPE }) : null;
  if (!file || !canShare(file)) return download(blob, name);
  try {
    await navigator.share({ files: [file] });
    return 'If you chose Save Image, the picture is in Photos now, and the scanner can open it there.';
  } catch (error) {
    // it was closed again, or it is still open from the last tap
    if (error && (error.name === 'AbortError' || error.name === 'InvalidStateError')) return '';
    return download(blob, name);
  }
}
