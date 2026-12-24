// Cài đặt của admin: mốc nhắc hạn, giờ gửi, SMTP, Zalo. Mật khẩu SMTP và token Zalo chỉ đi một chiều:
// nhập vào thì lưu, không bao giờ trả ra giao diện hay ghi log.
import { badRequest } from '../errors.js';
import { getSetting, setSetting, tx } from '../db.js';
import { nowVN, todayVN } from '../time.js';
import { previousPeriod } from './reports.js';
import { pollerStatus, pollerStatuses } from '../zaloLink.js';
import { zaloMonthCount, ZALO_FREE_MONTHLY, ZALO_FREE_USERS, listBots, zaloAddress, zaloLinkedCount } from '../channels/zalo.js';
import { notFound } from '../errors.js';

const PLAIN = ['reminder_days', 'send_time', 'send_weekends', 'due_soon_days', 'default_due_time', 'app_url', 'email_enabled', 'smtp_host', 'smtp_port', 'smtp_security', 'smtp_user', 'smtp_from', 'smtp_allow_selfsigned', 'zalo_enabled', 'zalo_bot_link', 'report_daily', 'report_monthly', 'report_quarterly', 'notify_assign', 'notify_comment'];
const SECRET = ['smtp_pass', 'zalo_token'];

export function readSettings(db) {
  const out = {};
  for (const k of PLAIN) out[k] = getSetting(db, k);
  for (const k of SECRET) out[k + '_set'] = !!getSetting(db, k);
  out.zalo = {
    bot_name: getSetting(db, 'zalo_bot_name'),
    poller: { ...pollerStatus },
    linked: zaloLinkedCount(db, 'g'),
    // Người đang nhận được tin Zalo (đã liên kết với đúng bot đang dùng cho họ)
    linked_users: db.prepare('SELECT id, full_name, username, zalo_chat_id, zalo_bot, department_id FROM users WHERE zalo_chat_id IS NOT NULL AND active = 1 ORDER BY full_name').all()
      .filter((u) => zaloAddress(db, u)).map(({ id, full_name, username }) => ({ id, full_name, username })),
    // Tình trạng từng bot (không bao giờ kèm token)
    bots: listBots(db).map((b) => ({ key: b.key, label: b.label, bot_name: b.bot_name, linked: zaloLinkedCount(db, b.key), month_count: zaloMonthCount(db, b.key), poller: { ...(pollerStatuses[b.key] || { state: 'off', error: null }) } })),
    departments: db.prepare(`SELECT d.id, d.name, (d.zalo_token != '') AS token_set, d.zalo_bot_name AS bot_name, d.zalo_bot_link AS bot_link, o.full_name AS owner_name
      FROM departments d LEFT JOIN users o ON o.id = d.zalo_bot_owner WHERE d.active = 1 ORDER BY d.name`).all().map((d) => ({ ...d, token_set: !!d.token_set })),
    max_users: ZALO_FREE_USERS,
    month_count: zaloMonthCount(db),
    month_limit: ZALO_FREE_MONTHLY,
  };
  out.run_today = db.prepare('SELECT planned_at FROM reminder_runs WHERE date = ?').get(todayVN())?.planned_at || null;
  return out;
}

const flag = (v) => (v === true || v === '1' || v === 1 || v === 'on' ? '1' : '0');
const time = (v, name) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v).trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw badRequest(`${name} phải có dạng giờ:phút, ví dụ 08:00`);
  return m[1].padStart(2, '0') + ':' + m[2];
};
const int = (v, min, max, name) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw badRequest(`${name} phải là số nguyên từ ${min} đến ${max}`);
  return String(n);
};

