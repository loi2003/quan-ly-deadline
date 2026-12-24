// Task: quy tắc phân quyền và nghiệp vụ. Mọi hàm đều nhận `user` và tự kiểm tra quyền,
// nên dù gọi từ route nào cũng không vượt quyền được.
import { badRequest, forbidden, notFound } from '../errors.js';
import { getSetting, normalizeText, tx } from '../db.js';
import { nowVN, todayVN, addDays, daysBetween, normalizeDateTime, formatVN, isRealDate } from '../time.js';

export const STATUSES = ['todo', 'doing', 'done'];
export const STATUS_LABEL = { todo: 'Chưa làm', doing: 'Đang làm', done: 'Hoàn thành' };
export const REPEAT_LABEL = { none: 'Không lặp', weekly: 'Hằng tuần', monthly: 'Hằng tháng', quarterly: 'Hằng quý', yearly: 'Hằng năm' };

/**
 * Hạn của kỳ kế tiếp. Giữ nguyên giờ. Lặp theo tháng/quý/năm thì giữ "ngày gốc" trong tháng (repeatDay):
 * tháng không có ngày đó thì lấy ngày cuối tháng, tháng sau lại về đúng ngày gốc (31/1 -> 28/2 -> 31/3).
 */
export function nextDue(dueAt, repeat, repeatDay) {
  const date = dueAt.slice(0, 10);
  const time = dueAt.slice(10);
  if (repeat === 'weekly') return addDays(date, 7) + time;
  const months = { monthly: 1, quarterly: 3, yearly: 12 }[repeat];
  const [y, m, d] = date.split('-').map(Number);
  const index = m - 1 + months;
  const ny = y + Math.floor(index / 12);
  const nm = (index % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  const p2 = (n) => String(n).padStart(2, '0');
  return `${ny}-${p2(nm)}-${p2(Math.min(repeatDay || d, last))}${time}`;
}

// ---------- Quy tắc phân quyền ----------

/** Admin: mọi task. Trưởng phòng: task của phòng mình. Nhân viên: task giao cho mình. */
export function canViewTask(user, task) {
  if (user.role === 'admin') return true;
  if (user.role === 'manager') return task.department_id === user.department_id;
  return task.assignee_id === user.id;
}

/** Sửa toàn bộ / xóa: admin, hoặc trưởng phòng của đúng phòng đó. */
export function canManageTask(user, task) {
  if (user.role === 'admin') return true;
  return user.role === 'manager' && task.department_id === user.department_id;
}

function scope(user) {
  if (user.role === 'admin') return { sql: '1 = 1', args: [] };
  if (user.role === 'manager') return { sql: 't.department_id = ?', args: [user.department_id] };
  return { sql: 't.assignee_id = ?', args: [user.id] };
}

// ---------- Trễ hạn / sắp đến hạn (luôn tính, không lưu) ----------

export const isOverdue = (task, now = nowVN()) => task.status !== 'done' && task.due_at < now;

export function dueSoonLimit(db) {
  return addDays(todayVN(), Number(getSetting(db, 'due_soon_days'))) + 'T23:59:59';
}

function decorate(db, t, now, soonLimit) {
  const overdue = isOverdue(t, now);
  return {
    ...t,
    overdue,
    due_soon: t.status !== 'done' && !overdue && t.due_at <= soonLimit,
    days_left: daysBetween(now, t.due_at), // âm = đã qua ngày hạn
    completed_late: t.status === 'done' && !!t.completed_at && t.completed_at > t.due_at,
  };
}

const SELECT = `SELECT t.id, t.title, t.description, t.department_id, d.name AS department_name,
    t.assignee_id, u.full_name AS assignee_name, t.due_at, t.status, t.completed_at, t.created_at, t.updated_at,
    t.repeat, t.repeat_day, t.repeat_spawned
  FROM tasks t JOIN departments d ON d.id = t.department_id LEFT JOIN users u ON u.id = t.assignee_id`;

// ---------- Đọc ----------

export function listTasks(db, user, f = {}) {
  const now = nowVN();
  const soonLimit = dueSoonLimit(db);
  const sc = scope(user);
  const where = ['t.deleted_at IS NULL', sc.sql];
  const args = [...sc.args];
  if (f.department_id) {
    where.push('t.department_id = ?');
    args.push(Number(f.department_id));
  }
  if (f.assignee_id === 'none') where.push('t.assignee_id IS NULL');
  else if (f.assignee_id) {
    where.push('t.assignee_id = ?');
    args.push(Number(f.assignee_id));
  }
  if (STATUSES.includes(f.status)) {
    where.push('t.status = ?');
    args.push(f.status);
  } else if (f.status === 'overdue') {
    where.push("t.status != 'done' AND t.due_at < ?");
    args.push(now);
  } else if (f.status === 'due_soon') {
    where.push("t.status != 'done' AND t.due_at >= ? AND t.due_at <= ?");
    args.push(now, soonLimit);
  } else if (f.status === 'open') {
    where.push("t.status != 'done'");
  }
  if (f.q) {
    where.push("t.search_text LIKE ? ESCAPE '\\'");
    args.push('%' + normalizeText(f.q).replace(/[\\%_]/g, '\\$&') + '%');
  }
  const limit = Math.min(Math.max(Number(f.limit) || 50, 1), 200);
  const offset = Math.max(Number(f.offset) || 0, 0);
  const w = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS n FROM tasks t WHERE ${w}`).get(...args).n;
  // Việc chưa xong lên trước, hạn gần nhất (kể cả đã trễ) lên đầu; việc đã xong xếp sau, mới xong lên trước.
  const items = db
    .prepare(
      `${SELECT} WHERE ${w}
       ORDER BY (t.status = 'done'), CASE WHEN t.status = 'done' THEN NULL ELSE t.due_at END, t.completed_at DESC, t.id
       LIMIT ? OFFSET ?`,
    )
    .all(...args, limit, offset)
    .map((t) => decorate(db, t, now, soonLimit));
  const summary = db
    .prepare(
      `SELECT
         COALESCE(SUM(t.status != 'done' AND t.due_at < ?), 0) AS overdue,
         COALESCE(SUM(t.status != 'done' AND t.due_at >= ? AND t.due_at <= ?), 0) AS due_soon,
         COALESCE(SUM(t.status != 'done'), 0) AS open
       FROM tasks t WHERE t.deleted_at IS NULL AND ${sc.sql}`,
    )
    .get(now, now, soonLimit, ...sc.args);
  return { items, total, summary };
}

/**
 * Tổng quan theo tuần (thứ Hai đến Chủ nhật) chứa ngày `date`. Phạm vi theo đúng quyền như danh sách task:
 * admin mọi phòng (lọc được), trưởng phòng phòng mình, nhân viên chỉ việc của mình.
 */
export function weekOverview(db, user, f = {}) {
  const now = nowVN();
  const today = now.slice(0, 10);
  const date = f.date || today;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m || !isRealDate(Number(m[1]), Number(m[2]), Number(m[3])) || Number(m[1]) < 2000 || Number(m[1]) > 2100) throw badRequest('Ngày không hợp lệ');
  const dow = new Date(date + 'T00:00:00Z').getUTCDay(); // 0 = Chủ nhật
  const from = addDays(date, -((dow + 6) % 7));
  const to = addDays(from, 6);
  const soonLimit = dueSoonLimit(db);
  const sc = scope(user);
  const where = ['t.deleted_at IS NULL', sc.sql];
  const args = [...sc.args];
  if (f.department_id) {
    where.push('t.department_id = ?');
    args.push(Number(f.department_id));
  }
  const rows = db
    .prepare(`${SELECT} WHERE ${where.join(' AND ')} AND ((t.due_at >= ? AND t.due_at <= ?) OR (t.status != 'done' AND t.due_at < ?)) ORDER BY t.due_at, t.id`)
    .all(...args, from + 'T00:00:00', to + 'T23:59:59', now)
    .map(({ description: _d, ...t }) => decorate(db, t, now, soonLimit));
  const days = Array.from({ length: 7 }, (_, i) => ({ date: addDays(from, i), tasks: [] }));
  const people = new Map();
  for (const t of rows) {
    const inWeek = t.due_at.slice(0, 10) >= from && t.due_at.slice(0, 10) <= to;
    if (inWeek) days[daysBetween(from, t.due_at)].tasks.push(t);
    const key = `${t.department_id}|${t.assignee_id ?? 0}`;
    if (!people.has(key)) people.set(key, { user_id: t.assignee_id, name: t.assignee_name || '(Chưa giao)', department_name: t.department_name, overdue: 0, due_week: 0, done_week: 0 });
    const p = people.get(key);
    if (t.overdue) p.overdue += 1;
    else if (inWeek) p[t.status === 'done' ? 'done_week' : 'due_week'] += 1;
  }
  return {
    from,
    to,
    today,
    overdue: rows.filter((t) => t.overdue),
    days,
    people: user.role === 'staff' ? [] : [...people.values()].sort((a, b) => b.overdue - a.overdue || b.due_week - a.due_week || a.name.localeCompare(b.name, 'vi')),
  };
}

function loadTask(db, user, id) {
  const t = db.prepare(`${SELECT} WHERE t.id = ? AND t.deleted_at IS NULL`).get(id);
  // Không có quyền xem thì trả lời như không tồn tại, để không lộ thông tin.
  if (!t || !canViewTask(user, t)) throw notFound('Không tìm thấy task');
  return t;
}

export function getTask(db, user, id) {
  const t = loadTask(db, user, id);
  const history = db
    .prepare(
      `SELECT h.at, h.action, h.changes, u.full_name AS user_name
       FROM task_history h LEFT JOIN users u ON u.id = h.user_id WHERE h.task_id = ? ORDER BY h.id DESC`,
    )
    .all(id)
    .map((h) => ({ ...h, changes: JSON.parse(h.changes) }));
  return { ...decorate(db, t, nowVN(), dueSoonLimit(db)), can_manage: canManageTask(user, t), history };
}

// ---------- Kiểm tra dữ liệu ----------

function cleanTitle(v) {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  if (!s || s.length > 200) throw badRequest('Tên task phải có từ 1 đến 200 ký tự');
  return s;
}
function cleanDescription(v) {
  const s = String(v ?? '').trim();
  if (s.length > 5000) throw badRequest('Mô tả tối đa 5000 ký tự');
  return s;
}
function cleanDue(v) {
  const s = normalizeDateTime(v);
  if (!s) throw badRequest('Hạn không hợp lệ (cần đủ ngày và giờ)');
  return s;
}
function cleanCompletedAt(v) {
  const s = normalizeDateTime(v);
  if (!s) throw badRequest('Ngày hoàn thành không hợp lệ');
  if (s > nowVN()) throw badRequest('Ngày hoàn thành không được ở tương lai');
  return s;
}
function cleanRepeat(v) {
  const r = v === undefined || v === null || v === '' ? 'none' : String(v);
  if (!(r in REPEAT_LABEL)) throw badRequest('Kiểu lặp lại không hợp lệ');
  return r;
}
function activeDepartment(db, id) {
  const d = db.prepare('SELECT id, name, active FROM departments WHERE id = ?').get(Number(id) || 0);
  if (!d) throw badRequest('Phòng ban không tồn tại');
  if (!d.active) throw badRequest('Phòng ban này đã ngừng dùng');
  return d;
}
/** Người phụ trách phải đang hoạt động và thuộc đúng phòng của task. */
function assigneeIn(db, assigneeId, departmentId) {
  if (assigneeId === null || assigneeId === undefined || assigneeId === '') return null;
  const u = db.prepare('SELECT id, full_name, department_id, active FROM users WHERE id = ?').get(Number(assigneeId) || 0);
  if (!u || !u.active) throw badRequest('Người phụ trách không tồn tại hoặc đã ngừng dùng');
  if (u.department_id !== departmentId) throw badRequest('Người phụ trách phải thuộc phòng ban của task');
  return u;
}

const searchText = (title, description) => normalizeText(`${title} ${description}`);

function addHistory(db, taskId, userId, action, changes = []) {
  db.prepare('INSERT INTO task_history(task_id, user_id, at, action, changes) VALUES(?, ?, ?, ?, ?)').run(
    taskId,
    userId,
    nowVN(),
    action,
    JSON.stringify(changes),
  );
}

// ---------- Ghi ----------

/** Thêm một task đã kiểm tra xong (dùng chung cho tạo tay và nhập Excel). */
export function insertTask(db, userId, t, action = 'create') {
  const now = nowVN();
  const r = db
    .prepare(
      `INSERT INTO tasks(title, description, search_text, department_id, assignee_id, due_at, status, completed_at, created_by, created_at, updated_at, repeat, repeat_day)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(t.title, t.description, searchText(t.title, t.description), t.department_id, t.assignee_id, t.due_at, t.status, t.completed_at, userId, now, now, t.repeat || 'none', t.repeat && t.repeat !== 'none' ? t.repeat_day || Number(t.due_at.slice(8, 10)) : null);
  const id = Number(r.lastInsertRowid);
  addHistory(db, id, userId, action);
  return id;
}

export function createTask(db, user, input, notify = () => {}) {
  if (user.role === 'staff') throw forbidden('Chỉ trưởng phòng hoặc admin được tạo task');
  const deptId = user.role === 'manager' ? (input.department_id ?? user.department_id) : input.department_id;
  if (user.role === 'manager' && Number(deptId) !== user.department_id) throw forbidden('Bạn chỉ được tạo task trong phòng mình');
  const dept = activeDepartment(db, deptId);
  const status = input.status ?? 'todo';
  if (!STATUSES.includes(status)) throw badRequest('Trạng thái không hợp lệ');
  const t = {
    title: cleanTitle(input.title),
    description: cleanDescription(input.description),
    department_id: dept.id,
    assignee_id: assigneeIn(db, input.assignee_id, dept.id)?.id ?? null,
    due_at: cleanDue(input.due_at),
    status,
    completed_at: status === 'done' ? (input.completed_at ? cleanCompletedAt(input.completed_at) : nowVN()) : null,
    repeat: cleanRepeat(input.repeat),
  };
  const id = tx(db, () => insertTask(db, user.id, t));
  if (t.assignee_id) notify({ type: 'assigned', task: { ...t, id }, actor: user });
  return id;
}

export function updateTask(db, user, id, patch, notify = () => {}) {
  const old = loadTask(db, user, id);
  const manage = canManageTask(user, old);
  const keys = Object.keys(patch || {});
  if (!keys.length) throw badRequest('Không có gì để cập nhật');
  if (!manage) {
    // Nhân viên: chỉ được đổi trạng thái task của mình.
    if (keys.some((k) => k !== 'status')) throw forbidden('Bạn chỉ được cập nhật trạng thái');
  }
  const next = { ...old };
  const changes = [];
  const change = (field, from, to) => changes.push({ field, from, to });

  if (patch.title !== undefined) {
    next.title = cleanTitle(patch.title);
    if (next.title !== old.title) change('Tên', old.title, next.title);
  }
  if (patch.description !== undefined) {
    next.description = cleanDescription(patch.description);
    if (next.description !== old.description) change('Mô tả', old.description, next.description);
  }
  if (patch.department_id !== undefined && Number(patch.department_id) !== old.department_id) {
    if (user.role !== 'admin') throw forbidden('Chỉ admin được chuyển task sang phòng khác');
    const dept = activeDepartment(db, patch.department_id);
    next.department_id = dept.id;
    change('Phòng ban', old.department_name, dept.name);
  }
  if (patch.assignee_id !== undefined || next.department_id !== old.department_id) {
    const raw = patch.assignee_id !== undefined ? patch.assignee_id : old.assignee_id;
    const wanted = raw === null || raw === undefined || raw === '' ? null : Number(raw);
    const unchanged = wanted === old.assignee_id && next.department_id === old.department_id;
    if (!unchanged) {
      const u = assigneeIn(db, wanted, next.department_id);
      next.assignee_id = u?.id ?? null;
      if (next.assignee_id !== old.assignee_id) change('Người phụ trách', old.assignee_name || '(chưa giao)', u?.full_name || '(chưa giao)');
    }
  }
  if (patch.due_at !== undefined) {
    next.due_at = cleanDue(patch.due_at);
    if (next.due_at !== old.due_at) change('Hạn', formatVN(old.due_at), formatVN(next.due_at));
  }
  if (patch.status !== undefined) {
    if (!STATUSES.includes(patch.status)) throw badRequest('Trạng thái không hợp lệ');
    next.status = patch.status;
    if (next.status !== old.status) change('Trạng thái', STATUS_LABEL[old.status], STATUS_LABEL[next.status]);
  }
  if (patch.repeat !== undefined) {
    next.repeat = cleanRepeat(patch.repeat);
    if (next.repeat !== old.repeat) change('Lặp lại', REPEAT_LABEL[old.repeat], REPEAT_LABEL[next.repeat]);
  }
  // Ngày gốc trong tháng đi theo hạn do người quản lý đặt (đổi hạn hoặc đổi kiểu lặp thì tính lại).
  if (next.repeat === 'none') next.repeat_day = null;
  else if (next.repeat !== old.repeat || next.due_at !== old.due_at || !old.repeat_day) next.repeat_day = Number(next.due_at.slice(8, 10));
  // Ngày hoàn thành đi theo trạng thái: xong thì ghi nhận, mở lại thì xóa.
  if (next.status !== 'done') next.completed_at = null;
  else if (patch.completed_at) next.completed_at = cleanCompletedAt(patch.completed_at);
  else if (old.status !== 'done') next.completed_at = nowVN();
  if (next.completed_at !== old.completed_at && old.status === 'done' && next.status === 'done') {
    change('Ngày hoàn thành', formatVN(old.completed_at), formatVN(next.completed_at));
  }

  if (!changes.length) return id;
  // Task lặp lại vừa được hoàn thành lần đầu: tự tạo kỳ kế tiếp (chỉ một lần, kể cả khi sau đó mở lại rồi hoàn thành lại).
  const spawn = old.status !== 'done' && next.status === 'done' && next.repeat !== 'none' && !old.repeat_spawned;
  let spawned = null;
  tx(db, () => {
    if (spawn) {
      const dept = db.prepare('SELECT active FROM departments WHERE id = ?').get(next.department_id);
      const who = next.assignee_id ? db.prepare('SELECT active, department_id FROM users WHERE id = ?').get(next.assignee_id) : null;
      if (dept?.active) {
        const nextId = insertTask(db, user.id, {
          title: next.title,
          description: next.description,
          department_id: next.department_id,
          assignee_id: who?.active && who.department_id === next.department_id ? next.assignee_id : null,
          due_at: nextDue(next.due_at, next.repeat, next.repeat_day),
          status: 'todo',
          completed_at: null,
          repeat: next.repeat,
          repeat_day: next.repeat_day,
        }, 'repeat');
        spawned = db.prepare('SELECT id, title, due_at, status, assignee_id, department_id FROM tasks WHERE id = ?').get(nextId);
        changes.push({ field: 'Kỳ kế tiếp', from: 'chưa có', to: `đã tự tạo, hạn ${formatVN(db.prepare('SELECT due_at FROM tasks WHERE id = ?').get(nextId).due_at)}` });
      }
      db.prepare('UPDATE tasks SET repeat_spawned = 1 WHERE id = ?').run(id);
    }
    db.prepare('UPDATE tasks SET repeat = ?, repeat_day = ? WHERE id = ?').run(next.repeat, next.repeat_day, id);
    db.prepare(
      `UPDATE tasks SET title = ?, description = ?, search_text = ?, department_id = ?, assignee_id = ?, due_at = ?,
         status = ?, completed_at = ?, updated_at = ? WHERE id = ?`,
    ).run(
      next.title,
      next.description,
      searchText(next.title, next.description),
      next.department_id,
      next.assignee_id,
      next.due_at,
      next.status,
      next.completed_at,
      nowVN(),
      id,
    );
    addHistory(db, id, user.id, 'update', changes);
  });
  // Báo ngay cho người liên quan (không báo cho chính người vừa sửa).
  if (next.assignee_id !== old.assignee_id) {
    if (next.assignee_id) notify({ type: 'assigned', task: next, actor: user });
    if (old.assignee_id) notify({ type: 'unassigned', task: next, actor: user, userId: old.assignee_id });
  } else if (next.due_at !== old.due_at) notify({ type: 'due', task: next, actor: user, oldDue: old.due_at });
  if (spawned?.assignee_id) notify({ type: 'assigned', task: spawned, actor: user });
  return id;
}

/** Ghi chú trên task: ai xem được task thì ghi chú được (nhân viên phụ trách, trưởng phòng, admin). */
export function addComment(db, user, id, body, notify = () => {}) {
  const task = loadTask(db, user, id); // không có quyền xem thì báo "không tìm thấy"
  const text = String(body ?? '').trim();
  if (!text || text.length > 1000) throw badRequest('Ghi chú phải có từ 1 đến 1000 ký tự');
  addHistory(db, id, user.id, 'comment', { text });
  notify({ type: 'comment', task, actor: user, text });
  return id;
}

/** Mọi task khớp bộ lọc (tối đa 5000), theo đúng quyền của người xem — dùng cho xuất Excel. */
export function listAllTasks(db, user, f = {}) {
  const items = [];
  for (let offset = 0; offset < 5000; offset += 200) {
    const page = listTasks(db, user, { ...f, limit: 200, offset });
    items.push(...page.items);
    if (items.length >= page.total) break;
  }
  return items;
}

export function deleteTask(db, user, id) {
  const t = loadTask(db, user, id);
  if (!canManageTask(user, t)) throw forbidden('Chỉ trưởng phòng hoặc admin được xóa task');
  tx(db, () => {
    db.prepare('UPDATE tasks SET deleted_at = ? WHERE id = ?').run(nowVN(), id); // xóa mềm, giữ lịch sử
    addHistory(db, id, user.id, 'delete');
  });
}
