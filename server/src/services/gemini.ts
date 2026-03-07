import { GoogleGenerativeAI, SchemaType, type ResponseSchema } from "@google/generative-ai";
import { config } from "../config.js";
import type { ClassifiedIntent, MicroIntent, MacroFuture } from "../../../shared/src/types.js";

const genAI = new GoogleGenerativeAI(config.googleApiKey);

// ─── Rate Limiter ──────────────────────────────────────────────────

class RateLimiter {
  private timestamps: number[] = [];
  private paused = false;
  private pauseUntil = 0;

  async acquire(): Promise<void> {
    if (this.paused && Date.now() < this.pauseUntil) {
      const wait = this.pauseUntil - Date.now();
      console.log(`[rate-limiter] Paused, waiting ${Math.round(wait / 1000)}s`);
      await sleep(wait);
      this.paused = false;
    }

    const now = Date.now();
    this.timestamps = this.timestamps.filter((t) => now - t < 60_000);

    if (this.timestamps.length >= config.rateLimiter.maxRequestsPerMinute) {
      const oldest = this.timestamps[0];
      const wait = 60_000 - (now - oldest) + 1000;
      console.log(`[rate-limiter] At capacity, waiting ${Math.round(wait / 1000)}s`);
      await sleep(wait);
    }

    this.timestamps.push(Date.now());
  }

  backoff(retryDelaySeconds: number) {
    this.paused = true;
    this.pauseUntil = Date.now() + retryDelaySeconds * 1000;
    console.log(`[rate-limiter] Backing off for ${retryDelaySeconds}s`);
  }
}

const rateLimiter = new RateLimiter();

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function extractRetryDelay(error: unknown): number | null {
  if (error && typeof error === "object" && "errorDetails" in error) {
    const details = (error as any).errorDetails;
    if (Array.isArray(details)) {
      for (const d of details) {
        if (d?.retryDelay) {
          const match = String(d.retryDelay).match(/(\d+)/);
          if (match) return parseInt(match[1]);
        }
      }
    }
  }
  return null;
}

async function withRetry<T>(
  fn: () => Promise<T>,
  label: string,
): Promise<T> {
  let lastError: unknown;

  for (let attempt = 0; attempt < config.rateLimiter.retryAttempts; attempt++) {
    try {
      await rateLimiter.acquire();
      return await fn();
    } catch (error: any) {
      lastError = error;
      const status = error?.status;

      if (status === 429) {
        const retryDelay = extractRetryDelay(error) || 30;
        rateLimiter.backoff(retryDelay + 5);
        const delay = Math.min(
          config.rateLimiter.baseDelayMs * Math.pow(2, attempt) + retryDelay * 1000,
          config.rateLimiter.maxDelayMs,
        );
        console.log(`[${label}] 429 rate limit, retry ${attempt + 1}/${config.rateLimiter.retryAttempts} in ${Math.round(delay / 1000)}s`);
        await sleep(delay);
        continue;
      }

      if (status === 503) {
        const delay = config.rateLimiter.baseDelayMs * Math.pow(2, attempt);
        console.log(`[${label}] 503 overloaded, retry ${attempt + 1}/${config.rateLimiter.retryAttempts} in ${Math.round(delay / 1000)}s`);
        await sleep(delay);
        continue;
      }

      console.error(`[${label}] Error (attempt ${attempt + 1}):`, error?.message || error);
      if (attempt < config.rateLimiter.retryAttempts - 1) {
        await sleep(config.rateLimiter.baseDelayMs * Math.pow(2, attempt));
      }
    }
  }

  throw lastError;
}

/**
 * Try fn with the primary model, on failure try with a fallback model.
 */
async function withFallback<T>(
  primary: () => Promise<T>,
  fallback: (() => Promise<T>) | null,
  label: string,
): Promise<T> {
  try {
    return await withRetry(primary, label);
  } catch (err) {
    if (fallback) {
      console.log(`[${label}] Primary failed, trying fallback model`);
      return await withRetry(fallback, `${label}:fallback`);
    }
    throw err;
  }
}

// ─── Intent Classification ─────────────────────────────────────────

