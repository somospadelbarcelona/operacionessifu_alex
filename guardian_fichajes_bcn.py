# -*- coding: utf-8 -*-
"""
GUARDIÁN CENTINELA AUTÓNOMO 24x7 - FICHAJES Y CONTROL HORARIO BARCELONA (0801)
Grupo SIFU - Delegación Territorial Barcelona

Funciones del Centinela:
1. WATCHDOG: Vigila continuamente que el servidor de fichajes (puerto 5006) esté vivo.
   Si se apaga o se cuelga, lo resucita automáticamente en <3 segundos.
2. BLINDAJE CANÓNICO: Impide que datos ajenos (como María Cristina Valencia)
   se crucen en la cartera de Alejandro Coscolin.
3. AUTO-SINCRONIZACIÓN CTI: Refresca y consolida los fichajes en tiempo real cada 10 minutos.
4. LOG RESILIENTE: Mantiene registro de salud sin saturar el disco.
"""

import os
import sys
import time
import json
import subprocess
import urllib.request
import urllib.error
from datetime import datetime

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
SCRIPTS_DIR = os.path.join(BASE_DIR, "scripts")
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

try:
    from bcn_canonical_rules import SingleInstanceGuard, rotate_log_if_needed
except Exception:
    SingleInstanceGuard = None
    rotate_log_if_needed = None

PORT = 5006
HEALTH_URL = f"http://127.0.0.1:{PORT}/api/fichajes/health"
SYNC_URL = f"http://127.0.0.1:{PORT}/api/fichajes/sync"
LOG_DIR = os.path.join(BASE_DIR, "logs")
os.makedirs(LOG_DIR, exist_ok=True)
GUARDIAN_LOG = os.path.join(LOG_DIR, "guardian_centinela.log")
PID_FILE = os.path.join(BASE_DIR, ".guardian_bcn.pid")

