import hashlib
import hmac
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urlsplit

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from fastapi import HTTPException, Request, Response, status

from src import config

_password_hasher = PasswordHasher(
    time_cost=2,
    memory_cost=65536,  # 64 MiB — safe on Render 512 MB free tier while staying OWASP-compliant
    parallelism=1,
)

_HEX64_RE = re.compile(r"^[0-9a-fA-F]{64}$")


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def hash_password(plain_password: str) -> str:
    return _password_hasher.hash(plain_password)


def verify_password(plain_password: str, password_hash: str) -> bool:
    try:
        return _password_hasher.verify(password_hash, plain_password)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def needs_password_rehash(password_hash: str) -> bool:
    try:
        return _password_hasher.check_needs_rehash(password_hash)
    except Exception:
        return False


def generate_refresh_token() -> str:
    return secrets.token_urlsafe(48)


def hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def generate_otp_code() -> str:
    """Cryptographically secure 6-digit numeric OTP."""
    return f"{secrets.randbelow(1_000_000):06d}"


def _require_otp_secret() -> str:
    secret = (config.OTP_HASH_SECRET or "").strip()
    if not secret or len(secret) < 32:
        raise RuntimeError("OTP_HASH_SECRET must be set to at least 32 characters.")
    if config.IS_PRODUCTION and secret == config.JWT_SECRET_KEY:
        raise RuntimeError("OTP_HASH_SECRET must be distinct from JWT_SECRET_KEY.")
    return secret


def hash_otp_code(
    email: str,
    otp_code: str,
    purpose: str = "password_reset",
    user_id: str = "",
    otp_id: str = "",
) -> str:
    """Keyed HMAC-SHA256 bound to purpose, user, OTP ID, and email."""
    key = _require_otp_secret().encode("utf-8")
    message = (
        f"{purpose}:{user_id}:{otp_id}:{email.strip().lower()}:{otp_code.strip()}"
    ).encode("utf-8")
    return hmac.new(key, message, hashlib.sha256).hexdigest()


def verify_otp_hash(
    email: str,
    otp_code: str,
    expected_hash: str,
    purpose: str = "password_reset",
    user_id: str = "",
    otp_id: str = "",
) -> bool:
    if (
        not isinstance(expected_hash, str)
        or len(expected_hash) != 64
        or not expected_hash.isascii()
        or not _HEX64_RE.fullmatch(expected_hash)
    ):
        return False
    if not isinstance(otp_code, str) or not otp_code.strip():
        return False
    actual_hash = hash_otp_code(
        email,
        otp_code,
        purpose=purpose,
        user_id=user_id,
        otp_id=otp_id,
    )
    return hmac.compare_digest(actual_hash, expected_hash)


def otp_expiry_from_now() -> datetime:
    return utc_now() + timedelta(minutes=config.OTP_EXPIRE_MINUTES)


def generate_reset_token() -> str:
    return secrets.token_urlsafe(32)


def reset_token_expiry_from_now() -> datetime:
    return utc_now() + timedelta(minutes=config.RESET_TOKEN_EXPIRE_MINUTES)


def _require_jwt_secret() -> str:
    if not config.JWT_SECRET_KEY or len(config.JWT_SECRET_KEY) < 32:
        raise RuntimeError(
            "JWT_SECRET_KEY must be set to a random string of at least 32 characters."
        )
    return config.JWT_SECRET_KEY


def create_access_token(user_id: str, email: str, session_id: str) -> str:
    now = utc_now()
    expires_at = now + timedelta(minutes=config.ACCESS_TOKEN_EXPIRE_MINUTES)
    payload: dict[str, Any] = {
        "sub": user_id,
        "email": email,
        "sid": session_id,
        "type": "access",
        "iat": int(now.timestamp()),
        "exp": int(expires_at.timestamp()),
    }
    return jwt.encode(payload, _require_jwt_secret(), algorithm=config.JWT_ALGORITHM)


def decode_access_token(token: str) -> dict[str, Any]:
    try:
        payload = jwt.decode(
            token,
            _require_jwt_secret(),
            algorithms=[config.JWT_ALGORITHM],
            options={"require": ["sub", "sid", "exp", "type"]},
        )
    except jwt.ExpiredSignatureError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Access token expired.",
        ) from exc
    except jwt.InvalidTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid access token.",
        ) from exc

    if payload.get("type") != "access":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token type.",
        )
    return payload


