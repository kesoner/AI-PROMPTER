import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatScript } from './lib/format';
import { findBestLine } from './lib/match';
import { useAIFollow } from './useAIFollow';

const DEFAULT_SCRIPT = `大家好，歡迎來到今天的簡報。
這是一個基於 AI 語音辨識的自動提詞器。
當您說話時，系統會自動捕捉您的聲音，
並透過本地端的 Whisper 模型轉換為文字。
接著，網頁會自動比對您讀到的段落，
讓畫面平滑地往下捲動。
這樣一來，您就不必手動控制提詞機，
可以更專注於您的演講表現。
謝謝大家的聆聽！`;

/** 對焦框高度，需與 index.css 的 .fixed-focus-overlay 一致 */
const FOCUS_HEIGHT = 280;
/** 段落進入畫面中央上下多少範圍內就亮起 */
const HIGHLIGHT_RADIUS = 90;
/** 多久沒有新的辨識結果就清空顯示 */
const RECOGNIZED_TEXT_TTL_MS = 2500;

export default function App() {
  const [script, setScript] = useState(DEFAULT_SCRIPT);
  const [isPrompterMode, setIsPrompterMode] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);

  const [fontSize, setFontSize] = useState(48);
  const [autoPlaySpeed, setAutoPlaySpeed] = useState(30);
  const [isMirror, setIsMirror] = useState(false);
  const [recognizedText, setRecognizedText] = useState('');

  const prompterBoxRef = useRef<HTMLDivElement>(null);
  const segmentRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const currentScrollRef = useRef(0);
  const isTouchingRef = useRef(false);
  // 畫面對焦的段落，也是 AI 檢索的起點
  const focusedIndexRef = useRef(0);

  const scriptLines = useMemo(() => script.split('\n').filter((l) => l.trim() !== ''), [script]);

  // 更新亮起的段落，並讓 AI 的檢索起點與畫面同步
  const updateHighlight = useCallback(() => {
    const box = prompterBoxRef.current;
    if (!box) return;
    const boxMid = box.scrollTop + box.clientHeight / 2;
    let closestIndex = -1;
    let minDist = Infinity;

    segmentRefs.current.forEach((seg, index) => {
      if (!seg) return;
      // 以段落邊緣計算距離，涵蓋中央時為 0，這樣很高的長段落也能正確亮起
      const top = seg.offsetTop;
      const dist = Math.max(top - boxMid, boxMid - (top + seg.offsetHeight), 0);
      seg.classList.toggle('active', dist < HIGHLIGHT_RADIUS);
      if (dist < minDist) {
        minDist = dist;
        closestIndex = index;
      }
    });

    if (closestIndex !== -1) focusedIndexRef.current = closestIndex;
  }, []);

  const jumpTo = (index: number) => {
    const box = prompterBoxRef.current;
    const target = segmentRefs.current[index];
    if (!box || !target) return;
    const boxMid = box.clientHeight / 2;
    let top = target.offsetTop + target.offsetHeight / 2 - boxMid;
    if (target.offsetHeight > FOCUS_HEIGHT) {
      // 段落比對焦框高：從開頭顯示；已經在讀這段時不捲動，以免打斷閱讀
      if (index === focusedIndexRef.current) return;
      top = target.offsetTop + FOCUS_HEIGHT / 2 - boxMid;
    }
    box.scrollTo({ top, behavior: 'smooth' });
  };

  const { status: aiStatus, error: aiError, start: startAIFollow, stop: stopAIFollow } = useAIFollow((text) => {
    setRecognizedText(text);
    const index = findBestLine(scriptLines, focusedIndexRef.current, text);
    if (index !== -1) jumpTo(index);
  });
  const isAIActive = aiStatus !== 'idle';

  useEffect(() => {
    if (!recognizedText) return;
    const timer = setTimeout(() => setRecognizedText(''), RECOGNIZED_TEXT_TTL_MS);
    return () => clearTimeout(timer);
  }, [recognizedText]);

  // 定速捲動
  useEffect(() => {
    const box = prompterBoxRef.current;
    if (!isPlaying || !box) return;
    let frameId = 0;
    let lastTime = 0;
    currentScrollRef.current = box.scrollTop;

    const step = (time: number) => {
      const dt = lastTime ? time - lastTime : 0;
      lastTime = time;
      const maxScroll = box.scrollHeight - box.clientHeight;

      if (isTouchingRef.current) {
        // 手指拖曳時以使用者的位置為準
        currentScrollRef.current = box.scrollTop;
      } else {
        const next = currentScrollRef.current + (autoPlaySpeed * 0.05 * dt) / 16;
        currentScrollRef.current = Math.max(0, Math.min(maxScroll, next));
        box.scrollTop = currentScrollRef.current;
      }
      updateHighlight();

      if (currentScrollRef.current >= maxScroll) setIsPlaying(false);
      else frameId = requestAnimationFrame(step);
    };
    frameId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frameId);
  }, [isPlaying, autoPlaySpeed, updateHighlight]);

  // 版面改變後重新計算亮起的段落
  useEffect(() => {
    if (!isPrompterMode) return;
    updateHighlight();
    window.addEventListener('resize', updateHighlight);
    return () => window.removeEventListener('resize', updateHighlight);
  }, [isPrompterMode, fontSize, updateHighlight]);

  const togglePlay = () => {
    stopAIFollow();
    setIsPlaying(!isPlaying);
  };

  const toggleAIFollow = () => {
    if (isAIActive) {
      stopAIFollow();
      return;
    }
    setIsPlaying(false);
    setRecognizedText('');
    void startAIFollow();
  };

  const resetPrompter = () => {
    setIsPlaying(false);
    if (prompterBoxRef.current) prompterBoxRef.current.scrollTop = 0;
    updateHighlight();
  };

  const startPrompter = () => {
    if (scriptLines.length === 0) return;
    setIsPrompterMode(true);
    resetPrompter();
  };

  const exitPrompter = () => {
    setIsPrompterMode(false);
    setIsPlaying(false);
    stopAIFollow();
  };

  // 播放中由動畫控制位置，因此將滾輪位移加進去，讓使用者仍可手動調整
  const handleWheel = (e: React.WheelEvent) => {
    if (!isPlaying || !prompterBoxRef.current) return;
    const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? prompterBoxRef.current.clientHeight : 1;
    currentScrollRef.current += e.deltaY * unit;
  };

  return (
    <>
      {/* 編輯介面 */}
      <div id="editor-overlay" inert={isPrompterMode} className={`fixed inset-0 flex flex-col p-6 transition-all duration-700 ${isPrompterMode ? 'opacity-0 pointer-events-none scale-105' : 'opacity-100 scale-100'}`}>
          <div className="max-w-2xl mx-auto w-full flex flex-col flex-1 min-h-0 justify-center">
              <div className="mb-8 text-center">
                  <h1 className="text-5xl font-black tracking-tighter mb-2 text-white uppercase italic">Prompter</h1>
                  <p className="text-zinc-600 text-sm font-light tracking-[0.4em] uppercase">Intelligence Vision</p>
              </div>
              
              <textarea 
                id="text-input" 
                className="flex-1 glass-panel p-6 text-lg outline-none focus:border-blue-500/30 transition-all resize-none shadow-2xl mb-8 leading-relaxed text-white border-white/5" 
                placeholder="在此貼上您的一整段講稿，我們將協助您排版..."
                value={script}
                onChange={(e) => setScript(e.target.value)}
              ></textarea>
              
              <div className="flex justify-between items-center px-2">
                  <button onClick={() => setScript(formatScript(script))} className="flex items-center space-x-2 text-zinc-400 hover:text-white bg-white/5 hover:bg-white/10 px-6 py-4 rounded-2xl font-bold transition-all active:scale-95 border border-white/10">
                      <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12H3"/><path d="M21 6H3"/><path d="M21 18H3"/><path d="M17 22V14"/><path d="m14 17 3-3 3 3"/></svg>
                      <span>自動斷句排版</span>
                  </button>

                  <button onClick={startPrompter} className="px-12 py-4 bg-white text-black rounded-full text-xl font-bold transition-all hover:scale-105 active:scale-95 shadow-[0_15px_40px_rgba(255,255,255,0.1)] uppercase italic tracking-tighter">
                      進入提詞
                  </button>
              </div>
          </div>

          {/* 組織版權與開發者資訊 Footer */}
          <div className="mt-6 flex flex-col items-center justify-center text-zinc-500 text-xs gap-3">
              <div className="flex items-center gap-3">
                  <img src="/scuai-logo.png" alt="SCUAI Logo" className="h-8 w-auto opacity-70 hover:opacity-100 transition-opacity" />
                  <span className="font-medium tracking-widest uppercase">Powered by kesoner & SCUAI</span>
              </div>
              <a href="mailto:kesoner666@gmail.com" className="hover:text-blue-400 transition-colors tracking-widest">kesoner666@gmail.com</a>
          </div>
      </div>

      {/* 提詞區域包裝 */}
      <div className="prompter-wrapper">
          <div className="vignette"></div>
          <div className="fixed-focus-overlay">
              <div className="guide-line guide-left"></div>
              <div className="guide-line guide-right"></div>
          </div>

          <div className="prompter-container" id="prompter-box" ref={prompterBoxRef} onScroll={updateHighlight} onWheel={handleWheel} onTouchStart={() => { isTouchingRef.current = true; }} onTouchEnd={() => { isTouchingRef.current = false; }} onTouchCancel={() => { isTouchingRef.current = false; }}>
              <div id="scrolling-content" className={`scrolling-content text-center font-bold ${isMirror ? 'mirror-mode' : ''}`} style={{ fontSize: `${fontSize}px` }}>
                  {scriptLines.map((line, idx) => (
                    <span 
                      key={idx} 
                      className="text-segment px-4"
                      ref={(el) => { segmentRefs.current[idx] = el; }}
                    >
                      {line}
                    </span>
                  ))}
              </div>
          </div>
      </div>

      {/* 底部顯示目前的辨識狀態 */}
      {(isAIActive || aiError) && (
        <div role="status" className="fixed top-6 left-1/2 -translate-x-1/2 px-6 py-2 bg-zinc-900/80 border border-white/10 rounded-full backdrop-blur-md z-[70] text-center shadow-xl">
          {aiError ? (
            <p className="text-xs text-red-400 font-medium">{aiError}</p>
          ) : (
            <p className="text-xs text-zinc-400 font-mono flex items-center gap-3">
              <span className={`w-2 h-2 rounded-full animate-pulse ${aiStatus === 'live' ? 'bg-blue-500' : 'bg-amber-500'}`}></span>
              {aiStatus === 'live' && <span className="shrink-0 text-blue-400 font-bold tracking-widest">LIVE</span>}
              <span className="text-white font-medium max-w-[300px] truncate">
                {aiStatus === 'live' ? recognizedText || '等待語音輸入...' : '連線中...'}
              </span>
            </p>
          )}
        </div>
      )}

      {/* 懸浮控制列 */}
      <div inert={!isPrompterMode} className="fixed bottom-8 left-1/2 -translate-x-1/2 flex items-center p-4 glass-panel z-[80] shadow-2xl space-x-4">
          
          {/* 滾動速度 */}
          <div className="flex flex-col px-3 space-y-1.5">
              <div className="flex items-center space-x-2 text-[9px] text-zinc-500 font-bold uppercase tracking-[0.2em]">
                  <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>
                  <span>Speed</span>
              </div>
              <input id="speed-slider" type="range" min="0" max="100" value={autoPlaySpeed} onChange={(e) => setAutoPlaySpeed(Number(e.target.value))} className="w-24" />
          </div>

          {/* 字體大小 */}
          <div className="flex flex-col px-3 space-y-1.5 border-l border-white/10">
              <div className="flex items-center space-x-2 text-[9px] text-zinc-500 font-bold uppercase tracking-[0.2em]">
                  <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><polyline points="4 7 4 4 20 4 20 7"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="4" x2="12" y2="20"/></svg>
                  <span>Size</span>
              </div>
              <input id="size-slider" type="range" min="24" max="160" value={fontSize} onChange={(e) => setFontSize(Number(e.target.value))} className="w-24" />
          </div>

          {/* 按鈕組 */}
          <div className="flex items-center space-x-2 border-l border-white/10 pl-2">
              <button id="ai-btn" onClick={toggleAIFollow} className={`glass-btn ${isAIActive ? 'bg-blue-600/30 border-blue-500/50 animate-pulse' : ''}`} title="AI 跟讀">
                  <svg id="ai-icon" xmlns="http://www.w3.org/2000/svg" className={`transition-colors ${isAIActive ? 'text-blue-400' : 'text-zinc-400'}`} width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/><path d="M5 3v4"/><path d="M19 17v4"/><path d="M3 5h4"/><path d="M17 19h4"/></svg>
              </button>
              
              <button onClick={() => setIsMirror(!isMirror)} className={`glass-btn ${isMirror ? 'border-white/40 bg-white/10' : ''}`} title="鏡像模式">
                  <svg xmlns="http://www.w3.org/2000/svg" className={`transition-colors ${isMirror ? 'text-white' : 'text-zinc-400'}`} width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M12 3v18"/><path d="M7 8h2"/><path d="M7 12h2"/><path d="M7 16h2"/><path d="M15 8h2"/><path d="M15 12h2"/><path d="M15 16h2"/></svg>
              </button>

              <button onClick={resetPrompter} className="glass-btn" title="重置">
                  <svg xmlns="http://www.w3.org/2000/svg" className="text-zinc-400 transition-colors" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>
              </button>
          </div>

          {/* 播放控制 */}
          <button id="play-btn" onClick={togglePlay} className={`w-14 h-14 flex items-center justify-center rounded-2xl hover:scale-105 active:scale-90 transition-all shadow-xl ${isPlaying ? 'bg-white text-black shadow-white/30' : 'bg-blue-600 text-white shadow-blue-600/30 hover:bg-blue-500'}`}>
              {isPlaying ? (
                <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><rect x="7" y="5" width="3" height="14"></rect><rect x="14" y="5" width="3" height="14"></rect></svg>
              ) : (
                <svg id="play-icon" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>
              )}
          </button>

          {/* 退出 */}
          <button onClick={exitPrompter} className="glass-btn border-red-500/20 hover:bg-red-500/10 ml-2" title="退出">
              <svg xmlns="http://www.w3.org/2000/svg" className="text-zinc-500 hover:text-red-500 transition-colors" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
          </button>
      </div>
    </>
  );
}
