# SF Survival — Proposed Architecture Flowchart

## Full System Flow (After Changes)

```
┌─────────────────────────────────────────────────────────────────────────────────┐
│                              BROWSER (Frontend)                                 │
│                                                                                 │
│  ┌──────────────┐    ┌──────────────────┐    ┌────────────────────────────────┐ │
│  │ Title Screen  │───▶│ Flash Context    │───▶│ Game Screen                    │ │
│  │ [Start Game]  │    │ "SFO. 6:47 PM." │    │                                │ │
│  └──────────────┘    │ "$500 in pocket" │    │  ┌────────────┐ ┌───────────┐  │ │
│                       │ "A dream."       │    │  │ Scene Image│ │ HUD       │  │ │
│         ▲             └──────────────────┘    │  │ (from NPC  │ │ $Money    │  │ │
│         │ restart                              │  │  registry) │ │ Rep ★     │  │ │
│         │ + clear                              │  └────────────┘ │ Stress ⚡ │  │ │
│         │ localStorage                         │                 └───────────┘  │ │
│  ┌──────┴───────┐                             │  ┌──────────────────────────┐  │ │
│  │ Game Over     │◀── stress≥100 or $≤0       │  │ Transcript (NPC chat)    │  │ │
│  │ BURNOUT/BROKE │                             │  │ NPC name from registry   │  │ │
│  └──────────────┘                             │  └──────────────────────────┘  │ │
│                                                │  [🎤 Talk] [Text Input] [Send] │ │
│                                                └──────────────┬───────────────┘ │
│                                                               │                 │
│  ┌──── State Persistence Layer (NEW) ─────┐                  │                 │
│  │                                         │                  │                 │
│  │  localStorage: sf_survival_state        │                  │                 │
│  │  ├─ checkpoint, scene, money, rep,      │                  │                 │
│  │  │  stress, choices_made, alive         │                  │                 │
│  │  └─ story_summary (for LLM context)     │                  │                 │
│  │                                         │                  │                 │
│  │  Saved on every updateHUD()             │                  │                 │
│  │  Restored on reconnect (isFirst=false)  │                  │                 │
│  │  Cleared on restart                     │                  │                 │
│  └─────────────────────────────────────────┘                  │                 │
│                                                               │                 │
│  ┌─ GeminiClient ─────────────────────────────────────────────┤                 │
│  │  onOpen(isFirst):                                          │                 │
│  │    if first → send "Player arrived at SFO..."              │                 │
│  │    if reconnect → send {type:"restore_state", state}       │                 │
│  │                   from localStorage                        │                 │
│  └────────────────────────────────────────────────────────────┘                 │
│                                                                                 │
│  ┌─ Message Handler (NEW types) ──────────────────────────────────────────────┐ │
│  │  "state_update"  → updateHUD() immediately (decoupled from image)         │ │
│  │  "scene_image"   → display image (arrives later, async)                    │ │
│  │  "scene_update"  → legacy combined path (still supported)                  │ │
│  │  "error"         → display error to player (NEW — no more silent failures)│ │
│  │  "game_init"     → HUD + checkpoint title + NPC name                      │ │
│  └────────────────────────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────┬──────────────────┘
                                                               │
                        ═══════════════════════════════════════ │ ══ WebSocket /ws
                                                               │
                                                               ▼
┌─────────────────────────────────────────────────────────────────────────────────┐
│                         SERVER (FastAPI — main.py)                               │
│                                                                                 │
│  ┌──────────────────────── WebSocket Session ────────────────────────────────┐  │
│  │                                                                            │  │
│  │  On connect:                                                               │  │
│  │    GameState() created                                                     │  │
│  │    SceneController() created  ◀── NEW                                     │  │
│  │    → send game_init {checkpoint, game_state, npc}                         │  │
│  │                                                                            │  │
│  │  ┌─────────────────── 4 Concurrent Tasks ─────────────────────┐           │  │
│  │  │                                                             │           │  │
│  │  │  recv()         Route incoming messages:                    │           │  │
│  │  │  ┌──────────┐   ├─ binary bytes     → audio_q              │           │  │
│  │  │  │ WS recv  │──▶├─ "ping"           → send "pong"          │           │  │
│  │  │  └──────────┘   ├─ "audio_stream_end" → audio_q (None)     │           │  │
│  │  │                 ├─ {type:"image"}   → video_q              │           │  │
│  │  │                 ├─ {type:"choice"}  → text_q               │           │  │
│  │  │                 ├─ {type:"restore_state"} → hydrate         │  ◀── NEW │  │
│  │  │                 │    GameState + SceneController             │           │  │
│  │  │                 │    + inject story_summary into Gemini      │           │  │
│  │  │                 └─ plain text       → text_q               │           │  │
│  │  │                                                             │           │  │
│  │  │  scenes()       Consume scene_queue (REVISED):              │           │  │
│  │  │  ┌──────────┐   1. send state_update IMMEDIATELY    ◀─ NEW │           │  │
│  │  │  │scene_q   │   2. generate image with 15s TIMEOUT  ◀─ NEW │           │  │
│  │  │  │ consumer │   3. send scene_image if successful           │           │  │
│  │  │  └──────────┘   4. send error event on failure      ◀─ NEW │           │  │
│  │  │                                                             │           │  │
│  │  │  ping()         Every 30s → send "ping"                    │           │  │
│  │  │                                                             │           │  │
│  │  │  gemini.start_session()   ◀── Main loop                   │           │  │
│  │  │  (yields events → send to WS client)                       │           │  │
│  │  └─────────────────────────────────────────────────────────────┘           │  │
│  └────────────────────────────────────────────────────────────────────────────┘  │
│                                                                                 │
│  ┌════════════════════════════════════════════════════════════════════════════┐  │
│  ║                    SCENE CONTROLLER (NEW)                                  ║  │
│  ║                    scene_controller.py                                     ║  │
│  ║                                                                            ║  │
│  ║  Owns:                                                                     ║  │
│  ║  ├─ NPC Registry        — named characters with personalities             ║  │
│  ║  ├─ Scene Graph         — valid transitions between scenes                ║  │
│  ║  ├─ Pacing Rules        — min interactions before advancing               ║  │
│  ║  ├─ Image Prompts       — curated prompts per scene (not LLM freeform)   ║  │
│  ║  └─ Stat Boundaries     — clamps deltas to fair ranges                   ║  │
│  ║                                                                            ║  │
│  ║  ┌─────────────────────────────────────────────────────────────────────┐  ║  │
│  ║  │                        NPC REGISTRY                                 │  ║  │
│  ║  │                                                                     │  ║  │
│  ║  │  Checkpoint 0 (Arrival):                                            │  ║  │
│  ║  │  ├─ Ray      — tired shuttle driver, sarcastic, seen-it-all        │  ║  │
│  ║  │  ├─ Priya    — Uber driver, side-hustling, knows every shortcut    │  ║  │
│  ║  │  └─ Carlos   — BART musician, philosophical, gives cryptic advice  │  ║  │
│  ║  │                                                                     │  ║  │
│  ║  │  Checkpoint 1 (The Hustle):                                         │  ║  │
│  ║  │  ├─ Maya     — barista / startup advisor, Mission District          │  ║  │
│  ║  │  ├─ Derek    — tech bro in Patagonia vest, just raised Series A    │  ║  │
│  ║  │  └─ Kenji    — ramen shop owner, bootstrapped, no-BS mentor        │  ║  │
│  ║  │                                                                     │  ║  │
│  ║  │  Checkpoint 2 (Demo Day):                                           │  ║  │
│  ║  │  ├─ Sandra   — YC partner, sharp, seen 10,000 pitches              │  ║  │
│  ║  │  ├─ Marcus   — rival founder, charming, undermines you subtly      │  ║  │
│  ║  │  └─ Lin      — angel investor, quiet, asks one devastating question│  ║  │
│  ║  │                                                                     │  ║  │
│  ║  │  Checkpoint 3 (Finale):                                             │  ║  │
│  ║  │  ├─ Ray      — returns as callback, remembers you from airport     │  ║  │
│  ║  │  └─ The VC   — final decision maker, enigmatic                     │  ║  │
│  ║  └─────────────────────────────────────────────────────────────────────┘  ║  │
│  ║                                                                            ║  │
│  ║  ┌─────────────────────────────────────────────────────────────────────┐  ║  │
│  ║  │                     SCENE GRAPH                                     │  ║  │
│  ║  │                                                                     │  ║  │
│  ║  │  arrival_airport ──┬──▶ arrival_shuttle ──▶ hustle_cafe             │  ║  │
│  ║  │   (Ray, min:3)     │     (Priya, min:3)      (Maya, min:4)         │  ║  │
│  ║  │                    └──▶ arrival_bart ─────▶ hustle_cafe             │  ║  │
│  ║  │                          (Carlos, min:3)      │                     │  ║  │
│  ║  │                                               │                     │  ║  │
│  ║  │  hustle_cafe ──┬──▶ hustle_coworking ──┬──▶ demo_prep              │  ║  │
│  ║  │   (Maya, min:4)│    (Derek, min:4)     │     (Sandra, min:3)       │  ║  │
│  ║  │                └──▶ hustle_ramen ──────┘                            │  ║  │
│  ║  │                      (Kenji, min:3)                                 │  ║  │
│  ║  │                                                                     │  ║  │
│  ║  │  demo_prep ────────▶ demo_stage ───────────▶ finale_pier39         │  ║  │
│  ║  │   (Sandra, min:3)    (Marcus+Lin, min:5)      (Ray+VC, min:3)      │  ║  │
│  ║  └─────────────────────────────────────────────────────────────────────┘  ║  │
│  ║                                                                            ║  │
│  ║  ┌─────────────────────────────────────────────────────────────────────┐  ║  │
│  ║  │                     VALIDATION LAYER                                │  ║  │
│  ║  │                                                                     │  ║  │
│  ║  │  validate_deltas(money, rep, stress):                               │  ║  │
│  ║  │    money_delta  → clamp to [-100, +100]                            │  ║  │
│  ║  │    rep_delta    → clamp to [-20, +20]                              │  ║  │
│  ║  │    stress_delta → clamp to [-15, +25]                              │  ║  │
│  ║  │                                                                     │  ║  │
│  ║  │  can_advance():                                                     │  ║  │
│  ║  │    interaction_count >= scene.min_interactions?                     │  ║  │
│  ║  │                                                                     │  ║  │
│  ║  │  validate_transition(target):                                       │  ║  │
│  ║  │    target in current_scene.next_scenes?                            │  ║  │
│  ║  │                                                                     │  ║  │
│  ║  │  build_scene_context():                                             │  ║  │
│  ║  │    → "YOU ARE: Maya — Overworked barista..."                       │  ║  │
│  ║  │    → injected into Gemini mid-session                              │  ║  │
│  ║  └─────────────────────────────────────────────────────────────────────┘  ║  │
│  └════════════════════════════════════════════════════════════════════════════┘  │
│                                                                                 │
│  ┌──────────── Game Tools (REVISED) ───────────────────────────────────────┐   │
│  │ advance_scene() — called by Gemini, VALIDATED by SceneController       │   │
│  │                                                                         │   │
│  │  1. SceneController.validate_deltas()    → clamp money/rep/stress      │   │
│  │  2. SceneController.can_advance()        → block if too early          │   │
│  │  3. SceneController.validate_transition() → block if invalid path      │   │
│  │  4. game_state.make_choice()             → mutate (with clamped vals)  │   │
│  │  5. SceneController.advance_to()         → move to next scene          │   │
│  │  6. scene_queue.put({                                                   │   │
│  │       scene_description: scene.image_prompt,  ◀── from registry, not LLM│  │
│  │       state: game_state.to_dict(),                                      │   │
│  │       npc_name: scene.npc.name,               ◀── from registry        │   │
│  │     })                                                                  │   │
│  │  7. return result + SceneController.build_scene_context()              │   │
│  │     → Gemini receives new NPC identity to roleplay                     │   │
│  └─────────────────────────────────────────────────────────────────────────┘   │
└────────────────────────────────────┬────────────────────────────────────────────┘
                                     │
                                     ▼
┌─────────────────────────────────────────────────────────────────────────────────┐
│                     GEMINI LIVE (gemini_live.py)                                 │
│                                                                                 │
│  Role: DIALOGUE ONLY (no longer the orchestrator)                               │
│                                                                                 │
│  System prompt:                                                                  │
│  ┌─────────────────────────────────────────────────────────────────────────┐    │
│  │  Base:  "You are NPCs in SF Survival..."  (unchanged)                  │    │
│  │                                                                         │    │
│  │  + Dynamic scene context (injected by SceneController):                │    │
│  │  "CURRENT SCENE: Mission District cafe                                  │    │
│  │   YOU ARE: Maya — Overworked barista, moonlights as startup advisor    │    │
│  │   LOCATION: Corner cafe on Valencia Street                              │    │
│  │   GREETING: Oat milk or almond? Choose wisely.                         │    │
│  │   Stay in character as Maya. Do not introduce other characters."       │    │
│  └─────────────────────────────────────────────────────────────────────────┘    │
│                                                                                 │
│  What Gemini still controls:                                                    │
│  ├─ What the NPC says (dialogue, tone, reactions)                              │
│  ├─ When to call advance_scene (but server can REJECT it)                      │
│  ├─ What choice_made description to pass                                        │
│  └─ Suggested stat deltas (but server CLAMPS them)                             │
│                                                                                 │
│  What Gemini NO LONGER controls:                                                │
│  ├─ Which NPC to play          → SceneController assigns                       │
│  ├─ Scene image prompts        → SceneController provides                      │
│  ├─ Unconstrained stat swings  → validation layer clamps                       │
│  ├─ Skipping checkpoints       → pacing rules enforce min interactions         │
│  └─ Invalid scene transitions  → scene graph enforces valid paths              │
│                                                                                 │
│  ┌─── Senders ─────┐   ┌─── Receive Loop ──────────────────────────────────┐  │
│  │ send_audio()     │   │ audio out    → ws.send_bytes()                    │  │
│  │ send_video()     │   │ transcripts  → {type:"user"/"gemini"}            │  │
│  │ send_text()      │   │ turn_complete/interrupted                         │  │
│  └──────────────────┘   │ tool_call    → SceneController validates          │  │
│                          │               → execute if valid                   │  │
│                          │               → return rejection if invalid        │  │
│                          │               → {type:"tool_call"} to client      │  │
│                          └──────────────────────────────────────────────────┘  │
└────────────────────────────────┬────────────────────────────────────────────────┘
                                 │
                    ┌────────────┴────────────┐
                    ▼                         ▼
┌──────────────────────────┐  ┌──────────────────────────────────────┐
│ Gemini Live API          │  │ Gemini Image API                     │
│ (Audio conversation)     │  │ (scene_generator.py)                 │
│                          │  │                                      │
│ Role: Voice acting       │  │ Prompt source: SceneController       │
│ for assigned NPC         │  │ (curated image_prompt per scene,     │
│                          │  │  not LLM freeform text)              │
│ Receives scene context   │  │                                      │
│ → stays in character     │  │ 15s timeout (NEW)                    │
│                          │  │ Failure → error event to client (NEW)│
└──────────────────────────┘  └──────────────────────────────────────┘
```

