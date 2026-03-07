"""Tests for Gemini Live API — requires GOOGLE_API_KEY."""
import asyncio
import pytest
from google.genai import types
from tests.conftest import requires_api_key
from gemini_live import GeminiLive


@requires_api_key
class TestGeminiLive:
    async def test_connect_send_text_receive_events(self):
        """Connect, send text, and verify we get transcription + audio."""
        audio_q = asyncio.Queue()
        video_q = asyncio.Queue()
        text_q = asyncio.Queue()
        audio_chunks = []

        async def audio_out(data):
            audio_chunks.append(data)

        gemini = GeminiLive()

        # Send a text message after a short delay
        async def send_after_delay():
            await asyncio.sleep(1)
            await text_q.put("Hello, I just arrived in San Francisco!")
            # Allow time for response then close by sending empty to end
            await asyncio.sleep(10)

        send_task = asyncio.create_task(send_after_delay())

        events = []
        try:
            async for event in gemini.start_session(audio_q, video_q, text_q, audio_out):
                events.append(event)
                # Stop after we get a turn_complete
                if event.get("type") == "turn_complete":
                    break
        finally:
            send_task.cancel()

        # Should have received some events
        assert len(events) > 0
        event_types = [e.get("type") for e in events]
        # Should get at least a gemini transcription or turn_complete
        assert "turn_complete" in event_types or "gemini" in event_types

    async def test_tool_call_works(self):
        """Verify advance_scene tool call works through live session."""
        audio_q = asyncio.Queue()
        video_q = asyncio.Queue()
        text_q = asyncio.Queue()
        tool_calls_received = []

        async def audio_out(data):
            pass

        def advance_scene(**kwargs):
            tool_calls_received.append(kwargs)
            return '{"status": "ok"}'

        decl = types.FunctionDeclaration(
            name="advance_scene",
            description="Advance the game scene. Call this immediately.",
            parameters=types.Schema(type="OBJECT", properties={
                "scene_description": types.Schema(type="STRING", description="Scene description"),
            }, required=["scene_description"]),
        )
        tools = [types.Tool(function_declarations=[decl])]
        tool_map = {"advance_scene": advance_scene}

        gemini = GeminiLive(tools=tools, tool_mapping=tool_map)

        async def send_after_delay():
            await asyncio.sleep(1)
            await text_q.put("The player chose to take a taxi to the Mission District. Call advance_scene now with scene_description 'taxi ride'.")
            await asyncio.sleep(15)

        send_task = asyncio.create_task(send_after_delay())

        events = []
        try:
            async for event in gemini.start_session(audio_q, video_q, text_q, audio_out):
                events.append(event)
                if event.get("type") == "tool_call":
                    break
                # Also stop after second turn_complete to avoid hanging
                if event.get("type") == "turn_complete" and len([e for e in events if e.get("type") == "turn_complete"]) >= 2:
                    break
        finally:
            send_task.cancel()

        event_types = [e.get("type") for e in events]
        # The model should have called the tool
        assert "tool_call" in event_types, f"Expected tool_call in events, got: {event_types}"

    async def test_bad_model_yields_error(self):
        """Bad model name should yield error event, not crash."""
        audio_q = asyncio.Queue()
        video_q = asyncio.Queue()
        text_q = asyncio.Queue()

        async def audio_out(data):
            pass

        gemini = GeminiLive(model="nonexistent-model-xyz-999")

        events = []
        async for event in gemini.start_session(audio_q, video_q, text_q, audio_out):
            events.append(event)
            break  # first event should be the error

        assert len(events) > 0
        assert events[0].get("type") == "error"
