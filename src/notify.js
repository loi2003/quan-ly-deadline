// Thông báo NGAY khi có thay đổi: được giao việc, đổi hạn, có ghi chú mới.
// Mỗi thay đổi thêm một dòng vào tin đang chờ gửi của người nhận trên từng kênh; bộ hẹn giờ (30 giây một nhịp) gửi đi.
// Nhiều thay đổi dồn trong cùng nhịp (ví dụ giao liền 5 việc) được GỘP thành một tin, để đỡ tốn hạn mức Zalo.
import { getSetting, tx } from './db.js';
import { badRequest } from './errors.js';
import { nowVN, todayVN, formatVN } from './time.js';

const MAX_LINES = 12;

function render(db, fullName, lines, maxLength) {
  const url = getSetting(db, 'app_url');
  const shown = lines.slice(0, MAX_LINES);
  const build = (list) =>
    [`Chào ${fullName},`, '', ...list.map((l) => '• ' + l), lines.length > list.length ? `… và ${lines.length - list.length} thay đổi khác, xem trong phần mềm.` : null, '', url ? `Mở phần mềm: ${url}` : 'Mở phần mềm quản lý deadline để xem.']
      .filter((x) => x !== null)
      .join('\n');
  const subject = `[Thông báo] ${lines.length} thay đổi về công việc của bạn`;
  let n = shown.length;
  let body = build(shown);
  while (maxLength && subject.length + 2 + body.length > maxLength && n > 1) body = build(shown.slice(0, --n));
  return { subject, body: maxLength ? body.slice(0, maxLength - subject.length - 2) : body };
}

/** Xếp một dòng thông báo cho một người vào hàng chờ của mọi kênh họ có địa chỉ. Không gửi ngay tại đây. */
export function queueInstant(db, channels, userId, line) {
  const user = db.prepare('SELECT id, full_name, email, zalo_chat_id, zalo_bot, role, department_id FROM users WHERE id = ? AND active = 1').get(userId);
  if (!user) return 0;
  let queued = 0;
  for (const c of channels) {
    if (!c.isReady(db) || !c.addressOf(user, db)) continue;
    const today = todayVN();
    const open = db.prepare("SELECT id, payload FROM notifications WHERE kind = 'instant' AND status = 'pending' AND attempts = 0 AND user_id = ? AND channel = ? AND date = ?").get(user.id, c.id, today);
    const lines = open ? [...JSON.parse(open.payload), line] : [line];
    const m = render(db, user.full_name, lines, c.maxLength);
    if (open) db.prepare('UPDATE notifications SET subject = ?, body = ?, payload = ?, task_count = ? WHERE id = ?').run(m.subject, m.body, JSON.stringify(lines), lines.length, open.id);
    else {
      db.prepare("INSERT INTO notifications(date, user_id, channel, kind, status, subject, body, task_count, created_at, payload) VALUES(?, ?, ?, 'instant', 'pending', ?, ?, 1, ?, ?)").run(today, user.id, c.id, m.subject, m.body, nowVN(), JSON.stringify(lines));
    }
    queued += 1;
  }
  return queued;
}

/**
 * Tạo hàm `notify(event)` cho các thao tác trên task. event:
 *   { type: 'assigned', task, actor }            -> báo người phụ trách mới
 *   { type: 'unassigned', task, actor, userId }  -> báo người vừa bị chuyển việc đi
 *   { type: 'due', task, actor, oldDue }         -> báo người phụ trách
 *   { type: 'comment', task, actor, text }       -> báo người phụ trách; nếu chính họ ghi thì báo trưởng phòng
 * Không bao giờ báo cho chính người vừa thao tác.
 */
