# -*- coding: utf-8 -*-
"""
Vigilante TURBO (< 2 segundos) Excel (OneDrive/SharePoint) -> Supabase Cloud + SQLite.
Lee directamente los últimos registros del XML de DESCUBIERTOS-LIMPIEZA.xlsx con zipfile
(0.3s en vez de 105s con openpyxl) y sube al instante cualquier cambio a Supabase.
"""

import json
import os
import re
import sqlite3
import sys
import time
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime, timedelta

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

from brigadas_db import DEFAULT_EXCEL_PATH, compute_hours, infer_zona_operativa, init_brigadas_db, norm_name, now_iso

DB_PATH = os.path.join(BASE_DIR, "sifu_enterprise.db")
CONFIG_JS = os.path.join(BASE_DIR, "brigadas_cloud_config.js")
LOG_PATH = os.path.join(BASE_DIR, "logs", "brigadas_cloud_sync.log")

EXCEL_EPOCH = datetime(1899, 12, 30)
ROW_NUM_RE = re.compile(rb'<row\s+[^>]*r="(\d+)"')
CELL_RE = re.compile(rb'<c\s+r="([A-Z]+)\d+"([^>]*?)(?:/>|>(.*?)</c>)', re.DOTALL)
VAL_RE = re.compile(rb'<v>([^<]*)</v>')
IS_T_RE = re.compile(rb'<t[^>]*>([^<]*)</t>')


def log_msg(msg: str):
    line = f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] {msg}"
    try:
        os.makedirs(os.path.dirname(LOG_PATH), exist_ok=True)
        with open(LOG_PATH, "a", encoding="utf-8") as lf:
            lf.write(line + "\n")
    except Exception:
        pass
    try:
        if sys.stdout:
            print(line, flush=True)
    except Exception:
        pass


def load_supabase_config():
    url = os.environ.get("SUPABASE_URL", "").strip()
    key = os.environ.get("SUPABASE_ANON_KEY", "").strip()
    if (not url or not key) and os.path.exists(CONFIG_JS):
        txt = open(CONFIG_JS, "r", encoding="utf-8").read()
        m1 = re.search(r"SUPABASE_URL\s*:\s*['\"]([^'\"]+)['\"]", txt)
        m2 = re.search(r"SUPABASE_ANON_KEY\s*:\s*['\"]([^'\"]+)['\"]", txt)
        if m1 and not url:
            url = m1.group(1).strip()
        if m2 and not key:
            key = m2.group(1).strip()
    return url.rstrip("/"), key


