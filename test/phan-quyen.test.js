import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, at } from './helpers.js';

let app, s, taskKT1, taskKT2, taskKD;

before(async () => {
  at('2026-12-24T09:00:00');
  app = await startApp();
  s = await app.seed();
  taskKT1 = (await s.tpKT.post('/api/tasks', { title: 'Báo cáo thuế', assignee_id: s.nvKT1.id, due_at: '2026-12-30T17:00' })).body.id;
  taskKT2 = (await s.tpKT.post('/api/tasks', { title: 'Đối chiếu công nợ', assignee_id: s.nvKT2.id, due_at: '2026-12-28T17:00' })).body.id;
  taskKD = (await s.tpKD.post('/api/tasks', { title: 'Gọi khách hàng', assignee_id: s.nvKD.id, due_at: '2026-12-29T10:00' })).body.id;
});
after(() => app.stop());

test('chưa đăng nhập thì mọi API dữ liệu đều bị từ chối', async () => {
  const c = app.client();
  for (const url of ['/api/tasks', `/api/tasks/${taskKT1}`, '/api/users', '/api/departments', '/api/me']) {
    assert.equal((await c.get(url)).status, 401, url);
  }
  assert.equal((await c.post('/api/tasks', { title: 'x', due_at: '2026-12-30T17:00' })).status, 401);
  assert.equal((await c.patch(`/api/tasks/${taskKT1}`, { status: 'done' })).status, 401);
  assert.equal((await c.del(`/api/tasks/${taskKT1}`)).status, 401);
});

test('nhân viên chỉ thấy task giao cho mình', async () => {
  const list = (await s.nvKT1.get('/api/tasks')).body;
  assert.deepEqual(list.items.map((t) => t.id), [taskKT1]);
  assert.equal(list.total, 1);
  assert.equal((await s.nvKT1.get(`/api/tasks/${taskKT1}`)).status, 200);
  // Task của đồng nghiệp cùng phòng và của phòng khác: coi như không tồn tại
  assert.equal((await s.nvKT1.get(`/api/tasks/${taskKT2}`)).status, 404);
  assert.equal((await s.nvKT1.get(`/api/tasks/${taskKD}`)).status, 404);
  // Lọc theo người khác cũng không lộ dữ liệu
  assert.equal((await s.nvKT1.get(`/api/tasks?assignee_id=${s.nvKT2.id}`)).body.total, 0);
});

test('nhân viên chỉ được cập nhật trạng thái task của mình', async () => {
  assert.equal((await s.nvKT1.patch(`/api/tasks/${taskKT1}`, { status: 'doing' })).status, 200);
  assert.equal((await s.nvKT1.get(`/api/tasks/${taskKT1}`)).body.status, 'doing');
  assert.equal((await s.nvKT1.patch(`/api/tasks/${taskKT1}`, { title: 'Sửa tên' })).status, 403);
  assert.equal((await s.nvKT1.patch(`/api/tasks/${taskKT1}`, { status: 'done', due_at: '2027-01-30T17:00' })).status, 403);
  assert.equal((await s.nvKT1.patch(`/api/tasks/${taskKT1}`, { assignee_id: s.nvKT2.id })).status, 403);
  assert.equal((await s.nvKT1.patch(`/api/tasks/${taskKT2}`, { status: 'done' })).status, 404);
  assert.equal((await s.nvKT1.post('/api/tasks', { title: 'Tự tạo', due_at: '2026-12-30T17:00' })).status, 403);
  assert.equal((await s.nvKT1.del(`/api/tasks/${taskKT1}`)).status, 403);
  assert.equal((await s.nvKT1.get('/api/users')).status, 403);
  assert.equal((await s.nvKT1.get('/api/import/template')).status, 403);
  const t = (await s.nvKT1.get(`/api/tasks/${taskKT1}`)).body;
  assert.equal(t.title, 'Báo cáo thuế');
  assert.equal(t.due_at, '2026-12-30T17:00:00');
});

test('trưởng phòng chỉ làm việc trong phòng mình', async () => {
  const ids = (await s.tpKT.get('/api/tasks')).body.items.map((t) => t.id).sort();
  assert.deepEqual(ids, [taskKT1, taskKT2].sort());
  assert.equal((await s.tpKT.get(`/api/tasks/${taskKD}`)).status, 404);
  assert.equal((await s.tpKT.patch(`/api/tasks/${taskKD}`, { title: 'Chiếm' })).status, 404);
  assert.equal((await s.tpKT.del(`/api/tasks/${taskKD}`)).status, 404);
  // Không tạo task cho phòng khác, không giao cho người phòng khác, không chuyển phòng
  assert.equal((await s.tpKT.post('/api/tasks', { title: 'x', department_id: s.kd, due_at: '2026-12-30T17:00' })).status, 403);
  assert.equal((await s.tpKT.post('/api/tasks', { title: 'x', assignee_id: s.nvKD.id, due_at: '2026-12-30T17:00' })).status, 400);
  assert.equal((await s.tpKT.patch(`/api/tasks/${taskKT2}`, { department_id: s.kd })).status, 403);
  // Danh sách người dùng chỉ gồm phòng mình
  const users = (await s.tpKT.get('/api/users')).body;
  assert.ok(users.every((u) => u.department_id === s.kt));
  assert.equal(users.length, 3);
  // Không được quản trị người dùng, phòng ban
  assert.equal((await s.tpKT.post('/api/users', { username: 'moi', full_name: 'Mới', role: 'admin' })).status, 403);
  assert.equal((await s.tpKT.patch(`/api/users/${s.nvKT1.id}`, { role: 'admin' })).status, 403);
  assert.equal((await s.tpKT.post(`/api/users/${s.admin.id}/reset-password`)).status, 403);
  assert.equal((await s.tpKT.post('/api/departments', { name: 'Phòng mới' })).status, 403);
  assert.equal((await s.tpKT.patch(`/api/departments/${s.kd}`, { active: false })).status, 403);
});

