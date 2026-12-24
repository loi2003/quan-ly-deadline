import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './src/db.js';
import { createApp } from './src/app.js';
import { createChannels } from './src/channels/index.js';
import { startScheduler } from './src/reminders.js';
import { startPoller } from './src/zaloLink.js';
import { startBackups } from './src/backup.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const PORT = Number(process.env.PORT) || 3000;

fs.mkdirSync(DATA_DIR, { recursive: true });
// Thư mục dữ liệu chứa mật khẩu SMTP, token Zalo và bản sao lưu: trên Linux/macOS chỉ cho tài khoản chạy phần mềm đọc.
// (Windows không dùng kiểu phân quyền này; xem README mục "Lưu ý an toàn".)
if (process.platform !== 'win32') fs.chmodSync(DATA_DIR, 0o700);
const db = openDb(path.join(DATA_DIR, 'du-lieu.db'));
const channels = createChannels();
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(DATA_DIR, 'sao-luu');
const app = createApp({ db, channels, backupDir: BACKUP_DIR });
startScheduler(db, channels); // nhắc hạn: kiểm tra mỗi 30 giây, gửi bù nếu máy vừa bật lại sau giờ gửi
startBackups(db, BACKUP_DIR); // mỗi ngày một bản sao lưu, giữ 14 bản
startPoller(db); // nhận mã liên kết từ Zalo (tự chờ nếu kênh Zalo chưa bật)

const server = http.createServer(app.handle);
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Phần mềm quản lý deadline đang chạy.`);
  console.log(`  Trên máy này:        http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) console.log(`  Máy khác trong mạng: http://${a.address}:${PORT}`);
  }
});
server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `Cổng ${PORT} đang được dùng. Hãy tắt chương trình đang chạy hoặc đổi cổng (biến PORT).` : e.message);
  process.exit(1);
});

// Lỗi bất ngờ ở tác vụ nền: ghi lại (không kèm dữ liệu) và chạy tiếp, không để cả phần mềm dừng.
process.on('unhandledRejection', (e) => console.error('[lỗi nền] ' + (e?.message || e)));

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
    server.closeAllConnections?.();
  });
}
