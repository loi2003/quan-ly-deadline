// Phòng ban và người dùng. Chỉ admin được thêm/sửa; kiểm tra vai trò nằm ở tầng route (app.js).
import { badRequest, notFound } from '../errors.js';
import { normalizeText } from '../db.js';
import { nowVN } from '../time.js';
import { hashPassword, generateTempPassword, destroyUserSessions } from '../auth.js';

export const ROLES = ['admin', 'manager', 'staff'];

// ---------- Phòng ban ----------

export function listDepartments(db, { includeInactive = false } = {}) {
  return db.prepare(`SELECT id, name, active FROM departments ${includeInactive ? '' : 'WHERE active = 1'} ORDER BY active DESC, name`).all();
}

function cleanDeptName(db, name, exceptId) {
  const clean = String(name ?? '').replace(/\s+/g, ' ').trim();
  if (!clean || clean.length > 100) throw badRequest('Tên phòng ban phải có từ 1 đến 100 ký tự');
  const dup = db.prepare('SELECT id FROM departments WHERE name_key = ?').get(normalizeText(clean));
  if (dup && dup.id !== exceptId) throw badRequest('Đã có phòng ban tên này');
  return clean;
}

export function createDepartment(db, input) {
  const name = cleanDeptName(db, input?.name);
  const r = db.prepare('INSERT INTO departments(name, name_key, created_at) VALUES(?, ?, ?)').run(name, normalizeText(name), nowVN());
  return { id: Number(r.lastInsertRowid), name, active: 1 };
}

export function updateDepartment(db, id, input) {
  const dept = db.prepare('SELECT * FROM departments WHERE id = ?').get(id);
  if (!dept) throw notFound('Không tìm thấy phòng ban');
  const name = input.name !== undefined ? cleanDeptName(db, input.name, id) : dept.name;
  const active = input.active !== undefined ? (input.active ? 1 : 0) : dept.active;
  db.prepare('UPDATE departments SET name = ?, name_key = ?, active = ? WHERE id = ?').run(name, normalizeText(name), active, id);
  return { id, name, active };
}

// ---------- Người dùng ----------

const USER_COLS = `u.id, u.username, u.full_name, u.email, u.role, u.department_id, d.name AS department_name,
  u.active, u.must_change_password, u.locked_until`;

export function listUsers(db, viewer) {
  if (viewer.role === 'admin') {
    return db.prepare(`SELECT ${USER_COLS} FROM users u LEFT JOIN departments d ON d.id = u.department_id ORDER BY u.active DESC, u.full_name`).all();
  }
  // Trưởng phòng chỉ thấy người đang hoạt động trong phòng mình, và chỉ các thông tin cần để giao việc.
  return db
    .prepare('SELECT id, username, full_name, role, department_id FROM users WHERE department_id = ? AND active = 1 ORDER BY full_name')
    .all(viewer.department_id);
}

function validateUserFields(db, f) {
  const full_name = String(f.full_name ?? '').replace(/\s+/g, ' ').trim();
  if (!full_name || full_name.length > 100) throw badRequest('Họ tên phải có từ 1 đến 100 ký tự');
  const email = String(f.email ?? '').trim().toLowerCase() || null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest('Email không hợp lệ');
  if (!ROLES.includes(f.role)) throw badRequest('Vai trò không hợp lệ');
  let department_id = f.department_id ? Number(f.department_id) : null;
  if (f.role !== 'admin' && !department_id) throw badRequest('Trưởng phòng và nhân viên phải thuộc một phòng ban');
  if (department_id) {
    const dept = db.prepare('SELECT id, active FROM departments WHERE id = ?').get(department_id);
    if (!dept) throw badRequest('Phòng ban không tồn tại');
    if (!dept.active && f.active !== 0) throw badRequest('Phòng ban này đã ngừng dùng');
  }
  return { full_name, email, role: f.role, department_id };
}