---

## advance_scene Tool Call Flow (Before vs After)

### BEFORE (Current)

```
Gemini calls advance_scene({
    scene_description: "anything it wants",     ← uncontrolled
    money_delta: 99999,                          ← unbounded
    stress_delta: -100,                          ← unbounded
    advance_checkpoint: true,                    ← unvalidated
})
    │
    ▼
Server blindly executes
    ├── game_state.make_choice(99999, ...)       ← player gets $99999
    ├── game_state.advance_checkpoint()          ← skips to next act
    ├── scene_queue.put("anything it wants")     ← random image prompt
    └── returns result to Gemini
```

### AFTER (Proposed)

```
Gemini calls advance_scene({
    scene_description: "player walks to cafe",   ← ignored, controller owns this
    money_delta: 99999,                           ← will be clamped
    stress_delta: -100,                           ← will be clamped
    advance_checkpoint: true,                     ← will be validated
    target_scene: "hustle_cafe",                  ← NEW param: desired next scene
})
    │
    ▼
SceneController.validate_deltas()
    │  money_delta: 99999 → clamped to +100
    │  stress_delta: -100 → clamped to -15
    │
    ▼
SceneController.can_advance()?
    │  interaction_count=2, min_interactions=3
    │  → BLOCKED: "Not enough interactions"
    │  → Returns rejection to Gemini
    │  → Gemini continues current scene
    │
    ▼  (if interaction_count ≥ 3)
SceneController.validate_transition("hustle_cafe")?
    │  current scene: arrival_shuttle
    │  valid next: ["hustle_cafe"] ✓
    │
    ▼
game_state.make_choice(clamped values)
    │  money: +100 (not +99999)
    │  stress: -15 (not -100)
    │
    ▼
SceneController.advance_to("hustle_cafe")
    │  current_scene = hustle_cafe
    │  interaction_count = 0
    │  npc = Maya
    │
    ▼
scene_queue.put({
    scene_description: "pixel art, hipster cafe Mission District...",  ← from registry
    state: game_state.to_dict(),
    npc_name: "Maya",                                                  ← from registry
})
    │
    ▼
Return to Gemini:
    {status: "ok", game_state: {...},
     scene_context: "YOU ARE: Maya — Overworked barista..."}
    │
    ▼
Gemini adopts Maya's personality, speaks her greeting
```

