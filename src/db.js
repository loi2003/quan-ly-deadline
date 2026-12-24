import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = [
  `
  CREATE TABLE departments (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL UNIQUE,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    email TEXT,
    role TEXT NOT NULL CHECK (role IN ('admin','manager','staff')),
    department_id INTEGER REFERENCES departments(id),
    password_hash TEXT NOT NULL,
    must_change_password INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE tasks (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    search_text TEXT NOT NULL DEFAULT '',
    department_id INTEGER NOT NULL REFERENCES departments(id),
    assignee_id INTEGER REFERENCES users(id),
    due_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','doing','done')),
    completed_at TEXT,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE INDEX idx_tasks_dept ON tasks(department_id, due_at);
  CREATE INDEX idx_tasks_assignee ON tasks(assignee_id, due_at);
  CREATE TABLE task_history (
    id INTEGER PRIMARY KEY,
    task_id INTEGER NOT NULL REFERENCES tasks(id),
    user_id INTEGER REFERENCES users(id),
    at TEXT NOT NULL,
    action TEXT NOT NULL,
    changes TEXT NOT NULL DEFAULT '[]'
  );
  CREATE INDEX idx_history_task ON task_history(task_id, id);
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // Phần nhắc hạn: liên kết Zalo, nhật ký gửi, đánh dấu ngày đã lập danh sách gửi
  `
  ALTER TABLE users ADD COLUMN zalo_chat_id TEXT;
  CREATE TABLE zalo_link_codes (
    code TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
    expires_at TEXT NOT NULL
  );
  CREATE TABLE reminder_runs (
    date TEXT PRIMARY KEY,
    planned_at TEXT NOT NULL
  );
  CREATE TABLE notifications (
    id INTEGER PRIMARY KEY,
    dedupe_key TEXT UNIQUE,          -- "loại|ngày|người|kênh": cơ sở dữ liệu tự chặn gửi trùng
    date TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id),
    channel TEXT NOT NULL,
    kind TEXT NOT NULL,              -- reminder | test | report
    status TEXT NOT NULL,            -- pending | sending | retry | sent | failed
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    task_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    sent_at TEXT,
    next_retry_at TEXT
  );
  CREATE INDEX idx_notif_date ON notifications(date, status);
  `,
  // Phần báo cáo: đánh dấu kỳ nào đã lập email báo cáo; payload = thông tin để tạo lại file đính kèm khi gửi
  `
  CREATE TABLE report_runs (
    key TEXT PRIMARY KEY,            -- "day|2026-12-23", "month|2026-11", "quarter|2026-Q3"
    planned_at TEXT NOT NULL
  );
  ALTER TABLE notifications ADD COLUMN payload TEXT;
  `,
  // Task lặp lại: repeat = none | weekly | monthly | quarterly | yearly; repeat_day = ngày trong tháng gốc
  // (để hạn ngày 31 không bị trôi dần về 28); repeat_spawned = đã tạo kỳ kế tiếp chưa (chống tạo hai lần).
  `
  ALTER TABLE tasks ADD COLUMN repeat TEXT NOT NULL DEFAULT 'none';
  ALTER TABLE tasks ADD COLUMN repeat_day INTEGER;
  ALTER TABLE tasks ADD COLUMN repeat_spawned INTEGER NOT NULL DEFAULT 0;
  `,
  // Mỗi phòng ban có thể có bot Zalo riêng (mỗi bot miễn phí: 50 người, 3.000 tin/tháng). Phòng chưa có bot riêng
  // và admin dùng "bot chung" (token trong bảng settings). users.zalo_bot ghi người đó đã liên kết với bot nào:
  // 'g' = bot chung, 'd<id phòng>' = bot của phòng.
  `
  ALTER TABLE departments ADD COLUMN zalo_token TEXT NOT NULL DEFAULT '';
  ALTER TABLE departments ADD COLUMN zalo_bot_name TEXT NOT NULL DEFAULT '';
  ALTER TABLE departments ADD COLUMN zalo_bot_link TEXT NOT NULL DEFAULT '';
  ALTER TABLE users ADD COLUMN zalo_bot TEXT;
  UPDATE users SET zalo_bot = 'g' WHERE zalo_chat_id IS NOT NULL;
  `,
  // Bot của phòng do trưởng phòng tự kích hoạt bằng Zalo của mình: ghi lại ai kích hoạt, để khi người đó nghỉ thì bot tự tắt.
  `
  ALTER TABLE departments ADD COLUMN zalo_bot_owner INTEGER REFERENCES users(id);
  `,
];

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  let version = db.prepare('PRAGMA user_version').get().user_version;
  while (version < MIGRATIONS.length) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[version]);
      version += 1;
      db.exec(`PRAGMA user_version = ${version}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  return db;
}

/** Chạy fn trong một giao dịch; lỗi thì hoàn tác toàn bộ. */
export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

const DEFAULTS = {
  due_soon_days: '3', // "sắp đến hạn" = còn tối đa bấy nhiêu ngày
  default_due_time: '17:00', // giờ hạn mặc định khi Excel chỉ ghi ngày
  reminder_days: '7,5,3,1', // nhắc khi còn bấy nhiêu ngày
  send_time: '08:00',
  send_weekends: '1',
  app_url: '', // địa chỉ phần mềm để chèn vào tin nhắn
  email_enabled: '0',
  smtp_host: '',
  smtp_port: '587',
  smtp_security: 'starttls', // starttls | ssl | none
  smtp_user: '',
  smtp_pass: '',
  smtp_from: '',
  smtp_allow_selfsigned: '0',
  zalo_enabled: '0',
  zalo_token: '',
  zalo_bot_name: '',
  zalo_bot_link: '', // đường dẫn tới bot để người dùng bấm vào
  report_daily: '0', // tự gửi email báo cáo ngày / tháng / quý cho trưởng phòng và admin
  report_monthly: '0',
  report_quarterly: '0',
  notify_assign: '1', // báo ngay khi được giao việc hoặc đổi hạn
  notify_comment: '1', // báo ngay khi có ghi chú mới
};

export function getSetting(db, key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : DEFAULTS[key];
}

export function setSetting(db, key, value) {
  db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
}

/** Bỏ dấu, viết thường — để tìm kiếm và so khớp tên tiếng Việt. */
export function normalizeText(s) {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}
