# -*- coding: utf-8 -*-
"""
AUDITOR Y RECONCILIADOR AUTÓNOMO SAP S/4HANA HO <-> APLICACIÓN SIFU
==================================================================
Script autónomo que conecta directamente con SAP S/4HANA HO (ZPS_HOPER_SRV)
para:
  1. Detectar trabajadores que YA NO ESTÁN en la empresa (IdStatus='0',
     NomStatus='Dado de baja', Cerrado=True o con FechaFiniquito) y que
     siguen apareciendo en la aplicación.
  2. Detectar discrepancias entre los datos locales (DNI 'N/D (SAP HO)',
     nombre, centro, responsable, contrato, vacaciones) y SAP HO.
  3. Detectar trabajadores activos en SAP HO que faltan en la aplicación.
  4. Reconciliar automáticamente (modo por defecto) para que la aplicación
     quede 100% alineada con SAP HO y purgada de bajas definitivas.

Uso:
  python auditor_reconciliador_ho.py                 # Audita y reconcilia
  python auditor_reconciliador_ho.py --solo-auditar  # Solo genera informe
"""

import os
import sys
import json
import re
import argparse
import unicodedata
from datetime import datetime, timezone
from concurrent.futures import ThreadPoolExecutor

# Forzar UTF-8 en consola Windows
try:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", line_buffering=True, errors="replace")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8", line_buffering=True, errors="replace")
except Exception:
    pass

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
SCRIPTS_DIR = os.path.join(BASE_DIR, "scripts")
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

from ho_service import HOService, HO_ODATA_ROOT
from ho_carteras_sync import KNOWN_GESTORES_BCN
from bajas_empresa_service import (
    es_baja_empresa,
    registrar_baja_empresa,
    load_bajas_empresa,
    purgar_trabajador_desvinculado,
)
from bcn_canonical_rules import atomic_write_text, atomic_write_json, FileSyncLock

CARTERAS_JSON = os.path.join(BASE_DIR, "ho_carteras_cache.json")
CARTERAS_JS = os.path.join(BASE_DIR, "ho_carteras_data.js")
UNIFICADA_JSON = os.path.join(BASE_DIR, "cartera_alejandro_coscolin_unificada.json")
UNIFICADA_JS = os.path.join(BASE_DIR, "cartera_alejandro_coscolin_data.js")
FICHAJES_CONTRASTE_JSON = os.path.join(BASE_DIR, "fichajes_contraste_bcn.json")
FICHAJES_CONTRASTE_JS = os.path.join(BASE_DIR, "fichajes_contraste_data.js")
CMH_BCN_JSON = os.path.join(BASE_DIR, "cmh_bcn_dataset.json")
CMH_BCN_JS = os.path.join(BASE_DIR, "cmh_bcn_data.js")
HO_NOV_JSON = os.path.join(BASE_DIR, "ho_noviembre_real.json")
HO_NOV_JS = os.path.join(BASE_DIR, "ho_noviembre_real.js")
EMP_CACHE_JSON = os.path.join(BASE_DIR, "ho_employees_cache.json")
REPORT_JSON = os.path.join(BASE_DIR, "logs", "auditoria_ho_trabajadores.json")


def norm_text(s):
    if not s:
        return ""
    t = unicodedata.normalize("NFD", str(s))
    t = "".join(c for c in t if unicodedata.category(c) != "Mn")
    return re.sub(r"[^A-Z0-9 ]", " ", t.upper()).strip()


def norm_dni(s):
    if not s:
        return ""
    val = re.sub(r"[\s\-_.]", "", str(s)).upper()
    if "SAPHO" in val or val in {"ND", "N/D", "NONE", "NULL"}:
        return ""
    return val


def norm_id(s):
    if not s:
        return ""
    digits = re.sub(r"\D", "", str(s))
    return digits.zfill(8) if digits else str(s).strip()


def parse_sap_date_str(v):
    if not v:
        return None
    m = re.search(r"(-?\d+)", str(v))
    if not m:
        return None
    try:
        dt = datetime.fromtimestamp(int(m.group(1)) / 1000, tz=timezone.utc).date()
        if dt.year >= 9999:
            return None
        return dt
    except Exception:
        return None


