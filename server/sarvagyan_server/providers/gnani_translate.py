"""Real-time translation via Gnani Vachana Translate API (POST https://api.vachana.ai/api/v1/translate).

Uses the same GNANI_API_KEY (`X-API-Key-ID`) as Prisma STT and Timbre TTS so speech recognition,
translation, and voice synthesis all run natively on Gnani's platform.

Common short greetings hit the offline phrasebook first, recent translations are cached in an
in-memory LRU cache, and any upstream failure falls back to `fallback` (e.g. LLM / MyMemory) so
a live call never loses subtitles when a fallback is configured.
"""

import logging
import time
from collections import OrderedDict

import httpx

from sarvagyan_server.providers import phrasebook
from sarvagyan_server.providers.base import ProviderError, Translator
from sarvagyan_server.providers.mymemory import in_script

log = logging.getLogger("sarvagyan.translate")

CACHE_SIZE = 2048
PAUSE_S = {"quota": 600.0, "auth": 600.0, "rate_limited": 30.0}


def acceptable(source_text: str, answer: str, target: str) -> bool:
    """Reject empty, wrong-script, or implausibly long/short translations."""
    if not answer or not in_script(answer, target.split("-")[0]):
        return False
    s, a = len(source_text), len(answer)
    return a <= 4 * s + 40 and a * 6 + 6 >= s


class GnaniTranslator:
    name = "gnani"

    def __init__(
        self,
        api_key: str,
        url: str = "https://api.vachana.ai/api/v1/translate",
        fallback: Translator | None = None,
        style: str = "spoken",
        client: httpx.AsyncClient | None = None,
        timeout_s: float = 6.0,
    ) -> None:
        self._key = api_key
        self._url = url.rstrip("/")
        self.fallback = fallback
        self._style = style
        self._client = client or httpx.AsyncClient(timeout=timeout_s)
        self._cache: OrderedDict[tuple[str, str, str], str] = OrderedDict()
        self._paused_until = 0.0
        self.last_error: str | None = None

    @property
    def available(self) -> bool:
        return time.monotonic() >= self._paused_until

    async def _gnani(self, text: str, source: str, target: str) -> str:
        """One request to Gnani Translate; raises ProviderError on failure."""
        if not self._key:
            raise ProviderError("gnani-translate", "auth", "GNANI_API_KEY is not set on the server.")
        payload = {
            "text": text,
            "source_language": source,
            "target_language": target,
            "translation_style": self._style,
        }
        try:
            resp = await self._client.post(
                self._url,
                json=payload,
                headers={"X-API-Key-ID": self._key},
            )
        except httpx.TimeoutException:
            raise ProviderError("gnani-translate", "timeout", "Gnani translation timed out.") from None
        except httpx.HTTPError:
            raise ProviderError("gnani-translate", "network", "Could not reach Gnani translation.") from None

        code = resp.status_code
        if code == 401:
            raise ProviderError("gnani-translate", "auth", "Gnani rejected the API key (401). Check GNANI_API_KEY.")
        if code == 402:
            raise ProviderError("gnani-translate", "quota", "Gnani translation quota or credits exhausted.")
        if code == 403:
            raise ProviderError("gnani-translate", "auth", "This Gnani key is not allowed to use translation (403).")
        if code == 429:
            raise ProviderError("gnani-translate", "rate_limited", "Gnani translation rate limit reached (429).")
        if code >= 500:
            raise ProviderError("gnani-translate", "server", f"Gnani translation server error ({code}).")
        if code != 200:
            raise ProviderError("gnani-translate", "bad_request", f"Gnani translation rejected the request ({code}).")

        try:
            body = resp.json()
            translated = ((body.get("data") or {}).get("translated_text") or "").strip()
        except (ValueError, AttributeError, TypeError):
            raise ProviderError("gnani-translate", "server", "Gnani translation returned an invalid response.") from None

        if not acceptable(text, translated, target):
            raise ProviderError("gnani-translate", "bad_request", "Gnani translation returned an unusable result.")
        return translated

    async def _one(self, text: str, source: str, target: str) -> str:
        """Uncached: Gnani Translate first, then fallback if configured. Used by diagnostics."""
        return (await self._translate(text, source, target))[0]

    async def _translate(self, text: str, source: str, target: str) -> tuple[str, bool]:
        """(translation, True when Gnani produced it)."""
        if self.available:
            t0 = time.monotonic()
            try:
                answer = await self._gnani(text, source, target)
                self.last_error = None
                return answer, True
            except ProviderError as exc:
                self.last_error = exc.code
                if exc.code in PAUSE_S:
                    self._paused_until = time.monotonic() + PAUSE_S[exc.code]
                if self.fallback is None:
                    raise
                log.warning(
                    "gnani translation failed: code=%s ms=%d, using fallback",
                    exc.code,
                    int((time.monotonic() - t0) * 1000),
                )
        elif self.fallback is None:
            raise ProviderError("gnani-translate", self.last_error or "rate_limited", "Gnani translation paused.")
        return await self.fallback.translate(text, source, target), False

    async def translate(self, text: str, source: str, target: str) -> str:
        text = text.strip()
        if not text or source.split("-")[0] == target.split("-")[0]:
            return text
        fixed = phrasebook.lookup(text, source, target)
        if fixed is not None:
            return fixed
        key = (text, source, target)
        if key in self._cache:
            self._cache.move_to_end(key)
            return self._cache[key]
        result, from_gnani = await self._translate(text, source, target)
        if from_gnani:
            self._cache[key] = result
            if len(self._cache) > CACHE_SIZE:
                self._cache.popitem(last=False)
        return result

    async def close(self) -> None:
        await self._client.aclose()
        if self.fallback is not None:
            close = getattr(self.fallback, "close", None)
            if close:
                await close()
