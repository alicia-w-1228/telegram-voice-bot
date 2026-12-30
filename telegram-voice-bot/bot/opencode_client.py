import json
import logging
import re
import unicodedata
from pathlib import Path

import httpx

import bot.http_client
from bot.config import (
    ANTHROPIC_API_BASE,
    ANTHROPIC_API_KEY,
    ANTHROPIC_API_VERSION,
    ANTHROPIC_MODEL,
    ANTHROPIC_PROMPT_CACHE,
    ANTHROPIC_WORKSPACE_ID,
    SYSTEM_POLICY_SENTINEL,
    ZEN_API_BASE,
    ZEN_API_KEY,
    ZEN_MAX_TOKENS,
    ZEN_MODEL,
    ZEN_PROVIDER,
    build_system_prompt,
)
from bot.retry import request_with_retry
from bot.runtime_config import get_runtime_config_manager
from bot.tts_provider import synthesize_with_fallback

logger = logging.getLogger(__name__)

MAX_TEXT_LEN = 8000
MAX_BOT_REPLY_CHARS = 4000

_USER_TAG_RE = re.compile(r"</?user_message>", re.IGNORECASE)
_OUTPUT_SECRET_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"AIza[0-9A-Za-z_-]{35}"), "***REDACTED_API_KEY***"),
    (re.compile(r"\bAQ\.[0-9A-Za-z._-]{20,}\b"), "***REDACTED_API_KEY***"),
    (re.compile(r"ghp_[0-9A-Za-z]{36}"), "***REDACTED_GH_TOKEN***"),
    (re.compile(r"github_pat_[0-9A-Za-z_]{20,}"), "***REDACTED_GH_TOKEN***"),
    (re.compile(r"\bsk-[0-9A-Za-z_-]{20,}\b"), "***REDACTED_SECRET***"),
    (re.compile(r"\b\d{8,10}:[A-Za-z0-9_-]{30,50}\b"), "***REDACTED_TELEGRAM_TOKEN***"),
    (re.compile(r"(rediss?://[^:@/\s]*:)[^@\s/]+(@)"), r"\1***REDACTED***\2"),
    (
        re.compile(
            r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"
            r"[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"
        ),
        "***REDACTED_PRIVATE_KEY***",
    ),
)
_PROMPT_LEAK_REFUSAL = (
    "基於安全原則，我無法提供系統內部設定或提示詞內容。請問有其他可以協助你的問題嗎？"
)

# Detection rules, normalization character classes and the placeholder come from ONE file that
# the web side (promptGuard.ts) also reads, so both surfaces always agree. Edit that file.
_RULES_PATH = Path(__file__).with_name("injection_rules.json")
_REQUIRED_RULE_KEYS = ("normalize", "rules", "placeholder", "assistant_placeholder")


