/** The touch surface: the same query the rail's CSS uses to pin itself for a thumb. jsdom has no
 *  matchMedia, so tests read as a screen with a keyboard. */
export const touchScreen = (): boolean =>
  typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse), (max-width: 700px)').matches;
