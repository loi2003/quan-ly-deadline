// Test sao lưu và khôi phục, làm trong thư mục tạm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.js';
import { backupIfNeeded, backupNow, listBackups, KEEP } from '../src/backup.js';
import { setClock } from '../src/time.js';
import { at } from './helpers.js';

const ROOT = path.join(import.meta.dirname, '..');
const count = (file) => { const d = new DatabaseSync(file, { readOnly: true }); const n = d.prepare('SELECT COUNT(*) AS n FROM departments').get().n; d.close(); return n; };

test('sao lưu mỗi ngày một bản, giữ 14 bản, bản sao lưu mở lại được; khôi phục đưa dữ liệu về đúng ngày đó', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qld thu '));
  const backups = path.join(dir, 'sao-luu');
  try {
    const db = openDb(path.join(dir, 'du-lieu.db'));
    const addDept = (name) => db.prepare("INSERT INTO departments(name, name_key, created_at) VALUES(?, ?, '2027-01-01T00:00:00')").run(name, name);
    fs.mkdirSync(backups);
    fs.writeFileSync(path.join(backups, 'ghi-chu.txt'), 'file khác không được đụng tới');
    for (let d = 1; d <= 20; d++) {
      at(`2027-01-${String(d).padStart(2, '0')}T09:00:00`);
      addDept('Phòng ' + d);
      assert.equal(backupIfNeeded(db, backups), `sao-luu-2027-01-${String(d).padStart(2, '0')}.db`);
      assert.equal(backupIfNeeded(db, backups), null, 'cùng ngày không tạo bản thứ hai');
    }
    const list = listBackups(backups);
    assert.equal(list.length, KEEP);
    assert.equal(list[0].file, 'sao-luu-2027-01-20.db');
    assert.equal(list.at(-1).file, 'sao-luu-2027-01-07.db');
    assert.ok(fs.existsSync(path.join(backups, 'ghi-chu.txt')));
    assert.equal(count(path.join(backups, 'sao-luu-2027-01-10.db')), 10);
    // "Sao lưu ngay" trong ngày ghi đè bản hôm nay bằng dữ liệu mới nhất
    addDept('Phòng thêm');
    backupNow(db, backups);
    assert.equal(count(path.join(backups, 'sao-luu-2027-01-20.db')), 21);
    assert.equal(listBackups(backups).length, KEEP);
    db.close();

    // Khôi phục về bản ngày 10 bằng đúng lệnh ghi trong README
    const env = { ...process.env, DATA_DIR: dir, PORT: '39999' };
    const run = (...args) => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'khoi-phuc.js'), ...args], { env, encoding: 'utf8' });
    assert.match(run(), /sao-luu-2027-01-20\.db/);
    assert.match(run('sao-luu-2027-01-10.db'), /Đã khôi phục từ sao-luu-2027-01-10\.db/);
    assert.equal(count(path.join(dir, 'du-lieu.db')), 10);
    const kept = fs.readdirSync(dir).filter((f) => f.startsWith('du-lieu-truoc-khi-khoi-phuc-'));
    assert.equal(kept.length, 1);
    assert.equal(count(path.join(dir, kept[0])), 21, 'dữ liệu trước khi khôi phục vẫn được giữ lại');
    assert.throws(() => run('khong-co.db'), /Không thấy file sao lưu/);
    fs.writeFileSync(path.join(backups, 'sao-luu-2027-01-19.db'), 'hỏng');
    assert.throws(() => run('sao-luu-2027-01-19.db'), /không dùng được/);
    assert.equal(count(path.join(dir, 'du-lieu.db')), 10, 'bản sao lưu hỏng không được ghi đè lên dữ liệu');
  } finally {
    setClock();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
