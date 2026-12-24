// Đặt lại mật khẩu khi quên (kể cả mật khẩu admin). Chạy trên chính máy chủ, trong thư mục phần mềm:
//     node dat-lai-mat-khau.js              -> liệt kê tài khoản
//     node dat-lai-mat-khau.js <tên đăng nhập>
// Phần mềm tạo một mật khẩu tạm, hiện đúng một lần ở đây; người dùng phải đổi ngay khi đăng nhập.
// Không cần tắt phần mềm đang chạy.
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openDb } from './src/db.js';
import { hashPassword, generateTempPassword, destroyUserSessions } from './src/auth.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const file = path.join(process.env.DATA_DIR || path.join(ROOT, 'data'), 'du-lieu.db');
if (!fs.existsSync(file)) {
  console.error(`Không thấy file dữ liệu: ${file}`);
  process.exit(1);
}
const db = openDb(file);
const username = (process.argv[2] || '').trim().toLowerCase();
const user = username && db.prepare('SELECT id, username, full_name, active FROM users WHERE lower(username) = ?').get(username);
if (!user) {
  console.log(username ? `Không có tài khoản "${username}". Các tài khoản hiện có:` : 'Cách dùng: node dat-lai-mat-khau.js <tên đăng nhập>\nCác tài khoản hiện có:');
  for (const u of db.prepare('SELECT username, full_name, role, active FROM users ORDER BY username').all()) {
    console.log(`  ${u.username}  —  ${u.full_name} (${u.role}${u.active ? '' : ', đã ngừng dùng'})`);
  }
  process.exit(username ? 1 : 0);
}
const temp = generateTempPassword();
db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, failed_attempts = 0, locked_until = NULL WHERE id = ?').run(hashPassword(temp), user.id);
destroyUserSessions(db, user.id); // đăng xuất mọi thiết bị đang dùng mật khẩu cũ
db.close();
console.log(`Đã đặt lại mật khẩu cho "${user.username}" (${user.full_name}).`);
console.log(`Mật khẩu tạm: ${temp}`);
console.log('Đăng nhập bằng mật khẩu tạm này; phần mềm sẽ yêu cầu đổi mật khẩu mới ngay.');
if (!user.active) console.log('LƯU Ý: tài khoản này đang ở trạng thái "ngừng dùng" nên vẫn chưa đăng nhập được. Nhờ một admin khác bật lại trong thẻ Người dùng.');