export function createNotifier(db, channels) {
  const q = (title) => `"${title.length > 80 ? title.slice(0, 77) + '…' : title}"`;
  const send = (userId, actor, line) => userId && userId !== actor.id && queueInstant(db, channels, userId, line);
  return (e) => {
    const { task, actor } = e;
    if (e.type === 'comment') {
      if (getSetting(db, 'notify_comment') !== '1') return;
      const short = e.text.length > 160 ? e.text.slice(0, 157) + '…' : e.text;
      const line = `Ghi chú mới ở ${q(task.title)} — ${actor.full_name}: ${short}`;
      if (task.assignee_id && task.assignee_id !== actor.id) send(task.assignee_id, actor, line);
      else {
        // Người phụ trách tự ghi chú (hoặc task chưa giao): báo trưởng phòng; phòng không có trưởng phòng thì báo admin.
        let heads = db.prepare("SELECT id FROM users WHERE active = 1 AND role = 'manager' AND department_id = ?").all(task.department_id);
        if (!heads.length) heads = db.prepare("SELECT id FROM users WHERE active = 1 AND role = 'admin'").all();
        for (const h of heads) send(h.id, actor, line);
      }
      return;
    }
    if (getSetting(db, 'notify_assign') !== '1' || task.status === 'done') return;
    if (e.type === 'assigned') send(task.assignee_id, actor, `Việc mới giao cho bạn: ${q(task.title)} — hạn ${formatVN(task.due_at)} (${actor.full_name} giao)`);
    else if (e.type === 'unassigned') send(e.userId, actor, `Việc ${q(task.title)} đã được chuyển cho người khác, bạn không còn phụ trách`);
    else if (e.type === 'due') send(task.assignee_id, actor, `Đổi hạn: ${q(task.title)} — hạn mới ${formatVN(task.due_at)} (trước là ${formatVN(e.oldDue)})`);
  };
}

/** Báo một câu cho mọi admin đang hoạt động (dùng cho cảnh báo hệ thống). */
export function alertAdmins(db, channels, line) {
  for (const a of db.prepare("SELECT id FROM users WHERE role = 'admin' AND active = 1").all()) queueInstant(db, channels, a.id, line);
}

/**
 * Admin gửi một thông báo chung tới các phòng. Mỗi người nhận qua các kênh họ có (Email, và Zalo qua bot của phòng họ
 * hoặc bot tổng), nên không ai phải liên kết thêm bot nào. department_ids rỗng = toàn công ty.
 */
export function broadcast(db, channels, actor, input) {
  const message = String(input?.message ?? '').trim();
  if (!message || message.length > 1000) throw badRequest('Nội dung thông báo phải có từ 1 đến 1000 ký tự');
  const ids = Array.isArray(input?.department_ids) ? [...new Set(input.department_ids.map(Number).filter(Number.isInteger))] : [];
  const users = db.prepare('SELECT id, full_name, email, zalo_chat_id, zalo_bot, role, department_id FROM users WHERE active = 1 AND id != ?').all(actor.id)
    .filter((u) => (ids.length ? ids.includes(u.department_id) : true));
  if (!users.length) throw badRequest('Không có người nhận nào trong các phòng đã chọn');
  const url = getSetting(db, 'app_url');
  const subject = `[Thông báo từ ${actor.full_name}]`;
  const ready = channels.filter((c) => c.isReady(db));
  const insert = db.prepare("INSERT INTO notifications(date, user_id, channel, kind, status, last_error, subject, body, created_at) VALUES(?, ?, ?, 'broadcast', ?, ?, ?, ?, ?)");
  const out = { people: users.length, messages: 0, unreachable: [] };
  tx(db, () => {
    for (const u of users) {
      const targets = ready.filter((c) => c.addressOf(u, db));
      for (const c of targets) {
        const body = [`Chào ${u.full_name},`, '', message, '', url ? `Phần mềm quản lý deadline: ${url}` : ''].join('\n').trimEnd();
        insert.run(todayVN(), u.id, c.id, 'pending', null, subject, c.maxLength ? body.slice(0, c.maxLength - subject.length - 2) : body, nowVN());
        out.messages += 1;
      }
      if (!targets.length) {
        insert.run(todayVN(), u.id, 'none', 'failed', 'Người này chưa có email và chưa liên kết Zalo', subject, message, nowVN());
        out.unreachable.push(u.full_name);
      }
    }
  });
  return out;
}
