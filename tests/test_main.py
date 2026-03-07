"""Tests for FastAPI endpoints."""
import asyncio
from unittest.mock import patch, AsyncMock
import pytest
from httpx import AsyncClient, ASGITransport
from main import app


class TestHTTPEndpoints:
    async def test_root_serves_html(self):
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            resp = await client.get("/")
            assert resp.status_code == 200
            assert "text/html" in resp.headers.get("content-type", "")

    async def test_checkpoints_returns_four(self):
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            resp = await client.get("/api/checkpoints")
            assert resp.status_code == 200
            data = resp.json()
            assert len(data) == 4
            assert data[0]["name"] == "arrival"


class TestWebSocket:
    def test_ws_connects_and_sends_game_init(self):
        from starlette.testclient import TestClient

        async def fake_start_session(*args, **kwargs):
            # Yield nothing — just keep the session alive briefly
            await asyncio.sleep(0.5)
            return
            yield  # make it an async generator

        with patch("main.GeminiLive") as MockGemini:
            instance = MockGemini.return_value
            instance.start_session = fake_start_session

            client = TestClient(app)
            with client.websocket_connect("/ws") as ws:
                data = ws.receive_json()
                assert data["type"] == "game_init"
                assert data["game_state"]["money"] == 500
                assert data["game_state"]["alive"] is True
                assert data["checkpoint"]["name"] == "arrival"
