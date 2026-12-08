# -*- coding: utf-8 -*-
"""
Motor RBAC + HO SAP Scope Resolver (Row-Level Security en servidor).
Resuelve dinámicamente los permisos y el conjunto exacto de trabajadores,
clientes y proyectos autorizados para cada usuario autenticado.
"""

import sqlite3
import time
import threading
from dataclasses import dataclass, field
from datetime import datetime
from typing import List, Set, Dict, Any, Optional, Callable, Tuple

from fastapi import Depends, HTTPException, Request, status

from .security import decode_access_token, norm_text, log_audit_forensic

# Fábrica de conexión inyectada desde sifu_unified_api.py para compartir DB_PATH y NORM()
_DB_FACTORY: Optional[Callable[[], sqlite3.Connection]] = None

# Caché en memoria con TTL de 60s para resolve_ho_sap_scope()
_SCOPE_CACHE_TTL = 60.0
_SCOPE_CACHE: Dict[Tuple[str, str, str, str], Tuple[float, "UserScope"]] = {}
_SCOPE_CACHE_LOCK = threading.Lock()


def invalidate_scope_cache(user_id: Optional[str] = None) -> None:
    """Invalida la caché de alcances HO SAP (global o para un usuario concreto)."""
    with _SCOPE_CACHE_LOCK:
        if user_id is None:
            _SCOPE_CACHE.clear()
        else:
            keys_to_del = [k for k in _SCOPE_CACHE if k[0] == user_id]
            for k in keys_to_del:
                _SCOPE_CACHE.pop(k, None)


def configure_db_factory(factory: Callable[[], sqlite3.Connection]) -> None:
    global _DB_FACTORY
    _DB_FACTORY = factory


def get_conn() -> sqlite3.Connection:
    if _DB_FACTORY is None:
        raise RuntimeError("DB factory no configurada en rbac_core.scope_engine")
    return _DB_FACTORY()


@dataclass
class UserScope:
    scope_type: str  # ALL | TEAM_GESTORES | SAP_GESTOR | ASSIGNED_CLIENTS | BRIGADA_ONLY
    is_unrestricted: bool = False
    brigada_only: bool = False
    gestor_ids: Set[str] = field(default_factory=set)
    gestor_names_norm: Set[str] = field(default_factory=set)
    client_names_norm: Set[str] = field(default_factory=set)
    project_ids: Set[str] = field(default_factory=set)
    worker_ids: Set[str] = field(default_factory=set)
    worker_dnis: Set[str] = field(default_factory=set)
    territories: Set[str] = field(default_factory=set)
    display_label: str = ""

    def to_summary(self) -> Dict[str, Any]:
        return {
            "scope_type": self.scope_type,
            "is_unrestricted": self.is_unrestricted,
            "brigada_only": self.brigada_only,
            "gestor_ids": sorted(self.gestor_ids),
            "clients_count": len(self.client_names_norm),
            "projects_count": len(self.project_ids),
            "workers_count": len(self.worker_ids),
            "display_label": self.display_label,
        }


@dataclass
class AuthContext:
    user_id: str
    email: str
    full_name: str
    sap_gestor_id: str
    sap_match_name: str
    must_change_password: bool
    session_id: str
    roles: List[Dict[str, Any]]
    role_codes: List[str]
    permissions: Set[str]
    modules: List[Dict[str, Any]]
    scope: UserScope
    ip_address: str = ""

    @property
    def primary_role_code(self) -> str:
        return self.role_codes[0] if self.role_codes else "NONE"

    def has_permission(self, perm_code: str) -> bool:
        if "ADMIN" in self.role_codes:
            return True
        return perm_code in self.permissions


