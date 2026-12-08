# -*- coding: utf-8 -*-
"""
Router FastAPI del Módulo 5 — Brigadas BCN (Control Tower Operativa).
Incluye: Dashboard KPIs, 5.1 Descubiertos, 5.2 Motor de Asignación + WhatsApp,
5.3 Calendario Operativo, 5.4 Equipo, 5.5 Vacaciones + Alertas Conflicto,
5.6 Médicos/Permisos, 5.7 Servicios Especiales + Recurrencias, 5.8 CAE Semáforo,
5.9 Informes, Auditoría Forense, Parte Matutino, Sync Excel y Exportación XLSX.
"""

import io
import json
import os
import re
import urllib.parse
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from brigadas_db import (
    DEFAULT_EXCEL_PATH,
    calc_cae_semaforo,
    compute_hours,
    infer_zona_operativa,
    init_brigadas_db,
    intervals_overlap,
    norm_name,
    now_iso,
    parse_hhmm,
    today_iso,
)
from rbac_core.scope_engine import AuthContext, get_conn, require_permission
from rbac_core.security import log_audit_forensic

router = APIRouter(prefix="/api/brigadas", tags=["Módulo 5 - Brigadas BCN"])


# ==============================================================================
# MODELOS PYDANTIC
# ==============================================================================


class UncoveredCreate(BaseModel):
    fecha: str
    cliente: str
    centro: str = ""
    service_id: Optional[str] = None
    zona_operativa: str = ""
    gestor_id: str = ""
    gestor_nombre: str = ""
    trabajador_ausente_nombre: str = ""
    motivo: str = "OTRO"
    hora_inicio: str = "08:00"
    hora_fin: str = "14:00"
    horas: Optional[float] = None
    prioridad: str = "MEDIA"
    requiere_vehiculo: int = 0
    requiere_cae: int = 0
    estado: str = "PENDIENTE"
    observaciones: str = ""


class UncoveredUpdate(BaseModel):
    fecha: Optional[str] = None
    cliente: Optional[str] = None
    centro: Optional[str] = None
    zona_operativa: Optional[str] = None
    motivo: Optional[str] = None
    hora_inicio: Optional[str] = None
    hora_fin: Optional[str] = None
    horas: Optional[float] = None
    prioridad: Optional[str] = None
    requiere_vehiculo: Optional[int] = None
    requiere_cae: Optional[int] = None
    estado: Optional[str] = None
    observaciones: Optional[str] = None
    obs_color: Optional[str] = None
    trabajador_texto: Optional[str] = None
    assigned_worker_id: Optional[int] = None


class AssignmentCreate(BaseModel):
    uncovered_id: int
    worker_id: int
    send_whatsapp: bool = True
    mark_covered: bool = False
    force_override: bool = False


class AssignmentRespond(BaseModel):
    respuesta: str  # ACEPTADO | NO_DISPONIBLE
    motivo_rechazo: str = ""


class WorkerCreate(BaseModel):
    nombre: str
    telefono: str = ""
    categoria: str = "BRIGADA"
    es_brigada: int = 1
    es_emergencias: int = 0
    es_jefe_brigada: int = 0
    es_preparador: int = 0
    vehiculo_empresa: int = 0
    vehiculo_propio: int = 0
    tiene_moto: int = 0
    matricula: str = ""
    poblacion: str = ""
    zona_operativa: str = ""
    max_horas_dia: float = 8.0
    estado: str = "ACTIVO"
    suplente_habitual_1: str = ""
    suplente_habitual_2: str = ""
    observaciones: str = ""


class WorkerUpdate(BaseModel):
    nombre: Optional[str] = None
    telefono: Optional[str] = None
    categoria: Optional[str] = None
    es_brigada: Optional[int] = None
    es_emergencias: Optional[int] = None
    es_jefe_brigada: Optional[int] = None
    es_preparador: Optional[int] = None
    vehiculo_empresa: Optional[int] = None
    vehiculo_propio: Optional[int] = None
    tiene_moto: Optional[int] = None
    matricula: Optional[str] = None
    poblacion: Optional[str] = None
    zona_operativa: Optional[str] = None
    max_horas_dia: Optional[float] = None
    estado: Optional[str] = None
    suplente_habitual_1: Optional[str] = None
    suplente_habitual_2: Optional[str] = None
    observaciones: Optional[str] = None


class AbsenceCreate(BaseModel):
    worker_id: int
    tipo: str = "VACACIONES"
    fecha_inicio: str
    fecha_fin: str
    estado: str = "APROBADA"
    observaciones: str = ""


class MedicalPermitCreate(BaseModel):
    worker_id: int
    fecha: str
    tipo: str = "VISITA_MEDICA"
    hora_inicio: str = ""
    hora_fin: str = ""
    restriccion_tipo: str = "FRANJA"
    restriccion_texto: str = ""


class SpecialServiceCreate(BaseModel):
    cliente: str
    centro: str = ""
    tipo_trabajo: str = "CRISTALES"
    fecha: str
    hora_inicio: str = "08:00"
    hora_fin: str = "14:00"
    horas: Optional[float] = None
    responsable_id: Optional[int] = None
    operarios_ids: List[int] = []
    gestor_nombre: str = ""
    estado: str = "PROGRAMADO"
    frecuencia: str = "PUNTUAL"
    observaciones: str = ""


class SpecialServiceUpdate(BaseModel):
    cliente: Optional[str] = None
    centro: Optional[str] = None
    tipo_trabajo: Optional[str] = None
    fecha: Optional[str] = None
    hora_inicio: Optional[str] = None
    hora_fin: Optional[str] = None
    horas: Optional[float] = None
    responsable_id: Optional[int] = None
    operarios_ids: Optional[List[int]] = None
    gestor_nombre: Optional[str] = None
    estado: Optional[str] = None
    frecuencia: Optional[str] = None
    observaciones: Optional[str] = None


class RecurrenceCreate(BaseModel):
    cliente: str
    tipo_trabajo: str = "CRISTALES"
    frecuencia: str = "MENSUAL"
    dia_preferente: str = ""
    operarios_req: int = 1
    horas_estimadas: float = 4.0
    observaciones: str = ""


class CaeUpsert(BaseModel):
    worker_id: int
    cliente: str
    formacion_ok: str = "OK"
    accesos_ok: str = "PENDIENTE"
    revision_medica_ok: str = "OK"
    documentacion_ok: str = "OK"
    jira_ticket: str = ""
    fecha_caducidad: Optional[str] = None
    observaciones: str = ""


class WhatsAppSendRequest(BaseModel):
    assignment_id: Optional[int] = None
    special_service_id: Optional[int] = None
    worker_id: int
    custom_message: Optional[str] = None


# ==============================================================================
# UTILIDADES INTERNAS (WHATSAPP, SCORING, CONFLICTOS)
# ==============================================================================


def _db():
    conn = get_conn()
    init_brigadas_db(conn)
    return conn


def _clean_phone_es(phone: str) -> str:
    digits = re.sub(r"\D", "", phone or "")
    if len(digits) == 9 and digits[0] in ("6", "7", "8", "9"):
        return "34" + digits
    return digits


def _format_date_es(iso_date: str) -> str:
    try:
        return datetime.strptime(iso_date[:10], "%Y-%m-%d").strftime("%d/%m/%Y")
    except Exception:
        return iso_date


def _build_whatsapp_message(unc: dict) -> str:
    cliente = unc.get("cliente", "")
    if unc.get("centro"):
        cliente = f"{cliente} ({unc['centro']})"
    fecha_es = _format_date_es(unc.get("fecha", ""))
    horario = f"{unc.get('hora_inicio') or '--:--'} - {unc.get('hora_fin') or '--:--'}"
    horas = unc.get("horas") or 0
    obs = unc.get("observaciones") or f"Cobertura ({unc.get('motivo', 'Servicio')})"
    return (
        f"CLIENTE: {cliente}\n"
        f"FECHA: {fecha_es}\n"
        f"HORARIO: {horario}\n"
        f"HORAS: {horas}\n"
        f"OBSERVACIONES: {obs}\n\n"
        f"Responder: ✅ ACEPTADO  ❌ NO DISPONIBLE"
    )


def _build_wa_link(phone: str, message: str) -> str:
    clean = _clean_phone_es(phone)
    encoded = urllib.parse.quote(message, safe="")
    if clean:
        return f"https://wa.me/{clean}?text={encoded}"
    return f"https://wa.me/?text={encoded}"


def _audit(conn, ctx: AuthContext, action: str, entity_id: str, details: str, before=None, after=None):
    log_audit_forensic(
        conn,
        user_id=ctx.user_id,
        actor=ctx.full_name,
        role_code=",".join(ctx.role_codes),
        module="BRIGADA_BCN",
        action=action,
        entity_id=str(entity_id),
        details=details,
        before_obj=before,
        after_obj=after,
    )


def _worker_day_schedule(conn, worker_id: int, fecha: str) -> Dict[str, Any]:
    """Devuelve toda la carga del trabajador en una fecha: ausencias, médicos, descubiertos y especiales."""
    absences = [
        dict(r)
        for r in conn.execute(
            """
            SELECT * FROM brigada_absences
            WHERE worker_id = ? AND estado IN ('APROBADA', 'ACTIVA', 'SOLICITADA')
              AND fecha_inicio <= ? AND fecha_fin >= ?
            """,
            (worker_id, fecha, fecha),
        ).fetchall()
    ]
    medical = [
        dict(r)
        for r in conn.execute(
            "SELECT * FROM brigada_medical_permits WHERE worker_id = ? AND fecha = ?",
            (worker_id, fecha),
        ).fetchall()
    ]
    unc_assigns = [
        dict(r)
        for r in conn.execute(
            """
            SELECT a.id AS assignment_id, a.estado_asignacion, u.id AS uncovered_id,
                   u.cliente, u.hora_inicio, u.hora_fin, u.horas, u.estado
            FROM brigada_assignments a
            JOIN brigada_uncovered u ON u.id = a.uncovered_id
            WHERE a.worker_id = ? AND u.fecha = ?
              AND a.estado_asignacion IN ('PROPUESTO', 'ENVIADO_WA', 'ACEPTADO', 'COMPLETADO')
              AND u.estado NOT IN ('CANCELADO')
            """,
            (worker_id, fecha),
        ).fetchall()
    ]
    specials = [
        dict(r)
        for r in conn.execute(
            """
            SELECT s.id, s.cliente, s.tipo_trabajo, s.hora_inicio, s.hora_fin, s.horas, s.estado
            FROM brigada_special_assignees sa
            JOIN brigada_special_services s ON s.id = sa.special_service_id
            WHERE sa.worker_id = ? AND s.fecha = ? AND s.estado NOT IN ('CANCELADO')
            """,
            (worker_id, fecha),
        ).fetchall()
    ]
    horas_hoy = round(
        sum(float(x.get("horas") or 0) for x in unc_assigns)
        + sum(float(x.get("horas") or 0) for x in specials),
        2,
    )
    return {
        "absences": absences,
        "medical": medical,
        "uncovered": unc_assigns,
        "specials": specials,
        "horas_hoy": horas_hoy,
    }


