import crypto from 'node:crypto';
import { query } from '../db.js';

const SLIDING_THRESHOLD_DAYS = 7;
// Requests already sent with the old cookie still need it for a moment.
const ROTATION_GRACE = "1 minute";

function cookieName() {
  return process.env.SESSION_COOKIE_NAME || 'ds';
}

function ttlMs() {
  return Number(process.env.SESSION_TTL_DAYS || 30) * 86_400_000;
}

export function clearSessionCookie(res) {
  res.clearCookie(cookieName(), { path: '/' });
}

export function setSessionCookie(res, id) {
  const secure = process.env.NODE_ENV === 'production';
  res.cookie(cookieName(), id, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: ttlMs()
  });
}

function ttlDays() {
  return Number(process.env.SESSION_TTL_DAYS || 30);
}

export async function createSession(userId, userAgent, daysOverride) {
  const id = crypto.randomUUID();
  const days = daysOverride ?? ttlDays();
  const { rows } = await query(
    `INSERT INTO sessions(id,user_id,expires_at,user_agent)
     VALUES ($1,$2,NOW() + ($3 || ' days')::interval,$4)
     RETURNING id, expires_at`,
    [id, userId, days, userAgent || null]
  );
  return rows[0];
}

export async function loadSession(id) {
  if (!id) return null;

  const { rows } = await query(
    `SELECT s.id, s.user_id, s.created_at, s.expires_at, u.email, u.is_admin
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.id = $1
        AND s.expires_at > NOW()
        AND u.is_active`,
    [id]
  );
  return rows[0] || null;
}

export async function destroySession(id) {
  await query('DELETE FROM sessions WHERE id=$1', [id]);
}

/**
 * Replace an old session, leaving the old id valid for ROTATION_GRACE. Returns
 * the new id, or null when a parallel request has already replaced it.
 */
export async function rotateSession(id) {
  const { rows } = await query(
    `WITH old AS (
       UPDATE sessions SET expires_at = NOW() + $2::interval
        WHERE id = $1 AND expires_at > NOW() + $2::interval
        RETURNING user_id, user_agent
     )
     INSERT INTO sessions(id, user_id, expires_at, user_agent)
     SELECT $3, user_id, NOW() + ($4 || ' days')::interval, user_agent FROM old
     RETURNING id`,
    [id, ROTATION_GRACE, crypto.randomUUID(), ttlDays()]
  );
  return rows[0]?.id ?? null;
}

export function sessionMiddleware() {
  return async (req, res, next) => {
    const name = cookieName();
    // Recheck the role before every request, including cached server metrics.
    const session = await loadSession(req.cookies?.[name]);
    if (session && Date.now() - new Date(session.created_at).getTime() >= SLIDING_THRESHOLD_DAYS * 86_400_000) {
      const rotated = await rotateSession(session.id);
      if (rotated) {
        session.id = rotated;
        setSessionCookie(res, rotated);
      }
    }
    if (session) req.user = { id: session.user_id, email: session.email, is_admin: session.is_admin };
    req.sessionId = session?.id || null;
    next();
  };
}

export function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'unauthorized' });
  next();
}

export function requireAdmin(req, res, next) {
  if (!req.user?.is_admin) return res.status(403).json({ error: 'forbidden' });
  next();
}
