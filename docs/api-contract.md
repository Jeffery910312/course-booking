# Course Booking v0.9.0 後端 API 合約

本版單一營運組織，單筆訂單一張卡。所有路徑以 `/api/v1` 開頭，健康檢查除外。前端部署使用同源相對路徑。Vite 開發時將 /api 與 /health proxy 到 http://127.0.0.1:3000。API 偵測到 apps/web/dist/index.html 時同埠提供 SPA，前端更新後重啟後端。

## Windows 開發

在 D:\MyProgram\course-booking 執行下列命令。

```powershell
npm.cmd ci
npm.cmd run dev
```

Node.js 24.22.1。未設定 DATABASE_URL 時以本機一般使用者啟動 PostgreSQL 18，僅綁 127.0.0.1:55432，自動跑 migration 與初次 demo seed。資料與本機隨機密碼分別在 .local-pg-data、.local-pg-key，兩者均須保護。Ctrl+C 關閉。預設 API 綁 0.0.0.0:3000，只供可信任開發網路。手機瀏覽 http://電腦區網IP:3000 需防火牆允許，且有前端 build。公開前撤除所有 demo 帳號，改用 TLS、NODE_ENV=production 及安全 Cookie。勿將預設示範環境公開。

其他命令需要在根目錄執行。未設定 DATABASE_URL 時不要同時啟動多份本機 PG。

|指令|作用|
|---|---|
|npm.cmd run pg|只啟動內嵌資料庫|
|npm.cmd run migrate|套用有校驗碼的 SQL migration，不建立 demo|
|npm.cmd run seed|先 migration，再為尚無 ACTIVE 使用者的開發庫建立 demo|
|npm.cmd start|啟動已完成 migration 的 API，不補 seed|
|npm.cmd run typecheck|後端、共享套件、測試 strict TypeScript|
|npm.cmd test|獨立隨機埠、臨時 PostgreSQL、自動建表、seed 及 Vitest，忽略外部 DATABASE_URL|

外部 PG 需支援 btree_gist、sha256、xid8。將 .env.example 複製為 .env，設定 DATABASE_URL（雲端使用驗證伺服器憑證的 TLS）後執行 migrate。外部開發庫需明訂 ALLOW_DEMO_SEED=yes 且非 production 才可 seed。正式庫須另建安全管理員與專用角色，migration 帳號與 runtime 帳號分開。這版沒有託管資料庫、雲端流量切換器或自動提升備援。切勿以正式資料做示範或測試。外部庫的初始租約 local / 1 僅 45 秒，管理者應在啟動時確認唯一寫入節點並安全授權，過期時停止寫入。不可同時部署相同 NODE_ID 的兩份服務。詳見文末。

### 本機示範帳號

密碼預設 `Local-demo-2026!`，初次執行 seed 前可以 DEMO_PASSWORD 覆寫。之後不會覆蓋原密碼。測試使用另一組密碼。示範學生無初始點數，請先購卡並用管理員核帳。

|角色|Email|
|---|---|
|ADMIN|admin@demo.test|
|TEACHER|teacher@demo.test|
|TEACHER|teacher2@demo.test|
|STUDENT|student@demo.test|

### 請求慣例

* JSON UTF-8，直接回傳物件或陣列，不包 data。成功 200。時間採 ISO 8601 含 Z 或 offset，最多毫秒，日期 YYYY-MM-DD。區間 [start,end)，課卡截止時間包含端點。id 為 UUID。全版金額為「分」、點數為「百分之一點」的十進位字串，例如 8000 元為 "800000"，半點為 "50"，絕不轉 JS Number。人數、分鐘、門檻及基點為整數。
* 登入後 fetch 使用 credentials: 'include'，Cookie sid 為 HttpOnly、SameSite=Lax，預設 12 小時。重整時 GET /me 取得 csrfToken。所有已登入的 POST、PATCH、DELETE 帶 X-CSRF-Token。除 `/auth/*` 與 Kiosk 進出端點外，已登入寫入一律帶 Idempotency-Key（8–128 字元英數及 -_.:，建議 crypto.randomUUID()）。同一操作重送需沿用同一 Key、URL 與完整 JSON，新操作要換 Key。預覽也使用新 Key。請求內容不同重用 Key 回 409。
* 下表 A 為依資源授權的管理端點，F 為依資源授權且寫入須重驗密碼的管理端點，T 為 TEACHER，S 為 STUDENT，U 為任一已登入身分。GET 不需二次驗證。重驗密碼可用 `X-Reauth-Password-B64`（以 UTF-8 編碼密碼後做標準 Base64）或相容標頭 `X-Reauth-Password`，只在 HTTPS 傳送，不持久保存或寫入 log。空 body 用 {}。無篩選參數的 GET 不接受額外 query。
* 角色授權與重驗密碼是兩道獨立檢查。F 標示端點需要重驗密碼，實際可操作角色由路徑及資料範圍決定。若同時帶兩種密碼標頭，以 `X-Reauth-Password-B64` 為準。格式錯誤或密碼不符回 403 `REAUTH`。
* 錯誤格式 {error,message?}。400 INVALID / IDEMPOTENCY_REQUIRED，401 UNAUTHORIZED，403 FORBIDDEN / REAUTH / CSRF，404 NOT_FOUND（也可能是對象狀態不可操作），409 CONFLICT / FULL / INSUFFICIENT_POINTS / IDEMPOTENCY_CONFLICT / PERIOD_CLOSED，429 RATE_LIMIT，503 FENCED，500 INTERNAL。503 不得離線承諾成功。未知提交結果先用原 Key 查回，授權及 CSRF 仍會重驗。
* 所有業務資料表列通常含 id、created_at。以下列出 UI 需要的欄位，? 表示可省略，可空外鍵回 null。除特別標示外，建立或修改回單筆，列表回陣列。
* 伺服器回傳 `Permissions-Policy: camera=(self), microphone=(), geolocation=()`。同源報到頁可向瀏覽器請求相機權限，仍須符合瀏覽器的安全內容條件並由使用者授權。

```ts
const login = await fetch('/api/v1/auth/login', {
  method:'POST', credentials:'include',
  headers:{'Content-Type':'application/json'},
  body:JSON.stringify({email,password})
}).then(r=>r.json())
const bookingKey = crypto.randomUUID()
const result = await fetch('/api/v1/bookings', {
  method:'POST', credentials:'include',
  headers:{'Content-Type':'application/json','X-CSRF-Token':login.csrfToken,
    'Idempotency-Key':bookingKey},
  body:JSON.stringify({session_id})
})
```

### 管理角色與重驗密碼矩陣

| 作業 | 可用角色 | 重驗密碼 |
|---|---|---|
| 營運儀表板 | ADMIN、OPS_ADMIN、FINANCE_ADMIN、SYSTEM_ADMIN。金額由 ADMIN／FINANCE_ADMIN 查看 | 無 |
| 營運數據分析（`analytics`） | ADMIN、OPS_ADMIN、FINANCE_ADMIN。金額限 ADMIN／FINANCE_ADMIN，僅具 SYSTEM_ADMIN 回 403 | 無 |
| 查閱教室設定 | ADMIN、OPS_ADMIN、FINANCE_ADMIN、SYSTEM_ADMIN | 無 |
| 修改教室設定、發布電子切結書新版本 | ADMIN、SYSTEM_ADMIN | 無 |
| 查閱電子切結書歷史版本與簽署數 | ADMIN、SYSTEM_ADMIN、OPS_ADMIN | 無 |
| 查閱後台交易收據、編輯買受人與重開付款資訊 | ADMIN、FINANCE_ADMIN | 無 |
| 排課、名冊、眷屬、代點名與代完課、一般代客預約／取消／候補 | ADMIN、OPS_ADMIN；名冊的指定財務查閱亦開放 FINANCE_ADMIN | 一般作業無；停課退點、期班／特別課等標 F 作業須重驗 |
| 代取消並免收遲取消費 | ADMIN、FINANCE_ADMIN | 有，僅 `waive_late_fee=true` |
| 櫃檯 QR 報到、今日報到進度、師資可授課程配對（`checkin`、`teacher-courses`） | ADMIN、OPS_ADMIN | 無 |
| 老師 QR 報到 | TEACHER，限實際授課老師 | 無 |
| 課卡凍結歷史（`GET /admin/cards/:id/freezes`） | ADMIN、OPS_ADMIN、FINANCE_ADMIN | 無 |
| 課卡凍結及手動解凍 | ADMIN、FINANCE_ADMIN | 有 |
| 櫃檯代建單與預覽 | ADMIN、OPS_ADMIN、FINANCE_ADMIN | 無 |
| 一鍵現金開卡、退款、銀行核帳、薪資與月結寫入 | ADMIN、FINANCE_ADMIN | 有 |
| 認領碼核發 | ADMIN、OPS_ADMIN、SYSTEM_ADMIN | 有 |
| 調整角色／停權／管理員重設密碼 | ADMIN、SYSTEM_ADMIN，受目標帳號限制 | 有 |
| 並行對帳／批次遷移 | ADMIN、SYSTEM_ADMIN | 並行比對無；標 F 的遷移寫入有 |
| 公告管理／通知派送 | 公告為 ADMIN、OPS_ADMIN；通知派送另開放 SYSTEM_ADMIN | 無 |

多角色帳號合併授權，但每次操作仍須通過資料歸屬與狀態檢查。角色或停權操作會保護最後一個 ACTIVE 的 ADMIN；SYSTEM_ADMIN 無權管理或授予 ADMIN。授課者的名單及出勤維護僅限本人實際授課場次。

### 免登入公開查詢

以下端點使用 `/api/v1` 前綴。每支公開 GET 依請求來源 IP 限流 120 次／分鐘，超過回 429。只有私教時段查詢接受 query 參數。預約、報名或購卡需使用登入後的 API。

