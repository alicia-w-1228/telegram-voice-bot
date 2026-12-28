"""Shared httpx.AsyncClient lifecycle for outbound HTTP calls.

Centralizes client creation and cleanup so that multiple modules
(opencode_client, whisper) share a profile-adaptive connection pool
with granular connect/write/pool timeouts.
"""

import logging

import httpx

from bot.config import ACTIVE_DEPLOYMENT_PROFILE

logger = logging.getLogger(__name__)


def _build_profile_limits() -> httpx.Limits:
    if ACTIVE_DEPLOYMENT_PROFILE.mode == "constrained_1c1g":
        return httpx.Limits(
            max_connections=10,
            max_keepalive_connections=5,
            keepalive_expiry=20.0,
        )
    max_conn = max(20, ACTIVE_DEPLOYMENT_PROFILE.bot_workers * 4)
    return httpx.Limits(
        max_connections=max_conn,
        max_keepalive_connections=max(10, max_conn // 2),
        keepalive_expiry=30.0,
    )


_client: httpx.AsyncClient | None = None


def get_client(timeout: float = 120.0) -> httpx.AsyncClient:
    """Return a shared httpx.AsyncClient, creating it lazily on first use."""
    global _client
    if _client is None or _client.is_closed:
        granular_timeout = httpx.Timeout(
            connect=10.0,
            read=timeout,
            write=30.0,
            pool=10.0,
        )
        _client = httpx.AsyncClient(
            timeout=granular_timeout,
            limits=_build_profile_limits(),
        )
    return _client


async def close_client() -> None:
    """Close the shared httpx.AsyncClient if it exists."""
    global _client
    if _client is not None and not _client.is_closed:
        await _client.aclose()
    _client = None
