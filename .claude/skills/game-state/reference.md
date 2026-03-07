# Game State — Code Reference

## Constants (`game_state.py:12-15`)

```python
MAX_MONEY_DELTA = 100
MAX_REP_DELTA = 20
MAX_STRESS_DELTA = 25
MIN_INTERACTIONS_PER_CHECKPOINT = 3
```

## NPC Registry (`game_state.py:17-35`)

```python
NPC_REGISTRY = {
    0: [
        {"name": "Ray", "role": "Airport shuttle driver", "personality": "Tired, sarcastic, knows all the SF shortcuts"},
        {"name": "Priya", "role": "Fellow traveler", "personality": "Eager YC applicant, overly optimistic"},
    ],
    1: [
        {"name": "Marcus", "role": "Mission barista", "personality": "Jaded ex-founder, philosophical about failure"},
        {"name": "Jen", "role": "Craigslist roommate", "personality": "Passive-aggressive, obsessed with house rules"},
        {"name": "DevBro Dave", "role": "Co-working regular", "personality": "Tech bro, uses 'disrupt' unironically"},
    ],
    # ... checkpoints 2 and 3
}
```

## GameState Dataclass (`game_state.py:37-91`)

```python
@dataclass
class GameState:
    checkpoint: int = 0
    scene: int = 0
    choices_made: list = field(default_factory=list)
    money: int = 500
    reputation: int = 0
    stress: int = 30
    alive: bool = True
    story_summary: str = "Just arrived at SFO."
    interactions_in_checkpoint: int = 0

    def advance_checkpoint(self):
        if self.interactions_in_checkpoint < MIN_INTERACTIONS_PER_CHECKPOINT:
            return None  # blocks if not enough interactions
        if self.checkpoint < len(CHECKPOINTS)-1:
            self.checkpoint += 1; self.scene = 0; self.interactions_in_checkpoint = 0
            return self.current_checkpoint()
        return None

    def make_choice(self, choice, money_delta=0, rep_delta=0, stress_delta=0):
        # Clamp deltas
        money_delta = max(-MAX_MONEY_DELTA, min(MAX_MONEY_DELTA, money_delta))
        rep_delta = max(-MAX_REP_DELTA, min(MAX_REP_DELTA, rep_delta))
        stress_delta = max(-MAX_STRESS_DELTA, min(MAX_STRESS_DELTA, stress_delta))
        self.choices_made.append(choice)
        self.money = max(0, self.money + money_delta)
        self.reputation = max(0, self.reputation + rep_delta)
        self.stress = max(0, min(100, self.stress + stress_delta))
        self.scene += 1
        self.interactions_in_checkpoint += 1
        self.story_summary += f" {choice}."
        if len(self.story_summary) > 500:
            self.story_summary = self.story_summary[-400:]
        if self.stress >= 100 or (self.money <= 0 and self.checkpoint < 2):
            self.alive = False
        return self.to_dict()

    @classmethod
    def from_dict(cls, d):
        gs = cls()
        for key in ["checkpoint", "scene", "money", "reputation", "stress",
                     "alive", "story_summary", "interactions_in_checkpoint"]:
            if key in d: setattr(gs, key, d[key])
        if "choices_made" in d and isinstance(d["choices_made"], list):
            gs.choices_made = d["choices_made"]
        return gs

    def get_npcs_for_checkpoint(self):
        return NPC_REGISTRY.get(self.checkpoint, [])
```

## advance_scene Tool (`main.py:38-75`)

```python
def build_game_tools(game_state, scene_queue, text_q):
    # ... FunctionDeclaration same as before ...

    async def advance_scene(scene_description, choice_made="", money_delta=0,
                           reputation_delta=0, stress_delta=0, advance_checkpoint=False,
                           npc_name="", npc_greeting=""):
        if choice_made:
            game_state.make_choice(choice_made, money_delta, reputation_delta, stress_delta)
        if advance_checkpoint:
            cp = game_state.advance_checkpoint()
            if cp:
                scene_description = cp.get("image_prompt", cp["description"])
                npcs = game_state.get_npcs_for_checkpoint()
                if npcs:
                    npc_info = "; ".join([f"{n['name']} ({n['role']}: ...)" for n in npcs])
                    await text_q.put(f"[System: New checkpoint. Available NPCs: {npc_info}.]")
            else:
                if game_state.interactions_in_checkpoint < MIN_INTERACTIONS_PER_CHECKPOINT:
                    await text_q.put(f"[System: Cannot advance yet. Need more interactions.]")
        scene_data = {"scene_description": scene_description, "state": game_state.to_dict()}
        if npc_name: scene_data["npc_name"] = npc_name
        if npc_greeting: scene_data["npc_greeting"] = npc_greeting
        await scene_queue.put(scene_data)
        return json.dumps({"status": "ok", "game_state": game_state.to_dict(),
                          "checkpoint": game_state.current_checkpoint()})

    return [types.Tool(function_declarations=[decl])], {"advance_scene": advance_scene}
```

## Client HUD Update + localStorage (`frontend/main.js:72-76`)

```javascript
function updateHUD(s) {
    if (!s) return;
    moneyEl.textContent = s.money;
    repEl.textContent = s.reputation;
    stressEl.textContent = s.stress;
    try { localStorage.setItem("sf_game_state", JSON.stringify(s)) } catch(e) {}
}
```

## Game Over Handling (`frontend/main.js:97-103`)

```javascript
function showGameOver(s) {
    if (s.stress >= 100)  { title = "BURNOUT"; }
    else if (s.money <= 0) { title = "BROKE"; }
    else                   { title = "THE END"; }
}
```
