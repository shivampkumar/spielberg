import { GoogleGenAI, type LiveMusicSession } from "@google/genai";
import { config } from "../config.js";

const LYRIA_MODEL = "models/lyria-realtime-exp";

// Per-scene music configuration
interface SceneMusic {
  prompts: Array<{ text: string; weight: number }>;
  bpm: number;
  density: number;
  brightness: number;
  guidance?: number;
}

const SCENE_MUSIC: Record<string, SceneMusic> = {
  street_impact: {
    prompts: [
      { text: "dark comedy", weight: 1.0 },
      { text: "cinematic tension", weight: 0.8 },
      { text: "electric bass", weight: 0.5 },
    ],
    bpm: 85, density: 0.5, brightness: 0.35, guidance: 4.0,
  },
  check_phone: {
    prompts: [
      { text: "anxious electronic", weight: 1.0 },
      { text: "notification pulse", weight: 0.6 },
      { text: "corporate dread", weight: 0.4 },
    ],
    bpm: 100, density: 0.65, brightness: 0.5, guidance: 4.0,
  },
  talk_waymo: {
    prompts: [
      { text: "synthetic ambient", weight: 1.0 },
      { text: "eerie corporate", weight: 0.8 },
      { text: "robotic minimalist", weight: 0.6 },
    ],
    bpm: 70, density: 0.35, brightness: 0.25, guidance: 5.0,
  },
  confront_tiktoker: {
    prompts: [
      { text: "pop energy", weight: 1.0 },
      { text: "viral social media", weight: 0.8 },
      { text: "comedic upbeat", weight: 0.6 },
    ],
    bpm: 120, density: 0.7, brightness: 0.75, guidance: 3.5,
  },
  play_dead: {
    prompts: [
      { text: "absurdist comedy", weight: 1.0 },
      { text: "circus music", weight: 0.5 },
      { text: "dark whimsy", weight: 0.6 },
    ],
    bpm: 95, density: 0.45, brightness: 0.5, guidance: 3.5,
  },
  stop_recording: {
    prompts: [
      { text: "paranoid thriller", weight: 1.0 },
      { text: "tense strings", weight: 0.7 },
      { text: "corporate espionage", weight: 0.5 },
    ],
    bpm: 90, density: 0.6, brightness: 0.3, guidance: 4.5,
  },
  pitch_while_bleeding: {
    prompts: [
      { text: "dark comedy triumph", weight: 1.0 },
      { text: "manic energy", weight: 0.8 },
      { text: "startup hustle", weight: 0.7 },
    ],
    bpm: 130, density: 0.75, brightness: 0.65, guidance: 3.5,
  },
  blame_waymo: {
    prompts: [
      { text: "legal drama", weight: 1.0 },
      { text: "corporate tension", weight: 0.8 },
      { text: "righteous anger", weight: 0.5 },
    ],
    bpm: 95, density: 0.6, brightness: 0.4, guidance: 4.0,
  },
  marketing_epiphany: {
    prompts: [
      { text: "epiphany moment", weight: 1.0 },
      { text: "inspirational swell", weight: 0.8 },
      { text: "startup victory", weight: 0.6 },
    ],
    bpm: 110, density: 0.65, brightness: 0.7, guidance: 4.0,
  },
  waymo_reveals_log: {
    prompts: [
      { text: "dramatic reveal", weight: 1.0 },
      { text: "conspiracy thriller", weight: 0.7 },
      { text: "absurdist tech", weight: 0.5 },
    ],
    bpm: 80, density: 0.5, brightness: 0.35, guidance: 4.5,
  },
  investors_hear_crash: {
    prompts: [
      { text: "financial panic", weight: 1.0 },
      { text: "stock market crash", weight: 0.7 },
      { text: "dark comedy chaos", weight: 0.6 },
    ],
    bpm: 110, density: 0.8, brightness: 0.45, guidance: 4.0,
  },
  video_goes_viral: {
    prompts: [
      { text: "viral moment", weight: 1.0 },
      { text: "pop explosion", weight: 0.8 },
      { text: "social media frenzy", weight: 0.7 },
    ],
    bpm: 128, density: 0.85, brightness: 0.8, guidance: 3.5,
  },
  crisis_convergence: {
    prompts: [
      { text: "climactic tension", weight: 1.0 },
      { text: "everything at once", weight: 0.8 },
      { text: "dark comedy chaos", weight: 0.6 },
    ],
    bpm: 115, density: 0.9, brightness: 0.5, guidance: 4.5,
  },
  ending_pivot: {
    prompts: [
      { text: "startup triumph", weight: 1.0 },
      { text: "venture capital victory", weight: 0.8 },
      { text: "Silicon Valley anthem", weight: 0.6 },
    ],
    bpm: 120, density: 0.7, brightness: 0.75, guidance: 4.0,
  },
  ending_viral: {
    prompts: [
      { text: "viral fame", weight: 1.0 },
      { text: "pop star moment", weight: 0.8 },
      { text: "influencer energy", weight: 0.7 },
    ],
    bpm: 130, density: 0.8, brightness: 0.85, guidance: 3.5,
  },
  ending_lawsuit: {
    prompts: [
      { text: "legal victory", weight: 1.0 },
      { text: "dramatic orchestral", weight: 0.8 },
      { text: "courtroom triumph", weight: 0.6 },
    ],
    bpm: 90, density: 0.6, brightness: 0.55, guidance: 4.5,
  },
  ending_failure: {
    prompts: [
      { text: "melancholic failure", weight: 1.0 },
      { text: "sad trombone", weight: 0.5 },
      { text: "startup funeral", weight: 0.7 },
    ],
    bpm: 65, density: 0.3, brightness: 0.2, guidance: 5.0,
  },
};

