"""
SF Survival — Main server.
FastAPI + WebSocket bridge to Gemini Live API.
"""
import asyncio
import base64
import json
import logging
import os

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

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/static", StaticFiles(directory="frontend"), name="static")


@app.get("/")
async def root():
    return FileResponse("frontend/index.html")


@app.get("/api/checkpoints")
async def get_checkpoints():
    return CHECKPOINTS


def build_game_tools(game_state: GameState, scene_queue: asyncio.Queue):
    """Build tool declarations and mappings for a game session."""

    advance_scene_decl = types.FunctionDeclaration(
        name="advance_scene",
        description="Advance the game to a new scene. Call when the player makes a choice or the story progresses.",
        parameters=types.Schema(
            type="OBJECT",
            properties={
                "scene_description": types.Schema(type="STRING", description="Short visual description for image generation"),
                "choice_made": types.Schema(type="STRING", description="What choice the player made"),
                "money_delta": types.Schema(type="INTEGER", description="Change in money"),
                "reputation_delta": types.Schema(type="INTEGER", description="Change in reputation"),
                "stress_delta": types.Schema(type="INTEGER", description="Change in stress"),
                "advance_checkpoint": types.Schema(type="BOOLEAN", description="Advance to next checkpoint"),
            },
            required=["scene_description"],
        ),
    )

    async def advance_scene(scene_description: str, choice_made: str = "", money_delta: int = 0,
                            reputation_delta: int = 0, stress_delta: int = 0, advance_checkpoint: bool = False):
        if choice_made:
            game_state.make_choice(choice_made, money_delta, reputation_delta, stress_delta)
        if advance_checkpoint:
            cp = game_state.advance_checkpoint()
            if cp:
                scene_description = cp["description"]

        await scene_queue.put({"scene_description": scene_description, "state": game_state.to_dict()})
        return json.dumps({"status": "ok", "game_state": game_state.to_dict(), "checkpoint": game_state.current_checkpoint()})

    tools = [types.Tool(function_declarations=[advance_scene_decl])]
    tool_mapping = {"advance_scene": advance_scene}
    return tools, tool_mapping


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    await websocket.accept()
    logger.info("WebSocket connection accepted")

    game_state = GameState()
    scene_queue = asyncio.Queue()

    audio_input_queue = asyncio.Queue()
    video_input_queue = asyncio.Queue()
    text_input_queue = asyncio.Queue()

    async def audio_output_callback(data):
        await websocket.send_bytes(data)

    tools, tool_mapping = build_game_tools(game_state, scene_queue)
    gemini_client = GeminiLive(tools=tools, tool_mapping=tool_mapping)

    async def receive_from_client():
        try:
            while True:
                message = await websocket.receive()
                if message.get("bytes"):
                    await audio_input_queue.put(message["bytes"])
                elif message.get("text"):
                    text = message["text"]
                    try:
                        payload = json.loads(text)
                        if isinstance(payload, dict):
                            if payload.get("type") == "image":
                                await video_input_queue.put(base64.b64decode(payload["data"]))
                                continue
                            if payload.get("type") == "choice":
                                await text_input_queue.put(f"Player chose: {payload['choice']}")
                                continue
                    except json.JSONDecodeError:
                        pass
                    await text_input_queue.put(text)
        except WebSocketDisconnect:
            logger.info("WebSocket disconnected")
        except Exception as e:
            logger.error(f"Error receiving: {e}")

    async def process_scenes():
        try:
            while True:
                scene_data = await scene_queue.get()
                try:
                    result = await generate_scene_image(scene_data["scene_description"])
                    await websocket.send_json({
                        "type": "scene_update",
                        "image": result.get("image_base64", ""),
                        "error": result.get("error", ""),
                        "game_state": scene_data["state"],
                    })
                except Exception as e:
                    logger.error(f"Scene generation error: {e}")
        except asyncio.CancelledError:
            pass

    receive_task = asyncio.create_task(receive_from_client())
    scene_task = asyncio.create_task(process_scenes())

    await websocket.send_json({
        "type": "game_init",
        "checkpoint": game_state.current_checkpoint(),
        "game_state": game_state.to_dict(),
    })

    async def run_session():
        async for event in gemini_client.start_session(
            audio_input_queue=audio_input_queue,
            video_input_queue=video_input_queue,
            text_input_queue=text_input_queue,
            audio_output_callback=audio_output_callback,
        ):
            if event:
                await websocket.send_json(event)

    try:
        await run_session()
    except Exception as e:
        logger.error(f"Session error: {e}")
    finally:
        receive_task.cancel()
        scene_task.cancel()
        try:
            await websocket.close()
        except:
            pass


if __name__ == "__main__":
    import uvicorn
    port = int(os.getenv("PORT", 8000))
    uvicorn.run(app, host="0.0.0.0", port=port)
