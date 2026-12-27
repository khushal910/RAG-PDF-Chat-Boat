import logging
import uuid
from datetime import timedelta, timezone

from fastapi import HTTPException, Request, Response, status
from pymongo.errors import DuplicateKeyError, PyMongoError

from src.config import (
    OTP_EXPIRE_MINUTES,
    OTP_MAX_ATTEMPTS,
    OTP_MAX_SENDS_PER_HOUR,
    OTP_RESEND_COOLDOWN_SECONDS,
    REFRESH_COOKIE_NAME,
    RESET_TOKEN_EXPIRE_MINUTES,
    SESSION_EXPIRE_DAYS,
)
from src.service.email_service import EmailServiceError, send_password_reset_otp_email
from src.utils.mongo_db import (
    consume_password_reset_otp,
    consume_password_reset_token,
    count_recent_otps,
    create_password_reset_otp,
    create_password_reset_token,
    create_session,
    create_user,
    delete_password_reset_otp,
    get_active_password_reset_otp,
    get_latest_otp,
    get_session_by_refresh_hash,
    get_user_by_email,
    get_user_by_id,
    increment_otp_attempts,
    revoke_all_user_sessions,
    revoke_session,
    rotate_session_refresh_token,
    update_user_password_hash,
    update_user_profile,
)
from src.utils.security import (
    clear_auth_cookies,
    create_access_token,
    generate_otp_code,
    generate_refresh_token,
    generate_reset_token,
    hash_otp_code,
    hash_password,
    hash_token,
    needs_password_rehash,
    otp_expiry_from_now,
    reset_token_expiry_from_now,
    session_expiry_from_now,
    set_auth_cookies,
    utc_now,
    verify_otp_hash,
    verify_password,
)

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


def update_profile_controller(current_user: dict, name: str) -> dict:
    clean_name = " ".join((name or "").strip().split())
    if len(clean_name) < 2 or len(clean_name) > 80:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Name must be between 2 and 80 characters.",
        )

    try:
        updated_user = update_user_profile(current_user["user_id"], clean_name)
    except PyMongoError as exc:
        logger.error("Update profile DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable. Please try again.",
        ) from exc

    if not updated_user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Account not found.",
        )

    return {"user": updated_user, "message": "Profile updated successfully."}


# ---------- Forgot Password (Email OTP via Brevo) ----------

_GENERIC_OTP_SENT_RESPONSE = {
    "message": "If an account exists for this email, we sent a 6-digit verification code.",
    "expires_in_minutes": OTP_EXPIRE_MINUTES,
    "resend_cooldown_seconds": OTP_RESEND_COOLDOWN_SECONDS,
}


def forgot_password_controller(request: Request, email: str) -> dict:
    clean_email = email.strip().lower()
    now = utc_now()

    try:
        user = get_user_by_email(clean_email)
        # Anti-enumeration: always return the same response if account does not exist
        if not user:
            return dict(_GENERIC_OTP_SENT_RESPONSE)

        latest = get_latest_otp(clean_email)
        if latest and latest.get("created_at"):
            created_at = latest["created_at"]
            if created_at.tzinfo is None:
                created_at = created_at.replace(tzinfo=timezone.utc)
            if (now - created_at).total_seconds() < OTP_RESEND_COOLDOWN_SECONDS:
                return dict(_GENERIC_OTP_SENT_RESPONSE)

        recent_count = count_recent_otps(clean_email, now - timedelta(hours=1))
        if recent_count >= OTP_MAX_SENDS_PER_HOUR:
            return dict(_GENERIC_OTP_SENT_RESPONSE)

        otp_id = str(uuid.uuid4())
        otp_code = generate_otp_code()
        otp_hash = hash_otp_code(clean_email, otp_code)
        create_password_reset_otp(
            otp_id=otp_id,
            user_id=user["user_id"],
            email=clean_email,
            otp_hash=otp_hash,
            expires_at=otp_expiry_from_now(),
            ip_address=_client_ip(request),
        )
    except RuntimeError as exc:
        logger.error("Forgot password config error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Password reset service is misconfigured.",
        ) from exc
    except PyMongoError as exc:
        logger.error("Forgot password DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable. Please try again.",
        ) from exc

    try:
        send_password_reset_otp_email(clean_email, user.get("name", ""), otp_code)
    except RuntimeError as exc:
        delete_password_reset_otp(otp_id)
        logger.error("Email service config error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Email service is not configured on the server.",
        ) from exc
    except EmailServiceError as exc:
        delete_password_reset_otp(otp_id)
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc

    return dict(_GENERIC_OTP_SENT_RESPONSE)


def verify_reset_otp_controller(email: str, otp: str) -> dict:
    clean_email = email.strip().lower()
    clean_otp = otp.strip()

    try:
        otp_doc = get_active_password_reset_otp(clean_email)
        if not otp_doc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid or expired verification code.",
            )

        expires_at = otp_doc["expires_at"]
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=timezone.utc)
        if expires_at <= utc_now():
            consume_password_reset_otp(otp_doc["otp_id"])
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Verification code has expired. Please request a new one.",
            )

        if int(otp_doc.get("attempts", 0)) >= OTP_MAX_ATTEMPTS:
            consume_password_reset_otp(otp_doc["otp_id"])
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Too many incorrect attempts. Please request a new code.",
            )

        is_valid = verify_otp_hash(clean_email, clean_otp, otp_doc.get("otp_hash", ""))
        if not is_valid:
            attempts = increment_otp_attempts(otp_doc["otp_id"], OTP_MAX_ATTEMPTS)
            remaining = max(0, OTP_MAX_ATTEMPTS - attempts)
            if remaining == 0:
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Too many incorrect attempts. Please request a new code.",
                )
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid verification code. {remaining} attempt{'s' if remaining != 1 else ''} remaining.",
            )

        consumed = consume_password_reset_otp(otp_doc["otp_id"])
        if not consumed:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Verification code has already been used. Please request a new one.",
            )

        reset_token = generate_reset_token()
        create_password_reset_token(
            user_id=consumed["user_id"],
            token_hash=hash_token(reset_token),
            expires_at=reset_token_expiry_from_now(),
        )
        return {
            "reset_token": reset_token,
            "expires_in_minutes": RESET_TOKEN_EXPIRE_MINUTES,
        }
    except HTTPException:
        raise
    except RuntimeError as exc:
        logger.error("Verify OTP config error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Password reset service is misconfigured.",
        ) from exc
    except PyMongoError as exc:
        logger.error("Verify OTP DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable. Please try again.",
        ) from exc


def reset_password_controller(response: Response, reset_token: str, new_password: str) -> dict:
    clean_token = (reset_token or "").strip()
    if not clean_token:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Reset token is required.",
        )

    try:
        token_doc = consume_password_reset_token(hash_token(clean_token), utc_now())
        if not token_doc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Reset session is invalid or expired. Please start again.",
            )

        user_id = token_doc["user_id"]
        user = get_user_by_id(user_id)
        if not user:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Account not found.",
            )

        update_user_password_hash(user_id, hash_password(new_password))
        # Immediately invalidate all existing 7-day sessions after a password reset
        revoke_all_user_sessions(user_id)
        clear_auth_cookies(response)
        return {
            "message": "Password reset successfully. Please sign in with your new password."
        }
    except HTTPException:
        raise
    except PyMongoError as exc:
        logger.error("Reset password DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable. Please try again.",
        ) from exc
