// Xuất danh sách task ra Excel theo bộ lọc đang chọn. Các cột đầu giống file mẫu nhập, nên file xuất ra nhập lại được.
import ExcelJS from 'exceljs';
import { formatVN, nowVN } from '../time.js';
import { listAllTasks, STATUS_LABEL, REPEAT_LABEL } from './tasks.js';

export async function exportTasks(db, user, filter) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Task');
  ws.columns = [
    { header: 'Tên task', width: 40 },
    { header: 'Mô tả', width: 40 },
    { header: 'Phòng ban', width: 18 },
    { header: 'Người phụ trách', width: 22 },
    { header: 'Hạn', width: 18 },
    { header: 'Trạng thái', width: 14 },
    { header: 'Ngày hoàn thành', width: 18 },
    { header: 'Tình trạng hạn', width: 18 },
    { header: 'Lặp lại', width: 14 },
  ];
  ws.getRow(1).font = { bold: true };
  for (const t of listAllTasks(db, user, filter)) {
    const state = t.overdue ? (t.days_left < 0 ? `Trễ ${-t.days_left} ngày` : 'Trễ hạn hôm nay') : t.completed_late ? 'Xong trễ' : t.status === 'done' ? 'Xong đúng hạn' : t.due_soon ? 'Sắp đến hạn' : 'Còn hạn';
    ws.addRow([t.title, t.description, t.department_name, t.assignee_name || '', formatVN(t.due_at), STATUS_LABEL[t.status], formatVN(t.completed_at), state, t.repeat === 'none' ? '' : REPEAT_LABEL[t.repeat]]);
  }
  for (const col of [5, 7]) ws.getColumn(col).numFmt = '@';
  return { name: `danh-sach-task-${nowVN().slice(0, 10)}.xlsx`, data: Buffer.from(await wb.xlsx.writeBuffer()) };
}
