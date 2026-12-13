/**
 * SF Stock API (Next.js) — เปิดระบบ Login + เก็บประวัติการใช้งาน (Audit Log) ครบทุกจุด
 */
import crypto from 'node:crypto';
import { sql } from '../../lib/db.mjs';
import { ensureSchemaOnce } from '../../lib/schema.mjs';
import { SF_ZONES, SF_FIELDS, TZ } from '../../lib/constants.mjs';
import {
  ensureAuthTables, getSessionUser, insertSession, lockCredentials, matchesPin,
  matchesSession, newSessionToken, readCredentials, SESSION_VERSION, sessionCookie, storePin, validPin,
} from '../../lib/auth.mjs';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/* ---------- ตัวช่วย ---------- */
class ApiError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}
const fail = (msg, status = 400) => { throw new ApiError(msg, status); };

const json = (data, status = 200, extraHeaders = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });

function strIn(b, k, max, required = true) {
  const v = String(b?.[k] ?? '').trim();
  if (required && v === '') fail(`กรุณาระบุ ${k}`);
  if ([...v].length > max) fail(`${k} ยาวเกิน ${max} ตัวอักษร`);
  return v;
}
function numIn(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean' || Number.isNaN(Number(v))) fail('ค่าต้องเป็นตัวเลข');
  const f = Number(v);
  if (!Number.isFinite(f) || f < 0 || f > 10000000) fail('ตัวเลขอยู่นอกช่วงที่รับได้ (0 – 10,000,000)');
  return Math.round(f * 10000) / 10000;
}
const requirePost = (req) => { if (req.method !== 'POST') fail('ต้องใช้ POST', 405); };

function clientIp(req) {
  const xf = req.headers.get('x-forwarded-for') || '';
  return (xf.split(',')[0].trim() || req.headers.get('x-real-ip') || '-').slice(0, 45);
}

const todayBangkok = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

const sessionActions = {
  me: null, logout: null, read: null, update: null, update_front_c3_total: null, confirm: null,
  get_history_list: null, get_history_detail: null, get_dashboard_data: null,
  create: 'manageProducts', delete: 'manageProducts',
  save_history: 'manageHistory', update_history_record: 'manageHistory',
  audit_log: 'viewAudit', backup_export: 'exportBackup', change_pin: 'changePin',
};

function permissionsFor(role) {
  const admin = role === 'admin';
  return { manageProducts: admin, manageHistory: admin, viewAudit: admin, exportBackup: admin, changePin: admin };
}

const userView = ({ nickname, role, queueOwner }) =>
  ({ status: 'success', nickname, role, queueOwner, permissions: permissionsFor(role) });

const loginRequired = () =>
  json({ status: 'error', msg: 'กรุณาเข้าสู่ระบบอีกครั้ง', need_login: true }, 401);

const pinSetupError = () => fail('ยังไม่ได้ตั้งรหัสผู้ใช้งานและแอดมิน กรุณาติดต่อแอดมิน', 503);

/* ---------- ประวัติการแก้ไข (Audit Log) ---------- */
async function audit(q, who, ip, action, productId = null, productName = null, field = null, oldV = null, newV = null) {
  const toStr = (v) => (v === null || v === undefined ? null : (typeof v === 'object' ? JSON.stringify(v) : String(v)));
  await q`insert into sf_audit_log (at, nickname, role, action, product_id, product_name, field, old_value, new_value, ip)
          values (now(), ${who.nickname}, ${who.role}, ${action}, ${productId}, ${productName}, ${field}, ${toStr(oldV)}, ${toStr(newV)}, ${ip})`;
}

