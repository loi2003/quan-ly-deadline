// Báo cáo theo ngày, tháng, quý cho từng phòng và từng người.
//
// QUY ƯỚC (cũng in trong giao diện, file Excel và README để ai cũng tính tay lại được):
//   Một task thuộc kỳ báo cáo nếu HẠN của nó rơi vào kỳ đó (từ 00:00 ngày đầu kỳ đến 23:59 ngày cuối kỳ).
//   Mỗi task thuộc kỳ nằm ở đúng MỘT trong bốn nhóm:
//     - Xong đúng hạn: đã Hoàn thành và ngày giờ hoàn thành <= hạn.
//     - Xong trễ:      đã Hoàn thành và ngày giờ hoàn thành >  hạn.
//     - Đang trễ:      chưa Hoàn thành và đã quá hạn (tính đến lúc xem báo cáo).
//     - Còn hạn:       chưa Hoàn thành và chưa quá hạn.
//   Tổng = Xong đúng hạn + Xong trễ + Đang trễ + Còn hạn.
//   Sắp đến hạn: là một phần của nhóm Còn hạn — hạn trong vòng N ngày tới (N do admin đặt, mặc định 3).
//   Tỷ lệ đúng hạn = Xong đúng hạn / (Xong đúng hạn + Xong trễ + Đang trễ). Task còn hạn chưa tính vì chưa biết kết quả.
//   Trễ từ trước kỳ: task có hạn TRƯỚC ngày đầu kỳ, đã quá hạn mà đến giờ vẫn chưa xong. Không cộng vào Tổng và Tỷ lệ của kỳ.
import ExcelJS from 'exceljs';
import { badRequest, forbidden } from '../errors.js';
import { getSetting } from '../db.js';
import { nowVN, todayVN, addDays, isRealDate, formatVN } from '../time.js';
import { dueSoonLimit, STATUS_LABEL } from './tasks.js';

export const TYPES = { day: 'Ngày', month: 'Tháng', quarter: 'Quý' };

const pad = (n) => String(n).padStart(2, '0');

