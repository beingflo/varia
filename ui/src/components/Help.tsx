import { createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { BINDINGS, chordLabel } from '../lib/commands';
import { touchScreen } from '../lib/pointer';
import { noteDates, railVisible, setNoteDates, setRailVisible, setVimMode, vimMode } from '../lib/settings';
import Export from './Export';
import ImportAccount from './ImportAccount';
import ImportNotes from './ImportNotes';
import SyncSettings from './SyncSettings';

export type HelpTab = 'help' | 'appearance' | 'sync' | 'export' | 'import';

/** Help and settings, as tabs of one overlay: ⌘/ opens help, a phone's settings button opens sync. */
export default function Help(props: { onClose: () => void; initialTab?: HelpTab }) {
  const [tab, setTab] = createSignal<HelpTab>(props.initialTab ?? 'help');

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    onCleanup(() => window.removeEventListener('keydown', onKey));
  });

  // Appearance is a desktop-only choice: touch ignores the setting, so the tab is not offered there.
  const tabs: HelpTab[] = touchScreen()
    ? ['help', 'sync', 'export', 'import']
    : ['help', 'appearance', 'sync', 'export', 'import'];

  return (
    <section class="overlay form" aria-label="help and settings">
      <button type="button" class="overlay-close" onClick={props.onClose}>
        close
      </button>
      <div class="tabs" role="tablist">
        <For each={tabs}>
          {(name) => (
            <button type="button" role="tab" aria-selected={tab() === name} onClick={() => setTab(name)}>
              {name}
            </button>
          )}
        </For>
      </div>
      <Show when={tab() === 'help'}>
        <div class="help" role="tabpanel" aria-label="shortcuts">
          {/* The same binding table the dispatcher uses, so help cannot drift. */}
          <dl class="help-keys">
            <For each={BINDINGS.filter((binding) => !binding.hidden)}>
              {(binding) => (
                <>
                  <dt>
                    <For each={binding.chords}>
                      {(chord, index) => (
                        <>
                          <kbd>{chordLabel(chord)}</kbd>
                          <Show when={index() < binding.chords.length - 1}>
                            <kbd class="or">or</kbd>
                          </Show>
                        </>
                      )}
                    </For>
                  </dt>
                  <dd>{binding.label}</dd>
                </>
              )}
            </For>
          </dl>
          <p class="hint muted small">On windows and linux, ⌘ is ctrl.</p>
        </div>
      </Show>
      <Show when={tab() === 'appearance'}>
        <div role="tabpanel" aria-label="appearance">
          <label class="check small">
            <input
              type="checkbox"
              checked={railVisible()}
              onChange={(e) => setRailVisible(e.currentTarget.checked)}
            />
            show button rail
          </label>
          <label class="check small">
            <input
              type="checkbox"
              checked={noteDates()}
              onChange={(e) => setNoteDates(e.currentTarget.checked)}
            />
            show note creation date
          </label>
          <label class="check small">
            <input
              type="checkbox"
              checked={vimMode()}
              onChange={(e) => setVimMode(e.currentTarget.checked)}
            />
            vim keybindings
          </label>
        </div>
      </Show>
      <Show when={tab() === 'sync'}>
        <div role="tabpanel" aria-label="sync settings">
          <SyncSettings />
        </div>
      </Show>
      <Show when={tab() === 'export'}>
        <div role="tabpanel" aria-label="export">
          <Export />
        </div>
      </Show>
      <Show when={tab() === 'import'}>
        <div role="tabpanel" aria-label="import">
          <ImportAccount />
          <ImportNotes />
        </div>
      </Show>
    </section>
  );
}
