"""Tests for pluggable TTSProvider implementations (OpenSpec Phase 2 / Issue #25)."""

from __future__ import annotations

import io
import wave
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

import bot.tts_provider as tp
from bot.observability import metrics
from bot.worker import _concat_mp3


def _make_valid_wav_bytes(duration_frames: int = 800) -> bytes:
    """Create a tiny valid 16kHz mono RIFF WAV buffer in memory."""
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"\x00\x00" * duration_frames)
    return buf.getvalue()


def test_factory_selects_providers_and_audio_formats():
    with (
        patch.object(tp, "TTS_API_KEY", "k"),
        patch.object(tp, "PIPER_MODEL_PATH", "/models/zh.onnx"),
    ):
        edge = tp.get_tts_provider("edge")
        openai = tp.get_tts_provider("openai")
        piper = tp.get_tts_provider("piper")
        assert isinstance(edge, tp.EdgeTTSProvider) and edge.audio_format == "mp3"
        assert isinstance(openai, tp.OpenAITTSProvider) and openai.audio_format == "mp3"
        assert isinstance(piper, tp.PiperTTSProvider) and piper.audio_format == "wav"


def test_factory_accepts_runtime_overrides():
    provider = tp.get_tts_provider(
        "openai",
        "nova",
        api_base="https://custom.tts.example/v1",
        api_key="runtime-key",
        model="tts-1-hd",
    )
    assert isinstance(provider, tp.OpenAITTSProvider)
    assert provider.api_base == "https://custom.tts.example/v1"
    assert provider.model == "tts-1-hd"
    assert provider.voice == "nova"


def test_factory_rejects_unknown_provider():
    with pytest.raises(ValueError, match="Unsupported TTS_PROVIDER"):
        tp.get_tts_provider("unknown")


@pytest.mark.asyncio()
async def test_openai_tts_provider_posts_speech_request():
    resp = MagicMock()
    resp.status_code = 200
    resp.content = b"mp3-bytes"
    resp.headers = {}
    client = MagicMock()
    client.is_closed = False
    client.post = AsyncMock(return_value=resp)

    provider = tp.OpenAITTSProvider(
        api_base="https://api.openai.com/v1/",
        api_key="test-key",
        model="tts-1",
        voice="alloy",
    )
    with patch("bot.http_client.get_client", return_value=client):
        data = await provider.synthesize("hello")

    assert data == b"mp3-bytes"
    client.post.assert_awaited_once()
    url = client.post.await_args.args[0]
    assert url == "https://api.openai.com/v1/audio/speech"


@pytest.mark.asyncio()
async def test_piper_tts_provider_validates_path_and_rejects_traversal(tmp_path):
    provider_empty = tp.PiperTTSProvider(binary="piper", model_path="")
    with pytest.raises(RuntimeError, match="PIPER_MODEL_PATH"):
        await provider_empty.synthesize("hello")

    provider_traversal = tp.PiperTTSProvider(
        binary="piper", model_path=str(tmp_path / ".." / "evil.onnx")
    )
    with pytest.raises(ValueError, match="path traversal"):
        await provider_traversal.synthesize("hello")

    provider_bad_ext = tp.PiperTTSProvider(
        binary="piper", model_path=str(tmp_path / "voice.bin")
    )
    with pytest.raises(ValueError, match=r"\.onnx"):
        await provider_bad_ext.synthesize("hello")

    provider_missing = tp.PiperTTSProvider(
        binary="piper", model_path=str(tmp_path / "missing.onnx")
    )
    with pytest.raises(FileNotFoundError):
        await provider_missing.synthesize("hello")


@pytest.mark.asyncio()
async def test_piper_tts_provider_emits_valid_riff_wav_via_output_file(tmp_path):
    model = tmp_path / "zh_CN.onnx"
    model.write_bytes(b"fake-onnx")
    expected_wav = _make_valid_wav_bytes()

    async def fake_exec(*args, **_kwargs):
        # Verify Piper is invoked with --output_file (not --output-raw)
        assert "--output_file" in args
        assert "--output-raw" not in args
        out_idx = args.index("--output_file") + 1
        Path(args[out_idx]).write_bytes(expected_wav)
        proc = MagicMock()
        proc.returncode = 0
        proc.communicate = AsyncMock(return_value=(b"", b""))
        return proc

    provider = tp.PiperTTSProvider(binary="piper", model_path=str(model))
    with patch("asyncio.create_subprocess_exec", side_effect=fake_exec):
        wav_data = await provider.synthesize("你好測試")

    assert wav_data.startswith(b"RIFF")
    assert wav_data == expected_wav


@pytest.mark.asyncio()
async def test_concat_mp3_transcodes_single_piper_wav_to_mp3():
    wav_bytes = _make_valid_wav_bytes()
    captured_args: list[str] = []

    async def fake_ffmpeg(*args, **_kwargs):
        captured_args.extend(str(a) for a in args)
        out_path = Path(args[-1])
        out_path.write_bytes(b"\xff\xfb\x90\x00" + b"\x00" * 128)
        proc = MagicMock()
        proc.returncode = 0
        proc.wait = AsyncMock(return_value=0)
        proc.communicate = AsyncMock(return_value=(b"", b""))
        return proc

    with patch("asyncio.create_subprocess_exec", side_effect=fake_ffmpeg):
        out = await _concat_mp3([wav_bytes], timeout=10.0)

    assert captured_args[0] == "ffmpeg"
    assert "-threads" in captured_args
    assert "1" in captured_args
    assert "libmp3lame" in captured_args
    assert len(out) > 100
    assert not out.startswith(b"RIFF")


@pytest.mark.asyncio()
async def test_synthesize_with_fallback_falls_back_to_edge_and_increments_metric():
    metrics.reset()
    with (
        patch.object(
            tp.OpenAITTSProvider,
            "synthesize",
            AsyncMock(side_effect=TimeoutError("openai timeout")),
        ),
        patch.object(
            tp.EdgeTTSProvider,
            "synthesize",
            AsyncMock(return_value=b"edge-fallback-mp3"),
        ) as mock_edge,
    ):
        audio = await tp.synthesize_with_fallback(
            "測試備援",
            provider_name="openai",
            voice="zh-TW-HsiaoChenNeural",
            fallback_provider="edge",
            api_key="sk-test",
        )
    assert audio == b"edge-fallback-mp3"
    mock_edge.assert_awaited_once()
    assert metrics.tts_fallback_total.get() == 1


@pytest.mark.asyncio()
async def test_synthesize_with_fallback_none_raises_without_calling_edge():
    metrics.reset()
    with (
        patch.object(
            tp.OpenAITTSProvider,
            "synthesize",
            AsyncMock(side_effect=RuntimeError("provider down")),
        ),
        patch.object(
            tp.EdgeTTSProvider,
            "synthesize",
            AsyncMock(return_value=b"should-not-run"),
        ) as mock_edge,
        pytest.raises(RuntimeError, match="provider down"),
    ):
        await tp.synthesize_with_fallback(
            "測試關閉備援",
            provider_name="openai",
            fallback_provider="none",
            api_key="sk-test",
        )
    mock_edge.assert_not_awaited()
    assert metrics.tts_fallback_total.get() == 0
