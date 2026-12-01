# -*- coding: utf-8 -*-
"""
SERVICIO CENTRALIZADO DE BAJAS DEFINITIVAS DE EMPRESA - SIFU GIRONA
Gestiona la lista y persistencia de operarios que YA NO ESTÁN EN LA EMPRESA (desvinculados, bajas definitivas, fin de contrato).
Asegura que nunca aparezcan en censos, fichajes, cuadrantes ni auditorías.
"""

import os
import json
import re
import time
import unicodedata
from datetime import datetime

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
BAJAS_EMPRESA_FILE = os.path.join(BASE_DIR, "bajas_empresa_sifu.json")
BAJAS_EMPRESA_JS_FILE = os.path.join(BASE_DIR, "bajas_empresa_data.js")

def normalize_id(eid):
    if not eid:
        return ""
    digits = re.sub(r'\D', '', str(eid))
    return digits.zfill(8) if digits else str(eid).strip()

def normalize_text(text):
    if not text:
        return ""
    text = unicodedata.normalize('NFD', str(text))
    text = re.sub(r'[\u0300-\u036f]', '', text)
    return re.sub(r'[^A-Z0-9 ]', '', text.upper()).strip()

def normalize_dni(dni):
    if not dni:
        return ""
    return re.sub(r'[\s\-_.]', '', str(dni)).upper()

# Lista base de personas confirmadas que YA NO ESTÁN en SIFU (HECTOR GOMEZ, NATALIA HRABAN, ZAKARIAE ALAMI, JAVIER SANCHEZ, MANUEL TITOS)
BAJAS_INICIALES = [
    {"dni": "40561222D", "nombre": "HECTOR GOMEZ CARRERA", "motivo": "Dado de baja en SAP HO (FechaFiniquito)"},
    {"dni": "40529718S", "nombre": "JAVIER RAUL SANCHEZ CHILLON", "motivo": "Jardinería / No está en plantilla de operaciones"},
    {"dni": "40526220J", "nombre": "MANUEL TITOS LOZANO", "motivo": "Jardinería / No está en plantilla de operaciones"},
    {"dni": "Z1320496W", "nombre": "NATALIA HRABAN", "motivo": "Dado de baja en SAP HO (FechaFiniquito)"},
    {"dni": "46173041N", "nombre": "ZAKARIAE ALAMI-MERROUNI EL BAKKARI", "motivo": "Dado de baja en SAP HO (FechaFiniquito)"}
]