def _extract_client_ip(request: Request) -> str:
    xff = request.headers.get("x-forwarded-for")
    if xff:
        return xff.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _resolve_scope_type(roles: List[Dict[str, Any]]) -> str:
    # Prioridad de mayor amplitud a menor si un usuario tiene varios roles
    order = ["ALL", "TEAM_GESTORES", "SAP_GESTOR", "ASSIGNED_CLIENTS", "BRIGADA_ONLY"]
    role_scopes = {r.get("default_scope_type", "SAP_GESTOR") for r in roles}
    for st in order:
        if st in role_scopes:
            return st
    return "SAP_GESTOR"


def resolve_ho_sap_scope(
    conn: sqlite3.Connection,
    user_row: sqlite3.Row,
    roles: List[Dict[str, Any]],
) -> UserScope:
    """
    Resuelve el alcance real contra las tablas sincronizadas de HO SAP
    (workers y services) y los alcances adicionales en user_scopes.
    Cacheado en memoria con TTL de 60 segundos.
    """
    scope_type = _resolve_scope_type(roles)
    user_id = user_row["id"]
    full_name = user_row["full_name"] or ""
    sap_gid = (user_row["sap_gestor_id"] or "").strip()
    sap_match = norm_text(user_row["sap_match_name"] or full_name)

    if scope_type == "ALL":
        return UserScope(
            scope_type="ALL",
            is_unrestricted=True,
            display_label="Acceso Global (Toda la Delegación)",
        )

    cache_key = (str(user_id), scope_type, sap_gid, sap_match)
    now = time.monotonic()
    with _SCOPE_CACHE_LOCK:
        cached = _SCOPE_CACHE.get(cache_key)
        if cached and (now - cached[0]) < _SCOPE_CACHE_TTL:
            return cached[1]

    # Cargar alcances explícitos del usuario
    extra_rows = conn.execute(
        "SELECT scope_type, scope_value FROM user_scopes WHERE user_id = ?",
        (user_id,),
    ).fetchall()

    gestor_ids: Set[str] = set()
    gestor_names_norm: Set[str] = set()
    explicit_clients_norm: Set[str] = set()
    explicit_projects: Set[str] = set()
    territories: Set[str] = set()

    if sap_gid:
        gestor_ids.add(sap_gid)
    if sap_match:
        gestor_names_norm.add(sap_match)

    for r in extra_rows:
        st = (r["scope_type"] or "").upper()
        val = (r["scope_value"] or "").strip()
        if not val:
            continue
        if st == "SAP_GESTOR":
            if val.isdigit():
                gestor_ids.add(val)
            else:
                gestor_names_norm.add(norm_text(val))
        elif st == "CLIENT":
            explicit_clients_norm.add(norm_text(val))
        elif st == "PROJECT":
            explicit_projects.add(val)
        elif st == "TERRITORY":
            territories.add(val.upper())

    result_scope: UserScope

    # 1. SUPERVISOR -> Solo Brigada BCN
    if scope_type == "BRIGADA_ONLY":
        w_rows = conn.execute(
            """SELECT id, dni, cliente, centro FROM workers
               WHERE UPPER(COALESCE(tipo_servicio,'')) LIKE '%BRIGADA%'
                  OR UPPER(COALESCE(centro,'')) LIKE '%BRIGADA%'
                  OR UPPER(COALESCE(cliente,'')) LIKE '%BRIGADA%'"""
        ).fetchall()
        s_rows = conn.execute(
            """SELECT id_proyecto, cliente FROM services
               WHERE UPPER(COALESCE(denominacion,'')) LIKE '%BRIGADA%'
                  OR UPPER(COALESCE(cliente,'')) LIKE '%BRIGADA%'"""
        ).fetchall()
        result_scope = UserScope(
            scope_type="BRIGADA_ONLY",
            brigada_only=True,
            worker_ids={r["id"] for r in w_rows if r["id"]},
            worker_dnis={r["dni"] for r in w_rows if r["dni"]},
            client_names_norm={norm_text(r["cliente"]) for r in w_rows if r["cliente"]}
            | {norm_text(r["cliente"]) for r in s_rows if r["cliente"]},
            project_ids={r["id_proyecto"] for r in s_rows if r["id_proyecto"]},
            display_label="Supervisión Operativa · Brigada BCN",
        )
    # 2. GESTOR BÁSICO -> Solo clientes asignados y trabajadores vinculados a esos clientes
    elif scope_type == "ASSIGNED_CLIENTS":
        clients_norm = set(explicit_clients_norm)
        # También detecta clientes asignados a su nombre/id en HO SAP (services)
        s_all = conn.execute("SELECT id_proyecto, cliente, gestor, id_gestor FROM services").fetchall()
        matched_projects: Set[str] = set(explicit_projects)
        for s in s_all:
            s_gid = (s["id_gestor"] or "").strip()
            s_gnorm = norm_text(s["gestor"])
            s_cnorm = norm_text(s["cliente"])
            if (
                (s_gid and s_gid in gestor_ids)
                or (s_gnorm and s_gnorm in gestor_names_norm)
                or (s_cnorm and s_cnorm in clients_norm)
                or (s["id_proyecto"] in explicit_projects)
            ):
                if s_cnorm:
                    clients_norm.add(s_cnorm)
                if s["id_proyecto"]:
                    matched_projects.add(s["id_proyecto"])

        # Derivar trabajadores vinculados a dichos clientes
        w_all = conn.execute("SELECT id, dni, cliente, centro FROM workers").fetchall()
        w_ids: Set[str] = set()
        w_dnis: Set[str] = set()
        for w in w_all:
            wc = norm_text(w["cliente"])
            wcentro = norm_text(w["centro"])
            if any(cn and (cn == wc or cn in wc or cn in wcentro) for cn in clients_norm):
                if w["id"]:
                    w_ids.add(w["id"])
                if w["dni"]:
                    w_dnis.add(w["dni"])

        result_scope = UserScope(
            scope_type="ASSIGNED_CLIENTS",
            gestor_ids=gestor_ids,
            gestor_names_norm=gestor_names_norm,
            client_names_norm=clients_norm,
            project_ids=matched_projects,
            worker_ids=w_ids,
            worker_dnis=w_dnis,
            territories=territories,
            display_label=f"Clientes Asignados ({len(clients_norm)} clientes · {len(w_ids)} trabajadores)",
        )
    else:
        # 3. GESTOR DE SERVICIOS (SAP_GESTOR) o COORDINADOR (TEAM_GESTORES)
        # Resuelve primero trabajadores asignados a su(s) gestor_id / nombre en HO SAP
        w_all = conn.execute("SELECT id, dni, gestor, gestor_id, cliente, centro FROM workers").fetchall()
        w_ids = set()
        w_dnis = set()
        derived_clients: Set[str] = set(explicit_clients_norm)

        for w in w_all:
            w_gid = (w["gestor_id"] or "").strip()
            w_gnorm = norm_text(w["gestor"])
            if (w_gid and w_gid in gestor_ids) or (
                w_gnorm and any(gn and (gn == w_gnorm or gn in w_gnorm or w_gnorm in gn) for gn in gestor_names_norm)
            ):
                if w["id"]:
                    w_ids.add(w["id"])
                if w["dni"]:
                    w_dnis.add(w["dni"])
                if w["cliente"]:
                    derived_clients.add(norm_text(w["cliente"]))

        # Deriva proyectos asociados a esos trabajadores o asignados a ese gestor en HO SAP
        s_all = conn.execute("SELECT id_proyecto, cliente, gestor, id_gestor FROM services").fetchall()
        derived_projects: Set[str] = set(explicit_projects)
        for s in s_all:
            s_gid = (s["id_gestor"] or "").strip()
            s_gnorm = norm_text(s["gestor"])
            s_cnorm = norm_text(s["cliente"])
            if (
                (s_gid and s_gid in gestor_ids)
                or (s_gnorm and any(gn and (gn == s_gnorm or gn in s_gnorm or s_gnorm in gn) for gn in gestor_names_norm))
                or (s_cnorm and s_cnorm in derived_clients)
            ):
                if s["id_proyecto"]:
                    derived_projects.add(s["id_proyecto"])
                if s_cnorm:
                    derived_clients.add(s_cnorm)

        label = (
            f"Equipo Coordinado ({len(gestor_ids) or len(gestor_names_norm)} gestores · {len(w_ids)} operarios)"
            if scope_type == "TEAM_GESTORES"
            else f"Cartera HO SAP: {full_name} ({len(w_ids)} operarios)"
        )

        result_scope = UserScope(
            scope_type=scope_type,
            gestor_ids=gestor_ids,
            gestor_names_norm=gestor_names_norm,
            client_names_norm=derived_clients,
            project_ids=derived_projects,
            worker_ids=w_ids,
            worker_dnis=w_dnis,
            territories=territories,
            display_label=label,
        )

    with _SCOPE_CACHE_LOCK:
        _SCOPE_CACHE[cache_key] = (time.monotonic(), result_scope)
    return result_scope


