# AI 語音提詞器 - API 與日誌文件 (API & Log Documentation)

這份文件記錄了前後端溝通的 WebSocket API 規格，以及伺服器端的運作日誌說明。

---

## 1. WebSocket 即時音訊串流 API

前端麥克風擷取語音後，會透過此 WebSocket 端點將原始音訊流傳送給 Python 後端進行 Faster-Whisper 辨識。

### 📌 端點資訊
- **連線 URL**：`ws://127.0.0.1:8000/ws/audio`
- **通訊協定**：WebSocket (WS)

### 📤 請求格式 (Client -> Server)
前端必須以**二進位 (Binary Data)** 格式持續傳送音訊緩衝區 (Buffer)。
為了確保 Whisper 模型的辨識準確度，音訊必須符合以下規格：
- **取樣率 (Sample Rate)**：16,000 Hz (16kHz)
- **聲道 (Channels)**：1 (單聲道 Mono)
- **編碼格式 (Format)**：16-bit PCM (Int16 陣列)

> [!IMPORTANT]
> 後端每累積約 **1 秒 (32,000 bytes)** 新音訊就會辨識一次，每次使用**最近 4 秒**的音訊。推論較慢時會合併期間的音訊並捨棄過舊的部分，因此延遲不會累積。
>
> 瀏覽器連線的 `Origin` 預設必須是本機 (`localhost` / `127.0.0.1`)，否則會被拒絕。

### 📥 回應格式 (Server -> Client)
當後端模型成功辨識出語音片段後，會透過 WebSocket 非同步回傳 **JSON 格式** 的字串。
`text` 是**最近約 4 秒內的內容**，前後兩次會有重疊，請直接取代顯示，不要累加。
如果辨識結果為空（例如純雜音或靜音）或與上次相同，則不會回傳。

辨識發生錯誤時，伺服器會以代碼 `1011` 關閉連線；音訊格式錯誤則為 `1003`。

**JSON 結構**：
\`\`\`json
{
  "text": "辨識出的中文文字內容"
}
\`\`\`

**成功回應範例**：
\`\`\`json
{
  "text": "大家好歡迎來到今天的簡報"
}
\`\`\`

---

## 2. 系統日誌 (System Logs)

Python 後端 (`server.py`) 執行時，會在終端機輸出以下日誌，供開發與除錯使用：

### 啟動日誌
- \`Loading Whisper model 'medium'...\`：開始將 Faster-Whisper 模型載入記憶體。
- \`Model loaded successfully on CUDA.\`：模型已成功載入獨立顯卡 (GPU)，將啟用加速運算。
- \`Model loaded successfully on CPU.\`：(若無顯卡或 CUDA 未設定) 模型降級至 CPU 執行。
- \`Application startup complete.\`：FastAPI 伺服器已啟動並準備好接受連線。

### 運行與通訊日誌
- \`Client connected\`：前端網頁成功建立 WebSocket 連線。
- \`Recognized: [字數] chars\`：模型成功將一段音訊轉換為文字，並準備推播給前端。此日誌可作為比對延遲的參考基準。預設只記錄字數；設定 `PROMPTER_LOG_TRANSCRIPTS=1` 才會寫入辨識文字。
- \`Client disconnected\`：前端網頁主動關閉連線 (例如停止提詞或關閉網頁)。
- \`Recognition failed\`：辨識過程發生錯誤，連線會關閉。
- \`Invalid audio message\`：收到的音訊格式不正確。

---

## 3. 未來擴充建議 (API Roadmap)

目前為 MVP 階段，僅有一支 WebSocket API。未來若需增加進階功能，建議擴充下列端點：
1. **`GET /api/status`**：確認伺服器與 GPU 狀態。
2. **`POST /api/settings`**：允許前端動態調整 Whisper 的 `chunk_size`、`beam_size` 或切換模型大小 (如 `base` 切換至 `small`)。
3. **`WS /ws/control`**：建立獨立的控制通道，傳送「暫停辨識」、「清空緩衝區」等控制指令。
