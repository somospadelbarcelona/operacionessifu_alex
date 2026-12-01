# -*- coding: utf-8 -*-
"""
Utilidades compartidas de atomicidad, locks de proceso y reglas canónicas BCN (0801).
Evita corrupción en OneDrive, procesos duplicados y regresiones en la cartera Coscolin.
"""

import os
import sys
import json
import time
import atexit
import logging

logger = logging.getLogger("bcn_canonical_rules")
BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Mapa canónico oficial Barcelona (0801) de Alejandro Coscolin Peregrín (00062620)
COSCOLIN_BCN_OVERRIDES = {
    "00043863": {"nombre": "ALICIA PARRILLA MARTINEZ", "dni": "38461194L", "servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "LIMPIEZA"},
    "00020855": {"nombre": "CARMEN RUIZ GARCIA", "dni": "46538701H", "servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "LIMPIEZA"},
    "00041438": {"nombre": "DORIS IMADE", "dni": "Y1948988M", "servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "LIMPIEZA"},
    "00024905": {"nombre": "EDISON ALEXANDER SUAREZ DE LA ROSA", "dni": "26632922A", "servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "LIMPIEZA"},
    "00058319": {"nombre": "JOHN JAIRO BUITRAGO MOLINA", "dni": "49950004F", "servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "LIMPIEZA"},
    "00001571": {"nombre": "JONATHAN SENA MEDINA", "dni": "58005493E", "servicio": "PGOC018081L - PGO LIMPIEZA BARCELONA", "sector": "BRIGADA / LIMPIEZA"},
    "00011668": {"nombre": "LAIA LERMA CRUZ", "dni": "53867995V", "servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "LIMPIEZA"},
    "00018191": {"nombre": "MARIA CARMEN LEMA GRAINO", "dni": "76360280G", "servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "LIMPIEZA"},
    "00027091": {"nombre": "MARIA DOLORES RIOS PINEDA", "dni": "33923916C", "servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "LIMPIEZA"},
    "00056973": {"nombre": "MARLEN WALTERINE DIAZ ORTEGA", "dni": "25624520J", "servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "LIMPIEZA"},
    "00033962": {"nombre": "MERCEDES ESPINAR GINES", "dni": "52629865T", "servicio": "UNISONO BARCELONA / WURTH EIXAMPLE", "sector": "LIMPIEZA"},
    "00063558": {"nombre": "MERITXELL GALINDO PRIETO", "dni": "79303170K", "servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "LIMPIEZA"},
    "00005815": {"nombre": "RAMON BERNAL HERRERA", "dni": "37392875G", "servicio": "PGOC018081L - PGO LIMPIEZA BARCELONA", "sector": "BRIGADA / LIMPIEZA"},
    "00057602": {"nombre": "SOUMAYA EL ASSAS RBATI", "dni": "61954881B", "servicio": "UNISONO BARCELONA (PROY014012-P1)", "sector": "LIMPIEZA"},
    "00052570": {"nombre": "MONICA CALLADO GARCIA", "dni": "46406858B", "servicio": "UNISONO BARCELONA (PROY014012-P1)", "sector": "LIMPIEZA"},
    "00054875": {"nombre": "SIDI AHMED BOUHADI", "dni": "X3009818S", "servicio": "UNISONO BARCELONA (PROY014012-P1)", "sector": "LIMPIEZA"},
    "00064500": {"nombre": "CARLOS ALFREDO MEDRANO MARCOS", "dni": "26565267Z", "servicio": "UNISONO BARCELONA (PROY014012-P1)", "sector": "LIMPIEZA"},
}


def is_pid_running(pid: int) -> bool:
    """Comprueba de forma segura si un PID sigue activo en Windows/POSIX."""
    if not pid or pid <= 0:
        return False
    if sys.platform == "win32":
        try:
            import ctypes
            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            STILL_ACTIVE = 259
            h = ctypes.windll.kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
            if not h:
                return False
            try:
                exit_code = ctypes.c_ulong()
                ok = ctypes.windll.kernel32.GetExitCodeProcess(h, ctypes.byref(exit_code))
                return bool(ok and exit_code.value == STILL_ACTIVE)
            finally:
                ctypes.windll.kernel32.CloseHandle(h)
        except Exception:
            pass
    try:
        os.kill(int(pid), 0)
        return True
    except Exception:
        return False


def atomic_write_text(path: str, content: str, retries: int = 8) -> None:
    """Escritura atómica vía archivo temporal + os.replace resistente a bloqueos de OneDrive."""
    parent = os.path.dirname(os.path.abspath(path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    tmp_path = f"{path}.{os.getpid()}.tmp"
    with open(tmp_path, "w", encoding="utf-8") as f:
        f.write(content)
        f.flush()
        os.fsync(f.fileno())
    last_err = None
    for i in range(retries):
        try:
            os.replace(tmp_path, path)
            return
        except (PermissionError, OSError) as err:
            last_err = err
            time.sleep(0.15 * (i + 1))
    # Fallback limpio si OneDrive bloquea os.replace momentáneamente
    try:
        with open(path, "w", encoding="utf-8") as f:
            f.write(content)
    except Exception:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except Exception:
                pass
        if last_err:
            raise last_err
    if os.path.exists(tmp_path):
        try:
            os.remove(tmp_path)
        except Exception:
            pass


def atomic_write_json(path: str, data, indent=None, retries: int = 8) -> None:
    txt = json.dumps(data, ensure_ascii=False, indent=indent)
    atomic_write_text(path, txt, retries=retries)


class FileSyncLock:
    """Lock inter-proceso mediante archivo exclusivo con expiración de huérfanos."""

    def __init__(self, lock_path: str, timeout: float = 25.0, stale_sec: float = 180.0):
        self.lock_path = lock_path
        self.timeout = timeout
        self.stale_sec = stale_sec
        self._acquired = False

    def __enter__(self):
        deadline = time.time() + self.timeout
        perm_errors = 0
        while True:
            try:
                fd = os.open(self.lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    f.write(json.dumps({"pid": os.getpid(), "ts": time.time()}))
                self._acquired = True
                return self
            except (FileExistsError, PermissionError, OSError) as exc:
                if isinstance(exc, PermissionError):
                    perm_errors += 1
                    # En Windows/OneDrive el archivo .lock puede quedar bloqueado brevemente por el agente de sincronización
                    if perm_errors >= 8 and time.time() >= deadline - (self.timeout * 0.5):
                        self._acquired = False
                        return self
                # Comprobar si el lock quedó huérfano
                try:
                    with open(self.lock_path, "r", encoding="utf-8") as f:
                        info = json.load(f)
                    holder_pid = int(info.get("pid") or 0)
                    holder_ts = float(info.get("ts") or 0.0)
                    if (holder_pid and not is_pid_running(holder_pid)) or (time.time() - holder_ts > self.stale_sec):
                        os.remove(self.lock_path)
                        continue
                except Exception:
                    try:
                        if os.path.exists(self.lock_path) and (time.time() - os.path.getmtime(self.lock_path) > 15.0):
                            os.remove(self.lock_path)
                            continue
                    except Exception:
                        pass
                if time.time() >= deadline:
                    # Fallback seguro en entornos OneDrive: no tumbar la auditoría por un .lock bloqueado
                    self._acquired = False
                    return self
                time.sleep(0.25)

    def __exit__(self, exc_type, exc_val, exc_tb):
        if self._acquired and os.path.exists(self.lock_path):
            try:
                os.remove(self.lock_path)
            except Exception:
                pass
        self._acquired = False


class SingleInstanceGuard:
    """Evita múltiples instancias simultáneas de un mismo daemon mediante archivo .pid."""

    def __init__(self, pid_path: str):
        self.pid_path = pid_path
        self._owned = False

    def acquire(self) -> bool:
        if os.path.exists(self.pid_path):
            try:
                old_pid = int(open(self.pid_path, "r", encoding="utf-8").read().strip() or "0")
                if old_pid and old_pid != os.getpid() and is_pid_running(old_pid):
                    return False
            except Exception:
                pass
        atomic_write_text(self.pid_path, str(os.getpid()))
        self._owned = True
        atexit.register(self.release)
        return True

    def release(self):
        if self._owned and os.path.exists(self.pid_path):
            try:
                cur = int(open(self.pid_path, "r", encoding="utf-8").read().strip() or "0")
                if cur == os.getpid():
                    os.remove(self.pid_path)
            except Exception:
                pass
        self._owned = False


def rotate_log_if_needed(log_path: str, max_bytes: int = 5 * 1024 * 1024) -> None:
    """Rota el log a .1 si supera el tamaño máximo."""
    try:
        if os.path.exists(log_path) and os.path.getsize(log_path) > max_bytes:
            bak = log_path + ".1"
            if os.path.exists(bak):
                try:
                    os.remove(bak)
                except Exception:
                    pass
            os.replace(log_path, bak)
    except Exception:
        pass


def apply_coscolin_bcn_overrides_to_carteras(hc_data: dict) -> dict:
    """
    Aplica los overrides canónicos de Barcelona (0801) sobre un payload de ho_carteras
    para garantizar los 17 operarios de Alejandro Coscolin y evitar la contaminación de 00052055,
    filtrando siempre bajas definitivas de empresa.
    """
    if not isinstance(hc_data, dict):
        return hc_data

    if BASE_DIR not in sys.path:
        sys.path.insert(0, BASE_DIR)
    try:
        from bajas_empresa_service import es_baja_empresa
    except Exception:
        def es_baja_empresa(dni=None, nombre=None):
            return False, None

    raw_workers = hc_data.get("trabajadores") or []
    hc_workers = [
        hw for hw in raw_workers
        if str(hw.get("id", "")).zfill(8) != "00046521"
        and not es_baja_empresa(hw.get("dni"), hw.get("nombre"))[0]
    ]
    hc_by_id = {}

    for hw in hc_workers:
        hid = str(hw.get("id", "")).zfill(8)
        hc_by_id[hid] = hw
        if hid in COSCOLIN_BCN_OVERRIDES:
            ov = COSCOLIN_BCN_OVERRIDES[hid]
            hw["gestor_id"] = "00062620"
            hw["responsable_rrhh"] = "ALEJANDRO COSCOLIN PEREGRIN"
            hw["responsable_corto"] = "Alejandro Coscolin"
            hw["gestor_proyecto_principal_id"] = "00062620"
            hw["gestor_proyecto_principal_nombre"] = "ALEJANDRO COSCOLIN PEREGRIN"
            if not hw.get("cliente_principal"):
                hw["cliente_principal"] = ov["servicio"]
        elif hid == "00052055" or "VALENCIA JARAMILLO" in str(hw.get("nombre", "")).upper():
            hw["gestor_id"] = "00066957"
            hw["responsable_rrhh"] = "SONIA CAÑETE CÁRDENAS PERAL"
            hw["responsable_corto"] = "Sonia Cañete"
            hw["gestor_proyecto_principal_id"] = "00066957"
            hw["gestor_proyecto_principal_nombre"] = "SONIA CAÑETE CÁRDENAS PERAL"

    for mid, ov in COSCOLIN_BCN_OVERRIDES.items():
        if es_baja_empresa(ov.get("dni"), ov.get("nombre"))[0]:
            continue
        if mid not in hc_by_id:
            hc_workers.append({
                "id": mid,
                "dni": ov["dni"],
                "nombre": ov["nombre"],
                "responsable_rrhh": "ALEJANDRO COSCOLIN PEREGRIN",
                "responsable_corto": "Alejandro Coscolin",
                "gestor_id": "00062620",
                "gestor_proyecto_principal_id": "00062620",
                "gestor_proyecto_principal_nombre": "ALEJANDRO COSCOLIN PEREGRIN",
                "cliente_principal": ov["servicio"],
                "tipo_servicio": ov["sector"],
                "empresa_badge": "🏢 SIFU",
                "sociedad": "SIFU, S.L.",
            })

    # =========================================================================
    # INCORPORAR LA PLANTILLA Y PROYECTOS DE GIRONA (1701) DE ALEJANDRO COSCOLIN
    # =========================================================================
    unificada_path = os.path.join(BASE_DIR, "cartera_alejandro_coscolin_unificada.json")
    if os.path.exists(unificada_path):
        try:
            with open(unificada_path, "r", encoding="utf-8") as f_u:
                u_data = json.load(f_u)
            gir_trabs = u_data.get("trabajadores_girona") or []
            
            # Mapas existentes
            trab_map_by_id = {str(w.get("id", "")).zfill(8): w for w in hc_workers if w.get("id")}
            proys_list = hc_data.get("proyectos") or []
            proys_by_id = {p.get("id"): p for p in proys_list if p.get("id")}
            servs_list = [
                s for s in (hc_data.get("servicios_operativos") or [])
                if not es_baja_empresa(s.get("dni"), s.get("titular"))[0]
            ]
            servs_pids = {s.get("proyecto") for s in servs_list if s.get("proyecto")}
            
            new_gir_proys = {}
            for gw in gir_trabs:
                gid = str(gw.get("id") or gw.get("id_empleado") or "").zfill(8)
                if not gid:
                    continue
                if es_baja_empresa(gw.get("dni"), gw.get("nombre"))[0]:
                    continue
                
                pid = gw.get("proyecto") or "GIRONA-GENERIC"
                srv_nom = gw.get("servicio") or "SERVICIO GIRONA"
                est_hoy = gw.get("estado_hoy") or "COMPLETO"
                is_baja = bool(gw.get("isBaja") or gw.get("isBajaIT"))
                is_vac = bool(gw.get("isVacaciones"))
                dias_fich = int(gw.get("dias_fichados") or 1)
                
                # Si el operario ya existía en hc_workers (ej. asignado a otro gestor por error), reasignar a Coscolin
                if gid in trab_map_by_id:
                    existing_w = trab_map_by_id[gid]
                    existing_w["gestor_id"] = "00062620"
                    existing_w["responsable_rrhh"] = "ALEJANDRO COSCOLIN PEREGRIN"
                    existing_w["responsable_corto"] = "Alejandro Coscolin"
                    existing_w["gestor_proyecto_principal_id"] = "00062620"
                    existing_w["gestor_proyecto_principal_nombre"] = "ALEJANDRO COSCOLIN PEREGRIN"
                    existing_w["nom_centro"] = "1701 - GIRONA"
                else:
                    new_w = {
                        "id": gid,
                        "nombre": gw.get("nombre"),
                        "dni": gw.get("dni") or "",
                        "telefono": gw.get("telefono") or "",
                        "email": gw.get("email") or "",
                        "centro": "S171",
                        "nom_centro": "1701 - GIRONA",
                        "gestor_id": "00062620",
                        "responsable_rrhh": "ALEJANDRO COSCOLIN PEREGRIN",
                        "responsable_corto": "Alejandro Coscolin",
                        "tipo_contrato": gw.get("tipo_contrato") or "Fijo",
                        "horas_semana": float(gw.get("horas_semana") or 37.5),
                        "inicio_contrato": gw.get("inicio_contrato") or "",
                        "fin_contrato": gw.get("fin_contrato") or "Indefinido",
                        "dias_fin_contrato": gw.get("dias_fin_contrato"),
                        "vac_totales": int(gw.get("vac_totales") or 25),
                        "vac_tomados": int(gw.get("vac_tomados") or 0),
                        "vac_restantes": int(gw.get("vac_restantes") or 25),
                        "estado_hoy": est_hoy,
                        "trabajando_hoy": bool(est_hoy in ("COMPLETO", "EN_CURSO", "TRABAJANDO")),
                        "en_baja": is_baja,
                        "de_vacaciones": is_vac,
                        "proyecto_hoy": pid,
                        "proyecto_principal": pid,
                        "proyecto_principal_nombre": srv_nom,
                        "cliente_principal": srv_nom,
                        "gestor_proyecto_principal_id": "00062620",
                        "gestor_proyecto_principal_nombre": "ALEJANDRO COSCOLIN PEREGRIN",
                        "horario_habitual": gw.get("horario_habitual") or gw.get("horario") or "Según cuadrante Girona",
                        "proyectos_mes": [{
                            "id": pid,
                            "denominacion": srv_nom,
                            "cliente": srv_nom,
                            "gestor_proyecto_id": "00062620",
                            "gestor_proyecto_nombre": "ALEJANDRO COSCOLIN PEREGRIN",
                            "dias_trabajados": dias_fich,
                            "dias_baja": 0,
                            "dias_total": dias_fich,
                            "horarios": [gw.get("horario") or "Según cuadrante Girona"],
                            "roles": ["Titular"],
                            "es_barcelona": False,
                            "es_girona": True,
                        }],
                        "ultima_imputacion": "2026-11-12",
                        "dias_sin_imputar": 0,
                        "tiene_imputacion_reciente": True,
                        "es_suplente": False,
                        "rol_operario": "TITULAR",
                        "empresa_grupo": "SIFU",
                        "empresa_badge": "🏢 SIFU",
                        "sociedad": gw.get("sociedad") or "SIFU, S.L.",
                    }
                    hc_workers.append(new_w)
                    trab_map_by_id[gid] = new_w

                # Proyecto
                if pid not in proys_by_id and pid not in new_gir_proys:
                    new_gir_proys[pid] = {
                        "id": pid,
                        "denominacion": srv_nom,
                        "cliente": srv_nom,
                        "sector": gw.get("sector") or "Servicios",
                        "categoria": "SERVICIOS GIRONA",
                        "division": "1701 - GIRONA",
                        "poblacion": "Girona",
                        "direccion": srv_nom,
                        "gestor_id": "00062620",
                        "gestor_nombre": "ALEJANDRO COSCOLIN PEREGRIN",
                        "gestor_corto": "Alejandro Coscolin",
                        "estado_actividad": "ACTIVO",
                        "horas_contratadas": 0,
                        "plantilla": [],
                    }
                target_p = proys_by_id.get(pid) or new_gir_proys.get(pid)
                if target_p and "plantilla" in target_p:
                    target_p["plantilla"].append({
                        "id": gid,
                        "nombre": gw.get("nombre"),
                        "dias_trabajados_mes": dias_fich,
                        "en_baja_hoy": is_baja,
                    })

                # Servicio operativo
                if pid not in servs_pids:
                    servs_pids.add(pid)
                    servs_list.append({
                        "id": f"gir_srv_{pid}",
                        "originalIndex": len(servs_list) + 1,
                        "proyecto": pid,
                        "cliente": srv_nom,
                        "nombreServicio": srv_nom,
                        "direccion": f"{srv_nom} (Girona)",
                        "poblacion": "Girona",
                        "categoria": "SERVICIOS GIRONA",
                        "sector": gw.get("sector") or "Servicios",
                        "horario": gw.get("horario") or "Según cuadrante Girona",
                        "titular": gw.get("nombre"),
                        "idEmpleado": gid,
                        "dni": gw.get("dni") or "",
                        "telefono": gw.get("telefono") or "",
                        "suplente": "",
                        "telefonoSuplente": "",
                        "estado": "BAJA SIN SUPLENTE" if is_baja else "ACTIVO (EN VIGOR)",
                        "estadoBadge": "danger" if is_baja else "ok",
                        "esUrgente": is_baja,
                        "sociedad": gw.get("sociedad") or "SIFU, S.L.",
                        "empresa_grupo": "SIFU",
                        "empresa_badge": "🏢 SIFU",
                        "gestor_id": "00062620",
                        "gestor": "ALEJANDRO COSCOLIN PEREGRIN",
                        "gestorCorto": "Alejandro Coscolin",
                        "gestor_empleado_id": "00062620",
                        "gestor_empleado_nombre": "ALEJANDRO COSCOLIN PEREGRIN",
                        "gestor_proyecto_id": "00062620",
                        "gestor_proyecto_nombre": "ALEJANDRO COSCOLIN PEREGRIN",
                        "es_cruce_gestor": False,
                        "tipo_relacion": "DIRECTO",
                        "tieneImputacionReciente": True,
                        "estadoActividadProyecto": "ACTIVO",
                        "ultimaImputacion": "2026-11-12",
                        "diasSinImputar": 0,
                        "horasContratadasProyecto": 0,
                        "diasTrabajadosMes": dias_fich,
                        "tipoContrato": gw.get("tipo_contrato") or "Fijo",
                        "finContrato": gw.get("fin_contrato") or "Indefinido",
                        "diasRestantesContrato": gw.get("dias_fin_contrato"),
                        "finContratoUrgente": False,
                        "diasVacacionesRestantes": str(gw.get("vac_restantes") or 25),
                        "vacTomados": int(gw.get("vac_tomados") or 0),
                        "vacTotales": int(gw.get("vac_totales") or 25),
                        "vacaciones": f"{gw.get('vac_restantes') or 25} días disponibles",
                    })

            for p_obj in new_gir_proys.values():
                proys_list.append(p_obj)

            hc_data["proyectos"] = proys_list
            hc_data["servicios_operativos"] = servs_list
        except Exception as e_gir:
            logger.warning(f"[BCN_RULES] Error enriqueciendo con Girona: {e_gir}")

    # Recomputar contador si viene el resumen de gestores
    if isinstance(hc_data.get("gestores"), list):
        counts = {}
        counts_bcn = {}
        counts_gir = {}
        for hw in hc_workers:
            gid = str(hw.get("gestor_id") or "").zfill(8)
            counts[gid] = counts.get(gid, 0) + 1
            cen = str(hw.get("nom_centro") or hw.get("centro") or "").upper()
            if "GIRONA" in cen or "1701" in cen or "S171" in cen:
                counts_gir[gid] = counts_gir.get(gid, 0) + 1
            else:
                counts_bcn[gid] = counts_bcn.get(gid, 0) + 1
        for g in hc_data["gestores"]:
            gid = str(g.get("id") or "").zfill(8)
            if gid in counts:
                g["total_trabajadores"] = counts[gid]
                if "kpis" in g and isinstance(g["kpis"], dict):
                    g["kpis"]["trabajadores"] = counts[gid]
                    g["kpis"]["trabajadores_barcelona"] = counts_bcn.get(gid, 0)
                    g["kpis"]["trabajadores_girona"] = counts_gir.get(gid, 0)
                    # Recontar servicios activos del gestor
                    s_count = sum(1 for s in servs_list if str(s.get("gestor_id") or "").zfill(8) == gid)
                    g["kpis"]["servicios_operativos_activos"] = s_count

    hc_data["trabajadores"] = hc_workers
    hc_data["total_trabajadores"] = len(hc_workers)
    return hc_data
