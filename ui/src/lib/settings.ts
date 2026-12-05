import { createSignal } from 'solid-js';

/** Unset means on. Storage can refuse (blocked cookies, private mode): then the default stands for
 *  this session and the choice just does not survive a reload. */
const read = (key: string): boolean => {
  try {
    return localStorage.getItem(key) !== '0';
  } catch {
    return true;
  }
};

/** One remembered on/off choice: a signal plus a setter that persists it per device. */
function boolSetting(key: string): [get: () => boolean, set: (on: boolean) => void] {
  const [value, set] = createSignal(read(key));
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
