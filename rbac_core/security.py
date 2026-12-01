# -*- coding: utf-8 -*-
"""
Capa criptográfica, JWT, sesiones, rate-limiting y auditoría forense.
"""

import os
import json
import time
import hmac
import hashlib
import secrets
import unicodedata
from datetime import datetime, timedelta, timezone
from typing import Optional, Dict, Any, List
from collections import defaultdict

import bcrypt
import jwt

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SECRET_FILE = os.path.join(BASE_DIR, ".rbac_secret")

ACCESS_TOKEN_MINUTES = int(os.environ.get("SIFU_ACCESS_TOKEN_MINUTES", "60"))
REFRESH_TOKEN_DAYS = int(os.environ.get("SIFU_REFRESH_TOKEN_DAYS", "7"))
MAX_FAILED_ATTEMPTS = 5
LOCKOUT_MINUTES = 15

# Rate limiting simple en memoria por IP para /login y /forgot-password
_RATE_BUCKETS: Dict[str, List[float]] = defaultdict(list)


def get_jwt_secret() -> str:
    env_secret = os.environ.get("SIFU_JWT_SECRET")
    if env_secret and len(env_secret) >= 32:
        return env_secret
    if os.path.exists(SECRET_FILE):
        try:
            with open(SECRET_FILE, "r", encoding="utf-8") as f:
                val = f.read().strip()
                if len(val) >= 32:
                    return val
        except Exception:
            pass
    new_secret = secrets.token_urlsafe(48)
    try:
        with open(SECRET_FILE, "w", encoding="utf-8") as f:
            f.write(new_secret)
    except Exception:
        pass
    return new_secret


def norm_text(text: Optional[str]) -> str:
    if not text:
        return ""
    nfkd = unicodedata.normalize("NFKD", str(text))
    return "".join(ch for ch in nfkd if not unicodedata.combining(ch)).lower().strip()


def hash_password(plain: str) -> str:
    salt = bcrypt.gensalt(rounds=12)
    return bcrypt.hashpw(plain.encode("utf-8"), salt).decode("utf-8")


def verify_password(plain: str, hashed: str) -> bool:
    if not plain or not hashed:
        return False
    try:
        return bcrypt.checkpw(plain.encode("utf-8"), hashed.encode("utf-8"))
    except Exception:
        return False


def hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def generate_opaque_token(nbytes: int = 32) -> str:
    return secrets.token_urlsafe(nbytes)


def generate_temp_password(length: int = 12) -> str:
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789!@#$"
    return "".join(secrets.choice(alphabet) for _ in range(length))


def create_access_token(
    user_id: str,
    email: str,
    roles: List[str],
    session_id: str,
    expires_minutes: int = ACCESS_TOKEN_MINUTES,
) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": user_id,
        "email": email,
        "roles": roles,
        "sid": session_id,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=expires_minutes)).timestamp()),
        "type": "access",
    }
    return jwt.encode(payload, get_jwt_secret(), algorithm="HS256")


def decode_access_token(token: str) -> Optional[Dict[str, Any]]:
    try:
        payload = jwt.decode(token, get_jwt_secret(), algorithms=["HS256"])
        if payload.get("type") != "access":
            return None
        return payload
    except jwt.PyJWTError:
        return None


def check_rate_limit(key: str, max_requests: int = 15, window_seconds: int = 300) -> bool:
    """Devuelve True si está permitido, False si excede el límite."""
    now = time.time()
    bucket = [ts for ts in _RATE_BUCKETS[key] if now - ts < window_seconds]
    if len(bucket) >= max_requests:
        _RATE_BUCKETS[key] = bucket
        return False
    bucket.append(now)
    _RATE_BUCKETS[key] = bucket
    return True


def log_audit_forensic(
    conn,
    actor: str,
    module: str,
    action: str,
    entity_id: str = "",
    details: str = "",
    user_id: Optional[str] = None,
    role_code: Optional[str] = None,
    ip_address: Optional[str] = None,
    before_obj: Any = None,
    after_obj: Any = None,
) -> None:
    ts = datetime.now().isoformat(timespec="seconds")
    before_json = json.dumps(before_obj, ensure_ascii=False) if before_obj is not None else None
    after_json = json.dumps(after_obj, ensure_ascii=False) if after_obj is not None else None
    raw = f"{ts}|{user_id or ''}|{actor}|{role_code or ''}|{module}|{action}|{entity_id}|{details}"
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]
    conn.execute(
        """INSERT INTO audit_log
           (ts, actor, module, action, entity_id, details, sha256, user_id, role_code, ip_address, before_json, after_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            ts,
            actor,
            module,
            action,
            str(entity_id or ""),
            details,
            digest,
            user_id,
            role_code,
            ip_address,
            before_json,
            after_json,
        ),
    )
