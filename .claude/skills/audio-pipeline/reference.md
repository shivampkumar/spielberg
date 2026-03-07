# Audio Pipeline — Code Reference

## PCM AudioWorklet Processor (`frontend/pcm-processor.js`)

```javascript
class PCMProcessor extends AudioWorkletProcessor {
    constructor() { super(); this.buffer = new Float32Array(4096); this.pos = 0; }
    process(inputs) {
        const input = inputs[0][0];
        if (!input) return true;
        for (let i = 0; i < input.length; i++) {
            this.buffer[this.pos++] = input[i];
            if (this.pos >= 4096) {
                this.port.postMessage(this.buffer.slice(0));
                this.pos = 0;
            }
        }
        return true;
    }
}
registerProcessor("pcm-processor", PCMProcessor);
```

## Mic Capture (`frontend/media-handler.js:8-17`)

```javascript
async startAudio(onData) {
    await this.initializeAudio();
    this.mediaStream = await navigator.mediaDevices.getUserMedia({audio: true});
    const src = this.audioContext.createMediaStreamSource(this.mediaStream);
    this.audioWorkletNode = new AudioWorkletNode(this.audioContext, "pcm-processor");
    this.audioWorkletNode.port.onmessage = (e) => {
        if (this.isRecording) {
            const d = this._downsample(e.data, this.audioContext.sampleRate, 16000);
            onData(this._f32toI16(d));
        }
    };
    src.connect(this.audioWorkletNode);
    // Silent output to prevent feedback
    const g = this.audioContext.createGain(); g.gain.value = 0;
    this.audioWorkletNode.connect(g); g.connect(this.audioContext.destination);
    this.isRecording = true;
}
```

## Audio Playback (`frontend/media-handler.js:20-27`)

```javascript
playAudio(buf) {
    const pcm = new Int16Array(buf);
    const f = new Float32Array(pcm.length);
    for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 32768;

    const b = this.audioContext.createBuffer(1, f.length, 24000);
    b.getChannelData(0).set(f);
    const s = this.audioContext.createBufferSource();
    s.buffer = b; s.connect(this.audioContext.destination);

    // Schedule sequential playback
    const now = this.audioContext.currentTime;
    this.nextStartTime = Math.max(now, this.nextStartTime);
    s.start(this.nextStartTime);
    this.nextStartTime += b.duration;

    // Track for interrupt
    this.scheduledSources.push(s);
    s.onended = () => { /* remove from array */ };
}
```

## Downsampling (`frontend/media-handler.js:29`)

```javascript
_downsample(buf, sr, out) {
    if (out === sr) return buf;
    const r = sr / out;
    const n = Math.round(buf.length / r);
    const res = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const s = Math.round(i * r), e = Math.round((i + 1) * r);
        let a = 0, c = 0;
        for (let j = s; j < e && j < buf.length; j++) { a += buf[j]; c++; }
        res[i] = a / c;  // Average samples in window
    }
    return res;
}
```

## Interrupt Handling (`frontend/media-handler.js:28`)

```javascript
stopAudioPlayback() {
    this.scheduledSources.forEach(s => { try { s.stop(); } catch(e) {} });
    this.scheduledSources = [];
    if (this.audioContext) this.nextStartTime = this.audioContext.currentTime;
}
```

## Server-Side Audio Routing (`main.py:75, 84-86`)

```python
# Output: send Gemini audio bytes directly to client
async def audio_out(data): await ws.send_bytes(data)

# Input: route binary WebSocket frames to audio queue
if msg.get("bytes"):
    try: audio_q.put_nowait(msg["bytes"])
    except asyncio.QueueFull: logger.debug("Audio queue full, dropping frame")
```
