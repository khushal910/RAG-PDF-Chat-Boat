import logging

import httpx

from src import config

logger = logging.getLogger(__name__)

_TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"
_FAIL_MESSAGE = "Security verification failed. Please try again."


def verify_turnstile_token(token: str | None, remote_ip: str | None = None) -> tuple[bool, str]:
    """Verify a Cloudflare Turnstile token server-side.

    Returns (True, "disabled") when TURNSTILE_SECRET_KEY is not configured.
    Fails closed when configured and the token is missing, invalid, or verification errors.
    """
    secret = (config.TURNSTILE_SECRET_KEY or "").strip()
    if not secret:
        return True, "disabled"

    if not isinstance(token, str):
        return False, _FAIL_MESSAGE

    clean_token = token.strip()
    if not clean_token or len(clean_token) > 2048:
        return False, _FAIL_MESSAGE

    form_data = {
        "secret": secret,
        "response": clean_token,
    }
    if remote_ip and isinstance(remote_ip, str):
        clean_ip = remote_ip.strip()
        if clean_ip and clean_ip.lower() != "unknown":
            form_data["remoteip"] = clean_ip[:64]

    try:
        with httpx.Client(timeout=5.0, follow_redirects=False) as client:
            response = client.post(_TURNSTILE_VERIFY_URL, data=form_data)
    except Exception as exc:
        logger.warning("Turnstile verification request failed: %s", type(exc).__name__)
        return False, _FAIL_MESSAGE

    if response.status_code != 200:
        logger.warning("Turnstile verification returned HTTP %s", response.status_code)
        return False, _FAIL_MESSAGE

    try:
        data = response.json()
    except Exception as exc:
        logger.warning("Turnstile verification JSON parse failed: %s", type(exc).__name__)
        return False, _FAIL_MESSAGE

    if isinstance(data, dict) and data.get("success") is True:
        return True, "ok"

    return False, _FAIL_MESSAGE
