# Strategic Improvements Report: SF Survival Orchestration Layer

**Date:** 2026-03-07
**Scope:** Orchestration layer analysis — how game state, scenes, LLM, and player input are coordinated
**Audience:** Technical leadership, engineering team

## Executive Summary

- **6 systemic issues** identified in the orchestration layer
- **Key insight:** The current architecture delegates ALL creative and narrative control to the LLM with zero server-side guardrails — the server is a passthrough, not an orchestrator. This makes the game non-deterministic, unrepeatable, and fragile.
- **Top recommendation:** Introduce a server-side Scene Controller that owns narrative flow, NPC definitions, and stat validation — while still leveraging Gemini for voice/dialogue generation.

---

## Issue 1: No Server-Side Narrative Control (LLM-as-Orchestrator Anti-Pattern)

### Current State (Problem)

```
Player input → Gemini LLM → tool call (advance_scene) → GameState mutates
                    ↑
              System prompt is the ONLY guardrail
```

The LLM decides:
- **When** to advance scenes (no minimum interaction count, no pacing)
- **Which** NPC to introduce (no NPC registry, no character consistency)
- **What** stat changes to apply (can give `money_delta: +99999` or `stress_delta: -100`)
- **Whether** to advance checkpoints (could skip straight to finale)
- **What** the scene looks like (image prompts are freeform text)

The only hardcoded story beat is Ray the shuttle driver (`frontend/main.js:18`). After that, the entire game is improvised.

**Symptoms observed:**
- Gemini can advance through all 4 checkpoints in 2 minutes or stretch them over an hour — no pacing control
- NPC names, personalities, and backstories are not persistent — Gemini may forget a character mid-session
- Stat deltas are unconstrained — Gemini can trivialize or doom the player on a whim
- The `image_prompt` field on checkpoints (`game_state.py:6-9`) is defined but **never used** — dead code
- `npc_name` and `npc_greeting` params in `advance_scene` are accepted but **never used** by the server

**Business impact:**
- Game experience is inconsistent across sessions — no two playthroughs feel authored
- Can't QA or playtest specific scenarios — everything is emergent
- Player stats feel arbitrary — no sense of "fair" consequences
- Can't build marketing around specific NPCs or moments — they don't reliably exist

### Proposed State (Solution)

Introduce a `SceneController` that owns the narrative graph while Gemini handles dialogue:

```
Player input → Server SceneController → selects scene/NPC → injects into Gemini context
                                       → validates stat deltas
                                       → controls checkpoint gating
                    ↓
              Gemini LLM (dialogue only, constrained by scene context)
                    ↓
              tool call (advance_scene) → SceneController validates → GameState mutates
```

### Implementation Plan

**`scene_controller.py`** (new file):

