import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { startApp, at } from './helpers.js';
import { parseVNDate } from '../src/services/importExcel.js';

let app, s;
before(async () => {
  at('2026-12-24T09:00:00');
  app = await startApp();
  s = await app.seed();
});
after(() => app.stop());

async function xlsx(rows, header = ['Tên task', 'Mô tả', 'Phòng ban', 'Người phụ trách', 'Hạn', 'Trạng thái', 'Ngày hoàn thành']) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow(header);
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
const strip = (rows) => rows.map(({ row, title, description, department, assignee, due, status, completed }) => ({ row, title, description, department, assignee, due, status, completed }));

test('ngày được hiểu theo ngày/tháng/năm', () => {
  assert.equal(parseVNDate('03/04/2026', '17:00').value, '2026-04-03T17:00:00'); // 3 tháng 4, không phải 4 tháng 3
  assert.equal(parseVNDate('3/4/2026 8:30', '17:00').value, '2026-04-03T08:30:00');
  assert.equal(parseVNDate('25-12-2026', '17:00').value, '2026-12-25T17:00:00');
  assert.equal(parseVNDate('25.12.2026 14h05', '17:00').value, '2026-12-25T14:05:00');
  assert.ok(parseVNDate('12/25/2026', '17:00').error, 'tháng 25 không tồn tại');
  assert.ok(parseVNDate('31/02/2026', '17:00').error);
  assert.ok(parseVNDate('25/12/26', '17:00').error, 'năm 2 chữ số bị từ chối vì dễ nhầm');
  assert.ok(parseVNDate('hôm qua', '17:00').error);
});

test('xem trước báo lỗi từng dòng và chưa lưu gì', async () => {
  const file = await xlsx([
    ['Nộp thuế quý 4', 'ghi chú', 'Kế toán', 'Nguyễn Văn An', '20/01/2027 16:00', 'Chưa làm', ''],
    ['Công nợ T11', '', 'ke toan', 'nv.kt2', new Date(Date.UTC(2026, 11, 10)), 'Hoàn thành', '09/12/2026'],
    ['', '', 'Kế toán', '', '20/01/2027', '', ''],
    ['Sai phòng', '', 'Phòng Ma', '', '20/01/2027', '', ''],
    ['Sai người', '', 'Kế toán', 'Hoàng Thị Em', '20/01/2027', '', ''],
    ['Sai ngày', '', 'Kế toán', '', '12/25/2026', 'Đang làm', ''],
    ['Xong thiếu ngày', '', 'Kinh doanh', '', '01/12/2026', 'Xong', ''],
    ['Sai trạng thái', '', 'Kinh doanh', '', '01/02/2027', 'Tạm hoãn', ''],
  ]);
  const r = await s.admin.post('/api/import/preview', file);
  assert.equal(r.status, 200);
  const rows = r.body.rows;
  assert.equal(rows.length, 8);
  assert.deepEqual(rows[0].errors, []);
  assert.equal(rows[0].data.due_at, '2027-01-20T16:00:00');
  assert.equal(rows[0].data.assignee_id, s.nvKT1.id);
  assert.deepEqual(rows[1].errors, []);
  assert.equal(rows[1].data.due_at, '2026-12-10T17:00:00', 'ô ngày thật của Excel, không có giờ thì lấy 17:00');
  assert.equal(rows[1].data.completed_at, '2026-12-09T17:00:00');
  assert.equal(rows[1].data.status, 'done');
  assert.equal(rows[1].row, 3, 'số dòng đúng như trong Excel');
  assert.match(rows[2].errors.join(), /Thiếu tên task/);
  assert.match(rows[3].errors.join(), /Không có phòng ban/);
  assert.match(rows[4].errors.join(), /Không tìm thấy "Hoàng Thị Em" trong phòng Kế toán/);
  assert.match(rows[5].errors.join(), /Hạn:.*ngày\/tháng\/năm/);
  assert.match(rows[6].errors.join(), /thiếu ngày hoàn thành/);
  assert.match(rows[7].errors.join(), /Trạng thái "Tạm hoãn"/);
  assert.equal((await s.admin.get('/api/tasks')).body.total, 0, 'xem trước không được lưu');

  // Lưu kèm dòng lỗi: từ chối toàn bộ
  const bad = await s.admin.post('/api/import/commit', { rows: strip(rows) });
  assert.equal(bad.status, 400);
  assert.equal((await s.admin.get('/api/tasks')).body.total, 0);

  // Chỉ lưu dòng hợp lệ
  const ok = await s.admin.post('/api/import/commit', { rows: strip(rows.filter((x) => !x.errors.length)) });
  assert.deepEqual(ok.body, { imported: 2 });
  const list = (await s.admin.get('/api/tasks')).body;
  assert.equal(list.total, 2);
  const done = list.items.find((t) => t.title === 'Công nợ T11');
  assert.equal(done.status, 'done');
  assert.equal(done.completed_late, false);
  assert.equal(done.assignee_name, 'Lê Thị Cúc');

  // Nhập lại cùng file: cảnh báo trùng
  const again = (await s.admin.post('/api/import/preview', file)).body.rows;
  assert.match(again[0].warnings.join(), /Có thể trùng/);
});

test('tùy chọn coi task xong thiếu ngày là đúng hạn', async () => {
  const file = await xlsx([['Xong thiếu ngày', '', 'Kinh doanh', '', '01/12/2026', 'Xong', '']]);
  const rows = (await s.admin.post('/api/import/preview?assume_on_time=1', file)).body.rows;
  assert.deepEqual(rows[0].errors, []);
  assert.equal(rows[0].data.completed_at, '2026-12-01T17:00:00');
});

test('trưởng phòng chỉ nhập được cho phòng mình; nhân viên không được nhập', async () => {
  const file = await xlsx([
    ['Việc phòng mình', '', '', 'nv.kt1', '20/01/2027', '', ''],
    ['Việc phòng khác', '', 'Kinh doanh', '', '20/01/2027', '', ''],
  ]);
  const rows = (await s.tpKT.post('/api/import/preview', file)).body.rows;
  assert.deepEqual(rows[0].errors, []);
  assert.equal(rows[0].data.department_id, s.kt, 'bỏ trống phòng thì lấy phòng của trưởng phòng');
  assert.match(rows[1].errors.join(), /chỉ được nhập task cho phòng mình/);
  // Sửa dữ liệu phía trình duyệt để lách cũng không được: máy chủ kiểm tra lại
  const forged = await s.tpKT.post('/api/import/commit', { rows: [{ row: 2, title: 'Lách', department: 'Kinh doanh', due: '20/01/2027' }] });
  assert.equal(forged.status, 400);
  assert.equal((await s.nvKT1.post('/api/import/preview', file)).status, 403);
  assert.equal((await s.nvKT1.post('/api/import/commit', { rows: strip(rows) })).status, 403);
});

test('file không đúng định dạng được báo rõ', async () => {
  assert.equal((await s.admin.post('/api/import/preview', Buffer.from('không phải excel'))).status, 400);
  const noHeader = await xlsx([['a', 'b']], ['Cột lạ', 'Cột khác']);
  const r = await s.admin.post('/api/import/preview', noHeader);
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Tên task.*Hạn/);
});

test('file mẫu tải về nhập lại được', async () => {
  const tpl = await s.admin.get('/api/import/template');
  assert.equal(tpl.status, 200);
  const user = await app.user('nguyen.a', 'staff', s.kt, 'Nguyễn Văn A');
  assert.ok(user.id);
  const rows = (await s.admin.post('/api/import/preview', tpl.body)).body.rows;
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.flatMap((r) => r.errors), []);
});
