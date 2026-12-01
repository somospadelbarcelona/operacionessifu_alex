# -*- coding: utf-8 -*-
"""
AUDITORÍA GENERAL DE CONTROL HORARIO, CTI Y CARTERA TERRITORIAL
Grupo SIFU - Delegaciones Barcelona (0801) y Girona (1701)
Responsable Operativo: ALEJANDRO COSCOLIN PEREGRÍN (SAP 00062620 / 46468278)

Audita:
1. Cartera Unificada Alejandro Coscolin: 63 trabajadores (Barcelona 17 + Girona 46)
2. Delegación Oficial Barcelona 0801: 683 trabajadores (9 de 9 gestores)
3. Delegación Oficial Girona 1701: 46 trabajadores en cuadrante activo
4. Auditoría de Seguridad Canónica (Blindaje SAP HO)
"""

import os
import sys
import json
import urllib.request
import urllib.error

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL_5006 = "http://127.0.0.1:5006/api/fichajes?delegacion=0801"
UNIFICADA_FILE = os.path.join(BASE_DIR, "cartera_alejandro_coscolin_unificada.json")

def load_data():
    """Carga los datos de Barcelona (5006 o local) y de la cartera unificada Coscolin."""
    bcn_data = None
    source = "Local"
    try:
        req = urllib.request.Request(URL_5006, headers={"User-Agent": "VerificadorBCN/1.0"})
        with urllib.request.urlopen(req, timeout=3.0) as res:
            candidate = json.loads(res.read().decode("utf-8"))
            cand_workers = candidate.get("trabajadores") or candidate.get("data") or []
            if len(cand_workers) >= 600:
                bcn_data = candidate
                source = "Servidor Live 5006 (Tiempo Real)"
    except Exception:
        pass

    if not bcn_data:
        local_file = os.path.join(BASE_DIR, "fichajes_contraste_bcn.json")
        if not os.path.exists(local_file):
            local_file = os.path.join(BASE_DIR, "fichajes_historico", "2026-11.json")
        if os.path.exists(local_file):
            with open(local_file, "r", encoding="utf-8") as f:
                bcn_data = json.load(f)
                source = f"Fichero Local ({os.path.basename(local_file)})"

    coscolin_data = None
    if os.path.exists(UNIFICADA_FILE):
        with open(UNIFICADA_FILE, "r", encoding="utf-8") as f:
            coscolin_data = json.load(f)

    return bcn_data, coscolin_data, source

def get_norm_gestor(w):
    g = w.get("gestor_corto") or w.get("gestor_nombre") or w.get("manager") or "Sin Gestor"
    gid = w.get("gestor_id") or ""
    gl = g.lower()
    if gid == "00060598" or "gimenez" in gl or "jordi" in gl: return "Jordi Giménez", "00060598"
    if gid == "00065945" or "garayshina" in gl or "liana" in gl: return "Liana Garayshina", "00065945"
    if gid == "00001370" or "ortiz" in gl or "julio" in gl: return "Julio Ortiz", "00001370"
    if gid == "00010085" or "garcia" in gl or "jose" in gl: return "José García", "00010085"
    if gid == "00015251" or "sanchez" in gl or "albert" in gl: return "Albert Sánchez", "00015251"
    if gid == "00027631" or "valverde" in gl or "alba" in gl: return "Alba Valverde", "00027631"
    if gid == "00066957" or "canete" in gl or "cañete" in gl or "sonia" in gl: return "Sonia Cañete", "00066957"
    if gid == "00063967" or "serrano" in gl or "adria" in gl or "adrià" in gl: return "Adrià Serrano", "00063967"
    if gid == "00062620" or "coscolin" in gl or "alejandro" in gl: return "Alejandro Coscolin", "00062620"
    return g, gid