/* ---------- ดึงสินค้าทั้งหมดในรูปแบบที่หน้าเว็บใช้ ---------- */
async function buildGroups(q) {
  const conf = {};
  const cr = await q`select product_id, zone, confirmed_by,
                     to_char(confirmed_at at time zone ${TZ}, 'YYYY-MM-DD HH24:MI:SS') as confirmed_at
                     from sf_confirmations`;
  for (const c of cr) (conf[c.product_id] ||= {})[c.zone] = { by: c.confirmed_by, at: c.confirmed_at };

  const groups = new Map();
  const rows = await q`select * from products order by group_name, id`;
  for (const r of rows) {
    const g = r.group_name;
    if (!groups.has(g)) groups.set(g, { id: crypto.createHash('md5').update(g).digest('hex'), name: g, items: [] });
    const n = (v) => Number(v ?? 0);
    groups.get(g).items.push({
      id: r.id,
      name: r.name,
      sku: r.sku,
      unitPerBox: n(r.unit_per_box),
      zones: {
        back: { boxQty: n(r.back_box), pieceQty: n(r.back_piece) },
        front: { m1: n(r.front_1), m2: n(r.front_2), m3: n(r.front_3), show: n(r.front_show) },
      },
      fg_open: n(r.fg_open),
      fg_add: n(r.fg_add),
      c3: n(r.c3), daily: n(r.daily), office: n(r.office), booth: n(r.booth), main: n(r.main), damage: n(r.damage),
      show: !!r.is_show,
      confirmedZones: conf[r.id] || {},
    });
  }
  return [...groups.values()];
}

