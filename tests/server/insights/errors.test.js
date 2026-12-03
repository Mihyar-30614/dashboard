import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const apps = vi.hoisted(() => ({ value: {} }));
vi.mock('@server/config.js', async (orig) => ({ ...(await orig()), loadApps: () => apps.value }));

const { errors } = await import('@server/insights/errors.js');
const { _resetErrorsForTests } = await import('@server/collectors/errors.js');

describe('errors insight', () => {
  let dir;
  beforeEach(() => {
    _resetErrorsForTests();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-errors-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('summarizes each app with an error log and reports unreadable ones without failing the rest', () => {
    const now = Date.now();
    const ts = new Date(now - 60_000);
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${ts.getFullYear()}-${pad(ts.getMonth() + 1)}-${pad(ts.getDate())} ${pad(ts.getHours())}:${pad(ts.getMinutes())}:${pad(ts.getSeconds())}`;
    fs.writeFileSync(path.join(dir, 'error-2026-12-03.log'), JSON.stringify({ level: 'error', message: 'boom', timestamp: stamp }) + '\n');
    apps.value = {
      a: { slug: 'a', label: 'App A', error_log: { dir, prefix: 'error' } },
      b: { slug: 'b', label: 'App B', error_log: { dir: path.join(dir, 'missing') } },
      c: { slug: 'c', label: 'No log configured' },
    };
    const r = errors({ now });
    expect(r.apps).toHaveLength(2);
    expect(r.apps[0]).toMatchObject({ slug: 'a', label: 'App A', last_hour: 1, last_24h: 1, last_7d: 1 });
    expect(r.apps[0].top[0]).toMatchObject({ message: 'boom', count: 1 });
    expect(r.apps[1]).toEqual({ slug: 'b', label: 'App B', error: 'error_log_unreadable' });
  });
});
