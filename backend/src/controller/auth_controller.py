import logging
import uuid
from datetime import timezone

from fastapi import HTTPException, Request, Response, status
from pymongo.errors import DuplicateKeyError, PyMongoError

from src.config import SESSION_EXPIRE_DAYS
from src.utils.mongo_db import (
    create_session,
    create_user,
    get_session_by_refresh_hash,
    get_user_by_email,
    get_user_by_id,
    revoke_all_user_sessions,
    revoke_session,
    rotate_session_refresh_token,
    update_user_password_hash,
)
from src.utils.security import (
    clear_auth_cookies,
    create_access_token,
    generate_refresh_token,
    hash_password,
    hash_token,
    needs_password_rehash,
    session_expiry_from_now,
    set_auth_cookies,
    utc_now,
    verify_password,
)
from src.config import REFRESH_COOKIE_NAME

logger = logging.getLogger(__name__)


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("X-Forwarded-For", "")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else ""


def _issue_session_and_cookies(request: Request, response: Response, user: dict) -> dict:
    session_id = str(uuid.uuid4())
    refresh_token = generate_refresh_token()
    refresh_hash = hash_token(refresh_token)
    expires_at = session_expiry_from_now()

    create_session(
        session_id=session_id,
        user_id=user["user_id"],
        refresh_token_hash=refresh_hash,
        expires_at=expires_at,
        user_agent=request.headers.get("User-Agent", ""),
        ip_address=_client_ip(request),
    )

    access_token = create_access_token(
        user_id=user["user_id"],
        email=user["email"],
        session_id=session_id,
    )
    set_auth_cookies(response, access_token, refresh_token, expires_at)

    return {
        "user": {
            "user_id": user["user_id"],
            "email": user["email"],
            "name": user.get("name", ""),
            "created_at": user.get("created_at"),
        },
        "access_token": access_token,
        "refresh_token": refresh_token,
        "token_type": "bearer",
        "session_expires_in_days": SESSION_EXPIRE_DAYS,
    }


def register_controller(request: Request, response: Response, name: str, email: str, password: str) -> dict:
    clean_email = email.strip().lower()
    clean_name = name.strip()

    try:
        if get_user_by_email(clean_email):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="An account with this email already exists.",
            )

        user_id = str(uuid.uuid4())
        password_hash = hash_password(password)
        user = create_user(
            user_id=user_id,
            email=clean_email,
            name=clean_name,
            password_hash=password_hash,
        )
        return _issue_session_and_cookies(request, response, user)
    except HTTPException:
        raise
    except DuplicateKeyError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists.",
        ) from exc
    except RuntimeError as exc:
        logger.error("Registration config error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Authentication service is misconfigured.",
        ) from exc
    except PyMongoError as exc:
        logger.error("Registration DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable. Please try again.",
        ) from exc


def login_controller(request: Request, response: Response, email: str, password: str) -> dict:
    clean_email = email.strip().lower()

    try:
        user_record = get_user_by_email(clean_email)
        if not user_record or not verify_password(password, user_record.get("password_hash", "")):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid email or password.",
            )

        if needs_password_rehash(user_record["password_hash"]):
            update_user_password_hash(user_record["user_id"], hash_password(password))

        user_public = get_user_by_id(user_record["user_id"])
        if not user_public:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid email or password.",
            )
        return _issue_session_and_cookies(request, response, user_public)
    except HTTPException:
        raise
    except RuntimeError as exc:
        logger.error("Login config error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Authentication service is misconfigured.",
        ) from exc
    except PyMongoError as exc:
        logger.error("Login DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable. Please try again.",
        ) from exc


def refresh_controller(
    request: Request,
    response: Response,
    body_refresh_token: str | None = None,
) -> dict:
    clean_body_token = (body_refresh_token or "").strip()
    raw_refresh = clean_body_token or request.cookies.get(REFRESH_COOKIE_NAME)
    if not raw_refresh:
        clear_auth_cookies(response)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="No active session. Please sign in.",
        )

    try:
        token_hash = hash_token(raw_refresh)
        session = get_session_by_refresh_hash(token_hash)

        if not session or session.get("revoked"):
            clear_auth_cookies(response)
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Session is invalid or revoked. Please sign in again.",
            )

        expires_at = session["expires_at"]
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=timezone.utc)
        if expires_at <= utc_now():
            revoke_session(session["session_id"])
            clear_auth_cookies(response)
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Session expired. Please sign in again.",
            )

        user = get_user_by_id(session["user_id"])
        if not user:
            revoke_session(session["session_id"])
            clear_auth_cookies(response)
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Account not found. Please sign in again.",
            )

        # Rotate refresh token while keeping the fixed 7-day session expiration window
        new_refresh_token = generate_refresh_token()
        rotated = rotate_session_refresh_token(session["session_id"], hash_token(new_refresh_token))
        if not rotated:
            clear_auth_cookies(response)
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Session could not be refreshed. Please sign in again.",
            )

        new_access_token = create_access_token(
            user_id=user["user_id"],
            email=user["email"],
            session_id=session["session_id"],
        )
        set_auth_cookies(response, new_access_token, new_refresh_token, expires_at)

        return {
            "user": user,
            "access_token": new_access_token,
            "refresh_token": new_refresh_token,
            "token_type": "bearer",
        }
    except HTTPException:
        raise
    except PyMongoError as exc:
        logger.error("Refresh DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable.",
        ) from exc


def logout_controller(
    request: Request,
    response: Response,
    body_refresh_token: str | None = None,
) -> dict:
    clean_body_token = (body_refresh_token or "").strip()
    raw_refresh = clean_body_token or request.cookies.get(REFRESH_COOKIE_NAME)
    if raw_refresh:
        try:
            session = get_session_by_refresh_hash(hash_token(raw_refresh))
            if session:
                revoke_session(session["session_id"])
        except Exception as exc:
            logger.warning("Failed to revoke session during logout: %s", exc)

    clear_auth_cookies(response)
    return {"message": "Signed out successfully."}


def logout_all_controller(response: Response, current_user: dict) -> dict:
    try:
        count = revoke_all_user_sessions(current_user["user_id"])
    except PyMongoError as exc:
        logger.error("Logout-all DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Could not revoke sessions right now.",
        ) from exc

    clear_auth_cookies(response)
    return {"message": "Signed out from all devices.", "revoked_sessions": count}
