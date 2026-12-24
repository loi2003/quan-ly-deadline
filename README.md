# Quản lý deadline

Phần mềm web nội bộ để giao việc, theo dõi hạn và nhắc hạn tự động cho các phòng ban. Phần mềm chạy trên một máy trong công ty (gọi là **máy chủ**); mọi người mở bằng trình duyệt trên máy tính hoặc điện thoại trong cùng mạng công ty. Không dùng dịch vụ trả phí nào.

Mục lục: [Cài trên Windows](#1-cài-trên-windows) · [Mở lần đầu](#2-mở-lần-đầu-và-tạo-admin) · [Tự khởi động](#3-tự-khởi-động-cùng-máy-windows) · [Cài trên Linux](#4-cài-trên-linux) · [Cách dùng](#5-cách-dùng) · [Nhắc hạn](#6-nhắc-hạn-email-và-zalo) · [Báo cáo](#7-báo-cáo-và-cách-tính) · [Sao lưu, khôi phục](#8-sao-lưu-và-khôi-phục) · [Quên mật khẩu](#9-quên-mật-khẩu) · [Cập nhật, chuyển máy](#10-cập-nhật-và-chuyển-máy) · [An toàn](#11-lưu-ý-an-toàn) · [Xử lý sự cố](#12-xử-lý-sự-cố)

---

## 1. Cài trên Windows

Làm một lần trên máy chủ. Máy chủ nên là máy bật suốt giờ làm việc.

1. **Cài Node.js:** mở <https://nodejs.org>, tải bản **LTS**, chạy file vừa tải và bấm Next đến hết.
2. **Chép thư mục phần mềm** vào máy chủ, ví dụ `C:\quan-ly-deadline`.
3. **Bấm đúp `cai-dat.bat`** trong thư mục đó. Chờ đến khi hiện `CAI DAT XONG`. Bước này cần Internet.
4. **Bấm đúp `chay.bat`**. Cửa sổ đen hiện ra hai loại địa chỉ:
   - `Trên máy này: http://localhost:3000`
   - `Máy khác trong mạng: http://192.168.x.x:3000` — đây là địa chỉ gửi cho mọi người.

Đóng cửa sổ đen là tắt phần mềm. Để phần mềm tự chạy ngầm mỗi khi máy bật, xem [mục 3](#3-tự-khởi-động-cùng-máy-windows).

## 2. Mở lần đầu và tạo admin

1. **Trên chính máy chủ**, mở trình duyệt vào <http://localhost:3000>. Tài khoản admin đầu tiên chỉ tạo được từ máy chủ.
2. Điền họ tên, tên đăng nhập, email và mật khẩu (ít nhất 8 ký tự) rồi bấm tạo.
3. Vào thẻ **Phòng ban** để thêm phòng ban, rồi thẻ **Người dùng** để thêm người. Mỗi người mới có một **mật khẩu tạm chỉ hiện một lần**; chép và gửi riêng cho họ. Họ phải đổi mật khẩu ở lần đăng nhập đầu.
4. Gửi mọi người địa chỉ `http://192.168.x.x:3000` (dòng "Máy khác trong mạng"). Trên điện thoại, kết nối Wi-Fi công ty rồi mở địa chỉ đó.

Nếu máy khác không mở được, xem [mục 12](#12-xử-lý-sự-cố).

## 3. Tự khởi động cùng máy (Windows)

1. Đóng cửa sổ `chay.bat` nếu đang mở.
2. **Bấm chuột phải** vào `bat-tu-khoi-dong.bat`, chọn **Run as administrator**.

Từ đó phần mềm chạy ngầm, tự bật lại mỗi khi máy khởi động (không cần ai đăng nhập Windows), và Windows Firewall được mở cổng 3000 cho mạng nội bộ. Nhật ký chạy nằm ở `data\nhat-ky.log`.

Các file đi kèm, đều bấm chuột phải và chọn **Run as administrator**:

| File | Tác dụng |
|---|---|
| `tam-dung.bat` | Dừng phần mềm đang chạy ngầm (cần làm trước khi khôi phục dữ liệu hoặc cập nhật) |
| `chay-lai.bat` | Chạy lại sau khi tạm dừng |
| `tat-tu-khoi-dong.bat` | Bỏ hẳn chế độ tự khởi động |

## 4. Cài trên Linux

Ví dụ cho Ubuntu/Debian, chạy bằng tài khoản có quyền `sudo`.

```bash
# 1. Cài Node.js LTS (bản 22.13 trở lên) theo hướng dẫn tại https://nodejs.org/en/download
node -v

# 2. Chép phần mềm vào /opt/quan-ly-deadline rồi tải thư viện
sudo useradd --system --home /opt/quan-ly-deadline deadline
sudo chown -R deadline: /opt/quan-ly-deadline
cd /opt/quan-ly-deadline
sudo -u deadline npm install --omit=dev

# 3. Chạy thử (Ctrl+C để dừng)
sudo -u deadline npm start

# 4. Tự khởi động cùng máy
sudo cp linux/quan-ly-deadline.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now quan-ly-deadline
sudo systemctl status quan-ly-deadline      # xem trạng thái
journalctl -u quan-ly-deadline -f           # xem nhật ký
```

Nếu đặt phần mềm ở thư mục khác hoặc dùng tài khoản khác, sửa `User` và `WorkingDirectory` trong file `.service` trước khi chép. Nếu máy có tường lửa: `sudo ufw allow from 192.168.0.0/16 to any port 3000 proto tcp` (đổi dải địa chỉ cho đúng mạng công ty).

Dừng và chạy lại: `sudo systemctl stop quan-ly-deadline`, `sudo systemctl start quan-ly-deadline`.

## 5. Cách dùng

| Vai trò | Được làm gì |
|---|---|
| **Admin** | Xem và sửa mọi thứ; thêm, sửa, ngừng dùng phòng ban và người dùng; cài đặt nhắc hạn, email, Zalo, báo cáo, sao lưu |
| **Trưởng phòng** | Tạo, giao, sửa, xóa task trong phòng mình; nhập Excel; xem báo cáo phòng mình |
| **Nhân viên** | Chỉ xem task giao cho mình và cập nhật trạng thái |

Quyền được kiểm tra ở máy chủ, không chỉ ẩn nút trên giao diện.

- **Task:** có tên, mô tả, phòng ban, người phụ trách, hạn (ngày và giờ), trạng thái (Chưa làm, Đang làm, Hoàn thành), ngày hoàn thành và lịch sử thay đổi.
- **Trễ hạn** do phần mềm tự tính: chưa Hoàn thành mà đã qua hạn. Không ai chọn tay được.
- **Sắp đến hạn:** còn tối đa 3 ngày (admin đổi được trong thẻ Cài đặt).
- **Tổng quan** (thẻ Tổng quan): xem theo tuần — các task đang trễ, task đến hạn từng ngày, và bảng tóm tắt theo người (trưởng phòng và admin). Nhân viên chỉ thấy việc của mình.
- **Ghi chú:** mở một task, gõ vào ô Ghi chú rồi bấm **Gửi ghi chú**. Ai xem được task (người phụ trách, trưởng phòng, admin) đều ghi và đọc được; ghi chú nằm trong lịch sử của task.
- **Task lặp lại:** khi tạo hoặc sửa task, chọn **Lặp lại định kỳ** (hằng tuần, tháng, quý, năm). Khi task được chuyển sang Hoàn thành, phần mềm tự tạo task kỳ kế tiếp với cùng tên, mô tả, người phụ trách. Hạn ngày 31 thì tháng thiếu ngày sẽ lấy ngày cuối tháng. Chưa hoàn thành kỳ này thì chưa có kỳ sau.
- **Xuất Excel:** ở thẻ Task, bấm **Xuất Excel** cạnh số task để tải danh sách theo đúng bộ lọc đang chọn.
- **Nhập Excel** (thẻ Nhập Excel): tải file mẫu, điền, tải lên. Phần mềm cho xem trước và báo lỗi từng dòng; chỉ lưu khi không còn dòng lỗi. Ngày viết theo **ngày/tháng/năm**, ví dụ `20/01/2027` hoặc `20/01/2027 17:00`. Các cột: Tên task, Mô tả, Phòng ban, Người phụ trách, Hạn, Trạng thái, Ngày hoàn thành.

## 6. Nhắc hạn, Email và Zalo

Admin cài đặt trong thẻ **Cài đặt**.

**Quy tắc nhắc**

- Người phụ trách được nhắc khi còn **7, 5, 3, 1 ngày** (sửa được), lúc **08:00** (sửa được).
- Task trễ hạn: báo người phụ trách **và** trưởng phòng mỗi ngày cho đến khi xong.
- Task chưa có người phụ trách: nhắc trưởng phòng. Phòng không có trưởng phòng: nhắc admin.
- Mỗi người chỉ nhận **một tin gộp mỗi ngày trên mỗi kênh**. Khởi động lại máy không gửi trùng.
- Máy tắt đúng giờ gửi: khi bật lại trong ngày, phần mềm gửi bù.
- Gửi lỗi: tự thử lại sau 5, 15 và 60 phút; vẫn lỗi thì hiện trong **Nhật ký gửi** để admin bấm **Gửi lại**. Admin thấy dải cảnh báo đỏ ở đầu mọi trang khi hôm nay có tin gửi lỗi.
- Task tạo sau giờ gửi hôm nay sẽ được nhắc từ hôm sau, trừ khi admin bấm **Gửi ngay**.

**Email (SMTP)**

Nhập máy chủ SMTP, cổng, kiểu bảo mật, tên đăng nhập, mật khẩu; tích **Bật gửi qua email**; Lưu; rồi bấm **Gửi thử email**. Ví dụ với Gmail: máy chủ `smtp.gmail.com`, cổng `587`, bảo mật STARTTLS, tên đăng nhập là địa chỉ Gmail, mật khẩu là **mật khẩu ứng dụng** (tạo trong tài khoản Google sau khi bật xác minh 2 bước), không phải mật khẩu Gmail thường.

**Zalo Bot** (gói miễn phí: tối đa 50 người và 3.000 tin mỗi tháng; thẻ Cài đặt hiện số đã dùng)

1. Trong Zalo, tìm OA **Zalo Bot Manager**, chọn **Tạo bot** (tên bot phải bắt đầu bằng "Bot"). Zalo gửi **token** cho bạn qua tin nhắn.
2. Dán token vào thẻ Cài đặt, tích **Bật gửi qua Zalo**, Lưu, bấm **Gửi thử Zalo**.
3. Mỗi người tự liên kết: vào thẻ **Tài khoản**, bấm **Lấy mã liên kết**, rồi nhắn mã đó cho bot trong Zalo. Mã dùng một lần, có hiệu lực 15 phút.

**Bot tổng và bot của từng phòng (để có thêm hạn mức).** Mỗi bot miễn phí có 50 người và 3.000 tin mỗi tháng. Công ty 4 phòng dùng 5 bot: một **bot tổng** (admin nhập token ở thẻ Cài đặt; dùng cho admin, giám đốc và phòng chưa có bot riêng) và mỗi phòng một bot.

- **Trưởng phòng tự kích hoạt bot của phòng:** tạo bot bằng Zalo của mình (Zalo Bot Manager → Tạo bot), vào thẻ **Tài khoản**, dán token vào mục **Bot Zalo của phòng** rồi bấm **Kích hoạt**. Bot chạy ngay. Admin cũng nhập hộ được trong thẻ Cài đặt. Zalo không cho tạo bot tự động từ số điện thoại, nên bước tạo bot và dán token phải làm tay một lần.
- **Trưởng phòng nghỉ:** khi admin ngừng tài khoản (hoặc đổi vai trò, chuyển phòng) của trưởng phòng đã kích hoạt bot, bot của phòng tự tắt, phòng quay về bot tổng, và admin nhận cảnh báo cần bổ sung trưởng phòng. Trưởng phòng mới kích hoạt bot mới theo cách trên.
- **Phòng chưa có trưởng phòng** luôn hiện trên dải cảnh báo đỏ của admin cho tới khi được bổ sung.

**Admin gửi thông báo tới các phòng:** thẻ Cài đặt, mục **Gửi thông báo tới các phòng**: gõ nội dung, tích các phòng (không tích = toàn công ty), bấm **Gửi thông báo**. Mỗi người nhận qua Email và Zalo của mình; không ai phải liên kết thêm bot. Sau khi một phòng đổi bot, mọi người trong phòng phải vào thẻ Tài khoản lấy mã và gửi cho bot mới. Bảng **Tình trạng các bot** cho biết từng bot đã có bao nhiêu người liên kết và đã gửi bao nhiêu tin trong tháng.

**Thông báo ngay khi có thay đổi** (bật/tắt trong phần Lịch nhắc hạn của thẻ Cài đặt, mặc định bật):

- Được giao việc, bị chuyển việc cho người khác, hoặc đổi hạn: báo người phụ trách.
- Có ghi chú mới: nhân viên ghi thì báo trưởng phòng, trưởng phòng hoặc admin ghi thì báo người phụ trách.
- Tin được gửi trong vòng 30 giây qua Email và Zalo; nhiều thay đổi liền nhau gộp thành một tin. Người tự thao tác thì không nhận tin về việc mình vừa làm. Task nhập từ Excel không gửi thông báo ngay.

Phần mềm tự hỏi Zalo để nhận tin (long polling), nên **không cần mở cổng ra Internet**; máy chủ chỉ cần ra được Internet.

## 7. Báo cáo và cách tính

Thẻ **Báo cáo** (admin và trưởng phòng): chọn ngày, tháng hoặc quý; xem theo phòng và theo người; bấm **Xuất Excel**. File Excel có thêm danh sách từng task và nhóm của nó để đối chiếu.

| Chỉ số | Cách tính |
|---|---|
| Task thuộc kỳ | Task có **hạn** nằm trong kỳ (00:00 ngày đầu kỳ đến 23:59 ngày cuối kỳ). Task đã xóa không tính |
| Tổng | Số task thuộc kỳ = Xong đúng hạn + Xong trễ + Đang trễ + Còn hạn |
| Xong đúng hạn | Đã Hoàn thành, ngày giờ hoàn thành không muộn hơn hạn |
| Xong trễ | Đã Hoàn thành, ngày giờ hoàn thành muộn hơn hạn |
| Đang trễ | Chưa Hoàn thành và đã quá hạn, tính đến lúc xem báo cáo |
| Còn hạn | Chưa Hoàn thành và chưa quá hạn |
| Sắp đến hạn | Một phần của Còn hạn: hạn trong 3 ngày tới (theo cài đặt) |
| Tỷ lệ đúng hạn | Xong đúng hạn ÷ (Xong đúng hạn + Xong trễ + Đang trễ) × 100%. Task còn hạn chưa tính |
| Trễ từ trước kỳ | Task có hạn trước ngày đầu kỳ, đã quá hạn, đến nay chưa xong. Không cộng vào Tổng và Tỷ lệ |

Số liệu tính theo dữ liệu lúc xem, nên xem lại kỳ cũ sau khi task được cập nhật thì số sẽ đổi.

**Tự gửi báo cáo qua email** (thẻ Cài đặt, bật/tắt từng loại, mặc định tắt): trưởng phòng nhận báo cáo phòng mình, admin nhận báo cáo toàn công ty, kèm file Excel, gửi cùng giờ nhắc hạn. Báo cáo ngày là số liệu hôm qua; báo cáo tháng và quý gửi vào đầu kỳ mới cho kỳ vừa kết thúc.

## 8. Sao lưu và khôi phục

**Sao lưu tự động.** Mỗi ngày phần mềm tạo một bản trong `data\sao-luu\` (tên dạng `sao-luu-2026-12-24.db`) và giữ **14 bản** gần nhất. Admin xem tình trạng và bấm **Sao lưu ngay** trong thẻ Cài đặt. Nên chép thư mục `data\sao-luu` sang ổ đĩa khác hoặc USB định kỳ, vì nếu hỏng ổ cứng máy chủ thì cả dữ liệu lẫn bản sao lưu đều mất.

**Khôi phục.** Mở cửa sổ lệnh trong thư mục phần mềm (Windows: mở thư mục, gõ `cmd` vào thanh địa chỉ rồi Enter).

1. **Tắt phần mềm:** đóng cửa sổ `chay.bat`, hoặc chạy `tam-dung.bat` nếu đang chạy ngầm (Linux: `sudo systemctl stop quan-ly-deadline`).
2. Xem các bản đang có:
   ```
   node khoi-phuc.js
   ```
3. Khôi phục bản muốn dùng:
   ```
   node khoi-phuc.js sao-luu-2026-12-24.db
   ```
4. **Bật lại phần mềm** (`chay.bat`, `chay-lai.bat`, hoặc `sudo systemctl start quan-ly-deadline`).

Dữ liệu trước khi khôi phục không bị xóa: nó được giữ thành file `du-lieu-truoc-khi-khoi-phuc-....db` trong thư mục `data`. Mọi thay đổi sau ngày của bản sao lưu sẽ không còn trong dữ liệu mới.

## 9. Quên mật khẩu

- **Người dùng quên:** admin vào thẻ Người dùng, bấm đặt lại mật khẩu, gửi mật khẩu tạm cho họ.
- **Tài khoản bị khóa** do nhập sai 5 lần: tự mở sau 15 phút.
- **Admin quên:** trên máy chủ, mở cửa sổ lệnh trong thư mục phần mềm và chạy lệnh dưới đây (không cần tắt phần mềm). Lệnh in ra mật khẩu tạm.
  ```
  node dat-lai-mat-khau.js admin
  ```
  Thay `admin` bằng tên đăng nhập cần đặt lại. Chạy không kèm tên để xem danh sách tài khoản.

## 10. Cập nhật và chuyển máy

- **Toàn bộ dữ liệu nằm trong thư mục `data`.** Đừng xóa thư mục này.
- **Cập nhật bản mới:** tắt phần mềm, chép đè các file mới (giữ nguyên thư mục `data`), chạy lại `cai-dat.bat`, rồi bật phần mềm.
- **Chuyển sang máy khác:** cài như mục 1 trên máy mới, tắt phần mềm ở cả hai máy, chép thư mục `data` từ máy cũ sang, rồi bật.
- **Đổi cổng** (mặc định 3000): đặt biến môi trường `PORT` trước khi chạy. Trên Windows, nếu dùng tự khởi động thì thêm dòng `set PORT=8080` (số cổng mới) ngay trước dòng `node ...` trong `windows\chay-nen.bat`, sửa `$port = 3000` trong `windows\tu-khoi-dong.ps1`, rồi chạy lại `bat-tu-khoi-dong.bat`.

## 11. Lưu ý an toàn

- Phần mềm dùng cho **mạng nội bộ**. Không mở cổng 3000 ra Internet: kết nối là HTTP, không mã hóa.
- Mật khẩu người dùng được băm, không ai xem lại được. Sai 5 lần thì khóa 15 phút.
- **Mật khẩu SMTP và token Zalo** lưu trong file `data\du-lieu.db` và trong các bản sao lưu, không mã hóa. Chỉ để người có trách nhiệm truy cập thư mục `data`, và giữ bản sao lưu ở nơi an toàn.
- Mật khẩu và token không được ghi vào nhật ký, và không hiện lại trên giao diện sau khi lưu.
- Trên Linux, thư mục `data` tự được đặt quyền chỉ tài khoản chạy phần mềm đọc được. Trên Windows, hãy đặt phần mềm ở thư mục mà người dùng thường của máy không mở được (ví dụ không đặt trong thư mục chia sẻ).
- Không đặt phần mềm sau một máy chủ trung gian (reverse proxy) trên cùng máy trước khi tạo xong admin đầu tiên, vì bước tạo admin đầu tiên dựa vào việc truy cập từ chính máy chủ.

## 12. Xử lý sự cố

| Hiện tượng | Cách xử lý |
|---|---|
| Máy khác không mở được địa chỉ | Kiểm tra cùng mạng với máy chủ; phần mềm đang chạy; tường lửa máy chủ cho phép cổng 3000 (chạy `bat-tu-khoi-dong.bat` sẽ tự mở cho mạng Domain/Private; nếu Windows xếp mạng công ty là "Public" thì đổi sang "Private" trong cài đặt mạng) |
| `Cổng 3000 đang được dùng` | Phần mềm đã chạy sẵn (có thể đang chạy ngầm). Dùng `tam-dung.bat` hoặc đóng cửa sổ cũ |
| Địa chỉ máy chủ thay đổi sau khi khởi động lại | Nhờ người quản trị mạng đặt IP cố định cho máy chủ |
| Không nhận email nhắc | Thẻ Cài đặt: bấm **Gửi thử email** và đọc lỗi; xem **Nhật ký gửi**; kiểm tra người đó đã có email |
| Không nhận tin Zalo | Người đó đã liên kết chưa (thẻ Tài khoản); thẻ Cài đặt: chọn người đó rồi bấm **Gửi thử Zalo**; xem hạn mức tháng |
| Hôm nay có tin gửi lỗi | Thẻ Cài đặt hiện cảnh báo đỏ; mở **Nhật ký gửi** để xem lý do và bấm **Gửi lại** |

## Dành cho người kỹ thuật

- Node.js 22.13 trở lên, SQLite có sẵn trong Node (`node:sqlite`), máy chủ HTTP có sẵn, giao diện JavaScript thuần. Chỉ 2 thư viện: `exceljs`, `nodemailer`.
- Múi giờ luôn là Asia/Ho_Chi_Minh (UTC+7), không phụ thuộc múi giờ của máy.
- Biến môi trường: `PORT` (3000), `DATA_DIR` (`./data`), `BACKUP_DIR` (`DATA_DIR/sao-luu`).
- Chạy test: `npm install` rồi `npm test`. Test dùng kênh gửi giả và đồng hồ giả, không gửi tin thật.
- Thêm kênh thông báo mới (ví dụ Telegram): tạo một file trong `src/channels/` theo mẫu `email.js` hoặc `zalo.js` rồi thêm vào `src/channels/index.js`.
