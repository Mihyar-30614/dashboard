// Spending comes from purchase records, as in HoneyDoEh's own report, not from
// shopping items, which can be renamed or deleted after they are bought.
// line_total is unit_price x quantity rounded to cents, and purchased_on is a
// calendar day. Currencies are never converted, so only CAD counts. Receipt
// scans add tax lines; they count toward spend but are not "products" for
// price tracking.
const PURCHASED = `purchase_lines l JOIN purchases pu ON pu.id = l.purchase_id`;
const SPEND = `pu.currency = 'CAD' AND l.line_total IS NOT NULL
          AND pu.purchased_on < date_trunc('month', LOCALTIMESTAMP) + INTERVAL '1 month'`;

export async function spend(pool) {
  const [{ rows: [t] }, { rows: cats }] = await Promise.all([
    pool.query(
      `SELECT
         COALESCE(SUM(l.line_total) FILTER (WHERE pu.purchased_on >= date_trunc('month', LOCALTIMESTAMP)), 0)::float8 AS mtd,
         COALESCE(SUM(l.line_total) FILTER (WHERE pu.purchased_on >= date_trunc('month', LOCALTIMESTAMP) - INTERVAL '1 month'
                                              AND pu.purchased_on <= CURRENT_DATE - INTERVAL '1 month'), 0)::float8 AS last_month_same_day,
         COALESCE(SUM(l.line_total) FILTER (WHERE pu.purchased_on >= date_trunc('month', LOCALTIMESTAMP) - INTERVAL '1 month'
                                              AND pu.purchased_on < date_trunc('month', LOCALTIMESTAMP)), 0)::float8 AS last_month,
         (COALESCE(SUM(l.line_total) FILTER (WHERE pu.purchased_on >= date_trunc('month', LOCALTIMESTAMP) - INTERVAL '3 months'
                                               AND pu.purchased_on < date_trunc('month', LOCALTIMESTAMP)), 0) / 3.0)::float8 AS avg_3m,
         COUNT(*) FILTER (WHERE pu.purchased_on >= date_trunc('month', LOCALTIMESTAMP))::int AS items_mtd
         FROM ${PURCHASED} WHERE ${SPEND}`,
    ),
    pool.query(
      `SELECT l.category,
              SUM(l.line_total) FILTER (WHERE pu.purchased_on >= date_trunc('month', LOCALTIMESTAMP))::float8 AS mtd,
              (SUM(l.line_total) FILTER (WHERE pu.purchased_on < date_trunc('month', LOCALTIMESTAMP)) / 3.0)::float8 AS avg_3m
         FROM ${PURCHASED}
        WHERE ${SPEND} AND pu.purchased_on >= date_trunc('month', LOCALTIMESTAMP) - INTERVAL '3 months'
        GROUP BY 1 ORDER BY 2 DESC NULLS LAST`,
    ),
  ]);
  return {
    currency: "CAD",
    ...t,
    categories: cats.map((c) => ({ ...c, mtd: c.mtd || 0, avg_3m: c.avg_3m || 0 })),
  };
}

// Receipt lines that aren't products, or whose "price" isn't comparable.
const NOT_PRODUCTS = `lower(l.name) !~ '(tax|hst|gst|pst|deposit|discount|coupon|bag fee|fee$)'`;

export async function priceCreep(pool) {
  // Compare the average of the first two buys with the last two, so one odd
  // receipt doesn't swing the result. Changes beyond +150% / -60% are almost
  // always a different size or brand under the same name, so they're dropped.
  const { rows } = await pool.query(
    `WITH buys AS (
       SELECT lower(trim(l.name)) AS key, l.name, l.unit_price AS unit,
              pu.purchased_on, l.created_at, l.id
         FROM ${PURCHASED}
        WHERE ${SPEND} AND l.unit_price > 0 AND l.category <> 'Tax' AND ${NOT_PRODUCTS}
          AND pu.purchased_on > LOCALTIMESTAMP - INTERVAL '18 months'
     ), ranked AS (
       SELECT key, name, unit, purchased_on,
              ROW_NUMBER() OVER (PARTITION BY key ORDER BY purchased_on, created_at, id) AS first_rank,
              ROW_NUMBER() OVER (PARTITION BY key ORDER BY purchased_on DESC, created_at DESC, id DESC) AS last_rank,
              COUNT(*) OVER (PARTITION BY key) AS n
         FROM buys
     )
     SELECT MAX(name) FILTER (WHERE last_rank = 1) AS name,
            AVG(unit) FILTER (WHERE first_rank <= 2)::float8 AS first_price,
            AVG(unit) FILTER (WHERE last_rank <= 2)::float8 AS last_price,
            to_char(MIN(purchased_on), 'YYYY-MM-DD') AS first_at,
            to_char(MAX(purchased_on), 'YYYY-MM-DD') AS last_at,
            MAX(n)::int AS times
       FROM ranked WHERE n >= 4
      GROUP BY key`,
  );
  const items = rows
    .map((r) => ({ ...r, change_pct: ((r.last_price - r.first_price) / r.first_price) * 100 }))
    .filter((r) => Math.abs(r.change_pct) >= 1 && r.change_pct <= 150 && r.change_pct >= -60)
    .sort((a, b) => b.change_pct - a.change_pct);
  return { currency: "CAD", tracked: rows.length, items };
}

