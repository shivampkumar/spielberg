import express from "express";
import { createServer } from "http";
import { WebSocketServer, WebSocket } from "ws";
import cors from "cors";
import { config } from "./config.js";
import {
  createSession,
  processUserAction,
  getSessionScene,
} from "./services/session-manager.js";
import { getAssetStats } from "./services/asset-pipeline.js";
import { generateVoice, generateSfx, transcribeAudio } from "./services/gemini.js";
import { getCharacterVoiceId, getSceneAmbientEvents, getScene } from "./services/story-engine.js";
import { OvershootSession } from "./services/overshoot.js";
import { createLyriaClient, LyriaClient } from "./services/lyria-client.js";
import { generateSoundDirectives } from "./services/sound-engine.js";
import type { ClientMessage, ServerMessage, WorldState } from "../../shared/src/types.js";

const app = express();
app.use(cors());
app.use(express.json());

const server = createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });

function send(ws: WebSocket, msg: ServerMessage) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

// ─── Per-Connection State ──────────────────────────────────────────

interface ConnectionState {
  sessionId: string | null;
  timerStart: number | null;
  ambientTimers: NodeJS.Timeout[];
  timerInterval: NodeJS.Timeout | null;
  overshoot: OvershootSession | null;
  currentSceneId: string | null;
  lyriaClient: LyriaClient | null;
}

