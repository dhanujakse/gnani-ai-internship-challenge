"""Gnani Translate API translator (providers/gnani_translate.py)."""

import asyncio
import json

import httpx
import pytest

from sarvagyan_server.config import Settings
from sarvagyan_server.main import make_translator
from sarvagyan_server.providers.base import ProviderError
from sarvagyan_server.providers.gnani_translate import GnaniTranslator
from sarvagyan_server.providers.llm_translate import LlmTranslator
from sarvagyan_server.providers.mymemory import MyMemoryTranslator


class Fallback:
    name = "fallback"

    def __init__(self) -> None:
        self.calls = 0

    async def translate(self, text: str, source: str, target: str) -> str:
        self.calls += 1
        return "FALLBACK"


def make(responses: list, fallback=None) -> tuple[GnaniTranslator, list[dict], Fallback]:
    """responses: (status, translated_text) per request, the last one repeats."""
    seen: list[dict] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append({"key": req.headers.get("x-api-key-id"), "body": json.loads(req.content), "url": str(req.url)})
        status, translated = responses[min(len(seen), len(responses)) - 1]
        if status != 200:
            return httpx.Response(status, json={"detail": {"message": "error"}})
        return httpx.Response(
            200,
            json={
                "success": True,
                "message": "Translation successful",
                "data": {"text": seen[-1]["body"]["text"], "translated_text": translated, "translation_style": "spoken"},
            },
        )

    fb = fallback or Fallback()
    tr = GnaniTranslator(
        "gnani-k-123",
        "https://api.vachana.ai/api/v1/translate",
        fallback=fb,
        client=httpx.AsyncClient(transport=httpx.MockTransport(handler)),
    )
    return tr, seen, fb


def run(coro):
    return asyncio.run(coro)


def test_gnani_translate_sends_key_style_and_languages() -> None:
    tr, seen, fb = make([(200, "இப்போ நீங்க எங்க இருக்கீங்க?")])
    out = run(tr.translate("Where are you right now?", "en-IN", "ta-IN"))
    assert out == "இப்போ நீங்க எங்க இருக்கீங்க?" and fb.calls == 0
    assert seen[0]["key"] == "gnani-k-123"
    assert seen[0]["body"] == {
        "text": "Where are you right now?",
        "source_language": "en-IN",
        "target_language": "ta-IN",
        "translation_style": "spoken",
    }


def test_gnani_translate_caches_results() -> None:
    tr, seen, _ = make([(200, "நான் வீட்டுக்கு போறேன்")])
    for _ in range(3):
        run(tr.translate("I am going home now", "en-IN", "ta-IN"))
    assert len(seen) == 1


@pytest.mark.parametrize(("status", "err_code"), [(401, "auth"), (402, "quota"), (403, "auth"), (429, "rate_limited")])
def test_gnani_auth_quota_and_rate_limit_pause_and_fall_back(status: int, err_code: str) -> None:
    tr, seen, fb = make([(status, "")])
    assert run(tr.translate("Where are you right now?", "en-IN", "ta-IN")) == "FALLBACK"
    assert tr.last_error == err_code and not tr.available
    assert run(tr.translate("Call me back later please", "en-IN", "ta-IN")) == "FALLBACK"
    assert len(seen) == 1 and fb.calls == 2


def test_gnani_server_error_falls_back_without_pausing() -> None:
    tr, _, _ = make([(503, ""), (200, "I am at home")])
    assert run(tr.translate("நான் வீட்டில் இருக்கேன்", "ta-IN", "en-IN")) == "FALLBACK"
    assert tr.available
    assert run(tr.translate("நான் வீட்டில் இருக்கேன்", "ta-IN", "en-IN")) == "I am at home"


def test_gnani_wrong_script_answer_is_rejected() -> None:
    tr, _, _ = make([(200, "Where are you?")])
    assert run(tr.translate("Where are you?", "en-IN", "ta-IN")) == "FALLBACK"
    assert tr.last_error == "bad_request"


def test_gnani_raises_when_no_fallback_configured() -> None:
    def boom(req: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=req)

    tr = GnaniTranslator(
        "gnani-k-123",
        fallback=None,
        client=httpx.AsyncClient(transport=httpx.MockTransport(boom)),
    )
    with pytest.raises(ProviderError) as exc:
        run(tr.translate("Where are you right now?", "en-IN", "ta-IN"))
    assert exc.value.code == "timeout"


def test_same_language_and_phrasebook_skip_gnani_api() -> None:
    tr, seen, _ = make([(200, "x")])
    assert run(tr.translate("hello there", "en-IN", "en-US")) == "hello there"
    assert run(tr.translate("hello", "en-IN", "ta-IN")) == "ஹலோ"
    assert seen == []


def test_make_translator_prefers_gnani_when_key_set() -> None:
    tr = make_translator(Settings(_env_file=None, gnani_api_key="gnani-real-key"))
    assert isinstance(tr, GnaniTranslator)
    assert isinstance(tr.fallback, MyMemoryTranslator)

    tr_with_llm = make_translator(Settings(_env_file=None, gnani_api_key="gnani-real-key", HF_TOKEN="hf_x"))
    assert isinstance(tr_with_llm, GnaniTranslator)
    assert isinstance(tr_with_llm.fallback, LlmTranslator)
    assert isinstance(tr_with_llm.fallback.fallback, MyMemoryTranslator)