def build_auth_context(conn: sqlite3.Connection, user_id: str, session_id: str, ip_address: str = "") -> AuthContext:
    user_row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    if not user_row or not user_row["is_active"]:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Usuario inactivo o no encontrado")

    role_rows = conn.execute(
        """SELECT r.* FROM roles r
           JOIN user_roles ur ON ur.role_id = r.id
           WHERE ur.user_id = ?
           ORDER BY r.priority DESC""",
        (user_id,),
    ).fetchall()
    roles = [dict(r) for r in role_rows]
    role_codes = [r["code"] for r in roles]

    perm_rows = conn.execute(
        """SELECT DISTINCT p.code, p.module_code, p.action
           FROM permissions p
           JOIN role_permissions rp ON rp.permission_id = p.id
           JOIN user_roles ur ON ur.role_id = rp.role_id
           WHERE ur.user_id = ?""",
        (user_id,),
    ).fetchall()
    permissions = {r["code"] for r in perm_rows}

    # Módulos autorizados (activos en BD y con al menos permiso :view o rol ADMIN)
    all_modules = conn.execute(
        "SELECT * FROM modules WHERE is_active = 1 ORDER BY sort_order ASC"
    ).fetchall()
    is_admin = "ADMIN" in role_codes
    allowed_modules = []
    for m in all_modules:
        m_code = m["code"]
        has_view = is_admin or f"{m_code}:view" in permissions or (m_code == "admin" and "admin:panel:view" in permissions)
        if has_view:
            allowed_modules.append(dict(m))

    scope = resolve_ho_sap_scope(conn, user_row, roles)

    return AuthContext(
        user_id=user_row["id"],
        email=user_row["email"],
        full_name=user_row["full_name"],
        sap_gestor_id=user_row["sap_gestor_id"] or "",
        sap_match_name=user_row["sap_match_name"] or "",
        must_change_password=bool(user_row["must_change_password"]),
        session_id=session_id,
        roles=roles,
        role_codes=role_codes,
        permissions=permissions,
        modules=allowed_modules,
        scope=scope,
        ip_address=ip_address,
    )