```python
from dataclasses import dataclass
from typing import Optional

@dataclass
class NPC:
    name: str
    personality: str
    location: str
    greeting: str

@dataclass
class Scene:
    id: str
    checkpoint: int
    description: str
    image_prompt: str
    npc: NPC
    min_interactions: int = 3  # minimum exchanges before scene can advance
    next_scenes: list[str] = None  # valid transitions

NPCS = {
    "ray": NPC("Ray", "Tired, sarcastic airport shuttle driver. Seen it all.", "SFO Airport", "Another one fresh off the plane, huh?"),
    "maya": NPC("Maya", "Overworked barista who moonlights as a startup advisor.", "Mission District cafe", "Oat milk or almond? Choose wisely, it says a lot about your pitch."),
    "derek": NPC("Derek", "Tech bro in a Patagonia vest. Just raised his Series A.", "South Park coworking space", "Dude, you HAVE to check out my AI-powered dog walker app."),
    # ... more NPCs per checkpoint
}

SCENES = {
    "arrival_airport": Scene("arrival_airport", 0, "SFO arrivals terminal", "pixel art, SFO airport terminal, foggy evening, traveler with laptop bag", NPCS["ray"], min_interactions=3, next_scenes=["arrival_shuttle", "arrival_bart"]),
    "hustle_cafe": Scene("hustle_cafe", 1, "Mission District cafe", "pixel art, hipster cafe Mission District SF, laptops and lattes", NPCS["maya"], min_interactions=4, next_scenes=["hustle_coworking", "hustle_pitch"]),
    # ...
}

class SceneController:
    def __init__(self):
        self.current_scene_id = "arrival_airport"
        self.interaction_count = 0

    def current_scene(self) -> Scene:
        return SCENES[self.current_scene_id]

    def record_interaction(self):
        self.interaction_count += 1

    def can_advance(self) -> bool:
        return self.interaction_count >= self.current_scene().min_interactions

    def validate_transition(self, target_scene_id: str) -> bool:
        scene = self.current_scene()
        return scene.next_scenes and target_scene_id in scene.next_scenes

    def validate_deltas(self, money_delta: int, rep_delta: int, stress_delta: int) -> tuple[int, int, int]:
        """Clamp stat deltas to reasonable ranges per interaction."""
        return (
            max(-100, min(100, money_delta)),
            max(-20, min(20, rep_delta)),
            max(-15, min(25, stress_delta)),
        )

    def advance_to(self, scene_id: str) -> Optional[Scene]:
        if not self.can_advance():
            return None
        if not self.validate_transition(scene_id):
            return None
        self.current_scene_id = scene_id
        self.interaction_count = 0
        return self.current_scene()

    def build_scene_context(self) -> str:
        """Generate context string to inject into Gemini system prompt."""
        scene = self.current_scene()
        npc = scene.npc
        return (
            f"CURRENT SCENE: {scene.description}\n"
            f"YOU ARE: {npc.name} — {npc.personality}\n"
            f"LOCATION: {npc.location}\n"
            f"GREETING (if scene just started): {npc.greeting}\n"
            f"Stay in character as {npc.name}. Do not introduce other characters."
        )
```

**Changes to `main.py`:**

```python
# In build_game_tools, add validation:
async def advance_scene(scene_description, choice_made="", money_delta=0,
                        reputation_delta=0, stress_delta=0,
                        advance_checkpoint=False, npc_name="", npc_greeting=""):
    # Validate deltas
    money_delta, reputation_delta, stress_delta = scene_ctrl.validate_deltas(
        money_delta, reputation_delta, stress_delta
    )
    # Check pacing
    if advance_checkpoint and not scene_ctrl.can_advance():
        return json.dumps({"status": "blocked", "reason": "Not enough interactions yet"})
    # ... rest of handler
```

**Changes to `gemini_live.py`:**

Inject scene context into the system prompt dynamically when scenes change, using `session.send()` to update context mid-session.

### Validation Checklist

- [ ] Stat deltas are clamped — verify Gemini can't give +99999 money
- [ ] Min interaction count prevents speed-running checkpoints
- [ ] NPC names are consistent within a scene
- [ ] Scene transitions follow valid graph edges
- [ ] Image prompts come from scene definitions, not LLM freeform

---

## Issue 2: No State Validation or Bounds Checking

### Current State (Problem)

The `advance_scene` tool handler (`main.py:53-60`) trusts ALL values from the LLM:

```python
async def advance_scene(scene_description, choice_made="", money_delta=0,
                        reputation_delta=0, stress_delta=0,
                        advance_checkpoint=False, npc_name="", npc_greeting=""):
    if choice_made:
        game_state.make_choice(choice_made, money_delta, reputation_delta, stress_delta)
```

- `money_delta` could be `+1000000` or `-1000000`
- `stress_delta` could be `-100` (instant stress cure) or `+100` (instant death)
- `advance_checkpoint` could be `True` on the first interaction
- `scene_description` could be anything — "a cat on Mars" has nothing to do with SF

`GameState.make_choice()` (`game_state.py:30-36`) does clamp stress to 0-100 and money to min 0, but doesn't limit the **magnitude** of changes per interaction.

**Business impact:**
- Game difficulty is unpredictable — sometimes trivial, sometimes unfair
- Player trust erodes when stats swing wildly
- No way to balance or tune the game economy

### Proposed State (Solution)

Add per-interaction delta clamping in `game_state.py`:

