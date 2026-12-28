import logging
import secrets
import uuid
from datetime import timezone

from fastapi import HTTPException, Request, Response, status
from pymongo.errors import DuplicateKeyError, PyMongoError

from src import config
from src.service.email_service import EmailServiceError, send_password_reset_otp_email
from src.utils.mongo_db import (
    check_and_record_otp_send,
    check_login_lockout,
    clear_login_attempts,
    consume_password_reset_otp,
    consume_password_reset_token,
    create_password_reset_otp,
    create_password_reset_token,
    create_session,
    create_user,
    delete_password_reset_otp,
    get_active_password_reset_otp,
    get_session_by_refresh_hash,
    get_user_by_email,
    get_user_by_id,
    increment_otp_attempts,
    invalidate_other_password_reset_otps,
    record_failed_login,
    revoke_all_user_sessions,
    revoke_session,
    rotate_session_refresh_token_atomic,
    update_user_password_hash,
    update_user_profile,
)
from src.utils.rate_limit import get_client_ip
from src.utils.security import (
    clear_auth_cookies,
    create_access_token,
    decode_access_token,
    extract_access_token,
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
from src.utils.turnstile import verify_turnstile_token
from src.utils.validation import (
    is_disposable_email,
    normalize_and_validate_name,
    validate_email_normalized,
)

logger = logging.getLogger(__name__)

# Precomputed Argon2id hash used to equalize password verification timing for unknown emails
_DUMMY_PASSWORD_HASH = hash_password(secrets.token_urlsafe(32))

_INVALID_OTP_DETAIL = "Invalid or expired verification code."


def _check_bot_protection(request: Request, website: str, turnstile_token: str) -> None:
    if (website or "").strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid submission.",
        )

    ok, _reason = verify_turnstile_token(turnstile_token, get_client_ip(request))
    if not ok:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Security verification failed. Please try again.",
        )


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
        ip_address=get_client_ip(request),
    )

    access_token = create_access_token(
        user_id=user["user_id"],
        email=user["email"],
        session_id=session_id,
    )
    set_auth_cookies(response, access_token, refresh_token, expires_at)

    payload: dict = {
        "user": {
            "user_id": user["user_id"],
            "email": user["email"],
            "name": user.get("name", ""),
            "created_at": user.get("created_at"),
        },
        "session_expires_in_days": config.SESSION_EXPIRE_DAYS,
    }
    if config.ALLOW_BODY_TOKENS:
        payload["access_token"] = access_token
        payload["refresh_token"] = refresh_token
        payload["token_type"] = "bearer"
    return payload


def register_controller(
    request: Request,
    response: Response,
    name: str,
    email: str,
    password: str,
    website: str = "",
    turnstile_token: str = "",
) -> dict:
    _check_bot_protection(request, website, turnstile_token)

    try:
        clean_email = validate_email_normalized(email)
        clean_name = normalize_and_validate_name(name)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc

    if is_disposable_email(clean_email):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please use a permanent email address.",
        )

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
        logger.error("Registration config error: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Authentication service is misconfigured.",
        ) from exc
    except PyMongoError as exc:
        logger.error("Registration DB error: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable. Please try again.",
        ) from exc


