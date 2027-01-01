# 新舊系統（Omcean）並行互作備份與切轉 SOP

本作業程序適用於本系統上線初期與舊系統（Omcean）並行運作階段，確保學員點數、預約名單、預收款餘額與購卡收款在雙邊系統間「零漏帳、零漂移、可追溯」，並作為正式停用舊系統（Cutover）的驗收依據。

---

## 一、並行期運作原則

1. **單一主帳原則（Source of Truth）**：
   - 並行期內以 **新系統** 為帳務與課表主帳；所有購卡開卡、課堂預約／取消、老師點名完課、點數展延／結轉／轉讓皆須於新系統執行。
   - 舊系統（Omcean）於並行期內作為雙邊核對與應急回查備援；若櫃檯仍須同步登記於舊系統，務必於當日打烊前完成同步並執行雙向對帳。
2. **固定日結基準時區**：一律以 **台北時間（Asia/Taipei）** 為日曆日基準。
3. **不可篡改稽核留痕**：每次雙系統比對結果皆寫入 `parallel_sync_checks`（資料庫層級禁止修改與刪除），供財務與負責人查核切轉依據。

---

## 二、每日雙邊備份與對帳流程（建議每日 21:30–22:30 執行）

### 步驟 1：匯出新系統每日互備四表

由管理員登入後台下載既有三表，另透過管理員工作階段呼叫 `GET /api/v1/admin/parallel/export?kind=students_cards_detail` 取得逐卡表。將四份 CSV 存入當日的受限目錄，例如 `backup/2026-12-29/`。
1. **`students_balances`**（`parallel-students_balances-YYYY-MM-DD.csv`）：全體學員可用點數、預約保留點數、預收剩餘價值與最早到期日。
2. **`upcoming_bookings`**（`parallel-upcoming_bookings-YYYY-MM-DD.csv`）：所有尚未開課之已確認預約名單（可供臨時離線點名備援）。
3. **`recent_orders`**（`parallel-recent_orders-YYYY-MM-DD.csv`）：近期購卡訂單、折價券折讓與收款核帳參考號。
4. **`students_cards_detail`**（`parallel-students_cards_detail-YYYY-MM-DD.csv`）保存每張未作廢卡的效期、點數、實付與剩餘價值。將回傳的 `headers` 和 `rows` 轉成 UTF-8 CSV，欄位依 CSV 規則跳脫，供試算表開啟時保護以 `=`、`+`、`-`、`@` 等字元開頭的文字。記錄匯出時間及筆數。若 `truncated=true`，以 `limit=10000` 重跑。仍截斷時標記為不完整，交由維運以加密 PostgreSQL 備份保存全量資料。

> 同步確認主機 PostgreSQL 每日自動備份（`scripts/backup-pg.mjs`）已正常完成。

### 步驟 2：執行新系統內部六大帳務對帳
於後台「對帳中心」確認當日 `POST /api/v1/admin/reconciliation-runs`（或排程自動對帳）結果為 **`PASS`**，確保以下 6 項內部規則全部零異常：
- `CARD_BALANCE`（課卡點數／價值與 hash-chain 帳本一致）
- `BOOKING`（預約分攤與已訂名額一致）
- `DEFERRED`（預收款總帳 `AVAILABLE + RESERVED` 與實體課卡及認列收入一致）
- `ORDER_BANK`（訂單、折價券、收款、銀行對帳單與傳票一致）
- `PAYROLL`（完課薪資快照、薪資單與實際發薪一致）
- `HASH_CHAIN`（`card_ledger` 雜湊鏈完整未被竄改）

### 步驟 3：匯出 Omcean 舊系統餘點與預收價值，執行雙向比對

**先核對凍結權益**。v0.8.2 起，比對會排除 VOIDED，強制計入 FROZEN、ACTIVE、PENDING_ACTIVATION。其他狀態只要可用點數、保留點數、可用價值或保留價值任一大於零，也會計入。即使過期，只要仍有預扣價值就須保留該列。請勿只匯出可立即使用的課卡。

對照並行儀表板的凍結權益總覽（`GET /api/v1/admin/parallel/status` 的 `live_summary`），用同一時點的逐卡表篩選 FROZEN 核對下列三項。即時摘要會隨凍結與解凍變動，請一併保存核對時間及當日結果。

