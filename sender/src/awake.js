// Keeps the screen on, for the page that shows the codes and for the one that reads them.

/**
 * Returns a function to call whenever `isWanted()` may have changed.
 *
 * Safari grants a lock only in the first seconds after a tap, but once it has, it does so at any time. The sender page
 * plays before anybody has tapped, and choosing a recording takes longer than that. So every tap asks for a lock, also
 * when there is nothing to keep on yet.
 */
export function screenKeeper(isWanted) {
  if (!navigator.wakeLock) return () => {};
  const request = () => navigator.wakeLock.request('screen');
  let held = Promise.resolve(null);
  const update = () => {
    held = held
      .then(async (lock) => {
        const isNeeded = isWanted() && document.visibilityState === 'visible';
        if (lock && !lock.released && isNeeded) return lock;
        if (lock) await lock.release();
        return isNeeded ? request() : null;
      })
      .catch(() => null); // the screen may go dark, as it would without this
  };
  document.addEventListener('visibilitychange', update); // a hidden page loses its lock
  document.addEventListener('click', () => {
    request().then((lock) => lock.release()).catch(() => {});
    update();
  });
  return update;
}
