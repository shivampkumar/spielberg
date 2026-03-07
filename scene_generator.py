"""Scene image generation via Gemini API."""
import base64, os, logging
from google import genai
from google.genai import types

logger = logging.getLogger(__name__)

_client = None
def _get_client():
    global _client
    if _client is None:
        _client = genai.Client(api_key=os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY"))
    return _client

async def generate_scene_image(prompt, style_prefix="pixel art, 2D game style, vibrant colors, "):
    full_prompt = f"{style_prefix}{prompt}"
    try:
        client = _get_client()
        response = await client.aio.models.generate_content(
            model="gemini-2.5-flash-image",
            contents=full_prompt,
            config=types.GenerateContentConfig(
                response_modalities=["IMAGE"],
                image_config=types.ImageConfig(aspect_ratio="16:9"),
            ),
        )
        for part in response.parts:
            if part.inline_data:
                image_b64 = base64.b64encode(part.inline_data.data).decode("utf-8")
                return {"image_base64": image_b64, "prompt": full_prompt}
        return {"error": "No image in response", "prompt": full_prompt}
    except Exception as e:
        logger.error(f"Gemini image generation failed: {e}")
        return {"error": str(e), "prompt": full_prompt}
