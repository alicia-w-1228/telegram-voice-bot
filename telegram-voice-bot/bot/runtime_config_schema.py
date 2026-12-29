"""Schema and Fail-Closed validation helpers for RuntimeConfigManager (Issue #22)."""

from __future__ import annotations

import ipaddress
import re
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

from bot import config as bot_config

FORBIDDEN_SECRET_KEYS: frozenset[str] = frozenset(
    {
        "telegram_bot_token",
        "telegrambottoken",
        "gemini_api_key",
        "geminiapikey",
        "zen_api_key",
        "zenapikey",
        "whisper_api_key",
        "whisperapikey",
        "tts_api_key",
        "ttsapikey",
        "web_api_token",
        "webapitoken",
        "admin_api_token",
        "adminapitoken",
        "bot_guard_secret",
        "botguardsecret",
        "redis_url",
        "redisurl",
    }
)

_VALID_TTS_PROVIDERS = frozenset({"edge", "openai", "piper"})
_VALID_TTS_FALLBACKS = frozenset({"edge", "none"})
_WHISPER_MODEL_RE = re.compile(r"^[a-zA-Z0-9._/-]{2,80}$")
_WHISPER_LANG_RE = re.compile(r"^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,4})?$")
_BLOCKED_METADATA_HOSTS = frozenset(
    {
        "metadata.google.internal",
        "metadata.goog",
        "169.254.169.254",
        "169.254.170.2",
        "fd00:ec2::254",
    }
)
MAX_CUSTOM_APPENDIX_CHARS = 500


@dataclass(frozen=True)
class RuntimeConfigSnapshot:
    """Immutable validated runtime configuration snapshot."""

    version: int
    updated_at: str
    allowed_user_ids: tuple[int, ...]
    tts_provider: str
    tts_voice: str
    tts_model: str
    tts_api_base: str
    piper_model_path: str
    tts_fallback_provider: str
    whisper_model: str
    whisper_language: str
    conversation_max_turns: int
    conversation_ttl_sec: int
    daily_request_limit: int
    custom_system_prompt_appendix: str


def default_snapshot_from_env() -> RuntimeConfigSnapshot:
    return RuntimeConfigSnapshot(
        version=0,
        updated_at="",
        allowed_user_ids=tuple(bot_config.ALLOWED_USER_IDS),
        tts_provider=(bot_config.TTS_PROVIDER or "edge").strip().lower() or "edge",
        tts_voice=bot_config.TTS_VOICE or "zh-CN-XiaoxiaoNeural",
        tts_model=bot_config.TTS_MODEL or "tts-1",
        tts_api_base=bot_config.TTS_API_BASE or "https://api.openai.com/v1",
        piper_model_path=bot_config.PIPER_MODEL_PATH or "",
        tts_fallback_provider=bot_config.TTS_FALLBACK_PROVIDER or "edge",
        whisper_model=bot_config.WHISPER_MODEL or "whisper-large-v3-turbo",
        whisper_language=bot_config.WHISPER_LANGUAGE or "",
        conversation_max_turns=bot_config.CONVERSATION_MAX_TURNS,
        conversation_ttl_sec=bot_config.CONVERSATION_TTL_SEC,
        daily_request_limit=bot_config.DAILY_REQUEST_LIMIT,
        custom_system_prompt_appendix=bot_config.CUSTOM_SYSTEM_PROMPT_APPENDIX,
    )


def _normalize_key(key: str) -> str:
    return key.strip().lower().replace("-", "_")


def _is_blocked_ip_host(host: str) -> bool:
    try:
        addr = ipaddress.ip_address(host)
    except ValueError:
        return False
    return addr.is_link_local or addr.is_unspecified


def _validate_tts_api_base(raw: str) -> str:
    trimmed = raw.strip()
    if not trimmed:
        return "https://api.openai.com/v1"
    parsed = urlsplit(trimmed)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("Invalid ttsApiBase scheme or hostname")
    if parsed.username or parsed.password:
        raise ValueError("Embedded credentials are not allowed in ttsApiBase")
    host = parsed.hostname.lower().strip("[]")
    if host in _BLOCKED_METADATA_HOSTS or _is_blocked_ip_host(host):
        raise ValueError("Blocked link-local or metadata host in ttsApiBase")
    return trimmed.rstrip("/")