const DEFAULT_MUSIC: SceneMusic = {
  prompts: [{ text: "dark comedy ambient", weight: 1.0 }],
  bpm: 85, density: 0.5, brightness: 0.4, guidance: 4.0,
};

export class LyriaSession {
  private ai: GoogleGenAI;
  private session: LiveMusicSession | null = null;
  private onChunk: ((base64: string, sequence: number) => void) | null = null;
  private sequence = 0;
  private currentSceneId = "";
  private playing = false;

  constructor() {
    this.ai = new GoogleGenAI({
      apiKey: config.lyriaApiKey,
      httpOptions: { apiVersion: "v1alpha" },
    });
  }

  async connect(chunkCallback: (base64: string, sequence: number) => void): Promise<void> {
    this.onChunk = chunkCallback;
    console.log("[lyria] Connecting...");

    try {
      this.session = await this.ai.live.music.connect({
        model: LYRIA_MODEL,
        callbacks: {
          onmessage: (msg) => {
            if (msg.audioChunk?.data) {
              this.onChunk?.(msg.audioChunk.data, this.sequence++);
            }
          },
          onerror: (err) => {
            console.error("[lyria] Error:", err);
          },
          onclose: () => {
            console.log("[lyria] Session closed");
            this.playing = false;
          },
        },
      });
      console.log("[lyria] Connected");
    } catch (err) {
      console.error("[lyria] Failed to connect:", err);
      throw err;
    }
  }

  async setScene(sceneId: string): Promise<void> {
    if (!this.session) return;
    if (sceneId === this.currentSceneId) return;
    this.currentSceneId = sceneId;

    const music = SCENE_MUSIC[sceneId] || DEFAULT_MUSIC;
    console.log(`[lyria] Scene music → ${sceneId} (bpm=${music.bpm})`);

    try {
      await this.session.setWeightedPrompts({
        weightedPrompts: music.prompts,
      });
      await this.session.setMusicGenerationConfig({
        musicGenerationConfig: {
          bpm: music.bpm,
          density: music.density,
          brightness: music.brightness,
          guidance: music.guidance ?? 4.0,
        },
      });
    } catch (err) {
      console.error("[lyria] Failed to set scene music:", err);
    }
  }

  async play(sceneId: string): Promise<void> {
    if (!this.session || this.playing) return;
    await this.setScene(sceneId);
    this.session.play();
    this.playing = true;
    console.log("[lyria] Playback started");
  }

  async updateScene(sceneId: string): Promise<void> {
    if (!this.session || !this.playing) return;
    await this.setScene(sceneId);
  }

  close(): void {
    try {
      this.session?.close();
    } catch {
      // ignore
    }
    this.session = null;
    this.playing = false;
    console.log("[lyria] Disconnected");
  }
}
