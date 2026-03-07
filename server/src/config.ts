import dotenv from "dotenv";
import { resolve } from "path";

dotenv.config({ path: resolve(import.meta.dirname, "../../.env") });

export const config = {
  port: parseInt(process.env.PORT || "3001"),
  googleApiKey: process.env.GOOGLE_AI_API_KEY || "",
  lyriaApiKey: process.env.LYRIA_API_KEY || process.env.GOOGLE_AI_API_KEY || "",
  elevenLabsApiKey: process.env.ELEVENLABS_API_KEY || "",
  overshootApiKey: process.env.OVERSHOOT_API_KEY || "",
  sound: {
    enabled: process.env.SOUND_ENABLED !== "false",
  },
  models: {
    classifier: "gemini-3-flash-preview",
    narrator: "gemini-3-flash-preview",
    imageGen: "gemini-3.1-flash-image-preview",
    imageGenFallback: "gemini-2.5-flash-image",
    live: "gemini-2.5-flash-native-audio-preview-12-2025",
    video: "veo-3.0-fast-generate-001",
    videoHero: "veo-3.1-generate-preview",
  },
  generation: {
    maxConcurrentJobs: 1,
    jobTimeoutMs: 45_000,
    precomputeDepth: 1,
    branchWidth: 3,
    delayBetweenJobsMs: 2000,
  },
  rateLimiter: {
    maxRequestsPerMinute: 10,
    retryAttempts: 3,
    baseDelayMs: 5000,
    maxDelayMs: 60_000,
  },
  playback: {
    defaultSceneDurationMs: 8000,
    transitionDurationMs: 1500,
    fallbackTimeoutMs: 5000,
  },
  timer: {
    totalMs: 180_000, // 3 minutes
    ambientEventIntervalMs: 12_000,
  },
  voice: {
    provider: "elevenlabs" as "gemini-live" | "elevenlabs",
    narratorVoiceId: "TxGEqnHWrfWFTfGW9XjX",
    characterVoices: {
      narrator:  "TxGEqnHWrfWFTfGW9XjX",
      founder:   "pNInz6obpgDQGcFmaJgB",
      waymo_ai:  "21m00Tcm4TlvDq8ikWAM",
      tiktoker:  "MF3mGyEYCl7XYWbV9V6O",
      investor:  "VR6AewLTigWG4xSOukaG",
    } as Record<string, string>,
  },
  overshoot: {
    baseUrl: "https://api.overshoot.ai/v0.2",
    model: "Qwen/Qwen3.5-9B",
    prompt: 'Describe this person\'s facial expression and emotional state. Return JSON: {"expression": "smiling|shocked|confused|bored|laughing|scared|neutral|angry", "emotion": "amused|surprised|confused|disengaged|delighted|frightened|calm|frustrated", "intensity": 0.0-1.0}',
    intervalSeconds: 2,
  },
} as const;

if (!config.googleApiKey) {
  console.error("GOOGLE_AI_API_KEY is required in .env");
  process.exit(1);
}