def extract_access_token(request: Request) -> str | None:
    auth_header = request.headers.get("Authorization", "")
    if auth_header.lower().startswith("bearer "):
        token = auth_header[7:].strip()
        if token:
            return token

    cookie_token = request.cookies.get(config.ACCESS_COOKIE_NAME)
    if cookie_token:
        return cookie_token
    return None


def _cookie_common_kwargs() -> dict[str, Any]:
    common_kwargs: dict[str, Any] = {
        "httponly": True,
        "secure": config.COOKIE_SECURE,
        "samesite": config.COOKIE_SAMESITE,
        "path": "/",
    }
    if config.COOKIE_DOMAIN:
        common_kwargs["domain"] = config.COOKIE_DOMAIN
    return common_kwargs


def set_auth_cookies(
    response: Response,
    access_token: str,
    refresh_token: str,
    refresh_expires_at: datetime,
) -> None:
    now = utc_now()
    if refresh_expires_at.tzinfo is None:
        refresh_expires_at = refresh_expires_at.replace(tzinfo=timezone.utc)
    refresh_max_age = max(0, int((refresh_expires_at - now).total_seconds()))
    access_max_age = max(60, config.ACCESS_TOKEN_EXPIRE_MINUTES * 60)
    common_kwargs = _cookie_common_kwargs()

    response.set_cookie(
        key=config.ACCESS_COOKIE_NAME,
        value=access_token,
        max_age=access_max_age,
        expires=access_max_age,
        **common_kwargs,
    )
    response.set_cookie(
        key=config.REFRESH_COOKIE_NAME,
        value=refresh_token,
        max_age=refresh_max_age,
        expires=refresh_max_age,
        **common_kwargs,
    )


def clear_auth_cookies(response: Response) -> None:
    common_kwargs = _cookie_common_kwargs()
    response.delete_cookie(key=config.ACCESS_COOKIE_NAME, **common_kwargs)
    response.delete_cookie(key=config.REFRESH_COOKIE_NAME, **common_kwargs)


def session_expiry_from_now() -> datetime:
    return utc_now() + timedelta(days=config.SESSION_EXPIRE_DAYS)


def _is_allowed_origin(origin_value: str) -> bool:
    candidate = (origin_value or "").strip().rstrip("/")
    if not candidate or candidate.lower() == "null":
        return False
    allowed = {o.strip().rstrip("/") for o in config.ALLOWED_ORIGINS if o and o.strip() != "*"}
    if candidate in allowed:
        return True
    regex = config.ALLOWED_ORIGIN_REGEX
    if regex and config.validate_allowed_origin_regex(regex):
        try:
            if re.fullmatch(regex, candidate):
                return True
        except re.error:
            return False
    return False


def require_csrf_header(request: Request) -> None:
    """CSRF defense combining Origin/Referer validation and custom header checks.

    - Mutating requests carrying Origin or Referer must match ALLOWED_ORIGINS / validated regex.
    - Cookie-authenticated or browser-originated mutations require X-Requested-With.
    - Non-browser Bearer-only clients with neither cookies nor Origin/Referer are allowed.
    """
    if request.method not in {"POST", "PUT", "PATCH", "DELETE"}:
        return

    origin = request.headers.get("Origin")
    referer = request.headers.get("Referer")

    if origin is not None:
        if not _is_allowed_origin(origin):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Invalid request origin.",
            )
    elif referer is not None:
        parsed = urlsplit(referer)
        if not parsed.scheme or not parsed.netloc:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Invalid request origin.",
            )
        referer_origin = f"{parsed.scheme}://{parsed.netloc}"
        if not _is_allowed_origin(referer_origin):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Invalid request origin.",
            )

    has_auth_cookie = bool(
        request.cookies.get(config.ACCESS_COOKIE_NAME)
        or request.cookies.get(config.REFRESH_COOKIE_NAME)
    )
    has_browser_origin = (origin is not None) or (referer is not None)

    if not (has_auth_cookie or has_browser_origin):
        return

    if request.headers.get("X-Requested-With", "").strip().lower() not in {"fetch", "xmlhttprequest"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Missing CSRF protection header.",
        )
