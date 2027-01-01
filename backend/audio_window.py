"""滑動音訊視窗：保留最近幾秒的音訊，供即時辨識使用。"""
import numpy as np

SAMPLE_RATE = 16000
BYTES_PER_SAMPLE = 2  # 16-bit PCM


class AudioWindow:
    """每累積 hop 秒新音訊就可辨識一次，每次取最近 window 秒。

    相鄰視窗會重疊，所以字不會剛好被切在邊界而遺失。推論較慢時，
    期間進來的音訊會合併到下一次辨識，超出視窗的舊音訊直接捨棄，
    因此延遲不會越積越多。
    """

    def __init__(self, window_seconds: float = 4.0, hop_seconds: float = 1.0):
        self._window_bytes = int(window_seconds * SAMPLE_RATE) * BYTES_PER_SAMPLE
        self._hop_bytes = int(hop_seconds * SAMPLE_RATE) * BYTES_PER_SAMPLE
        self._buffer = bytearray()
        self._new_bytes = 0

    def append(self, data: bytes) -> None:
        if len(data) % BYTES_PER_SAMPLE:
            raise ValueError("音訊必須是 16-bit PCM，長度需為偶數 bytes")
        self._buffer.extend(data)
        self._new_bytes += len(data)
        excess = len(self._buffer) - self._window_bytes
        if excess > 0:
            del self._buffer[:excess]

    @property
    def ready(self) -> bool:
        return self._new_bytes >= self._hop_bytes

    def take(self) -> np.ndarray:
        """取出目前視窗 (float32, [-1, 1])，並重新開始計算新音訊量。"""
        self._new_bytes = 0
        # bytes() 複製一份，避免 numpy 鎖住 bytearray 而無法調整大小
        samples = np.frombuffer(bytes(self._buffer), dtype=np.int16)
        return samples.astype(np.float32) / 32768.0
