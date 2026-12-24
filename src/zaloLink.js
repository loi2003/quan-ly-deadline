// Liên kết tài khoản với Zalo bằng mã dùng một lần, và vòng nhận tin từ Zalo bằng long polling (getUpdates).
// Máy chủ chỉ GỌI RA Internet, không cần mở cổng nào từ ngoài vào.
import crypto from 'node:crypto';
import { getSetting } from './db.js';
import { nowMs, nowVN, toVN } from './time.js';
import { zaloCall, zaloSend, ZaloError, ZALO_FREE_USERS, botFor, listBots, zaloLinkedCount } from './channels/zalo.js';
import { badRequest } from './errors.js';

const CODE_MINUTES = 15;

/** Tạo mã mới cho người dùng (mã cũ của người đó bị hủy). */
export function createLinkCode(db, userId) {
  const user = db.prepare('SELECT id, department_id, zalo_chat_id, zalo_bot FROM users WHERE id = ?').get(userId);
  const bot = botFor(db, user);
  if (!bot) throw badRequest('Admin chưa cài bot Zalo');
  // Gói miễn phí của Zalo Bot chỉ cho 50 người mỗi bot: người thứ 51 được báo rõ thay vì liên kết rồi không nhận được tin.
  const mine = user.zalo_chat_id && (user.zalo_bot || 'g') === bot.key ? 1 : 0;
  if (zaloLinkedCount(db, bot.key) - mine >= ZALO_FREE_USERS) throw badRequest(`Bot Zalo đã đủ ${ZALO_FREE_USERS} người liên kết (giới hạn gói miễn phí). Hãy báo admin.`);
  db.prepare('DELETE FROM zalo_link_codes WHERE user_id = ? OR expires_at < ?').run(userId, nowVN());
  for (;;) {
    const code = 'LK' + String(crypto.randomInt(1000000)).padStart(6, '0');
    if (db.prepare('SELECT 1 FROM zalo_link_codes WHERE code = ?').get(code)) continue;
    const expires_at = toVN(nowMs() + CODE_MINUTES * 60000);
    db.prepare('INSERT INTO zalo_link_codes(code, user_id, expires_at) VALUES(?, ?, ?)').run(code, userId, expires_at);
    return { code, expires_at };
  }
}

export function unlink(db, userId) {
  db.prepare('UPDATE users SET zalo_chat_id = NULL, zalo_bot = NULL WHERE id = ?').run(userId);
}

// Hạn chế trả lời để không tốn hạn mức tin và chống dò mã: mỗi cuộc trò chuyện tối đa 5 lần thử mã / giờ,
// và chỉ nhận 1 tin hướng dẫn / 12 giờ.
const attempts = new Map(); // chatId -> { count, resetAt }
const hinted = new Map(); // chatId -> thời điểm được nhắc lại

/**
 * Xử lý một sự kiện từ Zalo. `reply(chatId, text)` là hàm gửi tin trả lời (test truyền hàm giả).
 * botKey: bot nào vừa nhận tin ('g' = bot chung, 'd<id>' = bot của phòng).
 * Trả về 'linked' | 'bad_code' | 'wrong_bot' | 'hint' | 'ignored'.
 */
export async function handleUpdate(db, update, reply, botKey = 'g') {
  const msg = update?.message;
  const chatId = msg?.chat?.id;
  if (!chatId || msg.chat.chat_type !== 'PRIVATE' || msg.from?.is_bot) return 'ignored';
  const text = update.event_name === 'message.text.received' ? String(msg.text || '').trim().toUpperCase().replace(/\s+/g, '') : '';
  if (/^LK\d{6}$/.test(text)) {
    const a = attempts.get(chatId);
    if (a && a.resetAt > nowMs() && a.count >= 5) return 'ignored';
    const row = db.prepare('SELECT user_id FROM zalo_link_codes WHERE code = ? AND expires_at > ?').get(text, nowVN());
    if (!row) {
      if (!a || a.resetAt <= nowMs()) attempts.set(chatId, { count: 1, resetAt: nowMs() + 3600000 });
      else a.count += 1;
      await reply(chatId, 'Mã không đúng hoặc đã hết hạn. Hãy vào phần mềm, mục Tài khoản, bấm "Lấy mã liên kết" để lấy mã mới.');
      return 'bad_code';
    }
    const user = db.prepare('SELECT id, full_name, department_id FROM users WHERE id = ? AND active = 1').get(row.user_id);
    const right = user && botFor(db, user);
    if (right && right.key !== botKey) {
      // Gửi mã nhầm sang bot của phòng khác: giữ nguyên mã để người đó gửi lại cho đúng bot.
      await reply(chatId, `Mã này phải gửi cho ${right.bot_name ? 'bot "' + right.bot_name + '"' : 'bot của phòng bạn'}, không phải bot này. Xem đường dẫn tới đúng bot ở mục Tài khoản trong phần mềm.`);
      return 'wrong_bot';
    }
    db.prepare('DELETE FROM zalo_link_codes WHERE code = ?').run(text); // mã chỉ dùng một lần
    if (!user) return 'ignored';
    db.prepare("UPDATE users SET zalo_chat_id = NULL, zalo_bot = NULL WHERE zalo_chat_id = ? AND COALESCE(zalo_bot, 'g') = ?").run(String(chatId), botKey); // một Zalo chỉ gắn với một tài khoản
    db.prepare('UPDATE users SET zalo_chat_id = ?, zalo_bot = ? WHERE id = ?').run(String(chatId), botKey, user.id);
    await reply(chatId, `Đã liên kết Zalo này với tài khoản ${user.full_name}. Từ nay bạn sẽ nhận nhắc hạn tại đây.`);
    return 'linked';
  }
  if ((hinted.get(chatId) || 0) > nowMs()) return 'ignored';
  hinted.set(chatId, nowMs() + 12 * 3600000);
  await reply(chatId, 'Đây là bot nhắc hạn công việc. Để nhận nhắc hạn, hãy vào phần mềm, mục Tài khoản, bấm "Lấy mã liên kết" rồi gửi mã đó vào đây.');
  return 'hint';
}

