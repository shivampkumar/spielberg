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

const CHARACTER_PATTERNS: Record<string, RegExp> = {
  waymo_ai:  /^[`*]*(the\s+)?waymo[\s_]?(ai)?[`*]*[:\s]/i,
  tiktoker:  /^[`*]*zara[`*]*[:\s]/i,
  investor:  /^[`*]*marcus[\s_]?(chen)?[`*]*[:\s]/i,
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
  const sceneMetadataRef = useRef<SceneMetadata | null>(null);
  const onAudioRef = useRef<((base64: string) => void) | null>(null);
  const onFlushAudioRef = useRef<(() => void) | null>(null);
  const onMusicChunkRef = useRef<((base64: string, sampleRate: number, channels: number, sequence: number) => void) | null>(null);
  const onTurnCompleteRef = useRef<(() => Promise<void>) | null>(null);
  const playbackInfoProviderRef = useRef<(() => { currentTime: number; scheduledUntil: number }) | null>(null);
  const speakerTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const intentionalCloseRef = useRef(false);
  const reconnectTimerRef = useRef<NodeJS.Timeout | null>(null);
  const speakerMutedRef = useRef(false);
  const aiAudioActiveRef = useRef(false);
  const aiAudioTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const renderTranscriptChunk = useCallback((clean: string, speakerHint: string | null) => {
    setTranscript((prev) => {
      const last = prev[prev.length - 1];
      if (last !== undefined && !last.startsWith("▸")) {
        const combined = last + (last.endsWith(" ") ? "" : " ") + clean;

        const parts: string[] = [];
        let remaining = combined;
        const pattern = /([.!?])\s+/g;
        let match;
        let lastIdx = 0;

        while ((match = pattern.exec(remaining)) !== null) {
          const sentence = remaining.slice(lastIdx, match.index + 1).trim();
          if (sentence) parts.push(sentence);
          lastIdx = match.index + match[0].length;
        }

        const tail = remaining.slice(lastIdx).trim();

        if (parts.length > 0) {
          const base = prev.slice(0, -1).slice(-8);
          return tail ? [...base, ...parts, tail] : [...base, ...parts, ""];
        }

        if (combined.length > 100) {
          const breakAt = combined.lastIndexOf(" ", 80);
          if (breakAt > 20) {
            return [...prev.slice(0, -1).slice(-8),
              combined.slice(0, breakAt).trim(),
              combined.slice(breakAt).trim()];
          }
        }

        return [...prev.slice(0, -1), combined];
      }
      return [...prev.slice(-8), clean];
    });

    if (speakerHint) {
      const portraitUrl = sceneMetadata?.portraitUrls[speakerHint] || null;
      setSpeakingCharacter({ characterId: speakerHint, portraitUrl });
      if (speakerTimeoutRef.current) clearTimeout(speakerTimeoutRef.current);
      speakerTimeoutRef.current = setTimeout(() => setSpeakingCharacter(null), 4000);
    }
  }, [sceneMetadata]);

  const connect = useCallback(() => {
    const state = wsRef.current?.readyState;
    if (state === WebSocket.OPEN || state === WebSocket.CONNECTING) return;

    setConnectionState("connecting");
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
    wsRef.current = ws;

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
          aiAudioActiveRef.current = true;
          if (aiAudioTimeoutRef.current) clearTimeout(aiAudioTimeoutRef.current);
          aiAudioTimeoutRef.current = setTimeout(() => {
            console.log("[engine] Echo gate auto-reset (15s timeout)");
            aiAudioActiveRef.current = false;
            setIsGeminiSpeaking(false);
            setIsUserTurn(true);
          }, 15000);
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

          // Detect speaker BEFORE stripping labels (the label IS the signal)
          const speakerHint = detectSpeaker(clean);

          // Strip model-emitted voice markers and speaker labels from subtitle display
          clean = clean
            .replace(/\[AUDIO PROFILE:[^\]]*\]/gi, "")
            .replace(/^`[^`]+`[:\s]*/g, "")
            .replace(/^\*+\s*/g, "")
            .replace(/\*+$/g, "")
            .replace(/^waymo[\s_]?ai[:\s]*/i, "")
            .replace(/^marcus[\s_]?chen[:\s]*/i, "")
            .replace(/^(the\s+)?waymo(\s+ai)?(\s+speaks)?[:\s]*/i, "")
            .replace(/^zara[:\s]*/i, "")
            .replace(/^marcus[:\s]*/i, "")
            .replace(/^(the\s+)?investor[:\s]*/i, "")
            .replace(/^(the\s+)?tiktoker[:\s]*/i, "")
            .replace(/^narrator[:\s]*/i, "")
            .replace(/^(across the street[:\s]*|from the phone[:\s]*|from the car[:\s]*)/i, "")
            .replace(/^\*+/, "")
            .trim();

          if (clean) {
            renderTranscriptChunk(clean, speakerHint);
          }
          break;
        }

        case "interrupted": {
          console.log(`[engine] interrupted — flushing audio, user is speaking`);
          aiAudioActiveRef.current = false;
          if (aiAudioTimeoutRef.current) clearTimeout(aiAudioTimeoutRef.current);
          setIsGeminiSpeaking(false);
          setIsUserTurn(true);
          onFlushAudioRef.current?.();
          break;
        }

        case "turn_complete": {
          aiAudioActiveRef.current = false;
          if (aiAudioTimeoutRef.current) clearTimeout(aiAudioTimeoutRef.current);
          const onComplete = async () => {
            if (onTurnCompleteRef.current) {
              await onTurnCompleteRef.current();
            }
            setIsGeminiSpeaking(false);
            setTranscript((prev) => {
              const last = prev[prev.length - 1];
              if (!last || last.startsWith("▸")) return prev;
              return [...prev.slice(-6), ""];
            });
          };
          onComplete();
          break;
        }

        case "your_turn":
          setIsUserTurn(true);
          break;

        case "scene_metadata":
          console.log(`[engine] scene_metadata:`, msg.payload.sceneId, `grid=${msg.payload.gridUrl}`, `cutscene=${msg.payload.cutsceneUrl}`, `portraits=${Object.keys(msg.payload.portraitUrls).length}`);
          sceneMetadataRef.current = msg.payload;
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

        case "speaker_update": {
          const charId: string = msg.payload.characterId;
          const portraitUrl = sceneMetadataRef.current?.portraitUrls[charId] || null;
          setSpeakingCharacter({ characterId: charId, portraitUrl });
          if (speakerTimeoutRef.current) clearTimeout(speakerTimeoutRef.current);
          speakerTimeoutRef.current = setTimeout(() => setSpeakingCharacter(null), 6000);
          break;
        }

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
    ws.onerror = () => {};
  }, []);

  const disconnect = useCallback(() => {
    intentionalCloseRef.current = true;
    if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    wsRef.current?.close();
  }, []);

  const sendAudioChunk = useCallback((base64Pcm: string) => {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    // Hard echo gate: suppress mic while AI audio is active (prevents speaker→mic feedback).
    // Bypass when speakers are muted since no echo is possible.
    if (aiAudioActiveRef.current && !speakerMutedRef.current) return;
    wsRef.current.send(JSON.stringify({ type: "audio_chunk", payload: { audio: base64Pcm } }));
  }, []);

  const sendText = useCallback((text: string) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    if (!isUserTurn) return;
    setIsUserTurn(false);
    setTranscript((prev) => [...prev.slice(-8), "▸ " + text]);
    wsRef.current.send(JSON.stringify({ type: "user_action", payload: { text } }));
  }, [isUserTurn]);

  const setAudioHandler = useCallback((handler: ((base64: string) => void) | null) => {
    onAudioRef.current = handler;
  }, []);

  const setFlushAudioHandler = useCallback((handler: (() => void) | null) => {
    onFlushAudioRef.current = handler;
  }, []);

  const setSpeakerMuted = useCallback((muted: boolean) => {
    speakerMutedRef.current = muted;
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

  useEffect(() => {
    const interval = setInterval(() => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: "ping" }));
      }
    }, 30000);
    return () => clearInterval(interval);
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
    setFlushAudioHandler,
    setSpeakerMuted,
    setMusicHandler,
    setTurnCompleteHandler,
    setPlaybackInfoProvider,
  };
}
