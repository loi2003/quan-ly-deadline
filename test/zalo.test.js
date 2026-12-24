// Test kênh Zalo với MÁY CHỦ ZALO GIẢ chạy tại chỗ — không gọi Zalo thật, không gửi tin thật.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, at, fakeZalo } from './helpers.js';
import { handleUpdate, startPoller, pollerStatus } from '../src/zaloLink.js';
import { zaloCall, zaloChannel, zaloMonthCount } from '../src/channels/zalo.js';
import { setClock } from '../src/time.js';

let app, s, z;
const replies = [];
const reply = async (chatId, text) => replies.push({ chatId, text });
const says = (chatId, text, chat_type = 'PRIVATE') => ({ event_name: 'message.text.received', message: { message_id: 'x', from: { id: chatId, is_bot: false }, chat: { id: chatId, chat_type }, text } });

before(async () => {
  at('2027-01-01T09:00:00');
  app = await startApp();
  s = await app.seed();
  z = await fakeZalo();
  process.env.ZALO_API_BASE = z.url;
  await s.admin.post('/api/admin/settings', { zalo_enabled: true, zalo_token: z.token });
});
after(async () => {
  process.env.ZALO_API_BASE = 'http://127.0.0.1:9';
  await z.stop();
  await app.stop();
});

test('liên kết Zalo bằng mã dùng một lần', async () => {
  const { code, expires_at } = (await s.nvKT1.post('/api/zalo/link-code')).body;
  assert.match(code, /^LK\d{6}$/);
  assert.equal(expires_at, '2027-01-01T09:15:00');
  assert.equal(await handleUpdate(app.db, says('chat-an', 'LK000000' === code ? 'LK000001' : 'LK000000'), reply), 'bad_code');
  assert.equal(await handleUpdate(app.db, says('nhom-1', code, 'GROUP'), reply), 'ignored', 'mã gửi trong nhóm bị bỏ qua');
  assert.equal(await handleUpdate(app.db, says('chat-an', ` ${code.toLowerCase()} `), reply), 'linked');
  assert.match(replies.at(-1).text, /Đã liên kết Zalo này với tài khoản Nguyễn Văn An/);
  assert.equal((await s.nvKT1.get('/api/me')).body.user.zalo_linked, true);
  // Mã đã dùng thì không dùng lại được, kể cả từ Zalo khác
  assert.equal(await handleUpdate(app.db, says('chat-ke-gian', code), reply), 'bad_code');
  assert.equal((await s.admin.get('/api/admin/settings')).body.zalo.linked, 1);
});

test('mã hết hạn sau 15 phút; lấy mã mới thì mã cũ bị hủy', async () => {
  const old = (await s.nvKT2.post('/api/zalo/link-code')).body.code;
  const fresh = (await s.nvKT2.post('/api/zalo/link-code')).body.code;
  assert.equal(await handleUpdate(app.db, says('chat-cuc', old), reply), fresh === old ? 'linked' : 'bad_code');
  at('2027-01-01T09:16:00');
  assert.equal(await handleUpdate(app.db, says('chat-cuc', fresh), reply), 'bad_code');
  assert.equal((await s.nvKT2.get('/api/me')).body.user.zalo_linked, false);
  at('2027-01-01T09:00:00');
});

test('dò mã bị chặn sau 5 lần sai; tin linh tinh chỉ được trả lời hướng dẫn một lần', async () => {
  const before = replies.length;
  for (let i = 0; i < 8; i++) await handleUpdate(app.db, says('chat-do-ma', 'LK99999' + i), reply);
  assert.equal(replies.length - before, 5);
  assert.equal(await handleUpdate(app.db, says('chat-la', 'xin chào'), reply), 'hint');
  assert.equal(await handleUpdate(app.db, says('chat-la', 'alo'), reply), 'ignored');
});

test('một Zalo chỉ gắn với một tài khoản; hủy liên kết được', async () => {
  const code = (await s.tpKT.post('/api/zalo/link-code')).body.code;
  assert.equal(await handleUpdate(app.db, says('chat-an', code), reply), 'linked'); // cùng Zalo với An
  assert.equal((await s.nvKT1.get('/api/me')).body.user.zalo_linked, false);
  assert.equal((await s.tpKT.get('/api/me')).body.user.zalo_linked, true);
  await s.tpKT.post('/api/zalo/unlink');
  assert.equal((await s.tpKT.get('/api/me')).body.user.zalo_linked, false);
});

test('gửi tin đúng định dạng tài liệu Zalo, đếm hạn mức tháng, lỗi không lộ token', async () => {
  const user = { zalo_chat_id: 'chat-an' };
  const count = zaloMonthCount(app.db);
  await zaloChannel.send(app.db, user, { subject: '[Nhắc hạn] 1 task trễ hạn', body: 'Chào An' });
  const req = z.requests.at(-1);
  assert.deepEqual({ method: req.method, fn: req.fn, type: req.type }, { method: 'POST', fn: 'sendMessage', type: 'application/json' });
  assert.deepEqual(req.body, { chat_id: 'chat-an', text: '[Nhắc hạn] 1 task trễ hạn\n\nChào An' });
  assert.equal(zaloMonthCount(app.db), count + 1);
  await zaloChannel.send(app.db, user, { subject: 'x', body: 'y'.repeat(5000) });
  assert.equal(z.messages.at(-1).text.length, 2000, 'không vượt 2000 ký tự');

  z.failWith = 429;
  await assert.rejects(zaloChannel.send(app.db, user, { subject: 'a', body: 'b' }), /hết hạn mức tin nhắn Zalo của tháng \(mã 429\)/);
  z.failWith = 422;
  await assert.rejects(zaloChannel.send(app.db, user, { subject: 'a', body: 'b' }), /họ cần nhắn cho bot trước/);
  z.failWith = null;
  assert.equal(zaloMonthCount(app.db), count + 2, 'tin lỗi không bị đếm');
  const wrongToken = await zaloCall('sai-token', 'getMe').catch((x) => x);
  process.env.ZALO_API_BASE = 'http://127.0.0.1:9'; // cổng không có ai nghe
  const noNetwork = await zaloCall(z.token, 'getMe').catch((x) => x);
  assert.match(wrongToken.message, /Token Zalo Bot không đúng \(mã 401\)/);
  assert.match(noNetwork.message, /Không kết nối được máy chủ Zalo/);
  for (const e of [wrongToken, noNetwork]) assert.ok(!e.message.includes(z.token) && !e.message.includes('sai-token') && !e.message.includes('http'));
  process.env.ZALO_API_BASE = z.url;
});