/** Kỳ báo cáo chứa ngày `date` ('YYYY-MM-DD'). */
export function periodOf(type, date) {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  if (type === 'day') return { type, from: date, to: date, key: date, label: `Ngày ${formatVN(date)}` };
  const lastDay = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate(); // month: 1-12
  if (type === 'month') return { type, from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(lastDay(y, m))}`, key: `${y}-${pad(m)}`, label: `Tháng ${m}/${y}` };
  if (type === 'quarter') {
    const q = Math.floor((m - 1) / 3) + 1;
    const end = q * 3;
    return { type, from: `${y}-${pad(end - 2)}-01`, to: `${y}-${pad(end)}-${pad(lastDay(y, end))}`, key: `${y}-Q${q}`, label: `Quý ${q}/${y}` };
  }
  throw badRequest('Loại báo cáo không hợp lệ');
}

/** Kỳ liền trước kỳ chứa ngày `date`. */
export const previousPeriod = (type, date) => periodOf(type, addDays(periodOf(type, date).from, -1));

export function definitions(db) {
  const n = getSetting(db, 'due_soon_days');
  return [
    ['Task thuộc kỳ', 'Task có HẠN nằm trong kỳ báo cáo (từ 00:00 ngày đầu kỳ đến 23:59 ngày cuối kỳ). Task đã xóa không tính.'],
    ['Tổng', 'Số task thuộc kỳ. Tổng = Xong đúng hạn + Xong trễ + Đang trễ + Còn hạn.'],
    ['Xong đúng hạn', 'Task thuộc kỳ đã Hoàn thành, ngày giờ hoàn thành không muộn hơn hạn.'],
    ['Xong trễ', 'Task thuộc kỳ đã Hoàn thành, nhưng ngày giờ hoàn thành muộn hơn hạn.'],
    ['Đang trễ', 'Task thuộc kỳ chưa Hoàn thành và đã quá hạn, tính đến lúc lập báo cáo.'],
    ['Còn hạn', 'Task thuộc kỳ chưa Hoàn thành và chưa quá hạn.'],
    ['Sắp đến hạn', `Một phần của Còn hạn: hạn trong vòng ${n} ngày tới kể từ hôm nay (số ngày do admin đặt).`],
    ['Tỷ lệ đúng hạn', 'Xong đúng hạn ÷ (Xong đúng hạn + Xong trễ + Đang trễ) × 100%. Task còn hạn chưa tính vì chưa biết kết quả. Không có task nào để tính thì ghi "—".'],
    ['Trễ từ trước kỳ', 'Task có hạn TRƯỚC ngày đầu kỳ, đã quá hạn mà đến lúc lập báo cáo vẫn chưa Hoàn thành. Không cộng vào Tổng và Tỷ lệ của kỳ.'],
    ['Lưu ý', 'Số liệu tính theo dữ liệu lúc lập báo cáo; nếu sau đó task được cập nhật thì số sẽ thay đổi. Phòng và người của task lấy theo hiện tại.'],
  ];
}

const emptyRow = () => ({ total: 0, on_time: 0, late_done: 0, overdue: 0, not_due: 0, due_soon: 0, backlog: 0, rate: null });

/** Xếp một task thuộc kỳ vào đúng một nhóm. */
export function classify(t, now) {
  if (t.status === 'done') return t.completed_at && t.completed_at > t.due_at ? 'late_done' : 'on_time';
  return t.due_at < now ? 'overdue' : 'not_due';
}

function finish(row) {
  const judged = row.on_time + row.late_done + row.overdue;
  row.rate = judged ? Math.round((row.on_time / judged) * 1000) / 10 : null; // phần trăm, 1 chữ số lẻ
  return row;
}

/**
 * Lập báo cáo. Quyền: admin xem mọi phòng (lọc được theo phòng); trưởng phòng luôn chỉ xem phòng mình;
 * nhân viên không xem được.
 */
export function buildReport(db, user, input = {}) {
  if (user.role !== 'admin' && user.role !== 'manager') throw forbidden();
  const type = input.type || 'month';
  const date = input.date || todayVN();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m || !isRealDate(Number(m[1]), Number(m[2]), Number(m[3])) || Number(m[1]) < 2000 || Number(m[1]) > 2100) throw badRequest('Ngày không hợp lệ');
  const period = periodOf(type, date);

  let deptId = null;
  if (user.role === 'manager') {
    if (!user.department_id) throw forbidden();
    deptId = user.department_id; // bỏ qua mọi giá trị phòng ban gửi lên
  } else if (input.department_id) {
    deptId = Number(input.department_id);
    if (!Number.isInteger(deptId)) throw badRequest('Phòng ban không hợp lệ');
  }
  const dept = deptId ? db.prepare('SELECT id, name FROM departments WHERE id = ?').get(deptId) : null;
  if (deptId && !dept) throw badRequest('Phòng ban không tồn tại');

  const now = nowVN();
  const soonLimit = dueSoonLimit(db);
  const start = period.from + 'T00:00:00';
  const end = period.to + 'T23:59:59';
  const rows = db
    .prepare(
      `SELECT t.id, t.title, t.department_id, d.name AS department_name, t.assignee_id, u.full_name AS assignee_name,
              t.due_at, t.status, t.completed_at
       FROM tasks t JOIN departments d ON d.id = t.department_id LEFT JOIN users u ON u.id = t.assignee_id
       WHERE t.deleted_at IS NULL AND (? IS NULL OR t.department_id = ?)
         AND ((t.due_at >= ? AND t.due_at <= ?) OR (t.due_at < ? AND t.due_at < ? AND t.status != 'done'))
       ORDER BY t.due_at, t.id`,
    )
    .all(deptId, deptId, start, end, start, now);

  const total = emptyRow();
  const depts = new Map();
  const people = new Map();
  const bucket = (map, key, make) => (map.has(key) ? map.get(key) : (map.set(key, { ...make(), ...emptyRow() }), map.get(key)));
  const tasks = [];
  for (const t of rows) {
    const targets = [
      total,
      bucket(depts, t.department_id, () => ({ department_id: t.department_id, name: t.department_name })),
      bucket(people, `${t.department_id}|${t.assignee_id ?? 0}`, () => ({ user_id: t.assignee_id, name: t.assignee_name || '(Chưa giao)', department_name: t.department_name })),
    ];
    const inPeriod = t.due_at >= start;
    const group = inPeriod ? classify(t, now) : 'backlog';
    const soon = group === 'not_due' && t.due_at <= soonLimit;
    for (const r of targets) {
      r[group] += 1;
      if (inPeriod) r.total += 1;
      if (soon) r.due_soon += 1;
    }
    tasks.push({ ...t, group, due_soon: soon });
  }
  const byName = (a, b) => a.name.localeCompare(b.name, 'vi');
  return {
    period,
    generated_at: now,
    department: dept,
    total: finish(total),
    departments: [...depts.values()].map(finish).sort(byName),
    people: [...people.values()].map(finish).sort((a, b) => a.department_name.localeCompare(b.department_name, 'vi') || (a.user_id === null) - (b.user_id === null) || byName(a, b)),
    tasks,
    definitions: definitions(db),
  };
}

const COLS = [
  ['total', 'Tổng'],
  ['on_time', 'Xong đúng hạn'],
  ['late_done', 'Xong trễ'],
  ['overdue', 'Đang trễ'],
  ['not_due', 'Còn hạn'],
  ['due_soon', 'Sắp đến hạn'],
  ['rate', 'Tỷ lệ đúng hạn (%)'],
  ['backlog', 'Trễ từ trước kỳ'],
];
const GROUP_LABEL = { on_time: 'Xong đúng hạn', late_done: 'Xong trễ', overdue: 'Đang trễ', not_due: 'Còn hạn', backlog: 'Trễ từ trước kỳ' };
export const rateText = (r) => (r.rate === null ? '—' : String(r.rate).replace('.', ',') + '%');
const scopeName = (report) => report.department?.name || 'Toàn công ty';

/** File Excel: Theo phòng, Theo người, Danh sách task (để đối chiếu), Cách tính. */
export async function exportReport(report) {
  const wb = new ExcelJS.Workbook();
  const title = `Báo cáo ${report.period.label} — ${scopeName(report)} (từ ${formatVN(report.period.from)} đến ${formatVN(report.period.to)}), lập lúc ${formatVN(report.generated_at)}`;
  const sheet = (name, firstCols, list, firstVals) => {
    const ws = wb.addWorksheet(name);
    ws.addRow([title]).font = { bold: true };
    ws.addRow([]);
    ws.addRow([...firstCols, ...COLS.map((c) => c[1])]).font = { bold: true };
    for (const r of list) ws.addRow([...firstVals(r), ...COLS.map(([k]) => (k === 'rate' ? (r.rate === null ? '—' : r.rate) : r[k]))]);
    ws.addRow([...firstCols.map((_, i) => (i === 0 ? 'TỔNG CỘNG' : '')), ...COLS.map(([k]) => (k === 'rate' ? (report.total.rate === null ? '—' : report.total.rate) : report.total[k]))]).font = { bold: true };
    ws.columns.forEach((c, i) => (c.width = i < firstCols.length ? 26 : 16));
    return ws;
  };
  sheet('Theo phòng', ['Phòng ban'], report.departments, (r) => [r.name]);
  sheet('Theo người', ['Người phụ trách', 'Phòng ban'], report.people, (r) => [r.name, r.department_name]);

  const ws = wb.addWorksheet('Danh sách task');
  ws.addRow(['Tên task', 'Phòng ban', 'Người phụ trách', 'Hạn', 'Trạng thái', 'Ngày hoàn thành', 'Xếp vào nhóm', 'Sắp đến hạn']).font = { bold: true };
  for (const t of report.tasks) {
    ws.addRow([t.title, t.department_name, t.assignee_name || '(Chưa giao)', formatVN(t.due_at), STATUS_LABEL[t.status], formatVN(t.completed_at), GROUP_LABEL[t.group], t.due_soon ? 'Có' : '']);
  }
  ws.columns.forEach((c, i) => (c.width = i === 0 ? 40 : 20));

  const how = wb.addWorksheet('Cách tính');
  how.addRow(['Chỉ số', 'Cách tính']).font = { bold: true };
  for (const d of report.definitions) how.addRow(d);
  how.getColumn(1).width = 20;
  how.getColumn(2).width = 110;
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export const exportName = (report) => `bao-cao-${{ day: 'ngay', month: 'thang', quarter: 'quy' }[report.period.type]}-${report.period.key}.xlsx`;

/** Nội dung email báo cáo (chữ thường, đọc được trên mọi máy). */
export function renderReportMail(db, report, fullName) {
  const line = (name, r) => `• ${name}: tổng ${r.total}, xong đúng hạn ${r.on_time}, xong trễ ${r.late_done}, đang trễ ${r.overdue}, còn hạn ${r.not_due}, tỷ lệ đúng hạn ${rateText(r)}${r.backlog ? `, trễ từ trước kỳ ${r.backlog}` : ''}`;
  const t = report.total;
  const url = getSetting(db, 'app_url');
  const lines = [
    `Chào ${fullName},`,
    '',
    `Báo cáo ${report.period.label} — ${scopeName(report)} (task có hạn từ ${formatVN(report.period.from)} đến ${formatVN(report.period.to)}), lập lúc ${formatVN(report.generated_at)}.`,
    '',
    `Tổng số task: ${t.total}`,
    `Xong đúng hạn: ${t.on_time}`,
    `Xong trễ: ${t.late_done}`,
    `Đang trễ: ${t.overdue}`,
    `Còn hạn: ${t.not_due} (trong đó sắp đến hạn: ${t.due_soon})`,
    `Tỷ lệ đúng hạn: ${rateText(t)}`,
    `Trễ từ trước kỳ, đến nay chưa xong: ${t.backlog}`,
  ];
  if (!report.department && report.departments.length) lines.push('', 'THEO PHÒNG', ...report.departments.map((d) => line(d.name, d)));
  if (report.people.length) lines.push('', 'THEO NGƯỜI', ...report.people.map((p) => line(report.department ? p.name : `${p.name} (${p.department_name})`, p)));
  lines.push('', 'Chi tiết và cách tính từng số có trong file Excel đính kèm.', url ? `Mở phần mềm: ${url}` : '');
  return { subject: `[Báo cáo ${report.period.label}] ${scopeName(report)}: ${t.total} task, tỷ lệ đúng hạn ${rateText(t)}`, body: lines.join('\n').trimEnd() };
}
