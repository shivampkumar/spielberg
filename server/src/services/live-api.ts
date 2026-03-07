import WebSocket from "ws";
import { config } from "../config.js";

const LIVE_API_URL = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${config.googleApiKey}`;

/**
 * Gemini Live API session for real-time voice/vision interaction.
 * Handles bidirectional audio/video streaming via WebSocket.
 */
export class GeminiLiveSession {
  private ws: WebSocket | null = null;
  private setupDone = false;

  onAudio: ((audioBase64: string) => void) | null = null;
  onText: ((text: string) => void) | null = null;
  onError: ((error: string) => void) | null = null;
  onTurnComplete: (() => void) | null = null;

  async connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(LIVE_API_URL);

      this.ws.on("open", () => {
        this.sendSetup();
        resolve();
      });

      this.ws.on("message", (data) => {
        try {
          const msg = JSON.parse(data.toString());
          this.handleMessage(msg);
        } catch (e) {
          // Binary audio frame
        }
      });

      this.ws.on("error", (err) => {
        this.onError?.(err.message);
        reject(err);
      });

      this.ws.on("close", () => {
        this.setupDone = false;
      });
    });
  }

  private sendSetup() {
    if (!this.ws) return;

    const setup = {
      setup: {
        model: `models/${config.models.live}`,
        generationConfig: {
          responseModalities: ["AUDIO", "TEXT"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: "Charon",
              },
            },
          },
        },
        systemInstruction: {
          parts: [{
            text: "You are a noir narrator. Speak in short, clipped sentences with a world-weary tone. You narrate the protagonist's actions and inner thoughts in a Chinatown detective thriller. Keep responses under 3 sentences.",
          }],
        },
      },
    };

    this.ws.send(JSON.stringify(setup));
    this.setupDone = true;
  }

  sendAudio(audioBase64: string) {
    if (!this.ws || !this.setupDone) return;

    this.ws.send(JSON.stringify({
      realtimeInput: {
        mediaChunks: [{
          mimeType: "audio/pcm;rate=16000",
          data: audioBase64,
        }],
      },
    }));
  }

  sendImage(imageBase64: string, mimeType = "image/jpeg") {
    if (!this.ws || !this.setupDone) return;

    this.ws.send(JSON.stringify({
      realtimeInput: {
        mediaChunks: [{
          mimeType,
          data: imageBase64,
        }],
      },
    }));
  }

  sendText(text: string) {
    if (!this.ws || !this.setupDone) return;

    this.ws.send(JSON.stringify({
      clientContent: {
        turns: [{
          role: "user",
          parts: [{ text }],
        }],
        turnComplete: true,
      },
    }));
  }

  private handleMessage(msg: any) {
    if (msg.serverContent) {
      const parts = msg.serverContent.modelTurn?.parts || [];
      for (const part of parts) {
        if (part.text) {
          this.onText?.(part.text);
        }
        if (part.inlineData?.mimeType?.startsWith("audio/")) {
          this.onAudio?.(part.inlineData.data);
        }
      }

      if (msg.serverContent.turnComplete) {
        this.onTurnComplete?.();
      }
    }

    if (msg.setupComplete) {
      console.log("[live-api] Setup complete");
    }
  }

  disconnect() {
    this.ws?.close();
    this.ws = null;
    this.setupDone = false;
  }

  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN && this.setupDone;
  }
}
