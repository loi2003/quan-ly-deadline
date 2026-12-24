// Nhập task cũ từ Excel: đọc file -> xem trước (báo lỗi từng dòng) -> người dùng bấm lưu -> kiểm tra lại rồi mới ghi.
import ExcelJS from 'exceljs';
import { badRequest, forbidden } from '../errors.js';
import { getSetting, normalizeText, tx } from '../db.js';
import { nowVN, isRealDate, formatVN } from '../time.js';
import { insertTask, STATUS_LABEL } from './tasks.js';

const MAX_ROWS = 2000;
const FIELDS = ['title', 'description', 'department', 'assignee', 'due', 'status', 'completed'];
const HEADER_ALIASES = {
  title: ['ten task', 'ten', 'ten cong viec', 'cong viec', 'task', 'noi dung cong viec'],
  description: ['mo ta', 'ghi chu', 'chi tiet'],
  department: ['phong ban', 'phong', 'bo phan'],
  assignee: ['nguoi phu trach', 'phu trach', 'nguoi thuc hien', 'nguoi lam'],
  due: ['han', 'han chot', 'deadline', 'han hoan thanh', 'ngay het han'],
  status: ['trang thai', 'tinh trang'],
  completed: ['ngay hoan thanh', 'hoan thanh ngay', 'ngay xong'],
};
const STATUS_ALIASES = {
  todo: ['', 'chua lam', 'chua', 'moi', 'chua bat dau'],
  doing: ['dang lam', 'dang thuc hien', 'dang xu ly'],
  done: ['hoan thanh', 'xong', 'da xong', 'da hoan thanh', 'done'],
};

const pad = (n) => String(n).padStart(2, '0');

