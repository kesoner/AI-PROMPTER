import { useCallback, useEffect, useRef, useState } from 'react';

const WS_URL = import.meta.env.VITE_WS_URL ?? 'ws://127.0.0.1:8000/ws/audio';
const SAMPLE_RATE = 16000;
const CONNECT_TIMEOUT_MS = 5000;

export type AIFollowStatus = 'idle' | 'connecting' | 'live';

/** 一次跟讀所用的資源。每次啟動各自獨立，舊連線的事件不會影響新的。 */
interface Session {
  stream?: MediaStream;
  ws?: WebSocket;
  audioContext?: AudioContext;
  processor?: ScriptProcessorNode;
}

function dispose(session: Session) {
  if (session.processor) {
    session.processor.onaudioprocess = null;
    session.processor.disconnect();
  }
  void session.audioContext?.close();
  session.stream?.getTracks().forEach((track) => track.stop());
  session.ws?.close();
}

function waitForOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), CONNECT_TIMEOUT_MS);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); });
    ws.addEventListener('close', () => { clearTimeout(timer); reject(new Error('closed')); });
  });
}

function toInt16(input: Float32Array): Int16Array<ArrayBuffer> {
  const output = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    output[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return output;
}

/** 管理麥克風收音與辨識伺服器連線。 */
export function useAIFollow(onText: (text: string) => void) {
  const [status, setStatus] = useState<AIFollowStatus>('idle');
  const [error, setError] = useState('');
  const sessionRef = useRef<Session | null>(null);
  const onTextRef = useRef(onText);

  useEffect(() => {
    onTextRef.current = onText;
  });

  const stop = useCallback(() => {
    const session = sessionRef.current;
    sessionRef.current = null;
    if (session) dispose(session);
    setStatus('idle');
    setError('');
  }, []);

  const start = useCallback(async () => {
    if (sessionRef.current) return;
    const session: Session = {};
    sessionRef.current = session;
    const isCurrent = () => sessionRef.current === session;
    const fail = (message: string) => {
      if (!isCurrent()) return;
      stop();
      setError(message);
    };

    setError('');
    setStatus('connecting');

    try {
      session.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, sampleRate: SAMPLE_RATE },
      });
    } catch (err) {
      console.error('麥克風啟動失敗:', err);
      fail('無法使用麥克風，請確認瀏覽器權限。');
      return;
    }
    // 等待權限期間已被停止
    if (!isCurrent()) {
      dispose(session);
      return;
    }

    try {
      const ws = new WebSocket(WS_URL);
      session.ws = ws;
      await waitForOpen(ws);
      if (!isCurrent()) return;

      ws.onmessage = (event) => {
        if (!isCurrent()) return;
        const data: { text?: string } = JSON.parse(event.data);
        if (data.text) onTextRef.current(data.text);
      };
      ws.onclose = () => fail('與辨識伺服器的連線已中斷。');

      const audioContext = new AudioContext({ sampleRate: SAMPLE_RATE });
      session.audioContext = audioContext;
      const processor = audioContext.createScriptProcessor(4096, 1, 1);
      session.processor = processor;
      processor.onaudioprocess = (e) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(toInt16(e.inputBuffer.getChannelData(0)));
      };
      audioContext.createMediaStreamSource(session.stream).connect(processor);
      processor.connect(audioContext.destination);
      setStatus('live');
    } catch (err) {
      console.error('辨識伺服器連線失敗:', err);
      fail('無法連線到辨識伺服器，請確認後端已啟動。');
    }
  }, [stop]);

  useEffect(
    () => () => {
      if (sessionRef.current) dispose(sessionRef.current);
      sessionRef.current = null;
    },
    [],
  );

  return { status, error, start, stop };
}
