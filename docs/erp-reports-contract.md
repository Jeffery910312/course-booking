# v0.5.0 ERP 財務報表 API 合約（ERP Financial Reports Contract）

本文件定義 `apps/api/src/erpReports.ts` 的五支唯讀財務報表端點，供管理後台、日結與月結核對使用。

## 共通規範

- **Base Path**：`/api/v1`
- **權限**：`ADMIN` 或 `FINANCE_ADMIN`。使用 Cookie `sid` 認證，唯讀 GET 無需 CSRF、重驗密碼或 Idempotency-Key。
- **金額與點數格式**：
  - 所有金額欄位（`*_minor`）與點數欄位（`*_points`）皆為 **整數字串（`IntegerString`，十進位整數，單位：新台幣分／百分之一點）**，全流程使用 PostgreSQL `bigint`/`numeric` 與 TypeScript `BigInt`，絕不經過 JS `Number` 浮點運算。
  - 例如：`"100000"` 代表 NT$ 1,000.00；`"100"` 點代表 `1.00` 點。
  - 基點欄位（`gross_margin_bps`、`share_bps`）為 JSON 整數 `number`（`10000` = `100.00%`，以 `BigInt` 整數除法計算後輸出）。
- **日期區間參數（Query Params）**：
  - `from?: YYYY-MM-DD`（台北日曆日期；省略或空字串時預設為 **台北本月 1 日**）
  - `to?: YYYY-MM-DD`（台北日曆日期；省略或空字串時預設為 **台北今日**）
  - 驗證規則：必滿足 `from <= to`，否則回傳 HTTP `400` `{ "error": "INVALID", "message": "..." }`。
  - 傳入未定義的未知 Query 參數將因 `z.strictObject` 回傳 HTTP `400`。

### 會計科目對照表（Chart of Accounts）

| 科目代碼 (`account`) | 繁中名稱 (`name`) | 類別 (`category`) | 正常餘額方向 (`normal_side`) |
|---|---|---|---|
| `CASH` | 現金 | `ASSET` | `DEBIT` |
| `BANK` | 銀行存款 | `ASSET` | `DEBIT` |
| `AVAILABLE` | 預收課程款（可用） | `LIABILITY` | `CREDIT` |
| `RESERVED` | 預收課程款（預約保留） | `LIABILITY` | `CREDIT` |
| `EXPIRY_HOLD` | 逾期預收暫估負債 | `LIABILITY` | `CREDIT` |
| `REFUND_PAYABLE` | 應付退款 | `LIABILITY` | `CREDIT` |
| `PAYABLE` | 應付薪資 | `LIABILITY` | `CREDIT` |
| `OPENING` | 期初開帳結轉 | `EQUITY` | `CREDIT` |
| `REVENUE` | 課程認列收入 | `REVENUE` | `CREDIT` |
| `ADJUSTMENT` | 點數調整損益 | `REVENUE` | `CREDIT` |
| `PAYROLL` | 師資薪資費用 | `EXPENSE` | `DEBIT` |

---

## 1. 試算表（Trial Balance）

`GET /api/v1/admin/erp/trial-balance`

### Query Parameters

| 參數 | 型別 | 必填 | 說明 |
|---|---|---|---|
| `from` | `YYYY-MM-DD` | 否 | 起始過帳日（含），預設台北本月 1 日 |
| `to` | `YYYY-MM-DD` | 否 | 截止過帳日（含），預設台北今日 |

### 計算邏輯

- 資料來源：`journal_entries` (`posting_date <= to`) JOIN `journal_lines`，依 `account` 分組並按標準會計科目順序排序。
- 期初餘額（`posting_date < from`）：借貸相抵後淨額歸入 `opening_debit_minor` 或 `opening_credit_minor`。
- 本期發生額（`from <= posting_date <= to`）：期間借方加總 `period_debit_minor` 與貸方加總 `period_credit_minor`。
- 期末餘額（`posting_date <= to`）：累計借貸相抵後淨額歸入 `closing_debit_minor` 或 `closing_credit_minor`。
- `balanced`：期初借=期初貸、本期借=本期貸、期末借=期末貸 **三組皆完全相等** 時為 `true`。

