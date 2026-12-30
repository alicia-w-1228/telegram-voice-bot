# Design & Trade-offs: 不使用 LLM 模型之音檔逐字稿轉錄系統

> 🌐 **語言**：[English](./design.en.md) | **繁體中文**

> **Change ID**: `non-llm-audio-transcription`  
> **Status**: `proposed`（審閱確認前不異動任何程式碼）

---

## 1. 為什麼「專用 ASR 模型」與「多模態 LLM」本質不同？

| 比較維度 | 專用聲學 ASR（`whisper.cpp` / `faster-whisper` / `SenseVoice`） | 生成式多模態 LLM（Gemini / GPT-4o-audio） |
|---|---|---|
| **模型性質** | 專為語音聲學特徵（Mel Spectrogram）→ 文字對齊設計的 Encoder-Decoder / CTC 模型，**不具備對話推理與指令執行能力** | 通用大型語言模型，以 Prompt 指令驅動生成 |
| **Prompt Injection 風險** | **架構上免疫**（音檔唸出惡意指令只會被忠實轉成逐字稿文字） | 存在音訊間接注入風險，須額外鎖定 `STT_SYSTEM_INSTRUCTION` |
| **金鑰與費用** | 地端推論 **0 金鑰、0 API 費用、完全離線** | 需雲端 LLM API Key 與計費／配額 |
| **時間軸精準度** | 原生輸出精準分段／字詞時間戳（直接產生 `.srt`） | 需額外提示工程，長音檔容易飄移或漏段 |
| **靜音幻覺控制** | 結合 Silero VAD / `no_speech_prob` 門檻直接濾除靜音段 | 較易在背景雜訊補出無關句子 |

---

## 2. 系統架構與資料流（零 LLM 隔離管線）

```mermaid
flowchart LR
    Client["瀏覽器 / API 呼叫端\n(拖曳音檔或錄音)"] -->|"Binary Stream\nPOST /api/bot/transcribe\nWEB_API_TOKEN + BotGuard"| Express["Express Server (server.ts)"]

    Express -->|"1. Core SecurityGate\n(免 LLM 金鑰!)"| Intake["Disk-Stream Intake\n(0600 temp 檔 · 魔術位元組檢驗)"]
    Intake -->|"2. ffprobe 防音訊炸彈\n(檢查真實時長與音軌)"| FFmpeg["Bounded FFmpeg (-threads 1)\n-vn -sn -dn → 16kHz mono PCM WAV\n(長音檔自動切片)"]

    FFmpeg -->|"3. Bounded sttSemaphore\n(Tier-1: 併發 1)"| Router["Pluggable Non-LLM STTProvider\n(server/sttProvider.ts)"]

    Router -->|"whisper_cpp\n(1C/1G 推薦)"| WCpp["本機 whisper-cli\n(-t 1 · GGML Q5_1/Q8_0\n無 PyTorch)"]
    Router -->|"faster_whisper\n(>=2G / 桌機推薦)"| FW["Python bridge_lib/stt.py\n(CTranslate2 INT8 + Silero VAD)"]
    Router -->|"http_whisper\n(0 MB 本機推論)"| HttpASR["SSRF 防護 HTTP\n/v1/audio/transcriptions\n(自架 whisper server)"]

    WCpp --> Post["後處理與格式器\n(無 LLM！僅繁簡正規化 +\nJSON / TXT / SRT 輸出)"]
    FW --> Post
    HttpASR --> Post
    Post -->|"finally: 立即刪除暫存檔"| Response["回傳 JSON / .txt / .srt\n(零 LLM 呼叫 · 零 TTS 呼叫)"]
```

