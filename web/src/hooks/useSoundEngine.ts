import { useRef, useCallback } from "react";

/**
 * Manages background music (Web Audio API, gapless PCM queue)
 * and sound effects (Audio element, MP3) from server sound messages.
 */
export function useSoundEngine() {
  const ctxRef = useRef<AudioContext | null>(null);
  const gainRef = useRef<GainNode | null>(null);
  const nextStartRef = useRef(0);
  const initializedRef = useRef(false);

  const initAudio = useCallback(() => {
    if (initializedRef.current) return;
    try {
      const ctx = new AudioContext({ sampleRate: 48000 });
      const gain = ctx.createGain();
      gain.gain.value = 0.5;
      gain.connect(ctx.destination);
      ctxRef.current = ctx;
      gainRef.current = gain;
      nextStartRef.current = ctx.currentTime;
      initializedRef.current = true;
      console.log("[sound] AudioContext initialized, state:", ctx.state);
    } catch (err) {
      console.error("[sound] Failed to init AudioContext:", err);
    }
  }, []);

  /**
   * Enqueue a PCM music chunk from the server.
   * base64: base64-encoded Int16 interleaved stereo PCM at sampleRate.
   */
  const enqueueMusicChunk = useCallback(
    async (base64: string, sampleRate: number, channels: number, _sequence: number) => {
      if (!initializedRef.current) initAudio();
      const ctx = ctxRef.current;
      const gain = gainRef.current;
      if (!ctx || !gain) {
        console.warn("[sound] Music chunk received but AudioContext not ready");
        return;
      }

      if (ctx.state === "suspended") {
        console.log("[sound] AudioContext suspended, attempting resume...");
        await ctx.resume().catch((e) => {
          console.warn("[sound] Failed to resume AudioContext:", e);
        });
      }

      try {
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const pcm = new Int16Array(bytes.buffer);

        const frameCount = Math.floor(pcm.length / channels);
        const audioBuf = ctx.createBuffer(channels, frameCount, sampleRate);

        for (let ch = 0; ch < channels; ch++) {
          const channelData = audioBuf.getChannelData(ch);
          for (let i = 0; i < frameCount; i++) {
            channelData[i] = pcm[i * channels + ch] / 32768;
          }
        }

        const now = ctx.currentTime;
        // Cap lookahead to 10s to prevent unbounded queue growth
        const startAt = Math.min(Math.max(nextStartRef.current, now), now + 10);
        const src = ctx.createBufferSource();
        src.buffer = audioBuf;
        src.connect(gain);
        src.start(startAt);
        nextStartRef.current = startAt + audioBuf.duration;
        console.log("[sound] Music chunk queued, duration:", audioBuf.duration.toFixed(2), "s");
      } catch (err) {
        console.warn("[sound] Music chunk decode failed:", err);
      }
    },
    [initAudio],
  );

  /**
   * Play a one-shot SFX from base64-encoded MP3.
   * Reuses the same Blob URL + Audio element pattern as useVoice.ts.
   */
  const playSfx = useCallback((base64: string, mimeType: string) => {
    try {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const blob = new Blob([bytes], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.volume = 0.6;
      audio.play().catch((e) => console.warn("[sound] SFX play failed:", e));
      audio.addEventListener("ended", () => URL.revokeObjectURL(url));
    } catch (err) {
      console.warn("[sound] SFX decode failed:", err);
    }
  }, []);

  const stopMusic = useCallback(() => {
    const ctx = ctxRef.current;
    const gain = gainRef.current;
    if (!ctx || !gain) return;
    gain.gain.linearRampToValueAtTime(0, ctx.currentTime + 2);
    nextStartRef.current = 0;
  }, []);

  return { initAudio, enqueueMusicChunk, playSfx, stopMusic };
}
