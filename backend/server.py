import asyncio
import logging
import os
import re
from logging.handlers import RotatingFileHandler

import numpy as np

# 設定日誌紀錄 (寫入檔案與終端機)；需在任何 logging 呼叫之前
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    handlers=[
        RotatingFileHandler("api_record.log", maxBytes=1_000_000, backupCount=3, encoding="utf-8"),
        logging.StreamHandler(),
    ],
)

# 自動將 pip 安裝的 CUDA 函式庫路徑加入 DLL 搜尋路徑與環境變數 PATH
try:
    import nvidia.cublas
    import nvidia.cudnn
    cublas_bin = os.path.join(nvidia.cublas.__path__[0], "bin")
    cudnn_bin = os.path.join(nvidia.cudnn.__path__[0], "bin")
    if os.path.exists(cublas_bin):
        os.add_dll_directory(cublas_bin)
        os.environ["PATH"] = cublas_bin + os.pathsep + os.environ.get("PATH", "")
    if os.path.exists(cudnn_bin):
        os.add_dll_directory(cudnn_bin)
        os.environ["PATH"] = cudnn_bin + os.pathsep + os.environ.get("PATH", "")
except Exception as e:
    logging.warning(f"CUDA DLL path setup error: {e}")

from contextlib import asynccontextmanager

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from faster_whisper import WhisperModel
from opencc import OpenCC

from audio_window import SAMPLE_RATE, AudioWindow

# 可用環境變數調整的設定
HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8000"))
MODEL_SIZE = os.environ.get("WHISPER_MODEL", "medium")
# OpenCC 轉換設定：預設轉為繁體。講稿是簡體時設為 t2s，設為空字串則不轉換
OPENCC_CONFIG = os.environ.get("OPENCC_CONFIG", "s2tw")
# 允許連線的前端網址 (逗號分隔)，未設定時允許本機的任何連接埠
ALLOWED_ORIGINS = [o.strip() for o in os.environ.get("ALLOWED_ORIGINS", "").split(",") if o.strip()]
ALLOWED_ORIGIN_REGEX = (
    "|".join(re.escape(origin) for origin in ALLOWED_ORIGINS)
    or r"https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?"
)
# 講稿可能含敏感內容，預設不將辨識文字寫入日誌
LOG_TRANSCRIPTS = os.environ.get("LOG_TRANSCRIPTS") == "1"

converter = OpenCC(OPENCC_CONFIG) if OPENCC_CONFIG else None


def load_model() -> WhisperModel:
    logging.info(f"Loading Whisper model '{MODEL_SIZE}'...")
    try:
        model = WhisperModel(MODEL_SIZE, device="cuda", compute_type="float16")
        logging.info("Warming up CUDA kernels...")
        noise = np.random.uniform(-0.1, 0.1, SAMPLE_RATE).astype(np.float32)
        segments, _ = model.transcribe(noise, language="zh", vad_filter=False)
        # segments 是 generator，取用後才會真正推論；缺少 CUDA 函式庫也會在這裡被發現
        list(segments)
        logging.info("Model loaded successfully on CUDA.")
    except Exception as e:
        logging.warning(f"CUDA load failed, falling back to CPU: {e}")
        model = WhisperModel(MODEL_SIZE, device="cpu", compute_type="int8")
        logging.info("Model loaded successfully on CPU.")
    return model


def transcribe(model: WhisperModel, audio: np.ndarray) -> str:
    """同步辨識一段音訊 (耗時，需在執行緒中呼叫)。"""
    segments, _ = model.transcribe(
        audio,
        language="zh",
        beam_size=5,
        vad_filter=True,
        vad_parameters=dict(min_silence_duration_ms=500),
        condition_on_previous_text=False,
    )
    text = "".join(segment.text for segment in segments).strip()
    return converter.convert(text) if converter else text


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.model = await asyncio.to_thread(load_model)
    app.state.inference_lock = asyncio.Lock()
    yield


app = FastAPI(lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=ALLOWED_ORIGIN_REGEX,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/")
def read_root():
    return {"status": "Whisper STT Server is running"}


def is_allowed_origin(origin: str | None) -> bool:
    # 瀏覽器一定會帶 Origin；沒有 Origin 的是本機工具程式
    return origin is None or re.fullmatch(ALLOWED_ORIGIN_REGEX, origin) is not None


async def recognize_loop(websocket: WebSocket, window: AudioWindow, has_audio: asyncio.Event):
    """持續辨識最新的音訊視窗，與收音各自獨立執行。"""
    state = websocket.app.state
    last_text = ""
    try:
        while True:
            await has_audio.wait()
            async with state.inference_lock:
                has_audio.clear()
                text = await asyncio.to_thread(transcribe, state.model, window.take())
            # 講者停頓時視窗內容不變，不重複傳送
            if text and text != last_text:
                logging.info(f"Recognized: {text if LOG_TRANSCRIPTS else f'{len(text)} chars'}")
                await websocket.send_json({"text": text})
            last_text = text
    except WebSocketDisconnect:
        pass
    except Exception:
        logging.exception("Recognition failed")
        try:
            await websocket.close(code=1011)
        except Exception:
            pass  # 連線已經關閉


@app.websocket("/ws/audio")
async def websocket_audio_endpoint(websocket: WebSocket):
    origin = websocket.headers.get("origin")
    if not is_allowed_origin(origin):
        logging.warning(f"Rejected connection from origin {origin!r}")
        await websocket.close(code=1008)
        return

    await websocket.accept()
    logging.info("Client connected")

    # 預期的音訊格式： 16kHz, 單聲道, 16-bit PCM
    window = AudioWindow()
    has_audio = asyncio.Event()
    worker = asyncio.create_task(recognize_loop(websocket, window, has_audio))
    try:
        while True:
            window.append(await websocket.receive_bytes())
            if window.ready:
                has_audio.set()
    except WebSocketDisconnect:
        logging.info("Client disconnected")
    except (ValueError, KeyError) as e:
        logging.warning(f"Invalid audio message: {e!r}")
        await websocket.close(code=1003)
    finally:
        worker.cancel()


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host=HOST, port=PORT)
