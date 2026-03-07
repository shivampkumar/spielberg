# WebSocket Protocol

## When to Use
When modifying the client-server communication, adding new message types, changing the reconnection logic, or debugging connection issues.

## Where It's Used
- `main.py:66-141` — Server-side WebSocket handler (`/ws` endpoint)
- `frontend/gemini-client.js` — Client-side WebSocket wrapper
- `frontend/main.js:18-19` — Message routing (binary → audio playback, text → JSON parse → handleMsg)

## Protocol Overview

Single WebSocket connection at `/ws` carries both binary audio and JSON text messages.

### Client → Server

| Format | Content | Handling |
|--------|---------|----------|
| Binary | Raw PCM audio (16kHz, Int16) | `audio_q.put_nowait()` — dropped if queue full |
| Text `"ping"` | Keep-alive | Server responds `"pong"` |
| Text `"audio_stream_end"` | Mic recording stopped | `audio_q.put(None)` signals end |
| JSON `{"type":"image","data":"<base64>"}` | Camera frame | `video_q.put_nowait()` — dropped if full |
| JSON `{"type":"choice","choice":"<text>"}` | Player choice | `text_q.put("Player chose: ...")` |
| Plain text | Conversation input | `text_q.put(text)` |

### Server → Client

| Format | Content |
|--------|---------|
| Binary | PCM audio chunks (24kHz, Int16, little-endian) |
| JSON `{"type":"ping"}` | Keep-alive (30s interval) |
| JSON `{"type":"game_init",...}` | Initial checkpoint + game state |
| JSON `{"type":"scene_update",...}` | Scene image (base64) + game state |
| JSON `{"type":"user","text":"..."}` | Transcribed user speech |
| JSON `{"type":"gemini","text":"..."}` | Gemini output (streamed incrementally) |
| JSON `{"type":"turn_complete"}` | Gemini finished speaking |
| JSON `{"type":"interrupted"}` | User barged in |
| JSON `{"type":"tool_call",...}` | Tool executed with args + result |

### Connection Lifecycle
1. Client calls `gemini.connect()` after flash intro
2. Server accepts, creates queues, starts GeminiLive session
3. Server sends `game_init` immediately
4. Client sends initial text prompt to start NPC dialogue
5. Bidirectional streaming until disconnect
6. On disconnect: server cancels all tasks, closes socket

### Reconnection (Client-Side)
- Exponential backoff: `min(1000 * 2^attempts, 16000)` ms
- Max 5 attempts before giving up
- `_intentionalClose` flag prevents reconnect on manual disconnect
- Ping every 25s to keep connection alive

### Queue Architecture (Server-Side)
Three separate `asyncio.Queue` instances decouple input types:
- `audio_q` (maxsize=200) — binary PCM chunks
- `video_q` (maxsize=200) — JPEG camera frames
- `text_q` (unbounded) — text messages and choices
