# -*- coding: utf-8 -*-
"""
Endpoints operativos filtrados por RBAC + HO SAP Scope (Row-Level Security):
- Módulo 1: Cartera Operativa (trabajadores, clientes, proyectos)
- Módulo 4: Control Horario (estado fichajes + regularizaciones)
- Módulo 5: Brigada BCN (operarios brigada, servicios brigada y partes diarios)
"""

from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel

from .security import norm_text, log_audit_forensic
from .scope_engine import (
    AuthContext,
    get_conn,
    get_current_user,
    require_permission,
    enforce_gestor_access,
    worker_in_scope,
    service_in_scope,
)

router = APIRouter(prefix="/api/v2/data", tags=["Scoped Operational Data"])


class BrigadaPartCreate(BaseModel):
    fecha: str
    cliente: str
    proyecto: str = ""
    centro: str = ""
    operario_id: str = ""
    operario_nombre: str = ""
    tipo_trabajo: str = "LIMPIEZA ESPECIAL"
    prioridad: str = "MEDIA"
    horas_estimadas: float = 0.0
    observaciones: str = ""


class BrigadaPartUpdate(BaseModel):
    estado: Optional[str] = None
    prioridad: Optional[str] = None
    horas_estimadas: Optional[float] = None
    observaciones: Optional[str] = None
    operario_id: Optional[str] = None
    operario_nombre: Optional[str] = None


@router.get("/scope-summary")
def get_scope_summary(ctx: AuthContext = Depends(get_current_user)):
    return {
        "ok": True,
        "user": ctx.full_name,
        "roles": ctx.role_codes,
        "scope": ctx.scope.to_summary(),
    }


@router.get("/cartera")
def get_scoped_cartera(
    gestor: Optional[str] = Query(default=None),
    search: Optional[str] = Query(default=""),
    territorio: Optional[str] = Query(default="todos"),
    ctx: AuthContext = Depends(require_permission("operations:view")),
):
    """
    Módulo 1 - Cartera Operativa.
    Devuelve únicamente trabajadores, clientes y proyectos autorizados
    según la asignación real en HO SAP (o clientes asignados en Gestor Básico).
    """
    effective_gestor = enforce_gestor_access(ctx, gestor)
    conn = get_conn()
    try:
        workers_raw = [dict(r) for r in conn.execute("SELECT * FROM workers ORDER BY nombre ASC").fetchall()]
        services_raw = [dict(r) for r in conn.execute("SELECT * FROM services ORDER BY cliente ASC").fetchall()]

        # 1. Filtrado estricto de seguridad por alcance HO SAP
        workers = [w for w in workers_raw if worker_in_scope(ctx, w)]
        services = [s for s in services_raw if service_in_scope(ctx, s)]

        # 2. Filtros adicionales de UI (solo si el usuario tiene permiso sobre ellos)
        if effective_gestor and effective_gestor.lower() not in ("todos", "all"):
            g_norm = norm_text(effective_gestor)
            workers = [
                w for w in workers
                if w.get("gestor_id") == effective_gestor or g_norm in norm_text(w.get("gestor"))
            ]
            services = [
                s for s in services
                if s.get("id_gestor") == effective_gestor or g_norm in norm_text(s.get("gestor"))
            ]

        if territorio and territorio.lower() not in ("todos", "all"):
            t_up = territorio.upper()
            workers = [w for w in workers if (w.get("territorio") or "").upper() == t_up]

        if search and search.strip():
            q = norm_text(search)
            workers = [
                w for w in workers
                if q in norm_text(w.get("nombre"))
                or q in norm_text(w.get("cliente"))
                or q in norm_text(w.get("centro"))
                or q in norm_text(w.get("dni"))
            ]
            services = [
                s for s in services
                if q in norm_text(s.get("cliente"))
                or q in norm_text(s.get("denominacion"))
                or q in norm_text(s.get("id_proyecto"))
            ]

        # Agrupación de clientes únicos autorizados
        clients_map = {}
        for w in workers:
            c = (w.get("cliente") or w.get("centro") or "SIN CLIENTE").strip()
            if c not in clients_map:
                clients_map[c] = {"cliente": c, "trabajadores": 0, "bajas_it": 0, "vacaciones": 0, "gestores": set()}
            clients_map[c]["trabajadores"] += 1
            if w.get("is_baja_it"):
                clients_map[c]["bajas_it"] += 1
            if w.get("is_vacaciones"):
                clients_map[c]["vacaciones"] += 1
            if w.get("gestor"):
                clients_map[c]["gestores"].add(w["gestor"])

        clients = [
            {**v, "gestores": sorted(v["gestores"])}
            for v in sorted(clients_map.values(), key=lambda x: x["trabajadores"], reverse=True)
        ]

        return {
            "ok": True,
            "scope": ctx.scope.to_summary(),
            "kpis": {
                "trabajadores": len(workers),
                "clientes": len(clients),
                "proyectos": len(services),
                "bajas_it": sum(1 for w in workers if w.get("is_baja_it")),
                "vacaciones": sum(1 for w in workers if w.get("is_vacaciones")),
            },
            "workers": workers,
            "clients": clients,
            "projects": services,
        }
    finally:
        conn.close()


