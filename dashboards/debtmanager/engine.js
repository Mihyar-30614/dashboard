// DebtManager's own forecast and repayment rules, read from its live release so
// the widgets can't drift from the app. Everything here is a pure function.
// A new release is picked up when this process restarts.
import { createRequire } from "node:module";
import path from "node:path";

let loaded;

export function loadEngine(appCfg) {
  if (!appCfg.api_dir) throw new Error("api_dir_not_configured");
  if (loaded?.dir === appCfg.api_dir) return loaded.engine;
  const require = createRequire(path.join(appCfg.api_dir, "package.json"));
  let engine;
  try {
    engine = { ...require("@debtmanager/financial-engine"), project: require("./src/forecast/index.js").project };
  } catch (err) {
    console.error("DebtManager engine failed to load", err.message);
    throw new Error("debtmanager_engine_unavailable");
  }
  loaded = { dir: appCfg.api_dir, engine };
  return engine;
}

const pad = (n) => String(n).padStart(2, "0");
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const dueIn = (y, m, day) => {
  const d = new Date(Date.UTC(y, m - 1, 1));
  const [year, month] = [d.getUTCFullYear(), d.getUTCMonth() + 1];
  return `${year}-${pad(month)}-${pad(Math.min(Math.max(day, 1), lastDay(year, month)))}`;
};
const parts = (key) => key.split("-").map(Number);

export const addDays = (E, key, days) => E.dayToKey(E.keyToDay(key) + days);

/**
 * The first due a debt can owe, and the day its cycle opened. Payments after
 * that day count. Same rule as the app's calendar: a due that fell before the
 * debt was added isn't owed.
 */
export function firstCycle(E, debt) {
  const every = debt.terms?.every_days;
  if (every) return { first: debt.terms.next_due, cutoff: addDays(E, debt.terms.next_due, -every) };
  const [y, m] = parts(debt.created_on);
  let first = dueIn(y, m, debt.due_day);
  if (first < debt.created_on) first = dueIn(y, m + 1, debt.due_day);
  const [fy, fm] = parts(first);
  return { first, cutoff: dueIn(fy, fm - 1, debt.due_day) };
}

const schedule = (E, debt, today, through, payments) => {
  const { first, cutoff } = firstCycle(E, debt);
  return E.repaymentSchedule(debt, first, cutoff, today, through, payments);
};

/** What the plan engine needs to know a weekly or biweekly debt has already paid. */
export function withInstalments(E, debt, today, payments) {
  if (!debt.terms?.every_days || !(debt.balance_cents > 0)) return debt;
  const dues = schedule(E, debt, today, addDays(E, today, debt.terms.every_days), payments);
  return { ...debt, instalments: dues.filter((d) => d.remainingCents > 0).map((d) => ({ date: d.dateKey, amount_cents: d.remainingCents })) };
}

/** A typical month's required payment. */
export function monthlyRequiredCents(E, debt, today) {
  const every = debt.terms?.every_days;
  if (every) return Math.ceil((debt.terms.payment_cents * 365) / 12 / every);
  if (!debt.terms) return debt.min_payment_cents;
  const [next] = schedule(E, { ...debt, created_on: today }, today, addDays(E, today, 62), []);
  return next?.amountCents ?? debt.min_payment_cents;
}

/** The yearly rate in force today, and the interest it adds in a month. */
export function interestNow(E, debt, today) {
  const dated = { ...debt, terms: debt.terms ?? { accrual: "monthly" } };
  const day = E.keyToDay(today);
  return { apr_bps: E.rateOn(dated, day), monthly_cents: (debt.balance_cents * E.nominalBps(dated, day)) / 10000 / 12 };
}

/** Dues within `horizon` days, plus one line per debt for whatever is already late. */
export function dueRows(E, debts, payments, today, horizon) {
  const rows = [];
  for (const debt of debts) {
    if (!(debt.balance_cents > 0)) continue;
    const dues = schedule(E, debt, today, addDays(E, today, horizon), payments.filter((p) => p.debt_id === debt.id));
    const row = (due, amount, remaining) => ({
      name: debt.name,
      currency: debt.currency,
      due_date: due,
      days_until: E.keyToDay(due) - E.keyToDay(today),
      overdue: due < today,
      min_payment_cents: amount,
      paid_this_cycle_cents: amount - remaining,
      remaining_cents: remaining,
      covered: remaining === 0,
    });
    const late = dues.filter((d) => d.dateKey < today && d.remainingCents > 0);
    const sum = (key) => late.reduce((s, d) => s + d[key], 0);
    if (late.length) rows.push(row(late[0].dateKey, sum("amountCents"), sum("remainingCents")));
    for (const d of dues) if (d.dateKey >= today) rows.push(row(d.dateKey, d.amountCents, d.remainingCents));
  }
  return rows.sort((a, b) => a.days_until - b.days_until || a.name.localeCompare(b.name));
}
