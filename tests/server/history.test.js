import { expect, it } from 'vitest';
import { dbPool } from '@server/db.js';
import { compactHistory, uptimeHistory } from '@server/history.js';

it('keeps short views raw and preserves weighted long views across repeated compaction', async () => {
  await dbPool.query(`
    INSERT INTO metric_samples (app_slug, metric, value, taken_at)
    SELECT 'one', 'health_ok', 1, now() - interval '10 days' FROM generate_series(1, 9)
    UNION ALL SELECT 'one', 'health_ok', 0, now() - interval '10 days 2 hours'
    UNION ALL SELECT 'one', 'health_ok', 0, now() - interval '1 hour'
    UNION ALL SELECT 'two', 'health_ok', 0, now() - interval '10 days'
    UNION ALL SELECT 'one', 'other', 42, now() - interval '10 days'
    UNION ALL SELECT 'one', 'health_ok', 0, now() - interval '200 days'`);
  const before = await uptimeHistory('one', '90d');
  expect(await compactHistory()).toEqual({ moved: 13, expired: 0 });
  expect(await compactHistory()).toEqual({ moved: 0, expired: 0 });
  expect(await uptimeHistory('one', '90d')).toEqual(before);
  const count = range => uptimeHistory('one', range).then(r => r.buckets.reduce((n,b) => n + b.samples, 0));
  expect(await count('7d')).toBe(1);
  expect(await count('30d')).toBe(11);
  expect(await count('365d')).toBe(12);
  expect(before.buckets).toHaveLength(48);
  expect(before.buckets).toContainEqual(expect.objectContaining({ samples: 0, ratio: null }));
  expect(before.buckets.reduce((n,b) => n + b.samples * (b.ratio ?? 0), 0)).toBeCloseTo(9);
});

it('merges late samples into their original UTC hour and expires only old hours', async () => {
  await dbPool.query(`INSERT INTO metric_samples VALUES
    ('one', 'gauge', 4, now() - interval '9 days'),
    ('one', 'gauge', 1, now() - interval '370 days')`);
  expect(await compactHistory()).toEqual({ moved: 2, expired: 1 });
  await dbPool.query(`INSERT INTO metric_samples SELECT app_slug, metric, v, hour_start + interval '15 minutes'
    FROM metric_hourly CROSS JOIN (VALUES(-2), (7)) values_to_add(v)`);
  expect(await compactHistory()).toEqual({ moved: 2, expired: 0 });
  const { rows } = await dbPool.query(`SELECT sample_count::int, value_sum, value_min, value_max FROM metric_hourly`);
  expect(rows).toEqual([{sample_count: 3, value_sum: '9', value_min: -2, value_max: 7}]);
});

it('rolls back raw deletions if the summary write fails', async () => {
  await dbPool.query("INSERT INTO metric_samples VALUES ('one','other',1,now() - interval '10 days')");
  await dbPool.query('ALTER TABLE metric_hourly ADD CONSTRAINT test_reject CHECK (false)');
  try {
    await expect(compactHistory()).rejects.toMatchObject({ code: '23514' });
    expect((await dbPool.query('SELECT * FROM metric_samples')).rowCount).toBe(1);
  } finally {
    await dbPool.query('ALTER TABLE metric_hourly DROP CONSTRAINT test_reject');
  }
});

it('preserves decimal totals when a bucket spans multiple writes', async () => {
  await dbPool.query("INSERT INTO metric_samples VALUES ('one','amount',0.1,now() - interval '20 days')");
  await compactHistory();
  await dbPool.query('INSERT INTO metric_samples SELECT app_slug, metric, 0.2, hour_start FROM metric_hourly');
  await compactHistory();
  expect((await dbPool.query('SELECT value_sum FROM metric_hourly')).rows).toEqual([{ value_sum: '0.3' }]);
});
