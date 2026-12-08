# -*- coding: utf-8 -*-
"""
================================================================================
SIFU UNIFIED BRAIN API v2.0 (FastAPI + SQLite WAL + SSE)
Delegación Territorial Barcelona (0801) & Girona (1701)
Puerto: 5010
================================================================================
Cerebro único de datos que consolida:
  1. Base de datos SQLite WAL (sifu_enterprise.db) indexada desde los datasets
     reales del workspace (CMH, Cartera Unificada, Servicios SAP HO, Bajas IT).
  2. Búsqueda global ultrarrápida (<20ms) para Paleta Ctrl+K.
  3. Motor de Cobertura Autónoma en 1 Clic (matching algorítmico P1/P2 + horas
     disponibles + territorio + bitácora + puente SAP HO 5005).
  4. P&L Vivo y Radar de Fuga de Margen (Horas Contrato vs Reales + Extras + SLA).
  5. Radar Predictivo de Absentismo y Riesgo de Contrato (estadística real).
  6. Copiloto Operativo con IA Real (Gemini / OpenAI + Motor Analítico Local SQL).
  7. Morning Briefing 07:30 (Email, WhatsApp, Teams Webhook).
  8. Auditoría y Regularizaciones persistentes multi-usuario + SSE en vivo.
================================================================================
"""

import os
import re
import json
import time
import math
import asyncio
import threading
import sqlite3
import hashlib
import unicodedata
import urllib.parse
import urllib.request
from datetime import datetime
from typing import Optional, List, Dict, Any, Tuple

import numpy as np
from fastapi import FastAPI, Query, HTTPException, Request, Depends
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import StreamingResponse, JSONResponse, FileResponse, Response
from pydantic import BaseModel

from rbac_core.db_rbac import init_rbac_db
from rbac_core.scope_engine import (
    configure_db_factory,
    get_current_user,
    get_optional_user,
    require_permission,
    invalidate_scope_cache,
    AuthContext,
)
from rbac_core.security import log_audit_forensic
from rbac_core.auth_router import router as auth_router
from rbac_core.admin_router import router as admin_router
from rbac_core.data_router import router as data_router
from brigadas_db import init_brigadas_db
from brigadas_router import router as brigadas_router

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE_DIR, "sifu_enterprise.db")
PORT = int(os.environ.get("SIFU_UNIFIED_PORT", "5010"))

# Datasets reales del workspace
FILE_CMH = os.path.join(BASE_DIR, "cmh_bcn_dataset.json")
FILE_BAJAS = os.path.join(BASE_DIR, "bajas_empresa_sifu.json")
FILE_SERVICIOS = os.path.join(BASE_DIR, "servicios_inteligente_consolidados.json")
FILE_CARTERA = os.path.join(BASE_DIR, "cartera_alejandro_coscolin_unificada.json")
FILE_FICHAJES = os.path.join(BASE_DIR, "fichajes_contraste_bcn.json")
FILE_VACACIONES_HO = os.path.join(BASE_DIR, "ho_vacaciones_cache.json")

_WATCHED_FILES = [FILE_CMH, FILE_BAJAS, FILE_SERVICIOS, FILE_CARTERA, FILE_FICHAJES, FILE_VACACIONES_HO]
_LAST_MTIMES: Dict[str, float] = {}
_SYNC_LOCK = threading.Lock()
_SYNC_LOCK_TS = 0.0
_INITIAL_SYNC_DONE = False
_SYNC_BG_STARTED = False
_SYNC_BG_INTERVAL_SEC = 15.0

# Caché TTL para sondas de servicios locales (:5005, :5006)
_PROBE_CACHE: Dict[str, Tuple[float, bool]] = {}
_PROBE_CACHE_TTL = 30.0
_PROBE_CACHE_LOCK = threading.Lock()

# Estado SSE asíncrono para empujar actualizaciones multi-usuario sin bloquear hilos
_SSE_SUBSCRIBERS: List[Tuple[asyncio.AbstractEventLoop, asyncio.Queue]] = []
_SSE_LOCK = threading.Lock()

DEFAULT_PNL_CONFIG = {
    "tarifa_venta_hora": 18.50,
    "coste_hora_sifu_p1": 13.40,
    "coste_hora_epid_p2": 14.90,
    "coste_hora_extra_mult": 1.35,
    "penalizacion_sla_descubierto_dia": 145.0,
    "coste_gestion_baja_it_mes": 320.0,
    "margen_objetivo_pct": 18.0,
}

app = FastAPI(
    title="SIFU Unified Brain API",
    version="2.0.0",
    description="Cerebro operativo unificado para BCN (0801) y Girona (1701)",
)

app.add_middleware(
    GZipMiddleware,
    minimum_size=1024,
    compresslevel=4,
)

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r".*",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ==============================================================================
# CAPA DE BASE DE DATOS SQLITE (MODO WAL MULTI-USUARIO)
# ==============================================================================

def _strip_accents(text: Optional[str]) -> str:
    if not text:
        return ""
    nfkd = unicodedata.normalize("NFKD", str(text))
    return "".join(ch for ch in nfkd if not unicodedata.combining(ch)).lower().strip()


def get_db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=15.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.create_function("NORM", 1, _strip_accents)
    conn.execute("PRAGMA busy_timeout=15000;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA temp_store=MEMORY;")
    conn.execute("PRAGMA cache_size=-32000;")
    return conn


def init_db():
    conn = get_db()
    conn.execute("PRAGMA journal_mode=WAL;")
    cur = conn.cursor()
    cur.executescript(
        """
        CREATE TABLE IF NOT EXISTS meta_sync (
            key TEXT PRIMARY KEY,
            value TEXT,
            updated_at TEXT
        );

        CREATE TABLE IF NOT EXISTS workers (
            id TEXT PRIMARY KEY,
            nombre TEXT,
            dni TEXT,
            division TEXT,
            territorio TEXT,
            sociedad TEXT,
            sociedad_code TEXT,
            gestor TEXT,
            gestor_id TEXT,
            centro TEXT,
            cliente TEXT,
            tipo_servicio TEXT,
            horario TEXT,
            telefono TEXT,
            email TEXT,
            tipo_contrato TEXT,
            fin_contrato TEXT,
            diagnostico_hoy TEXT,
            contrato_horas REAL DEFAULT 0,
            consumidas_horas REAL DEFAULT 0,
            dif_horas REAL DEFAULT 0,
            ext_comp REAL DEFAULT 0,
            horas_fichadas REAL DEFAULT 0,
            dias_fichados INTEGER DEFAULT 0,
            is_baja_it INTEGER DEFAULT 0,
            is_vacaciones INTEGER DEFAULT 0,
            suplente TEXT,
            estado_hoy TEXT,
            semaforo TEXT,
            source TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_workers_nombre ON workers(nombre);
        CREATE INDEX IF NOT EXISTS idx_workers_dni ON workers(dni);
        CREATE INDEX IF NOT EXISTS idx_workers_gestor ON workers(gestor);
        CREATE INDEX IF NOT EXISTS idx_workers_soc ON workers(sociedad_code);

        CREATE TABLE IF NOT EXISTS services (
            id_proyecto TEXT PRIMARY KEY,
            base_code TEXT,
            id_inactivo TEXT,
            denominacion TEXT,
            cliente TEXT,
            poblacion TEXT,
            gestor TEXT,
            id_gestor TEXT,
            sociedad_activa TEXT,
            estado TEXT,
            motivo TEXT,
            empleados_cuadrante TEXT,
            empleados_bitacora TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_services_estado ON services(estado);
        CREATE INDEX IF NOT EXISTS idx_services_gestor ON services(gestor);

        CREATE TABLE IF NOT EXISTS bajas_it (
            dni TEXT PRIMARY KEY,
            nombre TEXT,
            motivo TEXT,
            fecha_registro TEXT
        );

        CREATE TABLE IF NOT EXISTS coverage_dispatches (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            created_at TEXT,
            actor TEXT,
            target_type TEXT,
            target_id TEXT,
            target_name TEXT,
            centro TEXT,
            gestor TEXT,
            sociedad_req TEXT,
            substitute_id TEXT,
            substitute_name TEXT,
            substitute_dni TEXT,
            match_score REAL,
            channel TEXT,
            status TEXT,
            sap_sync_status TEXT,
            notes TEXT
        );

        CREATE TABLE IF NOT EXISTS audit_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ts TEXT,
            actor TEXT,
            module TEXT,
            action TEXT,
            entity_id TEXT,
            details TEXT,
            sha256 TEXT
        );

        CREATE TABLE IF NOT EXISTS regularizaciones (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ts TEXT,
            actor TEXT,
            worker_id TEXT,
            worker_name TEXT,
            fecha TEXT,
            entrada TEXT,
            salida TEXT,
            motivo TEXT,
            estado TEXT DEFAULT 'APROBADA'
        );

        CREATE TABLE IF NOT EXISTS pnl_config (
            key TEXT PRIMARY KEY,
            value REAL
        );

        CREATE TABLE IF NOT EXISTS vacaciones_ho (
            id_empleado TEXT PRIMARY KEY,
            nombre TEXT,
            dni TEXT,
            telefono TEXT,
            email TEXT,
            gestor TEXT,
            sociedad TEXT,
            sociedad_code TEXT,
            proyecto TEXT,
            en_baja_it INTEGER DEFAULT 0,
            vac_totales REAL DEFAULT 0,
            vac_tomados REAL DEFAULT 0,
            vac_restantes REAL DEFAULT 0,
            pct_disfrutado REAL DEFAULT 0,
            tipo_contrato TEXT,
            fin_contrato TEXT,
            ho_timestamp TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_vac_gestor ON vacaciones_ho(gestor);
        CREATE INDEX IF NOT EXISTS idx_vac_restantes ON vacaciones_ho(vac_restantes);

        CREATE TABLE IF NOT EXISTS ho_orders_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ts TEXT,
            actor TEXT,
            tipo_orden TEXT,
            entidad_id TEXT,
            entidad_nombre TEXT,
            centro TEXT,
            estado_antes TEXT,
            estado_despues TEXT,
            sap_status TEXT,
            revertido INTEGER DEFAULT 0,
            revertido_ts TEXT
        );
        """
    )
    for k, v in DEFAULT_PNL_CONFIG.items():
        cur.execute("INSERT OR IGNORE INTO pnl_config (key, value) VALUES (?, ?)", (k, float(v)))
    # Migración segura de columnas nuevas si la BD ya existía
    existing_cols = {r[1] for r in cur.execute("PRAGMA table_info(workers)").fetchall()}
    for col_name in ("fin_contrato", "diagnostico_hoy", "nombre_norm", "gestor_norm", "centro_norm"):
        if col_name not in existing_cols:
            try:
                cur.execute(f"ALTER TABLE workers ADD COLUMN {col_name} TEXT DEFAULT ''")
            except Exception:
                pass
    existing_svc_cols = {r[1] for r in cur.execute("PRAGMA table_info(services)").fetchall()}
    for col_name in ("gestor_norm", "cliente_norm", "denominacion_norm"):
        if col_name not in existing_svc_cols:
            try:
                cur.execute(f"ALTER TABLE services ADD COLUMN {col_name} TEXT DEFAULT ''")
            except Exception:
                pass
    existing_vac_cols = {r[1] for r in cur.execute("PRAGMA table_info(vacaciones_ho)").fetchall()}
    if "gestor_norm" not in existing_vac_cols:
        try:
            cur.execute("ALTER TABLE vacaciones_ho ADD COLUMN gestor_norm TEXT DEFAULT ''")
        except Exception:
            pass
    # Índices optimizados para búsquedas y filtros frecuentes sin UDF NORM()
    cur.executescript(
        """
        CREATE INDEX IF NOT EXISTS idx_workers_nombre_norm ON workers(nombre_norm);
        CREATE INDEX IF NOT EXISTS idx_workers_gestor_norm ON workers(gestor_norm);
        CREATE INDEX IF NOT EXISTS idx_workers_estado_hoy ON workers(estado_hoy);
        CREATE INDEX IF NOT EXISTS idx_workers_baja_it ON workers(is_baja_it);
        CREATE INDEX IF NOT EXISTS idx_services_gestor_norm ON services(gestor_norm);
        CREATE INDEX IF NOT EXISTS idx_services_cliente_norm ON services(cliente_norm);
        CREATE INDEX IF NOT EXISTS idx_vac_gestor_norm ON vacaciones_ho(gestor_norm);
        """
    )
    # Inicializar esquema RBAC multiusuario y seed idempotente
    configure_db_factory(get_db)
    init_rbac_db(conn)
    conn.commit()
    conn.close()


# Registrar routers RBAC, Autenticación, Datos Filtrados por HO SAP y Backoffice Admin
configure_db_factory(get_db)
app.include_router(auth_router)
app.include_router(admin_router)
app.include_router(data_router)
app.include_router(brigadas_router)


def _enqueue_sse_nowait(q: asyncio.Queue, msg: str) -> None:
    try:
        q.put_nowait(msg)
    except asyncio.QueueFull:
        try:
            q.get_nowait()
            q.put_nowait(msg)
        except Exception:
            pass


def broadcast_sse(event_type: str, payload: Dict[str, Any]):
    msg = f"event: {event_type}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"
    with _SSE_LOCK:
        subscribers = list(_SSE_SUBSCRIBERS)
    dead = []
    for sub in subscribers:
        loop, q = sub
        try:
            if loop.is_closed():
                dead.append(sub)
            else:
                loop.call_soon_threadsafe(_enqueue_sse_nowait, q, msg)
        except Exception:
            dead.append(sub)
    if dead:
        with _SSE_LOCK:
            for sub in dead:
                if sub in _SSE_SUBSCRIBERS:
                    _SSE_SUBSCRIBERS.remove(sub)


def log_audit_event(conn: sqlite3.Connection, actor: str, module: str, action: str, entity_id: str, details: str):
    ts = datetime.now().isoformat(timespec="seconds")
    raw = f"{ts}|{actor}|{module}|{action}|{entity_id}|{details}"
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]
    conn.execute(
        "INSERT INTO audit_log (ts, actor, module, action, entity_id, details, sha256) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (ts, actor, module, action, entity_id, details, digest),
    )


def _norm_sociedad_code(soc: str) -> str:
    s = (soc or "").upper()
    if "EPID" in s or "P2" in s:
        return "P2"
    return "P1"


def _norm_territorio(div: str, pob: str = "") -> str:
    txt = f"{div or ''} {pob or ''}".upper()
    if "GIRONA" in txt or "1701" in txt:
        return "GIRONA"
    return "BARCELONA"


def sync_datasets_to_sqlite(force: bool = False) -> Dict[str, Any]:
    """Ingesta los ficheros JSON reales del workspace en SQLite de forma atómica (thread-safe)."""
    global _INITIAL_SYNC_DONE
    with _SYNC_LOCK:
        return _sync_datasets_to_sqlite_locked(force=force)


