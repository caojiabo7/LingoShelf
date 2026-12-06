"""安全防护工具集：SSRF 目标地址校验、轻量滑动窗口限流与 CSV 公式注入转义。"""

from __future__ import annotations

import ipaddress
import socket
import threading
import time
from collections import defaultdict, deque
from urllib.parse import urlparse

from fastapi import HTTPException, Request, status

from backend import config


def _is_forbidden_ip(ip_str: str) -> bool:
    """判断 IP 是否属于回环、内网、保留或云元数据等敏感地址段。"""
    try:
        ip = ipaddress.ip_address(ip_str)
    except ValueError:
        return True
    return (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def validate_llm_base_url(base_url: str) -> str:
    """
    校验用户自定义的大模型 Base URL：
    - 强制仅允许 http / https 协议；
    - 当 LINGOSHELF_ALLOW_PRIVATE_LLM=false（公网部署推荐）时，拒绝 localhost 及一切私有/保留/元数据 IP，防止 SSRF。
    """
    cleaned = (base_url or "").strip()
    if not cleaned:
        return ""
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("大模型 Base URL 必须为合法的 http:// 或 https:// 地址")

    if not config.ALLOW_PRIVATE_LLM:
        host = parsed.hostname.strip().lower()
        if host in ("localhost", "ip6-localhost") or host.endswith(".local"):
            raise ValueError("公网部署模式下禁止访问本地/内网大模型地址")
        try:
            infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80))
        except socket.gaierror as exc:
            raise ValueError(f"无法解析目标域名：{host}") from exc
        for info in infos:
            ip_str = info[4][0]
            if _is_forbidden_ip(ip_str):
                raise ValueError("公网部署模式下禁止向私有网段或云元数据地址发起请求")

    return cleaned


def sanitize_csv_cell(value: object) -> str:
    """防止 Excel 打开导出的 CSV 时触发公式注入（Formula Injection）。"""
    text = str(value if value is not None else "")
    if text and text[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + text
    return text


class InMemoryRateLimiter:
    """轻量线程安全滑动窗口限流器（零外部 Redis 依赖）。"""

    def __init__(self) -> None:
        self._buckets: dict[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def check(self, key: str, max_requests: int, window_seconds: int) -> None:
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            q = self._buckets[key]
            while q and q[0] < cutoff:
                q.popleft()
            if len(q) >= max_requests:
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="请求过于频繁，请稍后再试",
                )
            q.append(now)

    def clear(self) -> None:
        with self._lock:
            self._buckets.clear()


rate_limiter = InMemoryRateLimiter()


def get_client_ip(request: Request) -> str:
    """提取客户端 IP（用于限流键与本机管理接口校验）。"""
    return (request.client.host if request.client else "") or "unknown"
