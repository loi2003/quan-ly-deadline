import crypto from 'node:crypto';
import { HttpError } from './errors.js';
import { nowMs, nowVN, toVN, formatVN } from './time.js';

const SESSION_DAYS = 14;
const MAX_FAILED = 5; // sai 5 lần liên tiếp thì khóa tài khoản
const LOCK_MINUTES = 15;
const IP_MAX_FAILED = 30; // một địa chỉ IP sai quá 30 lần trong 15 phút thì chặn
const IP_WINDOW_MS = 15 * 60 * 1000;
const SCRYPT = { N: 16384, r: 8, p: 1 };

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 32, SCRYPT);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'base64');
  const expected = Buffer.from(parts[2], 'base64');
  const actual = crypto.scryptSync(String(password), salt, expected.length, SCRYPT);
  return crypto.timingSafeEqual(actual, expected);
}

const DUMMY_HASH = hashPassword(crypto.randomBytes(8).toString('hex'));

/** Mật khẩu tạm 12 ký tự, bỏ các ký tự dễ nhầm (0/O, 1/l/I). */
export function generateTempPassword() {
  const alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 12; i++) out += alphabet[crypto.randomInt(alphabet.length)];
  return out;
}

export function checkPasswordPolicy(password, username) {
  if (typeof password !== 'string' || password.length < 8) throw new HttpError(400, 'Mật khẩu phải có ít nhất 8 ký tự');
  if (password.length > 200) throw new HttpError(400, 'Mật khẩu quá dài');
  if (username && password.toLowerCase() === String(username).toLowerCase()) throw new HttpError(400, 'Mật khẩu không được trùng tên đăng nhập');
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions(token_hash, user_id, created_at, expires_at) VALUES(?, ?, ?, ?)').run(
    sha256(token),
    userId,
    nowVN(),
    toVN(nowMs() + SESSION_DAYS * 86400000),
  );
  return token;
}

export function sessionCookie(token) {
  const maxAge = token ? SESSION_DAYS * 86400 : 0;
  return `sid=${token || ''}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;
}

function readToken(req) {
  const m = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '');
  return m ? m[1] : null;
}

export function userFromRequest(db, req) {
  const token = readToken(req);
  if (!token) return null;
  const user = db
    .prepare(
      `SELECT u.id, u.username, u.full_name, u.email, u.role, u.department_id, u.must_change_password, u.zalo_chat_id, u.zalo_bot
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`,
    )
    .get(sha256(token), nowVN());
  return user || null;
}

export function destroySession(db, req) {
  const token = readToken(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

export function destroyUserSessions(db, userId) {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

export function createLoginLimiter() {
  const failures = new Map(); // ip -> { count, resetAt }
  return {
    check(ip) {
      const f = failures.get(ip);
      if (f && f.resetAt > nowMs() && f.count >= IP_MAX_FAILED) {
        throw new HttpError(429, 'Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau 15 phút.');
      }
    },
    fail(ip) {
      const f = failures.get(ip);
      if (!f || f.resetAt <= nowMs()) failures.set(ip, { count: 1, resetAt: nowMs() + IP_WINDOW_MS });
      else f.count += 1;
      if (failures.size > 5000) for (const [k, v] of failures) if (v.resetAt <= nowMs()) failures.delete(k);
    },
  };
}

/** Trả về người dùng nếu đăng nhập đúng; ném lỗi nếu sai, bị khóa hoặc ngừng dùng. */
export function login(db, limiter, ip, username, password) {
  limiter.check(ip);
  const generic = new HttpError(401, 'Sai tên đăng nhập hoặc mật khẩu');
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || '').trim().toLowerCase());
  if (!user) {
    verifyPassword(String(password || ''), DUMMY_HASH); // tốn thời gian tương đương, tránh dò tên đăng nhập
    limiter.fail(ip);
    throw generic;
  }
  if (user.locked_until && user.locked_until > nowVN()) {
    throw new HttpError(429, `Tài khoản tạm khóa do nhập sai nhiều lần. Thử lại sau ${formatVN(user.locked_until).slice(11)}.`);
  }
  if (!verifyPassword(String(password || ''), user.password_hash)) {
    limiter.fail(ip);
    const attempts = user.failed_attempts + 1;
    if (attempts >= MAX_FAILED) {
      db.prepare('UPDATE users SET failed_attempts = 0, locked_until = ? WHERE id = ?').run(toVN(nowMs() + LOCK_MINUTES * 60000), user.id);
    } else {
      db.prepare('UPDATE users SET failed_attempts = ? WHERE id = ?').run(attempts, user.id);
    }
    throw generic;
  }
  if (!user.active) throw generic;
  db.prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?').run(user.id);
  return user;
}