export function createUser(db, input) {
  const username = String(input?.username ?? '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
    throw badRequest('Tên đăng nhập gồm 3–32 ký tự: chữ thường không dấu, số, dấu chấm, gạch ngang, gạch dưới');
  }
  if (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) throw badRequest('Tên đăng nhập đã tồn tại');
  const f = validateUserFields(db, input);
  // Mật khẩu tạm chỉ trả về một lần cho admin, không lưu dạng rõ, không ghi log.
  const tempPassword = input.password ?? generateTempPassword();
  const r = db
    .prepare(
      `INSERT INTO users(username, full_name, email, role, department_id, password_hash, must_change_password, created_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(username, f.full_name, f.email, f.role, f.department_id, hashPassword(tempPassword), input.must_change_password === 0 ? 0 : 1, nowVN());
  return { id: Number(r.lastInsertRowid), username, temp_password: tempPassword };
}

function activeAdminCount(db, exceptId) {
  return db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id != ?").get(exceptId).n;
}

export function updateUser(db, actor, id, input) {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!user) throw notFound('Không tìm thấy người dùng');
  const active = input.active !== undefined ? (input.active ? 1 : 0) : user.active;
  const f = validateUserFields(db, {
    full_name: input.full_name ?? user.full_name,
    email: input.email !== undefined ? input.email : user.email,
    role: input.role ?? user.role,
    department_id: input.department_id !== undefined ? input.department_id : user.department_id,
    active,
  });
  const losesAdmin = user.role === 'admin' && user.active && (f.role !== 'admin' || !active);
  if (losesAdmin && id === actor.id) throw badRequest('Bạn không thể tự bỏ quyền admin hoặc tự ngừng tài khoản của mình');
  if (losesAdmin && activeAdminCount(db, id) === 0) throw badRequest('Phải còn ít nhất một admin đang hoạt động');
  db.prepare('UPDATE users SET full_name = ?, email = ?, role = ?, department_id = ?, active = ? WHERE id = ?').run(
    f.full_name,
    f.email,
    f.role,
    f.department_id,
    active,
    id,
  );
  if (!active) destroyUserSessions(db, id);
  return { id, warnings: managerGone(db, user, { ...f, active }) };
}

/** Phòng đang hoạt động, có người hoặc có việc chưa xong, mà không còn trưởng phòng nào đang hoạt động. */
export function departmentsWithoutManager(db) {
  return db
    .prepare(
      `SELECT d.id, d.name FROM departments d WHERE d.active = 1
         AND NOT EXISTS (SELECT 1 FROM users u WHERE u.department_id = d.id AND u.role = 'manager' AND u.active = 1)
         AND (EXISTS (SELECT 1 FROM users u WHERE u.department_id = d.id AND u.active = 1)
           OR EXISTS (SELECT 1 FROM tasks t WHERE t.department_id = d.id AND t.deleted_at IS NULL AND t.status != 'done'))
       ORDER BY d.name`,
    )
    .all();
}

/**
 * Một trưởng phòng vừa nghỉ (ngừng tài khoản, đổi vai trò hoặc chuyển phòng). Bot Zalo của phòng thuộc về Zalo của
 * người đã kích hoạt nó, nên nếu chính người đó nghỉ — hoặc phòng không còn trưởng phòng nào — thì bot của phòng tự tắt
 * (phòng quay về bot tổng). Trả về các câu cảnh báo để báo cho admin.
 */
function managerGone(db, before, after) {
  const was = before.role === 'manager' && before.active && before.department_id;
  const still = after.role === 'manager' && after.active && after.department_id === before.department_id;
  if (!was || still) return [];
  const dept = db.prepare('SELECT id, name, zalo_token, zalo_bot_owner FROM departments WHERE id = ?').get(before.department_id);
  const left = db.prepare("SELECT COUNT(*) AS n FROM users WHERE department_id = ? AND role = 'manager' AND active = 1").get(dept.id).n;
  const out = [];
  if (dept.zalo_token && (dept.zalo_bot_owner === before.id || left === 0)) {
    db.prepare("UPDATE departments SET zalo_token = '', zalo_bot_name = '', zalo_bot_link = '', zalo_bot_owner = NULL WHERE id = ?").run(dept.id);
    out.push(`Bot Zalo riêng của phòng ${dept.name} đã tự tắt vì trưởng phòng ${before.full_name} không còn phụ trách. Phòng này tạm dùng bot tổng; mọi người trong phòng cần liên kết lại, và trưởng phòng mới cần kích hoạt bot mới.`);
  }
  if (left === 0) out.push(`Phòng ${dept.name} không còn trưởng phòng. Cần bổ sung trưởng phòng; trong lúc chờ, tin báo trễ hạn của phòng này được gửi cho admin.`);
  return out;
}

export function resetPassword(db, id) {
  const user = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
  if (!user) throw notFound('Không tìm thấy người dùng');
  const tempPassword = generateTempPassword();
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, failed_attempts = 0, locked_until = NULL WHERE id = ?').run(
    hashPassword(tempPassword),
    id,
  );
  destroyUserSessions(db, id);
  return { id, temp_password: tempPassword };
}