def _validate_piper_path(raw: str) -> str:
    trimmed = raw.strip()
    if not trimmed:
        return ""
    if ".." in re.split(r"[\\/]+", trimmed):
        raise ValueError("Path traversal forbidden in piperModelPath")
    if not trimmed.lower().endswith(".onnx"):
        raise ValueError("piperModelPath must point to an .onnx file")
    return trimmed


def _parse_allowed_ids(raw: Any) -> tuple[int, ...]:
    items: list[Any]
    if isinstance(raw, list):
        items = raw
    elif isinstance(raw, str):
        items = [part.strip() for part in raw.split(",") if part.strip()]
    else:
        raise TypeError("allowedUserIds must be a list of positive integers")

    parsed: list[int] = []
    seen: set[int] = set()
    for item in items:
        if isinstance(item, bool):
            raise TypeError("Boolean not allowed in allowedUserIds")
        uid = int(item)
        if uid <= 0:
            raise ValueError("allowedUserIds entries must be positive integers")
        if uid == 123456:
            raise ValueError("Banned guessable ID 123456 rejected in allowedUserIds")
        if uid not in seen:
            seen.add(uid)
            parsed.append(uid)
    return tuple(parsed)


def _pick(data: dict[str, Any], camel: str, snake: str, fallback: Any) -> Any:
    if camel in data and data[camel] is not None:
        return data[camel]
    if snake in data and data[snake] is not None:
        return data[snake]
    return fallback


def _reject_secret_keys(raw_data: dict[str, Any]) -> None:
    for k in raw_data:
        norm = _normalize_key(str(k))
        if (
            norm in FORBIDDEN_SECRET_KEYS
            or norm.replace("_", "") in FORBIDDEN_SECRET_KEYS
        ):
            raise ValueError(f"Forbidden secret key in runtime config: {k!r}")


def _parse_bounded_int(raw: Any, field: str, lo: int, hi: int) -> int:
    if isinstance(raw, bool):
        raise TypeError(f"{field} must be an integer")
    val = int(raw)
    if not (lo <= val <= hi):
        raise ValueError(f"{field} must be between {lo} and {hi}")
    return val


def _validate_tts_fields(
    raw_data: dict[str, Any], base: RuntimeConfigSnapshot
) -> tuple[str, str, str, str, str, str]:
    tts_provider = (
        str(_pick(raw_data, "ttsProvider", "TTS_PROVIDER", base.tts_provider))
        .strip()
        .lower()
    )
    if tts_provider not in _VALID_TTS_PROVIDERS:
        raise ValueError(f"Unsupported ttsProvider: {tts_provider!r}")

    tts_voice = str(_pick(raw_data, "ttsVoice", "TTS_VOICE", base.tts_voice)).strip()[
        :120
    ]
    if not tts_voice:
        raise ValueError("ttsVoice cannot be empty")

    tts_model = (
        str(_pick(raw_data, "ttsModel", "TTS_MODEL", base.tts_model)).strip()[:80]
        or "tts-1"
    )
    tts_api_base = _validate_tts_api_base(
        str(_pick(raw_data, "ttsApiBase", "TTS_API_BASE", base.tts_api_base))
    )
    piper_path = _validate_piper_path(
        str(
            _pick(raw_data, "piperModelPath", "PIPER_MODEL_PATH", base.piper_model_path)
        )
    )
    tts_fallback = (
        str(
            _pick(
                raw_data,
                "ttsFallbackProvider",
                "TTS_FALLBACK_PROVIDER",
                base.tts_fallback_provider,
            )
        )
        .strip()
        .lower()
    )
    if tts_fallback not in _VALID_TTS_FALLBACKS:
        raise ValueError(f"Unsupported ttsFallbackProvider: {tts_fallback!r}")
    return tts_provider, tts_voice, tts_model, tts_api_base, piper_path, tts_fallback


