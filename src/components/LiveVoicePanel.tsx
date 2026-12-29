import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Loader2,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Radio,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Volume2,
  Zap,
} from 'lucide-react';
import { botGuardFetch, markBotGuardUserInteraction } from '../services/botGuardClient';
import { MicPcmStreamer, PcmStreamPlayer } from '../services/liveVoiceAudio';

type ConnectionState = 'idle' | 'connecting' | 'live' | 'error';

interface LiveStatusResponse {
  ok: boolean;
  apiKeyReady: boolean;
  apiKeyState: string;
  apiKeyHint: string;
  model: string;
  activeSessions: number;
}

interface LiveTicketResponse {
  ok: boolean;
  ticket?: string;
  wsPath?: string;
  protocol?: string;
  model?: string;
  voiceName?: string;
  expiresInSec?: number;
  error?: string;
}

interface TranscriptEntry {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  finished: boolean;
  timestamp: string;
}

const VOICE_OPTIONS = [
  { id: 'Kore', label: 'Kore（自然女聲・推薦）' },
  { id: 'Zephyr', label: 'Zephyr（清新女聲）' },
  { id: 'Charon', label: 'Charon（沉穩男聲）' },
  { id: 'Puck', label: 'Puck（活潑男聲）' },
  { id: 'Fenrir', label: 'Fenrir（磁性男聲）' },
] as const;

const MAX_WS_BUFFERED_BYTES = 64 * 1024;

