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
    transcript,
    sceneMetadata,
    speakingCharacter,
    isGeminiSpeaking,
    isUserTurn,
    errorText,
    intentFeedback,
    connect,
    sendAudioChunk,
    sendText,
    setAudioHandler,
    setFlushAudioHandler,
    setSpeakerMuted,
    setMusicHandler,
    setTurnCompleteHandler,
    setPlaybackInfoProvider,
  } = useEngine();

  const { playPcmChunk, ensureContext, waitForPlaybackEnd, getPlaybackInfo, flushAudio, isMuted, toggleMute } = useAudioPlayback();
  const { isMicOn, startMic } = useAudioStream(sendAudioChunk);
  const { initAudio, enqueueMusicChunk, stopMusic } = useSoundEngine();

  // Wire audio playback
  useEffect(() => {
    setAudioHandler((base64) => playPcmChunk(base64));
    return () => setAudioHandler(null);
  }, [setAudioHandler, playPcmChunk]);

  // Wire audio flush (for interruptions)
  useEffect(() => {
    setFlushAudioHandler(() => flushAudio());
    return () => setFlushAudioHandler(null);
  }, [setFlushAudioHandler, flushAudio]);

  // Sync mute state to engine (controls echo gate bypass)
  useEffect(() => {
    setSpeakerMuted(isMuted);
  }, [isMuted, setSpeakerMuted]);

  // Wire music
  useEffect(() => {
    setMusicHandler((base64, sampleRate, channels, sequence) =>
      enqueueMusicChunk(base64, sampleRate, channels, sequence),
    );
    return () => {
      setMusicHandler(null);
      stopMusic();
    };
  }, [setMusicHandler, enqueueMusicChunk, stopMusic]);

  // Wire turn complete
  useEffect(() => {
    setTurnCompleteHandler(() => waitForPlaybackEnd());
    return () => setTurnCompleteHandler(null);
  }, [setTurnCompleteHandler, waitForPlaybackEnd]);

  // Wire playback info
  useEffect(() => {
    setPlaybackInfoProvider(() => getPlaybackInfo());
    return () => setPlaybackInfoProvider(null);
  }, [setPlaybackInfoProvider, getPlaybackInfo]);

  // Auto-restart mic if it stops during a live session
  // (permission already granted from initial handleStart gesture)
  useEffect(() => {
    if (connectionState === "live" && !isMicOn) {
      const timer = setTimeout(() => {
        console.log("[mic] Auto-restarting (stopped during live session)");
        startMic();
      }, 800);
      return () => clearTimeout(timer);
    }
  }, [connectionState, isMicOn, startMic]);

  // Start button: mic + connect in user gesture context
  const handleStart = useCallback(async () => {
    ensureContext();
    initAudio();
    await startMic();
    connect();
  }, [ensureContext, initAudio, startMic, connect]);

  const handleTextSubmit = useCallback(
    (e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const input = e.currentTarget.querySelector("input") as HTMLInputElement;
      if (input.value.trim()) {
        sendText(input.value.trim());
        input.value = "";
      }
    },
    [sendText],
  );

  // Current speaker name for the dialogue box
  const speakerName = speakingCharacter
    ? CHAR_NAMES[speakingCharacter.characterId] || speakingCharacter.characterId.toUpperCase()
    : null;

  // Latest dialogue line
  const currentLine = transcript.length > 0 ? transcript[transcript.length - 1] : "";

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

  // ─── Live: Visual Novel Layout ──────────────────────────────────
  return (
    <div className="immersive">
      {/* Layer 0: Scene background */}
      <div className="scene-visual-layer">
        <CinematicPlayer
          gridUrl={sceneMetadata?.gridUrl || null}
          cutsceneUrl={sceneMetadata?.cutsceneUrl || null}
          sceneId={sceneMetadata?.sceneId || "street_impact"}
          location={sceneMetadata?.location || ""}
        />
      </div>

      {/* HUD: Timer */}
      {timerMs !== null && (
        <div className="live-timer">
          <span className="live-timer-value">{formatTimer(timerMs)}</span>
        </div>
      )}

      {/* HUD: Intent feedback */}
      {intentFeedback && (
        <div className="intent-feedback" style={{ borderColor: MACRO_COLORS[intentFeedback.macroFuture] || "var(--accent)" }}>
          <span className="intent-feedback-action">{INTENT_LABELS[intentFeedback.intent] || intentFeedback.intent}</span>
          <span className="intent-feedback-arrow">&rarr;</span>
          <span className="intent-feedback-future" style={{ color: MACRO_COLORS[intentFeedback.macroFuture] || "var(--accent)" }}>
            {intentFeedback.macroFuture.toUpperCase()}
          </span>
        </div>
      )}

      {/* Layer 1: Character portrait (large, centered) */}
      <div className="vn-character-layer">
        {speakingCharacter && speakingCharacter.portraitUrl && !isUserTurn && (
          <div className="vn-character" key={speakingCharacter.characterId}>
            <img
              src={speakingCharacter.portraitUrl}
              alt={speakerName || ""}
              className="vn-character-img"
            />
          </div>
        )}
      </div>

      {/* Layer 2: Dialogue box */}
      <div className="vn-dialogue-box">
        {isUserTurn && !isGeminiSpeaking ? (
          <div className="vn-dialogue-your-turn">
            <div className="vn-dialogue-your-turn-pulse" />
            <span className="vn-dialogue-your-turn-text">LISTENING</span>
          </div>
        ) : (
          <>
            {speakerName && (
              <div className="vn-dialogue-speaker">{speakerName}</div>
            )}
            <div className="vn-dialogue-text">{currentLine}</div>
          </>
        )}

        {/* Previous lines (faded, last 2 sentences) */}
        {transcript.length > 1 && (
          <div className="vn-dialogue-history">
            {transcript.slice(-3, -1).filter(l => l && !l.startsWith("▸")).map((line, i) => (
              <p key={i} className="vn-dialogue-history-line">
                {line.length > 120 ? line.slice(0, 117) + "..." : line}
              </p>
            ))}
          </div>
        )}
      </div>

      {/* Layer 3: Controls */}
      <div className="vn-controls">
        <button
          className={`vn-mic ${isMicOn ? "vn-mic--on" : ""} ${isGeminiSpeaking ? "vn-mic--listening" : ""} ${isUserTurn ? "vn-mic--your-turn" : ""}`}
          onClick={() => { if (!isMicOn) startMic(); }}
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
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
        </button>

        <button
          className={`vn-speaker ${isMuted ? "vn-speaker--muted" : ""}`}
          onClick={toggleMute}
          title={isMuted ? "Unmute AI voice" : "Mute AI voice"}
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            {isMuted ? (
              <>
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <line x1="23" y1="9" x2="17" y2="15" />
                <line x1="17" y1="9" x2="23" y2="15" />
              </>
            ) : (
              <>
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
              </>
            )}
          </svg>
        </button>

        <form className="vn-text-input" onSubmit={handleTextSubmit}>
          <input type="text" placeholder="Or type here..." className="vn-text-field" />
        </form>
      </div>

      {/* Error */}
      {errorText && <div className="live-error">{errorText}</div>}
    </div>
  );
}
