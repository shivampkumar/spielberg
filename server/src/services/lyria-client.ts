import WebSocket from "ws";
import { config } from "../config.js";

// Lyria has its OWN endpoint — NOT the Gemini BidiGenerateContent endpoint
const LYRIA_WS_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateMusic";
const LYRIA_MODEL = "models/lyria-realtime-exp";

/**
 * Manages a persistent Lyria RealTime WebSocket for streaming background music.
 * One instance per game session. Streams 48kHz stereo PCM chunks to the caller.
 */
export class LyriaClient {
  private ws: WebSocket | null = null;
  private setupDone = false;
  private sequenceCounter = 0;
  private initialPrompt: string = "";

  onChunk: ((pcmBase64: string, sequence: number) => void) | null = null;
  onError: ((err: string) => void) | null = null;

  constructor(private apiKey: string) {}

  async connect(initialPrompt: string): Promise<void> {
    this.initialPrompt = initialPrompt;

    return new Promise((resolve, reject) => {
      const url = `${LYRIA_WS_URL}?key=${this.apiKey}`;
      this.ws = new WebSocket(url);

      const timeout = setTimeout(() => {
        reject(new Error("Lyria connection timeout"));
        this.ws?.close();
      }, 10_000);

      this.ws.on("open", () => {
        clearTimeout(timeout);
        // Step 1: Send minimal setup (only model name)
        this.sendSetup();
        resolve();
      });

      this.ws.on("message", (data) => {
        try {
          const msg = JSON.parse(data.toString());
          this.handleMessage(msg);
        } catch (err) {
          console.warn("[lyria] Non-JSON message received, length:", data.toString().length);
        }
      });

      this.ws.on("error", (err) => {
        clearTimeout(timeout);
        this.onError?.(err.message);
        reject(err);
      });

      this.ws.on("close", (code, reason) => {
        console.log("[lyria] WebSocket closed, code:", code, "reason:", reason.toString());
        this.setupDone = false;
        this.ws = null;
      });
    });
  }

  private sendSetup() {
    if (!this.ws) return;

    // Lyria setup is minimal — just the model name
    const setup = {
      setup: {
        model: LYRIA_MODEL,
      },
    };
    console.log("[lyria] Sending setup:", JSON.stringify(setup));
    this.ws.send(JSON.stringify(setup));
  }

  private sendPrompt(prompt: string, weights: Record<string, number>) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    // Build weighted prompts array
    const weightedPrompts = Object.entries(weights)
      .filter(([, w]) => w > 0.05)
      .map(([key, w]) => ({ text: `${key} ${prompt}`, weight: w }));

    // If no weights, use the prompt directly
    if (weightedPrompts.length === 0) {
      weightedPrompts.push({ text: prompt, weight: 1.0 });
    }

    // Lyria uses snake_case "client_content" with "weightedPrompts"
    const msg = {
      client_content: {
        weightedPrompts,
      },
    };

    console.log("[lyria] Sending prompt:", JSON.stringify(msg).substring(0, 200));
    this.ws.send(JSON.stringify(msg));
  }

  private sendPlaybackControl(control: "PLAY" | "PAUSE" | "STOP" | "RESET_CONTEXT") {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    const msg = { playback_control: control };
    console.log("[lyria] Sending playback_control:", control);
    this.ws.send(JSON.stringify(msg));
  }

  async updatePrompt(prompt: string, weights: Record<string, number>): Promise<void> {
    if (this.isConnected) {
      this.sendPrompt(prompt, weights);
    }
  }

  private handleMessage(msg: Record<string, unknown>) {
    // Step 2: Handle setupComplete
    if (msg.setupComplete !== undefined) {
      console.log("[lyria] Setup complete — sending prompt and PLAY");
      this.setupDone = true;

      // Send initial prompt
      this.sendPrompt(this.initialPrompt, {});

      // Send PLAY to start generation
      this.sendPlaybackControl("PLAY");
      return;
    }

    // Step 3: Handle audio chunks
    const sc = msg.serverContent as Record<string, unknown> | undefined;
    if (!sc) {
      console.log("[lyria] Unhandled message keys:", Object.keys(msg).join(", "));
      return;
    }

    // Lyria sends audioChunks (not modelTurn.parts.inlineData)
    const audioChunks = sc.audioChunks as Array<Record<string, string>> | undefined;
    if (audioChunks && audioChunks.length > 0) {
      for (const chunk of audioChunks) {
        if (chunk.data) {
          this.onChunk?.(chunk.data, this.sequenceCounter++);
          if (this.sequenceCounter <= 3) {
            console.log("[lyria] Audio chunk #" + this.sequenceCounter + ", size:", chunk.data.length);
          }
        }
      }
    }
  }

  disconnect() {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.sendPlaybackControl("STOP");
    }
    this.ws?.close();
    this.ws = null;
    this.setupDone = false;
  }

  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN && this.setupDone;
  }
}

export async function createLyriaClient(
  initialPrompt: string,
  onChunk: (pcmBase64: string, sequence: number) => void,
): Promise<LyriaClient | null> {
  const apiKey = config.googleApiKey;
  if (!apiKey) return null;

  const client = new LyriaClient(apiKey);
  client.onChunk = onChunk;
  client.onError = (err) => console.warn("[lyria] Error:", err);

  try {
    await client.connect(initialPrompt);
    console.log("[lyria] Connected to BidiGenerateMusic");
    return client;
  } catch (err) {
    console.warn("[lyria] Failed to connect:", err instanceof Error ? err.message : err);
    return null;
  }
}
