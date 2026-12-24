// Test ghi chú trên task, task lặp lại và xuất danh sách task ra Excel.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { startApp, at } from './helpers.js';
import { nextDue } from '../src/services/tasks.js';

let app, s;
beforeEach(async () => {
  at('2027-01-20T09:00:00');
  app = await startApp();
  s = await app.seed();
});
afterEach(() => app.stop());

const add = async (who, body) => (await who.post('/api/tasks', body)).body.id;
const all = async (who, qs = '') => (await who.get('/api/tasks?status=' + qs)).body.items;

test('hạn kỳ kế tiếp: tuần, tháng, quý, năm; ngày 31 không bị trôi; năm nhuận', () => {
  assert.equal(nextDue('2027-01-20T17:00:00', 'weekly', 20), '2027-01-27T17:00:00');
  assert.equal(nextDue('2027-01-15T08:30:00', 'monthly', 15), '2027-02-15T08:30:00');
  assert.equal(nextDue('2027-01-31T17:00:00', 'monthly', 31), '2027-02-28T17:00:00'); // tháng 2 không có ngày 31
  assert.equal(nextDue('2027-02-28T17:00:00', 'monthly', 31), '2027-03-31T17:00:00'); // tháng sau về lại ngày gốc
  assert.equal(nextDue('2027-12-10T17:00:00', 'monthly', 10), '2028-01-10T17:00:00'); // sang năm
  assert.equal(nextDue('2027-11-30T17:00:00', 'quarterly', 30), '2028-02-29T17:00:00'); // 2028 là năm nhuận
  assert.equal(nextDue('2028-02-29T17:00:00', 'yearly', 29), '2029-02-28T17:00:00');
});

test('task lặp lại: nhân viên hoàn thành thì tự có kỳ kế tiếp, đúng một lần, giữ người phụ trách', async () => {
  const id = await add(s.tpKT, { title: 'Nộp tờ khai thuế', description: 'Hằng tháng', due_at: '2027-01-31T17:00', assignee_id: s.nvKT1.id, repeat: 'monthly' });
  assert.equal((await s.nvKT1.patch(`/api/tasks/${id}`, { status: 'doing' })).status, 200);
  assert.equal((await all(s.tpKT)).length, 1, 'chưa hoàn thành thì chưa tạo kỳ kế tiếp');
  assert.equal((await s.nvKT1.patch(`/api/tasks/${id}`, { status: 'done' })).status, 200);
  let list = await all(s.tpKT);
  assert.equal(list.length, 2);
  const next = list.find((t) => t.id !== id);
  assert.deepEqual([next.title, next.due_at, next.status, next.assignee_id, next.repeat, next.description], ['Nộp tờ khai thuế', '2027-02-28T17:00:00', 'todo', s.nvKT1.id, 'monthly', 'Hằng tháng']);
  const hist = (await s.tpKT.get(`/api/tasks/${id}`)).body.history;
  assert.ok(hist[0].changes.some((c) => c.field === 'Kỳ kế tiếp' && c.to.includes('28/02/2027 17:00')));
  assert.equal((await s.tpKT.get(`/api/tasks/${next.id}`)).body.history.at(-1).action, 'repeat');
  // Mở lại rồi hoàn thành lại: không tạo thêm
  await s.nvKT1.patch(`/api/tasks/${id}`, { status: 'doing' });
  await s.nvKT1.patch(`/api/tasks/${id}`, { status: 'done' });
  assert.equal((await all(s.tpKT)).length, 2);
  // Kỳ thứ hai hoàn thành -> kỳ thứ ba về lại ngày 31
  at('2027-01-30T09:00:00');
  await s.nvKT1.patch(`/api/tasks/${next.id}`, { status: 'done' });
  list = await all(s.tpKT);
  assert.deepEqual(list.map((t) => t.due_at).sort(), ['2027-01-31T17:00:00', '2027-02-28T17:00:00', '2027-03-31T17:00:00']);
});

test('task lặp lại: người phụ trách đã ngừng dùng thì kỳ kế tiếp để "chưa giao"; nhân viên không tự đổi kiểu lặp; kiểu lặp sai bị từ chối', async () => {
  const id = await add(s.tpKT, { title: 'Họp giao ban', due_at: '2027-01-22T09:00', assignee_id: s.nvKT2.id, repeat: 'weekly' });
  await s.admin.patch(`/api/users/${s.nvKT2.id}`, { active: false });
  assert.equal((await s.tpKT.patch(`/api/tasks/${id}`, { status: 'done' })).status, 200);
  const next = (await all(s.tpKT)).find((t) => t.id !== id);
  assert.deepEqual([next.due_at, next.assignee_id], ['2027-01-29T09:00:00', null]);
  assert.equal((await s.nvKT1.patch(`/api/tasks/${next.id}`, { repeat: 'none' })).status, 404); // không phải task của mình
  const mine = await add(s.tpKT, { title: 'Việc của An', due_at: '2027-02-01T09:00', assignee_id: s.nvKT1.id });
  assert.equal((await s.nvKT1.patch(`/api/tasks/${mine}`, { repeat: 'weekly' })).status, 403);
  assert.equal((await s.tpKT.patch(`/api/tasks/${mine}`, { repeat: 'moi-ngay' })).status, 400);
  assert.equal((await s.tpKT.patch(`/api/tasks/${mine}`, { repeat: 'yearly' })).status, 200);
  assert.ok((await s.tpKT.get(`/api/tasks/${mine}`)).body.history[0].changes.some((c) => c.field === 'Lặp lại' && c.to === 'Hằng năm'));
});

