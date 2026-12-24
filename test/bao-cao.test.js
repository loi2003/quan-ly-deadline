// Test báo cáo: số liệu phải khớp với bảng TÍNH TAY bên dưới. Email báo cáo chỉ đi qua KÊNH GIẢ.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { startApp, at, fakeChannel } from './helpers.js';
import { tick } from '../src/reminders.js';
import { setSetting } from '../src/db.js';
import { periodOf, previousPeriod } from '../src/services/reports.js';

// DỮ LIỆU MẪU — "bây giờ" là 24/12/2026 09:00, "sắp đến hạn" = còn tối đa 3 ngày (đến hết 27/12).
//
//  Mã  Phòng  Người   Hạn               Trạng thái / hoàn thành     Nhóm (lúc 24/12 09:00)
//  A1  KT     An      05/12 17:00       xong 04/12 10:00            Xong đúng hạn
//  A2  KT     An      10/12 17:00       xong 12/12 09:00            Xong trễ
//  A3  KT     An      20/12 17:00       chưa làm                    Đang trễ
//  A4  KT     An      24/12 08:00       đang làm                    Đang trễ (đã qua giờ hạn)
//  A5  KT     An      24/12 17:00       chưa làm                    Còn hạn, sắp đến hạn
//  C1  KT     Cúc     26/12 17:00       chưa làm                    Còn hạn, sắp đến hạn
//  C2  KT     Cúc     31/12 17:00       chưa làm                    Còn hạn
//  C3  KT     Cúc     24/12 12:00       xong 24/12 08:30            Xong đúng hạn
//  U1  KT     (chưa giao) 15/12 17:00   chưa làm                    Đang trễ
//  N1  KT     An      20/11 17:00       xong 20/11 17:00            Xong đúng hạn (đúng giờ hạn vẫn là đúng hạn)
//  N2  KT     Cúc     25/11 17:00       chưa làm                    Đang trễ
//  S1  KT     An      30/09 17:00       xong 02/10 09:00            Xong trễ
//  J1  KT     An      05/01/2027 17:00  chưa làm                    Còn hạn
//  E1  KD     Em      08/12 17:00       xong 08/12 16:00            Xong đúng hạn
//  E2  KD     Em      18/12 17:00       xong 19/12 08:00            Xong trễ
//  E3  KD     Em      30/12 17:00       chưa làm                    Còn hạn
//  E4  KD     Em      15/10 17:00       chưa làm                    Đang trễ
//  X   KT     An      09/12 17:00       đã XÓA                      không tính
//
// TÍNH TAY:
//  Tháng 12, Kế toán (A1-A5, C1-C3, U1): tổng 9 | đúng hạn 2 | xong trễ 1 | đang trễ 3 | còn hạn 3 | sắp đến hạn 2
//      tỷ lệ = 2/(2+1+3) = 33,3% | trễ từ trước kỳ 1 (N2)
//  Tháng 12, Kinh doanh (E1-E3):          tổng 3 | 1 | 1 | 0 | 1 | 0 | tỷ lệ 1/2 = 50% | trước kỳ 1 (E4)
//  Tháng 12, toàn công ty:                 tổng 12 | 3 | 2 | 3 | 4 | 2 | tỷ lệ 3/8 = 37,5% | trước kỳ 2
//  Tháng 12 theo người: An 5 | 1 | 1 | 2 | 1 | 1 | 25% | 0;  Cúc 3 | 1 | 0 | 0 | 2 | 1 | 100% | 1;
//                       (chưa giao) 1 | 0 | 0 | 1 | 0 | 0 | 0% | 0;  Em 3 | 1 | 1 | 0 | 1 | 0 | 50% | 1
//  Ngày 24/12 (A4, A5, C3):                tổng 3 | 1 | 0 | 1 | 1 | 1 | 50% | trước kỳ 4 (A3, U1, N2, E4)
//  Tháng 11 (N1, N2):                      tổng 2 | 1 | 0 | 1 | 0 | 0 | 50% | trước kỳ 1 (E4)
//  Quý 4 (tháng 12 + N1, N2, E4):          tổng 15 | 4 | 2 | 5 | 4 | 2 | tỷ lệ 4/11 = 36,4% | trước kỳ 0
//  Quý 3 (S1):                             tổng 1 | 0 | 1 | 0 | 0 | 0 | 0% | 0
const row = (total, on_time, late_done, overdue, not_due, due_soon, rate, backlog) => ({ total, on_time, late_done, overdue, not_due, due_soon, rate, backlog });
const pick = (r) => row(r.total, r.on_time, r.late_done, r.overdue, r.not_due, r.due_soon, r.rate, r.backlog);

