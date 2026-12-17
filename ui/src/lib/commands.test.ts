import { describe, expect, it } from 'vitest';
import { commandFor, onCommand, runCommand } from './commands';

const chord = (key: string, mods: { meta?: boolean; alt?: boolean; shift?: boolean } = {}, code = '') =>
  commandFor(new KeyboardEvent('keydown', { key, code, metaKey: mods.meta ?? true, altKey: mods.alt, shiftKey: mods.shift }));

describe('shortcut table', () => {
  it('[CLNT-015] maps ⌘/ to help and ⌘⇧S to a silent sync', () => {
    expect(chord('/')).toBe('help');
    expect(chord('/', { alt: true })).toBe('help'); // the ⌥⌘ fallback
    expect(chord('s', { shift: true })).toBe('sync');
  });

  it('[CLNT-015] leaves ⌘⇧H on versions, not help', () => {
    expect(chord('h', { shift: true })).toBe('history');
  });

  it('[CLNT-015] opens a random note on ⌥⌘R, and leaves ⌘R to the browser reload', () => {
    expect(chord('r', { alt: true })).toBe('random');
    expect(chord('r')).toBeUndefined();
  });

  it('[CLNT-015] matches a letter whose character an Option key turned into a symbol (macOS ⌥R is ®)', () => {
    expect(chord('®', { alt: true }, 'KeyR')).toBe('random');
    expect(chord('/', { alt: true }, 'Slash')).toBe('help');
  });

  it('[CLNT-015 STAT-001] maps ⌥⌘T to the stats page and leaves ⌘⇧T to the browser', () => {
    expect(chord('t', { alt: true })).toBe('stats');
    expect(chord('t', { shift: true })).toBeUndefined();
    expect(chord('t')).toBeUndefined();
  });

  it('[CLNT-021] no longer maps ⌘⇧L: streams have no dashboard view switch', () => {
    expect(chord('l', { shift: true })).toBeUndefined();
  });
});

describe('the dispatcher', () => {
  it('[CLNT-020] runs every handler for a command, so a dashboard can have one per column', () => {
    const calls: string[] = [];
    const offA = onCommand('toggle-done', () => calls.push('a'));
    const offB = onCommand('toggle-done', () => calls.push('b'));
    runCommand('toggle-done');
    offA();
    offB();
    expect(calls).toEqual(['a', 'b']);
  });
});