test('ghi chú: ai xem được task thì ghi được, hiện trong lịch sử; người ngoài không ghi và không đọc được', async () => {
  const id = await add(s.tpKT, { title: 'Đối chiếu công nợ', due_at: '2027-01-25T17:00', assignee_id: s.nvKT1.id });
  assert.equal((await s.nvKT1.post(`/api/tasks/${id}/comments`, { body: '  Đang chờ khách gửi chứng từ  ' })).status, 200);
  assert.equal((await s.tpKT.post(`/api/tasks/${id}/comments`, { body: 'Nhắc khách trước thứ Sáu nhé' })).status, 200);
  assert.equal((await s.admin.post(`/api/tasks/${id}/comments`, { body: 'OK' })).status, 200);
  const hist = (await s.nvKT1.get(`/api/tasks/${id}`)).body.history.filter((h) => h.action === 'comment');
  assert.deepEqual(hist.map((h) => [h.user_name, h.changes.text]), [['Quản trị', 'OK'], ['Trần Thị Bình', 'Nhắc khách trước thứ Sáu nhé'], ['Nguyễn Văn An', 'Đang chờ khách gửi chứng từ']]);
  for (const outsider of [s.nvKT2, s.tpKD, s.nvKD]) {
    assert.equal((await outsider.post(`/api/tasks/${id}/comments`, { body: 'x' })).status, 404);
    assert.equal((await outsider.get(`/api/tasks/${id}`)).status, 404);
  }
  assert.equal((await s.nvKT1.post(`/api/tasks/${id}/comments`, { body: '   ' })).status, 400);
  assert.equal((await s.nvKT1.post(`/api/tasks/${id}/comments`, { body: 'x'.repeat(1001) })).status, 400);
  assert.equal((await app.client().post(`/api/tasks/${id}/comments`, { body: 'x' })).status, 401);
});

test('xuất danh sách task ra Excel: theo bộ lọc và đúng quyền', async () => {
  await add(s.tpKT, { title: 'Việc trễ của An', due_at: '2027-01-10T17:00', assignee_id: s.nvKT1.id });
  await add(s.tpKT, { title: 'Việc của Cúc', due_at: '2027-02-10T17:00', assignee_id: s.nvKT2.id, repeat: 'monthly' });
  await add(s.tpKD, { title: 'Việc Kinh doanh', due_at: '2027-02-10T17:00', assignee_id: s.nvKD.id });
  const read = async (who, qs = '') => {
    const res = await who.get('/api/tasks/export?' + qs);
    assert.equal(res.status, 200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body);
    const rows = [];
    wb.worksheets[0].eachRow((r) => rows.push(r.values.slice(1)));
    return rows;
  };
  const adminRows = await read(s.admin);
  assert.deepEqual(adminRows[0].slice(0, 7), ['Tên task', 'Mô tả', 'Phòng ban', 'Người phụ trách', 'Hạn', 'Trạng thái', 'Ngày hoàn thành']);
  assert.deepEqual(adminRows.slice(1).map((r) => r[0]).sort(), ['Việc Kinh doanh', 'Việc của Cúc', 'Việc trễ của An']);
  const late = adminRows.find((r) => r[0] === 'Việc trễ của An');
  assert.deepEqual([late[2], late[3], late[4], late[5], late[7]], ['Kế toán', 'Nguyễn Văn An', '10/01/2027 17:00', 'Chưa làm', 'Trễ 10 ngày']);
  assert.equal(adminRows.find((r) => r[0] === 'Việc của Cúc')[8], 'Hằng tháng');
  assert.deepEqual((await read(s.admin, 'status=overdue')).slice(1).map((r) => r[0]), ['Việc trễ của An']);
  assert.deepEqual((await read(s.tpKT)).slice(1).map((r) => r[0]).sort(), ['Việc của Cúc', 'Việc trễ của An']); // trưởng phòng: chỉ phòng mình
  assert.deepEqual((await read(s.nvKT2, `department_id=${s.kd}`)).slice(1).map((r) => r[0]), []); // nhân viên xin phòng khác: không có gì
  assert.deepEqual((await read(s.nvKT2)).slice(1).map((r) => r[0]), ['Việc của Cúc']);
  assert.equal((await app.client().get('/api/tasks/export')).status, 401);
});
