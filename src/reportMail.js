// Tự gửi email báo cáo cho trưởng phòng (phòng mình) và admin (toàn công ty). Bật/tắt từng loại trong cài đặt.
//
// Khi nào gửi (cùng giờ gửi nhắc hạn):
//   - Báo cáo ngày:  mỗi sáng, cho ngày HÔM QUA. Ngày bị bỏ lỡ (máy tắt cả ngày, cuối tuần không gửi) thì không gửi bù.
//   - Báo cáo tháng: cho tháng vừa kết thúc, vào lần chạy đầu tiên của tháng mới (máy tắt ngày mùng 1 thì gửi bù khi bật lại).
//   - Báo cáo quý:   cho quý vừa kết thúc, tương tự.
// Chống gửi trùng giống nhắc hạn: bảng report_runs ghi kỳ nào đã lập, và khóa duy nhất
// "report|loại|kỳ|người|email" trong bảng notifications. Việc gửi và thử lại dùng chung deliverPending.
import { getSetting, tx } from './db.js';
import { nowVN, todayVN } from './time.js';
import { buildReport, exportReport, exportName, previousPeriod, renderReportMail } from './services/reports.js';

const SETTING = { day: 'report_daily', month: 'report_monthly', quarter: 'report_quarterly' };
const isWeekend = (date) => [0, 6].includes(new Date(date + 'T00:00:00Z').getUTCDay());

/** Lập email báo cáo cho các kỳ vừa kết thúc mà chưa lập. Trả về số dòng mới. */
export function planReports(db, channels) {
  const today = todayVN();
  const now = nowVN();
  if (now.slice(11, 16) < getSetting(db, 'send_time')) return 0;
  if (getSetting(db, 'send_weekends') !== '1' && isWeekend(today)) return 0;
  const types = Object.keys(SETTING).filter((t) => getSetting(db, SETTING[t]) === '1');
  if (!types.length) return 0;
  const email = channels.find((c) => c.id === 'email');
  if (!email || !email.isReady(db)) return 0; // chưa có kênh email: chờ, khi bật email sẽ gửi

  const insert = db.prepare(
    `INSERT OR IGNORE INTO notifications(dedupe_key, date, user_id, channel, kind, status, last_error, subject, body, task_count, created_at, payload)
     VALUES(?, ?, ?, ?, 'report', ?, ?, ?, ?, ?, ?, ?)`,
  );
  let added = 0;
  for (const type of types) {
    const period = previousPeriod(type, today);
    const runKey = `${type}|${period.key}`;
    if (db.prepare('SELECT 1 FROM report_runs WHERE key = ?').get(runKey)) continue;
    tx(db, () => {
      const recipients = db.prepare("SELECT id, full_name, email, role, department_id FROM users WHERE active = 1 AND (role = 'admin' OR (role = 'manager' AND department_id IS NOT NULL))").all();
      for (const u of recipients) {
        const report = buildReport(db, u, { type, date: period.from });
        if (report.total.total === 0 && report.total.backlog === 0) continue; // không có gì để báo cáo thì không gửi thư rỗng
        const m = renderReportMail(db, report, u.full_name);
        const address = email.addressOf(u, db);
        added += Number(
          insert.run(`report|${type}|${period.key}|${u.id}|${address ? 'email' : 'none'}`, today, u.id, address ? 'email' : 'none', address ? 'pending' : 'failed', address ? null : 'Người này chưa có email nên không nhận được báo cáo', m.subject, m.body, report.total.total, now, JSON.stringify({ type, date: period.from })).changes,
        );
      }
      db.prepare('INSERT INTO report_runs(key, planned_at) VALUES(?, ?)').run(runKey, now);
    });
  }
  return added;
}

/** File Excel đính kèm, tạo lại ngay lúc gửi theo đúng quyền của người nhận. */
export async function reportAttachments(db, user, payload) {
  const { type, date } = JSON.parse(payload || '{}');
  const report = buildReport(db, user, { type, date });
  return [{ filename: exportName(report), content: await exportReport(report) }];
}
