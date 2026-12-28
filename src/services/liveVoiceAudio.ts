/**
 * Real-time browser audio pipeline for Gemini Live API:
 * - Mic capture via AudioWorklet (with ScriptProcessorNode fallback) downsampled to 16 kHz mono Int16 PCM (~100 ms chunks).
 * - Seamless gapless playback of 24 kHz mono Int16 PCM chunks with instant Barge-in interruption.
 */

export const LIVE_INPUT_SAMPLE_RATE = 16000;
export const LIVE_OUTPUT_SAMPLE_RATE = 24000;
const CHUNK_SAMPLES_16K = 1600; // 100 ms @ 16 kHz = 3200 bytes

/**
 * Downsample mono Float32 samples ([-1, 1]) from inputSampleRate to targetSampleRate
 * and encode as signed 16-bit little-endian PCM (Int16Array).
 */
export function downsampleFloat32ToInt16Pcm(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate = LIVE_INPUT_SAMPLE_RATE
): Int16Array {
  if (input.length === 0) return new Int16Array(0);
  const safeInputRate = inputSampleRate > 0 ? inputSampleRate : targetSampleRate;

  if (safeInputRate === targetSampleRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      const clamped = Math.max(-1, Math.min(1, input[i]));
      out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    }
    return out;
  }

  const ratio = safeInputRate / targetSampleRate;
  const outputLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outputLen);

  for (let i = 0; i < outputLen; i += 1) {
    const srcPos = i * ratio;
    const idx0 = Math.min(input.length - 1, Math.floor(srcPos));
    const idx1 = Math.min(input.length - 1, idx0 + 1);
    const frac = srcPos - idx0;
    const sample = input[idx0] * (1 - frac) + input[idx1] * frac;
    const clamped = Math.max(-1, Math.min(1, sample));
    out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  }
  return out;
}

/**
 * Decode little-endian signed 16-bit PCM bytes into Float32 samples in [-1, 1].
 */
export function int16PcmBytesToFloat32(pcmBytes: ArrayBuffer): Float32Array {
  const sampleCount = Math.floor(pcmBytes.byteLength / 2);
  if (sampleCount <= 0) return new Float32Array(0);
  const view = new DataView(pcmBytes);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

/**
 * Compute a normalized [0, 1] RMS level from Float32 audio samples for visual feedback.
 */
export function computeNormalizedRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    sumSq += samples[i] * samples[i];
  }
  const rms = Math.sqrt(sumSq / samples.length);
  return Math.min(1, rms * 3.5);
}

/**
 * Inline AudioWorklet processor source that downsamples microphone audio to 16 kHz mono Int16 PCM
 * and posts ~100 ms chunks back to the main thread with RMS level.
 */
const WORKLET_PROCESSOR_SOURCE = `
class Pcm16CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = ${LIVE_INPUT_SAMPLE_RATE};
    this.chunkSize = ${CHUNK_SAMPLES_16K};
    this.ratio = sampleRate / this.targetRate;
    this.outBuffer = new Int16Array(this.chunkSize);
    this.outIndex = 0;
    this.phase = 0;
    this.rmsSumSq = 0;
    this.rmsCount = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0]) return true;
    const channel = input[0];

    for (let i = 0; i < channel.length; i += 1) {
      this.rmsSumSq += channel[i] * channel[i];
      this.rmsCount += 1;
    }

    while (this.phase < channel.length) {
      const idx0 = Math.floor(this.phase);
      const idx1 = Math.min(channel.length - 1, idx0 + 1);
      const frac = this.phase - idx0;
      const sample = channel[idx0] * (1 - frac) + channel[idx1] * frac;
      const clamped = sample < -1 ? -1 : sample > 1 ? 1 : sample;
      this.outBuffer[this.outIndex] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
      this.outIndex += 1;
      this.phase += this.ratio;

      if (this.outIndex >= this.chunkSize) {
        const chunk = this.outBuffer.slice(0);
        const rms = this.rmsCount > 0 ? Math.min(1, Math.sqrt(this.rmsSumSq / this.rmsCount) * 3.5) : 0;
        this.port.postMessage({ pcm: chunk.buffer, level: rms }, [chunk.buffer]);
        this.outIndex = 0;
        this.rmsSumSq = 0;
        this.rmsCount = 0;
      }
    }
    this.phase -= channel.length;
    return true;
  }
}
registerProcessor('pcm16-capture-processor', Pcm16CaptureProcessor);
`;

export interface MicStreamerCallbacks {
  onChunk: (pcmBuffer: ArrayBuffer, level: number) => void;
  onError?: (err: Error) => void;
}

export class MicPcmStreamer {
  private audioCtx: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private legacyNode: ScriptProcessorNode | null = null;
  private workletBlobUrl: string | null = null;
  private muted = false;
  private running = false;