---

## Reconnection Flow (NEW)

### BEFORE (Current — Total State Loss)

```
Playing (checkpoint=2, $150, stress=75)
    │
    │  network hiccup / WebSocket drops
    ▼
Client reconnects → new /ws session
    ├── Server: GameState() ← FRESH ($500, stress=30, checkpoint=0)
    ├── Server: new Gemini session ← NO MEMORY of conversation
    ├── Client sends: "The player reconnected. Continue naturally."
    └── Gemini: "Welcome to SF!" ← starts from scratch
        Result: ALL PROGRESS LOST
```

### AFTER (Proposed — State Restored)

```
Playing (checkpoint=2, $150, stress=75)
    │
    │  every updateHUD() → localStorage.setItem('sf_survival_state', state)
    │
    │  network hiccup / WebSocket drops
    ▼
Client reconnects (isFirst=false)
    │
    ├── Client reads localStorage
    │   {checkpoint:2, money:150, stress:75, story_summary:"Survived the hustle..."}
    │
    ├── Client sends: {type:"restore_state", state: {...}}
    │
    ▼
Server recv() handler
    ├── GameState.from_dict(payload)        ← hydrate, don't reset
    ├── SceneController.restore(checkpoint) ← jump to right scene
    ├── Validate restored values (clamp)    ← don't trust client blindly
    └── Inject story_summary into Gemini text_q:
        "STORY SO FAR: Player pitched at a coworking space, lost $200
         on a bad food truck deal, currently preparing for Demo Day.
         YOU ARE: Sandra — YC partner. Continue the conversation."
    │
    ▼
Gemini picks up mid-story with context
    Result: PROGRESS PRESERVED
```