@router.get("/control-horario")
def get_scoped_control_horario(
    gestor: Optional[str] = Query(default=None),
    estado: Optional[str] = Query(default="todos"),
    search: Optional[str] = Query(default=""),
    ctx: AuthContext = Depends(require_permission("time_tracking:view")),
):
    """
    Módulo 4 - Control Horario.
    Habilitado para todos los roles autenticados con time_tracking:view (acotado al alcance RBAC de cada cuenta).
    """
    effective_gestor = enforce_gestor_access(ctx, gestor)
    conn = get_conn()
    try:
        workers_raw = [dict(r) for r in conn.execute("SELECT * FROM workers ORDER BY nombre ASC").fetchall()]
        workers = [w for w in workers_raw if worker_in_scope(ctx, w)]

        if effective_gestor and effective_gestor.lower() not in ("todos", "all"):
            g_norm = norm_text(effective_gestor)
            workers = [
                w for w in workers
                if w.get("gestor_id") == effective_gestor or g_norm in norm_text(w.get("gestor"))
            ]

        if estado and estado.lower() not in ("todos", "all"):
            est_up = estado.upper()
            workers = [w for w in workers if (w.get("estado_hoy") or "").upper() == est_up]

        if search and search.strip():
            q = norm_text(search)
            workers = [
                w for w in workers
                if q in norm_text(w.get("nombre"))
                or q in norm_text(w.get("cliente"))
                or q in norm_text(w.get("dni"))
            ]

        # Regularizaciones filtradas por trabajadores en alcance (O(R + W) con set pre-normalizado)
        regs_raw = [dict(r) for r in conn.execute("SELECT * FROM regularizaciones ORDER BY id DESC LIMIT 200").fetchall()]
        if ctx.scope.is_unrestricted:
            regs = regs_raw
        else:
            worker_names_norm = {norm_text(w.get("nombre")) for w in workers if w.get("nombre")}
            regs = [
                r for r in regs_raw
                if r.get("worker_id") in ctx.scope.worker_ids
                or (r.get("worker_name") and norm_text(r.get("worker_name")) in worker_names_norm)
            ]

        fichados = sum(1 for w in workers if (w.get("estado_hoy") or "").upper() == "FICHADO")
        no_fichados = sum(
            1 for w in workers
            if (w.get("estado_hoy") or "").upper() == "NO_FICHADO"
            and not w.get("is_baja_it")
            and not w.get("is_vacaciones")
        )
        return {
            "ok": True,
            "scope": ctx.scope.to_summary(),
            "kpis": {
                "total": len(workers),
                "fichados": fichados,
                "no_fichados": no_fichados,
                "bajas_it": sum(1 for w in workers if w.get("is_baja_it")),
                "vacaciones": sum(1 for w in workers if w.get("is_vacaciones")),
                "regularizaciones": len(regs),
            },
            "workers": workers,
            "regularizaciones": regs,
        }
    finally:
        conn.close()


