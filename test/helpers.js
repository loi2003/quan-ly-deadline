import http from 'node:http';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { setClock, vnToMs, nowVN } from '../src/time.js';
import * as org from '../src/services/org.js';

// An toàn: khi test, mọi lệnh gọi Zalo mặc định đi tới một cổng không có ai nghe, không bao giờ ra Internet.
// Test nào cần thì tự trỏ sang máy chủ Zalo giả (fakeZalo).
export const ZALO_DEAD = 'http://127.0.0.1:9';
process.env.ZALO_API_BASE ||= ZALO_DEAD;

/** Đặt "bây giờ" theo giờ Việt Nam, ví dụ at('2026-12-24T09:00:00'). */
export const at = (vn) => setClock(() => vnToMs(vn));

/**
 * Kênh gửi GIẢ dùng cho test: không gửi gì ra ngoài, chỉ ghi lại vào mảng `sent`.
 * failTimes(n): n lần gửi kế tiếp sẽ báo lỗi (để thử cơ chế gửi lại).
 */
export function fakeChannel(id = 'gia', addressOf = (u) => u.email) {
  let failures = 0;
  const ch = {
    id,
    label: 'Kênh giả',
    sent: [],
    calls: 0,
    failTimes: (n) => (failures = n),
    isReady: () => true,
    addressOf,
    async send(db, user, msg) {
      ch.calls += 1;
      if (failures > 0) {
        failures -= 1;
        throw new Error('Lỗi giả lập');
      }
      ch.sent.push({ to: user.full_name, at: nowVN(), subject: msg.subject, body: msg.body, attachments: msg.attachments });
    },
  };
  return ch;
}

/** Dựng máy chủ thật trên cổng ngẫu nhiên với cơ sở dữ liệu trong bộ nhớ. */
export async function startApp() {
  const db = openDb(':memory:');
  const channels = [fakeChannel()];
  const app = createApp({ db, channels });
  const server = http.createServer(app.handle);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  /** Một "trình duyệt" giữ cookie riêng. */
  function client() {
    let cookie = '';
    const call = async (method, url, body, headers = {}) => {
      const raw = Buffer.isBuffer(body);
      const res = await fetch(base + url, {
        method,
        headers: { ...(method !== 'GET' ? { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
        body: method === 'GET' ? undefined : raw ? body : JSON.stringify(body ?? {}),
      });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      const type = res.headers.get('content-type') || '';
      return { status: res.status, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
    };
    return {
      get: (u) => call('GET', u),
      post: (u, b, h) => call('POST', u, b, h),
      patch: (u, b) => call('PATCH', u, b),
      del: (u) => call('DELETE', u),
      login: (username, password = 'matkhau123') => call('POST', '/api/login', { username, password }),
    };
  }

  /** Tạo người dùng đã đổi mật khẩu và trả về client đã đăng nhập. */
  async function user(username, role, department_id = null, full_name = username) {
    const u = org.createUser(db, { username, full_name, role, department_id, password: 'matkhau123', must_change_password: 0, email: `${username}@cty.vn` });
    const c = client();
    await c.login(username);
    c.id = u.id;
    return c;
  }

  /** Dữ liệu chuẩn: 2 phòng, 1 admin, mỗi phòng 1 trưởng phòng và nhân viên. */
  async function seed() {
    const kt = org.createDepartment(db, { name: 'Kế toán' }).id;
    const kd = org.createDepartment(db, { name: 'Kinh doanh' }).id;
    return {
      kt,
      kd,
      admin: await user('admin', 'admin', null, 'Quản trị'),
      tpKT: await user('tp.kt', 'manager', kt, 'Trần Thị Bình'),
      nvKT1: await user('nv.kt1', 'staff', kt, 'Nguyễn Văn An'),
      nvKT2: await user('nv.kt2', 'staff', kt, 'Lê Thị Cúc'),
      tpKD: await user('tp.kd', 'manager', kd, 'Phạm Văn Dũng'),
      nvKD: await user('nv.kd', 'staff', kd, 'Hoàng Thị Em'),
    };
  }

  const stop = () => {
    setClock();
    server.closeAllConnections();
    return new Promise((r) => server.close(r));
  };
  return { db, base, client, user, seed, stop, channels, fake: channels[0] };
}

/**
 * Máy chủ Zalo Bot GIẢ chạy tại chỗ, trả lời theo đúng định dạng trong tài liệu chính thức
 * (bot<token>/<hàm>, { ok, result, error_code, description }). Không có tin nào đi ra Internet.
 */
export async function fakeZalo({ token = '111:token-gia', tokens = [token] } = {}) {
  // tokens: máy chủ giả này đóng vai nhiều bot cùng lúc (mỗi token một bot, mỗi bot một hàng tin đến riêng)
  const z = { token, tokens, requests: [], messages: [], queue: [], queues: {}, sentBy: [], failWith: null };
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const m = /^\/bot(.+)\/(\w+)$/.exec(req.url);
    const send = (o) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(o));
    const body = raw ? JSON.parse(raw) : {};
    z.requests.push({ method: req.method, fn: m?.[2], body, type: req.headers['content-type'] });
    if (!m || !z.tokens.includes(m[1])) return send({ ok: false, error_code: 401, description: 'Unauthorized' });
    if (z.failWith) return send({ ok: false, error_code: z.failWith, description: 'x' });
    if (m[2] === 'getMe') return send({ ok: true, result: { id: '1', account_name: 'bot.NhacHan', account_type: 'BASIC', can_join_groups: false } });
    if (m[2] === 'deleteWebhook') return send({ ok: true, result: true });
    if (m[2] === 'sendMessage') {
      if (!body.chat_id || !body.text || body.text.length > 2000) return send({ ok: false, error_code: 400, description: 'Bad Request' });
      z.messages.push({ chat_id: body.chat_id, text: body.text });
      z.sentBy.push(m[1]); // bot nào gửi tin này
      return send({ ok: true, result: { message_id: 'm' + z.messages.length, date: Date.now() } });
    }
    if (m[2] === 'getUpdates') {
      const queue = m[1] === z.token ? z.queue : (z.queues[m[1]] ||= []);
      for (let i = 0; i < 10 && !queue.length; i++) await new Promise((r) => setTimeout(r, 50));
      if (!queue.length) return send({ ok: false, error_code: 408, description: 'Request Timeout' });
      return send({ ok: true, result: queue.shift() });
    }
    send({ ok: false, error_code: 404, description: 'Not Found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  z.url = `http://127.0.0.1:${server.address().port}`;
  let n = 0;
  /** Giả lập một người nhắn cho bot. */
  z.userSays = (chatId, text, extra = {}, toToken = z.token) =>
    (toToken === z.token ? z.queue : (z.queues[toToken] ||= [])).push({ event_name: 'message.text.received', message: { message_id: 'u' + ++n, date: Date.now(), message_type: 'CHAT_TEXT', from: { id: chatId, display_name: 'Người dùng', is_bot: false }, chat: { id: chatId, chat_type: 'PRIVATE' }, text, ...extra } });
  z.stop = () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); };
  return z;
}
