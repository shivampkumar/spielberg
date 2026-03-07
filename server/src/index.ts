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
import { LyriaSession } from "./services/lyria.js";
import { streamSpeech } from "./services/elevenlabs-tts.js";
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

// ─── Speaker Detection ──────────────────────────────────────────────

const SPEAKER_PATTERNS: Record<string, RegExp> = {
  waymo_ai: /^(the\s+)?waymo(\s+ai)?(\s+(speaks?|says?|:))?/i,
  tiktoker: /^zara(\s+(speaks?|says?|shouts?|:))?/i,
  investor: /^marcus(\s+(speaks?|says?|:))?/i,
};

function detectSpeaker(text: string): string | null {
  const head = text.slice(0, 60);
  for (const [id, pattern] of Object.entries(SPEAKER_PATTERNS)) {
    if (pattern.test(head)) return id;
  }
  return null;
}

interface SpeechSegment {
  characterId: string;
  text: string;
}

function splitBySpeaker(fullText: string): SpeechSegment[] {
  // Match character announcements like "The Waymo:", "Zara:", "Marcus:"
  const pattern = /(?:^|\n)\s*(?:((?:the\s+)?waymo(?:\s+ai)?)|(zara)|(marcus))\s*[:\s]/gi;
  const segments: SpeechSegment[] = [];
  const matches = [...fullText.matchAll(pattern)];

  if (matches.length === 0) {
    const clean = fullText.replace(/\[SCENE:\w+\]/g, "").trim();
    return clean ? [{ characterId: "waymo_ai", text: clean }] : [];
  }

  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    const start = match.index! + match[0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index! : fullText.length;
    const raw = match[0].toLowerCase();

    let characterId = "waymo_ai";
    if (/zara/i.test(raw)) characterId = "tiktoker";
    else if (/marcus/i.test(raw)) characterId = "investor";

    const text = fullText.slice(start, end).replace(/\[SCENE:\w+\]/g, "").trim();
    if (text) segments.push({ characterId, text });
  }

  return segments;
}

// ─── Connection State ───────────────────────────────────────────────

interface ConnectionState {
  live: GeminiLiveSession | null;
  lyria: LyriaSession | null;
  timerStart: number | null;
  timerInterval: NodeJS.Timeout | null;
  imagePollers: NodeJS.Timeout[];
  lastSceneId: string;
  turnTextBuffer: string;
  currentSpeaker: string;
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
    lyria: null,
    timerStart: null,
    timerInterval: null,
    imagePollers: [],
    lastSceneId: "street_impact",
    turnTextBuffer: "",
    currentSpeaker: "waymo_ai",
  };
  console.log("[ws] Client connected");

  function cleanup() {
    state.live?.disconnect();
    state.lyria?.close();
    if (state.timerInterval) clearInterval(state.timerInterval);
    state.imagePollers.forEach(clearTimeout);
  }

  function startTimer() {
    state.timerStart = Date.now();
    let nudged60 = false;
    let nudged30 = false;
    let nudged0 = false;

    state.timerInterval = setInterval(() => {
      if (!state.timerStart || ws.readyState !== WebSocket.OPEN) return;
      const remaining = Math.max(0, config.timer.totalMs - (Date.now() - state.timerStart));
      send(ws, { type: "timer_update", payload: { remainingMs: remaining, label: "Ambulance arrives in" } });

      // Urgency nudges — whisper to Gemini, don't hard-cut the story
      if (!nudged60 && remaining <= 60_000) {
        nudged60 = true;
        state.live?.sendText("[The founder hears sirens getting louder in the distance. About 60 seconds until the ambulance arrives.]");
      }
      if (!nudged30 && remaining <= 30_000) {
        nudged30 = true;
        state.live?.sendText("[Sirens are blaring — the ambulance is almost here. 30 seconds. Wrap things up.]");
      }
      if (!nudged0 && remaining <= 0) {
        nudged0 = true;
        clearInterval(state.timerInterval!);
        state.live?.sendText("[The ambulance has arrived. Paramedics are running over. This is the final moment — deliver the last line and end the scene.]");
      }
    }, 1000);
  }

  function handleSceneChange(sceneId: string) {
    if (sceneId === state.lastSceneId) return;
    state.lastSceneId = sceneId;
    console.log(`[ws] Scene changed to: ${sceneId}`);

    // Update background music for new scene
    state.lyria?.updateScene(sceneId).catch((err) =>
      console.error("[lyria] Scene update failed:", err),
    );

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
              case "text":
                if (event.text) {
                  send(ws, { type: "transcript", payload: { text: event.text } });

                  // Detect speaker from the first chunk of a turn
                  if (state.turnTextBuffer === "") {
                    const speaker = detectSpeaker(event.text);
                    if (speaker) state.currentSpeaker = speaker;
                  }
                  state.turnTextBuffer += event.text;

                  const sceneMatch = event.text.match(/\[SCENE:(\w+)\]/);
                  if (sceneMatch) {
                    handleSceneChange(sceneMatch[1]);
                  }
                }
                break;

              case "turn_complete": {
                const fullText = state.turnTextBuffer.trim();
                state.turnTextBuffer = "";
                state.currentSpeaker = "waymo_ai";

                const segments = splitBySpeaker(fullText);

                if (segments.length > 0) {
                  (async () => {
                    for (const seg of segments) {
                      if (!seg.text) continue;
                      console.log(`[elevenlabs] Speaking as ${seg.characterId}: "${seg.text.slice(0, 80)}..."`);
                      await streamSpeech(seg.text, seg.characterId, (base64Pcm) => {
                        send(ws, { type: "audio_response", payload: { audio: base64Pcm } });
                      });
                    }
                    send(ws, { type: "turn_complete", payload: {} });
                  })().catch((err) => {
                    console.error("[elevenlabs] TTS failed:", err);
                    send(ws, { type: "turn_complete", payload: {} });
                  });
                } else {
                  send(ws, { type: "turn_complete", payload: {} });
                }
                break;
              }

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

            // Start Lyria background music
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
              live.sendText("BEGIN. The Waymo reacts to hitting the founder — one line. Then stop and wait for the founder to respond.");
            }, 500);

          } catch (err) {
            console.error("[ws] Failed to connect to Gemini Live:", err);
            send(ws, { type: "error", payload: { message: "Failed to start live session. Check API key." } });
          }
          break;
        }

        case "audio_chunk": {
          if (!state.live?.isConnected) {
            console.warn("[ws] audio_chunk received but live session not connected — dropping");
          }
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