/* ---------- คำสั่งต่าง ๆ ---------- */
const actions = {
  async ping() {
    return { status: 'success', time: new Date().toISOString() };
  },

  /* เข้าสู่ระบบ + บันทึกเวลาเข้าระบบ */
  async login({ req, db, body, ip }) {
    requirePost(req);
    const nickname = strIn(body, 'nickname', 40);
    const pin = strIn(body, 'pin', 64);

    const rawToken = newSessionToken();
    const user = await db.begin(async (tx) => {
      await lockCredentials(tx);
      await tx`select pg_advisory_xact_lock(7820412, hashtext(${ip}))`;
      const [{ n }] = await tx`select count(*) as n from sf_login_attempts
                              where ip = ${ip} and at > now() - interval '15 minutes'`;
      if (Number(n) >= 10) fail('ลองเข้าสู่ระบบหลายครั้ง กรุณารอสักครู่แล้วลองใหม่', 429);

      const credentials = await readCredentials(tx);
      if (!credentials) pinSetupError();
      const [admin, staff] = await Promise.all([
        matchesPin(pin, credentials.admin), matchesPin(pin, credentials.staff),
      ]);
      if (admin && staff) pinSetupError();
      if (!admin && !staff) {
        await tx`insert into sf_login_attempts (ip, at) values (${ip}, now())`;
        await audit(tx, { nickname, role: 'guest' }, ip, 'login_fail', null, null, 'pin', null, 'รหัสผ่านผิด');
        return null;
      }
      const role = admin ? 'admin' : 'staff';
      const session = await insertSession(tx, req, rawToken, nickname, role, ip);
      await audit(tx, session, ip, 'login', null, 'เข้าสู่ระบบ', 'session', null, `สิทธิ์: ${role}`);
      return session;
    });
    if (!user) fail('รหัสผ่านไม่ถูกต้อง', 401);

    return json(
      userView(user),
      200,
      { 'Set-Cookie': sessionCookie(rawToken) }
    );
  },

  /* ออกจากระบบ + บันทึกเวลาออกระบบ */
  async logout({ req, db, user, ip }) {
    requirePost(req);
    if (user?.tokenHash) {
      await db`delete from sf_sessions where token_hash = ${user.tokenHash}`;
      await audit(db, user, ip, 'logout', null, 'ออกจากระบบ', 'session', null, 'กดออกจากระบบ');
    }
    return json(
      { status: 'success' },
      200,
      { 'Set-Cookie': sessionCookie('') }
    );
  },

  /* เปลี่ยนรหัส PIN (เฉพาะแอดมิน) */
  async change_pin({ req, db, user, ip, body }) {
    requirePost(req);
    const staffPin = strIn(body, 'staff_pin', 64, false);
    const adminPin = strIn(body, 'admin_pin', 64, false);
    if (!staffPin && !adminPin) fail('กรุณาระบุรหัสผ่านใหม่');
    if ((staffPin && !validPin(staffPin)) || (adminPin && !validPin(adminPin))) fail('รหัสผ่านต้องยาว 8–64 ตัวอักษร');

    await db.begin(async (tx) => {
      await lockCredentials(tx, true);
      const active = await getSessionUser(req, tx);
      if (!active || active.tokenHash !== user.tokenHash) fail('กรุณาเข้าสู่ระบบอีกครั้ง', 401);
      const credentials = await readCredentials(tx);
      if (!credentials) pinSetupError();
      const same = staffPin && adminPin ? staffPin === adminPin
        : staffPin ? await matchesPin(staffPin, credentials.admin) : await matchesPin(adminPin, credentials.staff);
      if (same) fail('รหัสผู้ใช้งานและแอดมินต้องต่างกัน');
      if (staffPin) await storePin(tx, 'staff', staffPin, user.tokenHash);
      if (adminPin) await storePin(tx, 'admin', adminPin, user.tokenHash);
      await audit(tx, user, ip, 'change_pin', null, 'ตั้งค่าระบบ', 'pin', null, 'เปลี่ยนรหัส PIN');
    });
    return { status: 'success' };
  },

  async me({ user }) {
    return userView(user);
  },

  async read({ db }) {
    return { status: 'success', groups: await buildGroups(db), server_time: new Date().toISOString() };
  },

  async update({ req, db, user, ip, body }) {
    requirePost(req);
    const field = String(body.field ?? '');
    if (!Object.hasOwn(SF_FIELDS, field)) fail('Invalid field');
    if (field === 'unit_per_box' && !permissionsFor(user.role).manageProducts) fail('ต้องใช้สิทธิ์แอดมิน', 403);
    const col = SF_FIELDS[field];
    const val = numIn(body.value);
    if (field === 'unit_per_box' && val <= 0) fail('จำนวนต่อลังต้องมากกว่า 0');
    const id = String(body.id ?? '');
    await db.begin(async (tx) => {
      const rows = await tx.unsafe(`select name, "${col}" as v from products where id = $1 for update`, [id]);
      if (!rows.length) fail('ไม่พบสินค้า (อาจถูกลบไปแล้ว)', 404);
      const old = Number(rows[0].v);
      if (Math.abs(old - val) > 0.00005) {
        await tx.unsafe(`update products set "${col}" = $1 where id = $2`, [val, id]);
        await audit(tx, user, ip, 'update', id, rows[0].name, field, old, val);
      }
    });
    return { status: 'success', value: val };
  },

  async update_front_c3_total({ req, db, user, ip, body }) {
    requirePost(req);
    const id = String(body.id ?? '');
    const value = numIn(body.value);
    await db.begin(async (tx) => {
      const rows = await tx`select name, front_3, c3 from products where id = ${id} for update`;
      if (!rows.length) fail('ไม่พบสินค้า (อาจถูกลบไปแล้ว)', 404);
      const row = rows[0];
      const old = { mobile: Number(row.front_3), desktop: Number(row.c3) };
      if (Math.abs(old.mobile + old.desktop - value) > 0.00005 || old.desktop !== 0) {
        await tx`update products set front_3 = ${value}, c3 = 0 where id = ${id}`;
        await audit(tx, user, ip, 'update', id, row.name, 'front_3+c3', old, { front_3: value, c3: 0 });
      }
    });
    return { status: 'success', value };
  },

  async confirm({ req, db, user, ip, body }) {
    requirePost(req);
    const id = String(body.id ?? '');
    const zone = String(body.zone ?? '');
    if (!SF_ZONES.includes(zone)) fail('Invalid zone');
    const p = (await db`select name from products where id = ${id}`)[0];
    if (!p) fail('ไม่พบสินค้า (อาจถูกลบไปแล้ว)', 404);
    if (body.value) {
      await db`insert into sf_confirmations (product_id, zone, confirmed_by, confirmed_at)
               values (${id}, ${zone}, ${user.nickname}, now())
               on conflict (product_id, zone) do update
               set confirmed_by = excluded.confirmed_by, confirmed_at = excluded.confirmed_at`;
      await audit(db, user, ip, 'confirm', id, p.name, zone, 0, 1);
    } else {
      await db`delete from sf_confirmations where product_id = ${id} and zone = ${zone}`;
      await audit(db, user, ip, 'unconfirm', id, p.name, zone, 1, 0);
    }
    return { status: 'success' };
  },

  async save_history({ req, db, user, ip }) {
    requirePost(req);
    const date = todayBangkok();
    const reset = await db.begin(async (tx) => {
      const data = JSON.stringify(await buildGroups(tx));
      await tx`insert into stock_history (record_date, json_data) values (${date}, ${data})
               on conflict (record_date) do update set json_data = excluded.json_data`;
      const n = Number((await tx`select count(*) as n from sf_confirmations`)[0].n);
      await tx`delete from sf_confirmations`;
      await audit(tx, user, ip, 'save_history', null, 'บันทึกสต็อกประจำวัน', 'history', null, `${date} (รีเซ็ตยืนยัน ${n} รายการ)`);
      return n;
    });
    return { status: 'success', date, reset };
  },

  async get_history_list({ db }) {
    const list = await db`select id, to_char(record_date, 'YYYY-MM-DD') as record_date,
                           to_char(created_at at time zone ${TZ}, 'YYYY-MM-DD HH24:MI:SS') as created_at
                           from stock_history order by record_date desc`;
    return { status: 'success', list };
  },

  async get_history_detail({ db, url }) {
    const id = Number(url.searchParams.get('id') || 0) || 0;
    const row = (await db`select to_char(record_date, 'YYYY-MM-DD') as record_date, json_data
                           from stock_history where id = ${id}`)[0];
    if (!row) fail('ไม่พบประวัติ', 404);
    return { status: 'success', data: JSON.parse(row.json_data), date: row.record_date };
  },

  async update_history_record({ req, db, user, ip, body }) {
    requirePost(req);
    const id = Number(body.id ?? 0) || 0;
    if (!Array.isArray(body.groups)) fail('ข้อมูลไม่ถูกต้อง');
    await db.begin(async (tx) => {
      const updated = await tx`update stock_history set json_data = ${JSON.stringify(body.groups)}
                               where id = ${id} returning id`;
      if (!updated.length) fail('ไม่พบประวัติ', 404);
      await audit(tx, user, ip, 'edit_history', null, 'แก้ไขประวัติย้อนหลัง', 'history', null, `history#${id}`);
    });
    return { status: 'success' };
  },

  async get_dashboard_data({ db }) {
    const rows = await db`select to_char(record_date, 'YYYY-MM-DD') as record_date, json_data
                           from stock_history order by record_date desc limit 7`;
    return { status: 'success', history: rows.map((r) => ({ date: r.record_date, data: JSON.parse(r.json_data) })) };
  },

  async create({ req, db, user, ip, body }) {
    requirePost(req);
    const id = String(body.id ?? '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) fail('รหัสสินค้าไม่ถูกต้อง');
    const group = strIn(body, 'group_name', 190);
    const name = strIn(body, 'name', 250);
    const sku = strIn(body, 'sku', 64, false) || '-';
    const unit = numIn(body.unit_per_box ?? 1);
    if (unit <= 0) fail('จำนวนต่อลังต้องมากกว่า 0');
    if (sku !== '-' && (await db`select id from products where sku = ${sku} limit 1`).length) fail('บาร์โค้ดนี้มีสินค้าอยู่แล้ว');
    if ((await db`select id from products where id = ${id}`).length) fail('รหัสสินค้าซ้ำ');
    await db`insert into products (id, group_name, name, sku, unit_per_box) values (${id}, ${group}, ${name}, ${sku}, ${unit})`;
    await audit(db, user, ip, 'create', id, name, null, null, { group, sku, unit_per_box: unit });
    return { status: 'success' };
  },

  async delete({ req, db, user, ip, body }) {
    requirePost(req);
    const id = String(body.id ?? '');
    const row = (await db`select * from products where id = ${id}`)[0];
    if (!row) fail('ไม่พบสินค้า', 404);
    await db.begin(async (tx) => {
      await tx`delete from sf_confirmations where product_id = ${id}`;
      await tx`delete from products where id = ${id}`;
      await audit(tx, user, ip, 'delete', id, row.name, null, row, null);
    });
    return { status: 'success' };
  },

  async audit_log({ db, user, url }) {
    const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit')) || 200));
    const before = Number(url.searchParams.get('before')) || 0;
    const search = (url.searchParams.get('q') || '').trim();
    const like = '%' + search.replace(/[\\%_]/g, '\\$&') + '%';
    const rows = await db`
      select id, to_char(at at time zone ${TZ}, 'YYYY-MM-DD HH24:MI:SS') as at,
             nickname, role, action, product_id, product_name, field, old_value, new_value, ip
      from sf_audit_log
      where true
        ${before > 0 ? db`and id < ${before}` : db``}
        ${search !== '' ? db`and (product_name ilike ${like} or nickname ilike ${like} or action ilike ${like})` : db``}
      order by id desc
      limit ${limit}`;

    const sessions = await db`
      select nickname, role, ip,
             to_char(created_at at time zone ${TZ}, 'YYYY-MM-DD HH24:MI:SS') as login_at,
             to_char(last_seen at time zone ${TZ}, 'YYYY-MM-DD HH24:MI:SS') as last_seen
      from sf_sessions
      where auth_version = ${SESSION_VERSION} and expires_at > now()
      order by last_seen desc
    `;
    return { status: 'success', rows: rows.map((r) => ({ ...r, id: Number(r.id) })), sessions };
  },

  async backup_export({ db, user, ip }) {
    const dump = {
      exported_at: new Date().toISOString(),
      products: await db`select * from products order by id`,
      stock_history: await db`select id, to_char(record_date, 'YYYY-MM-DD') as record_date, json_data, created_at from stock_history order by record_date`,
      sf_confirmations: await db`select * from sf_confirmations`,
      sf_audit_log: await db`select * from sf_audit_log order by id`,
    };
    await audit(db, user, ip, 'backup', null, 'สำรองข้อมูล', null, null, 'export-json');
    const name = `sf-stock-${todayBangkok().replaceAll('-', '')}.json`;
    return new Response(JSON.stringify(dump), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${name}"`,
        'Cache-Control': 'no-store',
      },
    });
  },
};

