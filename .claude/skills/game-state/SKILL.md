# Game State Management

## When to Use
When modifying game mechanics (stats, checkpoints, game-over conditions), adding new tools for Gemini to call, changing story progression, NPC assignments, or debugging state issues.

## Where It's Used
- `game_state.py` — `GameState` dataclass, `CHECKPOINTS`, `NPC_REGISTRY`, delta constants
- `main.py:38-75` — `build_game_tools()` defines `advance_scene` tool with validation
- `main.py:82` — `GameState()` created per WebSocket connection
- `main.py:118-130` — `restore_state` handler hydrates `GameState` on reconnect
- `frontend/main.js:35-57` — Client-side state rendering in `handleMsg()`
- `frontend/main.js:72-76` — `updateHUD()` renders money/reputation/stress + saves to localStorage

## State Model

```
GameState:
  checkpoint: 0-3              (story progression)
  scene: int                    (scenes within checkpoint)
  money: 500                    (starts at $500)
  reputation: 0                 (starts at 0)
  stress: 30                    (starts at 30, max 100)
  alive: bool                   (game-over flag)
  choices_made: []              (history of player choices)
  story_summary: str            (narrative context, appended on each choice, capped at 500 chars)
  interactions_in_checkpoint: 0 (tracks exchanges for pacing)
```

## Delta Clamping
All stat changes are clamped per interaction to prevent wild swings:
- `money_delta`: [-100, +100] (`MAX_MONEY_DELTA`)
- `rep_delta`: [-20, +20] (`MAX_REP_DELTA`)
- `stress_delta`: [-25, +25] (`MAX_STRESS_DELTA`)

## Pacing
- `MIN_INTERACTIONS_PER_CHECKPOINT = 3` — must have at least 3 interactions before `advance_checkpoint()` succeeds
- If Gemini tries to advance too early, the tool sends a system message back telling it to continue the current scene

## NPC Registry
`NPC_REGISTRY` maps checkpoint IDs to lists of available NPCs with name, role, and personality. When a checkpoint advances, NPC info is injected into the Gemini session via `text_q`.

## Game-Over Conditions
- `stress >= 100` → BURNOUT (always)
- `money <= 0` AND `checkpoint < 2` → BROKE (only before Demo Day)
- Surviving to finale → THE END

## Checkpoints (Story Arc)
0. **Arrival** — SFO airport, $500 and a dream (Ray, Priya)
1. **The Hustle** — Mission District, find housing, prep YC pitch (Marcus, Jen, DevBro Dave)
2. **Demo Day** — YC Demo Day presentation (Victoria, Chad)
3. **Finale** — The Verdict at Pier 39 (Investor Kim, Ray returns)

## State Flow
1. WebSocket connects → `GameState()` created with defaults
2. `game_init` sent to client with initial state
3. Gemini calls `advance_scene(money_delta=X, stress_delta=Y, ...)`
4. `game_state.make_choice()` clamps deltas, updates stats, appends to `story_summary`, increments `interactions_in_checkpoint`, checks game-over
5. Scene image queued for generation
6. `state_update` sent to client immediately (decoupled from image)
7. `scene_image` sent when generation completes (15s timeout)
8. If `!alive`, client shows game-over screen after 2s delay

## State Persistence (Reconnection)
- `updateHUD()` saves state to `localStorage` on every update
- On reconnect (`isFirst=false`), client sends `{type:"restore_state", state:{...}}`
- Server hydrates `GameState` fields from payload, sends fresh `game_init`
- Story summary is injected into Gemini session for narrative continuity
- `GameState.from_dict(d)` classmethod creates instance from dict

## Adding a New Stat
1. Add field to `GameState` dataclass in `game_state.py`
2. Add constant for max delta (e.g., `MAX_NEW_STAT_DELTA`)
3. Add clamping in `make_choice()`
4. Add parameter to `advance_scene` declaration in `main.py`
5. Handle it in the `advance_scene` function body
6. Add to `from_dict()` key list for reconnection support
7. Add HUD element in `frontend/index.html`
8. Update `updateHUD()` in `frontend/main.js`

## Adding a New Tool
1. Create `FunctionDeclaration` with `types.Schema` parameters
2. Add to `types.Tool(function_declarations=[...])` list
3. Create handler function (async or sync)
4. Add to `tool_mapping` dict: `{"tool_name": handler_fn}`
5. GeminiLive will automatically execute it when Gemini calls it