  async start(callbacks: MicStreamerCallbacks): Promise<void> {
    if (this.running) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('此瀏覽器或非 HTTPS 來源不支援麥克風存取，請改用 localhost 或 HTTPS。');
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    this.mediaStream = stream;

    const AudioCtxCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtxCtor();
    this.audioCtx = ctx;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const source = ctx.createMediaStreamSource(stream);
    this.sourceNode = source;
    this.running = true;

    if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      try {
        const blob = new Blob([WORKLET_PROCESSOR_SOURCE], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        this.workletBlobUrl = url;
        await ctx.audioWorklet.addModule(url);

        const node = new AudioWorkletNode(ctx, 'pcm16-capture-processor');
        this.workletNode = node;
        node.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer; level: number }>) => {
          if (!this.running || this.muted) return;
          callbacks.onChunk(event.data.pcm, event.data.level);
        };
        source.connect(node);
        // Connect to a silent GainNode -> destination so Chrome keeps the AudioWorklet running
        const silentGain = ctx.createGain();
        silentGain.gain.value = 0;
        node.connect(silentGain);
        silentGain.connect(ctx.destination);
        return;
      } catch {
        // Fall back to ScriptProcessorNode below if AudioWorklet loading fails
      }
    }

    // Fallback for environments without AudioWorklet
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    this.legacyNode = processor;
    processor.onaudioprocess = (ev) => {
      if (!this.running || this.muted) return;
      const inputData = ev.inputBuffer.getChannelData(0);
      const pcm = downsampleFloat32ToInt16Pcm(inputData, ctx.sampleRate, LIVE_INPUT_SAMPLE_RATE);
      const level = computeNormalizedRms(inputData);
      callbacks.onChunk(pcm.buffer as ArrayBuffer, level);
    };
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(ctx.destination);
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  stop(): void {
    this.running = false;
    try {
      this.workletNode?.port.close();
      this.workletNode?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.legacyNode?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.sourceNode?.disconnect();
    } catch {
      // ignore
    }
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        track.stop();
      }
    }
    if (this.workletBlobUrl) {
      URL.revokeObjectURL(this.workletBlobUrl);
    }
    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      void this.audioCtx.close().catch(() => undefined);
    }
    this.workletNode = null;
    this.legacyNode = null;
    this.sourceNode = null;
    this.mediaStream = null;
    this.workletBlobUrl = null;
    this.audioCtx = null;
  }
}

/**
 * Gapless 24 kHz PCM16 streaming audio player with instant Barge-in flush.
 */
export class PcmStreamPlayer {
  private audioCtx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private readonly activeSources = new Set<AudioBufferSourceNode>();
  private nextStartTime = 0;
  private readonly onSpeakingChange?: (speaking: boolean) => void;
  private speaking = false;

  constructor(onSpeakingChange?: (speaking: boolean) => void) {
    this.onSpeakingChange = onSpeakingChange;
  }

  async ensureStarted(): Promise<void> {
    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.audioCtx = new AudioCtxCtor({ sampleRate: LIVE_OUTPUT_SAMPLE_RATE });
      this.gainNode = this.audioCtx.createGain();
      this.gainNode.gain.value = 1;
      this.gainNode.connect(this.audioCtx.destination);
      this.nextStartTime = this.audioCtx.currentTime;
    }
    if (this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume();
    }
  }

  enqueuePcm16(pcmBytes: ArrayBuffer): void {
    if (!this.audioCtx || !this.gainNode || pcmBytes.byteLength < 2) return;
    if (this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume();
    }

    const float32 = int16PcmBytesToFloat32(pcmBytes);
    if (float32.length === 0) return;

    const buffer = this.audioCtx.createBuffer(1, float32.length, LIVE_OUTPUT_SAMPLE_RATE);
    buffer.getChannelData(0).set(float32);

    const source = this.audioCtx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gainNode);

    const now = this.audioCtx.currentTime;
    const startAt = Math.max(now + 0.02, this.nextStartTime);
    this.nextStartTime = startAt + buffer.duration;

    this.activeSources.add(source);
    if (!this.speaking) {
      this.speaking = true;
      this.onSpeakingChange?.(true);
    }

    source.onended = () => {
      this.activeSources.delete(source);
      source.disconnect();
      if (this.activeSources.size === 0 && this.speaking) {
        this.speaking = false;
        this.onSpeakingChange?.(false);
      }
    };

    source.start(startAt);
  }

  /**
   * Immediately stops all currently playing and queued model audio (Barge-in).
   */
  interrupt(): void {
    for (const source of [...this.activeSources]) {
      try {
        source.onended = null;
        source.stop();
        source.disconnect();
      } catch {
        // ignore already stopped source
      }
    }
    this.activeSources.clear();
    if (this.audioCtx) {
      this.nextStartTime = this.audioCtx.currentTime;
    }
    if (this.speaking) {
      this.speaking = false;
      this.onSpeakingChange?.(false);
    }
  }

  close(): void {
    this.interrupt();
    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      void this.audioCtx.close().catch(() => undefined);
    }
    this.audioCtx = null;
    this.gainNode = null;
  }
}