/** Trạng thái vòng nhận tin của từng bot. pollerStatus là của bot chung (giữ tên cũ). */
export const pollerStatus = { state: 'off', error: null, last_ok_at: null };
export const pollerStatuses = { g: pollerStatus };
const statusOf = (key) => (pollerStatuses[key] ||= { state: 'off', error: null, last_ok_at: null });

/**
 * Vòng nhận tin chạy nền, MỖI BOT MỘT VÒNG. Cứ 5 giây xem lại danh sách bot: bot mới thì mở vòng mới,
 * bot bị gỡ hoặc kênh Zalo tắt thì vòng đó tự dừng. Lỗi thì lùi thời gian thử lại.
 */
export function startPoller(db) {
  let stopped = false;
  const running = new Set();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms).unref?.());
  const current = (key) => (getSetting(db, 'zalo_enabled') === '1' ? listBots(db).find((b) => b.key === key) : null);

  async function runBot(key) {
    const status = statusOf(key);
    const seen = new Set();
    let lastToken = null;
    let delay = 5000;
    for (;;) {
      const bot = !stopped && current(key);
      if (!bot) break;
      try {
        if (bot.token !== lastToken) {
          // Theo tài liệu, getUpdates không chạy nếu bot đang đặt Webhook, nên gỡ Webhook một lần khi bắt đầu.
          await zaloCall(bot.token, 'deleteWebhook').catch((e) => { if (e.code === 401) throw e; });
          lastToken = bot.token;
        }
        const result = await zaloCall(bot.token, 'getUpdates', { timeout: '30' }, 45000);
        Object.assign(status, { state: 'running', error: null, last_ok_at: nowVN() });
        delay = 5000;
        for (const update of Array.isArray(result) ? result : [result]) {
          const id = update?.message?.message_id;
          if (id && seen.has(id)) continue; // tài liệu không nói rõ cách xác nhận đã nhận, nên tự lọc trùng
          if (id) seen.add(id);
          if (seen.size > 2000) seen.clear();
          await handleUpdate(db, update, (chatId, text) => zaloSend(db, bot, chatId, text), key).catch((e) => console.error('[zalo] ' + e.message));
        }
      } catch (e) {
        if (e instanceof ZaloError && e.code === 408) {
          // Hết giờ chờ mà không có tin mới: bình thường.
          Object.assign(status, { state: 'running', error: null, last_ok_at: nowVN() });
          continue;
        }
        Object.assign(status, { state: 'error', error: e instanceof ZaloError ? e.message : 'Lỗi không xác định khi nhận tin Zalo' });
        if (e instanceof ZaloError && e.code === 401) lastToken = null;
        await sleep(delay);
        delay = Math.min(delay * 2, 60000);
      }
    }
    Object.assign(status, { state: 'off', error: null });
    running.delete(key);
  }

  (async () => {
    while (!stopped) {
      if (getSetting(db, 'zalo_enabled') === '1') {
        for (const bot of listBots(db)) {
          if (!running.has(bot.key)) {
            running.add(bot.key);
            runBot(bot.key).catch((e) => { running.delete(bot.key); console.error('[zalo] ' + (e?.message || e)); });
          }
        }
      }
      await sleep(5000);
    }
  })();
  return () => { stopped = true; };
}
