import { describe, expect, it } from 'vitest';
import { commandFor } from './commands';

const chord = (key: string, mods: { meta?: boolean; alt?: boolean; shift?: boolean } = {}) =>
  commandFor(new KeyboardEvent('keydown', { key, metaKey: mods.meta ?? true, altKey: mods.alt, shiftKey: mods.shift }));

describe('shortcut table', () => {
  it('maps ⌘/ to help and ⌘⇧S to a silent sync', () => {
    expect(chord('/')).toBe('help');
    expect(chord('/', { alt: true })).toBe('help'); // the ⌥⌘ fallback
    expect(chord('s', { shift: true })).toBe('sync');
  });

  it('leaves ⌘⇧H on versions, not help', () => {
    expect(chord('h', { shift: true })).toBe('history');
  });
});
