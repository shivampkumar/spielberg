# Audio Pipeline

## When to Use
When working on microphone capture, audio playback, sample rate conversion, AudioWorklet processing, or debugging audio issues (silence, glitches, latency).

## Where It's Used
- `frontend/media-handler.js` — `MediaHandler` class (mic capture + playback)
- `frontend/pcm-processor.js` — AudioWorklet for PCM buffering
- `frontend/main.js:113-115` — Mic toggle button handler
- `frontend/gemini-client.js:84` — Binary audio sent via WebSocket
- `gemini_live.py:67` — Server sends audio to Gemini as `audio/pcm;rate=16000`
- `gemini_live.py:93-94` — Server receives audio bytes, sends to client

## Audio Format Summary

| Direction | Sample Rate | Format | Channels |
|-----------|------------|--------|----------|
| Mic → Server | 16kHz | Signed Int16, little-endian | Mono |
| Server → Browser | 24kHz | Signed Int16, little-endian | Mono |

## Capture Pipeline
1. `getUserMedia({audio: true})` gets mic stream
2. `createMediaStreamSource()` feeds into AudioWorklet
3. `PCMProcessor` buffers 4096 Float32 samples, posts to main thread
4. `MediaHandler._downsample()` resamples from native rate → 16kHz
5. `MediaHandler._f32toI16()` converts Float32 → Int16 buffer
6. `onData` callback sends binary over WebSocket

## Playback Pipeline
1. Server sends binary PCM (24kHz Int16) over WebSocket
2. `media.playAudio(buf)` receives ArrayBuffer
3. Int16 → Float32 conversion (divide by 32768)
4. Creates `AudioBuffer` at 24kHz sample rate
5. Schedules playback at `nextStartTime` to prevent overlap
6. Tracks scheduled sources for interrupt support

## Key Constraints
- **Secure context required**: Must use `http://localhost:8000`, not `0.0.0.0:8000`
- **AudioContext suspension**: Must resume after user gesture (browser policy)
- **Barge-in**: When `interrupted` event received, `stopAudioPlayback()` cancels all scheduled sources and resets `nextStartTime`
- **Worklet loading**: Must call `audioContext.audioWorklet.addModule()` before creating nodes
- **Silent output**: Worklet connects to gain node with `gain.value = 0` to prevent feedback loop

## Common Issues
- No audio capture: Check secure context, mic permissions, AudioContext state
- Audio glitches: Check sample rate mismatch, buffer underruns
- Playback overlap: Verify `nextStartTime` scheduling logic
- No playback after interrupt: Ensure `nextStartTime` reset to `currentTime`