const VALIDATORS = {
  reminder_days(v) {
    const list = [...new Set(String(v).split(/[,;\s]+/).filter(Boolean).map(Number))];
    if (!list.length || list.length > 10 || list.some((n) => !Number.isInteger(n) || n < 0 || n > 60)) {
      throw badRequest('Các mốc nhắc phải là 1–10 số nguyên từ 0 đến 60, cách nhau bằng dấu phẩy. Ví dụ: 7,5,3,1');
    }
    return list.sort((a, b) => b - a).join(',');
  },
  send_time: (v) => time(v, 'Giờ gửi'),
  default_due_time: (v) => time(v, 'Giờ hạn mặc định'),
  due_soon_days: (v) => int(v, 0, 30, 'Số ngày "sắp đến hạn"'),
  send_weekends: flag,
  email_enabled: flag,
  zalo_enabled: flag,
  smtp_allow_selfsigned: flag,
  report_daily: flag,
  report_monthly: flag,
  report_quarterly: flag,
  notify_assign: flag,
  notify_comment: flag,
  app_url(v) {
    const s = String(v).trim().replace(/\/+$/, '');
    if (s && !/^https?:\/\/[^\s/]+/.test(s)) throw badRequest('Địa chỉ phần mềm phải bắt đầu bằng http:// hoặc https://');
    return s;
  },
  zalo_bot_link(v) {
    const s = String(v).trim();
    if (s && !/^https:\/\/[^\s]+$/.test(s)) throw badRequest('Đường dẫn tới bot phải bắt đầu bằng https://');
    return s;
  },
  smtp_host(v) {
    const s = String(v).trim();
    if (s && !/^[a-zA-Z0-9.\-]+$/.test(s)) throw badRequest('Máy chủ SMTP không hợp lệ (ví dụ: smtp.gmail.com)');
    return s;
  },
  smtp_port: (v) => int(v, 1, 65535, 'Cổng SMTP'),
  smtp_security(v) {
    if (!['starttls', 'ssl', 'none'].includes(v)) throw badRequest('Kiểu bảo mật SMTP không hợp lệ');
    return v;
  },
  smtp_user: (v) => String(v).trim(),
  smtp_from(v) {
    const s = String(v).trim();
    if (s && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw badRequest('Địa chỉ người gửi phải là một email');
    return s;
  },
};

export function saveSettings(db, input) {
  const clean = {};
  for (const k of PLAIN) if (input[k] !== undefined) clean[k] = VALIDATORS[k](input[k]);
  // Ô mật khẩu/token để trống nghĩa là giữ nguyên giá trị cũ.
  for (const k of SECRET) if (typeof input[k] === 'string' && input[k].trim()) clean[k] = input[k].trim();
  if (clean.zalo_token && /\s|\//.test(clean.zalo_token)) throw badRequest('Token Zalo Bot không hợp lệ');
  tx(db, () => {
    // Vừa bật một loại báo cáo: coi kỳ vừa qua là "đã xong" để không gửi ngay một báo cáo cũ;
    // báo cáo đầu tiên sẽ là của kỳ kết thúc kế tiếp.
    for (const [type, key] of [['day', 'report_daily'], ['month', 'report_monthly'], ['quarter', 'report_quarterly']]) {
      if (clean[key] === '1' && getSetting(db, key) !== '1') {
        db.prepare('INSERT OR IGNORE INTO report_runs(key, planned_at) VALUES(?, ?)').run(`${type}|${previousPeriod(type, todayVN()).key}`, nowVN());
      }
    }
    for (const [k, v] of Object.entries(clean)) setSetting(db, k, v);
    if (clean.zalo_token) setSetting(db, 'zalo_bot_name', '');
  });
  if (getSetting(db, 'email_enabled') === '1' && !getSetting(db, 'smtp_host')) throw badRequest('Đã lưu, nhưng kênh Email chưa gửi được vì chưa nhập máy chủ SMTP');
  if (getSetting(db, 'zalo_enabled') === '1' && !getSetting(db, 'zalo_token')) throw badRequest('Đã lưu, nhưng kênh Zalo chưa gửi được vì chưa nhập token');
  return readSettings(db);
}

export function rememberBotName(db, bot, name) {
  if (bot.key === 'g') setSetting(db, 'zalo_bot_name', name);
  else db.prepare('UPDATE departments SET zalo_bot_name = ? WHERE id = ?').run(name, bot.department_id);
}

/** Bot Zalo riêng của một phòng. Token chỉ đi một chiều như token bot chung. */
export function saveDepartmentBot(db, deptId, input, ownerId = null) {
  const dept = db.prepare('SELECT id, name, zalo_token FROM departments WHERE id = ?').get(deptId);
  if (!dept) throw notFound('Không tìm thấy phòng ban');
  if (input.remove) {
    db.prepare("UPDATE departments SET zalo_token = '', zalo_bot_name = '', zalo_bot_link = '', zalo_bot_owner = NULL WHERE id = ?").run(deptId);
    return { ok: true, token_changed: false, message: `Đã gỡ bot riêng của phòng ${dept.name}. Phòng này quay về dùng bot tổng; mọi người trong phòng cần liên kết lại.` };
  }
  const link = VALIDATORS.zalo_bot_link(input.bot_link ?? '');
  const token = typeof input.token === 'string' ? input.token.trim() : '';
  if (token && /\s|\//.test(token)) throw badRequest('Token Zalo Bot không hợp lệ');
  if (!token && !dept.zalo_token) throw badRequest('Hãy nhập token của bot');
  if (token && listBots(db).some((b) => b.token === token && b.key !== 'd' + deptId)) throw badRequest('Token này đang được dùng cho một bot khác. Mỗi phòng cần một bot riêng.');
  const changed = !!token && token !== dept.zalo_token;
  tx(db, () => {
    db.prepare('UPDATE departments SET zalo_bot_link = ? WHERE id = ?').run(link, deptId);
    if (changed) db.prepare("UPDATE departments SET zalo_token = ?, zalo_bot_name = '', zalo_bot_owner = ? WHERE id = ?").run(token, ownerId, deptId);
  });
  return { ok: true, token_changed: changed, message: changed ? `Đã kích hoạt bot riêng cho phòng ${dept.name}. Mọi người trong phòng cần vào mục Tài khoản để liên kết với bot này.` : 'Đã lưu.' };
}
