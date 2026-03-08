import express from "express";
import { createServer } from "http";
import { WebSocketServer, WebSocket } from "ws";
import cors from "cors";
import { readFileSync, existsSync } from "fs";
import { resolve } from "path";
import { config } from "./config.js";
import { getAssetStats, requestSceneAssets, getSceneImage, precomputeBranches } from "./services/asset-pipeline.js";
import {
  getScene,
  createInitialWorldState,
  resolveTransition,
  updateWorldState,
  getSceneAmbientEvents,
  getCharacterName,
} from "./services/story-engine.js";
import { classifyUserInput } from "./services/intent-classifier.js";
import { GeminiLiveSession } from "./services/live-api.js";
import { LyriaSession } from "./services/lyria.js";
import type { ClientMessage, ServerMessage, WorldState } from "../../shared/src/types.js";

const ROOT = resolve(import.meta.dirname, "../..");
const ASSETS_DIR = resolve(ROOT, "data/assets");

const app = express();
app.use(cors());
app.use(express.json());

app.use("/assets", express.static(ASSETS_DIR));

const server = createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });

// ─── Manifest ──────────────────────────────────────────────────────

interface ManifestEntry {
  sceneId?: string;
  characterId?: string;
  mood?: string;
  type: "grid" | "portrait" | "cutscene";
  path: string;
  available: boolean;
}

interface Manifest {
  generatedAt: string;
  entries: ManifestEntry[];
}

let manifest: Manifest | null = null;

function loadManifest() {
  const manifestPath = resolve(ASSETS_DIR, "manifest.json");
  if (existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf-8"));
      const available = manifest!.entries.filter((e) => e.available).length;
      const grids = manifest!.entries.filter((e) => e.type === "grid" && e.available).length;
      const portraits = manifest!.entries.filter((e) => e.type === "portrait" && e.available).length;
      const cutscenes = manifest!.entries.filter((e) => e.type === "cutscene" && e.available).length;
      console.log(`[assets] Manifest loaded: ${available} assets (${grids} grids, ${portraits} portraits, ${cutscenes} cutscenes)`);
    } catch {
      console.warn("[assets] Failed to parse manifest.json");
    }
  } else {
    console.warn("[assets] No manifest.json found — run 'npm run pregenerate' first");
  }
}

function getSceneAssetUrls(sceneId: string): { gridUrl: string | null; cutsceneUrl: string | null } {
  if (!manifest) return { gridUrl: null, cutsceneUrl: null };

  const grid = manifest.entries.find((e) => e.type === "grid" && e.sceneId === sceneId && e.available);
  const cutscene = manifest.entries.find((e) => e.type === "cutscene" && e.sceneId === sceneId && e.available);

  return {
    gridUrl: grid ? `/assets/${grid.path}` : null,
    cutsceneUrl: cutscene ? `/assets/${cutscene.path}` : null,
  };
}

function getPortraitUrls(sceneId: string): Record<string, string> {
  if (!manifest) return {};
  const scene = getScene(sceneId);
  if (!scene) return {};

  const urls: Record<string, string> = {};
  for (const char of scene.characters) {
    const portrait = manifest.entries.find(
      (e) => e.type === "portrait" && e.characterId === char.characterId && e.mood === char.mood && e.available,
    );
    if (portrait) {
      urls[char.characterId] = `/assets/${portrait.path}`;
    }
  }
  return urls;
}

// ─── WebSocket ─────────────────────────────────────────────────────

function send(ws: WebSocket, msg: ServerMessage) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

// ─── Connection State ───────────────────────────────────────────────

interface ConnectionState {
  live: GeminiLiveSession | null;
  lyria: LyriaSession | null;
  worldState: WorldState;
  userSpeechBuffer: string;
  turnsInScene: number;
  classifying: boolean;
  timerStart: number | null;
  timerInterval: NodeJS.Timeout | null;
  ambientQueue: Array<{ characterId: string; text: string }>;
  imagePollers: NodeJS.Timeout[];
  lastSceneId: string;
  turnPhase: "ai" | "user";
  aiTurnCount: number;
  userTurnTimer: NodeJS.Timeout | null;
  autoContinueTimer: NodeJS.Timeout | null;
  userSpokeRecently: boolean;
  audioChunkCount: number;
  micGateOpenAt: number;
  aiStuckTimer: NodeJS.Timeout | null;
}

