"""
Gemini Live API wrapper for SF Survival game.
"""
import asyncio
import inspect
import os
from google import genai
from google.genai import types


SYSTEM_PROMPT = """You are the narrator of "SF Survival" — an interactive 2D adventure game set in San Francisco.

You narrate in a dramatic, engaging voice. Guide the player through survival in SF.

The story has checkpoints. Between checkpoints, describe scenes, react to choices, advance the plot.
Use the advance_scene tool when the story reaches a new scene or the player makes a choice.

SF elements to weave in: Waymos, Pier 39 sea lions, tech bros in Patagonia vests, YC Demo Day,
Mission burritos, BART delays, fog, $18 avocado toast, "disrupting" everything, tent cities next to $4M condos.

Keep narration concise (2-3 sentences per beat). Present 2-3 choices at decision points."""


class GeminiLive:
    def __init__(self, project_id=None, location=None, model=None, input_sample_rate=16000, tools=None, tool_mapping=None):
        self.model = model or os.getenv("MODEL", "gemini-2.5-flash-preview-native-audio-dialog")
        self.input_sample_rate = input_sample_rate
        self.tools = tools or []
        self.tool_mapping = tool_mapping or {}

        api_key = os.getenv("GOOGLE_API_KEY")
        if api_key:
            self.client = genai.Client(api_key=api_key)
        else:
            self.client = genai.Client(
                vertexai=True,
                project=project_id or os.getenv("PROJECT_ID"),
                location=location or os.getenv("LOCATION", "us-central1"),
            )

    async def start_session(self, audio_input_queue, video_input_queue, text_input_queue,
                            audio_output_callback, audio_interrupt_callback=None):
        config = types.LiveConnectConfig(
            response_modalities=[types.Modality.AUDIO],
            speech_config=types.SpeechConfig(
                voice_config=types.VoiceConfig(
                    prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name="Puck")
                )
            ),
            system_instruction=types.Content(parts=[types.Part(text=SYSTEM_PROMPT)]),
            input_audio_transcription=types.AudioTranscriptionConfig(),
            output_audio_transcription=types.AudioTranscriptionConfig(),
            tools=self.tools,
        )

        async with self.client.aio.live.connect(model=self.model, config=config) as session:
            async def send_audio():
                try:
                    while True:
                        chunk = await audio_input_queue.get()
                        await session.send_realtime_input(
                            audio=types.Blob(data=chunk, mime_type=f"audio/pcm;rate={self.input_sample_rate}")
                        )
                except asyncio.CancelledError:
                    pass

            async def send_video():
                try:
                    while True:
                        chunk = await video_input_queue.get()
                        await session.send_realtime_input(
                            video=types.Blob(data=chunk, mime_type="image/jpeg")
                        )
                except asyncio.CancelledError:
                    pass

            async def send_text():
                try:
                    while True:
                        text = await text_input_queue.get()
                        await session.send(input=text, end_of_turn=True)
                except asyncio.CancelledError:
                    pass

            event_queue = asyncio.Queue()

            async def receive_loop():
                try:
                    while True:
                        async for response in session.receive():
                            sc = response.server_content
                            tc = response.tool_call

                            if sc:
                                if sc.model_turn:
                                    for part in sc.model_turn.parts:
                                        if part.inline_data:
                                            if inspect.iscoroutinefunction(audio_output_callback):
                                                await audio_output_callback(part.inline_data.data)
                                            else:
                                                audio_output_callback(part.inline_data.data)

                                if sc.input_transcription and sc.input_transcription.text:
                                    await event_queue.put({"type": "user", "text": sc.input_transcription.text})
                                if sc.output_transcription and sc.output_transcription.text:
                                    await event_queue.put({"type": "gemini", "text": sc.output_transcription.text})
                                if sc.turn_complete:
                                    await event_queue.put({"type": "turn_complete"})
                                if sc.interrupted:
                                    if audio_interrupt_callback:
                                        if inspect.iscoroutinefunction(audio_interrupt_callback):
                                            await audio_interrupt_callback()
                                        else:
                                            audio_interrupt_callback()
                                    await event_queue.put({"type": "interrupted"})

                            if tc:
                                function_responses = []
                                for fc in tc.function_calls:
                                    if fc.name in self.tool_mapping:
                                        try:
                                            func = self.tool_mapping[fc.name]
                                            args = fc.args or {}
                                            if inspect.iscoroutinefunction(func):
                                                result = await func(**args)
                                            else:
                                                result = await asyncio.get_running_loop().run_in_executor(None, lambda: func(**args))
                                        except Exception as e:
                                            result = f"Error: {e}"

                                        function_responses.append(types.FunctionResponse(
                                            name=fc.name, id=fc.id, response={"result": result}
                                        ))
                                        await event_queue.put({"type": "tool_call", "name": fc.name, "args": args, "result": result})

                                await session.send_tool_response(function_responses=function_responses)

                except Exception as e:
                    await event_queue.put({"type": "error", "error": str(e)})
                finally:
                    await event_queue.put(None)

            tasks = [asyncio.create_task(f()) for f in [send_audio, send_video, send_text]]
            recv = asyncio.create_task(receive_loop())

            try:
                while True:
                    event = await event_queue.get()
                    if event is None:
                        break
                    if isinstance(event, dict) and event.get("type") == "error":
                        yield event
                        break
                    yield event
            finally:
                for t in tasks:
                    t.cancel()
                recv.cancel()
