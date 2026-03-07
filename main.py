"""SF Survival — Main server."""
import asyncio, base64, json, logging, os, pathlib, re
from dotenv import load_dotenv
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from google.genai import types
from gemini_live import GeminiLive, create_genai_client, MAX_QUEUE_SIZE
from game_state import GameState, CHECKPOINTS, MIN_INTERACTIONS_PER_CHECKPOINT, NPC_REGISTRY
from scene_generator import generate_scene_image
from elevenlabs_tts import load_voice_map, get_voice_id, stream_speech

load_dotenv()
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

ALLOWED_ORIGINS = os.getenv("ALLOWED_ORIGINS", "http://localhost:8000").split(",")

app = FastAPI(title="SF Survival")
app.add_middleware(CORSMiddleware, allow_origins=ALLOWED_ORIGINS, allow_credentials=True, allow_methods=["*"], allow_headers=["*"])
app.mount("/static", StaticFiles(directory="frontend"), name="static")

ASSETS_DIR = pathlib.Path(__file__).parent / "data" / "assets"

def load_asset_manifest():
    manifest_path = ASSETS_DIR / "manifest.json"
    with open(manifest_path) as f:
        entries = json.load(f)["entries"]
    scenes, characters = {}, {}
    for e in entries:
        if not e.get("available"):
            continue
        path = ASSETS_DIR / e["path"]
        if not path.exists():
            continue
        if e["type"] == "grid" and "sceneId" in e:
            scenes[e["sceneId"]] = str(path)
        elif e["type"] == "portrait" and "characterId" in e and "mood" in e:
            characters[(e["characterId"], e["mood"])] = str(path)
    return scenes, characters

SCENE_ASSETS, CHARACTER_ASSETS = load_asset_manifest()
load_voice_map()

_genai_client = None
def get_genai_client():
    global _genai_client
    if _genai_client is None:
        _genai_client = create_genai_client()
    return _genai_client

@app.get("/")
async def root():
    return FileResponse("frontend/index.html")

@app.get("/api/checkpoints")
async def get_checkpoints():
    return CHECKPOINTS

def build_game_tools(game_state, scene_queue, text_q):
    decl = types.FunctionDeclaration(
        name="advance_scene",
        description="Advance the game to a new scene. Call when the player makes a choice or story progresses.",
        parameters=types.Schema(type="OBJECT", properties={
            "scene_description": types.Schema(type="STRING", description="Short visual description for image generation"),
            "choice_made": types.Schema(type="STRING", description="What choice the player made"),
            "money_delta": types.Schema(type="INTEGER", description="Change in money"),
            "reputation_delta": types.Schema(type="INTEGER", description="Change in reputation"),
            "stress_delta": types.Schema(type="INTEGER", description="Change in stress"),
            "advance_checkpoint": types.Schema(type="BOOLEAN", description="Advance to next checkpoint"),
            "npc_name": types.Schema(type="STRING", description="Name of the NPC in the new scene"),
            "npc_greeting": types.Schema(type="STRING", description="The NPC's opening line to the player"),
            "scene_id": types.Schema(type="STRING", description="Reference scene asset ID. Available: " + ", ".join(SCENE_ASSETS.keys())),
            "character_id": types.Schema(type="STRING", description="Reference character asset ID. Available: " + ", ".join(sorted({k[0] for k in CHARACTER_ASSETS.keys()}))),
            "character_mood": types.Schema(type="STRING", description="Mood for character_id. Available moods vary by character."),
        }, required=["scene_description"]),
    )
    async def advance_scene(scene_description, choice_made="", money_delta=0, reputation_delta=0, stress_delta=0, advance_checkpoint=False, npc_name="", npc_greeting="", scene_id="", character_id="", character_mood=""):
        if choice_made:
            game_state.make_choice(choice_made, money_delta, reputation_delta, stress_delta)
        if advance_checkpoint:
            cp = game_state.advance_checkpoint()
            if cp:
                scene_description = cp.get("image_prompt", cp["description"])
                npcs = game_state.get_npcs_for_checkpoint()
                if npcs:
                    npc_info = "; ".join([f"{n['name']} ({n['role']}: {n['personality']})" for n in npcs])
                    await text_q.put(f"[System: New checkpoint '{cp['title']}'. Available NPCs: {npc_info}. Pick one to introduce.]")
            else:
                if game_state.interactions_in_checkpoint < MIN_INTERACTIONS_PER_CHECKPOINT:
                    await text_q.put(f"[System: Cannot advance checkpoint yet. Need {MIN_INTERACTIONS_PER_CHECKPOINT - game_state.interactions_in_checkpoint} more interactions.]")
        scene_data = {"scene_description": scene_description, "state": game_state.to_dict()}
        if npc_name:
            scene_data["npc_name"] = npc_name
        if npc_greeting:
            scene_data["npc_greeting"] = npc_greeting
        ref_image = None
        if scene_id and scene_id in SCENE_ASSETS:
            ref_image = SCENE_ASSETS[scene_id]
        elif character_id and character_mood:
            ref_image = CHARACTER_ASSETS.get((character_id, character_mood))
        if ref_image:
            scene_data["reference_image_path"] = ref_image
        await scene_queue.put(scene_data)
        return json.dumps({"status": "ok", "game_state": game_state.to_dict(), "checkpoint": game_state.current_checkpoint()})

    return [types.Tool(function_declarations=[decl])], {"advance_scene": advance_scene}