function sendSceneMetadata(ws: WebSocket, sceneId: string) {
  const scene = getScene(sceneId);
  if (!scene) {
    console.warn(`[assets] No scene found for '${sceneId}'`);
    return;
  }

  const { gridUrl, cutsceneUrl } = getSceneAssetUrls(sceneId);
  const portraitUrls = getPortraitUrls(sceneId);

  console.log(`[assets] Scene '${sceneId}': grid=${gridUrl || "NONE"}, cutscene=${cutsceneUrl || "NONE"}, portraits=${Object.keys(portraitUrls).length}`);

  send(ws, {
    type: "scene_metadata",
    payload: {
      sceneId,
      location: scene.location,
      characters: scene.characters.map((c) => ({ characterId: c.characterId, mood: c.mood })),
      gridUrl,
      cutsceneUrl,
      portraitUrls,
    },
  });
}

wss.on("connection", (ws) => {
  const sessionId = "live-" + Date.now();
  const state: ConnectionState = {
    live: null,
    lyria: null,
    worldState: createInitialWorldState(sessionId),
    userSpeechBuffer: "",
    turnsInScene: 0,
    classifying: false,
    timerStart: null,
    timerInterval: null,
    ambientQueue: [],
    imagePollers: [],
    lastSceneId: "street_impact",
    turnPhase: "ai",
    aiTurnCount: 0,
    userTurnTimer: null,
    autoContinueTimer: null,
    userSpokeRecently: false,
    audioChunkCount: 0,
    micGateOpenAt: Infinity,
    aiStuckTimer: null,
  };
  console.log("[ws] Client connected");

  function cleanup() {
    state.live?.disconnect();
    state.lyria?.close();
    if (state.timerInterval) clearInterval(state.timerInterval);
    if (state.userTurnTimer) clearTimeout(state.userTurnTimer);
    if (state.autoContinueTimer) clearTimeout(state.autoContinueTimer);
    if (state.aiStuckTimer) clearTimeout(state.aiStuckTimer);
    state.imagePollers.forEach(clearTimeout);
  }

  function resetAiStuckTimer() {
    if (state.aiStuckTimer) clearTimeout(state.aiStuckTimer);
    state.aiStuckTimer = setTimeout(() => {
      if (state.turnPhase !== "ai") return;
      console.log("[turn] AI stuck (10s no events) — forcing turn complete");
      send(ws, { type: "turn_complete", payload: {} });
      giveUserTurn();
    }, 10000);
  }

  function clearAiStuckTimer() {
    if (state.aiStuckTimer) {
      clearTimeout(state.aiStuckTimer);
      state.aiStuckTimer = null;
    }
  }

  function cancelAutoContinue() {
    if (state.autoContinueTimer) {
      clearTimeout(state.autoContinueTimer);
      state.autoContinueTimer = null;
    }
  }

  function scheduleAutoContinue() {
    cancelAutoContinue();
    state.autoContinueTimer = setTimeout(() => {
      if (!state.live?.isConnected || ws.readyState !== WebSocket.OPEN) return;
      console.log("[ws] Auto-continuing story...");
      state.live.sendText("Continue the story. Keep narrating and having characters interact. Don't wait for the founder to speak.");
    }, 5000);
  }

  function startTimer() {
    state.timerStart = Date.now();

    state.timerInterval = setInterval(() => {
      if (!state.timerStart || ws.readyState !== WebSocket.OPEN) return;
      const elapsed = Date.now() - state.timerStart;
      const remaining = Math.max(0, config.timer.totalMs - elapsed);
      send(ws, { type: "timer_update", payload: { remainingMs: remaining, label: "" } });
    }, 1000);
  }

  // ─── Ambient Event Queue (sequential, not timer-based) ───────────

  function loadAmbientQueue(sceneId: string) {
    const events = getSceneAmbientEvents(sceneId);
    state.ambientQueue = events.map((evt) => ({
      characterId: evt.characterId,
      text: evt.text,
    }));
    console.log(`[ambient] Loaded ${state.ambientQueue.length} ambient events for ${sceneId}`);
  }

  // ─── Turn Management ─────────────────────────────────────────────

  function handleGeminiTurnComplete() {
    const userText = state.userSpeechBuffer.trim();
    state.userSpeechBuffer = "";

    // Only count as real speech if there are at least 3 word characters
    const meaningful = userText.replace(/[^a-zA-Z]/g, "").length >= 3;
    if (userText && meaningful) {
      console.log(`[turn] User said: "${userText.slice(0, 100)}"`);
      state.turnsInScene++;
      classifyAndTransition(userText);
      return;
    }

    state.aiTurnCount++;
    console.log(`[turn] AI turn #${state.aiTurnCount} complete — giving user turn`);
    giveUserTurn();
  }

  function sendNextAmbient() {
    if (state.ambientQueue.length === 0) return;
    const next = state.ambientQueue.shift()!;
    const name = getCharacterName(next.characterId);
    send(ws, { type: "speaker_update", payload: { characterId: next.characterId } });
    state.live?.sendText(`[${name} interjects: "${next.text}" — voice as ${next.characterId}, one line only, then stop.]`);
    console.log(`[ambient] → ${next.characterId}: "${next.text}"`);
  }

  function giveUserTurn() {
    state.turnPhase = "user";
    send(ws, { type: "turn_complete", payload: {} });
    send(ws, { type: "your_turn", payload: {} });
    console.log("[turn] === USER'S TURN ===");

    if (state.userTurnTimer) clearTimeout(state.userTurnTimer);
    state.userTurnTimer = setTimeout(() => {
      if (state.turnPhase !== "user") return;
      console.log("[turn] User timeout (20s) — nudging story forward");
      state.turnPhase = "ai";
      state.aiTurnCount = 0;
      state.live?.sendText("[The founder is silent. One character reacts with ONE short line — concern, impatience, or a quip. Then STOP.]");
    }, 20000);
  }

  // ─── Classify & Transition ────────────────────────────────────────

  async function classifyAndTransition(userText: string) {
    if (state.classifying || !userText.trim()) {
      giveUserTurn();
      return;
    }
    state.classifying = true;

    const scene = getScene(state.worldState.currentSceneId);
    if (!scene || scene.isTerminal) {
      state.classifying = false;
      giveUserTurn();
      return;
    }

    try {
      console.log(`[story] Classifying: "${userText.slice(0, 80)}..." (scene: ${scene.id}, turn: ${state.turnsInScene})`);
      const intent = await classifyUserInput(userText, scene, state.worldState);
      console.log(`[story] Intent: ${intent.primaryIntent} | tone: ${intent.tone} | macro: ${intent.suggestedMacroFuture} | confidence: ${intent.confidence}`);

      send(ws, {
        type: "intent_feedback",
        payload: {
          intent: intent.primaryIntent,
          target: intent.target || undefined,
          macroFuture: intent.suggestedMacroFuture,
        },
      });

      if (state.turnsInScene < 2) {
        console.log(`[story] Staying in scene (turn ${state.turnsInScene} < 2)`);
        state.worldState = updateWorldState(state.worldState, intent, state.worldState.currentSceneId);
        sendWorldStateUpdate();
        giveUserTurn();
        state.classifying = false;
        return;
      }

      const { nextSceneId, transition } = resolveTransition(scene, intent, state.worldState);

      if (nextSceneId !== state.worldState.currentSceneId) {
        console.log(`[story] Transition: ${state.worldState.currentSceneId} → ${nextSceneId} (style: ${transition.transitionStyle})`);
        state.worldState = updateWorldState(state.worldState, intent, nextSceneId);
        handleSceneChange(nextSceneId);
      } else {
        state.worldState = updateWorldState(state.worldState, intent, state.worldState.currentSceneId);
        // No scene change — Gemini already responded to user. Give user another turn.
        giveUserTurn();
      }

      sendWorldStateUpdate();
    } catch (err) {
      console.error("[story] Classification failed:", err instanceof Error ? err.message : err);
      giveUserTurn();
    } finally {
      state.classifying = false;
    }
  }

  function sendWorldStateUpdate() {
    send(ws, {
      type: "world_state_update",
      payload: {
        macroFutureWeights: state.worldState.macroFutureWeights,
        threatLevel: state.worldState.threatLevel,
        emotionalTemperature: state.worldState.emotionalTemperature,
        turnNumber: state.worldState.turnNumber,
      },
    });
  }

  // ─── Scene Change ─────────────────────────────────────────────────

  function handleSceneChange(sceneId: string) {
    if (sceneId === state.lastSceneId) return;
    state.lastSceneId = sceneId;
    state.turnsInScene = 0;
    state.worldState.currentSceneId = sceneId;
    state.turnPhase = "ai";
    state.aiTurnCount = 0;
    if (state.userTurnTimer) clearTimeout(state.userTurnTimer);
    console.log(`[ws] Scene changed to: ${sceneId}`);

    state.lyria?.updateScene(sceneId).catch((err) =>
      console.error("[lyria] Scene update failed:", err),
    );

    sendSceneMetadata(ws, sceneId);

    const nextScene = getScene(sceneId);
    if (nextScene) {
      const firstChar = nextScene.characters[0];
      if (firstChar) {
        send(ws, { type: "speaker_update", payload: { characterId: firstChar.characterId } });
      }
      state.live?.sendSceneContext(nextScene);
      loadAmbientQueue(sceneId);
    }

    const { gridUrl } = getSceneAssetUrls(sceneId);
    if (!gridUrl) {
      requestSceneAssets(sceneId, 10);
      const poller = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) { clearInterval(poller); return; }
        const url = getSceneImage(sceneId);
        if (url) {
          send(ws, { type: "scene_preload", payload: { sceneId, imageUrl: url } });
          clearInterval(poller);
        }
      }, 2000);
      state.imagePollers.push(poller);
      setTimeout(() => clearInterval(poller), 60000);
    }

    // precomputeBranches disabled — manifest already has all scene grids
    // precomputeBranches(state.worldState);
  }

  // ─── WebSocket Message Handler ────────────────────────────────────

  ws.on("message", async (raw) => {
    try {
      const msg: ClientMessage = JSON.parse(raw.toString());

      switch (msg.type) {
        case "start_session": {
          console.log("[ws] Starting live session...");

          loadManifest();

          const live = new GeminiLiveSession("street_impact");
          state.live = live;

          live.onEvent((event) => {
            if (ws.readyState !== WebSocket.OPEN) return;

            switch (event.type) {
              case "audio":
                if (state.turnPhase === "user") {
                  console.log("[turn] Gemini responding to user → AI phase");
                  state.turnPhase = "ai";
                  state.aiTurnCount = 0;
                  if (state.userTurnTimer) clearTimeout(state.userTurnTimer);
                }
                cancelAutoContinue();
                resetAiStuckTimer();
                send(ws, { type: "audio_response", payload: { audio: event.audio! } });
                break;

              case "text":
                resetAiStuckTimer();
                if (event.text) {
                  send(ws, { type: "transcript", payload: { text: event.text } });
                  const sceneMatch = event.text.match(/\[SCENE:(\w+)\]/);
                  if (sceneMatch) {
                    handleSceneChange(sceneMatch[1]);
                  }
                }
                break;

              case "user_transcript":
                if (event.text) {
                  // Strip non-Latin characters (Gemini ASR sometimes transcribes English as Hindi/Telugu)
                  const latinOnly = event.text.replace(/[^\x00-\x7F\u00C0-\u024F]/g, "").trim();
                  if (latinOnly && latinOnly.length > 1) {
                    state.userSpeechBuffer += " " + latinOnly;
                  }
                }
                break;

              case "interrupted":
                clearAiStuckTimer();
                send(ws, { type: "interrupted", payload: {} });
                break;

              case "turn_complete":
                clearAiStuckTimer();
                handleGeminiTurnComplete();
                break;

              case "setup_complete":
                send(ws, { type: "live_ready", payload: {} });
                break;

              case "error":
                send(ws, { type: "error", payload: { message: event.error || "Live API error" } });
                break;
            }
          });

          try {
            await live.connect();
            startTimer();

            if (config.sound.enabled) {
              const lyria = new LyriaSession();
              state.lyria = lyria;
              lyria.connect((audioBase64, sequence) => {
                if (ws.readyState === WebSocket.OPEN) {
                  send(ws, {
                    type: "music_chunk",
                    payload: { audio: audioBase64, sampleRate: 48000, channels: 2, sequence },
                  });
                }
              }).then(() => lyria.play("street_impact"))
                .catch((err) => console.error("[lyria] Failed to start:", err));
            }

            sendSceneMetadata(ws, "street_impact");
            loadAmbientQueue("street_impact");

            send(ws, {
              type: "session_started",
              payload: {
                sessionId,
                worldState: state.worldState,
                timerMs: config.timer.totalMs,
              },
            });

            // Kick off the story — AI phase, Waymo speaks first
            state.turnPhase = "ai";
            state.aiTurnCount = 0;
            setTimeout(() => {
              send(ws, { type: "speaker_update", payload: { characterId: "waymo_ai" } });
              live.sendText("BEGIN. One sentence of narration — the car just hit the founder. Then the Waymo says one line. Then STOP and wait for the founder to speak.");
              state.micGateOpenAt = Date.now() + 5000;
            }, 500);

          } catch (err) {
            console.error("[ws] Failed to connect to Gemini Live:", err);
            send(ws, { type: "error", payload: { message: "Failed to start live session. Check API key." } });
          }
          break;
        }

        case "audio_chunk": {
          state.audioChunkCount++;
          if (state.audioChunkCount === 1) console.log("[ws] First audio chunk from client mic");
          if (state.audioChunkCount % 100 === 0) console.log(`[ws] Audio chunks received: ${state.audioChunkCount}`);
          if (Date.now() < state.micGateOpenAt) break;
          state.live?.sendAudio(msg.payload.audio);
          break;
        }

        case "user_action": {
          cancelAutoContinue();
          state.userSpokeRecently = true;
          if (state.userTurnTimer) clearTimeout(state.userTurnTimer);
          state.turnPhase = "ai";
          state.aiTurnCount = 0;
          console.log(`[turn] User typed: "${msg.payload.text}" → AI phase`);

          if (state.live?.isConnected) {
            state.live.sendTextImmediate(msg.payload.text);
            state.turnsInScene++;
            classifyAndTransition(msg.payload.text);
          } else {
            send(ws, { type: "error", payload: { message: "Live session not connected" } });
          }
          break;
        }

        case "log": {
          const prefix = msg.payload.level === "error" ? "X" : msg.payload.level === "warn" ? "!" : ">";
          console.log(`${prefix} [browser] ${msg.payload.msg}`);
          break;
        }

        case "ping": {
          send(ws, { type: "pong" });
          break;
        }
      }
    } catch (err) {
      console.error("[ws] Error:", err instanceof Error ? err.message : err);
      send(ws, { type: "error", payload: { message: err instanceof Error ? err.message : "Unknown error" } });
    }
  });

  ws.on("close", () => {
    console.log("[ws] Client disconnected");
    cleanup();
  });
});



// ─── REST Routes ───────────────────────────────────────────────────

app.get("/api/health", (_req, res) => {
  res.json({
    status: "ok",
    models: config.models,
    stats: getAssetStats(),
    pregenerated: manifest ? manifest.entries.filter((e) => e.available).length : 0,
  });
});

// ─── Start ─────────────────────────────────────────────────────────

loadManifest();

server.listen(config.port, () => {
  console.log(`Spielberg server on http://localhost:${config.port}`);
  console.log(`WebSocket on ws://localhost:${config.port}/ws`);
  console.log(`Live model: ${config.models.live}`);
  console.log(`Timer: ${config.timer.totalMs / 1000}s`);
  console.log(`Assets: ${ASSETS_DIR}`);
});
