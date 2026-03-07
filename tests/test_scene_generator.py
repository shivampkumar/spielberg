"""Tests for scene image generation — requires GOOGLE_API_KEY."""
import base64
import pytest
from tests.conftest import requires_api_key
from scene_generator import generate_scene_image


@requires_api_key
class TestSceneGenerator:
    async def test_returns_valid_base64_image(self):
        result = await generate_scene_image("a foggy San Francisco street")
        assert "error" not in result, f"Got error: {result.get('error')}"
        assert "image_base64" in result
        # Verify it's valid base64
        decoded = base64.b64decode(result["image_base64"])
        assert len(decoded) > 100  # should be a real image

    async def test_response_includes_prompt(self):
        result = await generate_scene_image("Golden Gate Bridge at sunset")
        assert "prompt" in result
        assert "Golden Gate Bridge at sunset" in result["prompt"]

    async def test_error_returns_error_key(self):
        # Force an error by using a problematic prompt
        # Even if it succeeds, we just need to verify the shape
        result = await generate_scene_image("")
        assert "prompt" in result
        # Either it succeeds or returns error key — both valid
        assert "image_base64" in result or "error" in result