```python
# game_state.py
MAX_MONEY_DELTA = 100
MAX_REP_DELTA = 20
MAX_STRESS_DELTA = 25

def make_choice(self, choice, money_delta=0, rep_delta=0, stress_delta=0):
    money_delta = max(-MAX_MONEY_DELTA, min(MAX_MONEY_DELTA, money_delta))
    rep_delta = max(-MAX_REP_DELTA, min(MAX_REP_DELTA, rep_delta))
    stress_delta = max(-MAX_STRESS_DELTA, min(MAX_STRESS_DELTA, stress_delta))
    # ... rest unchanged
```

### Implementation Plan

Single change in `game_state.py:30`. Add clamping constants and apply before mutation.

### Validation Checklist

- [ ] Send extreme deltas via tool call, verify they get clamped
- [ ] Verify game-over conditions still trigger at boundaries
- [ ] Verify checkpoint advancement still works with clamped values

---

## Issue 3: State Loss on Reconnection

### Current State (Problem)

When the WebSocket drops and the client reconnects (`gemini-client.js:52-63`):

1. Client reconnects to `/ws`
2. Server creates a **brand new** `GameState()` — $500, stress=30, checkpoint=0
3. Client sends `"The player reconnected. Continue the current scene naturally."` (`frontend/main.js:20`)
4. But Gemini has a **new session** too — it knows nothing about the previous conversation

The player loses ALL progress. The "continue the current scene naturally" text is a lie — there's no scene to continue.

```
Before disconnect: checkpoint=2, $150, stress=75, 8 choices made
After reconnect:   checkpoint=0, $500, stress=30, fresh start
```

**Business impact:**
- Players lose 20-60 minutes of progress on any network hiccup
- Mobile players (flaky connections) are punished
- Trust is destroyed — "why did my stats reset?"

### Proposed State (Solution)

Persist `GameState` client-side and restore on reconnect:

```javascript
// frontend/main.js — save state on every update
function updateHUD(s) {
    if (!s) return;
    moneyEl.textContent = s.money;
    repEl.textContent = s.reputation;
    stressEl.textContent = s.stress;
    localStorage.setItem('sf_survival_state', JSON.stringify(s));
}

// On reconnect, send saved state to server
onOpen: (isFirst) => {
    if (isFirst) {
        gemini.sendText("The player just arrived at SFO...");
    } else {
        const saved = localStorage.getItem('sf_survival_state');
        if (saved) {
            gemini.send(JSON.stringify({ type: "restore_state", state: JSON.parse(saved) }));
        }
    }
}
```

Server-side (`main.py`), handle `restore_state` message type to hydrate `GameState` from client payload before starting the Gemini session.

For full fidelity, also persist a `story_summary` that gets passed to Gemini on reconnect so the LLM has narrative context.

### Implementation Plan

1. Add `localStorage` save in `updateHUD()`
2. Add `restore_state` message type in `recv()` handler
3. Add `GameState.from_dict(d)` classmethod
4. Pass restored summary to Gemini as initial text on reconnect

### Validation Checklist

- [ ] Disconnect mid-game, reconnect — stats restored
- [ ] Verify `story_summary` gives Gemini enough context to continue coherently
- [ ] Verify fresh start still works (no stale localStorage)
- [ ] Verify restart button clears localStorage

---

## Issue 4: Scene Image Generation Has No Fallback or Timeout

### Current State (Problem)

`scenes()` task (`main.py:112-120`) calls `generate_scene_image()` with no timeout:

```python
async def scenes():
    while True:
        sd = await scene_queue.get()
        try:
            r = await generate_scene_image(sd["scene_description"], client=client)
            await ws.send_json({"type":"scene_update", ...})
        except Exception as e:
            logger.error(f"Scene err: {e}")
            # Scene update NEVER sent to client — UI stays on "Generating scene..."
```

Problems:
- If image gen fails, the client **never gets a `scene_update`** — HUD stats don't update, game-over can't trigger
- If image gen hangs, the `scene_queue` blocks — all subsequent scene changes queue up
- No timeout on the API call — could hang indefinitely
- The `scene_update` bundles image AND game_state — if image fails, state update is also lost

**Business impact:**
- Player sees stale stats after a failed image gen
- Game-over condition may never trigger client-side even when `alive=False`
- "Generating scene..." placeholder stays forever on failure

### Proposed State (Solution)

1. **Decouple state updates from image generation** — send game_state immediately, image when ready
2. **Add timeout** to image generation
3. **Send error state** to client on failure

