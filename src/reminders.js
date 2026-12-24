// Nhắc hạn tự động.
//
// Mỗi ngày, từ giờ gửi trở đi, phần mềm làm 2 bước tách rời:
//   1. LẬP DANH SÁCH (planDay): tính ai cần nhận gì, ghi mỗi (người, kênh) một dòng vào bảng notifications.
//      Khóa duy nhất "reminder|ngày|người|kênh" khiến cơ sở dữ liệu tự chặn dòng thứ hai => không gửi trùng,
//      kể cả khi máy khởi động lại. Bảng reminder_runs ghi ngày nào đã lập xong.
//   2. GỬI (deliverPending): gửi từng dòng đang chờ; lỗi thì thử lại sau 5, 15, 60 phút; hết lượt thì báo admin.
// Máy tắt đúng giờ gửi: lần kiểm tra đầu tiên sau khi bật lại (cùng ngày) thấy chưa lập danh sách nên gửi bù.
import { getSetting, tx } from './db.js';
import { nowMs, nowVN, todayVN, toVN, daysBetween, formatVN, addDays } from './time.js';
import { planReports, reportAttachments } from './reportMail.js';

const RETRY_MINUTES = [5, 15, 60]; // sau lần lỗi thứ 1, 2, 3
const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;
const KEEP_LOG_DAYS = 90;

export const reminderDays = (db) =>
  getSetting(db, 'reminder_days')
    .split(',')
    .map(Number)
    .filter((n) => Number.isInteger(n));

/**
 * Tính ai cần nhận gì vào lúc này. Trả về Map: user.id -> { user, mineOverdue, mineDue, deptOverdue, unassigned }.
 *  - Còn đúng 7/5/3/1 ngày (theo ngày lịch): nhắc người phụ trách.
 *  - Đã quá hạn mà chưa xong: báo người phụ trách VÀ trưởng phòng, mỗi ngày.
 *  - Chưa có người phụ trách (hoặc người đó đã ngừng dùng): báo trưởng phòng.
 *  - Phòng không có trưởng phòng đang hoạt động: báo admin, để không task nào bị bỏ sót.
 */
export function collectDigests(db) {
  const now = nowVN();
  const today = now.slice(0, 10);
  const milestones = reminderDays(db);
  const users = db.prepare('SELECT id, full_name, email, zalo_chat_id, zalo_bot, role, department_id FROM users WHERE active = 1').all();
  const byId = new Map(users.map((u) => [u.id, u]));
  const admins = users.filter((u) => u.role === 'admin');
  const headsOf = (deptId) => {
    const managers = users.filter((u) => u.role === 'manager' && u.department_id === deptId);
    return managers.length ? managers : admins;
  };
  const digests = new Map();
  const add = (user, section, item) => {
    if (!digests.has(user.id)) digests.set(user.id, { user, mineOverdue: [], mineDue: [], deptOverdue: [], unassigned: [] });
    digests.get(user.id)[section].push(item);
  };
  const tasks = db
    .prepare(
      `SELECT t.id, t.title, t.due_at, t.assignee_id, t.department_id, d.name AS department_name
       FROM tasks t JOIN departments d ON d.id = t.department_id
       WHERE t.deleted_at IS NULL AND t.status != 'done' ORDER BY t.due_at, t.id`,
    )
    .all();
  for (const t of tasks) {
    const assignee = byId.get(t.assignee_id) || null;
    const overdue = t.due_at < now;
    const days = daysBetween(today, t.due_at); // số ngày còn lại; âm nếu đã qua ngày hạn
    const item = { id: t.id, title: t.title, due_at: t.due_at, overdue, days, assignee_name: assignee?.full_name || null, department_name: t.department_name };
    if (overdue) {
      if (assignee) add(assignee, 'mineOverdue', item);
      for (const h of headsOf(t.department_id)) if (h.id !== assignee?.id) add(h, assignee ? 'deptOverdue' : 'unassigned', item);
    } else if (milestones.includes(days)) {
      if (assignee) add(assignee, 'mineDue', item);
      else for (const h of headsOf(t.department_id)) add(h, 'unassigned', item);
    }
  }
  return digests;
}

const when = (i) => (i.overdue ? (i.days < 0 ? `trễ ${-i.days} ngày` : 'vừa quá hạn hôm nay') : i.days === 0 ? 'hết hạn hôm nay' : `còn ${i.days} ngày`);