function formatTime(): string {
  const now = new Date();
  return now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function LiveVoicePanel() {
  const [status, setStatus] = useState<LiveStatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [connState, setConnState] = useState<ConnectionState>('idle');
  const [selectedVoice, setSelectedVoice] = useState<string>('Kore');
  const [activeModel, setActiveModel] = useState<string>('gemini-live-1');
  const [muted, setMuted] = useState(false);
  const [aiSpeaking, setAiSpeaking] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [noticeBanner, setNoticeBanner] = useState<string | null>(null);
  const [transcripts, setTranscripts] = useState<TranscriptEntry[]>([]);
  const [textInput, setTextInput] = useState('');

  const wsRef = useRef<WebSocket | null>(null);
  const micRef = useRef<MicPcmStreamer | null>(null);
  const playerRef = useRef<PcmStreamPlayer | null>(null);
  const pingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastPingSentAtRef = useRef<number>(0);
  const callSeqRef = useRef<number>(0);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  const fetchLiveStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const res = await botGuardFetch('/api/bot/live-status', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as LiveStatusResponse;
        setStatus(data);
        if (data.model) setActiveModel(data.model);
      }
    } catch {
      // Ignore transient preflight fetch failures; user will see actionable message on connect
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchLiveStatus();
  }, [fetchLiveStatus]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [transcripts]);

  const stopCall = useCallback((nextState: ConnectionState = 'idle') => {
    callSeqRef.current += 1;
    if (pingTimerRef.current) {
      clearInterval(pingTimerRef.current);
      pingTimerRef.current = null;
    }
    micRef.current?.stop();
    micRef.current = null;

    playerRef.current?.close();
    playerRef.current = null;

    const ws = wsRef.current;
    wsRef.current = null;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      try {
        ws.close(1000, 'user_hangup');
      } catch {
        // ignore
      }
    }

    setAiSpeaking(false);
    setMicLevel(0);
    setMuted(false);
    setRttMs(null);
    setConnState(nextState);
  }, []);

  // Ensure complete hardware + socket teardown on tab switch / unmount
  useEffect(() => {
    return () => {
      stopCall('idle');
    };
  }, [stopCall]);

  const upsertTranscript = useCallback(
    (role: 'user' | 'assistant', text: string, finished: boolean, replace = false) => {
      const clean = text;
      if (!clean.trim()) return;
      setTranscripts((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.role === role && !last.finished) {
          const updatedText = replace ? clean : `${last.text}${clean}`;
          return [
            ...prev.slice(0, -1),
            {
              ...last,
              text: updatedText,
              finished,
            },
          ];
        }
        return [
          ...prev.slice(-79),
          {
            id:
              typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
                ? crypto.randomUUID()
                : `${Date.now()}-${prev.length + 1}`,
            role,
            text: clean,
            finished,
            timestamp: formatTime(),
          },
        ];
      });
    },
    []
  );

  const finalizeOpenTranscripts = useCallback(() => {
    setTranscripts((prev) =>
      prev.map((item) => (item.finished ? item : { ...item, finished: true }))
    );
  }, []);

  const startCall = useCallback(async () => {
    if (connState === 'connecting' || connState === 'live') return;
    const seq = ++callSeqRef.current;
    markBotGuardUserInteraction();
    setErrorBanner(null);
    setNoticeBanner(null);
    setConnState('connecting');

    try {
      // 1. Initialize output AudioContext inside user gesture so browser autoplay is unlocked
      const player = new PcmStreamPlayer((speaking) => setAiSpeaking(speaking));
      await player.ensureStarted();
      if (callSeqRef.current !== seq) {
        player.close();
        return;
      }
      playerRef.current = player;

      // 2. Request a 30-second single-use ticket over authenticated HTTP (API key stays server-side)
      const ticketRes = await botGuardFetch('/api/bot/live-ticket', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ voiceName: selectedVoice }),
      });
      if (callSeqRef.current !== seq) return;
      const ticketData = (await ticketRes.json().catch(() => ({}))) as LiveTicketResponse;
      if (callSeqRef.current !== seq) return;
      if (!ticketRes.ok || !ticketData.ok || !ticketData.ticket || !ticketData.wsPath) {
        throw new Error(ticketData.error || `無法取得即時語音通行證（HTTP ${ticketRes.status}）。`);
      }

      if (ticketData.model) setActiveModel(ticketData.model);

      // 3. Open same-origin WebSocket carrying the single-use ticket in Sec-WebSocket-Protocol
      const wsScheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${wsScheme}//${window.location.host}${ticketData.wsPath}`;
      const protocols = [
        ticketData.protocol || 'voice-live-v1',
        `ticket.${ticketData.ticket}`,
      ];
      const ws = new WebSocket(wsUrl, protocols);
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      const mic = new MicPcmStreamer();
      micRef.current = mic;

      ws.onmessage = async (event: MessageEvent) => {
        if (callSeqRef.current !== seq) return;
        if (event.data instanceof ArrayBuffer) {
          player.enqueuePcm16(event.data);
          return;
        }
        if (event.data instanceof Blob) {
          const buf = await event.data.arrayBuffer();
          if (callSeqRef.current === seq) player.enqueuePcm16(buf);
          return;
        }
        if (typeof event.data !== 'string') return;

        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(event.data) as Record<string, unknown>;
        } catch {
          return;
        }

        const type = String(msg.type ?? '');
        if (type === 'ready') {
          try {
            await mic.start({
              onChunk: (pcmBuffer, level) => {
                if (callSeqRef.current !== seq) return;
                setMicLevel(level);
                if (
                  ws.readyState === WebSocket.OPEN &&
                  ws.bufferedAmount <= MAX_WS_BUFFERED_BYTES
                ) {
                  ws.send(pcmBuffer);
                }
              },
            });
            if (callSeqRef.current !== seq) {
              mic.stop();
              return;
            }
            setConnState('live');
            pingTimerRef.current = setInterval(() => {
              if (ws.readyState === WebSocket.OPEN) {
                lastPingSentAtRef.current = performance.now();
                ws.send(JSON.stringify({ type: 'ping' }));
              }
            }, 5000);
          } catch (micErr) {
            const micMsg =
              micErr instanceof Error
                ? micErr.message
                : '麥克風存取遭拒絕，請允許瀏覽器使用麥克風。';
            setErrorBanner(micMsg);
            stopCall('error');
          }
          return;
        }

        if (type === 'pong') {
          if (lastPingSentAtRef.current > 0) {
            setRttMs(Math.max(1, Math.round(performance.now() - lastPingSentAtRef.current)));
          }
          return;
        }

        if (type === 'interrupted') {
          player.interrupt();
          finalizeOpenTranscripts();
          return;
        }

        if (type === 'inputTranscript' && typeof msg.text === 'string') {
          upsertTranscript('user', msg.text, Boolean(msg.finished), false);
          return;
        }

        if (type === 'outputTranscript' && typeof msg.text === 'string') {
          upsertTranscript('assistant', msg.text, Boolean(msg.finished), Boolean(msg.replace));
          return;
        }

        if (type === 'turnComplete') {
          finalizeOpenTranscripts();
          return;
        }

        if (type === 'goAway') {
          const left = typeof msg.timeLeft === 'string' && msg.timeLeft ? `（剩餘 ${msg.timeLeft}）` : '';
          setNoticeBanner(`Gemini Live 工作階段即將自動重置${left}，可重新點擊開始通話續接。`);
          return;
        }

        if (type === 'error') {
          const message =
            typeof msg.message === 'string' && msg.message
              ? msg.message
              : '即時語音連線發生錯誤。';
          setErrorBanner(message);
        }
      };

      ws.onerror = () => {
        setErrorBanner('WebSocket 連線中斷或伺服器無法連線。');
      };

      ws.onclose = (ev) => {
        if (wsRef.current === ws) {
          if (ev.code !== 1000 && ev.code !== 1001) {
            setErrorBanner((prev) => prev || `即時語音連線已關閉（code ${ev.code}）。`);
          }
          stopCall('idle');
          void fetchLiveStatus();
        }
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '啟動即時通話失敗。';
      setErrorBanner(msg);
      stopCall('error');
    }
  }, [connState, fetchLiveStatus, finalizeOpenTranscripts, selectedVoice, stopCall, upsertTranscript]);

  const toggleMute = () => {
    const nextMuted = !muted;
    setMuted(nextMuted);
    micRef.current?.setMuted(nextMuted);
    if (nextMuted) {
      setMicLevel(0);
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'audioStreamEnd' }));
      }
    }
  };

  const handleManualInterrupt = () => {
    playerRef.current?.interrupt();
  };

  const handleSendText = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = textInput.trim();
    if (!trimmed || wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'text', text: trimmed }));
    upsertTranscript('user', trimmed, true, true);
    setTextInput('');
  };

  const isLive = connState === 'live';
  const isConnecting = connState === 'connecting';
  const ringScale = isLive ? 1 + Math.min(0.32, (aiSpeaking ? 0.22 : micLevel * 0.35)) : 1;

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <section className="bg-white border border-[#E6DFD3] rounded-2xl p-5 sm:p-6 shadow-xs">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full text-xs font-semibold bg-[#14532D]/10 text-[#14532D]">
              <Radio className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Gemini Live API・低延遲雙向即時通話</span>
            </div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
              即時語音通話控制台
            </h1>
            <p className="text-sm text-slate-600 max-w-2xl">
              直接透過 WebSocket 串流 16 kHz PCM 麥克風音訊至 Gemini 原生語音模型（<code className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 text-xs">{activeModel}</code>），免傳統 STT → LLM → TTS 三段等待，支援隨時開口打斷（Barge-in）與即時雙語字幕。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-slate-700">
              <ShieldCheck className="w-3.5 h-3.5 text-[#14532D]" aria-hidden="true" />
              API Key 僅存後端・單次通行證
            </span>
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-slate-700">
              <Zap className="w-3.5 h-3.5 text-[#B45309]" aria-hidden="true" />
              {rttMs !== null ? `WS 往返 ${rttMs} ms` : '16 kHz ↑ / 24 kHz ↓ PCM'}
            </span>
          </div>
        </div>

        {/* Preflight Warning if GEMINI_API_KEY missing */}
        {!statusLoading && status && !status.apiKeyReady && (
          <div className="mt-4 flex items-start gap-2.5 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-sm">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-amber-700" aria-hidden="true" />
            <div>
              <p className="font-semibold">尚未偵測到有效的 GEMINI_API_KEY</p>
              <p className="text-xs text-amber-800 mt-0.5">{status.apiKeyHint}</p>
            </div>
          </div>
        )}

        {errorBanner && (
          <div className="mt-4 flex items-start gap-2.5 p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-900 text-sm">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-700" aria-hidden="true" />
            <p className="flex-1">{errorBanner}</p>
          </div>
        )}

        {noticeBanner && (
          <div className="mt-4 flex items-start gap-2.5 p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm">
            <Sparkles className="w-4 h-4 mt-0.5 shrink-0 text-emerald-700" aria-hidden="true" />
            <p className="flex-1">{noticeBanner}</p>
          </div>
        )}

        <p className="mt-3 text-xs text-slate-500">
          提示：即時通話模式（Gemini Live）不直接讀取本機程式碼；若需精準分析程式細節，請於下方補充文字貼上片段，或改用「Web Bot」分頁。
        </p>
      </section>

      {/* Main Split: Call Controls & Live Orb + Live Transcript */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Acoustic Orb + Controls */}
        <section className="lg:col-span-5 bg-white border border-[#E6DFD3] rounded-2xl p-6 flex flex-col items-center justify-between gap-6 shadow-xs">
          <div className="w-full flex items-center justify-between gap-3">
            <label htmlFor="live-voice-select" className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              AI 語音角色
            </label>
            <select
              id="live-voice-select"
              value={selectedVoice}
              onChange={(e) => setSelectedVoice(e.target.value)}
              disabled={isLive || isConnecting}
              className="text-sm rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#14532D]/30 disabled:opacity-60"
            >
              {VOICE_OPTIONS.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </select>
          </div>

          {/* Animated Acoustic Orb */}
          <div className="relative flex flex-col items-center justify-center py-6">
            <div
              aria-hidden="true"
              style={{ transform: `scale(${ringScale})` }}
              className={`w-40 h-40 rounded-full transition-transform duration-100 flex items-center justify-center ${
                isLive
                  ? aiSpeaking
                    ? 'bg-[#991B1B]/15 ring-2 ring-[#991B1B]/30'
                    : muted
                      ? 'bg-slate-200/70'
                      : 'bg-[#14532D]/15 ring-2 ring-[#14532D]/30'
                  : 'bg-slate-100'
              }`}
            >
              <div
                className={`w-28 h-28 rounded-full flex items-center justify-center shadow-md transition-colors ${
                  isLive
                    ? aiSpeaking
                      ? 'bg-[#991B1B] text-white'
                      : muted
                        ? 'bg-slate-500 text-white'
                        : 'bg-[#14532D] text-white'
                    : isConnecting
                      ? 'bg-amber-600 text-white'
                      : 'bg-white border-2 border-[#E6DFD3] text-[#14532D]'
                }`}
              >
                {isConnecting ? (
                  <Loader2 className="w-10 h-10 animate-spin" aria-hidden="true" />
                ) : aiSpeaking ? (
                  <Volume2 className="w-10 h-10 animate-pulse" aria-hidden="true" />
                ) : muted ? (
                  <MicOff className="w-10 h-10" aria-hidden="true" />
                ) : (
                  <Mic className="w-10 h-10" aria-hidden="true" />
                )}
              </div>
            </div>

            <p className="mt-5 text-sm font-semibold text-slate-800">
              {isConnecting
                ? '正在建立低延遲語音通道…'
                : isLive
                  ? aiSpeaking
                    ? 'AI 正在回覆中（可直接開口打斷）'
                    : muted
                      ? '麥克風已靜音'
                      : '即時聆聽中，請直接說話…'
                  : '準備就緒，點擊下方按鈕開始通話'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {isLive
                ? `使用模型 ${activeModel}・角色 ${selectedVoice}`
                : '建議配戴耳機以獲得最佳回音消除與打斷體驗'}
            </p>
          </div>

          {/* Action Buttons */}
          <div className="w-full space-y-3">
            {!isLive && !isConnecting ? (
              <button
                type="button"
                onClick={() => void startCall()}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#14532D] hover:bg-[#166534] text-white font-semibold text-sm transition-colors shadow-sm cursor-pointer"
              >
                <Phone className="w-4 h-4" aria-hidden="true" />
                開始即時語音通話
              </button>
            ) : (
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={toggleMute}
                  disabled={!isLive}
                  className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl font-semibold text-sm border transition-colors cursor-pointer disabled:opacity-50 ${
                    muted
                      ? 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {muted ? (
                    <>
                      <MicOff className="w-4 h-4" aria-hidden="true" />
                      取消靜音
                    </>
                  ) : (
                    <>
                      <Mic className="w-4 h-4" aria-hidden="true" />
                      靜音麥克風
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => stopCall('idle')}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#991B1B] hover:bg-[#7F1D1D] text-white font-semibold text-sm transition-colors cursor-pointer"
                >
                  <PhoneOff className="w-4 h-4" aria-hidden="true" />
                  掛斷通話
                </button>
              </div>
            )}

            {isLive && aiSpeaking && (
              <button
                type="button"
                onClick={handleManualInterrupt}
                className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-medium transition-colors cursor-pointer"
              >
                立即停止播放（手動打斷）
              </button>
            )}
          </div>
        </section>

        {/* Right: Live Bilingual Transcript Feed */}
        <section className="lg:col-span-7 bg-white border border-[#E6DFD3] rounded-2xl flex flex-col min-h-[420px] max-h-[560px] shadow-xs overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span
                className={`w-2 h-2 rounded-full ${isLive ? 'bg-emerald-500 animate-pulse' : 'bg-slate-300'}`}
                aria-hidden="true"
              />
              <h2 className="text-sm font-semibold text-slate-900">即時語音逐字稿</h2>
            </div>
            {transcripts.length > 0 && (
              <button
                type="button"
                onClick={() => setTranscripts([])}
                className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-[#991B1B] cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                清除紀錄
              </button>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-3 bg-[#FFFDFA]/60">
            {transcripts.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center text-slate-400 px-6">
                <Radio className="w-8 h-8 mb-2 opacity-40" aria-hidden="true" />
                <p className="text-sm font-medium text-slate-500">尚未開始即時對話</p>
                <p className="text-xs mt-1 max-w-sm">
                  按下「開始即時語音通話」後直接對麥克風說話，你與 AI 的即時字幕都會同步顯示在這裡。
                </p>
              </div>
            ) : (
              transcripts.map((entry) => (
                <div
                  key={entry.id}
                  className={`flex flex-col ${entry.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                      entry.role === 'user'
                        ? 'bg-[#14532D] text-white rounded-br-sm'
                        : 'bg-white border border-[#E6DFD3] text-slate-800 rounded-bl-sm shadow-2xs'
                    }`}
                  >
                    <p className="whitespace-pre-wrap break-words">{entry.text}</p>
                  </div>
                  <span className="mt-1 text-[11px] text-slate-400 px-1">
                    {entry.role === 'user' ? '你' : `Gemini (${selectedVoice})`} ・ {entry.timestamp}
                  </span>
                </div>
              ))
            )}
            <div ref={transcriptEndRef} />
          </div>

          {/* Optional mid-call text injection */}
          <form
            onSubmit={handleSendText}
            className="p-3.5 border-t border-slate-100 bg-white flex items-center gap-2"
          >
            <input
              type="text"
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              disabled={!isLive}
              placeholder={
                isLive ? '通話中也可以輸入文字補充問題…' : '開始即時通話後即可輸入補充文字'
              }
              maxLength={800}
              className="flex-1 text-sm rounded-xl border border-slate-200 px-3.5 py-2 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#14532D]/30 disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={!isLive || !textInput.trim()}
              aria-label="傳送文字"
              className="inline-flex items-center justify-center p-2.5 rounded-xl bg-[#14532D] hover:bg-[#166534] text-white transition-colors disabled:opacity-40 cursor-pointer"
            >
              <Send className="w-4 h-4" aria-hidden="true" />
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
