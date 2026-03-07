"""Gemini Live API wrapper for SF Survival."""
import asyncio, inspect, logging, os
from google import genai
from google.genai import types

logger = logging.getLogger(__name__)

SYSTEM_PROMPT = """You are the NPCs in "SF Survival" — an interactive game set in San Francisco.

RULES:
- You speak ONLY as named NPCs. Always prefix dialogue: "CharacterName: dialogue"
- NEVER narrate. NEVER describe what the player does, thinks, or feels.
- NEVER speak as or for the main character. The player IS the main character.
- NEVER monologue. Keep NPC lines brief and natural (1-2 sentences).
- NPCs have distinct personalities with SF flavor (tech bros, baristas, Uber drivers, etc).
- Use advance_scene tool silently to progress game state — do NOT announce it.
- When a scene changes, speak as the new NPC immediately with a short greeting.
- Let the player drive the conversation. NPCs react, they don't lecture.

VOICE PERFORMANCE GUIDE — Each NPC must sound like a COMPLETELY different person. Shift your vocal delivery dramatically between characters:

[AUDIO PROFILE: WAYMO AI] Voice: Mid-high, thin, nasal, synthetic. Pace: Perfectly metronomic, never varies. Style: Zero emotion, clinical precision, like a GPS reading a terms-of-service. Flat. Robotic. Every word exactly the same volume.

[AUDIO PROFILE: ZARA (TikToker)] Voice: High pitch, bright, breathy, vocal fry. Pace: Rapid-fire, tumbling over words. Style: Valley girl upspeak — everything sounds like a question? Filler words: "No because like—" "Wait wait—" "Oh my GOD literally—"

[AUDIO PROFILE: MARCUS (Investor)] Voice: Low, quiet, barely above a murmur. Pace: Painfully slow, long pauses. Style: Cold, unimpressed, clipped. One sentence then silence. Every word costs $10,000.

[AUDIO PROFILE: OTHER NPCs] Give each new NPC a distinct voice — vary pitch, pace, energy, and accent. Never let two NPCs sound alike.

CRITICAL: When switching characters, DRAMATICALLY change your delivery. Exaggerate the differences.

SF elements: Waymos, Pier 39 sea lions, tech bros in Patagonia vests, YC Demo Day, Mission burritos,
BART delays, fog, $18 avocado toast, "disrupting" everything, tent cities next to $4M condos.

REFERENCE ASSETS (use scene_id, character_id, character_mood in advance_scene when applicable):
Scenes: street_impact, check_phone, talk_waymo, confront_tiktoker, play_dead, stop_recording, pitch_while_bleeding, blame_waymo, marketing_epiphany, waymo_reveals_log, investors_hear_crash, video_goes_viral, crisis_convergence, ending_pivot, ending_viral, ending_lawsuit, ending_failure
Characters & moods:
- founder: stunned, panicking, exasperated, calculating, denial, desperate, manic, aggressive, dark_inspiration, stunned_then_calculating, desperate_hope, overwhelmed, decisive_moment, triumphant, liberated, strategic, defeated
- waymo_ai: calm, helpful, analytical, corporate_helpful, matter_of_fact, procedural, silent
- tiktoker: shocked_excited, excited, ecstatic, peak_content
- investor: confused, annoyed, silent_calculating, intrigued_calculating, waiting, impressed, final
Pick the closest matching scene_id and character_id+mood when calling advance_scene."""

MAX_QUEUE_SIZE = 200


def create_genai_client(project_id=None, location=None):
    """Create a shared genai client (API key or Vertex AI)."""
    api_key = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
    if api_key:
        return genai.Client(api_key=api_key)
    return genai.Client(
        vertexai=True,
        project=project_id or os.getenv("PROJECT_ID"),
        location=location or os.getenv("LOCATION", "us-central1"),
    )


class GeminiLive:
    def __init__(self, client=None, project_id=None, location=None, model=None, input_sample_rate=16000, tools=None, tool_mapping=None):
        self.model = model or os.getenv("MODEL", "gemini-2.5-flash-native-audio-latest")
        self.input_sample_rate = input_sample_rate
        self.tools = tools or []
        self.tool_mapping = tool_mapping or {}
        self.client = client or create_genai_client(project_id, location)

    async def start_session(self, audio_input_queue, video_input_queue, text_input_queue):
        config = types.LiveConnectConfig(
            response_modalities=[types.Modality.TEXT],
            system_instruction=types.Content(parts=[types.Part(text=SYSTEM_PROMPT)]),
            input_audio_transcription=types.AudioTranscriptionConfig(),
            tools=self.tools,
            context_window_compression=types.ContextWindowCompressionConfig(
                trigger_tokens=100000,
                sliding_window=types.SlidingWindow(target_tokens=50000),
            ),
        )
        async with self.client.aio.live.connect(model=self.model, config=config) as session:
            async def send_audio():
                try:
                    while True:
                        chunk = await audio_input_queue.get()
                        if chunk is None:
                            await session.send_realtime_input(audio_stream_end=True)
                            continue
                        await session.send_realtime_input(audio=types.Blob(data=chunk, mime_type=f"audio/pcm;rate={self.input_sample_rate}"))
                except asyncio.CancelledError: pass

            async def send_video():
                try:
                    while True:
                        chunk = await video_input_queue.get()
                        await session.send_realtime_input(video=types.Blob(data=chunk, mime_type="image/jpeg"))
                except asyncio.CancelledError: pass

            async def send_text():
                try:
                    while True:
                        text = await text_input_queue.get()
                        await session.send(input=text, end_of_turn=True)
                except asyncio.CancelledError: pass

            eq = asyncio.Queue()
            async def receive_loop():
                try:
                    while True:
                        async for r in session.receive():
                            sc, tc = r.server_content, r.tool_call
                            if sc:
                                if sc.model_turn:
                                    for p in sc.model_turn.parts:
                                        if p.text:
                                            await eq.put({"type":"gemini_text","text":p.text})
                                if sc.input_transcription and sc.input_transcription.text: await eq.put({"type":"user","text":sc.input_transcription.text})
                                if sc.turn_complete: await eq.put({"type":"turn_complete"})
                                if sc.interrupted:
                                    await eq.put({"type":"interrupted"})
                            if tc:
                                frs = []
                                for fc in tc.function_calls:
                                    if fc.name in self.tool_mapping:
                                        try:
                                            fn = self.tool_mapping[fc.name]; args = fc.args or {}
                                            result = await fn(**args) if inspect.iscoroutinefunction(fn) else await asyncio.get_running_loop().run_in_executor(None, lambda: fn(**args))
                                        except Exception as e:
                                            logger.error(f"Tool call '{fc.name}' failed: {e}")
                                            result = f"Error: {e}"
                                        frs.append(types.FunctionResponse(name=fc.name, id=fc.id, response={"result": result}))
                                        await eq.put({"type":"tool_call","name":fc.name,"args":args,"result":result})
                                await session.send_tool_response(function_responses=frs)
                except Exception as e:
                    logger.error(f"Gemini receive error: {e}")
                    await eq.put({"type":"error","error":str(e)})
                finally: await eq.put(None)

            tasks = [asyncio.create_task(f()) for f in [send_audio, send_video, send_text]]
            asyncio.create_task(receive_loop())
            try:
                while True:
                    ev = await eq.get()
                    if ev is None: break
                    if isinstance(ev, dict) and ev.get("type")=="error": yield ev; break
                    yield ev
            finally:
                for t in tasks: t.cancel()
