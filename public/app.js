// Giao diện một trang, JavaScript thuần. Mọi quyền đều do máy chủ kiểm tra; ở đây chỉ ẩn/hiện cho gọn.
const $app = document.getElementById('app');
const state = { me: null, deptName: null, defaultDueTime: '17:00', departments: [], users: [] };
const ROLE = { admin: 'Admin', manager: 'Trưởng phòng', staff: 'Nhân viên' };
const STATUS = { todo: 'Chưa làm', doing: 'Đang làm', done: 'Hoàn thành' };
const REPEAT = { none: 'Không lặp lại', weekly: 'Hằng tuần', monthly: 'Hằng tháng', quarterly: 'Hằng quý', yearly: 'Hằng năm' };
const isAdmin = () => state.me.role === 'admin';
const canManage = () => state.me.role !== 'staff';

// ---------- Tiện ích ----------

/** Tạo phần tử DOM; chữ luôn được chèn dạng text nên không lo chèn mã độc. */
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}

const ICONS = {
  tasks: 'M9 11l3 3L22 4 M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11',
  overview: 'M5 4h14a2 2 0 012 2v14a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2z M3 10h18 M8 2v4 M16 2v4',
  import: 'M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4 M17 8l-5-5-5 5 M12 3v12',
  reports: 'M18 20V10 M12 20V4 M6 20v-6',
  reminders: 'M4 21v-7 M4 10V3 M12 21v-9 M12 8V3 M20 21v-5 M20 12V3 M1 14h6 M9 8h6 M17 16h6',
  users: 'M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2 M9 11a4 4 0 100-8 4 4 0 000 8z M23 21v-2a4 4 0 00-3-3.87 M16 3.13a4 4 0 010 7.75',
  departments: 'M3 3h7v7H3z M14 3h7v7h-7z M14 14h7v7h-7z M3 14h7v7H3z',
  account: 'M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2 M12 11a4 4 0 100-8 4 4 0 000 8z',
  more: 'M5 12h.01 M12 12h.01 M19 12h.01',
  logout: 'M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4 M16 17l5-5-5-5 M21 12H9',
  clock: 'M12 22a10 10 0 100-20 10 10 0 000 20z M12 6v6l4 2',
};
/** Biểu tượng nét mảnh 24x24 (vẽ bằng SVG, không cần file ảnh hay thư viện). */
function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': name === 'more' ? 3 : 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'icon' })) svg.setAttribute(k, v);
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}
const initials = (name) => String(name || '?').trim().split(/\s+/).slice(-2).map((w) => w[0]).join('').toUpperCase();
const brand = () => h('div', { class: 'brand' }, h('span', { class: 'logo' }, icon('clock')), h('span', {}, 'Quản lý deadline'));

class ApiError extends Error {}

async function api(method, url, body) {
  const raw = body instanceof ArrayBuffer;
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: method === 'GET' ? {} : { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' },
      body: method === 'GET' ? undefined : raw ? body : JSON.stringify(body ?? {}),
    });
  } catch {
    throw new ApiError('Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.');
  }
  const data = await res.json().catch(() => null);
  if (res.ok) return data;
  if (data?.code === 'UNAUTHENTICATED' && state.me) {
    state.me = null;
    renderLogin('Phiên đăng nhập đã hết. Vui lòng đăng nhập lại.');
  } else if (data?.code === 'MUST_CHANGE_PASSWORD') renderForceChange();
  throw new ApiError(data?.error || 'Có lỗi xảy ra. Vui lòng thử lại.');
}

let toastTimer;
function toast(msg, bad = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = ''), bad ? 5000 : 2500);
}