/** Ô ngày thật của Excel -> 'dd/mm/yyyy' hoặc 'dd/mm/yyyy HH:mm' (Excel lưu giờ "treo tường", đọc theo UTC). */
function excelDateToText(date) {
  const d = new Date(Math.round(date.getTime() / 1000) * 1000);
  const day = `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
  return d.getUTCHours() || d.getUTCMinutes() ? `${day} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` : day;
}

function cellText(v, isDateColumn) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return excelDateToText(v);
  if (typeof v === 'number' && isDateColumn && v > 20000 && v < 80000) return excelDateToText(new Date((v - 25569) * 86400000));
  if (typeof v === 'object') {
    if (Array.isArray(v.richText)) return v.richText.map((r) => r.text).join('').trim();
    if ('result' in v) return cellText(v.result, isDateColumn);
    if (v.text !== undefined) return String(v.text).trim();
    return '';
  }
  return String(v).trim();
}

/** Đọc sheet đầu tiên của file .xlsx thành các dòng toàn chuỗi. */
export async function parseWorkbook(buffer) {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer);
  } catch {
    throw badRequest('Không đọc được file. Hãy dùng file Excel đuôi .xlsx');
  }
  const ws = wb.worksheets[0];
  if (!ws) throw badRequest('File không có sheet nào');
  let columns = null; // field -> số cột
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (!columns) {
      columns = {};
      row.eachCell((cell, col) => {
        const key = normalizeText(cellText(cell.value));
        const field = FIELDS.find((f) => HEADER_ALIASES[f].includes(key));
        if (field && !columns[field]) columns[field] = col;
      });
      return;
    }
    const r = { row: rowNumber };
    for (const f of FIELDS) r[f] = columns[f] ? cellText(row.getCell(columns[f]).value, f === 'due' || f === 'completed') : '';
    if (FIELDS.some((f) => r[f] !== '')) rows.push(r);
  });
  if (!columns || !columns.title || !columns.due) {
    throw badRequest('Dòng đầu tiên phải là tiêu đề cột và có ít nhất hai cột "Tên task" và "Hạn". Hãy tải file mẫu để xem.');
  }
  if (!rows.length) throw badRequest('File không có dòng dữ liệu nào');
  if (rows.length > MAX_ROWS) throw badRequest(`File có quá nhiều dòng (tối đa ${MAX_ROWS} dòng mỗi lần nhập)`);
  return rows;
}

/** Hiểu ngày theo ngày/tháng/năm. Trả về { value: 'YYYY-MM-DDTHH:mm:ss', hasTime } hoặc { error }. */
export function parseVNDate(text, defaultTime) {
  const s = String(text || '').trim();
  let m = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})(?:[ ,T]+(\d{1,2})[:h](\d{2})(?::\d{2})?)?$/.exec(s);
  let y, mo, d, h, mi;
  if (m) [d, mo, y, h, mi] = m.slice(1);
  else {
    m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T]+(\d{1,2}):(\d{2})(?::\d{2})?)?$/.exec(s);
    if (!m) return { error: `"${s}" không đúng dạng ngày/tháng/năm (ví dụ 25/12/2026 hoặc 25/12/2026 17:00)` };
    [y, mo, d, h, mi] = m.slice(1);
  }
  [y, mo, d] = [Number(y), Number(mo), Number(d)];
  if (y < 2000 || y > 2100 || !isRealDate(y, mo, d)) return { error: `Ngày "${s}" không tồn tại (đọc theo ngày/tháng/năm)` };
  const hasTime = h !== undefined;
  if (!hasTime) [h, mi] = defaultTime.split(':');
  if (Number(h) > 23 || Number(mi) > 59) return { error: `Giờ trong "${s}" không hợp lệ` };
  return { value: `${y}-${pad(mo)}-${pad(d)}T${pad(Number(h))}:${pad(Number(mi))}:00`, hasTime };
}

/**
 * Kiểm tra từng dòng theo quyền của người nhập. Không ghi gì vào cơ sở dữ liệu.
 * opts.assumeOnTime: task "Hoàn thành" thiếu ngày hoàn thành thì coi như xong đúng hạn.
 */
export function validateRows(db, user, rows, opts = {}) {
  if (user.role === 'staff') throw forbidden('Chỉ trưởng phòng hoặc admin được nhập Excel');
  if (!Array.isArray(rows) || !rows.length) throw badRequest('Không có dòng nào để nhập');
  if (rows.length > MAX_ROWS) throw badRequest(`Tối đa ${MAX_ROWS} dòng mỗi lần nhập`);
  const now = nowVN();
  const defaultTime = getSetting(db, 'default_due_time');
  const depts = db.prepare('SELECT id, name, name_key FROM departments WHERE active = 1').all();
  const users = db.prepare('SELECT id, username, full_name, email, department_id FROM users WHERE active = 1 AND department_id IS NOT NULL').all();
  const existing = new Set(
    db.prepare('SELECT title, department_id, due_at FROM tasks WHERE deleted_at IS NULL').all().map((t) => `${normalizeText(t.title)}|${t.department_id}|${t.due_at}`),
  );
  const seen = new Set();

  return rows.map((raw) => {
    const r = { row: Number(raw.row) || 0 };
    for (const f of FIELDS) r[f] = String(raw[f] ?? '').trim();
    const errors = [];
    const warnings = [];
    const data = { title: r.title.replace(/\s+/g, ' '), description: r.description };

    if (!data.title) errors.push('Thiếu tên task');
    else if (data.title.length > 200) errors.push('Tên task dài quá 200 ký tự');
    if (data.description.length > 5000) errors.push('Mô tả dài quá 5000 ký tự');

    // Phòng ban
    let dept = null;
    if (!r.department) {
      if (user.role === 'manager') dept = depts.find((d) => d.id === user.department_id);
      else errors.push('Thiếu phòng ban');
    } else {
      dept = depts.find((d) => d.name_key === normalizeText(r.department));
      if (!dept) errors.push(`Không có phòng ban "${r.department}" (hoặc đã ngừng dùng)`);
      else if (user.role === 'manager' && dept.id !== user.department_id) {
        errors.push('Bạn chỉ được nhập task cho phòng mình');
        dept = null;
      }
    }
    data.department_id = dept?.id ?? null;
    data.department_name = dept?.name ?? r.department;

    // Người phụ trách: khớp theo tên đăng nhập, email hoặc họ tên, trong đúng phòng
    data.assignee_id = null;
    data.assignee_name = '';
    if (r.assignee && dept) {
      const key = normalizeText(r.assignee);
      const found = users.filter(
        (u) => u.department_id === dept.id && (u.username === key || (u.email && u.email === r.assignee.toLowerCase()) || normalizeText(u.full_name) === key),
      );
      if (found.length === 1) {
        data.assignee_id = found[0].id;
        data.assignee_name = found[0].full_name;
      } else if (found.length > 1) errors.push(`Có ${found.length} người tên "${r.assignee}" trong phòng, hãy ghi tên đăng nhập`);
      else errors.push(`Không tìm thấy "${r.assignee}" trong phòng ${dept.name}`);
    } else if (!r.assignee) warnings.push('Chưa có người phụ trách');

    // Hạn
    data.due_at = null;
    if (!r.due) errors.push('Thiếu hạn');
    else {
      const p = parseVNDate(r.due, defaultTime);
      if (p.error) errors.push('Hạn: ' + p.error);
      else {
        data.due_at = p.value;
        if (!p.hasTime) warnings.push(`Hạn không ghi giờ, lấy ${defaultTime}`);
      }
    }

    // Trạng thái và ngày hoàn thành
    const statusKey = normalizeText(r.status);
    data.status = Object.keys(STATUS_ALIASES).find((s) => STATUS_ALIASES[s].includes(statusKey)) ?? null;
    if (!data.status) errors.push(`Trạng thái "${r.status}" không hợp lệ (dùng: ${Object.values(STATUS_LABEL).join(', ')})`);
    data.completed_at = null;
    if (data.status === 'done') {
      if (r.completed) {
        const p = parseVNDate(r.completed, defaultTime);
        if (p.error) errors.push('Ngày hoàn thành: ' + p.error);
        else if (p.value > now) errors.push('Ngày hoàn thành ở tương lai');
        else data.completed_at = p.value;
      } else if (opts.assumeOnTime && data.due_at) {
        data.completed_at = data.due_at < now ? data.due_at : now;
        warnings.push('Thiếu ngày hoàn thành, coi như xong đúng hạn');
      } else if (!opts.assumeOnTime) errors.push('Task hoàn thành nhưng thiếu ngày hoàn thành');
    } else if (data.status && r.completed) warnings.push('Bỏ qua ngày hoàn thành vì task chưa hoàn thành');
    if (data.status && data.status !== 'done' && data.due_at && data.due_at < now) warnings.push('Đã quá hạn, sẽ hiện là trễ hạn');

    if (!errors.length) {
      const key = `${normalizeText(data.title)}|${data.department_id}|${data.due_at}`;
      if (existing.has(key)) warnings.push('Có thể trùng: đã có task cùng tên, phòng và hạn trong phần mềm');
      else if (seen.has(key)) warnings.push('Trùng với một dòng khác trong file');
      seen.add(key);
    }
    return { ...r, data: { ...data, due_text: formatVN(data.due_at), completed_text: formatVN(data.completed_at) }, errors, warnings };
  });
}

/** Lưu các dòng đã chọn. Kiểm tra lại toàn bộ ở máy chủ; chỉ cần một dòng lỗi là không lưu gì. */
export function commitRows(db, user, rows, opts = {}) {
  const checked = validateRows(db, user, rows, opts);
  const bad = checked.filter((r) => r.errors.length);
  if (bad.length) throw badRequest(`Còn ${bad.length} dòng lỗi (dòng ${bad.slice(0, 5).map((r) => r.row).join(', ')}...). Chưa lưu gì.`);
  return tx(db, () => {
    for (const r of checked) {
      const { title, description, department_id, assignee_id, due_at, status, completed_at } = r.data;
      insertTask(db, user.id, { title, description, department_id, assignee_id, due_at, status, completed_at }, 'import');
    }
    return { imported: checked.length };
  });
}

export async function buildTemplate() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Task');
  ws.columns = [
    { header: 'Tên task', width: 36 },
    { header: 'Mô tả', width: 40 },
    { header: 'Phòng ban', width: 18 },
    { header: 'Người phụ trách', width: 22 },
    { header: 'Hạn', width: 18 },
    { header: 'Trạng thái', width: 14 },
    { header: 'Ngày hoàn thành', width: 18 },
  ];
  ws.getRow(1).font = { bold: true };
  ws.addRow(['Nộp báo cáo thuế quý 4', 'Ví dụ — xóa dòng này trước khi nhập', 'Kế toán', 'Nguyễn Văn A', '20/01/2027 17:00', 'Chưa làm', '']);
  ws.addRow(['Đối chiếu công nợ tháng 11', '', 'Kế toán', 'Nguyễn Văn A', '10/12/2026', 'Hoàn thành', '09/12/2026']);
  for (const col of [5, 7]) ws.getColumn(col).numFmt = '@'; // để Excel giữ nguyên chữ, không tự đổi ngày/tháng
  return Buffer.from(await wb.xlsx.writeBuffer());
}
