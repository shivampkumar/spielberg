import { config } from "../config.js";
import WebSocket from "ws";

interface OvershootReaction {
  expression: string;
  emotion: string;
  intensity: number;
}

type ReactionCallback = (reaction: OvershootReaction) => void;

export class OvershootSession {
  private streamId: string | null = null;
  private ws: WebSocket | null = null;
  private keepaliveTimer: NodeJS.Timeout | null = null;
  private onReaction: ReactionCallback | null = null;
  private livekitInfo: { url: string; token: string } | null = null;

  get isActive(): boolean {
    return this.streamId !== null;
  }

  get livekit(): { url: string; token: string } | null {
    return this.livekitInfo;
  }

  async start(callback: ReactionCallback): Promise<{ url: string; token: string } | null> {
    if (!config.overshootApiKey) {
      console.log("[overshoot] No API key, skipping reaction detection");
      return null;
    }

    this.onReaction = callback;

    try {
      const res = await fetch(`${config.overshoot.baseUrl}/streams`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${config.overshootApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          mode: "frame",
          processing: {
            interval_seconds: config.overshoot.intervalSeconds,
          },
          inference: {
            prompt: config.overshoot.prompt,
            model: config.overshoot.model,
            output_schema_json: {
              type: "object",
              properties: {
                expression: { type: "string" },
                emotion: { type: "string" },
                intensity: { type: "number" },
              },
              required: ["expression", "emotion", "intensity"],
            },
          },
        }),
      });

      if (!res.ok) {
        console.error(`[overshoot] Create stream failed: ${res.status}`);
        return null;
      }

      const data = await res.json() as any;
      this.streamId = data.stream_id;
      this.livekitInfo = data.livekit;

      console.log(`[overshoot] Stream created: ${this.streamId}`);

      this.connectWebSocket();
      this.startKeepalive();

      return this.livekitInfo;
    } catch (err) {
      console.error("[overshoot] Failed to start:", err);
      return null;
    }
  }

  private connectWebSocket() {
    if (!this.streamId) return;

    const wsUrl = `wss://api.overshoot.ai/v0.2/ws/streams/${this.streamId}`;
    this.ws = new WebSocket(wsUrl);

    this.ws.on("open", () => {
      this.ws!.send(JSON.stringify({ api_key: config.overshootApiKey }));
      console.log("[overshoot] WebSocket connected");
    });

    this.ws.on("message", (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.ok && msg.result) {
          const parsed = typeof msg.result === "string" ? JSON.parse(msg.result) : msg.result;
          const reaction: OvershootReaction = {
            expression: parsed.expression || "neutral",
            emotion: parsed.emotion || "calm",
            intensity: Math.max(0, Math.min(1, parsed.intensity || 0)),
          };

          if (reaction.intensity > 0.3 && reaction.expression !== "neutral") {
            this.onReaction?.(reaction);
          }
        }
      } catch {
        // ignore parse errors from non-result messages
      }
    });

    this.ws.on("close", () => {
      console.log("[overshoot] WebSocket closed");
    });

    this.ws.on("error", (err) => {
      console.error("[overshoot] WebSocket error:", err.message);
    });
  }

  private startKeepalive() {
    this.keepaliveTimer = setInterval(async () => {
      if (!this.streamId) return;

      try {
        await fetch(`${config.overshoot.baseUrl}/streams/${this.streamId}/keepalive`, {
          method: "POST",
          headers: { "Authorization": `Bearer ${config.overshootApiKey}` },
        });
      } catch {
        // keepalive failed, stream may have expired
      }
    }, 30_000);
  }

  async stop() {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }

    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }

    if (this.streamId) {
      try {
        await fetch(`${config.overshoot.baseUrl}/streams/${this.streamId}`, {
          method: "DELETE",
          headers: { "Authorization": `Bearer ${config.overshootApiKey}` },
        });
      } catch {
        // best-effort cleanup
      }
      console.log(`[overshoot] Stream ${this.streamId} closed`);
      this.streamId = null;
    }

    this.livekitInfo = null;
    this.onReaction = null;
  }

  async updatePrompt(newPrompt: string) {
    if (!this.streamId) return;

    try {
      await fetch(`${config.overshoot.baseUrl}/streams/${this.streamId}/config/prompt`, {
        method: "PATCH",
        headers: {
          "Authorization": `Bearer ${config.overshootApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ prompt: newPrompt }),
      });
    } catch {
      // best-effort
    }
  }
}