def _validate_whisper_fields(
    raw_data: dict[str, Any], base: RuntimeConfigSnapshot
) -> tuple[str, str]:
    whisper_model = str(
        _pick(raw_data, "whisperModel", "WHISPER_MODEL", base.whisper_model)
    ).strip()
    if not _WHISPER_MODEL_RE.fullmatch(whisper_model):
        raise ValueError(f"Invalid whisperModel identifier: {whisper_model!r}")

    whisper_language = str(
        _pick(raw_data, "whisperLanguage", "WHISPER_LANGUAGE", base.whisper_language)
    ).strip()
    if whisper_language and not _WHISPER_LANG_RE.fullmatch(whisper_language):
        raise ValueError(f"Invalid whisperLanguage code: {whisper_language!r}")
    return whisper_model, whisper_language


def validate_runtime_payload(
    raw_data: Any,
    base: RuntimeConfigSnapshot,
) -> RuntimeConfigSnapshot:
    """Validate an untrusted runtime config dict and return a new immutable snapshot."""
    if not isinstance(raw_data, dict):
        raise TypeError("Runtime config payload must be a JSON object")

    _reject_secret_keys(raw_data)
    version = _parse_bounded_int(
        raw_data.get("version", base.version + 1), "version", 1, 10**9
    )
    updated_at = str(
        raw_data.get("updatedAt", raw_data.get("updated_at", "")) or ""
    ).strip()
    allowed_user_ids = (
        _parse_allowed_ids(
            raw_data.get("allowedUserIds", raw_data.get("ALLOWED_USER_IDS"))
        )
        if ("allowedUserIds" in raw_data or "ALLOWED_USER_IDS" in raw_data)
        else base.allowed_user_ids
    )
    tts_provider, tts_voice, tts_model, tts_api_base, piper_path, tts_fallback = (
        _validate_tts_fields(raw_data, base)
    )
    whisper_model, whisper_language = _validate_whisper_fields(raw_data, base)
    max_turns = _parse_bounded_int(
        _pick(
            raw_data,
            "conversationMaxTurns",
            "CONVERSATION_MAX_TURNS",
            base.conversation_max_turns,
        ),
        "conversationMaxTurns",
        0,
        20,
    )
    ttl_sec = _parse_bounded_int(
        _pick(
            raw_data,
            "conversationTtlSec",
            "CONVERSATION_TTL_SEC",
            base.conversation_ttl_sec,
        ),
        "conversationTtlSec",
        60,
        86400,
    )
    daily_limit = _parse_bounded_int(
        _pick(
            raw_data,
            "dailyRequestLimit",
            "DAILY_REQUEST_LIMIT",
            base.daily_request_limit,
        ),
        "dailyRequestLimit",
        0,
        10000,
    )
    appendix = str(
        _pick(
            raw_data,
            "customSystemPromptAppendix",
            "CUSTOM_SYSTEM_PROMPT_APPENDIX",
            base.custom_system_prompt_appendix,
        )
    ).strip()
    if len(appendix) > MAX_CUSTOM_APPENDIX_CHARS:
        raise ValueError(
            f"customSystemPromptAppendix exceeds {MAX_CUSTOM_APPENDIX_CHARS} characters"
        )

    return RuntimeConfigSnapshot(
        version=version,
        updated_at=updated_at,
        allowed_user_ids=allowed_user_ids,
        tts_provider=tts_provider,
        tts_voice=tts_voice,
        tts_model=tts_model,
        tts_api_base=tts_api_base,
        piper_model_path=piper_path,
        tts_fallback_provider=tts_fallback,
        whisper_model=whisper_model,
        whisper_language=whisper_language,
        conversation_max_turns=max_turns,
        conversation_ttl_sec=ttl_sec,
        daily_request_limit=daily_limit,
        custom_system_prompt_appendix=appendix,
    )
