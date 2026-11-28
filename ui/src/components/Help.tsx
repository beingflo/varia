import { createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { BINDINGS, chordLabel } from '../lib/commands';
import SyncSettings from './SyncSettings';

/** Help and sync settings, as two tabs of one overlay: ⌘/ opens help, a phone's settings button sync. */
export default function Help(props: { onClose: () => void; initialTab?: 'help' | 'sync' }) {
  const [tab, setTab] = createSignal<'help' | 'sync'>(props.initialTab ?? 'help');

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    onCleanup(() => window.removeEventListener('keydown', onKey));
  });

  return (
    <section class="overlay form" aria-label="help and settings">
      <button type="button" class="overlay-close" onClick={props.onClose}>
        close
      </button>
      <div class="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab() === 'help'} onClick={() => setTab('help')}>
          help
        </button>
        <button type="button" role="tab" aria-selected={tab() === 'sync'} onClick={() => setTab('sync')}>
          sync
        </button>
      </div>
      <Show when={tab() === 'help'}>
        <div class="help" role="tabpanel" aria-label="shortcuts">
          {/* The same binding table the dispatcher and the landing page use, so help cannot drift. */}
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
      <Show when={tab() === 'sync'}>
        <div role="tabpanel" aria-label="sync settings">
          <SyncSettings />
        </div>
      </Show>
    </section>
  );
}
