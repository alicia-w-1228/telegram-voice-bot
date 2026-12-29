"""Bounded multi-turn conversation history with pluggable L2 persistence (Redis / SQLite).

L1 is always a strict LRU + TTL in-memory cache (Zero-OOM safe on 1C/1G hosts).
L2 (optional, Issue #26) persists bounded turns to Redis or local SQLite (WAL, POSIX 0600)
so conversations survive container/service restarts while degrading safely to L1 on I/O errors.
"""

from __future__ import annotations

import json
import logging
import os
import sqlite3
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol

from bot.observability import metrics

logger = logging.getLogger(__name__)

MAX_STORED_MSG_CHARS = 2000
ChatKey = int | str


@dataclass
class _ChatHistory:
    messages: list[dict[str, str]] = field(default_factory=list)
    updated_at: float = field(default_factory=time.monotonic)


class ConversationPersistenceBackend(Protocol):
    """Pluggable L2 storage contract for bounded conversation turns."""

    backend_name: str

    def load(self, chat_key: str, ttl_sec: float) -> list[dict[str, str]] | None: ...

    def save(
        self,
        chat_key: str,
        messages: list[dict[str, str]],
        ttl_sec: float,
        max_chats: int,
    ) -> None: ...

    def delete(self, chat_key: str) -> bool: ...

    def clear_all(self) -> None: ...


def normalize_storage_key(chat_id: ChatKey) -> str:
    """Normalize single-bot int keys and multi-bot 'bot_id:chat_id' keys consistently."""
    raw = str(chat_id).strip()
    return raw if ":" in raw else f"default:{raw}"


def _parse_stored_messages(raw_json: str) -> list[dict[str, str]]:
    """Deserialize persisted message entries defensively without crashing on corrupt JSON."""
    data = json.loads(raw_json)
    if not isinstance(data, list):
        return []
    result: list[dict[str, str]] = []
    for item in data:
        if not isinstance(item, dict):
            continue
        role = item.get("role")
        content = item.get("content")
        if isinstance(role, str) and isinstance(content, str):
            result.append({"role": role, "content": content[:MAX_STORED_MSG_CHARS]})
    return result


class SQLiteConversationBackend:
    """Local zero-dependency SQLite persistence (WAL mode, POSIX 0600, bounded row count)."""

    backend_name = "sqlite"

    def __init__(self, db_path: Path) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=2.0)
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        return conn

    def _lock_permissions(self) -> None:
        if os.name != "nt" and self.db_path.exists():
            try:
                os.chmod(self.db_path, 0o600)
            except OSError:
                logger.debug("Could not chmod 0600 on %s", self.db_path)

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS conversations (
                    chat_key   TEXT PRIMARY KEY,
                    messages   TEXT NOT NULL,
                    updated_at REAL NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE INDEX IF NOT EXISTS idx_conversations_updated_at
                ON conversations(updated_at)
                """
            )
        self._lock_permissions()

    def load(self, chat_key: str, ttl_sec: float) -> list[dict[str, str]] | None:
        now = time.time()
        with self._connect() as conn:
            row = conn.execute(
                "SELECT messages, updated_at FROM conversations WHERE chat_key = ?",
                (chat_key,),
            ).fetchone()
            if row is None:
                return None
            raw_messages, updated_at = row
            if now - float(updated_at) > ttl_sec:
                conn.execute(
                    "DELETE FROM conversations WHERE chat_key = ?", (chat_key,)
                )
                return None
            return _parse_stored_messages(str(raw_messages))

    def save(
        self,
        chat_key: str,
        messages: list[dict[str, str]],
        ttl_sec: float,
        max_chats: int,
    ) -> None:
        now = time.time()
        cutoff = now - ttl_sec
        payload = json.dumps(messages, ensure_ascii=False)
        with self._connect() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO conversations (chat_key, messages, updated_at)
                VALUES (?, ?, ?)
                """,
                (chat_key, payload, now),
            )
            conn.execute("DELETE FROM conversations WHERE updated_at < ?", (cutoff,))
            row = conn.execute("SELECT COUNT(*) FROM conversations").fetchone()
            total = int(row[0]) if row else 0
            if total > max_chats:
                excess = total - max_chats
                conn.execute(
                    """
                    DELETE FROM conversations
                    WHERE chat_key IN (
                        SELECT chat_key FROM conversations
                        ORDER BY updated_at ASC
                        LIMIT ?
                    )
                    """,
                    (excess,),
                )
        self._lock_permissions()

    def delete(self, chat_key: str) -> bool:
        with self._connect() as conn:
            cur = conn.execute(
                "DELETE FROM conversations WHERE chat_key = ?", (chat_key,)
            )
            return cur.rowcount > 0

    def clear_all(self) -> None:
        with self._connect() as conn:
            conn.execute("DELETE FROM conversations")


