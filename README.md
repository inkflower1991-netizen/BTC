# BTC 全球情報中心
零額外費用版本：GitHub Pages + 公開儲存庫 GitHub Actions + Ollama Qwen2.5 7B（免費標準 runner CPU 執行，無 API key，無付費 AI）。
## 部署
1. Settings → General → Change repository visibility → Public。僅公開本站程式及公開新聞資料，不放入私密資訊。
2. Settings → Pages → Source → GitHub Actions。
3. Actions → BTC intelligence update → Run workflow。
## 更新
台灣時間 08:00／14:00／20:00（UTC 00:00／06:00／12:00）。免費整點排程可能延遲或跳過。每次成功更新保存歷史報告；失敗保留前版。私有儲存庫不執行運算，避免計費。不得使用付費 runner 或付費 API。免費政策可能變更。
## 資料
公開多語言 Google News RSS、CoinDesk、Cointelegraph、SEC、聯準會公開 RSS。以標題與摘要為線索，未查證全文；事件時間與發布時間區分，多空為推測，不構成投資建議。沒有報告時不顯示假資料。
## 本機
python3 -m unittest discover -s tests
python3 -m http.server 8000 --directory site
