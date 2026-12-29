"""Sub-second dynamic runtime configuration manager (OpenSpec Phase 3 / Issue #22).

Supports dual-mode hot-reload without restarting the Telegram Bot process:
  1. Tier-2 (Redis available): reads ``tvb:runtime_config`` and subscribes to
     Pub/Sub channel ``tvb:config_reload`` with exponential backoff + 10s reconcile.
  2. Tier-1 (No Redis): lightweight 500ms ``stat().st_mtime_ns`` poller over the
     shared atomic JSON file (``RUNTIME_CONFIG_PATH`` / ``runtime-config.json``).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

try:
    from redis.asyncio import Redis
except ImportError:  # pragma: no cover - optional when redis package absent
    Redis = None  # type: ignore[assignment,misc]

from bot import config as bot_config
from bot.runtime_config_schema import (
    FORBIDDEN_SECRET_KEYS,
    MAX_CUSTOM_APPENDIX_CHARS,
    RuntimeConfigSnapshot,
    default_snapshot_from_env,
    validate_runtime_payload,
)

__all__ = [
    "FORBIDDEN_SECRET_KEYS",
    "MAX_CUSTOM_APPENDIX_CHARS",
    "REDIS_CONFIG_RELOAD_CHANNEL",
    "REDIS_RUNTIME_CONFIG_KEY",
    "RuntimeConfigManager",
    "RuntimeConfigSnapshot",
    "get_runtime_config_manager",
    "set_runtime_config_manager",
    "validate_runtime_payload",
]

logger = logging.getLogger(__name__)

REDIS_RUNTIME_CONFIG_KEY = "tvb:runtime_config"
REDIS_CONFIG_RELOAD_CHANNEL = "tvb:config_reload"

ChangeListener = Callable[[RuntimeConfigSnapshot], None]


class RuntimeConfigManager:
    """Thread-safe sub-second hot-reload manager backed by Redis Pub/Sub + atomic JSON file."""

    def __init__(
        self,
        *,
        config_path: Path | None = None,
        redis_url: str | None = None,
        poll_interval_sec: float = 0.5,
        reconcile_interval_sec: float = 10.0,
    ) -> None:
        self._config_path = (
            Path(config_path)
            if config_path is not None
            else bot_config.RUNTIME_CONFIG_PATH
        )
        self._redis_url = (
            redis_url if redis_url is not None else bot_config.REDIS_URL
        ).strip()
        self._poll_interval_sec = max(0.05, float(poll_interval_sec))
        self._reconcile_interval_sec = max(1.0, float(reconcile_interval_sec))
        self._lock = threading.Lock()
        self._snapshot = default_snapshot_from_env()
        self._last_mtime_ns: int | None = None
        self._listeners: list[ChangeListener] = []
        self._tasks: list[asyncio.Task[Any]] = []
        self._running = False

    @property
    def snapshot(self) -> RuntimeConfigSnapshot:
        with self._lock:
            return self._snapshot

    @property
    def has_override(self) -> bool:
        with self._lock:
            return self._snapshot.version > 0

    def add_listener(self, listener: ChangeListener) -> None:
        with self._lock:
            if listener not in self._listeners:
                self._listeners.append(listener)

    def remove_listener(self, listener: ChangeListener) -> None:
        with self._lock, contextlib.suppress(ValueError):
            self._listeners.remove(listener)

    def _notify_listeners(self, snap: RuntimeConfigSnapshot) -> None:
        with self._lock:
            listeners = list(self._listeners)
        for listener in listeners:
            try:
                listener(snap)
            except Exception:
                logger.warning("RuntimeConfig listener error", exc_info=True)

    def apply_payload(self, raw_data: Any, *, source: str = "unknown") -> bool:
        """Validate and apply a runtime config payload; Fail-Closed on any error."""
        with self._lock:
            current = self._snapshot
            try:
                updated = validate_runtime_payload(raw_data, current)
            except (TypeError, ValueError) as exc:
                logger.warning(
                    "Rejected invalid runtime config from %s (keeping version=%d): %s",
                    source,
                    current.version,
                    exc,
                )
                return False
            if updated == current:
                return False
            self._snapshot = updated
        logger.info(
            "Applied runtime config version=%d from %s (tts=%s/%s, whisper=%s, allowlist=%d)",
            updated.version,
            source,
            updated.tts_provider,
            updated.tts_voice,
            updated.whisper_model,
            len(updated.allowed_user_ids),
        )
        self._notify_listeners(updated)
        return True

    def reload_from_file(self, *, force: bool = False) -> bool:
        """Check mtime and reload runtime-config.json if modified (Fail-Closed)."""
        try:
            stat = self._config_path.stat()
        except FileNotFoundError:
            return False
        except OSError as exc:
            logger.debug("Unable to stat %s: %s", self._config_path, exc)
            return False

        if not force and self._last_mtime_ns == stat.st_mtime_ns:
            return False
        self._last_mtime_ns = stat.st_mtime_ns

        try:
            raw_text = self._config_path.read_text(encoding="utf-8")
            parsed = json.loads(raw_text)
        except (OSError, ValueError) as exc:
            logger.warning(
                "Corrupt or unreadable runtime config file %s (keeping version=%d): %s",
                self._config_path,
                self.snapshot.version,
                exc,
            )
            return False

        return self.apply_payload(parsed, source=str(self._config_path))

    async def reload_from_redis(self, client: Any) -> bool:
        """Fetch tvb:runtime_config from an async Redis client and apply if valid."""
        raw = await client.get(REDIS_RUNTIME_CONFIG_KEY)
        if not raw:
            return False
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw)
        except ValueError as exc:
            logger.warning(
                "Corrupt JSON in Redis %s (keeping version=%d): %s",
                REDIS_RUNTIME_CONFIG_KEY,
                self.snapshot.version,
                exc,
            )
            return False
        return self.apply_payload(parsed, source="redis")

    async def _file_watch_loop(self) -> None:
        while self._running:
            await asyncio.to_thread(self.reload_from_file)
            await asyncio.sleep(self._poll_interval_sec)

    async def _subscribe_once(self) -> None:
        client = Redis.from_url(
            self._redis_url,
            decode_responses=True,
            socket_connect_timeout=1.5,
            socket_timeout=self._reconcile_interval_sec + 2.0,
        )
        pubsub = None
        try:
            await client.ping()
            await self.reload_from_redis(client)
            pubsub = client.pubsub(ignore_subscribe_messages=True)
            await pubsub.subscribe(REDIS_CONFIG_RELOAD_CHANNEL)
            while self._running:
                await pubsub.get_message(
                    ignore_subscribe_messages=True,
                    timeout=self._reconcile_interval_sec,
                )
                await self.reload_from_redis(client)
        finally:
            if pubsub is not None:
                with contextlib.suppress(Exception):
                    await pubsub.close()
            with contextlib.suppress(Exception):
                await client.aclose()

    async def _redis_pubsub_loop(self) -> None:
        if Redis is None or not self._redis_url:
            return
        backoff = 1.0
        while self._running:
            try:
                await self._subscribe_once()
                backoff = 1.0
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                logger.debug(
                    "Redis runtime-config subscriber unavailable (%s); retrying in %.1fs",
                    type(exc).__name__,
                    backoff,
                )
                await asyncio.sleep(backoff)
                backoff = min(30.0, backoff * 2.0)

    async def start(self, *, enable_redis: bool = True) -> None:
        """Load initial file state and start lightweight hot-reload watchers."""
        if self._running:
            return
        self._running = True
        await asyncio.to_thread(self.reload_from_file, force=True)
        self._tasks = [
            asyncio.create_task(self._file_watch_loop(), name="runtime-config-file")
        ]
        if enable_redis and self._redis_url and Redis is not None:
            self._tasks.append(
                asyncio.create_task(
                    self._redis_pubsub_loop(), name="runtime-config-redis"
                )
            )

    async def stop(self) -> None:
        """Stop all hot-reload background tasks cleanly."""
        self._running = False
        tasks = list(self._tasks)
        self._tasks = []
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)


_default_manager: RuntimeConfigManager | None = None
_manager_lock = threading.Lock()


def get_runtime_config_manager() -> RuntimeConfigManager:
    global _default_manager
    with _manager_lock:
        if _default_manager is None:
            _default_manager = RuntimeConfigManager()
        return _default_manager


def set_runtime_config_manager(manager: RuntimeConfigManager | None) -> None:
    global _default_manager
    with _manager_lock:
        _default_manager = manager
