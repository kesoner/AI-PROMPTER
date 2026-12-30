"""後端測試 (使用假模型，不需下載 Whisper 或 GPU)：python -m unittest test_server"""
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import server
from audio_window import AudioWindow

SECOND = b"\x01\x00" * 16000


class FakeModel:
    def __init__(self, texts=("测试语音",), delay=0.0, error=None):
        self.texts, self.delay, self.error = list(texts), delay, error
        self.lengths = []

    def transcribe(self, audio, **_):
        def run():
            if self.error:
                raise self.error
            self.lengths.append(len(audio))
            time.sleep(self.delay)
            yield SimpleNamespace(text=self.texts.pop(0) if len(self.texts) > 1 else self.texts[0])
        return run(), None


class AudioWindowTest(unittest.TestCase):
    def test_hop_and_window_limit(self):
        w = AudioWindow(window_seconds=4, hop_seconds=1)
        w.append(SECOND[:-2])
        self.assertFalse(w.ready)
        w.append(SECOND[:2])
        self.assertTrue(w.ready)
        self.assertEqual(len(w.take()), 16000)
        self.assertFalse(w.ready)
        w.append(SECOND * 9)
        self.assertEqual(len(w.take()), 64000)

    def test_keeps_latest_audio(self):
        w = AudioWindow(window_seconds=1, hop_seconds=1)
        w.append(SECOND)
        w.append(np.full(16000, 16384, np.int16).tobytes())
        np.testing.assert_allclose(w.take(), 0.5)

    def test_rejects_odd_length(self):
        with self.assertRaises(ValueError):
            AudioWindow().append(b"\0")


class ServerTest(unittest.TestCase):
    def client(self, model):
        p = patch.object(server, "load_model", return_value=model)
        p.start()
        self.addCleanup(p.stop)
        c = TestClient(server.app)
        c.__enter__()
        self.addCleanup(c.__exit__, None, None, None)
        return c

    def test_returns_traditional_chinese_and_skips_repeats(self):
        c = self.client(FakeModel(["测试语音", "测试语音", "下一句"]))
        with c.websocket_connect("/ws/audio") as ws:
            ws.send_bytes(SECOND)
            self.assertEqual(ws.receive_json(), {"text": "測試語音"})
            ws.send_bytes(SECOND)
            time.sleep(0.2)
            ws.send_bytes(SECOND)
            self.assertEqual(ws.receive_json(), {"text": "下一句"})

    def test_slow_inference_does_not_queue_or_block(self):
        model = FakeModel([str(i) for i in range(50)], delay=0.5)
        c = self.client(model)
        with c.websocket_connect("/ws/audio") as ws:
            for _ in range(20):
                ws.send_bytes(SECOND)
            start = time.time()
            c.get("/")
            self.assertLess(time.time() - start, 0.3)
            time.sleep(1.8)
        self.assertLessEqual(len(model.lengths), 2)
        self.assertEqual(model.lengths[-1], 64000)

    def test_origin_check(self):
        c = self.client(FakeModel())
        with self.assertRaises(WebSocketDisconnect):
            with c.websocket_connect("/ws/audio", headers={"origin": "https://localhost.evil.example"}):
                pass
        with c.websocket_connect("/ws/audio", headers={"origin": "http://localhost:5173"}):
            pass

    def test_inference_error_closes_connection(self):
        c = self.client(FakeModel(error=RuntimeError("boom")))
        with c.websocket_connect("/ws/audio") as ws:
            ws.send_bytes(SECOND)
            with self.assertRaises(WebSocketDisconnect) as cm:
                ws.receive_json()
            self.assertEqual(cm.exception.code, 1011)

    def test_missing_cuda_library_falls_back_to_cpu(self):
        def make(_size, device, **_):
            m = FakeModel(error=RuntimeError("cublas missing") if device == "cuda" else None)
            m.device = device
            return m
        with patch.object(server, "WhisperModel", side_effect=make):
            self.assertEqual(server.load_model().device, "cpu")


if __name__ == "__main__":
    unittest.main()
