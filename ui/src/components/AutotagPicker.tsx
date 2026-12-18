import { createEffect, createMemo, createResource, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { useRepo } from '../db/context';
import { setAutotag } from '../lib/settings';

/**
 * The context-tag picker: a "none" row while the input is empty, then the existing tag names
 * narrowed by a prefix. Enter or a click picks; "none" clears. It sets the one global context tag
 * and closes.
 */
export default function AutotagPicker(props: { onClose: () => void }) {
  const repo = useRepo();
  const [q, setQ] = createSignal('');
  const [cursor, setCursor] = createSignal(0);
  const [tags] = createResource(() => repo.tags());
  const names = createMemo(() => {
    const prefix = q().trim().toLowerCase();
    return (tags() ?? []).filter((name) => name.toLowerCase().startsWith(prefix));
  });
  /** "none" only while nothing is typed, so `⌘P` then Enter clears and a filtered Enter picks a tag. */
  const showNone = () => q().trim() === '';
  const offset = () => (showNone() ? 1 : 0);
  const total = () => offset() + names().length;
  const pick = (name: string | undefined) => {
    setAutotag(name ?? '');
    props.onClose();
  };

  createEffect(() => {
    q();
    setCursor(0);
  });

  let input: HTMLInputElement | undefined;
  onMount(() => {
    input?.focus();
    const move = (delta: number) =>
      setCursor((at) => Math.min(Math.max(at + delta, 0), Math.max(total() - 1, 0)));
    const onKey = (event: KeyboardEvent) => {
      // Ctrl+J/K is vim-style movement, captured before the global handler's ⌘K/⌥⌘K.
      if (event.ctrlKey && !event.metaKey && !event.altKey && (event.key === 'j' || event.key === 'k')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        move(event.key === 'j' ? 1 : -1);
        return;
      }
      // The picker owns the keyboard: the search shortcut must not open over it.
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        props.onClose();
        return;
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        move(1);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        move(-1);
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        if (!total()) return; // nothing to pick, not a silent clear
        pick(cursor() === 0 && showNone() ? undefined : names()[cursor() - offset()]);
      }
    };
    window.addEventListener('keydown', onKey, true);
    onCleanup(() => window.removeEventListener('keydown', onKey, true));
  });

  return (
    <section
      class="autotag-backdrop"
      aria-label="context tag picker"
      onClick={(event) => {
        // A palette: a click on the backdrop, outside the panel, closes it.
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <div class="autotag-picker">
        <input
          ref={input}
          class="search"
          type="search"
          autocomplete="off"
          aria-label="context tag"
          value={q()}
          onInput={(event) => setQ(event.currentTarget.value)}
        />
        <ul class="notes autotag-list">
          <Show when={showNone()}>
            <li class={cursor() === 0 ? 'on' : ''}>
              <button type="button" onClick={() => pick(undefined)}>
                <span class="title-text muted">none</span>
              </button>
            </li>
          </Show>
          <For each={names()}>
            {(name, index) => (
              <li class={cursor() === index() + offset() ? 'on' : ''}>
                <button type="button" onClick={() => pick(name)}>
                  <span class="title-text">#{name}</span>
                </button>
              </li>
            )}
          </For>
          <Show when={tags() !== undefined && !names().length}>
            <li class="muted">{q().trim() ? 'no tag matches' : 'no tags yet · tag a note first'}</li>
          </Show>
        </ul>
      </div>
    </section>
  );
}