---

## Error Flow (NEW — No More Silent Failures)

### BEFORE

```
Image gen fails
    │
    ▼
Server: logger.error("Scene err: ...")   ← logged, invisible to player
Client: "Generating scene..." forever    ← frozen placeholder
Client: HUD stats NOT updated            ← game_state bundled with image
Client: game-over can't trigger          ← alive=false never reaches client
```

### AFTER

```
Image gen fails or times out (15s)
    │
    ├──▶ Server sends IMMEDIATELY:
    │    {type: "state_update", game_state: {...}}
    │    → Client updates HUD
    │    → Client checks alive → triggers game-over if needed
    │
    ├──▶ Server attempts image gen with timeout:
    │    asyncio.wait_for(generate_scene_image(...), timeout=15.0)
    │
    ├── Success:
    │   {type: "scene_image", image: "base64..."}
    │   → Client displays image
    │
    └── Failure/Timeout:
        Server sends:
        {type: "error", message: "Scene image failed to generate"}
        → Client shows fallback (keep previous image or show placeholder)
        → Player keeps playing, stats are correct
```

---

## What Each Layer Owns (Responsibility Matrix)

```
┌──────────────────────┬─────────────────┬──────────────────┬──────────────────┐
│                      │ SceneController │ GameState        │ Gemini LLM       │
│                      │ (NEW)           │ (existing)       │ (constrained)    │
├──────────────────────┼─────────────────┼──────────────────┼──────────────────┤
│ Which NPC to play    │ ████████████    │                  │                  │
│ NPC personality      │ ████████████    │                  │                  │
│ Scene transitions    │ ████████████    │                  │                  │
│ Pacing / min turns   │ ████████████    │                  │                  │
│ Image prompts        │ ████████████    │                  │                  │
│ Stat delta clamping  │ ████████████    │                  │                  │
├──────────────────────┼─────────────────┼──────────────────┼──────────────────┤
│ Stat mutation        │                 │ ████████████     │                  │
│ Game-over check      │                 │ ████████████     │                  │
│ Checkpoint tracking  │                 │ ████████████     │                  │
│ Choice history       │                 │ ████████████     │                  │
│ Story summary        │                 │ ████████████     │                  │
├──────────────────────┼─────────────────┼──────────────────┼──────────────────┤
│ Dialogue content     │                 │                  │ ████████████     │
│ Voice acting / tone  │                 │                  │ ████████████     │
│ Reacting to player   │                 │                  │ ████████████     │
│ Suggesting deltas    │                 │                  │ ████████████     │
│ Requesting advance   │                 │                  │ ████████████     │
│ Interpreting input   │                 │                  │ ████████████     │
└──────────────────────┴─────────────────┴──────────────────┴──────────────────┘

Server owns STRUCTURE.  LLM owns DIALOGUE.  GameState owns NUMBERS.
```
