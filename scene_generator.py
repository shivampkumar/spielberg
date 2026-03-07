"""
Scene image generation via NanoBanana API.
"""
import os
import httpx
import logging

logger = logging.getLogger(__name__)

NANOBANANA_API_URL = "https://api.nanobananaapi.ai/v1/generate"


async def generate_scene_image(prompt: str, style_prefix: str = "pixel art, 2D game style, vibrant colors, ") -> dict:
    api_key = os.getenv("NANOBANANA_API_KEY")
    if not api_key:
        logger.warning("NANOBANANA_API_KEY not set")
        return {"error": "No API key", "prompt": prompt}

    full_prompt = f"{style_prefix}{prompt}"
    try:
        async with httpx.AsyncClient(timeout=30) as client:
            resp = await client.post(
                NANOBANANA_API_URL,
                headers={"Authorization": f"Bearer {api_key}"},
                json={"prompt": full_prompt, "model": "nano-banana-2", "size": "1024x1024"},
            )
            resp.raise_for_status()
            data = resp.json()
            image_data = data.get("image") or data.get("data", [{}])[0].get("b64_json", "")
            return {"image_base64": image_data, "prompt": full_prompt}
    except Exception as e:
        logger.error(f"NanoBanana failed: {e}")
        return {"error": str(e), "prompt": full_prompt}
