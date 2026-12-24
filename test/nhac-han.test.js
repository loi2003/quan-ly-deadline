// Test nhắc hạn. Chỉ dùng KÊNH GIẢ (test/helpers.js) và đồng hồ giả — không gửi tin thật nào.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, at, fakeChannel } from './helpers.js';
import { tick, recoverInterrupted, planDay, renderDigest, collectDigests } from '../src/reminders.js';
import { setSetting } from '../src/db.js';

let app, s, fake;
beforeEach(async () => {
  at('2027-01-01T07:00:00');
  app = await startApp();
  s = await app.seed();
  fake = app.fake;
  setSetting(app.db, 'notify_assign', '0'); // file này chỉ thử tin nhắc hạn; thông báo tức thời có test riêng (thong-bao-ngay.test.js)
});
afterEach(() => app.stop());

const run = () => tick(app.db, app.channels);
const newTask = async (title, due, assignee) => (await s.tpKT.post('/api/tasks', { title, due_at: due, assignee_id: assignee ?? null })).body.id;
/** Chạy lần lượt từng ngày lúc 08:00 và trả về { ngày: [tên người nhận...] }. */
async function runDays(from, to) {
  const out = {};
  for (let d = from; d <= to; d++) {
    const date = `2027-01-${String(d).padStart(2, '0')}`;
    at(`${date}T08:00:00`);
    const before = fake.sent.length;
    await run();
    await run(); // nhịp thứ hai trong cùng ngày không được gửi thêm
    out[d] = fake.sent.slice(before).map((m) => m.to).sort();
  }
  return out;
}

test('một task đi qua các mốc 7, 5, 3, 1 ngày rồi trễ hạn: đúng người, đúng một lần mỗi ngày', async () => {
  const id = await newTask('Quyết toán năm', '2027-01-10T17:00', s.nvKT1.id);
  const got = await runDays(1, 13);
  const AN = ['Nguyễn Văn An'];
  assert.deepEqual(got, {
    1: [], 2: [],
    3: AN, // còn 7 ngày
    4: [],
    5: AN, // còn 5 ngày
    6: [],
    7: AN, // còn 3 ngày
    8: [],
    9: AN, // còn 1 ngày
    10: [], // đúng ngày hạn, 08:00 chưa quá 17:00 và 0 không nằm trong các mốc
    11: ['Nguyễn Văn An', 'Trần Thị Bình'], // trễ: người phụ trách + trưởng phòng
    12: ['Nguyễn Văn An', 'Trần Thị Bình'],
    13: ['Nguyễn Văn An', 'Trần Thị Bình'],
  });
  const texts = fake.sent.map((m) => m.body);
  assert.match(texts[0], /Quyết toán năm — hạn 10\/01\/2027 17:00, còn 7 ngày/);
  assert.match(texts[3], /còn 1 ngày/);
  assert.match(fake.sent[4].subject, /1 task trễ hạn/);
  assert.match(fake.sent.find((m) => m.to === 'Trần Thị Bình').body, /TASK TRỄ HẠN TRONG PHÒNG \(1\)\n• Quyết toán năm — Nguyễn Văn An, Kế toán — hạn 10\/01\/2027 17:00, trễ 1 ngày/);
  // Trưởng phòng khác và nhân viên khác không nhận gì
  assert.ok(fake.sent.every((m) => ['Nguyễn Văn An', 'Trần Thị Bình'].includes(m.to)));

  // Hoàn thành thì ngừng báo trễ
  await s.nvKT1.patch(`/api/tasks/${id}`, { status: 'done' });
  assert.deepEqual(await runDays(14, 15), { 14: [], 15: [] });
});

test('task chưa có người phụ trách thì nhắc trưởng phòng; phòng không có trưởng phòng thì nhắc admin', async () => {
  await newTask('Chưa giao ai', '2027-01-08T17:00', null);
  const got = await runDays(1, 9);
  const TP = ['Trần Thị Bình'];
  assert.deepEqual(got, { 1: TP, 2: [], 3: TP, 4: [], 5: TP, 6: [], 7: TP, 8: [], 9: TP });
  assert.match(fake.sent[0].body, /TASK CHƯA CÓ NGƯỜI PHỤ TRÁCH \(1\)\n• Chưa giao ai — Kế toán — hạn 08\/01\/2027 17:00, còn 7 ngày/);
  assert.match(fake.sent.at(-1).body, /trễ 1 ngày/);

  await s.admin.patch(`/api/users/${s.tpKT.id}`, { active: false });
  assert.deepEqual((await runDays(10, 10))[10], ['Quản trị']);
});

