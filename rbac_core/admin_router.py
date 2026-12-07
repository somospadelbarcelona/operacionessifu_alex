# -*- coding: utf-8 -*-
"""
API del Backoffice / Admin Trasero (/admin).
Gestión dinámica de usuarios, roles, matriz de permisos, alcances HO SAP,
módulos, sesiones activas y auditoría forense.
"""

import uuid
from datetime import datetime
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from .security import (
    hash_password,
    generate_temp_password,
    norm_text,
    log_audit_forensic,
)
from .scope_engine import AuthContext, get_conn, require_permission
from .static_store_sync import sync_rbac_store

router = APIRouter(prefix="/api/v2/admin", tags=["Backoffice Admin"])


class UserCreateRequest(BaseModel):
    email: str  # Acepta usuario corto (ej. "jordi") o email completo
    full_name: str
    password: Optional[str] = None
    sap_gestor_id: str = ""
    sap_match_name: str = ""
    role_ids: List[str] = Field(default_factory=list)
    is_active: bool = True
    must_change_password: bool = False


class UserUpdateRequest(BaseModel):
    full_name: Optional[str] = None
    sap_gestor_id: Optional[str] = None
    sap_match_name: Optional[str] = None
    role_ids: Optional[List[str]] = None
    is_active: Optional[bool] = None
    unlock: bool = False


class RoleCreateRequest(BaseModel):
    code: str
    name: str
    description: str = ""
    default_scope_type: str = "SAP_GESTOR"
    priority: int = 30
    permission_ids: List[str] = Field(default_factory=list)


