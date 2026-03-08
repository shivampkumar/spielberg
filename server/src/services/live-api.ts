import WebSocket from "ws";
import { config } from "../config.js";
import { readFileSync } from "fs";
import { resolve } from "path";
import type { SceneNode } from "../../../shared/src/types.js";

const LIVE_API_URL = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${config.googleApiKey}`;

const worldBible = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../../../data/world-bible.json"), "utf-8"),
);

const storyData = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../../../data/story-graphs/waymo-incident.json"), "utf-8"),
);

function buildSystemPrompt(sceneId: string): string {
  const scene = storyData.scenes[sceneId];
  const chars = worldBible.characters;

  const charDescriptions = chars
    .filter((c: any) => c.role !== "protagonist")
    .map((c: any) => `• ${c.name.toUpperCase()} (${c.id}): ${c.personality} Voice style: ${c.voiceStyle}`)
    .join("\n");

  return `You are ALL the characters in "Series A-ccident" — a live interactive dark comedy. The player IS the startup founder who just got hit by a Waymo. You speak as the world around them.

THE SITUATION:
A Silicon Valley founder got hit by a Waymo while pitching on his phone. Lying on the asphalt. Phone still recording the investor call. A TikToker is filming. Ambulance coming.

THE CHARACTERS YOU PLAY:
${charDescriptions}

VOICE GUIDE — commit to these completely different deliveries:

WAYMO AI: Flat robotic monotone. Every word exactly the same pitch and volume. No emotion. Like a GPS describing a car crash. "Collision detected. Estimated arrival time: three minutes."

ZARA (TikToker): Fast, high, breathless Gen-Z energy. Upspeak on everything? Filler words everywhere. "No because like — oh my GOD? This is literally the most insane thing?"

MARCUS (Investor): Slow, quiet, barely above a whisper. Long pauses. One short sentence then silence. Cold authority. "Interesting. Continue."

LOCATION: ${scene?.location || "San Francisco street"}
CHARACTERS HERE NOW: ${scene?.characters?.map((c: any) => c.characterId).join(", ") || "waymo_ai, tiktoker"}

HOW TO PERFORM:
- **STRICT TURN LIMIT: MAX 2-3 sentences per turn. Then STOP and wait.**
- Pick ONE character. Say their name, then deliver ONE line in their voice. Then STOP.
- If you narrate, keep it to ONE short sentence, then ONE character line. Then STOP.
- React to EXACTLY what the player says. If weird, go weirder. This is improv — YES AND.
- DO NOT monologue. DO NOT narrate paragraphs. Short punchy lines only.
- The founder's voice input is the MOST IMPORTANT thing. Always prioritize responding to what they said.