def _is_brigada_worker(w: dict) -> bool:
    txt = f"{w.get('tipo_servicio', '')} {w.get('centro', '')} {w.get('cliente', '')}".upper()
    return "BRIGADA" in txt or "ESPECIAL" in txt or "CRISTAL" in txt


def _is_brigada_service(s: dict) -> bool:
    txt = f"{s.get('denominacion', '')} {s.get('cliente', '')}".upper()
    return "BRIGADA" in txt or "ESPECIAL" in txt or "CRISTAL" in txt


@router.get("/brigada")
def get_brigada_bcn(
    estado: Optional[str] = Query(default="todos"),
    search: Optional[str] = Query(default=""),
    ctx: AuthContext = Depends(require_permission("brigada_bcn:view")),
):
    """
    Módulo 5 - Brigada BCN.
    Accesible para Admin, Coordinador, Gestor de Servicios, Gestor Básico y Supervisor.
    Filtra por brigada y por alcance del usuario (Supervisor ve toda la Brigada BCN).
    """
    conn = get_conn()
    try:
        workers_raw = [dict(r) for r in conn.execute("SELECT * FROM workers ORDER BY nombre ASC").fetchall()]
        services_raw = [dict(r) for r in conn.execute("SELECT * FROM services ORDER BY cliente ASC").fetchall()]
        parts_raw = [dict(r) for r in conn.execute("SELECT * FROM brigada_parts ORDER BY id DESC LIMIT 200").fetchall()]

        if ctx.scope.is_unrestricted or ctx.scope.brigada_only:
            brigada_workers = [w for w in workers_raw if _is_brigada_worker(w)]
            brigada_services = [s for s in services_raw if _is_brigada_service(s)]
            parts = parts_raw
        else:
            brigada_workers = [w for w in workers_raw if worker_in_scope(ctx, w) and _is_brigada_worker(w)]
            brigada_services = [s for s in services_raw if service_in_scope(ctx, s) and _is_brigada_service(s)]
            parts = [
                p for p in parts_raw
                if (p.get("gestor_id") and p["gestor_id"] in ctx.scope.gestor_ids)
                or norm_text(p.get("cliente")) in ctx.scope.client_names_norm
                or p.get("created_by_user_id") == ctx.user_id
            ]

        if estado and estado.lower() not in ("todos", "all"):
            parts = [p for p in parts if (p.get("estado") or "").upper() == estado.upper()]

        if search and search.strip():
            q = norm_text(search)
            brigada_workers = [
                w for w in brigada_workers
                if q in norm_text(w.get("nombre")) or q in norm_text(w.get("cliente")) or q in norm_text(w.get("centro"))
            ]
            parts = [
                p for p in parts
                if q in norm_text(p.get("cliente"))
                or q in norm_text(p.get("operario_nombre"))
                or q in norm_text(p.get("tipo_trabajo"))
                or q in norm_text(p.get("observaciones"))
            ]

        return {
            "ok": True,
            "scope": ctx.scope.to_summary(),
            "can_create": ctx.has_permission("brigada_bcn:create"),
            "can_edit": ctx.has_permission("brigada_bcn:edit"),
            "can_approve": ctx.has_permission("brigada_bcn:approve"),
            "kpis": {
                "operarios_brigada": len(brigada_workers),
                "servicios_brigada": len(brigada_services),
                "partes_totales": len(parts),
                "partes_pendientes": sum(1 for p in parts if (p.get("estado") or "").upper() == "PENDIENTE"),
                "partes_en_curso": sum(1 for p in parts if (p.get("estado") or "").upper() == "EN_CURSO"),
                "partes_completados": sum(1 for p in parts if (p.get("estado") or "").upper() in ("COMPLETADO", "APROBADO")),
            },
            "workers": brigada_workers,
            "services": brigada_services,
            "parts": parts,
        }
    finally:
        conn.close()


