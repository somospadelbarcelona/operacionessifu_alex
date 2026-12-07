# -*- coding: utf-8 -*-
"""
Endpoints de Autenticación, Sesiones Seguras y Recuperación de Contraseña.
"""

import os
import uuid
import smtplib
from email.mime.text import MIMEText
from datetime import datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field

from .security import (
    verify_password,
    hash_password,
    hash_token,
    generate_opaque_token,
    create_access_token,
    check_rate_limit,
    log_audit_forensic,
    MAX_FAILED_ATTEMPTS,
    LOCKOUT_MINUTES,
    REFRESH_TOKEN_DAYS,
)
from .scope_engine import (
    AuthContext,
    get_conn,
    get_current_user,
    build_auth_context,
    _extract_client_ip,
)
from .static_store_sync import sync_rbac_store, sync_password_if_missing

router = APIRouter(prefix="/api/v2/auth", tags=["Auth & Sessions"])

COOKIE_REFRESH_NAME = "sifu_refresh_token"


class LoginRequest(BaseModel):
    email: str  # Acepta email, usuario corto (ej. "admin", "jordi") o nombre
    password: str


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str = Field(min_length=4)


class ForgotPasswordRequest(BaseModel):
    email: str


class ResetPasswordRequest(BaseModel):
    token: str
    new_password: str = Field(min_length=4)


def _serialize_auth_context(ctx: AuthContext) -> dict:
    return {
        "user": {
            "id": ctx.user_id,
            "email": ctx.email,
            "full_name": ctx.full_name,
            "sap_gestor_id": ctx.sap_gestor_id,
            "sap_match_name": ctx.sap_match_name,
            "must_change_password": ctx.must_change_password,
        },
        "roles": [
            {
                "id": r["id"],
                "code": r["code"],
                "name": r["name"],
                "default_scope_type": r["default_scope_type"],
            }
            for r in ctx.roles
        ],
        "role_codes": ctx.role_codes,
        "permissions": sorted(ctx.permissions),
        "modules": ctx.modules,
        "scope": ctx.scope.to_summary(),
        "can_access_admin": ctx.has_permission("admin:panel:view"),
    }


def _try_send_reset_email(to_email: str, reset_token: str) -> bool:
    smtp_host = os.environ.get("SMTP_HOST", "").strip()
    if not smtp_host:
        return False
    smtp_port = int(os.environ.get("SMTP_PORT", "587"))
    smtp_user = os.environ.get("SMTP_USER", "")
    smtp_pass = os.environ.get("SMTP_PASSWORD", "")
    smtp_from = os.environ.get("SMTP_FROM", smtp_user or "no-reply@gruposifu.com")
    app_url = os.environ.get("SIFU_PUBLIC_URL", "http://127.0.0.1:5010")
    body = (
        f"Hola,\n\nHas solicitado restablecer tu contraseña en SIFU Operaciones.\n"
        f"Código de recuperación (válido 30 minutos): {reset_token}\n"
        f"Acceso: {app_url}\n\n"
        f"Si no realizaste esta solicitud, ignora este mensaje."
    )
    try:
        msg = MIMEText(body, "plain", "utf-8")
        msg["Subject"] = "SIFU Operaciones - Recuperación de contraseña"
        msg["From"] = smtp_from
        msg["To"] = to_email
        with smtplib.SMTP(smtp_host, smtp_port, timeout=10) as srv:
            srv.starttls()
            if smtp_user:
                srv.login(smtp_user, smtp_pass)
            srv.sendmail(smtp_from, [to_email], msg.as_string())
        return True
    except Exception:
        return False


