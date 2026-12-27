import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from fastapi import HTTPException, Request, Response, status

from src.config import (
    ACCESS_COOKIE_NAME,
    ACCESS_TOKEN_EXPIRE_MINUTES,
    COOKIE_DOMAIN,
    COOKIE_SAMESITE,
    COOKIE_SECURE,
    JWT_ALGORITHM,
    JWT_SECRET_KEY,
    OTP_EXPIRE_MINUTES,
    OTP_HASH_SECRET,
    REFRESH_COOKIE_NAME,
    RESET_TOKEN_EXPIRE_MINUTES,
    SESSION_EXPIRE_DAYS,
)

_password_hasher = PasswordHasher(
    time_cost=2,
    memory_cost=65536,  # 64 MiB — safe on Render 512 MB free tier while staying OWASP-compliant
    parallelism=1,
)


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
    secret = OTP_HASH_SECRET or JWT_SECRET_KEY
    if not secret or len(secret) < 32:
        raise RuntimeError(
            "OTP_HASH_SECRET or JWT_SECRET_KEY must be set to at least 32 characters."
        )
    return secret


def hash_otp_code(email: str, otp_code: str) -> str:
    """Keyed HMAC-SHA256 bound to email so 6-digit OTPs resist offline brute force."""
    key = _require_otp_secret().encode("utf-8")
    message = f"{email.strip().lower()}:{otp_code.strip()}".encode("utf-8")
    return hmac.new(key, message, hashlib.sha256).hexdigest()


def verify_otp_hash(email: str, otp_code: str, expected_hash: str) -> bool:
    if not expected_hash or not otp_code:
        return False
    actual_hash = hash_otp_code(email, otp_code)
    return hmac.compare_digest(actual_hash, expected_hash)


def otp_expiry_from_now() -> datetime:
    return utc_now() + timedelta(minutes=OTP_EXPIRE_MINUTES)


def generate_reset_token() -> str:
    return secrets.token_urlsafe(32)


def reset_token_expiry_from_now() -> datetime:
    return utc_now() + timedelta(minutes=RESET_TOKEN_EXPIRE_MINUTES)


def _require_jwt_secret() -> str:
    if not JWT_SECRET_KEY or len(JWT_SECRET_KEY) < 32:
        raise RuntimeError(
            "JWT_SECRET_KEY must be set to a random string of at least 32 characters."
        )
    return JWT_SECRET_KEY


def create_access_token(user_id: str, email: str, session_id: str) -> str:
    now = utc_now()
    expires_at = now + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    payload: dict[str, Any] = {
        "sub": user_id,
        "email": email,
        "sid": session_id,
        "type": "access",
        "iat": int(now.timestamp()),
        "exp": int(expires_at.timestamp()),
    }
    return jwt.encode(payload, _require_jwt_secret(), algorithm=JWT_ALGORITHM)


def decode_access_token(token: str) -> dict[str, Any]:
    try:
        payload = jwt.decode(
            token,
            _require_jwt_secret(),
            algorithms=[JWT_ALGORITHM],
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

    cookie_token = request.cookies.get(ACCESS_COOKIE_NAME)
    if cookie_token:
        return cookie_token
    return None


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
    access_max_age = max(60, ACCESS_TOKEN_EXPIRE_MINUTES * 60)

    common_kwargs: dict[str, Any] = {
        "httponly": True,
        "secure": COOKIE_SECURE,
        "samesite": COOKIE_SAMESITE,
        "path": "/",
    }
    if COOKIE_DOMAIN:
        common_kwargs["domain"] = COOKIE_DOMAIN

    response.set_cookie(
        key=ACCESS_COOKIE_NAME,
        value=access_token,
        max_age=access_max_age,
        expires=access_max_age,
        **common_kwargs,
    )
    response.set_cookie(
        key=REFRESH_COOKIE_NAME,
        value=refresh_token,
        max_age=refresh_max_age,
        expires=refresh_max_age,
        **common_kwargs,
    )


def clear_auth_cookies(response: Response) -> None:
    common_kwargs: dict[str, Any] = {
        "httponly": True,
        "secure": COOKIE_SECURE,
        "samesite": COOKIE_SAMESITE,
        "path": "/",
    }
    if COOKIE_DOMAIN:
        common_kwargs["domain"] = COOKIE_DOMAIN

    response.delete_cookie(key=ACCESS_COOKIE_NAME, **common_kwargs)
    response.delete_cookie(key=REFRESH_COOKIE_NAME, **common_kwargs)


def session_expiry_from_now() -> datetime:
    return utc_now() + timedelta(days=SESSION_EXPIRE_DAYS)


def require_csrf_header(request: Request) -> None:
    """Lightweight CSRF defense for cookie-authenticated state-changing requests.
    Cross-origin browser requests cannot set custom headers without passing CORS preflight.
    """
    if request.method in {"GET", "HEAD", "OPTIONS"}:
        return
    # Allow pure Bearer-token clients (no cookies) to skip custom header requirement
    has_auth_cookie = bool(
        request.cookies.get(ACCESS_COOKIE_NAME) or request.cookies.get(REFRESH_COOKIE_NAME)
    )
    if not has_auth_cookie:
        return
    if request.headers.get("X-Requested-With", "").strip().lower() not in {"fetch", "xmlhttprequest"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Missing CSRF protection header.",
        )
