import { dueRows, interestNow, loadEngine, monthlyRequiredCents, withInstalments } from "./engine.js";

// DebtManager has more than one account and they use different currencies,
// so every insight is scoped to the configured owner instead of summed.
// Totals are in the owner's home currency, and days are in their timezone.
async function owner(pool, appCfg) {
  if (!appCfg.owner_email) throw new Error("owner_email_not_configured");
  const { rows } = await pool.query(
    `SELECT id, currency, (now() AT TIME ZONE COALESCE(timezone, 'UTC'))::date::text AS today
       FROM users WHERE lower(email) = lower($1)`,
    [appCfg.owner_email],
  );
  if (!rows[0]) throw new Error("owner_not_found");
  return rows[0];
}

/**
 * Active debts twice: `own` in their own currency, which is where a minimum is
 * paid or not, and `debts` in the home currency. A debt with no recorded rate
 * can't be added up, so it is only in `own` and its currency is in `missing`.
 */
async function activeDebts(pool, me, E) {
  const [{ rows }, { rows: rates }] = await Promise.all([
    pool.query(
      `SELECT d.id::int, d.name, d.kind, d.active, d.currency,
              d.balance_cents::float8, d.apr_bps::float8, d.min_payment_cents::float8,
              d.credit_limit_cents::float8, d.due_day, t.terms,
              (d.created_at AT TIME ZONE COALESCE(u.timezone, 'UTC'))::date::text AS created_on
         FROM debts d JOIN users u ON u.id = d.user_id LEFT JOIN debt_terms t ON t.debt_id = d.id
        WHERE d.user_id = $1 AND d.active
        ORDER BY d.created_at, d.id`,
      [me.id],
    ),
    pool.query(
      `SELECT base, quote, rate_on::text AS rate_on, rate::text AS rate, source FROM exchange_rates WHERE user_id = $1`,
      [me.id],
    ),
  ]);
  const toHome = (debts) => E.debtsIn(debts, me.currency, rates.map((r) => ({ ...r, rate: E.parseRate(r.rate) })), me.today);
  const { debts, leftOut } = toHome(rows);
  return { own: rows, debts, toHome, missing: currencies(leftOut.filter((d) => d.balance_cents > 0)) };
}

const currencies = (rows) => [...new Set(rows.map((r) => r.currency))].sort();

/** Every payment up to today, in the debt's own currency. */
async function recordedPayments(pool, me) {
  const { rows } = await pool.query(
    `SELECT p.debt_id::int, p.paid_on::text AS paid_on, p.amount_cents::float8
       FROM payments p JOIN debts d ON d.id = p.debt_id
      WHERE d.user_id = $1 AND d.active AND p.paid_on <= $2::date`,
    [me.id, me.today],
  );
  return rows;
}

/** Payments and charges in the home currency, valued the way DebtManager does. */
const ENTRIES = `entries AS (
       SELECT 'payment' AS kind, p.debt_id, p.paid_on AS day, d.currency,
              entry_value(d.user_id, 'payment', p.id, d.currency, $2, p.amount_cents, p.paid_on, FALSE) AS cents
         FROM payments p JOIN debts d ON d.id = p.debt_id WHERE d.user_id = $1
       UNION ALL
       SELECT 'charge', c.debt_id, c.charged_on, d.currency,
              entry_value(d.user_id, 'charge', c.id, d.currency, $2, c.amount_cents, c.charged_on, FALSE)
         FROM charges c JOIN debts d ON d.id = c.debt_id WHERE d.user_id = $1
     )`;