let app, s;
beforeEach(async () => {
  at('2026-12-24T09:00:00');
  app = await startApp();
  s = await app.seed();
  const an = s.nvKT1.id, cuc = s.nvKT2.id, em = s.nvKD.id;
  const add = async (who, title, due_at, assignee_id, done) => {
    const r = await who.post('/api/tasks', { title, due_at, assignee_id, ...(done ? { status: 'done', completed_at: done } : {}) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.id;
  };
  await add(s.tpKT, 'A1', '2026-12-05T17:00', an, '2026-12-04T10:00');
  await add(s.tpKT, 'A2', '2026-12-10T17:00', an, '2026-12-12T09:00');
  await add(s.tpKT, 'A3', '2026-12-20T17:00', an);
  const a4 = await add(s.tpKT, 'A4', '2026-12-24T08:00', an);
  await s.nvKT1.patch(`/api/tasks/${a4}`, { status: 'doing' });
  await add(s.tpKT, 'A5', '2026-12-24T17:00', an);
  await add(s.tpKT, 'C1', '2026-12-26T17:00', cuc);
  await add(s.tpKT, 'C2', '2026-12-31T17:00', cuc);
  await add(s.tpKT, 'C3', '2026-12-24T12:00', cuc, '2026-12-24T08:30');
  await add(s.tpKT, 'U1', '2026-12-15T17:00', null);
  await add(s.tpKT, 'N1', '2026-11-20T17:00', an, '2026-11-20T17:00');
  await add(s.tpKT, 'N2', '2026-11-25T17:00', cuc);
  await add(s.tpKT, 'S1', '2026-09-30T17:00', an, '2026-10-02T09:00');
  await add(s.tpKT, 'J1', '2027-01-05T17:00', an);
  await add(s.tpKD, 'E1', '2026-12-08T17:00', em, '2026-12-08T16:00');
  await add(s.tpKD, 'E2', '2026-12-18T17:00', em, '2026-12-19T08:00');
  await add(s.tpKD, 'E3', '2026-12-30T17:00', em);
  await add(s.tpKD, 'E4', '2026-10-15T17:00', em);
  const x = await add(s.tpKT, 'X', '2026-12-09T17:00', an);
  assert.equal((await s.tpKT.del(`/api/tasks/${x}`)).status, 200);
});
afterEach(() => app.stop());

const report = async (who, qs) => {
  const r = await who.get('/api/reports?' + qs);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};

test('kỳ báo cáo: ngày, tháng, quý và kỳ liền trước', () => {
  assert.deepEqual([periodOf('month', '2026-12-24').from, periodOf('month', '2026-12-24').to], ['2026-12-01', '2026-12-31']);
  assert.deepEqual([periodOf('month', '2028-02-10').from, periodOf('month', '2028-02-10').to], ['2028-02-01', '2028-02-29']); // năm nhuận
  assert.deepEqual([periodOf('quarter', '2026-12-24').from, periodOf('quarter', '2026-12-24').to, periodOf('quarter', '2026-12-24').label], ['2026-10-01', '2026-12-31', 'Quý 4/2026']);
  assert.deepEqual([periodOf('quarter', '2027-02-01').from, periodOf('quarter', '2027-02-01').to], ['2027-01-01', '2027-03-31']);
  assert.equal(previousPeriod('day', '2027-01-01').key, '2026-12-31');
  assert.equal(previousPeriod('month', '2027-01-15').key, '2026-12');
  assert.equal(previousPeriod('quarter', '2027-01-15').key, '2026-Q4');
});

test('báo cáo tháng khớp số tính tay: toàn công ty, từng phòng, từng người', async () => {
  const r = await report(s.admin, 'type=month&date=2026-12-24');
  assert.equal(r.period.label, 'Tháng 12/2026');
  assert.deepEqual(pick(r.total), row(12, 3, 2, 3, 4, 2, 37.5, 2));
  assert.deepEqual(Object.fromEntries(r.departments.map((d) => [d.name, pick(d)])), {
    'Kế toán': row(9, 2, 1, 3, 3, 2, 33.3, 1),
    'Kinh doanh': row(3, 1, 1, 0, 1, 0, 50, 1),
  });
  assert.deepEqual(Object.fromEntries(r.people.map((p) => [p.name, pick(p)])), {
    'Nguyễn Văn An': row(5, 1, 1, 2, 1, 1, 25, 0),
    'Lê Thị Cúc': row(3, 1, 0, 0, 2, 1, 100, 1),
    '(Chưa giao)': row(1, 0, 0, 1, 0, 0, 0, 0),
    'Hoàng Thị Em': row(3, 1, 1, 0, 1, 0, 50, 1),
  });
  // Mỗi task nằm đúng một nhóm: tổng = 4 nhóm cộng lại, ở mọi dòng
  for (const x of [r.total, ...r.departments, ...r.people]) assert.equal(x.total, x.on_time + x.late_done + x.overdue + x.not_due);
  assert.ok(r.definitions.length >= 8, 'phải ghi rõ cách tính từng số');
});

test('báo cáo ngày, tháng trước, quý khớp số tính tay', async () => {
  assert.deepEqual(pick((await report(s.admin, 'type=day&date=2026-12-24')).total), row(3, 1, 0, 1, 1, 1, 50, 4));
  assert.deepEqual(pick((await report(s.admin, 'type=month&date=2026-11-30')).total), row(2, 1, 0, 1, 0, 0, 50, 1));
  assert.deepEqual(pick((await report(s.admin, 'type=quarter&date=2026-12-24')).total), row(15, 4, 2, 5, 4, 2, 36.4, 0));
  assert.deepEqual(pick((await report(s.admin, 'type=quarter&date=2026-08-01')).total), row(1, 0, 1, 0, 0, 0, 0, 0));
  // Kỳ không có task nào: mọi số bằng 0, tỷ lệ để trống
  assert.deepEqual(pick((await report(s.admin, 'type=day&date=2026-12-25')).total), row(0, 0, 0, 0, 0, 0, null, 5));
});

test('số liệu đổi theo trạng thái: task trễ làm xong thành "xong trễ"; qua giờ hạn thành "đang trễ"', async () => {
  at('2026-12-24T17:30:00'); // A5 (hạn 17:00) giờ đã trễ
  assert.deepEqual(pick((await report(s.admin, 'type=day&date=2026-12-24')).total), row(3, 1, 0, 2, 0, 0, 33.3, 4));
  const a5 = (await s.nvKT1.get('/api/tasks?q=A5')).body.items[0].id;
  await s.nvKT1.patch(`/api/tasks/${a5}`, { status: 'done' });
  assert.deepEqual(pick((await report(s.admin, 'type=day&date=2026-12-24')).total), row(3, 1, 1, 1, 0, 0, 33.3, 4));
});

test('phân quyền báo cáo: trưởng phòng chỉ thấy phòng mình, nhân viên và người chưa đăng nhập không xem được', async () => {
  const kt = await report(s.tpKT, `type=month&date=2026-12-24&department_id=${s.kd}`); // cố xin phòng khác
  assert.equal(kt.department.name, 'Kế toán');
  assert.deepEqual(pick(kt.total), row(9, 2, 1, 3, 3, 2, 33.3, 1));
  assert.deepEqual(kt.departments.map((d) => d.name), ['Kế toán']);
  assert.ok(!JSON.stringify(kt).includes('Hoàng Thị Em'));
  // Admin lọc theo phòng
  assert.deepEqual(pick((await report(s.admin, `type=month&date=2026-12-24&department_id=${s.kd}`)).total), row(3, 1, 1, 0, 1, 0, 50, 1));
  for (const url of ['/api/reports?type=month', '/api/reports/export?type=month']) {
    assert.equal((await s.nvKT1.get(url)).status, 403);
    assert.equal((await app.client().get(url)).status, 401);
  }
  assert.equal((await s.admin.get('/api/reports?type=nam')).status, 400);
  assert.equal((await s.admin.get('/api/reports?type=month&date=2026-13-45')).status, 400);
  assert.equal((await s.nvKT1.post('/api/admin/test/report', { type: 'month' })).status, 403);
});

test('xuất Excel: đúng số, có danh sách task để đối chiếu và trang cách tính; trưởng phòng chỉ xuất được phòng mình', async () => {
  const res = await s.admin.get('/api/reports/export?type=month&date=2026-12-24');
  assert.equal(res.status, 200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.body);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['Theo phòng', 'Theo người', 'Danh sách task', 'Cách tính']);
  const rows = [];
  wb.getWorksheet('Theo phòng').eachRow((r) => rows.push(r.values.slice(1)));
  assert.deepEqual(rows.find((r) => r[0] === 'Kế toán'), ['Kế toán', 9, 2, 1, 3, 3, 2, 33.3, 1]);
  assert.deepEqual(rows.find((r) => r[0] === 'TỔNG CỘNG'), ['TỔNG CỘNG', 12, 3, 2, 3, 4, 2, 37.5, 2]);
  assert.equal(wb.getWorksheet('Danh sách task').rowCount, 1 + 12 + 2); // tiêu đề + 12 task trong kỳ + 2 task trễ từ trước kỳ

  const wb2 = new ExcelJS.Workbook();
  await wb2.xlsx.load((await s.tpKT.get(`/api/reports/export?type=month&date=2026-12-24&department_id=${s.kd}`)).body);
  let text = '';
  wb2.eachSheet((w) => w.eachRow((r) => (text += r.values.join('|'))));
  assert.ok(text.includes('Nguyễn Văn An') && !text.includes('Hoàng Thị Em') && !text.includes('Kinh doanh'));
});

test('tự gửi email báo cáo: đúng người, đúng phạm vi, một lần mỗi kỳ, gửi bù, bật/tắt được', async () => {
  const mail = fakeChannel('email');
  app.channels.push(mail);
  const reports = () => mail.sent.filter((m) => m.subject.startsWith('[Báo cáo'));
  const run = () => tick(app.db, app.channels);

  // Đang tắt (mặc định): sang tháng mới không gửi báo cáo nào
  at('2027-01-01T08:00:00');
  await run();
  assert.equal(reports().length, 0);

  // Bật báo cáo tháng: máy "tắt" ngày 1 và 2, bật lại ngày 3 lúc 10:00 => gửi bù báo cáo tháng 12
  setSetting(app.db, 'report_monthly', '1');
  at('2027-01-03T07:00:00');
  await run();
  assert.equal(reports().length, 0, 'chưa đến giờ gửi');
  at('2027-01-03T10:00:00');
  await run();
  await run();
  assert.deepEqual(reports().map((m) => m.to).sort(), ['Phạm Văn Dũng', 'Quản trị', 'Trần Thị Bình']);
  const of = (name) => reports().find((m) => m.to === name);
  assert.match(of('Quản trị').subject, /^\[Báo cáo Tháng 12\/2026\] Toàn công ty: 12 task/);
  assert.match(of('Quản trị').body, /Tổng số task: 12\n/);
  assert.match(of('Trần Thị Bình').body, /Kế toán/);
  assert.match(of('Trần Thị Bình').body, /Tổng số task: 9\n/);
  assert.ok(!of('Trần Thị Bình').body.includes('Kinh doanh') && !of('Trần Thị Bình').body.includes('Hoàng Thị Em'), 'trưởng phòng không nhận số liệu phòng khác');
  assert.match(of('Phạm Văn Dũng').body, /Tổng số task: 3\n/);
  // File Excel đính kèm đúng phạm vi người nhận
  const att = of('Trần Thị Bình').attachments;
  assert.equal(att[0].filename, 'bao-cao-thang-2026-12.xlsx');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(att[0].content);
  let text = '';
  wb.eachSheet((w) => w.eachRow((r) => (text += r.values.join('|'))));
  assert.ok(text.includes('Lê Thị Cúc') && !text.includes('Hoàng Thị Em'));

  // Các ngày sau và "khởi động lại" không gửi lại; tháng sau gửi báo cáo tháng 1
  for (const d of ['2027-01-03T15:00:00', '2027-01-04T08:00:00', '2027-01-20T08:00:00']) {
    at(d);
    await run();
  }
  assert.equal(reports().length, 3);
  at('2027-02-01T08:00:00');
  await run();
  assert.deepEqual(reports().slice(3).map((m) => `${m.to}: ${m.subject.slice(0, 24)}`).sort(), ['Phạm Văn Dũng: [Báo cáo Tháng 1/2027] K', 'Quản trị: [Báo cáo Tháng 1/2027] T', 'Trần Thị Bình: [Báo cáo Tháng 1/2027] K']); // Kinh doanh không có task hạn tháng 1 nhưng còn task trễ tồn nên vẫn nhận
});

test('báo cáo ngày gửi số liệu hôm qua; báo cáo quý gửi đầu quý; gửi lỗi thì thử lại, không trùng', async () => {
  const mail = fakeChannel('email');
  app.channels.push(mail);
  const reports = () => mail.sent.filter((m) => m.subject.startsWith('[Báo cáo'));
  // Admin bật trên giao diện lúc 24/12 09:00: không gửi ngay báo cáo cũ (hôm qua, quý 3)
  assert.equal((await s.admin.post('/api/admin/settings', { report_daily: true, report_quarterly: true })).status, 200);
  await tick(app.db, app.channels);
  assert.equal(reports().length, 0, 'vừa bật thì chưa gửi báo cáo của kỳ cũ');
  at('2026-12-25T08:00:00');
  mail.failTimes(100); // máy chủ thư hỏng
  await tick(app.db, app.channels);
  assert.equal(reports().length, 0);
  mail.failTimes(0);
  at('2026-12-25T08:06:00'); // 5 phút sau thử lại
  await tick(app.db, app.channels);
  await tick(app.db, app.channels);
  const day = reports();
  assert.deepEqual(day.map((m) => m.to).sort(), ['Phạm Văn Dũng', 'Quản trị', 'Trần Thị Bình']);
  assert.match(day.find((m) => m.to === 'Quản trị').subject, /^\[Báo cáo Ngày 24\/12\/2026\] Toàn công ty: 3 task/);
  assert.match(day.find((m) => m.to === 'Phạm Văn Dũng').body, /Tổng số task: 0\n[\s\S]*chưa xong: 1/); // không có task hạn hôm qua nhưng còn 1 task trễ tồn

  at('2027-01-01T08:00:00');
  await tick(app.db, app.channels);
  await tick(app.db, app.channels);
  const q = reports().filter((m) => m.subject.includes('Quý 4/2026'));
  assert.deepEqual(q.map((m) => m.to).sort(), ['Phạm Văn Dũng', 'Quản trị', 'Trần Thị Bình']);
  assert.match(q.find((m) => m.to === 'Quản trị').body, /Tổng số task: 15\n/);
  assert.equal(q[0].attachments[0].filename, 'bao-cao-quy-2026-Q4.xlsx');
  const log = (await s.admin.get('/api/admin/notifications')).body.items.filter((n) => n.kind === 'report');
  assert.ok(log.length >= 6 && log.every((n) => n.status === 'sent'));
});
