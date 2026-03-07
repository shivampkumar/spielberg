# ElevenLabs Per-Character Voice Routing — Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Switch from Gemini's single-voice audio output to per-character ElevenLabs TTS so each character has a distinct voice.

**Architecture:** Gemini Live switches from `responseModalities: ["AUDIO"]` to `["TEXT"]`. Server detects which character is speaking from text prefixes (e.g. "The Waymo:", "Zara:"), looks up the ElevenLabs voice ID from world-bible.json, calls ElevenLabs streaming TTS, and sends PCM audio chunks back to the client via the existing `audio_response` WebSocket message. Client audio playback is unchanged.

**Tech Stack:** Gemini Live API (text mode), ElevenLabs streaming TTS API (`eleven_v3`), Node.js server (TypeScript), existing WebSocket protocol.

---

### Task 1: Switch Gemini Live to Text Output

**Files:**
- Modify: `server/src/services/live-api.ts:202-226` (sendSetup)
- Modify: `server/src/services/live-api.ts:151-181` (message handler)

**Step 1: Change sendSetup to request TEXT instead of AUDIO**

In `sendSetup()`, replace the setup config:

```ts
this.ws.send(JSON.stringify({
  setup: {
    model: `models/${config.models.live}`,
    generationConfig: {
      responseModalities: ["TEXT"],
    },
    systemInstruction: {
      parts: [{ text: prompt }],
    },
  },
}));
```

Remove `speechConfig` and `outputAudioTranscription` — they're audio-only features.

**Step 2: Update the message handler to read text from modelTurn parts**

In the `ws.on("message")` handler, text now comes from `modelTurn.parts[].text` instead of `outputTranscription.text`. Update:

```ts
if (msg.serverContent) {
  const parts = msg.serverContent.modelTurn?.parts || [];
  for (const part of parts) {
    if (part.text) {
      this.textBuffer += part.text;
      this.emit({ type: "text", text: part.text });
      this.checkForSceneTransition(part.text);
    }
  }

  if (msg.serverContent.turnComplete) {
    this.emit({ type: "turn_complete" });
    this.textBuffer = "";
  }
}
```

Remove the audio emission block (`part.inlineData` handling) and `outputTranscription` handling entirely.

**Step 3: Run the server and verify Gemini outputs properly formatted text**

