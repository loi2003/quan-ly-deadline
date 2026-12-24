// Danh sách kênh thông báo. Mỗi kênh là một đối tượng:
//   { id, label, maxLength?, isReady(db), addressOf(user, db), send(db, user, { subject, body }) }
// Muốn thêm Telegram sau này: tạo channels/telegram.js theo đúng khuôn này rồi thêm vào mảng dưới.
import { emailChannel } from './email.js';
import { zaloChannel } from './zalo.js';

export const createChannels = () => [emailChannel, zaloChannel];
