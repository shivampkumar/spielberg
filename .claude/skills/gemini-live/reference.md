# Gemini Live — Code Reference

## Client Creation (`gemini_live.py:26-35`)

```python
def create_genai_client(project_id=None, location=None):
    api_key = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
    if api_key:
        return genai.Client(api_key=api_key)
    return genai.Client(
        vertexai=True,
        project=project_id or os.getenv("PROJECT_ID"),
        location=location or os.getenv("LOCATION", "us-central1"),
    )
```

## LiveConnectConfig (`gemini_live.py:47-58`)

```python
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
    context_window_compression=types.ContextWindowCompressionConfig(
        trigger_tokens=100000,
        sliding_window=types.SlidingWindow(target_tokens=50000),
    ),
)
```

## Tool Declaration Pattern (`main.py:38-62`)

```python
def build_game_tools(game_state, scene_queue):
    decl = types.FunctionDeclaration(
        name="advance_scene",
        description="Advance the game to a new scene.",
        parameters=types.Schema(type="OBJECT", properties={
            "scene_description": types.Schema(type="STRING", description="..."),
            "money_delta": types.Schema(type="INTEGER", description="..."),
            # ... more params
        }, required=["scene_description"]),
    )
    async def advance_scene(**kwargs):
        # modify game_state, queue scene image generation
        return json.dumps({"status": "ok", "game_state": game_state.to_dict()})

    return [types.Tool(function_declarations=[decl])], {"advance_scene": advance_scene}
```

## Tool Execution in Receive Loop (`gemini_live.py:104-114`)

```python
if tc:
    frs = []
    for fc in tc.function_calls:
        if fc.name in self.tool_mapping:
            fn = self.tool_mapping[fc.name]
            args = fc.args or {}
            result = await fn(**args) if inspect.iscoroutinefunction(fn) else ...
            frs.append(types.FunctionResponse(name=fc.name, id=fc.id, response={"result": result}))
            await eq.put({"type":"tool_call","name":fc.name,"args":args,"result":result})
    await session.send_tool_response(function_responses=frs)
```

## Sending Different Input Types

```python
# Audio (binary PCM)
await session.send_realtime_input(
    audio=types.Blob(data=chunk, mime_type=f"audio/pcm;rate={self.input_sample_rate}")
)

# Audio stream end
await session.send_realtime_input(audio_stream_end=True)

# Video (JPEG frame)
await session.send_realtime_input(
    video=types.Blob(data=chunk, mime_type="image/jpeg")
)

# Text
await session.send(input=text, end_of_turn=True)
```

## Image Generation (`scene_generator.py:8-26`)

```python
async def generate_scene_image(prompt, client, style_prefix="pixel art, 2D game style, vibrant colors, "):
    response = await client.aio.models.generate_content(
        model="gemini-2.5-flash-image",
        contents=f"{style_prefix}{prompt}",
        config=types.GenerateContentConfig(
            response_modalities=["IMAGE"],
            image_config=types.ImageConfig(aspect_ratio="16:9"),
        ),
    )
```

## System Prompt Pattern (`gemini_live.py:8-21`)

The NPC prompt enforces:
- Always prefix dialogue with `"CharacterName: dialogue"`
- Never narrate or speak as the player
- Keep NPC lines to 1-2 sentences
- Use `advance_scene` tool silently (don't announce it)
- When scene changes, speak as new NPC immediately
