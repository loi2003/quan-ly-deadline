// Test trang Tổng quan theo tuần: đúng tuần, đúng ngày, đúng quyền.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, at } from './helpers.js';

let app, s;
beforeEach(async () => {
  at('2026-12-24T09:00:00'); // thứ Năm; tuần này: thứ Hai 21/12 đến Chủ nhật 27/12
  app = await startApp();
  s = await app.seed();
  const add = (who, title, due_at, assignee_id, done) => who.post('/api/tasks', { title, due_at, assignee_id, ...(done ? { status: 'done', completed_at: done } : {}) });
  await add(s.tpKT, 'Trễ tuần trước', '2026-12-18T17:00', s.nvKT1.id); // đang trễ, ngoài tuần
  await add(s.tpKT, 'Trễ thứ Ba', '2026-12-22T17:00', s.nvKT1.id); // đang trễ, trong tuần
  await add(s.tpKT, 'Xong thứ Hai', '2026-12-21T17:00', s.nvKT2.id, '2026-12-21T10:00');
  await add(s.tpKT, 'Hạn chiều nay', '2026-12-24T17:00', s.nvKT2.id);
  await add(s.tpKT, 'Chủ nhật chưa giao', '2026-12-27T23:00', null);
  await add(s.tpKT, 'Tuần sau', '2026-12-28T08:00', s.nvKT1.id);
  await add(s.tpKD, 'Kinh doanh thứ Sáu', '2026-12-25T09:00', s.nvKD.id);
});
afterEach(() => app.stop());

const titles = (list) => list.map((t) => t.title);
const byDay = (r) => Object.fromEntries(r.days.filter((d) => d.tasks.length).map((d) => [d.date, titles(d.tasks)]));

test('tổng quan tuần: task xếp đúng ngày, task trễ gom riêng, bảng theo người đúng số', async () => {
  const r = (await s.tpKT.get('/api/overview')).body;
  assert.deepEqual([r.from, r.to, r.today, r.days.length], ['2026-12-21', '2026-12-27', '2026-12-24', 7]);
  assert.deepEqual(byDay(r), {
    '2026-12-21': ['Xong thứ Hai'],
    '2026-12-22': ['Trễ thứ Ba'],
    '2026-12-24': ['Hạn chiều nay'],
    '2026-12-27': ['Chủ nhật chưa giao'],
  });
  assert.deepEqual(titles(r.overdue), ['Trễ tuần trước', 'Trễ thứ Ba']);
  assert.deepEqual(Object.fromEntries(r.people.map((p) => [p.name, [p.overdue, p.due_week, p.done_week]])), {
    'Nguyễn Văn An': [2, 0, 0],
    'Lê Thị Cúc': [0, 1, 1],
    '(Chưa giao)': [0, 1, 0],
  });
  // Tuần sau; ngày bất kỳ trong tuần đều ra cùng một tuần (kể cả Chủ nhật)
  const next = (await s.tpKT.get('/api/overview?date=2027-01-03')).body;
  assert.deepEqual([next.from, next.to], ['2026-12-28', '2027-01-03']);
  assert.deepEqual(byDay(next), { '2026-12-28': ['Tuần sau'] });
  assert.equal(next.overdue.length, 2, 'task đang trễ luôn hiện, xem tuần nào cũng vậy');
  assert.equal((await s.tpKT.get('/api/overview?date=2026-02-30')).status, 400);
});

test('tổng quan theo quyền: trưởng phòng chỉ phòng mình, nhân viên chỉ việc của mình, admin thấy hết và lọc được', async () => {
  const kt = (await s.tpKT.get(`/api/overview?department_id=${s.kd}`)).body; // cố xin phòng khác => không có gì
  assert.ok(!JSON.stringify(kt).includes('Kinh doanh thứ Sáu'));
  assert.ok(!JSON.stringify((await s.tpKT.get('/api/overview')).body).includes('Kinh doanh'));
  const an = (await s.nvKT1.get('/api/overview')).body;
  assert.deepEqual(byDay(an), { '2026-12-22': ['Trễ thứ Ba'] });
  assert.deepEqual(titles(an.overdue), ['Trễ tuần trước', 'Trễ thứ Ba']);
  assert.deepEqual(an.people, [], 'nhân viên không xem bảng theo người');
  const all = (await s.admin.get('/api/overview')).body;
  assert.deepEqual(byDay(all)['2026-12-25'], ['Kinh doanh thứ Sáu']);
  assert.equal(all.people.length, 4);
  assert.deepEqual(byDay((await s.admin.get(`/api/overview?department_id=${s.kd}`)).body), { '2026-12-25': ['Kinh doanh thứ Sáu'] });
  assert.equal((await app.client().get('/api/overview')).status, 401);
});