#### 專屬卡轉通用卡後的退款核驗

同學員將期班或特別課的專屬卡轉為通用卡時，受入卡保留 `root_payment_id`、`root_order_id`。轉換的雙邊課卡流水等額移轉可用點數及價值，總帳 AVAILABLE／RESERVED 餘額及試算表各科目的借貸額維持原值。跨學員受讓卡沒有原付款或訂單溯源。

通用卡退款核准時，`REFUND_APPROVE` 借記 AVAILABLE、貸記 REFUND_PAYABLE。付款時，`REFUND_PAID` 借記 REFUND_PAYABLE、貸記 BANK 或 CASH。兩張傳票各自借貸等額，試算表依各筆過帳日納入。試算表的 `balanced` 檢查借貸金額，原付款與課卡的歸屬由六大帳務健檢的 `ORDER_BANK` 核對。

`ORDER_BANK` 核對原訂單、原付款、退款請求、課卡及學員一致。轉換卡的 `root_payment_id`／`root_order_id` 必須對上原收款，且須與來源卡一致。健檢同時核對 `REFUND_DEBIT` 的卡片、點數及金額、已付款退款的付款記錄與分錄，以及同一原付款下未取消的退款請求累計與實際退款累計各自均在原收款金額內。

### Response `200 OK`

```json
{
  "from": "2026-12-01",
  "to": "2026-12-29",
  "accounts": [
    {
      "account": "CASH",
      "name": "現金",
      "category": "ASSET",
      "normal_side": "DEBIT",
      "opening_debit_minor": "0",
      "opening_credit_minor": "0",
      "period_debit_minor": "300000",
      "period_credit_minor": "0",
      "closing_debit_minor": "300000",
      "closing_credit_minor": "0"
    },
    {
      "account": "AVAILABLE",
      "name": "預收課程款（可用）",
      "category": "LIABILITY",
      "normal_side": "CREDIT",
      "opening_debit_minor": "0",
      "opening_credit_minor": "0",
      "period_debit_minor": "50000",
      "period_credit_minor": "300000",
      "closing_debit_minor": "0",
      "closing_credit_minor": "250000"
    }
  ],
  "totals": {
    "opening_debit_minor": "0",
    "opening_credit_minor": "0",
    "period_debit_minor": "350000",
    "period_credit_minor": "350000",
    "closing_debit_minor": "300000",
    "closing_credit_minor": "300000"
  },
  "balanced": true
}
```

---

## 2. 損益與毛利表（Income Statement / P&L）

`GET /api/v1/admin/erp/income-statement`

### Query Parameters

| 參數 | 型別 | 必填 | 說明 |
|---|---|---|---|
| `from` | `YYYY-MM-DD` | 否 | 期間起日（含），預設台北本月 1 日 |
| `to` | `YYYY-MM-DD` | 否 | 期間迄日（含），預設台北今日 |
| `basis` | `POSTING` 或 `SERVICE` | 否 | 指定過帳日或實際服務日。省略時保留既有底薪與調整項的服務期間口徑 |

### 計算邏輯

- `recognized_revenue_minor` 在 `POSTING` 時按傳票過帳日計算 `REVENUE` 科目淨貸方（`credit_minor - debit_minor`），在 `SERVICE` 時按場次台北開始日期加總已出席、缺席及遲取消預約的認列價值。
  - 細分：`attended_revenue_minor`（`kind = 'ATTENDED'`）、`no_show_revenue_minor`（`kind = 'NO_SHOW'`）、`late_cancel_revenue_minor`（`kind = 'LATE_CANCEL'`）、`other_revenue_minor`（其餘類型，維持加總恆等）。
