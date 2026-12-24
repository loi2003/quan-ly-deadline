// Khôi phục dữ liệu từ một bản sao lưu. PHẢI TẮT phần mềm trước khi chạy.
//     node khoi-phuc.js                      -> liệt kê các bản sao lưu
//     node khoi-phuc.js sao-luu-2026-12-24.db   (hoặc đường dẫn đầy đủ tới một file sao lưu)
// Dữ liệu hiện tại không bị xóa: được giữ lại thành file "du-lieu-truoc-khi-khoi-phuc-....db" trong thư mục dữ liệu.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { listBackups } from './src/backup.js';
import { nowVN } from './src/time.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(DATA_DIR, 'sao-luu');
const PORT = Number(process.env.PORT) || 3000;
const current = path.join(DATA_DIR, 'du-lieu.db');
const stop = (msg) => {
  console.error(msg);
  process.exit(1);
};

const arg = process.argv[2];
if (!arg) {
  const list = listBackups(BACKUP_DIR);
  console.log(list.length ? `Các bản sao lưu trong ${BACKUP_DIR}:` : `Chưa có bản sao lưu nào trong ${BACKUP_DIR}`);
  for (const b of list) console.log(`  ${b.file}   (${Math.max(1, Math.round(b.size / 1024))} KB)`);
  if (list.length) console.log(`\nĐể khôi phục, TẮT phần mềm rồi chạy:  node khoi-phuc.js ${list[0].file}`);
  process.exit(0);
}

const source = fs.existsSync(arg) ? path.resolve(arg) : path.join(BACKUP_DIR, path.basename(arg));
if (!fs.existsSync(source)) stop(`Không thấy file sao lưu: ${arg}\nChạy "node khoi-phuc.js" (không kèm gì) để xem danh sách.`);
if (path.resolve(source) === path.resolve(current)) stop('File này chính là dữ liệu đang dùng, không phải bản sao lưu.');

// Phần mềm còn chạy thì dừng lại: chép đè lên dữ liệu đang mở sẽ làm hỏng dữ liệu.
const running = await fetch(`http://127.0.0.1:${PORT}/api/setup-status`, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false);
if (running) stop(`Phần mềm đang chạy ở cổng ${PORT}. Hãy TẮT phần mềm trước rồi chạy lại lệnh này.`);

// Kiểm tra bản sao lưu đọc được và đúng là dữ liệu của phần mềm này.
let info;
try {
  const db = new DatabaseSync(source, { readOnly: true });
  const ok = Object.values(db.prepare('PRAGMA quick_check').get())[0];
  if (ok !== 'ok') throw new Error('file bị hỏng');
  info = { users: db.prepare('SELECT COUNT(*) AS n FROM users').get().n, tasks: db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE deleted_at IS NULL').get().n };
  db.close();
} catch (e) {
  stop(`File sao lưu không dùng được (${e.message}). Hãy thử một bản khác.`);
}

fs.mkdirSync(DATA_DIR, { recursive: true });
if (fs.existsSync(current)) {
  // Gom dữ liệu hiện tại (kể cả phần còn nằm trong file -wal) vào một file giữ lại.
  const keep = path.join(DATA_DIR, `du-lieu-truoc-khi-khoi-phuc-${nowVN().replace(/[:T]/g, '-')}.db`);
  try {
    const db = new DatabaseSync(current);
    db.exec(`VACUUM INTO '${keep.replaceAll("'", "''")}'`);
    db.close();
  } catch {
    fs.copyFileSync(current, keep); // dữ liệu hiện tại đã hỏng: vẫn giữ nguyên file để xem lại sau
  }
  console.log(`Đã giữ lại dữ liệu hiện tại ở: ${keep}`);
}
for (const ext of ['', '-wal', '-shm']) fs.rmSync(current + ext, { force: true });
fs.copyFileSync(source, current);
console.log(`Đã khôi phục từ ${path.basename(source)}: ${info.users} người dùng, ${info.tasks} task.`);
console.log('Bây giờ hãy bật lại phần mềm.');
