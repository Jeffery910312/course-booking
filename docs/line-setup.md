# LINE 登入、LIFF 與預約圖文選單

先準備一個可由手機行動網路開啟的固定 HTTPS 網址。以下使用 `https://booking.example.com`，設定時請換成你的網域。需要部署固定網址時，參考 [Windows 維運手冊](operations.md)。

## 1. 選定同一個 Provider

用團隊管理的 Business ID 登入 LINE Developers Console，選擇既有 Provider 或建立一個代表教室／公司名稱的 Provider。確認負責 LINE 官方帳號的人有該 Provider 的 Admin 權限。LINE 以 Provider 為範圍識別使用者。同一個人透過同一 Provider 下的 LINE Login 登入，與透過 Messaging API 識別時，會得到相同的 User ID，系統才能把預約帳號與官方帳號的通知對象對上。若 Channel 分屬不同 Provider，LINE 會給同一人不同的 ID。啟用 Messaging API 前，請再次核對 Provider，官方帳號選定後無法更換。[LINE Developers Console](https://developers.line.biz/console/) · [LINE User ID 規則](https://developers.line.biz/en/docs/messaging-api/getting-user-ids/)

## 2. 建立 LINE Login Channel

1. 在 Console 開啟剛選定的 Provider，按 **Create a new channel → LINE Login**。填寫名稱、簡介、聯絡資訊與必要的政策網址，**App types** 勾選 **Web app**。
2. 開啟新 Channel 的 **Basic settings**，記下 **Channel ID** 和 **Channel secret**，分別填到 `LINE_LOGIN_CHANNEL_ID` 和 `LINE_LOGIN_CHANNEL_SECRET`。
3. 切到 **LINE Login** 分頁，在 **Callback URL** 貼上完整網址 `https://<你的網域>/api/v1/auth/line/callback` 並儲存。例如 `https://booking.example.com/api/v1/auth/line/callback`。使用一致的協定、網域、路徑和結尾斜線設定。
4. 開發狀態先用有 Channel 角色的測試帳號驗證。正式開放後，在 Console 將 Channel 狀態切到 **Published**，再用一般 LINE 帳號測一次。[LINE Login 網頁設定](https://developers.line.biz/en/docs/line-login/integrate-line-login/)

## 3. 在 LINE Login Channel 新增 LIFF

1. 在同一個 **LINE Login Channel** 開啟 **LIFF** 分頁，按 **Add**，填寫顯示名稱（如「教室課程預約」），畫面尺寸可選 **Full**。
2. **Endpoint URL** 填可開啟預約前端的網頁，例如 `https://booking.example.com/`。依用到的功能勾選 Scope。一般登入識別使用 `openid`，需要顯示使用者名稱時加選 `profile`。
3. 儲存後記下 **LIFF ID**，填到 `LINE_LIFF_ID`，並另記 **LIFF URL**（形如 `https://liff.line.me/<LIFF_ID>`），供圖文選單使用。先把 LIFF URL 傳到自己的 LINE 聊天室，用手機點開，確認網頁能載入與登入。[新增 LIFF](https://developers.line.biz/en/docs/liff/registering-liff-apps/) · [開啟 LIFF](https://developers.line.biz/en/docs/liff/opening-liff-app/)

## 4. 啟用 Messaging API 並取得 Token

1. 在 **LINE Official Account Manager** 建立或開啟教室的官方帳號。進入 **設定 → Messaging API → 啟用 Messaging API**，選擇步驟 1 的現有 Provider。若清單中沒有該 Provider，先取得該 Provider 的 Admin 權限，再繼續設定。
2. 回到 LINE Developers Console，重新開啟該 Provider，確認清單同時有 **LINE Login** 和 **Messaging API** Channel。
3. 進入 **Messaging API** Channel 的 **Messaging API** 分頁，發行 **Channel access token**。若使用該頁的 **Issue** 按鈕，取得的是長效 token。把值填到 `LINE_MESSAGING_CHANNEL_TOKEN`，並由後端保管。發行新 token 後應更新設定並驗證通知。如果目前只需要發送通知，Webhook 可保持關閉。[啟用 Messaging API](https://developers.line.biz/en/docs/messaging-api/getting-started/) · [Channel access token](https://developers.line.biz/en/docs/basics/channel-access-token/)

## 5. 設定服務環境變數

在 Windows 部署主機的 `D:\MyProgram\course-booking\.env` 填入以下五項，將示例值替換成實際資料。

```dotenv
LINE_LOGIN_CHANNEL_ID=實際的LINELoginChannelID
LINE_LOGIN_CHANNEL_SECRET=實際的LINELoginChannelSecret
LINE_LIFF_ID=實際的LIFFID
LINE_MESSAGING_CHANNEL_TOKEN=實際的MessagingAPIChannelAccessToken
APP_PUBLIC_URL=https://booking.example.com
```

`APP_PUBLIC_URL` 使用固定的 HTTPS 網站根網址，不加結尾斜線。將 `.env` 的 NTFS 存取權限限定給維運人員與 API 服務身分，避免把秘密提交至 Git 或傳到前端。更新後重啟 API。若 WinSW 因服務相依性要求先停 Tunnel，依 [Windows 維運手冊](operations.md) 的順序停止並重新啟動。

## 6. 發布圖文選單並測試

1. 回到 **LINE Official Account Manager → 圖文選單 → 建立**，設定名稱、顯示期間與預設顯示方式，選擇版型並上傳圖片。
2. 把「課程預約」區塊的動作設為 **連結**，貼入步驟 3 的 LIFF URL。若採用一般瀏覽器的 LINE Login 流程，可填正式預約網頁 `https://booking.example.com/student/find`。儲存並發布。
3. 用一般 LINE 帳號將官方帳號加為好友，重新進入聊天室，點圖文選單，確認能開啟預約頁、完成 LINE 授權並回到網站。再用同一帳號做一次測試預約與通知驗證。若登入成功但推播失敗，核對兩個 Channel 的 Provider、使用者的好友狀態與 Messaging API token。[LINE 圖文選單說明](https://help.line.me/official_account/web/categoryId/20010168/pc)
