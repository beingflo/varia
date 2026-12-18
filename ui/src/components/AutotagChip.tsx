import { Show } from 'solid-js';
import { runCommand } from '../lib/commands';
import { autotag, setAutotag } from '../lib/settings';

/**
 * The context tag, in the viewport's top-left while one is set. The name opens the picker to change
 * it; the `×` clears it. Nothing is drawn when unset — the picker's shortcut is the way in.
 */
export default function AutotagChip() {
  return (
    <Show when={autotag()}>
      <span class="autotag">
        <button type="button" class="autotag-name" title="change context tag" onClick={() => runCommand('context')}>
          #{autotag()}
        </button>
        <button type="button" class="autotag-clear" aria-label="clear context tag" onClick={() => setAutotag('')}>
          ×
        </button>
      </span>
    </Show>
  );
}
