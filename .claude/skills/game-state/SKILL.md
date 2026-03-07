# Game State Management

## When to Use
When modifying game mechanics (stats, checkpoints, game-over conditions), adding new tools for Gemini to call, changing story progression, or debugging state issues.

## Where It's Used
- `game_state.py` — `GameState` dataclass, `CHECKPOINTS` list
- `main.py:38-62` — `build_game_tools()` defines `advance_scene` tool
- `main.py:69` — `GameState()` created per WebSocket connection
- `frontend/main.js:27-39` — Client-side state rendering in `handleMsg()`
- `frontend/main.js:55` — `updateHUD()` renders money/reputation/stress

## State Model

```
GameState:
  checkpoint: 0-3     (story progression)
  scene: int           (scenes within checkpoint)
  money: 500           (starts at $500)
  reputation: 0        (starts at 0)
  stress: 30           (starts at 30, max 100)
  alive: bool          (game-over flag)
  choices_made: []     (history of player choices)
  story_summary: str   (narrative context)
```

## Game-Over Conditions
- `stress >= 100` → BURNOUT (always)
- `money <= 0` AND `checkpoint < 2` → BROKE (only before Demo Day)
- Surviving to finale → THE END

## Checkpoints (Story Arc)
0. **Arrival** — SFO airport, $500 and a dream
1. **The Hustle** — Mission District, find housing, prep YC pitch
2. **Demo Day** — YC Demo Day presentation
3. **Finale** — The Verdict at Pier 39

## How State Changes Happen
State mutations are driven entirely by Gemini tool calls. The LLM decides when to call `advance_scene`, which updates stats and optionally advances the checkpoint. The developer defines what tools are available; the AI decides when to use them.

## State Flow
1. WebSocket connects → `GameState()` created with defaults
2. `game_init` sent to client with initial state
3. Gemini calls `advance_scene(money_delta=X, stress_delta=Y, ...)`
4. `game_state.make_choice()` updates stats, checks game-over
5. Scene image queued for generation
6. `scene_update` sent to client with new state + image
7. If `!alive`, client shows game-over screen after 2s delay

## Adding a New Stat
1. Add field to `GameState` dataclass in `game_state.py`
2. Add parameter to `advance_scene` declaration in `main.py:39-52`
3. Handle it in the `advance_scene` function body
4. Add HUD element in `frontend/index.html`
5. Update `updateHUD()` in `frontend/main.js`

## Adding a New Tool
1. Create `FunctionDeclaration` with `types.Schema` parameters
2. Add to `types.Tool(function_declarations=[...])` list
3. Create handler function (async or sync)
4. Add to `tool_mapping` dict: `{"tool_name": handler_fn}`
5. GeminiLive will automatically execute it when Gemini calls it