def _batch_day_schedules(conn, fecha: str) -> Dict[int, Dict[str, Any]]:
    """Pre-carga en bloque (4 queries fijas) la carga diaria de todos los trabajadores para una fecha."""
    absences_by_w: Dict[int, List[Dict[str, Any]]] = {}
    for r in conn.execute(
        """
        SELECT * FROM brigada_absences
        WHERE estado IN ('APROBADA', 'ACTIVA', 'SOLICITADA')
          AND fecha_inicio <= ? AND fecha_fin >= ?
        """,
        (fecha, fecha),
    ).fetchall():
        d = dict(r)
        absences_by_w.setdefault(d["worker_id"], []).append(d)

    medical_by_w: Dict[int, List[Dict[str, Any]]] = {}
    for r in conn.execute(
        "SELECT * FROM brigada_medical_permits WHERE fecha = ?",
        (fecha,),
    ).fetchall():
        d = dict(r)
        medical_by_w.setdefault(d["worker_id"], []).append(d)

    unc_by_w: Dict[int, List[Dict[str, Any]]] = {}
    for r in conn.execute(
        """
        SELECT a.worker_id, a.id AS assignment_id, a.estado_asignacion, u.id AS uncovered_id,
               u.cliente, u.hora_inicio, u.hora_fin, u.horas, u.estado
        FROM brigada_assignments a
        JOIN brigada_uncovered u ON u.id = a.uncovered_id
        WHERE u.fecha = ?
          AND a.estado_asignacion IN ('PROPUESTO', 'ENVIADO_WA', 'ACEPTADO', 'COMPLETADO')
          AND u.estado NOT IN ('CANCELADO')
        """,
        (fecha,),
    ).fetchall():
        d = dict(r)
        unc_by_w.setdefault(d["worker_id"], []).append(d)

    specials_by_w: Dict[int, List[Dict[str, Any]]] = {}
    for r in conn.execute(
        """
        SELECT sa.worker_id, s.id, s.cliente, s.tipo_trabajo, s.hora_inicio, s.hora_fin, s.horas, s.estado
        FROM brigada_special_assignees sa
        JOIN brigada_special_services s ON s.id = sa.special_service_id
        WHERE s.fecha = ? AND s.estado NOT IN ('CANCELADO')
        """,
        (fecha,),
    ).fetchall():
        d = dict(r)
        specials_by_w.setdefault(d["worker_id"], []).append(d)

    all_wids = set(absences_by_w) | set(medical_by_w) | set(unc_by_w) | set(specials_by_w)
    schedules: Dict[int, Dict[str, Any]] = {}
    for wid in all_wids:
        u_list = unc_by_w.get(wid, [])
        s_list = specials_by_w.get(wid, [])
        schedules[wid] = {
            "absences": absences_by_w.get(wid, []),
            "medical": medical_by_w.get(wid, []),
            "uncovered": u_list,
            "specials": s_list,
            "horas_hoy": round(
                sum(float(x.get("horas") or 0) for x in u_list)
                + sum(float(x.get("horas") or 0) for x in s_list),
                2,
            ),
        }
    return schedules


def _score_candidates_for_uncovered(conn, unc: dict) -> Dict[str, List[Dict[str, Any]]]:
    """
    Motor de Asignación Inteligente (0-100 pts):
    - Filtros duros: baja IT, vacaciones, solape horario, restricción médica, CAE rojo.
    - Scoring: Disponibilidad/Horas (30), Zona (25), CAE (20), Categoría/Vehículo (15), Historial/Equidad (10).
    """
    fecha = unc["fecha"]
    h_ini = unc.get("hora_inicio") or ""
    h_fin = unc.get("hora_fin") or ""
    horas_req = float(unc.get("horas") or 0)
    zona_req = unc.get("zona_operativa") or infer_zona_operativa(unc.get("cliente"))
    cliente_norm = norm_name(unc.get("cliente"))
    req_veh = int(unc.get("requiere_vehiculo") or 0)
    req_cae = int(unc.get("requiere_cae") or 0)

    # Semana actual del descubierto para equidad de carga
    try:
        dt = datetime.strptime(fecha[:10], "%Y-%m-%d")
        week_start = (dt - timedelta(days=dt.weekday())).strftime("%Y-%m-%d")
        week_end = (dt + timedelta(days=6 - dt.weekday())).strftime("%Y-%m-%d")
    except Exception:
        week_start = fecha
        week_end = fecha

    workers = [dict(r) for r in conn.execute("SELECT * FROM brigada_workers ORDER BY nombre").fetchall()]

    # Pre-cargar CAE para este cliente
    cae_map: Dict[int, dict] = {}
    for c in conn.execute("SELECT * FROM brigada_cae").fetchall():
        c = dict(c)
        cn = norm_name(c["cliente"])
        if cn and cliente_norm and (cn in cliente_norm or cliente_norm in cn):
            cae_map[c["worker_id"]] = c

    # Pre-cargar historial de coberturas del trabajador en este cliente y horas de la semana
    week_hours_map: Dict[int, float] = {}
    for r in conn.execute(
        """
        SELECT a.worker_id, COALESCE(SUM(u.horas), 0) AS h
        FROM brigada_assignments a
        JOIN brigada_uncovered u ON u.id = a.uncovered_id
        WHERE u.fecha BETWEEN ? AND ? AND a.estado_asignacion IN ('ACEPTADO', 'COMPLETADO', 'ENVIADO_WA')
        GROUP BY a.worker_id
        """,
        (week_start, week_end),
    ).fetchall():
        week_hours_map[r["worker_id"]] = float(r["h"] or 0)

    prev_client_workers = set(
        r["worker_id"]
        for r in conn.execute(
            """
            SELECT DISTINCT a.worker_id
            FROM brigada_assignments a
            JOIN brigada_uncovered u ON u.id = a.uncovered_id
            WHERE UPPER(u.cliente) LIKE ? AND a.estado_asignacion IN ('ACEPTADO', 'COMPLETADO')
            """,
            (f"%{unc.get('cliente', '')[:12].upper()}%",),
        ).fetchall()
    )

    # Pre-carga en bloque de agenda diaria para eliminar N+1 (4 queries fijas en vez de 4*N)
    day_schedules = _batch_day_schedules(conn, fecha)
    _empty_sched = {"absences": [], "medical": [], "uncovered": [], "specials": [], "horas_hoy": 0.0}

    recommended: List[Dict[str, Any]] = []
    blocked: List[Dict[str, Any]] = []

    for w in workers:
        wid = w["id"]
        sched = day_schedules.get(wid, _empty_sched)
        block_reasons: List[str] = []
        warnings: List[str] = []

        # 1. Estado global
        if w["estado"] in ("BAJA_IT", "VACACIONES", "NO_DISPONIBLE"):
            block_reasons.append(f"Estado actual: {w['estado']}")

        # 2. Ausencia registrada ese día
        for ab in sched["absences"]:
            block_reasons.append(f"{ab['tipo']} ({ab['fecha_inicio']} → {ab['fecha_fin']})")

        # 3. Restricción médica / permiso
        for med in sched["medical"]:
            rt = (med.get("restriccion_tipo") or "FRANJA").upper()
            if rt == "DIA_COMPLETO":
                block_reasons.append(f"{med['tipo']} (día completo)")
            elif med.get("hora_inicio") and med.get("hora_fin") and h_ini and h_fin:
                if intervals_overlap(h_ini, h_fin, med["hora_inicio"], med["hora_fin"]):
                    block_reasons.append(
                        f"Solape {med['tipo']} ({med['hora_inicio']}-{med['hora_fin']})"
                    )
                else:
                    warnings.append(f"Tiene {med['tipo']} {med['hora_inicio']}-{med['hora_fin']}")
            elif rt == "SOLO_MANANA" and h_ini >= "14:00":
                block_reasons.append(f"Restricción médica: {med.get('restriccion_texto') or 'Solo mañana'}")
            elif rt == "SOLO_TARDE" and h_fin and h_fin <= "14:00":
                block_reasons.append(f"Restricción médica: {med.get('restriccion_texto') or 'Solo tarde'}")
            else:
                warnings.append(f"Aviso {med['tipo']}: {med.get('restriccion_texto') or ''}")

        # 4. Solapes con otros descubiertos o servicios especiales
        for u in sched["uncovered"]:
            if u["uncovered_id"] == unc["id"]:
                continue
            if h_ini and h_fin and u.get("hora_inicio") and u.get("hora_fin"):
                if intervals_overlap(h_ini, h_fin, u["hora_inicio"], u["hora_fin"]):
                    block_reasons.append(f"Solape con {u['cliente']} ({u['hora_inicio']}-{u['hora_fin']})")
            else:
                warnings.append(f"Ya asignado hoy a {u['cliente']}")

        for sp in sched["specials"]:
            if h_ini and h_fin and sp.get("hora_inicio") and sp.get("hora_fin"):
                if intervals_overlap(h_ini, h_fin, sp["hora_inicio"], sp["hora_fin"]):
                    block_reasons.append(
                        f"Solape {sp['tipo_trabajo']} en {sp['cliente']} ({sp['hora_inicio']}-{sp['hora_fin']})"
                    )
            else:
                warnings.append(f"Especial hoy: {sp['cliente']} ({sp['tipo_trabajo']})")

        # 5. Semáforo CAE
        cae_info = cae_map.get(wid)
        cae_semaforo = cae_info["semaforo"] if cae_info else ("NO_APLICA" if not req_cae else "SIN_REGISTRO")
        if cae_semaforo == "ROJO":
            block_reasons.append(
                f"CAE BLOQUEADO en {unc['cliente']}: {cae_info.get('observaciones') or 'Falta acreditación'}"
            )
        elif cae_semaforo == "AMARILLO":
            warnings.append(
                f"CAE en trámite ({cae_info.get('jira_ticket') or 'sin JIRA'})"
            )
        elif req_cae and cae_semaforo == "SIN_REGISTRO":
            warnings.append("Sin acreditación CAE registrada para este cliente")

        # --- SCORING 0-100 ---
        horas_hoy = sched["horas_hoy"]
        max_h = float(w.get("max_horas_dia") or 8.0)
        total_tras_asig = round(horas_hoy + horas_req, 2)

        # Criterio 1: Disponibilidad y horas (30 pts)
        if horas_hoy == 0 and total_tras_asig <= max_h:
            p_disp = 30
        elif total_tras_asig <= max_h:
            p_disp = 20 if horas_hoy <= 4 else 12
        else:
            p_disp = 4
            warnings.append(f"Superaría jornada ({total_tras_asig}h / {max_h}h)")

        # Criterio 2: Zona geográfica (25 pts)
        w_zona = w.get("zona_operativa") or "BCN_METRO"
        w_pob = norm_name(w.get("poblacion"))
        has_vehicle = bool(w.get("vehiculo_empresa") or w.get("vehiculo_propio") or w.get("tiene_moto"))
        if w_pob and w_pob in cliente_norm:
            p_zona = 25
        elif w_zona == zona_req:
            p_zona = 20
        elif has_vehicle:
            p_zona = 12
        else:
            p_zona = 5

        # Criterio 3: CAE (20 pts)
        if cae_semaforo == "VERDE":
            p_cae = 20
        elif cae_semaforo == "NO_APLICA":
            p_cae = 15
        elif cae_semaforo == "AMARILLO":
            p_cae = 6
        else:
            p_cae = 2 if req_cae else 12

        # Criterio 4: Categoría y vehículo (15 pts)
        p_cat = 8
        if w.get("es_emergencias"):
            p_cat += 5
        elif w.get("es_brigada"):
            p_cat += 3
        if req_veh and has_vehicle:
            p_cat += 2
        elif req_veh and not has_vehicle:
            p_cat = max(2, p_cat - 4)
            warnings.append("El servicio requiere vehículo")
        p_cat = min(15, p_cat)

        # Criterio 5: Historial y equidad semanal (10 pts)
        h_sem = week_hours_map.get(wid, 0.0)
        p_hist = (5 if wid in prev_client_workers else 0) + (5 if h_sem < 28 else (3 if h_sem < 36 else 0))

        total_score = round(p_disp + p_zona + p_cae + p_cat + p_hist, 1)

        item = {
            "worker_id": wid,
            "nombre": w["nombre"],
            "telefono": w["telefono"],
            "categoria": w["categoria"],
            "es_brigada": bool(w["es_brigada"]),
            "es_emergencias": bool(w["es_emergencias"]),
            "vehiculo_empresa": bool(w["vehiculo_empresa"]),
            "vehiculo_propio": bool(w["vehiculo_propio"]),
            "tiene_moto": bool(w["tiene_moto"]),
            "matricula": w["matricula"],
            "poblacion": w["poblacion"],
            "zona_operativa": w_zona,
            "estado": w["estado"],
            "horas_hoy": horas_hoy,
            "horas_semana": round(h_sem, 1),
            "cae_semaforo": cae_semaforo,
            "cae_obs": cae_info.get("observaciones", "") if cae_info else "",
            "cae_jira": cae_info.get("jira_ticket", "") if cae_info else "",
            "score": total_score,
            "breakdown": {
                "disponibilidad": p_disp,
                "zona": p_zona,
                "cae": p_cae,
                "categoria": p_cat,
                "equidad_historial": p_hist,
            },
            "warnings": warnings,
            "block_reasons": block_reasons,
            "is_blocked": len(block_reasons) > 0,
        }

        if block_reasons:
            blocked.append(item)
        else:
            recommended.append(item)

    recommended.sort(key=lambda x: (-x["score"], x["horas_hoy"], x["nombre"]))
    blocked.sort(key=lambda x: x["nombre"])
    return {"recommended": recommended, "blocked": blocked}


