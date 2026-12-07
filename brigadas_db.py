# -*- coding: utf-8 -*-
"""
Esquema SQLite y utilidades base para el Módulo 5 — Brigadas BCN (Control Tower).
Se integra en sifu_enterprise.db junto con workers, services, audit_log y RBAC.
"""

import re
import sqlite3
import unicodedata
from datetime import datetime
from typing import Optional

DEFAULT_EXCEL_PATH = (
    r"C:\Users\acoscolin\OneDrive - GRUPO SIFU INTEGRACION LABORAL SL\DESCUBIERTOS-LIMPIEZA.xlsx"
)


def now_iso() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def today_iso() -> str:
    return datetime.now().strftime("%Y-%m-%d")


def norm_name(value: Optional[str]) -> str:
    """Normaliza nombres para cruces fiables sin tildes, dobles espacios ni mayúsculas."""
    if not value:
        return ""
    s = str(value).strip().upper()
    s = unicodedata.normalize("NFD", s)
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = re.sub(r"\s+", " ", s)
    return s


def parse_hhmm(val: Optional[str]) -> str:
    """Normaliza una hora a formato HH:MM o devuelve cadena vacía."""
    if val is None:
        return ""
    s = str(val).strip().upper().replace("H", ":").replace(".", ":")
    m = re.search(r"(\d{1,2})\s*:\s*(\d{2})", s)
    if m:
        hh = int(m.group(1))
        mm = int(m.group(2))
        if 0 <= hh <= 23 and 0 <= mm <= 59:
            return f"{hh:02d}:{mm:02d}"
    m2 = re.search(r"\b(\d{1,2})\b", s)
    if m2:
        hh = int(m2.group(1))
        if 0 <= hh <= 23:
            return f"{hh:02d}:00"
    return ""


def hhmm_to_minutes(hhmm: str) -> Optional[int]:
    if not hhmm or ":" not in hhmm:
        return None
    try:
        h, m = hhmm.split(":")[:2]
        return int(h) * 60 + int(m)
    except Exception:
        return None


def compute_hours(hora_inicio: str, hora_fin: str) -> float:
    m1 = hhmm_to_minutes(hora_inicio)
    m2 = hhmm_to_minutes(hora_fin)
    if m1 is None or m2 is None:
        return 0.0
    diff = m2 - m1
    if diff < 0:
        diff += 24 * 60  # turno nocturno
    return round(diff / 60.0, 2)


def intervals_overlap(s1: str, e1: str, s2: str, e2: str) -> bool:
    """Comprueba si dos franjas HH:MM se solapan (con tolerancia 0 min)."""
    a1, b1 = hhmm_to_minutes(s1), hhmm_to_minutes(e1)
    a2, b2 = hhmm_to_minutes(s2), hhmm_to_minutes(e2)
    if a1 is None or b1 is None or a2 is None or b2 is None:
        return False
    if b1 <= a1:
        b1 += 24 * 60
    if b2 <= a2:
        b2 += 24 * 60
    return a1 < b2 and a2 < b1


def infer_zona_operativa(poblacion_o_texto: Optional[str]) -> str:
    """Infiere la zona operativa de Barcelona a partir de la población o cliente."""
    t = norm_name(poblacion_o_texto)
    if not t:
        return "BCN_METRO"
    if any(k in t for k in ("AEROPUERTO", "VUELING", "T1", "T2", "PRAT")):
        return "AEROPUERTO"
    if any(
        k in t
        for k in (
            "HOSPITALET",
            "CORNELLA",
            "VILADECANS",
            "GAVA",
            "CASTELLDEFELS",
            "CERVELLO",
            "SANT BOI",
            "ESPLUGUES",
            "SANT JOAN DESPI",
            "SANT JUST",
            "SANT FELIU",
            "MARTORELL",
            "MOLINS",
            "PALLEJA",
            "PLAZA EUROPA",
        )
    ):
        return "BAIX_LLOBREGAT"
    if any(
        k in t
        for k in (
            "SANTA COLOMA",
            "BADALONA",
            "SANT ADRIA",
            "BESOS",
            "MONTCADA",
        )
    ):
        return "BESOS"
    if any(
        k in t
        for k in (
            "SABADELL",
            "TERRASSA",
            "SANT CUGAT",
            "RUBI",
            "CERDANYOLA",
            "RIPOLLET",
            "BARBERA",
            "GRANOLLERS",
            "MOLLET",
            "PARETS",
        )
    ):
        return "VALLES"
    if any(k in t for k in ("MATARO", "PREMIA", "VILASSAR", "MASNOU", "PINEDA", "CALELLA")):
        return "MARESME"
    if any(k in t for k in ("VILAFRANCA", "VILANOVA", "SITGES", "SANT PERE DE RIBES")):
        return "GARRAF_PENEDES"
    if any(k in t for k in ("BARCELONA", "BCN", "22@", "DIAGONAL", "URQUINAONA", "SANTS", "EIXAMPLE")):
        return "BCN_CIUDAD"
    return "BCN_METRO"


