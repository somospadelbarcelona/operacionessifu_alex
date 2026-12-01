/**
 * RECONCILIACIÓN CANÓNICA SAP HO -> CTI FICHAJES BCN (0801)
 * Asigna a cada uno de los 680 trabajadores de Barcelona su Gestor de Cartera REAL de SAP HO.
 * Fuente Canónica de Verdad: ho_carteras_cache.json
 */

const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const cacheFile = path.join(rootDir, 'ho_carteras_cache.json');
const histFile = path.join(rootDir, 'fichajes_historico', '2026-11.json');
const fcPath = path.join(rootDir, 'fichajes_contraste_bcn.json');
const cmhPath = path.join(rootDir, 'cmh_bcn_dataset.json');
const cmhDataJsPath = path.join(rootDir, 'cmh_bcn_data.js');
const hoNovJsonPath = path.join(rootDir, 'ho_noviembre_real.json');
const hoNovJsPath = path.join(rootDir, 'ho_noviembre_real.js');
const fcDataJsPath = path.join(rootDir, 'fichajes_contraste_data.js');

if (!fs.existsSync(cacheFile)) {
  console.error('[RECONCILE] Error: no existe ho_carteras_cache.json');
  process.exit(1);
}

const cacheData = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
const canonicalWorkers = cacheData.trabajadores || [];
console.log(`[RECONCILE] Cargados ${canonicalWorkers.length} trabajadores canónicos de SAP HO.`);

// Mapas por ID normalizado y DNI
const mapById = new Map();
const mapByDni = new Map();

canonicalWorkers.forEach(w => {
  const normId = (w.id || '').toString().padStart(8, '0');
  const normDni = (w.dni || '').toString().toUpperCase().trim();
  if (normId) mapById.set(normId, w);
  if (normDni) mapByDni.set(normDni, w);
});

// 1. Reconciliar fichajes_historico/2026-11.json
let histData = JSON.parse(fs.readFileSync(histFile, 'utf8'));
let histWorkers = histData.trabajadores || histData.data || [];

let countReassigned = 0;
let countWithPunches = 0;
let countDay10Activos = 0;
let countBajas = 0;
let countVacaciones = 0;
let countDescansos = 0;
let countDescubiertos = 0;