# ==============================================================================
# 5.0 DASHBOARD CONTROL TOWER
# ==============================================================================


@router.get("/dashboard")
def get_dashboard(
    fecha: Optional[str] = Query(default=None),
    ctx: AuthContext = Depends(require_permission("brigada_bcn:view")),
):
    target_date = (fecha or today_iso())[:10]
    conn = _db()
    try:
        unc_row = conn.execute(
            """
            SELECT
                COALESCE(SUM(CASE WHEN u.estado IN ('PENDIENTE', 'EN_BUSQUEDA') THEN 1 ELSE 0 END), 0) AS pendientes_hoy,
                COALESCE(SUM(CASE WHEN u.estado = 'ASIGNADO' THEN 1 ELSE 0 END), 0) AS asignados_hoy,
                COALESCE(SUM(CASE WHEN u.estado = 'CUBIERTO' THEN 1 ELSE 0 END), 0) AS cubiertos_hoy,
                COALESCE(SUM(CASE WHEN u.estado IN ('ASIGNADO', 'CUBIERTO') THEN u.horas ELSE 0 END), 0) AS h_unc,
                COALESCE(SUM(CASE WHEN u.estado IN ('PENDIENTE', 'EN_BUSQUEDA') AND NOT EXISTS (
                    SELECT 1 FROM brigada_assignments a
                    WHERE a.uncovered_id = u.id AND a.estado_asignacion IN ('PROPUESTO', 'ENVIADO_WA', 'ACEPTADO', 'COMPLETADO')
                ) THEN 1 ELSE 0 END), 0) AS sin_asignar
            FROM brigada_uncovered u
            WHERE u.fecha = ?
            """,
            (target_date,),
        ).fetchone()
        pendientes_hoy = int(unc_row["pendientes_hoy"] or 0)
        asignados_hoy = int(unc_row["asignados_hoy"] or 0)
        cubiertos_hoy = int(unc_row["cubiertos_hoy"] or 0)
        h_unc = float(unc_row["h_unc"] or 0)
        sin_asignar = int(unc_row["sin_asignar"] or 0)

        esp_row = conn.execute(
            """
            SELECT COUNT(*) AS brigadas_hoy, COALESCE(SUM(horas), 0) AS h_esp
            FROM brigada_special_services
            WHERE fecha = ? AND estado NOT IN ('CANCELADO')
            """,
            (target_date,),
        ).fetchone()
        brigadas_hoy = int(esp_row["brigadas_hoy"] or 0)
        h_esp = float(esp_row["h_esp"] or 0)
        horas_asignadas_hoy = round(h_unc + h_esp, 1)

        total_activos = 0
        trabajadores_baja = 0
        vac_status_ids = set()
        for r in conn.execute(
            "SELECT id, estado FROM brigada_workers WHERE estado IN ('ACTIVO', 'BAJA_IT', 'VACACIONES')"
        ).fetchall():
            est = r["estado"]
            if est == "ACTIVO":
                total_activos += 1
            elif est == "BAJA_IT":
                trabajadores_baja += 1
            elif est == "VACACIONES":
                vac_status_ids.add(r["id"])

        vacaciones_hoy_ids = {
            r[0]
            for r in conn.execute(
                """
                SELECT DISTINCT worker_id FROM brigada_absences
                WHERE tipo = 'VACACIONES' AND estado IN ('APROBADA', 'ACTIVA')
                  AND fecha_inicio <= ? AND fecha_fin >= ?
                """,
                (target_date, target_date),
            ).fetchall()
        }
        trabajadores_vacaciones = len(vacaciones_hoy_ids | vac_status_ids)
        trabajadores_disponibles = max(0, total_activos - len(vacaciones_hoy_ids))

        visitas_medicas_hoy = conn.execute(
            "SELECT COUNT(*) FROM brigada_medical_permits WHERE fecha = ?", (target_date,)
        ).fetchone()[0]

        cae_row = conn.execute(
            """
            SELECT
                COALESCE(SUM(CASE WHEN semaforo = 'ROJO' THEN 1 ELSE 0 END), 0) AS bloqueados,
                COALESCE(SUM(CASE WHEN semaforo = 'AMARILLO' THEN 1 ELSE 0 END), 0) AS pendientes
            FROM brigada_cae
            """
        ).fetchone()
        cae_bloqueados = int(cae_row["bloqueados"] or 0)
        cae_pendientes = int(cae_row["pendientes"] or 0)

        # Última fecha con datos reales en descubiertos para ayuda de navegación
        hist_row = conn.execute("SELECT COUNT(*) AS total, MAX(fecha) AS ultima FROM brigada_uncovered").fetchone()
        total_historico = int(hist_row["total"] or 0)
        ultima_fecha_datos = hist_row["ultima"]

        return {
            "ok": True,
            "fecha": target_date,
            "kpis": {
                "pendientes_hoy": pendientes_hoy,
                "asignados_hoy": asignados_hoy,
                "cubiertos_hoy": cubiertos_hoy,
                "brigadas_programadas_hoy": brigadas_hoy,
                "trabajadores_disponibles": trabajadores_disponibles,
                "trabajadores_baja": trabajadores_baja,
                "trabajadores_vacaciones": trabajadores_vacaciones,
                "visitas_medicas_hoy": visitas_medicas_hoy,
                "horas_asignadas_hoy": horas_asignadas_hoy,
                "servicios_sin_asignar": sin_asignar,
                "cae_bloqueados": cae_bloqueados,
                "cae_pendientes": cae_pendientes,
            },
            "meta": {
                "total_historico_descubiertos": total_historico,
                "ultima_fecha_datos": ultima_fecha_datos,
            },
            "permissions": {
                "can_create": ctx.has_permission("brigada_bcn:create"),
                "can_edit": ctx.has_permission("brigada_bcn:edit"),
                "can_delete": ctx.has_permission("brigada_bcn:delete"),
                "can_approve": ctx.has_permission("brigada_bcn:approve"),
            },
        }
    finally:
        conn.close()


# ==============================================================================
# 5.1 DESCUBIERTOS
# ==============================================================================


@router.get("/uncovered")
def list_uncovered(
    fecha: Optional[str] = None,
    fecha_desde: Optional[str] = None,
    fecha_hasta: Optional[str] = None,
    estado: Optional[str] = None,
    prioridad: Optional[str] = None,
    zona: Optional[str] = None,
    q: Optional[str] = None,
    limit: int = Query(default=200, le=1000),
    ctx: AuthContext = Depends(require_permission("brigada_bcn:view")),
):
    conn = _db()
    try:
        where = ["1=1"]
        params: List[Any] = []
        if fecha:
            where.append("u.fecha = ?")
            params.append(fecha[:10])
        if fecha_desde:
            where.append("u.fecha >= ?")
            params.append(fecha_desde[:10])
        if fecha_hasta:
            where.append("u.fecha <= ?")
            params.append(fecha_hasta[:10])
        if estado and estado != "TODOS":
            where.append("u.estado = ?")
            params.append(estado.upper())
        if prioridad and prioridad != "TODAS":
            where.append("u.prioridad = ?")
            params.append(prioridad.upper())
        if zona and zona != "TODAS":
            where.append("u.zona_operativa = ?")
            params.append(zona.upper())
        if q:
            where.append("(UPPER(u.cliente) LIKE ? OR UPPER(u.centro) LIKE ? OR UPPER(u.observaciones) LIKE ? OR UPPER(u.code) LIKE ?)")
            like = f"%{q.strip().upper()}%"
            params.extend([like, like, like, like])

        sql = f"""
            SELECT u.*,
                   a.id AS active_assignment_id,
                   a.worker_id AS assigned_worker_id,
                   a.estado_asignacion,
                   a.score_motor,
                   w.nombre AS assigned_worker_name,
                   w.telefono AS assigned_worker_phone,
                   w.categoria AS assigned_worker_categoria
            FROM brigada_uncovered u
            LEFT JOIN brigada_assignments a ON a.id = (
                SELECT a2.id FROM brigada_assignments a2
                WHERE a2.uncovered_id = u.id
                  AND a2.estado_asignacion IN ('PROPUESTO', 'ENVIADO_WA', 'ACEPTADO', 'COMPLETADO')
                ORDER BY a2.id DESC LIMIT 1
            )
            LEFT JOIN brigada_workers w ON w.id = a.worker_id
            WHERE {' AND '.join(where)}
            ORDER BY
                CASE u.estado
                    WHEN 'PENDIENTE' THEN 1
                    WHEN 'EN_BUSQUEDA' THEN 2
                    WHEN 'ASIGNADO' THEN 3
                    WHEN 'CUBIERTO' THEN 4
                    ELSE 5
                END,
                u.fecha DESC,
                u.hora_inicio ASC
            LIMIT ?
        """
        params.append(limit)
        rows = [dict(r) for r in conn.execute(sql, params).fetchall()]
        return {"ok": True, "count": len(rows), "items": rows}
    finally:
        conn.close()