def calc_cae_semaforo(
    formacion_ok: str,
    accesos_ok: str,
    revision_medica_ok: str,
    documentacion_ok: str,
) -> str:
    vals = [
        (formacion_ok or "PENDIENTE").upper(),
        (accesos_ok or "PENDIENTE").upper(),
        (revision_medica_ok or "PENDIENTE").upper(),
        (documentacion_ok or "PENDIENTE").upper(),
    ]
    if any(v in ("BLOQUEADO", "CADUCADO", "RECHAZADO", "NO") for v in vals):
        return "ROJO"
    if all(v in ("OK", "SI", "NO_APLICA") for v in vals):
        return "VERDE"
    return "AMARILLO"


def init_brigadas_db(conn: sqlite3.Connection) -> None:
    """Crea todas las tablas e índices del Módulo 5 — Brigadas BCN de forma idempotente."""
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS brigada_workers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sap_worker_id TEXT DEFAULT NULL,
            nombre TEXT NOT NULL,
            nombre_normalizado TEXT NOT NULL,
            telefono TEXT DEFAULT '',
            categoria TEXT NOT NULL DEFAULT 'BRIGADA',
            es_brigada INTEGER NOT NULL DEFAULT 1,
            es_emergencias INTEGER NOT NULL DEFAULT 0,
            es_jefe_brigada INTEGER NOT NULL DEFAULT 0,
            es_preparador INTEGER NOT NULL DEFAULT 0,
            vehiculo_empresa INTEGER NOT NULL DEFAULT 0,
            vehiculo_propio INTEGER NOT NULL DEFAULT 0,
            tiene_moto INTEGER NOT NULL DEFAULT 0,
            matricula TEXT DEFAULT '',
            poblacion TEXT DEFAULT '',
            zona_operativa TEXT DEFAULT 'BCN_METRO',
            max_horas_dia REAL NOT NULL DEFAULT 8.0,
            estado TEXT NOT NULL DEFAULT 'ACTIVO',
            suplente_habitual_1 TEXT DEFAULT '',
            suplente_habitual_2 TEXT DEFAULT '',
            observaciones TEXT DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_bw_norm_name ON brigada_workers(nombre_normalizado);

        CREATE TABLE IF NOT EXISTS brigada_uncovered (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            code TEXT UNIQUE NOT NULL,
            import_hash TEXT DEFAULT NULL,
            fecha TEXT NOT NULL,
            service_id TEXT DEFAULT NULL,
            cliente TEXT NOT NULL,
            centro TEXT DEFAULT '',
            zona_operativa TEXT DEFAULT 'BCN_METRO',
            gestor_id TEXT DEFAULT '',
            gestor_nombre TEXT DEFAULT '',
            trabajador_ausente_id TEXT DEFAULT NULL,
            trabajador_ausente_nombre TEXT DEFAULT '',
            motivo TEXT NOT NULL DEFAULT 'OTRO',
            hora_inicio TEXT NOT NULL DEFAULT '',
            hora_fin TEXT NOT NULL DEFAULT '',
            horas REAL NOT NULL DEFAULT 0,
            prioridad TEXT NOT NULL DEFAULT 'MEDIA',
            requiere_vehiculo INTEGER NOT NULL DEFAULT 0,
            requiere_cae INTEGER NOT NULL DEFAULT 0,
            estado TEXT NOT NULL DEFAULT 'PENDIENTE',
            observaciones TEXT DEFAULT '',
            created_by_id TEXT DEFAULT '',
            created_by_name TEXT DEFAULT 'Sistema',
            created_at TEXT NOT NULL,
            updated_by_id TEXT DEFAULT '',
            updated_by_name TEXT DEFAULT 'Sistema',
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_bu_fecha_estado ON brigada_uncovered(fecha, estado);
        CREATE INDEX IF NOT EXISTS idx_bu_cliente ON brigada_uncovered(cliente);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_bu_import_hash ON brigada_uncovered(import_hash) WHERE import_hash IS NOT NULL;

        CREATE TABLE IF NOT EXISTS brigada_assignments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uncovered_id INTEGER NOT NULL REFERENCES brigada_uncovered(id) ON DELETE CASCADE,
            worker_id INTEGER NOT NULL REFERENCES brigada_workers(id),
            estado_asignacion TEXT NOT NULL DEFAULT 'PROPUESTO',
            score_motor REAL DEFAULT 0,
            score_breakdown_json TEXT DEFAULT '{}',
            motivo_rechazo TEXT DEFAULT '',
            assigned_by_id TEXT DEFAULT '',
            assigned_by_name TEXT DEFAULT 'Sistema',
            assigned_at TEXT NOT NULL,
            confirmed_at TEXT DEFAULT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ba_uncovered ON brigada_assignments(uncovered_id);
        CREATE INDEX IF NOT EXISTS idx_ba_worker ON brigada_assignments(worker_id, estado_asignacion);

        CREATE TABLE IF NOT EXISTS brigada_absences (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            import_hash TEXT DEFAULT NULL,
            worker_id INTEGER NOT NULL REFERENCES brigada_workers(id),
            tipo TEXT NOT NULL DEFAULT 'VACACIONES',
            fecha_inicio TEXT NOT NULL,
            fecha_fin TEXT NOT NULL,
            estado TEXT NOT NULL DEFAULT 'APROBADA',
            observaciones TEXT DEFAULT '',
            created_by_name TEXT DEFAULT 'Sistema',
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_babs_dates ON brigada_absences(worker_id, fecha_inicio, fecha_fin);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_babs_hash ON brigada_absences(import_hash) WHERE import_hash IS NOT NULL;

        CREATE TABLE IF NOT EXISTS brigada_medical_permits (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            import_hash TEXT DEFAULT NULL,
            worker_id INTEGER NOT NULL REFERENCES brigada_workers(id),
            fecha TEXT NOT NULL,
            tipo TEXT NOT NULL DEFAULT 'VISITA_MEDICA',
            hora_inicio TEXT DEFAULT '',
            hora_fin TEXT DEFAULT '',
            restriccion_tipo TEXT DEFAULT 'FRANJA',
            restriccion_texto TEXT DEFAULT '',
            created_by_name TEXT DEFAULT 'Sistema',
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_bmp_fecha ON brigada_medical_permits(fecha, worker_id);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_bmp_hash ON brigada_medical_permits(import_hash) WHERE import_hash IS NOT NULL;

        CREATE TABLE IF NOT EXISTS brigada_recurrences (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            import_hash TEXT DEFAULT NULL,
            service_id TEXT DEFAULT NULL,
            cliente TEXT NOT NULL,
            tipo_trabajo TEXT NOT NULL DEFAULT 'CRISTALES',
            frecuencia TEXT NOT NULL DEFAULT 'MENSUAL',
            dia_preferente TEXT DEFAULT '',
            operarios_req INTEGER NOT NULL DEFAULT 1,
            horas_estimadas REAL NOT NULL DEFAULT 4.0,
            observaciones TEXT DEFAULT '',
            activa INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_brec_hash ON brigada_recurrences(import_hash) WHERE import_hash IS NOT NULL;

        CREATE TABLE IF NOT EXISTS brigada_special_services (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            import_hash TEXT DEFAULT NULL,
            recurrence_id INTEGER DEFAULT NULL REFERENCES brigada_recurrences(id),
            service_id TEXT DEFAULT NULL,
            cliente TEXT NOT NULL,
            centro TEXT DEFAULT '',
            tipo_trabajo TEXT NOT NULL DEFAULT 'CRISTALES',
            fecha TEXT NOT NULL,
            hora_inicio TEXT DEFAULT '',
            hora_fin TEXT DEFAULT '',
            horas REAL DEFAULT 0,
            responsable_id INTEGER DEFAULT NULL REFERENCES brigada_workers(id),
            gestor_id TEXT DEFAULT '',
            gestor_nombre TEXT DEFAULT '',
            estado TEXT NOT NULL DEFAULT 'PROGRAMADO',
            frecuencia TEXT DEFAULT 'PUNTUAL',
            fecha_ultima_intervencion TEXT DEFAULT NULL,
            observaciones TEXT DEFAULT '',
            created_by_name TEXT DEFAULT 'Sistema',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_bss_fecha ON brigada_special_services(fecha, estado);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_bss_hash ON brigada_special_services(import_hash) WHERE import_hash IS NOT NULL;

        CREATE TABLE IF NOT EXISTS brigada_special_assignees (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            special_service_id INTEGER NOT NULL REFERENCES brigada_special_services(id) ON DELETE CASCADE,
            worker_id INTEGER NOT NULL REFERENCES brigada_workers(id),
            rol TEXT DEFAULT 'OPERARIO',
            UNIQUE(special_service_id, worker_id)
        );

        CREATE TABLE IF NOT EXISTS brigada_cae (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            worker_id INTEGER NOT NULL REFERENCES brigada_workers(id),
            service_id TEXT DEFAULT NULL,
            cliente TEXT NOT NULL,
            formacion_ok TEXT NOT NULL DEFAULT 'PENDIENTE',
            accesos_ok TEXT NOT NULL DEFAULT 'PENDIENTE',
            revision_medica_ok TEXT NOT NULL DEFAULT 'PENDIENTE',
            documentacion_ok TEXT NOT NULL DEFAULT 'PENDIENTE',
            semaforo TEXT NOT NULL DEFAULT 'AMARILLO',
            jira_ticket TEXT DEFAULT '',
            fecha_actualizacion TEXT DEFAULT '',
            fecha_caducidad TEXT DEFAULT NULL,
            observaciones TEXT DEFAULT '',
            UNIQUE(worker_id, cliente)
        );
        CREATE INDEX IF NOT EXISTS idx_bcae_cliente ON brigada_cae(cliente, semaforo);

        CREATE TABLE IF NOT EXISTS brigada_whatsapp_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            assignment_id INTEGER DEFAULT NULL REFERENCES brigada_assignments(id),
            special_service_id INTEGER DEFAULT NULL REFERENCES brigada_special_services(id),
            worker_id INTEGER NOT NULL REFERENCES brigada_workers(id),
            telefono TEXT DEFAULT '',
            mensaje TEXT NOT NULL,
            canal TEXT NOT NULL DEFAULT 'WA_WEB_LINK',
            estado_envio TEXT NOT NULL DEFAULT 'GENERADO',
            respuesta TEXT DEFAULT NULL,
            wa_message_id TEXT DEFAULT NULL,
            sent_by_name TEXT DEFAULT 'Sistema',
            sent_at TEXT NOT NULL,
            responded_at TEXT DEFAULT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_bwa_assign ON brigada_whatsapp_log(assignment_id);
        """
    )

    # Migración segura de columnas adicionales para la Hoja Viva estilo Excel y sync HO SAP (Gerard Serra)
    try:
        cols = {r[1] for r in conn.execute("PRAGMA table_info(brigada_uncovered)").fetchall()}
        if "obs_color" not in cols:
            conn.execute("ALTER TABLE brigada_uncovered ADD COLUMN obs_color TEXT DEFAULT ''")
        if "trabajador_texto" not in cols:
            conn.execute("ALTER TABLE brigada_uncovered ADD COLUMN trabajador_texto TEXT DEFAULT ''")
        wcols = {r[1] for r in conn.execute("PRAGMA table_info(brigada_workers)").fetchall()}
        for cname, cdef in [
            ("dni", "TEXT DEFAULT ''"),
            ("gestor_sap", "TEXT DEFAULT ''"),
            ("horas_semana", "REAL DEFAULT 0"),
            ("tipo_contrato", "TEXT DEFAULT ''"),
            ("en_equipo_gerard", "INTEGER DEFAULT 0"),
        ]:
            if cname not in wcols:
                conn.execute(f"ALTER TABLE brigada_workers ADD COLUMN {cname} {cdef}")
    except Exception:
        pass

    # Migrar registros legacy de brigada_parts si existiesen
    try:
        has_legacy = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='brigada_parts'"
        ).fetchone()
        if has_legacy:
            rows = conn.execute("SELECT * FROM brigada_parts").fetchall()
            for r in rows:
                r = dict(r)
                h = f"legacy_part_{r['id']}"
                exists = conn.execute(
                    "SELECT id FROM brigada_special_services WHERE import_hash = ?", (h,)
                ).fetchone()
                if not exists:
                    ts = r.get("created_at") or now_iso()
                    conn.execute(
                        """
                        INSERT INTO brigada_special_services
                        (import_hash, cliente, centro, tipo_trabajo, fecha, horas, gestor_id,
                         gestor_nombre, estado, observaciones, created_by_name, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            h,
                            r.get("cliente") or "SIN CLIENTE",
                            r.get("centro") or "",
                            (r.get("tipo_trabajo") or "LIMPIEZA_ESPECIAL").upper(),
                            (r.get("fecha") or today_iso())[:10],
                            float(r.get("horas_estimadas") or 0),
                            r.get("gestor_id") or "",
                            r.get("gestor_nombre") or "",
                            (r.get("estado") or "PENDIENTE").upper(),
                            r.get("observaciones") or "",
                            r.get("created_by_name") or "Migración Legacy",
                            ts,
                            r.get("updated_at") or ts,
                        ),
                    )
    except Exception:
        pass

    conn.commit()