def login_controller(
    request: Request,
    response: Response,
    email: str,
    password: str,
    website: str = "",
    turnstile_token: str = "",
) -> dict:
    _check_bot_protection(request, website, turnstile_token)

    try:
        clean_email = validate_email_normalized(email)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password.",
        ) from exc

    try:
        retry_after = check_login_lockout(clean_email)
        if retry_after > 0:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Too many failed sign-in attempts. Please try again later.",
                headers={"Retry-After": str(retry_after)},
            )

        user_record = get_user_by_email(clean_email)
        if not user_record:
            verify_password(password, _DUMMY_PASSWORD_HASH)
            lockout_seconds = record_failed_login(
                clean_email,
                config.LOGIN_MAX_FAILED_ATTEMPTS,
                config.LOGIN_LOCKOUT_SECONDS,
            )
            if lockout_seconds > 0:
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Too many failed sign-in attempts. Please try again later.",
                    headers={"Retry-After": str(lockout_seconds)},
                )
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid email or password.",
            )

        if not verify_password(password, user_record.get("password_hash", "")):
            lockout_seconds = record_failed_login(
                clean_email,
                config.LOGIN_MAX_FAILED_ATTEMPTS,
                config.LOGIN_LOCKOUT_SECONDS,
            )
            if lockout_seconds > 0:
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Too many failed sign-in attempts. Please try again later.",
                    headers={"Retry-After": str(lockout_seconds)},
                )
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid email or password.",
            )

        clear_login_attempts(clean_email)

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
        logger.error("Login config error: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Authentication service is misconfigured.",
        ) from exc
    except PyMongoError as exc:
        logger.error("Login DB error: %s", type(exc).__name__)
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
    raw_refresh = clean_body_token or request.cookies.get(config.REFRESH_COOKIE_NAME)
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

        # Atomic compare-and-swap rotation with replay detection
        new_refresh_token = generate_refresh_token()
        rotation_result = rotate_session_refresh_token_atomic(
            session["session_id"],
            token_hash,
            hash_token(new_refresh_token),
        )
        if rotation_result == "replay":
            clear_auth_cookies(response)
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Session expired. Please sign in again.",
            )
        if rotation_result != "rotated":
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

        payload: dict = {"user": user}
        if config.ALLOW_BODY_TOKENS:
            payload["access_token"] = new_access_token
            payload["refresh_token"] = new_refresh_token
            payload["token_type"] = "bearer"
        return payload
    except HTTPException:
        raise
    except PyMongoError as exc:
        logger.error("Refresh DB error: %s", type(exc).__name__)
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
    raw_refresh = clean_body_token or request.cookies.get(config.REFRESH_COOKIE_NAME)
    revoked = False

    if raw_refresh:
        try:
            session = get_session_by_refresh_hash(hash_token(raw_refresh))
            if session:
                revoke_session(session["session_id"])
                revoked = True
        except Exception as exc:
            logger.warning("Failed to revoke session during logout: %s", type(exc).__name__)

    if not revoked:
        raw_access = extract_access_token(request)
        if raw_access:
            try:
                claims = decode_access_token(raw_access)
                sid = str(claims.get("sid") or "")
                user_id = str(claims.get("sub") or "")
                if sid and user_id:
                    revoke_session(sid, user_id=user_id)
            except Exception:
                pass

    clear_auth_cookies(response)
    return {"message": "Signed out successfully."}


def logout_all_controller(response: Response, current_user: dict) -> dict:
    try:
        count = revoke_all_user_sessions(current_user["user_id"])
    except PyMongoError as exc:
        logger.error("Logout-all DB error: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Could not revoke sessions right now.",
        ) from exc

    clear_auth_cookies(response)
    return {"message": "Signed out from all devices.", "revoked_sessions": count}


def update_profile_controller(current_user: dict, name: str) -> dict:
    try:
        clean_name = normalize_and_validate_name(name)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc

    try:
        updated_user = update_user_profile(current_user["user_id"], clean_name)
    except PyMongoError as exc:
        logger.error("Update profile DB error: %s", type(exc).__name__)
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

def _generic_otp_sent_response() -> dict:
    return {
        "message": "If an account exists for this email, we sent a 6-digit verification code.",
        "expires_in_minutes": config.OTP_EXPIRE_MINUTES,
        "resend_cooldown_seconds": config.OTP_RESEND_COOLDOWN_SECONDS,
    }


