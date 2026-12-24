// Test thông báo ngay khi có thay đổi (giao việc, đổi hạn, ghi chú) và mỗi phòng một bot Zalo. Chỉ dùng kênh giả / Zalo giả.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, at, fakeZalo } from './helpers.js';
import { tick } from '../src/reminders.js';
import { setSetting } from '../src/db.js';
import { handleUpdate } from '../src/zaloLink.js';
import { zaloChannel, zaloMonthCount, botFor } from '../src/channels/zalo.js';

let app, s, fake;
beforeEach(async () => {
  at('2027-01-04T10:00:00'); // sau giờ gửi 08:00; chưa có task nào nên hôm nay không có tin nhắc hạn
  app = await startApp();
  s = await app.seed();
  fake = app.fake;
  await tick(app.db, app.channels); // ghi nhận lượt nhắc hạn hôm nay (rỗng)
});
afterEach(() => app.stop());

const run = () => tick(app.db, app.channels);
const sentTo = (name) => fake.sent.filter((m) => m.to === name);

test('giao việc: người phụ trách được báo trong nhịp kế tiếp; tự giao cho mình thì không báo; nhiều việc gộp một tin', async () => {
  const id = (await s.tpKT.post('/api/tasks', { title: 'Đối chiếu công nợ', due_at: '2027-01-20T17:00', assignee_id: s.nvKT1.id })).body.id;
  assert.equal(fake.sent.length, 0, 'chưa gửi ngay trong lúc lưu, để còn gộp');
  await run();
  assert.equal(sentTo('Nguyễn Văn An').length, 1);
  assert.match(sentTo('Nguyễn Văn An')[0].subject, /^\[Thông báo\] 1 thay đổi/);
  assert.match(sentTo('Nguyễn Văn An')[0].body, /Việc mới giao cho bạn: "Đối chiếu công nợ" — hạn 20\/01\/2027 17:00 \(Trần Thị Bình giao\)/);
  await run();
  assert.equal(fake.sent.length, 1, 'không gửi lại');

  // Giao liền 3 việc + đổi hạn 1 việc trong cùng một nhịp => MỘT tin gộp 4 dòng
  for (const t of ['Việc A', 'Việc B', 'Việc C']) await s.tpKT.post('/api/tasks', { title: t, due_at: '2027-01-25T17:00', assignee_id: s.nvKT1.id });
  await s.tpKT.patch(`/api/tasks/${id}`, { due_at: '2027-01-18T12:00' });
  await run();
  assert.equal(sentTo('Nguyễn Văn An').length, 2);
  const m = sentTo('Nguyễn Văn An')[1];
  assert.match(m.subject, /4 thay đổi/);
  assert.match(m.body, /Việc A[\s\S]*Việc B[\s\S]*Việc C[\s\S]*Đổi hạn: "Đối chiếu công nợ" — hạn mới 18\/01\/2027 12:00 \(trước là 20\/01\/2027 17:00\)/);

  // Trưởng phòng tự giao cho mình, tạo task chưa giao, tạo task đã xong: không ai bị báo
  const before = fake.sent.length;
  await s.tpKT.post('/api/tasks', { title: 'Tự làm', due_at: '2027-01-25T17:00', assignee_id: s.tpKT.id });
  await s.tpKT.post('/api/tasks', { title: 'Chưa giao', due_at: '2027-01-25T17:00' });
  await s.tpKT.post('/api/tasks', { title: 'Đã xong', due_at: '2027-01-02T17:00', assignee_id: s.nvKT1.id, status: 'done', completed_at: '2027-01-02T10:00' });
  await run();
  assert.equal(fake.sent.length, before);
});

