import { expect, it } from 'vitest';
import { networkTotals } from '@server/security/resources.js';
import { hostStatus, recordCheck } from '@server/security/status.js';

it('counts selected interfaces and excludes loopback and virtual links by default', () => {
  const text = ['lo','docker0','eth0','eth1'].map(n => n + ': 10 0 0 0 0 0 0 0 20').join('\n');
  expect(networkTotals(text)).toEqual({ rx: 20, tx: 40, interfaces: 'eth0,eth1' });
  expect(networkTotals(text, ['eth1']).rx).toBe(10);
});

it('computes rates only for consecutive valid samples and marks old data stale', () => {
  const host = { interval_seconds: 15 };
  const sample = n => ({ counters: { uptime: n, cpu: { total: n*4, idle: n },
    memory: { total: 100, used: 45 }, network: { interfaces: 'eth0', rx: n*50, tx: n*20 } },
    disks: { '/': { blocks: 100, bavail: 40, bfree: 40, bsize: 1024 } } });
  expect(recordCheck(host, sample(10), 0).resources.cpu).toBeNull();
  const state = recordCheck(host, sample(25), 15000);
  expect(state.resources).toMatchObject({ cpu: 75, rx: 50, tx: 20, disks: [{pct: 60}], memory: {used: 45} });
  expect(hostStatus(host, 56000).status).toBe('stale');
  expect(recordCheck(host, null, 57000)).toMatchObject({ lastSeen: 15000, resources: state.resources });
  expect(recordCheck(host, sample(80), 70000).resources.rx).toBeNull();
  expect(recordCheck(host, sample(1), 85000).resources.cpu).toBeNull();
});
