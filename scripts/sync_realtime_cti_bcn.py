# -*- coding: utf-8 -*-
"""
RECONCILIACIÓN TOTAL Y SINCRONIZACIÓN EN TIEMPO REAL: CTI FICHAJES BCN (0801) - VERSIÓN PYTHON
Actualiza los trabajadores de Barcelona con los marcajes reales de Noviembre.
Alinea 100% las carteras de gestores con SAP HO (ho_carteras_cache.json + ho_cuadrantes_cache.json):
 - Maria Cristina Valencia Jaramillo (00052055) -> Sonia Cañete (00066957)
 - Alejandro Coscolin (00062620) -> 17 trabajadores reales en Barcelona (INDRA 22@, UNÍSONO/Wurth, Brigada BCN)
"""

import os
import sys
import re
import json
import time
from datetime import datetime

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from bcn_canonical_rules import (
    atomic_write_text,
    atomic_write_json,
    FileSyncLock,
    apply_coscolin_bcn_overrides_to_carteras,
)
from gcalidad_live_fetcher import (
    fetch_gcalidad_live,
    merge_raw_lists,
    normalize_name as norm_gcalidad_name,
)

BASE_DIR = os.path.dirname(SCRIPT_DIR)
_NOW = datetime.now()
ACTIVE_MONTH = _NOW.strftime("%Y-%m")
_HIST_CANDIDATE = os.path.join(BASE_DIR, "fichajes_historico", f"{ACTIVE_MONTH}.json")
if not os.path.exists(_HIST_CANDIDATE):
    ACTIVE_MONTH = "2026-11"
    _HIST_CANDIDATE = os.path.join(BASE_DIR, "fichajes_historico", "2026-11.json")

HIST_FILE = _HIST_CANDIDATE
CACHE_FILE = os.path.join(BASE_DIR, "ho_carteras_cache.json")
CACHE_JS_FILE = os.path.join(BASE_DIR, "ho_carteras_data.js")
FC_FILE = os.path.join(BASE_DIR, "fichajes_contraste_bcn.json")
HO_NOV_JSON = os.path.join(BASE_DIR, "ho_noviembre_real.json")
HO_NOV_JS = os.path.join(BASE_DIR, "ho_noviembre_real.js")
CMH_JSON = os.path.join(BASE_DIR, "cmh_bcn_dataset.json")
CMH_JS = os.path.join(BASE_DIR, "cmh_bcn_data.js")
FC_DATA_JS = os.path.join(BASE_DIR, "fichajes_contraste_data.js")
LOCK_FILE = os.path.join(BASE_DIR, ".fichajes_sync.lock")

