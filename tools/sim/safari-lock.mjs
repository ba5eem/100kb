/**
 * Safari gives the screen lock only just after a tap, and from then on at any time; Chromium gives it always. Makes
 * Chromium do the same, and counts the locks that are held in `window.locks`. For page.addInitScript().
 */
export function withSafariLock() {
  window.locks = 0;
  let isAllowed = false;
  let tappedAt = -Infinity;
  document.addEventListener('click', () => (tappedAt = performance.now()), true);
  WakeLock.prototype.request = async () => {
    isAllowed ||= performance.now() - tappedAt < 1000; // it is 5 s in Safari
    if (!isAllowed) throw new DOMException('there was no tap', 'NotAllowedError');
    window.locks++;
    return {
      released: false,
      async release() {
        if (!this.released) window.locks--;
        this.released = true;
      },
    };
  };
}