### 信任與安全邊界
- **零記憶體膨脹**：上傳端點採 `express.raw` / `fs.createWriteStream` 直接落盤至 `0600` 臨時目錄，避免 Node 堆積（Heap）被 Base64 放大 3–8 倍。
- **零 Shell 注入**：`ffprobe`、`ffmpeg`、`whisper-cli` 與 Python bridge 全數採用 `execFile` 參數陣列，**嚴禁 `shell: true`**。
- **零路徑遍歷**：`STT_MODEL_PATH` 經 `path.resolve` + `fs.realpathSync` 驗證必須位於允許目錄、僅限白名單副檔名（`.bin` / `.gguf` / `.onnx`）、拒絕 `..` 與逃逸符號連結。
- **零 SSRF 破口**：`http_whisper` 的 `STT_API_BASE` 複用既有防 SSRF 規則（遠端限 `https://`，`http://` 僅限本機 `127.0.0.1` / `localhost` / `::1`，封鎖雲端 metadata IP）。

---

## 3. 架構決策紀錄與取捨（ADRs — 待審閱拍板）

> **數值來源誠實聲明**：本提案目前處於 **`proposed`（未實作）** 階段，文中所有記憶體峰值、速度倍數與耗時數字皆標註來源——**`[估算／待實測]`**（依上游專案文獻或架構推估，尚未於本機實跑量測）、**`[設計上限]`**（建議的預設保護門檻）、**`[Schema 範例]`**（API 格式示意假值）。實作完成後將以本機實測數據覆寫並改標 **`[實測]`**。

### ADR-01：非 LLM 語音辨識引擎選型比較與三合一抽換架構（狀態：🟡 Proposed）

候選引擎完整評比（下表記憶體與速度倍數皆為 **`[估算／待實測]`**，引自各上游專案公開規格，尚未於本專案主機實測）：

| 方案 | 1C/1G VPS 可行性 | 繁體中文／中英夾雜精度 | 記憶體峰值參考（RSS `[估算／待實測]`） | 安裝摩擦 | 定位建議 |
|---|---|---|---|---|---|
| **1. `whisper.cpp`（`whisper-cli` + GGML 量化）** | ✅ **最佳**（`-t 1` 穩跑） | ⭐⭐⭐⭐（`base`/`small` + `--prompt` 繁體引導） | `tiny` Q5_1 ~120 MB<br>`base` Q5_1 ~200 MB<br>`small` Q5_1 ~450 MB | 中（需下載單一執行檔＋`.bin` 模型） | **Tier-1 1C/1G 主機首選** |
| **2. `faster-whisper`（CTranslate2 INT8 + Silero VAD）** | ⚠️ 偏緊（建議 >= 2 GB RAM） | ⭐⭐⭐⭐⭐（VAD 抑幻覺極佳） | `tiny` ~300 MB<br>`small` ~700 MB | 低（`pip install -r requirements-stt.txt`） | **桌機 / Tier-2 主機首選** |
| **3. `sherpa-onnx`（SenseVoiceSmall INT8）** | ✅ **快**（非自回歸，上游標稱 CPU 快 5–10x `[估算／待實測]`） | ⭐⭐⭐⭐⭐（中英夾雜極強） | ~280–350 MB | 中（ONNX Runtime＋模型組） | **未來 Phase 2 選用擴充** |
| **4. `http_whisper`（外接純 ASR HTTP 伺服器）** | ✅ **最佳**（本機免載入模型） | ⭐⭐⭐⭐⭐（視遠端模型而定） | 本機推論 ~0 MB `[架構特性]` | 極低（填 `STT_API_BASE` 即可） | **已有獨立 ASR 主機者首選** |
| **5. Vosk / Kaldi（傳統輕量聲學）** | ✅ 極輕 | ⭐⭐（標點與繁中夾雜明顯落後） | ~80 MB | 低 | ❌ **不建議作為主力**（品質落差大） |
| **6. 瀏覽器內建 `Web Speech API`（`SpeechRecognition`）** | ✅ 0 MB 伺服器負載 `[架構特性]` | ⭐⭐⭐（僅即時麥克風） | 0 MB 伺服器 `[架構特性]` | 零安裝 | ❌ **無法滿足音檔轉錄需求**（瀏覽器標準不支援餵入音檔檔案，且實際會把語音送到 Google/Apple 雲端、非離線也非跨瀏覽器一致） |