# Cartera canónica real de Alejandro Coscolin en Barcelona (0801): 17 operarios
# Verificada directamente contra ho_cuadrantes_cache.json (PROY015730 INDRA, PROY014012/SVO05099 UNISONO/WURTH, PGOC018081L BRIGADA)
COSCOLIN_BCN_OVERRIDES = {
    "00043863": {"servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "INDRA"},
    "00020855": {"servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "INDRA"},
    "00041438": {"servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "INDRA"},
    "00024905": {"servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "INDRA"},
    "00058319": {"servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "INDRA"},
    "00011668": {"servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "INDRA"},
    "00018191": {"servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "INDRA"},
    "00027091": {"servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "INDRA"},
    "00056973": {"servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "INDRA"},
    "00063558": {"servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "INDRA"},
    "00033962": {"servicio": "UNISONO BARCELONA / WURTH EIXAMPLE", "sector": "LIMPIEZA"},
    "00057602": {"servicio": "UNISONO BARCELONA (PROY014012-P1)", "sector": "LIMPIEZA"},
    "00052570": {"servicio": "UNISONO BARCELONA (PROY014012-P1)", "sector": "LIMPIEZA"},
    "00054875": {"servicio": "UNISONO BARCELONA (PROY014012-P1)", "sector": "LIMPIEZA"},
    "00064500": {"servicio": "UNISONO BARCELONA (PROY014012-P1)", "sector": "LIMPIEZA"},
    "00001571": {"servicio": "PGOC018081L - PGO LIMPIEZA BARCELONA (BRIGADA)", "sector": "BRIGADA"},
    "00005815": {"servicio": "PGOC018081L - PGO LIMPIEZA BARCELONA (BRIGADA)", "sector": "BRIGADA"},
}

COSCOLIN_BCN_MISSING_RECORDS = [
    {
        "id": "00052570",
        "id_empleado": "00052570",
        "nombre": "MONICA CALLADO GARCIA",
        "dni": "46406858B",
        "servicio": "UNISONO BARCELONA (PROY014012-P1)",
        "cliente": "UNISONO SOLUCIONES DE NEGOCIO, S.A.",
        "sector": "LIMPIEZA",
        "division": "0801 - BARCELONA",
        "sociedad": "SIFU, S.L.",
        "gestor_id": "00062620",
        "gestor_nombre": "ALEJANDRO COSCOLIN PEREGRÍN",
        "gestor_corto": "Alejandro Coscolin",
        "manager": "ALEJANDRO COSCOLIN PEREGRÍN",
        "empresa_badge": "🏢 SIFU",
        "empresa_grupo": "SIFU",
        "horario_habitual": "06:20 a 09:20",
        "en_baja": False,
        "isBaja": False,
        "isBajaIT": False,
        "isVacaciones": False,
        "de_vacaciones": False,
        "consumidas": 0,
        "contrato": 63.0,
        "dif": -63.0,
        "meses": {"2026-11": {"dias": {}, "resumen": {"dias_trabajados": 0, "horas_totales": 0.0, "incidencias": 0}}},
        "dias_fichados": 0
    },
    {
        "id": "00054875",
        "id_empleado": "00054875",
        "nombre": "SIDI AHMED BOUHADI",
        "dni": "X3009818S",
        "servicio": "UNISONO BARCELONA (PROY014012-P1)",
        "cliente": "UNISONO SOLUCIONES DE NEGOCIO, S.A.",
        "sector": "LIMPIEZA",
        "division": "0801 - BARCELONA",
        "sociedad": "SIFU, S.L.",
        "gestor_id": "00062620",
        "gestor_nombre": "ALEJANDRO COSCOLIN PEREGRÍN",
        "gestor_corto": "Alejandro Coscolin",
        "manager": "ALEJANDRO COSCOLIN PEREGRÍN",
        "empresa_badge": "🏢 SIFU",
        "empresa_grupo": "SIFU",
        "horario_habitual": "06:00 a 09:30 / 16:00 a 18:00",
        "en_baja": False,
        "isBaja": False,
        "isBajaIT": False,
        "isVacaciones": False,
        "de_vacaciones": False,
        "consumidas": 0,
        "contrato": 115.5,
        "dif": -115.5,
        "meses": {"2026-11": {"dias": {}, "resumen": {"dias_trabajados": 0, "horas_totales": 0.0, "incidencias": 0}}},
        "dias_fichados": 0
    },
    {
        "id": "00064500",
        "id_empleado": "00064500",
        "nombre": "CARLOS ALFREDO MEDRANO MARTINEZ",
        "dni": "26565267Z",
        "servicio": "UNISONO BARCELONA (PROY014012-P1)",
        "cliente": "UNISONO SOLUCIONES DE NEGOCIO, S.A.",
        "sector": "LIMPIEZA",
        "division": "0801 - BARCELONA",
        "sociedad": "SIFU, S.L.",
        "gestor_id": "00062620",
        "gestor_nombre": "ALEJANDRO COSCOLIN PEREGRÍN",
        "gestor_corto": "Alejandro Coscolin",
        "manager": "ALEJANDRO COSCOLIN PEREGRÍN",
        "empresa_badge": "🏢 SIFU",
        "empresa_grupo": "SIFU",
        "horario_habitual": "06:00 a 14:00 (1 día activo HO)",
        "en_baja": False,
        "isBaja": False,
        "isBajaIT": False,
        "isVacaciones": False,
        "de_vacaciones": False,
        "consumidas": 0,
        "contrato": 8.0,
        "dif": -8.0,
        "meses": {"2026-11": {"dias": {"10": {"estado": "DESCANSO", "marcajes": []}}, "resumen": {"dias_trabajados": 0, "horas_totales": 0.0, "incidencias": 0}}},
        "dias_fichados": 0
    }
]

def norm_gestor(name, gestor_id=None):
    if gestor_id == '00060598': return 'Jordi Giménez'
    if gestor_id == '00065945': return 'Liana Garayshina'
    if gestor_id == '00001370': return 'Julio Ortiz'
    if gestor_id == '00010085': return 'José García'
    if gestor_id == '00015251': return 'Albert Sánchez'
    if gestor_id == '00027631': return 'Alba Valverde'
    if gestor_id == '00066957': return 'Sonia Cañete'
    if gestor_id == '00063967': return 'Adrià Serrano'
    if gestor_id == '00062620': return 'Alejandro Coscolin'

    if not name: return 'Sin Gestor'
    n = name.lower()
    for c, repl in [('á','a'), ('é','e'), ('í','i'), ('ó','o'), ('ú','u'), ('ñ','n')]:
        n = n.replace(c, repl)
    if 'gimenez' in n or 'jordi' in n: return 'Jordi Giménez'
    if 'garayshina' in n or 'liana' in n: return 'Liana Garayshina'
    if 'ortiz' in n or 'julio' in n: return 'Julio Ortiz'
    if 'garcia' in n or 'jose' in n: return 'José García'
    if 'sanchez' in n or 'albert' in n: return 'Albert Sánchez'
    if 'valverde' in n or 'alba' in n: return 'Alba Valverde'
    if 'canete' in n or 'sonia' in n: return 'Sonia Cañete'
    if 'serrano' in n or 'adria' in n: return 'Adrià Serrano'
    if 'coscolin' in n or 'alejandro' in n: return 'Alejandro Coscolin'
    return name

def _parse_hhmm_to_sec(hora_str: str):
    if not hora_str or ":" not in str(hora_str):
        return None
    try:
        parts = str(hora_str).strip().split(":")
        h = int(parts[0])
        m = int(parts[1])
        s = int(parts[2]) if len(parts) > 2 else 0
        return h * 3600 + m * 60 + s
    except Exception:
        return None


def _shift_start_minutes(turno_previsto: str):
    if not turno_previsto:
        return None
    m = re.search(r"(\d{1,2}):(\d{2})", str(turno_previsto))
    if not m:
        return None
    return int(m.group(1)) * 60 + int(m.group(2))


def _merge_live_gcalidad_into_workers(workers, live_res):
    """Inyecta los marcajes reales descargados de GCalidad en meses[ACTIVE_MONTH].dias."""
    if not live_res or not live_res.get("ok"):
        return 0, 0

    bcn_punches = [p for p in (live_res.get("normalized") or []) if p.get("deco") != "1701"]
    gir_raw = [r for r in (live_res.get("raw_records") or []) if str(r.get("DECO") or "").strip() == "1701"]

    # Guardar marcajes reales de Girona (1701) en fichajes_girona.json para que build_unified_coscolin los use
    if gir_raw:
        fg_path = os.path.join(BASE_DIR, "fichajes_girona.json")
        prev_fg_list = []
        if os.path.exists(fg_path):
            try:
                with open(fg_path, "r", encoding="utf-8") as f:
                    prev_fg_list = json.load(f).get("fichajes") or []
            except Exception:
                prev_fg_list = []
        merged_gir = merge_raw_lists(prev_fg_list, gir_raw, month_prefix=ACTIVE_MONTH)
        fg_payload = {
            "fecha_sincronizacion": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "periodo": {"desde": f"01/{ACTIVE_MONTH.split('-')[1]}/{ACTIVE_MONTH.split('-')[0]}", "hasta": live_res.get("hasta")},
            "delegacion": "SIFU - SIFU GIRONA",
            "gerencia": "SIFU",
            "total_registros": len(merged_gir),
            "fichajes": merged_gir,
        }
        atomic_write_json(fg_path, fg_payload, indent=2)

    by_id = {}
    by_dni = {}
    by_name = {}
    for w in workers:
        nid = str(w.get("id") or w.get("id_empleado") or "").zfill(8)
        ndni = str(w.get("dni") or "").upper().strip()
        nnom = norm_gcalidad_name(w.get("nombre") or "")
        if nid and nid != "00000000":
            by_id[nid] = w
        if ndni:
            by_dni[ndni] = w
        if nnom:
            by_name[nnom] = w

    added_punches = 0
    touched_workers = set()
    for p in bcn_punches:
        if p.get("month_key") != ACTIVE_MONTH or not p.get("day_key"):
            continue
        w = (
            (p["usercod"] and by_id.get(p["usercod"]))
            or (p["userdni"] and by_dni.get(p["userdni"]))
            or (p["usernom"] and by_name.get(p["usernom"]))
        )
        if not w:
            continue

        meses = w.setdefault("meses", {})
        m = meses.setdefault(ACTIVE_MONTH, {"dias": {}, "resumen": {}})
        dias = m.setdefault("dias", {})
        d_key = p["day_key"]
        dia_info = dias.setdefault(d_key, {"marcajes": [], "horas_trabajadas": 0, "estado": "FUTURO"})
        marcajes = dia_info.setdefault("marcajes", [])

        existing_keys = {(str(x.get("hora") or "")[:8], bool(x.get("isEntrada", x.get("tipo") == "Entrada"))) for x in marcajes}
        k = (str(p["hora"])[:8], bool(p["isEntrada"]))
        if k not in existing_keys:
            marcajes.append({
                "hora": p["hora"],
                "tipo": p["tipo"],
                "isEntrada": p["isEntrada"],
                "punto": p["punto"] or w.get("servicio") or "Sede Barcelona",
                "descanso": False,
                "canal": p["origen"],
                "origen": p["origen"],
            })
            added_punches += 1
            touched_workers.add(str(w.get("id") or w.get("dni") or ""))

        marcajes.sort(key=lambda x: str(x.get("hora") or ""))

    return len(touched_workers), added_punches


def _compute_paired_hours(marcajes: list) -> float:
    """Emparejamiento secuencial CTI (Entrada->Salida) para turnos continuos y partidos."""
    if not marcajes:
        return 0.0
    total_sec = 0
    open_ent = None
    for m in marcajes:
        is_ent = bool(m.get("isEntrada") or m.get("tipo") == "Entrada")
        sec = _parse_hhmm_to_sec(m.get("hora"))
        if sec is None:
            continue
        if is_ent:
            if open_ent is None:
                open_ent = sec
        else:
            if open_ent is not None:
                diff = sec - open_ent
                if diff < 0:
                    diff += 86400
                if 0 < diff <= 20 * 3600:
                    total_sec += diff
                open_ent = None
    return round(total_sec / 3600.0, 2)


def _recompute_day_info(d_key: str, dia_info: dict, now_dt: datetime, is_baja_global: bool, is_vac_global: bool, is_no_contratado: bool = False):
    if not str(d_key).isdigit():
        return
    d_int = int(d_key)
    today_int = now_dt.day
    marcajes = dia_info.get("marcajes") or []

    if marcajes:
        marcajes.sort(key=lambda x: str(x.get("hora") or ""))
        ent = next((m for m in marcajes if m.get("isEntrada") or m.get("tipo") == "Entrada"), None)
        sal = next((m for m in reversed(marcajes) if not m.get("isEntrada") and m.get("tipo") == "Salida"), None)
        last_m = marcajes[-1]
        last_is_ent = bool(last_m.get("isEntrada") or last_m.get("tipo") == "Entrada")

        horas_calc = _compute_paired_hours(marcajes)

        if ent and not last_is_ent:
            dia_info["estado"] = "COMPLETO"
            dia_info["horas_calculadas"] = horas_calc
            dia_info["horas_trabajadas"] = horas_calc
        elif ent and last_is_ent:
            if d_int == today_int:
                dia_info["estado"] = "EN_CURSO"
                s1 = _parse_hhmm_to_sec(ent.get("hora"))
                now_sec = now_dt.hour * 3600 + now_dt.minute * 60 + now_dt.second
                if s1 is not None and now_sec >= s1:
                    dia_info["horas_trabajadas"] = round((now_sec - s1) / 3600.0, 2)
            else:
                dia_info["estado"] = "INCOMPLETO_SIN_SALIDA"
        elif sal and not ent:
            dia_info["estado"] = "SIN_ENTRADA"
        return

    if d_int > today_int:
        return

    if is_no_contratado:
        dia_info["estado"] = "NO_CONTRATADO"
        return
    cur_st = str(dia_info.get("estado") or "").upper()
    if cur_st in ("BAJA_IT", "VACACIONES", "DESCANSO", "NO_CONTRATADO", "SIN_TURNO_ASIGNADO", "INACTIVO_SIN_CUADRANTE"):
        return
    if is_baja_global:
        dia_info["estado"] = "BAJA_IT"
        return
    if is_vac_global and cur_st in ("FUTURO", ""):
        dia_info["estado"] = "VACACIONES"
        return

    if cur_st in ("FUTURO", "PLANIFICADO", "SIN_MARCAJE", ""):
        tp = str(dia_info.get("turno_previsto") or "").strip()
        tp_up = tp.upper()
        if not tp or "SIN TURNO" in tp_up or "DESCANSO" in tp_up:
            dia_info["estado"] = "DESCANSO"
            return
        start_min = _shift_start_minutes(tp)
        now_min = now_dt.hour * 60 + now_dt.minute
        if d_int == today_int and start_min is not None and now_min < (start_min + 15):
            dia_info["estado"] = "PLANIFICADO"
        else:
            dia_info["estado"] = "SIN_MARCAJE"


def _detect_reference_day(workers):
    today_day = f"{datetime.now().day:02d}"
    days_with_punches = set()
    for w in workers:
        dias = ((w.get("meses") or {}).get(ACTIVE_MONTH) or {}).get("dias") or {}
        for d_key, d_info in dias.items():
            if (d_info or {}).get("marcajes"):
                days_with_punches.add(str(d_key).zfill(2))
    if today_day in days_with_punches:
        return today_day, today_day
    if days_with_punches:
        latest = max(days_with_punches, key=lambda x: int(x) if x.isdigit() else 0)
        return latest, today_day
    return today_day, today_day

def run_sync(fetch_web: bool = True, full_month: bool = False):
    t_start = time.time()
    print(f"[SYNC CTI PY] Iniciando sincronización canónica ({ACTIVE_MONTH})...")
    with FileSyncLock(LOCK_FILE, timeout=60.0):
        _run_sync_locked(t_start, fetch_web=fetch_web, full_month=full_month)

def _run_sync_locked(t_start, fetch_web: bool = True, full_month: bool = False):
    with open(HIST_FILE, "r", encoding="utf-8") as f:
        hist_data = json.load(f)

    workers = hist_data.get("trabajadores") or hist_data.get("data") or []
    # Eliminar posibles registros ficticios obsoletos y deduplicar por ID
    workers = [w for w in workers if str(w.get("id") or w.get("id_empleado") or "").zfill(8) != "00046521"]
    existing_ids = {str(w.get("id") or w.get("id_empleado") or "").zfill(8) for w in workers}
    for mrec in COSCOLIN_BCN_MISSING_RECORDS:
        if mrec["id"] not in existing_ids:
            workers.append(json.loads(json.dumps(mrec)))
            existing_ids.add(mrec["id"])

    if fetch_web:
        try:
            # Si faltan días previos o se solicita explícitamente, bajar mes completo; si no, últimos 2 días
            live_res = fetch_gcalidad_live(days_back=2, full_month=full_month)
            w_cnt, p_cnt = _merge_live_gcalidad_into_workers(workers, live_res)
            print(f"[SYNC CTI PY] GCalidad vivo ({live_res.get('desde')}..{live_res.get('hasta')}): {live_res.get('total')} registros ({live_res.get('by_del')}), {p_cnt} nuevos en {w_cnt} operarios.")
        except Exception as web_err:
            print(f"[SYNC CTI PY] Aviso descargando GCalidad en vivo (se mantiene caché local): {web_err}")

    ref_day, today_day = _detect_reference_day(workers)
    print(f"[SYNC CTI PY] Total trabajadores: {len(workers)} | Día ref CTI: {ref_day} (Calendario: {today_day})")

    # Cargar cache canónico de HO y empleados activos SAP HO
    canonical_map = {}
    if os.path.exists(CACHE_FILE):
        with open(CACHE_FILE, "r", encoding="utf-8") as f:
            cache_json = json.load(f)
            for w in cache_json.get("trabajadores", []):
                nid = str(w.get("id", "")).zfill(8)
                ndni = str(w.get("dni", "")).upper().strip()
                if nid: canonical_map[nid] = w
                if ndni: canonical_map[ndni] = w

    emp_active_map = {}
    emp_cache_path = os.path.join(BASE_DIR, "ho_employees_cache.json")
    if os.path.exists(emp_cache_path):
        try:
            with open(emp_cache_path, "r", encoding="utf-8") as f:
                emp_json = json.load(f)
                for ev in (emp_json.get("by_name") or {}).values():
                    eid = str(ev.get("id_empleado") or "").zfill(8)
                    edni = str(ev.get("dni") or "").upper().strip()
                    if eid and eid != "00000000": emp_active_map[eid] = ev
                    if edni: emp_active_map[edni] = ev
        except Exception:
            pass

    # Gestores oficiales y sus IDs
    GESTOR_ID_MAP = {
        'Jordi Giménez': '00060598',
        'Liana Garayshina': '00065945',
        'Julio Ortiz': '00001370',
        'José García': '00010085',
        'Albert Sánchez': '00015251',
        'Alba Valverde': '00027631',
        'Sonia Cañete': '00066957',
        'Adrià Serrano': '00063967',
        'Alejandro Coscolin': '00062620'
    }
    GESTOR_FULL_MAP = {
        'Jordi Giménez': 'JORDI GIMENEZ FERRER',
        'Liana Garayshina': 'LIANA GARAYSHINA',
        'Julio Ortiz': 'JULIO ORTIZ SANCHEZ',
        'José García': 'JOSE GARCIA QUESADA',
        'Albert Sánchez': 'ALBERT SANCHEZ PADROSA',
        'Alba Valverde': 'ALBA VALVERDE CEREZO',
        'Sonia Cañete': 'SONIA CAÑETE CÁRDENAS PERAL',
        'Adrià Serrano': 'ADRIÀ SERRANO VIU',
        'Alejandro Coscolin': 'ALEJANDRO COSCOLIN PEREGRÍN'
    }

    countWithPunches = 0
    countDay10Activos = 0
    countBajas = 0
    countVacaciones = 0
    countDescansos = 0
    countDescubiertos = 0

    for w in workers:
        nid = str(w.get("id") or w.get("id_empleado") or "").zfill(8)
        ndni = str(w.get("dni") or "").upper().strip()
        canon = canonical_map.get(nid) or canonical_map.get(ndni)

        if canon:
            w["gestor_id"] = canon.get("gestor_id")
            w["gestor_nombre"] = canon.get("responsable_rrhh")
            w["gestor_corto"] = canon.get("responsable_corto")
            w["manager"] = canon.get("responsable_rrhh")
            if canon.get("cliente_principal"):
                w["servicio"] = canon.get("cliente_principal")
                w["cliente"] = canon.get("cliente_principal")
            if canon.get("tipo_contrato"):
                w["tipo_contrato"] = canon.get("tipo_contrato")
            if canon.get("horario_habitual"):
                w["horario_habitual"] = canon.get("horario_habitual")

        # Regla canónica permanente: Cartera Barcelona (0801) de Alejandro Coscolin (17 operarios reales HO)
        if nid in COSCOLIN_BCN_OVERRIDES:
            ov = COSCOLIN_BCN_OVERRIDES[nid]
            w["gestor_id"] = '00062620'
            w["gestor_nombre"] = 'ALEJANDRO COSCOLIN PEREGRÍN'
            w["gestor_corto"] = 'Alejandro Coscolin'
            w["manager"] = 'ALEJANDRO COSCOLIN PEREGRÍN'
            w["servicio"] = ov["servicio"]
            w["sector"] = ov["sector"]
            w["division"] = '0801 - BARCELONA'
            w["delegacion"] = '0801 - BARCELONA'
            w["territorio"] = 'BARCELONA'
            w["es_barcelona"] = True
            w["es_girona"] = False

        # Regla explícita de seguridad: Maria Cristina Valencia Jaramillo (00052055) pertenece a Sonia Cañete
        if nid == '00052055' or 'VALENCIA JARAMILLO' in (w.get("nombre") or "").upper():
            w["gestor_id"] = '00066957'
            w["gestor_nombre"] = 'SONIA CAÑETE CÁRDENAS PERAL'
            w["gestor_corto"] = 'Sonia Cañete'
            w["manager"] = 'SONIA CAÑETE CÁRDENAS PERAL'
            w["servicio"] = 'PIE SSCC SIFU SL (QUERCUS SERVICIOS CORPORATIVOS, S.L)'
            w["cliente"] = 'QUERCUS SERVICIOS CORPORATIVOS, S.L'

        # Normalizar nombre corto de gestor
        short_name = norm_gestor(w.get("gestor_corto") or w.get("gestor_nombre"), w.get("gestor_id"))
        w["gestor_corto"] = short_name
        if short_name in GESTOR_ID_MAP:
            w["gestor_id"] = GESTOR_ID_MAP[short_name]
            w["gestor_nombre"] = GESTOR_FULL_MAP[short_name]
            w["manager"] = GESTOR_FULL_MAP[short_name]

        # Marcajes del mes activo
        meses = w.setdefault("meses", {})
        m = meses.setdefault(ACTIVE_MONTH, {"dias": {}, "resumen": {}})
        dias = m.setdefault("dias", {})

        now_dt = datetime.now()
        has_recent_punch = any(
            (d_info or {}).get("marcajes")
            for dk, d_info in dias.items()
            if dk.isdigit() and int(dk) >= max(1, now_dt.day - 4)
        )
        has_any_punch_month = any((d_info or {}).get("marcajes") for d_info in dias.values() if isinstance(d_info, dict))

        # Fuente de verdad de Baja IT: SAP HO (ho_carteras_cache) + ausencia de marcajes recientes
        if has_recent_punch:
            isBaja = False
        elif canon is not None:
            isBaja = bool(canon.get("en_baja"))
        else:
            isBaja = False if has_any_punch_month else bool(w.get("isBajaIT") or w.get("isBaja") or w.get("en_baja"))

        w["isBaja"] = isBaja
        w["isBajaIT"] = isBaja
        w["en_baja"] = isBaja

        # Detectar posible baja de empresa / finiquito vencido en SAP HO
        emp_rec = emp_active_map.get(nid) or emp_active_map.get(ndni)
        finiquito_pasado = False
        if emp_rec and emp_rec.get("fecha_finiquito"):
            m_fin = re.search(r"/Date\((\d+)\)/", str(emp_rec.get("fecha_finiquito")))
            if m_fin:
                try:
                    dt_fin = datetime.fromtimestamp(int(m_fin.group(1)) / 1000.0)
                    if dt_fin < now_dt.replace(day=1, hour=0, minute=0, second=0, microsecond=0) and not has_any_punch_month:
                        finiquito_pasado = True
                except Exception:
                    pass
        w["posible_baja_empresa"] = bool(finiquito_pasado or (not emp_rec and not has_any_punch_month and not isBaja))

        isVacaciones = bool((canon and canon.get("de_vacaciones")) if canon is not None else (w.get("isVacaciones") or w.get("de_vacaciones")))
        w["isVacaciones"] = isVacaciones
        w["de_vacaciones"] = isVacaciones

        # Si SAP HO confirma que ya no está de baja, limpiar BAJA_IT fantasma de los días recientes/hoy
        if not isBaja:
            for dStr, diaInfo in dias.items():
                if isinstance(diaInfo, dict) and str(diaInfo.get("estado") or "").upper() == "BAJA_IT":
                    diaInfo["estado"] = "FUTURO"

        # Recalcular estado diario real (elimina estados FUTURO en días pasados o el día en curso)
        for dStr, diaInfo in dias.items():
            if isinstance(diaInfo, dict):
                _recompute_day_info(dStr, diaInfo, now_dt, isBaja, isVacaciones, is_no_contratado=finiquito_pasado)

        # Fichajes ordenados
        allFichajes = []
        daysSorted = sorted(dias.keys(), key=lambda x: int(x) if x.isdigit() else 0, reverse=True)
        month_mm_yyyy = f"{ACTIVE_MONTH.split('-')[1]}/{ACTIVE_MONTH.split('-')[0]}"
        for dStr in daysSorted:
            diaInfo = dias[dStr]
            marcajes = diaInfo.get("marcajes") or []
            for marc in marcajes:
                allFichajes.append({
                    "fecha": f"{str(dStr).zfill(2)}/{month_mm_yyyy}",
                    "hora": marc.get("hora"),
                    "tipo": marc.get("tipo"),
                    "isEntrada": marc.get("isEntrada", marc.get("tipo") == "Entrada"),
                    "punto": marc.get("punto") or w.get("servicio") or "Sede Barcelona",
                    "canal": marc.get("canal") or ("📱 App GPS" if marc.get("origen") == "APP" else "☎️ CTI"),
                    "origen": marc.get("origen") or "CTI",
                    "descanso": bool(marc.get("descanso", False))
                })

        if allFichajes:
            countWithPunches += 1
            w["fichajes"] = allFichajes
            w["ultimo_fichaje"] = allFichajes[0]
        else:
            w["fichajes"] = []
            w["ultimo_fichaje"] = None

        # Estado de hoy: prioridad absoluta a marcajes reales del día en curso (today_day)
        dia_ref_info = dias.get(ref_day) or {}
        dia_today_info = dias.get(today_day) or dia_ref_info
        today_marcajes = dia_today_info.get("marcajes") or []
        today_day_estado = str(dia_today_info.get("estado") or "").upper()

        if today_marcajes:
            if today_day_estado == "EN_CURSO":
                w["estado_hoy"] = 'EN_CURSO'
                w["diagnostico_hoy"] = '🔵 En turno activo (fichaje de entrada registrado en CTI)'
            elif today_day_estado == "SIN_ENTRADA":
                w["estado_hoy"] = 'NO_FICHADO'
                w["diagnostico_hoy"] = '🚨 Salida registrada sin marcaje de entrada previo'
            else:
                w["estado_hoy"] = 'COMPLETO'
                w["diagnostico_hoy"] = '🟢 Turno completado con marcajes CTI de entrada y salida'
            countDay10Activos += 1
        elif isBaja or today_day_estado == 'BAJA_IT':
            w["estado_hoy"] = 'BAJA_IT'
            w["isBajaIT"] = True
            w["isBaja"] = True
            w["diagnostico_hoy"] = '🩺 En situación de Incapacidad Temporal (Baja IT)'
            countBajas += 1
        elif isVacaciones or today_day_estado == 'VACACIONES':
            w["estado_hoy"] = 'VACACIONES'
            w["isVacaciones"] = True
            w["diagnostico_hoy"] = '🏖️ En periodo de vacaciones / permiso'
            countVacaciones += 1
        elif today_day_estado in ('DESCANSO', 'SIN_TURNO_ASIGNADO', 'NO_CONTRATADO'):
            w["estado_hoy"] = 'DESCANSO'
            w["diagnostico_hoy"] = '☕ Día de descanso programado en cuadrante'
            countDescansos += 1
        elif today_day_estado == 'PLANIFICADO':
            w["estado_hoy"] = 'PLANIFICADO'
            w["diagnostico_hoy"] = f"⏳ Turno previsto ({dia_today_info.get('turno_previsto') or 'pendiente de inicio'})"
            countDescansos += 1
        else:
            w["estado_hoy"] = 'NO_FICHADO'
            tp_txt = dia_today_info.get('turno_previsto')
            w["diagnostico_hoy"] = f"🚨 Sin llamada de presencia CTI (turno {tp_txt})" if tp_txt else '🚨 Sin llamada de presencia CTI en el turno programado'
            countDescubiertos += 1

        diasConFichaje = len([k for k, v in dias.items() if v.get("marcajes")])
        horasTotales = round(sum(
            float(v.get("horas_trabajadas") or 0)
            for v in dias.values() if v.get("marcajes")
        ), 2)
        w["dias_fichados"] = diasConFichaje
        m["resumen"] = {
            "dias_trabajados": diasConFichaje,
            "horas_totales": horasTotales,
            "incidencias": (m.get("resumen") or {}).get("incidencias", 0)
        }

    # Guardar fichajes_historico/<mes>.json y fichajes_contraste_bcn.json de forma atómica
    now_str = datetime.now().strftime("%d/%m/%Y, %H:%M:%S")
    now_iso = datetime.now().isoformat()
    trabajando_ahora = sum(1 for w in workers if w.get("estado_hoy") == "EN_CURSO")
    finalizados_hoy = sum(1 for w in workers if w.get("estado_hoy") == "COMPLETO")
    horas_mes_tot = round(sum(float(((w.get("meses") or {}).get(ACTIVE_MONTH, {}).get("resumen") or {}).get("horas_totales") or 0) for w in workers), 2)

    hist_data["fecha_sincronizacion"] = now_str
    hist_data["generado_iso"] = now_iso
    hist_data["mes_actual"] = ACTIVE_MONTH
    hist_data["mes_referencia"] = ACTIVE_MONTH
    hist_data["dia_referencia"] = ref_day
    hist_data["dia_calendario"] = today_day
    hist_data["total_trabajadores"] = len(workers)
    hist_data["sync_salud"] = {
        "total": len(workers),
        "ok": countDay10Activos + countDescansos + countBajas + countVacaciones,
        "fallidos": countDescubiertos,
        "sin_acceso": 0,
        "obsoletos": 0,
        "intervalo_min": 10,
        "en_curso": False,
    }
    hist_data["kpis"] = {
        "trabajando_ahora": trabajando_ahora,
        "finalizados_hoy": finalizados_hoy,
        "fichados_hoy": countDay10Activos,
        "no_fichados_hoy_previstos": countDescubiertos,
        "bajas": countBajas,
        "vacaciones": countVacaciones,
        "descanso_hoy": countDescansos,
        "incidencias_hoy": countDescubiertos,
        "horas_mes_total": horas_mes_tot,
    }
    hist_data["trabajadores"] = workers

    atomic_write_json(HIST_FILE, hist_data, indent=2)
    atomic_write_json(FC_FILE, hist_data, indent=2)

    # Guardar ho_noviembre_real.json y ho_noviembre_real.js de forma atómica
    ho_nov = {
        "mes": ACTIVE_MONTH,
        "dia_referencia": ref_day,
        "dia_calendario": today_day,
        "generado": datetime.now().isoformat(),
        "total_trabajadores": len(workers),
        "trabajadores": workers
    }
    atomic_write_json(HO_NOV_JSON, ho_nov, indent=2)
    atomic_write_text(HO_NOV_JS, f"window.HO_NOVIEMBRE_REAL = {json.dumps(ho_nov, ensure_ascii=False)};\n")

    # Reconciliar cmh_bcn_dataset.json y cmh_bcn_data.js
    with open(CMH_JSON, "r", encoding="utf-8") as f:
        cmh_list = json.load(f)

    cmh_list = [cw for cw in cmh_list if str(cw.get("id", "")).zfill(8) != "00046521"]
    worker_by_dni = {str(w.get("dni", "")).upper().strip(): w for w in workers if w.get("dni")}
    worker_by_id = {str(w.get("id", "")).zfill(8): w for w in workers if w.get("id")}
    cmh_existing_ids = set()

    for cw in cmh_list:
        norm_id = str(cw.get("id", "")).zfill(8)
        cmh_existing_ids.add(norm_id)
        norm_dni = str(cw.get("dniGcalidad") or cw.get("dni") or "").upper().strip()
        matched = worker_by_dni.get(norm_dni) or worker_by_id.get(norm_id)
        if matched:
            cw["manager"] = matched.get("gestor_nombre")
            cw["gestor_id"] = matched.get("gestor_id")
            cw["gestor_corto"] = matched.get("gestor_corto")
            cw["centroServicio"] = matched.get("servicio") or cw.get("centroServicio")
            cw["isBajaIT"] = bool(matched.get("isBajaIT"))
            cw["isVacaciones"] = bool(matched.get("isVacaciones"))
            cw["ultimoFichajeGcalidad"] = matched.get("ultimo_fichaje")
            cw["diasFichadosGcalidad"] = matched.get("dias_fichados", 0)
            cw["horasFichadasGcalidad"] = round(float(((matched.get("meses") or {}).get(ACTIVE_MONTH, {}).get("resumen") or {}).get("horas_totales") or 0), 2)
            cw["estadoHoyGcalidad"] = matched.get("estado_hoy")
            if matched.get("estado_hoy") in ('COMPLETO', 'EN_CURSO'):
                cw["semaforoGcalidad"] = 'ok'
            elif matched.get("estado_hoy") == 'BAJA_IT':
                cw["semaforoGcalidad"] = 'baja'
            elif matched.get("estado_hoy") == 'DESCANSO':
                cw["semaforoGcalidad"] = 'noficha'
            else:
                cw["semaforoGcalidad"] = 'nook'

    for w in workers:
        wid = str(w.get("id", "")).zfill(8)
        if wid and wid not in cmh_existing_ids:
            est = w.get("estado_hoy", "NO_FICHADO")
            cmh_list.append({
                "id": wid,
                "empleado": w.get("nombre", ""),
                "consumidas": 0,
                "contrato": w.get("contrato", 80.0),
                "dif": -w.get("contrato", 80.0),
                "extComp": None,
                "division": "BARCELONA",
                "sociedad": w.get("sociedad", "SIFU, S.L."),
                "manager": w.get("gestor_nombre"),
                "gestor_id": w.get("gestor_id"),
                "tipoServicio": w.get("sector", "LIMPIEZA"),
                "centroServicio": w.get("servicio", "UNISONO BARCELONA"),
                "isBajaIT": bool(w.get("isBajaIT")),
                "isVacaciones": bool(w.get("isVacaciones")),
                "suplente": "",
                "gcalidadMatch": True,
                "dniGcalidad": w.get("dni", ""),
                "diasFichadosGcalidad": w.get("dias_fichados", 0),
                "horasFichadasGcalidad": round(float(((w.get("meses") or {}).get(ACTIVE_MONTH, {}).get("resumen") or {}).get("horas_totales") or 0), 2),
                "estadoHoyGcalidad": est,
                "semaforoGcalidad": "ok" if est in ("COMPLETO", "EN_CURSO") else ("baja" if est == "BAJA_IT" else ("noficha" if est == "DESCANSO" else "nook")),
                "ultimoFichajeGcalidad": w.get("ultimo_fichaje"),
                "gestor_corto": w.get("gestor_corto")
            })
            cmh_existing_ids.add(wid)

    atomic_write_json(CMH_JSON, cmh_list, indent=2)
    atomic_write_text(CMH_JS, f"window.CMH_BCN_DATASET = {json.dumps(cmh_list, ensure_ascii=False)};\n")

    # Sincronizar también ho_carteras_cache.json y ho_carteras_data.js de forma atómica
    if os.path.exists(CACHE_FILE):
        try:
            with open(CACHE_FILE, "r", encoding="utf-8") as f:
                hc_data = json.load(f)
            hc_data = apply_coscolin_bcn_overrides_to_carteras(hc_data)
            atomic_write_json(CACHE_FILE, hc_data, indent=2)
            atomic_write_text(CACHE_JS_FILE, f"window.HO_CARTERAS_PAYLOAD = {json.dumps(hc_data, ensure_ascii=False)};\n")
        except Exception as hc_err:
            print(f"[SYNC CTI PY] Aviso actualizando ho_carteras: {hc_err}")

    # Guardar fichajes_contraste_data.js
    fc_payload = {
        "schema_version": 2,
        "fecha_sincronizacion": now_str,
        "dia_referencia": ref_day,
        "dia_calendario": today_day,
        "generado_iso": datetime.now().isoformat(),
        "duracion_seg": round(time.time() - t_start, 2),
        "mes_actual": ACTIVE_MONTH,
        "meses_disponibles": [ACTIVE_MONTH, "2026-10"] if ACTIVE_MONTH != "2026-10" else ["2026-10"],
        "delegacion": "0801 - BARCELONA",
        "sync_salud": {
            "total": len(workers),
            "ok": countDay10Activos + countDescansos + countBajas + countVacaciones,
            "fallidos": countDescubiertos,
            "sin_acceso": 0,
            "intervalo_min": 15
        },
        "kpis": {
            "total_trabajadores": len(workers),
            "fichados_hoy": countDay10Activos,
            "bajas_hoy": countBajas,
            "vacaciones_hoy": countVacaciones,
            "descanso_hoy": countDescansos,
            "descubiertos_hoy": countDescubiertos
        },
        "total_trabajadores": len(workers),
        "trabajadores": workers
    }
    atomic_write_text(FC_DATA_JS, f"window.FICHAJES_CONTRASTE_PAYLOAD = {json.dumps(fc_payload, ensure_ascii=False)};\n")

    # Regenerar Cartera Unificada Alejandro Coscolin (17 BCN + 46 Girona = 63)
    try:
        script_dir = os.path.dirname(os.path.abspath(__file__))
        if script_dir not in sys.path:
            sys.path.insert(0, script_dir)
        import build_unified_coscolin_authoritative
        build_unified_coscolin_authoritative.build()
    except Exception as u_err:
        print(f"[SYNC CTI PY] Aviso regenerando cartera unificada: {u_err}")

    print(f"[SYNC CTI PY] Sincronización exitosa: {len(workers)} trabajadores procesados.")

if __name__ == "__main__":
    no_web = "--no-web" in sys.argv
    full_month = "--full-month" in sys.argv
    run_sync(fetch_web=not no_web, full_month=full_month)