@router.post("/uncovered")
def create_uncovered(
    payload: UncoveredCreate,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:create")),
):
    conn = _db()
    try:
        ts = now_iso()
        h_ini = parse_hhmm(payload.hora_inicio) or payload.hora_inicio
        h_fin = parse_hhmm(payload.hora_fin) or payload.hora_fin
        horas = payload.horas if payload.horas is not None else compute_hours(h_ini, h_fin)
        zona = payload.zona_operativa or infer_zona_operativa(f"{payload.cliente} {payload.centro}")
        seq = conn.execute("SELECT COALESCE(MAX(id), 0) + 1 FROM brigada_uncovered").fetchone()[0]
        code = f"DSC-{payload.fecha[:10].replace('-', '')}-{seq:05d}"

        cur = conn.execute(
            """
            INSERT INTO brigada_uncovered
            (code, fecha, service_id, cliente, centro, zona_operativa, gestor_id, gestor_nombre,
             trabajador_ausente_nombre, motivo, hora_inicio, hora_fin, horas, prioridad,
             requiere_vehiculo, requiere_cae, estado, observaciones,
             created_by_id, created_by_name, created_at, updated_by_id, updated_by_name, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                code,
                payload.fecha[:10],
                payload.service_id,
                payload.cliente.strip(),
                payload.centro.strip(),
                zona,
                payload.gestor_id,
                payload.gestor_nombre,
                payload.trabajador_ausente_nombre.strip(),
                payload.motivo.upper(),
                h_ini,
                h_fin,
                round(float(horas or 0), 2),
                payload.prioridad.upper(),
                int(payload.requiere_vehiculo),
                int(payload.requiere_cae),
                payload.estado.upper(),
                payload.observaciones.strip(),
                ctx.user_id,
                ctx.full_name,
                ts,
                ctx.user_id,
                ctx.full_name,
                ts,
            ),
        )
        new_id = cur.lastrowid
        created = dict(conn.execute("SELECT * FROM brigada_uncovered WHERE id = ?", (new_id,)).fetchone())
        _audit(conn, ctx, "CREATE_UNCOVERED", new_id, f"Descubierto {code} · {payload.cliente}", after=created)
        conn.commit()
        return {"ok": True, "item": created}
    finally:
        conn.close()


@router.patch("/uncovered/{uncovered_id}")
def update_uncovered(
    uncovered_id: int,
    payload: UncoveredUpdate,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:edit")),
):
    conn = _db()
    try:
        row = conn.execute("SELECT * FROM brigada_uncovered WHERE id = ?", (uncovered_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Descubierto no encontrado")
        before = dict(row)
        data = payload.model_dump(exclude_unset=True)
        assigned_wid = data.pop("assigned_worker_id", None)
        if "hora_inicio" in data:
            data["hora_inicio"] = parse_hhmm(data["hora_inicio"]) or data["hora_inicio"]
        if "hora_fin" in data:
            data["hora_fin"] = parse_hhmm(data["hora_fin"]) or data["hora_fin"]
        if ("hora_inicio" in data or "hora_fin" in data) and "horas" not in data:
            data["horas"] = compute_hours(
                data.get("hora_inicio", before["hora_inicio"]),
                data.get("hora_fin", before["hora_fin"]),
            )
        # Si se edita trabajador_texto inline estilo Excel
        if "trabajador_texto" in data and data["trabajador_texto"] is not None:
            txt_clean = data["trabajador_texto"].strip()
            txt_norm = norm_name(txt_clean)
            if not txt_clean or txt_norm == "DESCUBIERTO":
                data["estado"] = "PENDIENTE"
                data["trabajador_texto"] = ""
                conn.execute(
                    "UPDATE brigada_assignments SET estado_asignacion = 'CANCELADO' WHERE uncovered_id = ? AND estado_asignacion IN ('PROPUESTO','ENVIADO_WA','ACEPTADO','COMPLETADO')",
                    (uncovered_id,),
                )
            elif "PARA EL" in txt_norm or "PENDIENTE" in txt_norm:
                if "estado" not in data:
                    data["estado"] = "ASIGNADO"
            else:
                if "estado" not in data:
                    data["estado"] = "CUBIERTO"
                # Intentar enlazar también con brigada_workers si coincide
                w_match = conn.execute(
                    "SELECT id FROM brigada_workers WHERE nombre_normalizado = ? OR nombre_normalizado LIKE ? LIMIT 1",
                    (txt_norm, f"{txt_norm}%"),
                ).fetchone()
                if w_match:
                    assigned_wid = w_match["id"]

        if assigned_wid:
            ts_a = now_iso()
            conn.execute(
                "UPDATE brigada_assignments SET estado_asignacion = 'CANCELADO' WHERE uncovered_id = ? AND estado_asignacion IN ('PROPUESTO','ENVIADO_WA','ACEPTADO','COMPLETADO')",
                (uncovered_id,),
            )
            conn.execute(
                """
                INSERT INTO brigada_assignments
                (uncovered_id, worker_id, estado_asignacion, assigned_by_id, assigned_by_name, assigned_at, confirmed_at)
                VALUES (?, ?, 'ACEPTADO', ?, ?, ?, ?)
                """,
                (uncovered_id, assigned_wid, ctx.user_id, ctx.full_name, ts_a, ts_a),
            )
            if "estado" not in data:
                data["estado"] = "CUBIERTO"

        for upper_k in ("motivo", "prioridad", "estado", "zona_operativa"):
            if upper_k in data and data[upper_k]:
                data[upper_k] = str(data[upper_k]).upper()

        data["updated_by_id"] = ctx.user_id
        data["updated_by_name"] = ctx.full_name
        data["updated_at"] = now_iso()

        sets = ", ".join(f"{k} = ?" for k in data.keys())
        conn.execute(f"UPDATE brigada_uncovered SET {sets} WHERE id = ?", list(data.values()) + [uncovered_id])
        after = dict(conn.execute("SELECT * FROM brigada_uncovered WHERE id = ?", (uncovered_id,)).fetchone())
        _audit(conn, ctx, "UPDATE_UNCOVERED", uncovered_id, f"Actualizado {before['code']} ({before['estado']} -> {after['estado']})", before=before, after=after)
        conn.commit()
        return {"ok": True, "item": after}
    finally:
        conn.close()


@router.delete("/uncovered/{uncovered_id}")
def delete_uncovered(
    uncovered_id: int,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:delete")),
):
    conn = _db()
    try:
        row = conn.execute("SELECT * FROM brigada_uncovered WHERE id = ?", (uncovered_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Descubierto no encontrado")
        before = dict(row)
        conn.execute("DELETE FROM brigada_uncovered WHERE id = ?", (uncovered_id,))
        _audit(conn, ctx, "DELETE_UNCOVERED", uncovered_id, f"Eliminado descubierto {before['code']} ({before['cliente']})", before=before)
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


# ==============================================================================
# 5.2 MOTOR DE ASIGNACIÓN INTELIGENTE + WHATSAPP
# ==============================================================================


@router.get("/recommend/{uncovered_id}")
def recommend_workers(
    uncovered_id: int,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:view")),
):
    conn = _db()
    try:
        row = conn.execute("SELECT * FROM brigada_uncovered WHERE id = ?", (uncovered_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Descubierto no encontrado")
        unc = dict(row)
        ranking = _score_candidates_for_uncovered(conn, unc)
        return {
            "ok": True,
            "uncovered": unc,
            "recommended": ranking["recommended"],
            "blocked": ranking["blocked"],
        }
    finally:
        conn.close()


@router.get("/assignments")
def list_assignments(
    fecha: Optional[str] = None,
    limit: int = Query(default=150, le=500),
    ctx: AuthContext = Depends(require_permission("brigada_bcn:view")),
):
    conn = _db()
    try:
        where = ["1=1"]
        params: List[Any] = []
        if fecha:
            where.append("u.fecha = ?")
            params.append(fecha[:10])
        rows = [
            dict(r)
            for r in conn.execute(
                f"""
                SELECT a.*, u.code, u.fecha, u.cliente, u.centro, u.hora_inicio, u.hora_fin,
                       u.horas, u.estado AS uncovered_estado, u.prioridad,
                       w.nombre AS worker_name, w.telefono AS worker_phone, w.categoria AS worker_categoria,
                       w.poblacion AS worker_poblacion
                FROM brigada_assignments a
                JOIN brigada_uncovered u ON u.id = a.uncovered_id
                JOIN brigada_workers w ON w.id = a.worker_id
                WHERE {' AND '.join(where)}
                ORDER BY a.id DESC
                LIMIT ?
                """,
                params + [limit],
            ).fetchall()
        ]
        return {"ok": True, "items": rows}
    finally:
        conn.close()


@router.post("/assignments")
def create_assignment(
    payload: AssignmentCreate,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:edit")),
):
    conn = _db()
    try:
        unc_row = conn.execute("SELECT * FROM brigada_uncovered WHERE id = ?", (payload.uncovered_id,)).fetchone()
        if not unc_row:
            raise HTTPException(status_code=404, detail="Descubierto no encontrado")
        w_row = conn.execute("SELECT * FROM brigada_workers WHERE id = ?", (payload.worker_id,)).fetchone()
        if not w_row:
            raise HTTPException(status_code=404, detail="Trabajador no encontrado")

        unc = dict(unc_row)
        worker = dict(w_row)

        # Calcular score actual y comprobar bloqueos
        ranking = _score_candidates_for_uncovered(conn, unc)
        cand = next(
            (c for c in ranking["recommended"] + ranking["blocked"] if c["worker_id"] == payload.worker_id),
            None,
        )
        if cand and cand["is_blocked"] and not payload.force_override:
            raise HTTPException(
                status_code=409,
                detail=f"Trabajador bloqueado: {'; '.join(cand['block_reasons'])}. Activa override para forzar.",
            )

        ts = now_iso()
        # Cancelar propuestas anteriores abiertas en el mismo descubierto
        conn.execute(
            """
            UPDATE brigada_assignments
            SET estado_asignacion = 'CANCELADO'
            WHERE uncovered_id = ? AND estado_asignacion IN ('PROPUESTO', 'ENVIADO_WA')
            """,
            (payload.uncovered_id,),
        )

        est_asig = "ACEPTADO" if payload.mark_covered else ("ENVIADO_WA" if payload.send_whatsapp else "PROPUESTO")
        cur = conn.execute(
            """
            INSERT INTO brigada_assignments
            (uncovered_id, worker_id, estado_asignacion, score_motor, score_breakdown_json,
             assigned_by_id, assigned_by_name, assigned_at, confirmed_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                payload.uncovered_id,
                payload.worker_id,
                est_asig,
                cand["score"] if cand else 0,
                json.dumps(cand["breakdown"] if cand else {}, ensure_ascii=False),
                ctx.user_id,
                ctx.full_name,
                ts,
                ts if payload.mark_covered else None,
            ),
        )
        assign_id = cur.lastrowid

        new_unc_estado = "CUBIERTO" if payload.mark_covered else "ASIGNADO"
        conn.execute(
            """
            UPDATE brigada_uncovered
            SET estado = ?, updated_by_id = ?, updated_by_name = ?, updated_at = ?
            WHERE id = ?
            """,
            (new_unc_estado, ctx.user_id, ctx.full_name, ts, payload.uncovered_id),
        )

        wa_payload = None
        if payload.send_whatsapp:
            msg = _build_whatsapp_message(unc)
            wa_link = _build_wa_link(worker.get("telefono", ""), msg)
            conn.execute(
                """
                INSERT INTO brigada_whatsapp_log
                (assignment_id, worker_id, telefono, mensaje, canal, estado_envio, sent_by_name, sent_at)
                VALUES (?, ?, ?, ?, 'WA_WEB_LINK', 'GENERADO', ?, ?)
                """,
                (assign_id, worker["id"], worker.get("telefono", ""), msg, ctx.full_name, ts),
            )
            wa_payload = {
                "telefono": worker.get("telefono", ""),
                "mensaje": msg,
                "wa_link": wa_link,
                "canal": "WA_WEB_LINK",
            }

        _audit(
            conn,
            ctx,
            "ASSIGN_WORKER",
            payload.uncovered_id,
            f"Asignado {worker['nombre']} a {unc['code']} ({unc['cliente']}) · Estado {new_unc_estado}",
            after={"assignment_id": assign_id, "worker": worker["nombre"], "estado": new_unc_estado},
        )
        conn.commit()
        return {
            "ok": True,
            "assignment_id": assign_id,
            "uncovered_estado": new_unc_estado,
            "whatsapp": wa_payload,
        }
    finally:
        conn.close()


