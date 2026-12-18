// CodeMirror 6 wrapper. The document is plain Markdown text: storage, history and sync never see
// anything but the source (design/004). Highlighting, list continuation and indentation are
// editor concerns only.
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownKeymap } from '@codemirror/lang-markdown';
import { defaultHighlightStyle, HighlightStyle, syntaxTree, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { languages } from '@codemirror/language-data';
import { vim, Vim } from '@replit/codemirror-vim';
import { autocompletion, closeCompletion, completionStatus, moveCompletionSelection } from '@codemirror/autocomplete';
import { closeSearchPanel, findNext, findPrevious, search } from '@codemirror/search';
import { Compartment, EditorState, Prec, type Extension, type Range } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import {
  Decoration,
  drawSelection,
  EditorView,
  keymap,
  placeholder,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { RangeSetBuilder } from '@codemirror/state';
import { createEffect, on, onCleanup, onMount } from 'solid-js';
import { metadataOfLastLine } from '../db/ops';
import { linkAt, linksIn } from './links';
import { tagCompletions } from './tags';
import { minimalSearchPanel, toggleSearch } from './searchPanel';

export type EditorApi = {
  focusEnd(): void;
  /** Replace the document with an in-place edit from outside, keeping the caret (a resolved date). */
  applyBody(text: string): void;
};

// Vim users expect `jj` to leave insert mode; the package has no option for it, so map it once.
Vim.map('jj', '<Esc>', 'insert');

// Fenced and indented code blocks get a line class: their content is tokenised by the embedded
// language, so it carries no monospace tag of its own.
const codeLine = Decoration.line({ class: 'cm-codeblock' });

function decorateCodeBlocks(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const { state } = view;
  syntaxTree(state).iterate({
    enter: (node) => {
      if (node.name !== 'FencedCode' && node.name !== 'CodeBlock') return;
      const first = state.doc.lineAt(node.from).number;
      const last = state.doc.lineAt(node.to).number;
      for (let n = first; n <= last; n++) {
        const line = state.doc.line(n);
        builder.add(line.from, line.from, codeLine);
      }
      return false;
    },
  });
  return builder.finish();
}

/** Nodes whose text is literal: an arrow there would be a syntax error, not a nicer dash. */
const CODE_NODES = new Set(['FencedCode', 'CodeBlock', 'InlineCode']);

function insideCode(state: EditorState, pos: number): boolean {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent) {
    if (CODE_NODES.has(node.name)) return true;
  }
  return false;
}

/**
 * `->` becomes `→` as the `>` is typed. Not in code, and not on paste: prose gets the arrow, an
 * input that carries a value keeps the characters it was given.
 */
const arrows = EditorView.inputHandler.of((view, from, to, text) => {
  if (text !== '>' || from !== to || view.composing) return false;
  const { state } = view;
  const at = from - 1;
  if (at < state.doc.lineAt(from).from || state.sliceDoc(at, from) !== '-' || insideCode(state, at)) return false;
  view.dispatch({ changes: { from: at, to, insert: '→' }, userEvent: 'input.type' });
  return true;
});

/** The tag line at the end of a body is a footer, not a sentence: grey it so it reads as one. */
const tagLineMark = Decoration.mark({ class: 'cm-tagline' });

function decorateTagLine(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const { doc } = view.state;
  // Same rule the database uses: the shared grammar, then the last non-blank line it names.
  const { tags, aliases } = metadataOfLastLine(doc.toString());
  if (!tags.length && !aliases.length) return builder.finish();
  for (let n = doc.lines; n > 0; n--) {
    const line = doc.line(n);
    if (!line.text.trim()) continue;
    const from = line.text.length - line.text.trimStart().length;
    builder.add(line.from + from, line.to, tagLineMark);
    break;
  }
  return builder.finish();
}

const tagLines = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = decorateTagLine(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged) this.decorations = decorateTagLine(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

const linkMark = Decoration.mark({ class: 'cm-link', attributes: { title: '⌘ or Ctrl + click to open' } });
const hiddenMark = Decoration.replace({});

function decorateLinks(view: EditorView): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  let last = -1;
  const active = (from: number, to: number) =>
    view.state.selection.ranges.some((sel) => sel.from < to && sel.to > from);
  for (const range of view.visibleRanges) {
    for (const link of linksIn(view.state, range.from, range.to)) {
      // Ranges are clamped to whole lines, so two visible ranges can offer the same link.
      if (link.from < last) continue;
      const singleLine = !view.state.doc.sliceString(link.from, link.to).includes('\n');
      if (link.label && singleLine && !active(link.from, link.to)) {
        if (link.from < link.label.from) ranges.push(hiddenMark.range(link.from, link.label.from));
        if (link.label.from < link.label.to) ranges.push(linkMark.range(link.label.from, link.label.to));
        if (link.label.to < link.to) ranges.push(hiddenMark.range(link.label.to, link.to));
      } else {
        ranges.push(linkMark.range(link.from, link.to));
      }
      last = link.to;
    }
  }
  return Decoration.set(ranges, true);
}

const links = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = decorateLinks(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || update.selectionSet) {
        this.decorations = decorateLinks(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

const codeBlockLines = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = decorateCodeBlocks(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = decorateCodeBlocks(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

// Code is code: monospace for inline code and fenced blocks, and the fence markers recede.
const codeStyle = HighlightStyle.define([
  { tag: tags.monospace, class: 'cm-code' },
  { tag: tags.processingInstruction, class: 'cm-markup', color: 'var(--fg)' },
  // The stock heading rule is bold + underlined; underline already means link or current note in
  // this UI, so a heading keeps only a weight bump.
  { tag: tags.heading, fontWeight: '600', textDecoration: 'none' },
]);

const theme = EditorView.theme({
  '&': {
    fontSize: '1rem',
    color: 'var(--fg)',
    backgroundColor: 'transparent',
    height: 'auto',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: '1.7', overflow: 'visible' },
  '.cm-content': { padding: '0', caretColor: 'var(--fg)' },
  '.cm-line': { padding: '0' },
  '.cm-placeholder': { color: 'var(--muted)' },
  // Firefox gives an empty line's caret the whole line-box height (27px vs 20px with text), so
  // the caret is pinned to the text size instead of letting the browser decide.
  '.cm-cursor': { borderLeftColor: 'var(--fg)', height: '1.2em !important' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground':
    { backgroundColor: 'color-mix(in srgb, var(--fg) 12%, transparent)' },
  '.cm-activeLine': { backgroundColor: 'transparent' },
  '&.cm-focused .cm-activeLine': { backgroundColor: 'transparent' },
  '.cm-code': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.95em' },
  // Inside a code block the line already sets the size; otherwise inline-code styling shrinks
  // fenced content twice and a block with a language looks bigger than one without.
  '.cm-codeblock .cm-code': { fontSize: 'inherit' },
  '.cm-codeblock': {
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    fontSize: '0.95em',
    backgroundColor: 'color-mix(in srgb, var(--fg) 4%, transparent)',
  },
  '.cm-markup': { color: 'var(--fg)' },
  // The tag line is the note's footer: muted, and its `#`s are markup like any other.
  '.cm-tagline': { color: 'var(--muted)' },
  '.cm-tagline .cm-markup': { color: 'var(--muted)' },
  // A link is a link in the source too: underlined, and it opens with the modifier held.
  '.cm-link': { textDecoration: 'underline', textUnderlineOffset: '2px', cursor: 'pointer' },
  // ⌘/Ctrl+F is the editor's own search (the browser's find cannot see unrendered lines, and a
  // note can be far taller than the viewport). It floats at the note column's top right, over the
  // text. `display: contents` removes CodeMirror's panel wrapper box: it otherwise paints a
  // full-width band with a border above the note, and its z-index 300 would top the overlays.
  '.cm-panels': { display: 'contents' },
  '.cm-panel.cm-search-minimal': {
    position: 'fixed', top: '1.25rem', zIndex: '20',
    right: 'max(1rem, calc((100vw - var(--measure)) / 2 + 0.75rem))',
    width: '11rem', maxWidth: 'calc(100vw - 2rem)',
    padding: '0.2rem 0.45rem',
    backgroundColor: 'var(--bg)', border: '1px solid var(--line)', borderRadius: '3px',
  },
  '.cm-panel.cm-search-minimal:focus-within': { borderColor: 'var(--muted)' },
  '.cm-search-minimal input': {
    width: '100%', padding: '0.05rem 0', font: 'inherit', fontSize: '0.85rem',
    color: 'var(--fg)', backgroundColor: 'transparent', border: 'none',
  },
  '.cm-search-minimal input:focus': { outline: 'none' },
  '.cm-search-minimal input::placeholder': { color: 'var(--muted)' },
  '.cm-tooltip.cm-tooltip-autocomplete': {
    backgroundColor: 'var(--bg)', color: 'var(--fg)', border: '1px solid var(--line)',
    borderRadius: '3px', boxShadow: 'none', fontFamily: 'inherit', fontSize: '0.85rem',
  },
  '.cm-tooltip-autocomplete > ul': { fontFamily: 'inherit', maxHeight: '14rem' },
  '.cm-tooltip-autocomplete > ul > li': { padding: '0.18rem 0.5rem', color: 'var(--fg)' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--line)', color: 'var(--fg)' },
  '.cm-completionMatchedText': { textDecoration: 'none', fontWeight: '600', color: 'var(--fg)' },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, var(--warn) 20%, transparent)' },
  '.cm-searchMatch-selected': { backgroundColor: 'color-mix(in srgb, var(--warn) 50%, transparent)' },
});

const vimCompartment = new Compartment();

// Vim's block cursor is red by default and takes the measured height of the line under it, so an
// empty line draws a taller block. Match the editor caret instead: ink-colored, fixed 1.2em, and
// the glyph in the page color so the block reads as inverted text. `highest` to outrank the vim
// package's own high-precedence cursor theme.
const vimCursor = Prec.highest(EditorView.theme({
  '.cm-fat-cursor': {
    background: 'var(--fg) !important',
    color: 'var(--bg) !important',
    height: '1.2em !important',
    lineHeight: '1.2em !important',
  },
  '&:not(.cm-focused) .cm-fat-cursor': {
    background: 'none !important',
    outline: '1px solid var(--fg) !important',
    color: 'transparent !important',
  },
}));

/**
 * Enter on a list item that has no content steps one level out; at the outermost level it
 * leaves the list. Stock CodeMirror left a stray marker behind in both cases.
 */
const emptyItemEnter = (view: EditorView): boolean => {
  const selection = view.state.selection.main;
  if (!selection.empty) return false;
  const line = view.state.doc.lineAt(selection.head);
  const match = /^(\s*)([-*+]|\d+[.)])(\s*)$/.exec(line.text);
  if (!match) return false;

  const indent = match[1];
  const marker = match[2];
  const nested = indent.length >= 2;
  const insert = nested ? `${indent.slice(2)}${marker} ` : '';
  view.dispatch({
    changes: { from: line.from, to: line.to, insert },
    selection: { anchor: line.from + insert.length },
    scrollIntoView: true,
    userEvent: 'delete',
  });
  return true;
};

/** A task item's box: `- [ ]` or `1. [x]`, and where its character sits on the line. */
const TASK_ITEM = /^(\s*)(?:[-*+]|\d+[.)])\s+\[([ xX])\]/;

/**
 * Clicking the box of a task item checks it. The box is text here — there is no rendered widget —
 * so a click is the only motion that makes it feel like a box. Everywhere else on the line a plain
 * click still just puts the caret, and ⌘/Ctrl-click keeps meaning "open this link".
 */
const toggleBox = (event: MouseEvent, view: EditorView): boolean => {
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
  if (pos === null) return false;
  const line = view.state.doc.lineAt(pos);
  const match = TASK_ITEM.exec(line.text);
  if (!match) return false;
  const box = line.from + match[0].length - 2;
  // The brackets themselves count too: a click on `[`, ` ` or `]` is a click on the box.
  if (pos < box - 1 || pos > box + 1) return false;
  view.dispatch({ changes: { from: box, to: box + 1, insert: match[2] === ' ' ? 'x' : ' ' } });
  view.focus();
  event.preventDefault();
  return true;
};

function extensions(props: EditorProps): Extension[] {
  /** `/todo` + Enter removes the line, then asks the view to open its item section. */
  const slashTodo = (view: EditorView): boolean => {
    const selection = view.state.selection.main;
    if (!selection.empty) return false;
    const line = view.state.doc.lineAt(selection.head);
    if (!line.text.trim().startsWith('/todo')) return false;
    const to = line.to < view.state.doc.length ? line.to + 1 : line.to;
    view.dispatch({ changes: { from: line.from, to, insert: '' }, scrollIntoView: true });
    props.onSlashTodo?.();
    return true;
  };
  const moveCompletion = (forward: boolean) => (view: EditorView): boolean =>
    completionStatus(view.state) !== null && moveCompletionSelection(forward)(view);
  /** ↓ on the last line hands off to the item section; the two scroll as one page. */
  const downFromEnd = (view: EditorView): boolean => {
    if (completionStatus(view.state) !== null) return false; // completion list owns the arrows
    const selection = view.state.selection.main;
    if (!selection.empty) return false;
    if (view.state.doc.lineAt(selection.head).number !== view.state.doc.lines) return false;
    if (!props.onDownFromEnd) return false;
    props.onDownFromEnd();
    return true;
  };
  return [
    // Reconfigurable so the appearance setting flips vim without a reload. First, so its DOM key
    // handler sees keys before the keymaps below.
    vimCompartment.of(props.vim ? [vim(), vimCursor] : []),
    // Markdown first: Enter continues lists and quotes, Backspace undoes the marker.
    Prec.highest(keymap.of([
      { key: 'Ctrl-j', run: moveCompletion(true), stopPropagation: true },
      { key: 'Ctrl-k', run: moveCompletion(false), stopPropagation: true },
      // ⌘S saves the note: drop the tag completion over it. Return false so the key still reaches
      // the global save handler (we only preventDefault, never stop the bubble).
      { key: 'Mod-s', run: (view) => { closeCompletion(view); return false; } },
      { key: 'Enter', run: slashTodo },
      { key: 'Enter', run: emptyItemEnter },
      { key: 'ArrowDown', run: downFromEnd },
      ...markdownKeymap,
    ])),
    // No setext headings: a lone `-` under a paragraph would style that line as a heading until
    // the list item is finished. ATX (`#`) still works; `---` stays a horizontal rule.
    markdown({ codeLanguages: languages, extensions: { remove: ['SetextHeading'] } }),
    ...(props.loadTags
      ? [autocompletion({ override: [tagCompletions(props.loadTags)], icons: false })]
      : []),
    search({ literal: true, createPanel: minimalSearchPanel }),
    // Not `fallback`: our code style is a second highlighter, and fallback would disable this one.
    // `high` so its rules win where a tag (the heading) overlaps the stock style.
    syntaxHighlighting(defaultHighlightStyle),
    Prec.high(syntaxHighlighting(codeStyle)),
    history(),
    // Only what the search needs: toggle, next, previous. No regexp, replace or goto-line.
    keymap.of([
      { key: 'Mod-f', run: toggleSearch },
      { key: 'F3', run: findNext, shift: findPrevious },
      { key: 'Mod-g', run: findNext, shift: findPrevious },
      { key: 'Escape', run: closeSearchPanel },
      // ⌘/ is the help overlay, not the editor's comment toggle: swallow it here so defaultKeymap's
      // `toggleComment` cannot put `<!-- -->` in the note, and let the global handler run help.
      { key: 'Mod-/', run: () => true },
      ...defaultKeymap,
      ...historyKeymap,
      indentWithTab,
    ]),
    drawSelection(),
    arrows,
    codeBlockLines,
    tagLines,
    links,
    EditorView.lineWrapping,
    // The page scrolls, not the editor, so CodeMirror's scroll margin is what keeps the caret off
    // the viewport bottom while moving around a note. At the document end it is clamped by the
    // page's own bottom padding, which is what actually sets the room below the last line.
    // The bottom margin keeps the caret clear of the viewport edge, but CodeMirror also subtracts
    // it from the tooltip's visible area, which would hide a completion list on a short note.
    EditorView.scrollMargins.of((view) => ({
      bottom: completionStatus(view.state) === null ? 64 : 0,
    })),
    theme,
    placeholder(props.placeholder ?? ''),
    EditorView.contentAttributes.of({ 'aria-label': props.ariaLabel, 'aria-multiline': 'true' }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) props.onInput(update.state.doc.toString());
    }),
    EditorView.domEventHandlers({
      // A plain click must still put the caret inside a URL (URLs are text you edit), so open
      // only with the modifier, like other markdown source editors.
      mousedown: (event, view) => {
        if (event.button !== 0) return false;
        if (!event.metaKey && !event.ctrlKey) return toggleBox(event, view);
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        const href = pos === null ? undefined : linkAt(view.state, pos);
        if (!href) return false;
        event.preventDefault();
        window.open(href, '_blank', 'noopener,noreferrer');
        return true;
      },
      blur: () => {
        props.onBlur?.();
      },
    }),
  ];
}

export interface EditorProps {
  value: string;
  /** Changes when a different note is opened; undo history starts fresh, the view is reused. */
  docKey: string;
  ariaLabel: string;
  /** Only the note view names its empty document; a stream draft stays blank. */
  placeholder?: string;
  /** False leaves the caret alone, for an embedded view drawn beside something that owns it. */
  autoFocus?: boolean;
  /** Vim keybindings, for the full note editor; item rows are plain inputs and never get them. */
  vim?: boolean;
  onInput(text: string): void;
  onBlur?(): void;
  onSlashTodo?(): void;
  onDownFromEnd?(): void;
  /** Load the current tag names for inline completion on the metadata line. */
  loadTags?(): Promise<readonly string[]>;
  onReady?(api: EditorApi): void;
}

export default function Editor(props: EditorProps) {
  let host: HTMLDivElement | undefined;
  let view: EditorView | undefined;
  let currentKey = props.docKey;

  const makeState = (doc: string) => EditorState.create({ doc, extensions: extensions(props) });

  /**
   * Where a note opens with its caret: after its text, but never after a trailing tag line, where
   * the first typed word would turn `#work` into `#work hello` and cost the note its tags.
   */
  const caretAtOpen = (): number => {
    const body = view!.state.doc.toString();
    const { tags, aliases } = metadataOfLastLine(body);
    if (!tags.length && !aliases.length) return body.length;
    const lines = body.split('\n');
    let at = lines.length - 1;
    while (at >= 0 && !lines[at].trim()) at--; // the tag line itself
    at--;
    while (at >= 0 && !lines[at].trim()) at--; // the blank line that sets it apart
    return at < 0 ? 0 : lines.slice(0, at + 1).join('\n').length;
  };

  const focus = () => {
    if (!view) return;
    view.focus();
    view.dispatch({ selection: { anchor: caretAtOpen() }, scrollIntoView: false });
  };

  const focusEnd = () => {
    focus();
    window.scrollTo({ top: 0 });
  };

  // An outside edit to the same note (a `#2d` resolved to its date): apply only the difference so
  // the caret stays put. A note switch is the value effect's job, not this one.
  const applyBody = (next: string) => {
    if (!view) return;
    const doc = view.state.doc.toString();
    if (doc === next) return;
    let from = 0;
    const max = Math.min(doc.length, next.length);
    while (from < max && doc[from] === next[from]) from++;
    let back = 0;
    while (back < doc.length - from && back < next.length - from && doc[doc.length - 1 - back] === next[next.length - 1 - back]) back++;
    const to = doc.length - back;
    const insert = next.slice(from, next.length - back);
    const head = view.state.selection.main.head;
    const delta = insert.length - (to - from);
    const anchor = head <= from ? head : head >= to ? head + delta : from;
    view.dispatch({ changes: { from, to, insert }, selection: { anchor }, scrollIntoView: false });
  };

  onMount(() => {
    view = new EditorView({ state: makeState(props.value), parent: host! });
    props.onReady?.({ focusEnd, applyBody });
    if (props.autoFocus !== false) focusEnd();
  });

  // The appearance setting flips vim live; `defer` skips the mount, whose state already has it.
  createEffect(
    on(
      () => props.vim,
      (on) => view?.dispatch({ effects: vimCompartment.reconfigure(on ? [vim(), vimCursor] : []) }),
      { defer: true },
    ),
  );

  // The parent mirrors our own edits, so any real difference here came from outside: a note
  // switch (fresh state, fresh undo history) or a restore (same note, replace the document).
  createEffect(() => {
    const next = props.value;
    const key = props.docKey;
    if (!view) return;
    const doc = view.state.doc.toString();
    if (next === doc && key === currentKey) return;

    if (key !== currentKey) {
      currentKey = key;
      // A draft that just got its id is the same note, still on screen: keep the state, the caret
      // and the scroll. Only a real switch replaces the document and goes back to the top.
      if (next === doc) return;
      // The same note, with its context tag appended at creation: insert only the suffix and leave
      // the caret where it was, before the new tag line.
      if (next.startsWith(doc)) {
        view.dispatch({
          changes: { from: doc.length, insert: next.slice(doc.length) },
          selection: { anchor: Math.min(view.state.selection.main.head, doc.length) },
          scrollIntoView: false,
        });
        return;
      }
      view.setState(makeState(next));
      if (props.autoFocus !== false) focusEnd();
      return;
    }
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: next },
      selection: { anchor: next.length },
      scrollIntoView: false,
    });
  });

  onCleanup(() => view?.destroy());

  // The wrapper fills the viewport while the editor box is only as tall as its text, so a click
  // under the last line would otherwise hit the page and do nothing.
  const clickUnderText = (event: MouseEvent) => {
    // The path is fixed when the event is dispatched. Asking the target instead would be fooled by
    // a click on a line CodeMirror re-rendered on the way up: that node is detached by now, and a
    // detached node has no ancestors, so a click in the text would read as a click under it.
    if (!view || event.composedPath().includes(view.dom)) return;
    event.preventDefault(); // the default action would blur the view we are about to focus
    if (props.autoFocus === false) focus();
    else focusEnd();
  };

  return <div class="editor" ref={host} onMouseDown={clickUnderText} />;
}
