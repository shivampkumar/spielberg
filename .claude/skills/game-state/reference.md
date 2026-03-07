# Game State — Code Reference

## GameState Dataclass (`game_state.py:13-37`)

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

    def make_choice(self, choice, money_delta=0, rep_delta=0, stress_delta=0):
        self.choices_made.append(choice)
        self.money = max(0, self.money + money_delta)
        self.reputation = max(0, self.reputation + rep_delta)
        self.stress = max(0, min(100, self.stress + stress_delta))
        self.scene += 1
        if self.stress >= 100 or (self.money <= 0 and self.checkpoint < 2):
            self.alive = False
        return self.to_dict()
```

## Checkpoints (`game_state.py:5-10`)

```python
CHECKPOINTS = [
    {"id":0, "name":"arrival",    "title":"Welcome to SF",    "description":"You just landed at SFO..."},
    {"id":1, "name":"the_hustle", "title":"The Hustle Begins", "description":"Find a place to crash..."},
    {"id":2, "name":"demo_day",   "title":"Demo Day or Bust",  "description":"YC Demo Day..."},
    {"id":3, "name":"finale",     "title":"The Verdict",       "description":"The investors have decided."},
]
```

## advance_scene Tool (`main.py:38-62`)

```python
def build_game_tools(game_state, scene_queue):
    decl = types.FunctionDeclaration(
        name="advance_scene",
        parameters=types.Schema(type="OBJECT", properties={
            "scene_description": types.Schema(type="STRING"),
            "choice_made":       types.Schema(type="STRING"),
            "money_delta":       types.Schema(type="INTEGER"),
            "reputation_delta":  types.Schema(type="INTEGER"),
            "stress_delta":      types.Schema(type="INTEGER"),
            "advance_checkpoint":types.Schema(type="BOOLEAN"),
            "npc_name":          types.Schema(type="STRING"),
            "npc_greeting":      types.Schema(type="STRING"),
        }, required=["scene_description"]),
    )

    async def advance_scene(scene_description, choice_made="", money_delta=0,
                           reputation_delta=0, stress_delta=0, advance_checkpoint=False,
                           npc_name="", npc_greeting=""):
        if choice_made:
            game_state.make_choice(choice_made, money_delta, reputation_delta, stress_delta)
        if advance_checkpoint:
            cp = game_state.advance_checkpoint()
            if cp: scene_description = cp["description"]
        await scene_queue.put({"scene_description": scene_description, "state": game_state.to_dict()})
        return json.dumps({"status": "ok", "game_state": game_state.to_dict(),
                          "checkpoint": game_state.current_checkpoint()})

    return [types.Tool(function_declarations=[decl])], {"advance_scene": advance_scene}
```

## Client HUD Update (`frontend/main.js:55`)

```javascript
function updateHUD(s) {
    if (!s) return;
    moneyEl.textContent = s.money;
    repEl.textContent = s.reputation;
    stressEl.textContent = s.stress;
}
```

## Game Over Handling (`frontend/main.js:76-82`)

```javascript
function showGameOver(s) {
    if (s.stress >= 100)  { title = "BURNOUT"; }
    else if (s.money <= 0) { title = "BROKE"; }
    else                   { title = "THE END"; }
}
```
