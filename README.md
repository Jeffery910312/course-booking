# 課程預約與教室營運管理系統（Course Booking v0.5.0）

以 **帳務安全（P0）** 為核心設計的本地優先課程預約系統，整合：
- **點數制課程、效期課卡、結轉與學員轉讓**（整數 100 單位制支援 0.5 半點、FEFO 跨卡扣點、餘數精準分攤零誤差、三種效期起算與上課日檢核、課卡結轉 `ROLLOVER` 與學員轉讓 `TRANSFER` 全程預收款價值守恆且不重複認列收入）
- **多教室行事曆、週期性開課、期班系統與特別課系統**
  - **常態／週期排課**：教室分欄／週曆／日課表／月曆／列表、5 種衝突預覽、`SKIP`/`FAIL` 批量開課、人數不足提前小時或台北固定時段自動停課全額退點。
  - **期班系統（Cohorts）**：整期多堂開班（預設禁止散客搶位）、支援點數整期扣點（精準整數分攤各堂）或整期直購（含早鳥價、折價券、TWQR 與網銀 CSV 核銷），核帳即原子綁定全期堂次並逐堂完課認列 1/N 收入，支援單人中途退班與整期流班退點。
  - **特別課系統（Special Classes）**：工作坊／客座大師課，支援三種計費模式（僅扣點 `POINTS_ONLY`／僅直購 `CASH_ONLY`／雙軌 `HYBRID`）、早鳥截止時間與早鳥價、客座師資資訊與行事曆專屬色標。
- **老師管理、人數／點數複合計薪與保底開課薪資**（9 種計薪模式：底薪／固定堂費／時薪／出席人數階梯／基本堂費加人頭／每點固定／實收分潤／**保底＋超額每點加給 `BASE_PLUS_POINT`**／**總點數階梯 `POINT_TIER`**；全單堂規則皆可設定**開課保底薪資 `min_guarantee_minor`** 與 `IF_ATTENDED` / `ALWAYS_IF_COMPLETED` 0 人完課保底模式，附即時試算模擬器、完課不可變快照、老師薪資跨帳號 403 隔離、CSV 與 PDF 薪資條）
- **折價券與零手續費銀行轉帳核銷**（定額與整數基點折扣、實付折後價 TWQR 轉帳 QR Code、台灣 5 大銀行 CSV 範本：台新／國泰世華／中國信託／玉山／中華郵政、唯一指紋去重防重複開卡、紅黃綠對帳看板與現金核帳）
- **業界 ERP 五大財務報表與 P0 帳務安全中心**（試算表、損益與毛利表含現金流備查、預收款調節表與即時帳實核對、預收款到期 6 級帳齡分析、明細分類帳與累計餘額；所有報表支援 UTF-8 BOM 防公式注入 CSV 匯出與 PDF 列印；底層具備不可篡改 DB Trigger、SHA-256 流水雜湊鏈、會計關帳鎖、六大自動化健檢、`Idempotency-Key` 與 `write_leases` 寫入租約）
- **Omcean 轉移與並行對帳**（Dry-Run、帳號認領、受控回滾、點數／價值差異與身分衝突追蹤、逐卡明細等四份 CSV 互備。正式切轉須連續三個台北日核對點數、預收價值與預約保留，並通過 24 小時內最新帳務健檢）
- **LINE 整合與教室公告**（LINE Login、LIFF 登入／綁定、課前及效期提醒、依受眾發布。預排公告可於生效後自動入列廣播，使用冪等通知佇列及 LINE 重試鍵）
- **Mobile-first Vue 3 PWA + 自動深色模式 + 本地常駐運維包**（跟隨系統／淺色／深色切換、Safari 完整相容、WinSW 開機常駐 XML、Cloudflare Tunnel 腳本、AES-256-GCM 加密備份與隔離還原驗證腳本）

---

## v0.5.0 商用功能

- **會員自助註冊與電子健康切結書**。註冊同步簽署啟用模板並建立會員工作階段，會員可查詢及補簽新版本，櫃檯可在 360° 學員檔案查看簽署狀態。
- **新客體驗方案**。方案可限定新客購買。只要已有未取消訂單或未作廢課卡，會員購卡、櫃檯代建單與現金開卡都會拒絕。
- **現場 QR Code 安全報到**。學員出示 5 分鐘簽章 QR，櫃檯或實際授課老師可從課前 45 分鐘起掃碼報到及查看必要的傷病與首次到訪提示。重掃沿用原報到紀錄。
- **一對一私教自助預約**。公開查詢依師資、排班、請假及教室計算的時段，會員選定後由系統在同筆交易建場、預約並按 FEFO 預扣點值。
- **課卡凍結及自動展延**。財務人員可凍結符合條件的課卡。手動或自動解凍時會展延效期、保留稽核紀錄與原有預收款餘額，ERP 帳齡另顯示凍結卡摘要。
- **專屬卡轉通用卡退款溯源**。同學員的轉換卡保留原訂單與付款，可按可用價值退款，累計上限受原收款約束。
- **PWA 正式圖示**。安裝 PWA 或加入主畫面時可使用應用程式圖示。

