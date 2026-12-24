// Kênh Zalo Bot (Zalo Bot Platform). Viết theo tài liệu chính thức https://bot.zaloplatforms.com/docs (đọc 12/2026):
//   - Gọi https://bot-api.zaloplatforms.com/bot<TOKEN>/<tên hàm>, POST JSON, trả về { ok, result, error_code, description }.
//   - sendMessage: chat_id, text (1–2000 ký tự). Mỗi lần gọi tính vào hạn mức tin của tháng.
//   - getUpdates: long polling, tham số timeout (giây); result là MỘT sự kiện; hết giờ chờ trả error_code 408.
// Token nằm trong đường dẫn nên TUYỆT ĐỐI không ghi URL hay lỗi gốc của fetch vào log.
import { getSetting, setSetting } from '../db.js';
import { todayVN } from '../time.js';

// ZALO_API_BASE chỉ dùng khi test để trỏ sang máy chủ Zalo giả.
const base = () => process.env.ZALO_API_BASE || 'https://bot-api.zaloplatforms.com';
export const ZALO_MAX_TEXT = 2000;
export const ZALO_FREE_MONTHLY = 3000;
export const ZALO_FREE_USERS = 50;

const ERRORS = {
  400: 'Zalo báo tham số không hợp lệ',
  401: 'Token Zalo Bot không đúng',
  403: 'Máy chủ Zalo lỗi, thử lại sau',
  404: 'Zalo không nhận ra lệnh gọi',
  410: 'Người nhận không còn hợp lệ, cần liên kết Zalo lại',
  422: 'Bot chưa được phép nhắn cho người này (họ cần nhắn cho bot trước)',
  423: 'Zalo từ chối vì nội dung có từ nhạy cảm',
  429: 'Đã hết hạn mức tin nhắn Zalo của tháng',
  503: 'Zalo đang bảo trì',
};

export class ZaloError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Gọi một hàm của Zalo Bot API. Trả về `result`; ném ZaloError với thông điệp an toàn (không chứa token). */
export async function zaloCall(token, method, params = {}, timeoutMs = 20000) {
  if (!token) throw new ZaloError(0, 'Chưa nhập token Zalo Bot');
  let data;
  try {
    const res = await fetch(`${base()}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(timeoutMs),
    });
    data = await res.json();
  } catch (e) {
    const why = e?.name === 'TimeoutError' ? 'quá thời gian chờ' : e?.cause?.code || 'lỗi mạng';
    throw new ZaloError(-1, `Không kết nối được máy chủ Zalo (${why})`);
  }
  if (data?.ok) return data.result;
  const code = Number(data?.error_code) || 0;
  throw new ZaloError(code, `${ERRORS[code] || 'Zalo báo lỗi'} (mã ${code})`);
}

// ---------- Nhiều bot: bot chung + bot riêng của từng phòng ----------

/** Mọi bot đã có token. key: 'g' = bot chung, 'd<id>' = bot của phòng. */
export function listBots(db) {
  const bots = [];
  const g = getSetting(db, 'zalo_token');
  if (g) bots.push({ key: 'g', label: 'Bot tổng', token: g, bot_name: getSetting(db, 'zalo_bot_name'), bot_link: getSetting(db, 'zalo_bot_link'), department_id: null });
  for (const d of db.prepare("SELECT id, name, zalo_token, zalo_bot_name, zalo_bot_link FROM departments WHERE zalo_token != '' ORDER BY name").all()) {
    bots.push({ key: 'd' + d.id, label: 'Bot phòng ' + d.name, token: d.zalo_token, bot_name: d.zalo_bot_name, bot_link: d.zalo_bot_link, department_id: d.id });
  }
  return bots;
}

/** Bot dùng cho một người: bot của phòng người đó nếu phòng có bot riêng, không thì bot chung. null nếu chưa có bot nào. */
export function botFor(db, user) {
  const bots = listBots(db);
  return (user?.department_id && bots.find((b) => b.department_id === user.department_id)) || bots.find((b) => b.key === 'g') || null;
}

/** Địa chỉ Zalo của một người: chỉ hợp lệ khi họ đã liên kết với ĐÚNG bot đang dùng cho họ. */
export function zaloAddress(db, user) {
  if (!user?.zalo_chat_id) return null;
  const bot = botFor(db, user);
  return bot && (user.zalo_bot || 'g') === bot.key ? user.zalo_chat_id : null;
}

const monthKey = (botKey) => `zalo_count_${botKey === 'g' ? '' : botKey + '_'}${todayVN().slice(0, 7)}`;
export const zaloMonthCount = (db, botKey = 'g') => Number(getSetting(db, monthKey(botKey)) || 0);
export const zaloLinkedCount = (db, botKey) => db.prepare("SELECT COUNT(*) AS n FROM users WHERE zalo_chat_id IS NOT NULL AND COALESCE(zalo_bot, 'g') = ?").get(botKey).n;

/** Gửi một tin qua một bot và đếm vào số tin đã dùng trong tháng của bot đó. */
export async function zaloSend(db, bot, chatId, text) {
  await zaloCall(bot?.token, 'sendMessage', { chat_id: String(chatId), text: String(text).slice(0, ZALO_MAX_TEXT) });
  setSetting(db, monthKey(bot.key), zaloMonthCount(db, bot.key) + 1);
}

export const zaloChannel = {
  id: 'zalo',
  label: 'Zalo',
  maxLength: ZALO_MAX_TEXT,
  isReady: (db) => getSetting(db, 'zalo_enabled') === '1' && listBots(db).length > 0,
  addressOf: (user, db) => zaloAddress(db, user),
  // Zalo không có tiêu đề nên ghép tiêu đề vào đầu tin.
  send: (db, user, msg) => zaloSend(db, botFor(db, user), user.zalo_chat_id, `${msg.subject}\n\n${msg.body}`),
};
