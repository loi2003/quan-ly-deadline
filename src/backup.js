// Tự sao lưu dữ liệu mỗi ngày, giữ 14 bản gần nhất.
// Mỗi bản là một file SQLite đầy đủ (sao-luu-NGÀY.db) tạo bằng lệnh VACUUM INTO: an toàn cả khi phần mềm đang chạy.
// Không có giờ cố định: lần kiểm tra đầu tiên trong ngày (khi khởi động và mỗi 30 phút) thấy chưa có bản hôm nay thì tạo,
// nên máy tắt ban đêm cũng không bị lỡ.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { todayVN, nowVN } from './time.js';

export const KEEP = 14;
const NAME = /^sao-luu-\d{4}-\d{2}-\d{2}\.db$/;
export const backupStatus = { error: null, last_at: null };

export function listBackups(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => NAME.test(f))
    .sort()
    .reverse()
    .map((f) => ({ file: f, date: f.slice(8, 18), size: fs.statSync(path.join(dir, f)).size }));
}

/** Tạo (hoặc ghi đè) bản sao lưu của hôm nay, kiểm tra bản vừa tạo, rồi xóa các bản cũ quá 14 bản. */
export function backupNow(db, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `sao-luu-${todayVN()}.db`);
  const tmp = file + '.tam';
  fs.rmSync(tmp, { force: true });
  db.exec(`VACUUM INTO '${tmp.replaceAll("'", "''")}'`);
  // Mở thử bản vừa tạo: hỏng thì báo lỗi ngay chứ không để đến lúc cần mới biết.
  const check = new DatabaseSync(tmp, { readOnly: true });
  try {
    const ok = check.prepare('PRAGMA quick_check').get();
    if (Object.values(ok)[0] !== 'ok') throw new Error('Bản sao lưu vừa tạo bị hỏng');
  } finally {
    check.close();
  }
  fs.renameSync(tmp, file);
  for (const old of listBackups(dir).slice(KEEP)) fs.rmSync(path.join(dir, old.file), { force: true });
  backupStatus.error = null;
  backupStatus.last_at = nowVN();
  return path.basename(file);
}

/** Hôm nay chưa có bản sao lưu thì tạo. Trả về tên file nếu vừa tạo. */
export function backupIfNeeded(db, dir) {
  if (fs.existsSync(path.join(dir, `sao-luu-${todayVN()}.db`))) return null;
  return backupNow(db, dir);
}

export function startBackups(db, dir, intervalMs = 30 * 60000) {
  const run = () => {
    try {
      const made = backupIfNeeded(db, dir);
      if (made) console.log(`[sao lưu] Đã tạo ${made}`);
    } catch (e) {
      backupStatus.error = String(e?.message || e);
      console.error('[sao lưu] Lỗi: ' + backupStatus.error);
    }
  };
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
