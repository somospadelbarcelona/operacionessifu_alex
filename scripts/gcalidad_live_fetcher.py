# -*- coding: utf-8 -*-
"""
EXTRACTOR EN TIEMPO REAL DE FICHAJES CTI / APP GPS DESDE GCALIDAD
Conecta con https://gruposifu.gcalidad.com (GRUPO SIFU OPERATIVA) y consulta
wfControlPresenciaTransversalAJAX.aspx para Barcelona (0801 / DEID 1628) y
Girona (1701 / DEID 1623).
"""

import os
import sys
import json
import asyncio
import unicodedata
from datetime import datetime, timedelta
from playwright.async_api import async_playwright

try:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

GCALIDAD_URL = os.environ.get("SIFU_GCALIDAD_URL", "https://gruposifu.gcalidad.com/#")
GCALIDAD_USER = os.environ.get("SIFU_GCALIDAD_USER", "46468278K")
GCALIDAD_PASS = os.environ.get("SIFU_GCALIDAD_PASS", "Jaraba99!")

DELEGACION_IDS = ["1628", "2074", "1623"]  # 1628 = 0801 SIFU BARCELONA, 2074 = 0802 SIFU SABADELL/VALLÈS, 1623 = 1701 SIFU GIRONA


def normalize_name(name: str) -> str:
    if not name:
        return ""
    s = unicodedata.normalize("NFD", str(name))
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    return " ".join(s.upper().split())


def classify_channel(orno: str):
    u = str(orno or "").upper()
    if "APP" in u or "GPS" in u:
        return "APP", "📱 App GPS"
    if "TELEF" in u or "CTI" in u or "CENTRALITA" in u:
        return "CTI", "☎️ CTI"
    return "BIOMETRICO", "🏢 Terminal"


def normalize_raw_punch(raw: dict) -> dict:
    """Convierte un registro crudo de GCalidad en el formato canónico del sistema."""
    fregi = str(raw.get("FREGI") or "")
    hora = fregi.split(" ")[1] if " " in fregi else "--:--:--"
    fefec = str(raw.get("FEFEC") or "").strip()
    if not fefec and len(fregi) >= 10:
        # YYYY-MM-DD -> DD/MM/YYYY
        parts = fregi[:10].split("-")
        if len(parts) == 3:
            fefec = f"{parts[2]}/{parts[1]}/{parts[0]}"

    day_key = ""
    month_key = ""
    if "/" in fefec:
        p = fefec.split("/")
        if len(p) == 3:
            day_key = p[0].zfill(2)
            month_key = f"{p[2]}-{p[1].zfill(2)}"

    is_entrada = bool(raw.get("ENTRA"))
    origen, canal_label = classify_channel(raw.get("ORNO"))
    punto = str(raw.get("CPPNOM") or raw.get("CTNO") or raw.get("CLNO") or "").strip()

    lati = raw.get("LATI")
    longi = raw.get("LONG")
    coords = f"{lati}, {longi}" if lati and longi else None

    return {
        "usercod": str(raw.get("USERCOD") or "").strip().zfill(8) if raw.get("USERCOD") else "",
        "userdni": str(raw.get("USERDNI") or "").upper().strip(),
        "usernom": normalize_name(raw.get("USERNOM") or ""),
        "deco": str(raw.get("DECO") or "").strip(),  # "0801" o "1701"
        "fecha": fefec,
        "month_key": month_key,
        "day_key": day_key,
        "fregi": fregi,
        "hora": hora,
        "tipo": "Entrada" if is_entrada else "Salida",
        "isEntrada": is_entrada,
        "punto": punto,
        "cliente": str(raw.get("CLNO") or "").strip(),
        "canal": canal_label,
        "origen": origen,
        "coords": coords,
        "distancia": raw.get("ORDETA"),
        "descanso": False,
        "raw": raw,
    }


def merge_raw_lists(existing: list, incoming: list, month_prefix: str = None) -> list:
    """Fusiona listas crudas de fichajes evitando duplicados exactos."""
    seen = set()
    merged = []

    def _key(r):
        return (
            str(r.get("USERCOD") or r.get("USERDNI") or "").strip(),
            str(r.get("FREGI") or "").strip(),
            bool(r.get("ENTRA")),
        )

    for item in (existing or []) + (incoming or []):
        if month_prefix:
            fregi = str(item.get("FREGI") or "")
            if fregi and not fregi.startswith(month_prefix):
                continue
        k = _key(item)
        if k not in seen:
            seen.add(k)
            merged.append(item)

    merged.sort(key=lambda x: str(x.get("FREGI") or ""), reverse=True)
    return merged