/** Soạn MỘT tin gộp cho một người. maxLength: giới hạn ký tự của kênh (Zalo 2000), tính cả tiêu đề. */
export function renderDigest(db, d, maxLength) {
  const overdueCount = d.mineOverdue.length + d.deptOverdue.length + d.unassigned.filter((i) => i.overdue).length;
  const count = d.mineOverdue.length + d.mineDue.length + d.deptOverdue.length + d.unassigned.length;
  const parts = [overdueCount && `${overdueCount} task trễ hạn`, count - overdueCount && `${count - overdueCount} task sắp đến hạn`].filter(Boolean);
  const subject = `[Nhắc hạn ${formatVN(todayVN())}] ${parts.join(', ')}`;
  const url = getSetting(db, 'app_url');
  const head = `Chào ${d.user.full_name},`;
  const foot = url ? `Mở phần mềm để cập nhật: ${url}` : 'Mở phần mềm quản lý deadline để cập nhật.';
  const sections = [
    ['TASK CỦA BẠN ĐÃ TRỄ HẠN', d.mineOverdue, (i) => `• ${i.title} — hạn ${formatVN(i.due_at)}, ${when(i)}`],
    ['TASK CỦA BẠN SẮP ĐẾN HẠN', d.mineDue, (i) => `• ${i.title} — hạn ${formatVN(i.due_at)}, ${when(i)}`],
    ['TASK TRỄ HẠN TRONG PHÒNG', d.deptOverdue, (i) => `• ${i.title} — ${i.assignee_name}, ${i.department_name} — hạn ${formatVN(i.due_at)}, ${when(i)}`],
    ['TASK CHƯA CÓ NGƯỜI PHỤ TRÁCH', d.unassigned, (i) => `• ${i.title} — ${i.department_name} — hạn ${formatVN(i.due_at)}, ${when(i)}`],
  ].filter(([, items]) => items.length);

  const build = (limitPerSection) => {
    const lines = [head];
    let hidden = 0;
    for (const [title, items, fmt] of sections) {
      lines.push('', `${title} (${items.length})`, ...items.slice(0, limitPerSection).map(fmt));
      hidden += Math.max(0, items.length - limitPerSection);
    }
    if (hidden) lines.push('', `… và ${hidden} task khác, xem đầy đủ trong phần mềm.`);
    lines.push('', foot);
    return lines.join('\n');
  };
  let limit = Infinity;
  let body = build(limit);
  // Tin quá dài so với kênh: bớt dần số task liệt kê ở mỗi mục, ghi rõ còn bao nhiêu task chưa liệt kê.
  if (maxLength) {
    const budget = maxLength - subject.length - 2;
    limit = Math.max(...sections.map(([, items]) => items.length));
    while (body.length > budget && limit > 1) body = build(--limit);
    if (body.length > budget) body = body.slice(0, budget - 1) + '…';
  }
  return { subject, body, count };
}

const isWeekend = (date) => [0, 6].includes(new Date(date + 'T00:00:00Z').getUTCDay());

/** Hôm nay đã đến lúc lập danh sách chưa? */
export function isDue(db) {
  const today = todayVN();
  if (nowVN().slice(11, 16) < getSetting(db, 'send_time')) return false;
  if (getSetting(db, 'send_weekends') !== '1' && isWeekend(today)) return false;
  return !db.prepare('SELECT 1 FROM reminder_runs WHERE date = ?').get(today);
}

/**
 * Bước 1: lập danh sách tin của hôm nay. Gọi lại nhiều lần cũng không tạo dòng trùng (INSERT OR IGNORE trên khóa duy nhất).
 * Trả về số dòng mới được thêm.
 */
export function planDay(db, channels) {
  const today = todayVN();
  const now = nowVN();
  const ready = channels.filter((c) => c.isReady(db));
  const insert = db.prepare(
    `INSERT OR IGNORE INTO notifications(dedupe_key, date, user_id, channel, kind, status, last_error, subject, body, task_count, created_at)
     VALUES(?, ?, ?, ?, 'reminder', ?, ?, ?, ?, ?, ?)`,
  );
  return tx(db, () => {
    let added = 0;
    for (const d of collectDigests(db).values()) {
      const targets = ready.filter((c) => c.addressOf(d.user, db));
      for (const c of targets) {
        const m = renderDigest(db, d, c.maxLength);
        added += Number(insert.run(`reminder|${today}|${d.user.id}|${c.id}`, today, d.user.id, c.id, 'pending', null, m.subject, m.body, m.count, now).changes);
      }
      if (!targets.length) {
        // Có việc cần nhắc nhưng không gửi được cho người này qua kênh nào: ghi lại để admin thấy.
        const m = renderDigest(db, d);
        const why = ready.length ? 'Người này chưa có email và chưa liên kết Zalo' : 'Chưa bật và cấu hình kênh thông báo nào';
        added += Number(insert.run(`reminder|${today}|${d.user.id}|none`, today, d.user.id, 'none', 'failed', why, m.subject, m.body, m.count, now).changes);
      }
    }
    db.prepare('INSERT OR IGNORE INTO reminder_runs(date, planned_at) VALUES(?, ?)').run(today, now);
    db.prepare('DELETE FROM notifications WHERE date < ?').run(addDays(today, -KEEP_LOG_DAYS));
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now); // dọn phiên đăng nhập và mã liên kết đã hết hạn
    db.prepare('DELETE FROM zalo_link_codes WHERE expires_at < ?').run(now);
    return added;
  });
}