/* ---------- ตัวรับคำขอ ---------- */
async function handle(req) {
  try {
    const url = new URL(req.url);
    const action = url.searchParams.get('action') || '';
    if (action !== 'ping' && action !== 'login' && !Object.hasOwn(sessionActions, action)) fail('Unknown action', 404);

    if (action === 'ping') return json(await actions.ping());

    const db = sql();

    const user = action === 'login' ? null : await getSessionUser(req, db);
    if (!user && action === 'logout') return await actions.logout({ req, db, user });
    if (action !== 'login' && (!user || (action !== 'me' && !matchesSession(req, user)))) return loginRequired();
    const permission = sessionActions[action];
    if (permission && !permissionsFor(user.role)[permission]) fail('ต้องใช้สิทธิ์แอดมิน', 403);

    let body = {};
    if (req.method === 'POST') {
      const parsed = await req.json().catch(() => ({}));
      body = parsed && typeof parsed === 'object' ? parsed : {};
    }

    const ip = clientIp(req);

    await ensureSchemaOnce();
    if (action === 'login') {
      await ensureAuthTables(db);
      return await actions.login({ req, db, body, ip });
    }

    const result = await actions[action]({ req, url, db, body, user, ip });
    return result instanceof Response ? result : json(result);
  } catch (e) {
    if (e instanceof ApiError) return json({ status: 'error', msg: e.message }, e.status);
    if (e?.status === 503) return json({ status: 'error', msg: e.message }, 503);
    console.error('[sf-stock]', e);
    return json({ status: 'error', msg: 'เซิร์ฟเวอร์ผิดพลาด กรุณาลองใหม่' }, 500);
  }
}

export const GET = handle;
export const POST = handle;
