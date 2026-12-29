"""Pluggable TTS provider abstraction (Edge TTS, OpenAI TTS, local Piper).

OpenSpec Phase 2 (Issue #25):
- Declares explicit `audio_format` ("mp3" | "wav") on every provider.
- Fixes PiperTTSProvider to emit valid RIFF WAV (`--output_file <tmp.wav>`) with strict
  `.onnx` path validation against directory traversal.
- Supports live runtime overrides (no stale startup-only binding) and optional fallback
  degradation (`TTS_FALLBACK_PROVIDER=edge|none`) with Prometheus metrics.
"""

from __future__ import annotations

import asyncio
import io
import logging
import os
import tempfile
from pathlib import Path
from typing import Literal, Protocol

import edge_tts

import bot.http_client
from bot.config import (
    PIPER_BIN,
    PIPER_MODEL_PATH,
    TMP_DIR,
    TTS_API_BASE,
    TTS_API_KEY,
    TTS_FALLBACK_PROVIDER,
    TTS_MODEL,
    TTS_PROVIDER,
    TTS_VOICE,
)
from bot.observability import metrics
from bot.retry import request_with_retry

logger = logging.getLogger(__name__)

AudioFormat = Literal["mp3", "wav"]


class TTSProvider(Protocol):
    """Common interface for speech synthesis backends."""

    audio_format: AudioFormat

    async def synthesize(self, text: str) -> bytes: ...


def validate_piper_model_path(model_path: str) -> Path:
    """Validate local Piper .onnx model path against traversal and missing files."""
    raw = (model_path or "").strip()
    if not raw:
        raise RuntimeError("PIPER_MODEL_PATH is required when TTS_PROVIDER=piper")
    candidate = Path(raw)
    if ".." in candidate.parts:
        raise ValueError(
            "PIPER_MODEL_PATH must not contain '..' path traversal segments"
        )
    if candidate.suffix.lower() != ".onnx":
        raise ValueError("PIPER_MODEL_PATH must point to a .onnx voice model file")
    resolved = candidate.resolve()
    if not resolved.exists() or not resolved.is_file():
        raise FileNotFoundError(f"Piper model file not found: {candidate.name}")
    return resolved


class EdgeTTSProvider:
    audio_format: AudioFormat = "mp3"

    def __init__(self, voice: str) -> None:
        self.voice = voice

    async def synthesize(self, text: str) -> bytes:
        communicate = edge_tts.Communicate(text, self.voice)
        audio_bytes = io.BytesIO()
        async for chunk in communicate.stream():
            if chunk["type"] == "audio":
                audio_bytes.write(chunk["data"])
        return audio_bytes.getvalue()


class OpenAITTSProvider:
    """OpenAI-compatible /audio/speech TTS backend."""

    audio_format: AudioFormat = "mp3"

    def __init__(
        self,
        *,
        api_base: str,
        api_key: str,
        model: str,
        voice: str,
    ) -> None:
        self.api_base = api_base.rstrip("/")
        self.api_key = api_key
        self.model = model
        self.voice = voice

    async def synthesize(self, text: str) -> bytes:
        if not self.api_key:
            raise RuntimeError("TTS_API_KEY is required when TTS_PROVIDER=openai")
        url = f"{self.api_base}/audio/speech"
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        payload = {
            "model": self.model,
            "voice": self.voice,
            "input": text,
            "response_format": "mp3",
        }

        async def _send():
            return await bot.http_client.get_client().post(
                url, json=payload, headers=headers
            )

        resp = await request_with_retry(_send, label="OpenAI TTS")
        resp.raise_for_status()
        return resp.content


class PiperTTSProvider:
    """Local offline Piper CLI TTS backend emitting standard RIFF WAV audio."""

    audio_format: AudioFormat = "wav"

    def __init__(self, *, binary: str, model_path: str) -> None:
        self.binary = binary
        self.model_path = model_path

    async def synthesize(self, text: str) -> bytes:
        validated_model = validate_piper_model_path(self.model_path)
        await asyncio.to_thread(TMP_DIR.mkdir, parents=True, exist_ok=True)
        fd, out_wav = tempfile.mkstemp(prefix="piper_", suffix=".wav", dir=TMP_DIR)
        os.close(fd)
        try:
            proc = await asyncio.create_subprocess_exec(
                self.binary,
                "--model",
                str(validated_model),
                "--output_file",
                out_wav,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.DEVNULL,
            )
            try:
                await proc.communicate(text.encode("utf-8"))
            except asyncio.CancelledError:
                if proc.returncode is None:
                    proc.kill()
                    await proc.wait()
                raise
            if proc.returncode != 0:
                raise RuntimeError(f"Piper exited with status {proc.returncode}")
            data = await asyncio.to_thread(Path(out_wav).read_bytes)
            if not data:
                raise RuntimeError("Piper produced empty audio output")
            return data
        finally:
            try:
                os.unlink(out_wav)
            except OSError:
                pass


def get_tts_provider(
    provider_name: str | None = None,
    voice: str | None = None,
    *,
    api_base: str | None = None,
    api_key: str | None = None,
    model: str | None = None,
    piper_bin: str | None = None,
    piper_model_path: str | None = None,
) -> TTSProvider:
    """Resolve the active TTSProvider implementation from runtime or startup configuration."""
    name = (provider_name or TTS_PROVIDER or "edge").strip().lower()
    active_voice = voice or TTS_VOICE
    if name == "edge":
        return EdgeTTSProvider(voice=active_voice)
    if name == "openai":
        return OpenAITTSProvider(
            api_base=api_base if api_base is not None else TTS_API_BASE,
            api_key=api_key if api_key is not None else TTS_API_KEY,
            model=model if model is not None else TTS_MODEL,
            voice=active_voice,
        )
    if name == "piper":
        return PiperTTSProvider(
            binary=piper_bin if piper_bin is not None else PIPER_BIN,
            model_path=(
                piper_model_path if piper_model_path is not None else PIPER_MODEL_PATH
            ),
        )
    raise ValueError(
        f"Unsupported TTS_PROVIDER: {name!r} (expected edge, openai, piper)"
    )


async def synthesize_with_fallback(
    text: str,
    *,
    provider_name: str | None = None,
    voice: str | None = None,
    fallback_provider: str | None = None,
    api_base: str | None = None,
    api_key: str | None = None,
    model: str | None = None,
    piper_bin: str | None = None,
    piper_model_path: str | None = None,
) -> bytes:
    """Synthesize speech via primary provider, optionally falling back to Edge-TTS."""
    primary_name = (provider_name or TTS_PROVIDER or "edge").strip().lower()
    active_voice = voice or TTS_VOICE
    fallback = (
        (fallback_provider if fallback_provider is not None else TTS_FALLBACK_PROVIDER)
        .strip()
        .lower()
    )

    provider = get_tts_provider(
        primary_name,
        active_voice,
        api_base=api_base,
        api_key=api_key,
        model=model,
        piper_bin=piper_bin,
        piper_model_path=piper_model_path,
    )
    try:
        return await provider.synthesize(text)
    except Exception as exc:
        if primary_name != "edge" and fallback == "edge":
            metrics.tts_fallback_total.inc()
            logger.warning(
                "Primary TTS provider '%s' failed (%s); falling back to 'edge'",
                primary_name,
                type(exc).__name__,
            )
            return await EdgeTTSProvider(voice=active_voice).synthesize(text)
        raise
