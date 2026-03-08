"""Game state manager for SF Survival."""
import json
from dataclasses import dataclass, field, asdict

CHECKPOINTS = [
    {"id": 0, "name": "the_impact", "title": "The Impact",
     "description": "Walking to your YC pitch. A Waymo just hit you on Market Street.",
     "image_prompt": "pixel art, person hit by self-driving car on Market Street SF, dramatic, 2D game style",
     "beats": ["street_impact", "check_phone", "talk_waymo", "confront_tiktoker"]},
    {"id": 1, "name": "the_hustle", "title": "The Hustle",
     "description": "Injured, being filmed, pitch in 30 minutes. What's your play?",
     "image_prompt": "pixel art, injured person on SF sidewalk, TikToker filming, ambulance lights, 2D game style",
     "beats": ["play_dead", "stop_recording", "pitch_while_bleeding", "blame_waymo", "marketing_epiphany"]},
    {"id": 2, "name": "the_spiral", "title": "The Spiral",
     "description": "The video is going viral. Investors are calling. Waymo's data is out.",
     "image_prompt": "pixel art, phone blowing up with notifications, SF skyline, viral video chaos, 2D game style",
     "beats": ["waymo_reveals_log", "investors_hear_crash", "video_goes_viral", "crisis_convergence"]},
    {"id": 3, "name": "the_verdict", "title": "The Verdict",
     "description": "Everything converges. Your choices decide the ending.",
     "image_prompt": "pixel art, dramatic SF sunset, Golden Gate Bridge, moment of truth, 2D game style",
     "beats": ["ending_pivot", "ending_viral", "ending_lawsuit", "ending_failure"]},
]

MAX_MONEY_DELTA = 100
MAX_REP_DELTA = 20
MAX_STRESS_DELTA = 25
MIN_INTERACTIONS_PER_CHECKPOINT = 3

NPC_REGISTRY = {
    0: [
        {"name": "Waymo", "role": "The Waymo's AI system", "personality": "Eerily calm, corporate-speak, overly procedural. Says things like 'I have initiated incident protocol 7-B.' Genuinely trying to help but sounds like a Terms of Service reading itself aloud.", "character_id": "waymo_ai"},
        {"name": "Zara", "role": "TikTok creator", "personality": "Hyper-energetic gen-z. Everything is 'content.' Already filming when the accident happened. Uses internet slang. Sees this as her big break. Zero empathy, maximum engagement.", "character_id": "tiktoker"},
        {"name": "Bystander", "role": "Concerned local", "personality": "Genuine San Franciscan, seen it all. Offers practical advice. Might call 911 or might just shake their head."},
        {"name": "Uber Driver", "role": "Rideshare driver stuck in traffic", "personality": "Bitter about self-driving cars taking his job. Strong opinions. Will rant if given the chance."},
    ],
    1: [
        {"name": "Waymo", "role": "The Waymo's AI system", "personality": "Still running incident protocol. Offering 'assistance' that's mostly liability-covering. Has useful data if you ask the right questions.", "character_id": "waymo_ai"},
        {"name": "Zara", "role": "TikTok creator (now live-streaming)", "personality": "Escalating. Live-streaming to 50K viewers. Narrating your crisis like a nature documentary. Wants you to 'do something viral.'", "character_id": "tiktoker"},
        {"name": "Investor Chen", "role": "Angel investor (by phone)", "personality": "Terse, calculating, speaks in metrics and valuations. Heard something happened. Checking in — but also evaluating.", "character_id": "investor"},
        {"name": "EMT Rodriguez", "role": "Paramedic", "personality": "Professional but increasingly exasperated. Trying to treat you while you're scheming about your pitch. Has seen too many founder injuries."},
        {"name": "DevBro", "role": "Tech bro bystander", "personality": "Patagonia vest, Blue Bottle coffee. Had his own Waymo incident. Wants to compare notes. Uses 'disrupt' unironically."},
    ],
    2: [
        {"name": "Waymo", "role": "The Waymo's AI system", "personality": "Reveals its driving log data. The data either proves the car's fault or yours depending on what actually happened. Very matter-of-fact about it.", "character_id": "waymo_ai"},
        {"name": "Investor Chen", "role": "Angel investor", "personality": "Has now seen the viral video. Either horrified at your behavior or impressed by your hustle. Speaks in term sheets and cap tables.", "character_id": "investor"},
        {"name": "Zara", "role": "TikTok creator (going viral)", "personality": "Video has 2M views and climbing. Wants to 'collab.' Talking brand deals. Has become a character in your story whether you like it or not.", "character_id": "tiktoker"},
        {"name": "Reporter", "role": "Local news reporter", "personality": "SF Chronicle stringer. Smells a story. Asks pointed questions. Can help or hurt depending on what you tell them."},
        {"name": "Lawyer", "role": "Ambulance chaser", "personality": "Appeared out of nowhere with a business card. Talks fast. Promises millions. Genuinely unclear if helpful or predatory."},
    ],
    3: [
        {"name": "Investor Chen", "role": "Angel investor (final meeting)", "personality": "Decision time. Everything you've done has led to this conversation. Weighing your chaos against your potential.", "character_id": "investor"},
        {"name": "Zara", "role": "TikTok creator", "personality": "Now has 10M followers from your incident. Your fates are intertwined. Wants to know your next move.", "character_id": "tiktoker"},
        {"name": "Waymo", "role": "The Waymo's AI system (one last time)", "personality": "Final message. Either a settlement offer, a data dump, or a surprisingly philosophical reflection on AI and human chaos.", "character_id": "waymo_ai"},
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
    story_summary: str = "Walking down Market Street to YC Demo Day pitch. Got hit by a Waymo."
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