test('mỗi người chỉ nhận MỘT tin gộp mỗi ngày trên mỗi kênh', async () => {
  const second = fakeChannel('gia2');
  app.channels.push(second);
  await newTask('Việc trễ 1', '2026-12-30T17:00', s.nvKT1.id);
  await newTask('Việc trễ 2', '2026-12-31T09:00', s.nvKT1.id);
  await newTask('Việc còn 3 ngày', '2027-01-04T17:00', s.nvKT1.id);
  await newTask('Việc còn 1 ngày', '2027-01-02T17:00', s.nvKT1.id);
  await newTask('Việc chưa giao', '2027-01-06T17:00', null);
  at('2027-01-01T08:00:00');
  await run();
  for (const ch of [fake, second]) {
    assert.deepEqual(ch.sent.map((m) => m.to).sort(), ['Nguyễn Văn An', 'Trần Thị Bình'], ch.id);
  }
  const an = fake.sent.find((m) => m.to === 'Nguyễn Văn An');
  assert.equal(an.subject, '[Nhắc hạn 01/01/2027] 2 task trễ hạn, 2 task sắp đến hạn');
  assert.match(an.body, /TASK CỦA BẠN ĐÃ TRỄ HẠN \(2\)[\s\S]*Việc trễ 1[\s\S]*trễ 2 ngày[\s\S]*Việc trễ 2[\s\S]*TASK CỦA BẠN SẮP ĐẾN HẠN \(2\)/);
  const tp = fake.sent.find((m) => m.to === 'Trần Thị Bình');
  assert.match(tp.body, /TASK TRỄ HẠN TRONG PHÒNG \(2\)[\s\S]*TASK CHƯA CÓ NGƯỜI PHỤ TRÁCH \(1\)/);
});

test('không gửi trùng: chạy nhiều nhịp, khởi động lại máy, bấm "Gửi ngay" nhiều lần', async () => {
  await newTask('Việc trễ', '2026-12-30T17:00', s.nvKT1.id);
  at('2027-01-01T08:00:00');
  await run();
  assert.equal(fake.sent.length, 2);
  for (const t of ['08:00:30', '08:01:00', '12:00:00', '23:59:00']) {
    at(`2027-01-01T${t}`);
    await run();
  }
  // "Khởi động lại": mọi trạng thái trong bộ nhớ mất, chỉ còn cơ sở dữ liệu
  recoverInterrupted(app.db);
  await run();
  await s.admin.post('/api/admin/reminders/run');
  await s.admin.post('/api/admin/reminders/run');
  assert.equal(fake.sent.length, 2, 'vẫn chỉ 2 tin trong ngày');
  // Cơ sở dữ liệu tự chặn dòng trùng
  assert.equal(planDay(app.db, app.channels), 0);
  assert.throws(() => app.db.prepare("INSERT INTO notifications(dedupe_key, date, user_id, channel, kind, status, subject, body, created_at) SELECT dedupe_key, date, user_id, channel, kind, 'pending', subject, body, created_at FROM notifications LIMIT 1").run(), /UNIQUE/);
  // Sang ngày mới thì gửi tiếp, cũng chỉ một lần
  at('2027-01-02T08:00:00');
  await run();
  await run();
  assert.equal(fake.sent.length, 4);
});

test('chưa đến giờ thì chưa gửi; máy tắt đúng giờ gửi thì gửi bù khi bật lại trong ngày', async () => {
  await newTask('Việc trễ', '2026-12-30T17:00', s.nvKT1.id);
  at('2027-01-01T07:59:59');
  await run();
  assert.equal(fake.sent.length, 0, 'trước 08:00 chưa gửi');
  // Máy tắt từ 07:59 đến 14:30: không có nhịp nào lúc 08:00
  at('2027-01-01T14:30:00');
  recoverInterrupted(app.db);
  await run();
  assert.equal(fake.sent.length, 2, 'bật lại lúc 14:30 thì gửi bù');
  assert.equal(fake.sent[0].at, '2027-01-01T14:30:00');
  // Máy tắt cả ngày 02/01, bật lại 03/01 lúc 06:00: không gửi bù cho ngày đã qua, đợi 08:00
  at('2027-01-03T06:00:00');
  await run();
  assert.equal(fake.sent.length, 2);
  at('2027-01-03T08:00:00');
  await run();
  assert.equal(fake.sent.length, 4);
  assert.match(fake.sent.at(-1).body, /trễ 4 ngày/);
});