const intentSchema: ResponseSchema = {
  type: SchemaType.OBJECT,
  properties: {
    primaryIntent: {
      type: SchemaType.STRING,
      enum: [
        "advance", "inspect", "talk", "help", "attack", "evade", "wait",
        "joke", "flirt", "use_object", "break_scene", "confront", "deceive",
        "surrender", "investigate",
      ],
    },
    secondaryIntent: { type: SchemaType.STRING, nullable: true },
    target: { type: SchemaType.STRING, nullable: true },
    tone: {
      type: SchemaType.STRING,
      enum: ["neutral", "aggressive", "friendly", "fearful", "seductive", "humorous", "desperate"],
    },
    emotion: {
      type: SchemaType.STRING,
      enum: ["calm", "angry", "scared", "excited", "sad", "amused", "suspicious", "determined"],
    },
    confidence: { type: SchemaType.NUMBER },
    safetyFlags: { type: SchemaType.ARRAY, items: { type: SchemaType.STRING } },
    cinematicWeight: { type: SchemaType.NUMBER },
    suggestedMacroFuture: {
      type: SchemaType.STRING,
      enum: ["pivot", "viral", "lawsuit", "spin", "honest", "failure"],
    },
    narrativeResponse: { type: SchemaType.STRING },
  },
  required: [
    "primaryIntent", "tone", "emotion", "confidence",
    "cinematicWeight", "suggestedMacroFuture", "narrativeResponse",
  ],
};

function makeClassifier(modelName: string) {
  return async (prompt: string): Promise<ClassifiedIntent> => {
    const model = genAI.getGenerativeModel({
      model: modelName,
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: intentSchema,
        temperature: 0.3,
      },
    });

    const result = await model.generateContent(prompt);
    const text = result.response.text();
    const parsed = JSON.parse(text);

    return {
      primaryIntent: parsed.primaryIntent as MicroIntent,
      secondaryIntent: (parsed.secondaryIntent as MicroIntent) || null,
      target: parsed.target || null,
      tone: parsed.tone,
      emotion: parsed.emotion,
      confidence: Math.min(1, Math.max(0, parsed.confidence)),
      safetyFlags: parsed.safetyFlags || [],
      cinematicWeight: Math.min(1, Math.max(0, parsed.cinematicWeight)),
      suggestedMacroFuture: parsed.suggestedMacroFuture as MacroFuture,
      narrativeResponse: parsed.narrativeResponse,
    };
  };
}

export async function classifyIntent(prompt: string): Promise<ClassifiedIntent> {
  return withFallback(
    () => makeClassifier(config.models.classifier)(prompt),
    () => makeClassifier("gemini-2.5-flash")(prompt),
    "classifyIntent",
  );
}

// ─── Narration ─────────────────────────────────────────────────────

export async function generateNarration(prompt: string): Promise<string> {
  return withFallback(
    async () => {
      const model = genAI.getGenerativeModel({
        model: config.models.classifier,
        generationConfig: { temperature: 0.8, maxOutputTokens: 300 },
      });
      const result = await model.generateContent(prompt);
      return result.response.text().trim();
    },
    async () => {
      const model = genAI.getGenerativeModel({
        model: "gemini-2.5-flash",
        generationConfig: { temperature: 0.8, maxOutputTokens: 300 },
      });
      const result = await model.generateContent(prompt);
      return result.response.text().trim();
    },
    "generateNarration",
  );
}

// ─── Image Generation ──────────────────────────────────────────────

function makeImageGenerator(modelName: string) {
  return async (prompt: string): Promise<string | null> => {
    const model = genAI.getGenerativeModel({
      model: modelName,
      generationConfig: {
        // @ts-expect-error responseModalities may not be in types yet
        responseModalities: ["IMAGE", "TEXT"],
      },
    });

    const result = await model.generateContent(prompt);
    const response = result.response;

    for (const candidate of response.candidates || []) {
      for (const part of candidate.content?.parts || []) {
        if (part.inlineData) {
          console.log(`[${modelName}] Image generated successfully`);
          return `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`;
        }
      }
    }

    console.warn(`[${modelName}] No image data in response`);
    return null;
  };
}