@router.post("/assignments/{assignment_id}/respond")
def respond_assignment(
    assignment_id: int,
    payload: AssignmentRespond,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:edit")),
):
    conn = _db()
    try:
        row = conn.execute("SELECT * FROM brigada_assignments WHERE id = ?", (assignment_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Asignación no encontrada")
        asig = dict(row)
        resp = payload.respuesta.upper()
        ts = now_iso()

        if resp == "ACEPTADO":
            conn.execute(
                "UPDATE brigada_assignments SET estado_asignacion = 'ACEPTADO', confirmed_at = ? WHERE id = ?",
                (ts, assignment_id),
            )
            conn.execute(
                "UPDATE brigada_uncovered SET estado = 'CUBIERTO', updated_by_id = ?, updated_by_name = ?, updated_at = ? WHERE id = ?",
                (ctx.user_id, ctx.full_name, ts, asig["uncovered_id"]),
            )
            conn.execute(
                "UPDATE brigada_whatsapp_log SET estado_envio = 'RESPONDIDO', respuesta = 'ACEPTADO', responded_at = ? WHERE assignment_id = ?",
                (ts, assignment_id),
            )
            new_state = "CUBIERTO"
        else:
            conn.execute(
                "UPDATE brigada_assignments SET estado_asignacion = 'RECHAZADO', motivo_rechazo = ? WHERE id = ?",
                (payload.motivo_rechazo, assignment_id),
            )
            conn.execute(
                "UPDATE brigada_uncovered SET estado = 'PENDIENTE', updated_by_id = ?, updated_by_name = ?, updated_at = ? WHERE id = ?",
                (ctx.user_id, ctx.full_name, ts, asig["uncovered_id"]),
            )
            conn.execute(
                "UPDATE brigada_whatsapp_log SET estado_envio = 'RESPONDIDO', respuesta = 'NO_DISPONIBLE', responded_at = ? WHERE assignment_id = ?",
                (ts, assignment_id),
            )
            new_state = "PENDIENTE"

        _audit(conn, ctx, f"WA_RESPONSE_{resp}", asig["uncovered_id"], f"Respuesta trabajador: {resp} -> {new_state}")
        conn.commit()
        return {"ok": True, "respuesta": resp, "uncovered_estado": new_state}
    finally:
        conn.close()


@router.post("/whatsapp/send")
def send_whatsapp_message(
    payload: WhatsAppSendRequest,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:edit")),
):
    conn = _db()
    try:
        w = conn.execute("SELECT * FROM brigada_workers WHERE id = ?", (payload.worker_id,)).fetchone()
        if not w:
            raise HTTPException(status_code=404, detail="Trabajador no encontrado")
        w = dict(w)

        msg = payload.custom_message
        if not msg and payload.assignment_id:
            row = conn.execute(
                """
                SELECT u.* FROM brigada_assignments a
                JOIN brigada_uncovered u ON u.id = a.uncovered_id
                WHERE a.id = ?
                """,
                (payload.assignment_id,),
            ).fetchone()
            if row:
                msg = _build_whatsapp_message(dict(row))
        if not msg:
            msg = "Servicio asignado desde Brigadas BCN. Responder: ✅ ACEPTADO ❌ NO DISPONIBLE"

        ts = now_iso()
        wa_link = _build_wa_link(w.get("telefono", ""), msg)
        conn.execute(
            """
            INSERT INTO brigada_whatsapp_log
            (assignment_id, special_service_id, worker_id, telefono, mensaje, canal, estado_envio, sent_by_name, sent_at)
            VALUES (?, ?, ?, ?, ?, 'WA_WEB_LINK', 'GENERADO', ?, ?)
            """,
            (payload.assignment_id, payload.special_service_id, w["id"], w.get("telefono", ""), msg, ctx.full_name, ts),
        )
        conn.commit()
        return {"ok": True, "telefono": w.get("telefono", ""), "mensaje": msg, "wa_link": wa_link}
    finally:
        conn.close()


# ==============================================================================
# 5.3 CALENDARIO OPERATIVO UNIFICADO
# ==============================================================================


@router.get("/calendar")
def get_calendar(
    start: str = Query(..., description="YYYY-MM-DD"),
    end: str = Query(..., description="YYYY-MM-DD"),
    ctx: AuthContext = Depends(require_permission("brigada_bcn:view")),
):
    conn = _db()
    try:
        workers = [dict(r) for r in conn.execute("SELECT * FROM brigada_workers ORDER BY categoria, nombre").fetchall()]
        uncovered = [
            dict(r)
            for r in conn.execute(
                """
                SELECT u.*, a.worker_id AS assigned_worker_id, w.nombre AS assigned_worker_name
                FROM brigada_uncovered u
                LEFT JOIN brigada_assignments a ON a.id = (
                    SELECT a2.id FROM brigada_assignments a2
                    WHERE a2.uncovered_id = u.id AND a2.estado_asignacion IN ('PROPUESTO','ENVIADO_WA','ACEPTADO','COMPLETADO')
                    ORDER BY a2.id DESC LIMIT 1
                )
                LEFT JOIN brigada_workers w ON w.id = a.worker_id
                WHERE u.fecha BETWEEN ? AND ? AND u.estado != 'CANCELADO'
                ORDER BY u.fecha, u.hora_inicio
                """,
                (start[:10], end[:10]),
            ).fetchall()
        ]
        specials = [
            dict(r)
            for r in conn.execute(
                """
                SELECT s.*, GROUP_CONCAT(sa.worker_id) AS worker_ids,
                       GROUP_CONCAT(w.nombre, ', ') AS worker_names
                FROM brigada_special_services s
                LEFT JOIN brigada_special_assignees sa ON sa.special_service_id = s.id
                LEFT JOIN brigada_workers w ON w.id = sa.worker_id
                WHERE s.fecha BETWEEN ? AND ? AND s.estado != 'CANCELADO'
                GROUP BY s.id
                ORDER BY s.fecha, s.hora_inicio
                """,
                (start[:10], end[:10]),
            ).fetchall()
        ]
        absences = [
            dict(r)
            for r in conn.execute(
                """
                SELECT ab.*, w.nombre AS worker_name
                FROM brigada_absences ab
                JOIN brigada_workers w ON w.id = ab.worker_id
                WHERE ab.estado IN ('APROBADA', 'ACTIVA', 'SOLICITADA')
                  AND ab.fecha_inicio <= ? AND ab.fecha_fin >= ?
                """,
                (end[:10], start[:10]),
            ).fetchall()
        ]
        medical = [
            dict(r)
            for r in conn.execute(
                """
                SELECT m.*, w.nombre AS worker_name
                FROM brigada_medical_permits m
                JOIN brigada_workers w ON w.id = m.worker_id
                WHERE m.fecha BETWEEN ? AND ?
                ORDER BY m.fecha, m.hora_inicio
                """,
                (start[:10], end[:10]),
            ).fetchall()
        ]
        return {
            "ok": True,
            "start": start[:10],
            "end": end[:10],
            "workers": workers,
            "uncovered": uncovered,
            "specials": specials,
            "absences": absences,
            "medical": medical,
        }
    finally:
        conn.close()


# ==============================================================================
# 5.4 EQUIPO BRIGADAS
# ==============================================================================


@router.get("/workers")
def list_workers(
    estado: Optional[str] = None,
    categoria: Optional[str] = None,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:view")),
):
    conn = _db()
    try:
        where = ["1=1"]
        params: List[Any] = []
        if estado and estado != "TODOS":
            where.append("estado = ?")
            params.append(estado.upper())
        if categoria and categoria != "TODAS":
            where.append("categoria = ?")
            params.append(categoria.upper())

        today = today_iso()
        rows = [
            dict(r)
            for r in conn.execute(
                f"SELECT * FROM brigada_workers WHERE {' AND '.join(where)} ORDER BY estado, categoria, nombre",
                params,
            ).fetchall()
        ]
        for w in rows:
            sched = _worker_day_schedule(conn, w["id"], today)
            w["horas_hoy"] = sched["horas_hoy"]
            w["tiene_vacaciones_hoy"] = len(sched["absences"]) > 0
            w["tiene_medico_hoy"] = len(sched["medical"]) > 0
        return {"ok": True, "count": len(rows), "items": rows}
    finally:
        conn.close()


@router.post("/workers")
def create_worker(
    payload: WorkerCreate,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:create")),
):
    conn = _db()
    try:
        ts = now_iso()
        n = norm_name(payload.nombre)
        zona = payload.zona_operativa or infer_zona_operativa(payload.poblacion)
        cur = conn.execute(
            """
            INSERT INTO brigada_workers
            (nombre, nombre_normalizado, telefono, categoria, es_brigada, es_emergencias,
             es_jefe_brigada, es_preparador, vehiculo_empresa, vehiculo_propio, tiene_moto,
             matricula, poblacion, zona_operativa, max_horas_dia, estado,
             suplente_habitual_1, suplente_habitual_2, observaciones, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                payload.nombre.strip(),
                n,
                payload.telefono.strip(),
                payload.categoria.upper(),
                int(payload.es_brigada),
                int(payload.es_emergencias),
                int(payload.es_jefe_brigada),
                int(payload.es_preparador),
                int(payload.vehiculo_empresa),
                int(payload.vehiculo_propio),
                int(payload.tiene_moto),
                payload.matricula.strip().upper(),
                payload.poblacion.strip(),
                zona,
                float(payload.max_horas_dia),
                payload.estado.upper(),
                payload.suplente_habitual_1.strip(),
                payload.suplente_habitual_2.strip(),
                payload.observaciones.strip(),
                ts,
                ts,
            ),
        )
        wid = cur.lastrowid
        created = dict(conn.execute("SELECT * FROM brigada_workers WHERE id = ?", (wid,)).fetchone())
        _audit(conn, ctx, "CREATE_WORKER", wid, f"Alta trabajador brigada: {payload.nombre}", after=created)
        conn.commit()
        return {"ok": True, "item": created}
    except Exception as e:
        if "UNIQUE" in str(e).upper():
            raise HTTPException(status_code=409, detail="Ya existe un trabajador con ese nombre")
        raise
    finally:
        conn.close()


@router.patch("/workers/{worker_id}")
def update_worker(
    worker_id: int,
    payload: WorkerUpdate,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:edit")),
):
    conn = _db()
    try:
        row = conn.execute("SELECT * FROM brigada_workers WHERE id = ?", (worker_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Trabajador no encontrado")
        before = dict(row)
        data = payload.model_dump(exclude_unset=True)
        if "nombre" in data and data["nombre"]:
            data["nombre_normalizado"] = norm_name(data["nombre"])
        if "poblacion" in data and "zona_operativa" not in data:
            data["zona_operativa"] = infer_zona_operativa(data["poblacion"])
        for k in ("categoria", "estado", "zona_operativa", "matricula"):
            if k in data and data[k]:
                data[k] = str(data[k]).upper()
        data["updated_at"] = now_iso()

        sets = ", ".join(f"{k} = ?" for k in data.keys())
        conn.execute(f"UPDATE brigada_workers SET {sets} WHERE id = ?", list(data.values()) + [worker_id])
        after = dict(conn.execute("SELECT * FROM brigada_workers WHERE id = ?", (worker_id,)).fetchone())
        _audit(conn, ctx, "UPDATE_WORKER", worker_id, f"Actualizado {after['nombre']} ({before['estado']} -> {after['estado']})", before=before, after=after)
        conn.commit()
        return {"ok": True, "item": after}
    finally:
        conn.close()


@router.get("/workers/{worker_id}/history")
def get_worker_history(
    worker_id: int,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:view")),
):
    """Devuelve historial completo de servicios trabajados + acreditaciones CAE de un operario."""
    conn = _db()
    try:
        w = conn.execute("SELECT * FROM brigada_workers WHERE id = ?", (worker_id,)).fetchone()
        if not w:
            raise HTTPException(status_code=404, detail="Trabajador no encontrado")
        worker = dict(w)
        n_full = norm_name(worker["nombre"])
        tokens = [t for t in n_full.split(" ") if len(t) >= 3]
        first_tok = tokens[0] if tokens else n_full

        # Acreditaciones CAE del trabajador
        cae_rows = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM brigada_cae WHERE worker_id = ? ORDER BY CASE semaforo WHEN 'VERDE' THEN 1 WHEN 'AMARILLO' THEN 2 ELSE 3 END, cliente",
                (worker_id,),
            ).fetchall()
        ]
        cae_by_cli = {norm_name(c["cliente"]): c for c in cae_rows}

        # Servicios cubiertos (por assignment directo o coincidencia en trabajador_texto)
        unc_rows = [
            dict(r)
            for r in conn.execute(
                """
                SELECT DISTINCT u.id, u.fecha, u.cliente, u.centro, u.hora_inicio, u.hora_fin,
                       u.horas, u.estado, u.observaciones, 'COBERTURA' AS origen
                FROM brigada_uncovered u
                LEFT JOIN brigada_assignments a ON a.uncovered_id = u.id
                WHERE a.worker_id = ?
                   OR UPPER(COALESCE(u.trabajador_texto, '')) LIKE ?
                ORDER BY u.fecha DESC, u.hora_inicio ASC
                LIMIT 300
                """,
                (worker_id, f"%{first_tok}%"),
            ).fetchall()
        ]
        # Filtrar falsos positivos de LIKE si el primer nombre es común (requerir 2 tokens o asignación directa)
        spec_rows = [
            dict(r)
            for r in conn.execute(
                """
                SELECT s.id, s.fecha, s.cliente, s.centro, s.hora_inicio, s.hora_fin,
                       s.horas, s.estado, s.observaciones, s.tipo_trabajo AS origen
                FROM brigada_special_services s
                LEFT JOIN brigada_special_assignees sa ON sa.special_service_id = s.id
                WHERE s.responsable_id = ? OR sa.worker_id = ?
                ORDER BY s.fecha DESC
                LIMIT 150
                """,
                (worker_id, worker_id),
            ).fetchall()
        ]

        all_services = sorted(unc_rows + spec_rows, key=lambda x: x.get("fecha") or "", reverse=True)
        by_client: Dict[str, dict] = {}
        for s in all_services:
            cli = (s.get("cliente") or "SIN CLIENTE").strip().upper()
            if cli not in by_client:
                c_match = next((v for k, v in cae_by_cli.items() if k and (k in cli or cli in k)), None)
                by_client[cli] = {
                    "cliente": cli,
                    "veces": 0,
                    "horas": 0.0,
                    "ultima_fecha": s.get("fecha") or "",
                    "cae_semaforo": c_match["semaforo"] if c_match else None,
                    "cae_jira": c_match.get("jira_ticket", "") if c_match else "",
                }
            by_client[cli]["veces"] += 1
            by_client[cli]["horas"] = round(by_client[cli]["horas"] + float(s.get("horas") or 0), 1)

        clientes_resumen = sorted(by_client.values(), key=lambda x: (-x["veces"], -x["horas"]))
        return {
            "ok": True,
            "worker": worker,
            "cae": cae_rows,
            "clientes_resumen": clientes_resumen,
            "historial": all_services[:200],
            "totales": {
                "servicios": len(all_services),
                "horas": round(sum(float(x.get("horas") or 0) for x in all_services), 1),
                "clientes_distintos": len(clientes_resumen),
                "cae_verde": sum(1 for c in cae_rows if c["semaforo"] == "VERDE"),
                "cae_rojo": sum(1 for c in cae_rows if c["semaforo"] == "ROJO"),
            },
        }
    finally:
        conn.close()


@router.post("/sync-gerard-ho")
def sync_gerard_ho_endpoint(
    ctx: AuthContext = Depends(require_permission("brigada_bcn:create")),
):
    """Sincroniza en vivo el equipo de GERARD SERRA RODRIGUEZ (00059409) desde SAP HO."""
    from scripts.sync_gerard_serra_ho import sync_gerard_serra_from_ho

    res = sync_gerard_serra_from_ho()
    conn = _db()
    try:
        _audit(conn, ctx, "SYNC_GERARD_HO", "00059409", f"Sincronizados {res['synced']} trabajadores de GERARD SERRA desde HO SAP")
        conn.commit()
    finally:
        conn.close()
    return res


# ==============================================================================
# 5.5 VACACIONES Y AUSENCIAS (CON DETECTOR DE CONFLICTOS)
# ==============================================================================


@router.get("/absences")
def list_absences(
    ctx: AuthContext = Depends(require_permission("brigada_bcn:view")),
):
    conn = _db()
    try:
        rows = [
            dict(r)
            for r in conn.execute(
                """
                SELECT ab.*, w.nombre AS worker_name, w.categoria AS worker_categoria,
                       (SELECT COUNT(*) FROM brigada_assignments a
                        JOIN brigada_uncovered u ON u.id = a.uncovered_id
                        WHERE a.worker_id = ab.worker_id
                          AND a.estado_asignacion IN ('PROPUESTO','ENVIADO_WA','ACEPTADO')
                          AND u.fecha BETWEEN ab.fecha_inicio AND ab.fecha_fin
                          AND u.estado NOT IN ('CANCELADO')) AS conflicts_count
                FROM brigada_absences ab
                JOIN brigada_workers w ON w.id = ab.worker_id
                ORDER BY ab.fecha_inicio DESC
                """
            ).fetchall()
        ]
        return {"ok": True, "items": rows}
    finally:
        conn.close()


@router.post("/absences")
def create_absence(
    payload: AbsenceCreate,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:create")),
):
    conn = _db()
    try:
        f1, f2 = payload.fecha_inicio[:10], payload.fecha_fin[:10]
        if f2 < f1:
            f1, f2 = f2, f1
        ts = now_iso()
        cur = conn.execute(
            """
            INSERT INTO brigada_absences
            (worker_id, tipo, fecha_inicio, fecha_fin, estado, observaciones, created_by_name, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (payload.worker_id, payload.tipo.upper(), f1, f2, payload.estado.upper(), payload.observaciones.strip(), ctx.full_name, ts),
        )
        aid = cur.lastrowid

        # Detectar conflictos inmediatos con servicios asignados en ese rango
        conflicts_unc = [
            dict(r)
            for r in conn.execute(
                """
                SELECT a.id AS assignment_id, u.id AS uncovered_id, u.code, u.fecha, u.cliente, u.hora_inicio, u.hora_fin
                FROM brigada_assignments a
                JOIN brigada_uncovered u ON u.id = a.uncovered_id
                WHERE a.worker_id = ? AND a.estado_asignacion IN ('PROPUESTO','ENVIADO_WA','ACEPTADO')
                  AND u.fecha BETWEEN ? AND ? AND u.estado != 'CANCELADO'
                """,
                (payload.worker_id, f1, f2),
            ).fetchall()
        ]
        conflicts_spec = [
            dict(r)
            for r in conn.execute(
                """
                SELECT s.id, s.fecha, s.cliente, s.tipo_trabajo
                FROM brigada_special_assignees sa
                JOIN brigada_special_services s ON s.id = sa.special_service_id
                WHERE sa.worker_id = ? AND s.fecha BETWEEN ? AND ? AND s.estado != 'CANCELADO'
                """,
                (payload.worker_id, f1, f2),
            ).fetchall()
        ]

        _audit(conn, ctx, "CREATE_ABSENCE", aid, f"Ausencia {payload.tipo} ({f1} -> {f2}) · Conflictos: {len(conflicts_unc)+len(conflicts_spec)}")
        conn.commit()
        return {
            "ok": True,
            "id": aid,
            "conflicts": {
                "uncovered": conflicts_unc,
                "specials": conflicts_spec,
                "total": len(conflicts_unc) + len(conflicts_spec),
            },
        }
    finally:
        conn.close()


@router.post("/absences/{absence_id}/release-conflicts")
def release_absence_conflicts(
    absence_id: int,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:edit")),
):
    """Libera asignaciones en conflicto con una ausencia y devuelve los descubiertos a PENDIENTE (CRÍTICA)."""
    conn = _db()
    try:
        ab = conn.execute("SELECT * FROM brigada_absences WHERE id = ?", (absence_id,)).fetchone()
        if not ab:
            raise HTTPException(status_code=404, detail="Ausencia no encontrada")
        ab = dict(ab)
        ts = now_iso()
        rows = conn.execute(
            """
            SELECT a.id AS assignment_id, u.id AS uncovered_id
            FROM brigada_assignments a
            JOIN brigada_uncovered u ON u.id = a.uncovered_id
            WHERE a.worker_id = ? AND a.estado_asignacion IN ('PROPUESTO','ENVIADO_WA','ACEPTADO')
              AND u.fecha BETWEEN ? AND ?
            """,
            (ab["worker_id"], ab["fecha_inicio"], ab["fecha_fin"]),
        ).fetchall()
        released = 0
        for r in rows:
            conn.execute(
                "UPDATE brigada_assignments SET estado_asignacion = 'CANCELADO', motivo_rechazo = 'Conflicto por ausencia' WHERE id = ?",
                (r["assignment_id"],),
            )
            conn.execute(
                "UPDATE brigada_uncovered SET estado = 'PENDIENTE', prioridad = 'CRITICA', updated_by_name = ?, updated_at = ? WHERE id = ?",
                (ctx.full_name, ts, r["uncovered_id"]),
            )
            released += 1
        _audit(conn, ctx, "RELEASE_ABSENCE_CONFLICTS", absence_id, f"Liberados {released} servicios en conflicto")
        conn.commit()
        return {"ok": True, "released": released}
    finally:
        conn.close()


@router.delete("/absences/{absence_id}")
def delete_absence(
    absence_id: int,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:delete")),
):
    conn = _db()
    try:
        conn.execute("DELETE FROM brigada_absences WHERE id = ?", (absence_id,))
        _audit(conn, ctx, "DELETE_ABSENCE", absence_id, "Eliminada ausencia/vacaciones")
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


# ==============================================================================
# 5.6 MÉDICOS Y PERMISOS
# ==============================================================================


@router.get("/medical")
def list_medical(
    ctx: AuthContext = Depends(require_permission("brigada_bcn:view")),
):
    conn = _db()
    try:
        rows = [
            dict(r)
            for r in conn.execute(
                """
                SELECT m.*, w.nombre AS worker_name, w.categoria AS worker_categoria
                FROM brigada_medical_permits m
                JOIN brigada_workers w ON w.id = m.worker_id
                ORDER BY m.fecha DESC, m.hora_inicio ASC
                """
            ).fetchall()
        ]
        return {"ok": True, "items": rows}
    finally:
        conn.close()


@router.post("/medical")
def create_medical(
    payload: MedicalPermitCreate,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:create")),
):
    conn = _db()
    try:
        ts = now_iso()
        h_ini = parse_hhmm(payload.hora_inicio)
        h_fin = parse_hhmm(payload.hora_fin)
        cur = conn.execute(
            """
            INSERT INTO brigada_medical_permits
            (worker_id, fecha, tipo, hora_inicio, hora_fin, restriccion_tipo, restriccion_texto, created_by_name, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                payload.worker_id,
                payload.fecha[:10],
                payload.tipo.upper(),
                h_ini,
                h_fin,
                payload.restriccion_tipo.upper(),
                payload.restriccion_texto.strip(),
                ctx.full_name,
                ts,
            ),
        )
        mid = cur.lastrowid
        _audit(conn, ctx, "CREATE_MEDICAL", mid, f"Registro {payload.tipo} fecha {payload.fecha}")
        conn.commit()
        return {"ok": True, "id": mid}
    finally:
        conn.close()


@router.delete("/medical/{medical_id}")
def delete_medical(
    medical_id: int,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:delete")),
):
    conn = _db()
    try:
        conn.execute("DELETE FROM brigada_medical_permits WHERE id = ?", (medical_id,))
        _audit(conn, ctx, "DELETE_MEDICAL", medical_id, "Eliminada visita médica/permiso")
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


# ==============================================================================
# 5.7 CRISTALES, MOQUETAS, SERVICIOS ESPECIALES Y RECURRENCIAS
# ==============================================================================


@router.get("/special")
def list_special(
    tipo: Optional[str] = None,
    estado: Optional[str] = None,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:view")),
):
    conn = _db()
    try:
        where = ["1=1"]
        params: List[Any] = []
        if tipo and tipo != "TODOS":
            where.append("s.tipo_trabajo = ?")
            params.append(tipo.upper())
        if estado and estado != "TODOS":
            where.append("s.estado = ?")
            params.append(estado.upper())

        rows = [
            dict(r)
            for r in conn.execute(
                f"""
                SELECT s.*,
                       rw.nombre AS responsable_name,
                       GROUP_CONCAT(sa.worker_id) AS operarios_ids_csv,
                       GROUP_CONCAT(w.nombre, ', ') AS operarios_names
                FROM brigada_special_services s
                LEFT JOIN brigada_workers rw ON rw.id = s.responsable_id
                LEFT JOIN brigada_special_assignees sa ON sa.special_service_id = s.id
                LEFT JOIN brigada_workers w ON w.id = sa.worker_id
                WHERE {' AND '.join(where)}
                GROUP BY s.id
                ORDER BY s.fecha DESC, s.id DESC
                """,
                params,
            ).fetchall()
        ]
        return {"ok": True, "items": rows}
    finally:
        conn.close()


@router.post("/special")
def create_special(
    payload: SpecialServiceCreate,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:create")),
):
    conn = _db()
    try:
        ts = now_iso()
        h_ini = parse_hhmm(payload.hora_inicio)
        h_fin = parse_hhmm(payload.hora_fin)
        horas = payload.horas if payload.horas is not None else compute_hours(h_ini, h_fin)
        cur = conn.execute(
            """
            INSERT INTO brigada_special_services
            (cliente, centro, tipo_trabajo, fecha, hora_inicio, hora_fin, horas,
             responsable_id, gestor_nombre, estado, frecuencia, observaciones,
             created_by_name, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                payload.cliente.strip(),
                payload.centro.strip(),
                payload.tipo_trabajo.upper(),
                payload.fecha[:10],
                h_ini,
                h_fin,
                round(float(horas or 0), 2),
                payload.responsable_id,
                payload.gestor_nombre.strip(),
                payload.estado.upper(),
                payload.frecuencia.upper(),
                payload.observaciones.strip(),
                ctx.full_name,
                ts,
                ts,
            ),
        )
        sid = cur.lastrowid
        assigned = set(payload.operarios_ids or [])
        if payload.responsable_id:
            assigned.add(payload.responsable_id)
        for wid in assigned:
            rol = "RESPONSABLE" if wid == payload.responsable_id else "OPERARIO"
            conn.execute(
                "INSERT OR IGNORE INTO brigada_special_assignees (special_service_id, worker_id, rol) VALUES (?, ?, ?)",
                (sid, wid, rol),
            )
        _audit(conn, ctx, "CREATE_SPECIAL", sid, f"Servicio especial {payload.tipo_trabajo} · {payload.cliente}")
        conn.commit()
        return {"ok": True, "id": sid}
    finally:
        conn.close()


@router.patch("/special/{special_id}")
def update_special(
    special_id: int,
    payload: SpecialServiceUpdate,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:edit")),
):
    conn = _db()
    try:
        row = conn.execute("SELECT * FROM brigada_special_services WHERE id = ?", (special_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Servicio especial no encontrado")
        data = payload.model_dump(exclude_unset=True)
        op_ids = data.pop("operarios_ids", None)
        for k in ("tipo_trabajo", "estado", "frecuencia"):
            if k in data and data[k]:
                data[k] = str(data[k]).upper()
        if data.get("estado") == "REALIZADO":
            data["fecha_ultima_intervencion"] = today_iso()
        data["updated_at"] = now_iso()

        if data:
            sets = ", ".join(f"{k} = ?" for k in data.keys())
            conn.execute(f"UPDATE brigada_special_services SET {sets} WHERE id = ?", list(data.values()) + [special_id])

        if op_ids is not None:
            conn.execute("DELETE FROM brigada_special_assignees WHERE special_service_id = ?", (special_id,))
            resp_id = data.get("responsable_id", row["responsable_id"])
            for wid in set(op_ids):
                conn.execute(
                    "INSERT OR IGNORE INTO brigada_special_assignees (special_service_id, worker_id, rol) VALUES (?, ?, ?)",
                    (special_id, wid, "RESPONSABLE" if wid == resp_id else "OPERARIO"),
                )

        _audit(conn, ctx, "UPDATE_SPECIAL", special_id, f"Actualizado servicio especial #{special_id}")
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


@router.delete("/special/{special_id}")
def delete_special(
    special_id: int,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:delete")),
):
    conn = _db()
    try:
        conn.execute("DELETE FROM brigada_special_services WHERE id = ?", (special_id,))
        _audit(conn, ctx, "DELETE_SPECIAL", special_id, f"Eliminado servicio especial #{special_id}")
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


@router.get("/recurrences")
def list_recurrences(ctx: AuthContext = Depends(require_permission("brigada_bcn:view"))):
    conn = _db()
    try:
        rows = [dict(r) for r in conn.execute("SELECT * FROM brigada_recurrences ORDER BY cliente").fetchall()]
        return {"ok": True, "items": rows}
    finally:
        conn.close()


@router.post("/recurrences")
def create_recurrence(
    payload: RecurrenceCreate,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:create")),
):
    conn = _db()
    try:
        cur = conn.execute(
            """
            INSERT INTO brigada_recurrences
            (cliente, tipo_trabajo, frecuencia, dia_preferente, operarios_req, horas_estimadas, observaciones, activa, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
            """,
            (
                payload.cliente.strip(),
                payload.tipo_trabajo.upper(),
                payload.frecuencia.upper(),
                payload.dia_preferente.upper(),
                int(payload.operarios_req),
                float(payload.horas_estimadas),
                payload.observaciones.strip(),
                now_iso(),
            ),
        )
        conn.commit()
        return {"ok": True, "id": cur.lastrowid}
    finally:
        conn.close()


@router.post("/recurrences/generate-month")
def generate_month_from_recurrences(
    year: int = Query(default=2026),
    month: int = Query(default=12),
    ctx: AuthContext = Depends(require_permission("brigada_bcn:create")),
):
    """Genera servicios especiales programados para un mes a partir de las reglas activas."""
    conn = _db()
    try:
        day_map = {
            "LUNES": 0, "MARTES": 1, "MIERCOLES": 2, "JUEVES": 3,
            "VIERNES": 4, "SABADO": 5, "DOMINGO": 6,
        }
        recs = [dict(r) for r in conn.execute("SELECT * FROM brigada_recurrences WHERE activa = 1").fetchall()]
        first_day = datetime(year, month, 1)
        next_month = datetime(year + (1 if month == 12 else 0), 1 if month == 12 else month + 1, 1)
        ts = now_iso()
        created = 0

        for rec in recs:
            frec = rec["frecuencia"].upper()
            if frec == "A_DEMANDA":
                continue
            target_wd = day_map.get(norm_name(rec.get("dia_preferente")), 2)  # Miércoles por defecto
            dates: List[str] = []
            d = first_day
            while d < next_month:
                if d.weekday() == target_wd:
                    dates.append(d.strftime("%Y-%m-%d"))
                d += timedelta(days=1)

            chosen = dates if frec == "SEMANAL" else (dates[::2] if frec == "QUINCENAL" else dates[:1])
            for f in chosen:
                h = f"AUTO_REC_{rec['id']}_{f}"
                cur = conn.execute(
                    """
                    INSERT OR IGNORE INTO brigada_special_services
                    (import_hash, recurrence_id, cliente, tipo_trabajo, fecha, hora_inicio, hora_fin, horas,
                     estado, frecuencia, observaciones, created_by_name, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, '08:00', '14:00', ?, 'PROGRAMADO', ?, ?, ?, ?, ?)
                    """,
                    (
                        h, rec["id"], rec["cliente"], rec["tipo_trabajo"], f,
                        rec["horas_estimadas"], frec, rec["observaciones"], ctx.full_name, ts, ts,
                    ),
                )
                if cur.rowcount > 0:
                    created += 1
        _audit(conn, ctx, "GENERATE_RECURRENCES", f"{year}-{month:02d}", f"Generados {created} servicios especiales")
        conn.commit()
        return {"ok": True, "created": created, "period": f"{year}-{month:02d}"}
    finally:
        conn.close()


# ==============================================================================
# 5.8 CAE BRIGADAS (SEMÁFORO VERDE / AMARILLO / ROJO)
# ==============================================================================


@router.get("/cae")
def list_cae(
    semaforo: Optional[str] = None,
    q: Optional[str] = None,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:view")),
):
    conn = _db()
    try:
        where = ["1=1"]
        params: List[Any] = []
        if semaforo and semaforo != "TODOS":
            where.append("c.semaforo = ?")
            params.append(semaforo.upper())
        if q:
            where.append("(UPPER(c.cliente) LIKE ? OR UPPER(w.nombre) LIKE ? OR UPPER(c.jira_ticket) LIKE ?)")
            like = f"%{q.strip().upper()}%"
            params.extend([like, like, like])
        rows = [
            dict(r)
            for r in conn.execute(
                f"""
                SELECT c.*, w.nombre AS worker_name, w.categoria AS worker_categoria, w.estado AS worker_estado
                FROM brigada_cae c
                JOIN brigada_workers w ON w.id = c.worker_id
                WHERE {' AND '.join(where)}
                ORDER BY CASE c.semaforo WHEN 'ROJO' THEN 1 WHEN 'AMARILLO' THEN 2 ELSE 3 END,
                         c.cliente, w.nombre
                """,
                params,
            ).fetchall()
        ]
        return {"ok": True, "items": rows}
    finally:
        conn.close()


@router.post("/cae")
def upsert_cae(
    payload: CaeUpsert,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:edit")),
):
    conn = _db()
    try:
        sem = calc_cae_semaforo(
            payload.formacion_ok,
            payload.accesos_ok,
            payload.revision_medica_ok,
            payload.documentacion_ok,
        )
        today = today_iso()
        conn.execute(
            """
            INSERT INTO brigada_cae
            (worker_id, cliente, formacion_ok, accesos_ok, revision_medica_ok, documentacion_ok,
             semaforo, jira_ticket, fecha_actualizacion, fecha_caducidad, observaciones)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(worker_id, cliente) DO UPDATE SET
                formacion_ok=excluded.formacion_ok,
                accesos_ok=excluded.accesos_ok,
                revision_medica_ok=excluded.revision_medica_ok,
                documentacion_ok=excluded.documentacion_ok,
                semaforo=excluded.semaforo,
                jira_ticket=excluded.jira_ticket,
                fecha_actualizacion=excluded.fecha_actualizacion,
                fecha_caducidad=excluded.fecha_caducidad,
                observaciones=excluded.observaciones
            """,
            (
                payload.worker_id,
                payload.cliente.strip().upper(),
                payload.formacion_ok.upper(),
                payload.accesos_ok.upper(),
                payload.revision_medica_ok.upper(),
                payload.documentacion_ok.upper(),
                sem,
                payload.jira_ticket.strip(),
                today,
                payload.fecha_caducidad,
                payload.observaciones.strip(),
            ),
        )
        _audit(conn, ctx, "UPSERT_CAE", f"{payload.worker_id}:{payload.cliente}", f"CAE {payload.cliente} -> {sem}")
        conn.commit()
        return {"ok": True, "semaforo": sem}
    finally:
        conn.close()


@router.delete("/cae/{cae_id}")
def delete_cae(
    cae_id: int,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:delete")),
):
    conn = _db()
    try:
        conn.execute("DELETE FROM brigada_cae WHERE id = ?", (cae_id,))
        _audit(conn, ctx, "DELETE_CAE", cae_id, f"Eliminado registro CAE #{cae_id}")
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


# ==============================================================================
# 5.9 INFORMES, AUDITORÍA, PARTE MATUTINO, SYNC EXCEL Y EXPORTACIÓN
# ==============================================================================


@router.get("/reports")
def get_reports(
    ctx: AuthContext = Depends(require_permission("brigada_bcn:view")),
):
    conn = _db()
    try:
        por_mes = [
            dict(r)
            for r in conn.execute(
                """
                SELECT substr(fecha, 1, 7) AS mes,
                       COUNT(*) AS total,
                       SUM(CASE WHEN estado = 'CUBIERTO' THEN 1 ELSE 0 END) AS cubiertos,
                       SUM(CASE WHEN estado IN ('PENDIENTE','EN_BUSQUEDA') THEN 1 ELSE 0 END) AS pendientes,
                       ROUND(COALESCE(SUM(horas), 0), 1) AS horas
                FROM brigada_uncovered
                GROUP BY mes
                ORDER BY mes DESC
                LIMIT 12
                """
            ).fetchall()
        ]
        por_cliente = [
            dict(r)
            for r in conn.execute(
                """
                SELECT cliente, COUNT(*) AS total,
                       SUM(CASE WHEN estado = 'CUBIERTO' THEN 1 ELSE 0 END) AS cubiertos,
                       ROUND(COALESCE(SUM(horas), 0), 1) AS horas
                FROM brigada_uncovered
                GROUP BY cliente
                ORDER BY total DESC
                LIMIT 15
                """
            ).fetchall()
        ]
        por_trabajador = [
            dict(r)
            for r in conn.execute(
                """
                SELECT w.id, w.nombre, w.categoria,
                       COUNT(a.id) AS coberturas,
                       ROUND(COALESCE(SUM(u.horas), 0), 1) AS horas
                FROM brigada_assignments a
                JOIN brigada_workers w ON w.id = a.worker_id
                JOIN brigada_uncovered u ON u.id = a.uncovered_id
                WHERE a.estado_asignacion IN ('ACEPTADO', 'COMPLETADO')
                GROUP BY w.id
                ORDER BY coberturas DESC
                LIMIT 20
                """
            ).fetchall()
        ]
        horas_brigada = [
            dict(r)
            for r in conn.execute(
                """
                SELECT w.categoria, COUNT(a.id) AS servicios, ROUND(COALESCE(SUM(u.horas), 0), 1) AS horas
                FROM brigada_assignments a
                JOIN brigada_workers w ON w.id = a.worker_id
                JOIN brigada_uncovered u ON u.id = a.uncovered_id
                WHERE a.estado_asignacion IN ('ACEPTADO', 'COMPLETADO')
                GROUP BY w.categoria
                ORDER BY horas DESC
                """
            ).fetchall()
        ]
        especiales_resumen = [
            dict(r)
            for r in conn.execute(
                """
                SELECT tipo_trabajo, COUNT(*) AS total,
                       SUM(CASE WHEN estado = 'REALIZADO' THEN 1 ELSE 0 END) AS realizados,
                       ROUND(COALESCE(SUM(horas), 0), 1) AS horas
                FROM brigada_special_services
                GROUP BY tipo_trabajo
                ORDER BY total DESC
                """
            ).fetchall()
        ]
        ranking_emergencias = [x for x in por_trabajador if x["categoria"] == "EMERGENCIAS"][:10]
        if not ranking_emergencias:
            ranking_emergencias = por_trabajador[:10]

        return {
            "ok": True,
            "descubiertos_por_mes": list(reversed(por_mes)),
            "descubiertos_por_cliente": por_cliente,
            "coberturas_por_trabajador": por_trabajador,
            "horas_por_brigada": horas_brigada,
            "servicios_especiales": especiales_resumen,
            "ranking_emergencias": ranking_emergencias,
        }
    finally:
        conn.close()


@router.get("/audit")
def get_audit_history(
    limit: int = Query(default=100, le=500),
    ctx: AuthContext = Depends(require_permission("brigada_bcn:view")),
):
    conn = _db()
    try:
        rows = [
            dict(r)
            for r in conn.execute(
                """
                SELECT id, ts, actor, role_code, action, entity_id, details
                FROM audit_log
                WHERE module = 'BRIGADA_BCN'
                ORDER BY id DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        ]
        return {"ok": True, "items": rows}
    finally:
        conn.close()


@router.get("/catalog/services")
def get_services_catalog(
    q: Optional[str] = None,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:view")),
):
    """Autocompletado unificado de clientes/centros desde services (SAP) + histórico Brigadas."""
    conn = _db()
    try:
        items: Dict[str, dict] = {}
        try:
            for r in conn.execute("SELECT id_proyecto, cliente, denominacion, poblacion, gestor FROM services LIMIT 600").fetchall():
                key = (r["cliente"] or r["denominacion"] or "").strip()
                if key and key not in items:
                    items[key] = {
                        "service_id": r["id_proyecto"],
                        "cliente": key,
                        "centro": r["denominacion"] or "",
                        "poblacion": r["poblacion"] or "",
                        "gestor": r["gestor"] or "",
                    }
        except Exception:
            pass
        for r in conn.execute("SELECT DISTINCT cliente, centro, zona_operativa FROM brigada_uncovered ORDER BY cliente LIMIT 300").fetchall():
            key = (r["cliente"] or "").strip()
            if key and key not in items:
                items[key] = {
                    "service_id": None,
                    "cliente": key,
                    "centro": r["centro"] or "",
                    "poblacion": r["zona_operativa"] or "",
                    "gestor": "",
                }
        res = list(items.values())
        if q:
            qn = norm_name(q)
            res = [x for x in res if qn in norm_name(x["cliente"]) or qn in norm_name(x["centro"])]
        res.sort(key=lambda x: x["cliente"])
        return {"ok": True, "items": res[:80]}
    finally:
        conn.close()


@router.get("/morning-brief")
def get_morning_brief(
    fecha: Optional[str] = None,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:view")),
):
    """Genera el Parte Matutino Automático listo para copiar a WhatsApp/Email."""
    target = (fecha or today_iso())[:10]
    dash = get_dashboard(target, ctx)
    k = dash["kpis"]
    conn = _db()
    try:
        pend = conn.execute(
            "SELECT cliente, hora_inicio, hora_fin, prioridad FROM brigada_uncovered WHERE fecha = ? AND estado IN ('PENDIENTE','EN_BUSQUEDA') ORDER BY prioridad, hora_inicio LIMIT 15",
            (target,),
        ).fetchall()
        lines = [
            f"📊 *PARTE OPERATIVO BRIGADAS BCN — {_format_date_es(target)}*",
            "────────────────────────────",
            f"🔴 Pendientes: {k['pendientes_hoy']}  |  🟡 Asignados: {k['asignados_hoy']}  |  🟢 Cubiertos: {k['cubiertos_hoy']}",
            f"🔵 Servicios Brigada hoy: {k['brigadas_programadas_hoy']}  |  ⏱️ Horas asignadas: {k['horas_asignadas_hoy']} h",
            f"👷 Disponibles: {k['trabajadores_disponibles']}  |  🏥 Bajas IT: {k['trabajadores_baja']}  |  🏖️ Vacaciones: {k['trabajadores_vacaciones']}  |  🩺 Médicos: {k['visitas_medicas_hoy']}",
        ]
        if pend:
            lines.append("\n🚨 *DESCUBIERTOS PENDIENTES:*")
            for p in pend:
                lines.append(f"• {p['cliente']} ({p['hora_inicio']}-{p['hora_fin']}) [{p['prioridad']}]")
        else:
            lines.append("\n✅ Sin descubiertos pendientes en esta fecha.")
        return {"ok": True, "fecha": target, "text": "\n".join(lines)}
    finally:
        conn.close()


@router.post("/sync-excel")
def sync_from_excel(
    ctx: AuthContext = Depends(require_permission("brigada_bcn:create")),
):
    from scripts.migrate_brigadas_excel import migrate_excel_to_db

    if not os.path.exists(DEFAULT_EXCEL_PATH):
        raise HTTPException(status_code=404, detail=f"No se encuentra {DEFAULT_EXCEL_PATH}")
    stats = migrate_excel_to_db(DEFAULT_EXCEL_PATH)
    conn = _db()
    try:
        _audit(conn, ctx, "SYNC_EXCEL", "DESCUBIERTOS-LIMPIEZA.xlsx", f"Sincronización Excel: {stats['uncovered_imported']} nuevos descubiertos")
        conn.commit()
    finally:
        conn.close()
    return {"ok": True, "stats": stats}


@router.post("/import-sapho")
def import_from_sap_ho(
    fecha: Optional[str] = None,
    ctx: AuthContext = Depends(require_permission("brigada_bcn:create")),
):
    """Importa bajas IT activas de workers (SAP HO) sin suplente como descubiertos del día."""
    target = (fecha or today_iso())[:10]
    conn = _db()
    try:
        ts = now_iso()
        created = 0
        try:
            rows = conn.execute(
                """
                SELECT id, nombre, cliente, centro, gestor, horario
                FROM workers
                WHERE is_baja_it = 1 AND (suplente IS NULL OR TRIM(suplente) = '' OR UPPER(suplente) LIKE '%SIN%')
                LIMIT 50
                """
            ).fetchall()
        except Exception:
            rows = []

        seq = conn.execute("SELECT COALESCE(MAX(id), 0) FROM brigada_uncovered").fetchone()[0]
        for r in rows:
            ihash = f"SAPHO_IT_{target}_{r['id']}"
            seq += 1
            code = f"DSC-{target.replace('-', '')}-{seq:05d}"
            cliente = (r["cliente"] or r["centro"] or "SIN CLIENTE").strip()
            cur = conn.execute(
                """
                INSERT OR IGNORE INTO brigada_uncovered
                (code, import_hash, fecha, cliente, centro, zona_operativa, gestor_nombre,
                 trabajador_ausente_id, trabajador_ausente_nombre, motivo, hora_inicio, hora_fin,
                 horas, prioridad, estado, observaciones, created_by_id, created_by_name,
                 created_at, updated_by_id, updated_by_name, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'BAJA_IT', '08:00', '14:00', 6.0, 'ALTA', 'PENDIENTE',
                        ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    code, ihash, target, cliente, r["centro"] or "",
                    infer_zona_operativa(cliente), r["gestor"] or "",
                    r["id"], r["nombre"] or "",
                    f"Importado SAP HO · Titular en Baja IT: {r['nombre']} ({r['horario'] or ''})",
                    ctx.user_id, ctx.full_name, ts, ctx.user_id, ctx.full_name, ts,
                ),
            )
            if cur.rowcount > 0:
                created += 1
        _audit(conn, ctx, "IMPORT_SAPHO", target, f"Importados {created} descubiertos desde SAP HO")
        conn.commit()
        return {"ok": True, "created": created, "fecha": target}
    finally:
        conn.close()


@router.get("/export-excel")
def export_to_excel(
    ctx: AuthContext = Depends(require_permission("brigada_bcn:view")),
):
    """Exportación multi-hoja .xlsx para convivencia durante la transición desde el Excel clásico."""
    import openpyxl

    conn = _db()
    try:
        wb = openpyxl.Workbook()

        # Hoja 1: Descubiertos
        ws1 = wb.active
        ws1.title = "DESCUBIERTOS"
        ws1.append(["CÓDIGO", "FECHA", "ESTADO", "PRIORIDAD", "CLIENTE", "CENTRO", "MOTIVO", "HORA INI", "HORA FIN", "HORAS", "TRABAJADOR ASIGNADO", "OBSERVACIONES"])
        for r in conn.execute(
            """
            SELECT u.code, u.fecha, u.estado, u.prioridad, u.cliente, u.centro, u.motivo,
                   u.hora_inicio, u.hora_fin, u.horas, COALESCE(w.nombre, '') AS trab, u.observaciones
            FROM brigada_uncovered u
            LEFT JOIN brigada_assignments a ON a.id = (
                SELECT a2.id FROM brigada_assignments a2 WHERE a2.uncovered_id = u.id
                AND a2.estado_asignacion IN ('ACEPTADO','COMPLETADO','ENVIADO_WA','PROPUESTO')
                ORDER BY a2.id DESC LIMIT 1
            )
            LEFT JOIN brigada_workers w ON w.id = a.worker_id
            ORDER BY u.fecha DESC LIMIT 2000
            """
        ).fetchall():
            ws1.append(list(r))

        # Hoja 2: Equipo
        ws2 = wb.create_sheet("EQUIPO_BRIGADAS")
        ws2.append(["NOMBRE", "CATEGORÍA", "TELÉFONO", "VEH. EMPRESA", "VEH. PROPIO", "MOTO", "MATRÍCULA", "POBLACIÓN", "ZONA", "ESTADO"])
        for r in conn.execute(
            "SELECT nombre, categoria, telefono, vehiculo_empresa, vehiculo_propio, tiene_moto, matricula, poblacion, zona_operativa, estado FROM brigada_workers ORDER BY nombre"
        ).fetchall():
            ws2.append(list(r))

        # Hoja 3: Especiales
        ws3 = wb.create_sheet("SERVICIOS_ESPECIALES")
        ws3.append(["FECHA", "CLIENTE", "TIPO", "ESTADO", "HORA INI", "HORA FIN", "HORAS", "GESTOR", "FRECUENCIA", "OBSERVACIONES"])
        for r in conn.execute(
            "SELECT fecha, cliente, tipo_trabajo, estado, hora_inicio, hora_fin, horas, gestor_nombre, frecuencia, observaciones FROM brigada_special_services ORDER BY fecha DESC"
        ).fetchall():
            ws3.append(list(r))

        # Hoja 4: CAE
        ws4 = wb.create_sheet("CAE_BRIGADAS")
        ws4.append(["CLIENTE", "TRABAJADOR", "SEMÁFORO", "FORMACIÓN", "ACCESOS", "REV. MÉDICA", "DOC", "JIRA", "OBSERVACIONES"])
        for r in conn.execute(
            """
            SELECT c.cliente, w.nombre, c.semaforo, c.formacion_ok, c.accesos_ok,
                   c.revision_medica_ok, c.documentacion_ok, c.jira_ticket, c.observaciones
            FROM brigada_cae c JOIN brigada_workers w ON w.id = c.worker_id ORDER BY c.cliente, w.nombre
            """
        ).fetchall():
            ws4.append(list(r))

        buf = io.BytesIO()
        wb.save(buf)
        buf.seek(0)
        filename = f"BRIGADAS_BCN_EXPORT_{today_iso()}.xlsx"
        return StreamingResponse(
            buf,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )
    finally:
        conn.close()
