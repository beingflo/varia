import { createSignal } from 'solid-js';

const KEY = 'varia:rail';

/** Shown unless the user turned it off. Storage can refuse (blocked cookies, private mode): then the
 *  default stands for this session and the choice just does not survive a reload. */
const read = (): boolean => {
  try {
    return localStorage.getItem(KEY) !== '0';
  } catch {
    return true;
  }
};

const [rail, setRail] = createSignal(read());

/** The desktop button rail, remembered per device. Touch ignores it: its CSS always shows the rail. */
export const railVisible = rail;

export function setRailVisible(visible: boolean): void {
  setRail(visible);
  try {
    localStorage.setItem(KEY, visible ? '1' : '0');
  } catch {
    // the preference is memory-only this session
  }
}