- **建議決策**：採用 **Pluggable `STTProvider`**，第一階段一次支援 **`whisper_cpp` + `faster_whisper` + `http_whisper`**（並保留 `sherpa_onnx` 擴充介面）：
  - `STT_PROVIDER=auto` 偵測順序：`whisper_cpp`（若 `WHISPER_CPP_BIN` 與 `STT_MODEL_PATH` 就緒）→ `faster_whisper`（若 Python 虛擬環境已安裝且主機 RAM > 1 GB）→ `http_whisper`（若已設 `STT_API_BASE` / `WHISPER_URL`）。
  - **繁體中文輸出契約（零 LLM、確定性轉換）**：
    - 透過 Whisper 原生 `--prompt` / `initial_prompt` 提供繁體中文先驗（如 `"以下是繁體中文的語音逐字稿，包含標點符號。"`）。
    - 新增明確設定 `STT_ZH_CONVERT=none|s2twp`（預設 `s2twp`）：若本機選用安裝了純字典套件 `opencc`（無神經網路、無 LLM），於輸出前將簡體字形確定性轉為台灣慣用繁體；若未安裝 `opencc`，則優雅降級維持原 ASR 輸出並於 `/api/bot/stt/probe` 標註 `zhConvertAvailable: false`（不報錯、不中斷）。

---

### ADR-02：長音檔靜音點切片（防切斷字詞）與防音訊炸彈策略（狀態：🟡 Proposed）

- **問題**：使用者可能上傳 15–30 分鐘的會議 MP3，或惡意上傳 200 KB 卻解壓成 10 小時靜音的 `.ogg` 炸彈；此外，若單純在 `180.0 秒` 硬切，極易把一句話或單字從中間腰斬導致漏字。
- **建議決策**：
  1. **硬體分級預設上限 `[設計上限]`**（依既有 `DEPLOYMENT_PROFILE` 自動調整，可透過環境變數覆寫）：
     - **Tier-1（1C/1G）**：單檔大小上限 `10 MB`、真實時長上限 `600 秒`（10 分鐘）、ASR 併發 `1`、FFmpeg `-threads 1`、逾時 `180s`。
     - **Tier-2（> 1 GB RAM）**：單檔大小上限 `25 MB`、真實時長上限 `1800 秒`（30 分鐘）、ASR 併發 `1–2`、逾時 `300s`。
  2. **前置 `ffprobe` 閘門**：解碼前先讀取容器真實時長與是否含有效音軌（`streams[codec_type=audio]`）；超過上限直接回 `HTTP 413 / 422`，絕不開始轉檔。
  3. **靜音感知切片＋重疊備援（防腰斬字詞，維持 $O(1)$ 記憶體 `[設計上限]`）**：
     - 超過 `180 秒` 的音檔，先以輕量 `ffmpeg -af silencedetect=noise=-35dB:d=0.4` 在每個目標切點視窗 `[150s, 180s]` 內尋找最接近靜音停頓的時間點切段。
     - 若整段 30 秒內無明顯靜音（如連續快速口播），則改採 **`2 秒` 重疊切片** 並依分段時間戳中點裁切去重，避免邊界漏字或重複整句。
     - 每段推論完成即刻 `unlink` 該切片暫存檔並累加時間偏移量（`segment.startSec += chunkOffsetSec`），確保峰值記憶體與音檔總長度無關（**$O(1)$ 記憶體**）。

---

### ADR-03：`SecurityGate` 解耦——讓純逐字稿模式可「零 LLM 金鑰」啟動（狀態：🟡 Proposed）

