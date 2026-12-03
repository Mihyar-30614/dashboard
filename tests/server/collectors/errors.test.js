import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  matchesLog,
  normalizeMessage,
  parseTimestamp,
  summarizeErrors,
  _resetErrorsForTests,
} from '@server/collectors/errors.js';

const HOUR = 3_600_000;
const pad = (n) => String(n).padStart(2, '0');
// winston's timestamp format: server local time.
const stamp = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
const line = (t, message, level = 'error') => JSON.stringify({ level, message, timestamp: stamp(t), service: 'x' });

describe('matchesLog', () => {
  it('accepts daily, split, gzipped and legacy error logs', () => {
    for (const name of ['error.log', 'error1.log', 'error-2026-12-03.log', 'error-2026-12-03.log.1', 'error-2026-12-01.log.gz', 'error-2026-12-01.log.2.gz']) {
      expect(matchesLog(name), name).toBe(true);
    }
  });
  it('rejects other logs and rotation bookkeeping', () => {
    for (const name of ['pm2-error.log', 'combined-2026-12-03.log', 'error.log.bak', '.error-retention.json', 'errors.log', 'exceptions-2026-12-03.log']) {
      expect(matchesLog(name), name).toBe(false);
    }
  });
});

describe('parseTimestamp and normalizeMessage', () => {
  it('reads winston local time and ISO', () => {
    expect(parseTimestamp('2026-12-03 09:30:00')).toBe(new Date(2026, 11, 3, 9, 30, 0).getTime());
    expect(parseTimestamp('2026-12-03T09:30:00.000Z')).toBe(Date.UTC(2026, 11, 3, 9, 30, 0));
    expect(parseTimestamp('nope')).toBeNull();
    expect(parseTimestamp(undefined)).toBeNull();
  });
  it('groups repeats that differ only by ids, numbers and emails', () => {
    const a = normalizeMessage('Email to pat@x.io failed for 3f2b8c1e-1d2a-4b3c-9d4e-5f6a7b8c9d0e after 3 tries');
    const b = normalizeMessage('Email to sam@y.ca failed for 00000000-1111-2222-3333-444444444444 after 12 tries');
    expect(a).toBe(b);
    expect(a).toBe('Email to <email> failed for <id> after N tries');
    expect(normalizeMessage('x'.repeat(500))).toHaveLength(140);
    expect(normalizeMessage(undefined)).toBe('(no message)');
  });
});

describe('summarizeErrors', () => {
  let dir;
  const now = new Date(2026, 11, 3, 15, 0, 0).getTime();
  const write = (name, lines, { gz = false, mtime = now } = {}) => {
    const file = path.join(dir, name);
    const body = lines.join('\n') + '\n';
    fs.writeFileSync(file, gz ? gzipSync(body) : body);
    fs.utimesSync(file, mtime / 1000, mtime / 1000);
  };

  beforeEach(() => {
    _resetErrorsForTests();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-errors-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('counts errors across daily, split, gzipped and legacy files by window', () => {
    write('error-2026-12-03.log', [
      line(now - 10 * 60_000, 'Job sync-7 failed'),
      line(now - 20 * 60_000, 'Job sync-8 failed'),
      line(now - 30 * 60_000, 'warn only', 'warn'),
      'not json',
      '',
    ]);
    write('error-2026-12-03.log.1', [line(now - 3 * HOUR, 'Job sync-9 failed')]);
    write('error-2026-12-01.log.gz', [line(now - 50 * HOUR, 'DB timeout')], { gz: true, mtime: now - 50 * HOUR });
    write('error.log', [line(now - 5 * 24 * HOUR, 'legacy boom'), line(now - 9 * 24 * HOUR, 'too old')], { mtime: now - 5 * 24 * HOUR });
    // Not error logs, and a file last written before the window: all ignored.
    write('pm2-error.log', [line(now - 60_000, 'pm2 noise')]);
    write('combined-2026-12-03.log', [line(now - 60_000, 'combined copy')]);
    write('error-2026-11-20.log', [line(now - 13 * 24 * HOUR, 'stale')], { mtime: now - 13 * 24 * HOUR });

    const r = summarizeErrors({ dir, prefix: 'error' }, { now });
    expect(r).toMatchObject({ last_hour: 2, last_24h: 3, last_7d: 5, top_window: '24h' });
    expect(r.days).toHaveLength(7);
    expect(r.days.reduce((a, b) => a + b, 0)).toBe(5);
    expect(r.days[6]).toBe(3); // today
    expect(r.days[4]).toBe(1); // Dec 1
    expect(r.days[1]).toBe(1); // Nov 28
    expect(r.top).toEqual([
      { message: 'Job sync-N failed', count: 3, last_at: new Date(now - 10 * 60_000).toISOString() },
    ]);
    expect(r.last_at).toBe(new Date(now - 10 * 60_000).toISOString());
  });

  it('falls back to the week for top messages when the last day was quiet', () => {
    write('error-2026-12-01.log', [line(now - 48 * HOUR, 'A'), line(now - 49 * HOUR, 'B'), line(now - 50 * HOUR, 'B')], { mtime: now - 48 * HOUR });
    const r = summarizeErrors({ dir }, { now });
    expect(r).toMatchObject({ last_hour: 0, last_24h: 0, last_7d: 3, top_window: '7d' });
    expect(r.top.map((t) => [t.message, t.count])).toEqual([['B', 2], ['A', 1]]);
  });

  it('reports a quiet week as zeros', () => {
    expect(summarizeErrors({ dir }, { now })).toEqual({
      last_hour: 0, last_24h: 0, last_7d: 0, days: [0, 0, 0, 0, 0, 0, 0], top: [], top_window: '7d', last_at: null,
    });
  });

  it('rereads a file once it grows', () => {
    write('error-2026-12-03.log', [line(now - 60_000, 'first')]);
    expect(summarizeErrors({ dir }, { now }).last_hour).toBe(1);
    write('error-2026-12-03.log', [line(now - 60_000, 'first'), line(now - 30_000, 'second')]);
    expect(summarizeErrors({ dir }, { now }).last_hour).toBe(2);
  });

  it('throws when the log folder cannot be read', () => {
    expect(() => summarizeErrors({ dir: path.join(dir, 'missing') }, { now })).toThrow('error_log_unreadable');
  });
});