/** Payments and new charges per calendar month, oldest first, current month last. */
async function monthlyFlows(pool, me, months) {
  const { rows } = await pool.query(
    `WITH ${ENTRIES}, months AS (
       SELECT generate_series(
                date_trunc('month', $3::date) - ($4::int - 1) * INTERVAL '1 month',
                date_trunc('month', $3::date),
                INTERVAL '1 month')::date AS m
     )
     SELECT to_char(m, 'YYYY-MM') AS month,
            COALESCE(SUM(e.cents) FILTER (WHERE e.kind = 'payment'), 0)::float8 AS paid_cents,
            COALESCE(SUM(e.cents) FILTER (WHERE e.kind = 'charge'), 0)::float8 AS charged_cents,
            COALESCE(array_agg(DISTINCT e.currency) FILTER (WHERE e.day IS NOT NULL AND e.cents IS NULL), '{}') AS missing
       FROM months LEFT JOIN entries e ON e.day >= m AND e.day < m + INTERVAL '1 month'
      GROUP BY m ORDER BY m`,
    [me.id, me.currency, me.today, months],
  );
  return rows;
}

const missingIn = (rows) => [...new Set(rows.flatMap((r) => r.missing))].sort();

/** What each debt was paid and charged this month, which the plan engine takes off this month's budget. */
async function monthToDate(pool, me) {
  const { rows } = await pool.query(
    `WITH ${ENTRIES}
     SELECT debt_id::int AS id,
            COALESCE(SUM(cents) FILTER (WHERE kind = 'payment'), 0)::float8 AS paid,
            COALESCE(SUM(cents) FILTER (WHERE kind = 'charge'), 0)::float8 AS charged
       FROM entries WHERE day >= date_trunc('month', $3::date) AND day <= $3::date GROUP BY debt_id`,
    [me.id, me.currency, me.today],
  );
  return new Map(rows.map((r) => [r.id, r]));
}

const monthIndex = (key) => Number(key.slice(0, 4)) * 12 + Number(key.slice(5, 7));
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** A payoff at `budgetCents` a month, highest rate first, or null when there is nothing to project. */
function projection(E, debts, budgetCents, today) {
  if (!debts.length || budgetCents <= 0) return null;
  const [year, month, day] = today.split("-").map(Number);
  const { plan, debtFreeDate } = E.project({ debts, budgetCents, strategy: "avalanche", today: { year, month, day } });
  return {
    plan,
    debt_free_month: debtFreeDate?.slice(0, 7) ?? null,
    months_left: debtFreeDate ? monthIndex(debtFreeDate) - monthIndex(today) : null,
    interest_cents: plan.paidOff ? plan.totalInterestCents : null,
  };
}

async function payoffModel(pool, me, E) {
  const [{ own, toHome, missing }, flows, payments, month] = await Promise.all([
    activeDebts(pool, me, E),
    monthlyFlows(pool, me, 4),
    recordedPayments(pool, me),
    monthToDate(pool, me),
  ]);
  // Instalments are settled in the debt's own currency, before it is converted.
  const { debts } = toHome(own.map((d) => withInstalments(E, d, me.today, payments.filter((p) => p.debt_id === d.id))));
  const owing = debts.filter((d) => d.balance_cents > 0).map((d) => ({
    ...d, month_paid_cents: month.get(d.id)?.paid ?? 0, month_charged_cents: month.get(d.id)?.charged ?? 0,
  }));
  // Pace = what actually went against debt in the last three full months.
  const full = flows.slice(0, 3);
  const paidAvg = avg(full.map((f) => f.paid_cents));
  const chargedAvg = avg(full.map((f) => f.charged_cents));
  const paceCents = Math.round(paidAvg - chargedAvg);
  const minOnlyCents = owing.reduce((s, d) => s + monthlyRequiredCents(E, d, me.today), 0);
  // Without every debt, a payoff would come too soon. Say what to fix instead.
  const at = (budget) => (missing.length ? null : projection(E, owing, budget, me.today));
  return {
    debts: owing, paidAvg, chargedAvg, paceCents, minOnlyCents, plan: at(paceCents), minOnly: at(minOnlyCents),
    unpriced: missing, missing: [...new Set([...missing, ...missingIn(flows)])].sort(),
  };
}

