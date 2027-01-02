import { describe, it, expect, vi } from 'vitest';
import { readConfigs } from '@server/modules.js';
import { dueRows, firstCycle, interestNow, loadEngine, monthlyRequiredCents, withInstalments } from '../../../dashboards/debtmanager/engine.js';

// The real engine from the DebtManager release on this host, as in production.
const E = loadEngine(readConfigs().debtmanager);
const debt = (over = {}) => ({
  id: 1, name: 'Visa', active: true, currency: 'CAD', balance_cents: 1000_00, apr_bps: 1200,
  min_payment_cents: 50_00, due_day: 20, terms: null, created_on: '2026-12-25', ...over,
});
const biweekly = (over = {}) => debt({
  id: 2, name: 'Loan', min_payment_cents: 0, due_day: 1, apr_bps: 0, balance_cents: 5000_00,
  terms: { accrual: 'daily', every_days: 14, next_due: '2027-01-08', payment_cents: 250_00 }, ...over,
});
const pay = (debt_id, paid_on, amount_cents) => ({ debt_id, paid_on, amount_cents });

describe('bills due', () => {
  it('lists each biweekly instalment at its own amount', () => {
    const rows = dueRows(E, [biweekly()], [], '2027-01-05', 20);
    expect(rows.map((r) => [r.due_date, r.remaining_cents])).toEqual([['2027-01-08', 250_00], ['2027-01-22', 250_00]]);
  });

  it('takes a partial payment off the oldest open due', () => {
    const [row] = dueRows(E, [debt()], [pay(1, '2027-01-04', 20_00)], '2027-01-10', 14);
    expect(row).toMatchObject({ min_payment_cents: 50_00, paid_this_cycle_cents: 20_00, remaining_cents: 30_00, covered: false });
  });

  it('marks a paid minimum covered', () => {
    const [row] = dueRows(E, [debt()], [pay(1, '2027-01-04', 80_00)], '2027-01-10', 14);
    expect(row).toMatchObject({ covered: true, remaining_cents: 0 });
  });

  it('keeps a missed due visible as overdue after its date', () => {
    const rows = dueRows(E, [debt()], [], '2027-01-25', 14);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ due_date: '2027-01-20', overdue: true, days_until: -5, remaining_cents: 50_00 });
  });

  it('owes nothing for a due that fell before the debt was added, or on a cleared debt', () => {
    expect(firstCycle(E, debt({ created_on: '2027-01-21' }))).toEqual({ first: '2027-02-20', cutoff: '2027-01-20' });
    expect(dueRows(E, [debt({ created_on: '2027-01-21' })], [], '2027-01-25', 14)).toEqual([]);
    expect(dueRows(E, [debt({ balance_cents: 0 })], [], '2027-01-10', 14)).toEqual([]);
  });

  it('clamps due day 31 to a short month', () => {
    expect(firstCycle(E, debt({ due_day: 31, created_on: '2027-02-10' }))).toEqual({ first: '2027-02-28', cutoff: '2027-01-31' });
  });
});

describe('payoff inputs', () => {
  it('counts about 26 biweekly payments a year', () => {
    expect(monthlyRequiredCents(E, biweekly(), '2027-01-05')).toBe(Math.ceil((250_00 * 365) / 12 / 14));
    expect(monthlyRequiredCents(E, debt(), '2027-01-05')).toBe(50_00);
  });

  it('gives the engine only the instalments still open', () => {
    expect(withInstalments(E, biweekly(), '2027-01-05', [pay(2, '2027-01-04', 250_00)]).instalments).toEqual([]);
    expect(withInstalments(E, biweekly(), '2027-01-05', []).instalments).toEqual([{ date: '2027-01-08', amount_cents: 250_00 }]);
    expect(withInstalments(E, debt(), '2027-01-05', [])).not.toHaveProperty('instalments');
  });

  it('uses a promotional rate while it lasts', () => {
    const promo = debt({ terms: { accrual: 'daily', promo: { apr_bps: 0, ends_on: '2027-01-31' } } });
    expect(interestNow(E, promo, '2027-01-31')).toEqual({ apr_bps: 0, monthly_cents: 0 });
    expect(interestNow(E, promo, '2027-02-01')).toEqual({ apr_bps: 1200, monthly_cents: 10_00 });
  });
});

it('reports a missing engine without leaking its path', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(() => loadEngine({ api_dir: '/nonexistent/debtmanager' })).toThrow('debtmanager_engine_unavailable');
  expect(() => loadEngine({})).toThrow('api_dir_not_configured');
  log.mockRestore();
});
