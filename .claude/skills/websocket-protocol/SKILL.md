# WebSocket Protocol

## When to Use
When modifying the client-server communication, adding new message types, changing the reconnection logic, state restoration, or debugging connection issues.

## Where It's Used
- `main.py:79-198` — Server-side WebSocket handler (`/ws` endpoint)
- `frontend/gemini-client.js` — Client-side WebSocket wrapper with reconnection
- `frontend/main.js:26-28` — Message routing (binary → audio playback, text → JSON parse → handleMsg)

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
| JSON `{"type":"restore_state","state":{...}}` | Reconnect state restore | Hydrates GameState, sends `game_init` |
| Plain text | Conversation input | `text_q.put(text)` |

### Server → Client

| Format | Content |
|--------|---------|
| Binary | PCM audio chunks (24kHz, Int16, little-endian) |
| Text `"ping"` | Keep-alive (30s interval, plain text) |
| JSON `{"type":"game_init",...}` | Initial checkpoint + game state |
| JSON `{"type":"state_update",...}` | Game state + optional NPC name (sent immediately on scene change) |
| JSON `{"type":"scene_image",...}` | Scene image base64 (sent async after generation) |
| JSON `{"type":"scene_update",...}` | Legacy: combined image + state (still supported) |
| JSON `{"type":"error",...}` | Error message (session errors, sent to client) |
| JSON `{"type":"user","text":"..."}` | Transcribed user speech |
| JSON `{"type":"gemini","text":"..."}` | Gemini output (streamed incrementally) |
| JSON `{"type":"turn_complete"}` | Gemini finished speaking |
| JSON `{"type":"interrupted"}` | User barged in |
| JSON `{"type":"tool_call",...}` | Tool executed with args + result |

### Connection Lifecycle
1. Client calls `gemini.connect()` after flash intro
2. Server accepts, creates queues, starts GeminiLive session
3. Server sends `game_init` immediately
4. Client sends initial text prompt to start NPC dialogue (first connect) or `restore_state` + reconnect prompt (reconnect)
5. Bidirectional streaming until disconnect
6. On disconnect: server cancels all tasks, closes socket

### Reconnection (Client-Side)
- `_isFirstConnect` flag tracks first vs subsequent connections
- `_closeExisting()` cleans up old WebSocket before creating new one (prevents leaked connections)
- Exponential backoff: `min(1000 * 2^attempts, 16000)` ms
- Max 5 attempts before `onReconnectFailed` callback fires
- `_intentionalClose` flag prevents reconnect on manual disconnect
- `_cancelReconnect()` clears pending reconnect timer on manual disconnect
- Ping every 25s to keep connection alive

### State Restoration on Reconnect
1. Client saves game state to `localStorage` on every `updateHUD()` call
2. On reconnect (`isFirst=false`), client sends `restore_state` message with saved state
3. Server hydrates `GameState` from payload, sends fresh `game_init`
4. Server injects story summary + checkpoint info into Gemini via `text_q`
5. On restart (game over), client clears `localStorage`

### Queue Architecture (Server-Side)
Three separate `asyncio.Queue` instances decouple input types:
- `audio_q` (maxsize=200) — binary PCM chunks
- `video_q` (maxsize=200) — JPEG camera frames
- `text_q` (maxsize=200) — text messages, choices, and system messages from tools

### Scene Update Flow (Decoupled)
Scene updates are split into two messages to prevent image gen failures from blocking state:
1. `state_update` — sent immediately with game state + NPC info
2. `scene_image` — sent after image generation (15s timeout, best-effort)