@router.post("/brigada/parts")
def create_brigada_part(
    req: BrigadaPartCreate,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:create")),
):
    conn = get_conn()
    try:
        now_iso = datetime.now().isoformat(timespec="seconds")
        cur = conn.cursor()
        cur.execute(
            """INSERT INTO brigada_parts
               (created_at, updated_at, created_by_user_id, created_by_name,
                fecha, cliente, proyecto, centro, operario_id, operario_nombre,
                gestor_id, gestor_nombre, tipo_trabajo, estado, prioridad, horas_estimadas, observaciones)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDIENTE', ?, ?, ?)""",
            (
                now_iso,
                now_iso,
                ctx.user_id,
                ctx.full_name,
                req.fecha,
                req.cliente.strip(),
                req.proyecto.strip(),
                req.centro.strip(),
                req.operario_id.strip(),
                req.operario_nombre.strip(),
                ctx.sap_gestor_id,
                ctx.full_name,
                req.tipo_trabajo.strip(),
                req.prioridad.upper(),
                float(req.horas_estimadas or 0),
                req.observaciones.strip(),
            ),
        )
        part_id = cur.lastrowid
        log_audit_forensic(
            conn,
            actor=ctx.full_name,
            module="BRIGADA_BCN",
            action="CREATE_PART",
            entity_id=str(part_id),
            details=f"Parte Brigada {req.cliente} ({req.tipo_trabajo}) · {req.fecha}",
            user_id=ctx.user_id,
            role_code=ctx.primary_role_code,
            ip_address=ctx.ip_address,
            after_obj=req.model_dump(),
        )
        conn.commit()
        return {"ok": True, "id": part_id}
    finally:
        conn.close()


@router.put("/brigada/parts/{part_id}")
def update_brigada_part(
    part_id: int,
    req: BrigadaPartUpdate,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:edit")),
):
    conn = get_conn()
    try:
        existing = conn.execute("SELECT * FROM brigada_parts WHERE id = ?", (part_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Parte no encontrado.")
        before_dict = dict(existing)

        new_estado = (req.estado or existing["estado"]).upper()
        if new_estado == "APROBADO" and not ctx.has_permission("brigada_bcn:approve"):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="No tienes permiso para aprobar partes.")

        now_iso = datetime.now().isoformat(timespec="seconds")
        approved_by = ctx.full_name if new_estado == "APROBADO" else existing["approved_by"]
        approved_at = now_iso if new_estado == "APROBADO" else existing["approved_at"]

        conn.execute(
            """UPDATE brigada_parts
               SET estado = ?, prioridad = ?, horas_estimadas = ?, observaciones = ?,
                   operario_id = ?, operario_nombre = ?, updated_at = ?, approved_by = ?, approved_at = ?
               WHERE id = ?""",
            (
                new_estado,
                (req.prioridad or existing["prioridad"]).upper(),
                float(req.horas_estimadas if req.horas_estimadas is not None else existing["horas_estimadas"]),
                req.observaciones if req.observaciones is not None else existing["observaciones"],
                req.operario_id if req.operario_id is not None else existing["operario_id"],
                req.operario_nombre if req.operario_nombre is not None else existing["operario_nombre"],
                now_iso,
                approved_by,
                approved_at,
                part_id,
            ),
        )
        after_dict = dict(conn.execute("SELECT * FROM brigada_parts WHERE id = ?", (part_id,)).fetchone())
        log_audit_forensic(
            conn,
            actor=ctx.full_name,
            module="BRIGADA_BCN",
            action="UPDATE_PART",
            entity_id=str(part_id),
            details=f"Estado: {before_dict['estado']} -> {new_estado}",
            user_id=ctx.user_id,
            role_code=ctx.primary_role_code,
            ip_address=ctx.ip_address,
            before_obj=before_dict,
            after_obj=after_dict,
        )
        conn.commit()
        return {"ok": True, "item": after_dict}
    finally:
        conn.close()