- `teacher_session_cost_minor` 在 `POSTING` 時使用查詢期間內 `SALARY` 傳票對應的已核定／已發放薪資單之場次項目；在 `SERVICE` 時使用查詢期間內已完課場次的計薪快照。
- `teacher_base_and_adj_minor` 依 `base_and_adjustment_basis` 計算。明確指定 `basis=POSTING` 時以 `SALARY` 傳票過帳日取已核定／已發放薪資單的 `BASE`、`BASE_SALARY`、`ADJUSTMENT`。指定 `SERVICE` 或省略 `basis` 時，底薪按已核定薪資版本的有效服務區間與查詢區間交集分攤，加減項以薪資期最後一日歸屬。
- 底薪以完整薪資期的日數為分母。計算 `[薪資期起日, 薪資期迄日)`、`[生效日, 迄日)` 與 `[from, to + 1 日)` 的交集，再以兩邊界的累計整數分攤相減。薪資明細的 `service_from`、`service_until` 與 `rate_minor` 提供核對依據；舊明細缺服務區間時使用薪資期。以 31 天月份為例，月薪 NT$31,000 自 22 日生效，在該月列支 NT$10,000。
- 回應的 `base_salary_prorated` 表示有底薪項目採部分期間分攤，`posted_base_and_adj_minor` 另提供實際過帳口徑。省略 `basis` 時，`basis="POSTING"`、`base_and_adjustment_basis="SERVICE"`，財務報表請明確選擇所需口徑。未來授課費率按場次台北服務日選版，報表使用完課快照或已核定薪資項目，沿用當時已鎖定的金額。
- `total_payroll_cost_minor` = `teacher_session_cost_minor + teacher_base_and_adj_minor`。
- `gross_profit_minor` = `recognized_revenue_minor - total_payroll_cost_minor`。
- `gross_margin_bps`：若 `recognized_revenue_minor === 0n` 則為 `0`，否則為 `(gross_profit_minor * 10000n) / recognized_revenue_minor`。
- `cash_flow_memo`：
  - 期間內已開卡訂單（`orders.status = 'FULFILLED'`，依對應 `SALE` 傳票 `posting_date`，無傳票時回退 `payments.created_at` 台北日期）之原價（`gross_sales_subtotal_minor`）、折價券折讓（`coupon_discount_minor`）、實收總額（`net_cash_in_minor`）、現金（`cash_in_minor`）、銀行轉帳（`bank_in_minor`）。
  - `payroll_paid_out_minor`：期間內實際發薪流出（`payroll_payments`，依對應 `SALARY_PAID` 傳票 `posting_date`，無傳票時回退 `paid_at` 台北日期）。
  - `unallocated_bank_in_minor` 為 `UNALLOCATED_BANK_IN` 傳票借記銀行的金額，獨立於售卡實收 `bank_in_minor`。無論選擇取消訂單並退款、只退超額或無關來款，都先認列銀行入款與應付退款。建立退款請求當日不列退款流出。
  - `card_refunds_paid_minor` 為已付款的課卡退款，`unallocated_refunds_paid_minor` 為已付款的未歸屬退款，兩者合計為 `refunds_paid_out_minor`。`bank_refunds_paid_minor` 僅含出自銀行科目的退款。
  - `net_bank_movement_minor = bank_in_minor + unallocated_bank_in_minor - bank_refunds_paid_minor - payroll_paid_out_minor`。本欄涵蓋本報表納入的交易，核對銀行帳單時仍須考量其他入出款。現金流備查使用過帳日期口徑，改選服務日不改備查期間。

### Response `200 OK`

```json
{
  "from": "2026-12-01",
  "to": "2026-12-29",
  "basis": "SERVICE",
  "base_and_adjustment_basis": "SERVICE",
  "posted_base_and_adj_minor": "0",
  "base_salary_prorated": true,
  "recognized_revenue_minor": "250000",
  "attended_revenue_minor": "200000",
  "no_show_revenue_minor": "30000",
  "late_cancel_revenue_minor": "20000",
  "other_revenue_minor": "0",
  "teacher_session_cost_minor": "80000",
  "teacher_base_and_adj_minor": "20000",
  "total_payroll_cost_minor": "100000",
  "gross_profit_minor": "150000",
  "gross_margin_bps": 6000,
  "cash_flow_memo": {
    "gross_sales_subtotal_minor": "350000",
    "coupon_discount_minor": "50000",
    "net_cash_in_minor": "300000",
    "cash_in_minor": "100000",
    "bank_in_minor": "200000",
    "payroll_paid_out_minor": "100000",
    "unallocated_bank_in_minor": "15000",
    "card_refunds_paid_minor": "8000",
    "unallocated_refunds_paid_minor": "5000",
    "bank_refunds_paid_minor": "9000",
    "refunds_paid_out_minor": "13000",
    "net_bank_movement_minor": "106000"
  }
}
```

