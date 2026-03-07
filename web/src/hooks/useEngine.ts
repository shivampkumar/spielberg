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
  waymo_ai: /waymo|the car|vehicle/i,
  tiktoker: /zara|tiktoker|tiktok/i,
  investor: /marcus|investor|chen/i,
  founder: /you |your |founder/i,
  narrator: /narrator/i,
};

function detectSpeaker(text: string): string | null {
  for (const [id, pattern] of Object.entries(CHARACTER_PATTERNS)) {
    if (pattern.test(text)) return id;
  }
  return null;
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

  const wsRef = useRef<WebSocket | null>(null);
  const onAudioRef = useRef<((base64: string) => void) | null>(null);
  const speakerTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const intentionalCloseRef = useRef(false);
  const reconnectTimerRef = useRef<NodeJS.Timeout | null>(null);

  const connect = useCallback(() => {
    const state = wsRef.current?.readyState;
    if (state === WebSocket.OPEN || state === WebSocket.CONNECTING) return;

    setConnectionState("connecting");
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
    wsRef.current = ws;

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

        case "transcript": {
          const text: string = msg.payload.text;
          const clean = text.replace(/\[SCENE:\w+\]/g, "").trim();
          if (clean) {
            setTranscript((prev) => {
              const last = prev[prev.length - 1];
              // Accumulate chunks into the current line, space-separated
              if (last !== undefined && !last.startsWith("▸")) {
                const joined = last + (last.endsWith(" ") ? "" : " ") + clean;
                // Break into a new line if current line gets too long
                if (joined.length > 200) {
                  return [...prev.slice(-4), clean];
                }
                return [...prev.slice(0, -1), joined];
              }
              return [...prev.slice(-4), clean];
            });

            // Detect who is speaking from the text
            const speaker = detectSpeaker(clean);
            if (speaker) {
              const portraitUrl = sceneMetadata?.portraitUrls[speaker] || null;
              setSpeakingCharacter({ characterId: speaker, portraitUrl });

              if (speakerTimeoutRef.current) clearTimeout(speakerTimeoutRef.current);
              speakerTimeoutRef.current = setTimeout(() => setSpeakingCharacter(null), 4000);
            }
          }
          break;
        }

        case "turn_complete": {
          setIsGeminiSpeaking(false);
          setIsUserTurn(true);
          // Start a fresh subtitle line after each AI turn
          setTranscript((prev) => {
            const last = prev[prev.length - 1];
            if (!last || last.startsWith("▸")) return prev;
            return [...prev.slice(-4), ""];
          });
          break;
        }

        case "scene_metadata":
          setSceneMetadata(msg.payload);
          break;

        case "scene_preload":
          // Fallback: if no pre-gen grid, use live-generated image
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

  // isGeminiSpeaking is cleared by turn_complete, not a timer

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
    connect,
    disconnect,
    sendAudioChunk,
    sendText,
    setAudioHandler,
  };
}
