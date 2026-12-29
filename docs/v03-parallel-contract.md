# v0.4.0 新舊系統並行互作備份與每日雙向對帳 API 合約

本文件定義 `apps/api/src/parallel.ts`（`export function parallel(route: Route)`）與 `packages/db/migrations/013.sql`（`parallel_sync_checks`）之完整 API 規格，供前端管理後台直接對接。

## 共通規範

- **Base Path**：`/api/v1`
- **權限**：全部端點皆需 `ADMIN` 角色（Cookie `sid` 認證）。
  - `GET` 端點為唯讀查詢，無需 CSRF / Idempotency-Key。
  - `POST /admin/parallel/compare` 需附帶 `X-CSRF-Token` 與 `Idempotency-Key`（不需 `X-Reauth-Password`）。
- **點數與金額格式**：
  - `status` / `compare` / `checks` 之點數與金額欄位（`*_points`, `*_minor`, `points_diff`）皆為 **100 倍整數字串**（`BigInt` 輸出，例如 `"850"` = `8.50` 點、`"100000"` = NT$ 1,000.00），全流程零 JS `Number` 浮點運算。
  - `export` 端點之 `rows` 專供前端直接產生備份 CSV 下載，點數與元金額皆已由 `@booking/shared` `formatUnits()` 精確轉為兩位小數字串（如 `"8.50"`、`"1000.00"`）。
- **不可篡改留痕**：`parallel_sync_checks` 受資料庫 `deny_change()` 觸發器保護，禁止 `UPDATE` / `DELETE` / `TRUNCATE`。

---

## 1. 雙系統並行儀表板狀態

`GET /api/v1/admin/parallel/status`

### 說明

回傳即時系統摘要、最新財務內部對帳結果、最新雙系統對帳紀錄、連續零差異台北日數（`consecutive_clean_days`）與是否達標切轉（`cutover_ready`）。

- `consecutive_clean_days` 依台北 `check_date` 每日取最新一筆（依 `created_at DESC, id DESC`）。最新對帳須為台北今日或昨日，向前逐日要求 `CLEAN`、`points_diff="0"`、零身分衝突，且 `source`、`points_scale`、`value_scale`、`include_reserved` 皆須一致。日期中斷、差異或設定變更即停止。
- `consecutive_cutover_days` 另外要求每日 `identity_conflict_count=0`、`value_checked=true`、`value_diff_minor="0"`、無逐筆價值差異、`include_reserved=true`，且兩個單位均有明確紀錄。缺少雙核驗證據的歷史報表可用於營運比對，不能補作正式切轉日。
- `OPERATIONAL_CLEAN` 代表連續至少三日營運比對零差異，仍缺價值或保留核驗。`CUTOVER_VERIFIED` 代表連續至少三日通過雙核驗，且最新六大帳務健檢為 24 小時內的 `PASS`。其餘為 `NOT_READY`。只有 `CUTOVER_VERIFIED` 會回傳 `cutover_ready=true`。

| `cutover_blockers` | 條件 |
|---|---|
| `RECONCILIATION_MISSING` | 找不到內部帳務對帳 |
| `RECONCILIATION_FAILED` | 最新內部帳務對帳未通過 |
| `RECONCILIATION_STALE` | 最新內部對帳通過但距今超過 24 小時 |
| `NO_PARALLEL_CHECKS` | 找不到並行對帳 |
| `LATEST_CHECK_HAS_DRIFT` | 最新並行對帳有差異或缺漏，包含價值差異與身分衝突 |
| `PARALLEL_CHECK_STALE` | 最新並行對帳通過但日期不是台北今日或昨日 |
| `CONSECUTIVE_CLEAN_DAYS_BELOW_3` | 最新並行對帳有效，但連續零差異少於三日 |
| `VALUE_NOT_CHECKED` | 最近三日窗口內有報表未核驗剩餘預收價值 |
| `RESERVED_NOT_INCLUDED` | 最近三日窗口內有報表未納入預約保留點數與價值 |
| `VALUE_DRIFT_PRESENT` | 最近三日窗口內有總額或逐筆價值差異 |
| `IDENTITY_CONFLICT_PRESENT` | 最近三日窗口內有身分對應衝突 |
| `CONSECUTIVE_CUTOVER_DAYS_BELOW_3` | 連續完整雙核驗少於三日 |

