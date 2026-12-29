# Course Booking v0.2 後端 API 合約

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
* 登入後 fetch 使用 credentials: 'include'，Cookie sid 為 HttpOnly、SameSite=Lax，預設 12 小時。重整時 GET /me 取得 csrfToken。所有已登入的 POST、PATCH、DELETE 帶 X-CSRF-Token。除 /auth/* 外寫入一律帶 Idempotency-Key（8–128 字元英數及 -_.:，建議 crypto.randomUUID()）。同一操作重送需沿用同一 Key、URL 與完整 JSON，新操作要換 Key。預覽也使用新 Key。請求內容不同重用 Key 回 409。
* 下表 A 為 ADMIN，F 為 ADMIN 且寫入另帶 X-Reauth-Password（現場輸入管理員密碼，禁止存 localStorage 或 log），T 為 TEACHER，S 為 STUDENT，U 為任一已登入身分。GET 不需二次驗證。空 body 用 {}。無篩選參數的 GET 不接受額外 query。
* 錯誤格式 {error,message?}。400 INVALID / IDEMPOTENCY_REQUIRED，401 UNAUTHORIZED，403 FORBIDDEN / REAUTH / CSRF，404 NOT_FOUND（也可能是對象狀態不可操作），409 CONFLICT / FULL / INSUFFICIENT_POINTS / IDEMPOTENCY_CONFLICT / PERIOD_CLOSED，429 RATE_LIMIT，503 FENCED，500 INTERNAL。503 不得離線承諾成功。未知提交結果先用原 Key 查回，授權及 CSRF 仍會重驗。
* 所有業務資料表列通常含 id、created_at。以下列出 UI 需要的欄位，? 表示可省略，可空外鍵回 null。除特別標示外，建立或修改回單筆，列表回陣列。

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

## 認證、名冊與排課

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|POST /auth/login|公開|email,password → {user,csrfToken}，user 含 id,email,roles[],teacher_id,student_id|
|GET /me|U|同登入回應|
|POST /auth/logout|U|{} → {ok:true}|
|POST /auth/claim/request|公開|email → {ok:true}，不透露是否存在，登記請求，由櫃檯核對身分|
|GET /admin/claims|A|待認領申請 [{user_id,email,created_at}]|
|POST /admin/claims/:id/issue|F|:id 是 user_id，reason → {code}，櫃檯私下交付一次性碼，有效 15 分鐘，重發使舊碼失效。同 Key 再送只回 {issued:true,code:null}，未保存明碼，遺失需換 Key 重新核發|
|POST /auth/claim/verify|公開|code,password（12–256 字元）→ {ok:true}，再登入|
|GET /admin/students、/admin/teachers|A|名冊含 id,user_id,name,email,phone,status|
|POST /admin/students、/admin/teachers|A|email,name,phone? → {id,user_id,name,...}，待認領|
|PATCH /admin/students/:id、/admin/teachers/:id|A|name,phone? → 名冊主檔列|
|GET /teachers/me/schedule|T|原排班或實際排班場次列（含課程 name、room_id、room_name）|

以下資源都有 GET /admin/{資源}（A）、POST /admin/{資源}、PATCH /admin/{資源}/:id。PATCH 使用完整表單，未提供的選填值會清空。除 sessions 外支援 DELETE /admin/{資源}/:id，回 {id}。價目規則刪除，其餘停用。courses、rooms、sessions、card-plans 同時支援 U 的 GET /{資源} 與 GET /{資源}/:id，僅列有效、未來開放資料。

|資源|寫入權限|完整表單及回應主要欄位|
|---|---|---|
|courses|A|name,category,type (GROUP / ONE_ON_ONE / WORKSHOP),duration_minutes,capacity,points_cost,min_attendees?（預設 0）,auto_cancel_mode?（NONE / HOURS_BEFORE / FIXED_TIME）,auto_cancel_hours?,auto_cancel_days_before?（0–30）,auto_cancel_minute?（台北 0–1439）；一對一容量 1|
|rooms|A|name,capacity,branch_id?|
|availability|A|teacher_id,weekday (0 日至 6 六),start_minute,end_minute（台北當日 0–1440）|
|time-offs|A|teacher_id,starts_at,ends_at,reason，已排課需先改派|
|price-rules|A|teacher_id,course_id,points_cost|
|sessions|A|course_id,scheduled_teacher_id,room_id?,starts_at,ends_at,capacity,points_cost_override?,cancel_hours? 預設 12；可覆寫 min_attendees,auto_cancel_mode,auto_cancel_hours,auto_cancel_days_before,auto_cancel_minute（省略時繼承課程設定）。GET 另含 name,room_name,points_cost,booked_count,actual_teacher_id,auto_cancel_at,status。有預約或候補後不能直接改時段|
|card-plans|F|name,price_minor（整元）,grant_points,category?,activation_mode,valid_days? 或 valid_months?,activation_days?（30）,fixed_from?,fixed_until?。ON_PURCHASE / ON_FIRST_SESSION 須選天或月其中一種，FIXED_PERIOD 要給起訖時間|

POST /admin/sessions/:id/substitute（A）傳 actual_teacher_id,reason → 更新場次。POST /admin/sessions/:id/cancel（F）傳 reason → 停課場次，已確認預約全退，已有點名拒絕。POST /admin/sessions/auto-cancel（F）傳 {} → {cancelled,session_ids}，針對已過 auto_cancel_at 且人數不足 min_attendees 之場次執行自動停課與原路全額退點（每分鐘背景工作亦自動執行）。教師沒有設定任何固定排班時視為可排，仍會檢查請假及重疊。

### 週期性課程排程（Recurring Class Series）

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|GET /admin/session-series|A|週期列表，含 session_series 欄位加 course_name,teacher_name,room_name,total_sessions,active_sessions|
|POST /admin/session-series/preview|A|course_id,scheduled_teacher_id,room_id?,capacity,points_cost_override?,cancel_hours?,weekdays（0–6 陣列）,start_minute（0–1439）,duration_minutes（1–1440）,start_date,end_date（最長 180 天、最多 60 場，超過回 400 INVALID）,自動停課選填欄位 → {total_candidates,valid:[{date,starts_at,ends_at}],conflicts:[{date,starts_at,ends_at,reason}]}，reason 為 PAST_SESSION / TIME_OFF / UNAVAILABLE / TEACHER_CONFLICT / ROOM_CONFLICT|
|POST /admin/session-series|A|同上加 conflict_policy?（SKIP 預設 / FAIL）→ {series,created_count,created_ids,skipped:[{date,reason}]}；FAIL 有衝突或 0 筆可建回 409 CONFLICT|
|POST /admin/session-series/:id/cancel-future|F|{reason} → 將 series.active=false 並逐場鎖定取消未來未點名場次且原路全額退點，回 {series_id,cancelled_count,cancelled_ids}|

### 期班系統（Cohorts）與特別課系統（Special Classes）

公開 `GET /card-plans` 僅回傳 `plan_kind='GENERAL'` 之一般方案（自動隱藏期班／特別課內部方案）。`GET /sessions` 與 `GET /admin/sessions` 額外帶出 `session_kind`（`REGULAR`/`COHORT`/`SPECIAL`）、`cohort_id`、`cohort_name`、`pricing_mode`、`allow_drop_in`、`special_title`、`special_description`、`guest_teacher_name`、`direct_price_minor`、`early_bird_price_minor`、`early_bird_until`。一般 `POST /bookings` 對 `COHORT`（未開 `allow_drop_in`）回 409 `COHORT_ENROLL_ONLY`，對 `CASH_ONLY` 回 409 `CASH_ONLY_SESSION`。直購訂單於現金／銀行核帳同交易內原子開卡並自動完成期班或特別課預約。

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|GET /cohorts、GET /admin/cohorts|U / A|期班清單（含 `course_name`, `teacher_name`, `room_name`, `session_count`, `future_session_count`, `enrolled_count`, `remaining_seats`, `active_direct_price_minor`, `is_early_bird`, `sessions[]`）|
|GET /admin/cohorts/:id/enrollments|A|期班學員名單（含 `student_name`, `email`, `payment_mode`, `status`, `points_charged`, `value_charged_minor`）|
|POST /admin/cohorts/preview|A|週期表單 → `{total_candidates,valid,conflicts}`（同週期排課 5 種衝突檢查）|
|POST /admin/cohorts|F|建立期班（含 `name,description?,course_id,scheduled_teacher_id,room_id?,capacity,min_students?,pricing_mode,total_points,direct_price_minor?,early_bird_price_minor?,early_bird_until?,weekdays,start_minute,duration_minutes,start_date,end_date,enrollment_deadline?,allow_drop_in?,cancel_hours?,conflict_policy?`）→ `{cohort,created_count,created_ids,skipped}`|
|POST /cohorts/:id/enroll/preview、POST /cohorts/:id/enroll|S|`{}` → 點數整期報名預覽／原子報名（跨卡精準分攤零餘數）|
|POST /cohorts/:id/order|S|`{coupon_code?}` → 直購期班建單（自動套用早鳥價與折價券），回傳訂單加 `is_early_bird`, `twqr`|
|POST /admin/cohorts/:id/withdraw|F|`{student_id,reason}` → 單一學員退班，原路退還未來未點名場次，回 `{cohort_id,student_id,cancelled_sessions,refunded_points,refunded_value_minor}`|
|POST /admin/cohorts/:id/cancel|F|`{reason}` → 整期流班取消並全額退點通知，回 `{cohort_id,cancelled_sessions,cancelled_session_ids}`|
|GET /special-classes、GET /admin/special-classes|U / A|特別課列表（含 `course_name`, `teacher_name`, `room_name`, `points_cost`, `active_direct_price_minor`, `is_early_bird`, `remaining_seats`）|
|POST /admin/special-classes|F|建立特別課場次（含 `special_title,special_description?,guest_teacher_name?,pricing_mode,points_cost_override?,direct_price_minor?,early_bird_price_minor?,early_bird_until?,cancel_hours?` 及自動停課欄位）|
|POST /special-classes/:id/order|S|`{coupon_code?}` → 直購特別課門票建單（早鳥價＋折價券＋`twqr`）；`POINTS_ONLY`/`HYBRID` 亦可直接用 `POST /bookings` 扣點預約|

## 訂單、銀行 CSV、課卡

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|GET /admin/coupons|A|折價券列表含 id,code,name,discount_type,discount_minor,discount_bps,min_order_minor,max_discount_minor,card_plan_id,max_redemptions,redeemed_count,per_student_limit,starts_at,ends_at,active|
|POST /admin/coupons|F|code（3–32 英數_-，自動轉大寫）,name,discount_type（FIXED_AMOUNT / PERCENT_OFF）,discount_minor?（整元分）,discount_bps?（1–9900）,min_order_minor?（整元分）,max_discount_minor?（整元分）,card_plan_id?,max_redemptions?,per_student_limit?（預設 1）,starts_at?,ends_at?,active? → 折價券列|
|PATCH /admin/coupons/:id|F|可調整 name,max_redemptions,per_student_limit,starts_at,ends_at,active（折扣條件與 code 不可竄改）→ 更新列|
|DELETE /admin/coupons/:id|F|{} → 停用折價券（active=false）|
|POST /orders/preview|S|plan_id,coupon_code? → {plan_id,subtotal_minor,discount_minor,total_minor,coupon}（依整數基點向下取整元計算折後實付）|
|POST /orders|S|plan_id,coupon_code? → {id,student_id,subtotal_minor,discount_minor,total_minor,coupon_id,coupon_code,coupon_snapshot,status,bank_account_id,twqr}，TWQR 與核銷對應折後實付 total_minor；未配置銀行時 twqr=null|
|GET /me/orders、GET /admin/orders|S / A|訂單列含 last5,transfer_at，PENDING_PAYMENT → PENDING_REVIEW → FULFILLED|
|POST /orders/:id/payment-proof|S|last5（五位字串）,transfer_at → 訂單列|
|POST /admin/orders/:id/confirm-payment|F|reference（唯一現金收據號）,reason → {order_id,card_id,payment_id}。僅限 PENDING_PAYMENT 的現金訂單，不代替銀行核銷|
|POST /admin/bank/import|F|{csv,mapping?} → {inserted,duplicates,matches}|
|GET /admin/bank/matches|A|所有尚未核銷的比對列|
|POST /admin/bank/settle-green|F|entry_ids（1–200 筆 UUID 陣列）→ 發卡結果陣列，交易內重新核對，全批成功或回滾|
|POST /admin/bank/:id/match|F|order_id,reason → 單筆發卡結果，要求已申報匯款、收款帳戶及金額相同|
|GET /me/cards、GET /admin/cards|S / A|卡片列含 student_id,plan_snapshot,balance_points,reserved_points,available_value_minor,reserved_value_minor,original_points,paid_amount_minor,valid_from,activate_by,expires_at,status|
|GET /me/cards/:id/ledger|S|流水列含 sequence_no,event_type,available_points_delta,reserved_points_delta,available_value_delta_minor,reserved_value_delta_minor,allocation_id,transfer_group_id,previous_hash,entry_hash|
|POST /admin/cards/rollover|F|{from_card_id,to_card_id,reason} → {transfer_id,from_card_id,to_card_id,points,amount_minor}，同學員整卡結轉|
|POST /admin/cards/transfer|F|{from_card_id,to_student_id,points,reason} → {transfer_id,from_card_id,to_card_id,to_student_id,points,amount_minor}，轉讓可用點數並新建受讓卡|
|GET /admin/cards/transfers|A|全部移轉，依建立時間由新至舊。回傳 [{id,transfer_group_id,kind,from_card_id,to_card_id,from_student_id,to_student_id,points,amount_minor,actor_id,reason,created_at}]|
|POST /admin/cards/expire|F|{} → {expired}，每分鐘背景工作也執行|
|POST /admin/cards/:id/extend|F|expires_at,reason,restore?（預設 false）→ 新卡狀態。已過期要恢復剩餘點值需 restore=true|
|POST /admin/cards/:id/adjustments|F|points（正負整數字串）,reason → 流水。補點為無額外收款的權益，扣點按當前價值分攤|
|POST /admin/ledger/:id/reverse|F|reason → 沖正流水。只允許有效卡最後一筆人工調整|

### 續購結轉與學員轉讓

兩種操作都要求課卡為 ACTIVE 且到期時間晚於操作當下。reason 去除首尾空白後須為 1–240 字元。寫入須帶管理員二次驗證、CSRF 與冪等鍵。移轉紀錄的 id 和兩筆流水的 transfer_group_id 均為回應的 transfer_id。每筆移轉只異動兩卡的可用餘額，全系統 AVAILABLE 淨變動為零，RESERVED 保持原額，無新訂單、收款或收入分錄。

* 結轉（ROLLOVER）要求同一學員的兩張不同卡。來源卡須有可用點數且 reserved_points 為零。全部剩餘點數與分值經 ROLLOVER_OUT / ROLLOVER_IN 併入目標卡，來源卡改為 ROLLED_OVER，保留原購買紀錄和流水。目標卡沿用自身方案及到期日，後續預約按合併後的可用總值分攤。
* 轉讓（TRANSFER）要求另一位帳號為 ACTIVE 的學員。points 為 1–18 位正整數字串，"100" 表示 1 點。按「可用分值 × 轉讓點數 ÷ 可用點數」整數向下取整，餘分留在原卡，轉完可用點數時移出全部可用分值。TRANSFER_OUT / TRANSFER_IN 不影響待核銷或原卡退點。受讓卡的 order_item_id 為 null，origin_transfer_id 指向本次移轉，沿用原卡起訖日與方案，plan_snapshot.transferred_from 記錄來源卡。paid_amount_minor 表示承接的分值。
* 找不到卡或有效受讓學員回 404。卡片狀態、歸屬或結轉條件不符回 409 CONFLICT，轉讓超過可用點數回 409 INSUFFICIENT_POINTS。CARD_BALANCE 核對每組雙邊點數、分值及流水歸屬，ORDER_BANK 核對受讓卡的發卡來源、價值批次與分錄。

銀行設定 BANK_CODE 三碼、BANK_ACCOUNT 最多 16 碼。TWQR 用 UTF-8 編碼回傳字串，不改大小寫或自行編碼分隔符。金額 D1 用分，售價只接受整元。銀行可能收取跨行手續費，不應用 QR 畫面或學生申報作付款證明。正式收款前以真實銀行 App 核對帳號、金額、支援性。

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
|GET /me/bookings|S|預約列，含上列主要欄位，不含 allocations|
|POST /bookings/:id/cancel|S|{} → CANCELLED 或 LATE_CANCEL 預約列|
|POST /sessions/:id/waitlist|S|{} → 候補列，滿班且尚未進入取消期限|
|GET /me/waitlist|S|候補列含 id,session_id,queue_no,status|
|DELETE /waitlist/:id|S|{} → CANCELLED 候補列|
|GET /teachers/me/sessions/:id/students|T|本人實際授課名單 [{booking_id,name,status}]|
|POST /teachers/me/sessions/:id/attendance|T|{records:[{booking_id,status}]}，ATTENDED 或 NO_SHOW，開課後可送，單筆只登記一次 → {count}|
|POST /teachers/me/sessions/:id/complete|T|{}，下課後且所有人已點名 → 不可變計薪快照|

allocations[] 含 card_id,points,amount_minor,remaining_points,activate,valid_from,expires_at。預覽不保留席位。首堂卡按第一次確認場次的台北日曆日起算，取消不歸零啟用日。預約即扣可用點轉入待核銷，免費取消回原卡，截止時刻仍免費。遲取消立即認列，NO_SHOW 在完課時核銷。預約可到開課前，進入免費取消期限後不再自動遞補。候補狀態 WAITING / PROMOTED / SKIPPED / CANCELLED。

## 老師薪資

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|GET /admin/pay-rules|A|規則列含 active,tiers|
|POST /admin/pay-rules、PATCH /admin/pay-rules/:id|F|下述完整規則 → 新版本，舊版停用|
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

## 帳務、監控

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|GET /admin/accounting/deferred-revenue|A|[{id,student_id,status,available_value_minor,reserved_value_minor,total_minor}]，逾期待處理另查 EXPIRY_HOLD|
|GET /admin/accounting/journals|A|[{id,kind,source_id,posting_date,account,debit_minor,credit_minor}]，同一分錄有多行|
|POST /admin/accounting-periods|F|period_start（每月 1 日）→ OPEN 月份|
|GET /admin/accounting-periods|A|月份列，period_end 不含當日|
|POST /admin/accounting-periods/:id/close|F|{} → CLOSED，限已結束月份，需健檢通過|
|POST /admin/reconciliation-runs|F|{} → {id,result,summary,issues}，PASS / FAIL|
|GET /admin/reconciliation-runs|A|歷次核驗列|
|GET /admin/reconciliation-runs/:id|A|單次結果及 issues，含 rule_code,entity_id,details|
|GET /admin/audit-logs|A|最近 500 筆操作，含 seq,actor_id,action,reason,ip,detail,epoch|
|GET /ops/status|A|{node,epoch,lease:{scope,holder_node_id,epoch,state,lease_until}}|
|GET /health/live、/health/ready、/health/writer（無版本前綴）|公開|{ok:boolean}，就緒／可寫失敗為 503|

六項 summary 鍵為 CARD_BALANCE、BOOKING、DEFERRED、ORDER_BANK、PAYROLL、HASH_CHAIN，值為異常筆數。每日台北 02:00 後首次排程做快照核驗，失敗留資料庫紀錄與伺服器錯誤提示。對帳採自啟用日起累計分錄，預收負債為 AVAILABLE + RESERVED，轉移期初由 OPENING 帶入，已過期移至 EXPIRY_HOLD，不自動當作可認列收入。內部核驗無法證明銀行 CSV 真實性。

### ERP 五大財務報表（詳見 `docs/erp-reports-contract.md`）

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|GET /admin/erp/trial-balance|A|query `from?,to?` → 試算表 `{from,to,accounts[],totals,balanced}`|
|GET /admin/erp/income-statement|A|query `from?,to?` → 損益與毛利表（含 `cash_flow_memo`）|
|GET /admin/erp/deferred-rollforward|A|query `from?,to?` → 預收款調節表（含 `internal_transfers_volume_minor`、`live_cards_total_minor`、`variance_minor`）|
|GET /admin/erp/aging|A|query `from?,to?` → 台北今日 6 級到期帳齡分析 `{as_of_date,buckets[],totals}`|
|GET /admin/erp/ledger|A|query `from?,to?,account?,kind?,limit?`（預設 200 上限 1000）→ 明細分類帳與累計餘額|

### 新舊系統並行互備與每日雙向對帳（詳見 `docs/v03-parallel-contract.md`）

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|GET /admin/parallel/status|A|即時點數／預收摘要、最新對帳結果、`consecutive_clean_days`、`cutover_ready`、`recent_checks[]`|
|POST /admin/parallel/compare|A|`{csv,mapping?,points_scale?,include_reserved?,source?,note?}` → 雙系統餘點比對（`MATCHED`/`POINT_DRIFT`/`ONLY_IN_LEGACY`/`ONLY_IN_NEW`）並寫入不可篡改 `parallel_sync_checks`|
|GET /admin/parallel/checks、GET /admin/parallel/checks/:id|A|最近 30 筆歷史對帳摘要／單筆完整比對明細 `report`|
|GET /admin/parallel/export|A|query `kind=students_balances\|upcoming_bookings\|recent_orders` → `{kind,exported_at,taipei_today,filename,headers[],rows[][]}` 互備匯出資料|

## LINE 整合與通知佇列

環境變數：`LINE_LOGIN_CHANNEL_ID`、`LINE_LOGIN_CHANNEL_SECRET`、`LINE_LIFF_ID`、`LINE_MESSAGING_CHANNEL_TOKEN`、`APP_PUBLIC_URL`（預設 `http://localhost:3000`）。

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|GET /auth/line/config|公開|{} → `{login_enabled,liff_enabled,messaging_enabled,liff_id}`|
|GET /auth/line/start|公開 / U（link 模式）|query `mode?`（`login` 預設 / `link`）、`redirect?`（`0` / `1`）→ 設定簽章 `line_oauth` Cookie，回 `{authorize_url}` 或 302 導向 LINE；未設定回 503 `LINE_NOT_CONFIGURED`|
|GET /auth/line/callback|公開|LINE OAuth 回呼（驗簽與 state，失敗回 400 `INVALID_STATE`）；`mode=link` 綁定（撞綁回 409）；`mode=login` 僅允許已綁定且 ACTIVE 帳號登入（未綁定回 401 `LINE_NOT_LINKED` 或瀏覽器導向 `/?line=unlinked`），成功設 `sid` Cookie（`?format=json` 回 `{user,csrf_token,csrfToken}`，否則 302 `/?line=login_ok`）|
|POST /auth/line/liff|公開（link 需登入+CSRF）|`{id_token,mode?}` → 驗證 LINE `id_token`，`link` 綁定（撞綁 409），`login` 核發 `sid` Cookie 與 `{user,csrf_token,csrfToken}`（未綁定 401 `LINE_NOT_LINKED`）|
|GET /me/line|U|{} → `{linked,provider:'LINE',display_name,picture_url,linked_at,login_enabled,liff_enabled,messaging_enabled}`|
|DELETE /me/line|U|{} → 解除本人 LINE 綁定 `{unlinked:true}`|
|GET /admin/line/status|A|{} → LINE 啟用狀態、已綁定人數 `linked_users_count` 與各狀態通知計數 `notifications`|
|GET /admin/notifications|A|query `status?,limit?`（預設 50 上限 200）→ 通知佇列列（含使用者 `email`）|
|POST /admin/notifications/dispatch|A|`{limit?}` → 掃描 24h/2h 上課提醒與 7d/3d 課卡到期並於 DB transaction 外派送 LINE Push（帶 `X-Line-Retry-Key`），未設定 token 時保留 `PENDING` 回 `{configured:false,...}`|

## 公告系統

|方法及路徑|權限|輸入 → 回應|
|---|---|---|
|GET /announcements|U|目前有效且符合排程視窗之公告，依角色隔離受眾（ADMIN 看全部、TEACHER 看 ALL/TEACHERS、STUDENT 看 ALL/STUDENTS），依 `pinned DESC, created_at DESC` 排序|
|GET /admin/announcements|A|全部公告（含停用／排程中／已過期）與 `created_by_email`|
|POST /admin/announcements|A|`{title,body,audience?,level?,pinned?,starts_at?,ends_at?,active?,broadcast_line?}` → `{announcement,queued_notifications}`；`broadcast_line=true` 時對目標受眾已綁定 LINE 之啟用帳號寫入 outbox|
|PATCH /admin/announcements/:id|A|部分更新上述欄位與 `updated_at` → 更新後公告列|
|DELETE /admin/announcements/:id|A|{} → `{deleted:true,id}`（留存 `audit_logs`）|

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

租約採資料庫時間、交易內 FOR SHARE 及節點與 epoch 驗證，10 秒續約、45 秒逾時。內嵌單機可在同版本啟動時恢復租約。外部資料庫不自動復活過期租約。營運切站需由獨立管理者以 FOR UPDATE 先隔離舊站並遞增 epoch，等舊交易結束，核對快照、金流及備份後再授權唯一節點；這版沒有自動切站及外部稽核存證。資料庫擁有者仍可停用 trigger，正式環境不可用 owner 身分執行 API。每個 app 連線帳號只授必要權限，勿開放資料庫埠至公網。外部金流、匯薪、簡訊、電子郵件與災備演練不在這版測試範圍。