test('trưởng phòng sửa, giao lại và xóa được task phòng mình; lịch sử được ghi', async () => {
  const id = (await s.tpKT.post('/api/tasks', { title: 'Task tạm', due_at: '2026-12-31T17:00' })).body.id;
  assert.equal((await s.tpKT.patch(`/api/tasks/${id}`, { assignee_id: s.nvKT2.id, due_at: '2027-01-05T09:30' })).status, 200);
  const t = (await s.tpKT.get(`/api/tasks/${id}`)).body;
  assert.equal(t.assignee_name, 'Lê Thị Cúc');
  assert.equal(t.history[0].action, 'update');
  assert.deepEqual(t.history[0].changes.map((c) => c.field), ['Người phụ trách', 'Hạn']);
  assert.equal(t.history[0].changes[1].to, '05/01/2027 09:30');
  assert.equal(t.history.at(-1).action, 'create');
  assert.equal((await s.tpKT.del(`/api/tasks/${id}`)).status, 200);
  assert.equal((await s.tpKT.get(`/api/tasks/${id}`)).status, 404);
});

test('admin xem và sửa được mọi thứ', async () => {
  assert.equal((await s.admin.get('/api/tasks')).body.total, 3);
  assert.equal((await s.admin.patch(`/api/tasks/${taskKD}`, { description: 'Admin ghi chú' })).status, 200);
  const dept = (await s.admin.post('/api/departments', { name: 'Nhân sự' })).body;
  const created = (await s.admin.post('/api/users', { username: 'nv.ns', full_name: 'Vũ Thị Giang', role: 'staff', department_id: dept.id })).body;
  assert.equal(created.temp_password.length, 12);
  assert.equal((await s.admin.post('/api/departments', { name: 'nhân sự' })).status, 400, 'trùng tên phòng');
  // Không thể tự bỏ quyền admin cuối cùng
  assert.equal((await s.admin.patch(`/api/users/${s.admin.id}`, { role: 'staff', department_id: dept.id })).status, 400);
  assert.equal((await s.admin.patch(`/api/users/${s.admin.id}`, { active: false })).status, 400);
});

test('"trễ hạn" được tính từ hạn và trạng thái, không lưu tay', async () => {
  const id = (await s.tpKT.post('/api/tasks', { title: 'Sắp trễ', assignee_id: s.nvKT1.id, due_at: '2026-12-24T17:00' })).body.id;
  let t = (await s.nvKT1.get(`/api/tasks/${id}`)).body;
  assert.equal(t.overdue, false);
  assert.equal(t.due_soon, true);
  at('2026-12-24T17:00:01'); // vừa qua giờ hạn
  t = (await s.nvKT1.get(`/api/tasks/${id}`)).body;
  assert.equal(t.overdue, true);
  assert.equal((await s.tpKT.get('/api/tasks?status=overdue')).body.items.map((x) => x.id).includes(id), true);
  assert.equal((await s.tpKT.get('/api/tasks')).body.summary.overdue, 1);
  // Không thể đặt trạng thái "trễ" bằng tay
  assert.equal((await s.nvKT1.patch(`/api/tasks/${id}`, { status: 'overdue' })).status, 400);
  // Hoàn thành (dù trễ) thì hết "đang trễ", ghi ngày hoàn thành, đánh dấu xong trễ
  at('2026-12-25T08:00:00');
  await s.nvKT1.patch(`/api/tasks/${id}`, { status: 'done' });
  t = (await s.nvKT1.get(`/api/tasks/${id}`)).body;
  assert.equal(t.overdue, false);
  assert.equal(t.completed_at, '2026-12-25T08:00:00');
  assert.equal(t.completed_late, true);
  // Mở lại thì xóa ngày hoàn thành và lại trễ
  await s.nvKT1.patch(`/api/tasks/${id}`, { status: 'doing' });
  t = (await s.nvKT1.get(`/api/tasks/${id}`)).body;
  assert.equal(t.completed_at, null);
  assert.equal(t.overdue, true);
  at('2026-12-24T09:00:00');
});

test('lọc theo từ khóa không phân biệt dấu, hoa thường', async () => {
  const r = (await s.admin.get('/api/tasks?q=' + encodeURIComponent('BAO CAO thue'))).body;
  assert.deepEqual(r.items.map((t) => t.id), [taskKT1]);
  assert.equal((await s.admin.get(`/api/tasks?department_id=${s.kd}`)).body.total, 1);
  assert.equal((await s.admin.get(`/api/tasks?assignee_id=${s.nvKT2.id}`)).body.total, 1);
});

test('người dùng bị ngừng thì mất phiên đăng nhập ngay', async () => {
  const c = await app.user('tam.thoi', 'staff', s.kt);
  assert.equal((await c.get('/api/me')).status, 200);
  await s.admin.patch(`/api/users/${c.id}`, { active: false });
  assert.equal((await c.get('/api/me')).status, 401);
  assert.equal((await c.login('tam.thoi')).status, 401);
});

test('yêu cầu từ trang web khác (sai Origin) bị chặn', async () => {
  const r = await s.admin.post('/api/departments', { name: 'Giả mạo' }, { Origin: 'http://trang-la.example' });
  assert.equal(r.status, 403);
});