---

## 3. 預收款／遞延收入調節表（Deferred Revenue Rollforward）

`GET /api/v1/admin/erp/deferred-rollforward`

### Query Parameters

| 參數 | 型別 | 必填 | 說明 |
|---|---|---|---|
| `from` | `YYYY-MM-DD` | 否 | 期間起日（含），預設台北本月 1 日 |
| `to` | `YYYY-MM-DD` | 否 | 期間迄日（含），預設台北今日 |

### 會計恆等式

針對 `AVAILABLE + RESERVED` 預收負債（貸方餘額為正，`credit_minor - debit_minor`）：

```text
closing_total_minor
  = opening_total_minor
  + additions_sales_minor
  + additions_opening_migration_minor
  - deductions_revenue_minor
  - deductions_expiry_hold_minor
  - deductions_refund_minor
  + other_adjustments_minor
```

- `additions_sales_minor`：`kind = 'SALE'` 淨貸方。
- `additions_opening_migration_minor`：`kind in ('IMPORT', 'IMPORT_RESERVED', 'ROLLBACK', 'OPENING', 'MIGRATION')` 淨貸方。
- `deductions_revenue_minor`：`kind in ('ATTENDED', 'NO_SHOW', 'LATE_CANCEL')` 淨借方（正數表示認列轉收入減少預收負債）。
- `deductions_expiry_hold_minor`：`kind in ('EXPIRY', 'RESTORE')` 淨借方（逾期移出減去展延復原回補之淨額）。
- `deductions_refund_minor`：`REFUND_APPROVE` 在可用及保留預收科目的淨借方。未歸屬銀行入款與實際退款付款由應付退款及現金／銀行科目處理。
- `other_adjustments_minor`：其餘所有傳票（如 `ADJUST`、`ADJUST_REVERSAL`；註：`BOOK`、`CANCELLED` 於 `AVAILABLE + RESERVED` 合計淨影響恆為 `0`）。
- `internal_transfers_volume_minor`：期間內 `card_transfers`（`ROLLOVER` / `TRANSFER`）移轉金額加總備查，對預收款總負債淨影響恆為 `"0"`。
- **即時帳實相符驗證**：當 `to >= taipei_today`（`as_of_today: true`）時，計算目前 `student_cards` 未作廢卡片（`status <> 'VOIDED'`）之 `available_value_minor + reserved_value_minor` 總和填入 `live_cards_total_minor`，並計算 `variance_minor = closing_total_minor - live_cards_total_minor`（帳實相符時為 `"0"`）；若查詢歷史區間（`to < taipei_today`）則兩欄皆為 `null`。

### Response `200 OK`

```json
{
  "from": "2026-12-01",
  "to": "2026-12-29",
  "taipei_today": "2026-12-29",
  "as_of_today": true,
  "opening_available_minor": "100000",
  "opening_reserved_minor": "20000",
  "opening_total_minor": "120000",
  "additions_sales_minor": "300000",
  "additions_opening_migration_minor": "0",
  "deductions_revenue_minor": "150000",
  "deductions_expiry_hold_minor": "10000",
  "deductions_refund_minor": "0",
  "other_adjustments_minor": "0",
  "internal_transfers_volume_minor": "40000",
  "closing_available_minor": "210000",
  "closing_reserved_minor": "50000",
  "closing_total_minor": "260000",
  "live_cards_total_minor": "260000",
  "variance_minor": "0"
}
```

---

## 4. 預收款到期帳齡分析表（Deferred Revenue Aging）

`GET /api/v1/admin/erp/aging`

### Query Parameters

