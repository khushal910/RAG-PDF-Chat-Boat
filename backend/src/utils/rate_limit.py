import ipaddress
import logging

from fastapi import Request
from slowapi import Limiter

from src import config

logger = logging.getLogger(__name__)

_cached_raw_proxies: tuple[str, ...] | None = None
_cached_networks: tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...] = ()


def _get_trusted_networks() -> tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...]:
    global _cached_raw_proxies, _cached_networks
    raw = tuple(config.TRUSTED_PROXY_IPS or ())
    if raw == _cached_raw_proxies:
        return _cached_networks

    networks: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
    for entry in raw:
        try:
            networks.append(ipaddress.ip_network(entry.strip(), strict=False))
        except ValueError:
            logger.warning("Ignoring invalid TRUSTED_PROXY_IPS entry.")
    _cached_raw_proxies = raw
    _cached_networks = tuple(networks)
    return _cached_networks


def _parse_ip(value: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    try:
        return ipaddress.ip_address(value.strip())
    except ValueError:
        return None


def _is_trusted_ip(
    addr: ipaddress.IPv4Address | ipaddress.IPv6Address | None,
    networks: tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...],
) -> bool:
    if addr is None:
        return False
    return any(addr in net for net in networks)


def get_client_ip(request: Request) -> str:
    """Resolve client IP safely, trusting X-Forwarded-For only from configured proxy IPs/CIDRs."""
    direct_host = (request.client.host if request.client and request.client.host else "").strip()
    if not direct_host:
        return "unknown"

    networks = _get_trusted_networks()
    direct_addr = _parse_ip(direct_host)
    if not _is_trusted_ip(direct_addr, networks):
        return direct_host

    forwarded = request.headers.get("X-Forwarded-For", "")
    if not forwarded:
        return direct_host

    leftmost_valid: str | None = None
    for part in reversed(forwarded.split(",")):
        candidate_str = part.strip()
        if not candidate_str:
            continue
        candidate_addr = _parse_ip(candidate_str)
        if candidate_addr is None:
            continue
        leftmost_valid = str(candidate_addr)
        if not _is_trusted_ip(candidate_addr, networks):
            return str(candidate_addr)

    return leftmost_valid or direct_host


def get_rate_limit_key(request: Request) -> str:
    user_id = getattr(getattr(request, "state", None), "user_id", None)
    if user_id:
        return f"user:{user_id}"
    return get_client_ip(request)


limiter = Limiter(
    key_func=get_rate_limit_key,
    default_limits=[config.GLOBAL_RATE_LIMIT],
    storage_uri=config.RATE_LIMIT_STORAGE_URI,
    headers_enabled=True,
)