export async function payoff(pool, appCfg) {
  const E = loadEngine(appCfg);
  const me = await owner(pool, appCfg);
  const m = await payoffModel(pool, me, E);
  const rated = m.debts.map((d) => ({ name: d.name, ...interestNow(E, d, me.today) }));
  const target = [...rated].sort((a, b) => b.apr_bps - a.apr_bps)[0];
  const debtFree = !m.debts.length && !m.unpriced.length;
  const done = m.plan?.plan.paidOff === true;

  let reason = null;
  if (debtFree) reason = "debt_free";
  else if (m.unpriced.length) reason = "missing_rate";
  else if (m.paceCents <= 0) reason = "charging_more_than_paying";
  else if (!done) reason = "interest_exceeds_pace";

  return {
    currency: me.currency,
    missing: m.missing,
    total_balance_cents: m.debts.reduce((s, d) => s + d.balance_cents, 0),
    monthly_interest_cents: Math.round(rated.reduce((s, d) => s + d.monthly_cents, 0)),
    pace_cents: m.paceCents,
    paid_avg_cents: Math.round(m.paidAvg),
    charged_avg_cents: Math.round(m.chargedAvg),
    on_track: debtFree || done,
    reason,
    debt_free_month: m.plan?.debt_free_month ?? null,
    months_left: m.plan?.months_left ?? null,
    interest_remaining_cents: m.plan?.interest_cents ?? null,
    min_only: {
      monthly_cents: m.minOnlyCents,
      debt_free_month: m.minOnly?.debt_free_month ?? null,
      interest_cents: m.minOnly?.interest_cents ?? null,
    },
    next_target: target ? { name: target.name, apr_bps: target.apr_bps } : null,
  };
}

export async function interest(pool, appCfg) {
  const E = loadEngine(appCfg);
  const me = await owner(pool, appCfg);
  const { debts, missing } = await activeDebts(pool, me, E);
  const rows = debts
    .filter((d) => d.balance_cents > 0)
    .map((d) => {
      const now = interestNow(E, d, me.today);
      return { name: d.name, kind: d.kind, balance_cents: d.balance_cents, apr_bps: now.apr_bps, monthly_cents: Math.round(now.monthly_cents) };
    })
    .sort((a, b) => b.monthly_cents - a.monthly_cents);
  const monthly = rows.reduce((s, r) => s + r.monthly_cents, 0);
  return {
    currency: me.currency,
    missing,
    monthly_cents: monthly,
    daily_cents: Math.round((monthly * 12) / 365),
    yearly_cents: monthly * 12,
    debts: rows,
  };
}

export async function paidVsCharged(pool, appCfg, params) {
  const me = await owner(pool, appCfg);
  const months = { "6m": 6, "12m": 12 }[params.period] || 12;
  const flows = await monthlyFlows(pool, me, months);
  // Months before the first recorded payment or charge are just empty bars.
  const firstActive = flows.findIndex((f) => f.paid_cents || f.charged_cents);
  return {
    currency: me.currency,
    missing: missingIn(flows),
    months: flows.slice(Math.max(0, firstActive)).map((f) => ({
      month: f.month,
      paid_cents: f.paid_cents,
      charged_cents: f.charged_cents,
      net_cents: f.paid_cents - f.charged_cents,
    })),
  };
}