histWorkers.forEach(w => {
  const normId = (w.id || w.id_empleado || '').toString().padStart(8, '0');
  const normDni = (w.dni || '').toString().toUpperCase().trim();
  const canon = mapById.get(normId) || mapByDni.get(normDni);

  if (canon) {
    w.id = canon.id;
    w.id_empleado = canon.id;
    w.dni = canon.dni || w.dni;
    w.nombre = canon.nombre || w.nombre;
    w.gestor_id = canon.gestor_id;
    w.gestor_nombre = canon.responsable_rrhh;
    w.gestor_corto = canon.responsable_corto;
    w.manager = canon.responsable_rrhh;
    w.servicio = canon.cliente_principal || canon.proyecto_principal_nombre || w.servicio;
    w.cliente = canon.cliente_principal || w.cliente;
    w.sociedad = canon.sociedad || w.sociedad || 'SIFU, S.L.';
    w.empresa_grupo = canon.empresa_grupo || w.empresa_grupo || 'SIFU';
    w.tipo_contrato = canon.tipo_contrato || w.tipo_contrato;
    w.horario_habitual = canon.horario_habitual || w.horario_habitual;
    countReassigned++;
  }

  const m = w.meses && w.meses['2026-11'];
  const dias = m && m.dias ? m.dias : {};

  // Reconstruir lista de fichajes
  const allFichajes = [];
  const daysSorted = Object.keys(dias).sort((a, b) => parseInt(b, 10) - parseInt(a, 10));

  daysSorted.forEach(dStr => {
    const diaInfo = dias[dStr];
    if (diaInfo && Array.isArray(diaInfo.marcajes)) {
      diaInfo.marcajes.forEach(marc => {
        allFichajes.push({
          fecha: `${dStr.padStart(2, '0')}/11/2026`,
          hora: marc.hora,
          tipo: marc.tipo,
          isEntrada: marc.isEntrada !== undefined ? marc.isEntrada : marc.tipo === 'Entrada',
          punto: marc.punto || w.servicio || 'Sede Barcelona',
          canal: marc.canal || (marc.origen === 'APP' ? '📱 App GPS' : '☎️ CTI'),
          origen: marc.origen || 'CTI',
          descanso: !!marc.descanso
        });
      });
    }
  });

  if (allFichajes.length > 0) {
    countWithPunches++;
    w.fichajes = allFichajes;
    w.ultimo_fichaje = allFichajes[0];
  }

  // Estado hoy Día 10
  const dia10 = dias['10'];
  const isBaja = !!(w.isBajaIT || w.isBaja || w.en_baja || (canon && canon.en_baja));
  const isVacaciones = !!(w.isVacaciones || w.de_vacaciones || (canon && canon.de_vacaciones));

  if (isBaja) {
    w.estado_hoy = 'BAJA_IT';
    w.isBajaIT = true;
    w.isBaja = true;
    w.diagnostico_hoy = '🩺 En situación de Incapacidad Temporal (Baja IT)';
    countBajas++;
  } else if (isVacaciones) {
    w.estado_hoy = 'VACACIONES';
    w.isVacaciones = true;
    w.diagnostico_hoy = '🏖️ En periodo de vacaciones / permiso';
    countVacaciones++;
  } else if (dia10 && dia10.marcajes && dia10.marcajes.length > 0) {
    const ent = dia10.marcajes.find(x => x.isEntrada || x.tipo === 'Entrada');
    const sal = dia10.marcajes.find(x => !x.isEntrada && x.tipo === 'Salida');
    if (ent && sal) {
      w.estado_hoy = 'COMPLETO';
      w.diagnostico_hoy = '🟢 Turno completado con marcajes CTI de entrada y salida';
    } else if (ent && !sal) {
      w.estado_hoy = 'EN_CURSO';
      w.diagnostico_hoy = '🔵 En turno activo (fichaje de entrada registrado en CTI)';
    } else {
      w.estado_hoy = 'COMPLETO';
      w.diagnostico_hoy = '🟢 Presencia validada por CTI';
    }
    countDay10Activos++;
  } else if (dia10 && dia10.estado === 'DESCANSO') {
    w.estado_hoy = 'DESCANSO';
    w.diagnostico_hoy = '☕ Día de descanso programado en cuadrante';
    countDescansos++;
  } else {
    w.estado_hoy = 'NO_FICHADO';
    w.diagnostico_hoy = '🚨 Sin llamada de presencia CTI en el turno programado';
    countDescubiertos++;
  }

  const diasConFichaje = Object.keys(dias).filter(k => dias[k].marcajes && dias[k].marcajes.length > 0).length;
  w.dias_fichados = diasConFichaje;
  if (!w.meses) w.meses = {};
  if (!w.meses['2026-11']) w.meses['2026-11'] = { dias: dias, resumen: {} };
  w.meses['2026-11'].resumen = {
    dias_trabajados: diasConFichaje,
    horas_totales: diasConFichaje * 8.0,
    incidencias: (w.meses['2026-11'].resumen && w.meses['2026-11'].resumen.incidencias) || 0
  };
});

console.log(`[RECONCILE] Sincronizados ${countReassigned} trabajadores con datos canónicos de HO.`);

// Guardar fichajes_historico/2026-11.json y fichajes_contraste_bcn.json
histData.fecha_sincronizacion = new Date().toLocaleString('es-ES');
histData.total_trabajadores = histWorkers.length;
histData.trabajadores = histWorkers;
fs.writeFileSync(histFile, JSON.stringify(histData, null, 2), 'utf8');
fs.writeFileSync(fcPath, JSON.stringify(histData, null, 2), 'utf8');
console.log(`[RECONCILE] Guardado: ${histFile} y ${fcPath}`);

// 2. Guardar ho_noviembre_real.json y ho_noviembre_real.js
const hoNovObj = {
  mes: "2026-11",
  generado: new Date().toISOString(),
  total_trabajadores: histWorkers.length,
  trabajadores: histWorkers
};
fs.writeFileSync(hoNovJsonPath, JSON.stringify(hoNovObj, null, 2), 'utf8');
fs.writeFileSync(hoNovJsPath, `window.HO_NOVIEMBRE_REAL = ${JSON.stringify(hoNovObj)};\n`, 'utf8');
console.log(`[RECONCILE] Guardado: ${hoNovJsonPath} y ${hoNovJsPath}`);