def get_current_user(request: Request) -> AuthContext:
    """Dependencia FastAPI obligatoria: valida JWT y sesión activa en BD."""
    auth_header = request.headers.get("authorization", "")
    token = ""
    if auth_header.lower().startswith("bearer "):
        token = auth_header[7:].strip()
    elif request.cookies.get("sifu_access_token"):
        token = request.cookies.get("sifu_access_token", "").strip()
    elif request.query_params.get("token"):
        # Para streams SSE (EventSource no soporta Authorization header nativamente)
        token = request.query_params.get("token", "").strip()

    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sesión requerida. Por favor inicia sesión.",
        )

    payload = decode_access_token(token)
    if not payload:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token inválido o expirado.",
        )

    user_id = payload.get("sub")
    session_id = payload.get("sid")
    ip_address = _extract_client_ip(request)

    conn = get_conn()
    try:
        sess = conn.execute(
            "SELECT id, revoked_at, expires_at FROM user_sessions WHERE id = ? AND user_id = ?",
            (session_id, user_id),
        ).fetchone()
        if not sess or sess["revoked_at"] is not None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Sesión revocada o cerrada.",
            )
        if sess["expires_at"] < datetime.now().isoformat(timespec="seconds"):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Sesión expirada.",
            )
        return build_auth_context(conn, user_id, session_id, ip_address=ip_address)
    finally:
        conn.close()


