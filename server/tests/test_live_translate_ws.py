"""Tests for /v1/translate/ws solo live translation (used by the browser extension)."""

import json

import pytest
from starlette.websockets import WebSocketDisconnect


def _drain_until(ws, stop_pred):
    events = []
    audio_bytes = 0
    for _ in range(30):
        msg = ws.receive()
        if msg["type"] == "websocket.close":
            break
        if msg.get("bytes") is not None:
            audio_bytes += len(msg["bytes"])
            continue
        if msg.get("text"):
            ev = json.loads(msg["text"])
            events.append(ev)
            if stop_pred(ev):
                break
    return events, audio_bytes


def test_solo_translate_requires_auth(env) -> None:
    with pytest.raises(WebSocketDisconnect) as exc:
        with env.client.websocket_connect("/v1/translate/ws", subprotocols=["sarvagyan.v1", "auth.bad.token"]) as ws:
            ws.receive_text()
    assert exc.value.code == 4401


def test_solo_translate_streams_subtitles_and_tts(env) -> None:
    token, _ = env.guest("Meet Listener")
    with env.client.websocket_connect("/v1/translate/ws", subprotocols=["sarvagyan.v1", f"auth.{token}"]) as ws:
        assert ws.accepted_subprotocol == "sarvagyan.v1"
        ws.send_text(json.dumps({
            "type": "hello",
            "source_language": "en-IN",
            "target_language": "ta-IN",
            "translate_audio": True,
        }))
        joined = json.loads(ws.receive_text())
        assert joined["type"] == "joined"
        assert joined["target_language"] == "ta-IN"

        # Wait for STT pipeline ready
        events, _ = _drain_until(ws, lambda e: e.get("type") == "pipeline" and e.get("stt") == "ready")
        assert events[-1]["stt"] == "ready"

        # Feed simulated remote audio frame
        ws.send_bytes(b"SAY:en-IN:Hello everyone")
        utt_events, audio_bytes = _drain_until(
            ws, lambda e: e.get("type") == "utterance" and e.get("stage") == "done"
        )
        translated = next(e for e in utt_events if e.get("type") == "utterance" and e.get("stage") == "translated")
        assert translated["original"] == "Hello everyone"
        assert translated["source_lang"] == "en-IN"
        assert translated["target_lang"] == "ta-IN"
        assert translated["translation"] == "[ta-IN] Hello everyone"
        assert any(e.get("type") == "tts_start" for e in utt_events)
        assert any(e.get("type") == "tts_end" for e in utt_events)
        assert audio_bytes > 0
        ws.send_text(json.dumps({"type": "leave"}))


def test_solo_translate_auto_detect_and_mid_session_settings(env) -> None:
    token, _ = env.guest("Zoom User")
    with env.client.websocket_connect("/v1/translate/ws", subprotocols=["sarvagyan.v1", f"auth.{token}"]) as ws:
        ws.send_text(json.dumps({
            "type": "hello",
            "source_language": "auto",
            "target_language": "ta-IN",
            "translate_audio": False,
        }))
        joined = json.loads(ws.receive_text())
        assert joined["you"]["auto_detect"] is True
        _drain_until(ws, lambda e: e.get("type") == "pipeline" and e.get("stt") == "ready")

        ws.send_bytes(b"SAY:hi-IN:Namaste dosto")
        events, audio_bytes = _drain_until(ws, lambda e: e.get("type") == "utterance" and e.get("stage") == "done")
        translated = next(e for e in events if e.get("type") == "utterance" and e.get("stage") == "translated")
        assert translated["source_lang"] == "hi-IN"
        assert translated["translation"] == "[ta-IN] Namaste dosto"
        assert audio_bytes == 0  # translate_audio was False

        # Switch target language mid-session to Hindi (now same language -> skips translation & TTS)
        ws.send_text(json.dumps({"type": "settings", "target_language": "hi-IN", "translate_audio": True}))
        cfg = json.loads(ws.receive_text())
        assert cfg["type"] == "participant"
        assert cfg["target_language"] == "hi-IN"

        ws.send_bytes(b"SAY:hi-IN:Sab theek hai")
        events2, audio2 = _drain_until(ws, lambda e: e.get("type") == "utterance" and e.get("stage") == "done")
        tr2 = next(e for e in events2 if e.get("type") == "utterance" and e.get("stage") == "translated")
        assert tr2["translation"] == "Sab theek hai"
        assert audio2 == 0
        ws.send_text(json.dumps({"type": "leave"}))