v0.5.0 發版驗證使用 PostgreSQL **18.7**，**13 檔、66 項實庫測試全數通過**。

## v0.4.0 商用功能

- **公開展示與櫃檯服務**。未登入可查課表、課卡方案、老師、期班及特別課。櫃檯可替學員預約、取消、管理候補、代建訂單，並由具財務權限的人員一鍵登記現金收款及開卡。
- **360° 學員檔案與營運儀表板**。管理端可查眷屬、課卡、預約、訂單、期班及 LINE 綁定。儀表板彙整待核銷、待退款、低人數期班、逾時未完課、七日內到期卡與台北日／月指標，依角色顯示金額與敏感備註。
- **老師現場與薪資**。實際授課老師可看本人排班／請假、學員傷病備註、首次到訪及首次跟課提醒，並在完課前修正點名。底薪支援月中生效與按日分攤，授課費率可設定未來生效日。
- **退款與 ERP**。未歸屬銀行入帳支援取消訂單並退款、只退超額及無關來款三種處置。損益報表可依過帳日或服務日查詢，現金流備查區分未歸屬入帳、課卡退款、未歸屬退款與銀行淨額。
- **分權與憑證生命週期**。營運、財務和系統管理分權，需重驗的操作支援 Unicode 密碼。改密、角色或狀態變更後撤銷適用的舊工作階段。正式環境預設不自動恢復已過期的寫入租約。

## 快速啟動（Windows 免 Docker / 免管理員權限）

> **PowerShell 提醒**：若系統 ExecutionPolicy 封鎖 `npm.ps1`，請一律使用 `npm.cmd`。

```powershell
cd D:\MyProgram\course-booking
npm.cmd run dev
```

啟動後系統會自動完成：
1. 以本機一般使用者權限啟動內嵌 **PostgreSQL 18**（綁定 `127.0.0.1:55432`，資料存放於 `.local-pg-data`）
2. 套用全部 17 份 SQL Migration（`001.sql`–`017.sql`，含不可篡改 Trigger、約束與雜湊鏈函式）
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
| 管理員（營運／財務／系統） | `admin@demo.test` | 完整桌面後台（週期排課、期班與特別課、對帳中心、ERP 報表、六大健檢、保底計薪、公告與 LINE、新舊並行對帳） |
| 老師 A | `teacher@demo.test` | 老師手機端（課表、公告、點名完課、統計、本人保底薪資與 PDF 薪資條） |
| 老師 B | `teacher2@demo.test` | 驗證老師薪資嚴格跨帳號 403 隔離 |
| 學生 | `student@demo.test` | 學生手機端（找課預約、期班／特別課早鳥直購與點數報名、公告、課卡流水、TWQR 折價購卡、LINE 綁定） |

---

## 常用指令

| 指令 | 說明 |
|---|---|
| `npm.cmd run dev` | 啟動內嵌 PostgreSQL + Migration + 初次 Seed + API（含已建置前端） |
| `npm.cmd run start` | 啟動 API（不執行 Seed） |
| `npm.cmd run test` | 啟動獨立臨時 PostgreSQL，執行 13 檔、66 項實庫整合測試 |
| `npm.cmd run typecheck` | 檢查後端、共享套件與測試的嚴格 TypeScript 型別 |
| `npm.cmd run web:dev` | 啟動前端 Vite 開發伺服器（自動 Proxy `/api`、`/health` 至 `127.0.0.1:3000`） |
| `npm.cmd run web:typecheck` | 前端 `vue-tsc --noEmit` 嚴格型別檢查 |
| `npm.cmd run web:build` | 建置正式前端至 `apps/web/dist`（不含 `demoMock`） |
| `npm.cmd run web:build:pages` | 建置 GitHub Pages 靜態預覽版至 `apps/web/dist-pages` |
| `npm.cmd run migrate` | 僅套用 SQL Migration |

---

## 文件索引

- **API 合約文件**：[docs/api-contract.md](docs/api-contract.md)
- **ERP 五大報表規格**：[docs/erp-reports-contract.md](docs/erp-reports-contract.md)
- **新舊系統並行對帳合約與四階段切轉 SOP**：[docs/v03-parallel-contract.md](docs/v03-parallel-contract.md)、[docs/parallel-run-sop.md](docs/parallel-run-sop.md)
- **本地常駐、Cloudflare Tunnel、加密備份與雙站切換手冊**：[docs/operations.md](docs/operations.md)
- **LINE Login / LIFF / Messaging API 串接手冊**：[docs/line-setup.md](docs/line-setup.md)