export async function balanceTrend(pool, appCfg, params) {
  const E = loadEngine(appCfg);
  const me = await owner(pool, appCfg);
  const days = { "90d": 90, "180d": 180, "1y": 365, all: 36500 }[params.period] || 365;
  const [{ rows: history }, { rows: added }, model] = await Promise.all([
    // A day can hold rows for only some debts, so each debt carries its latest
    // balance forward. A deleted debt's rows count on their own day only.
    pool.query(
      `WITH s AS (SELECT * FROM debt_balance_snapshots WHERE user_id = $1),
       days AS (SELECT DISTINCT snapshot_date AS day FROM s WHERE snapshot_date >= $3::date - $4::int),
       owed AS (
         SELECT days.day, last.currency, last.balance_cents
           FROM days CROSS JOIN (SELECT DISTINCT debt_id FROM s WHERE debt_id IS NOT NULL) d
           CROSS JOIN LATERAL (
             SELECT x.currency, x.balance_cents FROM s x
              WHERE x.debt_id = d.debt_id AND x.snapshot_date <= days.day
              ORDER BY x.snapshot_date DESC LIMIT 1) last
         UNION ALL
         SELECT days.day, s.currency, s.balance_cents FROM days JOIN s ON s.snapshot_date = days.day WHERE s.debt_id IS NULL
       ),
       valued AS (
         SELECT day, currency, exchange_on($1, currency, $2, SUM(balance_cents)::bigint, day) AS cents FROM owed GROUP BY day, currency
       )
       SELECT to_char(day, 'YYYY-MM-DD') AS t, COALESCE(SUM(cents), 0)::float8 AS balance_cents,
              COALESCE(array_agg(currency) FILTER (WHERE cents IS NULL), '{}') AS missing
         FROM valued GROUP BY day ORDER BY day`,
      [me.id, me.currency, me.today, days],
    ),
    // A debt appearing shows up as a cliff in the line; label it.
    pool.query(
      `SELECT DISTINCT ON (s.debt_id) to_char(s.snapshot_date, 'YYYY-MM-DD') AS t,
              s.debt_name AS name, s.currency, s.balance_cents::float8 AS balance_cents
         FROM debt_balance_snapshots s
        WHERE s.user_id = $1
        ORDER BY s.debt_id, s.snapshot_date`,
      [me.id],
    ),
    payoffModel(pool, me, E),
  ]);
  // Debts entered while first setting up the app aren't news; only label ones
  // that arrive a month after tracking began.
  const settled = history[0] ? new Date(new Date(history[0].t).getTime() + 30 * 86400000).toISOString().slice(0, 10) : null;
  const events = added
    .filter((a) => settled && a.t > settled && a.balance_cents > 0)
    .map((a) => ({ t: a.t, label: `${a.name} added`, currency: a.currency, balance_cents: a.balance_cents }))
    .sort((a, b) => a.t.localeCompare(b.t));
  const peak = history.reduce((p, h) => (!p || h.balance_cents > p.balance_cents ? h : p), null);

  // Monthly projection points continue the line from today until zero: each is
  // the balance at the end of its plan month, the same months the debt-free
  // date counts.
  const projection = [];
  if (model.plan?.plan.paidOff && history.length) {
    const { t, balance_cents } = history[history.length - 1];
    projection.push({ t, balance_cents });
    for (const mo of model.plan.plan.months) {
      const [y, m] = mo.month_key.split("-").map(Number);
      projection.push({
        t: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10),
        balance_cents: Object.values(mo.balances).reduce((s, cents) => s + cents, 0),
      });
    }
  }
  return {
    currency: me.currency,
    missing: [...new Set([...missingIn(history), ...model.unpriced])].sort(),
    history: history.map(({ t, balance_cents }) => ({ t, balance_cents })),
    events, projection, peak: peak && { t: peak.t, balance_cents: peak.balance_cents },
  };
}

export async function utilization(pool, appCfg) {
  const E = loadEngine(appCfg);
  const me = await owner(pool, appCfg);
  const { own, debts } = await activeDebts(pool, me, E);
  const limited = (d) => d.credit_limit_cents > 0;
  const lines = debts.filter(limited);
  const balance = lines.reduce((s, d) => s + d.balance_cents, 0);
  const limit = lines.reduce((s, d) => s + d.credit_limit_cents, 0);
  return {
    currency: me.currency,
    missing: currencies(own.filter((d) => limited(d) && !lines.some((l) => l.id === d.id))),
    overall_pct: limit ? (balance / limit) * 100 : null,
    balance_cents: balance,
    limit_cents: limit,
    lines: own
      .filter(limited)
      .map((d) => ({
        name: d.name,
        kind: d.kind,
        currency: d.currency,
        balance_cents: d.balance_cents,
        limit_cents: d.credit_limit_cents,
        pct: (d.balance_cents / d.credit_limit_cents) * 100,
      }))
      .sort((a, b) => b.pct - a.pct),
  };
}