無必填參數（快照一律以 **台北今日** 為基準；若附帶 `from` / `to` 仍會驗證日期格式與 `from <= to`）。

### 分組規則

針對目前 `student_cards` 中 `status <> 'VOIDED'` 且 `balance_points > 0 OR reserved_points > 0 OR available_value_minor > 0 OR reserved_value_minor > 0` 的卡片，以台北今日 `as_of_date` 依序歸入 6 組（固定回傳全部 6 組）：

| `bucket` | `label` | 判定條件 |
|---|---|---|
| `EXPIRED` | 已逾期 | `status = 'EXPIRED'`，或 `PENDING_ACTIVATION` 且 `activate_by` 台北日期 `< as_of_date`，或其他非凍結卡已超過到期日 |
| `DUE_30` | 30 天內到期 | 剩餘天數 `0..30` 天 |
| `DUE_31_90` | 31–90 天到期 | 剩餘天數 `31..90` 天 |
| `DUE_91_180` | 91–180 天到期 | 剩餘天數 `91..180` 天 |
| `DUE_OVER_180` | 180 天以上到期 | 剩餘天數 `> 180` 天（或無效期上限） |
| `UNACTIVATED` | 尚未開卡 | `status = 'PENDING_ACTIVATION'` 且尚未超過開卡期限 |

FROZEN 課卡以有效凍結紀錄的 `old_expiry + (planned_resume_at - frozen_at)` 估算解凍展延後的到期時間，取該時間的台北日曆日期，再減 `as_of_date`。剩餘天數最低為 0，即使自動解凍作業延遲，仍在對應的到期組內，最短為 `DUE_30`。解凍後改依實際寫入的 `expires_at` 分組。

| 回應欄位 | 定義 |
|---|---|
| `frozen_summary.label` | 固定為「凍結展延中」 |
| `frozen_summary.card_count` | 六組中符合帳齡篩選條件的 FROZEN 課卡數，JSON 整數 |
| `frozen_summary.total_value_minor` | 上述凍結卡的可用價值與保留價值合計，十進位分字串 |
| `live_cards_total_minor` | 所有未作廢課卡可用及保留價值合計，十進位分字串 |
| `variance_minor` | 六組總值 `totals.total_value_minor` 減 `live_cards_total_minor`，十進位分字串 |

`frozen_summary` 是六組內已計入的凍結子集，展示時直接使用 `totals` 作為總額，避免重複加計。

### Response `200 OK`

```json
{
  "as_of_date": "2026-12-29",
  "buckets": [
    {
      "bucket": "EXPIRED",
      "label": "已逾期",
      "card_count": 0,
      "available_points": "0",
      "reserved_points": "0",
      "available_value_minor": "0",
      "reserved_value_minor": "0",
      "total_value_minor": "0",
      "share_bps": 0
    },
    {
      "bucket": "DUE_30",
      "label": "30 天內到期",
      "card_count": 2,
      "available_points": "500",
      "reserved_points": "100",
      "available_value_minor": "50000",
      "reserved_value_minor": "10000",
      "total_value_minor": "60000",
      "share_bps": 2307
    },
    {
      "bucket": "DUE_31_90",
      "label": "31–90 天到期",
      "card_count": 3,
      "available_points": "1000",
      "reserved_points": "200",
      "available_value_minor": "100000",
      "reserved_value_minor": "20000",
      "total_value_minor": "120000",
      "share_bps": 4615
    },
    {
      "bucket": "DUE_91_180",
      "label": "91–180 天到期",
      "card_count": 1,
      "available_points": "400",
      "reserved_points": "0",
      "available_value_minor": "40000",
      "reserved_value_minor": "0",
      "total_value_minor": "40000",
      "share_bps": 1538
    },
    {
      "bucket": "DUE_OVER_180",
      "label": "180 天以上到期",
      "card_count": 0,
      "available_points": "0",
      "reserved_points": "0",
      "available_value_minor": "0",
      "reserved_value_minor": "0",
      "total_value_minor": "0",
      "share_bps": 0
    },
    {
      "bucket": "UNACTIVATED",
      "label": "尚未開卡",
      "card_count": 1,
      "available_points": "400",
      "reserved_points": "0",
      "available_value_minor": "40000",
      "reserved_value_minor": "0",
      "total_value_minor": "40000",
      "share_bps": 1538
    }
  ],
  "live_cards_total_minor": "260000",
  "variance_minor": "0",
  "frozen_summary": {
    "label": "凍結展延中",
    "card_count": 1,
    "total_value_minor": "30000"
  },
  "totals": {
    "card_count": 7,
    "available_points": "2300",
    "reserved_points": "300",
    "available_value_minor": "230000",
    "reserved_value_minor": "30000",
    "total_value_minor": "260000",
    "share_bps": 10000
  }
}
```