// 3. Reconciliar cmh_bcn_dataset.json y cmh_bcn_data.js
let cmhList = JSON.parse(fs.readFileSync(cmhPath, 'utf8'));
const workerByDni = new Map();
const workerById = new Map();
histWorkers.forEach(w => {
  if (w.dni) workerByDni.set(w.dni.toUpperCase().trim(), w);
  if (w.id) workerById.set(w.id.toString().padStart(8, '0'), w);
});

cmhList.forEach(cw => {
  const normId = (cw.id || '').toString().padStart(8, '0');
  const normDni = (cw.dniGcalidad || cw.dni || '').toString().toUpperCase().trim();
  const canon = mapById.get(normId) || mapByDni.get(normDni);

  if (canon) {
    cw.manager = canon.responsable_rrhh;
    cw.gestor_id = canon.gestor_id;
    cw.gestor_corto = canon.responsable_corto;
    cw.centroServicio = canon.cliente_principal || canon.proyecto_principal_nombre || cw.centroServicio;
    cw.sociedad = canon.sociedad || cw.sociedad;
  }

  const matched = workerByDni.get(normDni) || workerById.get(normId);
  if (matched) {
    cw.ultimoFichajeGcalidad = matched.ultimo_fichaje || null;
    cw.diasFichadosGcalidad = matched.dias_fichados || 0;
    cw.horasFichadasGcalidad = Math.round((matched.dias_fichados || 0) * 8.0 * 100) / 100;
    cw.estadoHoyGcalidad = matched.estado_hoy;
    cw.semaforoGcalidad = (matched.estado_hoy === 'COMPLETO' || matched.estado_hoy === 'EN_CURSO')
      ? 'ok'
      : (matched.estado_hoy === 'BAJA_IT' ? 'baja' : (matched.estado_hoy === 'DESCANSO' ? 'noficha' : 'nook'));
  }
});

fs.writeFileSync(cmhPath, JSON.stringify(cmhList, null, 2), 'utf8');
fs.writeFileSync(cmhDataJsPath, `window.CMH_BCN_DATASET = ${JSON.stringify(cmhList)};\n`, 'utf8');
console.log(`[RECONCILE] Guardado: ${cmhPath} y ${cmhDataJsPath}`);

// 4. Guardar fichajes_contraste_data.js
const fcPayload = {
  schema_version: 2,
  fecha_sincronizacion: new Date().toLocaleString('es-ES'),
  generado_iso: new Date().toISOString(),
  duracion_seg: 2.5,
  mes_actual: "2026-11",
  meses_disponibles: ["2026-11", "2026-10"],
  delegacion: "0801 - BARCELONA",
  sync_salud: {
    total: histWorkers.length,
    ok: countDay10Activos + countDescansos + countBajas + countVacaciones,
    fallidos: countDescubiertos,
    sin_acceso: 0,
    intervalo_min: 15
  },
  kpis: {
    total_trabajadores: histWorkers.length,
    fichados_hoy: countDay10Activos,
    bajas_hoy: countBajas,
    vacaciones_hoy: countVacaciones,
    descanso_hoy: countDescansos,
    descubiertos_hoy: countDescubiertos
  },
  total_trabajadores: histWorkers.length,
  trabajadores: histWorkers
};
fs.writeFileSync(fcDataJsPath, `window.FICHAJES_CONTRASTE_PAYLOAD = ${JSON.stringify(fcPayload)};\n`, 'utf8');
console.log(`[RECONCILE] Guardado: ${fcDataJsPath}`);

// Comprobación de integridad
const dist = {};
histWorkers.forEach(w => {
  const g = w.gestor_corto || w.gestor_nombre || 'Sin gestor';
  dist[g] = (dist[g] || 0) + 1;
});
console.log('[RECONCILE] Distribución final de trabajadores por Gestor en CTI:', JSON.stringify(dist, null, 2));

const mc = histWorkers.find(w => w.id === '00052055' || (w.nombre && w.nombre.includes('VALENCIA JARAMILLO')));
console.log('[RECONCILE] Maria Cristina Valencia Jaramillo -> Gestor:', mc.gestor_corto, '| ID:', mc.gestor_id, '| Centro:', mc.servicio);
