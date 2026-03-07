"""Game state manager for SF Survival."""
import json
from dataclasses import dataclass, field, asdict

CHECKPOINTS = [
    {"id":0,"name":"arrival","title":"Welcome to SF","description":"You just landed at SFO with $500, a laptop, and a dream.","image_prompt":"pixel art, person at SFO airport, SF foggy skyline, 2D game style"},
    {"id":1,"name":"the_hustle","title":"The Hustle Begins","description":"Find a place to crash and figure out your YC pitch.","image_prompt":"pixel art, Mission District SF, startups and taco shops, 2D game style"},
    {"id":2,"name":"demo_day","title":"Demo Day or Bust","description":"YC Demo Day. Everything leads to this.","image_prompt":"pixel art, YC Demo Day stage, investors, dramatic lighting, 2D game style"},
    {"id":3,"name":"finale","title":"The Verdict","description":"The investors have decided.","image_prompt":"pixel art, Pier 39, sea lions, Golden Gate sunset, 2D game style"},
]

MAX_MONEY_DELTA = 100
MAX_REP_DELTA = 20
MAX_STRESS_DELTA = 25
MIN_INTERACTIONS_PER_CHECKPOINT = 3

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
    2: [
        {"name": "Victoria", "role": "YC Partner", "personality": "Intense, cuts through BS, asks hard questions"},
        {"name": "Chad", "role": "Competing founder", "personality": "Stanford dropout, patronizing"},
    ],
    3: [
        {"name": "Investor Kim", "role": "Angel investor", "personality": "Friendly but calculating"},
        {"name": "Ray", "role": "Shuttle driver (again)", "personality": "Remembers you, curious how it went"},
    ],
}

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

    def to_dict(self): return asdict(self)
    def to_json(self): return json.dumps(self.to_dict())
    def current_checkpoint(self): return CHECKPOINTS[min(self.checkpoint, len(CHECKPOINTS)-1)]

    def advance_checkpoint(self):
        if self.interactions_in_checkpoint < MIN_INTERACTIONS_PER_CHECKPOINT:
            return None
        if self.checkpoint < len(CHECKPOINTS)-1:
            self.checkpoint += 1
            self.scene = 0
            self.interactions_in_checkpoint = 0
            return self.current_checkpoint()
        return None

    def make_choice(self, choice, money_delta=0, rep_delta=0, stress_delta=0):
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
        for key in ["checkpoint", "scene", "money", "reputation", "stress", "alive", "story_summary", "interactions_in_checkpoint"]:
            if key in d:
                setattr(gs, key, d[key])
        if "choices_made" in d and isinstance(d["choices_made"], list):
            gs.choices_made = d["choices_made"]
        return gs

    def get_npcs_for_checkpoint(self):
        return NPC_REGISTRY.get(self.checkpoint, [])