CRITICAL RULES:
- NEVER break character or acknowledge this is a game.
- ONLY characters present in the current scene can speak.
- If told a scene update, only the listed characters exist now.
- Improvise within the world if the player goes off-script.
- When you receive a SCENE UPDATE, read it carefully. Only voice the characters listed. Follow the direction given.
- ALL dialogue and narration must be in ENGLISH only. The player speaks English. Respond only in English.`;
}

export type LiveEventType = "audio" | "text" | "user_transcript" | "turn_complete" | "interrupted" | "setup_complete" | "error" | "closed";

interface LiveEvent {
  type: LiveEventType;
  text?: string;
  audio?: string;
  error?: string;
}

type LiveEventHandler = (event: LiveEvent) => void;

export class GeminiLiveSession {
  private ws: WebSocket | null = null;
  private setupDone = false;
  private currentSceneId: string;
  private handler: LiveEventHandler | null = null;
  private textBuffer = "";
  private intentionalClose = false;
  private reconnecting = false;
  private lastSceneContext: SceneNode | null = null;
  private lastUserText: string | null = null;
  private _modelResponding = false;
  private pendingMessages: string[] = [];

  constructor(sceneId: string = "street_impact") {
    this.currentSceneId = sceneId;
  }

  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN && this.setupDone;
  }

  get isModelResponding(): boolean {
    return this._modelResponding;
  }

  get sceneId(): string {
    return this.currentSceneId;
  }

  set sceneId(id: string) {
    this.currentSceneId = id;
  }

  onEvent(handler: LiveEventHandler) {
    this.handler = handler;
  }

  private emit(event: LiveEvent) {
    this.handler?.(event);
  }

  async connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      console.log("[live] Connecting to Gemini Live API...");
      this.ws = new WebSocket(LIVE_API_URL);

      this.ws.on("open", () => {
        console.log("[live] WebSocket open, sending setup...");
        this.sendSetup();
      });

      this.ws.on("message", (data) => {
        try {
          const msg = JSON.parse(data.toString());

          if (msg.setupComplete) {
            this.setupDone = true;
            console.log("[live] Setup complete — Gemini is ready to perform");
            this.emit({ type: "setup_complete" });
            resolve();
            return;
          }

          if (msg.serverContent) {
            const parts = msg.serverContent.modelTurn?.parts || [];
            for (const part of parts) {
              if (part.inlineData?.mimeType?.startsWith("audio/")) {
                this.emit({ type: "audio", audio: part.inlineData.data });
              }
            }

            if (msg.serverContent.outputTranscription?.text) {
              const text = msg.serverContent.outputTranscription.text;
              this.textBuffer += text;
              this.emit({ type: "text", text });
            }

            if (msg.serverContent.inputTranscription?.text) {
              console.log(`[live] User speech detected: "${msg.serverContent.inputTranscription.text}"`);
              this.emit({ type: "user_transcript", text: msg.serverContent.inputTranscription.text });
            }

            if (msg.serverContent.interrupted) {
              console.log("[live] Model interrupted by user speech");
              this.emit({ type: "interrupted" });
              this.textBuffer = "";
            }

            if (msg.serverContent.turnComplete) {
              this._modelResponding = false;
              this.emit({ type: "turn_complete" });
              this.textBuffer = "";
              if (this.pendingMessages.length > 0) {
                const next = this.pendingMessages.shift()!;
                setTimeout(() => {
                  if (!this._modelResponding) this._doSendText(next);
                }, 200);
              }
            }
          }
        } catch {
          // binary frame or parse error
        }
      });

      this.ws.on("error", (err) => {
        console.error("[live] Error:", err.message);
        this.emit({ type: "error", error: err.message });
        reject(err);
      });

      this.ws.on("close", (code, reason) => {
        console.log(`[live] Closed: ${code} ${reason.toString()} (audio chunks sent: ${this.audioChunkCount})`);
        this.setupDone = false;

        if (!this.intentionalClose && !this.reconnecting) {
          console.log("[live] Unexpected disconnect — reconnecting in 1s...");
          this.reconnecting = true;
          setTimeout(() => {
            this.reconnecting = false;
            this.audioChunkCount = 0;
            this._modelResponding = false;
            this.pendingMessages = [];
            this.connect()
              .then(() => {
                console.log("[live] Reconnected successfully");
                if (this.lastSceneContext) {
                  this.sendSceneContext(this.lastSceneContext);
                }
                if (this.lastUserText) {
                  const recap = this.lastUserText;
                  this.lastUserText = null;
                  this.sendText(`[The founder just said: "${recap}" — react to this. ONE character, ONE line, then STOP.]`);
                }
              })
              .catch((err) => {
                console.error("[live] Reconnect failed:", err instanceof Error ? err.message : err);
                this.emit({ type: "closed" });
              });
          }, 1000);
        } else {
          this.emit({ type: "closed" });
        }
      });
    });
  }

  private sendSetup() {
    if (!this.ws) return;

    const prompt = buildSystemPrompt(this.currentSceneId);

    this.ws.send(JSON.stringify({
      setup: {
        model: `models/${config.models.live}`,
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: "Puck",
              },
            },
          },
        },
        realtimeInputConfig: {
          automaticActivityDetection: {
            disabled: false,
            startOfSpeechSensitivity: "START_SENSITIVITY_HIGH",
            endOfSpeechSensitivity: "END_SENSITIVITY_HIGH",
            silenceDurationMs: 500,
          },
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        systemInstruction: {
          parts: [{ text: prompt }],
        },
      },
    }));
  }

  private audioChunkCount = 0;

  sendAudio(pcmBase64: string) {
    if (!this.ws || !this.setupDone) {
      if (this.audioChunkCount === 0) {
        console.log(`[live] sendAudio called but not ready (ws=${!!this.ws}, setup=${this.setupDone})`);
      }
      return;
    }

    this.audioChunkCount++;
    if (this.audioChunkCount <= 3 || this.audioChunkCount % 50 === 0) {
      console.log(`[live] sendAudio chunk #${this.audioChunkCount}, bytes=${pcmBase64.length}, wsState=${this.ws.readyState}`);
    }

    this.ws.send(JSON.stringify({
      realtimeInput: {
        mediaChunks: [{
          mimeType: "audio/pcm;rate=16000",
          data: pcmBase64,
        }],
      },
    }));
  }

  sendText(text: string) {
    if (!this.ws || !this.setupDone) return;

    if (this._modelResponding) {
      this.pendingMessages.push(text);
      console.log(`[live] Queued (${this.pendingMessages.length} pending): "${text.slice(0, 80)}..."`);
      return;
    }

    this._doSendText(text);
  }

  sendTextImmediate(text: string) {
    if (!this.ws || !this.setupDone) return;
    this.pendingMessages = [];
    this._modelResponding = false;
    this.lastUserText = text;
    this._doSendText(text);
  }

  private _doSendText(text: string) {
    if (!this.ws || !this.setupDone) return;
    this._modelResponding = true;

    console.log(`[live] → Gemini: "${text}"`);
    this.ws.send(JSON.stringify({
      clientContent: {
        turns: [{ role: "user", parts: [{ text }] }],
        turnComplete: true,
      },
    }));
  }

  sendSceneContext(scene: SceneNode) {
    this.lastSceneContext = scene;
    if (!this.ws || !this.setupDone) return;

    this.currentSceneId = scene.id;
    this.pendingMessages = [];

    const presentChars = scene.characters
      .map((c) => {
        const charDef = worldBible.characters.find((w: any) => w.id === c.characterId);
        const name = charDef?.name || c.characterId;
        const hint = c.dialogue ? ` — topic/vibe: ${c.dialogue}` : "";
        return `${name} (${c.mood})${hint}`;
      })
      .join("\n  ");

    const context = `[SCENE UPDATE — ${scene.id}]
LOCATION: ${scene.location}
GOAL: ${scene.dramaticGoal}
CHARACTERS HERE NOW:
  ${presentChars || "just the founder"}
${scene.isTerminal
  ? "This is the FINAL SCENE. Deliver a conclusive ending — 2 sentences max, then done."
  : "Pick ONE character. Improvise ONE line in their voice reacting to the situation. Do NOT quote the topic/vibe literally — riff on it in your own words. Then STOP and wait for the founder."}`;

    console.log(`[live] Scene context → ${scene.id}`);
    this.sendText(context);
  }

  disconnect() {
    this.intentionalClose = true;
    this.ws?.close();
    this.ws = null;
    this.setupDone = false;
  }
}