PING_INTERVAL = 30

@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws.accept()
    game_state = GameState()
    scene_queue = asyncio.Queue()
    audio_q = asyncio.Queue(maxsize=MAX_QUEUE_SIZE)
    video_q = asyncio.Queue(maxsize=MAX_QUEUE_SIZE)
    text_q = asyncio.Queue(maxsize=MAX_QUEUE_SIZE)

    tools, tool_map = build_game_tools(game_state, scene_queue, text_q)
    client = get_genai_client()
    gemini = GeminiLive(client=client, tools=tools, tool_mapping=tool_map)

    async def recv():
        try:
            while True:
                msg = await ws.receive()
                if msg.get("bytes"):
                    try: audio_q.put_nowait(msg["bytes"])
                    except asyncio.QueueFull: logger.debug("Audio queue full, dropping frame")
                elif msg.get("text"):
                    t = msg["text"]
                    if t == "ping":
                        await ws.send_text("pong")
                        continue
                    if t == "audio_stream_end":
                        await audio_q.put(None)
                        continue
                    try:
                        p = json.loads(t)
                        if isinstance(p, dict):
                            if p.get("type")=="image":
                                try: video_q.put_nowait(base64.b64decode(p["data"]))
                                except asyncio.QueueFull: logger.debug("Video queue full, dropping frame")
                                continue
                            if p.get("type")=="choice":
                                await text_q.put(f"Player chose: {p['choice']}")
                                continue
                            if p.get("type") == "restore_state" and isinstance(p.get("state"), dict):
                                restored = p["state"]
                                for key in ["checkpoint", "scene", "money", "reputation", "stress", "alive", "story_summary", "interactions_in_checkpoint"]:
                                    if key in restored:
                                        setattr(game_state, key, restored[key])
                                if "choices_made" in restored and isinstance(restored["choices_made"], list):
                                    game_state.choices_made = restored["choices_made"]
                                cp = game_state.current_checkpoint()
                                await ws.send_json({"type": "game_init", "checkpoint": cp, "game_state": game_state.to_dict()})
                                summary = game_state.story_summary
                                await text_q.put(f"[System: Player reconnected. Story so far: {summary}. Checkpoint: {cp['title']}. Stats: ${game_state.money}, {game_state.reputation} rep, {game_state.stress} stress.]")
                                logger.info(f"Restored state: checkpoint={game_state.checkpoint}")
                                continue
                    except json.JSONDecodeError:
                        logger.warning(f"Invalid JSON from client: {t[:200]}")
                    await text_q.put(t)
        except WebSocketDisconnect:
            logger.info("Client disconnected")
        except Exception as e:
            logger.error(f"recv error: {e}")

    async def scenes():
        try:
            while True:
                sd = await scene_queue.get()
                # Always send state update immediately
                state_msg = {"type": "state_update", "game_state": sd["state"]}
                if sd.get("npc_name"):
                    state_msg["npc_name"] = sd["npc_name"]
                if sd.get("npc_greeting"):
                    state_msg["npc_greeting"] = sd["npc_greeting"]
                await ws.send_json(state_msg)
                # Image generation with timeout (best-effort)
                try:
                    r = await asyncio.wait_for(
                        generate_scene_image(sd["scene_description"], client=client, reference_image_path=sd.get("reference_image_path")),
                        timeout=15.0
                    )
                    if r.get("image_base64"):
                        await ws.send_json({"type": "scene_image", "image_base64": r["image_base64"]})
                    elif r.get("error"):
                        logger.warning(f"Image gen error: {r['error']}")
                except asyncio.TimeoutError:
                    logger.warning("Scene image generation timed out (15s)")
                except Exception as e:
                    logger.error(f"Scene image error: {e}")
        except asyncio.CancelledError:
            pass

    async def ping():
        try:
            while True:
                await asyncio.sleep(PING_INTERVAL)
                await ws.send_text("ping")
        except asyncio.CancelledError:
            pass
        except Exception as e:
            logger.warning(f"Ping error: {e}")

    recv_task = asyncio.create_task(recv())
    scene_task = asyncio.create_task(scenes())
    ping_task = asyncio.create_task(ping())
    await ws.send_json({"type":"game_init","checkpoint":game_state.current_checkpoint(),"game_state":game_state.to_dict()})

    tts_text_buffer = ""
    tts_current_voice = None
    tts_task: asyncio.Task | None = None

    async def cancel_tts():
        nonlocal tts_task
        if tts_task and not tts_task.done():
            tts_task.cancel()
            try:
                await tts_task
            except asyncio.CancelledError:
                pass
        tts_task = None

    def parse_npc_name(text):
        match = re.match(r'^([A-Za-z][A-Za-z0-9 ]{0,20}):\s*', text)
        if match:
            return match.group(1), text[match.end():]
        return None, text

    try:
        async for event in gemini.start_session(audio_q, video_q, text_q):
            if not event:
                continue

            etype = event.get("type")

            if etype == "gemini_text":
                text = event["text"]
                if not tts_text_buffer:
                    npc_name, _ = parse_npc_name(text)
                    tts_current_voice = get_voice_id(npc_name or "")
                tts_text_buffer += text
                await ws.send_json({"type": "gemini", "text": text})

            elif etype == "turn_complete":
                if tts_text_buffer.strip():
                    buf = tts_text_buffer
                    voice = tts_current_voice

                    async def do_tts(t, v):
                        try:
                            await stream_speech(t, v, chunk_callback=lambda chunk: ws.send_bytes(chunk))
                        except Exception as e:
                            logger.error(f"TTS error: {e}")

                    tts_task = asyncio.create_task(do_tts(buf, voice))
                tts_text_buffer = ""
                tts_current_voice = None
                await ws.send_json(event)

            elif etype == "interrupted":
                await cancel_tts()
                tts_text_buffer = ""
                tts_current_voice = None
                await ws.send_json(event)

            else:
                await ws.send_json(event)
    except Exception as e:
        logger.error(f"Session error: {e}")
        try:
            await ws.send_json({"type": "error", "error": f"Session error: {e}"})
        except Exception:
            pass
    finally:
        await cancel_tts()
        recv_task.cancel(); scene_task.cancel(); ping_task.cancel()
        try: await ws.close()
        except Exception: pass

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=int(os.getenv("PORT", 8000)))