| 指標 | 核對方式 |
|---|---|
| `frozen_cards_count` | 凍結卡張數，同一學員多卡分別計數 |
| `frozen_points` | 可用與預約保留點數合計，100 單位為 1 點 |
| `frozen_value_minor` | 可用與預約保留價值合計，100 分為 1 元 |

凍結小計已含在全體權益內，勿再加回總額。正式核驗仍須提供價值欄並開啟 `include_reserved=true`。若舊系統分開匯出凍結卡，先按卡號去重，再按學員合併，保留可用與預扣分欄。

1. 從 Omcean 匯出同一結帳時點、全體學員的可用點數、保留點數、可用剩餘價值和保留價值。若需合併匯出報表，先核對快照時點和學員編號。正式切轉使用可用與保留分欄，保留欄確實為零才填 `0`。
2. 至新系統後台「並行對帳中心」上傳 CSV（呼叫 `POST /api/v1/admin/parallel/compare`）：
   - 確認 `mapping` 對應正確（`email`、`legacy_id`、`name`、`remaining_points`，若有保留點欄位則對應 `reserved_points`）。
   - 依 Omcean 匯出格式選擇 `points_scale`（一般小數點數如 `8.5` 選 `DECIMAL`；已換算為百倍整數選 `UNITS`）。
   - 若 Omcean 剩餘點數已扣除預約中課程，保持 `include_reserved = false`；若 Omcean 含未完課預約點數，勾選 `include_reserved = true`。
   - 正式切轉設定 `include_reserved=true`，並帶入 `reserved_points` 及 `reserved_value` 或 `reserved_value_minor`。可用剩餘價值用 `remaining_value` 或 `remaining_value_minor`。一般金額欄以 `value_scale` 指定元（`TWD`）或分（`MINOR`），`_minor` 欄固定為分。保留值與可用值各填一次。
   - 畫面若未提供金額欄位映射，先將來源表頭改為上述標準名稱再上傳。日結後核對 `report.options.include_reserved=true`、`report.value_checked=true`、`report.value_diff_minor="0"` 和 `report.identity_conflict_count=0`。任一不符，修正檔案後當日重跑。
   - 於 `note` 填寫日結備註（如「12/29 打烊日結」）。
3. 檢視比對狀態：
   - **`CLEAN`** 表示本次已比對項目一致。採用點數或可用餘額口徑的三日紀錄，最多取得 `OPERATIONAL_CLEAN`，供並行營運使用。
   - **`DRIFT_DETECTED`**：立即進入下方「差異排查步驟」，修正後於 **同日重新執行比對**，直到當日最新一筆對帳轉為 `CLEAN`。

---

## 三、差異排查步驟（`DRIFT_DETECTED` 處置指引）

比對報表 `report.items` 已自動依異常嚴重度排序，請逐類排查：

### `IDENTITY_CONFLICT`（舊編號與 Email 指向不同學員）

1. 用報表的 `csv_line`、`legacy_id_student_id`、`email_student_id` 核對原始列及兩個候選學員，確認來源、舊編號、Email 和帳號認領紀錄。不要先把點數或預收餘額歸到任一候選。
2. 由有權限人員確認正確身分後修正來源 CSV 或依遷移程序修正對照。重匯並留存原始檔與處置紀錄。確認 `identity_conflict_count=0`，並重新核對可能同時列為僅新系統有餘額的學員。

### `VALUE_DRIFT`（點數一致、剩餘預收金額不同）

1. 先核對元／分單位與 `include_reserved` 口徑。檢查 `value_diff_minor` 的正負與金額，再用逐卡備份核對各卡可用和保留價值。
2. 核對實付金額、折價、退款、結轉或轉讓、到期及同日入帳時間。若同時有點數差異，先處理 `POINT_DRIFT` 並檢查該列的價值差。
3. 依核帳或資料遷移程序修正並保留憑證。禁止直接改寫課卡餘額或帳本。重新比對後核對個別差異已清除、總價值差為零且最新報表為 `CLEAN`。

