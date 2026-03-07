import express from "express";
import { createServer } from "http";
import { WebSocketServer, WebSocket } from "ws";
import cors from "cors";
import { readFileSync, existsSync } from "fs";
import { resolve } from "path";
import { config } from "./config.js";
import { getAssetStats, requestSceneAssets, getSceneImage, precomputeBranches } from "./services/asset-pipeline.js";
import { getScene, createInitialWorldState } from "./services/story-engine.js";
import { GeminiLiveSession } from "./services/live-api.js";
import type { ClientMessage, ServerMessage } from "../../shared/src/types.js";

const ROOT = resolve(import.meta.dirname, "../..");
const ASSETS_DIR = resolve(ROOT, "data/assets");

const app = express();
app.use(cors());
app.use(express.json());

// Serve pre-generated assets as static files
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

interface ConnectionState {
  live: GeminiLiveSession | null;
  timerStart: number | null;
  timerInterval: NodeJS.Timeout | null;
  imagePollers: NodeJS.Timeout[];
  lastSceneId: string;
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
  const state: ConnectionState = {
    live: null,
    timerStart: null,
    timerInterval: null,
    imagePollers: [],
    lastSceneId: "street_impact",
  };
  console.log("[ws] Client connected");

  function cleanup() {
    state.live?.disconnect();
    if (state.timerInterval) clearInterval(state.timerInterval);
    state.imagePollers.forEach(clearTimeout);
  }

  function startTimer() {
    state.timerStart = Date.now();
    state.timerInterval = setInterval(() => {
      if (!state.timerStart || ws.readyState !== WebSocket.OPEN) return;
      const remaining = Math.max(0, config.timer.totalMs - (Date.now() - state.timerStart));
      send(ws, { type: "timer_update", payload: { remainingMs: remaining, label: "Ambulance arrives in" } });
      if (remaining <= 0 && state.timerInterval) {
        clearInterval(state.timerInterval);
        state.live?.sendText("The ambulance has arrived. Sirens blaring. Paramedics jumping out. Time is UP.");
      }
    }, 1000);
  }

  function handleSceneChange(sceneId: string) {
    if (sceneId === state.lastSceneId) return;
    state.lastSceneId = sceneId;
    console.log(`[ws] Scene changed to: ${sceneId}`);

    sendSceneMetadata(ws, sceneId);

    // If no pre-gen grid exists, fall back to live generation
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

    // Precompute branches for likely next scenes
    const worldState = createInitialWorldState("precompute");
    worldState.currentSceneId = sceneId;
    precomputeBranches(worldState);
  }

  ws.on("message", async (raw) => {
    try {
      const msg: ClientMessage = JSON.parse(raw.toString());

      switch (msg.type) {
        case "start_session": {
          console.log("[ws] Starting live session...");

          // Reload manifest in case assets were generated after server start
          loadManifest();

          const live = new GeminiLiveSession("street_impact");
          state.live = live;

          live.onEvent((event) => {
            if (ws.readyState !== WebSocket.OPEN) return;

            switch (event.type) {
              case "audio":
                if (event.audio) {
                  send(ws, { type: "audio_response", payload: { audio: event.audio } });
                }
                break;

              case "text":
                if (event.text) {
                  send(ws, { type: "transcript", payload: { text: event.text } });

                  const sceneMatch = event.text.match(/\[SCENE:(\w+)\]/);
                  if (sceneMatch) {
                    handleSceneChange(sceneMatch[1]);
                  }
                }
                break;

              case "turn_complete":
                send(ws, { type: "turn_complete", payload: {} });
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

            // Send initial scene metadata
            sendSceneMetadata(ws, "street_impact");

            send(ws, {
              type: "session_started",
              payload: {
                sessionId: "live-" + Date.now(),
                worldState: createInitialWorldState("live-" + Date.now()),
                timerMs: config.timer.totalMs,
              },
            });

            setTimeout(() => {
              live.sendText("BEGIN. One sentence of narration — the car just hit him. Then the Waymo says one line. Then stop and wait.");
            }, 500);

          } catch (err) {
            console.error("[ws] Failed to connect to Gemini Live:", err);
            send(ws, { type: "error", payload: { message: "Failed to start live session. Check API key." } });
          }
          break;
        }

        case "audio_chunk": {
          state.live?.sendAudio(msg.payload.audio);
          break;
        }

        case "user_action": {
          if (state.live?.isConnected) {
            state.live.sendText(msg.payload.text);
          } else {
            send(ws, { type: "error", payload: { message: "Live session not connected" } });
          }
          break;
        }

        case "log": {
          const prefix = msg.payload.level === "error" ? "❌" : msg.payload.level === "warn" ? "⚠️" : "🌐";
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


// ─── Voice All Dialogue ─────────────────────────────────────────────

async function voiceAllDialogue(
  ws: WebSocket,
  characters: Array<{ characterId: string; dialogue?: string; mood: string; action: string }>,
  sceneId: string,
  narration: string,
) {
  if (!config.elevenLabsApiKey) return;

  const jobs: Array<{ characterId: string; text: string; voiceId: string }> = [];

  // Queue narration first
  const narratorVoiceId = config.voice.characterVoices.narrator;
  if (narration && narratorVoiceId) {
    jobs.push({ characterId: "narrator", text: narration, voiceId: narratorVoiceId });
  }

  // Queue each character's dialogue
  for (const char of characters) {
    if (!char.dialogue) continue;
    const voiceId = config.voice.characterVoices[char.characterId]
      || getCharacterVoiceId(char.characterId);
    if (!voiceId) continue;
    jobs.push({ characterId: char.characterId, text: char.dialogue, voiceId });
  }

  // Run sequentially to avoid hitting concurrency limits
  for (const job of jobs) {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      const buf = await generateVoice(job.text, job.voiceId);
      if (buf && ws.readyState === WebSocket.OPEN) {
        send(ws, {
          type: "voice_audio",
          payload: {
            sceneId,
            characterId: job.characterId,
            audio: buf.toString("base64"),
            mimeType: "audio/mpeg",
          },
        });
      }
    } catch { /* generateVoice already logs errors */ }
  }
}

async function pollForImage(ws: WebSocket, sessionId: string, sceneId: string, maxAttempts: number) {
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    if (ws.readyState !== WebSocket.OPEN) return;

    const data = getSessionScene(sessionId);
    if (data?.imageUrl && data.scene?.id === sceneId) {
      send(ws, {
        type: "scene_preload",
        payload: { sceneId, imageUrl: data.imageUrl },
      });
      return;
    }
  }
}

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