export async function cashflow(pool, appCfg, params) {
  const me = await owner(pool, appCfg);
  const months = { "6m": 6, "12m": 12 }[params.period] || 12;
  const { rows } = await pool.query(
    `WITH ${ENTRIES}, b AS (
       SELECT id, year, month, income_cents FROM budgets
        WHERE user_id = $1
          AND make_date(year, month, 1) > date_trunc('month', $3::date) - $4::int * INTERVAL '1 month'
     ),
     inc AS (
       SELECT b.year, b.month,
              COALESCE(SUM(i.amount_cents), 0)::float8 AS received,
              MAX(b.income_cents)::float8 AS planned
         FROM b LEFT JOIN budget_incomes i ON i.budget_id = b.id
        GROUP BY b.year, b.month
     ),
     -- Same month model as DebtManager (backend/src/utils/debtFlows.js): a
     -- purchase counts when made, cash or card, so living is every expense not
     -- synced from a payment; a payment only counts for what it paid down
     -- beyond new charges. Counting payment rows as payoff spent each card
     -- purchase twice: once in living, again in the payment that cleared it.
     exp AS (
       SELECT b.year, b.month,
              COALESCE(SUM(e.amount_cents) FILTER (WHERE e.payment_id IS NULL), 0)::float8 AS living
         FROM b JOIN budget_categories c ON c.budget_id = b.id
         JOIN budget_expenses e ON e.budget_category_id = c.id
        GROUP BY b.year, b.month
     ),
     flows AS (
       SELECT b.year, b.month,
              COALESCE(SUM(e.cents) FILTER (WHERE e.kind = 'payment'), 0)::float8 AS paid,
              COALESCE(SUM(e.cents) FILTER (WHERE e.kind = 'charge'), 0)::float8 AS charged,
              array_agg(DISTINCT e.currency) FILTER (WHERE e.day IS NOT NULL AND e.cents IS NULL) AS missing
         FROM b LEFT JOIN entries e ON e.day >= make_date(b.year, b.month, 1)
                                   AND e.day < make_date(b.year, b.month, 1) + INTERVAL '1 month'
        GROUP BY b.year, b.month
     )
     SELECT to_char(make_date(inc.year, inc.month, 1), 'YYYY-MM') AS month,
            CASE WHEN inc.received > 0 THEN inc.received ELSE inc.planned END AS income_cents,
            COALESCE(exp.living, 0) AS living_cents,
            GREATEST(0, COALESCE(flows.paid, 0) - COALESCE(flows.charged, 0)) AS payoff_cents,
            COALESCE(flows.missing, '{}') AS missing
       FROM inc LEFT JOIN exp USING (year, month) LEFT JOIN flows USING (year, month)
      ORDER BY inc.year, inc.month`,
    [me.id, me.currency, me.today, months],
  );
  return {
    currency: me.currency,
    missing: missingIn(rows),
    months: rows.map(({ missing, ...r }) => ({
      ...r,
      left_cents: r.income_cents - r.living_cents - r.payoff_cents,
      savings_rate_pct: r.income_cents > 0 ? ((r.income_cents - r.living_cents) / r.income_cents) * 100 : null,
    })),
  };
}

export async function categoryMovers(pool, appCfg) {
  const me = await owner(pool, appCfg);
  // Month-to-date vs the same days of the previous three months, so the 3rd
  // of the month isn't compared against three full months.
  const { rows } = await pool.query(
    `WITH spend AS (
       SELECT c.name AS category, e.spent_on, e.amount_cents
         FROM budget_expenses e
         JOIN budget_categories c ON c.id = e.budget_category_id
         JOIN budgets b ON b.id = c.budget_id
        WHERE b.user_id = $1 AND NOT c.is_debt_payoff AND e.payment_id IS NULL
          AND e.spent_on >= date_trunc('month', $2::date) - INTERVAL '3 months'
          AND EXTRACT(DAY FROM e.spent_on) <= EXTRACT(DAY FROM $2::date)
     )
     SELECT category,
            COALESCE(SUM(amount_cents) FILTER (WHERE spent_on >= date_trunc('month', $2::date)), 0)::float8 AS mtd_cents,
            (COALESCE(SUM(amount_cents) FILTER (WHERE spent_on < date_trunc('month', $2::date)), 0) / 3.0)::float8 AS baseline_cents
       FROM spend GROUP BY category`,
    [me.id, me.today],
  );
  const cats = rows
    .map((r) => ({ ...r, delta_cents: r.mtd_cents - r.baseline_cents }))
    .filter((r) => r.mtd_cents > 0 || r.baseline_cents > 0)
    .sort((a, b) => b.delta_cents - a.delta_cents);
  const mtd = cats.reduce((s, r) => s + r.mtd_cents, 0);
  const baseline = cats.reduce((s, r) => s + r.baseline_cents, 0);
  return {
    currency: me.currency,
    day_of_month: Number(me.today.slice(8)),
    mtd_cents: mtd,
    baseline_cents: baseline,
    categories: cats,
  };
}

