# 課程預約與教室營運管理系統（Course Booking v0.1）

以 **帳務安全（P0）** 為核心設計的本地優先課程預約系統，整合：
- **點數制課程與效期課卡**（整數 100 單位制支援 0.5 半點、FEFO 跨卡扣點、餘數精準分攤零誤差、三種效期起算與上課日強制檢核）
- **零手續費銀行轉帳核銷**（TWQR 轉帳 QR Code ＋ 網銀明細 CSV 匯入唯一去重防重複開卡、紅黃綠對帳看板、現金收據核帳）
- **老師管理與薪資結算**（固定排班、請假代課歸屬實際授課者、底薪／固定堂費／時薪／Omcean 風格出席人數階梯／基本堂費加人頭／每點固定／抽成、完課不可變快照與老師薪資嚴格隱私隔離）
- **P0 帳務安全中心**（不可篡改 Append-only DB Trigger、SHA-256 流水雜湊鏈、四帳分離預收款與完課認列、會計月結關帳鎖、六大自動化帳務健檢、`Idempotency-Key` 全域防重與 `write_leases` 寫入租約）
- **Omcean Booking CSV 轉移精靈原型**（欄位對應、Dry-Run 逐筆預檢與總數對帳、期初可用／待核銷分流、帳號認領 `PENDING_CLAIM`、受控批次回滾）
- **Mobile-first Vue 3 PWA + 管理後台**（單一埠同源託管，免安裝 App，可加入手機主畫面）

---

## 快速啟動（Windows 免 Docker / 免管理員權限）

> **PowerShell 提醒**：若系統 ExecutionPolicy 封鎖 `npm.ps1`，請一律使用 `npm.cmd`。

```powershell
cd D:\MyProgram\course-booking
npm.cmd run dev
```

啟動後系統會自動完成：
1. 以本機一般使用者權限啟動內嵌 **PostgreSQL 18**（綁定 `127.0.0.1:55432`，資料存放於 `.local-pg-data`）
2. 套用全部 6 份 SQL Migration（含不可篡改 Trigger、約束與雜湊鏈函式）
3. 僅於尚無啟用使用者時自動建立開發示範資料（Demo Seed）
4. 啟動 Fastify 5 後端 API 並於同一埠自動託管前端 PWA（`apps/web/dist`）

開啟瀏覽器前往：
- 本機電腦：`http://localhost:3000`
- 同 Wi-Fi 手機測試：`http://<本機區網IP>:3000`（需 Windows 防火牆允許 TCP 3000 連入）
- 健康檢查：`http://localhost:3000/health/ready`、`/health/writer`

---

## 開發示範帳號（僅供本機試用，公開上線前務必移除）

預設共用密碼：`Local-demo-2026!`（初次 seed 前可透過 `.env` 的 `DEMO_PASSWORD` 覆寫）

| 角色 | Email | 介面體驗 |
|---|---|---|
| 管理員（營運／財務／系統） | `admin@demo.test` | 完整桌面後台（對帳中心、六大健檢、計薪、Omcean 轉移） |
| 老師 A | `teacher@demo.test` | 老師手機端 5 分頁（課表、點名完課、統計、本人薪資） |
| 老師 B | `teacher2@demo.test` | 驗證老師薪資嚴格跨帳號 403 隔離 |
| 學生 | `student@demo.test` | 學生手機端 5 分頁（找課預約、課卡流水、TWQR 購卡） |

---

## 設定零手續費收款銀行（TWQR ＋ 網銀 CSV 核銷）

複製 `.env.example` 為 `.env`，取消註解並填入真實收款銀行代碼（3 碼）與帳號（最多 16 碼）：

```env
BANK_CODE=012
BANK_ACCOUNT=0000123456789012
```

設定完成並重啟服務後，學生下單即自動產生標準 TWQR 轉帳 QR Code；管理員可於後台「訂單與網銀對帳」匯入銀行 CSV 明細執行紅黃綠自動比對核銷。

---

## 常用指令

| 指令 | 說明 |
|---|---|
| `npm.cmd run dev` | 啟動內嵌 PostgreSQL + Migration + 初次 Seed + API（含已建置前端） |
| `npm.cmd run start` | 啟動 API（不執行 Seed） |
| `npm.cmd run test` | 啟動獨立臨時 PostgreSQL 執行全部 10 項 P0 帳務安全與併發整合測試 |
| `npm.cmd run typecheck` | 檢查後端、共享套件與測試的嚴格 TypeScript 型別 |
| `npm.cmd run web:dev` | 啟動前端 Vite 開發伺服器（自動 Proxy `/api`、`/health` 至 `127.0.0.1:3000`） |
| `npm.cmd run web:typecheck` | 前端 `vue-tsc --noEmit` 嚴格型別檢查 |
| `npm.cmd run web:build` | 建置正式前端至 `apps/web/dist`（建置後重啟後端即同埠提供最新版） |
| `npm.cmd run migrate` | 僅套用 SQL Migration |

---

## 連接外部／雲端 PostgreSQL 與對外上線（中華固網浮動 IP）

1. **切換雲端或獨立 PostgreSQL**：在 `.env` 設定 `DATABASE_URL`（需支援 `btree_gist`、`sha256`、`xid8` 並啟用 TLS 驗證）後執行 `npm.cmd run migrate`。
2. **中華電信浮動 IP 外網手機預約**：安裝並執行 `cloudflared`（Cloudflare Tunnel）將自有網域 HTTPS 流量導向本機 `http://127.0.0.1:3000`，免固定 IP、免開路由器 Port、免 DDNS。
3. **正式收費上線前必做**：
   - 刪除所有 `@demo.test` 示範帳號，改設強密碼管理員並啟用 `NODE_ENV=production`、`SECURE_COOKIE=true`。
   - 為正式 API 建立最小權限 PostgreSQL 帳號（禁止使用資料庫 Owner 執行 App）。
   - 使用真實銀行 App 實測 TWQR 轉帳與網銀 CSV 匯入格式；以脫敏 Omcean 匯出檔完成 Dry-Run 零差異對帳。
   - 搭配 UPS 不斷電系統、WinSW 開機自啟、異地加密備份與雲端備援節點演練。

更多完整 API 規格詳見 [docs/api-contract.md](docs/api-contract.md)。
