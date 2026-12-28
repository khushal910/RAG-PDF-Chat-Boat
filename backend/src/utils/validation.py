import re
import unicodedata

UUID_PATTERN = r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
SAFE_REQUEST_ID_PATTERN = r"^[A-Za-z0-9._-]{1,64}$"

_BASE_DISPOSABLE_EMAIL_DOMAINS = {
    "guerrillamail.com",
    "guerrillamail.info",
    "guerrillamail.biz",
    "guerrillamail.de",
    "guerrillamail.net",
    "guerrillamail.org",
    "guerrillamailblock.com",
    "sharklasers.com",
    "grr.la",
    "pokemail.net",
    "spam4.me",
    "mailinator.com",
    "mailinator2.com",
    "yopmail.com",
    "yopmail.fr",
    "yopmail.net",
    "cool.fr.nf",
    "jetable.fr.nf",
    "10minutemail.com",
    "10minutemail.net",
    "tempmail.com",
    "temp-mail.org",
    "temp-mail.io",
    "tempail.com",
    "throwawaymail.com",
    "maildrop.cc",
    "trashmail.com",
    "trashmail.me",
    "trashmail.net",
    "fakeinbox.com",
    "getnada.com",
    "nada.email",
    "mohmal.com",
    "dispostable.com",
    "mailnesia.com",
    "spamgourmet.com",
    "mintemail.com",
    "emailondeck.com",
    "burnermail.io",
    "tempr.email",
    "dropmail.me",
    "harakirimail.com",
    "inboxkitten.com",
    "mailsac.com",
    "moakt.com",
    "mytemp.email",
    "tmpmail.org",
    "tmpmail.net",
    "wegwerfmail.de",
    "mailcatch.com",
    "getairmail.com",
    "discard.email",
    "anonbox.net",
}

try:
    from disposable_email_domains import blocklist as _external_blocklist

    _BASE_DISPOSABLE_EMAIL_DOMAINS.update(
        str(d).strip().lower() for d in _external_blocklist if d
    )
except ImportError:
    pass

DISPOSABLE_EMAIL_DOMAINS: frozenset[str] = frozenset(_BASE_DISPOSABLE_EMAIL_DOMAINS)

_FORBIDDEN_FILENAME_CHARS_RE = re.compile(r'[<>:"/\\|?*]')
_PATH_TRAVERSAL_RE = re.compile(r"\.\.+")


def _has_control_or_format_chars(value: str, *, allow_newlines: bool = False) -> bool:
    for ch in value:
        if allow_newlines and ch in ("\n", "\r", "\t"):
            continue
        category = unicodedata.category(ch)
        if category in ("Cc", "Cf"):
            return True
    return False


def strip_control_chars(value: str, *, keep_newlines: bool = False) -> str:
    if not isinstance(value, str):
        return ""
    out: list[str] = []
    for ch in value:
        if keep_newlines and ch in ("\n", "\t"):
            out.append(ch)
            continue
        if keep_newlines and ch == "\r":
            continue
        category = unicodedata.category(ch)
        if category in ("Cc", "Cf"):
            continue
        out.append(ch)
    return "".join(out)


def sanitize_header_text(value: str) -> str:
    cleaned = (value or "").replace("\r", " ").replace("\n", " ")
    cleaned = strip_control_chars(cleaned, keep_newlines=False)
    return " ".join(cleaned.split()).strip()


def normalize_and_validate_name(value: str) -> str:
    if not isinstance(value, str):
        raise ValueError("Name must be a valid string.")

    if "<" in value or ">" in value or "://" in value:
        raise ValueError("Name contains disallowed characters.")

    if _has_control_or_format_chars(value, allow_newlines=False):
        raise ValueError("Name contains invalid control characters.")

    cleaned = " ".join(value.strip().split())
    if len(cleaned) < 2 or len(cleaned) > 80:
        raise ValueError("Name must be between 2 and 80 characters.")

    for ch in cleaned:
        if ch.isalpha() or unicodedata.category(ch).startswith("M") or ch in (" ", ".", "'", "-"):
            continue
        raise ValueError(
            "Name may only contain letters, spaces, periods, apostrophes, and hyphens."
        )

    return cleaned


def validate_email_normalized(email: str) -> str:
    if not isinstance(email, str):
        raise ValueError("Email must be a valid string.")
    if _has_control_or_format_chars(email, allow_newlines=False):
        raise ValueError("Email contains invalid characters.")

    cleaned = email.strip().lower()
    if not cleaned or len(cleaned) > 254:
        raise ValueError("Please enter a valid email address.")
    if any(ch.isspace() for ch in cleaned):
        raise ValueError("Please enter a valid email address.")
    if cleaned.count("@") != 1:
        raise ValueError("Please enter a valid email address.")
    local, domain = cleaned.split("@", 1)
    if not local or not domain or "." not in domain:
        raise ValueError("Please enter a valid email address.")
    return cleaned


def is_disposable_email(email: str) -> bool:
    if not isinstance(email, str):
        return False
    cleaned = email.strip().lower()
    if "@" not in cleaned:
        return False
    domain = cleaned.rsplit("@", 1)[1].strip().rstrip(".")
    if not domain or "." not in domain:
        return False

    parts = domain.split(".")
    for i in range(len(parts) - 1):
        candidate = ".".join(parts[i:])
        if candidate in DISPOSABLE_EMAIL_DOMAINS or candidate.startswith("guerrillamail."):
            return True
    return False


def validate_password_policy(
    password: str,
    min_length: int = 8,
    max_length: int = 128,
) -> str:
    if not isinstance(password, str):
        raise ValueError("Password must be a valid string.")
    if len(password) < min_length or len(password) > max_length:
        raise ValueError(f"Password must be between {min_length} and {max_length} characters.")
    if not password.strip():
        raise ValueError("Password cannot be empty or whitespace only.")
    for ch in password:
        code = ord(ch)
        if code < 32 or code == 127:
            raise ValueError("Password contains invalid control characters.")
    return password


def validate_safe_filename(value: str) -> str:
    if not isinstance(value, str):
        raise ValueError("Filename must be a valid string.")
    if "\x00" in value:
        raise ValueError("Filename contains invalid characters.")

    cleaned = strip_control_chars(value, keep_newlines=False)
    # Remove any directory prefixes
    cleaned = cleaned.replace("\\", "/").rsplit("/", 1)[-1]
    cleaned = _FORBIDDEN_FILENAME_CHARS_RE.sub("", cleaned)
    cleaned = _PATH_TRAVERSAL_RE.sub(".", cleaned)
    cleaned = " ".join(cleaned.split()).strip(" .")
    if not cleaned:
        raise ValueError("Filename cannot be empty.")
    return cleaned[:160]