Run: `npm run dev`
- Connect via the web UI
- Verify server logs show `[ai]` transcript lines with character prefixes like "The Waymo:", "Zara:", "Marcus:"
- Verify `[SCENE:xxx]` transitions still appear in text
- Verify no audio is sent (expected — we haven't wired ElevenLabs yet)

**Step 4: Commit**

```bash
git add server/src/services/live-api.ts
git commit -m "feat: switch Gemini Live to text output mode"
```

---

### Task 2: Create ElevenLabs TTS Service (Server)

**Files:**
- Create: `server/src/services/elevenlabs-tts.ts`

**Step 1: Write the ElevenLabs streaming TTS service**

```ts
import { config } from "../config.js";
import { readFileSync } from "fs";
import { resolve } from "path";

// Load voice map from world-bible.json at startup
const worldBible = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../../../data/world-bible.json"), "utf-8"),
);

const voiceMap: Record<string, string> = {};
for (const char of worldBible.characters) {
  if (char.elevenLabsVoiceId) {
    voiceMap[char.id] = char.elevenLabsVoiceId;
    voiceMap[char.name.toLowerCase()] = char.elevenLabsVoiceId;
  }
}

const DEFAULT_VOICE_ID = voiceMap["waymo_ai"] || "21m00Tcm4TlvDq8ikWAM";

console.log(`[elevenlabs] Voice map loaded: ${Object.keys(voiceMap).filter(k => !k.includes(" ")).join(", ")}`);

export function getVoiceId(characterId: string): string {
  return voiceMap[characterId] || voiceMap[characterId.toLowerCase()] || DEFAULT_VOICE_ID;
}

/**
 * Stream TTS from ElevenLabs. Calls onChunk with base64-encoded PCM chunks (24kHz mono 16-bit).
 * Returns when the full response has been streamed.
 */
export async function streamSpeech(
  text: string,
  characterId: string,
  onChunk: (base64Pcm: string) => void,
): Promise<void> {
  const apiKey = config.elevenLabsApiKey;
  if (!apiKey) {
    console.error("[elevenlabs] No API key configured");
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
      // Convert raw PCM bytes to base64 for WebSocket transport
      const base64 = Buffer.from(value).toString("base64");
      onChunk(base64);
    }
  }
}
```

**Step 2: Commit**

```bash
git add server/src/services/elevenlabs-tts.ts
git commit -m "feat: add ElevenLabs streaming TTS service with per-character voice routing"
```

---

### Task 3: Add Speaker Detection + TTS Routing in index.ts

**Files:**
- Modify: `server/src/index.ts:228-260` (live event handler)

**Step 1: Add speaker detection patterns and TTS routing**

At the top of `index.ts`, add import:

```ts
import { streamSpeech } from "./services/elevenlabs-tts.js";
```

Add speaker detection (same patterns as the frontend `useEngine.ts`):

```ts
const SPEAKER_PATTERNS: Record<string, RegExp> = {
  waymo_ai: /^(the\s+)?waymo(\s+ai)?(\s+(speaks?|says?|:))?/i,
  tiktoker: /^zara(\s+(speaks?|says?|shouts?|:))?/i,
  investor: /^marcus(\s+(speaks?|says?|:))?/i,
};

function detectSpeaker(text: string): string {
  const head = text.slice(0, 60);
  for (const [id, pattern] of Object.entries(SPEAKER_PATTERNS)) {
    if (pattern.test(head)) return id;
  }
  return "waymo_ai"; // default fallback
}
```

**Step 2: Buffer text per turn, detect speaker, route to ElevenLabs on turn_complete**

Replace the `live.onEvent` handler's `text` and `turn_complete` cases. Add a `turnTextBuffer` and `currentSpeaker` to `ConnectionState`:

```ts
interface ConnectionState {
  live: GeminiLiveSession | null;
  lyria: LyriaSession | null;
  timerStart: number | null;
  timerInterval: NodeJS.Timeout | null;
  imagePollers: NodeJS.Timeout[];
  lastSceneId: string;
  turnTextBuffer: string;
  currentSpeaker: string;
}
```

Initialize them:
```ts
const state: ConnectionState = {
  // ... existing fields ...
  turnTextBuffer: "",
  currentSpeaker: "waymo_ai",
};
```

Update the event handler:

```ts
case "text":
  if (event.text) {
    send(ws, { type: "transcript", payload: { text: event.text } });

    // Detect speaker from the first chunk of a turn
    if (state.turnTextBuffer === "") {
      const speaker = detectSpeaker(event.text);
      if (speaker) state.currentSpeaker = speaker;
    }
    state.turnTextBuffer += event.text;

    const sceneMatch = event.text.match(/\[SCENE:(\w+)\]/);
    if (sceneMatch) {
      handleSceneChange(sceneMatch[1]);
    }
  }
  break;

case "turn_complete": {
  const fullText = state.turnTextBuffer.trim();
  const speaker = state.currentSpeaker;
  state.turnTextBuffer = "";
  state.currentSpeaker = "waymo_ai";

  // Strip speaker prefix and scene tags before TTS
  const ttsText = fullText
    .replace(/\[SCENE:\w+\]/g, "")
    .replace(/^(the\s+)?waymo(\s+ai)?[:\s]*/i, "")
    .replace(/^zara[:\s]*/i, "")
    .replace(/^marcus[:\s]*/i, "")
    .trim();

  if (ttsText) {
    console.log(`[elevenlabs] Speaking as ${speaker}: "${ttsText.slice(0, 80)}..."`);
    streamSpeech(ttsText, speaker, (base64Pcm) => {
      send(ws, { type: "audio_response", payload: { audio: base64Pcm } });
    }).then(() => {
      send(ws, { type: "turn_complete", payload: {} });
    }).catch((err) => {
      console.error("[elevenlabs] TTS failed:", err);
      send(ws, { type: "turn_complete", payload: {} });
    });
  } else {
    send(ws, { type: "turn_complete", payload: {} });
  }
  break;
}
```

Note: `turn_complete` is now sent AFTER ElevenLabs finishes streaming, not immediately when Gemini finishes text generation. This keeps audio and turn signals in sync.

**Step 3: Run end-to-end test**

Run: `npm run dev`
- Connect via the web UI, start a session
- Verify server logs show `[elevenlabs] Speaking as waymo_ai: "..."` etc
- Verify audio plays in the browser with the Waymo voice
- Wait for Zara to speak — verify different voice
- Verify subtitles still display correctly
- Verify scene transitions still work

**Step 4: Commit**

```bash
git add server/src/index.ts
git commit -m "feat: wire ElevenLabs TTS with per-character voice routing into live session"
```

---

### Task 4: Handle Multi-Character Turns

**Files:**
- Modify: `server/src/index.ts` (turn_complete handler from Task 3)

Sometimes Gemini outputs multiple characters in one turn (e.g. Waymo speaks, then Zara speaks). We need to split on character announcements and TTS each segment with the correct voice.

**Step 1: Add multi-speaker splitting logic**

```ts
interface SpeechSegment {
  characterId: string;
  text: string;
}

function splitBySpeaker(text: string): SpeechSegment[] {
  // Split on character announcements
  const pattern = /(?:^|\n)\s*(?:((?:the\s+)?waymo(?:\s+ai)?)|zara|marcus)\s*[:\s]/gi;
  const segments: SpeechSegment[] = [];
  let lastIndex = 0;
  let lastSpeaker = "waymo_ai";

  const matches = [...text.matchAll(pattern)];
  if (matches.length === 0) {
    // No speaker prefix found — use default
    return [{ characterId: "waymo_ai", text: text.replace(/\[SCENE:\w+\]/g, "").trim() }];
  }

  for (const match of matches) {
    // Text before this match belongs to the previous speaker
    if (match.index! > lastIndex && lastIndex > 0) {
      const seg = text.slice(lastIndex, match.index!).replace(/\[SCENE:\w+\]/g, "").trim();
      if (seg) segments.push({ characterId: lastSpeaker, text: seg });
    }

    // Detect which speaker this match is
    const raw = match[0].toLowerCase().trim();
    if (/waymo/i.test(raw)) lastSpeaker = "waymo_ai";
    else if (/zara/i.test(raw)) lastSpeaker = "tiktoker";
    else if (/marcus/i.test(raw)) lastSpeaker = "investor";

    lastIndex = match.index! + match[0].length;
  }

  // Remaining text after last match
  const remaining = text.slice(lastIndex).replace(/\[SCENE:\w+\]/g, "").trim();
  if (remaining) segments.push({ characterId: lastSpeaker, text: remaining });

  return segments;
}
```

**Step 2: Update turn_complete to iterate segments**

Replace the TTS block in turn_complete:

```ts
case "turn_complete": {
  const fullText = state.turnTextBuffer.trim();
  state.turnTextBuffer = "";
  state.currentSpeaker = "waymo_ai";

  const segments = splitBySpeaker(fullText);

  if (segments.length > 0) {
    // Speak each segment sequentially with the correct voice
    (async () => {
      for (const seg of segments) {
        if (!seg.text) continue;
        console.log(`[elevenlabs] Speaking as ${seg.characterId}: "${seg.text.slice(0, 80)}..."`);
        await streamSpeech(seg.text, seg.characterId, (base64Pcm) => {
          send(ws, { type: "audio_response", payload: { audio: base64Pcm } });
        });
      }
      send(ws, { type: "turn_complete", payload: {} });
    })().catch((err) => {
      console.error("[elevenlabs] TTS failed:", err);
      send(ws, { type: "turn_complete", payload: {} });
    });
  } else {
    send(ws, { type: "turn_complete", payload: {} });
  }
  break;
}
```

**Step 3: Test multi-character output**

Run: `npm run dev`
- Play through until multiple characters speak in one turn
- Verify each character segment uses the correct voice
- Verify no audio gaps or overlaps between segments

**Step 4: Commit**

```bash
git add server/src/index.ts
git commit -m "feat: split multi-character turns for per-voice TTS"
```

---

### Task 5: Cleanup — Remove Dead Audio Code from live-api.ts

**Files:**
- Modify: `server/src/services/live-api.ts`

**Step 1: Remove the audio event type since we no longer emit it**

In the `LiveEventType` type, remove `"audio"`:

```ts
export type LiveEventType = "text" | "turn_complete" | "setup_complete" | "error" | "closed";
```

Remove `audio` from the `LiveEvent` interface:

```ts
interface LiveEvent {
  type: LiveEventType;
  text?: string;
  error?: string;
}
```

**Step 2: Remove the audio handling case in index.ts**

In `index.ts`, remove the `case "audio":` block from the live event handler (it's now dead code since Gemini no longer sends audio).

**Step 3: Verify everything still works**

Run: `npm run dev`
- Full playthrough, verify no regressions

**Step 4: Commit**

```bash
git add server/src/services/live-api.ts server/src/index.ts
git commit -m "refactor: remove dead Gemini audio output code"
```