前三個內部帳務原因擇一回傳，原有四個並行狀態原因也擇一。雙核驗阻擋可同時回傳。三日窗口從最新有效對帳日往前算兩個台北日，缺日會中斷連續天數。

### Response `200 OK`

```json
{
  "taipei_today": "2026-12-29",
  "live_summary": {
    "active_students_count": 48,
    "active_cards_count": 62,
    "total_available_points": "34500",
    "total_reserved_points": "2400",
    "total_points": "36900",
    "total_deferred_minor": "18450000",
    "upcoming_bookings_count": 19
  },
  "latest_reconciliation": {
    "id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    "result": "PASS",
    "created_at": "2026-12-29T02:00:00.000Z"
  },
  "latest_check": {
    "id": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    "created_at": "2026-12-29T10:15:00.000Z",
    "check_date": "2026-12-29",
    "source": "OMCEAN",
    "actor_id": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    "total_legacy_students": 48,
    "total_new_students": 48,
    "matched_count": 48,
    "drift_count": 0,
    "only_legacy_count": 0,
    "only_new_count": 0,
    "legacy_total_points": "34500",
    "new_total_points": "34500",
    "points_diff": "0",
    "status": "CLEAN",
    "note": "每日晚間核對完成"
  },
  "consecutive_clean_days": 3,
  "consecutive_cutover_days": 3,
  "cutover_grade": "CUTOVER_VERIFIED",
  "cutover_ready": true,
  "cutover_blockers": [],
  "recent_checks": [
    {
      "id": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      "created_at": "2026-12-29T10:15:00.000Z",
      "check_date": "2026-12-29",
      "source": "OMCEAN",
      "actor_id": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      "total_legacy_students": 48,
      "total_new_students": 48,
      "matched_count": 48,
      "drift_count": 0,
      "only_legacy_count": 0,
      "only_new_count": 0,
      "legacy_total_points": "34500",
      "new_total_points": "34500",
      "points_diff": "0",
      "status": "CLEAN",
      "note": "每日晚間核對完成"
    }
  ]
}
```

---

## 2. 上傳舊系統 CSV 執行雙系統比對並留存稽核紀錄

`POST /api/v1/admin/parallel/compare`

### Request Body (`application/json`)

```json
{
  "csv": "email,legacy_id,name,remaining_points\nalice@example.com,OMC-001,王小美,8.5\nbob@example.com,OMC-002,陳大明,12",
  "mapping": {},
  "points_scale": "DECIMAL",
  "include_reserved": false,
  "source": "OMCEAN",
  "note": "2026-12-29 日結雙系統對帳"
}
```

| 欄位 | 型別 | 預設值 | 說明 |
|---|---|---|---|
| `csv` | `string` (min 1) | 必填 | 舊系統匯出 CSV 內容（支援 UTF-8 BOM，單次最多 5,000 列） |
| `mapping` | `Record<string, string>` | `{}` | 欄位對照表，支援鍵名：`email`、`legacy_id`、`name`、`remaining_points`、`reserved_points`。例如 `{ "email": "電子郵件", "remaining_points": "剩餘點數" }` |
| `points_scale` | `"DECIMAL" \| "UNITS"` | `"DECIMAL"` | `DECIMAL` 以 `units()` 將 `"8.5"` 轉為 `"850"`；`UNITS` 直接將整數字串視為 100 倍點數單位 |
| `value_scale` | `"TWD" \| "MINOR"` | `"TWD"` | `remaining_value` 和 `reserved_value` 的單位。`TWD` 接受最多兩位小數的元金額，`MINOR` 接受整數分。帶 `_minor` 後綴的欄位固定使用整數分。 |
| `include_reserved` | `boolean` | `false` | `false` 僅比對可用餘點（`balance_points`）；`true` 比對 `balance_points + reserved_points`（若 CSV 有 `reserved_points` 亦一併加總） |
| `source` | `string` | `"OMCEAN"` | 舊系統來源識別碼，對應 `external_mappings.source` |
| `note` | `string` (max 500) | `""` | 對帳備註 |

`mapping` 可只對應非標準表頭。原檔中同名的標準欄位會自動保留，前提是該標準鍵未明確指定且原表頭沒有被映射給其他用途。例如 `{ "email": "電子郵件" }` 不會漏掉原名為 `remaining_value_minor` 的欄位。

### 配對與分類規則

