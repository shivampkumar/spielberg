# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

SF Survival is an interactive voice-driven game set in San Francisco, powered by Gemini Live API. Players converse with NPCs via voice or text, make choices that affect game stats (money, reputation, stress), and progress through checkpoints toward YC Demo Day.

## Development Commands

```bash
# Setup
python -m venv venv && source venv/bin/activate
pip install -r requirements.txt
cp .env.example .env  # Add GOOGLE_API_KEY

# Run server
python main.py  # Starts on http://localhost:8000
# Or: uvicorn main:app --reload --port 8000
```

No build step for frontend — static JS files served directly by FastAPI.

**Important:** Access via `http://localhost:8000`, not `http://0.0.0.0:8000` (microphone requires secure context).

## Architecture

**Backend (Python/FastAPI):**
- `main.py` — FastAPI server with WebSocket endpoint (`/ws`). Orchestrates game session: receives audio/text/image from client, pipes through Gemini Live, sends back audio + JSON events. Defines the `advance_scene` tool declaration that Gemini calls to progress game state.
- `gemini_live.py` — `GeminiLive` class wrapping `google.genai` Live API. Manages bidirectional streaming (audio in/out, video in, text in) with tool call handling. Contains the NPC system prompt. Yields events (transcriptions, tool calls, errors) as an async generator.
- `game_state.py` — `GameState` dataclass tracking checkpoint progression, stats (money/reputation/stress), and game-over conditions. `CHECKPOINTS` defines the story arc.
- `scene_generator.py` — Generates scene images via Gemini's image generation model (`gemini-2.5-flash-image`), returning base64-encoded images.

**Frontend (vanilla JS, no framework):**
- `frontend/main.js` — Game UI logic: screen transitions, HUD updates, transcript rendering, flash context intro sequence.
- `frontend/gemini-client.js` — WebSocket client wrapper. Sends audio bytes, text, and structured choice messages.
- `frontend/media-handler.js` — `MediaHandler` class for mic capture (16kHz PCM via AudioWorklet) and audio playback (24kHz PCM from Gemini).
- `frontend/pcm-processor.js` — AudioWorklet processor for capturing mic input.

**Data flow:** Browser mic → PCM AudioWorklet → WebSocket (binary) → FastAPI → Gemini Live API → audio response + tool calls → WebSocket → Browser (audio playback + JSON events for UI updates).

## Key Patterns

- The server uses `asyncio.Queue` for routing different message types (audio, video, text) between the WebSocket handler and Gemini session.
- Gemini tool calls (`advance_scene`) are the mechanism for game state changes — the LLM decides when to advance the story.
- Auth supports both API key (`GOOGLE_API_KEY`) and Vertex AI (`PROJECT_ID` + `LOCATION`) modes.
- Model defaults: `gemini-2.5-flash-native-audio-latest` for conversation, `gemini-2.5-flash-image` for scene images.

## Environment Variables

- `GOOGLE_API_KEY` — Required (unless using Vertex AI)
- `MODEL` — Override default Gemini Live model
- `PORT` — Server port (default: 8000)
- `PROJECT_ID`, `LOCATION` — For Vertex AI auth path

## Note on README

The README.md describes an earlier Next.js-based architecture that has been replaced. The current stack is Python (FastAPI) backend + vanilla JS frontend.
