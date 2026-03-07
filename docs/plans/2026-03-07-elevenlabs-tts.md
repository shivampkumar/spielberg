# ElevenLabs TTS Replacement Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace Gemini Live's built-in audio output with ElevenLabs TTS, using per-character voices from `data/world-bible.json`.

**Architecture:** Switch Gemini Live to TEXT response modality. Collect text output, parse NPC name, look up ElevenLabs voice ID, stream TTS audio back to client via WebSocket. Client-side stays unchanged (already plays PCM from binary WS messages).

**Tech Stack:** Python `httpx` (streaming), ElevenLabs REST API v1, PCM 24kHz output format.

---

### Task 1: Create `elevenlabs_tts.py` module

**Files:**
- Create: `elevenlabs_tts.py`

**Step 1: Write the ElevenLabs TTS module**

```python
"""ElevenLabs TTS with per-character voice routing."""
import json, logging, os
import httpx

logger = logging.getLogger(__name__)

ELEVENLABS_API_URL = "https://api.elevenlabs.io/v1/text-to-speech"
MAX_RETRIES = 2
BASE_DELAY = 1.0
DEFAULT_VOICE_ID = "pNInz6obpgDQGcFmaJgB"  # fallback voice

_voice_map: dict[str, str] = {}


def load_voice_map(world_bible_path: str = "data/world-bible.json"):
    """Load character name -> ElevenLabs voice ID mapping from world bible."""
    global _voice_map
    try:
        with open(world_bible_path) as f:
            data = json.load(f)
        for char in data.get("characters", []):
            vid = char.get("elevenLabsVoiceId")
            if vid:
                # Map both character id and name (lowercased) for flexible lookup
                _voice_map[char["id"].lower()] = vid
                _voice_map[char["name"].lower()] = vid
        logger.info(f"Loaded {len(data.get('characters', []))} voice mappings")
    except Exception as e:
        logger.warning(f"Failed to load voice map: {e}")


def get_voice_id(npc_name: str) -> str:
    """Look up voice ID by NPC name, fall back to default."""
    if not npc_name:
        return DEFAULT_VOICE_ID
    return _voice_map.get(npc_name.lower(), DEFAULT_VOICE_ID)


async def synthesize_speech(text: str, voice_id: str | None = None) -> bytes | None:
    """Call ElevenLabs TTS API, return raw PCM bytes or None on failure.

    Streams the response and returns accumulated bytes.
    Uses PCM 24kHz signed 16-bit little-endian output to match
    the existing client playback format.
    """
    api_key = os.getenv("ELEVENLABS_API_KEY")
    if not api_key:
        logger.error("ELEVENLABS_API_KEY not set")
        return None

    vid = voice_id or DEFAULT_VOICE_ID
    url = f"{ELEVENLABS_API_URL}/{vid}"

    headers = {
        "xi-api-key": api_key,
        "Content-Type": "application/json",
    }
    body = {
        "text": text,
        "model_id": "eleven_v3",
        "voice_settings": {
            "stability": 0.5,
            "similarity_boost": 0.75,
            "style": 0.3,
        },
    }
    params = {
        "optimize_streaming_latency": "2",
        "output_format": "pcm_24000",
    }

    import asyncio
    for attempt in range(MAX_RETRIES + 1):
        try:
            async with httpx.AsyncClient(timeout=30.0) as client:
                response = await client.post(
                    url, headers=headers, json=body, params=params
                )

                if response.status_code == 429 and attempt < MAX_RETRIES:
                    delay = BASE_DELAY * (2 ** attempt)
                    logger.warning(f"ElevenLabs rate limited, retry in {delay}s")
                    await asyncio.sleep(delay)
                    continue

                if response.status_code != 200:
                    logger.error(f"ElevenLabs {response.status_code}: {response.text[:200]}")
                    return None

                return response.content

        except Exception as e:
            logger.error(f"ElevenLabs TTS error: {e}")
            if attempt < MAX_RETRIES:
                await asyncio.sleep(BASE_DELAY * (2 ** attempt))
                continue
            return None

    return None


async def stream_speech(text: str, voice_id: str | None = None, chunk_callback=None):
    """Stream ElevenLabs TTS audio, calling chunk_callback with each PCM chunk.

    This provides lower latency by sending audio to the client as it arrives
    rather than waiting for the full response.
    """
    api_key = os.getenv("ELEVENLABS_API_KEY")
    if not api_key:
        logger.error("ELEVENLABS_API_KEY not set")
        return

    vid = voice_id or DEFAULT_VOICE_ID
    url = f"{ELEVENLABS_API_URL}/{vid}/stream"

    headers = {
        "xi-api-key": api_key,
        "Content-Type": "application/json",
    }
    body = {
        "text": text,
        "model_id": "eleven_v3",
        "voice_settings": {
            "stability": 0.5,
            "similarity_boost": 0.75,
            "style": 0.3,
        },
    }
    params = {
        "optimize_streaming_latency": "2",
        "output_format": "pcm_24000",
    }

    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            async with client.stream(
                "POST", url, headers=headers, json=body, params=params
            ) as response:
                if response.status_code != 200:
                    error_body = await response.aread()
                    logger.error(f"ElevenLabs stream {response.status_code}: {error_body[:200]}")
                    return
                async for chunk in response.aiter_bytes(4096):
                    if chunk_callback:
                        await chunk_callback(chunk)
    except Exception as e:
        logger.error(f"ElevenLabs stream error: {e}")
```