- **問題**：目前 `server/securityGate.ts` 的 `checkGeminiAndAllowlist()` 只要偵測不到任何 LLM（OpenAI／Ollama／Gemini），就會在 runtime 封鎖所有 `/api/bot/*` 端點。
- **建議決策**：
  - 將 `SecurityGate` 拆為兩層：
    1. **Core Security Invariants（永遠強制）**：POSIX `.env` 必須 `0600`、`.env` 未被 Git 追蹤、`ALLOWED_USER_IDS` 必填且禁 `123456`、非本機／代理必設高強度 `WEB_API_TOKEN`、`LLM_API_BASE`／`STT_API_BASE` 通過防 SSRF 檢查、非本機禁關 `BotGuard`。
    2. **Feature Capability Gates（依端點各別把關）**：
       - `/api/bot/transcribe` → 僅要求 **Core Security** + **非 LLM `STTProvider` 就緒**（**完全不要求任何 LLM 金鑰！**）。
       - `/api/bot/chat` → 要求 Core Security + 任一 Web LLM 就緒。
       - `/api/bot/live-ticket` → 要求 Core Security + `GEMINI_API_KEY` 就緒。
  - **取捨**：需同步更新 `tests/unit/security-gate.test.ts` 與 `scripts/doctor.mjs`，明確區分「純逐字稿（零 LLM）就緒」與「對話 LLM（選用）未設」。

---

### ADR-04：功能入口範圍（Web 獨立轉錄頁 + Web Bot 語音複用 + Telegram `/transcribe`）（狀態：🟡 Proposed）

- **建議決策（分階段交付）**：
  - **Phase 1（核心必做）**：後端 `server/sttProvider.ts` + `POST /api/bot/transcribe` + `GET /api/bot/stt/probe` + `SecurityGate` 解耦 + 完整單元與安全測試。
  - **Phase 2（Web UI）**：前端新增 **「音檔轉逐字稿（無 LLM）」** 分頁（拖曳上傳、格式／大小前端預檢、語言選擇、時間軸列表、一鍵複製、下載 `.txt` / `.srt`、引擎探測狀態燈）。
  - **Phase 3（選用整合，需您確認）**：
    - 讓既有 `Web Bot` 麥克風（`/api/bot/voice*`）在 `STT_PROVIDER != gemini` 時直接走非 LLM STT，徹底解除 Web 語音對話對 Google Key 的最後依賴。
    - 讓 Telegram Bot 支援 `/transcribe`（回覆語音或傳送音檔只回傳逐字稿，不呼叫 LLM／TTS）。

---

## 4. API 資料結構草案（`POST /api/bot/transcribe`）

### Request
- **Headers**：
  - `Content-Type`: `audio/mpeg` | `audio/wav` | `audio/mp4` | `audio/ogg` | `audio/flac` | `audio/webm` | `application/octet-stream`
  - `X-Transcribe-Filename`（選用，僅取安全副檔名，絕不直接用於檔案路徑）
  - `X-Transcribe-Language`（選用：`auto` | `zh` | `en` | `ja` | `ko`，預設 `auto`）
  - `X-Transcribe-Format`（選用：`json` | `txt` | `srt`，預設 `json`）
  - `X-Transcribe-Provider`（選用：`auto` | `whisper_cpp` | `faster_whisper` | `http_whisper`；嚴禁指定 LLM）
  - `Authorization: Bearer <WEB_API_TOKEN>`（非本機必填）與 `X-Bot-Guard-Token`（既有防護）
- **Body**：原始音檔二進位串流（非 Base64 JSON）。

### Response（`format=json`，以下數值為 **`[Schema 範例]`**，非實測耗時）
```json
{
  "ok": true,
  "usedLlm": false,
  "engine": "whisper_cpp",
  "model": "ggml-base-q5_1",
  "language": "zh",
  "durationSec": 42.6,
  "sttMs": 3180,
  "transcript": "大家好，這是一段不使用大型語言模型的本機語音逐字稿測試。",
  "segments": [
    { "startSec": 0.0, "endSec": 4.2, "text": "大家好，" },
    { "startSec": 4.2, "endSec": 9.8, "text": "這是一段不使用大型語言模型的本機語音逐字稿測試。" }
  ]
}
```
> 注意：`usedLlm: false` 作為明確契約欄位，且單元測試會斷言任何 LLM client（`@google/genai`、`callOpenAiCompatibleChat`）在 `/api/bot/transcribe` 執行期間呼叫次數皆為 `0`。

---

## 5. Windows 11 vs. Linux 雙平台安裝摩擦與 SHA-256 驗證矩陣

