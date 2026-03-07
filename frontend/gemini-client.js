class GeminiClient {
    constructor(config) {
        this.ws = null;
        this.onOpen = config.onOpen;
        this.onMessage = config.onMessage;
        this.onClose = config.onClose;
        this.onError = config.onError;
        this._reconnectAttempts = 0;
        this._maxReconnectAttempts = 5;
        this._intentionalClose = false;
        this._pingInterval = null;
        this.onReconnectFailed = config.onReconnectFailed;
    }
    connect() {
        this._intentionalClose = false;
        this._reconnectAttempts = 0;
        this._doConnect();
    }
    _doConnect() {
        const proto = location.protocol === "https:" ? "wss:" : "ws:";
        this.ws = new WebSocket(`${proto}//${location.host}/ws`);
        this.ws.binaryType = "arraybuffer";
        this.ws.onopen = () => {
            this._reconnectAttempts = 0;
            this._startPing();
            if (this.onOpen) this.onOpen();
        };
        this.ws.onmessage = (e) => {
            if (typeof e.data === "string" && (e.data === "pong" || e.data === "ping")) return;
            if (this.onMessage) this.onMessage(e);
        };
        this.ws.onclose = (e) => {
            this._stopPing();
            if (this.onClose) this.onClose(e);
            if (!this._intentionalClose) this._scheduleReconnect();
        };
        this.ws.onerror = (e) => {
            if (this.onError) this.onError(e);
        };
    }
    _startPing() {
        this._stopPing();
        this._pingInterval = setInterval(() => {
            if (this.isConnected()) this.ws.send("ping");
        }, 25000);
    }
    _stopPing() {
        if (this._pingInterval) { clearInterval(this._pingInterval); this._pingInterval = null; }
    }
    _scheduleReconnect() {
        if (this._reconnectAttempts >= this._maxReconnectAttempts) {
            if (this.onReconnectFailed) this.onReconnectFailed();
            return;
        }
        const delay = Math.min(1000 * Math.pow(2, this._reconnectAttempts), 16000);
        this._reconnectAttempts++;
        setTimeout(() => {
            if (!this._intentionalClose) this._doConnect();
        }, delay);
    }
    send(data) { if (this.isConnected()) this.ws.send(data); }
    sendText(t) { this.send(t); }
    sendChoice(c) { this.send(JSON.stringify({ type: "choice", choice: c })); }
    sendAudioStreamEnd() { if (this.isConnected()) this.ws.send("audio_stream_end"); }
    disconnect() {
        this._intentionalClose = true;
        this._stopPing();
        if (this.ws) { this.ws.close(); this.ws = null; }
    }
    isConnected() { return this.ws && this.ws.readyState === WebSocket.OPEN; }
}
