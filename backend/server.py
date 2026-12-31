import asyncio
import json
import logging
import os
import numpy as np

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

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from faster_whisper import WhisperModel

# 設定日誌紀錄 (寫入檔案與終端機)
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    handlers=[
        logging.FileHandler("api_record.log", encoding="utf-8"),
        logging.StreamHandler()
    ]
)

app = FastAPI()

# 允許跨域請求
# 允許的前端來源，可用環境變數 ALLOWED_ORIGINS 以逗號分隔覆寫
ALLOWED_ORIGINS = [
    origin.strip()
    for origin in os.getenv(
        "ALLOWED_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173,http://localhost:5174,http://127.0.0.1:5174",
    ).split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
)

# 初始化 Faster-Whisper 模型
MODEL_SIZE = os.getenv("WHISPER_MODEL", "medium")
logging.info(f"Loading Whisper model '{MODEL_SIZE}'...")
try:
    model = WhisperModel(MODEL_SIZE, device="cuda", compute_type="float16")
    logging.info("Model loaded successfully on CUDA.")
    logging.info("Warming up CUDA kernels...")
    model.transcribe(np.random.uniform(-0.1, 0.1, 16000).astype(np.float32), language="zh", vad_filter=False)
    logging.info("Warmup complete. Ready for real-time inference.")
except Exception as e:
    logging.warning(f"CUDA load failed, falling back to CPU: {e}")
    model = WhisperModel(MODEL_SIZE, device="cpu", compute_type="int8")
    logging.info("Model loaded successfully on CPU.")

@app.get("/")
def read_root():
    return {"status": "Whisper STT Server is running"}

def transcribe_chunk(audio_data_float32):
    """在背景執行緒中執行，避免阻塞 asyncio 事件迴圈。"""
    segments, _info = model.transcribe(
        audio_data_float32,
        language="zh",
        beam_size=5,
        vad_filter=True,
        vad_parameters=dict(min_silence_duration_ms=500)
    )
    return "".join(segment.text for segment in segments)


@app.websocket("/ws/audio")
async def websocket_audio_endpoint(websocket: WebSocket):
    origin = websocket.headers.get("origin")
    if origin and origin not in ALLOWED_ORIGINS:
        logging.warning(f"Rejected WebSocket from origin {origin}")
        await websocket.close(code=1008)
        return
    await websocket.accept()
    client_ip = websocket.client.host
    logging.info(f"Client connected from {client_ip}")
    
    # 用於累積音訊的 buffer
    audio_buffer = bytearray()
    
    # 預期的音訊格式： 16kHz, 單聲道, 16-bit PCM
    # 每次收到多少資料才進行一次辨識？例如 1 秒 = 16000 samples = 32000 bytes
    CHUNK_SIZE = 32000 * 1  # 縮短為 1 秒以達到更即時的 STT 體驗
    
    try:
        while True:
            # 接收前端傳來的音訊資料 (二進位)
            data = await websocket.receive_bytes()
            audio_buffer.extend(data)
            
            # 如果累積的音訊長度達到設定的 chunk size，就進行辨識
            if len(audio_buffer) >= CHUNK_SIZE:
                # 只取一個完整的 chunk 辨識，剩下的留到下一輪，避免同一段音訊被辨識兩次
                chunk = bytes(audio_buffer[:CHUNK_SIZE])
                audio_buffer = audio_buffer[CHUNK_SIZE:]

                # 將 bytes 轉為 numpy array (int16)，再轉為 float32 並正規化到 [-1.0, 1.0]
                audio_data_int16 = np.frombuffer(chunk, dtype=np.int16)
                audio_data_float32 = audio_data_int16.astype(np.float32) / 32768.0

                logging.info(f"Processing audio chunk of size {len(chunk)} bytes")
                text_result = await asyncio.to_thread(transcribe_chunk, audio_data_float32)

                if text_result.strip():
                    logging.info(f"Recognized {len(text_result.strip())} characters")
                    await websocket.send_json({"text": text_result.strip()})
                else:
                    logging.debug("Processed chunk, but no speech detected (or filtered by VAD).")

    except WebSocketDisconnect:
        logging.info("Client disconnected")
    except Exception as e:
        logging.error(f"Error: {e}")
        try:
            await websocket.close()
        except Exception:
            pass

if __name__ == "__main__":
    import uvicorn
    # 預設只在本機提供服務；若要讓區網其他裝置連線，可設定 HOST=0.0.0.0
    uvicorn.run(app, host=os.getenv("HOST", "127.0.0.1"), port=int(os.getenv("PORT", "8000")))