wss.on("connection", (ws) => {
  const state: ConnectionState = {
    sessionId: null,
    timerStart: null,
    ambientTimers: [],
    timerInterval: null,
    overshoot: null,
    currentSceneId: null,
    lyriaClient: null,
  };
  console.log("[ws] Client connected");

  function cleanup() {
    state.ambientTimers.forEach(clearTimeout);
    state.ambientTimers = [];
    if (state.timerInterval) clearInterval(state.timerInterval);
    state.overshoot?.stop();
    state.lyriaClient?.disconnect();
    state.lyriaClient = null;
  }

  function startAmbientEvents(sceneId: string) {
    state.ambientTimers.forEach(clearTimeout);
    state.ambientTimers = [];

    const events = getSceneAmbientEvents(sceneId);
    for (const event of events) {
      const timer = setTimeout(async () => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (state.currentSceneId !== sceneId) return;

        let voiceAudio: string | undefined;
        const voiceId = config.voice.characterVoices[event.characterId];
        if (voiceId && config.elevenLabsApiKey) {
          const buf = await generateVoice(event.text, voiceId).catch(() => null);
          if (buf) voiceAudio = buf.toString("base64");
        }

        send(ws, {
          type: "ambient_event",
          payload: {
            characterId: event.characterId,
            text: event.text,
            voiceAudio,
            mimeType: voiceAudio ? "audio/mpeg" : undefined,
          },
        });
      }, event.delayMs);
      state.ambientTimers.push(timer);
    }
  }

  function startTimer() {
    state.timerStart = Date.now();
    state.timerInterval = setInterval(() => {
      if (!state.timerStart || ws.readyState !== WebSocket.OPEN) return;

      const elapsed = Date.now() - state.timerStart;
      const remaining = Math.max(0, config.timer.totalMs - elapsed);

      send(ws, {
        type: "timer_update",
        payload: { remainingMs: remaining, label: "Ambulance arrives in" },
      });

      if (remaining <= 0 && state.timerInterval) {
        clearInterval(state.timerInterval);
        // Force failure ending when timer runs out
        if (state.sessionId) {
          processUserAction(state.sessionId, "The ambulance arrives. Time's up.").then((result) => {
            if (result) {
              send(ws, {
                type: "scene_update",
                payload: { ...result.playback, worldState: result.worldState },
              });
            }
          });
        }
      }
    }, 1000);
  }

  ws.on("message", async (raw) => {
    try {
      const msg: ClientMessage = JSON.parse(raw.toString());

      switch (msg.type) {
        case "start_session": {
          const session = createSession(msg.payload.storyId);
          state.sessionId = session.id;
          console.log(`[ws] Session started: ${session.id}`);

          send(ws, {
            type: "session_started",
            payload: {
              sessionId: session.id,
              worldState: session.worldState,
              timerMs: config.timer.totalMs,
            },
          });

          startTimer();

          // Start Overshoot reaction detection if key exists
          if (config.overshootApiKey) {
            state.overshoot = new OvershootSession();
            const livekit = await state.overshoot.start((reaction) => {
              send(ws, {
                type: "reaction_detected",
                payload: reaction,
              });
            });
            if (livekit) {
              console.log(`[overshoot] LiveKit ready for session ${session.id}`);
            }
          }

          const sceneData = getSessionScene(session.id);
          if (sceneData?.scene) {
            state.currentSceneId = sceneData.scene.id;

            send(ws, {
              type: "scene_update",
              payload: {
                sceneId: sceneData.scene.id,
                tier: "fallback_cutscene",
                assetId: null,
                imageUrl: null,
                narration: sceneData.scene.description,
                dialogue: sceneData.scene.characters.filter((c: any) => c.dialogue),
                transition: "fade",
                durationMs: config.playback.defaultSceneDurationMs,
                worldState: sceneData.worldState,
              },
            });

            pollForImage(ws, session.id, sceneData.scene.id, 30);
            startAmbientEvents(sceneData.scene.id);
            voiceAllDialogue(ws, sceneData.scene.characters, sceneData.scene.id, sceneData.scene.description);
            triggerSoundUpdateForConnection(ws, state, sceneData.scene.description, sceneData.scene.ambientDescription, sceneData.scene.description, session.worldState);
          }

          // Initialize Lyria music stream for this session
          if (config.soundEnabled) {
            createLyriaClient(
              "neutral ambient, light tension, sparse piano, cinematic dark comedy",
              (pcmBase64, sequence) => {
                console.log("[sound] Sending music chunk, seq:", sequence, "size:", pcmBase64.length);
                send(ws, { type: "sound_music", payload: { chunk: pcmBase64, sampleRate: 48000, channels: 2, sequence } });
              },
            ).then((client) => {
              state.lyriaClient = client;
              console.log("[sound] Lyria client ready for session");
            }).catch((err) => {
              console.warn("[sound] Failed to create Lyria client:", err);
            });
          }
          break;
        }

        case "user_action": {
          if (!state.sessionId) {
            send(ws, { type: "error", payload: { message: "No active session" } });
            return;
          }

          send(ws, {
            type: "generation_status",
            payload: { jobId: "intent", status: "classifying", progress: 0.2 },
          });

          const result = await processUserAction(state.sessionId, msg.payload.text);

          if (!result) {
            send(ws, { type: "error", payload: { message: "Could not process action" } });
            return;
          }

          state.currentSceneId = result.playback.sceneId;

          send(ws, {
            type: "scene_update",
            payload: {
              ...result.playback,
              worldState: result.worldState,
            },
          });

          if (!result.playback.imageUrl) {
            pollForImage(ws, state.sessionId, result.playback.sceneId, 20);
          }

          startAmbientEvents(result.playback.sceneId);

          const nextSceneData = getSessionScene(state.sessionId);
          if (nextSceneData?.scene) {
            voiceAllDialogue(ws, nextSceneData.scene.characters, result.playback.sceneId, result.playback.narration);
          }

          const actionScene = getScene(result.playback.sceneId);
          triggerSoundUpdateForConnection(ws, state, result.playback.narration, actionScene?.ambientDescription ?? "", actionScene?.description ?? "", result.worldState);
          break;
        }

        case "voice_input": {
          if (!state.sessionId) {
            send(ws, { type: "error", payload: { message: "No active session" } });
            return;
          }

          send(ws, {
            type: "generation_status",
            payload: { jobId: "voice", status: "transcribing", progress: 0.1 },
          });

          const transcription = await transcribeAudio(
            msg.payload.audio,
            msg.payload.mimeType || "audio/webm",
          );

          send(ws, {
            type: "narration",
            payload: { text: `You said: "${transcription}"` },
          });

          send(ws, {
            type: "generation_status",
            payload: { jobId: "intent", status: "classifying", progress: 0.3 },
          });

          const voiceResult = await processUserAction(state.sessionId, transcription);

          if (!voiceResult) {
            send(ws, { type: "error", payload: { message: "Could not process voice action" } });
            return;
          }

          state.currentSceneId = voiceResult.playback.sceneId;

          send(ws, {
            type: "scene_update",
            payload: {
              ...voiceResult.playback,
              worldState: voiceResult.worldState,
            },
          });

          if (!voiceResult.playback.imageUrl) {
            pollForImage(ws, state.sessionId, voiceResult.playback.sceneId, 20);
          }

          startAmbientEvents(voiceResult.playback.sceneId);

          const voiceSceneData = getSessionScene(state.sessionId);
          if (voiceSceneData?.scene) {
            voiceAllDialogue(ws, voiceSceneData.scene.characters, voiceResult.playback.sceneId, voiceResult.playback.narration);
          }

          const voiceScene = getScene(voiceResult.playback.sceneId);
          triggerSoundUpdateForConnection(ws, state, voiceResult.playback.narration, voiceScene?.ambientDescription ?? "", voiceScene?.description ?? "", voiceResult.worldState);
          break;
        }

        case "ping": {
          send(ws, { type: "pong" });
          break;
        }
      }
    } catch (err) {
      console.error("[ws] Error:", err instanceof Error ? err.message : err);
      send(ws, {
        type: "error",
        payload: { message: err instanceof Error ? err.message : "Unknown error" },
      });
    }
  });

  ws.on("close", () => {
    console.log("[ws] Client disconnected");
    cleanup();
  });
});