def supa_req(url, key, table, method="GET", data=None, query="", prefer=""):
    full = f"{url}/rest/v1/{table}{('?' + query) if query else ''}"
    headers = {
        "apikey": key,
        "Content-Type": "application/json",
    }
    if key.startswith("eyJ"):
        headers["Authorization"] = f"Bearer {key}"
    if prefer:
        headers["Prefer"] = prefer
    body = json.dumps(data, ensure_ascii=False).encode("utf-8") if data is not None else None
    req = urllib.request.Request(full, data=body, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw else []


def _excel_serial_to_date(val_str: str, default_year: int | None = None) -> str:
    s = (val_str or "").strip()
    if not s:
        return ""
    try:
        num = float(s)
        if 40000 <= num <= 60000:
            return (EXCEL_EPOCH + timedelta(days=int(num))).strftime("%Y-%m-%d")
    except Exception:
        pass
    s2 = s.split(" ")[0].replace("/", "-")
    for fmt in ("%Y-%m-%d", "%d-%m-%Y", "%d-%m-%y"):
        try:
            dt = datetime.strptime(s2, fmt)
            if dt.year < 2000:
                dt = dt.replace(year=dt.year + 2000)
            return dt.strftime("%Y-%m-%d")
        except Exception:
            continue
    # Formato DD-MM o DD/MM sin año (ej. "30/11", "21/12")
    m_dm = re.match(r"^(\d{1,2})-(\d{1,2})$", s2)
    if m_dm:
        day, mon = int(m_dm.group(1)), int(m_dm.group(2))
        yr = default_year or datetime.now().year
        try:
            return datetime(yr, mon, day).strftime("%Y-%m-%d")
        except Exception:
            pass
    return ""


def _excel_serial_to_hhmm(val_str: str) -> str:
    s = (val_str or "").strip()
    if not s:
        return ""
    if ":" in s:
        m = re.search(r"(\d{1,2}):(\d{2})", s)
        if m:
            return f"{int(m.group(1)):02d}:{int(m.group(2)):02d}"
    try:
        f = float(s)
        if 0 <= f < 1.5:
            total_min = int(round((f % 1.0) * 24 * 60))
            return f"{(total_min // 60) % 24:02d}:{total_min % 60:02d}"
    except Exception:
        pass
    return ""


def _xml_unescape(b: bytes) -> str:
    s = b.decode("utf-8", errors="replace")
    return s.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", '"').replace("&apos;", "'").strip()


def _parse_row_cells(row_head: bytes, ss: list, wanted_cols: set | None = None) -> dict:
    """Extrae {col_letter: value} manejando correctamente celdas autocerradas <c .../>."""
    cells = {}
    for cm in CELL_RE.finditer(row_head):
        col = cm.group(1)
        if wanted_cols is not None and col not in wanted_cols:
            continue
        inner = cm.group(3)
        if inner is None:
            continue  # Celda vacía autocerrada (<c r="H123" s="743"/>)
        attrs = cm.group(2)
        if b't="s"' in attrs:
            vm = VAL_RE.search(inner)
            if vm:
                si_idx = int(vm.group(1))
                cells[col.decode()] = ss[si_idx].strip() if 0 <= si_idx < len(ss) else ""
        elif b't="inlineStr"' in attrs:
            cells[col.decode()] = "".join(_xml_unescape(m.group(1)) for m in IS_T_RE.finditer(inner))
        else:
            vm = VAL_RE.search(inner)
            if vm:
                cells[col.decode()] = _xml_unescape(vm.group(1))
    return cells


def _detect_col_map(raw_xml: bytes, ss: list) -> dict:
    """Detecta las letras de columna desde la fila 1 del Excel (soporta inserción de columna CAE u otras)."""
    col_map = {
        "fecha": "A",
        "estado": "F",
        "cliente": "G",
        "trab": "H",
        "h_ini": "J",
        "h_fin": "K",
        "horas": "L",
        "obs": "M",
    }
    m = re.search(rb'<row\s+[^>]*r="1"[^>]*>(.*?)</row>', raw_xml[:30000], re.DOTALL)
    if not m:
        return col_map
    headers = _parse_row_cells(m.group(1)[:8000], ss)
    found = {}
    for col, raw_h in headers.items():
        h = norm_name(raw_h)
        if not h:
            continue
        if h == "FECHA":
            found["fecha"] = col
        elif h == "ESTADO":
            found["estado"] = col
        elif h == "CLIENTE":
            found["cliente"] = col
        elif "TRABAJADOR" in h:
            found["trab"] = col
        elif h in ("H INI", "H. INI", "HORA INI", "HORA INICIO"):
            found["h_ini"] = col
        elif h in ("H FIN", "H. FIN", "HORA FIN"):
            found["h_fin"] = col
        elif h in ("H", "HORAS"):
            found["horas"] = col
        elif "OBSERV" in h or h == "OBS":
            found["obs"] = col
    col_map.update(found)
    return col_map


def fast_sync_excel_tail(excel_path: str, url: str, key: str, tail_bytes: int = 1_500_000) -> int:
    """Lee en < 1.5s las últimas filas de DESCUBIERTOS LIMPIEZA (sin backtracking) y sube a Supabase + SQLite."""
    t0 = time.time()
    with zipfile.ZipFile(excel_path, "r") as z:
        ss = []
        if "xl/sharedStrings.xml" in z.namelist():
            root_ss = ET.fromstring(z.read("xl/sharedStrings.xml"))
            ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
            for si in root_ss.findall(f"{ns}si"):
                ss.append("".join(t.text or "" for t in si.iter(f"{ns}t")))
        raw_xml = z.read("xl/worksheets/sheet1.xml")

    col_map = _detect_col_map(raw_xml, ss)
    wanted_cols = {c.encode() for c in col_map.values()}

    chunk = raw_xml[-tail_bytes:] if (tail_bytes > 0 and len(raw_xml) > tail_bytes) else raw_xml
    first_row = chunk.find(b"<row ")
    if first_row > 0:
        chunk = chunk[first_row:]

    ts = now_iso()
    payload = []
    min_row_idx = None
    valid_codes = set()

    for row_part in chunk.split(b"</row>"):
        # Saltar filas vacías autocerradas (<row r="..." .../>) que precedan a la fila real
        last_row_pos = row_part.rfind(b"<row ")
        if last_row_pos >= 0:
            row_part = row_part[last_row_pos:]
        rm = ROW_NUM_RE.search(row_part)
        if not rm:
            continue
        idx = int(rm.group(1))
        if idx < 2:
            continue
        if min_row_idx is None or idx < min_row_idx:
            min_row_idx = idx
        # Solo miramos los primeros 6000 bytes de la fila (columnas A..P están al inicio; evita 16.000 columnas vacías!)
        head = row_part[:6000]
        cells = _parse_row_cells(head, ss, wanted_cols)

        fecha = _excel_serial_to_date(cells.get(col_map["fecha"], ""))
        cliente = cells.get(col_map["cliente"], "").strip()
        raw_est = cells.get(col_map["estado"], "").strip()
        trab = cells.get(col_map["trab"], "").strip()
        if not fecha or not cliente:
            continue

        h_ini = _excel_serial_to_hhmm(cells.get(col_map["h_ini"], ""))
        h_fin = _excel_serial_to_hhmm(cells.get(col_map["h_fin"], ""))
        raw_h_str = cells.get(col_map["horas"], "")
        try:
            horas = round(float(raw_h_str), 2) if raw_h_str else compute_hours(h_ini, h_fin)
        except Exception:
            horas = compute_hours(h_ini, h_fin)
        if horas <= 0 and h_ini and h_fin:
            horas = compute_hours(h_ini, h_fin)

        obs = cells.get(col_map["obs"], "").strip()
        est_norm = norm_name(raw_est)
        trab_norm = norm_name(trab)
        if "CUBIERTO" in est_norm:
            estado = "CUBIERTO"
        elif "CANCEL" in est_norm:
            estado = "CANCELADO"
        elif trab and trab_norm != "DESCUBIERTO":
            estado = "ASIGNADO" if "PARA EL" in trab_norm else "CUBIERTO"
        else:
            estado = "PENDIENTE"

        code = f"EXCEL-R{idx:06d}"
        valid_codes.add(code)
        payload.append(
            {
                "code": code,
                "import_hash": f"EXCEL_ROW_{idx}",
                "fecha": fecha,
                "cliente": cliente,
                "centro": "",
                "zona_operativa": infer_zona_operativa(cliente),
                "motivo": "OTRO",
                "hora_inicio": h_ini,
                "hora_fin": h_fin,
                "horas": horas,
                "prioridad": "ALTA" if estado == "PENDIENTE" else "MEDIA",
                "estado": estado,
                "trabajador_texto": trab.upper() if trab else "",
                "assigned_worker_name": trab.upper() if (trab and trab_norm != "DESCUBIERTO") else "",
                "observaciones": obs,
                "updated_by_name": "Sync Excel Turbo",
            }
        )

    # Subir en bloques de 100 a Supabase Cloud
    for i in range(0, len(payload), 100):
        supa_req(
            url, key, "brigada_uncovered", "POST", payload[i : i + 100],
            query="on_conflict=code",
            prefer="resolution=merge-duplicates",
        )

    # Purgar filas fantasma en Supabase (filas EXCEL-R* >= min_row_idx borradas/vaciadas en Excel)
    purged_supa = 0
    min_code = f"EXCEL-R{min_row_idx:06d}" if min_row_idx is not None else None
    if min_code and url and key:
        try:
            existing_supa = supa_req(
                url, key, "brigada_uncovered", "GET",
                query=f"code=gte.{min_code}&code=like.EXCEL-R*&select=code&limit=5000",
            )
            stale_codes = [r["code"] for r in existing_supa if r.get("code") and r["code"] not in valid_codes]
            for i in range(0, len(stale_codes), 50):
                batch_in = ",".join(stale_codes[i : i + 50])
                supa_req(url, key, "brigada_uncovered", "DELETE", query=f"code=in.({batch_in})")
            purged_supa = len(stale_codes)
        except Exception as pe:
            log_msg(f"Aviso purga Supabase: {pe}")

    # Actualizar también SQLite local rápido y purgar filas fantasma locales
    purged_sql = 0
    try:
        conn = sqlite3.connect(DB_PATH, timeout=15)
        init_brigadas_db(conn)
        for u in payload:
            conn.execute(
                """
                INSERT INTO brigada_uncovered
                (code, import_hash, fecha, cliente, zona_operativa, motivo, hora_inicio, hora_fin,
                 horas, prioridad, estado, trabajador_texto, observaciones,
                 created_by_name, created_at, updated_by_name, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Importación Excel', ?, 'Sync Excel Turbo', ?)
                ON CONFLICT(code) DO UPDATE SET
                    fecha=excluded.fecha,
                    cliente=excluded.cliente,
                    hora_inicio=excluded.hora_inicio,
                    hora_fin=excluded.hora_fin,
                    horas=excluded.horas,
                    estado=excluded.estado,
                    trabajador_texto=excluded.trabajador_texto,
                    observaciones=excluded.observaciones,
                    updated_by_name='Sync Excel Turbo',
                    updated_at=excluded.updated_at
                """,
                (
                    u["code"], u["import_hash"], u["fecha"], u["cliente"], u["zona_operativa"],
                    u["motivo"], u["hora_inicio"], u["hora_fin"], u["horas"], u["prioridad"],
                    u["estado"], u["trabajador_texto"], u["observaciones"], ts, ts,
                ),
            )
        if min_code:
            sql_existing = [
                r[0]
                for r in conn.execute(
                    "SELECT code FROM brigada_uncovered WHERE code LIKE 'EXCEL-R%' AND code >= ?",
                    (min_code,),
                ).fetchall()
            ]
            stale_sql = [c for c in sql_existing if c not in valid_codes]
            for c in stale_sql:
                conn.execute("DELETE FROM brigada_uncovered WHERE code = ?", (c,))
            purged_sql = len(stale_sql)
        conn.commit()
        conn.close()
    except Exception as se:
        log_msg(f"Aviso SQLite local: {se}")

    # Regenerar snapshot brigadas_bcn_data.js para que el fallback local/offline esté siempre al día
    try:
        from scripts.export_brigadas_js import export_js
        export_js()
    except Exception as ee:
        log_msg(f"Aviso export_js: {ee}")

    elapsed = round(time.time() - t0, 2)
    vac_n = 0
    try:
        vac_n = fast_sync_vacations(excel_path, url, key)
    except Exception as ve:
        log_msg(f"Aviso sync vacaciones: {ve}")
    purge_info = f" | purgadas {purged_supa} nube / {purged_sql} SQLite" if (purged_supa or purged_sql) else ""
    log_msg(f"TURBO SYNC OK en {elapsed}s -> {len(payload)} filas recientes + {vac_n} vacaciones actualizadas en Supabase + SQLite{purge_info}.")
    return len(payload)


def _find_sheet_xml_path(z: zipfile.ZipFile, keyword: str) -> str:
    """Devuelve la ruta interna (ej. xl/worksheets/sheet3.xml) de la pestaña cuyo nombre contiene keyword."""
    ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    rel_ns = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
    wb_root = ET.fromstring(z.read("xl/workbook.xml"))
    target_rid = None
    for s in wb_root.findall(f".//{ns}sheet"):
        if keyword.upper() in (s.attrib.get("name") or "").upper():
            target_rid = s.attrib.get(f"{rel_ns}id")
            break
    if not target_rid:
        return ""
    rels_root = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
    for rel in rels_root:
        if rel.attrib.get("Id") == target_rid:
            tgt = rel.attrib.get("Target", "").lstrip("/")
            return tgt if tgt.startswith("xl/") else f"xl/{tgt}"
    return ""


def _match_worker_row(raw_name: str, workers_rows: list):
    """Empareja nombre del Excel de vacaciones con brigada_workers (soporta ROBER FEIJO, MARIA LEZCANO, CARLOS MEDRANO...)."""
    n = norm_name(raw_name)
    if not n:
        return None
    for w in workers_rows:
        wn = w["nombre_normalizado"]
        if wn == n or (len(n) >= 5 and (wn.startswith(n) or n.startswith(wn))):
            return w
    toks = [t for t in n.split() if len(t) >= 3]
    if len(toks) >= 2:
        p0 = toks[0][:5]
        for w in workers_rows:
            wt = [t for t in w["nombre_normalizado"].split() if len(t) >= 3]
            if len(wt) >= 2 and (wt[0].startswith(p0) or toks[0].startswith(wt[0][:5])):
                if any(a[:5] == b[:5] for a in toks[1:] for b in wt[1:]):
                    return w
    return None


def fast_sync_vacations(excel_path: str, url: str, key: str) -> int:
    """Sincroniza en vivo la pestaña VACACIONES BRIGADA - EMERGENCIA -> SQLite + Supabase + brigadas_bcn_data.js."""
    with zipfile.ZipFile(excel_path, "r") as z:
        vac_xml_path = _find_sheet_xml_path(z, "VACACIONES")
        if not vac_xml_path or vac_xml_path not in z.namelist():
            return 0
        ss = []
        if "xl/sharedStrings.xml" in z.namelist():
            root_ss = ET.fromstring(z.read("xl/sharedStrings.xml"))
            ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
            for si in root_ss.findall(f"{ns}si"):
                ss.append("".join(t.text or "" for t in si.iter(f"{ns}t")))
        vac_raw = z.read(vac_xml_path)

    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    init_brigadas_db(conn)
    workers_rows = [dict(r) for r in conn.execute("SELECT id, nombre, nombre_normalizado, categoria, estado FROM brigada_workers").fetchall()]
    # Priorizar trabajadores activos al emparejar
    workers_rows.sort(key=lambda x: (0 if x.get("estado") == "ACTIVO" else 1, x["id"]))

    ts = now_iso()
    parsed = []
    for row_part in vac_raw.split(b"</row>"):
        lp = row_part.rfind(b"<row ")
        if lp >= 0:
            row_part = row_part[lp:]
        rm = ROW_NUM_RE.search(row_part)
        if not rm:
            continue
        idx = int(rm.group(1))
        if idx < 2:
            continue
        cells = _parse_row_cells(row_part[:4000], ss)
        trab = cells.get("A", "").strip()
        if not trab:
            continue
        mes_raw = cells.get("E", "").strip()
        extra_note = cells.get("F", "").strip()
        # Inferir año por defecto si MES indica un año explícito (ej. "VAC 2027")
        m_yr = re.search(r"(202\d)", mes_raw)
        cur_year = datetime.now().year
        def_year = int(m_yr.group(1)) if m_yr else cur_year
        f1 = _excel_serial_to_date(cells.get("B", ""), default_year=def_year)
        f2 = _excel_serial_to_date(cells.get("C", ""), default_year=def_year)
        if not f1:
            continue
        if not f2:
            f2 = f1
        if f2 < f1:
            f1, f2 = f2, f1

        # Corrección inteligente de año en Excel: muchas filas de la pestaña VACACIONES
        # fueron introducidas sin cambiar el año (quedaron en 2025) aunque pertenecen a la
        # campaña actual (DICIEMBRE / NOVIEMBRE / ENERO 2027). Si el año es anterior al actual
        # y la columna MES no especifica explícitamente ese año pasado, se proyecta +1 año.
        y1 = int(f1[:4])
        if y1 < cur_year and str(y1) not in mes_raw:
            shift = cur_year - y1
            try:
                f1 = f"{int(f1[:4]) + shift:04d}{f1[4:]}"
                f2 = f"{int(f2[:4]) + shift:04d}{f2[4:]}"
            except Exception:
                pass

        est_raw = norm_name(cells.get("D", ""))
        if "APROB" in est_raw or not est_raw:
            estado = "APROBADA"
        elif est_raw == "NO" or "DENEG" in est_raw:
            estado = "DENEGADA"
        else:
            estado = "SOLICITADA"

        w_match = _match_worker_row(trab, workers_rows)
        if not w_match:
            continue
        obs = " · ".join(x for x in (f"Mes ref: {mes_raw}" if mes_raw else "", extra_note) if x)
        ihash = f"EXCEL_VAC_R{idx}_{w_match['id']}_{f1}_{f2}"
        parsed.append({
            "import_hash": ihash,
            "worker_id": w_match["id"],
            "worker_name": w_match["nombre"],
            "worker_categoria": w_match.get("categoria") or "BRIGADA",
            "tipo": "VACACIONES",
            "fecha_inicio": f1,
            "fecha_fin": f2,
            "estado": estado,
            "observaciones": obs,
        })

    # Comparar firma actual en SQLite para regenerar JS solo si hubo cambios
    prev_sig = [
        (r["worker_id"], r["fecha_inicio"], r["fecha_fin"], r["estado"])
        for r in conn.execute("SELECT worker_id, fecha_inicio, fecha_fin, estado FROM brigada_absences WHERE created_by_name = 'Importación Excel' ORDER BY worker_id, fecha_inicio").fetchall()
    ]
    new_sig = sorted((p["worker_id"], p["fecha_inicio"], p["fecha_fin"], p["estado"]) for p in parsed)

    conn.execute("DELETE FROM brigada_absences WHERE created_by_name = 'Importación Excel'")
    for p in parsed:
        conn.execute(
            """
            INSERT OR IGNORE INTO brigada_absences
            (import_hash, worker_id, tipo, fecha_inicio, fecha_fin, estado, observaciones, created_by_name, created_at)
            VALUES (?, ?, 'VACACIONES', ?, ?, ?, ?, 'Importación Excel', ?)
            """,
            (p["import_hash"], p["worker_id"], p["fecha_inicio"], p["fecha_fin"], p["estado"], p["observaciones"], ts),
        )
    conn.commit()
    conn.close()

    # Sincronizar con Supabase brigada_absences
    if url and key and parsed:
        try:
            # Limpiar anteriores importadas por Excel y subir las vigentes
            supa_req(url, key, "brigada_absences", "DELETE", query="tipo=eq.VACACIONES")
            supa_payload = [
                {
                    "worker_name": p["worker_name"],
                    "worker_categoria": p["worker_categoria"],
                    "tipo": "VACACIONES",
                    "fecha_inicio": p["fecha_inicio"],
                    "fecha_fin": p["fecha_fin"],
                    "estado": p["estado"],
                    "observaciones": p["observaciones"],
                }
                for p in parsed
            ]
            supa_req(url, key, "brigada_absences", "POST", supa_payload)
        except Exception as se:
            log_msg(f"Aviso Supabase brigada_absences: {se}")

    # Si cambiaron las vacaciones, regenerar brigadas_bcn_data.js automáticamente
    if prev_sig != new_sig:
        try:
            from scripts.export_brigadas_js import export_js
            export_js()
            log_msg(f"VACACIONES ACTUALIZADAS ({len(parsed)} registros) -> brigadas_bcn_data.js regenerado.")
        except Exception as ee:
            log_msg(f"Aviso export_js tras vacaciones: {ee}")

    return len(parsed)


def push_sqlite_to_supabase(url, key, limit_uncovered=300):
    """Mantiene compatibilidad con sync_gerard_serra_ho.py (sube workers + últimas filas)."""
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    init_brigadas_db(conn)
    workers = [dict(r) for r in conn.execute("SELECT * FROM brigada_workers").fetchall()]
    w_payload = [
        {
            "nombre": w["nombre"],
            "nombre_normalizado": w["nombre_normalizado"],
            "telefono": w.get("telefono") or "",
            "categoria": w.get("categoria") or "BRIGADA",
            "es_brigada": int(w.get("es_brigada") or 0),
            "es_emergencias": int(w.get("es_emergencias") or 0),
            "es_jefe_brigada": int(w.get("es_jefe_brigada") or 0),
            "es_preparador": int(w.get("es_preparador") or 0),
            "vehiculo_empresa": int(w.get("vehiculo_empresa") or 0),
            "vehiculo_propio": int(w.get("vehiculo_propio") or 0),
            "tiene_moto": int(w.get("tiene_moto") or 0),
            "matricula": w.get("matricula") or "",
            "poblacion": w.get("poblacion") or "",
            "zona_operativa": w.get("zona_operativa") or "BCN_METRO",
            "max_horas_dia": float(w.get("max_horas_dia") or 8.0),
            "estado": w.get("estado") or "ACTIVO",
            "suplente_habitual_1": w.get("suplente_habitual_1") or "",
            "suplente_habitual_2": w.get("suplente_habitual_2") or "",
            "observaciones": w.get("observaciones") or "",
        }
        for w in workers
    ]
    if w_payload:
        supa_req(url, key, "brigada_workers", "POST", w_payload, query="on_conflict=nombre_normalizado", prefer="resolution=merge-duplicates")
    conn.close()
    if os.path.exists(DEFAULT_EXCEL_PATH):
        fast_sync_excel_tail(DEFAULT_EXCEL_PATH, url, key)


def main():
    # Evitar instancias duplicadas con lock atómico de archivo (Windows msvcrt)
    lock_file = os.path.join(BASE_DIR, ".brigadas_watcher.lock")
    lock_fh = None
    try:
        import msvcrt
        lock_fh = open(lock_file, "a+b")
        lock_fh.seek(0)
        msvcrt.locking(lock_fh.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        return  # Ya hay otra instancia corriendo sana
    except Exception:
        pass
    pid_file = os.path.join(BASE_DIR, ".brigadas_watcher.pid")
    try:
        with open(pid_file, "w") as pf:
            pf.write(str(os.getpid()))
    except Exception:
        pass

    url, key = load_supabase_config()
    if not url or not key:
        log_msg("FALTA CONFIGURAR SUPABASE EN brigadas_cloud_config.js")
        return

    log_msg(f"INICIO VIGILANTE TURBO (2s) | Excel: {DEFAULT_EXCEL_PATH} | Nube: {url}")

    last_sig = None
    while True:
        try:
            if os.path.exists(DEFAULT_EXCEL_PATH):
                st = os.stat(DEFAULT_EXCEL_PATH)
                sig = (round(st.st_mtime, 1), st.st_size)
                if sig != last_sig:
                    log_msg("Cambio detectado en DESCUBIERTOS-LIMPIEZA.xlsx -> Turbo Sync...")
                    fast_sync_excel_tail(DEFAULT_EXCEL_PATH, url, key)
                    last_sig = sig
        except Exception as e:
            log_msg(f"Aviso sync: {e}")
        time.sleep(2)


if __name__ == "__main__":
    main()
