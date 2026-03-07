# Gemini Live API Integration

## When to Use
When working on real-time audio/video streaming with Gemini, modifying the GeminiLive class, changing voice settings, adjusting context compression, or adding new input/output modalities.

## Where It's Used
- `gemini_live.py` — GeminiLive class, system prompt, client creation
- `main.py` — GeminiLive instantiation with tools and tool_mapping
- `scene_generator.py` — Gemini image generation (non-live, but same client)

## Key Concepts

### Client Creation
Two auth paths: API key (`GEMINI_API_KEY` or `GOOGLE_API_KEY`) or Vertex AI (`PROJECT_ID` + `LOCATION`). A shared client is created via `create_genai_client()` and reused across the session.

### LiveConnectConfig
- Response modalities: AUDIO only
- Voice: "Puck" (prebuilt)
- Transcription: enabled for both input and output
- Context compression: trigger at 100k tokens, sliding window target 50k
- Tools: passed in (e.g., `advance_scene`)

### Session Lifecycle
1. `client.aio.live.connect(model, config)` opens async context
2. Three sender tasks run concurrently: `send_audio`, `send_video`, `send_text`
3. `receive_loop` processes responses and puts events on an internal queue
4. Main loop yields events from the queue as an async generator
5. On exit, sender tasks are cancelled

### Event Types Yielded
- `{"type":"user","text":"..."}` — input transcription
- `{"type":"gemini","text":"..."}` — output transcription
- `{"type":"turn_complete"}` — Gemini finished speaking
- `{"type":"interrupted"}` — user barged in
- `{"type":"tool_call","name":"...","args":{},"result":"..."}` — tool executed
- `{"type":"error","error":"..."}` — fatal error

### Tool Call Pattern
Gemini decides when to call tools. The tool_mapping dict maps function names to async/sync callables. Results are sent back via `session.send_tool_response()`. Tools are the mechanism for game state mutation — the LLM controls when state changes happen.

### Audio Format
- Input: 16kHz PCM signed 16-bit (from browser mic)
- Output: 24kHz PCM signed 16-bit (from Gemini)
- MIME type: `audio/pcm;rate=16000`

### Backpressure
Audio and video queues have `MAX_QUEUE_SIZE = 200`. When full, frames are dropped via `put_nowait()` with `QueueFull` handling. Text queue has no limit.

## Default Model
`gemini-2.5-flash-native-audio-latest` (override via `MODEL` env var)