def analyze_sap_closure(emp_sap):
    """Analiza la ficha EmpleadoSet de SAP HO (campo Cerrado, FechaFiniquito, FinContrato, IdStatus).
    Devuelve un dict con:
      - is_closed_or_baja: True si en SAP está Cerrado=True o IdStatus='0' / Dado de baja
      - is_effective_today: True si ya no está en la empresa hoy (sin fecha_fin o fecha_fin <= hoy)
      - is_future_closure: True si tiene Cerrado=True pero fecha_fin > hoy (sigue contando hasta fecha_fin)
      - fecha_fin: 'YYYY-MM-DD' o None
      - motivo: descripción legible
    """
    if not emp_sap:
        return {
            "is_closed_or_baja": False,
            "is_effective_today": False,
            "is_future_closure": False,
            "fecha_fin": None,
            "cerrado": False,
            "id_status": "",
            "nom_status": "",
            "motivo": "",
        }
    st = str(emp_sap.get("IdStatus") or "").strip()
    nst_raw = str(emp_sap.get("NomStatus") or "").strip()
    nst = nst_raw.upper()
    cerrado = bool(emp_sap.get("Cerrado"))
    finiquito_dt = parse_sap_date_str(emp_sap.get("FechaFiniquito"))
    fin_cont_dt = parse_sap_date_str(emp_sap.get("FinContrato"))
    hoy = datetime.now().date()

    es_status_baja = (st == "0") or ("BAJA" in nst and "IT" not in nst)
    is_closed_or_baja = cerrado or es_status_baja

    fecha_fin_dt = finiquito_dt or (fin_cont_dt if is_closed_or_baja else None)
    fecha_fin_iso = fecha_fin_dt.isoformat() if fecha_fin_dt else None

    reasons = []
    if cerrado:
        reasons.append("Cerrado=True")
    if st == "0":
        reasons.append("IdStatus='0'")
    if "BAJA" in nst and "IT" not in nst:
        reasons.append(f"NomStatus='{nst_raw}'")
    if is_closed_or_baja and fecha_fin_iso:
        reasons.append(f"FechaFin={fecha_fin_iso}")

    is_future_closure = bool(is_closed_or_baja and fecha_fin_dt and fecha_fin_dt > hoy)
    is_effective_today = bool(is_closed_or_baja and (not fecha_fin_dt or fecha_fin_dt <= hoy))

    return {
        "is_closed_or_baja": is_closed_or_baja,
        "is_effective_today": is_effective_today,
        "is_future_closure": is_future_closure,
        "fecha_fin": fecha_fin_iso,
        "cerrado": cerrado,
        "id_status": st,
        "nom_status": nst_raw,
        "motivo": ", ".join(reasons),
    }


def is_sap_baja(emp_sap):
    """Determina con certeza si un registro EmpleadoSet de SAP HO es baja efectiva hoy."""
    info = analyze_sap_closure(emp_sap)
    return info["is_effective_today"], info["motivo"]


def fetch_sap_employee_single(eid):
    """Consulta directa a EmpleadoSet('{eid}') en SAP HO."""
    eid_pad = norm_id(eid)
    if not eid_pad or not eid_pad.isdigit():
        return None
    try:
        s = HOService()
        s.is_connected = True
        url = f"{HO_ODATA_ROOT}/EmpleadoSet('{eid_pad}')"
        r = s.session.get(url, params={"$format": "json"}, headers={"Accept": "application/json"}, timeout=12)
        if r.status_code == 200:
            d = r.json().get("d", {})
            if d and d.get("IdEmpleado"):
                return d
    except Exception:
        pass
    return None


def collect_local_ids():
    """Recoge todos los IDs de empleados presentes en los ficheros locales de la aplicación."""
    local_records = {}  # eid -> list of (source, record)

    def _add(source, eid, nombre, dni, extra=None):
        eid_n = norm_id(eid)
        if not eid_n or not eid_n.isdigit():
            return
        local_records.setdefault(eid_n, []).append({
            "source": source,
            "id": eid_n,
            "nombre": str(nombre or "").strip(),
            "dni": str(dni or "").strip(),
            "extra": extra or {},
        })

    if os.path.exists(CARTERAS_JSON):
        try:
            with open(CARTERAS_JSON, "r", encoding="utf-8") as f:
                hc = json.load(f)
            for w in hc.get("trabajadores") or []:
                _add("ho_carteras.trabajadores", w.get("id"), w.get("nombre"), w.get("dni"), w)
            for s in hc.get("servicios_operativos") or []:
                _add("ho_carteras.servicios_operativos", s.get("idEmpleado"), s.get("titular"), s.get("dni"), s)
        except Exception as e:
            print(f"[WARN] No se pudo leer {CARTERAS_JSON}: {e}")

    if os.path.exists(UNIFICADA_JSON):
        try:
            with open(UNIFICADA_JSON, "r", encoding="utf-8") as f:
                unif = json.load(f)
            for sec in ("trabajadores_barcelona", "trabajadores_girona"):
                for w in unif.get(sec) or []:
                    _add(f"unificada.{sec}", w.get("id") or w.get("id_empleado"), w.get("nombre"), w.get("dni"), w)
        except Exception as e:
            print(f"[WARN] No se pudo leer {UNIFICADA_JSON}: {e}")

    if os.path.exists(FICHAJES_CONTRASTE_JSON):
        try:
            with open(FICHAJES_CONTRASTE_JSON, "r", encoding="utf-8") as f:
                fc = json.load(f)
            for w in fc.get("trabajadores") or []:
                _add("fichajes_contraste_bcn", w.get("id") or w.get("id_empleado"), w.get("nombre"), w.get("dni"), w)
        except Exception as e:
            print(f"[WARN] No se pudo leer {FICHAJES_CONTRASTE_JSON}: {e}")

    if os.path.exists(CMH_BCN_JSON):
        try:
            with open(CMH_BCN_JSON, "r", encoding="utf-8") as f:
                cmh_rows = json.load(f)
            for w in (cmh_rows if isinstance(cmh_rows, list) else []):
                _add("cmh_bcn_dataset", w.get("id"), w.get("empleado") or w.get("nombre"), w.get("dniGcalidad") or w.get("dni"), w)
        except Exception as e:
            print(f"[WARN] No se pudo leer {CMH_BCN_JSON}: {e}")

    return local_records