```python
async def scenes():
    while True:
        sd = await scene_queue.get()
        # Always send state update immediately
        await ws.send_json({"type": "state_update", "game_state": sd["state"]})
        try:
            r = await asyncio.wait_for(
                generate_scene_image(sd["scene_description"], client=client),
                timeout=15.0
            )
            if r.get("image_base64"):
                await ws.send_json({"type": "scene_image", "image": r["image_base64"]})
        except asyncio.TimeoutError:
            logger.warning("Image generation timed out")
        except Exception as e:
            logger.error(f"Scene image error: {e}")
```

### Validation Checklist

- [ ] Kill image API mid-request — verify stats still update
- [ ] Verify game-over triggers even when image gen fails
- [ ] Verify timeout fires after 15s and doesn't block queue

---

## Issue 5: Unused Tool Parameters and Dead Code

### Current State (Problem)

Several parameters and data fields are defined but never used:

| Dead code | Location | Status |
|-----------|----------|--------|
| `npc_name` param in `advance_scene` | `main.py:53` | Accepted but ignored — never read by server or sent to client |
| `npc_greeting` param in `advance_scene` | `main.py:53` | Same — accepted, ignored |
| `image_prompt` field on checkpoints | `game_state.py:6-9` | Defined on all 4 checkpoints, never read anywhere |
| `story_summary` field on GameState | `game_state.py:21` | Initialized to `"Just arrived at SFO."`, never updated |
| Old Node.js architecture | `server/`, `data/`, `shared/` | Complete previous implementation still in repo |

**Business impact:**
- Confusing for new contributors — "does `npc_name` do something?"
- `image_prompt` suggests checkpoint images should use specific prompts, but they don't
- `story_summary` looks like it should track narrative state for reconnection, but it's static
- Old architecture in `server/` doubles the repo size and search noise

### Proposed State (Solution)

Two options:

**Option A (Clean up):** Remove unused params, use `image_prompt` for checkpoint image gen, update `story_summary` on each choice.

**Option B (Wire up):** Make the existing dead code functional:
- Use `npc_name`/`npc_greeting` in events sent to client for UI display
- Use `image_prompt` from checkpoints instead of `description` in `advance_scene` override
- Update `story_summary` in `make_choice()` or via Gemini tool call
- Remove old `server/`, `data/`, `shared/` dirs

**Recommendation:** Option B — this code was clearly intended to be used. Wire it up.

### Implementation Plan

```python
# main.py:56-59 — use image_prompt for checkpoints
if advance_checkpoint:
    cp = game_state.advance_checkpoint()
    if cp:
        scene_description = cp["image_prompt"]  # was cp["description"]

# main.py:59 — include npc info in scene_queue payload
await scene_queue.put({
    "scene_description": scene_description,
    "state": game_state.to_dict(),
    "npc_name": npc_name,
    "npc_greeting": npc_greeting,
})
```

### Validation Checklist

- [ ] Checkpoint images use `image_prompt` (pixel art style) not `description` (narrative text)
- [ ] `npc_name` appears in `scene_update` events
- [ ] `story_summary` is non-empty after choices
- [ ] Old `server/`, `data/`, `shared/` dirs removed (separate PR)

---

## Issue 6: Error Handling Swallows Context

### Current State (Problem)

Error handling across the orchestration layer is inconsistent and lossy:

| Location | Pattern | Problem |
|----------|---------|---------|
| `gemini_live.py:111` | `except Exception as e: result = f"Error: {e}"` | Tool call error sent back to Gemini as string — no logging, no client notification |
| `gemini_live.py:115-117` | `except Exception as e: logger.error(...); eq.put({"type":"error",...})` | Entire receive loop dies on any error — no retry, session ends |
| `main.py:105` | `except json.JSONDecodeError: pass` | Malformed JSON silently dropped — no logging |
| `main.py:119` | `except Exception as e: logger.error(...)` | Scene generation error logged but client never notified |
| `main.py:127` | `except (asyncio.CancelledError, Exception): pass` | Ping errors silently swallowed |
| `main.py:137` | `except Exception as e: logger.error(...)` | Session-level error logged but client gets no error event |
| `main.py:141` | `except: pass` | Bare except on ws.close() — hides everything |

