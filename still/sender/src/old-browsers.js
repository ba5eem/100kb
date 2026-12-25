// Fills in what the encoder needs and older browsers lack. It has to be the first import of the page.

if (typeof TextEncoder !== 'function') {
  window.TextEncoder = function TextEncoder() {};
  window.TextEncoder.prototype.encode = (text) => {
    const whole = String(text).replace(/[\ud800-\udfff]/gu, '\ufffd'); // halves of characters have no UTF-8 form
    return Uint8Array.from(unescape(encodeURIComponent(whole)), (byte) => byte.charCodeAt(0));
  };
}
