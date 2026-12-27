// Do people use both HoneyDoEh and DebtManager? Answers whether moving
// HoneyDoEh's receipt spending into DebtManager's budget is worth building.
//
// Accounts are matched by email, but emails never leave either database: each
// query returns md5(lower(trim(email))) and only the counts of the intersection
// leave this module. The owner's own accounts (owner_email in dashboards/<slug>/config.json)
// are left out, so the numbers describe other people.
import { createHash } from "node:crypto";
import { getAppPool } from "../appPools.js";
import { loadApps } from "../config.js";

const MONTHS = 6;

/** Same digest PostgreSQL's md5(lower(trim(email))) produces. */
export const emailDigest = (email) => createHash("md5").update(String(email).trim().toLowerCase()).digest("hex");

/**
 * hdUsers: [{ h, scanned_30d }] from HoneyDoEh, dmUsers: [{ h }] from DebtManager,
 * excluded: digests to leave out (the owner's accounts).
 */
export function countOverlap(hdUsers, dmUsers, excluded = new Set()) {
  const hd = new Map();
  for (const u of hdUsers) if (!excluded.has(u.h)) hd.set(u.h, hd.get(u.h) || Boolean(u.scanned_30d));
  const dm = new Set(dmUsers.map((u) => u.h).filter((h) => !excluded.has(h)));
  let both = 0;
  let bothScanning = 0;
  for (const [h, scanned] of hd) {
    if (!dm.has(h)) continue;
    both += 1;
    if (scanned) bothScanning += 1;
  }
  return { honeydoeh_users: hd.size, debtmanager_users: dm.size, both, both_scanning_30d: bothScanning };
}

// Active HoneyDoEh accounts, and whether each saved a scanned receipt in the last 30 days.
async function honeydoehUsers(pool) {
  const { rows } = await pool.query(
    `SELECT md5(lower(trim(u.email))) AS h,
            EXISTS (SELECT 1 FROM receipt_scans r
                     WHERE r.user_id = u.id AND r.status = 'succeeded' AND r.applied_at IS NOT NULL
                       AND r.created_at > NOW() - INTERVAL '30 days') AS scanned_30d
       FROM users u
      WHERE u.status = 'active' AND u.deactivated_at IS NULL`,
  );
  return rows;
}

async function debtmanagerUsers(pool) {
  const { rows } = await pool.query(`SELECT md5(lower(trim(email))) AS h FROM users`);
  return rows;
}

// Households (workspaces; a scan with no workspace counts its person) that saved
// at least one scanned receipt, per month, oldest first, including empty months.
export async function receiptHouseholds(pool) {
  const { rows } = await pool.query(
    `WITH months AS (
       SELECT generate_series(date_trunc('month', NOW()) - ($1::int - 1) * INTERVAL '1 month',
                              date_trunc('month', NOW()), INTERVAL '1 month') AS m
     )
     SELECT to_char(months.m, 'YYYY-MM') AS month,
            COUNT(DISTINCT COALESCE(r.workspace_id, r.user_id))::int AS households,
            COUNT(r.id)::int AS receipts
       FROM months
       LEFT JOIN receipt_scans r
         ON r.status = 'succeeded' AND r.applied_at IS NOT NULL
        AND r.created_at >= months.m AND r.created_at < months.m + INTERVAL '1 month'
      GROUP BY months.m ORDER BY months.m`,
    [MONTHS],
  );
  return rows;
}

const settle = (p) => p.then((v) => ({ v }), (e) => ({ e: e.message || "error" }));

export async function overlap() {
  const apps = loadApps();
  if (!apps.honeydoeh || !apps.debtmanager) throw new Error("needs_honeydoeh_and_debtmanager");
  const hdPool = getAppPool("honeydoeh");
  const [hd, dm, households] = await Promise.all([
    settle(honeydoehUsers(hdPool)),
    settle(debtmanagerUsers(getAppPool("debtmanager"))),
    settle(receiptHouseholds(hdPool)),
  ]);
  if (hd.e) throw new Error(`honeydoeh: ${hd.e}`);
  if (dm.e) throw new Error(`debtmanager: ${dm.e}`);
  const owners = new Set(
    Object.values(apps).map((a) => a.owner_email).filter(Boolean).map(emailDigest),
  );
  return {
    ...countOverlap(hd.v, dm.v, owners),
    owners_excluded: owners.size,
    receipt_households: households.v ?? [],
    receipt_households_error: households.e ?? null,
  };
}