class RoleUpdateRequest(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    default_scope_type: Optional[str] = None
    priority: Optional[int] = None


class RolePermissionsUpdateRequest(BaseModel):
    permission_ids: List[str]


class ScopeCreateRequest(BaseModel):
    scope_type: str  # SAP_GESTOR | CLIENT | PROJECT | TERRITORY
    scope_value: str
    notes: str = ""


class ModuleToggleRequest(BaseModel):
    is_active: bool


@router.get("/summary")
def admin_summary(ctx: AuthContext = Depends(require_permission("admin:panel:view"))):
    conn = get_conn()
    try:
        now_iso = datetime.now().isoformat(timespec="seconds")
        return {
            "ok": True,
            "users_total": conn.execute("SELECT COUNT(*) FROM users").fetchone()[0],
            "users_active": conn.execute("SELECT COUNT(*) FROM users WHERE is_active = 1").fetchone()[0],
            "roles_total": conn.execute("SELECT COUNT(*) FROM roles").fetchone()[0],
            "permissions_total": conn.execute("SELECT COUNT(*) FROM permissions").fetchone()[0],
            "sessions_active": conn.execute(
                "SELECT COUNT(*) FROM user_sessions WHERE revoked_at IS NULL AND expires_at > ?",
                (now_iso,),
            ).fetchone()[0],
            "audit_events": conn.execute("SELECT COUNT(*) FROM audit_log").fetchone()[0],
            "workers_ho": conn.execute("SELECT COUNT(*) FROM workers").fetchone()[0],
            "services_ho": conn.execute("SELECT COUNT(*) FROM services").fetchone()[0],
        }
    finally:
        conn.close()


# ==============================================================================
# GESTIÓN DE USUARIOS
# ==============================================================================

@router.get("/users")
def list_users(ctx: AuthContext = Depends(require_permission("admin:users:manage"))):
    conn = get_conn()
    try:
        users = [
            dict(r)
            for r in conn.execute(
                """SELECT id, email, full_name, sap_gestor_id, sap_match_name, is_active,
                          must_change_password, failed_attempts, locked_until, last_login_at, created_at
                   FROM users ORDER BY created_at DESC"""
            ).fetchall()
        ]
        for u in users:
            r_rows = conn.execute(
                """SELECT r.id, r.code, r.name, r.default_scope_type
                   FROM roles r JOIN user_roles ur ON ur.role_id = r.id
                   WHERE ur.user_id = ?""",
                (u["id"],),
            ).fetchall()
            u["roles"] = [dict(r) for r in r_rows]
            s_rows = conn.execute(
                "SELECT id, scope_type, scope_value, notes FROM user_scopes WHERE user_id = ?",
                (u["id"],),
            ).fetchall()
            u["scopes"] = [dict(s) for s in s_rows]
        return {"ok": True, "items": users}
    finally:
        conn.close()


@router.post("/users")
def create_user(
    req: UserCreateRequest,
    ctx: AuthContext = Depends(require_permission("admin:users:manage")),
):
    raw_id = req.email.strip().lower().replace(" ", "")
    if not raw_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Introduce un usuario o correo.")
    email = raw_id if "@" in raw_id else f"{raw_id}@gruposifu.com"

    conn = get_conn()
    try:
        exists = conn.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
        if exists:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Ya existe un usuario con ese email.")

        uid = f"usr_{uuid.uuid4().hex[:12]}"
        raw_pass = req.password.strip() if req.password and req.password.strip() else generate_temp_password(12)
        now_iso = datetime.now().isoformat(timespec="seconds")
        match_name = norm_text(req.sap_match_name or req.full_name)

        conn.execute(
            """INSERT INTO users
               (id, email, password_hash, full_name, sap_gestor_id, sap_match_name, is_active, must_change_password, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                uid,
                email,
                hash_password(raw_pass),
                req.full_name.strip(),
                req.sap_gestor_id.strip(),
                match_name,
                1 if req.is_active else 0,
                1 if req.must_change_password else 0,
                now_iso,
                now_iso,
            ),
        )
        for rid in req.role_ids:
            conn.execute(
                "INSERT OR IGNORE INTO user_roles (user_id, role_id, assigned_by, assigned_at) VALUES (?, ?, ?, ?)",
                (uid, rid, ctx.full_name, now_iso),
            )

        log_audit_forensic(
            conn,
            actor=ctx.full_name,
            module="ADMIN_USERS",
            action="CREATE_USER",
            entity_id=uid,
            details=f"Alta usuario {email} ({req.full_name}) · SAP ID={req.sap_gestor_id} · roles={req.role_ids}",
            user_id=ctx.user_id,
            role_code=ctx.primary_role_code,
            ip_address=ctx.ip_address,
            after_obj={"email": email, "full_name": req.full_name, "sap_gestor_id": req.sap_gestor_id, "role_ids": req.role_ids},
        )
        conn.commit()
        try:
            sync_rbac_store(conn, password_updates={uid: raw_pass}, push_github=True, reason=f"create_user {email}")
        except Exception as _sync_err:
            print(f"[RBAC-SYNC] Error en create_user: {_sync_err}")
        return {
            "ok": True,
            "id": uid,
            "temp_password": raw_pass if not req.password else None,
        }
    finally:
        conn.close()


@router.put("/users/{user_id}")
def update_user(
    user_id: str,
    req: UserUpdateRequest,
    ctx: AuthContext = Depends(require_permission("admin:users:manage")),
):
    conn = get_conn()
    try:
        existing = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Usuario no encontrado.")

        before = {
            "full_name": existing["full_name"],
            "sap_gestor_id": existing["sap_gestor_id"],
            "is_active": existing["is_active"],
        }
        now_iso = datetime.now().isoformat(timespec="seconds")
        new_name = req.full_name.strip() if req.full_name is not None else existing["full_name"]
        new_sap_id = req.sap_gestor_id.strip() if req.sap_gestor_id is not None else existing["sap_gestor_id"]
        new_match = (
            norm_text(req.sap_match_name)
            if req.sap_match_name is not None
            else (norm_text(new_name) if not existing["sap_match_name"] else existing["sap_match_name"])
        )
        new_active = (1 if req.is_active else 0) if req.is_active is not None else existing["is_active"]

        # Evitar auto-desactivación del propio administrador
        if user_id == ctx.user_id and new_active == 0:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No puedes desactivar tu propia cuenta.")

        if req.unlock:
            conn.execute(
                """UPDATE users SET full_name=?, sap_gestor_id=?, sap_match_name=?, is_active=?,
                   failed_attempts=0, locked_until=NULL, updated_at=? WHERE id=?""",
                (new_name, new_sap_id, new_match, new_active, now_iso, user_id),
            )
        else:
            conn.execute(
                """UPDATE users SET full_name=?, sap_gestor_id=?, sap_match_name=?, is_active=?, updated_at=? WHERE id=?""",
                (new_name, new_sap_id, new_match, new_active, now_iso, user_id),
            )

        if req.role_ids is not None:
            conn.execute("DELETE FROM user_roles WHERE user_id = ?", (user_id,))
            for rid in req.role_ids:
                conn.execute(
                    "INSERT OR IGNORE INTO user_roles (user_id, role_id, assigned_by, assigned_at) VALUES (?, ?, ?, ?)",
                    (user_id, rid, ctx.full_name, now_iso),
                )

        if new_active == 0:
            conn.execute(
                "UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
                (now_iso, user_id),
            )

        after = {"full_name": new_name, "sap_gestor_id": new_sap_id, "is_active": new_active, "role_ids": req.role_ids}
        log_audit_forensic(
            conn,
            actor=ctx.full_name,
            module="ADMIN_USERS",
            action="UPDATE_USER",
            entity_id=user_id,
            details=f"Actualización usuario {existing['email']}",
            user_id=ctx.user_id,
            role_code=ctx.primary_role_code,
            ip_address=ctx.ip_address,
            before_obj=before,
            after_obj=after,
        )
        conn.commit()
        try:
            sync_rbac_store(conn, push_github=True, reason=f"update_user {existing['email']}")
        except Exception as _sync_err:
            print(f"[RBAC-SYNC] Error en update_user: {_sync_err}")
        return {"ok": True}
    finally:
        conn.close()


@router.post("/users/{user_id}/reset-temp-password")
def reset_user_temp_password(
    user_id: str,
    ctx: AuthContext = Depends(require_permission("admin:users:manage")),
):
    conn = get_conn()
    try:
        user = conn.execute("SELECT id, email, full_name FROM users WHERE id = ?", (user_id,)).fetchone()
        if not user:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Usuario no encontrado.")
        temp_pass = generate_temp_password(12)
        now_iso = datetime.now().isoformat(timespec="seconds")
        conn.execute(
            """UPDATE users
               SET password_hash = ?, must_change_password = 1, failed_attempts = 0, locked_until = NULL, updated_at = ?
               WHERE id = ?""",
            (hash_password(temp_pass), now_iso, user_id),
        )
        conn.execute(
            "UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
            (now_iso, user_id),
        )
        log_audit_forensic(
            conn,
            actor=ctx.full_name,
            module="ADMIN_USERS",
            action="RESET_TEMP_PASSWORD",
            entity_id=user_id,
            details=f"Generada clave temporal de 1 uso para {user['email']} y revocadas sesiones previas",
            user_id=ctx.user_id,
            role_code=ctx.primary_role_code,
            ip_address=ctx.ip_address,
        )
        conn.commit()
        try:
            sync_rbac_store(conn, password_updates={user_id: temp_pass}, push_github=True, reason=f"reset_password {user['email']}")
        except Exception as _sync_err:
            print(f"[RBAC-SYNC] Error en reset_temp_password: {_sync_err}")
        return {"ok": True, "temp_password": temp_pass, "email": user["email"]}
    finally:
        conn.close()


# ==============================================================================
# GESTIÓN DE ROLES Y MATRIZ DINÁMICA DE PERMISOS
# ==============================================================================

@router.get("/roles")
def list_roles(ctx: AuthContext = Depends(require_permission("admin:roles:manage"))):
    conn = get_conn()
    try:
        roles = [dict(r) for r in conn.execute("SELECT * FROM roles ORDER BY priority DESC, name ASC").fetchall()]
        for r in roles:
            p_rows = conn.execute(
                """SELECT p.id, p.code, p.module_code, p.action
                   FROM permissions p
                   JOIN role_permissions rp ON rp.permission_id = p.id
                   WHERE rp.role_id = ?""",
                (r["id"],),
            ).fetchall()
            r["permission_ids"] = [p["id"] for p in p_rows]
            r["permission_codes"] = [p["code"] for p in p_rows]
            r["users_count"] = conn.execute(
                "SELECT COUNT(*) FROM user_roles WHERE role_id = ?", (r["id"],)
            ).fetchone()[0]
        return {"ok": True, "items": roles}
    finally:
        conn.close()


@router.post("/roles")
def create_role(
    req: RoleCreateRequest,
    ctx: AuthContext = Depends(require_permission("admin:roles:manage")),
):
    code = req.code.strip().upper().replace(" ", "_")
    conn = get_conn()
    try:
        if conn.execute("SELECT id FROM roles WHERE code = ?", (code,)).fetchone():
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"El rol '{code}' ya existe.")
        rid = f"role_{uuid.uuid4().hex[:10]}"
        now_iso = datetime.now().isoformat(timespec="seconds")
        conn.execute(
            """INSERT INTO roles (id, code, name, description, default_scope_type, is_system, priority, created_at)
               VALUES (?, ?, ?, ?, ?, 0, ?, ?)""",
            (rid, code, req.name.strip(), req.description.strip(), req.default_scope_type.upper(), req.priority, now_iso),
        )
        for pid in req.permission_ids:
            conn.execute(
                "INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)",
                (rid, pid),
            )
        log_audit_forensic(
            conn,
            actor=ctx.full_name,
            module="ADMIN_ROLES",
            action="CREATE_ROLE",
            entity_id=rid,
            details=f"Nuevo rol dinámico {code} ({req.name}) · scope={req.default_scope_type} · {len(req.permission_ids)} permisos",
            user_id=ctx.user_id,
            role_code=ctx.primary_role_code,
            ip_address=ctx.ip_address,
            after_obj=req.model_dump(),
        )
        conn.commit()
        try:
            sync_rbac_store(conn, push_github=True, reason=f"create_role {code}")
        except Exception as _sync_err:
            print(f"[RBAC-SYNC] Error en create_role: {_sync_err}")
        return {"ok": True, "id": rid, "code": code}
    finally:
        conn.close()


@router.put("/roles/{role_id}")
def update_role(
    role_id: str,
    req: RoleUpdateRequest,
    ctx: AuthContext = Depends(require_permission("admin:roles:manage")),
):
    conn = get_conn()
    try:
        existing = conn.execute("SELECT * FROM roles WHERE id = ?", (role_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Rol no encontrado.")
        conn.execute(
            "UPDATE roles SET name=?, description=?, default_scope_type=?, priority=? WHERE id=?",
            (
                req.name.strip() if req.name else existing["name"],
                req.description.strip() if req.description is not None else existing["description"],
                req.default_scope_type.upper() if req.default_scope_type else existing["default_scope_type"],
                req.priority if req.priority is not None else existing["priority"],
                role_id,
            ),
        )
        log_audit_forensic(
            conn,
            actor=ctx.full_name,
            module="ADMIN_ROLES",
            action="UPDATE_ROLE",
            entity_id=role_id,
            details=f"Editado rol {existing['code']}",
            user_id=ctx.user_id,
            role_code=ctx.primary_role_code,
            ip_address=ctx.ip_address,
        )
        conn.commit()
        try:
            sync_rbac_store(conn, push_github=True, reason=f"update_role {existing['code']}")
        except Exception as _sync_err:
            print(f"[RBAC-SYNC] Error en update_role: {_sync_err}")
        return {"ok": True}
    finally:
        conn.close()


@router.put("/roles/{role_id}/permissions")
def update_role_permissions(
    role_id: str,
    req: RolePermissionsUpdateRequest,
    ctx: AuthContext = Depends(require_permission("admin:roles:manage")),
):
    conn = get_conn()
    try:
        role = conn.execute("SELECT * FROM roles WHERE id = ?", (role_id,)).fetchone()
        if not role:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Rol no encontrado.")
        if role["code"] == "ADMIN":
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="El rol ADMIN conserva siempre acceso total.")

        before_ids = [
            r[0] for r in conn.execute("SELECT permission_id FROM role_permissions WHERE role_id = ?", (role_id,)).fetchall()
        ]
        conn.execute("DELETE FROM role_permissions WHERE role_id = ?", (role_id,))
        for pid in req.permission_ids:
            conn.execute(
                "INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)",
                (role_id, pid),
            )
        log_audit_forensic(
            conn,
            actor=ctx.full_name,
            module="ADMIN_ROLES",
            action="UPDATE_ROLE_PERMISSIONS",
            entity_id=role_id,
            details=f"Permisos del rol {role['code']}: {len(before_ids)} -> {len(req.permission_ids)}",
            user_id=ctx.user_id,
            role_code=ctx.primary_role_code,
            ip_address=ctx.ip_address,
            before_obj=before_ids,
            after_obj=req.permission_ids,
        )
        conn.commit()
        try:
            sync_rbac_store(conn, push_github=True, reason=f"update_role_permissions {role['code']}")
        except Exception as _sync_err:
            print(f"[RBAC-SYNC] Error en update_role_permissions: {_sync_err}")
        return {"ok": True}
    finally:
        conn.close()


@router.delete("/roles/{role_id}")
def delete_role(
    role_id: str,
    ctx: AuthContext = Depends(require_permission("admin:roles:manage")),
):
    conn = get_conn()
    try:
        role = conn.execute("SELECT * FROM roles WHERE id = ?", (role_id,)).fetchone()
        if not role:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Rol no encontrado.")
        if role["is_system"]:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No se pueden eliminar los roles base del sistema.")
        conn.execute("DELETE FROM roles WHERE id = ?", (role_id,))
        log_audit_forensic(
            conn,
            actor=ctx.full_name,
            module="ADMIN_ROLES",
            action="DELETE_ROLE",
            entity_id=role_id,
            details=f"Eliminado rol personalizado {role['code']}",
            user_id=ctx.user_id,
            role_code=ctx.primary_role_code,
            ip_address=ctx.ip_address,
        )
        conn.commit()
        try:
            sync_rbac_store(conn, push_github=True, reason=f"delete_role {role['code']}")
        except Exception as _sync_err:
            print(f"[RBAC-SYNC] Error en delete_role: {_sync_err}")
        return {"ok": True}
    finally:
        conn.close()


@router.get("/permissions")
def list_permissions(ctx: AuthContext = Depends(require_permission("admin:roles:manage"))):
    conn = get_conn()
    try:
        modules = [dict(m) for m in conn.execute("SELECT * FROM modules ORDER BY sort_order ASC").fetchall()]
        perms = [dict(p) for p in conn.execute("SELECT * FROM permissions ORDER BY module_code, action").fetchall()]
        return {"ok": True, "modules": modules, "permissions": perms}
    finally:
        conn.close()


@router.put("/modules/{module_code}")
def toggle_module(
    module_code: str,
    req: ModuleToggleRequest,
    ctx: AuthContext = Depends(require_permission("admin:config:manage")),
):
    if module_code == "admin" and not req.is_active:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No se puede desactivar el módulo de Administración.")
    conn = get_conn()
    try:
        conn.execute("UPDATE modules SET is_active = ? WHERE code = ?", (1 if req.is_active else 0, module_code))
        log_audit_forensic(
            conn,
            actor=ctx.full_name,
            module="ADMIN_CONFIG",
            action="TOGGLE_MODULE",
            entity_id=module_code,
            details=f"Módulo {module_code} activo={req.is_active}",
            user_id=ctx.user_id,
            role_code=ctx.primary_role_code,
            ip_address=ctx.ip_address,
        )
        conn.commit()
        try:
            sync_rbac_store(conn, push_github=True, reason=f"toggle_module {module_code}")
        except Exception as _sync_err:
            print(f"[RBAC-SYNC] Error en toggle_module: {_sync_err}")
        return {"ok": True}
    finally:
        conn.close()


# ==============================================================================
# ALCANCES HO SAP (SCOPES) Y CATÁLOGO VIVO
# ==============================================================================

def _norm_gestor_key(name: str) -> str:
    import unicodedata, re
    s = unicodedata.normalize("NFD", str(name or "").strip().upper())
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    if "," in s:
        parts = [p.strip() for p in s.split(",", 1)]
        if len(parts) == 2 and parts[1]:
            s = f"{parts[1]} {parts[0]}"
    s = re.sub(r"[^A-Z0-9 ]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def _pretty_gestor_name(name: str) -> str:
    s = str(name or "").strip()
    if "," in s:
        parts = [p.strip() for p in s.split(",", 1)]
        if len(parts) == 2 and parts[1]:
            s = f"{parts[1]} {parts[0]}"
    if s.isupper():
        return s.title()
    return s


def _collect_all_ho_gestores(conn) -> list:
    """Combina los gestores de SQLite (workers + services) con los caches reales de SAP HO (ho_carteras_cache, cmh, bajas)."""
    import json, os

    base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    by_id: dict = {}
    by_norm: dict = {}

    def register(gid: str, name: str, wcount: int = 0, pcount: int = 0):
        gid_c = str(gid or "").strip()
        name_c = str(name or "").strip()
        if not name_c or name_c.upper() in ("SIN GESTOR", "N/A", "-", "NONE", "DESCONOCIDO"):
            return
        nk = _norm_gestor_key(name_c)
        if not nk or len(nk) < 3:
            return
        # Buscar si ya existe por ID o por prefijo de nombre normalizado (ej. "JORDI GIMENEZ" vs "JORDI GIMENEZ FERRER")
        existing = None
        if gid_c and gid_c in by_id:
            existing = by_id[gid_c]
        if existing is None and nk in by_norm:
            existing = by_norm[nk]
        if existing is None:
            tokens_n = nk.split()
            for k_prev, rec in by_norm.items():
                tokens_p = k_prev.split()
                if len(tokens_n) >= 2 and len(tokens_p) >= 2 and tokens_n[0] == tokens_p[0] and tokens_n[1][:5] == tokens_p[1][:5]:
                    existing = rec
                    break
        if existing is not None:
            if not existing["gestor_id"] and gid_c:
                existing["gestor_id"] = gid_c
            existing["workers_count"] = max(existing["workers_count"], int(wcount or 0))
            existing["projects_count"] = max(existing.get("projects_count", 0), int(pcount or 0))
            # Preferir nombre con tilde/corto legible si viene de workers
            if wcount > 0 and not name_c.isupper():
                existing["gestor"] = name_c
            if gid_c:
                by_id[gid_c] = existing
            by_norm[nk] = existing
            return

        rec = {
            "gestor_id": gid_c,
            "gestor": _pretty_gestor_name(name_c),
            "workers_count": int(wcount or 0),
            "projects_count": int(pcount or 0),
        }
        if gid_c:
            by_id[gid_c] = rec
        by_norm[nk] = rec

    # 1. SQLite workers
    for r in conn.execute(
        """SELECT gestor_id, gestor, COUNT(*) AS workers_count
           FROM workers WHERE COALESCE(gestor,'') != ''
           GROUP BY gestor_id, gestor ORDER BY workers_count DESC"""
    ).fetchall():
        register(r["gestor_id"], r["gestor"], wcount=r["workers_count"])

    # 2. SQLite services
    for r in conn.execute(
        """SELECT id_gestor, gestor, COUNT(*) AS projects_count
           FROM services WHERE COALESCE(gestor,'') != ''
           GROUP BY id_gestor, gestor ORDER BY projects_count DESC"""
    ).fetchall():
        register(r["id_gestor"], r["gestor"], pcount=r["projects_count"])

    # 3. Caches reales de SAP HO (incluye SIFU + BCL/Brocoli + todos los responsables de proyecto)
    for fn in ("ho_carteras_cache.json", "cmh_bcn_dataset.json", "bajas_empresa_sifu.json", "girona_data.json"):
        fp = os.path.join(base_dir, fn)
        if not os.path.isfile(fp):
            continue
        try:
            with open(fp, "r", encoding="utf-8") as fh:
                obj = json.load(fh)
        except Exception:
            continue

        def _walk(x, depth=0):
            if depth > 6:
                return
            if isinstance(x, dict):
                g = x.get("gestor") or x.get("nombre_gestor") or x.get("responsable") or x.get("gestor_nombre")
                gid = x.get("gestor_id") or x.get("id_gestor") or x.get("id_responsable") or ""
                if isinstance(g, str) and g.strip():
                    register(gid, g)
                for v in x.values():
                    if isinstance(v, (dict, list)):
                        _walk(v, depth + 1)
            elif isinstance(x, list):
                for it in x[:6000]:
                    if isinstance(it, (dict, list)):
                        _walk(it, depth + 1)

        _walk(obj)

    # Deduplicar resultados únicos por objeto
    unique = []
    seen_objs = set()
    for rec in list(by_norm.values()):
        oid = id(rec)
        if oid in seen_objs:
            continue
        seen_objs.add(oid)
        unique.append(rec)

    unique.sort(key=lambda r: (-r["workers_count"], -r.get("projects_count", 0), _norm_gestor_key(r["gestor"])))
    return unique


@router.get("/ho-catalog")
def get_ho_catalog(ctx: AuthContext = Depends(require_permission("admin:scopes:manage"))):
    """Devuelve la lista real y completa de gestores, clientes y proyectos de HO SAP para asignar en /admin."""
    conn = get_conn()
    try:
        gestores = _collect_all_ho_gestores(conn)
        clientes = [
            r[0]
            for r in conn.execute(
                """SELECT DISTINCT cliente FROM (
                       SELECT cliente FROM workers WHERE COALESCE(cliente,'') != ''
                       UNION
                       SELECT cliente FROM services WHERE COALESCE(cliente,'') != ''
                   ) ORDER BY cliente ASC"""
            ).fetchall()
        ]
        proyectos = [
            dict(r)
            for r in conn.execute(
                "SELECT id_proyecto, cliente, denominacion, gestor, id_gestor FROM services ORDER BY cliente ASC LIMIT 500"
            ).fetchall()
        ]
        return {"ok": True, "gestores": gestores, "clientes": clientes, "proyectos": proyectos}
    finally:
        conn.close()


@router.post("/users/{user_id}/scopes")
def add_user_scope(
    user_id: str,
    req: ScopeCreateRequest,
    ctx: AuthContext = Depends(require_permission("admin:scopes:manage")),
):
    st = req.scope_type.strip().upper()
    if st not in ("SAP_GESTOR", "CLIENT", "PROJECT", "TERRITORY"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Tipo de alcance inválido.")
    conn = get_conn()
    try:
        now_iso = datetime.now().isoformat(timespec="seconds")
        cur = conn.cursor()
        cur.execute(
            """INSERT INTO user_scopes (user_id, scope_type, scope_value, notes, created_at)
               VALUES (?, ?, ?, ?, ?)""",
            (user_id, st, req.scope_value.strip(), req.notes.strip(), now_iso),
        )
        sid = cur.lastrowid
        log_audit_forensic(
            conn,
            actor=ctx.full_name,
            module="ADMIN_SCOPES",
            action="ADD_SCOPE",
            entity_id=f"{user_id}:{sid}",
            details=f"Asignado alcance {st}={req.scope_value}",
            user_id=ctx.user_id,
            role_code=ctx.primary_role_code,
            ip_address=ctx.ip_address,
        )
        conn.commit()
        try:
            sync_rbac_store(conn, push_github=True, reason=f"add_scope {user_id}")
        except Exception as _sync_err:
            print(f"[RBAC-SYNC] Error en add_scope: {_sync_err}")
        return {"ok": True, "id": sid}
    finally:
        conn.close()


@router.delete("/scopes/{scope_id}")
def delete_user_scope(
    scope_id: int,
    ctx: AuthContext = Depends(require_permission("admin:scopes:manage")),
):
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM user_scopes WHERE id = ?", (scope_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Alcance no encontrado.")
        conn.execute("DELETE FROM user_scopes WHERE id = ?", (scope_id,))
        log_audit_forensic(
            conn,
            actor=ctx.full_name,
            module="ADMIN_SCOPES",
            action="DELETE_SCOPE",
            entity_id=str(scope_id),
            details=f"Eliminado alcance {row['scope_type']}={row['scope_value']} del usuario {row['user_id']}",
            user_id=ctx.user_id,
            role_code=ctx.primary_role_code,
            ip_address=ctx.ip_address,
        )
        conn.commit()
        try:
            sync_rbac_store(conn, push_github=True, reason=f"delete_scope {row['user_id']}")
        except Exception as _sync_err:
            print(f"[RBAC-SYNC] Error en delete_scope: {_sync_err}")
        return {"ok": True}
    finally:
        conn.close()


# ==============================================================================
# SESIONES ACTIVAS Y AUDITORÍA FORENSE
# ==============================================================================

@router.get("/sessions")
def list_sessions(ctx: AuthContext = Depends(require_permission("admin:sessions:manage"))):
    conn = get_conn()
    try:
        rows = conn.execute(
            """SELECT s.id, s.user_id, u.email, u.full_name, s.ip_address, s.user_agent,
                      s.created_at, s.expires_at, s.revoked_at
               FROM user_sessions s
               JOIN users u ON u.id = s.user_id
               ORDER BY s.created_at DESC LIMIT 100"""
        ).fetchall()
        return {"ok": True, "items": [dict(r) for r in rows]}
    finally:
        conn.close()


@router.post("/sessions/{session_id}/revoke")
def revoke_session(
    session_id: str,
    ctx: AuthContext = Depends(require_permission("admin:sessions:manage")),
):
    conn = get_conn()
    try:
        now_iso = datetime.now().isoformat(timespec="seconds")
        conn.execute("UPDATE user_sessions SET revoked_at = ? WHERE id = ?", (now_iso, session_id))
        log_audit_forensic(
            conn,
            actor=ctx.full_name,
            module="ADMIN_SESSIONS",
            action="REVOKE_SESSION",
            entity_id=session_id,
            details="Sesión revocada remotamente desde Backoffice Admin",
            user_id=ctx.user_id,
            role_code=ctx.primary_role_code,
            ip_address=ctx.ip_address,
        )
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


@router.get("/audit")
def get_admin_audit(
    limit: int = Query(default=150, le=500),
    module: Optional[str] = Query(default=None),
    actor: Optional[str] = Query(default=None),
    action: Optional[str] = Query(default=None),
    ctx: AuthContext = Depends(require_permission("admin:audit:view")),
):
    conn = get_conn()
    try:
        where = []
        params = []
        if module and module.upper() != "ALL":
            where.append("UPPER(module) = ?")
            params.append(module.upper())
        if actor and actor.strip():
            where.append("NORM(actor) LIKE ?")
            params.append(f"%{norm_text(actor)}%")
        if action and action.strip():
            where.append("UPPER(action) LIKE ?")
            params.append(f"%{action.strip().upper()}%")
        sql = "SELECT * FROM audit_log"
        if where:
            sql += " WHERE " + " AND ".join(where)
        sql += " ORDER BY id DESC LIMIT ?"
        params.append(limit)
        rows = conn.execute(sql, params).fetchall()
        return {"ok": True, "total": len(rows), "items": [dict(r) for r in rows]}
    finally:
        conn.close()
