import logging
from datetime import timezone
from typing import Any

from fastapi import Depends, HTTPException, Request, status
from pymongo.errors import PyMongoError

from src.utils.mongo_db import get_session_by_id, get_user_by_id
from src.utils.security import decode_access_token, extract_access_token, utc_now

logger = logging.getLogger(__name__)


def get_current_user(request: Request) -> dict[str, Any]:
    token = extract_access_token(request)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required.",
        )

    payload = decode_access_token(token)
    user_id = str(payload.get("sub") or "")
    session_id = str(payload.get("sid") or "")

    if not user_id or not session_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication token.",
        )

    try:
        session = get_session_by_id(session_id)
    except RuntimeError as exc:
        logger.error("Auth dependency config error: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Authentication service is misconfigured.",
        ) from exc
    except PyMongoError as exc:
        logger.error("Auth dependency DB error: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable.",
        ) from exc

    if not session or session.get("revoked") or session.get("user_id") != user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session is invalid or has been revoked.",
        )

    expires_at = session.get("expires_at")
    if expires_at is not None:
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=timezone.utc)
        if expires_at <= utc_now():
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Session expired. Please sign in again.",
            )

    try:
        user = get_user_by_id(user_id)
    except PyMongoError as exc:
        logger.error("Auth user lookup DB error: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable.",
        ) from exc

    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User account not found.",
        )

    request.state.user_id = user_id
    return {**user, "session_id": session_id}


CurrentUser = Depends(get_current_user)
