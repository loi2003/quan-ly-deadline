// Mọi thời điểm trong phần mềm đều là giờ Việt Nam (Asia/Ho_Chi_Minh, UTC+7, không đổi giờ mùa),
// lưu dạng chuỗi 'YYYY-MM-DDTHH:mm:ss' nên so sánh chuỗi cũng là so sánh thời gian.
const OFFSET_MS = 7 * 3600 * 1000;
const realClock = () => Date.now();
let clock = realClock;

/** Dùng trong test để giả lập thời gian. Gọi không tham số để trả về đồng hồ thật. */
export function setClock(fn) {
  clock = fn || realClock;
}
export const nowMs = () => clock();
export const toVN = (ms) => new Date(ms + OFFSET_MS).toISOString().slice(0, 19);
export const vnToMs = (s) => Date.parse(s + 'Z') - OFFSET_MS;
export const nowVN = () => toVN(clock());
export const todayVN = () => nowVN().slice(0, 10);

export function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Số ngày lịch từ ngày a đến ngày b (b - a). */
export function daysBetween(a, b) {
  return Math.round((Date.parse(b.slice(0, 10) + 'T00:00:00Z') - Date.parse(a.slice(0, 10) + 'T00:00:00Z')) / 86400000);
}

/** Kiểm tra 'YYYY-MM-DD' là ngày có thật. */
export function isRealDate(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Nhận 'YYYY-MM-DDTHH:mm' hoặc có giây, trả về dạng chuẩn có giây; null nếu sai. */
export function normalizeDateTime(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(s || ''));
  if (!m) return null;
  const [y, mo, d, h, mi, se] = m.slice(1).map((x) => (x === undefined ? 0 : Number(x)));
  if (y < 2000 || y > 2100 || !isRealDate(y, mo, d) || h > 23 || mi > 59 || se > 59) return null;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || '00'}`;
}

/** '2026-12-30T17:00:00' -> '30/12/2026 17:00' */
export function formatVN(s) {
  if (!s) return '';
  const date = `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
  return s.length > 10 ? `${date} ${s.slice(11, 16)}` : date;
}