test('chuyển việc: người mới được báo "việc mới", người cũ được báo đã chuyển; nhân viên đổi trạng thái không sinh thông báo', async () => {
  const id = (await s.tpKT.post('/api/tasks', { title: 'Kiểm kê quỹ', due_at: '2027-01-20T17:00', assignee_id: s.nvKT1.id })).body.id;
  await run();
  await s.tpKT.patch(`/api/tasks/${id}`, { assignee_id: s.nvKT2.id });
  await run();
  assert.match(sentTo('Lê Thị Cúc')[0].body, /Việc mới giao cho bạn: "Kiểm kê quỹ"/);
  assert.match(sentTo('Nguyễn Văn An')[1].body, /"Kiểm kê quỹ" đã được chuyển cho người khác/);
  const before = fake.sent.length;
  await s.nvKT2.patch(`/api/tasks/${id}`, { status: 'doing' });
  await run();
  assert.equal(fake.sent.length, before);
});

test('ghi chú: nhân viên ghi thì trưởng phòng được báo, trưởng phòng ghi thì người phụ trách được báo; admin tắt được từng loại', async () => {
  const id = (await s.tpKT.post('/api/tasks', { title: 'Quyết toán', due_at: '2027-01-20T17:00', assignee_id: s.nvKT1.id })).body.id;
  await run();
  fake.sent.length = 0;
  await s.nvKT1.post(`/api/tasks/${id}/comments`, { body: 'Đang chờ khách gửi chứng từ' });
  await run();
  assert.deepEqual(fake.sent.map((m) => m.to), ['Trần Thị Bình']);
  assert.match(fake.sent[0].body, /Ghi chú mới ở "Quyết toán" — Nguyễn Văn An: Đang chờ khách gửi chứng từ/);
  await s.tpKT.post(`/api/tasks/${id}/comments`, { body: 'Nhắc khách trước thứ Sáu' });
  await run();
  assert.deepEqual(fake.sent.map((m) => m.to), ['Trần Thị Bình', 'Nguyễn Văn An']);
  // Tắt cả hai loại trong cài đặt
  assert.equal((await s.admin.post('/api/admin/settings', { notify_assign: false, notify_comment: false })).status, 200);
  await s.tpKT.post(`/api/tasks/${id}/comments`, { body: 'Thêm một ghi chú' });
  await s.tpKT.patch(`/api/tasks/${id}`, { due_at: '2027-01-22T17:00' });
  await s.tpKT.post('/api/tasks', { title: 'Việc khác', due_at: '2027-01-25T17:00', assignee_id: s.nvKT1.id });
  await run();
  assert.equal(fake.sent.length, 2);
  // Nhật ký ghi loại "instant"
  const log = (await s.admin.get('/api/admin/notifications')).body.items.filter((n) => n.kind === 'instant');
  assert.ok(log.length >= 3 && log.every((n) => n.status === 'sent'));
});

test('thông báo tức thời gửi lỗi thì thử lại, không gộp nhầm vào tin đang thử lại, và không ảnh hưởng tin nhắc hạn hằng ngày', async () => {
  fake.failTimes(1);
  await s.tpKT.post('/api/tasks', { title: 'Việc 1', due_at: '2027-01-20T17:00', assignee_id: s.nvKT1.id });
  await run();
  assert.equal(fake.sent.length, 0);
  await s.tpKT.post('/api/tasks', { title: 'Việc 2', due_at: '2027-01-20T17:00', assignee_id: s.nvKT1.id });
  at('2027-01-04T10:06:00');
  await run();
  assert.deepEqual(fake.sent.map((m) => m.subject.slice(0, 24)).sort(), ['[Thông báo] 1 thay đổi v', '[Thông báo] 1 thay đổi v']);
  // Hôm sau, đến mốc nhắc vẫn nhận tin nhắc hạn bình thường (việc hạn 20/1 chưa tới mốc; thêm việc còn 1 ngày)
  await s.tpKT.post('/api/tasks', { title: 'Việc gấp', due_at: '2027-01-06T17:00', assignee_id: s.nvKT1.id });
  await run();
  at('2027-01-05T08:00:00');
  await run();
  assert.equal(fake.sent.filter((m) => m.subject.startsWith('[Nhắc hạn')).length, 1);
});

