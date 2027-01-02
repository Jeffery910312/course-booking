# Windows 維運手冊

## 中華電信浮動 IP 上線

1. 在 Windows 主機安裝 Node.js 24 並執行 `npm.cmd ci`、`npm.cmd run web:build`。在專案根目錄的 `.env` 設定 `HOST=127.0.0.1`、`PORT=3000`。正式收費環境使用外部／雲端 PostgreSQL、`NODE_ENV=production`、`SECURE_COOKIE=true` 及固定的 `APP_PUBLIC_URL=https://booking.example.com`，並使用正式帳號與銀行資料。內嵌模式應保留給本機部署驗證，現有啟動器在 `NODE_ENV=production` 時要求 `DATABASE_URL`。
2. 首次部署先用具 DDL 權限的帳號執行 `npm.cmd run migrate`，啟動時使用應用程式帳號。`start` 只啟動服務，需預先完成 migration。若先驗證內嵌模式，請在服務停止時以一般帳號執行 migration，產生 `.local-pg-data` 和 `.local-pg-key`。保持 `NODE_ID`、`LEASE_EPOCH` 與資料庫租約一致。
3. 在 Cloudflare 加入自有網域並確認 DNS 已生效。從 Cloudflare Dashboard 的 **Networking → Tunnels** 建立 remotely managed Tunnel，選 Windows 取得 token。到該 Tunnel 的 **Routes → Add route → Published application**，填入 `booking.example.com`，服務網址填 `http://127.0.0.1:3000`。此路由由 Cloudflare 管理。[Cloudflare Dashboard 設定](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/)
4. 安裝 `cloudflared.exe`。先用手機行動網路測試固定 HTTPS 網址、登入和預約，再把 Tunnel 裝成服務。光世代浮動 IP 由主機出站連線處理，路由器保留零 Port Forwarding，Windows 防火牆保留既有入站限制。若有出站限制，依官方清單放行 Cloudflare TCP／UDP 7844 與必要 DNS 查詢。[Cloudflare Tunnel 設定](https://developers.cloudflare.com/tunnel/get-started/) · [防火牆需求](https://developers.cloudflare.com/tunnel/configuration/)

正式站由同機 `cloudflared` 反向代理時，API 預設僅於直接連線來自 loopback（`127.0.0.1`／`::1`）時採信 `CF-Connecting-IP` 與 `X-Forwarded-For`，可明確設 `TRUST_PROXY=true` 後重啟 API 並從外網登入核對稽核來源 IP。非同機反代或直接對外提供服務時，務必明確設 `TRUST_PROXY=false`（完全停用代理標頭採信，包含 loopback）並限制原站存取。

暫時試用時，請用測試資料啟動本機網站，再從 PowerShell 執行下列指令。手機開啟終端機列出的 `https://*.trycloudflare.com`，結束測試按 Ctrl+C。[Cloudflare Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)

```powershell
.\operations\start-local-tunnel.ps1 -Quick
```

正式 Tunnel 可先在前景驗證。將 token 由受保護的來源載入目前工作階段的 `CLOUDFLARED_TOKEN`，再執行 `.\operations\start-local-tunnel.ps1`。腳本也接受 `-Token`，可傳入已讀取的變數。完成前景驗證後先按 Ctrl+C，再啟動常駐服務。

## 開機常駐與斷電復原

1. 從 WinSW 發行頁取得對應 Windows 架構的 v2.12 或 v3。用兩份同一版本的 WinSW 執行檔，分別命名為 `course-booking-api.exe` 與 `cloudflared-tunnel.exe`。在受管理員保護的部署目錄（如 `C:\ProgramData\CourseBooking\services`）放置這兩個檔案、同名 XML 及 `cloudflared.exe` 2025.4.0 或更新版本。API XML 的 Node 路徑預設為 `C:\Program Files\nodejs\node.exe`，若安裝位置不同，修改部署副本。
2. 在 `C:\ProgramData\CourseBooking\cloudflared-token.txt` 放入一行 Tunnel token。先限制該目錄與檔案的 ACL，只允許管理員和 SYSTEM 管理，並授予 `NT AUTHORITY\LocalService` 檔案讀取權。避免將 token 貼入命令列、XML 或 Git。更換 token 後更新檔案並重啟 Tunnel。
3. 授予 LocalService 專案程式碼、`node_modules`、`apps/web/dist` 的讀取／執行權和 `.env` 的讀取權。使用內嵌庫時，另授予 `.local-pg-key` 讀取權及既有 `.local-pg-data` 下所有檔案與目錄的修改權。預先建立部署目錄下的 `logs\api`、`logs\tunnel`，只在日誌子目錄授予服務修改權。保護程式碼、XML、資料憑證和備份的 ACL，限制一般使用者存取。
4. 停止手動啟動的 API／Tunnel，確認 3000 與內嵌庫所用埠已釋放。使用系統管理員 PowerShell 安裝服務。[WinSW v2 XML](https://github.com/winsw/winsw/blob/v2.12.0/doc/xmlConfigFile.md) · [WinSW v3 XML](https://github.com/winsw/winsw/blob/v3/docs/xml-config-file.md) · [Cloudflare Token File](https://developers.cloudflare.com/tunnel/reference/run-parameters/)

```powershell
Set-Location C:\ProgramData\CourseBooking\services
.\course-booking-api.exe install
.\cloudflared-tunnel.exe install
.\course-booking-api.exe start
Invoke-RestMethod http://127.0.0.1:3000/health/ready
Invoke-RestMethod http://127.0.0.1:3000/health/writer
.\cloudflared-tunnel.exe start
Get-Service course-booking-api, cloudflared-tunnel
Invoke-RestMethod https://booking.example.com/health/ready
```

若已設定 `HEALTH_WRITER_TOKEN`，以下切換步驟中的 `/health/writer` 請從主機本機檢查，並以 `X-Health-Token` 標頭帶入由受保護位置讀取的 token。驗證遭拒會回傳 403，租約無法寫入時回傳 503。

兩個服務都以 LocalService 延遲自動啟動，連續失敗時分別等候 15、60、120 秒重啟，第四次停止自動重試。檢查 Windows 事件檢視器及部署目錄的 `logs`，排除問題後手動啟動。日誌會依大小和日期輪替，舊檔會壓縮。例行檢查磁碟用量及歸檔。維護時先停 Tunnel 再停 API。要移除服務，在停止後以同名執行檔執行 `uninstall`。

主機、光纖數據機與路由器都接上 UPS。設定 UPS 電量不足時有序關機，在 BIOS／UEFI 設定市電復原後自動開機，並實測一次換電與重新開機。常駐主機在接電時關閉睡眠與休眠，可保留螢幕自動關閉。以系統管理員 PowerShell 執行下列指令。[Windows powercfg](https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/powercfg-command-line-options)

```powershell
powercfg.exe /change standby-timeout-ac 0
powercfg.exe /hibernate off
```

## 現場 QR 掃碼報到設備與自助看板

### SUNMI NS010 商米小閃與 USB 連線

- NS010 是 USB Type-A 桌面掃碼盒，可讀手機畫面上的 QR。使用 USB HID 鍵盤模擬模式時，掃到的字元會送進目前有焦點的欄位，無須另外安裝掃碼驅動。Windows 櫃檯電腦可直接接 USB。[商米小閃產品頁](https://www.sunmi.com/zh-TW/blink/) · [NS010 USB HID 規格](https://posapp.hctc.com.hk/product/%E6%8E%83%E7%A2%BC%E7%9B%92-sunmi_%E5%B0%8F%E9%96%83/)
- Android 平板須支援 USB OTG 主機模式。長時間擺放時，建議使用有 USB-A 資料埠、支援 USB-C PD 邊充邊用的 OTG 轉接器。接上充電器及掃碼盒後，在實際使用的平板上確認能同時充電與收碼，再固定設備與線材。
- 出示學員報到頁產生的 97 字元 `cb2.` QR，可減少桌面掃碼盒需辨識的圖樣密度。把手機畫面朝向掃描窗，避免直射反光。設備提示音代表讀到碼，以網頁回傳的結果確認報到。

### 上線前確認

1. 將主機輸入法切到英文半形，確認鍵盤配置與掃碼盒相符。先在空白文字欄用不含個資的測試 QR 確認大小寫、句點、連字號和底線都能原樣輸入。
2. 開啟掃碼盒的 Enter／CR 後綴，確認每次掃描只觸發一次送出。需要調整時，使用隨設備版本提供的設定條碼，調整後重做輸入測試。[小閃輸入與 CR 後綴排查](https://www.kumaitech.com/nd.jsp?id=7)
3. 在瀏覽器開啟站台的 `/admin/checkin`，以 `OPS_ADMIN` 或 `ADMIN` 登入，選擇使用模式並確認掃碼輸入已取得焦點。用測試學員的未過期 QR 驗證網頁結果、重掃提示及音效。報到時間窗從課前 45 分鐘起至下課時間。
4. 若掃碼盒有提示音但網頁無反應，依序確認 USB HID 輸入、網頁焦點及 Enter 後綴。若網頁提示權杖過期，請學員重開報到 QR 後再掃。

### 櫃檯與門口動線

| 模式 | 擺放與操作 |
|---|---|
| 櫃檯朝內連掃 | 將螢幕朝向工作人員。確認一筆報到完成後仍可直接掃下一筆。姓名、會員編號、首訪及傷病備註僅供工作人員使用。 |
| 門口朝外全螢幕自助看板 | 工作人員按「啟動自助報到看板」，確認鎖定後再將螢幕朝外。以遮罩姓名和音效提示結果，失敗時轉往櫃檯。 |

1. **開店**。使用專用瀏覽器設定檔和 OPS_ADMIN 帳號，關閉其他後台分頁及自動填入密碼，開啟裝置的應用程式鎖定。啟動看板會作廢本次管理員 Cookie，換發有效 24 小時的獨立 `KIOSK` 工作階段。單純進入全螢幕或掃碼帶 `kiosk:true` 都無法鎖住後台。
2. **朝外前驗收**。重新整理仍應維持鎖定，離開全螢幕也不能存取名冊。掃測試碼確認只有遮罩姓名，無健康備註、頭像或會員編號。最近報到清單也只含遮罩姓名和報到資訊。若見真名，立即將螢幕轉向櫃檯並停止自助服務。
3. **交班與閉店**。螢幕轉回朝內再退出。輸入啟動者密碼，或由另一位有效的 ADMIN／OPS_ADMIN 填入自己的 Email 與密碼。驗證失敗維持鎖定，成功後以驗證者身分恢復後台。閉店可直接登出並鎖定裝置。逾期或登出後須重新登入並啟動看板。詳見 [Kiosk API 合約](api-contract.md#kiosk-獨立限權工作階段)。

### NS010 連掃佇列與斷線處理

櫃檯勾選「連掃模式（NS010 掃碼盒）」。每次 Enter 送出後，輸入欄會清空並重新取得焦點。瀏覽器依先進先出（FIFO）逐筆送出，含處理中的一筆最多 20 筆。佇列已滿時新碼不會加入，請暫停引導下一位，等累積筆數下降再補掃被拒的碼。

掃碼盒讀到條碼不代表伺服器已完成報到。請依畫面和成功、重複、錯誤音效確認。斷線時暫停連掃，恢復連線後由櫃檯查今天的報到紀錄，未確認者重新掃碼，過期則請學員重開 QR。佇列只存在當前頁面，重整、離頁或切換模式前先確認已清空。

### PWA 新版更新提示

正式建置依首頁、圖示、清單與靜態資源內容產生雜湊版本。看到「偵測到新版本，點此更新」時，先完成收款、儲存點名並等掃碼佇列清空，再按更新。新版 Service Worker 接管後會重載頁面，清除舊版應用程式快取。確認 Kiosk 仍鎖定且掃碼欄有焦點後再開放使用。快取不含 `/api` 或 `/health`，離線看到頁面時仍須等連線恢復再確認交易。

## 忘記密碼與 LINE 通知

1. 按 [LINE 設定手冊](line-setup.md) 設定 `LINE_MESSAGING_CHANNEL_TOKEN`，用已綁 LINE 的啟用測試帳號驗證收訊。背景工作每分鐘嘗試派送，請核對管理端通知清單的 `PASSWORD_RESET` 狀態。申請回 200 不表示送達，系統未提供 Email 備援。
2. 引導使用者在忘記密碼頁自行輸入最新重設碼，30 分鐘內僅可使用一次。重新申請會使前一碼失效，成功後所有裝置須重新登入。管理端已遮蔽重設碼，客服不要索取或轉貼。限制資料庫與備份存取，因派送佇列內含訊息原文。
3. 未收到時先確認網路、LINE 綁定、官方帳號收訊、訊息額度及失敗紀錄。未綁定或遺失 LINE 時，依教室身分核對程序轉由有權管理員協助重設。詳見 [重設 API](api-contract.md#忘記密碼自助重設)。

## GitHub Actions 與定向實庫回歸

[CI 工作流程](../.github/workflows/ci.yml) 在推送至 main／master、以這兩個分支為目標的 PR 或手動觸發時執行。同一 ref 的新工作會取消尚未完成的舊工作。Ubuntu 使用 Node.js 24，分別安裝根目錄與前端依賴，執行後端及共享型別檢查、前端型別檢查與正式建置。

前端紅線步驟搜尋 `apps/web/src` 的 `light-dark(`、`localStorage`、`sessionStorage`，並檢查 `apps/web/dist/assets` 檔名與內容中的 `demoMock`。發版時一併查看掃描輸出。實庫回歸使用獨立的 `postgres:18` 服務與 `CI_EXTERNAL_PG=1`，執行 `node scripts/dev-pg.mjs test`。CI 使用主版本標籤，實際小版本以執行日誌為準。

本機在專案根目錄執行下列 PowerShell 指令。保持 `CI_EXTERNAL_PG` 未設定，由測試工具建立臨時叢集。外部模式會對指定資料庫執行遷移與測試資料初始化，僅供一次性測試庫使用。

```powershell
npm.cmd run typecheck
# 定向執行三份 v0.9.0 測試
node scripts/dev-pg.mjs test tests/v090_receipts_orders.test.ts tests/v090_reset_substitutes.test.ts tests/v090_bookings_cohort_leave.test.ts
# 發版前執行完整回歸
node scripts/dev-pg.mjs test
```

傳入檔案路徑時可只跑一檔或多檔，不需列出其他檔案的排除清單。確認測試摘要中的檔數、項數與退出碼，再記錄發版結果。

## 每日備份與每月還原演練

### 安裝 Windows PostgreSQL 18 用戶端工具

本專案鎖定的 Windows x64 內嵌 PostgreSQL 18 套件含伺服器執行檔，沒有 `pg_dump.exe` 與 `pg_restore.exe`。內嵌庫請搭配 PostgreSQL 18 用戶端。在 PostgreSQL 官網選 Windows x64 安裝程式的命令列工具，或從 EDB 下載 18.x Windows x64 ZIP、確認 SHA-256 後解壓到例如 `C:\ProgramData\PostgreSQL18`。保留同一套發行檔的 DLL，把解壓後 `pgsql\bin` 加入執行備份及演練帳號的 PATH。使用該身分開新工作階段，執行 `where.exe pg_dump`、`where.exe pg_restore` 與兩支程式的 `--version`，確認優先找到預期版本。[PostgreSQL Windows](https://www.postgresql.org/download/windows/) · [EDB Windows 二進位檔](https://www.enterprisedb.com/download-postgresql-binaries)

### 保護環境檔與備份的 NTFS 權限

1. 以系統管理員開啟 `.env` 的「內容 → 安全性 → 進階」，先加入 Administrators、SYSTEM 的完全控制，以及 API 服務身分 LocalService 的讀取。保留實際需要管理設定的帳號，再停用繼承並移除不需要的項目（包含一般使用者群組）。若排程使用獨立的 `backup.env`，只給排程身分讀取該檔，並在檔內提供備份所需的連線及密語。
2. 對 `.local-backups` 或指定的 `BACKUP_DIR` 預先建立目錄並設定 ACL。Administrators、SYSTEM 保留完全控制，排程身分需有「修改」以寫入、改名和輪替，還原或異地複製帳號只需讀取。將目錄權限套用到子目錄與檔案，檢查既有備份是否仍有多餘的明確授權。
3. 執行 `icacls.exe .env` 和 `icacls.exe .local-backups` 檢查授權，替換為實際路徑。重啟 API，並以工作排程器的實際身分執行一次備份，確認可讀必要設定及寫入受限目錄。[Microsoft icacls](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/icacls)

### 定期執行

1. 安裝與來源同主版本的 PostgreSQL 用戶端工具，把 `pg_dump.exe` 和 `pg_restore.exe` 所在的 `bin` 加到排程帳號可用的 PATH。腳本優先查 PATH，再找 Windows x64 內嵌套件的 `native\bin`。若套件只帶伺服器執行檔，需另裝用戶端工具。[PostgreSQL Windows 下載](https://www.postgresql.org/download/windows/)
2. 以排程帳號提供 `BACKUP_PASSPHRASE`。可使用專供該帳號讀取、由 NTFS ACL 保護的外部環境檔，以下以 `C:\ProgramData\CourseBooking\backup.env` 為例。產生高熵密語，在異地密碼庫另存一份。備份連向 `DATABASE_URL`，未設定時使用 `.local-pg-key` 及 `PG_DEV_PORT`（預設 55432）連到已啟動的內嵌庫。外部庫可在排程環境檔提供專用唯讀備份帳號的 URL，確認能讀取整庫所需資料。預設輸出至 `.local-backups/` 並保留 30 組，可用 `BACKUP_DIR` 和 `BACKUP_KEEP` 覆寫。
3. 在 Windows **工作排程器 → 建立工作** 中，設定每日離峰時間（如 02:00），以專用低權限帳號執行，並選「不論使用者登入與否均執行」。**程式**填 `C:\Program Files\nodejs\node.exe`，**引數**填 `--env-file=C:\ProgramData\CourseBooking\backup.env scripts/backup-pg.mjs`，**起始位置**填 `D:\MyProgram\course-booking`。啟用錯過後補跑、失敗後重試，並設定工作正在執行時不啟動新執行個體。確認帳號可寫備份目錄。
4. 先在工作排程器手動執行一次，核對 Last Run Result 為 `0x0`，且出現時間相符的 `*.dump.enc` 與 `*.dump.enc.json`。成對複製至異地儲存，並限制存取。排程和複製流程都要監控失敗與最新可用備份的時間。備份與憑證都須排除於 Git 提交範圍。

每月從異地下載一組備份到受限目錄。以下先核對 SHA-256 與 AES-256-GCM，再加上 `--restore` 做完整演練。完成兩個指令後分別檢查結束碼為 0，保留備份時間、執行時間、列數和結果。請使用由本系統產生且來源可信的備份。

```powershell
Set-Location D:\MyProgram\course-booking
$manifest = 'C:\RestoreDrill\<實際備份檔名>.dump.enc.json'
node --env-file=C:\ProgramData\CourseBooking\backup.env scripts/restore-verify.mjs $manifest
node --env-file=C:\ProgramData\CourseBooking\backup.env scripts/restore-verify.mjs --restore $manifest
```

`--restore` 在暫存目錄建立 PostgreSQL 18，綁定獨立 loopback 埠。它對照已驗證備份中的 COPY 資料與還原後所有 `public` 表列數，包含存在的班課、梯次、薪資、並行對帳、外部身分與退款表，並另行比對 manifest 既有的九張核心表列數。

列數通過後，在還原庫的唯讀快照重跑應用程式六大帳務規則 `CARD_BALANCE`、`BOOKING`、`DEFERRED`、`ORDER_BANK`、`PAYROLL`、`HASH_CHAIN`。涵蓋課卡雜湊鏈及餘額守恆、分錄借貸平衡、`AVAILABLE`／`RESERVED` 餘額一致性等。任何列數、帳務差異或規則無法執行都回傳結束碼 1。保留異常規則、識別碼及金額差異，交由財務和維運查證。舊備份若缺少新版規則需要的結構，先以對應備份版本的系統核驗，並另行安排升級演練。

解密暫存檔和叢集會在結束時清理，演練主機的暫存磁碟應啟用 BitLocker 且保留足夠空間。若程序遭強制終止，先確認該次 `booking-restore-*` 臨時叢集已停止，再清理殘留目錄。若來源較新或使用內嵌套件沒有的擴充，請另備相容的隔離環境。邏輯備份以單一資料庫為單位，另行保管角色／權限、部署設定和資料庫服務商的時間點還原資訊。[pg_dump](https://www.postgresql.org/docs/18/app-pgdump.html) · [pg_restore](https://www.postgresql.org/docs/18/app-pgrestore.html)

## 切換外部或雲端 PostgreSQL

1. 先建立專用目標資料庫、移轉管理帳號、API 最小權限帳號及備份帳號。確認目標版本相容、支援 `btree_gist`、`sha256` 與 `xid8`，並可驗證 TLS 憑證。先用隔離資料庫完成移轉演練。
2. 維護時暫停對外流量，依下節凍結來源寫入。現有資料庫使用停寫後的最後一致快照，確認備份和列數，再由 DBA 使用相容 PostgreSQL 工具，把資料匯入空的目標資料庫。演練腳本的 `--restore` 會還原到臨時庫，正式移轉由 DBA 使用已核對的匯出檔操作。若使用未加密的移轉匯出檔，僅存於受限、加密磁碟並於移轉完成後清理。來源是內嵌庫時可先維持 API／PostgreSQL 運行直到匯出完成，再停 API。
3. 核對關鍵表列數及帳務健檢。用移轉管理帳號連到目標執行 `npm.cmd run migrate`，完成權限配置後，在 API 的 `.env` 設定目標 `DATABASE_URL`，例如 `postgresql://booking_app:<密碼>@db.example.com:5432/booking?sslmode=verify-full&sslrootcert=C%3A%2FDatabase%2Froot.crt`。密碼有保留字元時須做 URL 編碼。正式使用 `NODE_ENV=production`，並同步調整備份排程的連線與權限。
4. 在目標資料庫升級租約 epoch、啟動 API 並驗證 `/health/ready` 與 `/health/writer`，再恢復 Tunnel、以授權帳號做功能驗證。保留來源停寫。如果新庫已接受寫入，回切前須先同步新增資料並重新核對。

## 寫入租約監控

將 API 標準錯誤日誌接入監控，依 JSON 欄位 `event=write_lease_renew_zero_rows` 告警並附上 `node`、`epoch`。事件表示本次續租未更新任何資料列，服務本身只寫日誌，須另設通知。計畫交接時舊站可能出現此事件，正式寫入站出現時立即處理。

1. 從站內檢查 `/health/writer` 及 `/health/ready` 的 `writer` 值。僅有 ready HTTP 200 無法證明可寫。若不可寫，暫停收款與寫入操作，先核對已送出交易的結果。
2. 以授權帳號讀取 `GET /api/v1/ops/status`，核對 `NODE_ID`、`LEASE_EPOCH` 與租約的 `holder_node_id`、`epoch`、`state`、`lease_until`。未確認唯一寫入站前，勿強制搶回租約。
3. 依下節程序確認交接或恢復寫入，待 writer 回 200 且租期持續延長才解除告警。

## 雙站 Write Lease 交接

兩站使用不同 `NODE_ID`，每次交接只允許一站寫入。同一資料庫以 `write_leases` 的 `scope='business'` 為準。若兩站各有一份資料庫，須先隔離舊站並驗證複寫追上最後提交，或以停寫後的一致快照重建目標。故障時若無法證實舊站已停止寫入，或無法確認目標資料的同步位置，保持維護狀態並由 DBA 判定。

1. 隔離舊站的入口與其他可寫用戶端。在來源資料庫用以下交易凍結租約。鎖定鍵與 API 交易相同，會等正在寫入的交易結束。把範例的 `site-a` 和 `1` 換成現場值，確認 `UPDATE` 恰好影響一列才提交。

```sql
BEGIN;
SELECT pg_advisory_xact_lock(40101);
UPDATE write_leases
SET state = 'FROZEN', lease_until = clock_timestamp()
WHERE scope = 'business' AND holder_node_id = 'site-a'
  AND epoch = 1 AND state = 'ACTIVE'
RETURNING holder_node_id, epoch, state;
-- 確認回傳一列後執行 COMMIT，否則執行 ROLLBACK。
```

2. 驗證舊站 `/health/writer` 回傳 503。若兩站使用不同資料庫，完成最後同步，確認目標租約同為 `FROZEN`，並保留舊站的網路及服務隔離。先設定備援站的 `NODE_ID=site-b`、`LEASE_EPOCH=2`，讓其連線到預定寫入的資料庫。
3. 在目標資料庫依下方範例交接。使用前一次 epoch 加一的值。先把啟動命令備妥，提交後立即啟動備援 API，在 45 秒租期內讓它開始續租。若逾期，保持入口停用，先確認租約歸屬與服務狀態再由維運人員處理。

```sql
BEGIN;
SELECT pg_advisory_xact_lock(40101);
UPDATE write_leases
SET holder_node_id = 'site-b', epoch = epoch + 1,
    state = 'ACTIVE', lease_until = clock_timestamp() + interval '45 seconds'
WHERE scope = 'business' AND holder_node_id = 'site-a'
  AND epoch = 1 AND state = 'FROZEN'
RETURNING holder_node_id, epoch, state, lease_until;
-- 確認回傳一列且 epoch = 2 後執行 COMMIT，否則執行 ROLLBACK。
```

4. 在備援站確認 `/health/ready`、`/health/writer` 均為 200，等至少兩個 10 秒續租週期並確認 `lease_until` 持續向前。只將正式 Cloudflare hostname 導到新站的 Tunnel，並確認舊站的 connector 不再承接該 hostname。回切時同樣凍結、同步與升級 epoch。
