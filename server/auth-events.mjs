import { randomUUID } from 'node:crypto';
import { normalizeIp } from './limits.mjs';

export function truncateIp(address) {
  const ip = normalizeIp(address);
  if (!ip) return null;
  if (!ip.includes(':')) return `${ip.slice(0, ip.lastIndexOf('.'))}.0`;

  const [left, right] = ip.split('::');
  const leading = left ? left.split(':') : [];
  const trailing = right ? right.split(':') : [];
  const groups = [...leading, ...Array(8 - leading.length - trailing.length).fill('0'), ...trailing];
  const prefix = new URL(`http://[${groups.slice(0, 3).join(':')}::]`).hostname.slice(1, -1);
  return `${prefix}/48`;
}

export async function recordAuthEvent(db, event, {
  userId = null, at = new Date().toISOString(), ip, userAgent = '', outcome = 'success', detail = {},
} = {}) {
  // A stale reference can reach this module from any writer: a rate-limited
  // login whose account was deleted between the limiter's last failure and
  // the 429, a webauthn challenge whose user vanished mid-flight, or a
  // future writer with the same race. Resolve the reference before inserting
  // -- one indexed lookup per event with a userId -- and write the row
  // without it instead of failing the caller. The unresolved id is never
  // echoed back in the detail payload.
  if (userId !== null) {
    const user = await db.get('SELECT id FROM users WHERE id = ?', userId);
    if (!user) userId = null;
  }
  await db.run(`INSERT INTO auth_events (id, user_id, event, outcome, ip, user_agent, detail_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, randomUUID(), userId, event, outcome, truncateIp(ip),
  userAgent.slice(0, 1000), JSON.stringify(detail), at);
}

export function recordLoginFailure(db, reason, { userId, ip, userAgent, at, method }) {
  return recordAuthEvent(db, 'login.failure', {
    userId, ip, userAgent, at, outcome: 'failure', detail: { method, reason },
  });
}
