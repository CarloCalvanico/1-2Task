import { describe, expect, it } from 'vitest';
import { detectMode } from './mode';

describe('detectMode', () => {
  it('is artifact when window.claude.use is a function', () => {
    expect(detectMode({ claude: { use: () => Promise.resolve(null) } })).toBe('artifact');
  });

  it('is web when window.claude is missing', () => {
    expect(detectMode({})).toBe('web');
  });

  it('is web when window.claude.use is not a function', () => {
    expect(detectMode({ claude: { use: 'nope' } })).toBe('web');
    expect(detectMode({ claude: null })).toBe('web');
  });

  it('is web when there is no window at all', () => {
    expect(detectMode(undefined)).toBe('web');
  });
});