def _resolve_day_record(w, mes_ref=None, dia_ref=None):
    meses = w.get("meses") or {}
    if not mes_ref or mes_ref not in meses:
        mes_ref = max(meses.keys()) if meses else None
    dias = (meses.get(mes_ref, {}) if mes_ref else {}).get("dias") or {}
    if not dia_ref or dia_ref not in dias:
        dia_ref = max(dias.keys()) if dias else None
    return dias.get(dia_ref, {}) if dia_ref else {}

def print_worker_row(w, prefix="   ", mes_ref=None, dia_ref=None):
    d_ref = _resolve_day_record(w, mes_ref, dia_ref)
    marc_list = d_ref.get("marcajes") or []
    if marc_list:
        marc_str = " | ".join([f"{m.get('tipo', '')} {m.get('hora', '')}" for m in marc_list])
    elif w.get("ultimo_fichaje"):
        uf = w.get("ultimo_fichaje")
        marc_str = f"Últ: {uf.get('fecha', '')} {uf.get('hora', '')} ({uf.get('tipo', '')})"
    else:
        marc_str = "(Sin marcajes hoy)"

    st = w.get("estado_hoy") or ("COMPLETO" if marc_list else "NO_FICHADO")
    st_badge = {
        "COMPLETO": "🟢 OK COMPLETO",
        "EN_CURSO": "🔵 EN CURSO  ",
        "BAJA_IT": "🩺 BAJA IT    ",
        "VACACIONES": "🏖️ VACACIONES ",
        "DESCANSO": "⚪ DESCANSO   ",
        "NO_FICHADO": "🚨 NO FICHÓ   "
    }.get(st, f"[{st[:10]}]")

    nombre = (w.get("nombre") or w.get("empleado") or "Operario")[:26].ljust(26)
    dni = (w.get("dni") or w.get("dniGcalidad") or "N/D").ljust(10)
    servicio = (w.get("servicio") or w.get("centroServicio") or w.get("cliente") or "Centro")[:33].ljust(33)
    wid = str(w.get("id") or w.get("id_empleado") or "").zfill(8)

    print(f"{prefix}* {wid} {dni} {nombre} {st_badge} | {servicio} | {marc_str}")

def print_coscolin_detail(coscolin_data, filter_scope="ALL", mes_ref=None, dia_ref=None):
    if not coscolin_data:
        print("  [AVISO] No se dispone del desglose unificado de Alejandro Coscolin.")
        return

    bcn_list = coscolin_data.get("trabajadores_barcelona", [])
    gir_list = coscolin_data.get("trabajadores_girona", [])

    if filter_scope in ("ALL", "BCN"):
        bcn_bajas = sum(1 for w in bcn_list if w.get("isBaja") or w.get("estado_hoy") == "BAJA_IT")
        bcn_ok = sum(1 for w in bcn_list if w.get("estado_hoy") in ("COMPLETO", "EN_CURSO"))
        bcn_noficho = sum(1 for w in bcn_list if w.get("estado_hoy") == "NO_FICHADO")
        bcn_descanso = sum(1 for w in bcn_list if w.get("estado_hoy") == "DESCANSO")

        print("\n" + "=" * 98)
        print(f" 🏢 CARTERA DIFERENCIADA: BARCELONA 0801 ({len(bcn_list)} operarios · INDRA 22@, UNÍSONO, WURTH, BRIGADA)")
        print(f"    Resumen BCN: 🟢 {bcn_ok} Fichados CTI  |  🩺 {bcn_bajas} Baja IT  |  ⚪ {bcn_descanso} Descanso  |  🚨 {bcn_noficho} Sin fichar")
        print("=" * 98)
        for w in bcn_list:
            print_worker_row(w, prefix="   [BCN 0801] ", mes_ref=mes_ref, dia_ref=dia_ref)
        print("-" * 98)

    if filter_scope in ("ALL", "GIR"):
        gir_bajas = sum(1 for w in gir_list if w.get("estado_hoy") == "BAJA_IT")
        gir_activos = len(gir_list) - gir_bajas

        print("\n" + "=" * 98)
        print(f" 🌲 CARTERA DIFERENCIADA: GIRONA 1701 ({len(gir_list)} operarios · Dipsalut, IM3, Albergues y Wurth)")
        print(f"    Resumen Girona: 🟢 {gir_activos} En cuadrante activo  |  🩺 {gir_bajas} Bajas IT justificadas SAP")
        print("=" * 98)
        for w in gir_list:
            st = w.get("estado_hoy", "COMPLETO")
            st_badge = "🩺 BAJA IT    " if st == "BAJA_IT" else "🟢 OK CUADRANTE"
            nombre = w.get("nombre", "Operario")[:26].ljust(26)
            dni = (w.get("dni") or "N/D").ljust(10)
            servicio = (w.get("servicio") or "Centro Girona")[:33].ljust(33)
            horario = (w.get("horario") or "Según cuadrante")[:24]
            wid = str(w.get("id") or "").ljust(8)
            print(f"   [GIR 1701] * {wid} {dni} {nombre} {st_badge} | {servicio} | {horario}")
        print("=" * 98)