---

## 5. 明細分類帳與傳票查詢（General Ledger）

`GET /api/v1/admin/erp/ledger`

### Query Parameters

| 參數 | 型別 | 必填 | 說明 |
|---|---|---|---|
| `from` | `YYYY-MM-DD` | 否 | 起始過帳日（含），預設台北本月 1 日 |
| `to` | `YYYY-MM-DD` | 否 | 截止過帳日（含），預設台北今日 |
| `account` | `string` | 否 | 篩選特定會計科目代碼（不分大小寫，自動轉大寫，如 `AVAILABLE`） |
| `kind` | `string` | 否 | 篩選特定傳票類型（如 `SALE`, `BOOK`, `CANCELLED`, `ATTENDED`, `NO_SHOW`, `LATE_CANCEL`, `EXPIRY`, `RESTORE`, `ADJUST`, `ADJUST_REVERSAL`, `IMPORT`, `IMPORT_RESERVED`, `ROLLBACK`, `SALARY`, `SALARY_PAID`） |
| `limit` | `integer` (`1..1000`) | 否 | 最多回傳筆數，預設 `200`，上限 `1000` |

### 餘額計算規則

- **有指定 `account`**：
  - 依該科目正常餘額方向（`DEBIT` 科目以 `debit_minor - credit_minor` 為正；`CREDIT` 科目以 `credit_minor - debit_minor` 為正）計算：
    - `opening_balance_minor`：`posting_date < from` 之該科目期初餘額。
    - 每筆分錄的 `running_balance_minor`：依時間順序（`posting_date ASC, created_at ASC, entry_id ASC, debit_minor DESC, line_id ASC`）累計至該筆分錄後之該科目真實餘額。
- **未指定 `account`**：
  - `account`、`account_name`、`normal_side`、`opening_balance_minor` 與各筆 `running_balance_minor` 皆為 `null`，回傳區間內所有符合條件之傳票分錄（依時間升冪、同傳票借方在先）。
- `truncated`：當符合條件筆數超過 `limit` 時為 `true`，否則為 `false`。

### Response `200 OK`（指定 `account=AVAILABLE` 範例）

```json
{
  "from": "2026-12-01",
  "to": "2026-12-29",
  "account": "AVAILABLE",
  "account_name": "預收課程款（可用）",
  "normal_side": "CREDIT",
  "kind": null,
  "limit": 200,
  "truncated": false,
  "opening_balance_minor": "100000",
  "entries": [
    {
      "entry_id": "11111111-1111-4111-8111-111111111111",
      "posting_date": "2026-12-02",
      "created_at": "2026-12-02T03:15:00.000Z",
      "kind": "SALE",
      "source_id": "22222222-2222-4222-8222-222222222222",
      "account": "AVAILABLE",
      "account_name": "預收課程款（可用）",
      "debit_minor": "0",
      "credit_minor": "300000",
      "running_balance_minor": "400000"
    },
    {
      "entry_id": "33333333-3333-4333-8333-333333333333",
      "posting_date": "2026-12-05",
      "created_at": "2026-12-05T08:00:00.000Z",
      "kind": "BOOK",
      "source_id": "44444444-4444-4444-8444-444444444444",
      "account": "AVAILABLE",
      "account_name": "預收課程款（可用）",
      "debit_minor": "50000",
      "credit_minor": "0",
      "running_balance_minor": "350000"
    }
  ]
}
```
