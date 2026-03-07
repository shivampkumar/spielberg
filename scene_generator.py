"""Scene image generation via Gemini API."""
import base64, logging
from google.genai import types

logger = logging.getLogger(__name__)


async def generate_scene_image(prompt, client, style_prefix="pixel art, 2D game style, vibrant colors, ", reference_image_path=None):
    full_prompt = f"{style_prefix}{prompt}"
    if reference_image_path:
        try:
            with open(reference_image_path, "rb") as f:
                image_bytes = f.read()
            contents = [
                types.Part.from_bytes(data=image_bytes, mime_type="image/jpeg"),
                types.Part(text=f"Using the reference image as a visual style guide, generate a new scene: {full_prompt}"),
            ]
            logger.info(f"Using reference image: {reference_image_path}")
        except Exception as e:
            logger.warning(f"Failed to read reference image: {e}")
            contents = full_prompt
    else:
        contents = full_prompt
    try:
        response = await client.aio.models.generate_content(
            model="gemini-2.5-flash-image",
            contents=contents,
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