class RedisConversationBackend:
    """Redis-backed L2 persistence using bounded TTL keys (tvb:conv:{bot_id}:{chat_id})."""

    backend_name = "redis"

    def __init__(
        self,
        redis_url: str,
        *,
        client: Any | None = None,
        key_prefix: str = "tvb:conv",
    ) -> None:
        self._redis_url = redis_url
        self._client = client
        self._key_prefix = key_prefix.rstrip(":")

    def _get_client(self) -> Any:
        if self._client is not None:
            return self._client
        import redis as sync_redis

        self._client = sync_redis.Redis.from_url(
            self._redis_url,
            decode_responses=True,
            socket_connect_timeout=1.0,
            socket_timeout=1.0,
        )
        return self._client

    def _key(self, chat_key: str) -> str:
        return f"{self._key_prefix}:{chat_key}"

    def ping(self) -> bool:
        try:
            return bool(self._get_client().ping())
        except Exception:  # noqa: BLE001
            return False

    def load(self, chat_key: str, ttl_sec: float) -> list[dict[str, str]] | None:
        del ttl_sec  # enforced natively via Redis key TTL
        raw = self._get_client().get(self._key(chat_key))
        if not raw:
            return None
        return _parse_stored_messages(str(raw))

    def save(
        self,
        chat_key: str,
        messages: list[dict[str, str]],
        ttl_sec: float,
        max_chats: int,
    ) -> None:
        del max_chats  # Redis enforces maxmemory + key TTL
        payload = json.dumps(messages, ensure_ascii=False)
        ttl_int = max(1, int(ttl_sec))
        self._get_client().set(self._key(chat_key), payload, ex=ttl_int)

    def delete(self, chat_key: str) -> bool:
        deleted = self._get_client().delete(self._key(chat_key))
        return int(deleted or 0) > 0

    def clear_all(self) -> None:
        client = self._get_client()
        keys = list(client.scan_iter(match=f"{self._key_prefix}:*"))
        if keys:
            client.delete(*keys)


def create_conversation_backend(
    storage_mode: str | None = None,
    *,
    redis_url: str | None = None,
    state_dir: Path | None = None,
) -> ConversationPersistenceBackend | None:
    """Resolve L2 persistence backend ('auto' | 'redis' | 'sqlite' | 'memory')."""
    from bot.config import (
        CONVERSATION_STORAGE,
        REDIS_URL,
        STATE_DIR,
        parse_conversation_storage,
    )

    mode = (
        parse_conversation_storage(storage_mode)
        if storage_mode is not None
        else CONVERSATION_STORAGE
    )
    if mode == "memory":
        return None

    active_redis_url = (redis_url if redis_url is not None else REDIS_URL).strip()
    active_state_dir = state_dir if state_dir is not None else STATE_DIR

    if mode == "redis":
        if not active_redis_url:
            logger.warning(
                "CONVERSATION_STORAGE=redis but REDIS_URL is empty; degrading to memory"
            )
            return None
        return RedisConversationBackend(active_redis_url)

    if mode == "sqlite":
        try:
            return SQLiteConversationBackend(active_state_dir / "conversations.sqlite3")
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "SQLite conversation backend init failed: %s", type(exc).__name__
            )
            metrics.conversation_persistence_errors_total.inc()
            return None

    # auto mode: prefer healthy Redis, otherwise fall back to local SQLite
    if active_redis_url:
        redis_backend = RedisConversationBackend(active_redis_url)
        if redis_backend.ping():
            return redis_backend
    try:
        return SQLiteConversationBackend(active_state_dir / "conversations.sqlite3")
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "Auto conversation persistence fell back to memory (%s)", type(exc).__name__
        )
        metrics.conversation_persistence_errors_total.inc()
        return None