def get_optional_user(request: Request) -> Optional[AuthContext]:
    """Permite leer usuario si viene autenticado sin romper llamadas públicas de health."""
    try:
        return get_current_user(request)
    except HTTPException:
        return None


def require_permission(perm_code: str):
    """Fábrica de dependencias FastAPI para control granular por módulo y acción."""
    def _checker(ctx: AuthContext = Depends(get_current_user)) -> AuthContext:
        if not ctx.has_permission(perm_code):
            conn = get_conn()
            try:
                log_audit_forensic(
                    conn,
                    actor=ctx.full_name,
                    module=perm_code.split(":")[0].upper(),
                    action="ACCESS_DENIED",
                    entity_id=perm_code,
                    details=f"Intento sin permiso requerido: {perm_code}",
                    user_id=ctx.user_id,
                    role_code=ctx.primary_role_code,
                    ip_address=ctx.ip_address,
                )
                conn.commit()
            finally:
                conn.close()
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"No tienes permisos para esta acción ({perm_code}).",
            )
        return ctx
    return _checker


def enforce_gestor_access(ctx: AuthContext, requested_gestor: Optional[str]) -> Optional[str]:
    """
    Valida que el parámetro ?gestor=... no intente acceder a la cartera de otro gestor.
    Si el usuario es restringido y pide otro gestor, lanza 403 y audita el intento.
    """
    if ctx.scope.is_unrestricted:
        return requested_gestor

    if not requested_gestor or requested_gestor.lower() in ("todos", "all", ""):
        return None  # El filtrado se aplicará por ctx.scope.worker_ids / gestor_ids

    req_norm = norm_text(requested_gestor)
    allowed = (
        requested_gestor.strip() in ctx.scope.gestor_ids
        or any(
            gn and (gn == req_norm or gn in req_norm or req_norm in gn)
            for gn in ctx.scope.gestor_names_norm
        )
    )
    if not allowed:
        conn = get_conn()
        try:
            log_audit_forensic(
                conn,
                actor=ctx.full_name,
                module="SECURITY",
                action="UNAUTHORIZED_SCOPE_ATTEMPT",
                entity_id=requested_gestor,
                details=f"Intento de consulta sobre gestor fuera de alcance: {requested_gestor}",
                user_id=ctx.user_id,
                role_code=ctx.primary_role_code,
                ip_address=ctx.ip_address,
            )
            conn.commit()
        finally:
            conn.close()
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Acceso denegado: no puedes consultar datos de otro gestor.",
        )
    return requested_gestor


def worker_in_scope(ctx: AuthContext, worker: Dict[str, Any]) -> bool:
    if ctx.scope.is_unrestricted:
        return True
    wid = worker.get("id")
    dni = worker.get("dni")
    if wid and wid in ctx.scope.worker_ids:
        return True
    if dni and dni in ctx.scope.worker_dnis:
        return True
    return False


def service_in_scope(ctx: AuthContext, service: Dict[str, Any]) -> bool:
    if ctx.scope.is_unrestricted:
        return True
    pid = service.get("id_proyecto")
    if pid and pid in ctx.scope.project_ids:
        return True
    cnorm = norm_text(service.get("cliente"))
    if cnorm and cnorm in ctx.scope.client_names_norm:
        return True
    return False
