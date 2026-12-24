// Kênh Email qua SMTP. Cấu hình do admin nhập trong phần mềm, lưu ở bảng settings.
import nodemailer from 'nodemailer';
import { getSetting } from '../db.js';

function transport(db) {
  const security = getSetting(db, 'smtp_security');
  const user = getSetting(db, 'smtp_user');
  return nodemailer.createTransport({
    host: getSetting(db, 'smtp_host'),
    port: Number(getSetting(db, 'smtp_port')),
    secure: security === 'ssl',
    requireTLS: security === 'starttls',
    ignoreTLS: security === 'none',
    auth: user ? { user, pass: getSetting(db, 'smtp_pass') } : undefined,
    tls: { rejectUnauthorized: getSetting(db, 'smtp_allow_selfsigned') !== '1' },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  });
}

export async function sendMail(db, to, subject, text, attachments) {
  const from = getSetting(db, 'smtp_from') || getSetting(db, 'smtp_user');
  if (!getSetting(db, 'smtp_host')) throw new Error('Chưa nhập máy chủ SMTP');
  if (!from) throw new Error('Chưa nhập địa chỉ người gửi');
  try {
    await transport(db).sendMail({ from: { name: 'Quản lý deadline', address: from }, to, subject, text, attachments });
  } catch (e) {
    // Chỉ giữ mã lỗi và câu trả lời của máy chủ thư; không bao giờ kèm mật khẩu.
    const raw = String(e.message || '');
    const hint = /ECONNREFUSED|EHOSTUNREACH|ENETUNREACH/.test(raw)
      ? 'Không kết nối được máy chủ SMTP (kiểm tra địa chỉ và cổng)'
      : /certificate|self.signed/i.test(raw)
        ? 'Chứng chỉ bảo mật của máy chủ thư không được tin cậy'
        : { EAUTH: 'Sai tên đăng nhập hoặc mật khẩu SMTP', ECONNECTION: 'Không kết nối được máy chủ SMTP (kiểm tra địa chỉ và cổng)', ETIMEDOUT: 'Máy chủ SMTP không phản hồi', ESOCKET: 'Lỗi kết nối bảo mật (kiểm tra cổng và kiểu bảo mật)', EDNS: 'Không tìm thấy tên máy chủ SMTP', EENVELOPE: 'Địa chỉ người nhận hoặc người gửi không hợp lệ' }[e.code] || 'Gửi email lỗi';
    throw new Error(`${hint} (${e.code || 'lỗi'}${e.responseCode ? ' ' + e.responseCode : ''})`);
  }
}

export const emailChannel = {
  id: 'email',
  label: 'Email',
  isReady: (db) => getSetting(db, 'email_enabled') === '1' && !!getSetting(db, 'smtp_host'),
  addressOf: (user) => user.email || null,
  send: (db, user, msg) => sendMail(db, user.email, msg.subject, msg.body, msg.attachments),
};