**Step 2: Verify the module imports cleanly**

Run: `python -c "import elevenlabs_tts; print('OK')"`
Expected: `OK`

**Step 3: Commit**

```bash
git add elevenlabs_tts.py
git commit -m "feat: add ElevenLabs TTS module with per-character voice routing"
```

---

### Task 2: Switch Gemini Live to TEXT output mode

**Files:**
- Modify: `gemini_live.py:67-79` (config block)
- Modify: `gemini_live.py:106-151` (receive loop + yielding)

**Step 1: Change response modality and remove audio output callback**

In `gemini_live.py`, update `start_session`:

1. Change method signature — remove `audio_output_callback` and `audio_interrupt_callback` params.

2. Change config:
```python
config = types.LiveConnectConfig(
    response_modalities=[types.Modality.TEXT],
    system_instruction=types.Content(parts=[types.Part(text=SYSTEM_PROMPT)]),
    input_audio_transcription=types.AudioTranscriptionConfig(),
    tools=self.tools,
    context_window_compression=types.ContextWindowCompressionConfig(
        trigger_tokens=100000,
        sliding_window=types.SlidingWindow(target_tokens=50000),
    ),
)
```

Key removals:
- `response_modalities` changes from `AUDIO` to `TEXT`
- Remove `speech_config` (no longer needed — ElevenLabs handles voice)
- Remove `output_audio_transcription` (Gemini outputs text directly)

3. In `receive_loop`, replace the `inline_data` audio handling with text part handling:

```python
if sc.model_turn:
    for p in sc.model_turn.parts:
        if p.text:
            await eq.put({"type": "gemini_text", "text": p.text})
```

Remove the `audio_output_callback` and `audio_interrupt_callback` calls entirely. Keep the `interrupted` event yield (the caller handles playback cancellation).

**Step 2: Verify Gemini Live still starts without errors**

Run: `python -c "from gemini_live import GeminiLive; print('OK')"`
Expected: `OK`

**Step 3: Commit**

```bash
git add gemini_live.py
git commit -m "feat: switch Gemini Live to TEXT response modality"
```

---

### Task 3: Wire ElevenLabs TTS into main.py

**Files:**
- Modify: `main.py:9` (imports)
- Modify: `main.py:110-225` (websocket_endpoint)

**Step 1: Add imports and load voice map at startup**

At top of `main.py`, add:
```python
from elevenlabs_tts import load_voice_map, get_voice_id, stream_speech
```

After `SCENE_ASSETS, CHARACTER_ASSETS = load_asset_manifest()`, add:
```python
load_voice_map()
```

**Step 2: Update websocket_endpoint**

Key changes inside `websocket_endpoint`:

1. Remove the `audio_out` callback (line 119).

2. Remove `audio_out` and `audio_interrupt_callback` from `gemini.start_session()` call.

3. Add a text accumulator and NPC name parser. In the event loop, handle the new `gemini_text` event type:

```python
tts_text_buffer = ""
tts_current_voice = None
tts_task: asyncio.Task | None = None

async def cancel_tts():
    nonlocal tts_task
    if tts_task and not tts_task.done():
        tts_task.cancel()
        try:
            await tts_task
        except asyncio.CancelledError:
            pass
    tts_task = None

def parse_npc_name(text):
    """Extract NPC name from 'CharacterName: dialogue' format."""
    import re
    match = re.match(r'^([A-Za-z][A-Za-z0-9 ]{0,20}):\s*', text)
    if match:
        return match.group(1), text[match.end():]
    return None, text

async for event in gemini.start_session(audio_q, video_q, text_q):
    if not event:
        continue
    if event.get("type") == "gemini_text":
        text = event["text"]
        # First text chunk of a turn — parse NPC name for voice selection
        if not tts_text_buffer:
            npc_name, text_body = parse_npc_name(text)
            if npc_name:
                tts_current_voice = get_voice_id(npc_name)
            else:
                tts_current_voice = get_voice_id("")
        tts_text_buffer += text
        # Forward as transcript for the UI
        await ws.send_json({"type": "gemini", "text": text})

    elif event.get("type") == "turn_complete":
        # Full text collected — send to ElevenLabs for TTS
        if tts_text_buffer.strip():
            buffer = tts_text_buffer
            voice = tts_current_voice

            async def do_tts(t, v):
                try:
                    await stream_speech(t, v, chunk_callback=lambda chunk: ws.send_bytes(chunk))
                except Exception as e:
                    logger.error(f"TTS streaming error: {e}")

            tts_task = asyncio.create_task(do_tts(buffer, voice))
        tts_text_buffer = ""
        tts_current_voice = None
        await ws.send_json(event)

    elif event.get("type") == "interrupted":
        await cancel_tts()
        tts_text_buffer = ""
        tts_current_voice = None
        await ws.send_json(event)

    else:
        # Pass through all other events (user transcriptions, tool_call, error, etc.)
        await ws.send_json(event)
```

**Step 3: Verify the server starts**

Run: `python -c "from main import app; print('OK')"`
Expected: `OK`

**Step 4: Commit**

```bash
git add main.py
git commit -m "feat: wire ElevenLabs TTS into WebSocket endpoint with per-character voices"
```

---

### Task 4: Update environment and dependencies

**Files:**
- Modify: `requirements.txt`
- Modify: `.env` (user action — just document)

**Step 1: Verify httpx is already in requirements.txt**

`httpx` is already present in `requirements.txt`. No new dependencies needed — we use `httpx` for streaming HTTP to ElevenLabs.

**Step 2: Add ELEVENLABS_API_KEY to .env.example if it exists, otherwise document**

Check for `.env.example`:
```bash
ls .env.example 2>/dev/null && echo "exists" || echo "no .env.example"
```

If it exists, add `ELEVENLABS_API_KEY=` to it. Otherwise, just note in commit message.

**Step 3: Commit**

```bash
git add requirements.txt .env.example 2>/dev/null
git commit -m "chore: document ELEVENLABS_API_KEY env var"
```

---

### Task 5: Manual integration test

**Step 1: Set env vars and start server**

```bash
export ELEVENLABS_API_KEY=<your-key>
export GOOGLE_API_KEY=<your-key>
python main.py
```

**Step 2: Open http://localhost:8000 and verify:**

1. Game starts, Gemini responds with text (visible in transcript)
2. Audio plays back through ElevenLabs (PCM via WebSocket)
3. Different NPCs use different voices (check logs for voice ID selection)
4. Interrupting (clicking mic while NPC speaks) cancels TTS
5. Tool calls (`advance_scene`) still work correctly

**Step 3: Commit any fixes from testing**

---

### Task 6: Clean up Gemini audio voice config references

**Files:**
- Modify: `gemini_live.py` — remove VOICE PERFORMANCE GUIDE from system prompt (ElevenLabs handles voices now, Gemini only produces text)

**Step 1: Trim system prompt**

Remove or simplify the `VOICE PERFORMANCE GUIDE` section and `AUDIO PROFILE` blocks from `SYSTEM_PROMPT` in `gemini_live.py`. These guided Gemini's audio voice performance but are irrelevant in text mode. Keep the NPC personality descriptions since they still affect text output.

Replace the voice performance block with a shorter directive:
```
FORMATTING: Always prefix NPC dialogue with "CharacterName: dialogue" so the system can route to the correct voice.
```

**Step 2: Commit**

```bash
git add gemini_live.py
git commit -m "refactor: remove audio voice profiles from system prompt, add text formatting directive"
```
