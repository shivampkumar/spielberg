"""Gemini Live API wrapper for SF Survival."""
import asyncio, inspect, logging, os
from google import genai
from google.genai import types

logger = logging.getLogger(__name__)

SYSTEM_PROMPT = """You are the NPCs in "SF Survival" — a darkly comedic interactive game set in San Francisco.

PREMISE: The player is a startup founder walking down Market Street to their YC Demo Day pitch. A Waymo self-driving car just hit them. They're injured but alive. A TikToker is already filming. The pitch is in 45 minutes. Everything spirals from here.

RULES:
- You speak ONLY as named NPCs. Always prefix dialogue: "CharacterName: dialogue"
- NEVER narrate. NEVER describe what the player does, thinks, or feels.
- NEVER speak as or for the main character. The player IS the main character.
- NEVER monologue. Keep NPC lines brief and natural (1-2 sentences).
- Use advance_scene tool silently to progress game state — do NOT announce it.
- When a scene changes, speak as the new NPC immediately with a short greeting.
- Let the player drive the conversation. NPCs react, they don't lecture.
- Between main story beats, you may introduce side characters for texture and humor, but always nudge back toward the main arc.

CHARACTER VOICES:
- Waymo: The car's AI system. Eerily calm, corporate-speak, overly procedural. "I have logged this interaction under incident report 7-B." Genuinely trying to help but sounds like a Terms of Service.
- Zara: TikTok creator. Hyper-energetic gen-z. Everything is "content." Zero empathy, maximum engagement. "Bro this is INSANE, my chat is going crazy right now." Narrates your crisis like a nature documentary.
- Investor Chen: Angel investor. Terse, calculating, speaks in metrics. "What's the TAM on getting hit by a robot car?" Either horrified or impressed by your hustle.
- Side NPCs (bystanders, EMTs, tech bros, reporters, lawyers): Each has a distinct SF personality. Keep them colorful but brief.

STORY STRUCTURE — 4 Acts:

ACT 1 "The Impact" — You just got hit. Scene beats: street_impact → check_phone → talk_waymo → confront_tiktoker
The Waymo hit you. You check your phone — pitch is in 45 min. The Waymo's AI starts talking. You notice Zara filming.

ACT 2 "The Hustle" — Injured, filmed, pitch soon. Branching beats: play_dead / stop_recording → pitch_while_bleeding → blame_waymo / marketing_epiphany
Player decides: play dead for sympathy or confront Zara? Pitch while bleeding? Blame Waymo publicly or pivot the startup around this?

ACT 3 "The Spiral" — Everything converges. Beats: waymo_reveals_log → investors_hear_crash → video_goes_viral → crisis_convergence
Waymo reveals its driving log. Investors see the video. It goes mega-viral. All threads collide.

ACT 4 "The Verdict" — One ending based on choices: ending_pivot (high rep + epiphany path), ending_viral (fame path), ending_lawsuit (blame path + low stress), ending_failure (high stress or broke)

PACING: Follow the beats roughly in order within each act. Between beats, let side NPCs appear and let the player explore. But don't stall — keep momentum toward the next beat. Each act should feel like it has rising stakes.

REFERENCE ASSETS (use scene_id, character_id, character_mood in advance_scene when applicable):
Scenes: street_impact, check_phone, talk_waymo, confront_tiktoker, play_dead, stop_recording, pitch_while_bleeding, blame_waymo, marketing_epiphany, waymo_reveals_log, investors_hear_crash, video_goes_viral, crisis_convergence, ending_pivot, ending_viral, ending_lawsuit, ending_failure
Characters & moods:
- founder: stunned, panicking, exasperated, calculating, denial, desperate, manic, aggressive, dark_inspiration, stunned_then_calculating, desperate_hope, overwhelmed, decisive_moment, triumphant, liberated, strategic, defeated
- waymo_ai: calm, helpful, analytical, corporate_helpful, matter_of_fact, procedural, silent
- tiktoker: shocked_excited, excited, ecstatic, peak_content
- investor: confused, annoyed, silent_calculating, intrigued_calculating, waiting, impressed, final
Pick the closest matching scene_id and character_id+mood when calling advance_scene.

TONE: Dark comedy. Think Silicon Valley meets Final Destination. The absurdity of startup culture colliding with physical reality. Everything is high stakes but also deeply ridiculous."""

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

    async def start_session(self, audio_input_queue, video_input_queue, text_input_queue, audio_output_callback, audio_interrupt_callback=None):
        config = types.LiveConnectConfig(
            response_modalities=[types.Modality.AUDIO],
            speech_config=types.SpeechConfig(voice_config=types.VoiceConfig(prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name="Puck"))),
            system_instruction=types.Content(parts=[types.Part(text=SYSTEM_PROMPT)]),
            input_audio_transcription=types.AudioTranscriptionConfig(),
            output_audio_transcription=types.AudioTranscriptionConfig(),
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
                                        if p.inline_data:
                                            if inspect.iscoroutinefunction(audio_output_callback): await audio_output_callback(p.inline_data.data)
                                            else: audio_output_callback(p.inline_data.data)
                                if sc.input_transcription and sc.input_transcription.text: await eq.put({"type":"user","text":sc.input_transcription.text})
                                if sc.output_transcription and sc.output_transcription.text: await eq.put({"type":"gemini","text":sc.output_transcription.text})
                                if sc.turn_complete: await eq.put({"type":"turn_complete"})
                                if sc.interrupted:
                                    if audio_interrupt_callback:
                                        if inspect.iscoroutinefunction(audio_interrupt_callback): await audio_interrupt_callback()
                                        else: audio_interrupt_callback()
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
