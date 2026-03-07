import { useState, useCallback, useRef, useEffect } from "react";

export type MacroFuture = "pivot" | "viral" | "lawsuit" | "spin" | "honest" | "failure";

export interface SceneMetadata {
  sceneId: string;
  location: string;
  characters: Array<{ characterId: string; mood: string }>;
  gridUrl: string | null;
  cutsceneUrl: string | null;
  portraitUrls: Record<string, string>;
}

export interface SpeakingCharacter {
  characterId: string;
  portraitUrl: string | null;
}

type ConnectionState = "disconnected" | "connecting" | "connected" | "live";

// Only look at the first 60 characters — speaker announcements come at the start
const CHARACTER_PATTERNS: Record<string, RegExp> = {
  waymo_ai:  /^(the\s+)?waymo(\s+ai)?(\s+(speaks?|says?|:))?/i,
  tiktoker:  /^zara(\s+(speaks?|says?|shouts?|:))?/i,
  investor:  /^marcus(\s+(speaks?|says?|:))?/i,
};

function detectSpeaker(text: string): string | null {
  const head = text.slice(0, 60);
  for (const [id, pattern] of Object.entries(CHARACTER_PATTERNS)) {
    if (pattern.test(head)) return id;
  }
  return null;
}

export interface IntentFeedback {
  intent: string;
  target?: string;
  macroFuture: string;
}

export interface WorldStateUpdate {
  macroFutureWeights: Record<MacroFuture, number>;
  threatLevel: number;
  emotionalTemperature: number;
  turnNumber: number;
}

