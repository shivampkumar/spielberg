import { GoogleGenerativeAI } from "@google/generative-ai";
import { config } from "../config.js";
import type { WorldState } from "../../../shared/src/types.js";

const genAI = new GoogleGenerativeAI(config.googleApiKey);

export interface SoundDirectives {
  music: {
    prompt: string;
    mood_shift: number;
    weights: Record<string, number>;
  };
  sfx: Array<{
    prompt: string;
    duration_seconds: number;
    label: string;
  }>;
}

const FALLBACK_DIRECTIVES: SoundDirectives = {
  music: {
    prompt: "neutral ambient, light tension, sparse piano, cinematic",
    mood_shift: 0,
    weights: { tense: 0.3, upbeat: 0.2, dramatic: 0.2, melancholic: 0.3 },
  },
  sfx: [],
};

const SOUND_DIRECTIVE_PROMPT = `You are a sound design director for a dark tech comedy interactive film set in San Francisco.
Given the scene script below, output a JSON object describing exactly what sounds to play.

Narration: {narration}
Ambient description: {ambientDescription}
Scene description: {sceneDescription}
Emotional temperature: {emotionalTemperature} (scale: -1.0 = maximum dread, 0 = neutral, 1.0 = elation)
Threat level: {threatLevel} (scale: 0 = completely safe, 1.0 = immediate danger)
Story trajectory weights: {macroFutureWeights}

Return ONLY valid JSON (no markdown, no explanation):
{
  "music": {
    "prompt": "<15-40 word Lyria music generation prompt describing genre, instrumentation, tempo, mood>",
    "mood_shift": <float -1.0 to 1.0 reflecting the emotional arc>,
    "weights": {
      "tense": <0.0-1.0>,
      "upbeat": <0.0-1.0>,
      "dramatic": <0.0-1.0>,
      "melancholic": <0.0-1.0>
    }
  },
  "sfx": [
    {
      "prompt": "<specific single ambient sound event, e.g. 'ambulance siren growing louder with doppler effect'>",
      "duration_seconds": <1.0 to 22.0>,
      "label": "<2-4 word human-readable label>"
    }
  ]
}

Rules:
- sfx array: max 3 entries. Return empty array [] if no distinct sound events are clearly implied.
- sfx prompts must describe ONE specific sound (not music).
- Music trajectory by dominant macro_future_weights key:
  failure → dark ambient, minor key strings, slow tempo
  viral → energetic synth pop, major key, upbeat tempo
  lawsuit → tense procedural, staccato piano, mid tempo
  spin → slick corporate smooth jazz, upbeat undertones
  pivot → hopeful uncertainty, suspended chords, building tension
  honest → sparse acoustic guitar, reflective, slow
- Blend emotionalTemperature and threatLevel:
  high threat + negative emotional → dissonant, fast tempo, percussion
  low threat + positive emotional → warm, slower tempo, melodic
- Never invent sounds not implied by the script context.`;

export async function generateSoundDirectives(
  narration: string,
  ambientDescription: string,
  sceneDescription: string,
  worldState: Pick<WorldState, "emotionalTemperature" | "threatLevel" | "macroFutureWeights">,
): Promise<SoundDirectives> {
  const dominantFuture = Object.entries(worldState.macroFutureWeights)
    .sort(([, a], [, b]) => b - a)
    .slice(0, 2)
    .map(([k, v]) => `${k}:${v.toFixed(2)}`)
    .join(", ");

  const prompt = SOUND_DIRECTIVE_PROMPT
    .replace("{narration}", narration.slice(0, 500))
    .replace("{ambientDescription}", ambientDescription.slice(0, 200))
    .replace("{sceneDescription}", sceneDescription.slice(0, 300))
    .replace("{emotionalTemperature}", worldState.emotionalTemperature.toFixed(2))
    .replace("{threatLevel}", worldState.threatLevel.toFixed(2))
    .replace("{macroFutureWeights}", dominantFuture);

  try {
    // Use gemini-2.5-flash with thinking disabled for fast, reliable JSON output
    const model = genAI.getGenerativeModel({
      model: "gemini-2.5-flash",
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.4,
        maxOutputTokens: 1000,
        // @ts-expect-error thinkingConfig not yet in SDK types
        thinkingConfig: { thinkingBudget: 0 },
      },
    });

    const result = await model.generateContent(prompt);
    const raw = result.response.text().trim();

    // Strip markdown code fences if model wraps the JSON
    const text = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "").trim();
    const parsed = JSON.parse(text) as SoundDirectives;

    // Validate and clamp
    if (!parsed.music?.prompt) return FALLBACK_DIRECTIVES;
    parsed.music.mood_shift = Math.max(-1, Math.min(1, parsed.music.mood_shift ?? 0));
    parsed.sfx = (parsed.sfx ?? []).slice(0, 3).map((s) => ({
      ...s,
      duration_seconds: Math.max(1, Math.min(22, s.duration_seconds ?? 3)),
    }));

    return parsed;
  } catch (err) {
    console.warn("[sound-engine] Failed to generate directives:", err instanceof Error ? err.message : err);
    return FALLBACK_DIRECTIVES;
  }
}