@router.post("/login")
def login(req: LoginRequest, request: Request, response: Response):
    ip = _extract_client_ip(request)
    if not check_rate_limit(f"login:{ip}", max_requests=20, window_seconds=300):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Demasiados intentos de acceso. Espera unos minutos.",
        )

    identifier = req.email.strip().lower()
    conn = get_conn()
    try:
        # Permite entrar por email exacto, parte antes de @ (ej. "admin", "jordi") o nombre completo
        user = conn.execute(
            """SELECT * FROM users
               WHERE LOWER(email) = ?
                  OR LOWER(SUBSTR(email, 1, INSTR(email, '@') - 1)) = ?
                  OR NORM(full_name) = NORM(?)
               LIMIT 1""",
            (identifier, identifier, identifier),
        ).fetchone()
        now = datetime.now()
        now_iso = now.isoformat(timespec="seconds")

        if not user:
            log_audit_forensic(
                conn, actor=identifier, module="AUTH", action="LOGIN_FAILED",
                details="Usuario inexistente", ip_address=ip
            )
            conn.commit()
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Usuario o clave incorrectos.")

        if not user["is_active"]:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Cuenta desactivada. Contacta con el administrador.")

        if user["locked_until"] and user["locked_until"] > now_iso:
            raise HTTPException(
                status_code=status.HTTP_423_LOCKED,
                detail=f"Cuenta bloqueada temporalmente por intentos fallidos hasta {user['locked_until']}.",
            )

        # Verificación normal bcrypt + compatibilidad con el PIN clásico del administrador raíz
        LEGACY_ADMIN_PIN_SHA256 = "b8dc2c143be8994682b08461f46487e05874e59dd9ab65cf973e3a3c67a763aa"
        is_legacy_pin_ok = (
            user["id"] == "usr_admin_root"
            and hash_token(req.password.strip()) == LEGACY_ADMIN_PIN_SHA256
        )

        if not verify_password(req.password, user["password_hash"]) and not is_legacy_pin_ok:
            failed = int(user["failed_attempts"] or 0) + 1
            locked_until = None
            if failed >= MAX_FAILED_ATTEMPTS:
                locked_until = (now + timedelta(minutes=LOCKOUT_MINUTES)).isoformat(timespec="seconds")
            conn.execute(
                "UPDATE users SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?",
                (failed, locked_until, now_iso, user["id"]),
            )
            log_audit_forensic(
                conn, actor=user["full_name"], module="AUTH", action="LOGIN_FAILED",
                entity_id=user["id"], details=f"Contraseña incorrecta (intento {failed}/{MAX_FAILED_ATTEMPTS})",
                user_id=user["id"], ip_address=ip
            )
            conn.commit()
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Credenciales incorrectas.")

        # Login exitoso -> reset contador y crear sesión
        session_id = f"sess_{uuid.uuid4().hex[:16]}"
        raw_refresh = generate_opaque_token(36)
        expires_at = (now + timedelta(days=REFRESH_TOKEN_DAYS)).isoformat(timespec="seconds")
        ua = (request.headers.get("user-agent") or "")[:240]

        conn.execute(
            """UPDATE users
               SET failed_attempts = 0, locked_until = NULL, last_login_at = ?, updated_at = ?
               WHERE id = ?""",
            (now_iso, now_iso, user["id"]),
        )
        conn.execute(
            """INSERT INTO user_sessions (id, user_id, refresh_token_hash, ip_address, user_agent, expires_at, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (session_id, user["id"], hash_token(raw_refresh), ip, ua, expires_at, now_iso),
        )

        ctx = build_auth_context(conn, user["id"], session_id, ip_address=ip)
        access_token = create_access_token(ctx.user_id, ctx.email, ctx.role_codes, session_id)

        log_audit_forensic(
            conn,
            actor=ctx.full_name,
            module="AUTH",
            action="LOGIN_SUCCESS",
            entity_id=session_id,
            details=f"Acceso autorizado ({', '.join(ctx.role_codes)}) · {ctx.scope.display_label}",
            user_id=ctx.user_id,
            role_code=ctx.primary_role_code,
            ip_address=ip,
        )
        conn.commit()
        try:
            sync_password_if_missing(conn, ctx.user_id, req.password, ctx.email)
        except Exception as _sync_err:
            print(f"[RBAC-SYNC] Error en login sync: {_sync_err}")

        is_secure_cookie = request.url.scheme == "https"
        response.set_cookie(
            key=COOKIE_REFRESH_NAME,
            value=raw_refresh,
            httponly=True,
            secure=is_secure_cookie,
            samesite="lax",
            max_age=REFRESH_TOKEN_DAYS * 86400,
            path="/",
        )

        return {
            "ok": True,
            "access_token": access_token,
            "token_type": "bearer",
            **_serialize_auth_context(ctx),
        }
    finally:
        conn.close()


@router.post("/refresh")
def refresh_session(request: Request, response: Response):
    raw_refresh = request.cookies.get(COOKIE_REFRESH_NAME, "").strip()
    if not raw_refresh:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Refresh token ausente.")

    conn = get_conn()
    try:
        r_hash = hash_token(raw_refresh)
        now = datetime.now()
        now_iso = now.isoformat(timespec="seconds")
        sess = conn.execute(
            "SELECT * FROM user_sessions WHERE refresh_token_hash = ? AND revoked_at IS NULL",
            (r_hash,),
        ).fetchone()
        if not sess or sess["expires_at"] < now_iso:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Sesión expirada o revocada.")

        # Rotación de refresh token
        new_raw = generate_opaque_token(36)
        new_exp = (now + timedelta(days=REFRESH_TOKEN_DAYS)).isoformat(timespec="seconds")
        conn.execute(
            "UPDATE user_sessions SET refresh_token_hash = ?, expires_at = ? WHERE id = ?",
            (hash_token(new_raw), new_exp, sess["id"]),
        )
        ip = _extract_client_ip(request)
        ctx = build_auth_context(conn, sess["user_id"], sess["id"], ip_address=ip)
        access_token = create_access_token(ctx.user_id, ctx.email, ctx.role_codes, sess["id"])
        conn.commit()

        response.set_cookie(
            key=COOKIE_REFRESH_NAME,
            value=new_raw,
            httponly=True,
            secure=(request.url.scheme == "https"),
            samesite="lax",
            max_age=REFRESH_TOKEN_DAYS * 86400,
            path="/",
        )
        return {
            "ok": True,
            "access_token": access_token,
            "token_type": "bearer",
            **_serialize_auth_context(ctx),
        }
    finally:
        conn.close()


@router.post("/logout")
def logout(request: Request, response: Response, ctx: AuthContext = Depends(get_current_user)):
    conn = get_conn()
    try:
        now_iso = datetime.now().isoformat(timespec="seconds")
        conn.execute(
            "UPDATE user_sessions SET revoked_at = ? WHERE id = ?",
            (now_iso, ctx.session_id),
        )
        log_audit_forensic(
            conn,
            actor=ctx.full_name,
            module="AUTH",
            action="LOGOUT",
            entity_id=ctx.session_id,
            details="Cierre de sesión explícito",
            user_id=ctx.user_id,
            role_code=ctx.primary_role_code,
            ip_address=ctx.ip_address,
        )
        conn.commit()
    finally:
        conn.close()

    response.delete_cookie(COOKIE_REFRESH_NAME, path="/")
    return {"ok": True}


@router.get("/me")
def get_me(ctx: AuthContext = Depends(get_current_user)):
    return {"ok": True, **_serialize_auth_context(ctx)}


@router.post("/change-password")
def change_password(req: ChangePasswordRequest, ctx: AuthContext = Depends(get_current_user)):
    conn = get_conn()
    try:
        user = conn.execute("SELECT password_hash FROM users WHERE id = ?", (ctx.user_id,)).fetchone()
        if not user or not verify_password(req.current_password, user["password_hash"]):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="La contraseña actual no es correcta.")
        now_iso = datetime.now().isoformat(timespec="seconds")
        conn.execute(
            "UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?",
            (hash_password(req.new_password), now_iso, ctx.user_id),
        )
        log_audit_forensic(
            conn,
            actor=ctx.full_name,
            module="AUTH",
            action="PASSWORD_CHANGED",
            entity_id=ctx.user_id,
            details="Cambio de contraseña realizado por el propio usuario",
            user_id=ctx.user_id,
            role_code=ctx.primary_role_code,
            ip_address=ctx.ip_address,
        )
        conn.commit()
        try:
            sync_rbac_store(conn, password_updates={ctx.user_id: req.new_password}, push_github=True, reason=f"change_password {ctx.email}")
        except Exception as _sync_err:
            print(f"[RBAC-SYNC] Error en change_password: {_sync_err}")
        return {"ok": True, "message": "Contraseña actualizada correctamente."}
    finally:
        conn.close()


@router.post("/forgot-password")
def forgot_password(req: ForgotPasswordRequest, request: Request):
    ip = _extract_client_ip(request)
    if not check_rate_limit(f"forgot:{ip}", max_requests=8, window_seconds=600):
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail="Demasiadas solicitudes. Intenta más tarde.")

    email = req.email.strip().lower()
    conn = get_conn()
    try:
        user = conn.execute("SELECT id, email, full_name, is_active FROM users WHERE email = ?", (email,)).fetchone()
        email_sent = False
        if user and user["is_active"]:
            raw_token = generate_opaque_token(24)
            now = datetime.now()
            exp = (now + timedelta(minutes=30)).isoformat(timespec="seconds")
            conn.execute(
                """INSERT INTO password_resets (id, user_id, token_hash, expires_at, created_at)
                   VALUES (?, ?, ?, ?, ?)""",
                (f"rst_{uuid.uuid4().hex[:12]}", user["id"], hash_token(raw_token), exp, now.isoformat(timespec="seconds")),
            )
            email_sent = _try_send_reset_email(user["email"], raw_token)
            log_audit_forensic(
                conn,
                actor=user["full_name"],
                module="AUTH",
                action="PASSWORD_RESET_REQUESTED",
                entity_id=user["id"],
                details=f"Solicitud de recuperación (SMTP enviado={email_sent})",
                user_id=user["id"],
                ip_address=ip,
            )
            conn.commit()
        # Respuesta genérica para no filtrar si el email existe
        return {
            "ok": True,
            "smtp_configured": bool(os.environ.get("SMTP_HOST")),
            "message": (
                "Si el correo existe, recibirás un código de recuperación en breve."
                if os.environ.get("SMTP_HOST")
                else "Solicitud registrada. Si no tienes correo SMTP activo, solicita al Administrador una clave temporal en /admin."
            ),
        }
    finally:
        conn.close()


@router.post("/reset-password")
def reset_password(req: ResetPasswordRequest, request: Request):
    ip = _extract_client_ip(request)
    conn = get_conn()
    try:
        now_iso = datetime.now().isoformat(timespec="seconds")
        rec = conn.execute(
            """SELECT * FROM password_resets
               WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?""",
            (hash_token(req.token.strip()), now_iso),
        ).fetchone()
        if not rec:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Código de recuperación inválido o expirado.")

        conn.execute(
            "UPDATE users SET password_hash = ?, must_change_password = 0, failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?",
            (hash_password(req.new_password), now_iso, rec["user_id"]),
        )
        conn.execute("UPDATE password_resets SET used_at = ? WHERE id = ?", (now_iso, rec["id"]))
        # Revocar sesiones antiguas por seguridad
        conn.execute("UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL", (now_iso, rec["user_id"]))
        log_audit_forensic(
            conn,
            actor="Sistema",
            module="AUTH",
            action="PASSWORD_RESET_COMPLETED",
            entity_id=rec["user_id"],
            details="Contraseña restablecida mediante token temporal y sesiones previas revocadas",
            user_id=rec["user_id"],
            ip_address=ip,
        )
        conn.commit()
        try:
            sync_rbac_store(conn, password_updates={rec["user_id"]: req.new_password}, push_github=True, reason=f"reset_password {rec['user_id']}")
        except Exception as _sync_err:
            print(f"[RBAC-SYNC] Error en reset_password: {_sync_err}")
        return {"ok": True, "message": "Contraseña restablecida correctamente. Ya puedes iniciar sesión."}
    finally:
        conn.close()