export async function todoFlow(pool) {
  const [{ rows: weeks }, { rows: [t] }] = await Promise.all([
    pool.query(
      `WITH weeks AS (
         SELECT generate_series(date_trunc('week', NOW()) - INTERVAL '7 weeks',
                                date_trunc('week', NOW()), INTERVAL '1 week') AS w
       )
       SELECT to_char(w, 'YYYY-MM-DD') AS week,
              (SELECT COUNT(*) FROM todos WHERE created_at >= w AND created_at < w + INTERVAL '1 week')::int AS created,
              (SELECT COUNT(*) FROM todos WHERE status = 'done' AND completed_at >= w AND completed_at < w + INTERVAL '1 week')::int AS completed
         FROM weeks ORDER BY w`,
    ),
    pool.query(
      `SELECT COUNT(*) FILTER (WHERE t.status <> 'done')::int AS open,
              COUNT(*) FILTER (WHERE t.status <> 'done' AND t.due_at < NOW())::int AS overdue,
              COUNT(*) FILTER (WHERE t.status <> 'done' AND t.due_at >= NOW() AND t.due_at < NOW() + INTERVAL '7 days')::int AS due_week,
              COUNT(*) FILTER (WHERE t.status <> 'done' AND t.priority = 'high')::int AS open_high,
              (PERCENTILE_CONT(0.5) WITHIN GROUP (
                 ORDER BY EXTRACT(EPOCH FROM (t.completed_at - t.created_at)) / 86400
               ) FILTER (WHERE t.status = 'done' AND t.completed_at > NOW() - INTERVAL '90 days'))::float8 AS median_days
         FROM todos t
         JOIN projects p ON p.id = t.project_id
        WHERE NOT t.archived AND NOT p.archived AND p.deleted_at IS NULL`,
    ),
  ]);
  return { ...t, weeks };
}

export async function jobs(pool) {
  const { rows: [r] } = await pool.query(
    `SELECT COUNT(*) FILTER (WHERE status <> 'sent' AND created_at < NOW() - INTERVAL '15 minutes')::int AS stuck,
            MAX(sent_at) AS last_at
       FROM notification_outbox`,
  );
  return { label: "notifications stuck", value: r.stuck, last_at: r.last_at, attention: r.stuck };
}

export async function attention({ pool, cfg, settle, item }) {
  const out = [];
  const tasks = [];
  tasks.push(
    settle(todoFlow(pool)).then((r) => {
      if (r.v?.overdue) out.push(item("honeydoeh", "warn", `${r.v.overdue} overdue todo${r.v.overdue > 1 ? "s" : ""}`, "Honey Do Eh"));
    }),
    settle(jobs(pool)).then((r) => {
      if (r.v?.attention) out.push(item("honeydoeh", "bad", `${r.v.attention} notifications stuck sending`, "Honey Do Eh outbox"));
    }),
  );
  await Promise.all(tasks);
  return out;
}

export async function week({ pool, cfg, settle }) {
  const events = [];
  const tasks = [];
  tasks.push(
    settle(
      pool.query(
        `SELECT t.title, t.due_at AS at, t.priority
           FROM todos t JOIN projects p ON p.id = t.project_id
          WHERE t.status <> 'done' AND NOT t.archived AND NOT p.archived AND p.deleted_at IS NULL
            AND t.due_at BETWEEN NOW() AND NOW() + INTERVAL '7 days'`,
      ),
    ).then((r) => {
      for (const t of r.v?.rows ?? []) {
        events.push({ app: "honeydoeh", kind: "todo", at: t.at, title: t.title, detail: t.priority ? `${t.priority} priority` : null });
      }
    }),
  );
  await Promise.all(tasks);
  return events;
}

export async function pulse(pool, appCfg) {
  const [s, t, c] = await Promise.all([spend(pool), todoFlow(pool), priceCreep(pool)]);
  return {
    slug: "honeydoeh",
    currency: s.currency,
    spend_mtd: s.mtd,
    spend_vs_last: s.mtd - s.last_month_same_day,
    open_todos: t.open,
    overdue_todos: t.overdue,
    top_creep: c.items[0] ? { name: c.items[0].name, change_pct: c.items[0].change_pct } : null,
  };
}
