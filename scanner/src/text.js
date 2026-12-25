// Received content that is text is shown on the result, so that a note can be read and copied at once.

/** Characters shown at most; "Copy text" still copies everything. */
export const PREVIEW_CHARACTERS = 600;
/** One character can consist of any number of code points, so those are limited too. */
const PREVIEW_CODE_POINTS = 2400;

/** The first `limit` characters as people count them, or as many as fit into PREVIEW_CODE_POINTS. */
function beginning(text, limit) {
  let start = text.slice(0, PREVIEW_CODE_POINTS * 2);
  if (Array.from(start).length > PREVIEW_CODE_POINTS) start = Array.from(start).slice(0, PREVIEW_CODE_POINTS).join('');
  if (/[\ud800-\udbff]$/.test(start)) start = start.slice(0, -1); // half of a character
  if (typeof Intl !== 'object' || typeof Intl.Segmenter !== 'function') return Array.from(start).slice(0, limit).join('');
  let end = 0;
  let before = 0;
  let characters = 0;
  for (const { index, segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(start)) {
    if (characters++ === limit) break;
    before = end;
    end = index + segment.length;
  }
  if (end === start.length && end < text.length && before) end = before; // the rest of that character may be missing
  return start.slice(0, end);
}

/**
 * @param {Uint8Array} content
 * @returns {{preview: string, partial: boolean} | null}  null when the content is empty or not UTF-8 text
 */
export function textOf(content) {
  if (!content.length || content.includes(0)) return null;
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(content);
  } catch {
    return null;
  }
  const preview = beginning(text, PREVIEW_CHARACTERS);
  return { preview, partial: preview.length < text.length };
}