test('admin đổi giờ gửi và các mốc nhắc', async () => {
  const r = await s.admin.post('/api/admin/settings', { reminder_days: '10, 2', send_time: '9:30' });
  assert.equal(r.status, 200);
  assert.equal(r.body.reminder_days, '10,2');
  assert.equal(r.body.send_time, '09:30');
  await newTask('Mốc mới', '2027-01-11T17:00', s.nvKT1.id);
  at('2027-01-01T09:00:00');
  await run();
  assert.equal(fake.sent.length, 0, '09:00 chưa đến giờ gửi mới');
  const got = {};
  for (let d = 1; d <= 10; d++) {
    at(`2027-01-${String(d).padStart(2, '0')}T09:30:00`);
    const before = fake.sent.length;
    await run();
    got[d] = fake.sent.length - before;
  }
  assert.deepEqual(got, { 1: 1, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 1, 10: 0 });
  assert.equal((await s.admin.post('/api/admin/settings', { reminder_days: 'bảy' })).status, 400);
  assert.equal((await s.admin.post('/api/admin/settings', { send_time: '25:00' })).status, 400);
});

test('tắt gửi cuối tuần thì thứ Bảy, Chủ nhật không gửi', async () => {
  await s.admin.post('/api/admin/settings', { send_weekends: false });
  await newTask('Việc trễ', '2026-12-30T17:00', s.nvKT1.id);
  const got = await runDays(1, 4); // 01/01/2027 là thứ Sáu
  assert.deepEqual(Object.values(got).map((x) => x.length), [2, 0, 0, 2]);
});

test('gửi lỗi thì thử lại sau 5, 15, 60 phút; hết lượt thì hiện lỗi cho admin, admin gửi lại được', async () => {
  await newTask('Việc trễ', '2026-12-30T17:00', s.nvKT1.id);
  await s.admin.patch(`/api/users/${s.admin.id}`, { email: '' }); // admin không có địa chỉ trên kênh giả
  await s.admin.patch(`/api/users/${s.tpKT.id}`, { active: false }); // chỉ còn An (và admin thay trưởng phòng)
  fake.failTimes(2);
  at('2027-01-01T08:00:00');
  await run();
  assert.equal(fake.sent.length, 0);
  let row = app.db.prepare("SELECT * FROM notifications WHERE channel = 'gia'").get();
  assert.equal(row.status, 'retry');
  assert.equal(row.last_error, 'Lỗi giả lập');
  assert.equal(row.next_retry_at, '2027-01-01T08:05:00');
  at('2027-01-01T08:04:00');
  await run();
  assert.equal(fake.calls, 1, 'chưa đến giờ thử lại');
  at('2027-01-01T08:05:00');
  await run();
  assert.equal(fake.calls, 2);
  assert.equal(app.db.prepare("SELECT next_retry_at FROM notifications WHERE channel = 'gia'").get().next_retry_at, '2027-01-01T08:20:00');
  at('2027-01-01T08:20:00');
  await run();
  assert.equal(fake.sent.length, 1, 'lần thứ 3 thành công, chỉ một tin');
  row = app.db.prepare("SELECT * FROM notifications WHERE channel = 'gia'").get();
  assert.equal(row.status, 'sent');
  assert.equal(row.attempts, 3);

  // Người không có kênh nhận nào cũng hiện thành lỗi cho admin
  const log = (await s.admin.get('/api/admin/notifications?errors=1')).body;
  assert.equal(log.errors_today, 1);
  assert.equal(log.items[0].full_name, 'Quản trị');
  assert.match(log.items[0].last_error, /chưa có email và chưa liên kết Zalo/);

  // Ngày hôm sau: lỗi cả 4 lần -> thất bại hẳn, admin thấy và bấm gửi lại
  fake.failTimes(4);
  for (const t of ['08:00:00', '08:05:00', '08:20:00', '09:20:00', '10:00:00', '12:00:00']) {
    at(`2027-01-02T${t}`);
    await run();
  }
  assert.equal(fake.calls, 3 + 4, 'đúng 4 lần thử rồi dừng');
  const failed = (await s.admin.get('/api/admin/notifications?errors=1')).body.items.find((n) => n.channel === 'gia');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.attempts, 4);
  const retry = await s.admin.post(`/api/admin/notifications/${failed.id}/retry`);
  assert.equal(retry.body.status, 'sent');
  assert.equal(fake.sent.length, 2);
  assert.equal((await s.admin.post(`/api/admin/notifications/${failed.id}/retry`)).status, 400, 'tin đã gửi thì không gửi lại');
});

