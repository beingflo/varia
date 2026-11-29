const KEY = 'varia:entered';

/**
 * True only on the first run in this browser, and records that the run happened. Storage can
 * refuse (blocked cookies, some private modes): then there is no first run and no welcome note,
 * and the app opens ordinary.
 */
export function claimFirstRun(): boolean {
  try {
    if (localStorage.getItem(KEY) === '1') return false;
    localStorage.setItem(KEY, '1');
    return true;
  } catch {
    return false;
  }
}
