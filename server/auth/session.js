import crypto from 'node:crypto';
import { query } from '../db.js';

const SLIDING_THRESHOLD_DAYS = 7;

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

export function sessionMiddleware() {
  return async (req, res, next) => {
    const name = cookieName();
    // Recheck the role before every request, including cached server metrics.
    const session = await loadSession(req.cookies?.[name]);
    if (session && Date.now() - new Date(session.created_at).getTime() >= SLIDING_THRESHOLD_DAYS * 86_400_000) {
      await destroySession(session.id);
      const rotated = await createSession(session.user_id, null);
      session.id = rotated.id;
      setSessionCookie(res, rotated.id);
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
