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

/** One remembered string choice, empty meaning unset, persisted per device like the toggles. */
function stringSetting(key: string): [get: () => string, set: (value: string) => void] {
  let initial = '';
  try {
    initial = localStorage.getItem(key) ?? '';
  } catch {
    // the preference is memory-only this session
  }
  const [value, set] = createSignal(initial);
  return [
    value,
    (next) => {
      set(next);
      try {
        localStorage.setItem(key, next);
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
/** The one global context tag: lists filter to it and new notes are stamped with it. Per device. */
export const [autotag, setAutotag] = stringSetting('varia:autotag');