class ConversationStore:
    """LRU + TTL bounded per-chat conversation history with optional L2 persistence."""

    def __init__(
        self,
        *,
        max_turns: int = 6,
        max_chats: int = 100,
        ttl_sec: float = 3600.0,
        backend: ConversationPersistenceBackend | None = None,
    ) -> None:
        self._max_turns = max(0, max_turns)
        self._max_chats = max(1, max_chats)
        self._ttl_sec = max(1.0, ttl_sec)
        self._chats: OrderedDict[ChatKey, _ChatHistory] = OrderedDict()
        self._backend = backend

    @property
    def backend_name(self) -> str:
        return self._backend.backend_name if self._backend is not None else "memory"

    def configure(
        self, *, max_turns: int | None = None, ttl_sec: float | None = None
    ) -> None:
        if max_turns is not None:
            self._max_turns = max(0, max_turns)
            if self._max_turns == 0:
                self._chats.clear()
            else:
                limit = self._max_turns * 2
                for entry in self._chats.values():
                    if len(entry.messages) > limit:
                        entry.messages = entry.messages[-limit:]
        if ttl_sec is not None:
            self._ttl_sec = max(1.0, ttl_sec)

    def _evict_expired(self, now: float) -> None:
        expired = [
            cid
            for cid, entry in self._chats.items()
            if now - entry.updated_at > self._ttl_sec
        ]
        for cid in expired:
            del self._chats[cid]

    def _trim_and_store_l1(
        self, chat_id: ChatKey, messages: list[dict[str, str]], now: float
    ) -> _ChatHistory:
        limit = self._max_turns * 2
        trimmed = messages[-limit:] if limit > 0 else []
        entry = _ChatHistory(messages=trimmed, updated_at=now)
        self._chats[chat_id] = entry
        self._chats.move_to_end(chat_id)
        while len(self._chats) > self._max_chats:
            self._chats.popitem(last=False)
        return entry

    def get_history(self, chat_id: ChatKey) -> list[dict[str, str]]:
        if self._max_turns <= 0:
            return []
        now = time.monotonic()
        self._evict_expired(now)
        entry = self._chats.get(chat_id)
        if entry is not None:
            self._chats.move_to_end(chat_id)
            return list(entry.messages)

        if self._backend is None:
            return []

        storage_key = normalize_storage_key(chat_id)
        try:
            persisted = self._backend.load(storage_key, self._ttl_sec)
        except Exception as exc:  # noqa: BLE001
            metrics.conversation_persistence_errors_total.inc()
            logger.warning(
                "Conversation L2 load failed (%s:%s); continuing with L1 memory",
                self._backend.backend_name,
                type(exc).__name__,
            )
            return []

        if not persisted:
            return []
        hydrated = self._trim_and_store_l1(chat_id, persisted, now)
        return list(hydrated.messages)

    def append_turn(
        self, chat_id: ChatKey, user_text: str, assistant_text: str
    ) -> None:
        if self._max_turns <= 0:
            return
        now = time.monotonic()
        self._evict_expired(now)
        entry = self._chats.get(chat_id)
        if entry is None:
            # Hydrate prior turns from L2 first if restarting mid-conversation
            existing = self.get_history(chat_id) if self._backend is not None else []
            entry = self._chats.get(chat_id) or _ChatHistory(messages=existing)
            self._chats[chat_id] = entry
        entry.messages.append(
            {"role": "user", "content": (user_text or "")[:MAX_STORED_MSG_CHARS]}
        )
        entry.messages.append(
            {
                "role": "assistant",
                "content": (assistant_text or "")[:MAX_STORED_MSG_CHARS],
            }
        )
        limit = self._max_turns * 2
        if len(entry.messages) > limit:
            entry.messages = entry.messages[-limit:]
        entry.updated_at = now
        self._chats.move_to_end(chat_id)
        while len(self._chats) > self._max_chats:
            self._chats.popitem(last=False)

        if self._backend is not None:
            storage_key = normalize_storage_key(chat_id)
            try:
                self._backend.save(
                    storage_key,
                    list(entry.messages),
                    self._ttl_sec,
                    self._max_chats,
                )
            except Exception as exc:  # noqa: BLE001
                metrics.conversation_persistence_errors_total.inc()
                logger.warning(
                    "Conversation L2 save failed (%s:%s); L1 memory preserved",
                    self._backend.backend_name,
                    type(exc).__name__,
                )

    def clear(self, chat_id: ChatKey) -> bool:
        removed_l1 = self._chats.pop(chat_id, None) is not None
        removed_l2 = False
        if self._backend is not None:
            storage_key = normalize_storage_key(chat_id)
            try:
                removed_l2 = self._backend.delete(storage_key)
            except Exception as exc:  # noqa: BLE001
                metrics.conversation_persistence_errors_total.inc()
                logger.warning(
                    "Conversation L2 delete failed (%s:%s)",
                    self._backend.backend_name,
                    type(exc).__name__,
                )
        return removed_l1 or removed_l2

    def clear_all(self) -> None:
        self._chats.clear()
        if self._backend is not None:
            try:
                self._backend.clear_all()
            except Exception as exc:  # noqa: BLE001
                metrics.conversation_persistence_errors_total.inc()
                logger.warning(
                    "Conversation L2 clear_all failed (%s:%s)",
                    self._backend.backend_name,
                    type(exc).__name__,
                )

    def stats(self) -> dict[str, int | str]:
        self._evict_expired(time.monotonic())
        return {
            "active_chats": len(self._chats),
            "total_messages": sum(len(e.messages) for e in self._chats.values()),
            "max_turns": self._max_turns,
            "backend": self.backend_name,
        }