export async function generateImage(prompt: string): Promise<string | null> {
  return withFallback(
    () => makeImageGenerator(config.models.imageGen)(prompt),
    () => makeImageGenerator(config.models.imageGenFallback)(prompt),
    "generateImage",
  );
}

// ─── Audio Transcription ───────────────────────────────────────────

export async function transcribeAudio(
  audioBase64: string,
  mimeType: string = "audio/webm",
): Promise<string> {
  return withFallback(
    async () => {
      const model = genAI.getGenerativeModel({
        model: config.models.classifier,
        generationConfig: { temperature: 0.1, maxOutputTokens: 200 },
      });

      const result = await model.generateContent([
        { text: "Transcribe the following audio exactly. Return ONLY the spoken words, nothing else. If you cannot understand the audio, return 'I mumble something unintelligible.'" },
        {
          inlineData: {
            mimeType,
            data: audioBase64,
          },
        },
      ]);

      const text = result.response.text().trim();
      console.log(`[transcribe] "${text}"`);
      return text || "I say nothing.";
    },
    async () => {
      const model = genAI.getGenerativeModel({
        model: "gemini-2.5-flash",
        generationConfig: { temperature: 0.1, maxOutputTokens: 200 },
      });

      const result = await model.generateContent([
        { text: "Transcribe the following audio exactly. Return ONLY the spoken words, nothing else." },
        {
          inlineData: {
            mimeType,
            data: audioBase64,
          },
        },
      ]);

      return result.response.text().trim() || "I say nothing.";
    },
    "transcribeAudio",
  );
}

// ─── Video Generation (Veo3) ────────────────────────────────────────

import { GoogleGenAI } from "@google/genai";

const genAINew = new GoogleGenAI({ apiKey: config.googleApiKey });

export async function generateVideo(
  prompt: string,
  outputPath: string,
): Promise<string | null> {
  try {
    console.log(`[veo] Starting video generation...`);
    let operation = await genAINew.models.generateVideos({
      model: config.models.video,
      prompt,
    });

    while (!operation.done) {
      console.log("[veo] Waiting for video generation...");
      await sleep(10_000);
      operation = await genAINew.operations.getVideosOperation({ operation });
    }

    const video = operation.response?.generatedVideos?.[0]?.video;
    if (!video) {
      console.warn("[veo] No video in response");
      return null;
    }

    await genAINew.files.download({ file: video, downloadPath: outputPath });
    console.log(`[veo] Video saved to ${outputPath}`);
    return outputPath;
  } catch (error: any) {
    console.error(`[veo] Video generation failed:`, error?.message || error);
    return null;
  }
}

// ─── Voice Generation (ElevenLabs) ─────────────────────────────────

const ELEVENLABS_MAX_RETRIES = 2;
const ELEVENLABS_BASE_DELAY_MS = 1000;

export async function generateVoice(
  text: string,
  voiceId?: string,
): Promise<Buffer | null> {
  if (!config.elevenLabsApiKey) return null;

  const id = voiceId || config.voice.characterVoices.founder;

  for (let attempt = 0; attempt <= ELEVENLABS_MAX_RETRIES; attempt++) {
    try {
      const response = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${id}?optimize_streaming_latency=2&output_format=mp3_22050_32`,
        {
          method: "POST",
          headers: {
            "xi-api-key": config.elevenLabsApiKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            text,
            model_id: "eleven_v3",
            voice_settings: {
              stability: 0.5,
              similarity_boost: 0.75,
              style: 0.3,
            },
          }),
        },
      );

      if (response.status === 429 && attempt < ELEVENLABS_MAX_RETRIES) {
        const delay = ELEVENLABS_BASE_DELAY_MS * 2 ** attempt;
        console.warn(`[elevenlabs] Rate limited, retrying in ${delay}ms (attempt ${attempt + 1})`);
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }

      if (!response.ok) {
        console.error(`[elevenlabs] ${response.status}: ${await response.text()}`);
        return null;
      }

      const arrayBuffer = await response.arrayBuffer();
      return Buffer.from(arrayBuffer);
    } catch (error) {
      console.error("[elevenlabs] Voice generation failed:", error);
      return null;
    }
  }

  return null;
}
