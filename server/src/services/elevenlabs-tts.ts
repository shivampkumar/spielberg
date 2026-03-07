import { config } from "../config.js";
import { readFileSync } from "fs";
import { resolve } from "path";

const worldBible = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../../../data/world-bible.json"), "utf-8"),
);

const voiceMap: Record<string, string> = {};
for (const char of worldBible.characters) {
  if (char.elevenLabsVoiceId) {
    voiceMap[char.id] = char.elevenLabsVoiceId;
  }
}

const DEFAULT_VOICE_ID = voiceMap["waymo_ai"] || "21m00Tcm4TlvDq8ikWAM";

console.log(`[elevenlabs] Voice map: ${Object.entries(voiceMap).map(([k, v]) => `${k}=${v.slice(0, 8)}...`).join(", ")}`);

export function getVoiceId(characterId: string): string {
  return voiceMap[characterId] || DEFAULT_VOICE_ID;
}

/**
 * Stream TTS from ElevenLabs. Calls onChunk with base64-encoded PCM chunks (24kHz mono 16-bit).
 */
export async function streamSpeech(
  text: string,
  characterId: string,
  onChunk: (base64Pcm: string) => void,
): Promise<void> {
  const apiKey = config.elevenLabsApiKey;
  if (!apiKey) {
    console.error("[elevenlabs] No API key configured (set ELEVENLABS_API_KEY in .env)");
    return;
  }

  const voiceId = getVoiceId(characterId);
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}/stream?output_format=pcm_24000&optimize_streaming_latency=3`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "xi-api-key": apiKey,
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
  });

  if (!response.ok) {
    const body = await response.text();
    console.error(`[elevenlabs] ${response.status}: ${body.slice(0, 200)}`);
    return;
  }

  const reader = response.body?.getReader();
  if (!reader) return;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.length > 0) {
      const base64 = Buffer.from(value).toString("base64");
      onChunk(base64);
    }
  }
}
