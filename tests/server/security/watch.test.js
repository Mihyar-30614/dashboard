import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dbPool } from '@server/db.js';
import * as mailer from '@server/mailer.js';
import { alertNewLogins, alertProtection } from '@server/security/watch.js';

let send;
beforeEach(() => { send = vi.spyOn(mailer, 'sendAlertEmail').mockResolvedValue(); });
afterEach(() => vi.restoreAllMocks());

const login = (ip, ago = '1 minute') =>
  dbPool.query(`INSERT INTO security_events (at, kind, ip, detail, method) VALUES (now() - $1::interval, 'ssh_login', $2, 'ann', 'password')`, [ago, ip]);

describe('alertNewLogins', () => {
  it('emails once for a first public login, not for home, known or old ones', async () => {
    await login('47.1.1.1', '10 days');
    await login('47.1.1.1');
    await login('192.168.2.5');
    await login('48.1.1.1', '3 days');
    await login('49.1.1.1');
    await alertNewLogins();
    await alertNewLogins();
    expect(send.mock.calls.map((c) => c[0])).toEqual(['[dashboard] SSH login from a new address: 49.1.1.1']);
  });
  it('tries again when the email fails', async () => {
    await login('49.1.1.1');
    send.mockRejectedValueOnce(new Error('smtp'));
    await expect(alertNewLogins()).rejects.toThrow('smtp');
    await alertNewLogins();
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe('alertProtection', () => {
  const port = (n) => ({ key: `port:${n}`, text: `Port ${n}`, detail: '' });
  const ufw = { key: 'ufw', text: 'Firewall is off', detail: '' };
  const subjects = () => send.mock.calls.map((c) => c[0]);

  it('takes ports open on the first run as the baseline, then emails about new ones once', async () => {
    await alertProtection([port(5433)]);
    expect(subjects()).toEqual([]);
    await alertProtection([port(5433), port(9000)]);
    await alertProtection([port(5433), port(9000)]);
    expect(subjects()).toEqual(['[dashboard] Port 9000']);
  });
  it('emails about a stopped firewall even on the first run, and again after it recovers', async () => {
    await alertProtection([ufw]);
    await alertProtection([]);
    await alertProtection([ufw]);
    expect(subjects()).toHaveLength(2);
  });
  it('does not forget open problems while the snapshot is stale', async () => {
    await alertProtection([ufw]);
    await alertProtection([{ key: 'snapshot', text: 'Security checks stopped running', detail: '' }]);
    await alertProtection([ufw]);
    expect(subjects()).toEqual(['[dashboard] Firewall is off', '[dashboard] Security checks stopped running']);
  });
});
