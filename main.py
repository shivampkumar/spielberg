"""SF Survival — Main server."""
import asyncio, base64, json, logging, os
from dotenv import load_dotenv
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from google.genai import types
from gemini_live import GeminiLive
from game_state import GameState, CHECKPOINTS
from scene_generator import generate_scene_image

load_dotenv()
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = FastAPI(title="SF Survival")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_credentials=True, allow_methods=["*"], allow_headers=["*"])
app.mount("/static", StaticFiles(directory="frontend"), name="static")

@app.get("/")
async def root():
    return FileResponse("frontend/index.html")

@app.get("/api/checkpoints")
async def get_checkpoints():
    return CHECKPOINTS

def build_game_tools(game_state, scene_queue):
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
        }, required=["scene_description"]),
    )
    async def advance_scene(scene_description, choice_made="", money_delta=0, reputation_delta=0, stress_delta=0, advance_checkpoint=False, npc_name="", npc_greeting=""):
        if choice_made:
            game_state.make_choice(choice_made, money_delta, reputation_delta, stress_delta)
        if advance_checkpoint:
            cp = game_state.advance_checkpoint()
            if cp: scene_description = cp["description"]
        await scene_queue.put({"scene_description": scene_description, "state": game_state.to_dict()})
        return json.dumps({"status": "ok", "game_state": game_state.to_dict(), "checkpoint": game_state.current_checkpoint()})

    return [types.Tool(function_declarations=[decl])], {"advance_scene": advance_scene}

@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws.accept()
    game_state = GameState()
    scene_queue = asyncio.Queue()
    audio_q, video_q, text_q = asyncio.Queue(), asyncio.Queue(), asyncio.Queue()

    async def audio_out(data): await ws.send_bytes(data)
    tools, tool_map = build_game_tools(game_state, scene_queue)
    gemini = GeminiLive(tools=tools, tool_mapping=tool_map)

    async def recv():
        try:
            while True:
                msg = await ws.receive()
                if msg.get("bytes"): await audio_q.put(msg["bytes"])
                elif msg.get("text"):
                    t = msg["text"]
                    try:
                        p = json.loads(t)
                        if isinstance(p, dict):
                            if p.get("type")=="image": await video_q.put(base64.b64decode(p["data"])); continue
                            if p.get("type")=="choice": await text_q.put(f"Player chose: {p['choice']}"); continue
                    except json.JSONDecodeError: pass
                    await text_q.put(t)
        except (WebSocketDisconnect, Exception): pass

    async def scenes():
        try:
            while True:
                sd = await scene_queue.get()
                try:
                    r = await generate_scene_image(sd["scene_description"])
                    await ws.send_json({"type":"scene_update","image":r.get("image_base64",""),"error":r.get("error",""),"game_state":sd["state"]})
                except Exception as e: logger.error(f"Scene err: {e}")
        except asyncio.CancelledError: pass

    recv_task = asyncio.create_task(recv())
    scene_task = asyncio.create_task(scenes())
    await ws.send_json({"type":"game_init","checkpoint":game_state.current_checkpoint(),"game_state":game_state.to_dict()})

    try:
        async for event in gemini.start_session(audio_q, video_q, text_q, audio_out):
            if event: await ws.send_json(event)
    except Exception as e: logger.error(f"Session error: {e}")
    finally:
        recv_task.cancel(); scene_task.cancel()
        try: await ws.close()
        except: pass

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=int(os.getenv("PORT", 8000)))
