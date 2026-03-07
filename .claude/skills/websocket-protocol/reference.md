# WebSocket Protocol — Code Reference

## Server WebSocket Handler (`main.py:79-198`)

```python
@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws.accept()
    game_state = GameState()
    scene_queue = asyncio.Queue()
    audio_q = asyncio.Queue(maxsize=MAX_QUEUE_SIZE)  # 200
    video_q = asyncio.Queue(maxsize=MAX_QUEUE_SIZE)
    text_q = asyncio.Queue(maxsize=MAX_QUEUE_SIZE)

    async def audio_out(data): await ws.send_bytes(data)

    tools, tool_map = build_game_tools(game_state, scene_queue, text_q)
    gemini = GeminiLive(client=client, tools=tools, tool_mapping=tool_map)

    # Receive loop — routes by message type
    async def recv():
        msg = await ws.receive()
        if msg.get("bytes"):
            audio_q.put_nowait(msg["bytes"])
        elif msg.get("text"):
            if t == "ping": await ws.send_text("pong")
            elif t == "audio_stream_end": await audio_q.put(None)
            # JSON: image, choice, restore_state, or plain text
            if p.get("type") == "restore_state":
                # hydrate game_state fields, send game_init, inject summary into text_q

    # Scene task — decoupled state + image
    async def scenes():
        sd = await scene_queue.get()
        await ws.send_json({"type": "state_update", "game_state": sd["state"], ...})
        try:
            r = await asyncio.wait_for(generate_scene_image(...), timeout=15.0)
            if r.get("image_base64"):
                await ws.send_json({"type": "scene_image", "image_base64": r["image_base64"]})
        except (asyncio.TimeoutError, Exception): ...

    # Ping — plain text every 30s
    async def ping():
        await asyncio.sleep(PING_INTERVAL)
        await ws.send_text("ping")
```

## Client WebSocket (`frontend/gemini-client.js`)

```javascript
class GeminiClient {
    constructor(config) {
        // ... callbacks: onOpen, onMessage, onClose, onError, onReconnectFailed
        this._reconnectTimer = null;
        this._isFirstConnect = true;
    }

    connect() {
        this._isFirstConnect = true;
        this._doConnect();
    }

    _closeExisting() {
        // Detach handlers and close old WebSocket to prevent leaked connections
        if (this.ws) {
            this.ws.onopen = null; this.ws.onmessage = null;
            this.ws.onclose = null; this.ws.onerror = null;
            if (this.ws.readyState === WebSocket.OPEN || ...) this.ws.close();
            this.ws = null;
        }
    }

    _doConnect() {
        this._closeExisting();
        this.ws = new WebSocket(`${proto}//${location.host}/ws`);
        const isFirst = this._isFirstConnect;
        this._isFirstConnect = false;
        this.ws.onopen = () => {
            this._startPing();
            if (this.onOpen) this.onOpen(isFirst);  // passes isFirst flag
        };
        // Also filters "pong" AND "ping" in onmessage
    }

    _cancelReconnect() {
        if (this._reconnectTimer) { clearTimeout(this._reconnectTimer); ... }
    }

    _scheduleReconnect() {
        this._cancelReconnect();
        if (attempts >= max) { this.onReconnectFailed(); return; }
        // exponential backoff with stored timer ref
    }

    disconnect() {
        this._intentionalClose = true;
        this._stopPing();
        this._cancelReconnect();
        this._closeExisting();
    }
}
```

## Client Message Routing (`frontend/main.js:26-28, 35-57`)

```javascript
onMessage: (ev) => {
    if (typeof ev.data === "string") handleMsg(JSON.parse(ev.data));
    else media.playAudio(ev.data);
}

function handleMsg(m) {
    if (m.type === "game_init") { updateHUD(); show checkpoint }
    else if (m.type === "scene_update") { updateHUD(); display image; check alive }
    else if (m.type === "state_update") { updateHUD(); show NPC name; check alive }
    else if (m.type === "scene_image") { display image }
    else if (m.type === "error") { show error in transcript }
    else if (m.type === "gemini") { append NPC dialogue }
    else if (m.type === "user") { append user text }
    else if (m.type === "turn_complete") { reset cursors }
    else if (m.type === "interrupted") { stop audio; reset cursors }
    else if (m.type === "tool_call") { update checkpoint title }
}
```

## Reconnect with State Restore (`frontend/main.js:14-24`)

```javascript
onOpen: (isFirst) => {
    media.stopAudioPlayback();
    if (isFirst) {
        localStorage.removeItem("sf_game_state");
        gemini.sendText("The player just arrived at SFO...");
    } else {
        const saved = localStorage.getItem("sf_game_state");
        if (saved) gemini.send(JSON.stringify({type: "restore_state", state: JSON.parse(saved)}));
        gemini.sendText("The player reconnected...");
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
