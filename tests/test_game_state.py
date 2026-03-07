"""Unit tests for GameState — no API key needed."""
import json
from game_state import GameState, CHECKPOINTS


class TestDefaults:
    def test_initial_values(self):
        gs = GameState()
        assert gs.money == 500
        assert gs.reputation == 0
        assert gs.stress == 30
        assert gs.alive is True
        assert gs.checkpoint == 0
        assert gs.scene == 0
        assert gs.choices_made == []
        assert gs.story_summary == "Just arrived at SFO."


class TestSerialization:
    def test_to_dict(self):
        gs = GameState()
        d = gs.to_dict()
        assert isinstance(d, dict)
        assert d["money"] == 500
        assert d["alive"] is True

    def test_to_json(self):
        gs = GameState()
        j = gs.to_json()
        parsed = json.loads(j)
        assert parsed["money"] == 500
        assert parsed["stress"] == 30


class TestCheckpointProgression:
    def test_four_checkpoints(self):
        assert len(CHECKPOINTS) == 4

    def test_advance_through_all(self):
        gs = GameState()
        for i in range(3):
            cp = gs.advance_checkpoint()
            assert cp is not None
            assert gs.checkpoint == i + 1

    def test_cannot_advance_past_final(self):
        gs = GameState()
        for _ in range(3):
            gs.advance_checkpoint()
        assert gs.checkpoint == 3
        result = gs.advance_checkpoint()
        assert result is None
        assert gs.checkpoint == 3

    def test_advance_resets_scene(self):
        gs = GameState()
        gs.scene = 5
        gs.advance_checkpoint()
        assert gs.scene == 0

    def test_current_checkpoint(self):
        gs = GameState()
        assert gs.current_checkpoint()["name"] == "arrival"


class TestMakeChoice:
    def test_updates_stats(self):
        gs = GameState()
        result = gs.make_choice("take taxi", money_delta=-50, rep_delta=10, stress_delta=5)
        assert result["money"] == 450
        assert result["reputation"] == 10
        assert result["stress"] == 35

    def test_increments_scene(self):
        gs = GameState()
        gs.make_choice("do thing")
        assert gs.scene == 1

    def test_records_choice(self):
        gs = GameState()
        gs.make_choice("eat burrito")
        assert "eat burrito" in gs.choices_made


class TestClamping:
    def test_money_cannot_go_negative(self):
        gs = GameState()
        gs.make_choice("spend all", money_delta=-9999)
        assert gs.money == 0

    def test_reputation_cannot_go_negative(self):
        gs = GameState()
        gs.make_choice("bad rep", rep_delta=-9999)
        assert gs.reputation == 0

    def test_stress_capped_at_100(self):
        gs = GameState()
        gs.make_choice("panic", stress_delta=9999)
        assert gs.stress == 100

    def test_stress_cannot_go_negative(self):
        gs = GameState()
        gs.make_choice("relax", stress_delta=-9999)
        assert gs.stress == 0


class TestGameOver:
    def test_stress_100_kills(self):
        gs = GameState()
        gs.make_choice("burnout", stress_delta=70)
        assert gs.alive is False

    def test_money_zero_before_checkpoint2_kills(self):
        gs = GameState()
        gs.make_choice("broke", money_delta=-500)
        assert gs.alive is False

    def test_money_zero_at_checkpoint2_survives(self):
        gs = GameState()
        gs.checkpoint = 2
        gs.make_choice("broke but ok", money_delta=-500)
        assert gs.alive is True

    def test_money_zero_at_checkpoint3_survives(self):
        gs = GameState()
        gs.checkpoint = 3
        gs.make_choice("broke finale", money_delta=-500)
        assert gs.alive is True