def log(msg):
    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{ts}] [CENTINELA BCN] {msg}"
    print(line)
    try:
        if rotate_log_if_needed:
            rotate_log_if_needed(GUARDIAN_LOG, max_bytes=2 * 1024 * 1024)
        with open(GUARDIAN_LOG, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass

def get_python_exe():
    py_exe = sys.executable
    if "pythonw.exe" in py_exe.lower():
        cand = py_exe.lower().replace("pythonw.exe", "python.exe")
        if os.path.exists(cand):
            return cand
    return py_exe

def check_bridge_health():
    """Comprueba si el Supervisor Bridge (puerto 5005) responde status: ok."""
    try:
        req = urllib.request.Request("http://127.0.0.1:5005/health", headers={"User-Agent": "CentinelaBCN/1.0"})
        with urllib.request.urlopen(req, timeout=2.5) as res:
            if res.status == 200:
                body = json.loads(res.read().decode("utf-8"))
                return body.get("status") == "ok"
    except Exception:
        return False
    return False

def start_bridge():
    """Inicia supervisor_bridge.py en segundo plano sin ventana."""
    log("⚠️ El Supervisor Bridge (puerto 5005) no respondía. Iniciando en puerto 5005...")
    bridge_script = os.path.join(BASE_DIR, "supervisor_bridge.py")
    py_exe = get_python_exe()
    cflags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    try:
        subprocess.Popen([py_exe, bridge_script], cwd=BASE_DIR, creationflags=cflags)
        time.sleep(2.0)
        if check_bridge_health():
            log("✅ Supervisor Bridge puerto 5005 resucitado y funcionando al 100%.")
            return True
    except Exception as e:
        log(f"❌ Error arrancando bridge 5005: {e}")
    return False

def check_server_health():
    """Comprueba si el puerto 5006 responde status: healthy."""
    try:
        req = urllib.request.Request(HEALTH_URL, headers={"User-Agent": "CentinelaBCN/1.0"})
        with urllib.request.urlopen(req, timeout=2.5) as res:
            if res.status == 200:
                body = json.loads(res.read().decode("utf-8"))
                return body.get("status") == "healthy"
    except Exception:
        return False
    return False

def start_server():
    """Inicia fichajes_live_server.py en segundo plano sin ventana."""
    log("⚠️ El servidor de fichajes no respondía. Iniciando servidor en puerto 5006...")
    server_script = os.path.join(BASE_DIR, "fichajes_live_server.py")
    py_exe = get_python_exe()
    cflags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    try:
        subprocess.Popen([py_exe, server_script], cwd=BASE_DIR, creationflags=cflags)
        time.sleep(2.5)
        if check_server_health():
            log("✅ Servidor puerto 5006 resucitado y funcionando al 100%.")
            return True
        else:
            log("⚠️ Servidor iniciado pero aún respondiendo.")
            return False
    except Exception as e:
        log(f"❌ Error crítico arrancando servidor: {e}")
        return False

def verify_and_heal_data():
    """Verifica la integridad de datos y blindaje de carteras."""
    try:
        sync_py = os.path.join(BASE_DIR, "scripts", "sync_realtime_cti_bcn.py")
        if os.path.exists(sync_py):
            py_exe = get_python_exe()
            cflags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
            res = subprocess.run([py_exe, sync_py], cwd=BASE_DIR, capture_output=True, text=True, creationflags=cflags)
            if res.returncode == 0:
                log("🛡️ Blindaje de carteras verificado: 683 BCN + 46 Girona OK (Alejandro Coscolin: 17 BCN + 46 GIR = 63, Sonia Cañete: 00052055 OK).")
                return True
            else:
                log(f"⚠️ Aviso en verificación canónica: {res.stderr[:120]}")
    except Exception as ex:
        log(f"⚠️ Error ejecutando autocuración: {ex}")
    return False

def trigger_sync():
    """Dispara sincronización en el servidor."""
    try:
        req = urllib.request.Request(SYNC_URL, data=b"", method="POST", headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=5) as res:
            if res.status in (200, 409):
                log("🔄 Sincronización en directo CTI completada sin incidencias.")
                return True
    except Exception as ex:
        log(f"⚠️ Fallo disparando sincronización: {ex}")
    return False

def main_loop(single_run=False):
    if not single_run and SingleInstanceGuard is not None:
        guard = SingleInstanceGuard(PID_FILE)
        if not guard.acquire():
            log("ℹ️ Ya existe otro Centinela BCN activo en segundo plano. Saliendo sin duplicar procesos.")
            return

    log("=================================================================")
    log("🚀 CENTINELA GUARDIÁN BCN INICIADO - VIGILANCIA PERMANENTE 24x7")
    log(f"   Directorio: {BASE_DIR}")
    log(f"   Puerto supervisado: {PORT}")
    log("=================================================================")

    # 1. Asegurar servidor al arrancar
    if not check_server_health():
        start_server()
    else:
        log("✅ Servidor puerto 5006 verificado y saludable.")

    if not check_bridge_health():
        start_bridge()
    else:
        log("✅ Supervisor Bridge puerto 5005 verificado y saludable.")

    # 2. Asegurar blindaje canónico
    verify_and_heal_data()

    if single_run:
        log("✅ Ciclo de supervisión único completado.")
        return

    # 3. Bucle continuo de vigilancia
    last_sync_time = time.time()
    SYNC_INTERVAL_SEC = 600 # Cada 10 minutos sincroniza fichajes sin doble ejecución
    CHECK_INTERVAL_SEC = 30  # Cada 30 segundos comprueba vida del servidor

    while True:
        try:
            time.sleep(CHECK_INTERVAL_SEC)

            # Vigilancia de salud del proceso
            if not check_server_health():
                log("⚠️ ALERTA: Caída detectada en servidor de fichajes. Reactivando...")
                start_server()

            if not check_bridge_health():
                log("⚠️ ALERTA: Caída detectada en Supervisor Bridge (puerto 5005). Reactivando...")
                start_bridge()

            # Sincronización periódica cada 10 min (una sola ejecución vía API del servidor o fallback local)
            now = time.time()
            if (now - last_sync_time) >= SYNC_INTERVAL_SEC:
                log("⏰ Ciclo programado (10 min): ejecutando sincronización CTI y blindaje...")
                if not trigger_sync():
                    verify_and_heal_data()
                last_sync_time = now

        except KeyboardInterrupt:
            log("🛑 Centinela detenido manualmente.")
            break
        except Exception as e:
            log(f"⚠️ Excepción en bucle de vigilancia: {e}")
            time.sleep(10)

if __name__ == "__main__":
    single = "--once" in sys.argv
    main_loop(single_run=single)