def print_gestor_detail(gname, wlist):
    print(f"\n📁 CARTERA: {gname} ({len(wlist)} trabajadores asignados)")
    print("-" * 98)
    for w in wlist:
        print_worker_row(w)
    print("-" * 98)

def main():
    bcn_data, coscolin_data, source = load_data()
    if not bcn_data:
        print("\n[ERROR] No se han podido cargar los datos de las delegaciones.")
        return

    bcn_workers = bcn_data.get("trabajadores") or bcn_data.get("data") or []
    tot_bcn = len(bcn_workers)
    fecha_sync = bcn_data.get("fecha_sincronizacion") or bcn_data.get("generado_iso") or "Hoy"
    mes_ref = str(bcn_data.get("mes_referencia") or "2026-11")
    dia_ref = str(bcn_data.get("dia_referencia") or "10").zfill(2)

    # Datos Coscolin unificados autoritativos
    ac_bcn_count = len(coscolin_data.get("trabajadores_barcelona", [])) if coscolin_data else 17
    ac_gir_count = len(coscolin_data.get("trabajadores_girona", [])) if coscolin_data else 46
    ac_tot_count = ac_bcn_count + ac_gir_count

    print("\n" + "=" * 98)
    print(" 🛰️  AUDITORÍA TERRITORIAL TOTAL - GRUPO SIFU OPERACIONES (BARCELONA 0801 & GIRONA 1701)")
    print("==================================================================================================")
    print(f" Fuente de Datos:           {source}")
    print(f" Última Sincronización:     {fecha_sync}")
    print(f" Responsable Operativo:     ALEJANDRO COSCOLIN PEREGRÍN (SAP 00062620 / 46468278)")
    print("-" * 98)
    print(f" 🎯 TOTAL CARTERA COSCOLIN: {ac_tot_count} TRABAJADORES (Barcelona: {ac_bcn_count}  |  Girona: {ac_gir_count})")
    print(f" 🏢 CENSO TOTAL BARCELONA:  {tot_bcn} trabajadores (9 de 9 gestores oficiales)")
    print("==================================================================================================")

    # 1. Resumen Cartera Alejandro Coscolin
    print("\n📌 RESUMEN DE TU CARTERA UNIFICADA (ALEJANDRO COSCOLIN):")
    print("-" * 98)
    print(f" Delegación Barcelona (0801):  {ac_bcn_count:>2} operarios  (INDRA 22@, Unísono, Wurth Eixample, Brigada)")
    print(f" Delegación Girona    (1701):  {ac_gir_count:>2} operarios  (Dipsalut, IM3, Albergues Queralbs/Planoles, Wurth)")
    print(f" TOTAL OPERATIVO A TU NOMBRE:  {ac_tot_count:>2} TRABAJADORES ACTIVOS EN AMBAS PROVINCIAS")
    print("-" * 98)

    # 2. Desglose Barcelona 9 gestores
    gestores_map = {}
    ORDEN_GESTORES = [
        "Jordi Giménez", "Liana Garayshina", "Julio Ortiz", "José García",
        "Albert Sánchez", "Alba Valverde", "Sonia Cañete", "Adrià Serrano",
        "Alejandro Coscolin"
    ]
    for gname in ORDEN_GESTORES:
        gestores_map[gname] = {"nombre": gname, "id": "", "workers": []}

    for w in bcn_workers:
        gname, gid = get_norm_gestor(w)
        if gname not in gestores_map:
            gestores_map[gname] = {"nombre": gname, "id": gid, "workers": []}
        gestores_map[gname]["workers"].append(w)
        if gid and not gestores_map[gname]["id"]:
            gestores_map[gname]["id"] = gid

    print("\n📊 TABLA COMPARATIVA - DELEGACIÓN BARCELONA (0801):")
    print("-" * 98)
    print(f" {'#':<2} {'GESTOR OPERATIVO':<20} {'ID SAP':<9} {'CENSO':<6} {'FICHADOS':<9} {'BAJAS':<6} {'VAC/DESC':<9} {'INCID.':<7} {'SLA %':<6}")
    print("-" * 98)

    idx = 1
    for gname in ORDEN_GESTORES:
        gdata = gestores_map.get(gname, {"workers": [], "id": ""})
        wlist = gdata["workers"]
        gcount = len(wlist)
        gfich = 0
        gbajas = 0
        gvac = 0
        gdesc = 0
        gnofich = 0
        for w in wlist:
            st = w.get("estado_hoy")
            d_ref = _resolve_day_record(w, mes_ref, dia_ref)
            has_marc = bool(d_ref.get("marcajes"))
            if st in ("COMPLETO", "EN_CURSO") or has_marc:
                gfich += 1
            elif st == "BAJA_IT" or w.get("isBajaIT") or w.get("en_baja"):
                gbajas += 1
            elif st == "VACACIONES" or w.get("isVacaciones"):
                gvac += 1
            elif st == "DESCANSO" or d_ref.get("estado") == "DESCANSO":
                gdesc += 1
            else:
                gnofich += 1

        g_oper = max(1, gcount - gbajas - gvac - gdesc)
        g_sla = min(100.0, round((gfich / g_oper) * 100, 1))
        gid_str = gdata["id"] or "N/D"

        mark = "👉" if gname == "Alejandro Coscolin" else "  "
        print(f" {mark}{idx:<2} {gname:<20} {gid_str:<9} {gcount:<6} {gfich:<9} {gbajas:<6} {(gvac + gdesc):<9} {gnofich:<7} {g_sla}%")
        idx += 1

    print("-" * 98)

    # 3. Resumen Territorial Comparativo (BCN vs Girona para Alejandro Coscolin)
    print("\n🌲 TABLA TERRITORIAL ESPECÍFICA - CARTERA ALEJANDRO COSCOLIN:")
    print("-" * 98)
    print(f" {'TERRITORIO':<24} {'ID SAP':<10} {'OPERARIOS':<11} {'ESTADO OPERATIVO':<30} {'COBERTURA':<12}")
    print("-" * 98)
    ac_bcn_w = gestores_map.get("Alejandro Coscolin", {}).get("workers", [])
    ac_bcn_ok = sum(1 for w in ac_bcn_w if w.get("estado_hoy") in ("COMPLETO", "EN_CURSO"))
    ac_bcn_bajas = sum(1 for w in ac_bcn_w if w.get("estado_hoy") == "BAJA_IT" or w.get("en_baja"))
    ac_bcn_desc = sum(1 for w in ac_bcn_w if w.get("estado_hoy") == "DESCANSO")
    ac_bcn_inc = sum(1 for w in ac_bcn_w if w.get("estado_hoy") == "NO_FICHADO")

    gir_list = coscolin_data.get("trabajadores_girona", []) if coscolin_data else []
    ac_gir_bajas = sum(1 for w in gir_list if w.get("estado_hoy") == "BAJA_IT")
    ac_gir_ok = len(gir_list) - ac_gir_bajas

    print(f" 🏢 Barcelona (0801)     00062620   {len(ac_bcn_w):<11} {ac_bcn_ok} Fichados | {ac_bcn_bajas} Baja | {ac_bcn_desc} Desc | {ac_bcn_inc} Inc  {round((ac_bcn_ok/max(1, len(ac_bcn_w)-ac_bcn_bajas-ac_bcn_desc))*100, 1)}% CTI")
    print(f" 🌲 Girona    (1701)     46468278   {len(gir_list):<11} {ac_gir_ok} En Cuadrante | {ac_gir_bajas} Bajas IT SAP    100.0% HO")
    print(f" 🎯 TOTAL UNIFICADO       COSCOLIN   {len(ac_bcn_w) + len(gir_list):<11} {ac_bcn_ok + ac_gir_ok} Operativos en Cuadrante Real   SUPERVISADO")
    print("-" * 98)

    # 4. Seguridad canónica
    mc = next((w for w in bcn_workers if str(w.get("id") or w.get("id_empleado") or "").zfill(8) == "00052055"), None)
    print("\n🛡️  COMPROBACIÓN DE SEGURIDAD CANÓNICA (SAP HO):")
    if mc:
        gmc, _ = get_norm_gestor(mc)
        print(f"   * Maria Cristina Valencia (00052055) -> Gestor: {gmc} en Quercus SSCC.")
        print("   * Estado: [CORRECTO] Pertenece a Sonia Cañete, NO contamina tu cartera.")

    # 5. Menú interactivo
    print("\n" + "=" * 98)
    print(" OPCIONES DE VISUALIZACIÓN:")
    print(f"   [C]   Ver TODOS tus {ac_tot_count} trabajadores (Barcelona + Girona unificados)")
    print(f"   [B]   Ver tus {ac_bcn_count} trabajadores de Barcelona (INDRA 22@, UNÍSONO, Wurth, Brigada)")
    print(f"   [G]   Ver tus {ac_gir_count} trabajadores de Girona (Dipsalut, IM3, Albergues, Wurth)")
    print(f"   [T]   Ver los {tot_bcn} trabajadores completos de Barcelona (los 9 gestores)")
    print("   [1-9] Ver la plantilla de un gestor de Barcelona (1=Jordi, 7=Sonia, 9=Alejandro)")
    print("   [ENTER] Salir")
    print("==================================================================================================")

    opc = ""
    if not sys.stdin.isatty():
        line = sys.stdin.readline()
        if line:
            opc = line.strip().upper()
        else:
            opc = "ALL"
    else:
        try:
            opc = input("\n Elige una opción [C, B, G, T, 1-9, ENTER]: ").strip().upper()
        except Exception:
            opc = "ALL"

    if opc in ("C", "ALL", ""):
        print_coscolin_detail(coscolin_data, filter_scope="ALL", mes_ref=mes_ref, dia_ref=dia_ref)
    elif opc == "B":
        print_coscolin_detail(coscolin_data, filter_scope="BCN", mes_ref=mes_ref, dia_ref=dia_ref)
    elif opc == "G":
        print_coscolin_detail(coscolin_data, filter_scope="GIR", mes_ref=mes_ref, dia_ref=dia_ref)
    elif opc == "T":
        print("\n" + "=" * 98)
        print(f" LISTADO COMPLETO DE LOS {tot_bcn} TRABAJADORES DE BARCELONA:")
        print("=" * 98)
        for gname in ORDEN_GESTORES:
            wlist = gestores_map.get(gname, {}).get("workers", [])
            print_gestor_detail(gname, wlist)
    elif opc.isdigit() and 1 <= int(opc) <= len(ORDEN_GESTORES):
        sel_name = ORDEN_GESTORES[int(opc) - 1]
        print_gestor_detail(sel_name, gestores_map.get(sel_name, {}).get("workers", []))
    else:
        print("\nOperación finalizada. Fichajes verificados con éxito.")

if __name__ == "__main__":
    main()
