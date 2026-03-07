# SF Survival 🌉

A 2D interactive story game powered by AI. Survive San Francisco with $500, a laptop, and a dream.

## Architecture

```
┌─────────────────────────────────────────────────┐
│                   Browser                        │
│  Vanilla HTML/JS/CSS (no framework)             │
│  - Game UI (title, HUD, scenes, game over)      │
│  - WebSocket client for real-time comms          │
│  - Audio capture (mic) + playback (narrator)     │
│  - Scene image display                           │
└──────────────────┬──────────────────────────────┘
                   │ WebSocket
┌──────────────────▼──────────────────────────────┐
│              FastAPI Backend (Python)             │
│                                                  │
│  main.py          → Server, WebSocket endpoint,  │
│                     game tool registration        │
│  gemini_live.py   → Gemini Live API wrapper      │
│  game_state.py    → Game engine, checkpoints,    │
│                     money/reputation/stress       │
│  scene_generator.py → NanoBanana image gen       │
└──────────────────┬──────────────────────────────┘
                   │
        ┌──────────┼──────────┬─────────────┐
        ▼          ▼          ▼             ▼
   Gemini Live  NanoBanana  Lyria RT    Gemini TTS
   API          2 API       API         API
```

## Plugins / Google AI Services

### 🎙️ Voice — Gemini Live API + TTS (30 built-in voices)
- **Gemini Live API** (`gemini-2.5-flash-preview-native-audio-dialog`) for real-time narrator voice via WebSocket
- **Gemini TTS** (`gemini-2.5-flash-preview-tts`) for NPC character voices
- **30 built-in voices** including:
  - Puck, Charon, Kore, Fenrir, Aoede, Leda, Orus, Zephyr (Live API)
  - Achernar, Achird, Algenib, Alnilam, Autonoe, Callirrhoe, Despina, Enceladus, Erinome, Gacrux, Iapetus, Laomedeia + more (TTS)
- Each game character gets a unique voice (narrator = Charon, tech bro = Enceladus, YC partner = Autonoe, etc.)

### 🎨 Scene Generation — NanoBanana 2
- Powered by Gemini 3.1 Flash Image
- Generates pixel-art style scene illustrations per story beat
- ~$0.04/image at 1K resolution, Flash-speed generation

### 🎵 Music — Lyria RealTime
- Streams continuous 48kHz stereo music via WebSocket
- Adaptive soundscapes that shift with game mood (tense → upbeat → dramatic)
- Prompt mixing with adjustable weights for smooth transitions
- Also supports ambient sound effects via creative prompting

### 🧠 Story Engine — Gemini 2.5 Flash
- Orchestrates the narrative via system prompt + tool calls
- Manages 4 checkpoints: Arrival → Hustle → Demo Day → Finale
- Tracks game state (money, reputation, stress)
- SF-themed elements: Waymos, Pier 39, tech bros, YC, BART, $18 avocado toast

## Game Loop

1. Player connects → Gemini narrates opening scene
2. Player speaks (mic) or types choices
3. Gemini calls `advance_scene` tool → updates game state
4. NanoBanana generates scene image
5. Lyria shifts background music to match mood
6. NPCs speak with character-specific voices via TTS
7. Stress ≥ 100 or money = 0 → game over

## Quick Start

```bash
cp .env.example .env
# Add your GOOGLE_API_KEY and NANOBANANA_API_KEY

pip install -r requirements.txt
python main.py
```

Open http://localhost:8000

## Tech Stack

- **Backend:** Python, FastAPI, WebSockets
- **Frontend:** Vanilla HTML/JS/CSS (no framework, no build step)
- **AI:** Gemini Live API, Gemini TTS, NanoBanana 2, Lyria RealTime
- **Deploy:** Single `python main.py` command

## Team

Built for YC Google Hackathon by Sean, Swati, Alex, and Shivam.