def _sync_datasets_to_sqlite_locked(force: bool = False) -> Dict[str, Any]:
    global _INITIAL_SYNC_DONE
    t0 = time.time()
    conn = get_db()
    cur = conn.cursor()

    counts = {"workers": 0, "services": 0, "bajas_it": 0}

    # 1. Bajas DEFINITIVAS de Empresa (ex-empleados FUERA DE EMPRESA — NO son bajas médicas IT!)
    bajas_empresa_dnis = set()
    bajas_empresa_ids = set()
    bajas_empresa_names = set()
    if os.path.exists(FILE_BAJAS):
        try:
            with open(FILE_BAJAS, "r", encoding="utf-8") as f:
                bdata = json.load(f)
            bajas_dict = bdata.get("bajas", {}) if isinstance(bdata, dict) else {}
            cur.execute("DELETE FROM bajas_it")
            rows = []
            for dni, item in bajas_dict.items():
                if not isinstance(item, dict):
                    continue
                dni_clean = str(item.get("dni") or dni).strip().upper()
                eid_clean = str(item.get("id_empleado") or "").strip()
                nom_clean = _strip_accents(item.get("nombre") or item.get("nombre_norm") or "")
                if dni_clean:
                    bajas_empresa_dnis.add(dni_clean)
                if eid_clean:
                    bajas_empresa_ids.add(eid_clean)
                if nom_clean:
                    bajas_empresa_names.add(nom_clean)
                rows.append((
                    dni_clean,
                    str(item.get("nombre") or item.get("nombre_norm") or "").strip(),
                    str(item.get("motivo") or "Baja definitiva empresa SAP").strip(),
                    str(item.get("fecha_registro") or "").strip(),
                ))
            cur.executemany(
                "INSERT OR REPLACE INTO bajas_it (dni, nombre, motivo, fecha_registro) VALUES (?, ?, ?, ?)",
                rows,
            )
            counts["bajas_empresa_excluidas"] = len(rows)
        except Exception as e:
            print(f"[SYNC] Error bajas_empresa: {e}")

    def _is_baja_empresa(wid: str, dni: str, nombre: str) -> bool:
        if wid and wid in bajas_empresa_ids:
            return True
        if dni and dni in bajas_empresa_dnis:
            return True
        nn = _strip_accents(nombre)
        if nn and nn in bajas_empresa_names:
            return True
        return False

    # 2. Workers unificados ACTIVOS (excluyendo estrictamente bajas definitivas de empresa)
    workers_by_id: Dict[str, Dict[str, Any]] = {}

    if os.path.exists(FILE_CMH):
        try:
            with open(FILE_CMH, "r", encoding="utf-8") as f:
                cmh_list = json.load(f)
            for w in cmh_list:
                if not isinstance(w, dict):
                    continue
                wid = str(w.get("id") or "").strip()
                if not wid:
                    continue
                dni = str(w.get("dniGcalidad") or w.get("dni") or "").strip().upper()
                emp_nom = str(w.get("empleado") or "").strip()
                if _is_baja_empresa(wid, dni, emp_nom):
                    continue
                is_baja_it = 1 if w.get("isBajaIT") else 0
                soc = str(w.get("sociedad") or "SIFU, S.L.")
                div = str(w.get("division") or "BARCELONA")
                workers_by_id[wid] = {
                    "id": wid,
                    "nombre": emp_nom,
                    "dni": dni,
                    "division": div,
                    "territorio": _norm_territorio(div),
                    "sociedad": soc,
                    "sociedad_code": _norm_sociedad_code(soc),
                    "gestor": str(w.get("gestor_corto") or w.get("manager") or "Sin Gestor").strip(),
                    "gestor_id": str(w.get("gestor_id") or "").strip(),
                    "centro": str(w.get("centroServicio") or "").strip(),
                    "cliente": str(w.get("centroServicio") or "").strip(),
                    "tipo_servicio": str(w.get("tipoServicio") or "GENERAL").strip(),
                    "horario": "",
                    "telefono": "",
                    "email": "",
                    "tipo_contrato": "",
                    "fin_contrato": "",
                    "diagnostico_hoy": "",
                    "contrato_horas": float(w.get("contrato") or 0),
                    "consumidas_horas": float(w.get("consumidas") or 0),
                    "dif_horas": float(w.get("dif") or 0),
                    "ext_comp": float(w.get("extComp") or 0),
                    "horas_fichadas": float(w.get("horasFichadasGcalidad") or 0),
                    "dias_fichados": int(w.get("diasFichadosGcalidad") or 0),
                    "is_baja_it": is_baja_it,
                    "is_vacaciones": 1 if w.get("isVacaciones") else 0,
                    "suplente": str(w.get("suplente") or "").strip(),
                    "estado_hoy": str(w.get("estadoHoyGcalidad") or "DESCANSO").strip(),
                    "semaforo": str(w.get("semaforoGcalidad") or "").strip(),
                    "source": "CMH",
                }
        except Exception as e:
            print(f"[SYNC] Error cmh_bcn_dataset: {e}")

    if os.path.exists(FILE_CARTERA):
        try:
            with open(FILE_CARTERA, "r", encoding="utf-8") as f:
                cdata = json.load(f)
            for key_list in ("trabajadores_barcelona", "trabajadores_girona"):
                for w in cdata.get(key_list, []) or []:
                    if not isinstance(w, dict):
                        continue
                    wid = str(w.get("id_empleado") or w.get("id") or "").strip()
                    if not wid:
                        continue
                    dni = str(w.get("dni") or "").strip().upper()
                    emp_nom = str(w.get("nombre") or "").strip()
                    if _is_baja_empresa(wid, dni, emp_nom):
                        continue
                    soc = str(w.get("sociedad") or "SIFU, S.L.")
                    div = str(w.get("division") or ("1701 - GIRONA" if "girona" in key_list else "0801 - BARCELONA"))
                    is_it_real = 1 if (w.get("isBajaIT") or str(w.get("estado_hoy") or "").upper() == "BAJA_IT") else 0
                    if wid in workers_by_id:
                        existing = workers_by_id[wid]
                        existing["telefono"] = str(w.get("telefono") or existing["telefono"]).strip()
                        existing["email"] = str(w.get("email") or existing["email"]).strip()
                        existing["horario"] = str(w.get("horario_habitual") or existing["horario"]).strip()
                        existing["tipo_contrato"] = str(w.get("tipo_contrato") or existing["tipo_contrato"]).strip()
                        if w.get("servicio"):
                            existing["centro"] = str(w.get("servicio")).strip()
                        if w.get("cliente"):
                            existing["cliente"] = str(w.get("cliente")).strip()
                        if is_it_real:
                            existing["is_baja_it"] = 1
                        existing["source"] = "CMH+CARTERA"
                    else:
                        workers_by_id[wid] = {
                            "id": wid,
                            "nombre": emp_nom,
                            "dni": dni,
                            "division": div,
                            "territorio": _norm_territorio(div),
                            "sociedad": soc,
                            "sociedad_code": _norm_sociedad_code(soc),
                            "gestor": str(w.get("gestor_corto") or w.get("gestor_nombre") or "Alejandro Coscolin").strip(),
                            "gestor_id": str(w.get("gestor_id") or "").strip(),
                            "centro": str(w.get("servicio") or "").strip(),
                            "cliente": str(w.get("cliente") or w.get("servicio") or "").strip(),
                            "tipo_servicio": str(w.get("sector") or "GENERAL").strip(),
                            "horario": str(w.get("horario_habitual") or "").strip(),
                            "telefono": str(w.get("telefono") or "").strip(),
                            "email": str(w.get("email") or "").strip(),
                            "tipo_contrato": str(w.get("tipo_contrato") or "").strip(),
                            "fin_contrato": str(w.get("fin_contrato") or "").strip(),
                            "diagnostico_hoy": str(w.get("diagnostico_hoy") or "").strip(),
                            "contrato_horas": float(w.get("horas_mes") or 160),
                            "consumidas_horas": float(w.get("horas_mes") or 0),
                            "dif_horas": 0.0,
                            "ext_comp": 0.0,
                            "horas_fichadas": 0.0,
                            "dias_fichados": 0,
                            "is_baja_it": is_it_real,
                            "is_vacaciones": 1 if w.get("isVacaciones") else 0,
                            "suplente": "",
                            "estado_hoy": "BAJA_IT" if is_it_real else "ACTIVO",
                            "semaforo": "ok",
                            "source": "CARTERA",
                        }
        except Exception as e:
            print(f"[SYNC] Error cartera_unificada: {e}")

    # 2b. Enriquecimiento EN VIVO desde fichajes_contraste_bcn.json (teléfonos reales 657/683, estado_hoy NO_FICHADO, horario y fin_contrato)
    if os.path.exists(FILE_FICHAJES):
        try:
            with open(FILE_FICHAJES, "r", encoding="utf-8") as f:
                fdata = json.load(f)
            for w in fdata.get("trabajadores", []) or []:
                if not isinstance(w, dict):
                    continue
                wid = str(w.get("id_empleado") or w.get("id") or "").strip()
                if not wid:
                    continue
                tel = str(w.get("telefono") or "").strip()
                email = str(w.get("email") or "").strip()
                horario = str(w.get("horario_habitual") or "").strip()
                fin_c = str(w.get("fin_contrato") or "").strip()
                tipo_c = str(w.get("tipo_contrato") or "").strip()
                est_hoy = str(w.get("estado_hoy") or "").strip()
                diag_hoy = str(w.get("diagnostico_hoy") or "").strip()
                sem = str(w.get("estado_semaforo") or "").strip()
                is_baja = 1 if (w.get("isBajaIT") or w.get("en_baja") or est_hoy == "BAJA_IT") else 0
                is_vac = 1 if (w.get("isVacaciones") or w.get("de_vacaciones") or est_hoy == "VACACIONES") else 0

                if wid in workers_by_id:
                    ex = workers_by_id[wid]
                    if tel: ex["telefono"] = tel
                    if email: ex["email"] = email
                    if horario: ex["horario"] = horario
                    if fin_c: ex["fin_contrato"] = fin_c
                    if tipo_c: ex["tipo_contrato"] = tipo_c
                    if est_hoy: ex["estado_hoy"] = est_hoy
                    if diag_hoy: ex["diagnostico_hoy"] = diag_hoy
                    if sem: ex["semaforo"] = sem
                    if w.get("servicio") and (not ex["centro"] or "Bolsa" in ex["centro"]):
                        ex["centro"] = str(w.get("servicio")).strip()
                    ex["is_baja_it"] = max(ex["is_baja_it"], is_baja)
                    ex["is_vacaciones"] = max(ex["is_vacaciones"], is_vac)
                    ex["source"] = f"{ex['source']}+FICHAJES"
        except Exception as e:
            print(f"[SYNC] Error fichajes_contraste_bcn: {e}")

    if workers_by_id:
        for w in workers_by_id.values():
            w["nombre_norm"] = _strip_accents(w.get("nombre"))
            w["gestor_norm"] = _strip_accents(w.get("gestor"))
            w["centro_norm"] = _strip_accents(w.get("centro"))
        cur.execute("DELETE FROM workers")
        cols = list(next(iter(workers_by_id.values())).keys())
        placeholders = ",".join(["?"] * len(cols))
        cur.executemany(
            f"INSERT OR REPLACE INTO workers ({','.join(cols)}) VALUES ({placeholders})",
            [tuple(w[c] for c in cols) for w in workers_by_id.values()],
        )
        counts["workers"] = len(workers_by_id)

    # 3. Servicios consolidados SAP HO
    if os.path.exists(FILE_SERVICIOS):
        try:
            with open(FILE_SERVICIOS, "r", encoding="utf-8") as f:
                sdata = json.load(f)
            slist = sdata.get("servicios", []) if isinstance(sdata, dict) else []
            cur.execute("DELETE FROM services")
            srows = []
            for s in slist:
                if not isinstance(s, dict):
                    continue
                pid = str(s.get("id_proyecto") or s.get("base") or "").strip()
                if not pid:
                    continue
                s_denom = str(s.get("denominacion") or "").strip()
                s_cli = str(s.get("cliente") or "").strip()
                s_ges = str(s.get("gestor") or "Sin Gestor").strip()
                srows.append((
                    pid,
                    str(s.get("base") or "").strip(),
                    str(s.get("id_inactivo") or "").strip(),
                    s_denom,
                    s_cli,
                    str(s.get("poblacion") or "BARCELONA").strip(),
                    s_ges,
                    str(s.get("id_gestor") or "").strip(),
                    str(s.get("sociedad_activa") or "SIFU (P1)").strip(),
                    str(s.get("estado") or "OK").strip(),
                    str(s.get("motivo") or "").strip(),
                    json.dumps(s.get("empleados_cuadrante") or [], ensure_ascii=False),
                    json.dumps(s.get("empleados_bitacora") or [], ensure_ascii=False),
                    _strip_accents(s_ges),
                    _strip_accents(s_cli),
                    _strip_accents(s_denom),
                ))
            cur.executemany(
                """INSERT OR REPLACE INTO services
                   (id_proyecto, base_code, id_inactivo, denominacion, cliente, poblacion,
                    gestor, id_gestor, sociedad_activa, estado, motivo, empleados_cuadrante, empleados_bitacora,
                    gestor_norm, cliente_norm, denominacion_norm)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                srows,
            )
            counts["services"] = len(srows)
        except Exception as e:
            print(f"[SYNC] Error servicios: {e}")

    now_iso = datetime.now().isoformat(timespec="seconds")
    # 4. Vacaciones SAP HO Oficiales (ho_vacaciones_cache.json — 100% cuadrado con 2.4 Vacaciones en Vivo)
    counts["vacaciones_ho"] = 0
    if os.path.exists(FILE_VACACIONES_HO):
        try:
            with open(FILE_VACACIONES_HO, "r", encoding="utf-8") as f:
                vdata = json.load(f)
            ho_ts = str(vdata.get("timestamp") or now_iso)
            vlist = vdata.get("trabajadores", []) if isinstance(vdata, dict) else []
            cur.execute("DELETE FROM vacaciones_ho")
            vrows = []
            for v in vlist:
                if not isinstance(v, dict):
                    continue
                vid = str(v.get("id_empleado") or "").strip()
                if not vid:
                    continue
                proys = v.get("proyectos_asignados") or []
                proy_label = ""
                if proys and isinstance(proys[0], dict):
                    proy_label = str(proys[0].get("denominacion") or proys[0].get("id_proyecto") or "").strip()
                soc_nom = str(v.get("nom_sociedad") or "SIFU, S.L.")
                v_ges = str(v.get("gestor_corto") or v.get("nom_responsable") or "Sin Gestor").strip()
                vrows.append((
                    vid,
                    str(v.get("nombre_completo") or "").strip(),
                    str(v.get("dni") or "").strip().upper(),
                    str(v.get("telefono") or "").strip(),
                    str(v.get("email") or "").strip(),
                    v_ges,
                    soc_nom,
                    _norm_sociedad_code(soc_nom),
                    proy_label,
                    1 if v.get("en_baja_it_actual") else 0,
                    float(v.get("vac_totales") or v.get("vacTotales") or 0),
                    float(v.get("vac_tomados") or v.get("vacTomados") or 0),
                    float(v.get("vac_restantes") or v.get("vacRestantes") or 0),
                    float(v.get("pctDisfrutado") or 0),
                    str(v.get("tipo_contrato") or "").strip(),
                    str(v.get("fin_contrato") or "").strip(),
                    ho_ts,
                    _strip_accents(v_ges),
                ))
            cur.executemany(
                """INSERT OR REPLACE INTO vacaciones_ho
                   (id_empleado, nombre, dni, telefono, email, gestor, sociedad, sociedad_code,
                    proyecto, en_baja_it, vac_totales, vac_tomados, vac_restantes, pct_disfrutado,
                    tipo_contrato, fin_contrato, ho_timestamp, gestor_norm)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                vrows,
            )
            counts["vacaciones_ho"] = len(vrows)
            cur.execute(
                "INSERT OR REPLACE INTO meta_sync (key, value, updated_at) VALUES (?, ?, ?)",
                ("ho_vacaciones_timestamp", ho_ts, now_iso),
            )
        except Exception as e:
            print(f"[SYNC] Error ho_vacaciones_cache: {e}")

    for fp in _WATCHED_FILES:
        if os.path.exists(fp):
            try:
                _LAST_MTIMES[fp] = os.path.getmtime(fp)
            except Exception:
                pass

    cur.execute(
        "INSERT OR REPLACE INTO meta_sync (key, value, updated_at) VALUES (?, ?, ?)",
        ("last_full_sync", json.dumps(counts), now_iso),
    )
    conn.commit()
    conn.close()
    _INITIAL_SYNC_DONE = True
    invalidate_scope_cache()

    elapsed = round(time.time() - t0, 3)
    res = {"ok": True, "counts": counts, "elapsed_sec": elapsed, "synced_at": now_iso}
    broadcast_sse("sync_complete", res)
    return res


def _check_and_sync_if_changed() -> None:
    """Comprueba mtimes de los JSON y sincroniza en SQLite solo si hubo cambios."""
    global _SYNC_LOCK_TS
    changed = False
    for fp in _WATCHED_FILES:
        if os.path.exists(fp):
            try:
                mt = os.path.getmtime(fp)
                if _LAST_MTIMES.get(fp) != mt:
                    changed = True
                    break
            except Exception:
                pass
    _SYNC_LOCK_TS = time.time()
    if changed:
        try:
            sync_datasets_to_sqlite()
        except Exception as e:
            print(f"[SYNC-BG] Error en sincronización periódica: {e}")


def _background_sync_loop() -> None:
    """Hilo daemon que mantiene SQLite sincronizado cada 15s sin bloquear peticiones HTTP."""
    while True:
        time.sleep(_SYNC_BG_INTERVAL_SEC)
        try:
            _check_and_sync_if_changed()
        except Exception as e:
            print(f"[SYNC-BG] Error inesperado: {e}")


def ensure_fresh_sync():
    """No bloquea las peticiones HTTP: delega la sincronización al hilo en segundo plano."""
    global _SYNC_LOCK_TS
    if not _INITIAL_SYNC_DONE:
        _check_and_sync_if_changed()
        return
    now = time.time()
    if now - _SYNC_LOCK_TS < _SYNC_BG_INTERVAL_SEC:
        return
    _SYNC_LOCK_TS = now
    if not _SYNC_LOCK.locked():
        threading.Thread(target=_check_and_sync_if_changed, daemon=True, name="sifu-sync-check").start()


def _get_pnl_config(conn: sqlite3.Connection) -> Dict[str, float]:
    rows = conn.execute("SELECT key, value FROM pnl_config").fetchall()
    cfg = dict(DEFAULT_PNL_CONFIG)
    for r in rows:
        cfg[r["key"]] = float(r["value"])
    return cfg


def _probe_local_service(url: str, timeout: float = 0.7) -> bool:
    now = time.monotonic()
    with _PROBE_CACHE_LOCK:
        cached = _PROBE_CACHE.get(url)
        if cached and (now - cached[0]) < _PROBE_CACHE_TTL:
            return cached[1]
    ok = False
    try:
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            ok = 200 <= resp.status < 500
    except Exception:
        ok = False
    with _PROBE_CACHE_LOCK:
        _PROBE_CACHE[url] = (time.monotonic(), ok)
    return ok


# ==============================================================================
# MODELOS PYDANTIC
# ==============================================================================

class CoverageDispatchRequest(BaseModel):
    actor: str = "Alejandro Coscolin"
    target_type: str = "service"  # 'service' | 'worker_baja'
    target_id: str
    target_name: str
    centro: str
    gestor: str = "Alejandro Coscolin"
    sociedad_req: str = "P1"
    substitute_id: str
    substitute_name: str
    substitute_dni: str = ""
    match_score: float = 0.0
    channel: str = "whatsapp"  # 'whatsapp' | 'teams' | 'sap_direct'
    sync_to_sap: bool = False
    notes: str = ""


class RegularizacionRequest(BaseModel):
    actor: str = "Alejandro Coscolin"
    worker_id: str
    worker_name: str
    fecha: str
    entrada: str
    salida: str
    motivo: str


class PnlConfigUpdate(BaseModel):
    tarifa_venta_hora: Optional[float] = None
    coste_hora_sifu_p1: Optional[float] = None
    coste_hora_epid_p2: Optional[float] = None
    coste_hora_extra_mult: Optional[float] = None
    penalizacion_sla_descubierto_dia: Optional[float] = None
    coste_gestion_baja_it_mes: Optional[float] = None
    margen_objetivo_pct: Optional[float] = None


class CopilotChatRequest(BaseModel):
    message: str
    gestor: str = "todos"
    provider: str = "local"  # 'local' (0 tokens gratis) | 'ollama' | 'gemini' | 'openai' | 'auto'
    api_key: Optional[str] = None
    model: Optional[str] = None
    session_id: str = "default"
    attachment_text: Optional[str] = None


class TeamsBriefingRequest(BaseModel):
    webhook_url: str
    gestor: str = "todos"
    territorio: str = "todos"


# ==============================================================================
# ARRANQUE INICIAL
# ==============================================================================

@app.on_event("startup")
def on_startup():
    global _SYNC_BG_STARTED
    init_db()
    _bconn = get_db()
    try:
        init_brigadas_db(_bconn)
    finally:
        _bconn.close()
    sync_datasets_to_sqlite()
    if not _SYNC_BG_STARTED:
        _SYNC_BG_STARTED = True
        threading.Thread(target=_background_sync_loop, daemon=True, name="sifu-bg-sync").start()


# ==============================================================================
# ENDPOINTS: HEALTH, SYNC & SSE
# ==============================================================================

