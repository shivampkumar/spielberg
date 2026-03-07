import { useState, useCallback, useRef, useEffect } from "react";
import { useSoundEngine } from "./useSoundEngine.js";

export type MacroFuture = "pivot" | "viral" | "lawsuit" | "spin" | "honest" | "failure";

export interface SceneCharacter {
  characterId: string;
  mood: string;
  action: string;
  dialogue?: string;
}

export interface WorldState {
  sessionId: string;
  currentSceneId: string;
  turnNumber: number;
  macroFutureWeights: Record<MacroFuture, number>;
  threatLevel: number;
  emotionalTemperature: number;
}

export interface SceneUpdate {
  sceneId: string;
  tier: string;
  imageUrl: string | null;
  narration: string;
  dialogue: SceneCharacter[];
  transition: "cut" | "fade" | "dissolve" | "whip_pan" | "zoom";
  durationMs: number;
  worldState: Partial<WorldState>;
}

type ConnectionState = "disconnected" | "connecting" | "connected";

export interface AmbientEvent {
  characterId: string;
  text: string;
  id: number;
}

export function useEngine() {
  const [connectionState, setConnectionState] = useState<ConnectionState>("disconnected");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [currentScene, setCurrentScene] = useState<SceneUpdate | null>(null);
  const [worldState, setWorldState] = useState<WorldState | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [sceneHistory, setSceneHistory] = useState<SceneUpdate[]>([]);
  const [timerMs, setTimerMs] = useState<number | null>(null);
  const [timerLabel, setTimerLabel] = useState("");
  const [ambientEvents, setAmbientEvents] = useState<AmbientEvent[]>([]);
  const [reaction, setReaction] = useState<{ expression: string; emotion: string } | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const onVoiceAudioRef = useRef<((audio: string, mime: string) => void) | null>(null);
  const ambientIdRef = useRef(0);

  const { initAudio, enqueueMusicChunk, playSfx, stopMusic } = useSoundEngine();

  const connect = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) return;

    setConnectionState("connecting");
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
    wsRef.current = ws;

    ws.onopen = () => {
      setConnectionState("connected");
      initAudio();
      ws.send(JSON.stringify({
        type: "start_session",
        payload: { storyId: "noir-detective" },
      }));
    };

    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);

      switch (msg.type) {
        case "session_started":
          setSessionId(msg.payload.sessionId);
          setWorldState(msg.payload.worldState);
          if (msg.payload.timerMs) setTimerMs(msg.payload.timerMs);
          setStatusText("Setting the scene...");
          break;

        case "scene_update":
          setCurrentScene(msg.payload);
          setSceneHistory((prev) => [...prev, msg.payload]);
          if (msg.payload.worldState) {
            setWorldState((prev) => prev ? { ...prev, ...msg.payload.worldState } : msg.payload.worldState);
          }
          setIsProcessing(false);
          setStatusText("");
          break;

        case "scene_preload":
          setCurrentScene((prev) => {
            if (prev && prev.sceneId === msg.payload.sceneId) {
              return { ...prev, imageUrl: msg.payload.imageUrl };
            }
            return prev;
          });
          break;

        case "voice_audio":
          onVoiceAudioRef.current?.(msg.payload.audio, msg.payload.mimeType);
          break;

        case "ambient_event": {
          const eid = ++ambientIdRef.current;
          const event: AmbientEvent = { characterId: msg.payload.characterId, text: msg.payload.text, id: eid };
          setAmbientEvents((prev) => [...prev.slice(-4), event]);
          if (msg.payload.voiceAudio) {
            onVoiceAudioRef.current?.(msg.payload.voiceAudio, msg.payload.mimeType || "audio/mpeg");
          }
          setTimeout(() => {
            setAmbientEvents((prev) => prev.filter((e) => e.id !== eid));
          }, 8000);
          break;
        }

        case "timer_update":
          setTimerMs(msg.payload.remainingMs);
          setTimerLabel(msg.payload.label);
          break;

        case "reaction_detected":
          setReaction({ expression: msg.payload.expression, emotion: msg.payload.emotion });
          setTimeout(() => setReaction(null), 3000);
          break;

        case "narration":
          setStatusText(msg.payload.text);
          break;

        case "generation_status":
          if (msg.payload.status === "transcribing") {
            setStatusText("Hearing your words...");
          } else if (msg.payload.status === "classifying") {
            setStatusText("The director considers your move...");
          }
          break;

        case "error":
          setStatusText(`Error: ${msg.payload.message}`);
          setIsProcessing(false);
          break;

        case "sound_music":
          console.log("[ws] Received sound_music chunk");
          enqueueMusicChunk(msg.payload.chunk, msg.payload.sampleRate, msg.payload.channels, msg.payload.sequence);
          break;

        case "sound_sfx":
          console.log("[ws] Received sound_sfx:", msg.payload);
          playSfx(msg.payload.audio, msg.payload.mimeType);
          break;

        case "pong":
          break;
      }
    };

    ws.onclose = () => {
      setConnectionState("disconnected");
      setStatusText("Connection lost. Refresh to reconnect.");
      stopMusic();
    };

    ws.onerror = () => {
      setConnectionState("disconnected");
    };
  }, []);

  const sendAction = useCallback((text: string) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    if (isProcessing) return;

    setIsProcessing(true);
    setStatusText("Processing...");

    wsRef.current.send(JSON.stringify({
      type: "user_action",
      payload: { text },
    }));
  }, [isProcessing]);

  const sendVoiceInput = useCallback((audioBase64: string, mimeType: string = "audio/webm") => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    if (isProcessing) return;

    setIsProcessing(true);
    setStatusText("Listening to your voice...");

    wsRef.current.send(JSON.stringify({
      type: "voice_input",
      payload: { audio: audioBase64, mimeType },
    }));
  }, [isProcessing]);

  const setVoiceHandler = useCallback((handler: ((audio: string, mime: string) => void) | null) => {
    onVoiceAudioRef.current = handler;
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
    sessionId,
    currentScene,
    worldState,
    isProcessing,
    statusText,
    sceneHistory,
    connect,
    sendAction,
    sendVoiceInput,
    setVoiceHandler,
    timerMs,
    timerLabel,
    ambientEvents,
    reaction,
  };
}