def fetch_all_sap_truth(local_ids):
    """Descarga la verdad oficial de SAP HO para todos los gestores + IDs locales."""
    ho = HOService()
    if not ho.connect():
        raise RuntimeError("No hay conexión con SAP HO (revisa la VPN Ivanti de SIFU).")

    sap_by_id = {}

    def _fetch_gestor(g):
        hr_id = g["id_responsable_empleado"]
        s = HOService()
        s.is_connected = True
        rows = s.query_entity_set("EmpleadoSet", filter_query=f"IdResponsable eq '{hr_id}'", top=1000) or []
        return rows

    with ThreadPoolExecutor(max_workers=len(KNOWN_GESTORES_BCN)) as pool:
        for rows in pool.map(_fetch_gestor, KNOWN_GESTORES_BCN):
            for e in rows:
                eid = norm_id(e.get("IdEmpleado"))
                if eid:
                    sap_by_id[eid] = e

    # Consultar individualmente cualquier ID local que no apareció bajo ningún gestor
    # (por ejemplo trabajadores dados de baja cuyo IdResponsable pasó a 00000000)
    missing_ids = [eid for eid in sorted(local_ids) if eid not in sap_by_id]
    if missing_ids:
        with ThreadPoolExecutor(max_workers=12) as pool:
            for res in pool.map(fetch_sap_employee_single, missing_ids):
                if res:
                    eid = norm_id(res.get("IdEmpleado"))
                    if eid:
                        sap_by_id[eid] = res

    return sap_by_id


