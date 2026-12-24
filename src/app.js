// Máy chủ web: định tuyến, kiểm tra đăng nhập và vai trò cho từng API, phục vụ giao diện tĩnh.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError, badRequest, forbidden, notFound } from './errors.js';
import * as auth from './auth.js';
import * as org from './services/org.js';
import * as tasks from './services/tasks.js';
import * as importer from './services/importExcel.js';
import { getSetting } from './db.js';
import { nowVN, todayVN } from './time.js';
import * as settings from './services/settings.js';
import * as reminders from './reminders.js';
import * as zaloLink from './zaloLink.js';
import { createChannels } from './channels/index.js';
import { sendMail } from './channels/email.js';
import { zaloCall, zaloSend, zaloMonthCount, zaloLinkedCount, ZALO_FREE_MONTHLY, botFor, listBots, zaloAddress } from './channels/zalo.js';
import { createNotifier, alertAdmins, broadcast } from './notify.js';
import * as reports from './services/reports.js';
import * as backup from './backup.js';
import { exportTasks } from './services/exportTasks.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const ADMIN = ['admin'];
const MANAGERS = ['admin', 'manager'];

const isLoopback = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, 'Dữ liệu gửi lên quá lớn'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export function createApp({ db, channels = createChannels(), backupDir = null }) {
  const limiter = auth.createLoginLimiter();
  const notify = createNotifier(db, channels); // báo ngay khi giao việc, đổi hạn, có ghi chú
  const routes = [];
  /** opts: { auth: false } = không cần đăng nhập; { roles } = giới hạn vai trò; { raw } = nhận file. */
  const route = (method, pattern, opts, fn) => {
    const names = [];
    const regex = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, n) => (names.push(n), '(\\d+)')) + '$');
    routes.push({ method, regex, names, opts, fn });
  };
  const publicUser = (u) => ({ id: u.id, username: u.username, full_name: u.full_name, email: u.email, role: u.role, department_id: u.department_id, must_change_password: !!u.must_change_password, zalo_linked: !!zaloAddress(db, u) });
  const hasUsers = () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0;

  // ----- Cài đặt lần đầu: tạo admin đầu tiên, chỉ làm được trên chính máy chủ -----
  route('GET', '/api/setup-status', { auth: false }, ({ ip }) => ({ needs_setup: !hasUsers(), on_server: isLoopback(ip) }));
  route('POST', '/api/setup', { auth: false }, ({ body, ip, res }) => {
    if (hasUsers()) throw forbidden('Phần mềm đã được cài đặt');
    if (!isLoopback(ip)) throw forbidden('Chỉ tạo được admin đầu tiên khi mở phần mềm trên chính máy chủ (http://localhost)');
    auth.checkPasswordPolicy(body.password, body.username);
    const u = org.createUser(db, { username: body.username, full_name: body.full_name, email: body.email, role: 'admin', password: body.password, must_change_password: 0 });
    res.setHeader('Set-Cookie', auth.sessionCookie(auth.createSession(db, u.id)));
    return { ok: true };
  });

  // ----- Đăng nhập -----
  route('POST', '/api/login', { auth: false }, ({ body, ip, res }) => {
    const user = auth.login(db, limiter, ip, body.username, body.password);
    res.setHeader('Set-Cookie', auth.sessionCookie(auth.createSession(db, user.id)));
    return { user: publicUser(user) };
  });
  route('POST', '/api/logout', { allowMustChange: true }, ({ req, res }) => {
    auth.destroySession(db, req);
    res.setHeader('Set-Cookie', auth.sessionCookie(null));
    return { ok: true };
  });
  route('GET', '/api/me', { allowMustChange: true }, ({ user }) => ({
    user: publicUser(user),
    department_name: user.department_id ? db.prepare('SELECT name FROM departments WHERE id = ?').get(user.department_id)?.name : null,
    default_due_time: getSetting(db, 'default_due_time'),
  }));
  route('POST', '/api/change-password', { allowMustChange: true }, ({ body, user, res }) => {
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
    if (!auth.verifyPassword(String(body.current_password || ''), row.password_hash)) throw badRequest('Mật khẩu hiện tại không đúng');
    auth.checkPasswordPolicy(body.new_password, user.username);
    if (body.new_password === body.current_password) throw badRequest('Mật khẩu mới phải khác mật khẩu hiện tại');
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(auth.hashPassword(body.new_password), user.id);
    auth.destroyUserSessions(db, user.id); // đăng xuất mọi thiết bị khác
    res.setHeader('Set-Cookie', auth.sessionCookie(auth.createSession(db, user.id)));
    return { ok: true };
  });

  // ----- Phòng ban -----
  route('GET', '/api/departments', {}, ({ user }) => org.listDepartments(db, { includeInactive: user.role === 'admin' }));
  route('POST', '/api/departments', { roles: ADMIN }, ({ body }) => org.createDepartment(db, body));
  route('PATCH', '/api/departments/:id', { roles: ADMIN }, ({ params, body }) => org.updateDepartment(db, params.id, body));

  // ----- Người dùng -----
  route('GET', '/api/users', { roles: MANAGERS }, ({ user }) => org.listUsers(db, user));
  route('POST', '/api/users', { roles: ADMIN }, ({ body }) => org.createUser(db, { ...body, password: undefined, must_change_password: 1 }));
  route('PATCH', '/api/users/:id', { roles: ADMIN }, ({ user, params, body }) => {
    const out = org.updateUser(db, user, params.id, body);
    for (const w of out.warnings) alertAdmins(db, channels, w); // trưởng phòng nghỉ: bot phòng tự tắt, cần bổ sung trưởng phòng
    return out;
  });
  route('POST', '/api/users/:id/reset-password', { roles: ADMIN }, ({ params }) => org.resetPassword(db, params.id));

  // ----- Task (quyền theo từng task được kiểm tra trong services/tasks.js) -----
  route('GET', '/api/tasks', {}, ({ user, query }) => tasks.listTasks(db, user, query));
  route('GET', '/api/tasks/export', {}, async ({ user, query }) => ({ __file: await exportTasks(db, user, query) }));
  route('POST', '/api/tasks/:id/comments', {}, ({ user, params, body }) => ({ id: tasks.addComment(db, user, params.id, body.body, notify) }));
  route('GET', '/api/overview', {}, ({ user, query }) => tasks.weekOverview(db, user, query));
  route('POST', '/api/tasks', { roles: MANAGERS }, ({ user, body }) => ({ id: tasks.createTask(db, user, body, notify) }));
  route('GET', '/api/tasks/:id', {}, ({ user, params }) => tasks.getTask(db, user, params.id));
  route('PATCH', '/api/tasks/:id', {}, ({ user, params, body }) => ({ id: tasks.updateTask(db, user, params.id, body, notify) }));
  route('DELETE', '/api/tasks/:id', { roles: MANAGERS }, ({ user, params }) => (tasks.deleteTask(db, user, params.id), { ok: true }));

  // ----- Nhập Excel -----
  route('GET', '/api/import/template', { roles: MANAGERS }, async () => ({ __file: { name: 'mau-nhap-task.xlsx', data: await importer.buildTemplate() } }));
  route('POST', '/api/import/preview', { roles: MANAGERS, raw: true }, async ({ user, body, query }) => {
    const rows = await importer.parseWorkbook(body);
    return { rows: importer.validateRows(db, user, rows, { assumeOnTime: query.assume_on_time === '1' }) };
  });
  route('POST', '/api/import/commit', { roles: MANAGERS, limit: 8 << 20 }, ({ user, body }) => importer.commitRows(db, user, body.rows, { assumeOnTime: !!body.assume_on_time }));

  // ----- Báo cáo (admin: mọi phòng; trưởng phòng: chỉ phòng mình — kiểm tra trong services/reports.js) -----
  route('GET', '/api/reports', { roles: MANAGERS }, ({ user, query }) => {
    const { tasks: _detail, ...summary } = reports.buildReport(db, user, query);
    return summary;
  });
  route('GET', '/api/reports/export', { roles: MANAGERS }, async ({ user, query }) => {
    const report = reports.buildReport(db, user, query);
    return { __file: { name: reports.exportName(report), data: await reports.exportReport(report) } };
  });

  // ----- Nhắc hạn và kênh thông báo (admin) -----
  route('GET', '/api/admin/settings', { roles: ADMIN }, () => settings.readSettings(db));
  route('POST', '/api/admin/settings', { roles: ADMIN }, async ({ body }) => {
    const out = settings.saveSettings(db, body);
    // Vừa nhập token bot chung: hỏi Zalo tên bot để hiện cho admin. Không được thì thôi, nút "Gửi thử Zalo" sẽ báo lỗi cụ thể.
    const bot = typeof body.zalo_token === 'string' && body.zalo_token.trim() && listBots(db).find((b) => b.key === 'g');
    if (bot) {
      try {
        settings.rememberBotName(db, bot, (await zaloCall(bot.token, 'getMe', {}, 8000))?.account_name || '');
        return settings.readSettings(db);
      } catch {}
    }
    return out;
  });
  route('GET', '/api/admin/reminders/preview', { roles: ADMIN }, () => reminders.preview(db));
  route('POST', '/api/admin/reminders/run', { roles: ADMIN }, () => reminders.runNow(db, channels));
  route('GET', '/api/admin/notifications', { roles: ADMIN }, ({ query }) => ({
    items: db
      .prepare(
        `SELECT n.id, n.date, n.channel, n.kind, n.status, n.attempts, n.last_error, n.subject, n.body, n.task_count, n.sent_at, n.next_retry_at, u.full_name
         FROM notifications n LEFT JOIN users u ON u.id = n.user_id
         ${query.errors === '1' ? "WHERE n.status IN ('failed', 'retry')" : ''} ORDER BY n.id DESC LIMIT 200`,
      )
      .all(),
    errors_today: db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE date = ? AND status IN ('failed', 'retry')").get(todayVN()).n,
  }));
  route('POST', '/api/admin/notifications/:id/retry', { roles: ADMIN }, async ({ params }) => {
    if (!reminders.requeue(db, params.id)) throw badRequest('Chỉ gửi lại được tin lỗi của hôm nay');
    await reminders.deliverPending(db, channels);
    return db.prepare('SELECT status, last_error FROM notifications WHERE id = ?').get(params.id);
  });

  // Cảnh báo cho admin, hiện ở mọi trang: tin gửi lỗi hôm nay, sao lưu lỗi, sắp hết hạn mức Zalo.
  route('GET', '/api/admin/alerts', { roles: ADMIN }, () => {
    const out = [];
    const n = db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE date = ? AND status IN ('failed', 'retry')").get(todayVN()).n;
    if (n) out.push(`Hôm nay có ${n} tin gửi lỗi`);
    if (backup.backupStatus.error) out.push('Sao lưu dữ liệu đang lỗi');
    for (const d of org.departmentsWithoutManager(db)) out.push(`Phòng ${d.name} chưa có trưởng phòng — cần bổ sung`);
    if (getSetting(db, 'zalo_enabled') === '1') {
      for (const b of listBots(db)) {
        const used = zaloMonthCount(db, b.key);
        if (used >= ZALO_FREE_MONTHLY * 0.9) out.push(`${b.label} đã dùng ${used}/${ZALO_FREE_MONTHLY} tin Zalo tháng này`);
      }
    }
    return { alerts: out };
  });

  // ----- Sao lưu (admin) -----
  const backupInfo = () => ({ dir: backupDir, keep: backup.KEEP, error: backup.backupStatus.error, items: backup.listBackups(backupDir) });
  route('GET', '/api/admin/backups', { roles: ADMIN }, backupInfo);
  route('POST', '/api/admin/backups', { roles: ADMIN }, () => {
    if (!backupDir) throw badRequest('Chưa cấu hình thư mục sao lưu');
    try {
      backup.backupNow(db, backupDir);
    } catch (e) {
      backup.backupStatus.error = String(e?.message || e);
      throw badRequest('Sao lưu lỗi: ' + backup.backupStatus.error);
    }
    return backupInfo();
  });

  // Nút "Gửi thử": gửi thật một tin ngắn qua đúng kênh đó và ghi vào nhật ký.
  const logTest = (userId, channel, subject, error) =>
    db.prepare("INSERT INTO notifications(date, user_id, channel, kind, status, attempts, last_error, subject, body, created_at, sent_at) VALUES(?, ?, ?, 'test', ?, 1, ?, ?, '', ?, ?)")
      .run(todayVN(), userId, channel, error ? 'failed' : 'sent', error, subject, nowVN(), error ? null : nowVN());
  const testText = () => `Đây là tin thử từ phần mềm Quản lý deadline, gửi lúc ${nowVN().slice(11, 16)}. Nếu bạn đọc được tin này thì kênh đã hoạt động.`;
  route('POST', '/api/admin/test/email', { roles: ADMIN }, async ({ user, body }) => {
    const to = String(body.to || user.email || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw badRequest('Hãy nhập địa chỉ email nhận tin thử');
    try {
      await sendMail(db, to, '[Gửi thử] Quản lý deadline', testText());
    } catch (e) {
      logTest(user.id, 'email', `Gửi thử tới ${to}`, e.message);
      throw badRequest(e.message);
    }
    logTest(user.id, 'email', `Gửi thử tới ${to}`, null);
    return { message: `Đã gửi email thử tới ${to}. Hãy kiểm tra hộp thư (cả mục thư rác).` };
  });
  route('POST', '/api/admin/test/report', { roles: ADMIN }, async ({ user, body }) => {
    if (!user.email) throw badRequest('Tài khoản của bạn chưa có email. Hãy nhờ thêm email ở mục Người dùng.');
    const report = reports.buildReport(db, user, { type: body.type, date: body.date });
    const m = reports.renderReportMail(db, report, user.full_name);
    const subject = `Gửi thử báo cáo ${report.period.label} tới ${user.email}`;
    try {
      await sendMail(db, user.email, '[Gửi thử] ' + m.subject, m.body, [{ filename: reports.exportName(report), content: await reports.exportReport(report) }]);
    } catch (e) {
      logTest(user.id, 'email', subject, e.message);
      throw badRequest(e.message);
    }
    logTest(user.id, 'email', subject, null);
    return { message: `Đã gửi báo cáo ${report.period.label} tới ${user.email}.` };
  });
  route('POST', '/api/admin/test/zalo', { roles: ADMIN }, async ({ user, body }) => {
    // Mặc định gửi cho chính admin; có user_id thì gửi cho người đó (phải đã liên kết Zalo). Dùng đúng bot của người nhận.
    const self = !body.user_id || Number(body.user_id) === user.id;
    const target = self ? user : db.prepare('SELECT id, full_name, zalo_chat_id, zalo_bot, department_id FROM users WHERE id = ? AND active = 1').get(Number(body.user_id));
    if (!target) throw badRequest('Không tìm thấy người nhận');
    const bot = botFor(db, target);
    if (!bot) throw badRequest('Chưa nhập token Zalo Bot');
    const address = zaloAddress(db, target);
    if (!self && !address) throw badRequest(`${target.full_name} chưa liên kết Zalo`);
    let me;
    try {
      me = await zaloCall(bot.token, 'getMe');
      settings.rememberBotName(db, bot, me?.account_name || '');
      if (!address) return { message: `Token đúng, đã kết nối bot "${me?.account_name || ''}". Để gửi thử tin nhắn, hãy liên kết Zalo của bạn ở mục Tài khoản rồi bấm lại.` };
      await zaloSend(db, bot, address, testText());
    } catch (e) {
      logTest(target.id, 'zalo', 'Gửi thử Zalo', e.message);
      throw badRequest(e.message);
    }
    logTest(target.id, 'zalo', 'Gửi thử Zalo', null);
    return { message: `Đã gửi tin thử qua bot "${me?.account_name || ''}" tới Zalo của ${self ? 'bạn' : target.full_name}.` };
  });

  // Admin gửi thông báo chung tới các phòng (qua email và bot Zalo của từng người).
  route('POST', '/api/admin/broadcast', { roles: ADMIN }, async ({ user, body }) => {
    const out = broadcast(db, channels, user, body);
    reminders.deliverPending(db, channels).catch((e) => console.error('[thông báo] ' + (e?.message || e))); // gửi ngay, không chờ nhịp 30 giây
    return out;
  });

  // Trưởng phòng tự kích hoạt bot Zalo của phòng mình bằng token của bot tạo trên Zalo của chính họ.
  const activateBot = async (deptId, body, ownerId) => {
    const out = settings.saveDepartmentBot(db, deptId, body, ownerId);
    const bot = listBots(db).find((b) => b.key === 'd' + deptId);
    if (bot && out.token_changed) {
      try {
        settings.rememberBotName(db, bot, (await zaloCall(bot.token, 'getMe'))?.account_name || '');
      } catch (e) {
        return { ...out, warning: `Đã lưu, nhưng chưa kết nối được bot: ${e.message}` };
      }
    }
    return out;
  };
  const deptBotInfo = (deptId) => {
    const d = db.prepare("SELECT d.name, (d.zalo_token != '') AS token_set, d.zalo_bot_name AS bot_name, d.zalo_bot_link AS bot_link, o.full_name AS owner_name FROM departments d LEFT JOIN users o ON o.id = d.zalo_bot_owner WHERE d.id = ?").get(deptId);
    const key = 'd' + deptId;
    return { ...d, token_set: !!d.token_set, enabled: getSetting(db, 'zalo_enabled') === '1', linked: zaloLinkedCount(db, key), month_count: zaloMonthCount(db, key), max_users: 50, month_limit: ZALO_FREE_MONTHLY };
  };
  route('GET', '/api/department/zalo-bot', { roles: ['manager'] }, ({ user }) => deptBotInfo(user.department_id));
  route('POST', '/api/department/zalo-bot', { roles: ['manager'] }, async ({ user, body }) => ({ ...(await activateBot(user.department_id, body, user.id)), ...deptBotInfo(user.department_id) }));

  // Bot Zalo riêng của một phòng: lưu token (để trống = giữ nguyên), đường dẫn; remove = gỡ bot riêng, phòng quay về bot chung.
  route('POST', '/api/admin/departments/:id/zalo-bot', { roles: ADMIN }, ({ params, body }) => activateBot(params.id, body, null));

  // ----- Mỗi người tự liên kết Zalo của mình (với bot của phòng mình, hoặc bot chung) -----
  route('GET', '/api/zalo/link', {}, ({ user }) => {
    const bot = getSetting(db, 'zalo_enabled') === '1' ? botFor(db, user) : null;
    return { available: !!bot, bot_name: bot?.bot_name || '', bot_link: bot?.bot_link || '', linked: !!zaloAddress(db, user) };
  });
  route('POST', '/api/zalo/link-code', {}, ({ user }) => {
    if (getSetting(db, 'zalo_enabled') !== '1' || !botFor(db, user)) throw badRequest('Admin chưa bật kênh Zalo');
    return zaloLink.createLinkCode(db, user.id);
  });
  route('POST', '/api/zalo/unlink', {}, ({ user }) => (zaloLink.unlink(db, user.id), { ok: true }));

  function serveStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Không hỗ trợ');
    const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
    const file = path.join(PUBLIC_DIR, rel);
    if (!file.startsWith(PUBLIC_DIR + path.sep) || !MIME[path.extname(file)] || !fs.existsSync(file)) throw notFound();
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)], 'Cache-Control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(file));
  }

  async function dispatch(req, res) {
    const url = new URL(req.url, 'http://localhost');
    if (!url.pathname.startsWith('/api/')) {
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        throw notFound();
      }
      if (pathname.includes('\0')) throw notFound();
      return serveStatic(req, res, pathname);
    }
    let m;
    const r = routes.find((x) => x.method === req.method && (m = x.regex.exec(url.pathname)));
    if (!r) throw notFound();
    const ctx = { req, res, ip: req.socket.remoteAddress, query: Object.fromEntries(url.searchParams), params: {} };
    r.names.forEach((n, i) => (ctx.params[n] = Number(m[i + 1])));

    if (req.method !== 'GET') {
      // Chống giả mạo yêu cầu từ trang web khác: cookie SameSite=Strict + kiểm tra Origin + bắt buộc kiểu nội dung.
      const origin = req.headers.origin;
      let originHost = null;
      try {
        originHost = origin ? new URL(origin).host : null;
      } catch {
        originHost = ''; // Origin lạ (ví dụ "null") thì coi như từ trang khác
      }
      if (origin && originHost !== req.headers.host) throw forbidden('Yêu cầu không hợp lệ');
      const type = (req.headers['content-type'] || '').split(';')[0];
      if (type !== (r.opts.raw ? 'application/octet-stream' : 'application/json')) throw new HttpError(415, 'Kiểu dữ liệu không hợp lệ');
    }
    if (r.opts.auth !== false) {
      ctx.user = auth.userFromRequest(db, req);
      if (!ctx.user) throw new HttpError(401, 'Bạn cần đăng nhập', 'UNAUTHENTICATED');
      if (ctx.user.must_change_password && !r.opts.allowMustChange) throw new HttpError(403, 'Bạn cần đổi mật khẩu trước khi tiếp tục', 'MUST_CHANGE_PASSWORD');
      if (r.opts.roles && !r.opts.roles.includes(ctx.user.role)) throw forbidden();
    }
    if (req.method !== 'GET') {
      const buf = await readBody(req, r.opts.limit || (r.opts.raw ? 5 << 20 : 1 << 20));
      if (r.opts.raw) ctx.body = buf;
      else {
        try {
          ctx.body = buf.length ? JSON.parse(buf.toString('utf8')) : {};
        } catch {
          throw badRequest('Dữ liệu gửi lên không hợp lệ');
        }
        if (!ctx.body || typeof ctx.body !== 'object' || Array.isArray(ctx.body)) throw badRequest('Dữ liệu gửi lên không hợp lệ');
      }
    }
    const out = await r.fn(ctx);
    if (out && out.__file) {
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${out.__file.name}"`,
        'Cache-Control': 'no-store',
      });
      return res.end(out.__file.data);
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(out ?? null));
  }

  async function handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      await dispatch(req, res);
    } catch (e) {
      const known = e instanceof HttpError;
      // Chỉ ghi thông điệp lỗi, không ghi nội dung yêu cầu (có thể chứa mật khẩu).
      if (!known) console.error(`[lỗi] ${req.method} ${String(req.url).split('?')[0]}: ${e?.stack || e}`);
      if (res.headersSent) return res.end();
      res.writeHead(known ? e.status : 500, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: known ? e.message : 'Lỗi máy chủ. Vui lòng thử lại.', code: known ? e.code : undefined }));
    }
  }

  return { handle };
}
