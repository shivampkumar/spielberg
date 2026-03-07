# WebSocket Protocol — Code Reference

## Server WebSocket Handler (`main.py:66-141`)

```python
@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws.accept()
    game_state = GameState()
    scene_queue = asyncio.Queue()
    audio_q = asyncio.Queue(maxsize=MAX_QUEUE_SIZE)  # 200
    video_q = asyncio.Queue(maxsize=MAX_QUEUE_SIZE)
    text_q = asyncio.Queue(maxsize=MAX_QUEUE_SIZE)

    # Audio output callback — sends binary PCM to client
    async def audio_out(data): await ws.send_bytes(data)

    # Build tools and start Gemini session
    tools, tool_map = build_game_tools(game_state, scene_queue)
    gemini = GeminiLive(client=client, tools=tools, tool_mapping=tool_map)

    # Receive loop handles routing by message type
    async def recv():
        msg = await ws.receive()
        if msg.get("bytes"):
            audio_q.put_nowait(msg["bytes"])       # Binary → audio queue
        elif msg.get("text"):
            if t == "ping": await ws.send_text("pong")
            elif t == "audio_stream_end": await audio_q.put(None)
            # JSON parsing for image/choice/text...

    # Scene image generation runs in background
    async def scenes():
        sd = await scene_queue.get()
        r = await generate_scene_image(sd["scene_description"], client=client)
        await ws.send_json({"type":"scene_update", ...})

    # Ping keep-alive every 30s
    async def ping():
        await asyncio.sleep(PING_INTERVAL)
        await ws.send_text("ping")
```

## Client WebSocket (`frontend/gemini-client.js`)

```javascript
class GeminiClient {
    connect() {
        const proto = location.protocol === "https:" ? "wss:" : "ws:";
        this.ws = new WebSocket(`${proto}//${location.host}/ws`);
        this.ws.binaryType = "arraybuffer";
    }

    // Send methods
    send(data) { this.ws.send(data); }              // Binary audio
    sendText(t) { this.send(t); }                    // Plain text
    sendChoice(c) { this.send(JSON.stringify({ type: "choice", choice: c })); }
    sendAudioStreamEnd() { this.ws.send("audio_stream_end"); }

    // Reconnection with exponential backoff
    _scheduleReconnect() {
        const delay = Math.min(1000 * Math.pow(2, this._reconnectAttempts), 16000);
        this._reconnectAttempts++;
        setTimeout(() => this._doConnect(), delay);
    }
}
```

## Message Routing (`frontend/main.js:18-19`)

```javascript
// Binary = audio playback, Text = JSON parse → handleMsg
onMessage: (ev) => {
    if (typeof ev.data === "string") {
        handleMsg(JSON.parse(ev.data));
    } else {
        media.playAudio(ev.data);  // ArrayBuffer → PCM playback
    }
}
```

## Adding a New Message Type

Server side — send new JSON type:
```python
await ws.send_json({"type": "new_type", "data": "..."})
```

Client side — handle in `handleMsg()`:
```javascript
function handleMsg(m) {
    // ... existing handlers
    else if (m.type === "new_type") {
        // handle it
    }
}
```