1. 每列 CSV 至少須提供 `email` 或 `legacy_id` 之一，且 `remaining_points` 不可為負。
2. 分別以 `external_mappings(source, 'students', legacy_id)` 和小寫 `email` 查人。兩者命中不同學員時，隔離該列為 `IDENTITY_CONFLICT`。其餘資料優先用舊編號配對，其次用 Email，僅配對未封存學員。
3. 同一學員的多張課卡以 BigInt 加總點數與價值。新系統取 `ACTIVE` 和 `PENDING_ACTIVATION` 課卡。CSV 帶 `remaining_value` 或 `remaining_value_minor` 時，每列須提供非負價值。這些欄位和 `reserved_value`、`reserved_value_minor` 均可透過 `mapping` 對照。同一用途同列填入兩種格式會回傳 400。`include_reserved=true` 時加上兩邊保留價值，CSV 未提供保留價值視為零。
4. 分類優先序（`report.items` 按此順序與差異絕對值降冪排列）：
   - `IDENTITY_CONFLICT`：回傳 `csv_line`（首筆資料為 2）、`legacy_id_student_id`、`email_student_id`。列值納入舊系統總計，保留舊系統價值欄位，沒有新系統逐列價值差。若候選學員未被其他列配對，仍可列為 `ONLY_IN_NEW`。
   - `POINT_DRIFT`：兩系統都有但點數不同。即使價值也不同，仍歸此類，啟用價值比對時附 `legacy_value_minor`、`new_value_minor`、`value_diff_minor`（新減舊）。
   - `VALUE_DRIFT`：點數相同但價值不同，回傳前述三個金額欄位。
   - `ONLY_IN_LEGACY`：僅舊系統 CSV 有
   - `ONLY_IN_NEW`：未封存學員只有新系統有餘點，或啟用價值比對時只有剩餘價值。
   - `MATCHED`：兩系統皆有且所有已比對項目一致。
5. `drift_count` 包含 `POINT_DRIFT` 與 `VALUE_DRIFT`。身分衝突按列單獨計數並納入舊系統總筆數。各類差異及缺漏皆為零且總點數差為零時才是 `CLEAN`。
6. `report` 包含 `value_checked`（布林值）、`value_drift_count`、`identity_conflict_count`（計數），以及整數字串 `legacy_total_value_minor`、`new_total_value_minor`、`value_diff_minor`。CSV 未帶剩餘價值時 `value_checked=false`，價值計數及總額為零，逐筆省略金額欄位。既有歷史報表保留原格式。

### Response `200 OK`

```json
{
  "id": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  "created_at": "2026-12-29T10:20:00.000Z",
  "check_date": "2026-12-29",
  "source": "OMCEAN",
  "actor_id": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  "total_legacy_students": 2,
  "total_new_students": 2,
  "matched_count": 1,
  "drift_count": 1,
  "only_legacy_count": 0,
  "only_new_count": 0,
  "legacy_total_points": "2050",
  "new_total_points": "1950",
  "points_diff": "-100",
  "status": "DRIFT_DETECTED",
  "note": "2026-12-29 日結雙系統對帳",
  "latest_reconciliation": null,
  "consecutive_clean_days": 0,
  "consecutive_cutover_days": 0,
  "cutover_grade": "NOT_READY",
  "cutover_ready": false,
  "cutover_blockers": [
    "RECONCILIATION_MISSING", "LATEST_CHECK_HAS_DRIFT",
    "VALUE_NOT_CHECKED", "RESERVED_NOT_INCLUDED", "CONSECUTIVE_CUTOVER_DAYS_BELOW_3"
  ],
  "report": {
    "value_checked": false,
    "value_drift_count": 0,
    "identity_conflict_count": 0,
    "legacy_total_value_minor": "0",
    "new_total_value_minor": "0",
    "value_diff_minor": "0",
    "options": {
      "points_scale": "DECIMAL",
      "value_scale": "TWD",
      "include_reserved": false,
      "source": "OMCEAN",
      "csv_row_count": 2
    },
    "items": [
      {
        "classification": "POINT_DRIFT",
        "student_id": "11111111-1111-4111-8111-111111111111",
        "legacy_id": "OMC-002",
        "email": "bob@example.com",
        "name": "陳大明",
        "legacy_points": "1200",
        "new_points": "1100",
        "new_available_points": "1100",
        "new_reserved_points": "100",
        "diff_points": "-100",
        "legacy_rows_merged": 1
      },
      {
        "classification": "MATCHED",
        "student_id": "22222222-2222-4222-8222-222222222222",
        "legacy_id": "OMC-001",
        "email": "alice@example.com",
        "name": "王小美",
        "legacy_points": "850",
        "new_points": "850",
        "new_available_points": "850",
        "new_reserved_points": "0",
        "diff_points": "0",
        "legacy_rows_merged": 1
      }
    ]
  }
}
```