| 方法及路徑 | 回傳範圍 |
|---|---|
| GET /public/sessions | 已發布且未開課的有效場次。含場次 ID、時間、容量、剩餘席位、課程／教室／師資名稱、點數及適用的特別課和早鳥欄位 |
| GET /public/card-plans | 啟用且在販售期間的 GENERAL 方案。含名稱、價格、點數、分類、啟用與效期設定、新客限制、販售起訖及配額欄位。售罄方案仍可查詢 |
| GET /public/teachers | 啟用師資的 `id,name,nickname,specialties,avatar_url`，共五欄。`name` 為老師本名，回應不含 email、phone 或其他私密欄位 |
| GET /public/cohorts | OPEN 且有未來已發布場次的期班。含簡介、課程／師資／教室、容量、報名截止、價格、剩餘席位及精簡 `sessions[]` |
| GET /public/special-classes | 已發布且未開課的特別課。含簡介、客座師資、時間、課程／教室、點數、直購／早鳥價與剩餘席位 |
| GET /public/waiver | 目前啟用的電子切結書 `{id,version,title,content,created_at}` |
| GET /public/settings | 教室品牌、主題與營運設定。回傳 14 個設定欄位與 `updated_at`，不含 `id` 或 `updated_by` |
| GET /public/appointments/slots | 指定台北日期的一對一私教可預約時段，參數與回傳見[一對一私教自助預約](#一對一私教自助預約) |

## 教室品牌與主題設定

| 方法及路徑 | 權限 | 輸入與回應 |
|---|---|---|
| GET /public/settings | 公開 | 無 query。每來源 IP 120 次／分鐘。回傳下列 14 個欄位與 `updated_at` |
| GET /admin/settings | ADMIN、SYSTEM_ADMIN、OPS_ADMIN、FINANCE_ADMIN | 無 query。回傳完整設定，包含 `id=1`、`updated_at`、`updated_by`。尚無操作人時 `updated_by=null` |
| PATCH /admin/settings | ADMIN、SYSTEM_ADMIN | 嚴格 JSON，至少提供一個可寫欄位，共 12 個。只更新送出的欄位，回傳完整設定 |

| 欄位 | 格式與限制 | 預設 |
|---|---|---|
| `studio_name` | 字串，1–60 字元 | 日常教室 |
| `studio_subtitle` | 字串，最多 120 字元 | 課程預約與教室營運 |
| `logo_style` | 唯讀，固定 `BRAND` | `BRAND` |
| `logo_text` | 唯讀，固定空字串 | 空字串 |
| `theme_preset` | `FOREST`、`TERRACOTTA`、`OCEAN`、`PLUM`、`SLATE`、`ESPRESSO`、`CUSTOM` | `FOREST` |
| `custom_primary_hex` | `#RRGGBB` 或 `null` | `null` |
| `custom_accent_hex` | `#RRGGBB` 或 `null` | `null` |
| `default_color_mode` | `AUTO`、`LIGHT`、`DARK` | `AUTO` |
| `border_radius_style` | `ROUNDED`、`BALANCED`、`SHARP` | `ROUNDED` |
| `contact_phone` | 字串，最多 60 字元 | 空字串 |
| `contact_address` | 字串，最多 200 字元 | 空字串 |
| `business_hours` | 字串，最多 200 字元 | 空字串 |
| `announcement_banner` | 字串，最多 240 字元 | 空字串 |
| `booking_cancel_hours_default` | 整數，0–720 小時 | 12 |

Migration 021 將官方品牌圖標固定為 `logo_style='BRAND'`、`logo_text=''`，並以資料庫 `studio_logo_locked` 約束鎖定。公開及管理端 GET 保留兩個欄位以維持相容。PATCH 白名單排除兩個欄位，即使送入固定值也回 400 `INVALID`。

文字欄位會去除首尾空白。色碼須有 `#` 加六位十六進位字元，儲存前轉大寫。傳 `null` 可清除色碼。合併既有設定與本次修改後，若主題為 `CUSTOM`，必須有 `custom_primary_hex`。切換至自訂主題時可沿用已儲存的主色，輔色可為 `null`。若缺主色，回 400 `CUSTOM_THEME_COLOR_REQUIRED`。空物件、未知欄位或不符格式的值回 400 `INVALID`。

寫入須帶 `X-CSRF-Token` 與 `Idempotency-Key`。伺服器在交易內鎖定設定列、更新 `updated_at` 與 `updated_by`，並將操作人與修改前的設定寫入稽核紀錄。

切換自訂主題的 PATCH 範例

```json
{
  "theme_preset": "CUSTOM",
  "custom_primary_hex": "#3a6052",
  "custom_accent_hex": "#d6a358",
  "border_radius_style": "BALANCED"
}
```

## 認證、名冊與排課

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|POST /auth/login|公開|email,password → `{user,csrfToken}`，`user` 見[帳號本名、暱稱與頭像](#帳號本名暱稱與頭像)|
|GET /me|U|同登入回應|
|PATCH /me/account|U|部分更新本人 `{real_name?,nickname?,avatar_mode?,avatar_data_url?}`，回 `{user}`|
|POST /auth/logout|U|{} → {ok:true}|
|POST /auth/logout-all|U|{} → `{ok,revoked_sessions}`，撤銷本人所有登入工作階段|
|POST /me/password|U|`{current_password,new_password}`，新密碼 12–256 字元。須 CSRF 與 Idempotency-Key → `{ok,revoked_sessions}`，撤銷其他裝置工作階段，保留目前裝置|
|POST /admin/users/:id/reset-password|F|`{reason}` → 核發一次性重設碼並撤銷目標工作階段。同 Key 重送不再回傳明碼|
|POST /admin/users/:id/status|F|`{status,reason}`，status 限 `ACTIVE`、`SUSPENDED`；停權撤銷登入工作階段|
|POST /admin/users/:id/roles|F|`{roles,reason}` → `{id,roles}`，提交完整欲保留的管理角色清單。既有師生身分會保留；新增師生身分需對應主檔。管理員不可移除自己的全部管理角色。非 ADMIN 為自己新增任何管理角色回 403 FORBIDDEN|
|POST /auth/claim/request|公開|email → {ok:true}，不透露是否存在，登記請求，由櫃檯核對身分|
|GET /admin/claims|A|待認領申請 [{user_id,email,created_at}]|
|POST /admin/claims/:id/issue|F|:id 是 user_id，reason → {code}，櫃檯私下交付一次性碼，有效 15 分鐘，重發使舊碼失效。同 Key 再送只回 {issued:true,code:null}，未保存明碼，遺失需換 Key 重新核發|
|POST /auth/claim/verify|公開|code,password（12–256 字元）→ {ok:true}，再登入|
|GET /admin/students、/admin/teachers|A|名冊含 `id,user_id,name,email,phone,status,real_name,nickname,avatar_mode,avatar_url,line_linked,line_picture_url`|
|POST /admin/students、/admin/teachers|A|`{email,name,nickname?,phone?,...}`，`name` 為本名。建立待認領帳號，回名冊主檔列|
|PATCH /admin/students/:id、/admin/teachers/:id|A|`{name?,nickname?,phone?,...}` → 更新並回名冊主檔列|
|GET /me/profile、PATCH /me/profile|S|查詢本人資料，或部分更新 `{health_note?,emergency_contact_name?,emergency_contact_phone?,birth_date?}`。回應含本名、暱稱與頭像欄位|
|GET /admin/students/:id/profile|A|學員名片、LINE 綁定狀態、眷屬、課卡、點數摘要、近期預約／訂單與期班；帳務金額僅具財務讀權限可見，傷病及緊急聯絡資料僅具營運讀權限可見|
|POST /admin/students/:id/dependents、DELETE /admin/dependents/:id|A|新增 `{name,relationship?,notes?}` 或刪除指定眷屬|
|GET /teachers/me/schedule|T|原排班或實際排班場次列（含課程 name、room_id、room_name）|
|GET /teachers/me/availability、GET /teachers/me/time-offs|T|本人有效固定可排時段及請假紀錄，新增及取消見[老師自助排班與請假](#老師自助排班與請假)|

`credential_version` 是伺服器內部資料，登入與受保護寫入會核對版本及有效工作階段。改密、重設密碼、角色或帳號狀態變更會遞增版本、作廢舊認領／重設碼並撤銷既有工作階段。本人改密保留目前工作階段；其他失效的工作階段須重新登入。

### 忘記密碼自助重設

兩支公開 POST 均使用嚴格 JSON，不需登入、CSRF 或冪等鍵。正式環境依來源 IP 限流，超過回 429。

| 路徑 | 請求與結果 |
|---|---|
| `POST /auth/password-reset/request` | `{email}`，每分鐘 5 次。有效格式的請求不論帳號存在、停用、封存或待認領均回 200 `{"ok":true,"message":"若帳號存在，我們已透過綁定的通知管道發送重設資訊。"}` |
| `POST /auth/password-reset/confirm` | `{token,new_password}`，每分鐘 10 次，新密碼 12–256 字元。成功回 `{"ok":true}`，需重新登入。重設碼無效、已使用、過期或帳號不再啟用時回 409 `INVALID_RESET_TOKEN` |

只有 ACTIVE 帳號會取得 30 分鐘有效的單次重設碼，新申請作廢先前未用的碼。`password_reset_tokens` 保存 SHA-256 摘要，稽核不記明碼。已綁 LINE 才將含碼的 `PASSWORD_RESET` 訊息排入通知佇列，管理端 `GET /admin/notifications` 遮蔽內容。HTTP 200 不保證送達，也不代表寄出 Email。

確認時在交易外執行 scrypt，交易內鎖定帳號與權杖、更新密碼、遞增 `credential_version` 並作廢重設碼、全部工作階段及舊認領碼。提交後清除該帳號的登入失敗計數。

### 學員檔案與名冊

**360° 學員檔案**回傳 `{student,line_linked,dependents,cards,points_summary,bookings,orders,cohort_enrollments,waiver}`。近期預約最多 50 筆、訂單最多 30 筆。ADMIN／OPS_ADMIN 可讀傷病、緊急聯絡、生日、管理備註、標籤及眷屬備註。ADMIN／FINANCE_ADMIN 可讀課卡、預約與訂單金額。欄位依角色省略，接收端須容許缺欄。本人 `/me/profile` 可讀自己的個人資料及 LINE 綁定狀態，PATCH 只接受表列的四個本人欄位。後台學生名冊新增／編輯另支援 `member_no,admin_note,tags` 與前述本人欄位。

管理端名冊、360° 檔案的 `student` 與本人 `/me/profile` 都回傳 `name,real_name,nickname,avatar_mode,avatar_url,line_linked,line_picture_url`。名冊及 360° 檔案以本名為主，暱稱與頭像輔助辨識。管理端建立或修改名冊時，`nickname` 去除首尾空白後最多 60 字元，寫入使用者帳號。PATCH 省略暱稱時保留原值，傳空字串可清除。主檔的 `name` 由資料庫觸發器同步到帳號本名。名冊 POST／PATCH 回傳主檔列，完整頭像投影由 GET 提供。

### 帳號本名、暱稱與頭像

`GET /me`、密碼登入、會員註冊及 LINE／LIFF 登入的 JSON 回應均在 `user` 物件中提供 `id,email,roles,teacher_id,student_id` 與下列欄位。

| 欄位 | 規格 |
|---|---|
| `real_name` | 本名。帳號欄位為空時依序取學員本名、老師本名或 Email 的 @ 前段 |
| `nickname`、`display_name` | 暱稱可為空字串。`display_name` 優先顯示非空白暱稱，其次顯示本名 |
| `avatar_mode`、`avatar_url` | 模式為 `DEFAULT`、`CUSTOM` 或 `LINE`。自訂模式回已儲存的 Data URL，LINE 模式回符合 HTTPS 條件的頭像網址，預設或沒有可用網址時回 `null` |
| `line_linked`、`line_picture_url` | 是否已綁定 LINE，以及 LINE 身分紀錄的原始圖片網址，缺值時網址為 `null`。顯示頭像時使用解析後的 `avatar_url` |

`PATCH /me/account` 開放任何已登入角色（`ANY`），需帶 `X-CSRF-Token` 與 `Idempotency-Key`，成功寫入 `audit_logs`。嚴格 JSON 至少包含一欄。`real_name` 去除首尾空白後須為 1–120 字元，修改時同步該帳號的 `students.name`／`teachers.name`。`nickname` 去除首尾空白後最多 60 字元，空字串可清除。

`avatar_data_url` 省略時保留原圖，傳 `null` 清除。上傳新圖時若省略 `avatar_mode`，自動切換至 `CUSTOM`。單獨切換模式會保留已存的自訂圖，可再切回。後端只接受 PNG、JPEG 或 WebP 的 Base64 Data URL，驗證宣告格式與二進位檔頭（Magic Bytes）、Base64 正規編碼及 128 KiB（131,072 bytes）解碼上限，也限制完整字串至 200,000 字元。SVG、GIF 及任意外部 URL 均拒絕。

| 狀態 | 錯誤碼 | 觸發條件 |
|---|---|---|
| 400 | `INVALID_AVATAR_IMAGE` | Data URL 格式、編碼或檔頭不符，或超過大小上限 |
| 400 | `AVATAR_IMAGE_REQUIRED` | 更新後為 `CUSTOM`，但沒有自訂圖 |
| 409 | `LINE_NOT_LINKED` | 更新後為 `LINE`，但帳號未綁定 LINE |
| 409 | `LINE_AVATAR_UNAVAILABLE` | 已綁定 LINE，但沒有可解析的 HTTPS 頭像網址 |

### 會員自助註冊與電子健康切結書

| 方法及路徑 | 權限 | 輸入與回應 |
|---|---|---|
| GET /public/waiver | 公開 | 回目前啟用的模板 `{id,version,title,content,created_at}` |
| POST /auth/register | 公開 | 嚴格 JSON `{email,password,name,nickname?,phone?,health_note?,emergency_contact_name?,emergency_contact_phone?,waiver_accepted,waiver_version?}`。`name` 為本名。成功建立帳號、學員、簽署與登入工作階段，設定 `sid` Cookie，回 `{user,student,waiver,waiver_version,csrf,csrfToken}` |
| GET /me/waiver | S | 回 `{current,signed,needs_signing}`。`current` 為目前模板，`signed` 為最近一次簽署紀錄或 `null`。最近一次版本與目前版本不同或尚未簽署時，`needs_signing=true` |
| POST /me/waiver/sign | S | 嚴格 JSON `{version}`，正整數且須等於目前模板版本。帶 CSRF 與冪等鍵。回簽署紀錄，同一學員同一版本重簽會沿用原紀錄 |
| GET /admin/waiver-templates | ADMIN、SYSTEM_ADMIN、OPS_ADMIN | 無 query。依版本由新到舊回傳 `[{id,created_at,version,title,content,active,signed_count}]`，`signed_count` 為該模板的簽署紀錄數（JSON 整數） |
| POST /admin/waiver-templates | ADMIN、SYSTEM_ADMIN | 嚴格 JSON `{title,content}`。去除首尾空白後，標題須為 1–120 字元、內容 10–20,000 字元。帶 CSRF 與冪等鍵，回新模板，含 `active=true` 與 `signed_count=0` |

自助註冊每個來源 IP 每分鐘最多 10 次，超過回 429。設定 `ALLOW_SELF_REGISTRATION=false` 時回 403 `REGISTRATION_DISABLED`，未設定時開放。註冊只授予 `STUDENT` 角色，無需既有登入、CSRF 或冪等鍵。Email 轉小寫，重複回 409 `EMAIL_EXISTS`。密碼 12–256 字元，本名去除首尾空白後為 1–120 字元，暱稱最多 60 字元且省略時為空字串。電話與兩個緊急聯絡欄可省略或為 `null`，字串去除首尾空白後最多 240 字元。傷病備註可省略，字串去除首尾空白後最多 4,000 字元。

Migration 022 的 `guard_waiver_template_immutable` 限制既有模板只能切換 `active`，禁止修改 ID、建立時間、版本、標題或內文。修訂須發布新版本，保留既有簽署依據。

`waiver_accepted` 必須是布林 `true`。`waiver_version` 若提供須為正整數，省略時簽署交易當下的啟用版本，應送出使用者實際閱讀的版本。註冊或補簽若遇版本變更，回 409 `WAIVER_VERSION_MISMATCH`，重新載入切結書並請會員確認。簽署紀錄含 `id,created_at,student_id,template_id,version,content_digest,agreed_at,ip`，保存模板內容摘要、簽署時間與來源 IP。

360° 檔案的 `waiver` 固定含 `{current_version,signed,signed_version,agreed_at}`。無啟用模板時 `current_version=null`。沒有簽署時 `signed_version` 與 `agreed_at` 為 `null`。只有最近一次簽署與啟用模板版本相同時 `signed=true`。

發布模板時在同一交易內鎖定 `waiver_templates`，以歷史最大版本加一，停用舊版後建立唯一啟用的新版本，並留下稽核紀錄。管理 API 以新增版本更新內容，舊版標題、內容與版號保留，既有 `student_waivers` 維持不可變並繼續指向簽署當時的版本。下次查詢時，已簽舊版的學員會看到 `needs_signing=true`。

以下資源都有 GET /admin/{資源}（A）、POST /admin/{資源}、PATCH /admin/{資源}/:id。PATCH 使用完整表單，未提供的選填值會清空。除 sessions 外支援 DELETE /admin/{資源}/:id，回 {id}。價目規則刪除，其餘停用。courses、rooms、sessions、card-plans 同時支援 U 的 GET /{資源} 與 GET /{資源}/:id，僅列有效、未來開放資料。

|資源|寫入權限|完整表單及回應主要欄位|
|---|---|---|
|courses|A|name,category,type (GROUP / ONE_ON_ONE / WORKSHOP),duration_minutes,capacity,points_cost,min_attendees?（預設 0）,auto_cancel_mode?（NONE / HOURS_BEFORE / FIXED_TIME）,auto_cancel_hours?,auto_cancel_days_before?（0–30）,auto_cancel_minute?（台北 0–1439）；一對一容量 1|
|rooms|A|name,capacity,branch_id?|
|availability|A|teacher_id,weekday (0 日至 6 六),start_minute,end_minute（台北當日 0–1440）|
|time-offs|A|teacher_id,starts_at,ends_at,reason，已排課需先改派|
|price-rules|A|teacher_id,course_id,points_cost|
|sessions|A|course_id,scheduled_teacher_id,room_id?,starts_at,ends_at,capacity,points_cost_override?,cancel_hours? 預設 12；可覆寫 min_attendees,auto_cancel_mode,auto_cancel_hours,auto_cancel_days_before,auto_cancel_minute（省略時繼承課程設定）。GET 另含 name,room_name,points_cost,booked_count,actual_teacher_id,auto_cancel_at,status。有預約或候補後不能直接改時段|
|card-plans|F|name,price_minor（整元）,grant_points,category?,activation_mode,valid_days? 或 valid_months?,activation_days?（30）,fixed_from?,fixed_until?,first_time_only?（布林，建立預設 false，PATCH 省略時保留原值）,sale_starts_at?,sale_ends_at?,active?,max_sales?,per_student_max_sales?。ON_PURCHASE / ON_FIRST_SESSION 須選天或月其中一種，FIXED_PERIOD 要給起訖時間|

課程及場次資源另接受[預約時間窗選填欄位](#課程週期與場次的預約時間窗)。

`GET /card-plans`、`GET /admin/card-plans` 與 `GET /public/card-plans` 均回 `first_time_only`。一般方案設為 `true` 時，會員或櫃檯預覽、建立訂單及現金開卡都會檢查學員資格。已有任何未取消訂單（含待付款）或任何未作廢課卡時，回 409 `FIRST_TIME_ONLY`。正式下單在交易內鎖定學員再檢查，避免併發下單重複取得資格。

### 課卡方案預約上下架與限量發售

`POST /admin/card-plans` 與 `PATCH /admin/card-plans/:id` 接受選填的 `sale_starts_at`（上市時間）與 `sale_ends_at`（下架時間）。兩者使用含時區的 ISO 8601，或傳 `null` 表示該端無限制。兩端皆有值時，下架時間須晚於上市時間，否則回 400 `INVALID`。PATCH 使用完整表單，各時間欄位省略或傳 `null` 都會清空該端排程。布林欄位 `active` 在建立時預設為 `true`，PATCH 省略時沿用原值。

`GET /admin/card-plans` 回傳一般方案及依 PostgreSQL `clock_timestamp()` 即時計算的 `sale_status`，判定順序如下。

| `sale_status` | 條件 |
|---|---|
| `INACTIVE` | `active=false`，優先於排程時間 |
| `SCHEDULED` | 已啟用，且尚未到上市時間 |
| `ENDED` | 已啟用，且已到或超過下架時間 |
| `SOLD_OUT` | 已啟用且在販售窗口內，但已達方案總量上限 |
| `ON_SALE` | 已啟用、在販售窗口內，且總配額尚未用盡 |

`GET /public/card-plans`、`GET /card-plans`、`GET /card-plans/:id` 以 PostgreSQL `clock_timestamp()` 過濾，只回啟用且在販售窗口內的一般方案，並回傳 `sale_starts_at`、`sale_ends_at`。上市時間包含端點，下架時間排除端點。單筆查詢若查無符合條件的方案，回 404 `NOT_FOUND`。時間條件於查詢時計算，無須排程工作切換 `active`。售罄方案仍會顯示，以 `remaining_sales=0` 判斷售罄。`sale_status` 僅由管理端列表回傳。

| 配額欄位 | 規格 |
|---|---|
| `max_sales` | 方案總量上限。POST／PATCH 選填整數 1–1,000,000，`null` 表示不限總量 |
| `per_student_max_sales` | 該方案每名學員的上限。POST／PATCH 選填整數 1–10,000，`null` 表示不限每人數量 |
| `sold_count` | 已占用的方案配額，JSON 整數。計入該方案所有非 `CANCELLED` 的訂單，包含待付款、待核帳與已核帳 |
| `remaining_sales` | 有總量上限時為 `max(0, max_sales - sold_count)`，無總量上限時回 `null` |

兩種上限可獨立設定。完整 PATCH 省略或傳 `null` 都會清除對應上限。管理端列表與上述三支學員／公開查詢均回傳四個配額欄位。未付訂單一旦取消並提交，配額立即釋放。

### 課程、週期與場次的預約時間窗

課程及單場的建立與編輯，以及週期的建立與預覽，接受下列時間窗設定。

| 欄位 | 規格 |
|---|---|
| `booking_open_mode` | 課程及週期可用 `IMMEDIATE`、`DAYS_BEFORE`。單場可另選 `FIXED_TIME`。課程建立預設 `IMMEDIATE` |
| `booking_open_days_before` | `DAYS_BEFORE` 必須有整數 1–365。依場次的台北日曆日往前推指定天數 |
| `booking_open_minute` | 可為 `null`，或填台北當日午夜起算的整數分鐘 0–1439。`DAYS_BEFORE` 為 `null` 時以 00:00 開放 |
| `booking_open_at` | 單場 `FIXED_TIME` 須填含時區的 ISO 8601，且早於截止。單場 `DAYS_BEFORE` 由資料庫依台北日期與分鐘計算，`IMMEDIATE` 回 `null` |
| `booking_close_minutes_before` | 課前截止分鐘數，整數 0–10080，課程建立預設 0 |
| `booking_close_at` | 場次回傳欄位，由資料庫以開課時間減去課前截止分鐘數計算。0 分鐘表示開課時截止 |

課程 PATCH 省略時間窗範本欄位時保留原值。建立週期與新增或完整編輯單場時，省略範本欄位會重新繼承當前課程設定。可用 `null` 清除選填的天數或分鐘，但 `DAYS_BEFORE` 解析後須有天數，否則回 400 `INVALID`。週期改用 `IMMEDIATE` 時清空天數與分鐘，單場非 `DAYS_BEFORE` 模式也會清空這兩個欄位。週期建立會將解析後的設定寫入週期及每堂生成場次，各堂分別計算開放與截止時間。

`GET /public/sessions`、`GET /sessions` 和管理端場次列表都回傳場次的六個時間窗欄位。未開放或已截止預約的未來場次仍可出現在課表。預約開放時間包含端點，截止時間排除端點。

POST /admin/sessions/:id/substitute（A）傳 actual_teacher_id,reason → 更新場次。POST /admin/sessions/:id/cancel（F）傳 reason → 停課場次，已確認預約全退，已有點名拒絕。POST /admin/sessions/auto-cancel（F）傳 {} → {cancelled,session_ids}，針對已過 auto_cancel_at 且人數不足 min_attendees 之場次執行自動停課與原路全額退點（每分鐘背景工作亦自動執行）。教師沒有設定任何固定排班時視為可排，仍會檢查請假及重疊。

### 老師申請代課與管理端審核

`PATCH /admin/sessions/:id` 可局部編輯符合條件的一般場次。未同時送出 `course_id,starts_at,ends_at` 時，省略的預約時間窗欄位沿用舊值。省略 `scheduled_teacher_id` 或送回原排老師時，保留既有代課老師，依 `actual_teacher_id` 檢查排班、請假與衝突。若將原排老師改為另一人，實際授課老師也改為新指定者。

| 方法與路徑 | 權限 | 合約 |
|---|---|---|
| `GET /teachers/me/sessions/:id/substitute-candidates` | T | 未開課的 PUBLISHED 場次，限實際授課者。只回 `id,name,nickname,avatar_url,specialties`，不含 Email、電話 |
| `POST /teachers/me/substitute-requests` | T | `{session_id,proposed_teacher_id?,reason}`。限上述實際授課者，提名可為 null，原因去空白後 1–500 字元。回 PENDING 申請，同場已有待審申請回 409 `SUBSTITUTE_REQUEST_EXISTS` |
| `GET /teachers/me/substitute-requests` | T | 本人發起或被提名的申請 |
| `DELETE /teachers/me/substitute-requests/:id` | T | `{}`，僅發起人可撤回 PENDING 申請，回 CANCELLED 申請 |
| `GET /admin/substitute-requests` | ADMIN、OPS_ADMIN | 選填 `status` 為 PENDING、APPROVED、REJECTED 或 CANCELLED。待審優先，其次按建立時間新到舊 |
| `POST /admin/substitute-requests/:id/review` | ADMIN、OPS_ADMIN | `{decision,assigned_teacher_id?,review_note?}`，決定為 APPROVE 或 REJECT，備註最多 500 字元。回更新後申請，含 `reviewer_id,reviewed_at,review_note` |

兩種清單均附 `course_name,room_name,session_starts_at,session_ends_at`，以及 `requester_teacher_name,proposed_teacher_name,assigned_teacher_name` 本名與對應的 `*_teacher_nickname`。候選須為其他啟用師資且帳號 ACTIVE。有課程師資配對時限已配對者，排除時段重疊的未取消實授課與有效請假。提名和核准都會重新檢查。

審核鎖定 PENDING 申請及尚未開課的 PUBLISHED 場次。核准以指定老師優先，未指定則採提名者。無人接班、原實授老師已變更或人選不符回 409 `TEACHER_CONFLICT`，已有點名回 409 `SESSION_HAS_ATTENDANCE`。核准只改 `actual_teacher_id`，保留 `scheduled_teacher_id`，記錄 APPROVED 並通知雙方。拒絕記錄 REJECTED，維持原排課並通知申請人。

### 老師自助排班與請假

以下端點限登入的 `TEACHER` 操作本人紀錄。寫入需帶 `X-CSRF-Token` 與 `Idempotency-Key`，請求 body 採嚴格驗證，老師 ID 由登入身分取得。

| 方法及路徑 | 輸入與回應 |
|---|---|
| GET /teachers/me/availability | 無 query。回有效紀錄陣列，各列含 `id,created_at,teacher_id,weekday,start_minute,end_minute,active`，依 `weekday,start_minute,created_at` 升序 |
| POST /teachers/me/availability | `{weekday,start_minute,end_minute}` 均為整數。星期為 0（日）至 6（六），起點為 0–1439、終點為 1–1440，且終點須大於起點。分鐘以台北當日午夜起算。回新建立的有效紀錄 |
| DELETE /teachers/me/availability/:id | 空物件 `{}`。將本人有效紀錄設為 `active=false` 並回 `{id}` |
| GET /teachers/me/time-offs | 無 query。回有效紀錄陣列，各列含 `id,created_at,teacher_id,starts_at,ends_at,reason,active`，依 `starts_at,created_at` 降序 |
| POST /teachers/me/time-offs | `{starts_at,ends_at,reason}`。時間為含時區的 ISO 8601，結束須晚於開始。原因去除首尾空白後須為 1–240 字元。回新建立的有效紀錄 |
| DELETE /teachers/me/time-offs/:id | 空物件 `{}`。將本人有效紀錄設為 `active=false` 並回 `{id}` |

同一星期的有效固定時段採 `[start_minute,end_minute)`。重疊回 409（`error=CONFLICT`、`message=OVERLAPPING_AVAILABILITY`），相鄰時段可分開登記。新增請假會在交易內鎖定老師並檢查 `[starts_at,ends_at)`。區間內若有該老師實際授課（`actual_teacher_id`）的未取消場次，回 409 `SESSION_CONFLICT_REASSIGN_FIRST`。請先由管理員改派代課。改派後原老師可登記該時段請假。時間反向或相同回 400 `INVALID`。

取消時只更新本人仍有效的紀錄，跨老師、不存在或已取消均回 404 `NOT_FOUND`。有效的固定時段及請假紀錄會反映在私教可預約時段。

### 週期性課程排程（Recurring Class Series）

週期預覽及建立皆接受[預約時間窗選填欄位](#課程週期與場次的預約時間窗)，建立回應的 `series` 含解析後的四個範本欄位。

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|GET /admin/session-series|A|週期列表，含 session_series 欄位加 course_name,teacher_name,room_name,total_sessions,active_sessions|
|POST /admin/session-series/preview|A|course_id,scheduled_teacher_id,room_id?,capacity,points_cost_override?,cancel_hours?,weekdays（0–6 陣列）,start_minute（0–1439）,duration_minutes（1–1440）,start_date,end_date（最長 180 天、最多 60 場，超過回 400 INVALID）,自動停課選填欄位 → {total_candidates,valid:[{date,starts_at,ends_at}],conflicts:[{date,starts_at,ends_at,reason}]}，reason 為 PAST_SESSION / TIME_OFF / UNAVAILABLE / TEACHER_CONFLICT / ROOM_CONFLICT|
|POST /admin/session-series|A|同上加 conflict_policy?（SKIP 預設 / FAIL）→ {series,created_count,created_ids,skipped:[{date,reason}]}；FAIL 有衝突或 0 筆可建回 409 CONFLICT|
|POST /admin/session-series/:id/cancel-future|F|{reason} → 將 series.active=false 並逐場鎖定取消未來未點名場次且原路全額退點，回 {series_id,cancelled_count,cancelled_ids}|

### 期班系統（Cohorts）與特別課系統（Special Classes）

`GET /public/card-plans` 與登入後的 `GET /card-plans` 顯示啟用且在販售時間窗內的一般方案，包含已售罄的方案。期班與特別課使用各自的直購入口。`GET /sessions` 與 `GET /admin/sessions` 額外帶出 `session_kind`（`REGULAR`/`COHORT`/`SPECIAL`）、`cohort_id`、`cohort_name`、`pricing_mode`、`allow_drop_in`、`special_title`、`special_description`、`guest_teacher_name`、`direct_price_minor`、`early_bird_price_minor`、`early_bird_until`。一般 `POST /bookings` 對 `COHORT`（未開 `allow_drop_in`）回 409 `COHORT_ENROLL_ONLY`，對 `CASH_ONLY` 回 409 `CASH_ONLY_SESSION`。直購訂單於現金／銀行核帳同交易內原子開卡並自動完成期班或特別課預約。

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|GET /cohorts、GET /admin/cohorts|U / A|期班清單（含 `course_name`, `teacher_name`, `room_name`, `session_count`, `future_session_count`, `enrolled_count`, `remaining_seats`, `active_direct_price_minor`, `is_early_bird`, `sessions[]`）|
|GET /admin/cohorts/:id/enrollments|A|期班學員名單（含 `student_name`, `email`, `payment_mode`, `status`, `points_charged`, `value_charged_minor`）。無財務權限時省略 `value_charged_minor`|
|GET /admin/cohorts/under-minimum|A|已達報名截止但低於 `min_students` 的 OPEN 期班；未設定截止時以首個未取消場次前 24 小時為準，回傳 `enrolled_count`、`first_starts_at`|
|PATCH /admin/cohorts/:id|A|`{name?,description?,enrollment_deadline?,allow_drop_in?,status?,max_leave_count?,makeup_valid_days?,makeup_category?}`，至少一個欄位。截止可為 null，狀態僅 OPEN／CLOSED|
|GET /me/cohorts|S|本人的期班報名紀錄及期班狀態、起訖日期|
|POST /admin/cohorts/preview|A|週期表單 → `{total_candidates,valid,conflicts}`（同週期排課 5 種衝突檢查）|
|POST /admin/cohorts|F|建立期班（含 `name,description?,course_id,scheduled_teacher_id,room_id?,capacity,min_students?,pricing_mode,total_points,direct_price_minor?,early_bird_price_minor?,early_bird_until?,weekdays,start_minute,duration_minutes,start_date,end_date,enrollment_deadline?,allow_drop_in?,cancel_hours?,conflict_policy?,max_leave_count?,makeup_valid_days?,makeup_category?`）→ `{cohort,created_count,created_ids,skipped}`|
|POST /cohorts/:id/enroll/preview、POST /cohorts/:id/enroll|S|`{}` → 點數整期報名預覽／原子報名（跨卡精準分攤零餘數）|
|POST /cohorts/:id/order|S|`{coupon_code?}` → 直購期班建單（自動套用早鳥價與折價券），回傳訂單加 `is_early_bird`, `twqr`|
|POST /admin/cohorts/:id/withdraw|F|`{student_id,reason}` → 單一學員退班，無財務權限時省略 `refunded_value_minor`。原路退還未來未點名場次，回 `{cohort_id,student_id,cancelled_sessions,refunded_points,refunded_value_minor?}`|
|POST /admin/cohorts/:id/cancel|F|`{reason}` → 整期流班取消並全額退點通知，回 `{cohort_id,cancelled_sessions,cancelled_session_ids}`|
|GET /special-classes、GET /admin/special-classes|U / A|特別課列表（含 `course_name`, `teacher_name`, `room_name`, `points_cost`, `active_direct_price_minor`, `is_early_bird`, `remaining_seats`）|
|PATCH /admin/special-classes/:id|A|`{special_title?,special_description?,guest_teacher_name?,cancel_hours?}`，至少一個欄位，限 PUBLISHED 特別課。客座姓名可為 null，取消時數為 0–720 整數|
|POST /admin/special-classes|F|建立特別課場次（含 `special_title,special_description?,guest_teacher_name?,pricing_mode,points_cost_override?,direct_price_minor?,early_bird_price_minor?,early_bird_until?,cancel_hours?` 及自動停課欄位）|
|POST /special-classes/:id/order|S|`{coupon_code?}` → 直購特別課門票建單（早鳥價＋折價券＋`twqr`）；`POINTS_ONLY`/`HYBRID` 亦可直接用 `POST /bookings` 扣點預約|

### 期班請假與補課換堂

期班與特別課建場時繼承課程的開放模式、提前天數、台北開放分鐘及課前截止分鐘，可依建場輸入覆寫。期班採 IMMEDIATE 或 DAYS_BEFORE，特別課另可用 FIXED_TIME 並提供 `booking_open_at`。整期流班前先鎖定所有待取消的未來 PUBLISHED 場次，任一場已有點名即回 409 `SESSION_HAS_ATTENDANCE`，整批不取消。

建立或編輯期班可設 `max_leave_count`（每筆整期報名 0–50 次，預設 0 禁用）、`makeup_valid_days`（1–365 天，預設 30）與 `makeup_category`（最多 80 字元，設定值為 null 時請假沿用原課程分類）。

| 方法與路徑 | 權限 | 請求與回應 |
|---|---|---|
| `POST /bookings/:id/cohort-leave` | S | 本人預約，`{reason?}`，原因最多 500 字元，成功回 APPROVED 請假紀錄 |
| `POST /admin/bookings/:id/cohort-leave` | ADMIN、OPS_ADMIN | 同上代請假，可略過免費取消期限，仍須課前且未點名 |
| `GET /me/cohort-leaves` | S | 本人請假紀錄，含 `cohort_name,course_name,original_starts_at`，過期未用顯示 EXPIRED |
| `GET /admin/cohorts/:id/leaves` | 管理端 | 指定期班的紀錄與學員身分，無財務權限時管理端查詢及代請假省略 `value_released_minor` |
| `POST /me/cohort-leaves/:id/book-makeup` | S | `:id` 為本人請假紀錄 ID，送 `{session_id}` 指定補課場次，回 `{leave,booking}`，成功後狀態 REDEEMED 並記錄 `makeup_booking_id,redeemed_at` |

請假限 ENROLLED 報名下的 CONFIRMED 預約。未開放請假、超過本人免費取消期限、次數用盡、已有點名分別回 409 `COHORT_LEAVE_NOT_ALLOWED`、`LEAVE_DEADLINE_PASSED`、`LEAVE_LIMIT_REACHED`、`ALREADY_CHECKED_IN`。已兌換或過期紀錄仍計次。

請假會取消該堂、釋放席位，將保留點值原路退回，記錄 `source_card_id,points_released,value_released_minor,makeup_category,makeup_expires_at`。期限按原場次開課時間加有效天數計算。申請補課時及目標場次開課時間均不得晚於期限。逾期、分類不符、重複兌換分別回 409 `MAKEUP_EXPIRED`、`MAKEUP_CATEGORY_MISMATCH`、`MAKEUP_ALREADY_REDEEMED`。

補課仍檢查預約時間窗、單堂開放條件、容量及點數，按目標場次重新預扣。原預約用過的直購期班專屬卡可參與本次扣點。預約與兌換在同一交易完成，未成功不消耗補課資格。請假與補課沿用課卡流水及預收分錄，避免重複發點或認列收入，納入六大健檢。

## 訂單、銀行 CSV、課卡

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|GET /admin/coupons|A|折價券列表含 id,code,name,discount_type,discount_minor,discount_bps,min_order_minor,max_discount_minor,card_plan_id,max_redemptions,redeemed_count,per_student_limit,starts_at,ends_at,active|
|POST /admin/coupons|F|code（3–32 英數_-，自動轉大寫）,name,discount_type（FIXED_AMOUNT / PERCENT_OFF）,discount_minor?（整元分）,discount_bps?（1–9900）,min_order_minor?（整元分）,max_discount_minor?（整元分）,card_plan_id?,max_redemptions?,per_student_limit?（預設 1）,starts_at?,ends_at?,active? → 折價券列|
|PATCH /admin/coupons/:id|F|可調整 name,max_redemptions,per_student_limit,starts_at,ends_at,active（折扣條件與 code 不可竄改）→ 更新列|
|DELETE /admin/coupons/:id|F|{} → 停用折價券（active=false）|
|POST /orders/preview|S|plan_id,coupon_code? → {plan_id,subtotal_minor,discount_minor,total_minor,coupon}（依整數基點向下取整元計算折後實付）|
|POST /orders|S|plan_id,coupon_code? → {id,student_id,subtotal_minor,discount_minor,total_minor,coupon_id,coupon_code,coupon_snapshot,status,bank_account_id,payment_due_at,twqr}，TWQR 與核銷對應折後實付 total_minor；未配置銀行時 twqr=null|
|GET /me/orders、GET /admin/orders|S / A|訂單列含 `last5,transfer_at,payment_method,paid_amount_minor,payment_due_at,receipt_no`。付款方式為 CASH 或 BANK，實付為分字串，尚無付款時兩個付款欄位均為 null。PENDING_PAYMENT → PENDING_REVIEW → FULFILLED|
|GET /me/orders/:id/receipt|S|本人已核帳訂單收據，見下方[正式購卡與交易收據](#正式購卡與交易收據)|
|GET /admin/orders/:id/receipt|ADMIN、FINANCE_ADMIN|已核帳訂單收據，相同結構|
|POST /admin/orders/preview|A|`{student_id,plan_id,coupon_code?}` → 代客預覽一般方案價格|
|POST /admin/orders|A|`{student_id,plan_id,coupon_code?,reason}` → 代客建立訂單|
|POST /admin/orders/cash-checkout|F|`{student_id,plan_id,coupon_code?,reason,reference,expected_total_minor?}` → 同交易建單、收款及開卡，回 `{order_id,card_id,payment_id,total_minor}`。建議帶預覽折後總額（正整數分字串），若與重算結果不同，回 409 `PRICE_CHANGED` 並回滾。重新預覽並請學員確認後再送出|
|POST /orders/:id/payment-proof|S|last5（五位字串）,transfer_at → 訂單列|
|POST /orders/:id/cancel|S|{} → 取消本人的未付訂單。已有付款申報時交由管理端處理|
|POST /admin/orders/:id/cancel|F|`{reason}` → 取消未付／待審訂單，釋放有效席位與折價券；已開卡訂單走退款|
|POST /admin/orders/:id/resolve-refund-review|F|ADMIN、FINANCE_ADMIN 須二次驗證。`{resolution:"CONFIRMED_UNPAID",reason}` 僅限 `PENDING_REVIEW` 且 `needs_refund_review=true`，否則回 409 `ORDER_NOT_IN_REFUND_REVIEW`。成功取消、清除複核標記並釋放席位和折價券|
|POST /admin/orders/:id/confirm-payment|F|reference（唯一現金收據號）,reason → {order_id,card_id,payment_id}。僅限 PENDING_PAYMENT 的現金訂單，不代替銀行核銷|
|POST /admin/bank/import|F|{csv,mapping?} → {inserted,duplicates,matches}。任一列 `tx_date` 落在已關帳區間（含起日、不含迄日）回 409 `PERIOD_CLOSED`，整批回滾|
|GET /admin/bank/matches|A|所有尚未核銷的比對列|
|POST /admin/bank/settle-green|F|entry_ids（1–200 筆 UUID 陣列）→ 發卡結果陣列，交易內重新核對，全批成功或回滾|
|POST /admin/bank/:id/match|F|order_id,reason → 單筆發卡結果，要求已申報匯款、收款帳戶及金額相同|
|POST /admin/bank/:id/unallocated-refund|F|`{student_id,order_id?,reason,disposition?}` → 未歸屬銀行入帳的 APPROVED 退款請求。銀行明細須未核銷，關聯訂單須屬該學員|
|GET /admin/refunds|A|退款請求清單，含 kind、status、points、amount_minor、student_id、student_name、原收款／銀行資訊及退款參考號|
|POST /admin/refunds/:id/pay|F|`{method,reference,reason}`，method 為 CASH 或 BANK。登記已實際付款的 APPROVED 退款，回 PAID 請求與 `refund_id`；不代操作現金或銀行|
|GET /me/cards、GET /admin/cards|S / A|卡片列含 student_id,plan_snapshot,balance_points,reserved_points,available_value_minor,reserved_value_minor,original_points,paid_amount_minor,valid_from,activate_by,expires_at,status（含 FROZEN）,root_payment_id,root_order_id|
|GET /me/cards/:id/ledger|S|流水列含 sequence_no,event_type,available_points_delta,reserved_points_delta,available_value_delta_minor,reserved_value_delta_minor,allocation_id,transfer_group_id,previous_hash,entry_hash|
|GET /admin/cards/:id/ledger|A|管理端查卡片流水|
|POST /admin/cards/:id/refund|F|`{points?,reason}` → APPROVED 退款請求，扣除 ACTIVE 或 PENDING_ACTIVATION 課卡的可用點值並認列應付退款。points 為正整數點數單位字串，省略時使用全部可用點數。支援有原付款溯源的同學員轉換通用卡|
|POST /admin/cards/:id/convert-to-general|F|`{valid_days,reason}` → `{transfer_id,from_card_id,to_card_id,card_id,points,amount_minor}`。有效專屬卡須有可用點且零保留，新通用卡承接剩餘點值；valid_days 為 1–730 整數|
|POST /admin/cards/rollover|F|{from_card_id,to_card_id,reason} → {transfer_id,from_card_id,to_card_id,points,amount_minor}，同學員整卡結轉|
|POST /admin/cards/transfer|F|{from_card_id,to_student_id,points,reason} → {transfer_id,from_card_id,to_card_id,to_student_id,points,amount_minor}，轉讓可用點數並新建受讓卡|
|GET /admin/cards/transfers|A|全部移轉，依建立時間由新至舊。回傳 [{id,transfer_group_id,kind,from_card_id,to_card_id,from_student_id,to_student_id,points,amount_minor,actor_id,reason,created_at}]|
|POST /admin/cards/expire|F|{} → {expired}，每分鐘背景工作也執行|
|GET /admin/cards/:id/freezes|A|回 `card_freezes` 紀錄陣列，依 `frozen_at`、`id` 由新至舊排序。無紀錄時回 `[]`|
|POST /admin/cards/:id/freeze|F|嚴格 JSON `{freeze_days,reason}`。天數為 1–180 的整數。回 `{card,freeze}`，卡片狀態改為 FROZEN|
|POST /admin/cards/:id/unfreeze|F|嚴格 JSON `{reason}`。回 `{card,freeze,extended_days}`，卡片改回 ACTIVE 並更新到期時間|
|POST /admin/cards/:id/extend|F|expires_at,reason,restore?（預設 false）→ 新卡狀態。已過期要恢復剩餘點值需 restore=true|
|POST /admin/cards/:id/adjustments|F|points（正負整數字串）,reason → 流水。補點為無額外收款的權益，扣點按當前價值分攤|
|POST /admin/ledger/:id/reverse|F|reason → 沖正流水。只允許有效卡最後一筆人工調整|

### 建單販售時間與既成訂單

以下五個 POST 入口都會重新確認方案販售窗口。啟用中的方案若尚未到上市時間，回 409 `PLAN_NOT_YET_ON_SALE`。已到或超過下架時間時，回 409 `PLAN_SALE_ENDED`。

- 會員預覽及建單 `/orders/preview`、`/orders`
- 櫃檯預覽、建單及現金開卡 `/admin/orders/preview`、`/admin/orders`、`/admin/orders/cash-checkout`

下架前已成立的訂單仍可按原流程進行現金或銀行核帳。核帳沿用訂單的應付金額及方案快照，方案後續下架、停用或改價均不會改變該訂單的核帳金額與發卡條件，已發放的課卡亦保留原有條件。

相同五個入口也會檢查配額。方案總量用盡回 409 `PLAN_SOLD_OUT`，學員已達每人上限回 409 `PLAN_STUDENT_LIMIT`。兩者皆達上限時優先回 `PLAN_SOLD_OUT`。限量或限購方案建單時，先以 `FOR UPDATE` 鎖定方案列，再在同一交易內計數及建立訂單，防止併發超賣。預覽檢查當下配額，正式建單仍須重新檢查。

### 待付款資訊與棄單清理

`GET /me/orders/:id/payment-info` 限本人，`GET /admin/orders/:id/payment-info` 限 ADMIN、FINANCE_ADMIN。查無或不屬本人回 404。只接受 PENDING_PAYMENT 或 PENDING_REVIEW，其他狀態回 409 `ORDER_NOT_PAYABLE`。

回 `{order_id,status,total_minor,bank_code,bank_account,twqr,hold_expires_at,payment_due_at,last5,transfer_at}`。只在現行銀行帳戶識別碼與建單時相符時，依原訂單總額重建 TWQR。未設定或不符時 `bank_code,bank_account,twqr` 均為 null，請聯繫櫃檯。待審訂單應先查核申報紀錄，避免重複付款。

新建一般購卡訂單的 `payment_due_at` 為建單後 24 小時。背景工作取消已到期、無有效保留席位且仍為 PENDING_PAYMENT 的訂單，記錄 `PAYMENT_EXPIRED`，釋放限量、個人限購、首購資格與折價券。期限為 null 或已轉 PENDING_REVIEW 的訂單不適用。期班與特別課直購另看 `hold_expires_at`，手動取消釋放保留席位時，符合遞補條件的場次會自動依序嘗試候補。

### 正式購卡與交易收據

核帳交易寫入 `order_receipts`，每筆訂單與付款各限一張收據。教室、學員、訂單及付款快照與號碼、開立時間不可變更。Migration 023 以付款時間順序回填既有已履約訂單，回填時使用當時可取得的主檔。課卡與退款摘要仍反映查詢當下狀態。

`PATCH /me/orders/:id/receipt/buyer` 限本人，`PATCH /admin/orders/:id/receipt/buyer` 限 ADMIN、FINANCE_ADMIN。須 CSRF 與冪等鍵，免二次驗證。僅限 FULFILLED，送 `{buyer_title?,buyer_tax_id?}` 至少一欄，回完整收據。去除首尾空白後抬頭最多 120 字元，統編須為 8 位數字字串或空字串，格式錯誤回 400 `INVALID_TAX_ID`。省略保留原值，空字串清除，修改不重編號。

兩支 GET 都以訂單 UUID 為 `:id`，無 query 參數。訂單不存在，或會員端的訂單不屬於本人，回 404 `NOT_FOUND`。僅 `FULFILLED` 訂單可開立收據，`PENDING_PAYMENT`、`PENDING_REVIEW`、`CANCELLED` 回 409 `ORDER_NOT_FULFILLED`。成功回傳 JSON，可供前端顯示、列印或另存 PDF。

| 欄位 | 定義 |
|---|---|
| `receipt_no` | `RCP-YYYYMM-NNNNNN`，依台北付款月份編列的唯一六位流水號 |
| `buyer_title,buyer_tax_id` | 買受人抬頭與統編，預設空字串 |
| `reprint_count` | 不可遞減的重印計數，預設 0。查詢及修改買受人均不自動累加 |
| `issued_at` | 付款建立時間，與 `payment.paid_at` 相同 |
| `studio` | 開立時教室快照的 `studio_name,studio_subtitle,contact_phone,contact_address,business_hours` |
| `order` | `id,created_at,status,plan_name,plan_kind,subtotal_minor,discount_minor,total_minor,coupon_code,cohort_id,special_session_id`。方案名稱與類型取訂單快照，缺值時分別為空字串與 `GENERAL`。折價券、期班與特別課欄位缺值時為 `null` |
| `student` | `id,name,member_no,email,phone`。無會員編號或電話時為 `null` |
| `payment` | `id,method,amount_minor,reference,paid_at,last5`。`method` 為 `CASH` 或 `BANK`，`last5` 取訂單申報資料，缺值時為 `null` |
| `card` | 原訂單項目所發課卡的 `id,status,original_points,balance_points,valid_from,expires_at,activate_by`。餘額及狀態為查詢當下值，效期欄位可為 `null` |
| `refund_summary` | `approved_refund_minor,paid_refund_minor,total_refunded_minor,net_paid_minor`，均為十進位分字串 |

退款以同一筆付款為範圍。`approved_refund_minor` 加總目前為 `APPROVED` 的退款，`paid_refund_minor` 加總目前為 `PAID` 的退款，兩者之和為 `total_refunded_minor`。退款登記打款後由核准欄移至已支付欄，同一筆只計一次。`net_paid_minor` 以 BigInt 計算原付款金額減兩類退款合計，包含已核准但尚未打款的退款。

### 課卡凍結與展延

凍結只接受尚未到期、可用點數大於零且保留點數為零的 ACTIVE 課卡。條件不符回 409 `CARD_INACTIVE`、`EMPTY_CARD` 或 `RESERVED_POINTS`。只有 FROZEN 課卡可解凍，否則回 409 `CARD_NOT_FROZEN`。兩支寫入均需財務授權、二次驗證、CSRF 與冪等鍵，`reason` 去除首尾空白後須為 1–240 字元。

每張卡同時只有一筆 ACTIVE 的凍結紀錄。紀錄含 `id,created_at,card_id,frozen_at,planned_resume_at,old_expiry,status,reason,actor_id` 及解凍時填入的 `resumed_at,new_expiry,resume_reason,resume_actor_id`。計畫解凍時間為凍結時間加 `freeze_days × 24 小時`。解凍時將已經過的時間按 24 小時向上取整，最少 1 天、最多為原定凍結天數，再把此 `extended_days` 加回原到期時間。

凍結期間暫停課卡使用及自動到期。凍結與解凍只改狀態、效期及稽核紀錄，均維持原有點數與預收價值，不寫課卡流水或會計分錄。解凍把凍結紀錄更新為 RESUMED，另在 `card_extensions` 留下原到期日、新到期日及展延原因。夜間維護流程由每分鐘背景工作觸發，先自動解凍已達計畫解凍時間的卡片（`resume_reason=SCHEDULED_AUTO_UNFREEZE`），再掃描到期卡。

### 專屬卡轉通用卡的退款溯源

直接購買的課卡以 `student_cards.root_payment_id` 與 `root_order_id` 記錄原付款及訂單。期班或特別課的專屬卡以 `POST /admin/cards/:id/convert-to-general` 轉為同學員的通用卡時，新卡沿用來源卡的兩個欄位。這筆 ROLLOVER 移轉剩餘可用點數及價值。一般 `ROLLOVER` 併入既有目標卡時，兩卡須同有付款來源或同無來源，混合回 409 `MIXED_REFUND_SOURCE`。`card_payment_sources` 保留目標卡原來源，另依結轉價值記錄承接的付款、訂單、轉移 ID 及可退上限。跨學員 TRANSFER 新建的受讓卡不承接原付款、訂單或訂單項目，不能從受讓卡申請原付款退款。

`POST /admin/cards/:id/refund` 對仍為 ACTIVE 但已到期的一般卡回 409 `CARD_EXPIRED`。鎖定課卡及同學員的來源付款，保留預約點數與價值，只按可用點值退款。先分配本卡原付款，再按來源首次記錄時間及付款 ID 分配。各筆可退額取該卡對該付款的剩餘額度與該付款跨卡剩餘實收額兩者較小值，均扣除未取消的退款。無來源回 404，額度不足回 409（`message=REFUND_LIMIT`）。

- 只用一筆付款時直接回該筆 APPROVED 退款請求。
- 跨付款時，頂層沿用第一筆請求欄位，另回 `requests`（含第一筆）、`total_points` 與 `total_amount_minor`（整數字串）。逐筆處理陣列中的 `id`，勿再加計頂層金額或重複打款。
- 每筆核准寫入 `REFUND_DEBIT` 並借記 AVAILABLE、貸記 REFUND_PAYABLE。實際付款後逐筆呼叫 `POST /admin/refunds/:id/pay`，借記 REFUND_PAYABLE、貸記 CASH 或 BANK。

### 續購結轉與學員轉讓

兩種操作都要求課卡為 ACTIVE 且到期時間晚於操作當下。reason 去除首尾空白後須為 1–240 字元。寫入須帶管理員二次驗證、CSRF 與冪等鍵。移轉紀錄的 id 和兩筆流水的 transfer_group_id 均為回應的 transfer_id。每筆移轉只異動兩卡的可用餘額，全系統 AVAILABLE 淨變動為零，RESERVED 保持原額，無新訂單、收款或收入分錄。

* 結轉（ROLLOVER）要求同一學員的兩張不同卡。來源卡須有可用點數且 reserved_points 為零。全部剩餘點數與分值經 ROLLOVER_OUT / ROLLOVER_IN 併入目標卡，來源卡改為 ROLLED_OVER，保留原購買紀錄和流水。目標卡沿用自身方案及到期日，後續預約按合併後的可用總值分攤。
* 轉讓（TRANSFER）要求另一位帳號為 ACTIVE 的學員。points 為 1–18 位正整數字串，"100" 表示 1 點。按「可用分值 × 轉讓點數 ÷ 可用點數」整數向下取整，餘分留在原卡，轉完可用點數時移出全部可用分值。TRANSFER_OUT / TRANSFER_IN 不影響待核銷或原卡退點。受讓卡的 order_item_id 為 null，origin_transfer_id 指向本次移轉，沿用原卡起訖日與方案，plan_snapshot.transferred_from 記錄來源卡。paid_amount_minor 表示承接的分值。
* 找不到卡或有效受讓學員回 404。卡片狀態、歸屬或結轉條件不符回 409 CONFLICT，轉讓超過可用點數回 409 INSUFFICIENT_POINTS。CARD_BALANCE 核對每組雙邊點數、分值及流水歸屬，ORDER_BANK 核對受讓卡的發卡來源、價值批次與分錄。

銀行設定 BANK_CODE 三碼、BANK_ACCOUNT 最多 16 碼。TWQR 用 UTF-8 編碼回傳字串，不改大小寫或自行編碼分隔符。金額 D1 用分，售價只接受整元。銀行可能收取跨行手續費，不應用 QR 畫面或學生申報作付款證明。正式收款前以真實銀行 App 核對帳號、金額、支援性。

`needs_refund_review=true` 時，學員及管理端一般取消均回 409 `REFUND_REVIEW_REQUIRED`。財務確認未入帳才可用 `resolve-refund-review`。已入帳且需取消退款時，以對應未核銷明細呼叫 `POST /admin/bank/:id/unallocated-refund`，指定訂單與 `CANCEL_ORDER_AND_REFUND`。

未歸屬入帳是銀行入款與應付退款，與售卡收款分開。三種處置均以該筆尚未核銷入帳的全額建立退款請求。實際退款後，再以 `/admin/refunds/:id/pay` 登記付款。

| `disposition` | 條件與效果 | 省略欄位時的選用條件 |
|---|---|---|
| `CANCEL_ORDER_AND_REFUND` | 指定同學員的待付款／待審訂單，取消訂單並釋放席位及折價券，符合條件的候補可遞補 | 有關聯訂單且仍待付款或待審 |
| `REFUND_EXCESS_ONLY` | 指定同學員的關聯訂單，保持訂單及其既有收款狀態，只處理這筆未核銷入帳 | 有關聯訂單但狀態並非待付款或待審 |
| `UNRELATED_RECEIPT` | 只指定學員，保留收退款獨立紀錄 | 省略 `order_id` |

CSV 一律用 UTF-8 字串放入 JSON，最多 5000 列，整體請求上限 4 MiB。mapping 是「標準鍵 → 檔案表頭」，指定時列出所有要用欄位。銀行只匯入收入明細，tx_date、amount_minor、reference 必填，last5 可空。reference 必須是銀行可穩定識別該筆交易的流水號，不可用列號或末五碼，來源金額若為元，先用 shared.units 轉為分字串。

```json
{
  "csv":"日期,存入分,末五,流水號\n2027-01-12,800000,00420,TX20270112A",
  "mapping":{"tx_date":"日期","amount_minor":"存入分","last5":"末五","reference":"流水號"}
}
```

比對列含 id,tx_date,amount_minor,last5,reference,classification,candidate_ids。GREEN_EXACT 要求同一收款帳號、同額同末五、申報日期與入帳日期相差不超過一天、雙向唯一。YELLOW_AMBIGUOUS 表示同額但末五不完整、撞單或日期不符。RED_UNMATCHED 表示無同額候選。黃色必須人工核實，紅色不能強制差額入帳。匯入資料本身應由授權人確認銀行來源。

## 預約、候補與點名

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|POST /bookings/preview|S|session_id → 預覽，含 session_id,student_id,starts_at,ends_at,free_cancel_until,points_charged,value_charged_minor,allocations[]|
|POST /bookings|S|session_id → 重新鎖定計算並回預覽欄位加 id,status=CONFIRMED|
|POST /admin/bookings/preview、POST /admin/bookings|A|`{student_id,session_id}`；正式送出另需 `reason` → 代客預覽或確認預約|
|GET /me/bookings|S|預約列另含 `allow_drop_in,can_cancel,can_request_leave,cohort_id,cohort_name`，不含 allocations|
|POST /bookings/:id/cancel|S|`{accept_late_cancel?}` → CANCELLED 或 LATE_CANCEL 預約列|
|POST /admin/bookings/:id/cancel|A|`{reason,waive_late_fee?}` → 代取消。免收遲取消費只限財務授權者並須重驗密碼|
|POST /sessions/:id/waitlist|S|{} → 候補列，滿班且尚未進入取消期限|
|GET /me/waitlist|S|候補列含 id,session_id,queue_no,status|
|DELETE /waitlist/:id|S|{} → CANCELLED 候補列|
|GET /admin/sessions/:id/waitlist|A|依候補順序列出場次候補，帶學員聯絡資料|
|POST /admin/sessions/:id/waitlist|A|`{student_id,reason}` → 代排候補，遵循該場次的名額及截止規則|
|DELETE /admin/waitlist/:id|A|`{reason?}` → 移除 WAITING 候補，回 CANCELLED|
|GET /teachers/me/sessions/:id/students|T|本人實際授課名單，含 `booking_id,name,real_name,nickname,avatar_url,member_no,health_note,status,is_first_visit,is_first_with_teacher`。`name` 與 `real_name` 提供本名，暱稱及頭像輔助辨識|
|POST /teachers/me/sessions/:id/attendance|T|`{records:[{booking_id,status}]}`，ATTENDED 或 NO_SHOW，開課後可登記，完課前可修改 → `{count}`|
|POST /teachers/me/sessions/:id/complete|T|`{expected_attendance_digest?}`，下課後且所有人已點名 → 不可變計薪快照|
|GET /admin/sessions/:id/students|A|管理端場次名單，欄位同老師端|
|POST /admin/sessions/:id/attendance|A|`{records:[{booking_id,status}]}`，非空陣列，status 限 ATTENDED／NO_SHOW；開課後登記本場預約，完課前可修改 → `{count}`|
|POST /admin/sessions/:id/complete|A|`{expected_attendance_digest?}`，下課且點名齊全後完課。營運角色回 `{session_id,status:"COMPLETED"}`；有薪資權限時回計薪快照|

`can_cancel` 要求已確認、未開課、無點名且非整期報名或允許單堂參加。`can_request_leave` 另依整期報名、免費期限及請假剩餘次數判斷。提前 QR 報到後已有點名紀錄，學員及櫃檯取消都回 409 `ALREADY_CHECKED_IN`。

學員首次取消建議明傳 `accept_late_cancel:false`。若已過免費期限，回 409 `LATE_CANCEL_CONFIRM_REQUIRED`，確認學員同意不退點後以新冪等鍵送 `true`。**省略此欄位沿用舊版預設 true，可能直接遲取消且不退點。**

allocations[] 含 card_id,points,amount_minor,remaining_points,activate,valid_from,expires_at。預覽不保留席位。首堂卡按第一次確認場次的台北日曆日起算，取消不歸零啟用日。預約即扣可用點轉入待核銷，免費取消回原卡，截止時刻仍免費。遲取消立即認列，NO_SHOW 在完課時核銷。進入免費取消期限後不再自動遞補。候補遞補會跳過停權等非 ACTIVE 帳號，將該筆標為 EXPIRED 並繼續下一位。候補狀態 WAITING / PROMOTED / SKIPPED / EXPIRED / CANCELLED。

`POST /bookings/preview`、`POST /bookings` 及 `POST /sessions/:id/waitlist` 會檢查場次的預約時間窗。尚未開放回 409 `BOOKING_NOT_OPEN_YET`，已到截止時間回 409 `BOOKING_CLOSED`。預約仍須在開課前完成，候補也須符合滿班及免費取消期限等原有條件。櫃檯的 `POST /admin/bookings/preview`、`POST /admin/bookings` 及 `POST /admin/sessions/:id/waitlist` 可略過自助時間窗，其餘條件照常驗證。已入隊的自動遞補，以及期班整期或專屬課卡履約，沿用既有流程。

場次名單的 `is_first_visit` 表示該場開始前沒有任何已出席紀錄；`is_first_with_teacher` 只檢查現任實際授課老師。兩者以已出席的歷史預約判斷。點名修正沿用同一 POST，以新的 Idempotency-Key 更新該預約的狀態及點名者。限尚未完課的已確認預約，且帳期須可寫。

`POST /admin/bookings/preview` 與 `POST /admin/bookings` 對無財務權限的櫃檯人員（如單一 OPS_ADMIN）省略 `value_charged_minor` 與每筆 `allocations[].amount_minor`。期班名冊及退班也按同一標準裁切。欄位缺省不可視為金額零。

### 點名版本與完課

`GET /teachers/me/sessions/:id/students` 和 `GET /admin/sessions/:id/students` 保持原 JSON 陣列，另回標頭 `x-attendance-digest`。摘要涵蓋 CONFIRMED、ATTENDED、NO_SHOW 預約，按預約 ID 排序，將 `booking_id:booking_status:attendance_status`（尚未點名用 NONE）以換行連接後取 SHA-256。

儲存點名後重讀名單，核對後將標頭的 64 位小寫十六進位值放入對應 `POST .../complete` 的 `expected_attendance_digest`。完課與關帳均先鎖 7162 再檢查帳期。若摘要已變，回 409 `ATTENDANCE_CHANGED`，須重載名單並重新確認。舊客戶端可省略 body 或送 `{}`，此時不檢查摘要。

### 現場 QR Code 安全報到

| 方法及路徑 | 權限 | 輸入與回應 |
|---|---|---|
| POST /admin/checkin/kiosk/enter | ADMIN、OPS_ADMIN | `{}` → `{kiosk_mode:true,csrfToken}` |
| POST /admin/checkin/kiosk/exit | KIOSK | `{email?,password}` → `{kiosk_mode:false,csrfToken,user}` |
| GET /me/bookings/:id/checkin-qr | S | 僅可取得本人 CONFIRMED 預約的權杖，場次須為 PUBLISHED 且尚未結束。回 `{token,compact_token,booking_id,session_id,starts_at,ends_at,expires_at,ttl_seconds}`，`ttl_seconds=300` |
| POST /admin/checkin/scan | ADMIN、OPS_ADMIN | 嚴格 JSON `{token,kiosk?}`，接受 `cb1.` 或 `cb2.`。帶 CSRF 與冪等鍵，`kiosk: true` 啟用伺服器端遮罩 |
| POST /teachers/me/checkin/scan | T | 接受相同 JSON 及兩種權杖。只回傳一般報到結果。場次的 `actual_teacher_id` 必須等於登入老師，否則回 403 FORBIDDEN |
| GET /admin/checkin/today | ADMIN、OPS_ADMIN | 無 query，回 `{taipei_date,sessions,recent_checkins}` |

兩種權杖共用到期時間，有效期為 5 分鐘。請由權杖欄位原樣產生 QR，並在到期後重新取碼。

- `token` 保留舊版 `cb1.<Base64URL 載荷>.<Base64URL 簽章>`。JSON 載荷為 `{v,bid,sid,uid,exp}`，版本為 1，`exp` 為 Unix 秒，簽章使用完整 HMAC-SHA256。
- `compact_token` 為 97 字元的 `cb2.<70 字元載荷>.<22 字元簽章>`，適合產生供桌面掃碼盒讀取的低密度 QR。52 位元組載荷依序封裝預約、場次及學員帳號 UUID（各 16 位元組），以及 4 位元組無號大端序 Unix 秒到期時間。對 `cb2.` 與 Base64URL 載荷串接後的字串計算 HMAC-SHA256，取前 16 位元組（128 bit）並轉為 Base64URL。

兩版均檢查 Base64URL 的標準編碼並以固定時間比較簽章。正式環境採用專用的 `CHECKIN_SIGNING_SECRET`，簽發及驗證節點須使用相同設定。未設定時依序使用 `SESSION_SECRET`、由 `DATABASE_URL` 衍生的值或行程內隨機金鑰。勿將權杖寫入公開 URL 或日誌。

掃碼會鎖定並核對已確認預約、已發布場次與學員帳號。只能在開課前 45 分鐘起至下課時間（含）報到。格式或簽章無效回 400 `INVALID_CHECKIN_TOKEN`，過期回 400 `CHECKIN_TOKEN_EXPIRED`，太早或下課後分別回 409 `CHECKIN_TOO_EARLY`／`SESSION_ENDED`。首次報到寫入 ATTENDED 並記錄點名者，既有 NO_SHOW 可更正為 ATTENDED。重掃已為 ATTENDED 的紀錄會回 `already_checked_in=true`。

一般報到成功回 `{checked_in,already_checked_in,booking_id,session_id,student_id,student_name,real_name,nickname,avatar_url,masked_name,member_no,health_note,is_first_visit,course_name,room_name,teacher_name,starts_at,ends_at}`。老師及櫃檯以本名辨識學員。`checked_in=true`，`is_first_visit` 口徑與場次名單相同，`teacher_name` 為實際授課老師，未指定教室時 `room_name=null`。姓名遮罩先去除首尾空白，單字保留，雙字只保留首字，三字以上保留首尾字，其餘以「○」取代。

管理端在 KIOSK 工作階段（即使送 `kiosk:false`）或 FULL 工作階段送 `kiosk:true` 時，伺服器回 `kiosk: true`，將 `student_name` 設為與 `masked_name` 相同的遮罩姓名（如「王○明」），固定回 `health_note: null` 與 `is_first_visit: false`，並省略 `real_name`、`nickname`、`avatar_url`、`member_no`、`student_id`。報到狀態、預約及場次 ID、課程、教室、老師與起訖時間保留。FULL 櫃檯省略 `kiosk` 或傳 `false` 時，回一般報到結果。

今日進度以伺服器的台北日曆日期 `taipei_date`（YYYY-MM-DD）為準。

| 回應欄位 | 內容 |
|---|---|
| `sessions` | 台北今日開始且未取消的場次，依 `starts_at,id` 升序。各列含 `id,course_name,special_title,teacher_name,room_name,starts_at,ends_at,status,capacity,booked_count,checked_in_count,window_open` |
| `sessions[].checked_in_count` | 該場次狀態為 `CONFIRMED` 或 `ATTENDED`、且點名紀錄為 `ATTENDED` 的預約數，JSON 整數 |
| `sessions[].window_open` | 僅 `PUBLISHED` 場次在課前 45 分鐘至下課時間（兩端皆含）為 `true` |
| `recent_checkins` | 台北今日建立、目前為 `ATTENDED` 的最近 15 筆點名紀錄，限有效預約與未取消場次。依 `checked_at,booking_id` 降序，欄位為 `booking_id,session_id,course_name,room_name,student_name,real_name,nickname,avatar_url,masked_name,member_no,checked_at` |

`checked_at` 取點名紀錄的建立時間，後續更正點名狀態時沿用原時間。FULL 櫃檯的今日進度 API 含真實姓名、暱稱、頭像與會員編號，原始最近報到清單供櫃檯查閱，學員可見畫面的姓名只使用 `masked_name`。設備設定見[現場 QR 掃碼報到設備與自助看板](operations.md#現場-qr-掃碼報到設備與自助看板)。

### Kiosk 獨立限權工作階段

進出皆需現行 `X-CSRF-Token`，免冪等鍵。進入時同一交易刪除原管理員工作階段、建立 24 小時的 `scope='KIOSK'` 工作階段，提交後換發 `sid` Cookie。原 Cookie 立即失效，重整仍受限。每次切換均須改用回應的新 `csrfToken`。

僅允許以下六條路由，其他 API（含登入及其他公開 API）回 403 `KIOSK_LOCKED`。今日進度與掃碼仍檢查操作員當下的 ADMIN 或 OPS_ADMIN 權限。

| 白名單 | 限制 |
|---|---|
| `GET /me` | 回 `{user,csrfToken}`。保留操作員 ID，`roles=["KIOSK"]`、`kiosk_mode=true`，本名與顯示名均為「自助報到站」，Email、暱稱為空字串，頭像為 DEFAULT，無頭像 URL 或 LINE 連結資訊 |
| `GET /public/settings` | 公開教室設定 |
| `GET /admin/checkin/today` | `recent_checkins` 每列只含 `booking_id,session_id,course_name,room_name,masked_name,checked_at` |
| `POST /admin/checkin/scan` | 強制上述遮罩，仍需冪等鍵 |
| `POST /admin/checkin/kiosk/exit` | 每分鐘 10 次。省略 Email 時驗證啟動者，指定 Email 時不分大小寫查找帳號。須密碼正確且帳號為 ACTIVE 的 ADMIN 或 OPS_ADMIN，否則回 403 `INVALID_KIOSK_CREDENTIALS` 並維持鎖定。成功作廢 Kiosk Cookie，換發驗證者的 12 小時 FULL 工作階段與完整個人資料 |
| `POST /auth/logout` | 登出並清除 Cookie，無法藉此恢復舊管理員工作階段 |

### 一對一私教自助預約

| 方法及路徑 | 權限 | 輸入與回應 |
|---|---|---|
| GET /admin/teacher-courses | ADMIN、OPS_ADMIN | 師資可授課程配對陣列，含配對列與 `teacher_name,course_name,course_type,duration_minutes,points_cost` |
| POST /admin/teacher-courses | ADMIN、OPS_ADMIN | 嚴格 JSON `{teacher_id,course_id}`。老師及課程均須啟用，回新增配對列。重複回 409 |
| DELETE /admin/teacher-courses/:id | ADMIN、OPS_ADMIN | 空 body `{}`，刪除指定配對後回 `{id}` |
| GET /public/appointments/courses | 公開 | 啟用中的一對一私教課程清單（`id,name,category,type,duration_minutes,points_cost`） |
| GET /public/appointments/slots | 公開 | 嚴格 query `course_id,teacher_id?,date`，`date` 採台北日曆 YYYY-MM-DD |
| GET /appointments/slots | S | 查詢及回應與公開時段 API 相同 |
| POST /appointments/book | S | 嚴格 JSON `{course_id,teacher_id,room_id?,starts_at}`，`room_id` 可省略或傳 `null`。帶 CSRF 及冪等鍵，回 `{session,booking}` |

時段回 `{course,date,room_required,slots}`。`course` 含 `id,name,category,duration_minutes,points_cost`。每個時段含 `teacher_id,teacher_name,teacher_specialties,starts_at,ends_at,points_cost,available_rooms`，教室列含 `id,name,capacity`。系統由每段有效固定排班起點以 30 分鐘步進，依課程時長排除過去時段、請假及非取消的老師／教室場次衝突，按時段開始時間、老師姓名排序。適用師資價目規則時優先用該點數。沒有啟用的可用教室時，`room_required=false` 且 `available_rooms=[]`。若有啟用教室但某時段全滿，該時段不列出。

送出預約時會重新鎖定老師與候選教室，核對合資格師資、有效排班及請假／場次重疊，並確認開始時間仍在未來。指定的教室須啟用且未被占用，省略時依教室名稱與 ID 自動指派首間空房，無啟用教室則以 `null` 建場。交易內建立容量 1、PUBLISHED、免費取消門檻為課前 12 小時的場次，再按 FEFO 預扣點值、建立預約、流水、預收分錄及通知。扣點不足或學員時間重疊會回滾整筆交易及新場次。

兩種查詢及送出預約都要求有效的 `ONE_ON_ONE` 課程，否則回 400 `NOT_ONE_ON_ONE_COURSE`。送出時師資不合資格回 409 `TEACHER_NOT_QUALIFIED`，師資排班／請假／行程衝突回 409 `UNAVAILABLE`，所選教室不可用或教室全滿回 409 `NO_ROOM_AVAILABLE`。

公開及登入後的私教時段查詢都依課程時間窗過濾，隱藏尚未開放或已截止的時段。時段回應的 `course` 另含 `booking_open_mode,booking_open_days_before,booking_open_minute,booking_close_minutes_before`。直接送出 `POST /appointments/book` 時，場次繼承這四個欄位，並檢查資料庫計算出的開放及截止時間。尚未開放回 409 `BOOKING_NOT_OPEN_YET`，已到課前截止回 409 `BOOKING_CLOSED`，交易會回滾新建場次。

## 老師薪資

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|GET /admin/pay-rules|A|規則列含 active,tiers|
|POST /admin/pay-rules、PATCH /admin/pay-rules/:id|F|完整規則 → 新版本。底薪保留既有已生效區間，依生效日起切分版本|
|DELETE /admin/pay-rules/:id|F|{} → 已停用規則|
|POST /admin/payroll-runs|F|period_start,period_end，月初到次月初不含結束日 → run|
|GET /admin/payroll-runs|A|run 列含 id,status,revision,period_start,period_end|
|GET /admin/payroll-runs/:id|A|目前版本薪資單陣列|
|POST /admin/payroll-runs/:id/adjustments|F|teacher_id,amount_minor（正負字串）,reason → 加減項，需重算|
|POST /admin/payroll-runs/:id/calculate|F|{} → 新試算版薪資單陣列 [{id,teacher_id,run_id,revision,net_minor}]|
|POST /admin/payroll-runs/:id/confirm|F|{} → CONFIRMED run。整月結束、全部完課、試算與來源一致才允許|
|GET /admin/payroll-statements/:id|A|薪資單加 items[]，含 item_type,source_id,amount_minor|
|POST /admin/payroll-statements/:id/payments|F|reference,note? → 發放紀錄含 paid_at,amount_minor。全期發完自動 PAID，僅登記已完成的支付，不操作銀行|
|GET /teachers/me/payroll/estimate|T|本月已完課快照列，含 session_id,starts_at,teacher_id,minutes,people,points,revenue_minor,amount_minor,rule_snapshot|
|GET /teachers/me/payroll/statements|T|本人已核定及已發放薪資單|
|GET /teachers/me/payroll/statements/:id|T|本人薪資明細，越權 403|

規則欄位 teacher_id,course_id?,category?,rule_type,rate_minor?,extra_minor?,threshold?,threshold_points?,share_bps?,min_guarantee_minor?,guarantee_mode?,pay_no_show?,tiers?。數值預設零，pay_no_show 預設 false，guarantee_mode 預設 IF_ATTENDED（至少 1 人出席計薪才享保底）或 ALWAYS_IF_COMPLETED（0 人出席完課亦發保底費；BASE_SALARY 禁止設保底）。支援 9 種模式：BASE_SALARY（每月底薪）、PER_SESSION（按堂）、HOURLY（時薪按場次分鐘折算）、PER_POINT（每顯示點）、BASE_PLUS_HEAD（底薪加超出 threshold 人數乘 extra_minor）、BASE_PLUS_POINT（底薪加超出 threshold_points 點數乘 extra_minor / 100）、REVENUE_SHARE（share_bps，4000 代表 40%）、ATTENDANCE_TIER（tiers 按 min_people 取最高符合門檻）、POINT_TIER（tiers 按 min_points 取最高符合門檻）。`POST /admin/pay-rules/simulate`（A，免 reauth）傳規則欄位加 `{people,unit_points,unit_value_minor,duration_minutes}` 即時試算回傳 `{people,total_points,revenue_minor,computed_minor,min_guarantee_minor,guarantee_applied,final_amount_minor}`。完課快照 `rule_snapshot` 另記錄 `computed_minor`, `min_guarantee_minor`, `guarantee_mode`, `guarantee_applied`, `unit_points`。以完課時實際老師的課程、分類、預設優先序取費率。底薪按試算時有效版本。已核定使用鎖定快照。

## 營運數據分析與學習統計

### GET /admin/analytics/overview

開放 `ADMIN`、`OPS_ADMIN`、`FINANCE_ADMIN`，僅具 `SYSTEM_ADMIN` 回 403 `FORBIDDEN`。Query 僅接受可選的 `from`、`to`，格式為 `YYYY-MM-DD`，依台北日曆日期取起訖兩日。省略 `from` 時使用台北今日往前 29 天，省略 `to` 時使用台北今日。區間須為 1–366 天，否則回 400 `INVALID`。回應含實際套用的 `from,to,taipei_today`，其餘欄位在同一個 `REPEATABLE READ` 快照內取得。

場次指標只計開始時間落在區間內且未取消的場次。`fill_rate_bps = floor(total_booked × 10000 / total_capacity)`，`attendance_rate_bps = floor(total_attended × 10000 / (total_attended + total_no_show))`。分母為零時回 0。人數、堂數及基點是 JSON 整數，金額是十進位分字串。

| 欄位 | 結構與口徑 |
|---|---|
| `summary` | `total_sessions,completed_sessions,total_capacity,total_booked,fill_rate_bps,total_attended,total_no_show,attendance_rate_bps,active_students_count,new_students_count`。活躍學員按區間內場次的 `CONFIRMED`／`ATTENDED` 預約去重，新學員按區間內建立的學員紀錄計數 |
| `top_courses` | 最多 20 列，各列含 `course_id,course_name,category,course_type,session_count,total_capacity,total_booked,fill_rate_bps,total_attended`。依 `total_booked,session_count` 降序，再依課名及 ID 升序 |
| `teacher_performance` | 按實際授課老師分組，各列含 `teacher_id,teacher_name,session_count,completed_count,total_capacity,total_booked,fill_rate_bps,total_attended,total_no_show,attendance_rate_bps`。依 `total_booked,session_count` 降序，再依老師姓名及 ID 升序 |
| `weekday_heatmap` | 固定 21 格（星期 0 至 6 × 三時段），各列含 `weekday,slot,session_count,total_capacity,total_booked,fill_rate_bps`。依台北開課時間分為 `MORNING`（12:00 前）、`AFTERNOON`（12:00 至 18:00 前）、`EVENING`（18:00 起），無課仍回零值格 |
| `churn_risk_students` | 最多 100 列，各列含 `student_id,student_name,member_no,email,phone,balance_points,nearest_expiry,last_attended_at,days_since_last_visit`。`balance_points` 為點數單位字串，`last_attended_at` 無紀錄時為 `null` |

沉睡預警採查詢當下狀況。學員帳號須為 `ACTIVE`，有未到期且尚有可用點數的 `ACTIVE` 課卡，並且沒有未來已確認預約。曾出席者自最近出席場次起算至少 30 天。從未出席者自符合條件課卡中最早購卡日起算至少 14 天。依最近到期日升序、未到訪天數降序及學員 ID 升序排列。

具財務讀權限者另收到以下金額欄位。僅具 `OPS_ADMIN` 的回應會完全省略這些欄位。

| 金額欄位 | 計算依據 |
|---|---|
| `summary.recognized_revenue_minor` | 依過帳日加總 `REVENUE` 科目貸方減借方 |
| `summary.cash_in_minor` | 依收款紀錄的建立日期加總實收，含現金與銀行收款 |
| `top_courses[].recognized_revenue_minor` | 依開課日分組，加總 `ATTENDED`、`NO_SHOW`、`LATE_CANCEL` 預約的扣抵價值 |
| `churn_risk_students[].available_value_minor` | 該學員符合預警篩選條件的課卡可用價值合計 |

### GET /me/stats

限 `STUDENT`，無 query，從登入身分查詢本人未取消場次的預約統計。

| 欄位 | 口徑 |
|---|---|
| `total_attended`、`month_attended` | 累計及台北當月的 `ATTENDED` 次數，依開課時間歸月 |
| `upcoming_count`、`total_no_show` | 尚未開始的 `CONFIRMED` 預約數，以及累計 `NO_SHOW` 次數 |
| `active_streak_weeks` | 以台北星期一為每週起點。從本週或上週最近一次有出席的週起回溯，計算連續有出席的週數。兩週均無出席時回 0 |
| `favorite_course`、`favorite_teacher` | 本人出席次數最多的課程及實際授課老師。各回 `{id,name,attended_count}`，同次數依名稱及 ID 排序，無出席時為 `null` |
| `monthly_history` | 台北當月及前五個月，從舊到新固定六筆 `{month,attended_count}`。`month` 為 `YYYY-MM`，無出席月份補 0 |

## 帳務、監控

計薪規則可帶 `effective_from?` 和 `effective_until?`（台北日期，含起日、不含迄日，null 表示無迄日）。底薪起日省略時為台北今日，授課費率起日省略時為 `2000-01-01`。可預先設定未來費率，同一老師、課程與分類範圍的重疊版本會縮短或停用；完課按場次台北服務日選適用版本並保存快照。

底薪以老師為範圍，不帶課程、分類或單堂保底。薪資試算將底薪版本的生效區間與薪資月份求交集，使用整月日數做累計整數分攤。月中生效或換約只計有效日數，明細（`detail`）記錄 `service_from,service_until,effective_days,period_days,rate_minor`；已核定薪資依鎖定版本。

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|GET /admin/accounting/deferred-revenue|A|[{id,student_id,status,available_value_minor,reserved_value_minor,total_minor}]，逾期待處理另查 EXPIRY_HOLD|
|GET /admin/accounting/journals|A|[{id,kind,source_id,posting_date,account,debit_minor,credit_minor}]，同一分錄有多行|
|POST /admin/accounting-periods|F|period_start（每月 1 日）→ OPEN 月份|
|GET /admin/accounting-periods|A|月份列，period_end 不含當日|
|GET /admin/accounting-periods/:id/precheck|A|無 body。回 `status,elapsed,uncompleted_sessions,unsettled_bookings,missing_pay_snapshots,unconfirmed_payroll_runs,pending_refunds,unmatched_bank_entries,needs_refund_review_orders,summary,result,blockers,can_close`。當期未核銷銀行明細（依 `tx_date`）或待退費複核訂單（依台北建立時間）任一非零，對應的 `unmatched_bank_entries` 或 `needs_refund_review_orders` 即列入 `blockers`。即使六大健檢 PASS 也須檢查 `can_close`|
|POST /admin/accounting-periods/:id/close|F|{} → CLOSED。送出時再次執行預檢，有阻擋項目則回 409 `{error:"CONFLICT",message,blockers}`，維持原帳期狀態|
|POST /admin/reconciliation-runs|F|{} → {id,result,summary,issues}，PASS / FAIL|
|GET /admin/reconciliation-runs|A|歷次核驗列|
|GET /admin/reconciliation-runs/:id|A|單次結果及 issues，含 rule_code,entity_id,details|
|GET /admin/audit-logs|A|最近 500 筆操作，含 seq,actor_id,action,reason,ip,detail,epoch|
|GET /ops/status|A|{node,epoch,lease:{scope,holder_node_id,epoch,state,lease_until}}|
|GET /admin/dashboard/summary|A|回 `{action_items,expiring_cards_7d,kpis}`；待辦、七日內到期活躍課卡（最多 30 筆）與台北今日／本月指標|
|GET /health/live、/health/ready（無版本前綴）|公開|存活回 `{ok}`；就緒另帶 `writer,state`，資料庫未就緒回 503|
|GET /health/writer（無版本前綴）|維運探針|可寫回 `{ok:true}`，租約不可寫回 503。依部署設定可要求 loopback 或 `X-Health-Token`，拒絕回 403|

六項 summary 鍵為 CARD_BALANCE、BOOKING、DEFERRED、ORDER_BANK、PAYROLL、HASH_CHAIN，值為異常筆數。每日台北 02:00 後首次排程做快照核驗，失敗留資料庫紀錄與伺服器錯誤提示。對帳採自啟用日起累計分錄，預收負債為 AVAILABLE + RESERVED，轉移期初由 OPENING 帶入，已過期移至 EXPIRY_HOLD，不自動當作可認列收入。內部核驗無法證明銀行 CSV 真實性。

儀表板待辦含待核銷訂單、未核銷銀行明細、待付款退款、待退款審核訂單、低人數期班、逾時未完課、待認領及通知失敗。KPI 包含今日和本月場次、容量、已訂席，以及本月出席／缺席數。只有 ADMIN／FINANCE_ADMIN 會收到 `action_items.pending_refunds_minor`、`kpis.month_cash_in_minor` 及 `kpis.month_recognized_revenue_minor`。

### ERP 五大財務報表（詳見 `docs/erp-reports-contract.md`）

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|GET /admin/erp/trial-balance|A|query `from?,to?` → 試算表 `{from,to,accounts[],totals,balanced}`|
|GET /admin/erp/income-statement|A|query `from?,to?,basis?`（POSTING 或 SERVICE）→ 損益與毛利表及 `cash_flow_memo`，詳見 ERP 合約|
|GET /admin/erp/deferred-rollforward|A|query `from?,to?` → 預收款調節表（含 `internal_transfers_volume_minor`、`live_cards_total_minor`、`variance_minor`）|
|GET /admin/erp/aging|A|query `from?,to?` → 台北今日 6 級到期帳齡分析 `{as_of_date,buckets[],totals}`|
|GET /admin/erp/ledger|A|query `from?,to?,account?,kind?,limit?`（預設 200 上限 1000）→ 明細分類帳與累計餘額|

### 新舊系統並行互備與每日雙向對帳（詳見 `docs/v03-parallel-contract.md`）

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|GET /admin/parallel/status|A|即時摘要、最新對帳、`consecutive_clean_days`、`consecutive_cutover_days`、`cutover_grade`、`cutover_ready`、`cutover_blockers`、歷史摘要|
|POST /admin/parallel/compare|A|`{csv,mapping?,points_scale?,value_scale?,include_reserved?,source?,note?}` → 點數／價值比對、`VALUE_DRIFT` 與 `IDENTITY_CONFLICT` 等分類。寫入不可篡改報表後回傳最新切轉結果|
|GET /admin/parallel/checks、GET /admin/parallel/checks/:id|A|最近 30 筆歷史對帳摘要／單筆完整比對明細 `report`|
|GET /admin/parallel/export|A|`kind` 為 students_balances、students_cards_detail、upcoming_bookings 或 recent_orders。逐卡匯出支援 `limit?`（5000／上限 10000），並回傳 `truncated`|

`POST /admin/parallel/compare` 排除 VOIDED，計入 ACTIVE、PENDING_ACTIVATION、FROZEN 及其他仍有正數可用或保留點數、可用或保留價值的課卡。`include_reserved=true` 才加計保留部分，價值核驗須提供價值欄。`GET /admin/parallel/status` 的 `live_summary` 新增 `frozen_cards_count`（張數，數字）、`frozen_points`（可用加保留點數單位字串）、`frozen_value_minor`（可用加保留價值分字串）。這些是總額內的凍結子集。

只有 `CUTOVER_VERIFIED` 可正式切轉。需連續三個台北日同口徑核對點數、預收價值及預約保留，沒有點值差或身分衝突，並有 24 小時內的最新六大健檢 PASS。

## LINE 整合與通知佇列

環境變數：`LINE_LOGIN_CHANNEL_ID`、`LINE_LOGIN_CHANNEL_SECRET`、`LINE_LIFF_ID`、`LINE_MESSAGING_CHANNEL_TOKEN`、`APP_PUBLIC_URL`（預設 `http://localhost:3000`）。

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|GET /auth/line/config|公開|{} → `{login_enabled,liff_enabled,messaging_enabled,liff_id}`|
|GET /auth/line/start|公開 / U（link 模式）|query `mode?`（`login` 預設 / `link`）、`redirect?`（`0` / `1`）→ 設定簽章 `line_oauth` Cookie，回 `{authorize_url}` 或 302 導向 LINE；未設定回 503 `LINE_NOT_CONFIGURED`|
|GET /auth/line/callback|公開|LINE OAuth 回呼（驗簽與 state，失敗回 400 `INVALID_STATE`）；`mode=link` 綁定（撞綁回 409）；`mode=login` 僅允許已綁定且 ACTIVE 帳號登入（未綁定回 401 `LINE_NOT_LINKED` 或瀏覽器導向 `/?line=unlinked`），成功設 `sid` Cookie（`?format=json` 回 `{user,csrf_token,csrfToken}`，否則 302 `/?line=login_ok`）|
|POST /auth/line/liff|公開（link 需登入+CSRF）|`{id_token,mode?}` → 驗證 LINE `id_token`，`link` 綁定（撞綁 409），`login` 核發 `sid` Cookie 與 `{user,csrf_token,csrfToken}`（未綁定 401 `LINE_NOT_LINKED`）|
|GET /me/line|U|{} → `{linked,provider:'LINE',display_name,picture_url,linked_at,login_enabled,liff_enabled,messaging_enabled}`|
|DELETE /me/line|U|{} → 解除本人 LINE 綁定 `{unlinked:true}`。若目前為 `LINE` 頭像模式，有自訂圖則退回 `CUSTOM`，否則退回 `DEFAULT`|
|GET /admin/line/status|A|{} → LINE 啟用狀態、已綁定人數 `linked_users_count` 與各狀態通知計數 `notifications`|
|GET /admin/notifications|A|query `status?,limit?`（預設 50 上限 200）→ 通知佇列列（含使用者 `email`）|
|POST /admin/notifications/dispatch|A|`{limit?}` → 掃描 24h/2h 上課提醒與 7d/3d 課卡到期並於 DB transaction 外派送 LINE Push（帶 `X-Line-Retry-Key`），未設定 token 時保留 `PENDING` 回 `{configured:false,...}`|

LINE OAuth 與 LIFF 登入成功時會以已驗證的 LINE 資料刷新綁定紀錄的 `display_name` 與 `picture_url`。LINE 省略欄位時保留既有值。登入 JSON 回應的 `user` 採用[帳號本名、暱稱與頭像](#帳號本名暱稱與頭像)投影。LINE 的顯示名稱與系統帳號的本名及暱稱各自保留。

## 公告系統

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|GET /announcements|U|目前有效且符合排程視窗之公告，依角色隔離受眾（ADMIN 看全部、TEACHER 看 ALL/TEACHERS、STUDENT 看 ALL/STUDENTS），依 `pinned DESC, created_at DESC` 排序|
|GET /admin/announcements|A|全部公告（含停用／排程中／已過期）與 `created_by_email`|
|POST /admin/announcements|A|`{title,body,audience?,level?,pinned?,starts_at?,ends_at?,active?,broadcast_line?}` → `{announcement,queued_notifications,broadcast_deferred}`|
|PATCH /admin/announcements/:id|A|可部分更新標題、內文、受眾、等級、置頂、起訖及啟用狀態，回更新後公告列|
|DELETE /admin/announcements/:id|A|{} → `{deleted:true,id}`（留存 `audit_logs`）|

`broadcast_line=true` 且公告已到開始時間時，即可將啟用且已綁定 LINE 的目標受眾寫入 outbox；未到時間的啟用公告回 `broadcast_deferred=true`，由約每分鐘的背景工作或手動掃描在生效後處理。掃描只處理未過期的啟用公告，`broadcast_sent_at` 標記已掃描入列，實際推送結果查通知佇列。每公告、每收件者使用固定冪等鍵。

## Omcean 原型

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|POST /admin/migrations|F|{source?} → 批次列，預設 OMCEAN，重跑請固定商家來源|
|GET /admin/migrations/:id|A|{id,source,status,report,created_at}|
|POST /admin/migrations/:id/files|F|{kind,csv,mapping?} → {id,status}，同 kind 重傳整份替換|
|POST /admin/migrations/:id/dry-run|F|{} → {totals,issues:[{kind,line,error}]}，逐列 savepoint 模擬並撤回，無錯誤才 VALIDATED|
|POST /admin/migrations/:id/commit|F|{} → 同上，需人工比對後送出。重算結果須吻合，通過六項健檢才提交|
|POST /admin/migrations/:id/rollback|F|{} → {id,status:ROLLED_BACK}，僅在未有後續業務異動且帳號未認領時允許|

三種 kind 的 CSV 表頭如下。日期時間皆為含時區 ISO。mapping 規則同銀行匯入，無 mapping 時請只提供指定欄位。

```text
students
legacy_id,email,name,phone
cards
legacy_id,student_id,original_points,remaining_points,paid_amount_minor,remaining_value_minor,purchased_at,activated_at,expires_at,category
bookings
legacy_id,student_id,session_id,card_id,points,amount_minor,already_deducted
```

phone、category 可省略。student_id、card_id 用 Omcean 來源鍵。session_id 須先對應已排定的新系統場次 UUID。只接受已啟用有效卡，每筆未來預約限一張同批卡且 already_deducted=true。未知是否扣點、跨卡舊預約或無 Email 的資料需先另行核實，不可假造。remaining_points / remaining_value_minor 是扣除未來預約後可用額，預約 points / amount_minor 直接建立待核銷期初，不二次扣點。無既有可用點但有未來預約的零餘額卡也需提供。

totals 含 students,cards,bookings,skipped,available_points,reserved_points,available_value_minor,reserved_value_minor,due_30_points。加總可用與待核銷價值核對預收。相同來源鍵內容不同會阻擋。dry-run 後若再上傳要重做預檢。回滾以原額反向流水、取消占位、封存會員和卡片、撤除來源映射執行，依法保留歷史與稽核，不刪除原始交易。原型尚未代接 Omcean 帳號、整批歷史薪資或 XLSX。

## 部署限制

租約採資料庫時間，寫入交易驗證節點與 epoch，約每 10 秒續約、45 秒逾時。正式環境預設 `AUTO_RECLAIM_LEASE=false`，過期租約維持停寫。明設 `false` 會覆寫內嵌、demo 及測試的自動續領預設。明設 `true` 只允許同一節點及 epoch 恢復自己的 ACTIVE 租約。切站須由維運人員隔離舊站、核對快照與金流並遞增 epoch，再授權唯一節點。API 請使用最小權限資料庫帳號，資料庫埠保留在私有網路。
