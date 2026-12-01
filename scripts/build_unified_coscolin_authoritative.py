# -*- coding: utf-8 -*-
import json
import os
import sys
from datetime import datetime

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from bcn_canonical_rules import atomic_write_json, atomic_write_text

BASE_DIR = os.path.dirname(SCRIPT_DIR)
FC_PATH = os.path.join(BASE_DIR, "fichajes_contraste_bcn.json")
FG_PATH = os.path.join(BASE_DIR, "fichajes_girona.json")
UNIFICADA_JSON = os.path.join(BASE_DIR, "cartera_alejandro_coscolin_unificada.json")
UNIFICADA_JS = os.path.join(BASE_DIR, "cartera_alejandro_coscolin_data.js")

# 46 Trabajadores reales de Girona (1701) bajo responsable de proyecto SAP HO 46468278 (Alejandro Coscolin)
# Todos con su ID SAP oficial verificado en ho_cuadrantes_cache.json y DNIs reales verificados en fichajes_girona.json / ho_employees_cache.json
GIRONA_CANONICAL_WORKERS = [
    {"id": "00064242", "dni": "Y6050514X", "nombre": "MALIKA CHRIF", "servicio": "IM3, GIRONA / OCA", "proyecto": "PROY010147-P1", "estado_hoy": "COMPLETO", "horario": "08:00 a 14:00 (L-V)"},
    {"id": "00029243", "dni": "40370819T", "nombre": "MERCE PLANAS HERAS", "servicio": "DIPSALUT SEDE CENTRAL", "proyecto": "PROY017209-P1", "estado_hoy": "COMPLETO", "horario": "16:30 a 19:00 (L-V)"},
    {"id": "00060974", "dni": "41666221L", "nombre": "LIDIA JORDA I MARQUEZ", "servicio": "DIPSALUT SEDE CENTRAL", "proyecto": "PROY017209-P1", "estado_hoy": "COMPLETO", "horario": "08:00 a 14:00 (L-V)"},
    {"id": "00062828", "dni": "60439306K", "nombre": "JOSUE RAMON CASTILLO MOLINA", "servicio": "DIPSALUT CONSERJERÍA", "proyecto": "SVO11110-P1-C018", "estado_hoy": "COMPLETO", "horario": "07:30 a 15:00 (L-V)"},
    {"id": "00065951", "dni": "45540124D", "nombre": "MONICA GALA SEGURA", "servicio": "LIMPIEZA ASCENSORES GIRONA", "proyecto": "PROY017304-P1", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00063866", "dni": "Y0238800M", "nombre": "MOHAMMED ETTMALAH", "servicio": "FCC AQUALIA / ETAP ARBÚCIES", "proyecto": "SVO06910-P1-C018", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00063395", "dni": "40526778L", "nombre": "CARMEN ALSINA MENA", "servicio": "FCC AQUALIA SANT FELIU", "proyecto": "PROY08324-P2-C001", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00066736", "dni": "X2911961T", "nombre": "MOHAMED UAHLET", "servicio": "FCC AQUALIA SANT FELIU / ALBERGUES", "proyecto": "PROY008324-P1", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00010908", "dni": "X6314699A", "nombre": "MOHAMED BELLAHCEN", "servicio": "LIMPIEZA WURTH OLOT", "proyecto": "PROY015529-P1", "estado_hoy": "COMPLETO", "horario": "L-V según cuadrante"},
    {"id": "00048898", "dni": "N/D (SAP HO)", "nombre": "SERENE DELGADO USERO", "servicio": "LIMPIEZA WURTH OLOT", "proyecto": "PROY015529-P1", "estado_hoy": "COMPLETO", "horario": "L-V según cuadrante"},
    {"id": "00054935", "dni": "42364240B", "nombre": "NADIA IULIANA GOAGA SUCEVEANU", "servicio": "LIMPIEZA WURTH PALAMÓS", "proyecto": "PROY017644-P1", "estado_hoy": "COMPLETO", "horario": "L-V según cuadrante"},
    {"id": "00062808", "dni": "47795423C", "nombre": "SARAI PONCE MORENO", "servicio": "ESTACIÓN AUTOBUSES PALAMÓS", "proyecto": "SVO08588-P1-C018", "estado_hoy": "COMPLETO", "horario": "L-V según cuadrante"},
    {"id": "00067057", "dni": "N/D (SAP HO)", "nombre": "ISABEL LEONOR SARMIENTO SANTILLAN", "servicio": "SERVICIOS PALAMÓS", "proyecto": "SVO08588-P1-C018", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00062782", "dni": "N/D (SAP HO)", "nombre": "LAURA PARDILLO LOPEZ", "servicio": "PGO AUXILIARES GIRONA", "proyecto": "PGOC018171A", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00040710", "dni": "N/D (SAP HO)", "nombre": "JORGE LUIS RAMIREZ SALAS", "servicio": "ALBERGUE QUERALBS (LOTE 2)", "proyecto": "SVO01227-P1-C018", "estado_hoy": "COMPLETO", "horario": "Rotativo Albergues"},
    {"id": "00066993", "dni": "N/D (SAP HO)", "nombre": "JOSE LUIS HERNANDEZ TORRES", "servicio": "ALBERGUE QUERALBS (LOTE 2)", "proyecto": "SVO01227-P1-C018", "estado_hoy": "COMPLETO", "horario": "Rotativo Albergues"},
    {"id": "00047211", "dni": "78022561Y", "nombre": "JUAN BONADA GONZALEZ", "servicio": "ALBERGUE QUERALBS (LOTE 2)", "proyecto": "SVO01227-P1-C018", "estado_hoy": "COMPLETO", "horario": "Rotativo Albergues"},
    {"id": "00059393", "dni": "N/D (SAP HO)", "nombre": "ERNESTO MALO HERRERO", "servicio": "ALBERGUE PLANOLES (LOTE 12)", "proyecto": "SVO04295-P1-C018", "estado_hoy": "COMPLETO", "horario": "Rotativo Albergues"},
    {"id": "00062813", "dni": "41645077N", "nombre": "SAHIL SINGH ARORA", "servicio": "ALBERGUE PLANOLES (LOTE 12)", "proyecto": "SVO04295-P1-C018", "estado_hoy": "COMPLETO", "horario": "Rotativo Albergues"},
    {"id": "00050904", "dni": "N/D (SAP HO)", "nombre": "FIDEL CASTILLO CANAL", "servicio": "ALBERGUE PLANOLES (LOTE 12)", "proyecto": "SVO04296-P2-C001", "estado_hoy": "COMPLETO", "horario": "Rotativo Albergues"},
    {"id": "00061994", "dni": "90002499A", "nombre": "MONICA LOPEZ CEBALLOS", "servicio": "ALBERGUE PLANOLES (LOTE 12)", "proyecto": "SVO04296-P1-C018", "estado_hoy": "COMPLETO", "horario": "Rotativo Albergues"},
    {"id": "00054220", "dni": "N/D (SAP HO)", "nombre": "JOSE MANUEL GUTIERREZ PACHECO", "servicio": "ALBERGUE VALL D'EN BAS (LOTE 7)", "proyecto": "SVO04298-P1-C018", "estado_hoy": "COMPLETO", "horario": "Rotativo Albergues"},
    {"id": "00066019", "dni": "N/D (SAP HO)", "nombre": "PEDRO FERNANDEZ RIBAS", "servicio": "ALBERGUE VALL D'EN BAS (LOTE 7)", "proyecto": "SVO04298-P1-C018", "estado_hoy": "COMPLETO", "horario": "Rotativo Albergues"},
    {"id": "00050972", "dni": "N/D (SAP HO)", "nombre": "JOSE MONTERO RODRIGUEZ", "servicio": "ALBERGUE SANT JOAN ABADESSES", "proyecto": "SVO04300-P1-C018", "estado_hoy": "COMPLETO", "horario": "Rotativo Albergues"},
    {"id": "00061213", "dni": "N/D (SAP HO)", "nombre": "JUAN JOSE GARCIA MANZANEQUE", "servicio": "LOTE 3 STA. COLOMA FARNERS", "proyecto": "SVO02267-P1-C018", "estado_hoy": "COMPLETO", "horario": "Rotativo Cuadrante"},
    {"id": "00063291", "dni": "40339963X", "nombre": "IRENE MASSANET MASPOCH", "servicio": "LOTE 3 STA. COLOMA FARNERS", "proyecto": "SVO02267-P1-C018", "estado_hoy": "COMPLETO", "horario": "Rotativo Cuadrante"},
    {"id": "00000823", "dni": "N/D (SAP HO)", "nombre": "JULIAN CANO GALLEGO", "servicio": "LOTE 3 STA. COLOMA FARNERS", "proyecto": "SVO02267-P1-C018", "estado_hoy": "COMPLETO", "horario": "Rotativo Cuadrante"},
    {"id": "00066485", "dni": "41630393W", "nombre": "JOSEP MADI ARIZA", "servicio": "LOTE 3 STA. COLOMA FARNERS", "proyecto": "SVO02267-P1-C018", "estado_hoy": "COMPLETO", "horario": "Rotativo Cuadrante"},
    {"id": "00067261", "dni": "N/D (SAP HO)", "nombre": "ANTONIO REY PEREZ", "servicio": "POL. IND. MAS XIRGU II", "proyecto": "SVO02309-P2-C001", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00062365", "dni": "Y1673434Z", "nombre": "LAMYAA RAJEB", "servicio": "GESTBOES LA MOLINA (LOTE 24)", "proyecto": "SVO06113-P1-C018", "estado_hoy": "COMPLETO", "horario": "Temporada / Cuadrante"},
    {"id": "00051151", "dni": "N/D (SAP HO)", "nombre": "ALEXIA DOMINGUEZ MARSIÑACH", "servicio": "CASINO LLORET DE MAR", "proyecto": "SVO06834-P1-C018", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00066114", "dni": "N/D (SAP HO)", "nombre": "CARLA MASSANELLAS SAURA", "servicio": "CASINO LLORET DE MAR", "proyecto": "SVO06834-P1-C018", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00066939", "dni": "N/D (SAP HO)", "nombre": "BLAS RAMON CARVAJAL AVENDAÑO", "servicio": "CASINO LLORET DE MAR", "proyecto": "SVO06834-P1-C018", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00019144", "dni": "40305698S", "nombre": "MARIA MOLINA PEREZ", "servicio": "SALT - MONTNEGRE", "proyecto": "SVO10033-P2-C018", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00060931", "dni": "N/D (SAP HO)", "nombre": "CARLOS MARTINEZ VILANOVA", "servicio": "MUSEO HISTÓRICO DE FIGUERES", "proyecto": "SVO12611-P2-C018", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00060949", "dni": "N/D (SAP HO)", "nombre": "CRISTIAN BRUNET MENDEZ", "servicio": "MUSEO HISTÓRICO DE FIGUERES", "proyecto": "SVO12611-P2-C018", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00060952", "dni": "N/D (SAP HO)", "nombre": "RAUL GONZALEZ EXPOSITO", "servicio": "MUSEO HISTÓRICO DE FIGUERES", "proyecto": "SVO12611-P2-C018", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00060930", "dni": "N/D (SAP HO)", "nombre": "MANUEL QUESADA AGUDO", "servicio": "MUSEO HISTÓRICO DE FIGUERES", "proyecto": "SVO12611-P2-C018", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00063897", "dni": "N/D (SAP HO)", "nombre": "NIL BAZAN SERES", "servicio": "MUSEO HISTÓRICO DE FIGUERES", "proyecto": "SVO12611-P2-C018", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00060932", "dni": "N/D (SAP HO)", "nombre": "MARIANO SEQUERA VACAS", "servicio": "MUSEO HISTÓRICO DE FIGUERES", "proyecto": "SVO12611-P2-C018", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00060933", "dni": "N/D (SAP HO)", "nombre": "JOSE MANUEL CARRERA MATEOS", "servicio": "MUSEO HISTÓRICO DE FIGUERES", "proyecto": "SVO12611-P2-C018", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00060719", "dni": "N/D (SAP HO)", "nombre": "DAVID CONTRERA VIDAL", "servicio": "MUSEO HISTÓRICO DE FIGUERES", "proyecto": "SVO12611-P2-C018", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00060733", "dni": "N/D (SAP HO)", "nombre": "ASMA EL OUAHABI", "servicio": "MUSEO HISTÓRICO DE FIGUERES", "proyecto": "SVO12611-P2-C018", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00057045", "dni": "N/D (SAP HO)", "nombre": "ELIA MOGIO MEDINA", "servicio": "MUSEO HISTÓRICO DE FIGUERES", "proyecto": "SVO12611-P2-C001", "estado_hoy": "COMPLETO", "horario": "Según cuadrante Girona"},
    {"id": "00065437", "dni": "N/D (SAP HO)", "nombre": "NATALIA HRABAN", "servicio": "PLAYA DE ARO SO FOOD", "proyecto": "SVO08176-P1-C018", "estado_hoy": "COMPLETO", "horario": "09:30 a 11:30 (L-V)"},
    {"id": "00061212", "dni": "N/D (SAP HO)", "nombre": "REDA JAIT", "servicio": "AM-JU-2024-183 LOT 1", "proyecto": "SVO13762-P1-C018", "estado_hoy": "COMPLETO", "horario": "09:00 a 14:00 (L-V)"}
]


def build():
    with open(FC_PATH, "r", encoding="utf-8") as f:
        fc = json.load(f)

    # 1. Trabajadores reales de Barcelona (17)
    bcn_workers = [
        dict(w)
        for w in fc.get("trabajadores", [])
        if str(w.get("gestor_id")) == "00062620"
        or "coscolin" in str(w.get("gestor_nombre") or w.get("gestor_corto") or "").lower()
    ]

    for w in bcn_workers:
        w["delegacion"] = "0801 - BARCELONA"
        w["territorio"] = "BARCELONA"
        w["es_barcelona"] = True
        w["es_girona"] = False

    # Cargar últimos fichajes reales de fichajes_girona.json si existen
    now_dt = datetime.now()
    active_month = now_dt.strftime("%Y-%m")
    if active_month not in ("2026-11", "2026-12"):
        active_month = "2026-11"
    today_day_int = now_dt.day
    today_day_str = f"{today_day_int:02d}"

    def _norm_txt(s):
        import unicodedata
        t = unicodedata.normalize("NFD", str(s or ""))
        t = "".join(c for c in t if unicodedata.category(c) != "Mn")
        return " ".join(t.upper().split())

    def _parse_sec(h):
        try:
            p = str(h).strip().split(":")
            return int(p[0]) * 3600 + int(p[1]) * 60 + (int(p[2]) if len(p) > 2 else 0)
        except Exception:
            return None

    fg_by_id = {}
    fg_by_dni = {}
    fg_by_name = {}
    if os.path.exists(FG_PATH):
        try:
            with open(FG_PATH, "r", encoding="utf-8") as f:
                fg = json.load(f)
            for p in fg.get("fichajes", []):
                fregi = str(p.get("FREGI") or "")
                fefec = str(p.get("FEFEC") or "")
                # Filtrar al mes activo si viene con fecha
                if fregi and not fregi.startswith(active_month):
                    continue
                if not fregi and "/" in fefec:
                    fp = fefec.split("/")
                    if len(fp) == 3 and f"{fp[2]}-{fp[1].zfill(2)}" != active_month:
                        continue
                punch = {
                    "fecha": fefec,
                    "hora": fregi.split(" ")[1] if " " in fregi else "--:--",
                    "tipo": "Entrada" if p.get("ENTRA") else "Salida",
                    "isEntrada": bool(p.get("ENTRA")),
                    "punto": p.get("CPPNOM") or p.get("CTNO") or "Girona",
                    "canal": "📱 App GPS" if "APP" in str(p.get("ORNO") or "").upper() else "☎️ CTI",
                    "origen": "APP" if "APP" in str(p.get("ORNO") or "").upper() else "CTI",
                    "descanso": False
                }
                pcod = str(p.get("USERCOD") or "").strip().zfill(8)
                pdni = str(p.get("USERDNI") or "").upper().strip()
                pnom = _norm_txt(p.get("USERNOM") or "")
                if pcod and pcod != "00000000":
                    fg_by_id.setdefault(pcod, []).append(punch)
                if pdni:
                    fg_by_dni.setdefault(pdni, []).append(punch)
                if pnom:
                    fg_by_name.setdefault(pnom, []).append(punch)
        except Exception:
            pass

    # Cargar estado real de baja IT desde ho_carteras_cache.json y empleados activos desde ho_employees_cache.json
    hc_baja_ids = set()
    hc_path = os.path.join(BASE_DIR, "ho_carteras_cache.json")
    if os.path.exists(hc_path):
        try:
            with open(hc_path, "r", encoding="utf-8") as f:
                for hw in json.load(f).get("trabajadores", []):
                    if hw.get("en_baja"):
                        hc_baja_ids.add(str(hw.get("id") or "").zfill(8))
        except Exception:
            pass

    emp_active_ids = set()
    emp_path = os.path.join(BASE_DIR, "ho_employees_cache.json")
    if os.path.exists(emp_path):
        try:
            with open(emp_path, "r", encoding="utf-8") as f:
                for ev in (json.load(f).get("by_name") or {}).values():
                    eid = str(ev.get("id_empleado") or "").zfill(8)
                    if eid and eid != "00000000":
                        emp_active_ids.add(eid)
        except Exception:
            pass

    # 2. 46 Trabajadores reales de Girona (1701)
    gir_workers = []
    for g in GIRONA_CANONICAL_WORKERS:
        gid = str(g["id"]).zfill(8)
        gdni = str(g["dni"]).upper().strip()
        gnom = _norm_txt(g["nombre"])
        raw_list = fg_by_id.get(gid) or fg_by_dni.get(gdni) or fg_by_name.get(gnom) or []
        is_baja = (gid in hc_baja_ids) and (len(raw_list) == 0)

        # Deduplicar y ordenar descendente
        seen_p = set()
        real_punches = []
        for rp in raw_list:
            pk = (rp.get("fecha"), str(rp.get("hora") or "")[:8], bool(rp.get("isEntrada")))
            if pk not in seen_p:
                seen_p.add(pk)
                real_punches.append(rp)
        real_punches.sort(key=lambda x: (
            "-".join(reversed(str(x.get("fecha") or "").split("/"))),
            str(x.get("hora") or "")
        ), reverse=True)
        ultimo = real_punches[0] if real_punches else None

        # Agrupar marcajes por día del mes activo
        punches_by_day = {}
        for rp in real_punches:
            f = str(rp.get("fecha") or "")
            if "/" in f:
                dk = f.split("/")[0].zfill(2)
                punches_by_day.setdefault(dk, []).append(rp)

        dias_map = {}
        horario_txt = str(g.get("horario") or "")
        is_lv = "L-V" in horario_txt.upper()
        for d_num in range(1, today_day_int + 1):
            d_str = f"{d_num:02d}"
            d_punches = sorted(punches_by_day.get(d_str, []), key=lambda x: str(x.get("hora") or ""))
            if d_punches:
                ent = next((m for m in d_punches if m.get("isEntrada")), None)
                sal = next((m for m in reversed(d_punches) if not m.get("isEntrada")), None)
                last_is_ent = bool(d_punches[-1].get("isEntrada"))
                hrs = 0.0
                if ent and sal:
                    s1 = _parse_sec(ent.get("hora"))
                    s2 = _parse_sec(sal.get("hora"))
                    if s1 is not None and s2 is not None:
                        diff = s2 - s1
                        if diff < 0:
                            diff += 86400
                        hrs = round(diff / 3600.0, 2)
                if ent and not last_is_ent:
                    d_st = "COMPLETO"
                elif ent and last_is_ent:
                    d_st = "EN_CURSO" if d_num == today_day_int else "INCOMPLETO_SIN_SALIDA"
                    if d_num == today_day_int:
                        s1 = _parse_sec(ent.get("hora"))
                        now_s = now_dt.hour * 3600 + now_dt.minute * 60 + now_dt.second
                        if s1 is not None and now_s >= s1:
                            hrs = round((now_s - s1) / 3600.0, 2)
                else:
                    d_st = "SIN_ENTRADA"
                dias_map[d_str] = {
                    "estado": d_st,
                    "marcajes": d_punches,
                    "horaEntrada": ent.get("hora") if ent else "--:--",
                    "horaSalida": sal.get("hora") if (sal and not last_is_ent) else "--:--",
                    "turno_previsto": horario_txt,
                    "horas_trabajadas": hrs
                }
            elif is_baja:
                dias_map[d_str] = {
                    "estado": "BAJA_IT",
                    "marcajes": [],
                    "horaEntrada": "--:--",
                    "horaSalida": "--:--",
                    "turno_previsto": horario_txt,
                    "horas_trabajadas": 0
                }
            else:
                try:
                    dt_d = datetime(now_dt.year, now_dt.month, d_num)
                    is_wknd = dt_d.weekday() >= 5
                except Exception:
                    is_wknd = False
                if is_wknd or not is_lv:
                    d_st = "DESCANSO"
                else:
                    # Turno L-V sin marcaje aún
                    import re as _re
                    m_hr = _re.search(r"(\d{1,2}):(\d{2})", horario_txt)
                    start_m = (int(m_hr.group(1)) * 60 + int(m_hr.group(2))) if m_hr else None
                    now_m = now_dt.hour * 60 + now_dt.minute
                    if d_num == today_day_int and start_m is not None and now_m < (start_m + 15):
                        d_st = "PLANIFICADO"
                    else:
                        d_st = "SIN_MARCAJE"
                dias_map[d_str] = {
                    "estado": d_st,
                    "marcajes": [],
                    "horaEntrada": "--:--",
                    "horaSalida": "--:--",
                    "turno_previsto": horario_txt,
                    "horas_trabajadas": 0
                }

        today_entry = dias_map.get(today_day_str, {})
        today_st_raw = today_entry.get("estado", "DESCANSO")
        if today_st_raw in ("COMPLETO", "EN_CURSO", "BAJA_IT", "DESCANSO", "PLANIFICADO"):
            st = today_st_raw
        else:
            st = "NO_FICHADO"

        dias_trab_cnt = len([v for v in dias_map.values() if v.get("marcajes")])
        horas_tot_gir = round(sum(float(v.get("horas_trabajadas") or 0) for v in dias_map.values()), 2)

        item = {
            "id": g["id"],
            "id_empleado": g["id"],
            "nombre": g["nombre"],
            "dni": g["dni"],
            "delegacion": "1701 - GIRONA",
            "territorio": "GIRONA",
            "es_barcelona": False,
            "es_girona": True,
            "servicio": g["servicio"],
            "proyecto": g["proyecto"],
            "gestor": "Alejandro Coscolin",
            "gestor_id": "00062620",
            "gestor_nombre": "ALEJANDRO COSCOLIN PEREGRÍN",
            "gestor_corto": "Alejandro Coscolin",
            "manager": "ALEJANDRO COSCOLIN PEREGRÍN",
            "estado_hoy": st,
            "isBaja": is_baja,
            "isBajaIT": is_baja,
            "isVacaciones": False,
            "posible_baja_empresa": bool((gid not in emp_active_ids) and len(real_punches) == 0 and not is_baja),
            "horario": g["horario"],
            "horario_habitual": g["horario"],
            "sector": "SERVICIOS GIRONA",
            "division": "1701 - GIRONA",
            "sociedad": "SIFU, S.L.",
            "ultimo_fichaje": ultimo,
            "fichajes": real_punches,
            "dias_fichados": dias_trab_cnt,
            "horas_mes": horas_tot_gir,
            "meses": {
                active_month: {
                    "dias": dias_map,
                    "resumen": {
                        "dias_trabajados": dias_trab_cnt,
                        "horas_totales": horas_tot_gir,
                        "incidencias": 0
                    }
                }
            }
        }
        gir_workers.append(item)

    unified_data = {
        "responsable": "ALEJANDRO COSCOLIN PEREGRÍN",
        "sap_id": "00062620",
        "sap_responsable_proyecto": "46468278",
        "territorios": ["0801 - BARCELONA", "1701 - GIRONA"],
        "totales": {
            "total": len(bcn_workers) + len(gir_workers),
            "barcelona": len(bcn_workers),
            "girona": len(gir_workers)
        },
        "trabajadores_barcelona": bcn_workers,
        "trabajadores_girona": gir_workers
    }

    atomic_write_json(UNIFICADA_JSON, unified_data, indent=2)
    js_content = "window.CARTERA_COSCOLIN_UNIFICADA = " + json.dumps(unified_data, ensure_ascii=False) + ";\n"
    atomic_write_text(UNIFICADA_JS, js_content)

    print(f"Authoritative Unified Cartera built successfully:")
    print(f"  - Total Barcelona: {len(bcn_workers)}")
    print(f"  - Total Girona:    {len(gir_workers)}")
    print(f"  - Total Unificado: {len(bcn_workers) + len(gir_workers)}")
    return unified_data


if __name__ == "__main__":
    build()