**Business impact:**
- Can't debug production issues — errors are logged server-side but client sees nothing
- Player sees a frozen/unresponsive game with no indication of what went wrong
- Tool call errors go to Gemini (which may hallucinate a response) instead of being handled

### Proposed State (Solution)

1. **Send error events to client** for actionable failures
2. **Log with context** — include session/scene info
3. **Don't swallow JSONDecodeError** — at minimum log it

```python
# main.py — example: notify client on scene error
except Exception as e:
    logger.error(f"Scene generation error: {e}", exc_info=True)
    try:
        await ws.send_json({"type": "error", "message": "Scene image failed to generate", "game_state": sd["state"]})
    except: pass

# main.py — log malformed JSON
except json.JSONDecodeError as e:
    logger.warning(f"Malformed JSON from client: {e}")
```

### Validation Checklist

- [ ] Client receives `{type: "error"}` events for image gen failures
- [ ] Client displays error state (not frozen silence)
- [ ] JSONDecodeError is logged with the bad payload
- [ ] Tool call errors are logged server-side AND returned to Gemini

---

## Implementation Roadmap

| Phase | Priority | Tasks | Effort |
|-------|----------|-------|--------|
| **1 — Safety** | P0 | Stat delta clamping (Issue 2), Error handling (Issue 6), Image gen timeout + decouple state (Issue 4) | 1 day |
| **2 — Resilience** | P0 | State persistence on reconnect (Issue 3) | 1 day |
| **3 — Wire up dead code** | P1 | Use `image_prompt`, `npc_name`, `story_summary` (Issue 5) | 0.5 day |
| **4 — Narrative control** | P1 | SceneController with NPC registry, pacing, transition graph (Issue 1) | 2-3 days |
| **5 — Cleanup** | P2 | Remove old `server/`, `data/`, `shared/` dirs | 0.5 day |

## Success Metrics

| Metric | Current | Target | Measurement |
|--------|---------|--------|-------------|
| Stat delta range per interaction | Unbounded (-inf to +inf) | Clamped (-100 to +100 money) | Server-side validation |
| State preserved on reconnect | 0% (always resets) | 100% (localStorage + server restore) | Manual test |
| Image gen failure → client notification | 0% (silent failure) | 100% (error event sent) | Client receives error JSON |
| Checkpoint pacing consistency | Random (LLM decides) | Min 3 interactions per scene | SceneController enforcement |
| NPC consistency within scene | None (LLM improvises) | 100% (NPC registry) | Scene context injection |

## Risk Assessment

| Risk | Likelihood | Impact | Mitigation |
|------|-----------|--------|------------|
| SceneController over-constrains Gemini, making dialogue feel robotic | Medium | High | Keep scene context as suggestions, not rigid scripts. Let Gemini improvise dialogue, just constrain who/where. |
| State restoration from localStorage could be tampered with | Low | Low | This is a single-player game. Server-side validation of restored state (clamp values) is sufficient. |
| Decoupling state from image breaks frontend assumptions | Low | Medium | Frontend already handles `scene_update` and checks fields — add handler for new `state_update` type. |
| Removing old `server/` dir loses reference architecture | Low | Low | It's in git history. The old architecture (story graphs, intent classifier, playback director) has good ideas worth referencing for Issue 1. |

## Conclusion

The current orchestration layer is a **thin passthrough** — player input goes to Gemini, Gemini calls a tool, the tool mutates state, that's it. This works for a prototype but creates an unpredictable, unfair, and fragile game experience.

**The critical insight:** The old Node.js architecture in `server/src/services/` had the right ideas — a `story-engine.ts`, `session-manager.ts`, `intent-classifier.ts`, `playback-director.ts` — but was replaced with a simpler system that delegated everything to the LLM. The pendulum swung too far toward simplicity.

**The right balance:** Server owns structure (who, where, when, limits). LLM owns dialogue (what they say, how they react). Phase 1-2 (safety + resilience) should ship immediately. Phase 4 (SceneController) is the architectural investment that transforms this from a tech demo into a game.

**Total investment:** ~5 days of engineering.
**ROI:** Consistent player experience, debuggable game state, fair difficulty, and the ability to actually design and QA the game.