### 1. `POINT_DRIFT`（兩系統皆有，但點數不符）
- **優先檢查「預約中點數（`new_reserved_points`）」**：
  - 若 `diff_points` 恰好等於 `-new_reserved_points`（或相反），表示舊系統尚未扣除已預約課程，或匯出點數口徑未一致（重新確認 `include_reserved` 設定）。
- **檢查當日異動紀錄**：
  - 至新系統「學員課卡帳本（`card_ledger`）」與「審計紀錄（`audit_logs`）」比對當日是否有：
    - 完課點名已在新系統完成，但舊系統未扣點；
    - 遲取消／缺席扣點未同步；
    - 課卡到期（`EXPIRE`）或展延復原（`RESTORE`）兩邊時間點不同；
    - 課卡結轉（`ROLLOVER`）或轉讓（`TRANSFER`）未同步更新至舊系統。
- **處置**：若確認為舊系統漏記，補登舊系統後重新匯出 CSV 重跑比對；若確認為新系統人為點數調整需求，須由具財務權限管理員透過 `/admin/cards/:id/adjustments` 留痕調整並填寫原因（嚴禁直接改 DB）。

### 2. `ONLY_IN_LEGACY`（僅舊系統有紀錄）
- **檢查 Email / 舊系統編號對應**：
  - 學員是否更換過 Email 導致未能配對？檢查 `external_mappings` 是否已有該 `legacy_id`。
- **檢查是否為漏匯入或尚未在新系統開卡**：
  - 若為舊系統當日新購卡，應於新系統補建訂單並完成收款核帳（切勿用手動調點代替售卡，否則預收款與現金流將不平衡）。
  - 若為歷史遺漏開帳卡片，依既有資料遷移流程補批匯入。

### 3. `ONLY_IN_NEW`（僅新系統有餘點）
- 確認該學員是否為當日於 **新系統新註冊並購卡**（尚未同步回舊系統），或受讓他人點數產生新課卡。
- 若舊系統仍維持並行備援，補齊舊系統對應紀錄後重跑當日比對，使當日最新對帳達 `CLEAN`。

---

## 四、連續 3 日零差異切轉驗收清單（Cutover Checklist）

透過 `GET /api/v1/admin/parallel/status` 確認系統指標，須 **全部勾選通過** 方可正式停用舊系統（Omcean）：

- [ ] **凍結與未結清權益**已逐卡覆核，凍結張數、點數和價值均吻合，已過期但仍有預扣的課卡無漏列。若有落差，先核對凍結、解凍及預約結算時間，修正匯出後重跑對帳。

- [ ] **連續三日雙核驗**：`consecutive_cutover_days >= 3`，最新日為台北今日或昨日。每日最新報表皆 `CLEAN`，點數與價值差均為零、身分衝突為零，並在相同來源、點數及金額單位下納入保留點數與保留價值。
- [ ] **內部財務總帳零異常**：最新六大對帳為 24 小時內的 `PASS`。健檢逾期後須重跑。
- [ ] **正式切轉門檻**：`cutover_grade === "CUTOVER_VERIFIED"`、`cutover_ready === true` 且 `cutover_blockers` 為空。在 `OPERATIONAL_CLEAN` 時維持並行。若出現 `VALUE_NOT_CHECKED` 或 `RESERVED_NOT_INCLUDED`，修正匯出與核驗口徑後重新累計正式日數。若有 `VALUE_DRIFT_PRESENT` 或 `IDENTITY_CONFLICT_PRESENT`，先排查報表明細，再用當日新報表驗證。
- [ ] **ERP 報表核對無誤**：
  - `GET /admin/erp/trial-balance` 之 `balanced === true`；
  - `GET /admin/erp/deferred-rollforward` 之 `variance_minor === "0"`（預收負債總帳與未作廢實體課卡 100% 帳實相符）。
- [ ] **未來預約名單雙邊確認**：匯出 `upcoming_bookings` 與授課老師及教室課表核對無遺漏。
- [ ] **歷史備份封存完成**：已封存並行期每日四份互備 CSV、Omcean 最終匯出檔及一次通過六大帳務健檢的 PostgreSQL 還原演練（`scripts/restore-verify.mjs --restore`）。
- [ ] **正式切轉公告**：凍結 Omcean 寫入權限（改為唯讀封存），通知櫃檯、老師與學員全面改由新系統預約與核帳。