| 引擎 | Linux（Ubuntu/Debian / 1C1G VPS） | Windows 11 桌機 | 供應鏈完整性驗證 |
|---|---|---|---|
| **`whisper_cpp`** | 下載固定版 release binary 或 `cmake` 編譯 `whisper-cli` + 下載 `ggml-base-q5_1.bin` | 建議直接下載官方預編譯 `whisper-cli.exe`（免裝 Visual Studio C++ 工具鏈） | **可選強制 `STT_MODEL_SHA256` 啟動雜湊核對**；絕不於安裝腳本自動 `curl \| bash` |
| **`faster_whisper`** | 建議 >= 2 GB RAM；`pip install -r telegram-voice-bot/requirements-stt.txt` | **Windows 最順手（免編譯器）**：`pip install -r telegram-voice-bot\requirements-stt.txt` | 獨立選用 `requirements-stt.txt`（不污染 1C/1G 預設 `requirements.lock`） |
| **`http_whisper`** | 填 `STT_API_BASE`（如本機 `http://127.0.0.1:8080/v1`）即可 | 同左，零本機二進位安裝 | 強制防 SSRF URL 驗證（遠端限 `https://`，`http://` 僅限本機回環） |

---

## 6. 1C/1G 記憶體、風險矩陣與回滾策略

| 風險情境 | 嚴重度 | 緩解措施 | 回滾／降級策略 |
|---|---|---|---|
| Tier-1（1C/1G）誤選 `faster_whisper` (`large-v3`，上游預估 > 1.5 GB `[估算／待實測]`) 觸發 OOM | 高 | 依 Linux `cgroup`/RAM 主動阻擋過大模型並提示改用 `whisper_cpp` (`tiny`/`base` Q5_1) | 立刻切換 `STT_PROVIDER=whisper_cpp` 或 `http_whisper` |
| 壓縮靜音 `.ogg` 解壓炸彈（如 200 KB 解壓成 10 小時 `[情境假設]`） | 高 | 解碼前強制 `ffprobe` 真實時長檢查（Tier-1 <= 600s、Tier-2 <= 1800s `[設計上限]`），超標回 `HTTP 413` | 立即 `unlink` 暫存檔，不啟動 `ffmpeg`/ASR |
| 惡意檔名／符號連結逃逸 `STT_MODEL_PATH` | 高 | `path.resolve` + `fs.realpathSync` 鎖定允許目錄與白名單副檔名（`.bin`/`.gguf`/`.onnx`） | 啟動期 `SecurityGate` 直接拒絕（`stt_model_path_invalid`） |
| 實作後影響既有 `Web Bot` 或 `Live Voice` | 中 | `/api/bot/transcribe` 與既有 `/api/bot/chat`、`/api/bot/live-ws` 完全獨立路由 | 若需回退，只需將 `STT_PROVIDER` 留空或設回 `gemini`，既有流程 100% 不受影響 |

---

## 7. 驗收標準（Acceptance Criteria）

1. **零 LLM 證明**：在完全不設 `GEMINI_API_KEY`、`LLM_API_KEY`、`OPENAI_API_KEY` 的乾淨環境下，啟動伺服器呼叫 `POST /api/bot/transcribe` 成功取得 `usedLlm: false` 逐字稿，且單元測試斷言 LLM 呼叫次數為 `0`。
2. **格式與時間軸正確性**：同份測試音檔分別輸出 `json`、`txt`、`srt` 皆格式合法，長音檔切片時間戳單調遞增且無殘留暫存檔。
3. **安全負向測試全過**：SSRF `STT_API_BASE`、`..` 路徑遍歷 `STT_MODEL_PATH`、偽裝非音檔 MIME、超時長音訊炸彈、以及指定 `X-Transcribe-Provider: gemini` 皆被正確攔截。
4. **雙平台與 CI 全綠**：Node `lint`/`test:guard`/`test:unit`/`build`、Python `pytest`/`ruff`/`mypy`、CodeQL 與全站雙語文件連結檢查皆 0 錯誤。
5. **實測數據回填**：實作完成後，必須以本機實際量測之 RSS 記憶體與轉錄秒數回填本文件，將 `[估算／待實測]` 替換為 **`[實測]`**（附測試機規格與測試音檔長度）。
