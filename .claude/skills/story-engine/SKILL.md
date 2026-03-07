# Story Engine (Node.js Architecture)

## When to Use
When working on the Node.js TypeScript backend: story graphs, intent classification, scene transitions, world state, asset pipeline, or the React frontend.

## Where It's Used
- `server/src/index.ts` — Express + WebSocket server
- `server/src/config.ts` — Models, timers, voice config
- `server/src/services/session-manager.ts` — Session lifecycle
- `server/src/services/story-engine.ts` — Story graph loading, scene transitions
- `server/src/services/intent-classifier.ts` — NLU via Gemini
- `server/src/services/asset-pipeline.ts` — Image/video generation queue
- `server/src/services/playback-director.ts` — Playback tier decisions
- `shared/src/types.ts` — Full TypeScript type definitions
- `data/story-graphs/waymo-incident.json` — Main story graph
- `data/prompts/classify-intent.txt` — Intent classification prompt

## Status
This is an **exploratory/in-development** architecture alongside the active FastAPI version. It adds more sophisticated narrative branching but is not yet the primary game server.

## Key Concepts

### Story Graph
Stories are defined as JSON graphs in `data/story-graphs/`. Each graph has:
- Scenes with `validIntents`, `transitions`, `characters`, `imagePrompt`
- Characters with personalities, voice IDs (ElevenLabs), relationship states
- Macro futures (6 types) that weight narrative branching probability

### Macro Futures
Six possible narrative trajectories: `pivot`, `viral`, `lawsuit`, `spin`, `honest`, `failure`. Each scene has `macroFutureAffinity` weights. Player actions shift these weights over time, making certain endings more likely.

### Intent Classification
Player text → Gemini classifies into micro intents (15 types: `advance`, `inspect`, `talk`, `help`, `attack`, `evade`, `wait`, `joke`, `flirt`, `use_object`, `break_scene`, `confront`, `deceive`, `surrender`, `investigate`). Intent + macro future weights determine scene transition.

### World State
Tracks per-session: `macroFutureWeights`, `relationships` (trust/tension/attraction per character), `inventory`, `discoveredClues`, `threatLevel`, `emotionalTemperature`, `flags`.

### Asset Pipeline
- Precomputes candidate next scenes during current turn
- Job queue for async image/video generation
- Playback tiers: precomputed → reaction → bridge → fallback
- Supports Gemini image gen + Veo 3 video

### Timer Mechanic
3-minute countdown drives narrative pacing. Ambient NPC events inject dialogue every ~12 seconds. Ambulance arrival triggers finale.

## Running
```bash
npm run dev:server   # Backend on port 3001
npm run dev:web      # React frontend
npm run dev          # Both concurrently
```

## Type System (`shared/src/types.ts`)
Complete TypeScript definitions shared between server and web. Key types: `WorldState`, `SceneNode`, `StoryGraph`, `MicroIntent`, `MacroFuture`, `ClientMessage`, `ServerMessage`, `PlaybackDecision`.
