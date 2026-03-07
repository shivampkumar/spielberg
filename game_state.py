"""
Game state manager for SF Survival.
"""
import json
from dataclasses import dataclass, field, asdict

CHECKPOINTS = [
    {
        "id": 0, "name": "arrival", "title": "Welcome to SF",
        "description": "You just landed at SFO with $500, a laptop, and a dream to make it in tech.",
        "image_prompt": "pixel art, person stepping out of SFO airport, San Francisco foggy skyline, suitcase, 2D game style",
    },
    {
        "id": 1, "name": "the_hustle", "title": "The Hustle Begins",
        "description": "You need to find a place to crash and figure out your pitch for YC.",
        "image_prompt": "pixel art, Mission District SF, tech offices and taco shops, foggy streets, 2D game style",
    },
    {
        "id": 2, "name": "demo_day", "title": "Demo Day or Bust",
        "description": "It's YC Demo Day. Everything leads to this moment.",
        "image_prompt": "pixel art, YC Demo Day stage, person at podium, investors watching, dramatic lighting, 2D game style",
    },
    {
        "id": 3, "name": "finale", "title": "The Verdict",
        "description": "The investors have decided. Your SF survival story reaches its climax.",
        "image_prompt": "pixel art, Pier 39 SF, sea lions, sunset over Golden Gate Bridge, emotional, 2D game style",
    },
]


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

    def to_dict(self):
        return asdict(self)

    def to_json(self):
        return json.dumps(self.to_dict())

    def current_checkpoint(self):
        return CHECKPOINTS[min(self.checkpoint, len(CHECKPOINTS) - 1)]

    def advance_checkpoint(self):
        if self.checkpoint < len(CHECKPOINTS) - 1:
            self.checkpoint += 1
            self.scene = 0
            return self.current_checkpoint()
        return None

    def make_choice(self, choice, money_delta=0, rep_delta=0, stress_delta=0):
        self.choices_made.append(choice)
        self.money = max(0, self.money + money_delta)
        self.reputation = max(0, self.reputation + rep_delta)
        self.stress = max(0, min(100, self.stress + stress_delta))
        self.scene += 1
        if self.stress >= 100 or (self.money <= 0 and self.checkpoint < 2):
            self.alive = False
        return self.to_dict()