### Error Responses

本端點存檔後回傳與 `GET /admin/parallel/status` 採用相同規則計算的切轉資訊。`status` 仍表示本次報表的比對結果。重送同一 Idempotency-Key 時會取得原回應，查詢最新切轉狀態請用 GET。

- `400 INVALID`：CSV 格式錯誤、缺少 `email`/`legacy_id`、點數格式錯誤或為負值、欄位型別不符。
- `401 UNAUTHORIZED` / `403 FORBIDDEN` / `403 CSRF` / `400 IDEMPOTENCY_REQUIRED`。

---

## 3. 查詢歷史對帳摘要清單

`GET /api/v1/admin/parallel/checks`

### Response `200 OK`

回傳最近 30 筆 `ParallelCheckSummary[]`（不含 `report` 明細，依 `created_at DESC` 排序）。

---

## 4. 查詢單筆對帳完整明細

`GET /api/v1/admin/parallel/checks/:id`

### Path Parameters

- `id`：`uuid`（`parallel_sync_checks.id`）

### Response `200 OK`

回傳單筆完整對帳紀錄（含 `report.options` 與 `report.items[]`，結構同 `POST /admin/parallel/compare` 回應）。查無資料時回傳 `404 NOT_FOUND`。

---

## 5. 匯出每日互備檔案資料

`GET /api/v1/admin/parallel/export?kind=students_balances|students_cards_detail|upcoming_bookings|recent_orders`

### Query Parameters

| 參數 | 型別 | 必填 | 說明 |
|---|---|---|---|
| `kind` | `"students_balances" \| "students_cards_detail" \| "upcoming_bookings" \| "recent_orders"` | 是 | 互備匯出種類 |
| `limit` | 正整數 | 否 | 逐卡匯出的上限，預設 5000，最大 10000 |

### 各種類欄位定義

1. **`students_balances`（學員點數與預收餘額快照）**：
   - `headers`: `["學員姓名", "Email", "電話", "狀態", "舊系統編號", "可用點數", "預約保留點數", "預收剩餘價值（元）", "最早到期日"]`
2. **`upcoming_bookings`（未來已確認預約清單）**：
   - `headers`: `["預約編號", "開課日期時間（台北）", "課程名稱", "教室", "授課老師", "學員姓名", "Email", "扣除點數", "預約狀態"]`
3. **`recent_orders`（近期購卡訂單與核帳紀錄，最近 1,000 筆）**：
   - `headers`: `["訂單編號", "建立時間（台北）", "學員姓名", "Email", "方案名稱", "原價", "折價券折扣", "實付金額", "訂單狀態", "付款方式", "核帳參考號"]`
4. **`students_cards_detail`（逐卡效期與價值）**。涵蓋未作廢課卡，依學員 Email（小寫）、到期時間及課卡 ID 排序。無到期日排在同一學員最後。日期為台北 `YYYY-MM-DD`，沒有日期的欄位留空。多個舊系統編號以分號分隔。超過 `limit` 時回傳 `truncated: true`，其餘為 `false`。
   - `headers` 為 `["課卡編號", "學員姓名", "Email", "舊系統編號", "方案名稱", "課卡分類", "課卡狀態", "原始點數", "可用點數", "預約保留點數", "實付金額（元）", "剩餘可用價值（元）", "預約保留價值（元）", "購買日（台北）", "生效日（台北）", "到期日（台北）"]`。

### Response `200 OK`

```json
{
  "kind": "students_balances",
  "exported_at": "2026-12-29T10:30:00.000Z",
  "taipei_today": "2026-12-29",
  "filename": "parallel-students_balances-2026-12-29.csv",
  "headers": [
    "學員姓名",
    "Email",
    "電話",
    "狀態",
    "舊系統編號",
    "可用點數",
    "預約保留點數",
    "預收剩餘價值（元）",
    "最早到期日"
  ],
  "rows": [
    [
      "王小美",
      "alice@example.com",
      "0912345678",
      "ACTIVE",
      "OMC-001",
      "8.50",
      "0.00",
      "4250.00",
      "2027-06-30"
    ]
  ]
}
```