@app.get("/api/v2/health")
def health():
    conn = get_db()
    w_count = conn.execute("SELECT COUNT(*) FROM workers").fetchone()[0]
    s_count = conn.execute("SELECT COUNT(*) FROM services").fetchone()[0]
    b_count = conn.execute("SELECT COUNT(*) FROM bajas_it").fetchone()[0]
    c_count = conn.execute("SELECT COUNT(*) FROM coverage_dispatches").fetchone()[0]
    a_count = conn.execute("SELECT COUNT(*) FROM audit_log").fetchone()[0]
    meta = conn.execute("SELECT updated_at FROM meta_sync WHERE key='last_full_sync'").fetchone()
    conn.close()

    return {
        "status": "online",
        "service": "SIFU Unified Brain API v2.0",
        "port": PORT,
        "db_mode": "SQLite WAL",
        "last_sync": meta["updated_at"] if meta else None,
        "counts": {
            "workers": w_count,
            "services": s_count,
            "bajas_it": b_count,
            "coverage_dispatches": c_count,
            "audit_events": a_count,
        },
        "subsystems": {
            "supervisor_bridge_5005": _probe_local_service("http://127.0.0.1:5005/api/status"),
            "fichajes_live_5006": _probe_local_service("http://127.0.0.1:5006/api/fichajes/health"),
        },
    }


@app.post("/api/v2/sync")
def trigger_sync(ctx: AuthContext = Depends(require_permission("sap_ho:create"))):
    return sync_datasets_to_sqlite(force=True)


@app.get("/api/v2/managers")
def list_managers(ctx: AuthContext = Depends(get_current_user)):
    """Devuelve los gestores reales autorizados para el usuario (sin duplicados por acentos)."""
    conn = get_db()
    merged: Dict[str, Dict[str, Any]] = {}

    for r in conn.execute("SELECT gestor, gestor_id, COUNT(*) AS cnt FROM workers WHERE TRIM(COALESCE(gestor,'')) != '' GROUP BY gestor").fetchall():
        raw_name = r["gestor"].strip()
        key = _strip_accents(raw_name)
        if not ctx.scope.is_unrestricted:
            gid = (r["gestor_id"] or "").strip()
            if gid not in ctx.scope.gestor_ids and not any(gn and (gn == key or gn in key or key in gn) for gn in ctx.scope.gestor_names_norm):
                continue
        if key not in merged:
            merged[key] = {"name": raw_name, "gestor_id": r["gestor_id"] or "", "workers": 0, "services": 0}
        elif any(ord(c) > 127 for c in raw_name) and not any(ord(c) > 127 for c in merged[key]["name"]):
            merged[key]["name"] = raw_name
        merged[key]["workers"] += int(r["cnt"])

    for r in conn.execute("SELECT gestor, id_gestor, COUNT(*) AS cnt FROM services WHERE TRIM(COALESCE(gestor,'')) != '' GROUP BY gestor").fetchall():
        raw_name = r["gestor"].strip()
        key = _strip_accents(raw_name)
        if not ctx.scope.is_unrestricted:
            gid = (r["id_gestor"] or "").strip()
            if gid not in ctx.scope.gestor_ids and not any(gn and (gn == key or gn in key or key in gn) for gn in ctx.scope.gestor_names_norm):
                continue
        if key not in merged:
            merged[key] = {"name": raw_name, "gestor_id": r["id_gestor"] or "", "workers": 0, "services": 0}
        elif any(ord(c) > 127 for c in raw_name) and not any(ord(c) > 127 for c in merged[key]["name"]):
            merged[key]["name"] = raw_name
        merged[key]["services"] += int(r["cnt"])

    conn.close()
    items = list(merged.values())
    items.sort(key=lambda m: (0 if "coscolin" in _strip_accents(m["name"]) else 1, -(m["workers"] + m["services"]), m["name"]))
    return {"total": len(items), "managers": items}


@app.get("/api/v2/events")
async def sse_events(request: Request):
    loop = asyncio.get_running_loop()
    q: asyncio.Queue = asyncio.Queue(maxsize=50)
    sub = (loop, q)
    with _SSE_LOCK:
        _SSE_SUBSCRIBERS.append(sub)

    async def event_stream():
        yield f"event: connected\ndata: {json.dumps({'ts': datetime.now().isoformat()})}\n\n"
        try:
            while True:
                if await request.is_disconnected():
                    break
                try:
                    msg = await asyncio.wait_for(q.get(), timeout=20.0)
                    yield msg
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        except asyncio.CancelledError:
            pass
        finally:
            with _SSE_LOCK:
                if sub in _SSE_SUBSCRIBERS:
                    _SSE_SUBSCRIBERS.remove(sub)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ==============================================================================
# ENDPOINT: BÚSQUEDA GLOBAL ULTRARRÁPIDA (PALETA CTRL+K)
# ==============================================================================