test('mỗi phòng một bot Zalo: liên kết đúng bot, gửi bằng đúng token, đếm hạn mức riêng, phòng chưa có bot dùng bot chung', async () => {
  const chung = await fakeZalo({ token: '111:bot-chung' });
  const botKT = await fakeZalo({ token: '222:bot-ke-toan' });
  const reply = () => {};
  const says = (chat, text) => ({ event_name: 'message.text.received', message: { message_id: 'x' + Math.random(), chat: { id: chat, chat_type: 'PRIVATE' }, from: { id: chat, is_bot: false }, text } });
  try {
    process.env.ZALO_API_BASE = chung.url;
    assert.equal((await s.admin.post('/api/admin/settings', { zalo_enabled: true, zalo_token: chung.token })).status, 200);
    // An (Kế toán) liên kết với bot chung trước khi phòng có bot riêng
    let code = (await s.nvKT1.post('/api/zalo/link-code')).body.code;
    assert.equal(await handleUpdate(app.db, says('an-o-bot-chung', code), reply, 'g'), 'linked');
    assert.equal((await s.nvKT1.get('/api/me')).body.user.zalo_linked, true);

    // Admin cài bot riêng cho phòng Kế toán (getMe đi tới đúng máy chủ của bot đó)
    process.env.ZALO_API_BASE = botKT.url;
    let r = await s.admin.post(`/api/admin/departments/${s.kt}/zalo-bot`, { token: botKT.token, bot_link: 'https://zalo.me/bot-ke-toan' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.message, /cần vào mục Tài khoản để liên kết/);
    assert.ok(!JSON.stringify(r.body).includes(botKT.token));
    assert.equal((await s.admin.post(`/api/admin/departments/${s.kd}/zalo-bot`, { token: botKT.token })).status, 400, 'một token không dùng cho hai phòng');
    assert.equal((await s.tpKT.post(`/api/admin/departments/${s.kt}/zalo-bot`, { token: 'x' })).status, 403);
    assert.equal(botFor(app.db, { department_id: s.kt }).key, 'd' + s.kt);
    assert.equal(botFor(app.db, { department_id: s.kd }).key, 'g', 'phòng chưa có bot riêng dùng bot chung');
    assert.equal(botFor(app.db, { department_id: null }).key, 'g', 'admin dùng bot chung');

    // An phải liên kết lại với bot của phòng; gửi mã nhầm sang bot chung thì được chỉ đúng bot và mã vẫn dùng được
    assert.equal((await s.nvKT1.get('/api/me')).body.user.zalo_linked, false);
    const link = (await s.nvKT1.get('/api/zalo/link')).body;
    assert.deepEqual([link.available, link.bot_name, link.bot_link, link.linked], [true, 'bot.NhacHan', 'https://zalo.me/bot-ke-toan', false]);
    code = (await s.nvKT1.post('/api/zalo/link-code')).body.code;
    const replies = [];
    assert.equal(await handleUpdate(app.db, says('an-o-bot-chung', code), (c, t) => replies.push(t), 'g'), 'wrong_bot');
    assert.match(replies[0], /Mã này phải gửi cho bot "bot.NhacHan"/);
    assert.equal(await handleUpdate(app.db, says('an-o-bot-kt', code), reply, 'd' + s.kt), 'linked');
    assert.equal((await s.nvKT1.get('/api/me')).body.user.zalo_linked, true);

    // Gửi tin: An đi qua bot Kế toán (token 222), Em (Kinh doanh) đi qua bot chung (token 111)
    const an = app.db.prepare('SELECT * FROM users WHERE id = ?').get(s.nvKT1.id);
    await zaloChannel.send(app.db, an, { subject: 'Tiêu đề', body: 'Nội dung' });
    assert.deepEqual(botKT.messages.at(-1), { chat_id: 'an-o-bot-kt', text: 'Tiêu đề\n\nNội dung' });
    assert.equal(chung.messages.length, 0);
    assert.deepEqual([zaloMonthCount(app.db, 'd' + s.kt), zaloMonthCount(app.db, 'g')], [1, 0]);
    process.env.ZALO_API_BASE = chung.url;
    code = (await s.nvKD.post('/api/zalo/link-code')).body.code;
    assert.equal(await handleUpdate(app.db, says('em-o-bot-chung', code), reply, 'g'), 'linked');
    await zaloChannel.send(app.db, app.db.prepare('SELECT * FROM users WHERE id = ?').get(s.nvKD.id), { subject: 'A', body: 'B' });
    assert.equal(chung.messages.at(-1).chat_id, 'em-o-bot-chung');
    assert.deepEqual([zaloMonthCount(app.db, 'd' + s.kt), zaloMonthCount(app.db, 'g')], [1, 1]);

    // Trang cài đặt: tình trạng từng bot, không lộ token
    const cfg = (await s.admin.get('/api/admin/settings')).body;
    assert.deepEqual(cfg.zalo.bots.map((b) => [b.key, b.linked, b.month_count]), [['g', 1, 1], ['d' + s.kt, 1, 1]]);
    assert.deepEqual(cfg.zalo.linked_users.map((u) => u.full_name).sort(), ['Hoàng Thị Em', 'Nguyễn Văn An']);
    assert.ok(!JSON.stringify(cfg).includes(botKT.token) && !JSON.stringify(cfg).includes(chung.token));
    assert.ok(!JSON.stringify((await s.admin.get('/api/departments')).body).includes('222:'));

    // Gỡ bot riêng: phòng quay về bot chung, An phải liên kết lại
    r = await s.admin.post(`/api/admin/departments/${s.kt}/zalo-bot`, { remove: true });
    assert.equal(r.status, 200);
    assert.equal(botFor(app.db, { department_id: s.kt }).key, 'g');
    assert.equal((await s.nvKT1.get('/api/me')).body.user.zalo_linked, false);
  } finally {
    process.env.ZALO_API_BASE = 'http://127.0.0.1:9';
    await chung.stop();
    await botKT.stop();
  }
});

test('trưởng phòng tự kích hoạt bot của phòng; trưởng phòng nghỉ thì bot tự tắt và admin được cảnh báo cần bổ sung trưởng phòng', async () => {
  const z = await fakeZalo({ token: '111:bot-tong', tokens: ['111:bot-tong', '333:bot-cua-binh'] });
  try {
    process.env.ZALO_API_BASE = z.url;
    await s.admin.post('/api/admin/settings', { zalo_enabled: true, zalo_token: '111:bot-tong' });
    // Chỉ trưởng phòng kích hoạt được bot của phòng MÌNH
    assert.equal((await s.nvKT1.post('/api/department/zalo-bot', { token: '333:bot-cua-binh' })).status, 403);
    assert.equal((await s.admin.post('/api/department/zalo-bot', { token: '333:bot-cua-binh' })).status, 403);
    assert.equal((await s.tpKT.post('/api/department/zalo-bot', { token: 'sai token' })).status, 400);
    let r = await s.tpKT.post('/api/department/zalo-bot', { token: '333:bot-cua-binh', bot_link: 'https://zalo.me/bot-kt' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.token_set, r.body.bot_name, r.body.owner_name, r.body.name], [true, 'bot.NhacHan', 'Trần Thị Bình', 'Kế toán']);
    assert.ok(!JSON.stringify(r.body).includes('333:'));
    assert.equal(botFor(app.db, { department_id: s.kt }).key, 'd' + s.kt);
    assert.equal((await s.tpKD.get('/api/department/zalo-bot')).body.token_set, false, 'trưởng phòng khác không thấy bot phòng này');
    assert.deepEqual((await s.admin.get('/api/admin/alerts')).body.alerts, []);

    // Admin ngừng tài khoản trưởng phòng Bình: bot phòng tự tắt, admin được báo qua kênh và trên dải cảnh báo
    fake.sent.length = 0;
    r = await s.admin.patch(`/api/users/${s.tpKT.id}`, { active: false });
    assert.equal(r.status, 200);
    assert.equal(r.body.warnings.length, 2);
    assert.equal(botFor(app.db, { department_id: s.kt }).key, 'g', 'phòng quay về bot tổng');
    assert.equal(app.db.prepare('SELECT zalo_token FROM departments WHERE id = ?').get(s.kt).zalo_token, '');
    assert.deepEqual((await s.admin.get('/api/admin/alerts')).body.alerts, ['Phòng Kế toán chưa có trưởng phòng — cần bổ sung']);
    await run();
    assert.deepEqual(fake.sent.map((m) => m.to), ['Quản trị']);
    assert.match(fake.sent[0].body, /Bot Zalo riêng của phòng Kế toán đã tự tắt vì trưởng phòng Trần Thị Bình không còn phụ trách/);
    assert.match(fake.sent[0].body, /Phòng Kế toán không còn trưởng phòng\. Cần bổ sung trưởng phòng/);

    // Bổ nhiệm trưởng phòng mới: hết cảnh báo; người mới tự kích hoạt bot mới
    assert.equal((await s.admin.patch(`/api/users/${s.nvKT2.id}`, { role: 'manager' })).body.warnings.length, 0);
    assert.deepEqual((await s.admin.get('/api/admin/alerts')).body.alerts, []);
    assert.equal((await s.nvKT2.post('/api/department/zalo-bot', { token: '333:bot-cua-binh' })).body.owner_name, 'Lê Thị Cúc');
    // Phòng có 2 trưởng phòng, người KHÔNG kích hoạt bot nghỉ thì bot vẫn chạy
    await s.admin.patch(`/api/users/${s.nvKT1.id}`, { role: 'manager' });
    assert.equal((await s.admin.patch(`/api/users/${s.nvKT1.id}`, { active: false })).body.warnings.length, 0);
    assert.equal(botFor(app.db, { department_id: s.kt }).key, 'd' + s.kt);
  } finally {
    process.env.ZALO_API_BASE = 'http://127.0.0.1:9';
    await z.stop();
  }
});

test('admin gửi thông báo chung tới các phòng: đúng người, mỗi người một tin mỗi kênh, người không có kênh hiện cho admin', async () => {
  app.db.prepare('UPDATE users SET email = NULL WHERE id = ?').run(s.nvKT2.id); // Cúc không có kênh nào
  let r = await s.admin.post('/api/admin/broadcast', { message: 'Thứ Sáu 15:00 họp toàn công ty tại phòng lớn.', department_ids: [] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.people, r.body.messages, r.body.unreachable], [5, 4, ['Lê Thị Cúc']]);
  await run();
  assert.deepEqual(fake.sent.map((m) => m.to).sort(), ['Hoàng Thị Em', 'Nguyễn Văn An', 'Phạm Văn Dũng', 'Trần Thị Bình']);
  assert.equal(fake.sent[0].subject, '[Thông báo từ Quản trị]');
  assert.match(fake.sent[0].body, /Thứ Sáu 15:00 họp toàn công ty tại phòng lớn\./);
  await run();
  assert.equal(fake.sent.length, 4, 'không gửi lại');
  // Chỉ một phòng
  fake.sent.length = 0;
  r = await s.admin.post('/api/admin/broadcast', { message: 'Kinh doanh nộp báo cáo doanh số trước 17:00.', department_ids: [s.kd] });
  await run();
  assert.deepEqual(fake.sent.map((m) => m.to).sort(), ['Hoàng Thị Em', 'Phạm Văn Dũng']);
  // Kiểm tra quyền và dữ liệu
  assert.equal((await s.tpKT.post('/api/admin/broadcast', { message: 'x' })).status, 403);
  assert.equal((await s.admin.post('/api/admin/broadcast', { message: '   ' })).status, 400);
  assert.equal((await s.admin.post('/api/admin/broadcast', { message: 'x'.repeat(1001) })).status, 400);
  assert.equal((await s.admin.post('/api/admin/broadcast', { message: 'x', department_ids: [9999] })).status, 400);
  const log = (await s.admin.get('/api/admin/notifications')).body.items.filter((n) => n.kind === 'broadcast');
  assert.equal(log.filter((n) => n.status === 'sent').length, 6);
  assert.equal(log.filter((n) => n.channel === 'none' && n.status === 'failed').length, 1);
});