/**
 * Gọi một lần khi khởi động: dòng đang ở trạng thái "đang gửi" nghĩa là máy tắt giữa chừng, không biết tin đã đi chưa.
 * Để chắc chắn không gửi trùng, KHÔNG tự gửi lại mà báo lỗi cho admin quyết định.
 */
export function recoverInterrupted(db) {
  db.prepare("UPDATE notifications SET status = 'failed', last_error = ? WHERE status = 'sending'").run(
    'Máy tắt giữa lúc gửi nên không rõ tin đã đi hay chưa. Bấm "Gửi lại" nếu cần.',
  );
}

const delivering = new WeakSet();

/** Bước 2: gửi các dòng đang chờ hoặc đến giờ thử lại. Trả về { sent, failed }. */
export async function deliverPending(db, channels) {
  if (delivering.has(db)) return { sent: 0, failed: 0 };
  delivering.add(db);
  const out = { sent: 0, failed: 0 };
  try {
    const today = todayVN();
    // Tin của ngày cũ không gửi nữa: hôm nay đã có tin mới đúng tình hình hơn.
    db.prepare("UPDATE notifications SET status = 'failed', last_error = COALESCE(last_error, '') || ' — đã sang ngày khác nên dừng thử lại' WHERE status IN ('pending', 'retry') AND date < ?").run(today);
    const rows = db
      .prepare("SELECT * FROM notifications WHERE date = ? AND status IN ('pending', 'retry') AND (next_retry_at IS NULL OR next_retry_at <= ?) ORDER BY id")
      .all(today, nowVN());
    for (const n of rows) {
      const attempts = n.attempts + 1;
      // Đánh dấu "đang gửi" TRƯỚC khi gửi: nếu máy tắt đúng lúc này thì khi bật lại sẽ không tự gửi lần hai.
      db.prepare("UPDATE notifications SET status = 'sending', attempts = ? WHERE id = ?").run(attempts, n.id);
      try {
        const channel = channels.find((c) => c.id === n.channel);
        const user = db.prepare('SELECT id, full_name, email, zalo_chat_id, zalo_bot, role, department_id FROM users WHERE id = ? AND active = 1').get(n.user_id);
        if (!channel || !channel.isReady(db)) throw new Error('Kênh này đang tắt hoặc chưa cấu hình xong');
        if (!user || !channel.addressOf(user, db)) throw new Error('Người nhận không còn địa chỉ trên kênh này');
        const attachments = n.kind === 'report' ? await reportAttachments(db, user, n.payload) : undefined;
        await channel.send(db, user, { subject: n.subject, body: n.body, attachments });
        db.prepare("UPDATE notifications SET status = 'sent', sent_at = ?, last_error = NULL, next_retry_at = NULL WHERE id = ?").run(nowVN(), n.id);
        out.sent += 1;
      } catch (e) {
        const final = attempts >= MAX_ATTEMPTS;
        const retryAt = final ? null : toVN(nowMs() + RETRY_MINUTES[attempts - 1] * 60000);
        db.prepare('UPDATE notifications SET status = ?, last_error = ?, next_retry_at = ? WHERE id = ?').run(final ? 'failed' : 'retry', String(e?.message || e).slice(0, 300), retryAt, n.id);
        out.failed += 1;
      }
    }
  } finally {
    delivering.delete(db);
  }
  return out;
}

/** Một nhịp của bộ hẹn giờ (chạy mỗi 30 giây): đến giờ thì lập danh sách, rồi gửi những gì đang chờ. */
export async function tick(db, channels) {
  if (isDue(db)) planDay(db, channels);
  planReports(db, channels);
  return deliverPending(db, channels);
}

/** Admin bấm "Gửi ngay": lập danh sách bất kể giờ gửi (vẫn không trùng với tin đã có hôm nay) rồi gửi. */
export async function runNow(db, channels) {
  const added = planDay(db, channels);
  const r = await deliverPending(db, channels);
  return { added, ...r };
}

/** Xem trước: hôm nay (tính theo lúc này) ai sẽ nhận tin gì. Không ghi, không gửi. */
export function preview(db) {
  return [...collectDigests(db).values()].map((d) => ({ user_id: d.user.id, full_name: d.user.full_name, ...renderDigest(db, d) }));
}

/** Admin bấm "Gửi lại" một dòng lỗi của hôm nay. */
export function requeue(db, id) {
  const r = db.prepare("UPDATE notifications SET status = 'pending', attempts = 0, next_retry_at = NULL WHERE id = ? AND status = 'failed' AND channel != 'none' AND date = ?").run(id, todayVN());
  return Number(r.changes) === 1;
}

export function startScheduler(db, channels, intervalMs = 30000) {
  recoverInterrupted(db);
  const run = () => tick(db, channels).catch((e) => console.error('[nhắc hạn] ' + (e?.message || e)));
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