test('nút gửi thử Zalo: kiểm tra token, lưu tên bot, gửi tin cho admin đã liên kết', async () => {
  let r = await s.admin.post('/api/admin/test/zalo', {});
  assert.match(r.body.message, /Token đúng, đã kết nối bot "bot.NhacHan"/);
  assert.equal((await s.nvKT1.get('/api/zalo/link')).body.bot_name, 'bot.NhacHan');
  const code = (await s.admin.post('/api/zalo/link-code')).body.code;
  await handleUpdate(app.db, says('chat-admin', code), reply);
  r = await s.admin.post('/api/admin/test/zalo', {});
  assert.equal(r.status, 200);
  assert.equal(z.messages.at(-1).chat_id, 'chat-admin');
  assert.match(z.messages.at(-1).text, /Đây là tin thử/);
  z.failWith = 401;
  r = await s.admin.post('/api/admin/test/zalo', {});
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Token Zalo Bot không đúng/);
  z.failWith = null;
  const log = (await s.admin.get('/api/admin/notifications')).body.items.filter((n) => n.kind === 'test');
  assert.deepEqual(log.map((n) => n.status), ['failed', 'sent']);
});

test('vòng nhận tin (long polling) nhận mã từ Zalo và trả lời, không cần mở cổng', async () => {
  setClock(); // vòng nhận tin chạy theo đồng hồ thật
  const code = (await s.nvKD.post('/api/zalo/link-code')).body.code;
  const stop = startPoller(app.db);
  z.userSays('chat-em', code);
  for (let i = 0; i < 60 && !z.messages.some((m) => m.chat_id === 'chat-em'); i++) await new Promise((r) => setTimeout(r, 50));
  stop();
  assert.match(z.messages.find((m) => m.chat_id === 'chat-em').text, /Đã liên kết Zalo này với tài khoản Hoàng Thị Em/);
  assert.equal((await s.nvKD.get('/api/me')).body.user.zalo_linked, true);
  assert.equal(pollerStatus.state, 'running');
  const polls = z.requests.filter((r) => r.fn === 'getUpdates');
  assert.deepEqual(polls[0].body, { timeout: '30' });
  assert.equal(z.requests.find((r) => r.fn === 'deleteWebhook') !== undefined, true);
  await new Promise((r) => setTimeout(r, 700)); // để vòng lặp kết thúc lượt chờ cuối
});

test('gửi thử Zalo cho người khác: admin chọn người đã liên kết; người chưa liên kết thì báo rõ', async () => {
  const code = (await s.nvKT1.post('/api/zalo/link-code')).body.code;
  await handleUpdate(app.db, says('chat-an', code), reply);
  let r = await s.admin.post('/api/admin/test/zalo', { user_id: s.nvKT1.id });
  assert.equal(r.status, 200);
  assert.match(r.body.message, /tới Zalo của Nguyễn Văn An/);
  assert.equal(z.messages.at(-1).chat_id, 'chat-an');
  assert.match(z.messages.at(-1).text, /Đây là tin thử/);
  assert.ok((await s.admin.get('/api/admin/settings')).body.zalo.linked_users.some((u) => u.id === s.nvKT1.id));
  const before = z.messages.length;
  r = await s.admin.post('/api/admin/test/zalo', { user_id: s.nvKT2.id });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Lê Thị Cúc chưa liên kết Zalo/);
  assert.equal((await s.admin.post('/api/admin/test/zalo', { user_id: 9999 })).status, 400);
  assert.equal(z.messages.length, before);
  assert.equal((await s.tpKT.post('/api/admin/test/zalo', { user_id: s.nvKT1.id })).status, 403); // chỉ admin
});

test('giới hạn 50 người của gói Zalo miễn phí: người thứ 51 không lấy được mã; admin thấy cảnh báo tin gửi lỗi', async () => {
  for (let i = 0; i < 50; i++) app.db.prepare("INSERT INTO users(username, full_name, role, password_hash, zalo_chat_id, created_at) VALUES(?, ?, 'staff', 'x', ?, '2027-01-01T00:00:00')").run('u' + i, 'Người ' + i, 'chat-' + i);
  const r = await s.nvKT1.post('/api/zalo/link-code');
  assert.equal(r.status, 400);
  assert.match(r.body.error, /đã đủ 50 người/);
  assert.deepEqual((await s.admin.get('/api/admin/alerts')).body.alerts, []);
  app.db.prepare("INSERT INTO notifications(date, user_id, channel, kind, status, subject, body, created_at) VALUES(date('now', '+7 hours'), 1, 'email', 'reminder', 'failed', 'x', '', 'x')").run();
  assert.match((await s.admin.get('/api/admin/alerts')).body.alerts[0], /Hôm nay có 1 tin gửi lỗi/);
  assert.equal((await s.tpKT.get('/api/admin/alerts')).status, 403);
});