export async function billsDue(pool, appCfg, params) {
  const E = loadEngine(appCfg);
  const me = await owner(pool, appCfg);
  const horizon = Number(params.days) || 14;
  const [{ own }, payments] = await Promise.all([activeDebts(pool, me, E), recordedPayments(pool, me)]);
  return { currency: me.currency, horizon_days: horizon, bills: dueRows(E, own, payments, me.today, horizon) };
}

export async function jobs(pool) {
  const { rows } = await pool.query(
    `SELECT MAX(sent_at) AS last_reminder FROM reminder_log`,
  );
  return { label: "last reminder email", last_at: rows[0].last_reminder, attention: 0 };
}

export async function attention({ pool, cfg, settle, item }) {
  const out = [];
  const tasks = [];
  tasks.push(
    settle(billsDue(pool, cfg, { days: "7" })).then((r) => {
      if (r.e) out.push(item("debtmanager", "warn", "Couldn’t check debt payments", `Debtmanager · ${r.e}`));
      for (const b of r.v?.bills ?? []) {
        if (b.covered) continue;
        const when = b.overdue ? "overdue" : b.days_until === 0 ? "today" : b.days_until === 1 ? "tomorrow" : `in ${b.days_until} days`;
        out.push(item("debtmanager", b.days_until <= 3 ? "bad" : "warn", `${b.name} payment ${b.overdue ? when : `due ${when}`}`, "Debtmanager bill",
          { cents: b.remaining_cents, currency: b.currency }));
      }
    }),
    settle(paidVsCharged(pool, cfg, { period: "6m" })).then((r) => {
      const m = r.v?.months.at(-1);
      // Only meaningful once the month has some activity on both sides.
      if (m && m.charged_cents > 0 && m.net_cents < 0) {
        out.push(item("debtmanager", "warn", "Charged more than paid this month", "Debtmanager",
          { cents: -m.net_cents, currency: r.v.currency }));
      }
    }),
  );
  await Promise.all(tasks);
  return out;
}

export async function week({ pool, cfg, settle }) {
  const events = [];
  const tasks = [];
  tasks.push(
    settle(billsDue(pool, cfg, { days: "7" })).then((r) => {
      for (const b of r.v?.bills ?? []) {
        if (b.overdue) continue;
        events.push({
          app: "debtmanager",
          kind: "bill",
          at: `${b.due_date}T12:00:00`,
          all_day: true,
          title: `${b.name} payment`,
          detail: b.covered ? "covered" : "minimum due",
          amount: { cents: b.min_payment_cents, currency: b.currency },
          done: b.covered,
        });
      }
    }),
  );
  await Promise.all(tasks);
  return events;
}

export async function pulse(pool, appCfg) {
  const [p, flows] = await Promise.all([
    payoff(pool, appCfg),
    paidVsCharged(pool, appCfg, { period: "6m" }),
  ]);
  const m = flows.months.at(-1);
  return {
    slug: "debtmanager",
    currency: p.currency,
    debt_free_month: p.debt_free_month,
    on_track: p.on_track,
    reason: p.reason,
    owed_cents: p.total_balance_cents,
    interest_cents: p.monthly_interest_cents,
    net_this_month_cents: m?.net_cents ?? 0,
  };
}
