import { useEffect, useCallback } from "react";
import { useEngine } from "./hooks/useEngine";
import { useAudioStream, useAudioPlayback } from "./hooks/useAudioStream";
import { useSoundEngine } from "./hooks/useSoundEngine";
import { CinematicPlayer } from "./components/CinematicPlayer";

function formatTimer(ms: number): string {
  const totalSeconds = Math.ceil(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

const CHAR_NAMES: Record<string, string> = {
  waymo_ai: "WAYMO",
  tiktoker: "ZARA",
  investor: "MARCUS",
  founder: "YOU",
};

const INTENT_LABELS: Record<string, string> = {
  advance: "Moving forward",
  inspect: "Investigating",
  talk: "Talking",
  help: "Helping",
  attack: "Attacking",
  evade: "Evading",
  wait: "Waiting",
  joke: "Joking around",
  flirt: "Flirting",
  use_object: "Using an object",
  break_scene: "Breaking the scene",
  confront: "Confronting",
  deceive: "Deceiving",
  surrender: "Giving up",
  investigate: "Investigating",
};

const MACRO_COLORS: Record<string, string> = {
  pivot: "var(--accent)",
  viral: "#448AFF",
  lawsuit: "#FF1744",
  spin: "#69F0AE",
  honest: "#FFFFFF",
  failure: "#616161",
};

export default function App() {
  const {
    connectionState,
    timerMs,
    timerLabel,
    transcript,
    sceneMetadata,
    speakingCharacter,
    isGeminiSpeaking,
    isUserTurn,
    errorText,
    intentFeedback,
    worldStateUpdate,
    connect,
    sendAudioChunk,
    sendText,
    setAudioHandler,
    setMusicHandler,
    setTurnCompleteHandler,
    setPlaybackInfoProvider,
  } = useEngine();

  const { playPcmChunk, ensureContext, waitForPlaybackEnd, getPlaybackInfo } = useAudioPlayback();
  const { isMicOn, toggleMic } = useAudioStream(sendAudioChunk);
  const { initAudio, enqueueMusicChunk, stopMusic } = useSoundEngine();

  useEffect(() => {
    setAudioHandler((base64) => playPcmChunk(base64));
    return () => setAudioHandler(null);
  }, [setAudioHandler, playPcmChunk]);

  useEffect(() => {
    setMusicHandler((base64, sampleRate, channels, sequence) =>
      enqueueMusicChunk(base64, sampleRate, channels, sequence),
    );
    return () => {
      setMusicHandler(null);
      stopMusic();
    };
  }, [setMusicHandler, enqueueMusicChunk, stopMusic]);

  useEffect(() => {
    setTurnCompleteHandler(() => waitForPlaybackEnd());
    return () => setTurnCompleteHandler(null);
  }, [setTurnCompleteHandler, waitForPlaybackEnd]);

  useEffect(() => {
    setPlaybackInfoProvider(() => getPlaybackInfo());
    return () => setPlaybackInfoProvider(null);
  }, [setPlaybackInfoProvider, getPlaybackInfo]);

  const handleStart = useCallback(() => {
    ensureContext();
    initAudio();
    connect();
  }, [ensureContext, initAudio, connect]);

  useEffect(() => {
    if (connectionState === "live" && !isMicOn) {
      toggleMic();
    }
  }, [connectionState]);

  // ─── Splash ─────────────────────────────────────────────────────
  if (connectionState === "disconnected") {
    return (
      <div className="immersive immersive--splash">
        <div className="splash-content">
          <div className="splash-badge">A LIVE AI EXPERIENCE</div>
          <h1 className="splash-title">SERIES<br />A-CCIDENT</h1>
          <p className="splash-subtitle">3 minutes. 1 Waymo. 0 runway.</p>
          <p className="splash-desc">
            You are a startup founder. A self-driving car just hit you mid-pitch.
            Your phone is still recording. The TikToker is filming.
            <strong> Speak to interact. The AI plays every character live.</strong>
          </p>
          <button className="splash-go" onClick={handleStart}>
            <span>START</span>
          </button>
          <p className="splash-note">Requires microphone access</p>
        </div>
      </div>
    );
  }

  // ─── Loading ────────────────────────────────────────────────────
  if (connectionState === "connecting" || connectionState === "connected") {
    return (
      <div className="immersive immersive--loading">
        <div className="loading-pulse" />
        <p className="loading-text">Connecting to the scene...</p>
      </div>
    );
  }

  // ─── Live ───────────────────────────────────────────────────────
  return (
    <div className="immersive">
      {/* Layer 1: Scene visuals (grid animation + cutscene video) */}
      <div className="scene-visual-layer">
        <CinematicPlayer
          gridUrl={sceneMetadata?.gridUrl || null}
          cutsceneUrl={sceneMetadata?.cutsceneUrl || null}
          sceneId={sceneMetadata?.sceneId || "street_impact"}
          location={sceneMetadata?.location || ""}
        />
      </div>

      {/* Layer 2: Timer — elapsed time display */}
      {timerMs !== null && (
        <div className="live-timer">
          {timerLabel && <span className="live-timer-label">{timerLabel}</span>}
          <span className="live-timer-value">{formatTimer(timerMs)}</span>
        </div>
      )}

      {/* Intent feedback overlay */}
      {intentFeedback && (
        <div className="intent-feedback" style={{ borderColor: MACRO_COLORS[intentFeedback.macroFuture] || "var(--accent)" }}>
          <span className="intent-feedback-action">{INTENT_LABELS[intentFeedback.intent] || intentFeedback.intent}</span>
          <span className="intent-feedback-arrow">→</span>
          <span className="intent-feedback-future" style={{ color: MACRO_COLORS[intentFeedback.macroFuture] || "var(--accent)" }}>
            {intentFeedback.macroFuture.toUpperCase()}
          </span>
        </div>
      )}

      {/* Layer 3: Turn indicator + Character portrait + subtitles */}
      <div className="live-dialogue-area">
        {/* Turn indicator */}
        {isUserTurn && (
          <div className="turn-indicator">
            <div className="turn-indicator-pulse" />
            <span className="turn-indicator-text">YOUR TURN — SPEAK</span>
          </div>
        )}

        {/* Character portrait */}
        {speakingCharacter && speakingCharacter.portraitUrl && (
          <div className="char-portrait">
            <img
              src={speakingCharacter.portraitUrl}
              alt={CHAR_NAMES[speakingCharacter.characterId] || ""}
              className="char-portrait-img"
            />
            <span className="char-portrait-name">
              {CHAR_NAMES[speakingCharacter.characterId] || speakingCharacter.characterId}
            </span>
          </div>
        )}

        {/* Subtitles */}
        <div className="live-subtitles">
          {transcript.slice(-3).map((line, i) => (
            <p
              key={i}
              className={`subtitle-line ${i === transcript.slice(-3).length - 1 ? "subtitle-line--current" : "subtitle-line--faded"}`}
            >
              {line}
            </p>
          ))}
        </div>
      </div>

      {/* Layer 4: Controls */}
      <div className="live-controls">
        <button
          className={`live-mic ${isMicOn ? "live-mic--on" : ""} ${isGeminiSpeaking ? "live-mic--listening" : ""} ${isUserTurn ? "live-mic--your-turn" : ""}`}
          onClick={toggleMic}
        >
          <div className="mic-rings">
            {isGeminiSpeaking && <div className="mic-ring mic-ring--1" />}
            {isGeminiSpeaking && <div className="mic-ring mic-ring--2" />}
          </div>
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            {isMicOn ? (
              <>
                <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
                <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                <line x1="12" y1="19" x2="12" y2="23" />
              </>
            ) : (
              <>
                <line x1="1" y1="1" x2="23" y2="23" />
                <path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6" />
                <path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2c0 .76-.13 1.48-.35 2.17" />
                <line x1="12" y1="19" x2="12" y2="23" />
              </>
            )}
          </svg>
          <span className="mic-label">
            {isMicOn ? (isGeminiSpeaking ? "Listening..." : isUserTurn ? "Speak now" : "Speak") : "Mic Off"}
          </span>
        </button>

        <form
          className="live-text-input"
          onSubmit={(e) => {
            e.preventDefault();
            const input = e.currentTarget.querySelector("input") as HTMLInputElement;
            if (input.value.trim()) {
              sendText(input.value.trim());
              input.value = "";
            }
          }}
        >
          <input type="text" placeholder="Or type here..." className="live-text-field" />
        </form>
      </div>

      {/* Error */}
      {errorText && <div className="live-error">{errorText}</div>}
    </div>
  );
}