// ─── Sound Update ──────────────────────────────────────────────────

// Per-connection sound update: fire-and-forget, never blocks scene delivery
function triggerSoundUpdateForConnection(
  ws: WebSocket,
  state: { lyriaClient: LyriaClient | null },
  narration: string,
  ambientDescription: string,
  sceneDescription: string,
  worldState: WorldState,
) {
  (async () => {
    try {
      if (!config.soundEnabled) return;

      const directives = await generateSoundDirectives(
        narration,
        ambientDescription,
        sceneDescription,
        worldState,
      );

      // Update Lyria music
      if (state.lyriaClient?.isConnected && directives.music) {
        state.lyriaClient.updatePrompt(directives.music.prompt, directives.music.weights).catch(() => {});
      }

      // Generate and send SFX (fire-and-forward each)
      for (const sfx of directives.sfx) {
        generateSfx(sfx.prompt, sfx.duration_seconds).then((mp3Base64) => {
          if (mp3Base64 && ws.readyState === WebSocket.OPEN) {
            send(ws, {
              type: "sound_sfx",
              payload: { audio: mp3Base64, mimeType: "audio/mpeg", label: sfx.label },
            });
          }
        }).catch(() => {});
      }
    } catch {
      // Graceful degradation — game continues
    }
  })();
}

// ─── Voice All Dialogue ─────────────────────────────────────────────

async function voiceAllDialogue(
  ws: WebSocket,
  characters: Array<{ characterId: string; dialogue?: string; mood: string; action: string }>,
  sceneId: string,
  narration: string,
) {
  if (!config.elevenLabsApiKey) return;

  // Voice the narration first
  const narratorVoiceId = config.voice.characterVoices.narrator;
  if (narration && narratorVoiceId) {
    generateVoice(narration, narratorVoiceId).then((buf) => {
      if (buf && ws.readyState === WebSocket.OPEN) {
        send(ws, {
          type: "voice_audio",
          payload: {
            sceneId,
            characterId: "narrator",
            audio: buf.toString("base64"),
            mimeType: "audio/mpeg",
          },
        });
      }
    }).catch(() => {});
  }

  // Voice each character's dialogue
  for (const char of characters) {
    if (!char.dialogue) continue;

    const voiceId = config.voice.characterVoices[char.characterId]
      || getCharacterVoiceId(char.characterId);
    if (!voiceId) continue;

    generateVoice(char.dialogue, voiceId).then((buf) => {
      if (buf && ws.readyState === WebSocket.OPEN) {
        send(ws, {
          type: "voice_audio",
          payload: {
            sceneId,
            characterId: char.characterId,
            audio: buf.toString("base64"),
            mimeType: "audio/mpeg",
          },
        });
      }
    }).catch(() => {});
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
    overshoot: !!config.overshootApiKey,
  });
});

app.get("/api/stats", (_req, res) => {
  res.json(getAssetStats());
});

app.post("/api/tts", async (req, res) => {
  const { text, voiceId } = req.body;
  if (!text) return res.status(400).json({ error: "text required" });

  const audio = await generateVoice(text, voiceId);
  if (!audio) return res.status(500).json({ error: "voice generation failed" });

  res.set("Content-Type", "audio/mpeg");
  res.send(audio);
});

// ─── Start ─────────────────────────────────────────────────────────

server.listen(config.port, () => {
  console.log(`Spielberg server on http://localhost:${config.port}`);
  console.log(`WebSocket on ws://localhost:${config.port}/ws`);
  console.log(`Models: ${JSON.stringify(config.models)}`);
  console.log(`Voice: ${config.elevenLabsApiKey ? "ElevenLabs enabled" : "disabled"}`);
  console.log(`Overshoot: ${config.overshootApiKey ? "enabled" : "disabled"}`);
  console.log(`Timer: ${config.timer.totalMs / 1000}s`);
});
