import { useState, useRef, useCallback, useEffect } from "react";

function float32ToInt16(float32: Float32Array): Int16Array {
  const int16 = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return int16;
}

function downsample(buffer: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return buffer;
  const ratio = fromRate / toRate;
  const newLength = Math.round(buffer.length / ratio);
  const result = new Float32Array(newLength);
  for (let i = 0; i < newLength; i++) {
    result[i] = buffer[Math.round(i * ratio)];
  }
  return result;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function useAudioStream(onAudioChunk: (base64Pcm: string) => void) {
  const [isMicOn, setIsMicOn] = useState(false);
  const [hasPermission, setHasPermission] = useState<boolean | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const onChunkRef = useRef(onAudioChunk);
  const chunkCountRef = useRef(0);

  useEffect(() => {
    onChunkRef.current = onAudioChunk;
  }, [onAudioChunk]);

  const startMic = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, sampleRate: 16000 },
      });
      setHasPermission(true);
      streamRef.current = stream;

      const ctx = new AudioContext();
      audioContextRef.current = ctx;

      const source = ctx.createMediaStreamSource(stream);
      sourceRef.current = source;

      const processor = ctx.createScriptProcessor(4096, 1, 1);
      processorRef.current = processor;
      chunkCountRef.current = 0;

      processor.onaudioprocess = (e) => {
        const inputData = e.inputBuffer.getChannelData(0);
        const downsampled = downsample(inputData, ctx.sampleRate, 16000);
        const int16 = float32ToInt16(downsampled);
        const base64 = arrayBufferToBase64(int16.buffer as ArrayBuffer);
        onChunkRef.current(base64);
        chunkCountRef.current++;
        if (chunkCountRef.current <= 3 || chunkCountRef.current % 50 === 0) {
          console.log(`[mic] chunk #${chunkCountRef.current}, size=${base64.length}`);
        }
      };

      source.connect(processor);
      // Connect through a silent gain node so ScriptProcessorNode fires
      // without sending mic audio to speakers (prevents feedback)
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;
      processor.connect(silentGain);
      silentGain.connect(ctx.destination);

      setIsMicOn(true);
      console.log("[mic] Started, sampleRate:", ctx.sampleRate);
    } catch (err) {
      console.error("[mic] getUserMedia failed:", err);
      setHasPermission(false);
    }
  }, []);

  const stopMic = useCallback(() => {
    processorRef.current?.disconnect();
    sourceRef.current?.disconnect();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    audioContextRef.current?.close();
    processorRef.current = null;
    sourceRef.current = null;
    streamRef.current = null;
    audioContextRef.current = null;
    setIsMicOn(false);
    console.log("[mic] Stopped");
  }, []);

  const toggleMic = useCallback(async () => {
    if (isMicOn) {
      stopMic();
    } else {
      await startMic();
    }
  }, [isMicOn, startMic, stopMic]);

  return { isMicOn, hasPermission, startMic, stopMic, toggleMic };
}

// Audio playback for Gemini's PCM response chunks
export function useAudioPlayback() {
  const ctxRef = useRef<AudioContext | null>(null);
  const nextTimeRef = useRef(0);
  const gainRef = useRef<GainNode | null>(null);
  const activeSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const [isMuted, setIsMuted] = useState(false);
  const mutedRef = useRef(false);

  const ensureContext = useCallback(() => {
    if (!ctxRef.current || ctxRef.current.state === "closed") {
      const ctx = new AudioContext({ sampleRate: 24000 });
      ctxRef.current = ctx;
      const gain = ctx.createGain();
      gain.gain.value = mutedRef.current ? 0 : 1.0;
      gain.connect(ctx.destination);
      gainRef.current = gain;
      nextTimeRef.current = 0;
    }
    if (ctxRef.current.state === "suspended") {
      ctxRef.current.resume();
    }
    return ctxRef.current;
  }, []);

  const playPcmChunk = useCallback((base64Data: string) => {
    const ctx = ensureContext();
    const gain = gainRef.current!;

    const binary = atob(base64Data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

    const int16 = new Int16Array(bytes.buffer);
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) float32[i] = int16[i] / 32768;

    const audioBuffer = ctx.createBuffer(1, float32.length, 24000);
    audioBuffer.getChannelData(0).set(float32);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(gain);

    const now = ctx.currentTime;
    const startTime = Math.max(now, nextTimeRef.current);
    source.start(startTime);
    nextTimeRef.current = startTime + audioBuffer.duration;

    activeSourcesRef.current.push(source);
    source.onended = () => {
      activeSourcesRef.current = activeSourcesRef.current.filter((s) => s !== source);
    };
  }, [ensureContext]);

  const waitForPlaybackEnd = useCallback((): Promise<void> => {
    const ctx = ctxRef.current;
    if (!ctx) return Promise.resolve();

    const remaining = nextTimeRef.current - ctx.currentTime;
    if (remaining <= 0) return Promise.resolve();

    return new Promise((resolve) => setTimeout(resolve, remaining * 1000));
  }, []);

  const getPlaybackInfo = useCallback(() => {
    const ctx = ctxRef.current;
    if (!ctx) return { currentTime: 0, scheduledUntil: 0 };
    return { currentTime: ctx.currentTime, scheduledUntil: nextTimeRef.current };
  }, []);

  const resetPlaybackTimeline = useCallback(() => {
    nextTimeRef.current = 0;
  }, []);

  // Kill all scheduled audio instantly by closing and recreating the context
  const flushPlayback = useCallback(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    ctx.close().catch(() => {});
    ctxRef.current = null;
    gainRef.current = null;
    nextTimeRef.current = 0;
    ensureContext();
  }, [ensureContext]);

  const flushAudio = useCallback(() => {
    for (const source of activeSourcesRef.current) {
      try { source.stop(); } catch { /* already stopped */ }
    }
    activeSourcesRef.current = [];
    nextTimeRef.current = 0;
  }, []);

  const toggleMute = useCallback(() => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setIsMuted(next);
    if (gainRef.current) {
      gainRef.current.gain.value = next ? 0 : 1.0;
    }
  }, []);

  return { playPcmChunk, ensureContext, waitForPlaybackEnd, getPlaybackInfo, resetPlaybackTimeline, flushPlayback, flushAudio, isMuted, toggleMute };
}
