# v0.3 新舊系統並行互作備份與每日雙向對帳 API 合約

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

- `consecutive_clean_days`：針對 `parallel_sync_checks` 按「不重複台北日期（`check_date`）」取該日最新一筆對帳結果，從最近一筆對帳日依台北日曆日連續遞減計數，統計連續幾日皆滿足 `status = 'CLEAN'` 且 `points_diff = '0'`（遇日期中斷或異常即停止）。
- `cutover_ready`：`consecutive_clean_days >= 3 && latest_reconciliation?.result === "PASS"`。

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
  "cutover_ready": true,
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
| `include_reserved` | `boolean` | `false` | `false` 僅比對可用餘點（`balance_points`）；`true` 比對 `balance_points + reserved_points`（若 CSV 有 `reserved_points` 亦一併加總） |
| `source` | `string` | `"OMCEAN"` | 舊系統來源識別碼，對應 `external_mappings.source` |
| `note` | `string` (max 500) | `""` | 對帳備註 |

### 配對與分類規則

1. 每列 CSV 至少須提供 `email` 或 `legacy_id` 之一，且 `remaining_points` 不可為負。
2. 優先依 `external_mappings(source, 'students', legacy_id)` 配對新系統學員，其次依小寫 `email` 配對。
3. 若同一學員在 CSV 有多張課卡（同 `legacy_id` 或 `email`），系統自動以 `BigInt` 加總為該學員之 `legacy_points`。
4. 分類優先序（`report.items` 按此順序與差異絕對值降冪排列）：
   - `POINT_DRIFT`：兩系統皆有但 `new_points !== legacy_points`
   - `ONLY_IN_LEGACY`：僅舊系統 CSV 有
   - `ONLY_IN_NEW`：僅新系統有（針對 `new_points > 0` 的未封存學員）
   - `MATCHED`：兩系統皆有且點數完全一致
5. `status`：`drift_count === 0 && only_legacy_count === 0 && only_new_count === 0 && points_diff === "0"` 時為 `"CLEAN"`，否則為 `"DRIFT_DETECTED"`。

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
  "report": {
    "options": {
      "points_scale": "DECIMAL",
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

`GET /api/v1/admin/parallel/export?kind=students_balances|upcoming_bookings|recent_orders`

### Query Parameters

| 參數 | 型別 | 必填 | 說明 |
|---|---|---|---|
| `kind` | `"students_balances" \| "upcoming_bookings" \| "recent_orders"` | 是 | 互備匯出種類 |

### 各種類欄位定義

1. **`students_balances`（學員點數與預收餘額快照）**：
   - `headers`: `["學員姓名", "Email", "電話", "狀態", "舊系統編號", "可用點數", "預約保留點數", "預收剩餘價值（元）", "最早到期日"]`
2. **`upcoming_bookings`（未來已確認預約清單）**：
   - `headers`: `["預約編號", "開課日期時間（台北）", "課程名稱", "教室", "授課老師", "學員姓名", "Email", "扣除點數", "預約狀態"]`
3. **`recent_orders`（近期購卡訂單與核帳紀錄，最近 1,000 筆）**：
   - `headers`: `["訂單編號", "建立時間（台北）", "學員姓名", "Email", "方案名稱", "原價", "折價券折扣", "實付金額", "訂單狀態", "付款方式", "核帳參考號"]`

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
