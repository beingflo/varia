import { fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import { describe, expect, it, vi } from 'vitest';
import { onCommand } from '../lib/commands';
import Rail from './Rail';

describe('Mobile bar', () => {
  it('[TOUCH-002] runs the command a button stands for', () => {
    const list = vi.fn();
    const off = onCommand('list', list);
    render(() => <Rail kind="note" />);

    fireEvent.click(screen.getByLabelText('search'));

    expect(list).toHaveBeenCalledTimes(1);
    off();
  });

  it('[TOUCH-002] offers add item on an ordinary note', () => {
    const add = vi.fn();
    const off = onCommand('add-item', add);
    render(() => <Rail kind="note" />);

    fireEvent.click(screen.getByLabelText('add item'));

    expect(add).toHaveBeenCalledTimes(1);
    off();
  });

  it('[TOUCH-002] offers the done toggle only when the note has items', () => {
    render(() => <Rail kind="note" />);

    expect(screen.queryByLabelText('toggle all items')).toBeNull();
  });

  it('[TOUCH-002] runs the done toggle when the note has items', () => {
    const toggle = vi.fn();
    const off = onCommand('toggle-done', toggle);
    render(() => <Rail kind="note" hasItems />);

    fireEvent.click(screen.getByLabelText('toggle all items'));

    expect(toggle).toHaveBeenCalledTimes(1);
    off();
  });

  it('[TOUCH-002] gives a stream a save button, since ⌘S has no finger', async () => {
    const save = vi.fn();
    // A save is the flush broadcast first, then the views that react to it having happened.
    const off = onCommand('save', save);
    render(() => <Rail kind="stream" />);

    fireEvent.click(screen.getByLabelText('save'));

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    off();
  });

  it('[CLNT-012] carries the off class the appearance setting sets', () => {
    render(() => <Rail kind="note" off />);

    expect(screen.getByLabelText('search').closest('nav')?.classList.contains('off')).toBe(true);
  });

  it('[TOUCH-008] has no clock button on a keyboard screen', () => {
    render(() => <Rail kind="note" />);

    expect(screen.queryByLabelText('save with today')).toBeNull();
  });

  it('[TOUCH-008] a touch screen gets the clock button, which runs save with today', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const today = vi.fn();
    const off = onCommand('save-today', today);
    render(() => <Rail kind="note" />);

    fireEvent.click(screen.getByLabelText('save with today'));

    expect(today).toHaveBeenCalledTimes(1);
    off();
    vi.unstubAllGlobals();
  });

  it('[TOUCH-004] replaces delete with an undo button while a delete is pending', () => {
    const undo = vi.fn();
    render(() => <Rail kind="note" deleted="note-1" onUndoDelete={undo} />);

    expect(screen.queryByLabelText('delete note')).toBeNull();
    fireEvent.click(screen.getByLabelText('undo delete'));
    expect(undo).toHaveBeenCalledTimes(1);
  });
});
