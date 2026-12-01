import { handleBaseFrom, handleProblem, normalizeHandle } from './creator-handles.js';

describe('creator handles', () => {
  it('lowercases and drops the "@"', () => {
    expect(normalizeHandle('  @@Maya.Eats ')).toBe('maya.eats');
  });

  it('accepts letters, numbers, dots and underscores', () => {
    expect(handleProblem('maya.eats_cebu2')).toBeNull();
    expect(handleProblem('m')).toMatch(/2 to 30/);
    expect(handleProblem('maya eats')).toMatch(/2 to 30/);
    expect(handleProblem('a'.repeat(31))).toMatch(/2 to 30/);
  });

  it('refuses reserved names and odd dots', () => {
    expect(handleProblem('cebi')).toBe('That handle is reserved');
    expect(handleProblem('cebi_support')).toBe('That handle is reserved');
    expect(handleProblem('admin')).toBe('That handle is reserved');
    expect(handleProblem('.maya')).toMatch(/Start and end/);
    expect(handleProblem('maya_')).toMatch(/Start and end/);
    expect(handleProblem('maya..eats')).toMatch(/Start and end/);
  });

  it('makes a starting handle from a name', () => {
    expect(handleBaseFrom('María Santos')).toBe('mariasantos');
    expect(handleBaseFrom('Kape Kalye Cebu City Branch 2')).toBe('kapekalyecebucitybra');
    expect(handleBaseFrom('😀')).toBe('creator');
    expect(handleBaseFrom(null)).toBe('creator');
    expect(handleBaseFrom('Admin')).toBe('creator');
  });
});
