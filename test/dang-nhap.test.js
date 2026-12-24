import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, at } from './helpers.js';

let app, s;
before(async () => {
  at('2026-12-24T09:00:00');
  app = await startApp();
  s = await app.seed();
});
after(() => app.stop());

test('mật khẩu được băm, không lưu dạng rõ', () => {
  const rows = app.db.prepare('SELECT password_hash FROM users').all();
  for (const r of rows) {
    assert.match(r.password_hash, /^scrypt\$/);
    assert.ok(!r.password_hash.includes('matkhau123'));
  }
  const sess = app.db.prepare('SELECT token_hash FROM sessions').get();
  assert.match(sess.token_hash, /^[0-9a-f]{64}$/, 'phiên đăng nhập cũng chỉ lưu dạng băm');
});

test('mật khẩu tạm phải đổi ở lần đăng nhập đầu', async () => {
  const created = (await s.admin.post('/api/users', { username: 'nv.moi', full_name: 'Người Mới', role: 'staff', department_id: s.kt })).body;
  const c = app.client();
  const login = await c.login('nv.moi', created.temp_password);
  assert.equal(login.status, 200);
  assert.equal(login.body.user.must_change_password, true);
  // Chưa đổi mật khẩu thì không dùng được gì khác
  const blocked = await c.get('/api/tasks');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.code, 'MUST_CHANGE_PASSWORD');
  assert.equal((await c.post('/api/change-password', { current_password: created.temp_password, new_password: 'ngan' })).status, 400);
  assert.equal((await c.post('/api/change-password', { current_password: 'sai', new_password: 'matkhaumoi1' })).status, 400);
  assert.equal((await c.post('/api/change-password', { current_password: created.temp_password, new_password: 'matkhaumoi1' })).status, 200);
  assert.equal((await c.get('/api/tasks')).status, 200);
  // Mật khẩu tạm không còn dùng được
  assert.equal((await app.client().login('nv.moi', created.temp_password)).status, 401);
});

test('admin đặt lại mật khẩu: phiên cũ mất, phải đổi lại', async () => {
  const r = (await s.admin.post(`/api/users/${s.nvKD.id}/reset-password`)).body;
  assert.equal((await s.nvKD.get('/api/me')).status, 401);
  const c = app.client();
  assert.equal((await c.login('nv.kd', r.temp_password)).body.user.must_change_password, true);
});

test('sai mật khẩu 5 lần thì tài khoản bị khóa 15 phút', async () => {
  const c = app.client();
  for (let i = 0; i < 5; i++) assert.equal((await c.login('nv.kt2', 'sai-mat-khau')).status, 401);
  // Lúc này mật khẩu đúng cũng bị từ chối
  assert.equal((await c.login('nv.kt2')).status, 429);
  at('2026-12-24T09:14:00');
  assert.equal((await c.login('nv.kt2')).status, 429);
  at('2026-12-24T09:16:00');
  assert.equal((await c.login('nv.kt2')).status, 200);
  at('2026-12-24T09:00:00');
});

test('tên đăng nhập không tồn tại trả lời giống sai mật khẩu', async () => {
  const a = await app.client().login('khong.co.ai', 'x');
  const b = await app.client().login('tp.kt', 'x');
  assert.equal(a.status, 401);
  assert.deepEqual(a.body, b.body);
});

test('tạo admin đầu tiên chỉ làm được khi chưa có người dùng', async () => {
  const r = await app.client().post('/api/setup', { username: 'hacker', full_name: 'X', password: 'matkhau123' });
  assert.equal(r.status, 403);
  const fresh = await startApp();
  const c = fresh.client();
  assert.equal((await c.get('/api/setup-status')).body.needs_setup, true);
  assert.equal((await c.post('/api/setup', { username: 'sep', full_name: 'Sếp', password: 'matkhau123' })).status, 200);
  assert.equal((await c.get('/api/me')).body.user.role, 'admin');
  assert.equal((await c.get('/api/setup-status')).body.needs_setup, false);
  await fresh.stop();
  at('2026-12-24T09:00:00');
});
