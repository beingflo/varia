import { createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { BINDINGS, chordLabel } from '../lib/commands';
import { touchScreen } from '../lib/pointer';
import { noteDates, railVisible, setNoteDates, setRailVisible, setVimMode, vimMode } from '../lib/settings';
import Export from './Export';
import ImportAccount from './ImportAccount';
import ImportNotes from './ImportNotes';
import SyncSettings from './SyncSettings';

export type HelpTab = 'help' | 'appearance' | 'sync' | 'export' | 'import';

/** Everything the arrow keys can land on inside a panel, in document order. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Whether the arrows belong to the element: a text field uses them for its caret. */
const TEXT_INPUTS = new Set([
  'text', 'search', 'password', 'email', 'url', 'tel', 'number', 'date', 'time', 'datetime-local', 'month', 'week',
]);
function ownsArrows(el: HTMLElement): boolean {
  if (el.isContentEditable || el.tagName === 'TEXTAREA') return true;
  return el.tagName === 'INPUT' && TEXT_INPUTS.has((el as HTMLInputElement).type);
}

/** Help and settings, as tabs of one overlay: ⌘/ opens help, a phone's settings button opens sync. */
export default function Help(props: { onClose: () => void; initialTab?: HelpTab }) {
  const [tab, setTab] = createSignal<HelpTab>(props.initialTab ?? 'help');
  const tabRefs = new Map<HelpTab, HTMLButtonElement>();
  let section: HTMLElement | undefined;

  // Appearance is a desktop-only choice: touch ignores the setting, so the tab is not offered there.
  const tabs: HelpTab[] = touchScreen()
    ? ['help', 'sync', 'export', 'import']
    : ['help', 'appearance', 'sync', 'export', 'import'];

  // Arrow keys walk the whole screen: left/right (and Home/End) the tab strip, up/down the controls
  // of the open panel. A text field keeps its own arrows, so the caret is never stolen.
  const panelItems = (): HTMLElement[] => {
    const panel = section?.querySelector('[role="tabpanel"]');
    return panel ? [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)] : [];
  };
  const onKey = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (event.ctrlKey && !event.metaKey && !event.altKey && (event.key === 'h' || event.key === 'l')) {
      event.preventDefault();
      const at = tabs.indexOf(tab());
      const next =
        event.key === 'l'
          ? tabs[(at + 1) % tabs.length]
          : tabs[(at - 1 + tabs.length) % tabs.length];
      setTab(next);
      tabRefs.get(next)?.focus();
      return;
    }
    const up = event.key === 'ArrowUp';
    const down = event.key === 'ArrowDown';
    if (target.getAttribute('role') === 'tab') {
      // Down/up from the tab strip drops into the open panel, so the arrows alone reach every control.
      if (up || down) {
        const items = panelItems();
        if (items.length) {
          event.preventDefault();
          items[down ? 0 : items.length - 1].focus();
        }
        return;
      }
      const at = tabs.indexOf(tab());
      const next =
        event.key === 'ArrowRight' ? tabs[(at + 1) % tabs.length]
        : event.key === 'ArrowLeft' ? tabs[(at - 1 + tabs.length) % tabs.length]
        : event.key === 'Home' ? tabs[0]
        : event.key === 'End' ? tabs[tabs.length - 1]
        : undefined;
      if (next) {
        event.preventDefault();
        setTab(next);
        tabRefs.get(next)?.focus();
      }
      return;
    }
    if (!up && !down) return;
    if (ownsArrows(target)) return;
    const items = panelItems();
    const at = items.indexOf(target);
    if (at < 0 || !items.length) return;
    event.preventDefault();
    items[(at + (down ? 1 : -1) + items.length) % items.length].focus();
  };

  onMount(() => {
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onEscape);
    onCleanup(() => window.removeEventListener('keydown', onEscape));
    // Take the focus the overlay opening does not: without it the keys keep going to the editor
    // behind, and the arrows never reach this section. Deferred so a tab that focuses a field
    // (sync's token) keeps it.
    queueMicrotask(() => {
      if (!section?.contains(document.activeElement)) tabRefs.get(tab())?.focus();
    });
  });

  return (
    <section
      ref={(el) => (section = el)}
      class="overlay form"
      aria-label="help and settings"
      onKeyDown={onKey}
    >
      <button type="button" class="overlay-close" onClick={props.onClose}>
        close
      </button>
      <div class="tabs" role="tablist">
        <For each={tabs}>
          {(name) => (
            <button
              type="button"
              role="tab"
              tabindex={tab() === name ? 0 : -1}
              ref={(el) => {
                tabRefs.set(name, el);
              }}
              aria-selected={tab() === name}
              onClick={() => setTab(name)}
            >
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