test('máy tắt giữa lúc đang gửi: không tự gửi lần hai, báo lỗi cho admin', async () => {
  await newTask('Việc trễ', '2026-12-30T17:00', s.nvKT1.id);
  at('2027-01-01T08:00:00');
  planDay(app.db, app.channels);
  app.db.prepare("UPDATE notifications SET status = 'sending', attempts = 1 WHERE user_id = ?").run(s.nvKT1.id); // giả lập tắt máy giữa chừng
  recoverInterrupted(app.db); // bật lại
  await run();
  at('2027-01-01T09:00:00');
  await run();
  assert.deepEqual(fake.sent.map((m) => m.to), ['Trần Thị Bình'], 'tin dang dở không bị gửi lại');
  const row = app.db.prepare('SELECT status, last_error FROM notifications WHERE user_id = ?').get(s.nvKT1.id);
  assert.equal(row.status, 'failed');
  assert.match(row.last_error, /Máy tắt giữa lúc gửi/);
});

test('tin quá dài so với giới hạn của kênh (Zalo 2000 ký tự) được rút gọn, vẫn là một tin', async () => {
  for (let i = 1; i <= 60; i++) await newTask(`Công việc số ${i} có tên khá dài để thử giới hạn ký tự`, '2026-12-30T17:00', s.nvKT1.id);
  const d = collectDigests(app.db).get(s.nvKT1.id);
  const full = renderDigest(app.db, d);
  assert.ok(full.body.length > 2000);
  const short = renderDigest(app.db, d, 2000);
  assert.ok(short.subject.length + 2 + short.body.length <= 2000);
  assert.match(short.body, /… và \d+ task khác, xem đầy đủ trong phần mềm\./);
  assert.match(short.subject, /60 task trễ hạn/);
});

test('chỉ admin xem và sửa được cài đặt, nhật ký; mật khẩu SMTP và token không bao giờ trả ra', async () => {
  for (const c of [s.tpKT, s.nvKT1]) {
    assert.equal((await c.get('/api/admin/settings')).status, 403);
    assert.equal((await c.post('/api/admin/settings', { send_time: '06:00' })).status, 403);
    assert.equal((await c.get('/api/admin/notifications')).status, 403);
    assert.equal((await c.get('/api/admin/reminders/preview')).status, 403);
    assert.equal((await c.post('/api/admin/reminders/run')).status, 403);
    assert.equal((await c.post('/api/admin/test/email', {})).status, 403);
    assert.equal((await c.post('/api/admin/test/zalo', {})).status, 403);
  }
  const saved = await s.admin.post('/api/admin/settings', { smtp_host: 'smtp.cty.vn', smtp_user: 'bot@cty.vn', smtp_pass: 'bi-mat-smtp-123', zalo_token: '12345:bi-mat-zalo' });
  assert.equal(saved.status, 200);
  const text = JSON.stringify(saved.body) + JSON.stringify((await s.admin.get('/api/admin/settings')).body);
  assert.ok(!text.includes('bi-mat-smtp-123') && !text.includes('bi-mat-zalo'));
  assert.equal(saved.body.smtp_pass_set, true);
  assert.equal(saved.body.zalo_token_set, true);
  // Để trống ô mật khẩu khi lưu lại thì giữ nguyên mật khẩu cũ
  await s.admin.post('/api/admin/settings', { smtp_pass: '', smtp_port: 465 });
  assert.equal(app.db.prepare("SELECT value FROM settings WHERE key = 'smtp_pass'").get().value, 'bi-mat-smtp-123');
});

test('xem trước cho admin biết hôm nay ai sẽ nhận gì mà không gửi', async () => {
  await newTask('Việc trễ', '2026-12-30T17:00', s.nvKT1.id);
  setSetting(app.db, 'app_url', 'http://192.168.1.10:3000');
  const p = (await s.admin.get('/api/admin/reminders/preview')).body;
  assert.deepEqual(p.map((x) => x.full_name).sort(), ['Nguyễn Văn An', 'Trần Thị Bình']);
  assert.match(p[0].body, /Mở phần mềm để cập nhật: http:\/\/192\.168\.1\.10:3000/);
  assert.equal(fake.sent.length, 0);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM notifications').get().n, 0);
});
