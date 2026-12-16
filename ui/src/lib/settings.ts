import { createSignal } from 'solid-js';

/** Unset takes the setting's own default. Storage can refuse (blocked cookies, private mode): then
 *  the default stands for this session and the choice just does not survive a reload. */
const read = (key: string, fallback: boolean): boolean => {
  try {
    const stored = localStorage.getItem(key);
    return stored === null ? fallback : stored !== '0';
  } catch {
    return fallback;
  }
};

/** One remembered on/off choice: a signal plus a setter that persists it per device. */
function boolSetting(key: string, fallback = true): [get: () => boolean, set: (on: boolean) => void] {
  const [value, set] = createSignal(read(key, fallback));
  return [
    value,
    (on) => {
      set(on);
      try {
        localStorage.setItem(key, on ? '1' : '0');
      } catch {
        // the preference is memory-only this session
      }
    },
  ];
}

/** The desktop button rail. Touch ignores it: its CSS always shows the rail. */
export const [railVisible, setRailVisible] = boolSetting('varia:rail');
/** The note's creation stamp in the viewport's bottom-left corner. */
export const [noteDates, setNoteDates] = boolSetting('varia:dates');
/** Vim keybindings in the full note editor. Off by default: most people want a plain editor. */
export const [vimMode, setVimMode] = boolSetting('varia:vim', false);
