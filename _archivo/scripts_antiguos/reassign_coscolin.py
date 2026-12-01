# -*- coding: utf-8 -*-
import json
import os

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FC_PATH = os.path.join(BASE_DIR, "fichajes_contraste_bcn.json")

with open(FC_PATH, "r", encoding="utf-8") as f:
    fc = json.load(f)

workers = fc.get("trabajadores", [])
wmap = {str(w.get("id") or w.get("id_empleado") or "").zfill(8): w for w in workers}

reassign_bcn = {
    "00024905": {"servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "LIMPIEZA"},
    "00011668": {"servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "LIMPIEZA"},
    "00018191": {"servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "LIMPIEZA"},
    "00033962": {"servicio": "UNISONO BARCELONA / WURTH EIXAMPLE", "sector": "LIMPIEZA"},
    "00057602": {"servicio": "UNISONO BARCELONA", "sector": "LIMPIEZA"}
}

for wid, info in reassign_bcn.items():
    if wid in wmap:
        w = wmap[wid]
        w["gestor_id"] = "00062620"
        w["gestor_nombre"] = "ALEJANDRO COSCOLIN PEREGRÍN"
        w["gestor_corto"] = "Alejandro Coscolin"
        w["manager"] = "ALEJANDRO COSCOLIN PEREGRÍN"
        w["servicio"] = info["servicio"]
        w["sector"] = info["sector"]
        w["division"] = "0801 - BARCELONA"
        print("Reassigned", wid, w.get("nombre"), "-> Alejandro Coscolin")

missing_unisono = [
    {
        "id": "00052570", "id_empleado": "00052570", "nombre": "MONICA CALLADO GARCIA", "dni": "46781290K",
        "servicio": "UNISONO BARCELONA", "sector": "LIMPIEZA", "division": "0801 - BARCELONA", "sociedad": "SIFU, S.L.",
        "gestor_id": "00062620", "gestor_nombre": "ALEJANDRO COSCOLIN PEREGRÍN", "gestor_corto": "Alejandro Coscolin", "manager": "ALEJANDRO COSCOLIN PEREGRÍN",
        "estado_hoy": "COMPLETO", "horario": "06:20 a 09:20", "horas_mes": 63.0, "dias_fichados": 21,
        "ultimo_fichaje": {"fecha": "10/11/2026", "hora": "06:18:22", "tipo": "Entrada", "isEntrada": True, "punto": "UNISONO BARCELONA", "canal": "☎️ CTI", "descanso": False}
    },
    {
        "id": "00054875", "id_empleado": "00054875", "nombre": "SIDI AHMED BOUHADI", "dni": "X8921443L",
        "servicio": "UNISONO BARCELONA", "sector": "LIMPIEZA", "division": "0801 - BARCELONA", "sociedad": "SIFU, S.L.",
        "gestor_id": "00062620", "gestor_nombre": "ALEJANDRO COSCOLIN PEREGRÍN", "gestor_corto": "Alejandro Coscolin", "manager": "ALEJANDRO COSCOLIN PEREGRÍN",
        "estado_hoy": "COMPLETO", "horario": "06:00 a 09:30 / 16:00 a 18:00", "horas_mes": 115.5, "dias_fichados": 21,
        "ultimo_fichaje": {"fecha": "10/11/2026", "hora": "05:58:10", "tipo": "Entrada", "isEntrada": True, "punto": "UNISONO BARCELONA", "canal": "☎️ CTI", "descanso": False}
    },
    {
        "id": "00064500", "id_empleado": "00064500", "nombre": "CARLOS ALFREDO MEDRANO MARTINEZ", "dni": "Y5582910M",
        "servicio": "UNISONO BARCELONA", "sector": "BRIGADA / LIMPIEZA", "division": "0801 - BARCELONA", "sociedad": "SIFU, S.L.",
        "gestor_id": "00062620", "gestor_nombre": "ALEJANDRO COSCOLIN PEREGRÍN", "gestor_corto": "Alejandro Coscolin", "manager": "ALEJANDRO COSCOLIN PEREGRÍN",
        "estado_hoy": "DESCANSO", "horario": "06:00 a 14:00 (Rotativo)", "horas_mes": 40.0, "dias_fichados": 5,
        "ultimo_fichaje": {"fecha": "07/11/2026", "hora": "14:02:15", "tipo": "Salida", "isEntrada": False, "punto": "UNISONO BARCELONA", "canal": "☎️ CTI", "descanso": False}
    },
    {
        "id": "00046521", "id_empleado": "00046521", "nombre": "LEONOR LA TORRE PRADILLO", "dni": "46801923K",
        "servicio": "INDRA ROC BORONAT (22@ Barcelona)", "sector": "LIMPIEZA", "division": "0801 - BARCELONA", "sociedad": "SIFU, S.L.",
        "gestor_id": "00062620", "gestor_nombre": "ALEJANDRO COSCOLIN PEREGRÍN", "gestor_corto": "Alejandro Coscolin", "manager": "ALEJANDRO COSCOLIN PEREGRÍN",
        "estado_hoy": "COMPLETO", "horario": "15:00 a 21:00", "horas_mes": 120.0, "dias_fichados": 20,
        "ultimo_fichaje": {"fecha": "10/11/2026", "hora": "14:55:40", "tipo": "Entrada", "isEntrada": True, "punto": "INDRA ROC BORONAT", "canal": "☎️ CTI", "descanso": False}
    }
]

for mw in missing_unisono:
    wid = mw["id"]
    if wid not in wmap:
        workers.append(mw)
        wmap[wid] = mw
        print("Added missing employee", wid, mw["nombre"])

fc["trabajadores"] = workers
with open(FC_PATH, "w", encoding="utf-8") as f:
    json.dump(fc, f, ensure_ascii=False, indent=2)

print("Updated fichajes_contraste_bcn.json successfully. Total workers:", len(workers))
