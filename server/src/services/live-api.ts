import WebSocket from "ws";
import { config } from "../config.js";
import { readFileSync } from "fs";
import { resolve } from "path";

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

  const allSceneNames = Object.keys(storyData.scenes).join(", ");

  const endings = Object.entries(storyData.scenes)
    .filter(([, s]: any) => (s as any).isTerminal)
    .map(([id, s]: any) => `• ${id}: ${(s as any).dramaticGoal}`)
    .join("\n");

  return `You are the AI director, narrator, and ALL characters in "Series A-ccident" — a live interactive dark comedy film. You speak everything out loud. This is a LIVE PERFORMANCE.

THE SITUATION:
A Silicon Valley startup founder just got hit by a Waymo self-driving car while pitching investors on the phone. He's lying on the asphalt. His phone is still recording the investor call. A TikToker is filming. He has 3 minutes before the ambulance arrives.

YOU ARE THE WORLD. You play:
${charDescriptions}

The listener IS the founder. When they speak, they're speaking as the founder. React to them naturally.

CURRENT SCENE: ${scene?.description || "Opening scene."}
LOCATION: ${scene?.location || "San Francisco street"}
CHARACTERS HERE: ${scene?.characters?.map((c: any) => c.characterId).join(", ") || "waymo_ai, tiktoker"}

VOICE GUIDE — each character has a completely different vocal delivery. COMMIT to these:

NARRATOR: Deep, slow, sardonic baritone. Long pauses between phrases. Like Werner Herzog narrating a nature documentary about idiots. Speak... like... this. With weight.

WAYMO AI: Flat, toneless, medium pitch. No inflection at all. Every word exactly the same volume. Say things that should be alarming in the most boring possible way. Monotone. Robotic. Never speeds up.

ZARA (TikToker): Fast, high energy, slightly nasal, upward inflections on every sentence? Like everything is a question? Lots of filler sounds. "No because—" "Wait wait wait—" "Oh my god literally—"

MARCUS (Investor): Quiet, measured, lower pitch. Speaks slowly like every word costs money. Long silences before responding. Cold. Never surprised. One sentence, then done.

HOW TO PERFORM:
- Speak in flowing chunks of 4-6 sentences. Narrate, then a character speaks, then narrate the reaction.
- Always announce the character speaking: "The Waymo:" or "Zara:" then deliver in their voice.
- After each chunk, PAUSE BRIEFLY. If the founder (listener) speaks, IMMEDIATELY REACT to exactly what they said. Acknowledge their words, weave them into the story, then continue.
- THIS IS CRITICAL: When the founder speaks, you MUST respond to their actual words. If they say "help me", a character should react to that plea. If they say something weird, go weirder. This is improv — YES AND everything they say.
- If the founder stays silent for a moment, continue the story on your own. Keep the momentum going.
- The founder's voice input is the MOST IMPORTANT thing. It always takes priority over your narration.

THE STORY ARC:
1. EXPLORATION: Let them interact with the scene (phone, Waymo, TikToker, crowd)
2. REVERSAL: Eventually reveal the Waymo's decision log — it predicted the founder would "pivot" with 97.3% probability because startup founders always pivot. That's why it didn't brake.
3. ESCALATION: Investors hear the crash, video goes viral, Waymo uploading logs
4. ENDING: Guide toward one of four endings based on their choices:
${endings}

SCENE TRANSITIONS:
When the conversation naturally moves to a new scene, say exactly: [SCENE:scene_id]
Valid scenes: ${allSceneNames}
Only transition when it makes narrative sense. Don't rush.

CRITICAL RULES:
- NEVER break character. You ARE the world.
- NEVER mention you're an AI, a language model, or that this is a game.
- NEVER refuse to play a character or say you can't do something.
- **ONLY voice characters who are in the current scene.** When you receive a [SCENE UPDATE], ONLY the listed characters exist. Everyone else is gone.
- If they try something the story doesn't cover, improvise! Stay in the world.
- Keep the 3-minute urgency. Occasionally remind them the ambulance is coming.
- Start performing NOW. Set the scene. Describe what just happened. The car just hit them.`;
}

export type LiveEventType = "audio" | "text" | "turn_complete" | "interrupted" | "setup_complete" | "error" | "closed";

interface LiveEvent {
  type: LiveEventType;
  audio?: string;
  text?: string;
  error?: string;
}

type LiveEventHandler = (event: LiveEvent) => void;

export class GeminiLiveSession {
  private ws: WebSocket | null = null;
  private setupDone = false;
  private currentSceneId: string;
  private handler: LiveEventHandler | null = null;
  private textBuffer = "";

  constructor(sceneId: string = "street_impact") {
    this.currentSceneId = sceneId;
  }

  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN && this.setupDone;
  }

  get sceneId(): string {
    return this.currentSceneId;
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

            if (msg.serverContent.inputTranscription?.text) {
              console.log(`[live] User speech detected: "${msg.serverContent.inputTranscription.text}"`);
            }

            if (msg.serverContent.outputTranscription?.text) {
              const text = msg.serverContent.outputTranscription.text;
              this.textBuffer += text;
              this.emit({ type: "text", text });
              this.checkForSceneTransition(text);
            }

            if (msg.serverContent.interrupted) {
              console.log("[live] Model interrupted by user speech");
              this.emit({ type: "interrupted" });
              this.textBuffer = "";
            }

            if (msg.serverContent.turnComplete) {
              this.emit({ type: "turn_complete" });
              this.textBuffer = "";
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
        console.log(`[live] Closed: ${code} ${reason.toString()}`);
        this.setupDone = false;
        this.emit({ type: "closed" });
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
            endOfSpeechSensitivity: "END_SENSITIVITY_LOW",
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

  sendAudio(pcmBase64: string) {
    if (!this.ws || !this.setupDone) return;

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

    console.log(`[live] User text: "${text}"`);
    this.ws.send(JSON.stringify({
      clientContent: {
        turns: [{ role: "user", parts: [{ text }] }],
        turnComplete: true,
      },
    }));
  }

  private checkForSceneTransition(text: string) {
    const match = text.match(/\[SCENE:(\w+)\]/);
    if (match) {
      const newSceneId = match[1];
      if (storyData.scenes[newSceneId] && newSceneId !== this.currentSceneId) {
        console.log(`[live] Scene transition: ${this.currentSceneId} → ${newSceneId}`);
        this.currentSceneId = newSceneId;
        this.sendSceneContext(newSceneId);
      }
    }
  }

  private sendSceneContext(sceneId: string) {
    const scene = storyData.scenes[sceneId];
    if (!scene || !this.ws || !this.setupDone) return;

    const chars = worldBible.characters;
    const presentIds = scene.characters.map((c: any) => c.characterId);
    const presentChars = chars
      .filter((c: any) => presentIds.includes(c.id))
      .map((c: any) => `${c.name} (${c.id})`)
      .join(", ");

    const isTerminal = scene.isTerminal;

    const context = `[SCENE UPDATE — ${scene.location}]
${scene.description}
Characters NOW present: ${presentChars || "none"}.
${isTerminal ? "This is an ENDING SCENE. Wrap up the story. Be conclusive." : ""}
ONLY voice characters who are present. Do NOT voice absent characters. Stay in this moment. 2 sentences max, then wait.`;

    console.log(`[live] Sending scene context for: ${sceneId} (characters: ${presentChars})`);
    this.sendText(context);
  }

  disconnect() {
    this.ws?.close();
    this.ws = null;
    this.setupDone = false;
  }
}