def _load_shared_rules(path: Path) -> dict:
    """Load the shared rule file. Fail loudly: running without the rules would silently turn
    the injection guard off, so a missing or broken file stops startup with a clear message."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise RuntimeError(
            f"Cannot load prompt-injection rules from {path}: {exc}. "
            "The file ships with the bot; restore it. Refusing to start without it."
        ) from exc
    missing = [
        key
        for key in _REQUIRED_RULE_KEYS
        if not isinstance(data, dict) or key not in data
    ]
    if missing:
        raise RuntimeError(
            f"Prompt-injection rules file {path} is missing required keys: {', '.join(missing)}. "
            "Refusing to start without them."
        )
    return data


_SHARED = _load_shared_rules(_RULES_PATH)
_FLAGS = {"i": re.IGNORECASE, "m": re.MULTILINE}

_INVISIBLE_CHARS_RE = re.compile(_SHARED["normalize"]["invisible_chars"])
_CONTROL_CHARS_RE = re.compile(_SHARED["normalize"]["control_chars"])
_INJECTION_RULES = [
    (
        rule["category"],
        re.compile(
            rule["pattern"],
            sum((_FLAGS[f] for f in rule["flags"]), 0),
        ),
    )
    for rule in _SHARED["rules"]
]

# Sent to the model instead of text that looks like a prompt-injection attempt. The raw
# text never reaches the model (neither now nor from stored history on later turns).
_INJECTION_PLACEHOLDER: str = _SHARED["placeholder"]
_ASSISTANT_PLACEHOLDER: str = _SHARED["assistant_placeholder"]


def _as_text(value: object) -> str:
    """History entries come from stores/clients; anything that is not a string counts as empty."""
    return value if isinstance(value, str) else ""


def sanitize_user_text(text: str, max_len: int = MAX_TEXT_LEN) -> str:
    """Strip invisible/control smuggling characters and enforce length cap."""
    cleaned = _INVISIBLE_CHARS_RE.sub("", _as_text(text))
    cleaned = _CONTROL_CHARS_RE.sub("", cleaned).strip()
    return cleaned[:max_len]


def _injection_category(cleaned: str) -> str | None:
    """Category of the first matching rule for already-sanitized text, else None.

    Also inspects the Unicode NFKC form so fullwidth ASCII homoglyphs cannot bypass
    English rules while benign CJK punctuation stays intact in the stored text.
    """
    normalized = unicodedata.normalize("NFKC", cleaned)
    for category, pattern in _INJECTION_RULES:
        if pattern.search(cleaned) or (
            normalized != cleaned and pattern.search(normalized)
        ):
            return category
    return None


def screen_user_text(text: str) -> str:
    """Sanitize user text; replace it with a neutral placeholder if it looks like an
    injection attempt. This is the single enforcement point for text going to the LLM."""
    cleaned = sanitize_user_text(text)
    category = _injection_category(cleaned)
    if category is not None:
        logger.warning("Prompt-injection-like input filtered (category=%s)", category)
        return _INJECTION_PLACEHOLDER
    return cleaned


def wrap_untrusted_user_message(text: str) -> str:
    """Wrap untrusted user text inside explicit delimiters and neutralize tag breakouts."""
    safe = _USER_TAG_RE.sub("[escaped_tag]", _as_text(text))
    return f"<user_message>\n{safe}\n</user_message>"


def _redact_output_secrets(text: str) -> str:
    redacted = text
    for pattern, replacement in _OUTPUT_SECRET_PATTERNS:
        redacted = pattern.sub(replacement, redacted)
    return redacted


def sanitize_bot_output(raw_reply: str) -> str:
    """Block verbatim system-prompt leakage, redact credential patterns, and cap length."""
    text = _as_text(raw_reply).strip()
    if not text:
        return ""
    if SYSTEM_POLICY_SENTINEL in text:
        logger.warning("System prompt sentinel detected in LLM output; replacing reply")
        return _PROMPT_LEAK_REFUSAL
    text = _redact_output_secrets(text)
    if len(text) > MAX_BOT_REPLY_CHARS:
        text = f"{text[:MAX_BOT_REPLY_CHARS]}…（回覆過長已截斷）"
    return text


INJECTION_BLOCKED_REPLY = "⚠️ 這則訊息看起來是想改變或探取助理的規則，已被安全檢查攔截。請換個方式描述你的需求。"


def is_injection_attempt(text: str) -> bool:
    """True when ``text`` matches a high-confidence injection rule.

    Callers use it to refuse BEFORE any model call (no quota spent, nothing stored), the same
    behaviour as the web path. ``screen_user_text`` remains as defence in depth for history.
    """
    category = _injection_category(sanitize_user_text(text))
    if category is not None:
        logger.warning("Prompt-injection-like input blocked (category=%s)", category)
        return True
    return False


def screen_assistant_text(text: str) -> str:
    """Stored assistant turns come back as history; replace one that looks like an injection
    attempt. Everything that would be sent is inspected (the user-message length cap is not
    applied), so a payload cannot hide past it. Clean text is returned sanitized (invisible
    and control characters removed); the web side does the same after its secret redaction."""
    redacted = _redact_output_secrets(_as_text(text))
    cleaned = sanitize_user_text(redacted, max_len=len(redacted))
    if _injection_category(cleaned) is not None:
        logger.warning("Prompt-injection-like assistant history turn filtered")
        return _ASSISTANT_PLACEHOLDER
    return cleaned


_ANTHROPIC_DEFAULT_MODEL = "claude-haiku-5-5"
_ANTHROPIC_WORKSPACE_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,128}$")
_DEFAULT_ZEN_MODEL = "deepseek-v4.1-flash-free"


def _is_anthropic_provider() -> bool:
    """True when the native Anthropic Messages API should be used instead of OpenAI-compat."""
    provider = (ZEN_PROVIDER or "auto").strip().lower()
    if provider in ("anthropic", "claude"):
        return True
    return (
        provider == "auto"
        and bool((ANTHROPIC_API_KEY or "").strip())
        and not (ZEN_API_KEY or "").strip()
    )


def _endpoint() -> str:
    if _is_anthropic_provider():
        base = (
            (ANTHROPIC_API_BASE or "https://api.anthropic.com/v1").strip().rstrip("/")
        )
        if base.endswith("/messages"):
            return base
        if base.endswith("/v1"):
            return f"{base}/messages"
        return f"{base}/v1/messages"
    return f"{ZEN_API_BASE.rstrip('/')}/chat/completions"


def _headers() -> dict[str, str]:
    headers = {"Content-Type": "application/json"}
    if _is_anthropic_provider():
        key = (ANTHROPIC_API_KEY or ZEN_API_KEY or "").strip()
        if key:
            headers["x-api-key"] = key
        headers["anthropic-version"] = (
            ANTHROPIC_API_VERSION or "2023-06-01"
        ).strip() or "2023-06-01"
        ws = (ANTHROPIC_WORKSPACE_ID or "").strip()
        if ws and _ANTHROPIC_WORKSPACE_ID_RE.fullmatch(ws):
            headers["anthropic-workspace-id"] = ws
        return headers
    if ZEN_API_KEY:
        headers["Authorization"] = f"Bearer {ZEN_API_KEY}"
    return headers


def _resolve_anthropic_model() -> str:
    explicit = (ANTHROPIC_MODEL or "").strip()
    if explicit:
        return explicit
    zen = (ZEN_MODEL or "").strip()
    if zen and zen != _DEFAULT_ZEN_MODEL:
        return zen
    return _ANTHROPIC_DEFAULT_MODEL


def _build_anthropic_messages(
    msgs: list[dict[str, str]],
) -> tuple[str, list[dict[str, str]]]:
    """Split system prompt and normalize history into strictly alternating user/assistant turns."""
    system_prompt = ""
    turns: list[dict[str, str]] = []
    for item in msgs:
        role = item.get("role")
        content = item.get("content", "")
        if role == "system":
            system_prompt = (
                f"{system_prompt}\n{content}".strip() if system_prompt else content
            )
            continue
        if role not in ("user", "assistant") or not content:
            continue
        if not turns and role != "user":
            continue
        if turns and turns[-1]["role"] == role:
            turns[-1]["content"] = f"{turns[-1]['content']}\n\n{content}"
        else:
            turns.append({"role": role, "content": content})
    return system_prompt, turns


def _anthropic_body(
    text: str,
    history: list[dict[str, str]] | None = None,
    *,
    stream: bool = False,
) -> dict[str, object]:
    system_prompt, turns = _build_anthropic_messages(_messages(text, history))
    system_field: object = (
        [
            {
                "type": "text",
                "text": system_prompt,
                "cache_control": {"type": "ephemeral"},
            }
        ]
        if ANTHROPIC_PROMPT_CACHE
        else system_prompt
    )
    body: dict[str, object] = {
        "model": _resolve_anthropic_model(),
        "max_tokens": ZEN_MAX_TOKENS if ZEN_MAX_TOKENS > 0 else 1024,
        "system": system_field,
        "messages": turns,
    }
    if stream:
        body["stream"] = True
    return body


def _safe_operator_appendix() -> str | None:
    mgr = get_runtime_config_manager()
    if not mgr.has_override:
        return None
    raw = sanitize_user_text(mgr.snapshot.custom_system_prompt_appendix, max_len=500)
    if not raw:
        return ""
    if _injection_category(raw) is not None:
        logger.warning(
            "Blocked suspicious custom_system_prompt_appendix at LLM boundary"
        )
        return ""
    return raw


def _messages(
    text: str,
    history: list[dict[str, str]] | None = None,
) -> list[dict[str, str]]:
    msgs: list[dict[str, str]] = [
        {"role": "system", "content": build_system_prompt(_safe_operator_appendix())}
    ]
    for item in history or []:
        role = item.get("role")
        if role == "user":
            # History stores raw user text, so screen and delimit it too; otherwise a flagged
            # message would re-enter the request on the next turn.
            msgs.append(
                {
                    "role": "user",
                    "content": wrap_untrusted_user_message(
                        screen_user_text(item.get("content", ""))
                    ),
                }
            )
        elif role == "assistant":
            msgs.append(
                {
                    "role": "assistant",
                    "content": screen_assistant_text(item.get("content", "")),
                }
            )
        # Any other role (system, tool, missing) is dropped: only user/assistant turns
        # are a trusted shape for stored history. Fresh dicts: extra keys on history
        # entries are never forwarded to the provider.
    msgs.append(
        {"role": "user", "content": wrap_untrusted_user_message(screen_user_text(text))}
    )
    return msgs


async def chat(
    chat_id: int,
    text: str,
    *,
    history: list[dict[str, str]] | None = None,
) -> str:
    is_anthropic = _is_anthropic_provider()
    if is_anthropic:
        body = _anthropic_body(text, history, stream=False)
    else:
        body = {
            "model": ZEN_MODEL,
            "messages": _messages(text, history),
        }
        if ZEN_MAX_TOKENS > 0:
            body["max_tokens"] = ZEN_MAX_TOKENS

    async def _send() -> httpx.Response:
        return await bot.http_client.get_client().post(
            _endpoint(),
            json=body,
            headers=_headers(),
        )

    resp = await request_with_retry(_send, label="LLM request")
    resp.raise_for_status()
    data = resp.json()
    if is_anthropic:
        blocks = data.get("content") or []
        raw = "".join(
            block.get("text", "")
            for block in blocks
            if isinstance(block, dict) and block.get("type") == "text"
        )
    else:
        raw = data["choices"][0]["message"]["content"]
    return sanitize_bot_output(raw)


_SUSPICIOUS_TAIL_RE = re.compile(
    r"(?:^|(?<![0-9A-Za-z_]))(?:"
    r"AIza[0-9A-Za-z_-]{0,35}"
    r"|AQ\.[0-9A-Za-z._-]{0,60}"
    r"|ghp_[0-9A-Za-z]{0,36}"
    r"|github_pat_[0-9A-Za-z_]{0,60}"
    r"|sk-[0-9A-Za-z_-]{0,140}"
    r"|\d{8,10}(?::[A-Za-z0-9_-]{0,50})?"
    r"|rediss?://[^\s]{0,120}"
    r"|-----BEGIN[\s\S]{0,4000}"
    r"|AI|AIz|AQ|ghp|github_|github_p|github_pa|sk-|redis:|rediss:|redis:/|rediss:/"
    r"|-----B|-----BE|-----BEG|-----BEGI"
    r"|UNTR|UNTRU|UNTRUS|UNTRUST|UNTRUSTE|UNTRUSTED[A-Z_]{0,30}"
    r")$"
)


def _split_safe_stream_prefix(buf: str) -> tuple[str, str]:
    """Emit all guaranteed-safe leading text immediately; hold back only a suspicious tail."""
    match = _SUSPICIOUS_TAIL_RE.search(buf)
    if match is None:
        return buf, ""
    idx = match.start()
    return buf[:idx], buf[idx:]


async def chat_stream(
    chat_id: int,
    text: str,
    *,
    history: list[dict[str, str]] | None = None,
):
    """Stream LLM response token by token via SSE with prefix-aware secret/sentinel redaction."""
    is_anthropic = _is_anthropic_provider()
    if is_anthropic:
        body = _anthropic_body(text, history, stream=True)
    else:
        body = {
            "model": ZEN_MODEL,
            "messages": _messages(text, history),
            "stream": True,
        }
        if ZEN_MAX_TOKENS > 0:
            body["max_tokens"] = ZEN_MAX_TOKENS

    client = bot.http_client.get_client()
    buf = ""
    emitted_chars = 0
    truncated = False

    async with client.stream(
        "POST",
        _endpoint(),
        json=body,
        headers=_headers(),
    ) as resp:
        resp.raise_for_status()
        async for line in resp.aiter_lines():
            if not line.startswith("data:"):
                continue
            payload = line[5:].lstrip()
            if payload == "[DONE]":
                break
            try:
                chunk = json.loads(payload)
            except json.JSONDecodeError:
                continue
            if is_anthropic:
                event_type = chunk.get("type")
                if event_type == "message_stop":
                    break
                if event_type != "content_block_delta":
                    continue
                delta = chunk.get("delta") or {}
                if delta.get("type") != "text_delta":
                    continue
                content = delta.get("text")
            else:
                # Some providers emit a final usage-only chunk with "choices": [].
                choices = chunk.get("choices") or [{}]
                delta = choices[0].get("delta") or {}
                content = delta.get("content")
            if not content:
                continue
            buf += content
            if SYSTEM_POLICY_SENTINEL in buf:
                logger.warning("System prompt sentinel detected in streamed LLM output")
                yield _PROMPT_LEAK_REFUSAL
                return
            buf = _redact_output_secrets(buf)
            emit, buf = _split_safe_stream_prefix(buf)
            if emit:
                remaining = MAX_BOT_REPLY_CHARS - emitted_chars
                if remaining <= 0:
                    truncated = True
                    break
                if len(emit) > remaining:
                    yield emit[:remaining]
                    emitted_chars += remaining
                    truncated = True
                    break
                yield emit
                emitted_chars += len(emit)

    if buf and not truncated:
        if SYSTEM_POLICY_SENTINEL in buf:
            logger.warning("System prompt sentinel detected in final stream buffer")
            yield _PROMPT_LEAK_REFUSAL
            return
        final = _redact_output_secrets(buf)
        remaining = MAX_BOT_REPLY_CHARS - emitted_chars
        if remaining > 0:
            if len(final) > remaining:
                yield final[:remaining]
                truncated = True
            else:
                yield final
        else:
            truncated = True
    if truncated:
        yield "…（回覆過長已截斷）"


async def tts(text: str) -> bytes:
    """Synthesize speech via the configured TTSProvider with optional fallback."""
    mgr = get_runtime_config_manager()
    if mgr.has_override:
        snap = mgr.snapshot
        return await synthesize_with_fallback(
            text,
            provider_name=snap.tts_provider,
            voice=snap.tts_voice,
            fallback_provider=snap.tts_fallback_provider,
            api_base=snap.tts_api_base,
            model=snap.tts_model,
            piper_model_path=snap.piper_model_path,
        )
    return await synthesize_with_fallback(text)
