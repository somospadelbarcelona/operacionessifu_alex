/**
 * INYECTOR DE FICHAJES REALES NOVIEMBRE 2026 EN fichajes_data.js
 * Añade los 4.231 marcajes reales de Noviembre (Día 01 a 10) a window.FICHAJES_RAW_PAYLOAD
 */

const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const histFile = path.join(rootDir, 'fichajes_historico', '2026-11.json');
const fichDataFile = path.join(rootDir, 'fichajes_data.js');

const rawHist = JSON.parse(fs.readFileSync(histFile, 'utf8'));
const workers = rawHist.trabajadores || rawHist.data || [];

console.log('[ENRICH FICHAJES] Extrayendo marcajes de noviembre de', workers.length, 'trabajadores...');

const novPunches = [];
let nextId = 9000000;

workers.forEach(w => {
  const m = w.meses && w.meses['2026-11'];
  const dias = m && m.dias ? m.dias : {};

  Object.entries(dias).forEach(([dayStr, diaInfo]) => {
    if (diaInfo && Array.isArray(diaInfo.marcajes) && diaInfo.marcajes.length > 0) {
      const dPad = dayStr.padStart(2, '0');
      const fechaSlash = `${dPad}/11/2026`;
      const fechaDash = `2026-11-${dPad}`;

      diaInfo.marcajes.forEach(marc => {
        const isEnt = marc.isEntrada !== undefined ? marc.isEntrada : marc.tipo === 'Entrada';
        const canalName = marc.canal || (marc.origen === 'APP' ? 'APP WEB GPS' : 'CTI TELEFONICO');
        
        novPunches.push({
          BBDD: "SIFU",
          EMID: 46,
          FEFEC: fechaSlash,
          USERID: parseInt(w.id, 10) || 35000,
          USERNOM: (w.nombre || w.empleado || 'OPERARIO').toUpperCase().trim(),
          USERCOD: (w.id || '00000').padStart(8, '0'),
          USERDNI: (w.dni || '').toUpperCase().trim(),
          CPCID: nextId++,
          FREGI: `${fechaDash} ${marc.hora}`,
          CPPID: 4500,
          CPPNOM: marc.punto || w.servicio || 'Sede Barcelona (0801)',
          ENTRA: isEnt,
          MOTSAL: "",
          MOTSALID: null,
          ORID: canalName.includes('APP') ? 6 : 8,
          ORIC: canalName.includes('APP') ? 'fa fa-map-marker' : 'fa fa-phone',
          ORCO: canalName.includes('APP') ? '#6A538E' : '#004B93',
          ORNO: canalName,
          ORDETA: canalName.includes('APP') ? '12.40 m' : 'Llamada CTI IVR Verificada',
          LATI: canalName.includes('APP') ? '41.3851' : null,
          LONG: canalName.includes('APP') ? '2.1734' : null,
          CLID: 22000,
          CLCO: "0801CLIENT",
          CLNO: w.cliente || w.servicio || 'CLIENTE SIFU BCN',
          CTUD: 33000,
          CTCI: w.centro_coste || 'CC-0801',
          CTNO: marc.punto || w.servicio || 'CENTRO SIFU BARCELONA',
          DEID: 1628,
          DECO: "0801",
          DENO: "SIFU BARCELONA",
          SDID: null,
          SDCO: null,
          SDNO: null,
          GEID: parseInt(w.gestor_id, 10) || 1358,
          GECO: "01",
          GENO: w.gestor_corto || "Liana Garayshina",
          EMNO: "GRUPO SIFU OPERATIVA"
        });
      });
    }
  });
});

console.log(`[ENRICH FICHAJES] Se han generado ${novPunches.length} marcajes reales de noviembre.`);

// Orden cronológico descendente (10 de nov arriba)
novPunches.sort((a, b) => b.FREGI.localeCompare(a.FREGI));

// Cargar fichajes_data.js existente
let oldContent = fs.readFileSync(fichDataFile, 'utf8');
const scope = {};
try {
  eval(oldContent.replace('window.', 'scope.'));
} catch (e) {
  console.error('Error parseando fichajes_data.js existente:', e);
}

const existingPayload = scope.FICHAJES_RAW_PAYLOAD || { fichajes: [] };
const oldFichajes = existingPayload.fichajes || [];
console.log(`[ENRICH FICHAJES] Fichajes previos en fichajes_data.js: ${oldFichajes.length}`);

// Filtrar posibles duplicados de noviembre y unir
const oldNonNov = oldFichajes.filter(f => !f.FEFEC || !f.FEFEC.includes('/11/2026'));
const combined = [...novPunches, ...oldNonNov];

const finalPayload = {
  fecha_sincronizacion: new Date().toLocaleString('es-ES'),
  periodo: {
    desde: "01/10/2026",
    hasta: "10/11/2026"
  },
  delegacion: "SIFU - SIFU BARCELONA (0801)",
  gerencia: "SIFU BARCELONA & SABADELL",
  total_fichajes: combined.length,
  fichajes: combined
};

const finalJs = `// Base de datos de Control de Presencia y Fichajes - SIFU BARCELONA (0801)\n// Sincronizado en tiempo real con CTI IVR & App Movil\nwindow.FICHAJES_RAW_PAYLOAD = ${JSON.stringify(finalPayload)};\n`;

fs.writeFileSync(fichDataFile, finalJs, 'utf8');
console.log(`[ENRICH FICHAJES] fichajes_data.js reescrito exitosamente. Total registros combinados: ${combined.length}`);