def load_bajas_empresa():
    """Carga el diccionario completo de bajas de empresa."""
    if not os.path.exists(BAJAS_EMPRESA_FILE):
        data = {
            "ultima_actualizacion": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "bajas": {}
        }
        for b in BAJAS_INICIALES:
            cdni = normalize_dni(b["dni"])
            data["bajas"][cdni] = {
                "dni": cdni,
                "nombre": b["nombre"].upper(),
                "nombre_norm": normalize_text(b["nombre"]),
                "motivo": b.get("motivo", "Ya no sigue en SIFU"),
                "fecha_registro": datetime.now().strftime("%Y-%m-%d")
            }
        save_bajas_empresa(data)
        return data

    try:
        with open(BAJAS_EMPRESA_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
            # Asegurar que las iniciales siempre estén presentes
            modificado = False
            for b in BAJAS_INICIALES:
                cdni = normalize_dni(b["dni"])
                if cdni not in data.get("bajas", {}):
                    data.setdefault("bajas", {})[cdni] = {
                        "dni": cdni,
                        "nombre": b["nombre"].upper(),
                        "nombre_norm": normalize_text(b["nombre"]),
                        "motivo": b.get("motivo", "Ya no sigue en SIFU"),
                        "fecha_registro": datetime.now().strftime("%Y-%m-%d")
                    }
                    modificado = True
            if modificado:
                save_bajas_empresa(data)
            return data
    except Exception as e:
        print(f"Error cargando {BAJAS_EMPRESA_FILE}: {e}")
        return {"bajas": {}}

def _safe_write_file(target_path, content_str):
    """Escritura segura compatible con bloqueos temporales de OneDrive en Windows."""
    tmp = target_path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(content_str)
    for attempt in range(5):
        try:
            os.replace(tmp, target_path)
            return
        except PermissionError:
            time.sleep(0.15 * (attempt + 1))
    # Fallback directo si OneDrive mantiene lock sobre rename
    try:
        with open(target_path, "w", encoding="utf-8") as f:
            f.write(content_str)
    finally:
        try:
            if os.path.exists(tmp):
                os.remove(tmp)
        except Exception:
            pass

def save_bajas_empresa(data):
    """Guarda atómicamente el archivo de bajas de empresa y regenera bajas_empresa_data.js."""
    data["ultima_actualizacion"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    _safe_write_file(BAJAS_EMPRESA_FILE, json.dumps(data, ensure_ascii=False, indent=2))

    # Sincronizar siempre bajas_empresa_data.js para que el frontend reciba los cambios al instante
    try:
        bajas_dict = data.get("bajas", {})
        payload_js = (
            "// BAJAS DEFINITIVAS DE EMPRESA SIFU (SAP S/4HANA & HO · con Fecha de Fin)\n"
            f"// Actualizado: {data['ultima_actualizacion']}\n"
            "window.BAJAS_EMPRESA_PAYLOAD = "
            + json.dumps(bajas_dict, ensure_ascii=False, indent=2)
            + ";\n"
        )
        _safe_write_file(BAJAS_EMPRESA_JS_FILE, payload_js)
    except Exception as e:
        print(f"Error generando {BAJAS_EMPRESA_JS_FILE}: {e}")

def registrar_baja_empresa(
    dni,
    nombre="",
    motivo="Ya no sigue en SIFU",
    fecha_fin=None,
    id_empleado=None,
    cerrado=True,
    id_status=None,
    nom_status=None,
    purgar=True,
):
    """Registra a un trabajador como baja/cierre en SAP HO (con su fecha_fin exacta)."""
    cdni = normalize_dni(dni)
    ceid = normalize_id(id_empleado)
    key = cdni or ceid
    if not key:
        return None
    cnom = (nombre or "").strip().upper()
    cnom_norm = normalize_text(cnom)
    fecha_fin_clean = str(fecha_fin).strip()[:10] if fecha_fin else None
    if fecha_fin_clean and not re.match(r'^\d{4}-\d{2}-\d{2}$', fecha_fin_clean):
        fecha_fin_clean = None

    data = load_bajas_empresa()
    data.setdefault("bajas", {})
    prev = data["bajas"].get(key) or {}
    rec = {
        "dni": cdni or prev.get("dni", ""),
        "id_empleado": ceid or prev.get("id_empleado", ""),
        "nombre": cnom or prev.get("nombre", ""),
        "nombre_norm": cnom_norm or prev.get("nombre_norm", ""),
        "motivo": motivo or prev.get("motivo", "Ya no sigue en SIFU"),
        "cerrado": bool(cerrado),
        "fecha_fin": fecha_fin_clean or prev.get("fecha_fin"),
        "id_status": str(id_status).strip() if id_status is not None else prev.get("id_status", ""),
        "nom_status": str(nom_status).strip() if nom_status is not None else prev.get("nom_status", ""),
        "fecha_registro": datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    }
    data["bajas"][key] = rec
    save_bajas_empresa(data)

    # Purgar inmediatamente solo si ya es efectiva hoy (sin fecha_fin o fecha_fin <= hoy)
    hoy_iso = datetime.now().strftime("%Y-%m-%d")
    efectiva_hoy = (not rec.get("fecha_fin")) or (rec["fecha_fin"] <= hoy_iso)
    if purgar and efectiva_hoy:
        purgar_trabajador_desvinculado(cdni, cnom)
    return rec

def es_baja_empresa(dni=None, nombre=None, id_empleado=None, fecha_ref=None):
    """Comprueba si un trabajador está de baja/cerrado en la fecha de referencia (por defecto hoy).
    Si tiene fecha_fin futura (> fecha_ref), todavía cuenta hasta su fecha de fin."""
    data = load_bajas_empresa()
    bajas = data.get("bajas", {})
    ref_iso = str(fecha_ref).strip()[:10] if fecha_ref else datetime.now().strftime("%Y-%m-%d")

    def _is_effective(info):
        if not info:
            return False
        ff = info.get("fecha_fin")
        if ff and re.match(r'^\d{4}-\d{2}-\d{2}$', str(ff)):
            return ref_iso >= str(ff)
        return True

    cdni = normalize_dni(dni)
    if cdni and cdni in bajas:
        info = bajas[cdni]
        return _is_effective(info), info

    ceid = normalize_id(id_empleado)
    if ceid:
        if ceid in bajas:
            info = bajas[ceid]
            return _is_effective(info), info
        for b in bajas.values():
            if b.get("id_empleado") and normalize_id(b.get("id_empleado")) == ceid:
                return _is_effective(b), b

    if nombre:
        norm = normalize_text(nombre)
        for b in bajas.values():
            if b.get("nombre_norm") and b["nombre_norm"] == norm:
                return _is_effective(b), b
            if norm and b.get("nombre_norm") and (norm in b["nombre_norm"] or b["nombre_norm"] in norm) and len(norm) > 8:
                return _is_effective(b), b

    return False, None

def purgar_trabajador_desvinculado(dni, nombre=""):
    """Elimina al trabajador de fichajes_censo_girona.json, fichajes_contraste_girona.json y fichajes_contraste_data.js."""
    cdni = normalize_dni(dni)
    cnom_norm = normalize_text(nombre)

    # 1. fichajes_censo_girona.json
    censo_file = os.path.join(BASE_DIR, "fichajes_censo_girona.json")
    if os.path.exists(censo_file):
        try:
            with open(censo_file, "r", encoding="utf-8") as f:
                censo = json.load(f)
            nuevo_censo = [
                w for w in censo
                if normalize_dni(w.get("dni")) != cdni and
                (not cnom_norm or normalize_text(w.get("name") or w.get("nombre")) != cnom_norm)
            ]
            if len(nuevo_censo) != len(censo):
                with open(censo_file, "w", encoding="utf-8") as f:
                    json.dump(nuevo_censo, f, ensure_ascii=False, indent=2)
                print(f"[PURGA] Eliminado de censo: {dni} {nombre}")
        except Exception as e:
            print(f"Error purgando censo: {e}")

    # 2. fichajes_contraste_girona.json y .js
    fich_file = os.path.join(BASE_DIR, "fichajes_contraste_girona.json")
    js_file = os.path.join(BASE_DIR, "fichajes_contraste_girona_data.js")
    if os.path.exists(fich_file):
        try:
            with open(fich_file, "r", encoding="utf-8") as f:
                fich_data = json.load(f)
            trabs = fich_data.get("trabajadores", [])
            nuevos_trabs = [
                w for w in trabs
                if normalize_dni(w.get("dni")) != cdni and
                (not cnom_norm or normalize_text(w.get("nombre")) != cnom_norm)
            ]
            if len(nuevos_trabs) != len(trabs):
                fich_data["trabajadores"] = nuevos_trabs
                fich_data["total_trabajadores"] = len(nuevos_trabs)
                fich_data["fichan_ok"] = sum(1 for w in nuevos_trabs if w.get("estado_semaforo") == "ok")
                fich_data["fichan_parcial"] = sum(1 for w in nuevos_trabs if w.get("estado_semaforo") == "nook")
                fich_data["no_fichan"] = sum(1 for w in nuevos_trabs if w.get("estado_semaforo") == "noficha")
                fich_data["en_baja"] = sum(1 for w in nuevos_trabs if w.get("estado_semaforo") == "baja")

                with open(fich_file, "w", encoding="utf-8") as f:
                    json.dump(fich_data, f, ensure_ascii=False, indent=2)

                payload_str = json.dumps(fich_data, ensure_ascii=False)
                with open(js_file, "w", encoding="utf-8") as f:
                    f.write(f"window.FICHAJES_CONTRASTE_PAYLOAD = {payload_str};\n")
                print(f"[PURGA] Eliminado de contraste: {dni} {nombre}")
        except Exception as e:
            print(f"Error purgando contraste: {e}")

if __name__ == "__main__":
    bajas = load_bajas_empresa()
    print(f"Bajas de empresa cargadas: {len(bajas.get('bajas', {}))} trabajadores.")
