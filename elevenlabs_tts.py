"""ElevenLabs TTS module with per-character voice routing."""

import asyncio
import json
import logging
import os

import httpx

logger = logging.getLogger(__name__)

ELEVENLABS_BASE_URL = "https://api.elevenlabs.io"
DEFAULT_VOICE_ID = "pNInz6obpgDQGcFmaJgB"

_voice_map: dict[str, str] = {}


def load_voice_map(path: str = "data/world-bible.json") -> None:
    """Read world-bible JSON and build a lookup from character id/name to voice ID."""
    global _voice_map
    try:
        with open(path, "r") as f:
            data = json.load(f)
        _voice_map = {}
        for char in data.get("characters", []):
            voice_id = char.get("elevenLabsVoiceId")
            if not voice_id:
                continue
            if char.get("id"):
                _voice_map[char["id"].lower()] = voice_id
            if char.get("name"):
                _voice_map[char["name"].lower()] = voice_id
        logger.info("Loaded voice map with %d entries: %s", len(_voice_map), list(_voice_map.keys()))
    except Exception:
        logger.exception("Failed to load voice map from %s", path)


def get_voice_id(npc_name: str) -> str:
    """Look up ElevenLabs voice ID by character name or id, with fallback."""
    if not _voice_map:
        load_voice_map()
    return _voice_map.get(npc_name.lower(), DEFAULT_VOICE_ID)


async def stream_speech(
    text: str,
    voice_id: str | None = None,
    chunk_callback=None,
) -> None:
    """Stream TTS audio from ElevenLabs, calling chunk_callback with each PCM chunk."""
    voice_id = voice_id or DEFAULT_VOICE_ID
    api_key = os.getenv("ELEVENLABS_API_KEY")
    if not api_key:
        logger.error("ELEVENLABS_API_KEY not set")
        return

    url = f"{ELEVENLABS_BASE_URL}/v1/text-to-speech/{voice_id}/stream"
    params = {
        "output_format": "pcm_24000",
        "optimize_streaming_latency": "2",
    }
    payload = {
        "text": text,
        "model_id": "eleven_v3",
        "voice_settings": {
            "stability": 0.5,
            "similarity_boost": 0.75,
            "style": 0.3,
        },
    }
    headers = {
        "xi-api-key": api_key,
        "Content-Type": "application/json",
    }

    try:
        async with httpx.AsyncClient() as client:
            async with client.stream("POST", url, json=payload, params=params, headers=headers, timeout=30.0) as resp:
                if resp.status_code != 200:
                    body = await resp.aread()
                    logger.error("ElevenLabs stream error %d: %s", resp.status_code, body[:500])
                    return
                async for chunk in resp.aiter_bytes(chunk_size=4096):
                    if chunk_callback is not None:
                        await chunk_callback(chunk)
    except Exception:
        logger.exception("ElevenLabs streaming TTS failed")


async def synthesize_speech(text: str, voice_id: str | None = None) -> bytes | None:
    """Non-streaming TTS. Returns full PCM bytes. Retries on 429."""
    voice_id = voice_id or DEFAULT_VOICE_ID
    api_key = os.getenv("ELEVENLABS_API_KEY")
    if not api_key:
        logger.error("ELEVENLABS_API_KEY not set")
        return None

    url = f"{ELEVENLABS_BASE_URL}/v1/text-to-speech/{voice_id}/stream"
    params = {
        "output_format": "pcm_24000",
        "optimize_streaming_latency": "2",
    }
    payload = {
        "text": text,
        "model_id": "eleven_v3",
        "voice_settings": {
            "stability": 0.5,
            "similarity_boost": 0.75,
            "style": 0.3,
        },
    }
    headers = {
        "xi-api-key": api_key,
        "Content-Type": "application/json",
    }

    max_retries = 2
    for attempt in range(max_retries + 1):
        try:
            async with httpx.AsyncClient() as client:
                resp = await client.post(url, json=payload, params=params, headers=headers, timeout=30.0)
                if resp.status_code == 200:
                    return resp.content
                if resp.status_code == 429 and attempt < max_retries:
                    wait = 2 ** attempt
                    logger.warning("ElevenLabs 429 rate limited, retrying in %ds (attempt %d/%d)", wait, attempt + 1, max_retries)
                    await asyncio.sleep(wait)
                    continue
                logger.error("ElevenLabs synthesize error %d: %s", resp.status_code, resp.text[:500])
                return None
        except Exception:
            logger.exception("ElevenLabs synthesize_speech failed (attempt %d)", attempt + 1)
            if attempt < max_retries:
                await asyncio.sleep(2 ** attempt)
                continue
            return None

    return None