def forgot_password_controller(
    request: Request,
    email: str,
    website: str = "",
    turnstile_token: str = "",
) -> dict:
    _check_bot_protection(request, website, turnstile_token)

    try:
        clean_email = validate_email_normalized(email)
    except ValueError:
        return _generic_otp_sent_response()

    otp_id: str | None = None
    otp_code: str | None = None
    user_name = ""

    try:
        allowed, _retry_after = check_and_record_otp_send(
            clean_email,
            config.OTP_RESEND_COOLDOWN_SECONDS,
            config.OTP_MAX_SENDS_PER_HOUR,
        )
        if not allowed:
            return _generic_otp_sent_response()

        user = get_user_by_email(clean_email)
        # Anti-enumeration: always return the same response if account does not exist
        if not user:
            return _generic_otp_sent_response()

        user_name = user.get("name", "")
        otp_id = str(uuid.uuid4())
        otp_code = generate_otp_code()
        otp_hash = hash_otp_code(
            clean_email,
            otp_code,
            purpose="password_reset",
            user_id=user["user_id"],
            otp_id=otp_id,
        )
        create_password_reset_otp(
            email=clean_email,
            user_id=user["user_id"],
            otp_hash=otp_hash,
            expires_at=otp_expiry_from_now(),
            ip_address=get_client_ip(request),
            otp_id=otp_id,
            invalidate_previous=False,
        )
    except RuntimeError as exc:
        logger.error("Forgot password config error: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Password reset service is misconfigured.",
        ) from exc
    except PyMongoError as exc:
        logger.error("Forgot password DB error: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable. Please try again.",
        ) from exc

    try:
        send_password_reset_otp_email(clean_email, user_name, otp_code)
    except (RuntimeError, EmailServiceError) as exc:
        delete_password_reset_otp(otp_id)
        logger.error("Password reset email delivery failed: %s", type(exc).__name__)
        return _generic_otp_sent_response()
    except Exception as exc:
        delete_password_reset_otp(otp_id)
        logger.error("Unexpected password reset email error: %s", type(exc).__name__)
        return _generic_otp_sent_response()

    try:
        invalidate_other_password_reset_otps(clean_email, otp_id)
    except PyMongoError as exc:
        logger.warning("Failed to invalidate prior OTPs: %s", type(exc).__name__)

    return _generic_otp_sent_response()


def verify_reset_otp_controller(email: str, otp: str) -> dict:
    try:
        clean_email = validate_email_normalized(email)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=_INVALID_OTP_DETAIL,
        ) from exc

    clean_otp = (otp or "").strip()

    try:
        otp_doc = get_active_password_reset_otp(clean_email)
        if not otp_doc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=_INVALID_OTP_DETAIL,
            )

        expires_at = otp_doc["expires_at"]
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=timezone.utc)
        if expires_at <= utc_now():
            consume_password_reset_otp(otp_doc["otp_id"])
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=_INVALID_OTP_DETAIL,
            )

        # Atomically increment attempt counter BEFORE verifying hash to prevent race/brute-force
        updated_doc = increment_otp_attempts(otp_doc["otp_id"], config.OTP_MAX_ATTEMPTS)
        if not updated_doc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=_INVALID_OTP_DETAIL,
            )

        expected_hash = updated_doc.get("otp_hash", otp_doc.get("otp_hash", ""))
        is_valid = verify_otp_hash(
            clean_email,
            clean_otp,
            expected_hash,
            purpose="password_reset",
            user_id=otp_doc.get("user_id", ""),
            otp_id=otp_doc["otp_id"],
        )
        if not is_valid:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=_INVALID_OTP_DETAIL,
            )

        consumed = consume_password_reset_otp(
            otp_doc["otp_id"],
            max_attempts=config.OTP_MAX_ATTEMPTS,
        )
        if not consumed:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=_INVALID_OTP_DETAIL,
            )

        reset_token = generate_reset_token()
        create_password_reset_token(
            user_id=consumed["user_id"],
            token_hash=hash_token(reset_token),
            expires_at=reset_token_expiry_from_now(),
        )
        return {
            "reset_token": reset_token,
            "expires_in_minutes": config.RESET_TOKEN_EXPIRE_MINUTES,
        }
    except HTTPException:
        raise
    except RuntimeError as exc:
        logger.error("Verify OTP config error: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Password reset service is misconfigured.",
        ) from exc
    except PyMongoError as exc:
        logger.error("Verify OTP DB error: %s", type(exc).__name__)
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
        logger.error("Reset password DB error: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable. Please try again.",
        ) from exc