const fmt = (s) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)} ${s.slice(11, 16)}` : '');
const formData = (form) => Object.fromEntries(new FormData(form));

/** Gắn xử lý gửi form: khóa nút khi đang gửi, hiện lỗi ngay trong form. */
function onSubmit(form, fn) {
  const err = h('div', { class: 'error hidden', role: 'alert' });
  form.prepend(err);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    err.classList.add('hidden');
    try {
      await fn(formData(form), form);
    } catch (ex) {
      if (!(ex instanceof ApiError)) console.error(ex);
      err.textContent = ex instanceof ApiError ? ex.message : 'Có lỗi xảy ra. Vui lòng thử lại.';
      err.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  });
  return form;
}

const field = (label, input) => h('label', {}, label, input);
const options = (list, selected, empty) => [
  empty !== undefined && h('option', { value: '' }, empty),
  ...list.map(([v, text]) => h('option', { value: v, selected: String(v) === String(selected ?? '') }, text)),
];

function openDialog(title, build) {
  const dlg = h('dialog');
  const close = () => dlg.close();
  dlg.append(
    h('div', { class: 'head' }, h('h2', {}, title), h('button', { type: 'button', onclick: close, 'aria-label': 'Đóng' }, '✕')),
    h('div', { class: 'body' }, build(close)),
  );
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

/** Hiện mật khẩu tạm đúng một lần cho admin. */
function showSecret(title, username, secret) {
  openDialog(title, (close) => [
    h('p', {}, 'Tên đăng nhập: ', h('b', {}, username)),
    h('p', {}, 'Mật khẩu tạm (chỉ hiện một lần này):'),
    h('div', { class: 'secret' }, secret),
    h('p', { class: 'muted small' }, 'Hãy chép và gửi riêng cho người dùng. Họ sẽ phải đổi mật khẩu ngay lần đăng nhập đầu.'),
    h('div', { class: 'foot' }, h('button', { class: 'primary', type: 'button', onclick: close }, 'Tôi đã chép xong')),
  ]);
}

// ---------- Khởi động, đăng nhập ----------

async function boot() {
  try {
    const setup = await api('GET', '/api/setup-status');
    if (setup.needs_setup) return renderSetup(setup.on_server);
    const res = await fetch('/api/me');
    if (res.status === 401) return renderLogin();
    await enter(await res.json());
  } catch (e) {
    $app.replaceChildren(h('p', { class: 'center error' }, e.message || 'Không tải được phần mềm.'), h('p', { class: 'center' }, h('button', { onclick: boot }, 'Thử lại')));
  }
}

async function enter(me) {
  state.me = me.user;
  state.deptName = me.department_name;
  state.defaultDueTime = me.default_due_time;
  if (state.me.must_change_password) return renderForceChange();
  await loadMeta();
  renderShell();
}

async function loadMeta() {
  state.departments = await api('GET', '/api/departments');
  state.users = canManage() ? await api('GET', '/api/users') : [];
}

function renderSetup(onServer) {
  const form = onSubmit(
    h('form', { class: 'card' },
      h('p', {}, 'Đây là lần chạy đầu tiên. Hãy tạo tài khoản admin.'),
      field('Họ tên', h('input', { name: 'full_name', required: true, autocomplete: 'name' })),
      field('Tên đăng nhập', h('input', { name: 'username', required: true, autocapitalize: 'none', autocomplete: 'username', placeholder: 'ví dụ: admin' })),
      field('Email (để nhận thông báo)', h('input', { name: 'email', type: 'email', autocomplete: 'email' })),
      field('Mật khẩu (ít nhất 8 ký tự)', h('input', { name: 'password', type: 'password', required: true, minlength: 8, autocomplete: 'new-password' })),
      h('button', { class: 'primary', type: 'submit' }, 'Tạo admin và bắt đầu'),
    ),
    async (d) => {
      await api('POST', '/api/setup', d);
      await boot();
    },
  );
  $app.replaceChildren(
    h('div', { class: 'auth' }, brand(), h('h1', {}, 'Cài đặt lần đầu'),
      onServer ? form : h('div', { class: 'card notice' }, 'Phần mềm chưa được cài đặt xong. Người cài đặt cần mở http://localhost:3000 trên chính máy chủ để tạo tài khoản admin.')),
  );
}

function renderLogin(message) {
  const form = onSubmit(
    h('form', { class: 'card' },
      message && h('div', { class: 'notice' }, message),
      field('Tên đăng nhập', h('input', { name: 'username', required: true, autocapitalize: 'none', autocomplete: 'username' })),
      field('Mật khẩu', h('input', { name: 'password', type: 'password', required: true, autocomplete: 'current-password' })),
      h('button', { class: 'primary', type: 'submit' }, 'Vào phần mềm'),
      h('p', { class: 'muted small', style: null }, 'Quên mật khẩu? Liên hệ admin để được cấp lại.'),
    ),
    async (d) => {
      await api('POST', '/api/login', d);
      await boot();
    },
  );
  $app.replaceChildren(h('div', { class: 'auth' }, brand(), h('h1', {}, 'Đăng nhập'), form));
}

function passwordForm(after) {
  return onSubmit(
    h('form', {},
      field('Mật khẩu hiện tại', h('input', { name: 'current_password', type: 'password', required: true, autocomplete: 'current-password' })),
      field('Mật khẩu mới (ít nhất 8 ký tự)', h('input', { name: 'new_password', type: 'password', required: true, minlength: 8, autocomplete: 'new-password' })),
      field('Nhập lại mật khẩu mới', h('input', { name: 'again', type: 'password', required: true, autocomplete: 'new-password' })),
      h('button', { class: 'primary', type: 'submit' }, 'Đổi mật khẩu'),
    ),
    async (d) => {
      if (d.new_password !== d.again) throw new ApiError('Hai lần nhập mật khẩu mới không giống nhau');
      await api('POST', '/api/change-password', d);
      await after();
    },
  );
}

function renderForceChange() {
  $app.replaceChildren(
    h('div', { class: 'auth' }, brand(), h('h1', {}, 'Đổi mật khẩu'),
      h('div', { class: 'card' }, h('div', { class: 'notice' }, 'Bạn đang dùng mật khẩu tạm. Hãy đặt mật khẩu của riêng bạn để tiếp tục.'),
        passwordForm(async () => { toast('Đã đổi mật khẩu'); await boot(); })),
      h('p', { class: 'center' }, h('button', { class: 'link', onclick: logout }, 'Đăng xuất'))),
  );
}

async function logout() {
  await api('POST', '/api/logout').catch(() => {});
  state.me = null;
  location.hash = '';
  renderLogin();
}

// ---------- Khung chính ----------

const VIEWS = [
  { id: 'tasks', label: 'Task', title: 'Công việc', sub: 'Task trễ hạn và sắp đến hạn luôn nằm trên cùng.', show: () => true, render: viewTasks },
  { id: 'overview', label: 'Tổng quan', title: 'Tổng quan tuần', sub: 'Việc đang trễ và việc đến hạn từng ngày.', show: () => true, render: viewOverview },
  { id: 'import', label: 'Nhập Excel', title: 'Nhập task từ Excel', sub: 'Xem trước, sửa lỗi từng dòng rồi mới lưu.', show: canManage, render: viewImport },
  { id: 'reports', label: 'Báo cáo', title: 'Báo cáo', sub: 'Theo ngày, tháng, quý cho từng phòng và từng người.', show: canManage, render: viewReports },
  { id: 'reminders', label: 'Cài đặt', title: 'Cài đặt', sub: 'Nhắc hạn, email, Zalo, báo cáo tự động và sao lưu.', show: isAdmin, render: viewReminders },
  { id: 'users', label: 'Người dùng', title: 'Người dùng', sub: 'Thêm, sửa, ngừng dùng tài khoản và cấp lại mật khẩu.', show: isAdmin, render: viewUsers },
  { id: 'departments', label: 'Phòng ban', title: 'Phòng ban', sub: 'Thêm, đổi tên hoặc ngừng dùng phòng ban.', show: isAdmin, render: viewDepartments },
  { id: 'account', label: 'Tài khoản', title: 'Tài khoản', sub: 'Thông tin của bạn, mật khẩu và liên kết Zalo.', show: () => true, render: viewAccount },
];
const MOBILE_SLOTS = 5; // số mục vừa một hàng ở thanh dưới đáy trên điện thoại
let $main;
/** Thay nội dung trang; bỏ qua các phần tử rỗng (false/null). */
const show = (...kids) => $main.replaceChildren(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false));

function renderShell() {
  $main = h('main');
  const role = `${ROLE[state.me.role]}${state.deptName ? ' · ' + state.deptName : ''}`;
  $app.replaceChildren(
    h('div', { class: 'shell' },
      h('aside', { class: 'side' },
        brand(),
        h('nav', { class: 'tabs', id: 'tabs', 'aria-label': 'Điều hướng' }),
        h('div', { class: 'me' },
          h('span', { class: 'avatar' }, initials(state.me.full_name)),
          h('div', { class: 'who' }, h('b', {}, state.me.full_name), h('span', {}, role)),
          h('button', { class: 'ghost', 'aria-label': 'Đăng xuất khỏi phần mềm', title: 'Đăng xuất', onclick: logout }, icon('logout')))),
      h('div', { class: 'content' },
        h('header', { class: 'topbar' }, brand(), h('a', { class: 'avatar', href: '#/account', 'aria-label': 'Tài khoản của tôi', title: `${state.me.full_name} — ${role}` }, initials(state.me.full_name))),
        h('div', { id: 'alerts' }),
        h('div', { class: 'page-head', id: 'page-head' }),
        $main)),
  );
  route();
}

function route() {
  if (!state.me || !$main) return;
  const id = location.hash.replace('#/', '') || 'tasks';
  const visible = VIEWS.filter((v) => v.show());
  const view = visible.find((v) => v.id === id) || VIEWS[0];
  const nav = document.getElementById('tabs');
  const many = visible.length > MOBILE_SLOTS;
  nav.className = 'tabs' + (many ? ' many' : '');
  nav.replaceChildren(...[
    ...visible.map((v) => h('a', { href: '#/' + v.id, class: v === view ? 'active' : null, 'aria-current': v === view ? 'page' : null }, icon(v.id), h('span', {}, v.label))),
    // Điện thoại: quá 5 mục thì 4 mục đầu nằm trên thanh, phần còn lại mở bằng nút "Thêm".
    many && h('button', { class: 'more' + (visible.indexOf(view) >= MOBILE_SLOTS - 1 ? ' active' : ''), type: 'button', 'aria-label': 'Mở thêm các mục khác', onclick: () => nav.classList.toggle('open') }, icon('more'), h('span', {}, 'Thêm')),
  ].filter(Boolean));
  document.getElementById('page-head').replaceChildren(h('h1', {}, view.title), h('p', {}, view.sub));
  document.title = `${view.title} — Quản lý deadline`;
  window.scrollTo(0, 0);
  show(h('p', { class: 'center muted' }, 'Đang tải…'));
  if (isAdmin()) {
    // Admin thấy cảnh báo ở mọi trang, không cần mở thẻ Cài đặt mới biết.
    api('GET', '/api/admin/alerts').then(({ alerts }) => {
      const bar = document.getElementById('alerts');
      bar.replaceChildren(...(alerts.length ? [h('a', { href: '#/reminders' }, '⚠ ' + alerts.join(' · ') + ' — xem trong Cài đặt')] : []));
    }).catch(() => {});
  }
  view.render().catch((e) => show(h('div', { class: 'error' }, e.message)));
}
window.addEventListener('hashchange', route);

// ---------- Task ----------

const filter = { q: '', department_id: '', assignee_id: '', status: 'open' };
let shown = 50;

function taskBadges(t) {
  const out = [];
  if (t.overdue) out.push(h('span', { class: 'badge overdue' }, t.days_left < 0 ? `Trễ ${-t.days_left} ngày` : 'Trễ hạn hôm nay'));
  else if (t.due_soon) out.push(h('span', { class: 'badge soon' }, t.days_left <= 0 ? 'Hạn hôm nay' : `Còn ${t.days_left} ngày`));
  out.push(h('span', { class: 'badge ' + t.status }, STATUS[t.status]));
  if (t.completed_late) out.push(h('span', { class: 'badge late' }, 'Xong trễ'));
  if (t.repeat && t.repeat !== 'none') out.push(h('span', { class: 'badge repeat' }, '↻ ' + REPEAT[t.repeat]));
  return out;
}

async function viewTasks() {
  const params = new URLSearchParams({ ...filter, limit: shown });
  const data = await api('GET', '/api/tasks?' + params);
  const setFilter = (patch) => { Object.assign(filter, patch); shown = 50; viewTasks().catch((e) => toast(e.message, true)); };
  const chip = (cls, status, n, label) =>
    h('button', { class: `chip ${cls} ${filter.status === status ? 'on' : ''}`, onclick: () => setFilter({ status: filter.status === status ? '' : status }) }, h('b', {}, n), h('span', {}, label));

  let timer;
  const search = h('input', { type: 'search', placeholder: 'Tìm theo tên, mô tả…', value: filter.q, 'aria-label': 'Từ khóa',
    oninput: (e) => { clearTimeout(timer); timer = setTimeout(() => setFilter({ q: e.target.value }), 350); } });
  const people = state.users.filter((u) => u.active !== 0 && u.department_id && (!filter.department_id || String(u.department_id) === filter.department_id));

  show(
    h('div', { class: 'chips' },
      chip('overdue', 'overdue', data.summary.overdue, 'Trễ hạn'),
      chip('soon', 'due_soon', data.summary.due_soon, 'Sắp đến hạn'),
      chip('', 'open', data.summary.open, 'Chưa xong')),
    h('div', { class: 'filters' },
      search,
      isAdmin() && h('select', { 'aria-label': 'Phòng ban', onchange: (e) => setFilter({ department_id: e.target.value, assignee_id: '' }) },
        options(state.departments.map((d) => [d.id, d.name]), filter.department_id, 'Tất cả phòng')),
      canManage() && h('select', { 'aria-label': 'Người phụ trách', onchange: (e) => setFilter({ assignee_id: e.target.value }) },
        options([['none', '(Chưa giao)'], ...people.map((u) => [u.id, u.full_name])], filter.assignee_id, 'Tất cả mọi người')),
      h('select', { 'aria-label': 'Trạng thái', onchange: (e) => setFilter({ status: e.target.value }) },
        options([['open', 'Chưa xong'], ['overdue', 'Trễ hạn'], ['due_soon', 'Sắp đến hạn'], ['todo', 'Chưa làm'], ['doing', 'Đang làm'], ['done', 'Hoàn thành']], filter.status, 'Tất cả trạng thái'))),
    h('div', { class: 'row between', style: null },
      h('span', { class: 'muted small' }, `${data.total} task`, data.total > 0 && [' · ', h('a', { href: '/api/tasks/export?' + new URLSearchParams(filter), download: '' }, 'Xuất Excel')]),
      canManage() && h('button', { class: 'primary fab', onclick: () => taskForm(null) }, '＋ Thêm task')),
    h('div', { style: null, id: 'task-list' },
      data.items.length
        ? data.items.map((t) =>
            h('button', { class: `card task ${t.overdue ? 'overdue' : t.due_soon ? 'soon' : ''} ${t.status}`, onclick: () => openTask(t.id) },
              h('span', { class: 'title' }, t.title),
              h('span', { class: 'meta' }, ...taskBadges(t), h('span', { class: 'due' }, 'Hạn ' + fmt(t.due_at)),
                canManage() && h('span', {}, t.assignee_name || 'Chưa giao'), isAdmin() && h('span', {}, t.department_name))))
        : h('p', { class: 'center muted' }, filter.q || filter.assignee_id || filter.department_id || !['', 'open'].includes(filter.status) ? 'Không có task nào khớp bộ lọc.' : filter.status ? 'Không có task nào chưa xong.' : 'Chưa có task nào.')),
    data.total > data.items.length && h('p', { class: 'center' }, h('button', { onclick: () => { shown += 50; viewTasks(); } }, 'Xem thêm')),
  );
  document.getElementById('task-list').style.marginTop = '.75rem';
  if (document.activeElement === document.body && filter.q) { search.focus(); search.setSelectionRange(filter.q.length, filter.q.length); }
}

const refreshTasks = () => {
  const id = location.hash.replace('#/', '') || 'tasks';
  if (id === 'tasks') viewTasks().catch(() => {});
  else if (id === 'overview') viewOverview().catch(() => {});
};

// ---------- Tổng quan theo tuần ----------

const ov = { date: '', department_id: '' };
const WEEKDAY = ['Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy', 'Chủ nhật'];
const dm = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

async function viewOverview() {
  const qs = new URLSearchParams({ ...(ov.date ? { date: ov.date } : {}), ...(ov.department_id ? { department_id: ov.department_id } : {}) }).toString();
  const r = await api('GET', '/api/overview?' + qs);
  const go = (patch) => { Object.assign(ov, patch); viewOverview().catch((e) => toast(e.message, true)); };
  const day = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
  const item = (t, withDate) => h('button', { class: `task mini ${t.overdue ? 'overdue' : t.due_soon ? 'soon' : ''} ${t.status}`, onclick: () => openTask(t.id) },
    h('span', { class: 'title' }, t.title),
    h('span', { class: 'meta' }, ...taskBadges(t), h('span', { class: 'due' }, withDate ? 'Hạn ' + fmt(t.due_at) : t.due_at.slice(11, 16)),
      canManage() && h('span', {}, t.assignee_name || 'Chưa giao'), isAdmin() && h('span', {}, t.department_name)));
  const thisWeek = r.today >= r.from && r.today <= r.to;
  show(
    h('div', { class: 'card' },
      h('div', { class: 'row between nowrap' },
        h('button', { 'aria-label': 'Tuần trước', onclick: () => go({ date: day(r.from, -7) }) }, '◀ Trước'),
        h('b', {}, `Tuần ${dm(r.from)} – ${dm(r.to)}/${r.to.slice(0, 4)}`),
        h('button', { 'aria-label': 'Tuần sau', onclick: () => go({ date: day(r.from, 7) }) }, 'Sau ▶')),
      h('div', { class: 'row mt' },
        !thisWeek && h('button', { onclick: () => go({ date: '' }) }, 'Về tuần này'),
        isAdmin() && h('select', { class: 'grow', 'aria-label': 'Phòng ban', onchange: (e) => go({ department_id: e.target.value }) }, options(state.departments.map((d) => [d.id, d.name]), ov.department_id, 'Tất cả phòng ban')))),
    h('div', { class: 'card' },
      h('h2', {}, `Đang trễ hạn (${r.overdue.length})`),
      r.overdue.length ? r.overdue.map((t) => item(t, true)) : h('p', { class: 'muted' }, 'Không có task nào trễ hạn.')),
    canManage() && r.people.length > 0 && h('div', { class: 'card' },
      h('h2', {}, 'Theo người'),
      h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Người phụ trách'), isAdmin() && h('th', {}, 'Phòng ban'), h('th', { class: 'num' }, 'Đang trễ'), h('th', { class: 'num' }, 'Đến hạn tuần này'), h('th', { class: 'num' }, 'Đã xong trong tuần'))),
        h('tbody', {}, r.people.map((p) => h('tr', { class: p.overdue ? 'bad' : null },
          h('td', {}, p.name), isAdmin() && h('td', {}, p.department_name), h('td', { class: 'num' }, String(p.overdue)), h('td', { class: 'num' }, String(p.due_week)), h('td', { class: 'num' }, String(p.done_week)))))))),
    h('div', { class: 'week' }, r.days.map((d, i) =>
      h('div', { class: 'card day' + (d.date === r.today ? ' today' : '') },
        h('h3', {}, `${WEEKDAY[i]} ${dm(d.date)}`, d.date === r.today && h('span', { class: 'badge doing' }, 'Hôm nay'), d.tasks.length > 0 && h('span', { class: 'muted small' }, ` ${d.tasks.length} task`)),
        d.tasks.length ? d.tasks.map((t) => item(t, false)) : h('p', { class: 'muted small' }, 'Không có task đến hạn.')))),
  );
}

function historyList(history) {
  const what = { create: 'đã tạo task', import: 'đã nhập task từ Excel', delete: 'đã xóa task', repeat: 'hoàn thành kỳ trước nên phần mềm tự tạo task này' };
  return h('ul', { class: 'history' }, history.map((x) =>
    h('li', { class: x.action === 'comment' ? 'comment' : null }, h('span', { class: 'muted' }, fmt(x.at) + ' — '), h('b', {}, x.user_name || 'Hệ thống'), ' ',
      x.action === 'comment' ? ['ghi chú:', h('div', { class: 'note' }, x.changes.text)] :
      x.action === 'update' ? x.changes.map((c, i) => [i ? '; ' : 'đổi ', h('b', {}, c.field), `: ${c.from || '(trống)'} → ${c.to || '(trống)'}`]) : what[x.action] || x.action)));
}

/** Ô ghi chú: ai xem được task đều ghi được. Gửi xong mở lại task để thấy ghi chú mới. */
function commentBox(t, dlg) {
  const box = h('textarea', { name: 'body', maxlength: 1000, required: true, placeholder: 'Ví dụ: đang chờ khách gửi chứng từ, dự kiến xong thứ Sáu', 'aria-label': 'Ghi chú mới' });
  return onSubmit(h('form', { class: 'comment-form' }, box, h('button', { type: 'submit' }, 'Gửi ghi chú')), async (d) => {
    await api('POST', `/api/tasks/${t.id}/comments`, { body: d.body });
    toast('Đã thêm ghi chú');
    dlg().close();
    openTask(t.id);
  });
}

async function openTask(id) {
  let t;
  try { t = await api('GET', '/api/tasks/' + id); } catch (e) { return toast(e.message, true); }
  if (t.can_manage) return taskForm(t);
  // Nhân viên: xem và đổi trạng thái
  const dlg = openDialog('Chi tiết task', () => {
    const setStatus = async (status) => {
      try {
        await api('PATCH', '/api/tasks/' + id, { status });
        toast('Đã cập nhật: ' + STATUS[status]);
        dlg.close();
        refreshTasks();
      } catch (e) { toast(e.message, true); }
    };
    return [
      h('h3', {}, t.title),
      h('p', {}, ...taskBadges(t).flatMap((b) => [b, ' '])),
      h('dl', { class: 'info' },
        h('dt', {}, 'Hạn'), h('dd', {}, fmt(t.due_at)),
        h('dt', {}, 'Phòng ban'), h('dd', {}, t.department_name),
        t.completed_at && h('dt', {}, 'Hoàn thành'), t.completed_at && h('dd', {}, fmt(t.completed_at)),
        t.repeat !== 'none' && h('dt', {}, 'Lặp lại'), t.repeat !== 'none' && h('dd', {}, REPEAT[t.repeat] + ' — hoàn thành xong sẽ tự có task kỳ kế tiếp'),
        t.description && h('dt', {}, 'Mô tả'), t.description && h('dd', {}, t.description)),
      h('h3', {}, 'Cập nhật trạng thái'),
      h('div', { class: 'status-pick' }, Object.entries(STATUS).map(([k, label]) =>
        h('button', { type: 'button', class: t.status === k ? 'on' : null, disabled: t.status === k, onclick: () => setStatus(k) }, label))),
      h('h3', {}, 'Ghi chú'), commentBox(t, () => dlg),
      h('h3', {}, 'Lịch sử thay đổi'), historyList(t.history),
    ];
  });
}

function taskForm(t) {
  const isNew = !t;
  const dlg = openDialog(isNew ? 'Thêm task' : 'Sửa task', (close) => {
    const deptId = () => (isAdmin() ? dept.value : state.me.department_id);
    const fillAssignees = (selected) => assignee.replaceChildren(...options(
      state.users.filter((u) => u.active !== 0 && String(u.department_id) === String(deptId())).map((u) => [u.id, u.full_name]), selected, '(Chưa giao)'));
    const dept = h('select', { name: 'department_id', required: true, onchange: () => fillAssignees('') },
      options(state.departments.filter((d) => d.active || d.id === t?.department_id).map((d) => [d.id, d.name]), t?.department_id, isNew ? 'Chọn phòng…' : undefined));
    const assignee = h('select', { name: 'assignee_id' });
    fillAssignees(t?.assignee_id);
    if (t?.assignee_id && !assignee.value) assignee.append(h('option', { value: t.assignee_id, selected: true }, `${t.assignee_name} (đã ngừng)`));
    const doneAt = field('Ngày hoàn thành (bỏ trống = bây giờ)', h('input', { name: 'completed_at', type: 'datetime-local', value: t?.completed_at?.slice(0, 16) }));
    const status = h('select', { name: 'status', onchange: () => doneAt.classList.toggle('hidden', status.value !== 'done') }, options(Object.entries(STATUS), t?.status || 'todo'));
    doneAt.classList.toggle('hidden', status.value !== 'done');

    const form = onSubmit(
      h('form', {},
        field('Tên task', h('input', { name: 'title', required: true, maxlength: 200, value: t?.title })),
        field('Mô tả', h('textarea', { name: 'description', maxlength: 5000 }, t?.description || '')),
        h('div', { class: 'two' },
          isAdmin() && field('Phòng ban', dept),
          field('Người phụ trách', assignee),
          field('Hạn (ngày và giờ)', h('input', { name: 'due_at', type: 'datetime-local', required: true, value: t?.due_at.slice(0, 16) })),
          field('Trạng thái', status),
          doneAt,
          field('Lặp lại định kỳ', h('select', { name: 'repeat' }, options(Object.entries(REPEAT), t?.repeat || 'none')))),
        h('div', { class: 'foot' },
          !isNew && h('button', { type: 'button', class: 'danger', onclick: async () => {
            if (!confirm(`Xóa task "${t.title}"?`)) return;
            try { await api('DELETE', '/api/tasks/' + t.id); toast('Đã xóa task'); close(); refreshTasks(); } catch (e) { toast(e.message, true); }
          } }, 'Xóa'),
          h('button', { type: 'button', onclick: close }, 'Hủy'),
          h('button', { type: 'submit', class: 'primary' }, isNew ? 'Tạo task' : 'Lưu')),
      ),
      async (d) => {
        const body = { ...d, assignee_id: d.assignee_id || null };
        if (!isAdmin()) delete body.department_id;
        if (body.status !== 'done' || !body.completed_at) delete body.completed_at;
        if (isNew) await api('POST', '/api/tasks', body);
        else await api('PATCH', '/api/tasks/' + t.id, body);
        toast(isNew ? 'Đã tạo task' : 'Đã lưu');
        close();
        refreshTasks();
      },
    );
    return [
      !isNew && h('p', {}, ...taskBadges(t).flatMap((b) => [b, ' '])),
      form,
      !isNew && h('h3', {}, 'Ghi chú'),
      !isNew && commentBox(t, () => dlg),
      !isNew && h('h3', { style: null }, 'Lịch sử thay đổi'),
      !isNew && historyList(t.history),
    ];
  });
  if (isNew) dlg.querySelector('input[name=title]').focus();
}

// ---------- Nhập Excel ----------

async function viewImport() {
  let preview = null;
  const result = h('div');
  const assume = h('input', { type: 'checkbox' });
  const file = h('input', { type: 'file', accept: '.xlsx' });
  const errorBox = h('div', { class: 'error hidden', role: 'alert' });

  const check = async () => {
    errorBox.classList.add('hidden');
    result.replaceChildren();
    if (!file.files[0]) return;
    result.replaceChildren(h('p', { class: 'muted' }, 'Đang đọc file…'));
    try {
      preview = (await api('POST', '/api/import/preview' + (assume.checked ? '?assume_on_time=1' : ''), await file.files[0].arrayBuffer())).rows;
      renderPreview();
    } catch (e) {
      result.replaceChildren();
      errorBox.textContent = e.message;
      errorBox.classList.remove('hidden');
    }
  };
  file.addEventListener('change', check);
  assume.addEventListener('change', check);

  const renderPreview = () => {
    const good = preview.filter((r) => !r.errors.length);
    const bad = preview.length - good.length;
    const save = h('button', { class: 'primary', disabled: !good.length, onclick: async () => {
      if (bad && !confirm(`Chỉ lưu ${good.length} dòng hợp lệ và bỏ qua ${bad} dòng lỗi?`)) return;
      save.disabled = true;
      try {
        const rows = good.map(({ row, title, description, department, assignee, due, status, completed }) => ({ row, title, description, department, assignee, due, status, completed }));
        const r = await api('POST', '/api/import/commit', { rows, assume_on_time: assume.checked });
        toast(`Đã nhập ${r.imported} task`);
        file.value = '';
        result.replaceChildren(h('div', { class: 'notice' }, `Đã lưu ${r.imported} task. `, h('a', { href: '#/tasks' }, 'Xem danh sách task')));
      } catch (e) { toast(e.message, true); save.disabled = false; }
    } }, bad ? `Lưu ${good.length} dòng hợp lệ (bỏ qua ${bad} dòng lỗi)` : `Lưu ${good.length} task`);
    result.replaceChildren(
      h('div', { class: bad ? 'error' : 'notice' }, bad
        ? `${bad} dòng có lỗi, ${good.length} dòng hợp lệ. Chưa có gì được lưu. Bạn có thể sửa file rồi chọn lại, hoặc chỉ lưu các dòng hợp lệ.`
        : `Cả ${good.length} dòng đều hợp lệ. Chưa có gì được lưu — hãy kiểm tra lại ngày tháng rồi bấm Lưu.`),
      h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Dòng', 'Tên task', 'Phòng', 'Người phụ trách', 'Hạn', 'Trạng thái', 'Hoàn thành', 'Kết quả kiểm tra'].map((x) => h('th', {}, x)))),
        h('tbody', {}, preview.map((r) => h('tr', { class: r.errors.length ? 'bad' : null },
          h('td', {}, r.row), h('td', {}, r.title), h('td', {}, r.data.department_name), h('td', {}, r.data.assignee_name || r.assignee),
          h('td', {}, r.data.due_text || r.due), h('td', {}, STATUS[r.data.status] || r.status), h('td', {}, r.data.completed_text || r.completed),
          h('td', {}, r.errors.map((e) => h('span', { class: 'err' }, '✕ ' + e)), r.warnings.map((w) => h('span', { class: 'warn' }, '⚠ ' + w)), !r.errors.length && !r.warnings.length && '✓ Hợp lệ')))))),
      h('p', { style: null }, save),
    );
  };

  show(
    h('div', { class: 'card' },
      h('p', {}, 'Bước 1: Tải ', h('a', { href: '/api/import/template', download: 'mau-nhap-task.xlsx' }, 'file mẫu'), ' và chép dữ liệu cũ vào đúng các cột.'),
      h('ul', { class: 'small muted' },
        h('li', {}, 'Bắt buộc có cột "Tên task" và "Hạn". ', !isAdmin() && 'Bỏ trống cột "Phòng ban" thì lấy phòng của bạn.'),
        h('li', {}, 'Ngày viết theo ngày/tháng/năm, ví dụ 25/12/2026 hoặc 25/12/2026 17:00. Không ghi giờ thì lấy ' + state.defaultDueTime + '.'),
        h('li', {}, 'Người phụ trách: ghi họ tên, tên đăng nhập hoặc email của người đã có tài khoản trong phòng đó.'),
        h('li', {}, 'Trạng thái: Chưa làm, Đang làm hoặc Hoàn thành. Task hoàn thành cần có ngày hoàn thành.')),
      h('p', {}, 'Bước 2: Chọn file .xlsx để xem trước. Chưa có gì được lưu ở bước này.'),
      file,
      h('label', { class: 'check', style: null }, assume, h('span', {}, 'Task "Hoàn thành" mà thiếu ngày hoàn thành thì coi như xong đúng hạn (báo cáo sẽ tính là đúng hạn)'))),
    errorBox,
    result,
  );
  assume.parentElement.style.marginTop = '.75rem';
}

// ---------- Người dùng (admin) ----------

async function viewUsers() {
  await loadMeta();
  const reload = () => viewUsers().catch((e) => toast(e.message, true));
  const deptOptions = (selected) => options(state.departments.filter((d) => d.active || d.id === selected).map((d) => [d.id, d.name]), selected, '(Không thuộc phòng nào)');

  const userFields = (u) => [
    field('Họ tên', h('input', { name: 'full_name', required: true, maxlength: 100, value: u?.full_name })),
    field('Email (nhận nhắc hạn)', h('input', { name: 'email', type: 'email', value: u?.email })),
    h('div', { class: 'two' },
      field('Vai trò', h('select', { name: 'role' }, options(Object.entries(ROLE).reverse(), u?.role || 'staff'))),
      field('Phòng ban', h('select', { name: 'department_id' }, deptOptions(u?.department_id)))),
  ];

  const add = () => openDialog('Thêm người dùng', (close) => onSubmit(
    h('form', {},
      field('Tên đăng nhập (chữ thường không dấu, ví dụ: an.nguyen)', h('input', { name: 'username', required: true, autocapitalize: 'none', pattern: '[a-z0-9._\\-]{3,32}' })),
      ...userFields(null),
      h('div', { class: 'foot' }, h('button', { type: 'button', onclick: close }, 'Hủy'), h('button', { type: 'submit', class: 'primary' }, 'Tạo người dùng'))),
    async (d) => {
      const r = await api('POST', '/api/users', { ...d, department_id: d.department_id || null });
      close();
      showSecret('Đã tạo người dùng', r.username, r.temp_password);
      reload();
    }));

  const edit = (u) => openDialog('Sửa người dùng', (close) => [
    h('p', { class: 'muted' }, 'Tên đăng nhập: ', h('b', {}, u.username)),
    onSubmit(
      h('form', {}, ...userFields(u),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'active', checked: !!u.active }), h('span', {}, 'Đang hoạt động (bỏ chọn để ngừng dùng — người này không đăng nhập được nữa)')),
        h('div', { class: 'foot' },
          h('button', { type: 'button', class: 'danger', onclick: async () => {
            if (!confirm(`Cấp mật khẩu tạm mới cho ${u.full_name}? Mật khẩu cũ sẽ không dùng được nữa.`)) return;
            try { const r = await api('POST', `/api/users/${u.id}/reset-password`); close(); showSecret('Mật khẩu tạm mới', u.username, r.temp_password); reload(); } catch (e) { toast(e.message, true); }
          } }, 'Đặt lại mật khẩu'),
          h('button', { type: 'button', onclick: close }, 'Hủy'),
          h('button', { type: 'submit', class: 'primary' }, 'Lưu'))),
      async (d) => {
        const r = await api('PATCH', '/api/users/' + u.id, { ...d, department_id: d.department_id || null, active: d.active === 'on' });
        close();
        reload();
        // Trưởng phòng nghỉ: nói rõ cho admin biết bot phòng đã tắt và cần bổ sung trưởng phòng
        if (r.warnings?.length) openDialog('Cần lưu ý', (shut) => [r.warnings.map((w) => h('p', {}, w)), h('div', { class: 'foot' }, h('button', { class: 'primary', type: 'button', onclick: shut }, 'Tôi đã hiểu'))]);
        else toast('Đã lưu');
      }),
  ]);

  show(
    h('div', { class: 'row between' }, h('span', { class: 'muted' }, `Người dùng (${state.users.length})`), h('button', { class: 'primary', onclick: add }, '＋ Thêm người dùng')),
    !state.departments.some((d) => d.active) && h('div', { class: 'notice' }, 'Chưa có phòng ban nào. Hãy tạo phòng ban trước ở thẻ "Phòng ban".'),
    h('div', { class: 'card' }, state.users.map((u) =>
      h('div', { class: 'list-item' },
        h('div', {}, h('div', { class: 'name' }, u.full_name, ' ',
            !u.active && h('span', { class: 'badge off' }, 'Ngừng dùng'),
            !!u.active && !!u.must_change_password && h('span', { class: 'badge soon' }, 'Chưa đổi mật khẩu tạm')),
          h('div', { class: 'muted small' }, `${u.username} · ${ROLE[u.role]}${u.department_name ? ' · ' + u.department_name : ''}${u.email ? ' · ' + u.email : ' · chưa có email'}`)),
        h('button', { onclick: () => edit(u) }, 'Sửa')))),
  );
}

// ---------- Phòng ban (admin) ----------

async function viewDepartments() {
  await loadMeta();
  const reload = () => viewDepartments().catch((e) => toast(e.message, true));
  const patch = async (d, body, msg) => {
    try { await api('PATCH', '/api/departments/' + d.id, body); toast(msg); reload(); } catch (e) { toast(e.message, true); }
  };
  show(
    onSubmit(h('form', { class: 'card row' },
      h('input', { name: 'name', class: 'grow', required: true, maxlength: 100, placeholder: 'Tên phòng ban mới', 'aria-label': 'Tên phòng ban mới', style: null }),
      h('button', { type: 'submit', class: 'primary' }, '＋ Thêm phòng')),
      async (d) => { await api('POST', '/api/departments', d); toast('Đã thêm phòng ban'); reload(); }),
    h('div', { class: 'card' }, state.departments.length ? state.departments.map((d) =>
      h('div', { class: 'list-item' },
        h('div', { class: 'name' }, d.name, ' ', !d.active && h('span', { class: 'badge off' }, 'Ngừng dùng')),
        h('div', { class: 'row' },
          h('button', { onclick: () => { const name = prompt('Tên mới của phòng ban:', d.name); if (name && name.trim() !== d.name) patch(d, { name }, 'Đã đổi tên'); } }, 'Đổi tên'),
          d.active
            ? h('button', { class: 'danger', onclick: () => confirm(`Ngừng dùng phòng "${d.name}"? Task cũ vẫn giữ nguyên nhưng không tạo được task mới cho phòng này.`) && patch(d, { active: false }, 'Đã ngừng dùng') }, 'Ngừng dùng')
            : h('button', { onclick: () => patch(d, { active: true }, 'Đã dùng lại') }, 'Dùng lại'))))
      : h('p', { class: 'muted' }, 'Chưa có phòng ban nào.')),
  );
}

// ---------- Tài khoản ----------

async function viewAccount() {
  const zaloCard = h('div', { class: 'card' });
  renderZaloCard(zaloCard).catch(() => {});
  // Trưởng phòng: tự kích hoạt bot Zalo của phòng mình
  const deptBotCard = state.me.role === 'manager' && h('div', { class: 'card' });
  if (deptBotCard) renderDeptBotCard(deptBotCard, () => renderZaloCard(zaloCard).catch(() => {})).catch(() => {});
  show(
    h('div', { class: 'card' },
      h('h2', {}, state.me.full_name),
      h('dl', { class: 'info' },
        h('dt', {}, 'Tên đăng nhập'), h('dd', {}, state.me.username),
        h('dt', {}, 'Vai trò'), h('dd', {}, ROLE[state.me.role]),
        state.deptName && h('dt', {}, 'Phòng ban'), state.deptName && h('dd', {}, state.deptName),
        h('dt', {}, 'Email'), h('dd', {}, state.me.email || '(chưa có — nhờ admin thêm để nhận nhắc hạn)')),
      h('button', { onclick: logout }, 'Đăng xuất')),
    zaloCard,
    deptBotCard,
    h('div', { class: 'card' }, h('h2', {}, 'Đổi mật khẩu'), passwordForm(async () => { toast('Đã đổi mật khẩu'); route(); })),
  );
}

// ---------- Liên kết Zalo (mỗi người tự làm) ----------

let zaloWatch;
async function renderZaloCard(card) {
  clearInterval(zaloWatch);
  const z = await api('GET', '/api/zalo/link');
  const title = h('h2', {}, 'Nhận nhắc hạn qua Zalo');
  if (!z.available) return card.replaceChildren(title, h('p', { class: 'muted' }, 'Admin chưa bật kênh Zalo.'));
  if (z.linked) {
    return card.replaceChildren(title, h('p', {}, h('span', { class: 'badge done' }, 'Đã liên kết'), ' Bạn sẽ nhận nhắc hạn qua Zalo.'),
      h('button', { class: 'danger', onclick: async () => {
        if (!confirm('Hủy liên kết Zalo? Bạn sẽ không nhận nhắc hạn qua Zalo nữa.')) return;
        await api('POST', '/api/zalo/unlink'); toast('Đã hủy liên kết'); renderZaloCard(card);
      } }, 'Hủy liên kết'));
  }
  const bot = z.bot_name ? `bot "${z.bot_name}"` : 'bot nhắc hạn của công ty';
  card.replaceChildren(title,
    h('p', {}, 'Chưa liên kết. Bấm nút dưới để lấy mã, rồi gửi mã đó cho ', z.bot_link ? h('a', { href: z.bot_link, target: '_blank', rel: 'noopener' }, bot) : bot, ' trong Zalo.'),
    h('button', { class: 'primary', onclick: async (e) => {
      e.target.disabled = true;
      try {
        const c = await api('POST', '/api/zalo/link-code');
        card.replaceChildren(title,
          h('p', {}, '1. Mở Zalo và vào cuộc trò chuyện với ', z.bot_link ? h('a', { href: z.bot_link, target: '_blank', rel: 'noopener' }, bot) : bot, z.bot_link ? '.' : ' (hỏi admin đường dẫn tới bot nếu chưa có).'),
          h('p', {}, '2. Gửi cho bot đúng mã này:'),
          h('div', { class: 'secret' }, c.code),
          h('p', { class: 'muted small' }, `Mã dùng một lần, hết hạn lúc ${c.expires_at.slice(11, 16)}. Trang này tự cập nhật khi liên kết xong.`),
          h('button', { onclick: () => renderZaloCard(card) }, 'Lấy mã khác'));
        zaloWatch = setInterval(async () => {
          if (!card.isConnected) return clearInterval(zaloWatch);
          const now = await api('GET', '/api/zalo/link').catch(() => null);
          if (now?.linked) { toast('Đã liên kết Zalo'); renderZaloCard(card); }
        }, 4000);
      } catch (ex) { toast(ex.message, true); e.target.disabled = false; }
    } }, 'Lấy mã liên kết'));
}

/** Thẻ "Bot Zalo của phòng" cho trưởng phòng: dán token của bot tạo bằng Zalo của mình là bot chạy ngay. */
async function renderDeptBotCard(card, afterChange) {
  const b = await api('GET', '/api/department/zalo-bot');
  const again = () => { renderDeptBotCard(card, afterChange).catch(() => {}); afterChange(); };
  const token = h('input', { type: 'password', placeholder: b.token_set ? 'Đã lưu — để trống nếu không đổi' : 'Dán token của bot vào đây', autocomplete: 'new-password', 'aria-label': 'Token bot của phòng' });
  const link = h('input', { value: b.bot_link, placeholder: 'https://zalo.me/...', autocapitalize: 'none', 'aria-label': 'Đường dẫn tới bot của phòng' });
  const save = async (btn, body) => {
    btn.disabled = true;
    try {
      const r = await api('POST', '/api/department/zalo-bot', body);
      toast(r.warning || r.message, !!r.warning);
      again();
    } catch (e) { toast(e.message, true); btn.disabled = false; }
  };
  card.replaceChildren(...[
    h('h2', {}, `Bot Zalo của phòng ${b.name} `, h('span', { class: 'badge ' + (b.token_set ? 'done' : 'off') }, b.token_set ? 'Đang chạy' : 'Chưa có — phòng đang dùng bot tổng')),
    !b.enabled && h('div', { class: 'notice' }, 'Admin chưa bật kênh Zalo nên bot chưa gửi được tin.'),
    b.token_set
      ? h('dl', { class: 'info' },
          h('dt', {}, 'Tên bot'), h('dd', {}, b.bot_name || '(chưa rõ)'),
          h('dt', {}, 'Người kích hoạt'), h('dd', {}, b.owner_name || 'Admin'),
          h('dt', {}, 'Đã liên kết'), h('dd', {}, `${b.linked} / ${b.max_users} người`),
          h('dt', {}, 'Tin tháng này'), h('dd', {}, `${b.month_count} / ${b.month_limit}`))
      : h('ol', { class: 'small muted' },
          h('li', {}, 'Mở Zalo của bạn, tìm "Zalo Bot Manager", chọn Tạo bot (tên bot phải bắt đầu bằng "Bot").'),
          h('li', {}, 'Zalo gửi token cho bạn qua tin nhắn. Dán token vào ô dưới rồi bấm Kích hoạt.'),
          h('li', {}, 'Nhắc mọi người trong phòng vào thẻ Tài khoản, lấy mã liên kết và gửi cho bot này.')),
    h('p', { class: 'small muted' }, 'Bot của phòng có hạn mức riêng. Nếu bạn không còn là trưởng phòng, bot này tự tắt và phòng quay về bot tổng.'),
    field('Token của bot', token),
    field('Đường dẫn tới bot (không bắt buộc, để mọi người bấm vào)', link),
    h('div', { class: 'row' },
      h('button', { class: 'primary', onclick: (e) => save(e.target, { token: token.value, bot_link: link.value }) }, b.token_set ? 'Lưu bot của phòng' : 'Kích hoạt bot của phòng'),
      b.token_set && h('button', { class: 'danger', onclick: (e) => { if (confirm('Tắt bot riêng của phòng? Phòng sẽ quay về dùng bot tổng và mọi người phải liên kết lại.')) save(e.target, { remove: true }); } }, 'Tắt bot của phòng')),
  ].filter(Boolean)); // bỏ các phần không hiện (false)
}

// ---------- Nhắc hạn và kênh thông báo (admin) ----------

const NOTIF_STATUS = { pending: ['Đang chờ gửi', 'todo'], sending: ['Đang gửi', 'doing'], retry: ['Lỗi, sẽ thử lại', 'soon'], sent: ['Đã gửi', 'done'], failed: ['Thất bại', 'overdue'] };
const CHANNEL = { email: 'Email', zalo: 'Zalo', none: '(không có kênh)' };
const KIND = { reminder: 'Nhắc hạn', test: 'Gửi thử', report: 'Báo cáo', instant: 'Thông báo ngay', broadcast: 'Thông báo chung' };

// ---------- Báo cáo ----------

const todayVN = () => new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
const shiftDay = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const rep = { type: 'month', date: '', department_id: '' };
const REPORT_COLS = [['total', 'Tổng'], ['on_time', 'Xong đúng hạn'], ['late_done', 'Xong trễ'], ['overdue', 'Đang trễ'], ['not_due', 'Còn hạn'], ['due_soon', 'Sắp đến hạn'], ['rate', 'Tỷ lệ đúng hạn'], ['backlog', 'Trễ từ trước kỳ']];
const rateText = (r) => (r.rate === null ? '—' : String(r.rate).replace('.', ',') + '%');

async function viewReports() {
  if (!rep.date) rep.date = todayVN();
  const qs = new URLSearchParams({ type: rep.type, date: rep.date, ...(rep.department_id ? { department_id: rep.department_id } : {}) }).toString();
  const r = await api('GET', '/api/reports?' + qs);
  const go = (patch) => { Object.assign(rep, patch); viewReports().catch((e) => toast(e.message, true)); };
  const cell = (row, k) => h('td', { class: 'num' }, k === 'rate' ? rateText(row) : String(row[k]));
  const table = (firstCols, list, firstVals) => h('div', { class: 'table-wrap' }, h('table', { class: 'report' },
    h('thead', {}, h('tr', {}, firstCols.map((x) => h('th', {}, x)), REPORT_COLS.map(([, label]) => h('th', { class: 'num' }, label)))),
    h('tbody', {},
      list.map((row) => h('tr', {}, firstVals(row).map((v) => h('td', {}, v)), REPORT_COLS.map(([k]) => cell(row, k)))),
      h('tr', { class: 'sum' }, firstCols.map((_, i) => h('td', {}, i === 0 ? 'Tổng cộng' : '')), REPORT_COLS.map(([k]) => cell(r.total, k))))));
  const stat = (label, value, cls) => h('div', { class: 'stat ' + (cls || '') }, h('b', {}, String(value)), h('span', {}, label));
  const t = r.total;
  show(
    h('div', { class: 'card' },
      h('div', { class: 'filters' },
        h('select', { 'aria-label': 'Loại báo cáo', onchange: (e) => go({ type: e.target.value }) }, options([['day', 'Báo cáo ngày'], ['month', 'Báo cáo tháng'], ['quarter', 'Báo cáo quý']], rep.type)),
        h('input', { type: 'date', 'aria-label': 'Chọn một ngày trong kỳ', value: rep.date, onchange: (e) => e.target.value && go({ date: e.target.value }) }),
        isAdmin() && h('select', { 'aria-label': 'Phòng ban', onchange: (e) => go({ department_id: e.target.value }) }, options(state.departments.map((d) => [d.id, d.name]), rep.department_id, 'Tất cả phòng ban'))),
      h('div', { class: 'row between' },
        h('button', { 'aria-label': 'Kỳ trước', onclick: () => go({ date: shiftDay(r.period.from, -1) }) }, '◀ Kỳ trước'),
        h('button', { 'aria-label': 'Kỳ sau', onclick: () => go({ date: shiftDay(r.period.to, 1) }) }, 'Kỳ sau ▶'))),
    h('div', { class: 'card' },
      h('h2', {}, `${r.period.label} — ${r.department ? r.department.name : 'Toàn công ty'}`),
      h('p', { class: 'small muted' }, `Task có hạn từ ${fmt(r.period.from + 'T00:00').slice(0, 10)} đến ${fmt(r.period.to + 'T00:00').slice(0, 10)}. Số liệu lúc ${fmt(r.generated_at)}.`),
      h('div', { class: 'stats' },
        stat('Tổng số task', t.total), stat('Xong đúng hạn', t.on_time, 'good'), stat('Xong trễ', t.late_done, t.late_done ? 'warn' : ''),
        stat('Đang trễ', t.overdue, t.overdue ? 'bad' : ''), stat(`Còn hạn (sắp đến hạn: ${t.due_soon})`, t.not_due), stat('Tỷ lệ đúng hạn', rateText(t))),
      t.backlog > 0 && h('div', { class: 'error' }, `Ngoài ra còn ${t.backlog} task có hạn từ trước kỳ này đến nay vẫn chưa xong.`),
      h('a', { class: 'btn', href: '/api/reports/export?' + qs, download: '' }, 'Xuất Excel')),
    h('div', { class: 'card' }, h('h2', {}, 'Theo phòng'),
      r.departments.length ? table(['Phòng ban'], r.departments, (d) => [d.name]) : h('p', { class: 'muted' }, 'Không có task nào có hạn trong kỳ này.')),
    h('div', { class: 'card' }, h('h2', {}, 'Theo người'),
      r.people.length ? (r.department ? table(['Người phụ trách'], r.people, (p) => [p.name]) : table(['Người phụ trách', 'Phòng ban'], r.people, (p) => [p.name, p.department_name])) : h('p', { class: 'muted' }, 'Không có task nào có hạn trong kỳ này.')),
    h('div', { class: 'card' }, h('h2', {}, 'Cách tính từng số'),
      h('dl', { class: 'defs' }, r.definitions.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]))),
  );
}

async function viewReminders() {
  const [cfg, log, bk] = await Promise.all([api('GET', '/api/admin/settings'), api('GET', '/api/admin/notifications'), api('GET', '/api/admin/backups')]);
  const reload = () => viewReminders().catch((e) => toast(e.message, true));
  const check = (name, label, on) => h('label', { class: 'check' }, h('input', { type: 'checkbox', name, checked: on === '1' }), h('span', {}, label));
  /** Form cài đặt: ô tích gửi true/false, các ô khác gửi nguyên chữ. */
  const settingsForm = (kids, done) => onSubmit(h('form', {}, kids), async (d, form) => {
    const body = { ...d };
    for (const box of form.querySelectorAll('input[type=checkbox][name]')) body[box.name] = box.checked;
    await api('POST', '/api/admin/settings', body);
    toast(done);
    reload();
  });
  const act = async (btn, fn) => {
    btn.disabled = true;
    try { await fn(); } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
  };
  const secretHint = (set) => (set ? 'Đã lưu — để trống nếu không đổi' : 'Chưa nhập');
  const z = cfg.zalo;
  const testTo = h('input', { type: 'email', value: state.me.email || '', placeholder: 'Email nhận tin thử', 'aria-label': 'Email nhận tin thử', class: 'grow' });

  const zaloTo = h('select', { 'aria-label': 'Người nhận tin thử Zalo', class: 'grow' },
    options(z.linked_users.map((u) => [u.id, `${u.full_name} (${u.username})`]), z.linked_users.some((u) => u.id === state.me.id) ? state.me.id : z.linked_users[0]?.id));

  const showPreview = async () => {
    const list = await api('GET', '/api/admin/reminders/preview');
    openDialog('Tin nhắc hạn nếu gửi ngay lúc này', () => list.length
      ? list.map((m) => h('div', { class: 'card' }, h('b', {}, m.full_name), h('div', { class: 'small muted' }, m.subject), h('pre', { class: 'msg' }, m.body)))
      : h('p', { class: 'muted' }, 'Lúc này không có ai cần nhắc: không có task nào đúng mốc nhắc hoặc đang trễ hạn.'));
  };

  show(
    h('div', { class: 'jump' }, [['sec-thongbao', 'Gửi thông báo'], ['sec-lich', 'Lịch nhắc'], ['sec-email', 'Email'], ['sec-zalo', 'Zalo'], ['sec-baocao', 'Báo cáo tự động'], ['sec-saoluu', 'Sao lưu'], ['sec-nhatky', 'Nhật ký gửi']].map(([id, label]) =>
      h('button', { type: 'button', onclick: () => document.getElementById(id).scrollIntoView({ behavior: 'smooth', block: 'start' }) }, label))),
    bk.error && h('div', { class: 'error' }, `Sao lưu dữ liệu đang lỗi: ${bk.error}`),
    log.errors_today > 0 && h('div', { class: 'error' }, `Hôm nay có ${log.errors_today} tin gửi lỗi. Xem "Nhật ký gửi" ở cuối trang.`),
    h('div', { class: 'card', id: 'sec-thongbao' },
      h('h2', {}, 'Gửi thông báo tới các phòng'),
      h('p', { class: 'small muted' }, 'Gửi ngay một thông báo cho mọi người trong các phòng được chọn, qua Email và Zalo (mỗi người nhận qua bot của phòng mình hoặc bot tổng). Mỗi người nhận tốn một tin Zalo.'),
      onSubmit(h('form', {},
        h('textarea', { name: 'message', required: true, maxlength: 1000, placeholder: 'Ví dụ: Thứ Sáu 15:00 họp toàn công ty tại phòng họp lớn.', 'aria-label': 'Nội dung thông báo' }),
        h('div', { class: 'row mt' }, state.departments.filter((d) => d.active).map((d) => h('label', { class: 'check pill' }, h('input', { type: 'checkbox', name: 'dept', value: d.id }), h('span', {}, d.name)))),
        h('p', { class: 'small muted mt' }, 'Không tích phòng nào = gửi toàn công ty.'),
        h('button', { type: 'submit', class: 'primary' }, 'Gửi thông báo')),
      async (d, form) => {
        const department_ids = [...form.querySelectorAll('input[name=dept]:checked')].map((x) => Number(x.value));
        const where = department_ids.length ? `${department_ids.length} phòng đã chọn` : 'TOÀN CÔNG TY';
        if (!confirm(`Gửi thông báo này tới ${where}?`)) return;
        const r = await api('POST', '/api/admin/broadcast', { message: d.message, department_ids });
        toast(`Đã gửi tới ${r.people} người (${r.messages} tin)` + (r.unreachable.length ? `. ${r.unreachable.length} người chưa có kênh nhận: ${r.unreachable.join(', ')}` : ''), r.unreachable.length > 0);
        reload();
      })),

    h('div', { class: 'card', id: 'sec-lich' },
      h('h2', {}, 'Lịch nhắc hạn'),
      h('p', { class: 'small muted' }, 'Người phụ trách được nhắc khi còn đúng số ngày ở các mốc dưới đây. Task trễ hạn được báo cho người phụ trách và trưởng phòng mỗi ngày đến khi xong. Task chưa giao thì nhắc trưởng phòng. Mỗi người nhận một tin gộp mỗi ngày trên mỗi kênh.'),
      settingsForm([
        h('div', { class: 'two' },
          field('Nhắc khi còn (ngày), cách nhau bằng dấu phẩy', h('input', { name: 'reminder_days', required: true, value: cfg.reminder_days, inputmode: 'numeric' })),
          field('Giờ gửi mỗi ngày', h('input', { name: 'send_time', type: 'time', required: true, value: cfg.send_time })),
          field('"Sắp đến hạn" trên danh sách = còn tối đa (ngày)', h('input', { name: 'due_soon_days', type: 'number', min: 0, max: 30, required: true, value: cfg.due_soon_days })),
          field('Giờ hạn mặc định khi Excel chỉ ghi ngày', h('input', { name: 'default_due_time', type: 'time', required: true, value: cfg.default_due_time }))),
        field('Địa chỉ phần mềm để chèn vào tin nhắn', h('input', { name: 'app_url', value: cfg.app_url, placeholder: location.origin })),
        check('send_weekends', 'Gửi cả thứ Bảy và Chủ nhật', cfg.send_weekends),
        check('notify_assign', 'Báo ngay cho người phụ trách khi được giao việc, bị chuyển việc hoặc đổi hạn', cfg.notify_assign),
        check('notify_comment', 'Báo ngay khi có ghi chú mới (nhân viên ghi thì báo trưởng phòng, trưởng phòng ghi thì báo người phụ trách)', cfg.notify_comment),
        h('p', { class: 'small muted' }, 'Thông báo ngay được gửi trong vòng 30 giây qua các kênh đang bật; nhiều thay đổi liền nhau được gộp thành một tin. Task nhập từ Excel không gửi thông báo ngay.'),
        h('button', { type: 'submit', class: 'primary' }, 'Lưu lịch nhắc'),
      ], 'Đã lưu lịch nhắc'),
      h('hr'),
      h('p', {}, cfg.run_today ? `Hôm nay đã gửi nhắc hạn lúc ${cfg.run_today.slice(11, 16)}.` : `Hôm nay chưa gửi nhắc hạn (giờ gửi ${cfg.send_time}).`),
      h('div', { class: 'row' },
        h('button', { onclick: (e) => act(e.target, showPreview) }, 'Xem trước tin hôm nay'),
        h('button', { onclick: (e) => act(e.target, async () => {
          if (!confirm('Gửi nhắc hạn ngay bây giờ? Ai đã nhận tin hôm nay sẽ không nhận lại.')) return;
          const r = await api('POST', '/api/admin/reminders/run');
          toast(r.added ? `Đã lập ${r.added} tin: gửi được ${r.sent}, lỗi ${r.failed}` : 'Không có tin mới nào cần gửi');
          reload();
        }) }, 'Gửi ngay'))),

    h('div', { class: 'card', id: 'sec-email' },
      h('h2', {}, 'Kênh Email (SMTP) ', h('span', { class: 'badge ' + (cfg.email_enabled === '1' ? 'done' : 'off') }, cfg.email_enabled === '1' ? 'Đang bật' : 'Đang tắt')),
      settingsForm([
        check('email_enabled', 'Bật gửi qua email', cfg.email_enabled),
        h('div', { class: 'two' },
          field('Máy chủ SMTP', h('input', { name: 'smtp_host', value: cfg.smtp_host, placeholder: 'ví dụ: smtp.gmail.com', autocapitalize: 'none' })),
          field('Cổng', h('input', { name: 'smtp_port', type: 'number', min: 1, max: 65535, value: cfg.smtp_port })),
          field('Bảo mật', h('select', { name: 'smtp_security' }, options([['starttls', 'STARTTLS (thường là cổng 587)'], ['ssl', 'SSL/TLS (thường là cổng 465)'], ['none', 'Không mã hóa (cổng 25, chỉ dùng trong mạng nội bộ)']], cfg.smtp_security))),
          field('Tên đăng nhập SMTP', h('input', { name: 'smtp_user', value: cfg.smtp_user, autocapitalize: 'none', autocomplete: 'off' })),
          field('Mật khẩu SMTP', h('input', { name: 'smtp_pass', type: 'password', placeholder: secretHint(cfg.smtp_pass_set), autocomplete: 'new-password' })),
          field('Địa chỉ người gửi (bỏ trống = tên đăng nhập)', h('input', { name: 'smtp_from', type: 'email', value: cfg.smtp_from }))),
        check('smtp_allow_selfsigned', 'Chấp nhận chứng chỉ tự ký (chỉ dùng cho máy chủ thư nội bộ)', cfg.smtp_allow_selfsigned),
        h('button', { type: 'submit', class: 'primary' }, 'Lưu cấu hình email'),
      ], 'Đã lưu cấu hình email'),
      h('hr'),
      h('div', { class: 'row' }, testTo, h('button', { onclick: (e) => act(e.target, async () => { try { toast((await api('POST', '/api/admin/test/email', { to: testTo.value })).message); } finally { reload(); } }) }, 'Gửi thử email'))),

    h('div', { class: 'card', id: 'sec-zalo' },
      h('h2', {}, 'Kênh Zalo Bot ', h('span', { class: 'badge ' + (cfg.zalo_enabled === '1' ? 'done' : 'off') }, cfg.zalo_enabled === '1' ? 'Đang bật' : 'Đang tắt')),
      h('ol', { class: 'small muted' },
        h('li', {}, 'Trong Zalo, tìm "Zalo Bot Manager", chọn Tạo bot (tên bot phải bắt đầu bằng "Bot"). Token sẽ được gửi cho bạn qua tin nhắn Zalo.'),
        h('li', {}, 'Dán token vào ô dưới, tích "Bật gửi qua Zalo" rồi Lưu. Dán thêm đường dẫn tới bot để mọi người bấm vào cho nhanh.'),
        h('li', {}, 'Mỗi người vào thẻ Tài khoản, lấy mã liên kết và gửi mã đó cho bot.')),
      settingsForm([
        check('zalo_enabled', 'Bật gửi qua Zalo', cfg.zalo_enabled),
        h('h3', {}, 'Bot tổng'),
        h('p', { class: 'small muted' }, 'Dùng cho admin (giám đốc) và các phòng chưa có bot riêng.'),
        field('Token của bot tổng', h('input', { name: 'zalo_token', type: 'password', placeholder: secretHint(cfg.zalo_token_set), autocomplete: 'new-password' })),
        field('Đường dẫn tới bot tổng (không bắt buộc)', h('input', { name: 'zalo_bot_link', value: cfg.zalo_bot_link, placeholder: 'https://zalo.me/...', autocapitalize: 'none' })),
        h('button', { type: 'submit', class: 'primary' }, 'Lưu cấu hình Zalo'),
      ], 'Đã lưu cấu hình Zalo'),
      h('hr'),
      h('h3', {}, 'Bot riêng cho từng phòng'),
      h('p', { class: 'small muted' }, `Mỗi bot miễn phí chỉ có ${z.max_users} người và ${z.month_limit} tin mỗi tháng. Mỗi trưởng phòng tự tạo bot bằng Zalo của mình rồi kích hoạt ở thẻ Tài khoản; admin cũng nhập hộ được ở đây. Khi trưởng phòng đã kích hoạt bot nghỉ việc, bot của phòng tự tắt và phòng quay về bot tổng. Sau khi đổi bot, mọi người trong phòng phải vào thẻ Tài khoản để liên kết lại với bot mới.`),
      z.departments.length ? z.departments.map((d) => {
        const token = h('input', { type: 'password', placeholder: d.token_set ? 'Đã lưu — để trống nếu không đổi' : 'Token bot của phòng này', autocomplete: 'new-password', 'aria-label': `Token bot phòng ${d.name}` });
        const link = h('input', { value: d.bot_link, placeholder: 'Đường dẫn tới bot (không bắt buộc)', autocapitalize: 'none', 'aria-label': `Đường dẫn bot phòng ${d.name}` });
        const save = async (body) => {
          const r = await api('POST', `/api/admin/departments/${d.id}/zalo-bot`, body);
          toast(r.warning || r.message, !!r.warning);
          reload();
        };
        return h('div', { class: 'bot-row' },
          h('div', { class: 'name' }, d.name, ' ', h('span', { class: 'badge ' + (d.token_set ? 'done' : 'off') }, d.token_set ? `Bot riêng${d.bot_name ? ': ' + d.bot_name : ''}${d.owner_name ? ' — do ' + d.owner_name + ' kích hoạt' : ''}` : 'Dùng bot tổng')),
          h('div', { class: 'two' }, token, link),
          h('div', { class: 'row' },
            h('button', { onclick: (e) => act(e.target, () => save({ token: token.value, bot_link: link.value })) }, `Lưu bot phòng ${d.name}`),
            d.token_set && h('button', { class: 'danger', onclick: (e) => act(e.target, async () => { if (confirm(`Gỡ bot riêng của phòng ${d.name}? Phòng này sẽ quay về dùng bot tổng và mọi người phải liên kết lại.`)) await save({ remove: true }); }) }, 'Gỡ bot riêng')));
      }) : h('p', { class: 'muted' }, 'Chưa có phòng ban nào.'),
      h('hr'),
      h('h3', {}, 'Tình trạng các bot'),
      z.bots.length ? h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Bot', 'Tên trên Zalo', 'Nhận mã liên kết', 'Người đã liên kết', 'Tin đã gửi tháng này'].map((x, i) => h('th', { class: i > 2 ? 'num' : null }, x)))),
        h('tbody', {}, z.bots.map((b) => h('tr', { class: b.month_count >= z.month_limit * 0.9 || b.poller.state === 'error' ? 'bad' : null },
          h('td', {}, b.label), h('td', {}, b.bot_name || '(bấm "Gửi thử Zalo" để kiểm tra)'),
          h('td', {}, { off: 'Chưa chạy', running: 'Đang nhận tin', error: 'Lỗi: ' + b.poller.error }[b.poller.state] || 'Chưa chạy'),
          h('td', { class: 'num' }, `${b.linked} / ${z.max_users}`), h('td', { class: 'num' }, `${b.month_count} / ${z.month_limit}`))))))
        : h('p', { class: 'muted' }, 'Chưa có bot nào. Nhập token ở trên rồi Lưu.'),
      h('div', { class: 'row mt' },
        z.linked_users.length > 0 && zaloTo,
        h('button', { onclick: (e) => act(e.target, async () => { try { toast((await api('POST', '/api/admin/test/zalo', { user_id: Number(zaloTo.value) || undefined })).message); } finally { reload(); } }) }, 'Gửi thử Zalo'))),

    h('div', { class: 'card', id: 'sec-baocao' },
      h('h2', {}, 'Tự gửi báo cáo qua email'),
      h('p', { class: 'small muted' }, `Trưởng phòng nhận báo cáo phòng mình, admin nhận báo cáo toàn công ty, kèm file Excel. Gửi lúc ${cfg.send_time} qua kênh Email ở trên. Kỳ không có task nào thì không gửi.`),
      cfg.email_enabled !== '1' && h('div', { class: 'notice' }, 'Kênh Email đang tắt nên báo cáo chưa gửi được.'),
      settingsForm([
        check('report_daily', 'Báo cáo ngày: mỗi sáng gửi số liệu của ngày hôm qua', cfg.report_daily),
        check('report_monthly', 'Báo cáo tháng: đầu tháng gửi số liệu tháng vừa qua', cfg.report_monthly),
        check('report_quarterly', 'Báo cáo quý: đầu quý gửi số liệu quý vừa qua', cfg.report_quarterly),
        h('button', { type: 'submit', class: 'primary' }, 'Lưu cài đặt báo cáo'),
      ], 'Đã lưu cài đặt báo cáo'),
      h('hr'),
      h('div', { class: 'row' }, ['day', 'month', 'quarter'].map((type) => h('button', { onclick: (e) => act(e.target, async () => { try { toast((await api('POST', '/api/admin/test/report', { type })).message); } finally { reload(); } }) }, `Gửi thử báo cáo ${{ day: 'hôm nay', month: 'tháng này', quarter: 'quý này' }[type]} cho tôi`)))),

    h('div', { class: 'card', id: 'sec-saoluu' },
      h('h2', {}, 'Sao lưu dữ liệu'),
      h('p', { class: 'small muted' }, `Phần mềm tự sao lưu mỗi ngày một bản và giữ ${bk.keep} bản gần nhất trong thư mục: ${bk.dir || '(chưa cấu hình)'}. Nên chép thư mục này sang ổ đĩa khác hoặc USB định kỳ. Cách khôi phục xem trong file README.`),
      h('p', {}, bk.items.length ? `Đang có ${bk.items.length} bản. Bản mới nhất: ngày ${fmt(bk.items[0].date + 'T00:00').slice(0, 10)} (${Math.max(1, Math.round(bk.items[0].size / 1024))} KB).` : 'Chưa có bản sao lưu nào.'),
      h('button', { onclick: (e) => act(e.target, async () => { await api('POST', '/api/admin/backups'); toast('Đã sao lưu xong'); reload(); }) }, 'Sao lưu ngay')),

    h('div', { class: 'card', id: 'sec-nhatky' },
      h('h2', {}, 'Nhật ký gửi'),
      h('p', { class: 'small muted' }, '200 tin gần nhất. Tin lỗi được tự thử lại sau 5, 15 và 60 phút trong ngày.'),
      log.items.length ? h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Ngày', 'Người nhận', 'Kênh', 'Loại', 'Trạng thái', 'Nội dung', ''].map((x) => h('th', {}, x)))),
        h('tbody', {}, log.items.map((n) => h('tr', { class: ['failed', 'retry'].includes(n.status) ? 'bad' : null },
          h('td', {}, fmt(n.date + 'T00:00').slice(0, 10), n.sent_at && h('div', { class: 'muted small' }, n.sent_at.slice(11, 16))),
          h('td', {}, n.full_name || ''), h('td', {}, CHANNEL[n.channel] || n.channel), h('td', {}, KIND[n.kind] || n.kind),
          h('td', {}, h('span', { class: 'badge ' + NOTIF_STATUS[n.status][1] }, NOTIF_STATUS[n.status][0]),
            n.last_error && h('span', { class: 'err' }, n.last_error),
            n.status === 'retry' && h('span', { class: 'muted small' }, `Đã thử ${n.attempts} lần, thử lại lúc ${n.next_retry_at.slice(11, 16)}`)),
          h('td', {}, n.body ? h('button', { class: 'link', onclick: () => openDialog(n.subject, () => h('pre', { class: 'msg' }, n.body)) }, n.subject) : n.subject),
          h('td', {}, n.status === 'failed' && n.channel !== 'none' && n.kind !== 'test' && h('button', { onclick: (e) => act(e.target, async () => {
            const r = await api('POST', `/api/admin/notifications/${n.id}/retry`);
            toast(r.status === 'sent' ? 'Đã gửi lại thành công' : 'Vẫn lỗi: ' + r.last_error, r.status !== 'sent');
            reload();
          }) }, 'Gửi lại')))))))
        : h('p', { class: 'muted' }, 'Chưa gửi tin nào.')),
  );
}

boot();