export function useEngine() {
  const [connectionState, setConnectionState] = useState<ConnectionState>("disconnected");
  const [timerMs, setTimerMs] = useState<number | null>(null);
  const [timerLabel, setTimerLabel] = useState("");
  const [transcript, setTranscript] = useState<string[]>([]);
  const [sceneMetadata, setSceneMetadata] = useState<SceneMetadata | null>(null);
  const [speakingCharacter, setSpeakingCharacter] = useState<SpeakingCharacter | null>(null);
  const [isGeminiSpeaking, setIsGeminiSpeaking] = useState(false);
  const [isUserTurn, setIsUserTurn] = useState(false);
  const [errorText, setErrorText] = useState("");
  const [intentFeedback, setIntentFeedback] = useState<IntentFeedback | null>(null);
  const [worldStateUpdate, setWorldStateUpdate] = useState<WorldStateUpdate | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const onAudioRef = useRef<((base64: string) => void) | null>(null);
  const onMusicChunkRef = useRef<((base64: string, sampleRate: number, channels: number, sequence: number) => void) | null>(null);
  const onTurnCompleteRef = useRef<(() => Promise<void>) | null>(null);
  const playbackInfoProviderRef = useRef<(() => { currentTime: number; scheduledUntil: number }) | null>(null);
  const transcriptQueueRef = useRef<{ text: string; arrivedAt: number }[]>([]);
  const releaseTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const speakerTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const intentionalCloseRef = useRef(false);
  const reconnectTimerRef = useRef<NodeJS.Timeout | null>(null);

  const renderTranscriptChunk = useCallback((clean: string) => {
    setTranscript((prev) => {
      const last = prev[prev.length - 1];
      if (last !== undefined && !last.startsWith("▸")) {
        const joined = last + (last.endsWith(" ") ? "" : " ") + clean;
        if (joined.length > 200) {
          return [...prev.slice(-4), clean];
        }
        return [...prev.slice(0, -1), joined];
      }
      return [...prev.slice(-4), clean];
    });

    const speaker = detectSpeaker(clean);
    if (speaker) {
      const portraitUrl = sceneMetadata?.portraitUrls[speaker] || null;
      setSpeakingCharacter({ characterId: speaker, portraitUrl });
      if (speakerTimeoutRef.current) clearTimeout(speakerTimeoutRef.current);
      speakerTimeoutRef.current = setTimeout(() => setSpeakingCharacter(null), 4000);
    }
  }, [sceneMetadata]);

  const flushTranscriptQueue = useCallback(() => {
    const queue = transcriptQueueRef.current;
    for (const item of queue) {
      renderTranscriptChunk(item.text);
    }
    transcriptQueueRef.current = [];
    if (releaseTimerRef.current) {
      clearInterval(releaseTimerRef.current);
      releaseTimerRef.current = null;
    }
  }, [renderTranscriptChunk]);

  const startReleaseLoop = useCallback(() => {
    if (releaseTimerRef.current) return;
    releaseTimerRef.current = setInterval(() => {
      const queue = transcriptQueueRef.current;
      if (queue.length === 0) {
        if (releaseTimerRef.current) {
          clearInterval(releaseTimerRef.current);
          releaseTimerRef.current = null;
        }
        return;
      }

      const info = playbackInfoProviderRef.current?.();
      if (!info || info.scheduledUntil === 0) {
        // No audio context / no audio playing — flush immediately
        flushTranscriptQueue();
        return;
      }

      const audioLead = info.scheduledUntil - info.currentTime;
      if (audioLead < 0.3 || queue.length === 0) {
        // Audio almost caught up — release all
        flushTranscriptQueue();
        return;
      }

      // Release one chunk
      const chunk = queue.shift()!;
      renderTranscriptChunk(chunk.text);
    }, 150);
  }, [renderTranscriptChunk, flushTranscriptQueue]);

  const connect = useCallback(() => {
    const state = wsRef.current?.readyState;
    if (state === WebSocket.OPEN || state === WebSocket.CONNECTING) return;

    setConnectionState("connecting");
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
    wsRef.current = ws;

    // Forward console.log/warn/error to server terminal
    const fwd = (level: "log" | "warn" | "error") => {
      const orig = console[level].bind(console);
      console[level] = (...args: unknown[]) => {
        orig(...args);
        const msg = args.map((a) => (typeof a === "object" ? JSON.stringify(a) : String(a))).join(" ");
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "log", payload: { level, msg } }));
        }
      };
    };
    fwd("log"); fwd("warn"); fwd("error");

    ws.onopen = () => {
      reconnectAttemptsRef.current = 0;
      setConnectionState("connected");
      ws.send(JSON.stringify({
        type: "start_session",
        payload: { storyId: "waymo-incident" },
      }));
    };

    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      switch (msg.type) {
        case "session_started":
          if (msg.payload.timerMs) setTimerMs(msg.payload.timerMs);
          break;

        case "live_ready":
          setConnectionState("live");
          break;

        case "audio_response":
          setIsGeminiSpeaking(true);
          setIsUserTurn(false);
          onAudioRef.current?.(msg.payload.audio);
          break;

        case "music_chunk":
          onMusicChunkRef.current?.(
            msg.payload.audio,
            msg.payload.sampleRate,
            msg.payload.channels,
            msg.payload.sequence,
          );
          break;

        case "transcript": {
          const text: string = msg.payload.text;
          let clean = text
            .replace(/\[SCENE:\w+\]/g, "")
            .replace(/\[SCENE UPDATE[^\]]*\]/gi, "")
            .replace(/\[NEW SCENE[^\]]*\]/gi, "")
            .trim();
          if (!clean) break;

          console.log(`[ai] ${clean}`);

          // Detect speaker from raw text before stripping
          const speaker = detectSpeaker(clean);

          // Strip model-emitted voice markers and speaker labels from subtitle display
          clean = clean
            // [AUDIO PROFILE: X] tags the model sometimes emits
            .replace(/\[AUDIO PROFILE:[^\]]*\]/gi, "")
            // **BOLD_NAME:** or *NAME:* markdown speaker labels
            .replace(/^\*{1,2}[\w\s]+\*{1,2}\s*:/g, "")
            // Plain "Name:" speaker prefixes at start of line
            .replace(/^(the\s+)?waymo(\s+ai)?(\s+speaks)?[:\s]*/i, "")
            .replace(/^zara[:\s]*/i, "")
            .replace(/^marcus[:\s]*/i, "")
            .replace(/^(the\s+)?investor[:\s]*/i, "")
            .replace(/^(the\s+)?tiktoker[:\s]*/i, "")
            .replace(/^narrator[:\s]*/i, "")
            .replace(/^(across the street[:\s]*|from the phone[:\s]*|from the car[:\s]*)/i, "")
            // Strip any remaining leading asterisks/markdown
            .replace(/^\*+/, "")
            .trim();

          if (clean) {
            const info = playbackInfoProviderRef.current?.();
            const hasAudio = info && info.scheduledUntil > 0;
            if (!hasAudio) {
              // No audio playing — render immediately (text-only fallback)
              renderTranscriptChunk(clean);
            } else {
              transcriptQueueRef.current.push({ text: clean, arrivedAt: Date.now() });
              startReleaseLoop();
            }
          }
          break;
        }

        case "turn_complete": {
          // Wait for queued audio to finish playing before signaling user's turn
          const onComplete = async () => {
            if (onTurnCompleteRef.current) {
              await onTurnCompleteRef.current();
            }
            // Flush any remaining buffered transcript chunks
            flushTranscriptQueue();
            setIsGeminiSpeaking(false);
            setIsUserTurn(true);
            // Start a fresh subtitle line after each AI turn
            setTranscript((prev) => {
              const last = prev[prev.length - 1];
              if (!last || last.startsWith("▸")) return prev;
              return [...prev.slice(-4), ""];
            });
          };
          onComplete();
          break;
        }

        case "scene_metadata":
          console.log(`[engine] scene_metadata:`, msg.payload.sceneId, `grid=${msg.payload.gridUrl}`, `cutscene=${msg.payload.cutsceneUrl}`, `portraits=${Object.keys(msg.payload.portraitUrls).length}`);
          setSceneMetadata(msg.payload);
          break;

        case "scene_preload":
          console.log(`[engine] scene_preload: ${msg.payload.sceneId} → ${msg.payload.imageUrl}`);
          setSceneMetadata((prev) => {
            if (!prev) return prev;
            if (prev.gridUrl) return prev;
            return { ...prev, gridUrl: msg.payload.imageUrl };
          });
          break;

        case "timer_update":
          setTimerMs(msg.payload.remainingMs);
          setTimerLabel(msg.payload.label);
          break;

        case "intent_feedback":
          console.log(`[story] Intent: ${msg.payload.intent} → ${msg.payload.macroFuture}`);
          setIntentFeedback(msg.payload);
          setTimeout(() => setIntentFeedback(null), 3000);
          break;

        case "world_state_update":
          setWorldStateUpdate(msg.payload);
          break;

        case "error":
          setErrorText(msg.payload.message);
          setTimeout(() => setErrorText(""), 5000);
          break;

        case "pong":
          break;
      }
    };

    ws.onclose = () => {
      setConnectionState("disconnected");
      if (!intentionalCloseRef.current && reconnectAttemptsRef.current < 5) {
        const delay = Math.min(1000 * Math.pow(2, reconnectAttemptsRef.current), 16000);
        reconnectAttemptsRef.current++;
        reconnectTimerRef.current = setTimeout(() => connect(), delay);
      }
    };
    ws.onerror = () => {
      // onclose will fire after onerror, reconnect is handled there
    };
  }, []);

  const disconnect = useCallback(() => {
    intentionalCloseRef.current = true;
    if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    wsRef.current?.close();
  }, []);

  const sendAudioChunk = useCallback((base64Pcm: string) => {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: "audio_chunk", payload: { audio: base64Pcm } }));
  }, []);

  const sendText = useCallback((text: string) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    setTranscript((prev) => [...prev.slice(-8), "▸ " + text]);
    wsRef.current.send(JSON.stringify({ type: "user_action", payload: { text } }));
  }, []);

  const setAudioHandler = useCallback((handler: ((base64: string) => void) | null) => {
    onAudioRef.current = handler;
  }, []);

  const setMusicHandler = useCallback(
    (handler: ((base64: string, sampleRate: number, channels: number, sequence: number) => void) | null) => {
      onMusicChunkRef.current = handler;
    },
    [],
  );

  const setTurnCompleteHandler = useCallback((handler: (() => Promise<void>) | null) => {
    onTurnCompleteRef.current = handler;
  }, []);

  const setPlaybackInfoProvider = useCallback((provider: (() => { currentTime: number; scheduledUntil: number }) | null) => {
    playbackInfoProviderRef.current = provider;
  }, []);

  // isGeminiSpeaking is cleared by turn_complete, not a timer

  useEffect(() => {
    const interval = setInterval(() => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: "ping" }));
      }
    }, 30000);
    return () => {
      clearInterval(interval);
      if (releaseTimerRef.current) clearInterval(releaseTimerRef.current);
    };
  }, []);

  return {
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
    disconnect,
    sendAudioChunk,
    sendText,
    setAudioHandler,
    setMusicHandler,
    setTurnCompleteHandler,
    setPlaybackInfoProvider,
  };
}
