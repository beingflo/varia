import { describe, expect, it } from 'vitest';
import { commandFor } from './commands';

const chord = (key: string, mods: { meta?: boolean; alt?: boolean; shift?: boolean } = {}, code = '') =>
  commandFor(new KeyboardEvent('keydown', { key, code, metaKey: mods.meta ?? true, altKey: mods.alt, shiftKey: mods.shift }));

describe('shortcut table', () => {
  it('maps ⌘/ to help and ⌘⇧S to a silent sync', () => {
    expect(chord('/')).toBe('help');
    expect(chord('/', { alt: true })).toBe('help'); // the ⌥⌘ fallback
    expect(chord('s', { shift: true })).toBe('sync');
  });

  it('leaves ⌘⇧H on versions, not help', () => {
    expect(chord('h', { shift: true })).toBe('history');
  });

  it('opens a random note on ⌥⌘R, and leaves ⌘R to the browser reload', () => {
    expect(chord('r', { alt: true })).toBe('random');
    expect(chord('r')).toBeUndefined();
  });

  it('matches a letter whose character an Option key turned into a symbol (macOS ⌥R is ®)', () => {
    expect(chord('®', { alt: true }, 'KeyR')).toBe('random');
    expect(chord('/', { alt: true }, 'Slash')).toBe('help');
  });
});