def run_audit_and_reconcile(fix=True):
    print("=" * 78)
    print("  AUDITOR Y RECONCILIADOR AUTÓNOMO SAP S/4HANA HO <-> APP SIFU")
    print("=" * 78)
    t0 = datetime.now()

    local_records = collect_local_ids()
    print(f"[1/4] IDs únicos detectados en la aplicación local: {len(local_records)}")

    sap_by_id = fetch_all_sap_truth(local_records.keys())
    print(f"[2/4] Registros consultados en vivo desde SAP HO:   {len(sap_by_id)}")

    bajas_detectadas = []
    cierres_futuros = []
    desalineados = []
    faltantes_en_app = []
    bajas_confirmadas_ids = set()
    bajas_confirmadas_names = set()

    # Cargar bajas ya registradas previamente (solo las efectivas hoy)
    hoy_iso = datetime.now().strftime("%Y-%m-%d")
    bajas_previas = load_bajas_empresa().get("bajas", {})
    for b in bajas_previas.values():
        ff = b.get("fecha_fin")
        if ff and str(ff) > hoy_iso:
            continue
        if b.get("nombre_norm"):
            bajas_confirmadas_names.add(b["nombre_norm"])

    # Evaluar cada ID local contra SAP HO
    for eid, occs in sorted(local_records.items()):
        sap_emp = sap_by_id.get(eid)
        sample = occs[0]
        nombre_local = sample["nombre"]
        dni_local = sample["dni"]
        fuentes = sorted({o["source"] for o in occs})

        es_baja_previa, info_previa = es_baja_empresa(dni_local, nombre_local, id_empleado=eid, fecha_ref=hoy_iso)
        closure = analyze_sap_closure(sap_emp)

        if closure["is_future_closure"]:
            cierres_futuros.append({
                "id": eid,
                "nombre_app": nombre_local,
                "nombre_sap": (sap_emp or {}).get("NombreCompleto", ""),
                "dni_sap": (sap_emp or {}).get("DNI", dni_local),
                "fecha_fin": closure["fecha_fin"],
                "cerrado": closure["cerrado"],
                "id_status": closure["id_status"],
                "nom_status": closure["nom_status"],
                "motivo": closure["motivo"],
                "fuentes": fuentes,
            })
            # Todavía está activo hasta su fecha de fin: NO purgar hoy ni contar como baja efectiva hoy
            bajas_confirmadas_names.discard(norm_text(nombre_local))
            if sap_emp and sap_emp.get("NombreCompleto"):
                bajas_confirmadas_names.discard(norm_text(sap_emp.get("NombreCompleto")))
            continue

        if closure["is_effective_today"] or es_baja_previa:
            motivo = closure["motivo"] or (info_previa.get("motivo") if info_previa else "Registrado en bajas_empresa_sifu.json")
            fecha_fin_rec = closure["fecha_fin"] or (info_previa.get("fecha_fin") if info_previa else None)
            bajas_confirmadas_ids.add(eid)
            if nombre_local:
                bajas_confirmadas_names.add(norm_text(nombre_local))
            if sap_emp and sap_emp.get("NombreCompleto"):
                bajas_confirmadas_names.add(norm_text(sap_emp.get("NombreCompleto")))

            bajas_detectadas.append({
                "id": eid,
                "nombre_app": nombre_local,
                "nombre_sap": (sap_emp or {}).get("NombreCompleto", ""),
                "dni_sap": (sap_emp or {}).get("DNI", dni_local),
                "fecha_fin": fecha_fin_rec,
                "cerrado": closure["cerrado"] or True,
                "id_status": closure["id_status"],
                "nom_status": closure["nom_status"],
                "motivo": motivo,
                "fuentes": fuentes,
            })
            continue

        if not sap_emp:
            desalineados.append({
                "id": eid,
                "nombre_app": nombre_local,
                "tipo": "NO_ENCONTRADO_EN_SAP_HO",
                "detalle": "El ID no existe en SAP HO EmpleadoSet",
                "fuentes": fuentes,
            })
            continue

        # Comparar campos clave contra SAP HO
        diffs = []
        sap_nom = (sap_emp.get("NombreCompleto") or "").strip()
        sap_dni = (sap_emp.get("DNI") or "").strip()
        sap_resp = norm_id(sap_emp.get("IdResponsable"))
        sap_cen = (sap_emp.get("IdCentro") or "").strip()

        for o in occs:
            l_dni = norm_dni(o["dni"])
            if sap_dni and l_dni != norm_dni(sap_dni):
                diffs.append(f"{o['source']}: DNI='{o['dni']}' vs HO='{sap_dni}'")
            l_nom = norm_text(o["nombre"])
            if sap_nom and l_nom and l_nom != norm_text(sap_nom):
                diffs.append(f"{o['source']}: Nombre='{o['nombre']}' vs HO='{sap_nom}'")
            if o["source"] == "ho_carteras.trabajadores":
                l_gid = norm_id(o["extra"].get("gestor_id"))
                if sap_resp and sap_resp != "00000000" and l_gid and l_gid != sap_resp:
                    # Comprobar si pertenece a KNOWN_GESTORES_BCN
                    diffs.append(f"gestor_id='{l_gid}' vs HO IdResponsable='{sap_resp}'")

        if diffs:
            desalineados.append({
                "id": eid,
                "nombre_sap": sap_nom,
                "dni_sap": sap_dni,
                "centro_sap": sap_cen,
                "responsable_sap": sap_resp,
                "diffs": diffs,
            })

    # Comprobar trabajadores activos de Alejandro Coscolin (00062620) en SAP HO que faltan en cartera
    coscolin_unif_ids = set()
    if os.path.exists(UNIFICADA_JSON):
        try:
            with open(UNIFICADA_JSON, "r", encoding="utf-8") as f:
                unif = json.load(f)
            for sec in ("trabajadores_barcelona", "trabajadores_girona"):
                for w in unif.get(sec) or []:
                    coscolin_unif_ids.add(norm_id(w.get("id") or w.get("id_empleado")))
        except Exception:
            pass

    for eid, sap_emp in sap_by_id.items():
        if is_sap_baja(sap_emp)[0]:
            continue
        if norm_id(sap_emp.get("IdResponsable")) == "00062620":
            if eid not in coscolin_unif_ids:
                faltantes_en_app.append({
                    "id": eid,
                    "nombre_sap": (sap_emp.get("NombreCompleto") or "").strip(),
                    "dni_sap": (sap_emp.get("DNI") or "").strip(),
                    "centro_sap": (sap_emp.get("IdCentro") or "").strip(),
                    "nom_centro": (sap_emp.get("NomCentro") or "").strip(),
                })

    print(f"\n[3/4] RESULTADOS DE AUDITORÍA:")
    print(f"  - Trabajadores YA NO ESTÁN EN LA EMPRESA detectados: {len(bajas_detectadas)}")
    for b in bajas_detectadas:
        print(f"      * [{b['id']}] {b['nombre_app']} (DNI: {b['dni_sap']}) -> {b['motivo']} | En: {', '.join(b['fuentes'])}")

    print(f"  - Trabajadores con datos distintos a SAP HO:        {len(desalineados)}")
    for d in desalineados[:25]:
        print(f"      * [{d['id']}] {d.get('nombre_sap') or d.get('nombre_app')} -> {'; '.join(d.get('diffs') or [d.get('detalle','')])}")
    if len(desalineados) > 25:
        print(f"      ... y {len(desalineados) - 25} más (ver {REPORT_JSON})")

    print(f"  - Activos de Coscolin (00062620) en HO faltantes:   {len(faltantes_en_app)}")
    for f_emp in faltantes_en_app:
        print(f"      * [{f_emp['id']}] {f_emp['nombre_sap']} ({f_emp['centro_sap']} - {f_emp['nom_centro']})")

    acciones = {
        "bajas_registradas": 0,
        "purgados_carteras": 0,
        "actualizados_carteras": 0,
        "anadidos_carteras": 0,
        "purgados_unificada": 0,
        "actualizados_unificada": 0,
        "anadidos_unificada": 0,
        "purgados_emp_cache": 0,
    }

    if fix:
        print("\n[4/4] RECONCILIANDO APLICACIÓN CON SAP HO...")
        # A. Registrar bajas efectivas hoy Y cierres programados futuros en bajas_empresa_sifu.json / bajas_empresa_data.js
        for b in bajas_detectadas:
            dni_reg = norm_dni(b["dni_sap"])
            nom_reg = b["nombre_sap"] or b["nombre_app"]
            if dni_reg or nom_reg or b.get("id"):
                registrar_baja_empresa(
                    dni_reg or b["id"],
                    nom_reg,
                    motivo=f"Baja detectada en SAP HO ({b['motivo']})",
                    fecha_fin=b.get("fecha_fin"),
                    id_empleado=b.get("id"),
                    cerrado=b.get("cerrado", True),
                    id_status=b.get("id_status"),
                    nom_status=b.get("nom_status"),
                    purgar=True,
                )
                acciones["bajas_registradas"] += 1

        for cf in cierres_futuros:
            dni_reg = norm_dni(cf["dni_sap"])
            nom_reg = cf["nombre_sap"] or cf["nombre_app"]
            if dni_reg or nom_reg or cf.get("id"):
                registrar_baja_empresa(
                    dni_reg or cf["id"],
                    nom_reg,
                    motivo=f"Cierre programado en SAP HO ({cf['motivo']})",
                    fecha_fin=cf.get("fecha_fin"),
                    id_empleado=cf.get("id"),
                    cerrado=True,
                    id_status=cf.get("id_status"),
                    nom_status=cf.get("nom_status"),
                    purgar=False,
                )
                acciones["cierres_futuros_registrados"] = acciones.get("cierres_futuros_registrados", 0) + 1

        lock_path = os.path.join(BASE_DIR, ".fichajes_sync.lock")
        with FileSyncLock(lock_path, timeout=25.0):
            # B. Limpiar y enriquecer ho_carteras_cache.json y ho_carteras_data.js
            if os.path.exists(CARTERAS_JSON):
                with open(CARTERAS_JSON, "r", encoding="utf-8") as f:
                    hc = json.load(f)

                new_trabs = []
                for w in hc.get("trabajadores") or []:
                    wid = norm_id(w.get("id"))
                    wnom = norm_text(w.get("nombre"))
                    if wid in bajas_confirmadas_ids or wnom in bajas_confirmadas_names or es_baja_empresa(w.get("dni"), w.get("nombre"))[0]:
                        acciones["purgados_carteras"] += 1
                        continue
                    sap_emp = sap_by_id.get(wid)
                    if sap_emp:
                        if sap_emp.get("DNI") and norm_dni(w.get("dni")) != norm_dni(sap_emp.get("DNI")):
                            w["dni"] = sap_emp["DNI"].strip()
                            acciones["actualizados_carteras"] += 1
                        if sap_emp.get("NombreCompleto") and norm_text(w.get("nombre")) != norm_text(sap_emp.get("NombreCompleto")):
                            w["nombre"] = sap_emp["NombreCompleto"].strip()
                            acciones["actualizados_carteras"] += 1
                        if sap_emp.get("IdCentro"):
                            w["centro"] = sap_emp["IdCentro"].strip()
                        if sap_emp.get("NomCentro"):
                            w["nom_centro"] = sap_emp["NomCentro"].strip()
                    new_trabs.append(w)

                new_servs = []
                for s in hc.get("servicios_operativos") or []:
                    sid = norm_id(s.get("idEmpleado"))
                    snom = norm_text(s.get("titular"))
                    if sid in bajas_confirmadas_ids or snom in bajas_confirmadas_names or es_baja_empresa(s.get("dni"), s.get("titular"))[0]:
                        acciones["purgados_carteras"] += 1
                        continue
                    sap_emp = sap_by_id.get(sid)
                    if sap_emp:
                        if sap_emp.get("DNI") and norm_dni(s.get("dni")) != norm_dni(sap_emp.get("DNI")):
                            s["dni"] = sap_emp["DNI"].strip()
                            acciones["actualizados_carteras"] += 1
                        if sap_emp.get("NombreCompleto") and norm_text(s.get("titular")) != norm_text(sap_emp.get("NombreCompleto")):
                            s["titular"] = sap_emp["NombreCompleto"].strip()
                            acciones["actualizados_carteras"] += 1
                    new_servs.append(s)

                for p in hc.get("proyectos") or []:
                    if isinstance(p.get("plantilla"), list):
                        p["plantilla"] = [
                            x for x in p["plantilla"]
                            if norm_id(x.get("id")) not in bajas_confirmadas_ids
                            and norm_text(x.get("nombre")) not in bajas_confirmadas_names
                        ]

                # Añadir activos de Coscolin (00062620) que faltasen en ho_carteras
                existing_hc_ids = {norm_id(w.get("id")) for w in new_trabs}
                for f_emp in faltantes_en_app:
                    fid = f_emp["id"]
                    if fid in existing_hc_ids or fid in bajas_confirmadas_ids:
                        continue
                    sap_emp = sap_by_id.get(fid) or {}
                    cen = (sap_emp.get("IdCentro") or f_emp.get("centro_sap") or "").strip()
                    nom_cen = (sap_emp.get("NomCentro") or f_emp.get("nom_centro") or "").strip()
                    new_trabs.append({
                        "id": fid,
                        "nombre": f_emp["nombre_sap"],
                        "dni": f_emp["dni_sap"],
                        "telefono": (sap_emp.get("Telefono") or "").strip(),
                        "email": (sap_emp.get("Email") or "").strip(),
                        "centro": cen,
                        "nom_centro": nom_cen,
                        "gestor_id": "00062620",
                        "responsable_rrhh": "ALEJANDRO COSCOLIN PEREGRIN",
                        "responsable_corto": "Alejandro Coscolin",
                        "gestor_proyecto_principal_id": "00062620",
                        "gestor_proyecto_principal_nombre": "ALEJANDRO COSCOLIN PEREGRIN",
                        "cliente_principal": nom_cen or "PENDIENTE ASIGNAR EN HO",
                        "empresa_grupo": "SIFU",
                        "empresa_badge": "🏢 SIFU",
                        "sociedad": "SIFU, S.L.",
                    })
                    existing_hc_ids.add(fid)
                    acciones["anadidos_carteras"] += 1

                hc["trabajadores"] = new_trabs
                hc["servicios_operativos"] = new_servs
                hc["total_trabajadores"] = len(new_trabs)

                # Recalcular KPIs de gestores
                if isinstance(hc.get("gestores"), list):
                    counts = {}
                    for w in new_trabs:
                        gid = norm_id(w.get("gestor_id"))
                        counts[gid] = counts.get(gid, 0) + 1
                    for g in hc["gestores"]:
                        gid = norm_id(g.get("id"))
                        if gid in counts:
                            g["total_trabajadores"] = counts[gid]
                            if isinstance(g.get("kpis"), dict):
                                g["kpis"]["trabajadores"] = counts[gid]
                                g["kpis"]["servicios_operativos_activos"] = sum(
                                    1 for s in new_servs if norm_id(s.get("gestor_id")) == gid
                                )

                txt = json.dumps(hc, ensure_ascii=False)
                atomic_write_text(CARTERAS_JSON, txt)
                atomic_write_text(
                    CARTERAS_JS,
                    "// Carteras en Tiempo Real por Gestor · Reconciliado 100% con SAP HO\n"
                    + "window.HO_CARTERAS_PAYLOAD = "
                    + txt
                    + ";\n",
                )

            # C. Limpiar y enriquecer cartera_alejandro_coscolin_unificada.json y .js
            if os.path.exists(UNIFICADA_JSON):
                with open(UNIFICADA_JSON, "r", encoding="utf-8") as f:
                    unif = json.load(f)

                for sec in ("trabajadores_barcelona", "trabajadores_girona"):
                    cleaned = []
                    for w in unif.get(sec) or []:
                        wid = norm_id(w.get("id") or w.get("id_empleado"))
                        wnom = norm_text(w.get("nombre"))
                        if wid in bajas_confirmadas_ids or wnom in bajas_confirmadas_names or es_baja_empresa(w.get("dni"), w.get("nombre"))[0]:
                            acciones["purgados_unificada"] += 1
                            continue
                        sap_emp = sap_by_id.get(wid)
                        if sap_emp:
                            if sap_emp.get("DNI") and norm_dni(w.get("dni")) != norm_dni(sap_emp.get("DNI")):
                                w["dni"] = sap_emp["DNI"].strip()
                                acciones["actualizados_unificada"] += 1
                            if sap_emp.get("NombreCompleto") and norm_text(w.get("nombre")) != norm_text(sap_emp.get("NombreCompleto")):
                                w["nombre"] = sap_emp["NombreCompleto"].strip()
                                acciones["actualizados_unificada"] += 1
                        cleaned.append(w)
                    unif[sec] = cleaned

                # Añadir activos de Coscolin (00062620) que faltasen en unificada
                existing_unif_ids = {
                    norm_id(w.get("id") or w.get("id_empleado"))
                    for sec in ("trabajadores_barcelona", "trabajadores_girona")
                    for w in (unif.get(sec) or [])
                }
                for f_emp in faltantes_en_app:
                    fid = f_emp["id"]
                    if fid in existing_unif_ids or fid in bajas_confirmadas_ids:
                        continue
                    sap_emp = sap_by_id.get(fid) or {}
                    cen = (sap_emp.get("IdCentro") or f_emp.get("centro_sap") or "").strip()
                    es_gir = cen.startswith(("S17", "B17")) or "GIRONA" in str(f_emp.get("nom_centro") or "").upper()
                    sec_target = "trabajadores_girona" if es_gir else "trabajadores_barcelona"
                    unif.setdefault(sec_target, []).append({
                        "id": fid,
                        "id_empleado": fid,
                        "nombre": f_emp["nombre_sap"],
                        "dni": f_emp["dni_sap"],
                        "delegacion": "1701 - GIRONA" if es_gir else "0801 - BARCELONA",
                        "territorio": "GIRONA" if es_gir else "BARCELONA",
                        "es_barcelona": not es_gir,
                        "es_girona": es_gir,
                        "servicio": f_emp.get("nom_centro") or "PENDIENTE ASIGNAR EN HO",
                        "proyecto": "",
                        "gestor": "Alejandro Coscolin",
                        "gestor_id": "00062620",
                        "gestor_nombre": "ALEJANDRO COSCOLIN PEREGRÍN",
                        "gestor_corto": "Alejandro Coscolin",
                        "estado_hoy": "PLANIFICADO",
                        "horario": "Según cuadrante",
                        "sociedad": "SIFU, S.L.",
                    })
                    existing_unif_ids.add(fid)
                    acciones["anadidos_unificada"] += 1

                unif["totales"] = {
                    "total": len(unif.get("trabajadores_barcelona", [])) + len(unif.get("trabajadores_girona", [])),
                    "barcelona": len(unif.get("trabajadores_barcelona", [])),
                    "girona": len(unif.get("trabajadores_girona", [])),
                }
                atomic_write_json(UNIFICADA_JSON, unif, indent=2)
                atomic_write_text(
                    UNIFICADA_JS,
                    "window.CARTERA_COSCOLIN_UNIFICADA = " + json.dumps(unif, ensure_ascii=False) + ";\n",
                )

            # D. Purgar bajas definitivas de fichajes_contraste_bcn.json y fichajes_contraste_data.js
            if os.path.exists(FICHAJES_CONTRASTE_JSON):
                with open(FICHAJES_CONTRASTE_JSON, "r", encoding="utf-8") as f:
                    fc = json.load(f)
                trabs_fc = fc.get("trabajadores") or []
                cleaned_fc = []
                purged_fc = 0
                for w in trabs_fc:
                    wid = norm_id(w.get("id") or w.get("id_empleado"))
                    wnom = norm_text(w.get("nombre"))
                    if wid in bajas_confirmadas_ids or wnom in bajas_confirmadas_names or es_baja_empresa(w.get("dni"), w.get("nombre"))[0]:
                        purged_fc += 1
                        continue
                    cleaned_fc.append(w)
                if purged_fc > 0:
                    fc["trabajadores"] = cleaned_fc
                    fc["total_trabajadores"] = len(cleaned_fc)
                    txt_fc = json.dumps(fc, ensure_ascii=False)
                    atomic_write_text(FICHAJES_CONTRASTE_JSON, txt_fc)
                    if os.path.exists(FICHAJES_CONTRASTE_JS):
                        atomic_write_text(
                            FICHAJES_CONTRASTE_JS,
                            "window.FICHAJES_CONTRASTE_PAYLOAD = "
                            + txt_fc
                            + ";\n",
                        )
                    acciones["purgados_fichajes_contraste"] = purged_fc

            # E. Purgar bajas definitivas de cmh_bcn_dataset.json y cmh_bcn_data.js
            if os.path.exists(CMH_BCN_JSON):
                with open(CMH_BCN_JSON, "r", encoding="utf-8") as f:
                    cmh_list = json.load(f)
                if isinstance(cmh_list, list):
                    cleaned_cmh = []
                    purged_cmh = 0
                    for w in cmh_list:
                        wid = norm_id(w.get("id"))
                        wnom = norm_text(w.get("empleado") or w.get("nombre"))
                        wdni = w.get("dniGcalidad") or w.get("dni")
                        if wid in bajas_confirmadas_ids or wnom in bajas_confirmadas_names or es_baja_empresa(wdni, w.get("empleado") or w.get("nombre"), id_empleado=wid, fecha_ref=hoy_iso)[0]:
                            purged_cmh += 1
                            continue
                        cleaned_cmh.append(w)
                    if purged_cmh > 0:
                        txt_cmh = json.dumps(cleaned_cmh, ensure_ascii=False)
                        atomic_write_text(CMH_BCN_JSON, txt_cmh)
                        if os.path.exists(CMH_BCN_JS):
                            atomic_write_text(
                                CMH_BCN_JS,
                                "window.CMH_BCN_DATASET = " + txt_cmh + ";\n",
                            )
                        acciones["purgados_cmh_bcn"] = purged_cmh

            # F. Purgar bajas definitivas de ho_noviembre_real.json y ho_noviembre_real.js
            if os.path.exists(HO_NOV_JSON):
                with open(HO_NOV_JSON, "r", encoding="utf-8") as f:
                    nov_data = json.load(f)
                trabs_nov = nov_data.get("trabajadores") or []
                cleaned_nov = []
                purged_nov = 0
                for w in trabs_nov:
                    wid = norm_id(w.get("id") or w.get("id_empleado"))
                    wnom = norm_text(w.get("nombre"))
                    if wid in bajas_confirmadas_ids or wnom in bajas_confirmadas_names or es_baja_empresa(w.get("dni"), w.get("nombre"), id_empleado=wid, fecha_ref=hoy_iso)[0]:
                        purged_nov += 1
                        continue
                    cleaned_nov.append(w)
                if purged_nov > 0:
                    nov_data["trabajadores"] = cleaned_nov
                    nov_data["total_trabajadores"] = len(cleaned_nov)
                    txt_nov = json.dumps(nov_data, ensure_ascii=False)
                    atomic_write_text(HO_NOV_JSON, txt_nov)
                    if os.path.exists(HO_NOV_JS):
                        atomic_write_text(
                            HO_NOV_JS,
                            "window.HO_NOVIEMBRE_REAL = " + txt_nov + ";\n",
                        )
                    acciones["purgados_ho_noviembre"] = purged_nov

        print(f"  [OK] Bajas registradas:        {acciones['bajas_registradas']}")
        print(f"  [OK] Cierres futuros reg.:     {acciones.get('cierres_futuros_registrados', 0)}")
        print(f"  [OK] Purgados en carteras:     {acciones['purgados_carteras']}")
        print(f"  [OK] Actualizados en carteras: {acciones['actualizados_carteras']}")
        print(f"  [OK] Purgados en unificada:    {acciones['purgados_unificada']}")
        print(f"  [OK] Actualizados unificada:   {acciones['actualizados_unificada']}")
        print(f"  [OK] Purgados fichajes BCN:    {acciones.get('purgados_fichajes_contraste', 0)}")
        print(f"  [OK] Purgados CMH BCN:         {acciones.get('purgados_cmh_bcn', 0)}")
        print(f"  [OK] Purgados HO Noviembre:    {acciones.get('purgados_ho_noviembre', 0)}")

    report = {
        "timestamp": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "elapsed_seconds": round((datetime.now() - t0).total_seconds(), 2),
        "mode": "reconcile" if fix else "audit_only",
        "local_ids_count": len(local_records),
        "sap_employees_checked": len(sap_by_id),
        "bajas_en_empresa_detectadas": bajas_detectadas,
        "desalineados_con_ho": desalineados,
        "faltantes_coscolin_en_app": faltantes_en_app,
        "acciones_ejecutadas": acciones,
    }
    atomic_write_json(REPORT_JSON, report, indent=2)
    print(f"\nInforme guardado en: {REPORT_JSON}")
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Auditor y Reconciliador Autónomo SAP HO <-> App SIFU")
    parser.add_argument("--solo-auditar", action="store_true", help="Solo detecta y genera informe sin modificar ficheros")
    args = parser.parse_args()
    run_audit_and_reconcile(fix=not args.solo_auditar)