async def _fetch_chunks_async(chunks, delegacion_ids=None, timeout_ms=45000):
    if delegacion_ids is None:
        delegacion_ids = DELEGACION_IDS

    all_raw = []
    async with async_playwright() as p:
        browser = await p.chromium.launch(
            headless=True,
            args=["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
        )
        context = await browser.new_context(viewport={"width": 1366, "height": 850})
        await context.route(
            "**/*.{png,jpg,jpeg,gif,webp,svg,woff,woff2,ttf,eot,mp4}",
            lambda r: r.abort(),
        )
        page = await context.new_page()

        try:
            await page.goto(GCALIDAD_URL, wait_until="networkidle", timeout=30000)
            await page.wait_for_selector("#txtLogin", state="visible", timeout=15000)
            await page.fill("#txtLogin", GCALIDAD_USER)
            await page.fill("#txtPassword", GCALIDAD_PASS)
            await page.click("#btnAceptarLogin")

            operativa_elem = await page.wait_for_selector("text=GRUPO SIFU OPERATIVA", timeout=15000)
            await operativa_elem.click()
            await page.wait_for_timeout(2000)

            await page.goto(
                "https://gruposifu.gcalidad.com/pages/presencia/wfControlPresenciaTransversalListado.aspx",
                wait_until="networkidle",
                timeout=30000,
            )
            await page.wait_for_timeout(1200)

            for d_desde, d_hasta in chunks:
                res = await page.evaluate(
                    """([desde, hasta, delIds, tOut]) => {
                        return new Promise((resolve) => {
                            jQuery('#hidOperacion').val('LIST');
                            jQuery('#hidDesde').val(desde);
                            jQuery('#hidHasta').val(hasta);
                            jQuery('#ddlGerencias').val([]);
                            jQuery('#ddlDelegaciones').val(delIds);
                            const formData = jQuery('#form1').serialize();
                            jQuery.ajax({
                                contentType: 'application/x-www-form-urlencoded; charset=UTF-8',
                                type: 'POST',
                                data: formData,
                                url: '/pages/presencia/wfControlPresenciaTransversalAJAX.aspx',
                                dataType: 'html',
                                timeout: tOut,
                                success: function (data) {
                                    try {
                                        const obj = JSON.parse(data);
                                        if (obj.Resultado !== 'OK') {
                                            resolve({ ok: false, error: obj.Mensaje || 'Resultado != OK' });
                                        } else {
                                            resolve({ ok: true, listado: obj.Listado || [] });
                                        }
                                    } catch (e) {
                                        resolve({ ok: false, error: 'JSON parse error: ' + e.message });
                                    }
                                },
                                error: function (xhr, status) {
                                    resolve({ ok: false, error: 'AJAX error: ' + status });
                                }
                            });
                        });
                    }""",
                    [d_desde, d_hasta, delegacion_ids, timeout_ms],
                )
                if not res.get("ok"):
                    raise RuntimeError(f"GCalidad chunk {d_desde}-{d_hasta}: {res.get('error')}")
                all_raw.extend(res.get("listado") or [])
        finally:
            await browser.close()

    return all_raw


def _build_date_chunks(start_dt: datetime, end_dt: datetime, chunk_days: int = 3):
    chunks = []
    cur = start_dt
    while cur <= end_dt:
        nxt = min(end_dt, cur + timedelta(days=chunk_days - 1))
        chunks.append((cur.strftime("%d/%m/%Y"), nxt.strftime("%d/%m/%Y")))
        cur = nxt + timedelta(days=1)
    return chunks


def fetch_gcalidad_live(days_back: int = 2, full_month: bool = False, delegacion_ids=None):
    """
    Descarga marcajes en tiempo real de GCalidad para Barcelona (0801) y Girona (1701).
    Retorna dict con raw_records, normalized, by_del y rango consultado.
    """
    now = datetime.now()
    if full_month:
        start_dt = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    else:
        month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        start_dt = max(month_start, now - timedelta(days=max(0, days_back)))

    chunks = _build_date_chunks(start_dt, now, chunk_days=3)
    raw_records = asyncio.run(_fetch_chunks_async(chunks, delegacion_ids=delegacion_ids))

    # Deduplicar por clave exacta
    merged_raw = merge_raw_lists([], raw_records)
    normalized = [normalize_raw_punch(r) for r in merged_raw]

    by_del = {}
    by_day = {}
    for n in normalized:
        by_del[n["deco"]] = by_del.get(n["deco"], 0) + 1
        dk = f"{n['month_key']}-{n['day_key']}"
        by_day[dk] = by_day.get(dk, 0) + 1

    return {
        "ok": True,
        "desde": start_dt.strftime("%d/%m/%Y"),
        "hasta": now.strftime("%d/%m/%Y"),
        "total": len(normalized),
        "by_del": by_del,
        "by_day": by_day,
        "raw_records": merged_raw,
        "normalized": normalized,
    }


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Extractor en vivo GCalidad BCN + Girona")
    parser.add_argument("--days", type=int, default=2, help="Días hacia atrás desde hoy (default: 2)")
    parser.add_argument("--month", action="store_true", help="Descargar todo el mes actual desde el día 1")
    args = parser.parse_args()

    res = fetch_gcalidad_live(days_back=args.days, full_month=args.month)
    print(json.dumps({k: v for k, v in res.items() if k not in ("raw_records", "normalized")}, ensure_ascii=False, indent=2))