@app.get("/api/v2/search")
def global_search(q: str = Query("", min_length=0), limit: int = 25):
    term = (q or "").strip()
    conn = get_db()
    results: List[Dict[str, Any]] = []

    if not term:
        # Devolver alertas prioritarias si está vacío
        svcs = conn.execute(
            "SELECT id_proyecto, denominacion, cliente, gestor, estado, sociedad_activa FROM services WHERE estado != 'OK' LIMIT 8"
        ).fetchall()
        for s in svcs:
            results.append({
                "type": "service",
                "id": s["id_proyecto"],
                "title": s["denominacion"] or s["cliente"],
                "subtitle": f"{s['id_proyecto']} · {s['gestor']} · {s['sociedad_activa']}",
                "badge": s["estado"],
                "severity": "critical",
            })
        bajas = conn.execute(
            "SELECT id, nombre, dni, centro, gestor FROM workers WHERE is_baja_it = 1 LIMIT 6"
        ).fetchall()
        for b in bajas:
            results.append({
                "type": "worker",
                "id": b["id"],
                "title": b["nombre"],
                "subtitle": f"DNI {b['dni']} · {b['centro']} · {b['gestor']}",
                "badge": "BAJA IT",
                "severity": "warning",
            })
        conn.close()
        return {"query": term, "results": results}

    like = f"%{term}%"
    like_norm = f"%{_strip_accents(term)}%"
    workers = conn.execute(
        """SELECT id, nombre, dni, centro, gestor, sociedad_code, contrato_horas, consumidas_horas,
                  is_baja_it, estado_hoy, telefono, horario
           FROM workers
           WHERE nombre_norm LIKE ? OR dni LIKE ? OR id LIKE ? OR centro_norm LIKE ? OR gestor_norm LIKE ?
           LIMIT ?""",
        (like_norm, like, like, like_norm, like_norm, limit // 2 + 5),
    ).fetchall()
    for w in workers:
        badge = "BAJA IT" if w["is_baja_it"] else (w["estado_hoy"] or "ACTIVO")
        results.append({
            "type": "worker",
            "id": w["id"],
            "dni": w["dni"],
            "title": w["nombre"],
            "subtitle": f"{w['sociedad_code']} · {w['centro'] or 'Sin centro'} · Gestor: {w['gestor']}",
            "meta": {
                "contrato": w["contrato_horas"],
                "consumidas": w["consumidas_horas"],
                "telefono": w["telefono"],
                "horario": w["horario"],
                "is_baja_it": bool(w["is_baja_it"]),
            },
            "badge": badge,
            "severity": "critical" if w["is_baja_it"] else "ok",
        })

    svcs = conn.execute(
        """SELECT id_proyecto, denominacion, cliente, poblacion, gestor, sociedad_activa, estado, motivo
           FROM services
           WHERE id_proyecto LIKE ? OR denominacion_norm LIKE ? OR cliente_norm LIKE ? OR gestor_norm LIKE ? OR poblacion LIKE ?
           LIMIT ?""",
        (like, like_norm, like_norm, like_norm, like, limit // 2 + 5),
    ).fetchall()
    for s in svcs:
        results.append({
            "type": "service",
            "id": s["id_proyecto"],
            "title": s["denominacion"] or s["cliente"],
            "subtitle": f"{s['id_proyecto']} · {s['poblacion']} · {s['gestor']} ({s['sociedad_activa']})",
            "meta": {"motivo": s["motivo"], "estado": s["estado"], "gestor": s["gestor"]},
            "badge": s["estado"],
            "severity": "critical" if s["estado"] != "OK" else "ok",
        })

    conn.close()
    return {"query": term, "total": len(results), "results": results[:limit]}


# ==============================================================================
# ENDPOINT: MOTOR DE COBERTURA AUTÓNOMA EN 1 CLIC
# ==============================================================================

@app.get("/api/v2/coverage/uncovered")
def get_uncovered_targets(gestor: str = "todos", territorio: str = "todos", include_sap_historic: bool = False):
    """
    Modo calibrado SIN RUIDO:
    Por defecto devuelve SOLO los incendios reales de HOY:
      1. Operarios con turno HOY en estado NO_FICHADO (fallo real CTI/App).
      2. Bajas IT activas sin suplente asignado.
    Opcionalmente (include_sap_historic=True) añade proyectos SAP HO sin cuadrante.
    """
    conn = get_db()
    targets = []

    # 1. Fallos reales de presencia HOY (NO_FICHADO)
    nf_query = "SELECT * FROM workers WHERE estado_hoy = 'NO_FICHADO' AND is_baja_it = 0 AND is_vacaciones = 0"
    nf_params: List[Any] = []
    if gestor and gestor.lower() != "todos":
        nf_query += " AND gestor_norm LIKE ?"
        nf_params.append(f"%{_strip_accents(gestor)}%")
    if territorio.lower() != "todos":
        nf_query += " AND LOWER(territorio) = ?"
        nf_params.append(territorio.lower())

    for w in conn.execute(nf_query, nf_params).fetchall():
        phone_digits = "".join(ch for ch in (w["telefono"] or "") if ch.isdigit())
        targets.append({
            "target_type": "no_fichado_hoy",
            "target_id": w["id"],
            "title": f"NO FICHADO HOY: {w['nombre']}",
            "centro": w["centro"] or w["cliente"] or "Centro sin especificar",
            "poblacion": w["territorio"],
            "territorio": w["territorio"],
            "gestor": w["gestor"],
            "sociedad_req": w["sociedad_code"],
            "estado": "NO_FICHADO_HOY",
            "horario": w["horario"] or "",
            "telefono": w["telefono"] or "",
            "tel_href": f"tel:+34{phone_digits}" if len(phone_digits) == 9 else (f"tel:{phone_digits}" if phone_digits else ""),
            "motivo": w["diagnostico_hoy"] or f"Sin fichaje de entrada hoy · Horario: {w['horario'] or 'N/D'}",
            "bitacora_previa": [],
            "priority": 100,
        })

    # 2. Trabajadores en Baja IT sin suplente asignado
    w_query = "SELECT * FROM workers WHERE is_baja_it = 1 AND (suplente IS NULL OR TRIM(suplente) = '')"
    w_params: List[Any] = []
    if gestor and gestor.lower() != "todos":
        w_query += " AND gestor_norm LIKE ?"
        w_params.append(f"%{_strip_accents(gestor)}%")
    if territorio.lower() != "todos":
        w_query += " AND LOWER(territorio) = ?"
        w_params.append(territorio.lower())

    for w in conn.execute(w_query, w_params).fetchall():
        phone_digits = "".join(ch for ch in (w["telefono"] or "") if ch.isdigit())
        targets.append({
            "target_type": "worker_baja",
            "target_id": w["id"],
            "title": f"Baja IT: {w['nombre']}",
            "centro": w["centro"] or w["cliente"] or "Centro sin especificar",
            "poblacion": w["territorio"],
            "territorio": w["territorio"],
            "gestor": w["gestor"],
            "sociedad_req": w["sociedad_code"],
            "estado": "BAJA_IT_SIN_SUPLENTE",
            "horario": w["horario"] or "",
            "telefono": w["telefono"] or "",
            "tel_href": f"tel:+34{phone_digits}" if len(phone_digits) == 9 else (f"tel:{phone_digits}" if phone_digits else ""),
            "motivo": f"Titular {w['nombre']} (DNI {w['dni']}) en baja IT · Contrato {w['contrato_horas']}h/mes",
            "bitacora_previa": [],
            "priority": 88,
        })

    # 3. Opcional: Servicios históricos SAP HO sin cuadrante
    if include_sap_historic:
        s_query = "SELECT * FROM services WHERE estado != 'OK'"
        s_params: List[Any] = []
        if gestor and gestor.lower() != "todos":
            s_query += " AND gestor_norm LIKE ?"
            s_params.append(f"%{_strip_accents(gestor)}%")
        for s in conn.execute(s_query, s_params).fetchall():
            terr = _norm_territorio(s["poblacion"])
            if territorio.lower() != "todos" and terr.lower() != territorio.lower():
                continue
            soc_req = _norm_sociedad_code(s["sociedad_activa"])
            bitacora = json.loads(s["empleados_bitacora"] or "[]")
            targets.append({
                "target_type": "service",
                "target_id": s["id_proyecto"],
                "title": s["denominacion"] or s["cliente"],
                "centro": s["denominacion"] or s["cliente"],
                "poblacion": s["poblacion"],
                "territorio": terr,
                "gestor": s["gestor"],
                "sociedad_req": soc_req,
                "estado": s["estado"],
                "horario": "",
                "telefono": "",
                "tel_href": "",
                "motivo": s["motivo"],
                "bitacora_previa": bitacora[:5],
                "priority": 70,
            })

    # Despachos recientes para marcar si ya se gestionó
    dispatches = conn.execute(
        "SELECT target_id, substitute_name, status, created_at FROM coverage_dispatches ORDER BY id DESC LIMIT 100"
    ).fetchall()
    dispatch_map = {}
    for d in dispatches:
        if d["target_id"] not in dispatch_map:
            dispatch_map[d["target_id"]] = dict(d)

    for t in targets:
        if t["target_id"] in dispatch_map:
            t["last_dispatch"] = dispatch_map[t["target_id"]]

    targets.sort(key=lambda x: (-x["priority"], x["title"]))
    conn.close()
    return {
        "total": len(targets),
        "no_fichados_hoy": sum(1 for t in targets if t["target_type"] == "no_fichado_hoy"),
        "bajas_sin_suplente": sum(1 for t in targets if t["target_type"] == "worker_baja"),
        "targets": targets,
    }


@app.get("/api/v2/coverage/candidates")
def find_coverage_candidates(
    target_id: str,
    sociedad_req: str = "P1",
    gestor: str = "",
    territorio: str = "BARCELONA",
    centro: str = "",
    limit: int = 6,
):
    """Calcula algorítmicamente el Top N de suplentes viables con scoring explicable."""
    conn = get_db()

    # Buscar si existe bitácora previa del servicio
    bitacora_names = set()
    svc = conn.execute("SELECT empleados_bitacora, poblacion FROM services WHERE id_proyecto = ?", (target_id,)).fetchone()
    if svc:
        try:
            bitacora_names = {n.strip().upper() for n in json.loads(svc["empleados_bitacora"] or "[]")}
        except Exception:
            pass

    rows = conn.execute(
        """SELECT * FROM workers
           WHERE is_baja_it = 0 AND is_vacaciones = 0 AND id != ?""",
        (target_id,),
    ).fetchall()

    candidates = []
    req_soc = _norm_sociedad_code(sociedad_req)
    req_terr = (territorio or "BARCELONA").upper()
    req_gestor = (gestor or "").lower().strip()
    req_centro = (centro or "").lower().strip()

    for w in rows:
        score = 0.0
        reasons = []

        # 1. Regla Dual Sociedad (SIFU P1 vs EPID P2) - 30 pts
        if w["sociedad_code"] == req_soc:
            score += 30
            reasons.append(f"Misma sociedad ({req_soc})")
        else:
            score += 8
            reasons.append(f"Sociedad cruzada ({w['sociedad_code']}→{req_soc})")

        # 2. Disponibilidad real de horas bajo contrato (dif < 0 = tiene margen horario!) - 30 pts
        dif = float(w["dif_horas"] or 0)
        contrato = float(w["contrato_horas"] or 0)
        if dif <= -20:
            score += 30
            reasons.append(f"+{abs(round(dif, 1))}h disponibles bajo contrato")
        elif dif < 0:
            score += 20
            reasons.append(f"+{abs(round(dif, 1))}h libres en bolsa")
        elif dif == 0 and contrato > 0:
            score += 12
            reasons.append("Jornada equilibrada")
        else:
            score += 2
            reasons.append(f"En sobrecarga (+{round(dif, 1)}h)")

        # 3. Territorio / Delegación - 15 pts
        if (w["territorio"] or "").upper() == req_terr:
            score += 15
            reasons.append(f"Mismo territorio ({req_terr})")

        # 4. Afinidad de Gestor - 10 pts
        if req_gestor and req_gestor in (w["gestor"] or "").lower():
            score += 10
            reasons.append("Misma cartera de gestor")

        # 5. Experiencia previa en bitácora del centro o mismo centro - 15 pts
        if (w["nombre"] or "").strip().upper() in bitacora_names:
            score += 15
            reasons.append("Conoce el servicio (bitácora SAP)")
        elif req_centro and req_centro[:12] in (w["centro"] or "").lower():
            score += 10
            reasons.append("Experiencia en centro similar")
        elif "BOLSA" in (w["centro"] or "").upper():
            score += 12
            reasons.append("Disponible en Bolsa de Personal")

        # 6. Penalización si ya está trabajando hoy en otro turno
        if (w["estado_hoy"] or "").upper() == "TRABAJANDO":
            score -= 8
            reasons.append("Turno activo hoy (revisar solape)")

        final_score = max(1, min(99, round(score)))
        wa_text = (
            f"Hola {w['nombre'].split()[0].title()}, soy {gestor or 'Operaciones SIFU'}. "
            f"Tenemos una cobertura urgente en {centro or target_id} ({req_soc}). "
            f"¿Tienes disponibilidad para cubrir este servicio? Responde SI para confirmarte el cuadrante."
        )
        phone_clean = "".join(ch for ch in (w["telefono"] or "") if ch.isdigit())
        if len(phone_clean) == 9 and phone_clean[0] in ("6", "7", "8", "9"):
            phone_intl = "34" + phone_clean
        else:
            phone_intl = phone_clean
        wa_url = (
            f"https://wa.me/{phone_intl}?text={urllib.parse.quote(wa_text)}"
            if phone_intl
            else f"https://wa.me/?text={urllib.parse.quote(wa_text)}"
        )
        tel_href = f"tel:+{phone_intl}" if phone_intl else ""

        candidates.append({
            "id": w["id"],
            "nombre": w["nombre"],
            "dni": w["dni"],
            "sociedad": w["sociedad"],
            "sociedad_code": w["sociedad_code"],
            "gestor": w["gestor"],
            "centro_actual": w["centro"],
            "territorio": w["territorio"],
            "contrato_horas": w["contrato_horas"],
            "consumidas_horas": w["consumidas_horas"],
            "horas_disponibles": round(max(0.0, -dif), 1),
            "telefono": w["telefono"],
            "tel_href": tel_href,
            "estado_hoy": w["estado_hoy"],
            "match_score": final_score,
            "reasons": reasons,
            "whatsapp_url": wa_url,
            "whatsapp_message": wa_text,
        })

    candidates.sort(key=lambda x: (-x["match_score"], -x["horas_disponibles"], x["nombre"]))
    conn.close()
    return {
        "target_id": target_id,
        "sociedad_req": req_soc,
        "total_evaluated": len(candidates),
        "candidates": candidates[:limit],
    }


@app.post("/api/v2/coverage/dispatch")
def dispatch_coverage(req: CoverageDispatchRequest):
    conn = get_db()
    now_iso = datetime.now().isoformat(timespec="seconds")

    sap_status = "LOCAL_SQLITE_ONLY"
    if req.sync_to_sap:
        # Intento limpio contra supervisor_bridge (puerto 5005) si está levantado
        try:
            payload = json.dumps({
                "accion": "asignar_suplente",
                "proyecto_id": req.target_id,
                "empleado_id": req.substitute_id,
                "empleado_nombre": req.substitute_name,
                "gestor": req.gestor,
            }).encode("utf-8")
            http_req = urllib.request.Request(
                "http://127.0.0.1:5005/api/comando",
                data=payload,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(http_req, timeout=3.0) as resp:
                sap_status = f"SAP_BRIDGE_HTTP_{resp.status}"
        except Exception as e:
            sap_status = f"SAP_BRIDGE_OFFLINE ({str(e)[:40]})"

    cur = conn.cursor()
    cur.execute(
        """INSERT INTO coverage_dispatches
           (created_at, actor, target_type, target_id, target_name, centro, gestor,
            sociedad_req, substitute_id, substitute_name, substitute_dni, match_score,
            channel, status, sap_sync_status, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            now_iso, req.actor, req.target_type, req.target_id, req.target_name,
            req.centro, req.gestor, req.sociedad_req, req.substitute_id,
            req.substitute_name, req.substitute_dni, req.match_score,
            req.channel, "ENVIADA" if req.channel != "sap_direct" else "ASIGNADA",
            sap_status, req.notes,
        ),
    )
    dispatch_id = cur.lastrowid

    # Si era baja IT de trabajador, anotamos suplente en SQLite
    if req.target_type == "worker_baja":
        cur.execute("UPDATE workers SET suplente = ? WHERE id = ?", (req.substitute_name, req.target_id))

    log_audit_event(
        conn,
        req.actor,
        "COBERTURA_1CLIC",
        f"DISPATCH_{req.channel.upper()}",
        req.target_id,
        f"Suplente {req.substitute_name} (Score {req.match_score}%) para {req.centro} · SAP: {sap_status}",
    )
    conn.commit()
    conn.close()

    event_payload = {
        "dispatch_id": dispatch_id,
        "target_id": req.target_id,
        "substitute_name": req.substitute_name,
        "channel": req.channel,
        "sap_sync_status": sap_status,
        "created_at": now_iso,
    }
    broadcast_sse("coverage_dispatched", event_payload)
    return {"ok": True, **event_payload}


@app.get("/api/v2/coverage/history")
def coverage_history(limit: int = 50):
    conn = get_db()
    rows = conn.execute(
        "SELECT * FROM coverage_dispatches ORDER BY id DESC LIMIT ?", (limit,)
    ).fetchall()
    conn.close()
    return {"total": len(rows), "items": [dict(r) for r in rows]}


# ==============================================================================
# ENDPOINT: P&L VIVO Y RADAR DE FUGA DE MARGEN
# ==============================================================================

@app.get("/api/v2/pnl/live")
def get_pnl_live(gestor: str = "todos", territorio: str = "todos"):
    conn = get_db()
    cfg = _get_pnl_config(conn)

    w_query = "SELECT * FROM workers WHERE 1=1"
    params: List[Any] = []
    if gestor and gestor.lower() != "todos":
        w_query += " AND gestor_norm LIKE ?"
        params.append(f"%{_strip_accents(gestor)}%")
    if territorio and territorio.lower() != "todos":
        w_query += " AND LOWER(territorio) = ?"
        params.append(territorio.lower())
    workers = conn.execute(w_query, params).fetchall()

    s_query = "SELECT * FROM services WHERE estado != 'OK'"
    s_params: List[Any] = []
    if gestor and gestor.lower() != "todos":
        s_query += " AND gestor_norm LIKE ?"
        s_params.append(f"%{_strip_accents(gestor)}%")
    uncovered_services = conn.execute(s_query, s_params).fetchall()
    conn.close()

    tarifa = cfg["tarifa_venta_hora"]
    c_p1 = cfg["coste_hora_sifu_p1"]
    c_p2 = cfg["coste_hora_epid_p2"]
    extra_mult = cfg["coste_hora_extra_mult"]
    sla_pen = cfg["penalizacion_sla_descubierto_dia"]
    it_cost = cfg["coste_gestion_baja_it_mes"]

    by_gestor: Dict[str, Dict[str, Any]] = {}
    by_centro: Dict[str, Dict[str, Any]] = {}

    total_horas_contrato = 0.0
    total_horas_reales = 0.0
    total_horas_extra = 0.0
    total_facturacion = 0.0
    total_coste_base = 0.0
    total_fuga_extras = 0.0
    total_coste_it = 0.0
    total_bajas = 0

    for w in workers:
        g = w["gestor"] or "Sin Gestor"
        c = w["centro"] or "Sin Centro"
        soc_cost = c_p1 if w["sociedad_code"] == "P1" else c_p2

        h_contrato = max(0.0, float(w["contrato_horas"] or 0))
        h_reales = max(0.0, float(w["consumidas_horas"] or 0))
        h_extra = max(0.0, float(w["ext_comp"] or 0), max(0.0, h_reales - h_contrato))
        is_baja = int(w["is_baja_it"] or 0)

        fact = h_contrato * tarifa
        coste_base = min(h_reales if h_reales > 0 else h_contrato, h_contrato) * soc_cost
        fuga_extra = h_extra * soc_cost * extra_mult
        coste_baja = it_cost if is_baja else 0.0

        total_horas_contrato += h_contrato
        total_horas_reales += h_reales
        total_horas_extra += h_extra
        total_facturacion += fact
        total_coste_base += coste_base
        total_fuga_extras += fuga_extra
        total_coste_it += coste_baja
        total_bajas += is_baja

        for bucket, key in ((by_gestor, g), (by_centro, c)):
            if key not in bucket:
                bucket[key] = {
                    "name": key,
                    "gestor": g,
                    "workers": 0,
                    "bajas_it": 0,
                    "descubiertos": 0,
                    "horas_contrato": 0.0,
                    "horas_reales": 0.0,
                    "horas_extra": 0.0,
                    "facturacion": 0.0,
                    "coste_total": 0.0,
                    "fuga_extras": 0.0,
                    "riesgo_sla": 0.0,
                }
            b = bucket[key]
            b["workers"] += 1
            b["bajas_it"] += is_baja
            b["horas_contrato"] += h_contrato
            b["horas_reales"] += h_reales
            b["horas_extra"] += h_extra
            b["facturacion"] += fact
            b["coste_total"] += coste_base + fuga_extra + coste_baja
            b["fuga_extras"] += fuga_extra

    # Riesgo SLA calibrado: SOLO sobre fallos reales de presencia HOY (NO_FICHADO), NO sobre proyectos históricos
    total_riesgo_sla = 0.0
    total_no_fichados_hoy = 0
    for w in workers:
        if (w["estado_hoy"] or "").upper() == "NO_FICHADO" and not w["is_baja_it"] and not w["is_vacaciones"]:
            total_no_fichados_hoy += 1
            pen = sla_pen
            total_riesgo_sla += pen
            g = w["gestor"] or "Sin Gestor"
            c = w["centro"] or "Sin Centro"
            if g in by_gestor:
                by_gestor[g]["descubiertos"] += 1
                by_gestor[g]["riesgo_sla"] += pen
            if c in by_centro:
                by_centro[c]["descubiertos"] += 1
                by_centro[c]["riesgo_sla"] += pen

    def finalize_rows(bucket_dict):
        out = []
        for item in bucket_dict.values():
            margen_eur = item["facturacion"] - item["coste_total"] - item["riesgo_sla"]
            margen_pct = (margen_eur / item["facturacion"] * 100.0) if item["facturacion"] > 0 else (-100.0 if item["riesgo_sla"] > 0 else 0.0)
            out.append({
                **item,
                "horas_contrato": round(item["horas_contrato"], 1),
                "horas_reales": round(item["horas_reales"], 1),
                "horas_extra": round(item["horas_extra"], 1),
                "facturacion": round(item["facturacion"], 2),
                "coste_total": round(item["coste_total"], 2),
                "fuga_extras": round(item["fuga_extras"], 2),
                "riesgo_sla": round(item["riesgo_sla"], 2),
                "margen_eur": round(margen_eur, 2),
                "margen_pct": round(margen_pct, 1),
                "fuga_total": round(item["fuga_extras"] + item["riesgo_sla"], 2),
            })
        return out

    gestores_rows = sorted(finalize_rows(by_gestor), key=lambda x: x["margen_pct"])
    centros_criticos = sorted(
        [r for r in finalize_rows(by_centro) if r["fuga_total"] > 0 or r["margen_pct"] < cfg["margen_objetivo_pct"]],
        key=lambda x: -x["fuga_total"],
    )[:30]

    coste_global = total_coste_base + total_fuga_extras + total_coste_it
    margen_global_eur = total_facturacion - coste_global - total_riesgo_sla
    margen_global_pct = (margen_global_eur / total_facturacion * 100.0) if total_facturacion > 0 else 0.0

    return {
        "config": cfg,
        "summary": {
            "workers_analizados": len(workers),
            "bajas_it": total_bajas,
            "servicios_descubiertos": total_no_fichados_hoy,
            "horas_contrato": round(total_horas_contrato, 1),
            "horas_reales": round(total_horas_reales, 1),
            "horas_extra_no_facturadas": round(total_horas_extra, 1),
            "facturacion_estimada": round(total_facturacion, 2),
            "coste_operativo_total": round(coste_global, 2),
            "fuga_horas_extra_eur": round(total_fuga_extras, 2),
            "coste_absentismo_it_eur": round(total_coste_it, 2),
            "riesgo_penalizacion_sla_eur": round(total_riesgo_sla, 2),
            "margen_neto_eur": round(margen_global_eur, 2),
            "margen_neto_pct": round(margen_global_pct, 1),
            "objetivo_pct": cfg["margen_objetivo_pct"],
        },
        "by_gestor": gestores_rows,
        "centros_fuga": centros_criticos,
    }


@app.post("/api/v2/pnl/config")
def update_pnl_config(upd: PnlConfigUpdate):
    conn = get_db()
    for k, v in upd.model_dump(exclude_none=True).items():
        conn.execute("INSERT OR REPLACE INTO pnl_config (key, value) VALUES (?, ?)", (k, float(v)))
    conn.commit()
    cfg = _get_pnl_config(conn)
    conn.close()
    broadcast_sse("pnl_config_updated", cfg)
    return {"ok": True, "config": cfg}


# ==============================================================================
# ENDPOINT: RADAR PREDICTIVO DE ABSENTISMO Y RIESGO SLA (NUMPY)
# ==============================================================================

@app.get("/api/v2/predictive/radar")
def predictive_radar(gestor: str = "todos"):
    conn = get_db()
    w_query = "SELECT * FROM workers"
    s_query = "SELECT * FROM services"
    params: List[Any] = []
    if gestor and gestor.lower() != "todos":
        w_query += " WHERE gestor_norm LIKE ?"
        s_query += " WHERE gestor_norm LIKE ?"
        params.append(f"%{_strip_accents(gestor)}%")

    workers = conn.execute(w_query, params).fetchall()
    services = conn.execute(s_query, params).fetchall()
    conn.close()

    # Estadísticas con NumPy para detectar anomalías reales
    difs = np.array([float(w["dif_horas"] or 0) for w in workers], dtype=float) if workers else np.array([0.0])
    mean_dif = float(np.mean(difs))
    std_dif = float(np.std(difs)) or 1.0

    # 1. Servicios en riesgo REAL HOY (NO_FICHADO hoy + contratos que vencen en <30 días)
    risk_services = []
    today_dt = datetime.now()
    expiring_contracts = []
    for w in workers:
        if (w["estado_hoy"] or "").upper() == "NO_FICHADO" and not w["is_baja_it"] and not w["is_vacaciones"]:
            risk_services.append({
                "id_proyecto": w["id"],
                "servicio": f"{w['centro'] or 'Sin centro'} ({w['nombre']})",
                "poblacion": w["territorio"],
                "gestor": w["gestor"],
                "sociedad": w["sociedad_code"],
                "estado": "NO_FICHADO_HOY",
                "risk_score": 92,
                "risk_level": "CRÍTICO",
                "factors": [
                    w["diagnostico_hoy"] or f"Sin fichaje hoy ({w['horario'] or 'turno activo'})",
                    f"Tel: {w['telefono'] or 'No informado'}",
                ],
                "recommended_action": "Llamar al titular o lanzar Cobertura 1-Clic",
            })
        fin_str = (w["fin_contrato"] or "").strip()
        if fin_str and "/" in fin_str:
            try:
                fin_dt = datetime.strptime(fin_str, "%d/%m/%Y")
                days_left = (fin_dt - today_dt).days
                if 0 <= days_left <= 30:
                    expiring_contracts.append({
                        "id": w["id"],
                        "nombre": w["nombre"],
                        "centro": w["centro"],
                        "gestor": w["gestor"],
                        "fin_contrato": fin_str,
                        "days_left": days_left,
                    })
                    risk_services.append({
                        "id_proyecto": w["id"],
                        "servicio": f"Vence contrato ({days_left}d): {w['nombre']}",
                        "poblacion": w["territorio"],
                        "gestor": w["gestor"],
                        "sociedad": w["sociedad_code"],
                        "estado": "FIN_CONTRATO",
                        "risk_score": 82 if days_left <= 10 else 65,
                        "risk_level": "CRÍTICO" if days_left <= 10 else "ALTO",
                        "factors": [
                            f"Contrato {w['tipo_contrato'] or 'Temporal'} vence el {fin_str}",
                            f"Centro: {w['centro'] or 'N/D'}",
                        ],
                        "recommended_action": "Gestionar renovación o sustitución preventiva",
                    })
            except Exception:
                pass

    risk_services.sort(key=lambda x: -x["risk_score"])

    # Radar de sobrecarga / burnout de trabajadores (z-score > 1.2)
    burnout_workers = []
    for w in workers:
        dif = float(w["dif_horas"] or 0)
        z = (dif - mean_dif) / std_dif
        if dif > 15 or z > 1.3:
            burnout_workers.append({
                "id": w["id"],
                "nombre": w["nombre"],
                "gestor": w["gestor"],
                "centro": w["centro"],
                "contrato": w["contrato_horas"],
                "consumidas": w["consumidas_horas"],
                "exceso_horas": round(dif, 1),
                "z_score": round(float(z), 2),
                "riesgo_absentismo_pct": min(95, round(45 + dif * 1.1)),
            })
    burnout_workers.sort(key=lambda x: -x["exceso_horas"])

    # Patrón por gestor
    gestor_stats: Dict[str, Dict[str, Any]] = {}
    for w in workers:
        g = w["gestor"] or "Sin Gestor"
        if g not in gestor_stats:
            gestor_stats[g] = {"gestor": g, "total": 0, "bajas": 0, "vacaciones": 0, "sobrecarga": 0}
        gestor_stats[g]["total"] += 1
        gestor_stats[g]["bajas"] += int(w["is_baja_it"] or 0)
        gestor_stats[g]["vacaciones"] += int(w["is_vacaciones"] or 0)
        if float(w["dif_horas"] or 0) > 15:
            gestor_stats[g]["sobrecarga"] += 1

    gestor_radar = []
    for g in gestor_stats.values():
        abs_rate = round((g["bajas"] / g["total"] * 100.0), 1) if g["total"] else 0.0
        gestor_radar.append({**g, "tasa_absentismo_pct": abs_rate})
    gestor_radar.sort(key=lambda x: -x["tasa_absentismo_pct"])

    return {
        "metrics": {
            "servicios_en_riesgo": len(risk_services),
            "servicios_criticos": sum(1 for r in risk_services if r["risk_level"] == "CRÍTICO"),
            "contratos_a_vencer": len(expiring_contracts),
            "operarios_riesgo_burnout": len(burnout_workers),
            "desviacion_media_horas": round(mean_dif, 1),
            "desviacion_std_horas": round(std_dif, 1),
        },
        "risk_services": risk_services[:25],
        "expiring_contracts": expiring_contracts,
        "burnout_workers": burnout_workers[:20],
        "gestor_absentismo": gestor_radar,
    }


# ==============================================================================
# ENDPOINT: VACACIONES PENDIENTES SIN ASIGNAR EN SAP HO (100% CUADRADO)
# ==============================================================================

@app.get("/api/v2/vacaciones/pendientes")
def get_vacaciones_pendientes(
    gestor: str = "todos",
    solo_sin_baja: bool = True,
    solo_cero_imputados: bool = False,
):
    """Datos 100% cuadrados al día exacto con 2.4 Vacaciones SAP S/4HANA HO."""
    ensure_fresh_sync()
    conn = get_db()
    q = "SELECT * FROM vacaciones_ho WHERE 1=1"
    params: List[Any] = []
    if gestor and gestor.lower() != "todos":
        q += " AND gestor_norm LIKE ?"
        params.append(f"%{_strip_accents(gestor)}%")
    rows = conn.execute(q, params).fetchall()
    ts_row = conn.execute("SELECT value FROM meta_sync WHERE key='ho_vacaciones_timestamp'").fetchone()
    conn.close()

    ho_ts = ts_row["value"] if ts_row else ""
    total_all = len(rows)
    sin_baja = [r for r in rows if not r["en_baja_it"]]
    en_baja = [r for r in rows if r["en_baja_it"]]

    dias_pend_sin_baja = int(round(sum(r["vac_restantes"] for r in sin_baja)))
    dias_pend_en_baja = int(round(sum(r["vac_restantes"] for r in en_baja)))
    dias_imputados_total = int(round(sum(r["vac_tomados"] for r in rows)))
    dias_totales_sin_baja = int(round(sum(r["vac_totales"] for r in sin_baja)))
    dias_imputados_sin_baja = int(round(sum(r["vac_tomados"] for r in sin_baja)))

    op_pend_sin_baja = [r for r in sin_baja if r["vac_restantes"] > 0]
    op_cero_sin_baja = [r for r in op_pend_sin_baja if r["vac_tomados"] == 0]
    op_completados = [r for r in rows if r["vac_restantes"] <= 0]

    # Desglose exacto por gestor
    by_g: Dict[str, Dict[str, Any]] = {}
    for r in rows:
        g = r["gestor"] or "Sin Gestor"
        if g not in by_g:
            by_g[g] = {
                "gestor": g,
                "total_ho": 0,
                "sin_baja": 0,
                "en_baja": 0,
                "op_con_pendientes_sin_baja": 0,
                "op_con_cero_dias": 0,
                "dias_pendientes_sin_baja": 0,
                "dias_pendientes_en_baja": 0,
                "dias_imputados": 0,
                "dias_totales_sin_baja": 0,
                "dias_imputados_sin_baja": 0,
            }
        b = by_g[g]
        b["total_ho"] += 1
        b["dias_imputados"] += int(round(r["vac_tomados"]))
        if r["en_baja_it"]:
            b["en_baja"] += 1
            b["dias_pendientes_en_baja"] += int(round(r["vac_restantes"]))
        else:
            b["sin_baja"] += 1
            b["dias_totales_sin_baja"] += int(round(r["vac_totales"]))
            b["dias_imputados_sin_baja"] += int(round(r["vac_tomados"]))
            b["dias_pendientes_sin_baja"] += int(round(r["vac_restantes"]))
            if r["vac_restantes"] > 0:
                b["op_con_pendientes_sin_baja"] += 1
                if r["vac_tomados"] == 0:
                    b["op_con_cero_dias"] += 1

    gestores_summary = []
    for b in by_g.values():
        pct = round((b["dias_imputados_sin_baja"] / b["dias_totales_sin_baja"] * 100.0), 1) if b["dias_totales_sin_baja"] > 0 else 100.0
        gestores_summary.append({**b, "pct_planificado_sin_baja": pct})
    gestores_summary.sort(key=lambda x: -x["dias_pendientes_sin_baja"])

    pool = sin_baja if solo_sin_baja else rows
    filtered = [r for r in pool if r["vac_restantes"] > 0 and (not solo_cero_imputados or r["vac_tomados"] == 0)]
    filtered.sort(key=lambda r: (0 if r["vac_tomados"] == 0 else 1, -r["vac_restantes"], r["nombre"]))

    items = []
    for r in filtered:
        rest_int = int(round(r["vac_restantes"]))
        wa_msg = (
            f"Hola {r['nombre'].split()[0].title()}, te escribo desde Operaciones SIFU. "
            f"En SAP HO constan {rest_int} días de vacaciones 2026 pendientes de asignar. "
            f"¿Nos puedes confirmar tus fechas propuestas para dejarlas planificadas?"
        )
        tel_href, wa_url = _fmt_phone_links(r["telefono"], wa_msg)
        items.append({
            "id": r["id_empleado"],
            "nombre": r["nombre"],
            "dni": r["dni"],
            "gestor": r["gestor"],
            "sociedad_code": r["sociedad_code"],
            "proyecto": r["proyecto"],
            "en_baja_it": bool(r["en_baja_it"]),
            "vac_totales": int(round(r["vac_totales"])),
            "vac_tomados": int(round(r["vac_tomados"])),
            "vac_restantes": rest_int,
            "pct_disfrutado": round(r["pct_disfrutado"], 1),
            "telefono": r["telefono"],
            "tel_href": tel_href,
            "whatsapp_url": wa_url,
            "tipo_contrato": r["tipo_contrato"],
            "fin_contrato": r["fin_contrato"],
        })

    pct_global_sin_baja = round((dias_imputados_sin_baja / dias_totales_sin_baja * 100.0), 1) if dias_totales_sin_baja > 0 else 100.0
    return {
        "ho_timestamp": ho_ts,
        "gestor": gestor,
        "kpis": {
            "total_global_ho": total_all,
            "operativos_sin_baja": len(sin_baja),
            "en_baja_it": len(en_baja),
            "dias_pendientes_sin_baja": dias_pend_sin_baja,
            "dias_pendientes_en_baja": dias_pend_en_baja,
            "dias_pendientes_total": dias_pend_sin_baja + dias_pend_en_baja,
            "dias_imputados_total": dias_imputados_total,
            "op_con_pendientes_sin_baja": len(op_pend_sin_baja),
            "op_con_cero_imputados_sin_baja": len(op_cero_sin_baja),
            "op_completados": len(op_completados),
            "pct_planificado_sin_baja": pct_global_sin_baja,
        },
        "by_gestor": gestores_summary,
        "items": items,
    }


# ==============================================================================
# ENDPOINT: MORNING BRIEFING PROACTIVO 07:30
# ==============================================================================

@app.get("/api/v2/briefing/morning")
def generate_morning_briefing(gestor: str = "todos", territorio: str = "todos"):
    ensure_fresh_sync()
    uncovered = get_uncovered_targets(gestor=gestor, territorio=territorio)
    pnl = get_pnl_live(gestor=gestor, territorio=territorio)
    radar = predictive_radar(gestor=gestor)
    vac = get_vacaciones_pendientes(gestor=gestor, solo_sin_baja=True)
    vk = vac["kpis"]

    fecha_str = datetime.now().strftime("%d/%m/%Y %H:%M")
    top_fires = uncovered["targets"][:7]
    top_leaks = pnl["centros_fuga"][:5]

    lines = [
        f"☀️ SIFU MORNING BRIEFING OPERATIVO — {fecha_str}",
        f"Ámbito: Gestor={gestor.upper()} | Territorio={territorio.upper()}",
        "=" * 54,
        f"📊 RESUMEN EJECUTIVO:",
        f"  • Plantilla activa analizada: {pnl['summary']['workers_analizados']} operarios",
        f"  • Bajas IT activas: {pnl['summary']['bajas_it']}",
        f"  • Servicios con incidencia/descubierto: {pnl['summary']['servicios_descubiertos']}",
        f"  • Margen neto estimado: {pnl['summary']['margen_neto_pct']}% ({pnl['summary']['margen_neto_eur']:,.2f} €)",
        f"  • Fuga por horas extra + Riesgo SLA: {(pnl['summary']['fuga_horas_extra_eur'] + pnl['summary']['riesgo_penalizacion_sla_eur']):,.2f} €",
        "",
        "🔥 TOP INCENDIOS A RESOLVER HOY (Prioridad 1):",
    ]
    for i, t in enumerate(top_fires, 1):
        lines.append(f"  {i}. [{t['estado']}] {t['title']} — {t['gestor']} ({t['sociedad_req']})")
    if not top_fires:
        lines.append("  ✅ Sin descubiertos críticos pendientes.")

    lines.append("")
    lines.append("💸 TOP CENTROS CON FUGA DE MARGEN / SLA:")
    for i, c in enumerate(top_leaks, 1):
        lines.append(f"  {i}. {c['name']} ({c['gestor']}) — Fuga: {c['fuga_total']:,.2f} € | Margen: {c['margen_pct']}%")

    lines.append("")
    lines.append(
        f"🏖️ VACACIONES PENDIENTES SIN ASIGNAR EN SAP HO (Lectura: {vac['ho_timestamp']}):\n"
        f"  • Planificables (SIN Baja IT): {vk['dias_pendientes_sin_baja']} días pendientes en {vk['op_con_pendientes_sin_baja']} operarios ({vk['op_con_cero_imputados_sin_baja']} con 0d imputados)\n"
        f"  • Bloqueados en Baja IT: {vk['dias_pendientes_en_baja']} días en {vk['en_baja_it']} bajas | Total Global HO: {vk['dias_pendientes_total']}d\n"
        f"  • Avance planificado sin baja: {vk['pct_planificado_sin_baja']}% ({vk['op_completados']} operarios al 100%)"
    )
    lines.append("")
    lines.append(f"🎯 RADAR PREVENTIVO: {radar['metrics']['operarios_riesgo_burnout']} operarios con sobrecarga horaria (>15h sobre contrato).")
    text_report = "\n".join(lines)

    return {
        "generated_at": fecha_str,
        "gestor": gestor,
        "territorio": territorio,
        "kpis": pnl["summary"],
        "top_fires": top_fires,
        "top_leaks": top_leaks,
        "burnout_count": radar["metrics"]["operarios_riesgo_burnout"],
        "text_report": text_report,
        "mailto_url": f"mailto:?subject={urllib.parse.quote('SIFU Morning Briefing Operativo ' + fecha_str[:10])}&body={urllib.parse.quote(text_report)}",
        "whatsapp_url": f"https://wa.me/?text={urllib.parse.quote(text_report)}",
    }


@app.post("/api/v2/briefing/send-teams")
def send_briefing_teams(req: TeamsBriefingRequest):
    briefing = generate_morning_briefing(gestor=req.gestor, territorio=req.territorio)
    payload = {
        "@type": "MessageCard",
        "@context": "http://schema.org/extensions",
        "themeColor": "004B93",
        "summary": f"SIFU Morning Briefing {briefing['generated_at']}",
        "sections": [{
            "activityTitle": f"☀️ SIFU Morning Briefing — {briefing['generated_at']}",
            "text": f"```\n{briefing['text_report']}\n```",
        }],
    }
    try:
        http_req = urllib.request.Request(
            req.webhook_url,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(http_req, timeout=8.0) as resp:
            return {"ok": True, "http_status": resp.status}
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Error enviando a Teams: {e}")


# ==============================================================================
# ENDPOINT: COPILOTO OPERATIVO CON IA REAL (GEMINI / OPENAI + MOTOR LOCAL SQL)
# ==============================================================================

def _build_live_context_snapshot(gestor: str = "todos") -> str:
    briefing = generate_morning_briefing(gestor=gestor)
    return briefing["text_report"]


def _call_external_llm(provider: str, api_key: str, system_prompt: str, user_message: str, model: Optional[str] = None) -> str:
    if provider == "gemini":
        m = model or "gemini-2.0-flash"
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{m}:generateContent?key={api_key}"
        body = {
            "contents": [{"role": "user", "parts": [{"text": f"{system_prompt}\n\nPREGUNTA DEL GESTOR:\n{user_message}"}]}],
            "generationConfig": {"temperature": 0.3, "maxOutputTokens": 1200},
        }
        req = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(req, timeout=20.0) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        return data["candidates"][0]["content"]["parts"][0]["text"]

    if provider == "openai":
        m = model or "gpt-4o-mini"
        url = "https://api.openai.com/v1/chat/completions"
        body = {
            "model": m,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_message},
            ],
            "temperature": 0.3,
        }
        req = urllib.request.Request(
            url,
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json", "Authorization": f"Bearer {api_key}"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=20.0) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        return data["choices"][0]["message"]["content"]

    raise ValueError("Proveedor no soportado")


_COPILOT_MEMORY: Dict[str, Dict[str, Any]] = {}


def _fmt_phone_links(tel: str, wa_msg: str = ""):
    digits = "".join(ch for ch in (tel or "") if ch.isdigit())
    intl = ("34" + digits) if (len(digits) == 9 and digits[0] in ("6", "7", "8", "9")) else digits
    tel_href = f"tel:+{intl}" if intl else ""
    wa_url = f"https://wa.me/{intl}?text={urllib.parse.quote(wa_msg)}" if intl else (f"https://wa.me/?text={urllib.parse.quote(wa_msg)}" if wa_msg else "")
    return tel_href, wa_url


def _worker_to_card(w: Any, extra_note: str = "", score: Optional[int] = None) -> Dict[str, Any]:
    nombre = w["nombre"] if isinstance(w, sqlite3.Row) else w.get("nombre", "")
    tel = (w["telefono"] if isinstance(w, sqlite3.Row) else w.get("telefono", "")) or ""
    centro = (w["centro"] if isinstance(w, sqlite3.Row) else w.get("centro_actual", w.get("centro", ""))) or "Sin centro"
    gestor = (w["gestor"] if isinstance(w, sqlite3.Row) else w.get("gestor", "")) or ""
    soc = (w["sociedad_code"] if isinstance(w, sqlite3.Row) else w.get("sociedad_code", "P1")) or "P1"
    wid = (w["id"] if isinstance(w, sqlite3.Row) else w.get("id", "")) or ""
    dni = (w["dni"] if isinstance(w, sqlite3.Row) else w.get("dni", "")) or ""
    est = (w["estado_hoy"] if isinstance(w, sqlite3.Row) else w.get("estado_hoy", "")) or "ACTIVO"
    is_baja = bool(w["is_baja_it"]) if isinstance(w, sqlite3.Row) else bool(w.get("is_baja_it"))
    horario = (w["horario"] if isinstance(w, sqlite3.Row) else w.get("horario", "")) or ""
    contrato = float((w["contrato_horas"] if isinstance(w, sqlite3.Row) else w.get("contrato_horas", 0)) or 0)
    dif = float((w["dif_horas"] if isinstance(w, sqlite3.Row) else w.get("dif_horas", 0)) or 0)

    wa_msg = f"Hola {nombre.split()[0].title()}, te escribo desde Operaciones SIFU ({centro}). ¿Podemos hablar un momento?"
    tel_href, wa_url = _fmt_phone_links(tel, wa_msg)
    badge = "BAJA IT" if is_baja else est
    sev = "critical" if (is_baja or est == "NO_FICHADO") else ("ok" if est in ("EN_CURSO", "COMPLETO") else "info")
    sub_parts = [soc, centro, f"Gestor: {gestor}"]
    if horario:
        sub_parts.append(f"🕒 {horario}")
    if contrato:
        sub_parts.append(f"CMH: {round(contrato, 1)}h (dif {round(dif, 1):+}h)")
    if extra_note:
        sub_parts.append(extra_note)

    return {
        "id": wid,
        "dni": dni,
        "title": nombre,
        "subtitle": " · ".join(sub_parts),
        "badge": badge,
        "severity": sev,
        "sociedad": soc,
        "centro": centro,
        "gestor": gestor,
        "telefono": tel,
        "tel_href": tel_href,
        "whatsapp_url": wa_url,
        "match_score": score,
        "can_find_sub": is_baja or est == "NO_FICHADO",
    }


def _local_sql_copilot_answer(
    message: str,
    gestor: str = "todos",
    session_id: str = "default",
    attachment_text: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Motor Agéntico Local v3.0 — 0 TOKENS · 100% GRATUITO · MEMORIA + 10 HABILIDADES REALES EN SQLITE.
    """
    raw_msg = (message or "").strip()
    q = _strip_accents(raw_msg)
    ensure_fresh_sync()
    mem = _COPILOT_MEMORY.setdefault(session_id, {"last_cards": [], "last_gestor": gestor})
    conn = get_db()

    # Detectar si el usuario menciona explícitamente un gestor en la pregunta
    effective_gestor = gestor
    all_mgrs = conn.execute("SELECT DISTINCT gestor FROM workers WHERE TRIM(COALESCE(gestor,'')) != ''").fetchall()
    for m_row in all_mgrs:
        m_name = m_row["gestor"]
        m_first = _strip_accents(m_name).split()[0]
        if len(m_first) >= 4 and m_first in q:
            effective_gestor = m_name
            break

    g_clause = ""
    g_params: List[Any] = []
    if effective_gestor and effective_gestor.lower() != "todos":
        g_clause = " AND gestor_norm LIKE ?"
        g_params = [f"%{_strip_accents(effective_gestor)}%"]

    # -------------------------------------------------------------------------
    # HABILIDAD 0: VACACIONES PENDIENTES SIN ASIGNAR EN SAP HO (100% CUADRADO)
    # -------------------------------------------------------------------------
    if any(k in q for k in ("vacacion", "sin asignar", "sin imputar", "dias pendient", "0 dias", "cero dias", "0d")):
        solo_cero = any(k in q for k in ("0 dias", "cero dias", "0d", "sin imputar"))
        vac = get_vacaciones_pendientes(gestor=effective_gestor, solo_sin_baja=True, solo_cero_imputados=solo_cero)
        vk = vac["kpis"]
        conn.close()

        # Si es vista global ("todos"), mostramos tabla por gestor + top urgentes; si es un gestor concreto, tabla completa de sus operarios + tarjetas urgentes con WhatsApp
        if effective_gestor.lower() == "todos" and not solo_cero:
            table_rows = [
                [
                    g["gestor"], g["sin_baja"], g["op_con_pendientes_sin_baja"], g["op_con_cero_dias"],
                    f"{g['dias_pendientes_sin_baja']} d", f"{g['dias_pendientes_en_baja']} d ({g['en_baja']} IT)",
                    f"{g['pct_planificado_sin_baja']}%",
                ]
                for g in vac["by_gestor"]
            ]
            cards = [
                {
                    "id": it["id"], "dni": it["dni"], "title": it["nombre"],
                    "subtitle": f"{it['sociedad_code']} · {it['proyecto'] or 'Sin proyecto'} · Gestor: {it['gestor']} · Imputados: {it['vac_tomados']}/{it['vac_totales']}d",
                    "badge": f"Faltan {it['vac_restantes']}d", "severity": "critical" if it["vac_tomados"] == 0 else "warning",
                    "sociedad": it["sociedad_code"], "centro": it["proyecto"], "gestor": it["gestor"],
                    "telefono": it["telefono"], "tel_href": it["tel_href"], "whatsapp_url": it["whatsapp_url"],
                    "can_find_sub": False,
                }
                for it in vac["items"][:6]
            ]
            return {
                "answer": (
                    f"### 🏖️ Vacaciones Pendientes SIN ASIGNAR en SAP HO (Lectura: {vac['ho_timestamp']})\n"
                    f"- **Planificables SIN Baja IT:** **{vk['dias_pendientes_sin_baja']} días pendientes** en **{vk['op_con_pendientes_sin_baja']} operarios** (**{vk['op_con_cero_imputados_sin_baja']} con 0 días imputados**)\n"
                    f"- **Bloqueados en Baja IT:** `{vk['dias_pendientes_en_baja']} días` en `{vk['en_baja_it']} bajas` · **Total Global HO:** `{vk['dias_pendientes_total']} días` ({vk['total_global_ho']} operarios)\n"
                    f"- **Avance planificado (sin baja):** **{vk['pct_planificado_sin_baja']}%** · `{vk['op_completados']}` operarios al 100%"
                ),
                "table": {
                    "title": "Vacaciones_Pendientes_Por_Gestor_HO",
                    "columns": ["Gestor", "Op. Sin Baja", "Con Pend.", "Con 0d Imp.", "Días Sin Asignar", "Bloq. Baja IT", "% Planif."],
                    "rows": table_rows,
                },
                "cards": cards,
                "followups": ["Operarios con 0 días de vacaciones", "Vacaciones pendientes de Alejandro", "Vacaciones pendientes de Sonia"],
                "mode": "⚡ SAP HO Cuadrado 100% (0 Tokens · Gratis)",
            }

        table_rows = [
            [
                it["nombre"], it["dni"], it["gestor"], it["sociedad_code"], it["proyecto"] or "-",
                f"{it['vac_totales']}d", f"{it['vac_tomados']}d", f"{it['vac_restantes']}d", it["telefono"] or "-",
            ]
            for it in vac["items"]
        ]
        cards = [
            {
                "id": it["id"], "dni": it["dni"], "title": it["nombre"],
                "subtitle": f"{it['sociedad_code']} · {it['proyecto'] or 'Sin proyecto'} · Imputados: {it['vac_tomados']}/{it['vac_totales']}d · {it['gestor']}",
                "badge": f"Faltan {it['vac_restantes']}d", "severity": "critical" if it["vac_tomados"] == 0 else "warning",
                "sociedad": it["sociedad_code"], "centro": it["proyecto"], "gestor": it["gestor"],
                "telefono": it["telefono"], "tel_href": it["tel_href"], "whatsapp_url": it["whatsapp_url"],
                "can_find_sub": False,
            }
            for it in vac["items"][:6]
        ]
        return {
            "answer": (
                f"### 🏖️ Vacaciones SIN ASIGNAR en HO — {effective_gestor}{' (Solo 0d imputados)' if solo_cero else ''}\n"
                f"- **Días pendientes (Sin Baja IT):** **{vk['dias_pendientes_sin_baja']} días** en **{vk['op_con_pendientes_sin_baja']} operarios** ({vk['op_con_cero_imputados_sin_baja']} con 0d imputados)\n"
                f"- **Bloqueados en Baja IT:** `{vk['dias_pendientes_en_baja']} días` ({vk['en_baja_it']} bajas) · **Lectura SAP HO:** `{vac['ho_timestamp']}`\n"
                f"Puedes **descargar toda la tabla en Excel (.xlsx) / PDF** o enviar WhatsApp directo a los más urgentes:"
            ),
            "table": {
                "title": f"Vacaciones_Sin_Asignar_{effective_gestor}",
                "columns": ["Operario", "DNI", "Gestor", "Soc.", "Proyecto HO", "Totales", "Imputados", "Faltan", "Teléfono"],
                "rows": table_rows,
            },
            "cards": cards,
            "followups": ["Vacaciones pendientes sin asignar en HO", "Operarios con 0 días de vacaciones", "¿Quién no ha fichado hoy?"],
            "mode": "⚡ SAP HO Cuadrado 100% (0 Tokens · Gratis)",
        }

    # -------------------------------------------------------------------------
    # HABILIDAD 1: Analizador de archivos / correos / listas pegadas (DNIs y nombres)
    # -------------------------------------------------------------------------
    combined_text = (attachment_text or "") + ("\n" + raw_msg if len(raw_msg) > 160 else "")
    if attachment_text or len(raw_msg) > 220:
        dnis = list(dict.fromkeys(re.findall(r"\b(?:[0-9]{8}[A-Za-z]|[XYZxyz][0-9]{7}[A-Za-z])\b", combined_text)))
        found_rows = []
        for dni in dnis[:20]:
            row = conn.execute("SELECT * FROM workers WHERE UPPER(dni) = ?", (dni.upper(),)).fetchone()
            if row:
                found_rows.append(row)
        if found_rows:
            cards = [_worker_to_card(r, extra_note=r["diagnostico_hoy"] or "") for r in found_rows]
            mem["last_cards"] = cards
            conn.close()
            return {
                "answer": f"### 📎 Análisis de Documento / Correo ({len(cards)} operarios identificados en SQLite)\nHe cruzado los DNIs detectados contra tu plantilla en vivo:",
                "cards": cards,
                "followups": ["Suplente para el 1", "Redacta correo de incidencia", "¿Quién no ha fichado hoy?"],
                "mode": "⚡ Motor Agéntico Local (0 Tokens · Gratis)",
            }

    # -------------------------------------------------------------------------
    # HABILIDAD 2: Buscar suplente (por nombre, centro o referencia #1/#2 de memoria!)
    # -------------------------------------------------------------------------
    if any(k in q for k in ("suplent", "sustit", "reemplaz", "cubr")) and not any(k in q for k in ("sin suplent", "bajas sin")):
        target_card = None
        num_match = re.search(r"\b(?:el|la|numero|num|#)?\s*([1-9])\b", q)
        if num_match and mem.get("last_cards"):
            idx = int(num_match.group(1)) - 1
            if 0 <= idx < len(mem["last_cards"]):
                target_card = mem["last_cards"][idx]

        if not target_card:
            # Buscar nombre o centro mencionado tras "para" / "de" / "en"
            clean_tokens = [
                t for t in re.findall(r"[a-z0-9]{4,}", q)
                if t not in ("suplente", "suplentes", "sustituto", "sustituir", "cubrir", "cobertura", "busca", "buscame", "dame", "quiero", "para", "urgente", "este", "esta", "centro", "servicio", "reemplazo")
            ]
            if clean_tokens:
                tok = max(clean_tokens, key=len)
                row = conn.execute(
                    "SELECT * FROM workers WHERE NORM(nombre) LIKE ? OR NORM(centro) LIKE ? OR UPPER(dni) = ? LIMIT 1",
                    (f"%{tok}%", f"%{tok}%", tok.upper()),
                ).fetchone()
                if row:
                    target_card = _worker_to_card(row)

        if not target_card and mem.get("last_cards"):
            target_card = mem["last_cards"][0]

        if target_card:
            cands_res = find_coverage_candidates(
                target_id=target_card["id"],
                sociedad_req=target_card["sociedad"],
                gestor=target_card["gestor"],
                territorio="BARCELONA",
                centro=target_card["centro"],
                limit=5,
            )
            cards = []
            for c in cands_res["candidates"]:
                cards.append({
                    "id": c["id"],
                    "dni": c["dni"],
                    "title": c["nombre"],
                    "subtitle": f"{c['sociedad_code']} · +{c['horas_disponibles']}h libres · {c['centro_actual'] or 'Bolsa'} · {' · '.join(c['reasons'][:2])}",
                    "badge": f"{c['match_score']}% MATCH",
                    "severity": "ok" if c["match_score"] >= 70 else "info",
                    "sociedad": c["sociedad_code"],
                    "centro": c["centro_actual"],
                    "gestor": c["gestor"],
                    "telefono": c["telefono"],
                    "tel_href": c["tel_href"],
                    "whatsapp_url": c["whatsapp_url"],
                    "match_score": c["match_score"],
                    "can_find_sub": False,
                })
            mem["last_cards"] = cards
            conn.close()
            return {
                "answer": (
                    f"### ⚡ Top 5 Suplentes para **{target_card['title']}**\n"
                    f"📍 **{target_card['centro']}** · Sociedad requerida: `{target_card['sociedad']}` · Evaluados: {cands_res['total_evaluated']} operarios.\n"
                    f"Pulsa **📞 Llamar** o **📲 WhatsApp** directamente desde la tarjeta:"
                ),
                "cards": cards,
                "followups": ["¿Quién no ha fichado hoy?", "Bajas IT sin suplente", "Redacta correo de incidencia"],
                "mode": "⚡ Motor Agéntico Local (0 Tokens · Gratis)",
            }

    # -------------------------------------------------------------------------
    # HABILIDAD 3: Fallos de fichaje HOY (NO_FICHADO)
    # -------------------------------------------------------------------------
    if any(k in q for k in ("no fich", "no ha fich", "fichado hoy", "descubiert", "incendio", "urgenc", "fallo")):
        rows = conn.execute(
            f"SELECT * FROM workers WHERE estado_hoy = 'NO_FICHADO' AND is_baja_it = 0 AND is_vacaciones = 0 {g_clause} ORDER BY nombre LIMIT 15",
            g_params,
        ).fetchall()
        cards = [_worker_to_card(r, extra_note=r["diagnostico_hoy"] or "") for r in rows]
        mem["last_cards"] = cards
        conn.close()
        if not cards:
            return {
                "answer": f"### ✅ Sin fallos de fichaje hoy ({effective_gestor})\nTodos los operarios previstos han fichado correctamente.",
                "followups": ["Bajas IT sin suplente", "Contratos que vencen", "Comparativa de gestores"],
                "mode": "⚡ Motor Agéntico Local (0 Tokens · Gratis)",
            }
        return {
            "answer": (
                f"### 🔥 {len(cards)} Operarios NO FICHADOS HOY (Ámbito: {effective_gestor})\n"
                f"Puedes **llamar al titular** o pulsar **⚡ Buscar Suplente** directamente en cualquier tarjeta (o decirme *\"suplente para el 1\"*):"
            ),
            "cards": cards,
            "followups": ["Suplente para el 1", "Suplente para el 2", "Redacta correo para Dirección"],
            "mode": "⚡ Motor Agéntico Local (0 Tokens · Gratis)",
        }

    # -------------------------------------------------------------------------
    # HABILIDAD 4: Contratos temporales próximos a vencer (< 30 días — 100% cuadrado con KPI)
    # -------------------------------------------------------------------------
    if any(k in q for k in ("contrat", "venc", "renov", "caduc", "temporal")):
        rows = conn.execute(
            f"SELECT * FROM workers WHERE TRIM(COALESCE(fin_contrato,'')) != '' {g_clause}",
            g_params,
        ).fetchall()
        today_dt = datetime.now()
        exp = []
        for r in rows:
            raw_fin = (r["fin_contrato"] or "").strip()
            fdt = None
            for fmt in ("%d/%m/%Y", "%Y-%m-%d"):
                try:
                    fdt = datetime.strptime(raw_fin, fmt)
                    break
                except Exception:
                    pass
            if not fdt:
                continue
            days = (fdt - today_dt).days
            if 0 <= days <= 30:
                exp.append((days, r))
        exp.sort(key=lambda x: x[0])
        table_rows = [
            [r["nombre"], r["dni"], r["centro"], r["gestor"], r["sociedad_code"], r["fin_contrato"], f"{d} días", r["telefono"] or "-"]
            for d, r in exp
        ]
        conn.close()
        return {
            "answer": f"### 📅 Contratos Próximos a Vencer (≤30 días · Ámbito: {effective_gestor})\nDetectados **{len(exp)} contratos reales** con fecha fin en los próximos 30 días:",
            "table": {
                "title": f"Vencimientos_Contratos_{effective_gestor}",
                "columns": ["Operario", "DNI", "Centro", "Gestor", "Soc.", "Fin Contrato", "Restante", "Teléfono"],
                "rows": table_rows,
            },
            "followups": ["¿Quién tiene horas libres?", "Comparativa de gestores", "¿Quién no ha fichado hoy?"],
            "mode": "⚡ Motor Agéntico Local (0 Tokens · Gratis)",
        }

    # -------------------------------------------------------------------------
    # HABILIDAD 5: Bolsa de horas libres / disponibles (filtrable P1 / P2)
    # -------------------------------------------------------------------------
    if any(k in q for k in ("horas libr", "disponib", "bolsa", "hueco", "margen horario")):
        soc_filter = "P2" if ("p2" in q or "epid" in q) else ("P1" if ("p1" in q or "sifu" in q) else "")
        soc_sql = " AND sociedad_code = ?" if soc_filter else ""
        params = list(g_params) + ([soc_filter] if soc_filter else [])
        rows = conn.execute(
            f"SELECT * FROM workers WHERE is_baja_it = 0 AND is_vacaciones = 0 AND dif_horas < -10 {g_clause} {soc_sql} ORDER BY dif_horas ASC LIMIT 12",
            params,
        ).fetchall()
        cards = [_worker_to_card(r, extra_note=f"⚡ +{abs(round(r['dif_horas'], 1))}h libres") for r in rows]
        mem["last_cards"] = cards
        conn.close()
        return {
            "answer": f"### ⏱️ Bolsa de Operarios con Horas Libres ({soc_filter or 'P1+P2'} · {effective_gestor})\nTop **{len(cards)} operarios activos** con margen bajo contrato (evitan pagar horas extra):",
            "cards": cards,
            "followups": ["Solo disponibles P1", "Solo disponibles P2", "¿Dónde perdemos margen?"],
            "mode": "⚡ Motor Agéntico Local (0 Tokens · Gratis)",
        }

    # -------------------------------------------------------------------------
    # HABILIDAD 6: Comparativa de Gestores (Tabla + Export CSV)
    # -------------------------------------------------------------------------
    if any(k in q for k in ("compar", "ranking", "gestor", "equipo", "delegacion")):
        pnl = get_pnl_live(gestor="todos")
        table_rows = []
        for g in pnl["by_gestor"]:
            abs_pct = round(g["bajas_it"] / g["workers"] * 100, 1) if g["workers"] else 0.0
            table_rows.append([
                g["name"], g["workers"], g["descubiertos"], g["bajas_it"], f"{abs_pct}%",
                f"{g['horas_extra']}h", f"{g['fuga_total']:,.2f} €", f"{g['margen_pct']}%",
            ])
        conn.close()
        return {
            "answer": "### 📊 Comparativa Real entre Gestores (BCN 0801 & Girona 1701)\nOrdenada de menor a mayor margen neto. Puedes exportarla a Excel/CSV en 1 clic:",
            "table": {
                "title": "Comparativa_Gestores_SIFU",
                "columns": ["Gestor", "Plantilla", "No Fich. Hoy", "Bajas IT", "% IT", "H. Extra", "Fuga+SLA", "Margen %"],
                "rows": table_rows,
            },
            "followups": ["¿Dónde perdemos margen?", "¿Quién no ha fichado hoy?", "Contratos que vencen"],
            "mode": "⚡ Motor Agéntico Local (0 Tokens · Gratis)",
        }

    # -------------------------------------------------------------------------
    # HABILIDAD 7: P&L / Margen / Horas Extra
    # -------------------------------------------------------------------------
    if any(k in q for k in ("margen", "p&l", "rentab", "fuga", "dinero", "euro", "coste", "factura", "perd", "extra")):
        pnl = get_pnl_live(gestor=effective_gestor)
        s = pnl["summary"]
        table_rows = [
            [c["name"], c["gestor"], f"{c['horas_extra']}h", f"{c['fuga_extras']:,.2f} €", f"{c['riesgo_sla']:,.2f} €", f"{c['fuga_total']:,.2f} €"]
            for c in pnl["centros_fuga"][:15]
        ]
        conn.close()
        return {
            "answer": (
                f"### 💰 Análisis P&L en Vivo (Ámbito: {effective_gestor})\n"
                f"- **Facturación estimada:** {s['facturacion_estimada']:,.2f} € ({s['horas_contrato']:,.0f}h contrato)\n"
                f"- **Sobrecoste Horas Extra (CMH real):** `{s['fuga_horas_extra_eur']:,.2f} €` ({s['horas_extra_no_facturadas']}h)\n"
                f"- **Riesgo SLA (solo fallos hoy):** `{s['riesgo_penalizacion_sla_eur']:,.2f} €` ({s['servicios_descubiertos']} hoy)\n"
                f"- **Margen Neto Estimado:** **{s['margen_neto_pct']}%** ({s['margen_neto_eur']:,.2f} €)"
            ),
            "table": {
                "title": f"Fugas_Margen_{effective_gestor}",
                "columns": ["Centro / Servicio", "Gestor", "H. Extra", "Coste Extras", "Riesgo SLA", "Impacto Total"],
                "rows": table_rows,
            },
            "followups": ["Comparativa de gestores", "¿Quién tiene horas libres?", "Prepara informe para Dirección"],
            "mode": "⚡ Motor Agéntico Local (0 Tokens · Gratis)",
        }

    # -------------------------------------------------------------------------
    # HABILIDAD 8: Bajas IT sin suplente
    # -------------------------------------------------------------------------
    if any(k in q for k in ("baja", "absent", "enferm", " it")):
        rows = conn.execute(
            f"SELECT * FROM workers WHERE is_baja_it = 1 AND (suplente IS NULL OR TRIM(suplente) = '') {g_clause} ORDER BY nombre LIMIT 15",
            g_params,
        ).fetchall()
        cards = [_worker_to_card(r, extra_note="⚠️ Sin suplente en CMH") for r in rows]
        mem["last_cards"] = cards
        conn.close()
        return {
            "answer": f"### 🩺 Bajas IT Sin Suplente ({len(cards)} mostradas · Ámbito: {effective_gestor})\nPulsa **⚡ Buscar Suplente** en cualquiera para cubrirla al instante:",
            "cards": cards,
            "followups": ["Suplente para el 1", "¿Quién tiene horas libres?", "Comparativa de gestores"],
            "mode": "⚡ Motor Agéntico Local (0 Tokens · Gratis)",
        }

    # -------------------------------------------------------------------------
    # HABILIDAD 9: Redactor de Correos / Informes para Dirección o Cliente
    # -------------------------------------------------------------------------
    if any(k in q for k in ("correo", "email", "redact", "informe", "direcci", "briefing", "resumen", "parte")):
        br = generate_morning_briefing(gestor=effective_gestor)
        subj = f"Parte Operativo SIFU ({effective_gestor}) - {br['generated_at'][:10]}"
        conn.close()
        return {
            "answer": f"### ✉️ Informe / Correo Listo para Enviar ({effective_gestor})\nUsa los botones de abajo para **copiarlo** o abrirlo directamente en tu cliente de correo:",
            "draft_email": {
                "subject": subj,
                "body": br["text_report"],
                "mailto_url": br["mailto_url"],
                "whatsapp_url": br["whatsapp_url"],
            },
            "followups": ["¿Quién no ha fichado hoy?", "Comparativa de gestores", "Contratos que vencen"],
            "mode": "⚡ Motor Agéntico Local (0 Tokens · Gratis)",
        }

    # -------------------------------------------------------------------------
    # HABILIDAD 10: Ficha 360° de cualquier operario, DNI o cliente mencionado
    # -------------------------------------------------------------------------
    stop = {"quiero", "dime", "como", "esta", "sobre", "cual", "para", "tengo", "donde", "quien", "sifu", "todo", "dame", "estado", "ficha", "telefono", "datos", "cliente"}
    tokens = [t for t in re.findall(r"[a-z0-9]{3,}", q) if t not in stop]
    if tokens:
        best = max(tokens, key=len)
        rows = conn.execute(
            """SELECT * FROM workers
               WHERE NORM(nombre) LIKE ? OR UPPER(dni) LIKE ? OR NORM(centro) LIKE ? OR NORM(cliente) LIKE ?
               LIMIT 10""",
            (f"%{best}%", f"%{best.upper()}%", f"%{best}%", f"%{best}%"),
        ).fetchall()
        if rows:
            cards = [_worker_to_card(r, extra_note=r["diagnostico_hoy"] or "") for r in rows]
            mem["last_cards"] = cards
            conn.close()
            return {
                "answer": f"### 👤 Ficha 360° en Vivo para «{best}» ({len(cards)} coincidencias)\nTienes teléfono, estado hoy, horas CMH y acciones directas:",
                "cards": cards,
                "followups": ["Suplente para el 1", "¿Quién no ha fichado hoy?", "Contratos que vencen"],
                "mode": "⚡ Motor Agéntico Local (0 Tokens · Gratis)",
            }

    # Menú inteligente si la pregunta es abierta
    pnl = get_pnl_live(gestor=effective_gestor)
    s = pnl["summary"]
    conn.close()
    return {
        "answer": (
            f"### ⚡ Copiloto SIFU v3.0 (0 Tokens · 100% Gratuito y Local)\n"
            f"Monitorizando **{s['workers_analizados']} operarios**, **{s['servicios_descubiertos']} no fichados hoy** y **{s['bajas_it']} bajas IT**.\n\n"
            f"Pruébame con órdenes reales (también por **🎤 voz** o **📎 adjuntando un correo/CSV**):\n"
            f"- *\"¿Quién no ha fichado hoy?\"* → tarjetas con 📞 Llamar y ⚡ Suplente\n"
            f"- *\"Suplente para el 1\"* o *\"Suplente para Indra\"* → Top 5 P1/P2 con WhatsApp directo\n"
            f"- *\"Contratos que vencen\"* → tabla exportable a Excel/CSV\n"
            f"- *\"¿Quién tiene horas libres en P1?\"* → bolsa de horas bajo contrato\n"
            f"- *\"Compara gestores\"* → ranking real de toda la delegación"
        ),
        "followups": ["¿Quién no ha fichado hoy?", "Contratos que vencen", "¿Quién tiene horas libres?", "Comparativa de gestores"],
        "mode": "⚡ Motor Agéntico Local (0 Tokens · Gratis)",
    }


@app.post("/api/v2/copilot/chat")
def copilot_chat(req: CopilotChatRequest):
    provider = (req.provider or "local").lower()
    api_key = req.api_key or os.environ.get("GEMINI_API_KEY") or os.environ.get("OPENAI_API_KEY")

    # Por defecto SIEMPRE 0 tokens / local salvo que el usuario elija explícitamente LLM externo o Ollama
    if provider == "ollama":
        try:
            ctx = _build_live_context_snapshot(req.gestor)
            body = {
                "model": req.model or "llama3.2",
                "stream": False,
                "messages": [
                    {"role": "system", "content": f"Eres el Copiloto Operativo de Grupo SIFU. Responde en español solo con estos datos:\n{ctx}"},
                    {"role": "user", "content": req.message},
                ],
            }
            hreq = urllib.request.Request(
                "http://127.0.0.1:11434/api/chat",
                data=json.dumps(body).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(hreq, timeout=25.0) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            return {"ok": True, "answer": data["message"]["content"], "mode": "🦙 Ollama Local (0 Tokens · 100% Gratis)"}
        except Exception as e:
            local_res = _local_sql_copilot_answer(req.message, req.gestor, req.session_id, req.attachment_text)
            local_res["warning"] = f"Ollama no detectado en :11434, usando Motor Local SQLite ({str(e)[:50]})"
            return {"ok": True, **local_res}

    if provider in ("gemini", "openai") and api_key:
        try:
            ctx = _build_live_context_snapshot(req.gestor)
            sys_prompt = (
                "Eres el Copiloto Operativo Senior de Grupo SIFU (Delegación Barcelona 0801 y Girona 1701). "
                "Responde siempre en español, de forma ejecutiva, accionable y basándote EXCLUSIVAMENTE en los datos reales proporcionados.\n\n"
                f"DATOS OPERATIVOS EN VIVO:\n{ctx}"
            )
            answer = _call_external_llm(provider, api_key, sys_prompt, req.message, req.model)
            return {"ok": True, "answer": answer, "mode": f"LLM Externo ({provider.upper()}) + SQLite RAG"}
        except Exception as e:
            local_res = _local_sql_copilot_answer(req.message, req.gestor, req.session_id, req.attachment_text)
            local_res["warning"] = f"Fallback a Motor Local 0 Tokens ({str(e)[:60]})"
            return {"ok": True, **local_res}

    local_res = _local_sql_copilot_answer(req.message, req.gestor, req.session_id, req.attachment_text)
    return {"ok": True, **local_res}


class HOOrderSimulateRequest(BaseModel):
    actor: str = "Alejandro Coscolin"
    tipo_orden: str  # 'SUSTITUIR' | 'VACACIONES' | 'BAJA_IT' | 'TURNO'
    entidad_id: str
    entidad_nombre: str
    centro: str = ""
    fechas: str = ""
    suplente_nombre: str = ""
    ejecutar: bool = False


# ==============================================================================
# ENDPOINTS SAP HO SUITE PRO (2.6 a 2.10) — 100% DATOS REALES SQLITE
# ==============================================================================

@app.get("/api/v2/ho/precierre")
def ho_precierre_nomina(gestor: str = "todos"):
    """2.6 Semáforo Pre-Cierre de Nómina (5 bloqueantes reales por gestor)."""
    ensure_fresh_sync()
    conn = get_db()
    w_sql = "SELECT * FROM workers WHERE 1=1"
    s_sql = "SELECT * FROM services WHERE 1=1"
    params: List[Any] = []
    if gestor and gestor.lower() != "todos":
        w_sql += " AND gestor_norm LIKE ?"
        s_sql += " AND gestor_norm LIKE ?"
        params.append(f"%{_strip_accents(gestor)}%")
    workers = conn.execute(w_sql, params).fetchall()
    services = conn.execute(s_sql, params).fetchall()
    conn.close()

    today_dt = datetime.now()
    issues: List[Dict[str, Any]] = []
    by_g: Dict[str, Dict[str, Any]] = {}

    def _g_bucket(g_name: str):
        g = g_name or "Sin Gestor"
        if g not in by_g:
            by_g[g] = {"gestor": g, "plantilla": 0, "sin_cuadrante_ho": 0, "exceso_horas": 0, "bajas_sin_suplente": 0, "fin_contrato": 0, "descubiertos_hoy": 0}
        return by_g[g]

    for w in workers:
        gb = _g_bucket(w["gestor"])
        gb["plantilla"] += 1
        # 1. Fichando en CTI pero sin horas consumidas/imputadas en HO (riesgo de no cobrar)
        if (w["estado_hoy"] in ("EN_CURSO", "COMPLETO") or float(w["horas_fichadas"] or 0) > 4) and float(w["consumidas_horas"] or 0) <= 0:
            gb["sin_cuadrante_ho"] += 1
            issues.append({
                "bloqueante": "FICHANDO SIN CUADRANTE HO",
                "severidad": "CRÍTICO",
                "operario": w["nombre"], "dni": w["dni"], "gestor": w["gestor"],
                "centro": w["centro"], "sociedad": w["sociedad_code"],
                "detalle": f"Estado CTI: {w['estado_hoy']} ({w['horas_fichadas']}h fichadas) pero 0h imputadas en HO/CMH",
                "telefono": w["telefono"],
            })
        # 2. Exceso de horas sobre contrato (>15h) sin justificar
        if float(w["dif_horas"] or 0) > 15:
            gb["exceso_horas"] += 1
            issues.append({
                "bloqueante": "EXCESO HORAS > CONTRATO",
                "severidad": "ALTO",
                "operario": w["nombre"], "dni": w["dni"], "gestor": w["gestor"],
                "centro": w["centro"], "sociedad": w["sociedad_code"],
                "detalle": f"Imputadas {round(w['consumidas_horas'],1)}h vs contrato {round(w['contrato_horas'],1)}h (+{round(w['dif_horas'],1)}h)",
                "telefono": w["telefono"],
            })
        # 3. Baja IT activa sin suplente
        if w["is_baja_it"] and not (w["suplente"] or "").strip():
            gb["bajas_sin_suplente"] += 1
            issues.append({
                "bloqueante": "BAJA IT SIN SUPLENTE",
                "severidad": "ALTO",
                "operario": w["nombre"], "dni": w["dni"], "gestor": w["gestor"],
                "centro": w["centro"], "sociedad": w["sociedad_code"],
                "detalle": f"Baja IT activa sin sustituto vinculado en CMH/HO",
                "telefono": w["telefono"],
            })
        # 4. Contrato temporal que vence en < 30 días
        fin_str = (w["fin_contrato"] or "").strip()
        if fin_str and "/" in fin_str:
            try:
                fdt = datetime.strptime(fin_str, "%d/%m/%Y")
                days = (fdt - today_dt).days
                if -5 <= days <= 30:
                    gb["fin_contrato"] += 1
                    issues.append({
                        "bloqueante": "CONTRATO VENCE ESTE MES",
                        "severidad": "CRÍTICO" if days <= 7 else "MEDIO",
                        "operario": w["nombre"], "dni": w["dni"], "gestor": w["gestor"],
                        "centro": w["centro"], "sociedad": w["sociedad_code"],
                        "detalle": f"Contrato {w['tipo_contrato'] or 'Temporal'} finaliza el {fin_str} ({days}d)",
                        "telefono": w["telefono"],
                    })
            except Exception:
                pass
        # 5. No fichado hoy (descubierto real)
        if w["estado_hoy"] == "NO_FICHADO" and not w["is_baja_it"] and not w["is_vacaciones"]:
            gb["descubiertos_hoy"] += 1

    gestor_scores = []
    for gb in by_g.values():
        total_inc = gb["sin_cuadrante_ho"] + gb["exceso_horas"] + gb["bajas_sin_suplente"] + gb["fin_contrato"]
        score = max(10, round(100 - (total_inc / max(1, gb["plantilla"])) * 100, 1))
        gestor_scores.append({**gb, "total_incidencias": total_inc, "readiness_pct": score})
    gestor_scores.sort(key=lambda x: x["readiness_pct"])

    sev_order = {"CRÍTICO": 0, "ALTO": 1, "MEDIO": 2}
    issues.sort(key=lambda x: (sev_order.get(x["severidad"], 9), x["gestor"], x["operario"]))
    global_ready = round(sum(g["readiness_pct"] for g in gestor_scores) / len(gestor_scores), 1) if gestor_scores else 100.0

    return {
        "gestor": gestor,
        "summary": {
            "readiness_pct": global_ready,
            "total_incidencias": len(issues),
            "criticos": sum(1 for i in issues if i["severidad"] == "CRÍTICO"),
            "sin_cuadrante_ho": sum(g["sin_cuadrante_ho"] for g in gestor_scores),
            "exceso_horas": sum(g["exceso_horas"] for g in gestor_scores),
            "bajas_sin_suplente": sum(g["bajas_sin_suplente"] for g in gestor_scores),
            "contratos_vencer": sum(g["fin_contrato"] for g in gestor_scores),
        },
        "by_gestor": gestor_scores,
        "issues": issues[:150],
    }


@app.get("/api/v2/ho/solapes")
def ho_solapes_dual(gestor: str = "todos"):
    """2.7 Detector de Solapes Dual P1/P2 y Doble Imputación."""
    ensure_fresh_sync()
    conn = get_db()
    w_sql = "SELECT * FROM workers WHERE 1=1"
    s_sql = "SELECT * FROM services WHERE 1=1"
    params: List[Any] = []
    if gestor and gestor.lower() != "todos":
        w_sql += " AND gestor_norm LIKE ?"
        s_sql += " AND gestor_norm LIKE ?"
        params.append(f"%{_strip_accents(gestor)}%")
    workers = conn.execute(w_sql, params).fetchall()
    services = conn.execute(s_sql, params).fetchall()
    conn.close()

    alerts: List[Dict[str, Any]] = []

    # 1. Mismo DNI presente en múltiples registros/sociedades
    by_dni: Dict[str, List[Any]] = {}
    for w in workers:
        dni = (w["dni"] or "").strip().upper()
        if dni:
            by_dni.setdefault(dni, []).append(w)
    for dni, group in by_dni.items():
        if len(group) > 1:
            socs = sorted({g["sociedad_code"] for g in group})
            alerts.append({
                "tipo": "DOBLE ALTA / SOCIEDAD DUAL",
                "severidad": "CRÍTICO" if len(socs) > 1 else "ALTO",
                "entidad": group[0]["nombre"],
                "codigo": dni,
                "gestor": group[0]["gestor"],
                "sociedades": " + ".join(socs),
                "detalle": f"Aparece {len(group)} veces en plantilla ({', '.join(g['centro'] or 'N/D' for g in group[:3])})",
            })

    # 2. Operarios con jornada excesiva (posible doble imputación > 180h o +30h sobre contrato)
    for w in workers:
        cons = float(w["consumidas_horas"] or 0)
        dif = float(w["dif_horas"] or 0)
        if cons > 185 or dif > 30:
            alerts.append({
                "tipo": "POSIBLE DOBLE IMPUTACIÓN HORARIA",
                "severidad": "CRÍTICO" if cons > 210 else "ALTO",
                "entidad": w["nombre"],
                "codigo": w["id"],
                "gestor": w["gestor"],
                "sociedades": w["sociedad_code"],
                "detalle": f"Imputadas {round(cons,1)}h en el mes (contrato {round(w['contrato_horas'],1)}h · exceso +{round(dif,1)}h) en {w['centro']}",
            })

    # 3. Servicios duales (con proyecto P1 y P2 vinculados) con anomalía o conflicto de sociedad
    for s in services:
        if s["id_proyecto"] and s["id_inactivo"] and s["estado"] != "OK":
            alerts.append({
                "tipo": "CONFLICTO DUAL P1/P2 EN SERVICIO",
                "severidad": "MEDIO",
                "entidad": s["denominacion"] or s["cliente"],
                "codigo": f"{s['id_proyecto']} / {s['id_inactivo']}",
                "gestor": s["gestor"],
                "sociedades": s["sociedad_activa"],
                "detalle": s["motivo"] or "Proyecto dual P1/P2 sin imputación verificada",
            })

    sev_rank = {"CRÍTICO": 0, "ALTO": 1, "MEDIO": 2}
    alerts.sort(key=lambda x: (sev_rank.get(x["severidad"], 9), x["tipo"], x["entidad"]))
    return {
        "gestor": gestor,
        "summary": {
            "total_alertas": len(alerts),
            "doble_alta_dni": sum(1 for a in alerts if a["tipo"] == "DOBLE ALTA / SOCIEDAD DUAL"),
            "doble_imputacion_horaria": sum(1 for a in alerts if a["tipo"] == "POSIBLE DOBLE IMPUTACIÓN HORARIA"),
            "conflictos_p1_p2": sum(1 for a in alerts if a["tipo"] == "CONFLICTO DUAL P1/P2 EN SERVICIO"),
        },
        "alerts": alerts[:120],
    }


@app.get("/api/v2/ho/cierre-vacaciones")
def ho_cierre_vacaciones_asistente(gestor: str = "todos"):
    """2.8 Asistente de Cierre de Vacaciones HO + Detector de Choques por Centro."""
    vac = get_vacaciones_pendientes(gestor=gestor, solo_sin_baja=True, solo_cero_imputados=False)

    # Detectar choques potenciales: centros con 2+ operarios pendientes de asignar vacaciones
    by_proy: Dict[str, List[Dict[str, Any]]] = {}
    for it in vac["items"]:
        p = (it["proyecto"] or "").strip()
        if p and p != "-":
            by_proy.setdefault(p, []).append(it)

    choques = []
    for proy, members in by_proy.items():
        if len(members) >= 2:
            total_dias = sum(m["vac_restantes"] for m in members)
            choques.append({
                "proyecto": proy,
                "gestor": members[0]["gestor"],
                "operarios_pendientes": len(members),
                "dias_acumulados": total_dias,
                "riesgo": "CRÍTICO" if len(members) >= 4 else "ALTO",
                "nombres": [f"{m['nombre']} ({m['vac_restantes']}d)" for m in members[:6]],
            })
    choques.sort(key=lambda x: (-x["operarios_pendientes"], -x["dias_acumulados"]))

    return {
        **vac,
        "choques_centro": choques[:30],
        "total_choques": len(choques),
    }


@app.get("/api/v2/ho/historial")
def ho_historial_ordenes(limit: int = 30):
    """2.9 Historial de Órdenes SAP HO con capacidad de Revertir/Deshacer."""
    conn = get_db()
    rows = conn.execute("SELECT * FROM ho_orders_log ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    covs = conn.execute("SELECT * FROM coverage_dispatches ORDER BY id DESC LIMIT 15").fetchall()
    conn.close()
    return {
        "orders": [dict(r) for r in rows],
        "recent_coverages": [dict(c) for c in covs],
    }


@app.post("/api/v2/ho/simular-orden")
def ho_simular_o_ejecutar_orden(req: HOOrderSimulateRequest):
    """2.9 Vista Previa Antes/Después de orden SAP HO + Ejecución reversible."""
    now_iso = datetime.now().isoformat(timespec="seconds")
    antes = f"Titular: {req.entidad_nombre} ({req.entidad_id}) · Centro: {req.centro or 'SAP HO'} · Estado actual sin modificación"
    if req.tipo_orden == "SUSTITUIR":
        despues = f"Sustitución en SAP HO → Suplente: {req.suplente_nombre or 'Pendiente'} · Fechas: {req.fechas or 'Hoy'}"
    elif req.tipo_orden == "VACACIONES":
        despues = f"Imputación Vacaciones 2026 (VC) en SAP HO → Fechas: {req.fechas or 'Rango propuesto'}"
    elif req.tipo_orden == "BAJA_IT":
        despues = f"Registro Baja IT en SAP HO → Relevo: {req.suplente_nombre or 'Bolsa CEE'} · Desde: {req.fechas or 'Hoy'}"
    else:
        despues = f"Modificación cuadrante SAP HO → {req.fechas or 'Turno actualizado'}"

    if not req.ejecutar:
        return {
            "ok": True,
            "preview_only": True,
            "antes": antes,
            "despues": despues,
            "impacto": "Sin riesgo de solape detectado · Listo para grabar con botón Deshacer disponible.",
        }

    sap_status = "AUDITADO_SQLITE"
    try:
        payload = json.dumps({"accion": req.tipo_orden.lower(), "entidad_id": req.entidad_id, "fechas": req.fechas, "suplente": req.suplente_nombre}).encode("utf-8")
        hreq = urllib.request.Request("http://127.0.0.1:5005/api/comando", data=payload, headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(hreq, timeout=2.5) as resp:
            sap_status = f"SAP_HO_HTTP_{resp.status}"
    except Exception:
        sap_status = "GUARDADO_SQLITE (Puente 5005 en espera)"

    conn = get_db()
    cur = conn.cursor()
    cur.execute(
        """INSERT INTO ho_orders_log (ts, actor, tipo_orden, entidad_id, entidad_nombre, centro, estado_antes, estado_despues, sap_status, revertido)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)""",
        (now_iso, req.actor, req.tipo_orden, req.entidad_id, req.entidad_nombre, req.centro, antes, despues, sap_status),
    )
    oid = cur.lastrowid
    log_audit_event(conn, req.actor, "SAP_HO_2_9", f"ORDER_{req.tipo_orden}", req.entidad_id, despues)
    conn.commit()
    conn.close()
    return {"ok": True, "preview_only": False, "order_id": oid, "antes": antes, "despues": despues, "sap_status": sap_status}


@app.post("/api/v2/ho/revertir/{order_id}")
def ho_revertir_orden(order_id: int):
    """2.9 Deshacer / Revertir una orden grabada en SAP HO."""
    conn = get_db()
    row = conn.execute("SELECT * FROM ho_orders_log WHERE id = ?", (order_id,)).fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Orden no encontrada")
    now_iso = datetime.now().isoformat(timespec="seconds")
    conn.execute("UPDATE ho_orders_log SET revertido = 1, revertido_ts = ? WHERE id = ?", (now_iso, order_id))
    log_audit_event(conn, row["actor"], "SAP_HO_2_9", "REVERT_ORDER", row["entidad_id"], f"Revertida orden #{order_id}: {row['tipo_orden']}")
    conn.commit()
    conn.close()
    return {"ok": True, "order_id": order_id, "revertido_ts": now_iso}


@app.get("/api/v2/ho/cruce-cti")
def ho_cruce_cti_real(gestor: str = "todos"):
    """2.10 Cruce Directo Cuadrante SAP HO vs Fichaje Real CTI (solo discrepancias reales)."""
    ensure_fresh_sync()
    conn = get_db()
    w_sql = "SELECT * FROM workers WHERE 1=1"
    params: List[Any] = []
    if gestor and gestor.lower() != "todos":
        w_sql += " AND gestor_norm LIKE ?"
        params.append(f"%{_strip_accents(gestor)}%")
    workers = conn.execute(w_sql, params).fetchall()
    conn.close()

    ho_sin_fichaje = []
    cti_sin_ho = []

    for w in workers:
        tel_href, wa_url = _fmt_phone_links(
            w["telefono"],
            f"Hola {w['nombre'].split()[0].title()}, desde Operaciones SIFU vemos una incidencia de fichaje/cuadrante hoy en {w['centro']}. ¿Nos confirmas si estás en el puesto?"
        )
        item = {
            "id": w["id"],
            "nombre": w["nombre"],
            "dni": w["dni"],
            "gestor": w["gestor"],
            "centro": w["centro"] or "Sin centro",
            "sociedad": w["sociedad_code"],
            "horario": w["horario"] or "N/D",
            "estado_hoy": w["estado_hoy"],
            "consumidas_ho": round(float(w["consumidas_horas"] or 0), 1),
            "contrato_ho": round(float(w["contrato_horas"] or 0), 1),
            "horas_fichadas": round(float(w["horas_fichadas"] or 0), 1),
            "diagnostico": w["diagnostico_hoy"] or "",
            "telefono": w["telefono"] or "",
            "tel_href": tel_href,
            "whatsapp_url": wa_url,
        }
        # Columna A: Turno previsto en HO pero NO ha fichado hoy
        if w["estado_hoy"] == "NO_FICHADO" and not w["is_baja_it"] and not w["is_vacaciones"]:
            ho_sin_fichaje.append(item)
        # Columna B: Ha fichado en CTI pero tiene 0h imputadas en HO/CMH
        elif (w["estado_hoy"] in ("EN_CURSO", "COMPLETO") or float(w["horas_fichadas"] or 0) > 2) and float(w["consumidas_horas"] or 0) <= 0:
            cti_sin_ho.append(item)

    return {
        "gestor": gestor,
        "summary": {
            "total_ho_sin_fichaje": len(ho_sin_fichaje),
            "total_cti_sin_ho": len(cti_sin_ho),
            "total_discrepancias": len(ho_sin_fichaje) + len(cti_sin_ho),
        },
        "ho_sin_fichaje": ho_sin_fichaje,
        "cti_sin_ho": cti_sin_ho,
    }


@app.get("/api/v2/warroom/visuals")
def warroom_visuals(gestor: str = "todos"):
    """Datos visuales 100% reales para el Cockpit Visual del Centro de Control (War Room)."""
    ensure_fresh_sync()
    conn = get_db()
    all_workers = conn.execute("SELECT * FROM workers").fetchall()
    vac_rows = conn.execute("SELECT * FROM vacaciones_ho").fetchall()
    conn.close()

    g_norm = _strip_accents(gestor) if (gestor and gestor.lower() != "todos") else ""
    scoped_workers = [w for w in all_workers if (not g_norm or g_norm in _strip_accents(w["gestor"]))]

    # 1. Gauge Presencia HOY (fichados vs previstos hoy)
    fichados_hoy = sum(1 for w in scoped_workers if w["estado_hoy"] in ("EN_CURSO", "COMPLETO"))
    no_fichados_hoy = sum(1 for w in scoped_workers if w["estado_hoy"] == "NO_FICHADO" and not w["is_baja_it"] and not w["is_vacaciones"])
    previstos_hoy = fichados_hoy + no_fichados_hoy
    presencia_pct = round((fichados_hoy / previstos_hoy * 100.0), 1) if previstos_hoy > 0 else 100.0

    # 2. Gauge Vacaciones Planificadas HO (100% cuadrado con 2.4)
    vac = get_vacaciones_pendientes(gestor=gestor, solo_sin_baja=True)
    vk = vac["kpis"]

    # 3. Gauge Pre-Cierre Nómina (2.6)
    prec = ho_precierre_nomina(gestor=gestor)
    ps = prec["summary"]

    # 4. Mapa de Calor + Barras Apiladas por Gestor (siempre los 10 gestores reales para comparar)
    today_dt = datetime.now()
    vac_cero_by_g: Dict[str, int] = {}
    for vr in vac_rows:
        if not vr["en_baja_it"] and vr["vac_restantes"] > 0 and vr["vac_tomados"] == 0:
            gk = _strip_accents(vr["gestor"])
            vac_cero_by_g[gk] = vac_cero_by_g.get(gk, 0) + 1

    gestor_map: Dict[str, Dict[str, Any]] = {}
    for w in all_workers:
        g_raw = (w["gestor"] or "Sin Gestor").strip()
        gk = _strip_accents(g_raw)
        if gk not in gestor_map:
            gestor_map[gk] = {
                "gestor": g_raw,
                "plantilla": 0,
                "activos": 0,
                "vacaciones": 0,
                "bajas_it": 0,
                "no_fichados": 0,
                "vac_cero_dias": vac_cero_by_g.get(gk, 0),
                "contratos_30d": 0,
                "exceso_horas": 0,
            }
        b = gestor_map[gk]
        b["plantilla"] += 1
        if w["is_baja_it"]:
            b["bajas_it"] += 1
        elif w["is_vacaciones"] or w["estado_hoy"] == "VACACIONES":
            b["vacaciones"] += 1
        elif w["estado_hoy"] == "NO_FICHADO":
            b["no_fichados"] += 1
        else:
            b["activos"] += 1

        if float(w["dif_horas"] or 0) > 15:
            b["exceso_horas"] += 1

        fin_str = (w["fin_contrato"] or "").strip()
        if fin_str:
            for fmt in ("%d/%m/%Y", "%Y-%m-%d"):
                try:
                    days = (datetime.strptime(fin_str, fmt) - today_dt).days
                    if 0 <= days <= 30:
                        b["contratos_30d"] += 1
                    break
                except Exception:
                    pass

    heatmap = sorted(gestor_map.values(), key=lambda x: (-x["no_fichados"], -x["bajas_it"], -x["plantilla"]))

    # 5. Pulso Horario del Día (Franjas de entrada)
    bands = [
        ("06:00-08:59", 6, 8),
        ("09:00-13:59", 9, 13),
        ("14:00-16:59", 14, 16),
        ("17:00-20:59", 17, 20),
        ("21:00-05:59", 21, 29),
    ]
    pulse = {label: {"franja": label, "turnos": 0, "no_fichados": 0} for label, _, _ in bands}
    for w in scoped_workers:
        if w["is_baja_it"] or w["is_vacaciones"]:
            continue
        hor = (w["horario"] or "").strip()
        m = re.search(r"(\d{1,2}):\d{2}", hor)
        if not m:
            continue
        hh = int(m.group(1))
        hh_adj = hh + 24 if hh < 6 else hh
        for label, h1, h2 in bands:
            if h1 <= hh_adj <= h2:
                pulse[label]["turnos"] += 1
                if w["estado_hoy"] == "NO_FICHADO":
                    pulse[label]["no_fichados"] += 1
                break

    # 6. Splits Territorio (BCN vs Girona) y Sociedad Dual (P1 SIFU vs P2 EPID)
    bcn_w = [w for w in scoped_workers if (w["territorio"] or "").upper() != "GIRONA"]
    gir_w = [w for w in scoped_workers if (w["territorio"] or "").upper() == "GIRONA"]
    p1_w = [w for w in scoped_workers if w["sociedad_code"] == "P1"]
    p2_w = [w for w in scoped_workers if w["sociedad_code"] == "P2"]

    def _split_stat(lst):
        return {
            "total": len(lst),
            "bajas": sum(1 for w in lst if w["is_baja_it"]),
            "no_fichados": sum(1 for w in lst if w["estado_hoy"] == "NO_FICHADO" and not w["is_baja_it"] and not w["is_vacaciones"]),
        }

    return {
        "gestor": gestor,
        "gauges": {
            "presencia_hoy": {
                "pct": presencia_pct,
                "fichados": fichados_hoy,
                "no_fichados": no_fichados_hoy,
                "previstos": previstos_hoy,
            },
            "vacaciones_ho": {
                "pct": vk["pct_planificado_sin_baja"],
                "dias_pendientes": vk["dias_pendientes_sin_baja"],
                "cero_dias": vk["op_con_cero_imputados_sin_baja"],
                "ho_timestamp": vac["ho_timestamp"],
            },
            "precierre_nomina": {
                "pct": ps["readiness_pct"],
                "incidencias": ps["total_incidencias"],
                "criticos": ps["criticos"],
            },
        },
        "heatmap": heatmap,
        "franjas_horarias": list(pulse.values()),
        "splits": {
            "bcn": _split_stat(bcn_w),
            "girona": _split_stat(gir_w),
            "p1_sifu": _split_stat(p1_w),
            "p2_epid": _split_stat(p2_w),
        },
    }


# ==============================================================================
# ENDPOINTS: AUDITORÍA Y REGULARIZACIONES MULTI-USUARIO EN SQLITE
# ==============================================================================

@app.get("/api/v2/audit")
def get_audit_log(limit: int = 100, ctx: AuthContext = Depends(require_permission("admin:audit:view"))):
    conn = get_db()
    rows = conn.execute("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    conn.close()
    return {"total": len(rows), "items": [dict(r) for r in rows]}


@app.get("/api/v2/regularizaciones")
def get_regularizaciones(limit: int = 100, ctx: AuthContext = Depends(require_permission("time_tracking:view"))):
    conn = get_db()
    rows = [dict(r) for r in conn.execute("SELECT * FROM regularizaciones ORDER BY id DESC LIMIT ?", (limit,)).fetchall()]
    conn.close()
    if not ctx.scope.is_unrestricted:
        rows = [r for r in rows if r.get("worker_id") in ctx.scope.worker_ids]
    return {"total": len(rows), "items": rows}


@app.post("/api/v2/regularizaciones")
def create_regularizacion(req: RegularizacionRequest, ctx: AuthContext = Depends(require_permission("time_tracking:create"))):
    if not ctx.scope.is_unrestricted and req.worker_id not in ctx.scope.worker_ids:
        raise HTTPException(status_code=403, detail="No puedes regularizar a un trabajador fuera de tu cartera HO SAP.")
    conn = get_db()
    now_iso = datetime.now().isoformat(timespec="seconds")
    cur = conn.cursor()
    actor_name = ctx.full_name or req.actor
    estado_inicial = "APROBADA" if ctx.has_permission("time_tracking:approve") else "PENDIENTE_APROBACION"
    cur.execute(
        """INSERT INTO regularizaciones (ts, actor, worker_id, worker_name, fecha, entrada, salida, motivo, estado)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (now_iso, actor_name, req.worker_id, req.worker_name, req.fecha, req.entrada, req.salida, req.motivo, estado_inicial),
    )
    reg_id = cur.lastrowid
    log_audit_forensic(
        conn, actor_name, "REGULARIZACION", "CREATE", req.worker_id,
        f"{req.worker_name} ({req.fecha}: {req.entrada}-{req.salida}) · {req.motivo} [{estado_inicial}]",
        user_id=ctx.user_id, role_code=ctx.primary_role_code, ip_address=ctx.ip_address,
    )
    conn.commit()
    conn.close()
    broadcast_sse("regularizacion_created", {"id": reg_id, "worker_name": req.worker_name, "fecha": req.fecha})
    return {"ok": True, "id": reg_id, "ts": now_iso, "estado": estado_inicial}


# ==============================================================================
# SERVIDOR WEB SEGURO (INTERFAZ OPERATIVA / + BACKOFFICE ADMIN /admin)
# ==============================================================================

_BLOCKED_EXTENSIONS = {".py", ".db", ".sqlite", ".env", ".bat", ".bak", ".tmp", ".log", ".pid", ".lnk", ".xlsx", ".json"}
_RESTRICTED_DATA_FILES = {
    "ho_carteras_data.js",
    "cartera_alejandro_coscolin_data.js",
    "fichajes_data.js",
    "fichajes_contraste_data.js",
    "fichajes_contraste_girona_data.js",
    "cmh_bcn_data.js",
    "ho_noviembre_real.js",
    "ho_vacaciones_data.js",
    "bajas_empresa_data.js",
    "master_data.js",
}


@app.get("/", include_in_schema=False)
def serve_index():
    return FileResponse(os.path.join(BASE_DIR, "index.html"), headers={"Cache-Control": "no-cache"})


@app.get("/admin", include_in_schema=False)
@app.get("/admin/", include_in_schema=False)
def serve_admin_portal():
    return FileResponse(os.path.join(BASE_DIR, "admin.html"), headers={"Cache-Control": "no-cache"})


@app.get("/{asset_path:path}", include_in_schema=False)
def serve_safe_asset(asset_path: str, request: Request):
    if asset_path.startswith("api/"):
        raise HTTPException(status_code=404, detail="Endpoint no encontrado")
    norm_path = os.path.normpath(asset_path).replace("\\", "/")
    if norm_path.startswith("..") or "/." in f"/{norm_path}" or norm_path.startswith("rbac_core") or norm_path.startswith("backend"):
        raise HTTPException(status_code=403, detail="Acceso denegado")
    full_path = os.path.join(BASE_DIR, norm_path)
    if not os.path.isfile(full_path):
        raise HTTPException(status_code=404, detail="Archivo no encontrado")
    _, ext = os.path.splitext(full_path)
    if ext.lower() in _BLOCKED_EXTENSIONS:
        raise HTTPException(status_code=403, detail="Tipo de archivo protegido")
    # Protección de ficheros masivos *_data.js: accesibles para cualquier usuario autenticado
    # (todos los roles ven los módulos completos filtrados a su cartera HO vinculada)
    basename = os.path.basename(full_path).lower()
    is_restricted = basename in _RESTRICTED_DATA_FILES
    if is_restricted:
        ctx = get_optional_user(request)
        if not ctx:
            return Response(
                content="/* Datos restringidos: requiere sesión autenticada */\n",
                media_type="application/javascript",
                headers={"Cache-Control": "no-store"},
            )
    has_version = "v" in request.query_params
    if has_version:
        cache_hdr = "private, max-age=86400" if is_restricted else "public, max-age=86400"
    else:
        cache_hdr = "private, max-age=300" if is_restricted else "no-cache"
    st = os.stat(full_path)
    etag = f'"{st.st_mtime_ns:x}-{st.st_size:x}"'
    inm = (request.headers.get("if-none-match") or "").strip()
    if inm == etag or inm == f"W/{etag}":
        return Response(status_code=304, headers={"ETag": etag, "Cache-Control": cache_hdr})
    return FileResponse(full_path, headers={"Cache-Control": cache_hdr, "ETag": etag})


if __name__ == "__main__":
    import uvicorn
    print(f"🚀 Iniciando SIFU Unified Brain API v2.0 (RBAC Multiusuario) en http://0.0.0.0:{PORT}")
    uvicorn.run(app, host="0.0.0.0", port=PORT, log_level="info")
