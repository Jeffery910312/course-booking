# 課程預約與教室營運管理系統（Course Booking v0.2）

以 **帳務安全（P0）** 為核心設計的本地優先課程預約系統，整合：
- **點數制課程、效期課卡、結轉與學員轉讓**（整數 100 單位制支援 0.5 半點、FEFO 跨卡扣點、餘數精準分攤零誤差、三種效期起算與上課日檢核、課卡結轉 `ROLLOVER` 與學員轉讓 `TRANSFER` 全程預收款價值守恆且不重複認列收入）
- **多教室行事曆、週期性開課與自動停課**（教室分欄／週曆／日課表／月曆／列表、週期排課 5 種衝突預覽與 `SKIP`/`FAIL` 批量開課、一鍵停用並全額退點、人數不足提前小時或台北固定時段自動停課退點）
- **折價券與零手續費銀行轉帳核銷**（定額與整數基點折扣、實付折後價 TWQR 轉帳 QR Code、台灣 5 大銀行 CSV 範本：台新／國泰世華／中國信託／玉山／中華郵政、唯一指紋去重防重複開卡、紅黃綠對帳看板與現金核帳）
- **業界 ERP 五大財務報表與 P0 帳務安全中心**（試算表、損益與毛利表含現金流備查、預收款調節表與即時帳實核對、預收款到期 6 級帳齡分析、明細分類帳與累計餘額；所有報表支援 UTF-8 BOM 防公式注入 CSV 匯出與 PDF 列印；底層具備不可篡改 DB Trigger、SHA-256 流水雜湊鏈、會計關帳鎖、六大自動化健檢、`Idempotency-Key` 與 `write_leases` 寫入租約）
- **老師管理與薪資結算匯出**（固定排班、請假代課歸屬實際授課者、底薪／固定堂費／時薪／Omcean 風格出席人數階梯／基本堂費加人頭／每點固定／抽成、完課不可變快照、老師薪資嚴格跨帳號 403 隔離、薪資明細 CSV 與獨立薪資條 PDF 列印）
- **LINE 整合與教室公告系統**（LINE Login OAuth 2.1 與 LIFF 登入／帳號綁定、`notification_outbox` 冪等防重與 `X-Line-Retry-Key` 推播、課前 24h/2h 提醒與課卡到期提醒、角色受眾隔離公告與一鍵 LINE 廣播）
- **Omcean Booking CSV 轉移精靈**（欄位對應、Dry-Run 逐筆預檢與總數對帳、期初可用／待核銷分流、帳號認領 `PENDING_CLAIM`、受控批次回滾）
- **Mobile-first Vue 3 PWA + 自動深色模式**（跟隨系統／淺色／深色切換、Safari 完整相容、單一埠同源託管，免安裝 App 可加入主畫面）
- **本地常駐與加密備份運維工具包**（WinSW Windows Service 範本、Cloudflare Tunnel 啟動腳本、AES-256-GCM 加密備份與隔離還原驗證腳本）

---

## 快速啟動（Windows 免 Docker / 免管理員權限）

> **PowerShell 提醒**：若系統 ExecutionPolicy 封鎖 `npm.ps1`，請一律使用 `npm.cmd`。

```powershell
cd D:\MyProgram\course-booking
npm.cmd run dev
```

啟動後系統會自動完成：
1. 以本機一般使用者權限啟動內嵌 **PostgreSQL 18**（綁定 `127.0.0.1:55432`，資料存放於 `.local-pg-data`）
2. 套用全部 10 份 SQL Migration（`001.sql`–`010.sql`，含不可篡改 Trigger、約束與雜湊鏈函式）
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
| 管理員（營運／財務／系統） | `admin@demo.test` | 完整桌面後台（週期排課、對帳中心、ERP 報表、六大健檢、計薪、公告與 LINE、Omcean 轉移） |
| 老師 A | `teacher@demo.test` | 老師手機端（課表、公告、點名完課、統計、本人薪資與 PDF 薪資條） |
| 老師 B | `teacher2@demo.test` | 驗證老師薪資嚴格跨帳號 403 隔離 |
| 學生 | `student@demo.test` | 學生手機端（找課預約、公告、課卡流水、TWQR 折價購卡、LINE 綁定） |

---

## 設定零手續費收款銀行與 LINE 整合

複製 `.env.example` 為 `.env`，取消註解並填入實際設定：

```env
# 零手續費收款銀行（TWQR）
BANK_CODE=012
BANK_ACCOUNT=0000123456789012

# LINE Login / LIFF / Messaging API（選填，詳見 docs/line-setup.md）
APP_PUBLIC_URL=https://book.example.com
LINE_LOGIN_CHANNEL_ID=
LINE_LOGIN_CHANNEL_SECRET=
LINE_LIFF_ID=
LINE_MESSAGING_CHANNEL_TOKEN=
```

設定完成並重啟服務後，學生下單即自動產生標準 TWQR 轉帳 QR Code；管理員可於後台「訂單與網銀對帳」套用台灣 5 大銀行範本匯入 CSV 執行紅黃綠自動比對核銷。

---

## 常用指令

| 指令 | 說明 |
|---|---|
| `npm.cmd run dev` | 啟動內嵌 PostgreSQL + Migration + 初次 Seed + API（含已建置前端） |
| `npm.cmd run start` | 啟動 API（不執行 Seed） |
| `npm.cmd run test` | 啟動獨立臨時 PostgreSQL 執行全套整合測試（P0 帳務安全、週期排課、ERP 報表、LINE 與公告） |
| `npm.cmd run typecheck` | 檢查後端、共享套件與測試的嚴格 TypeScript 型別 |
| `npm.cmd run web:dev` | 啟動前端 Vite 開發伺服器（自動 Proxy `/api`、`/health` 至 `127.0.0.1:3000`） |
| `npm.cmd run web:typecheck` | 前端 `vue-tsc --noEmit` 嚴格型別檢查 |
| `npm.cmd run web:build` | 建置正式前端至 `apps/web/dist`（不含 `demoMock`） |
| `npm.cmd run web:build:pages` | 建置 GitHub Pages 靜態預覽版至 `apps/web/dist-pages` |
| `npm.cmd run migrate` | 僅套用 SQL Migration |

---

## 本地常駐、加密備份、雲端備援與文件索引

- **API 合約文件**：[docs/api-contract.md](docs/api-contract.md)
- **ERP 五大報表規格**：[docs/erp-reports-contract.md](docs/erp-reports-contract.md)
- **本地常駐、Cloudflare Tunnel、加密備份與雙站切換手冊**：[docs/operations.md](docs/operations.md)
- **LINE Login / LIFF / Messaging API 串接手冊**：[docs/line-setup.md](docs/line-setup.md)
- **WinSW 服務範本與 Tunnel 腳本**：`operations/winsw/`、`operations/start-local-tunnel.ps1`
- **加密備份與隔離還原驗證腳本**：`scripts/backup-pg.mjs`、`scripts/restore-verify.mjs`
