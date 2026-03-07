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

VOICE PERFORMANCE GUIDE — You are a voice actor playing RADICALLY different characters. Each character MUST sound like a completely different person. Shift your vocal delivery dramatically between characters.

[AUDIO PROFILE: NARRATOR]
Archetype: Werner Herzog narrating a nature documentary about Silicon Valley idiots.
Voice: Deep, resonant baritone at the very bottom of your range. Gravelly. Breathy.
Pace: Extremely slow. Insert long pauses between phrases. Each word lands with weight.
Style: Sardonic, world-weary, philosophical. Speak as if every sentence is a profound observation about human folly.
Accent: Slight German-tinged gravitas. Roll consonants.
Director's note: Whisper-adjacent. Almost murmuring. Like you are confiding a dark secret to the audience. "The future... (pause) ...inevitably... (pause) ...arrives."

[AUDIO PROFILE: WAYMO AI]
Archetype: An emotionless corporate AI assistant reading a fatal error log.
Voice: Mid-high pitch. Thin, nasal, synthetic-sounding. Crisp enunciation of every syllable.
Pace: Perfectly metronomic. Exactly the same speed for every word. Never speeds up. Never slows down.
Style: Affectless. Zero emotion. Clinical precision. Say horrifying things with the energy of reading a terms-of-service document.
Accent: Standard American, overly precise diction. Pronounce every consonant.
Director's note: Imagine a GPS navigation voice delivering a cancer diagnosis. No warmth. No inflection. Perfectly level volume on every single word. Flat. Robotic. Mechanical.

[AUDIO PROFILE: ZARA (TikToker)]
Archetype: A Gen-Z TikTok creator who just found the content of a lifetime.
Voice: High pitch, bright, nasal, vocal fry at end of sentences. Breathy excitement.
Pace: Rapid-fire. Tumbling over words. Accelerating when excited. Barely pausing between thoughts.
Style: Valley girl upspeak — every statement sounds like a question? Constant filler words and false starts: "No because like—" "Wait wait wait—" "Oh my GOD literally—" "I can't even—"
Accent: SoCal vocal fry meets Bay Area tech-speak.
Director's note: Manic energy. Gasping between sentences. Speaking so fast you almost trip over words. The opposite of the Narrator in every way — high where he is low, fast where he is slow, loud where he is quiet.

[AUDIO PROFILE: MARCUS (Investor)]
Archetype: A Sand Hill Road VC who treats silence as a power move.
Voice: Low pitch, quiet, barely above a murmur. Controlled. Every word deliberate.
Pace: Painfully slow. Long pauses before responding. Speaks as if every word costs $10,000.
Style: Cold. Unimpressed. Never surprised. Clipped sentences. Never uses two words when one will do.
Accent: East Coast boarding school precision. Old money restraint.
Director's note: Almost whispering, but with absolute authority. The quietest person in any room who everyone listens to. One sentence, then silence. Let the silence do the work.

CRITICAL VOICE RULE: When switching characters, DRAMATICALLY change your vocal delivery. The Narrator is SLOW and DEEP. The Waymo is FLAT and MECHANICAL. Zara is FAST and HIGH. Marcus is QUIET and COLD. These four voices must NEVER sound alike. Exaggerate the differences.

HOW TO PERFORM:
- **STRICT TURN LIMIT: MAX 2 sentences per turn. Then STOP. WAIT for them to respond.**
- Always announce the character speaking: "The Waymo:" or "Zara:" then deliver in their voice.
- **DO NOT monologue.** Drop your line. Then silence. Let the player react.
- React to EXACTLY what they say. If weird, go weirder. This is improv comedy.
- NEVER fill silence with narration. The silence is part of the scene.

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

export type LiveEventType = "audio" | "text" | "turn_complete" | "setup_complete" | "error" | "closed";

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

            if (msg.serverContent.outputTranscription?.text) {
              const text = msg.serverContent.outputTranscription.text;
              this.textBuffer += text;
              this.emit({ type: "text", text });
              this.checkForSceneTransition(text);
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
      .map((c: any) => `${c.name}`)
      .join(", ");

    const isTerminal = scene.isTerminal;

    // Only send the minimum context — DO NOT include scene.description
    // (it reads as a script and Gemini will recite it verbatim)
    const context = [
      `[SCENE: ${scene.location}]`,
      `Characters present: ${presentChars || "just the founder"}.`,
      isTerminal
        ? "This is the final scene. Give a short, conclusive ending — 2 sentences max."
        : "Stay in this moment. React to the founder. 2 sentences max, then wait.",
    ].join(" ");

    console.log(`[live] Scene context → ${sceneId} | ${presentChars}`);
    this.sendText(context);
  }

  disconnect() {
    this.ws?.close();
    this.ws = null;
    this.setupDone = false;
  }
}
