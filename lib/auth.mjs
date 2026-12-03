import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { sql } from './db.mjs';

export const SESSION_VERSION = 1;
const PIN_LOCK = 7820412;
const SESSION_SECONDS = 7 * 24 * 60 * 60;
const deriveKey = promisify(scrypt);
const hash = (value) => createHash('sha256').update(value).digest('hex');
const digest = (value) => createHash('sha256').update(value).digest();
export const newSessionToken = () => randomBytes(32).toString('hex');
export const validRole = (role) => role === 'admin' || role === 'staff';
export const validPin = (pin) => [...pin].length >= 8 && [...pin].length <= 64;

let authTablesPromise;

export function ensureAuthTables(db = sql()) {
  authTablesPromise ??= db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${PIN_LOCK})`;
    await tx`create table if not exists sf_settings (k varchar(64) primary key, v text not null)`;
    await tx`create table if not exists sf_sessions (
      token_hash char(64) primary key,
      nickname varchar(40) not null,
      role varchar(10) not null,
      created_at timestamp not null default now(),
      last_seen timestamp not null default now(),
      expires_at timestamp not null,
      ip varchar(45) not null default '',
      auth_version smallint
    )`;
    await tx`alter table sf_sessions add column if not exists auth_version smallint`;
    await tx`create table if not exists sf_login_attempts (
      id serial primary key,
      ip varchar(45) not null,
      at timestamp not null default now()
    )`;
    await tx`create index if not exists sf_login_attempts_ip_at_idx on sf_login_attempts (ip, at)`;
  }).catch((error) => {
    authTablesPromise = undefined;
    throw error;
  });
  return authTablesPromise;
}

function getCookieToken(req) {
  const cookie = req.headers.get('cookie') || '';
  return cookie.match(/(?:^|;\s*)sf_token=([0-9a-f]{64})(?=;|$)/)?.[1] ?? null;
}

export function sessionCookie(token) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `sf_token=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? SESSION_SECONDS : 0}${secure}`;
}

export async function getSessionUser(req, db = sql()) {
  const token = getCookieToken(req);
  if (!token) return null;
  await ensureAuthTables(db);
  const tokenHash = hash(token);
  const [user] = await db`
    select nickname, role from sf_sessions
    where token_hash = ${tokenHash} and auth_version = ${SESSION_VERSION} and expires_at > now()
  `;
  if (!validRole(user?.role)) return null;
  await db`update sf_sessions set last_seen = now()
           where token_hash = ${tokenHash} and last_seen < now() - interval '1 minute'`;
  return { ...user, tokenHash, queueOwner: hash(`sf-stock-session:${tokenHash}`) };
}

export function matchesSession(req, user) {
  const owner = req.headers.get('x-sf-queue-owner');
  return !owner || owner === user?.queueOwner;
}

export async function insertSession(tx, req, token, nickname, role, ip) {
  const previousToken = getCookieToken(req);
  if (previousToken) {
    await tx`delete from sf_sessions where token_hash = ${hash(previousToken)}`;
  }
  const tokenHash = hash(token);
  await tx`
    insert into sf_sessions (token_hash, nickname, role, created_at, last_seen, expires_at, ip, auth_version)
    values (${tokenHash}, ${nickname}, ${role}, now(), now(), now() + interval '7 days', ${ip}, ${SESSION_VERSION})
  `;
  return { nickname, role, queueOwner: hash(`sf-stock-session:${tokenHash}`) };
}

export function lockCredentials(tx, exclusive = false) {
  return exclusive
    ? tx`select pg_advisory_xact_lock(${PIN_LOCK})`
    : tx`select pg_advisory_xact_lock_shared(${PIN_LOCK})`;
}

export async function readCredentials(db) {
  const rows = await db`select k, v from sf_settings where k in ('staff_pin_hash', 'admin_pin_hash')`;
  const settings = Object.fromEntries(rows.map(({ k, v }) => [k, v]));
  const staffPin = process.env.STAFF_PIN?.trim() || '';
  const adminPin = process.env.ADMIN_PIN?.trim() || '';
  const staff = settings.staff_pin_hash ? { stored: settings.staff_pin_hash } : { initial: staffPin };
  const admin = settings.admin_pin_hash ? { stored: settings.admin_pin_hash } : { initial: adminPin };
  if ((!staff.stored && !validPin(staffPin)) || (!admin.stored && !validPin(adminPin))) return null;
  if (!staff.stored && !admin.stored && staffPin === adminPin) return null;
  return { staff, admin };
}

export async function matchesPin(pin, credential) {
  if (!credential.stored) return timingSafeEqual(digest(pin), digest(credential.initial));
  const [salt, key] = credential.stored.split(':');
  const derived = await deriveKey(pin, salt, 64);
  return timingSafeEqual(derived, Buffer.from(key, 'hex'));
}

export async function storePin(tx, role, pin, activeSession) {
  const key = role === 'admin' ? 'admin_pin_hash' : 'staff_pin_hash';
  const salt = randomBytes(16).toString('hex');
  const derived = await deriveKey(pin, salt, 64);
  await tx`insert into sf_settings (k, v) values (${key}, ${salt + ':' + derived.toString('hex')})
           on conflict (k) do update set v = excluded.v`;
  await tx`delete from sf_sessions where role = ${role} and token_hash <> ${activeSession}`;
}
