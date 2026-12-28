import { query } from "./db.js";

const BATCH = 50000;

// Move, never copy then delete. Each statement exposes either the original
// samples or their contribution to the hourly total, even during a backfill.
export async function compactHistory() {
  // Accumulate the decimal representation so regrouping a money series
  // does not introduce floating-point rounding errors across batches.
  let moved = 0;
  for (;;) {
    const { rows: [result] } = await query(
      `WITH batch AS (
         SELECT ctid FROM metric_samples
          WHERE taken_at < date_trunc('hour', now(), 'UTC') - interval '168 hours'
          LIMIT $1 FOR UPDATE SKIP LOCKED
       ), removed AS (
         DELETE FROM metric_samples s USING batch b WHERE s.ctid = b.ctid
         RETURNING s.app_slug, s.metric, s.taken_at, s.value
       ), merged AS (
         INSERT INTO metric_hourly AS h
           (app_slug, metric, hour_start, sample_count, value_sum, value_min, value_max)
         SELECT app_slug, metric, date_trunc('hour', taken_at, 'UTC'),
                count(*), sum(value::text::numeric), min(value), max(value)
           FROM removed
          GROUP BY 1, 2, 3 ORDER BY 1, 2, 3
         ON CONFLICT (app_slug, metric, hour_start) DO UPDATE SET
           sample_count = h.sample_count + excluded.sample_count,
           value_sum = h.value_sum + excluded.value_sum,
           value_min = least(h.value_min, excluded.value_min),
           value_max = greatest(h.value_max, excluded.value_max)
       )
       SELECT count(*)::int AS moved FROM removed`, [BATCH]);
    moved += result.moved;
    if (result.moved < BATCH) break;
  }
  const expired = await query(
    "DELETE FROM metric_hourly WHERE hour_start < date_trunc('hour', now(), 'UTC') - interval '8760 hours'",
  );
  return { moved, expired: expired.rowCount };
}

const ranges = new Map([["24h", 24], ["7d", 168], ["30d", 720], ["90d", 2160], ["365d", 8760]]);

export async function uptimeHistory(slug, range) {
  const hours = ranges.get(range) ?? 168;
  // Long views include the entire oldest hour. Use the same boundaries for
  // raw and compacted data so running the job never changes a chart.
  const hourly = hours > 168;
  const { rows } = await query(
    `WITH bounds AS (
       SELECT ${hourly ? "date_trunc('hour', now(), 'UTC')" : "now()"} - $2::int * interval '1 hour' AS start_at,
              now() AS end_at
     ), samples AS (
       SELECT ${hourly ? "date_trunc('hour', taken_at, 'UTC')" : "taken_at"} AS at,
              value AS total, 1 AS n
         FROM metric_samples, bounds
        WHERE app_slug = $1 AND metric = 'health_ok' AND taken_at >= start_at AND taken_at < end_at
       ${hourly ? `UNION ALL
       SELECT hour_start, value_sum::float8, sample_count
         FROM metric_hourly, bounds
        WHERE app_slug = $1 AND metric = 'health_ok' AND hour_start >= start_at AND hour_start < end_at` : ""}
     ), groups AS (
       SELECT width_bucket(extract(epoch FROM at), extract(epoch FROM start_at),
                           extract(epoch FROM end_at), 48) AS bucket,
              sum(total) / sum(n)::float8 AS ratio, sum(n)::int AS samples
         FROM samples, bounds GROUP BY 1
     )
     SELECT g AS bucket, ratio, coalesce(samples, 0) AS samples
       FROM generate_series(1, 48) g LEFT JOIN groups ON bucket = g ORDER BY g`,
    [slug, hours],
  );
  return { hours, buckets: rows };
}
