import { creditCycle, creditsFor, manilaDayStart, manilaMonth, monthRange, tierOf } from './plan-rules.js';

describe('plan rules', () => {
  it('prices each AI use, and AI clips per second', () => {
    expect(creditsFor('PLAN')).toBe(1);
    expect(creditsFor('MOTION')).toBe(2);
    expect(creditsFor('ENHANCE')).toBe(5);
    expect(creditsFor('CLIP', 4)).toBe(20);
    expect(creditsFor('CLIP', 8)).toBe(40);
  });

  it('counts Pro only until it ends; admin grants without an end last', () => {
    const now = new Date('2026-12-03T00:00:00Z');
    expect(tierOf(null, now)).toBe('FREE');
    expect(tierOf({ tier: 'PRO', expiresAt: new Date('2026-12-04T00:00:00Z') }, now)).toBe('PRO');
    expect(tierOf({ tier: 'PRO', expiresAt: new Date('2026-12-02T00:00:00Z') }, now)).toBe('FREE');
    expect(tierOf({ tier: 'PRO', expiresAt: null }, now)).toBe('PRO');
    expect(tierOf({ tier: 'FREE', expiresAt: null }, now)).toBe('FREE');
  });

  it('uses the Manila calendar month, rolling over at Manila midnight', () => {
    // 2026-11-30 17:00 UTC is already December 1 in Manila.
    const m = manilaMonth(new Date('2026-11-30T17:00:00Z'));
    expect(m.key).toBe('2026-12');
    expect(m.start.toISOString()).toBe('2026-11-30T16:00:00.000Z');
    expect(m.resetsAt.toISOString()).toBe('2026-12-31T16:00:00.000Z');
    expect(manilaMonth(new Date('2026-11-30T15:59:00Z')).key).toBe('2026-11');
  });

  it('rolls December over to January', () => {
    expect(manilaMonth(new Date('2026-12-20T00:00:00Z')).resetsAt.toISOString()).toBe('2026-12-31T16:00:00.000Z');
    expect(monthRange('2027-01').start.toISOString()).toBe('2026-12-31T16:00:00.000Z');
  });

  it('renews credits monthly on the day the person started, in Manila days', () => {
    // Joined December 3 (Manila): renews January 3.
    const joined = new Date('2026-12-03T02:00:00+08:00');
    const now = new Date('2026-12-03T10:00:00+08:00');
    expect(creditCycle(joined, now).start.toISOString()).toBe('2026-12-02T16:00:00.000Z');
    expect(creditCycle(joined, now).resetsAt.toISOString()).toBe('2027-01-02T16:00:00.000Z');
    // Before the 3rd, the month started on the 3rd of last month.
    expect(creditCycle(joined, new Date('2027-02-02T10:00:00+08:00')).start.toISOString()).toBe('2027-01-02T16:00:00.000Z');
    // Joined on the 31st: February renews on its last day.
    const late = new Date('2026-10-31T09:00:00+08:00');
    expect(creditCycle(late, new Date('2027-02-10T09:00:00+08:00')).resetsAt.toISOString()).toBe('2027-02-27T16:00:00.000Z');
    expect(creditCycle(late, new Date('2027-02-28T09:00:00+08:00')).resetsAt.toISOString()).toBe('2027-03-30T16:00:00.000Z');
  });

  it('starts the day at Manila midnight', () => {
    expect(manilaDayStart(new Date('2026-12-03T20:00:00Z')).toISOString()).toBe('2026-12-03T16:00:00.000Z');
  });
});
