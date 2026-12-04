# 台中建案廣告情報站（本機排程 Playwright・100% 免費無上限版）

專為個人使用的 **台中建案社群廣告追蹤與 AI 訴求分析系統**。  
透過**自己電腦（住宅 IP）本機排程跑 Playwright**，每天台灣時間 **10:00** 與 **18:00** 自動開啟公開的 Meta 廣告檔案庫，抓取付費投放中的 FB / IG / Threads 台中建案廣告，並用免費 Gemini AI 分析多標籤訴求（捷運、公園綠地、總價優勢、低付款、學區、商圈機能等）。

---

## 為什麼用「本機排程 Playwright」？
- **100% 免費無上限（$0 / 月）**：不需買 Apify、不需綁信用卡。
- **不被機房 IP 封鎖**：使用你家裡網路（住宅 IP）連線 Meta 廣告檔案庫，不會像雲端伺服器被 Facebook 回傳 403。
- **原圖自動落地備份**：自動將真實廣告圖片存到 `web/assets/creatives/`，直接在網站看原圖不怕 Meta 連結過期。
- **GraphQL 精準攔截 + DOM 備援**：直接攔截 Meta 廣告檔案庫回傳的公開 JSON，抓到最精準的 `ad_id`、版位（FB / IG / Threads）、投放起始日與文案。

---

## 本機安裝與啟用（只要 3 步）

### 第 1 步：安裝環境（需先安裝 Node.js 22+）
在 `taichung-ad-tracker` 資料夾內打開終端機執行：

```bash
npm install
npx playwright install chromium
```

### 第 2 步：設定 `.env`
複製 `.env.example` 為 `.env`，填入免費的 [Google Gemini API Key](https://aistudio.google.com/apikey)（不填也能跑，會自動使用關鍵字規則分類）：

```env
GEMINI_API_KEY=你的免費Gemini金鑰
AUTO_GIT_PUSH=false
HEADED=false
MAX_KEYWORDS=10
```

> **提示**：第一次測試建議先用可視模式看看真實抓取過程：
> - macOS / Linux：`HEADED=true npm run track`
> - Windows PowerShell：`$env:HEADED="true"; npm run track`

### 第 3 步：一鍵設定每天 10:00 與 18:00 自動排程

- **Windows（PowerShell）**：
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\scripts\install-schedule-win.ps1
  ```
  *(已開啟「關機錯過時開機自動補跑」)*

- **macOS（終端機）**：
  ```bash
  bash ./scripts/install-schedule-mac.sh
  ```

---

## 怎麼看網站？

1. **只在本機看（最簡單）**：
   ```bash
   npm run serve
   ```
   打開瀏覽器前往 `http://localhost:3000` 即可瀏覽儀表板、篩選訴求、寫個人筆記與匯出 CSV。

2. **也想用手機隨時看（免費 GitHub Pages）**：
   - 把專案推到你自己的 GitHub Repo，在 Repo 的 `Settings → Pages` 選 **GitHub Actions**。
   - 把 `.env` 裡的 `AUTO_GIT_PUSH=true` 打開。
   - 之後每次本機 10:00 / 18:00 抓完真實資料，就會自動推送到 GitHub 並於 30 秒內更新你的免費個人網站！

---

## 自訂台中關鍵字與訴求標籤
所有台中行政區、重劃區、搜尋關鍵字與訴求標籤都在 `scripts/config.mjs`，可隨時增減你想盯的特定建商或重劃區。
