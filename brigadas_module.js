/* ============================================================================
   MÓDULO 5 — BRIGADAS BCN · CONTROL TOWER OPERATIVA PRO (window.BrigadasBCN)
   - 1ª Plana: Hoja Viva estilo Excel editable en tiempo real + Drawer Scoring
   - Motor Dual Automático: SQLite Live (127.0.0.1:5010) ↔ Motor Local Pro
     (Modo GitHub Online / sin sesión local, persistido en localStorage)
   - Envío de Faena Diaria agrupada por Trabajador (WhatsApp en 1 clic)
   ============================================================================ */
(function () {
  'use strict';

  const API_ORIGIN = (() => {
    if (window.SIFU_API_BASE) return window.SIFU_API_BASE.replace(/\/$/, '');
    try {
      const loc = window.location;
      if (
        loc.port === '5010' ||
        (loc.hostname && loc.hostname !== '127.0.0.1' && loc.hostname !== 'localhost' && loc.protocol.startsWith('http'))
      ) {
        return loc.origin;
      }
    } catch (_) {}
    return 'http://127.0.0.1:5010';
  })();
  const API_BASE = `${API_ORIGIN}/api/brigadas`;
  const LOCAL_DB_KEY = 'sifu_brigadas_bcn_local_db_v2';
  const FAENA_SENT_KEY = 'sifu_brigadas_faena_sent_v1';

  const TABS = [
    { id: 'dashboard', num: '5.0', label: 'Hoja Diaria', fullLabel: 'Hoja Diaria (Excel)', icon: '📋' },
    { id: 'absences', num: '5.5', label: 'Vacaciones', fullLabel: 'Vacaciones', icon: '🏖️' },
    { id: 'medical', num: '5.6', label: 'Médicos', fullLabel: 'Médicos', icon: '🩺' },
  ];

  function toLocalIso(dt) {
    const d = dt instanceof Date ? dt : new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  /**
   * Devuelve el siguiente día hábil (Lun-Vie) a partir de la fecha dada (por defecto hoy).
   * Ej.: Viernes -> Lunes; Sábado -> Lunes; Domingo -> Lunes; Lunes -> Martes.
   */
  function getNextBusinessDayIso(fromDate) {
    const d = fromDate instanceof Date ? new Date(fromDate.getTime()) : new Date();
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() + 1);
    while (d.getDay() === 0 || d.getDay() === 6) {
      d.setDate(d.getDate() + 1);
    }
    return toLocalIso(d);
  }

  const state = {
    container: null,
    activeTab: 'dashboard',
    backendMode: 'auto', // 'live' | 'local'
    fecha: toLocalIso(new Date()),
    dateScope: 'week', // 'week' | 'day' | 'all_recent'
    weekLayout: 'by_day', // 'by_day' | 'all_together' | 'board_7d'
    histMonth: '', // '' = últimos 1000 | 'YYYY-MM' = mes concreto del histórico
    extraBlankRowsByDay: {},
    collapsedDays: {},
    colFilters: { fecha: '', mes: '', dia: '', num: '', sem: '', cliente: '', trabajador: '', hini: '', hfin: '', horas: '', obs: '' },
    filters: { estado: 'TODOS', prioridad: 'TODAS', zona: 'TODAS', q: '' },
    dashboard: null,
    uncovered: [],
    selectedUncoveredId: null,
    recommendations: null,
    showBlockedCands: false,
    assignments: [],
    workers: [],
    absences: [],
    medical: [],
    special: [],
    recurrences: [],
    specialSubtab: 'plan',
    cae: [],
    caeFilter: 'TODOS',
    workersFilter: 'GERARD', // 'GERARD' | 'TODOS' | 'BRIGADA' | 'EMERGENCIAS' | 'CAE'
    workersQuery: '',
    copilotOpen: true,
    copilotMinimized: false,
    copilotMode: 'routes', // 'routes' (Rutas) | 'slots' (Franjas) | 'team' (Huecos) | 'history' (SAP)
    copilotHistorySub: 'service', // 'service' | 'worker'
    copilotTeamFilter: 'brigada', // 'brigada' | 'free' | 'busy' | 'all' | 'absent'
    copilotSlotFilter: 'all', // 'all' | 'manana' | 'mediodia' | 'tarde'
    copilotSort: 'recent', // 'recent' | 'exp' | 'avail'
    copilotPlanDate: '', // '' = siguiente día hábil por defecto
    copilotQuery: '',
    copilotFocusedRowId: null,
    lastLiveHash: '',
    lastLiveTime: '',
    reports: null,
    audit: [],
    calendarMode: 'week',
    calendarData: null,
    servicesCatalog: [],
    keyListenerBound: false,
  };

  // --------------------------------------------------------------------------
  // UTILIDADES GENERALES
  // --------------------------------------------------------------------------

  const UI_STATE_KEY = 'sifu_brigadas_ui_state_v1';
  function loadSavedUiState() {
    try {
      const raw = localStorage.getItem(UI_STATE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (_) {
      return {};
    }
  }
  function saveUiState() {
    try {
      localStorage.setItem(UI_STATE_KEY, JSON.stringify({
        activeTab: state.activeTab,
        fecha: state.fecha,
        dateScope: state.dateScope,
        weekLayout: state.weekLayout,
        copilotOpen: state.copilotOpen,
      }));
    } catch (_) {}
  }
  const _savedUi = loadSavedUiState();

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function norm(s) {
    return String(s || '')
      .trim()
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ');
  }

  function nowIso() {
    const d = new Date();
    return d.toISOString().slice(0, 19).replace('T', ' ');
  }

  function fmtDateES(iso) {
    if (!iso) return '—';
    const p = String(iso).slice(0, 10).split('-');
    return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : iso;
  }

  function toMin(hhmm) {
    if (!hhmm || !String(hhmm).includes(':')) return null;
    const [h, m] = String(hhmm).split(':').map(Number);
    return isNaN(h) || isNaN(m) ? null : h * 60 + m;
  }

  function calcHours(h1, h2) {
    const a = toMin(h1);
    const b = toMin(h2);
    if (a == null || b == null) return 0;
    let diff = b - a;
    if (diff < 0) diff += 1440;
    return Math.round((diff / 60) * 100) / 100;
  }

  function overlap(s1, e1, s2, e2) {
    let a1 = toMin(s1), b1 = toMin(e1), a2 = toMin(s2), b2 = toMin(e2);
    if (a1 == null || b1 == null || a2 == null || b2 == null) return false;
    if (b1 <= a1) b1 += 1440;
    if (b2 <= a2) b2 += 1440;
    return a1 < b2 && a2 < b1;
  }

  function buildWaLink(phone, text) {
    let digits = String(phone || '').replace(/\D/g, '');
    if (digits.length === 9 && /^[6789]/.test(digits)) digits = '34' + digits;
    return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
  }

  function buildServiceWaMsg(u) {
    return (
      `CLIENTE: ${u.cliente}${u.centro ? ` (${u.centro})` : ''}\n` +
      `FECHA: ${fmtDateES(u.fecha)}\n` +
      `HORARIO: ${u.hora_inicio || '--:--'} - ${u.hora_fin || '--:--'}\n` +
      `HORAS: ${u.horas || 0}\n` +
      `OBSERVACIONES: ${u.observaciones || 'Cobertura operativa Brigadas BCN.'}\n\n` +
      `Responder: ✅ ACEPTADO  ❌ NO DISPONIBLE`
    );
  }

  function currentUserName() {
    try {
      const u = window.SifuRBAC?.getUser?.();
      if (u?.full_name) return u.full_name;
    } catch (_) {}
    return 'Coordinación Brigadas BCN';
  }

  function toast(msg, isError = false) {
    const old = document.getElementById('bbcn-toast');
    if (old) old.remove();
    const el = document.createElement('div');
    el.id = 'bbcn-toast';
    el.className = 'bbcn-toast';
    if (isError) el.style.background = '#b91c1c';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  function estadoBadge(est) {
    const e = String(est || '').toUpperCase();
    const map = {
      PENDIENTE: ['b-red', '🔴 Pendiente'],
      EN_BUSQUEDA: ['b-amber', '🟠 En búsqueda'],
      ASIGNADO: ['b-amber', '🟡 Asignado'],
      CUBIERTO: ['b-green', '🟢 Cubierto'],
      CANCELADO: ['b-slate', '⚫ Cancelado'],
      ACTIVO: ['b-green', '🟢 Activo'],
      VACACIONES: ['b-blue', '🏖️ Vacaciones'],
      BAJA_IT: ['b-red', '🏥 Baja IT'],
      NO_DISPONIBLE: ['b-slate', '⛔ No disp.'],
      PROGRAMADO: ['b-blue', '🔵 Programado'],
      EN_CURSO: ['b-amber', '🟡 En curso'],
      REALIZADO: ['b-green', '🟢 Realizado'],
      VERDE: ['b-green', '🟢 Autorizado'],
      AMARILLO: ['b-amber', '🟡 Pendiente'],
      ROJO: ['b-red', '🔴 Bloqueado'],
      ACEPTADO: ['b-green', '✅ Aceptado'],
      COMPLETADO: ['b-green', '✅ Completado'],
      ENVIADO_WA: ['b-amber', '💬 Enviado WA'],
      PROPUESTO: ['b-blue', '📌 Propuesto'],
      RECHAZADO: ['b-red', '❌ Rechazado'],
    };
    const [cls, lbl] = map[e] || ['b-slate', e || '—'];
    return `<span class="bbcn-badge ${cls}">${lbl}</span>`;
  }

  function prioBadge(p) {
    const u = String(p || 'MEDIA').toUpperCase();
    if (u === 'CRITICA') return '<span class="bbcn-badge b-red">🔥 CRÍTICA</span>';
    if (u === 'ALTA') return '<span class="bbcn-badge b-amber">⚡ ALTA</span>';
    if (u === 'BAJA') return '<span class="bbcn-badge b-slate">Baja</span>';
    return '<span class="bbcn-badge b-blue">Media</span>';
  }

  function closeModal() {
    const m = document.getElementById('bbcn-modal-root');
    if (m) m.remove();
  }

  function openModal(title, bodyHtml, wide = false) {
    closeModal();
    const wrap = document.createElement('div');
    wrap.id = 'bbcn-modal-root';
    wrap.className = 'bbcn-modal-backdrop';
    wrap.innerHTML = `
      <div class="bbcn-modal" style="${wide ? 'max-width:960px;' : ''}" onclick="event.stopPropagation()">
        <div class="bbcn-modal-header">
          <div style="font-weight:800;font-size:15px;">${title}</div>
          <button class="bbcn-btn bbcn-btn-sm" onclick="window.BrigadasBCN.closeModal()">✕</button>
        </div>
        <div class="bbcn-modal-body">${bodyHtml}</div>
      </div>`;
    wrap.addEventListener('click', closeModal);
    document.body.appendChild(wrap);
  }

  // --------------------------------------------------------------------------
  // MOTOR LOCAL PRO (PARA MODO GITHUB ONLINE / SIN SESIÓN LOCAL)
  // --------------------------------------------------------------------------

  function getLocalDB() {
    const seed = window.BRIGADAS_BCN_DATA || {};
    const seedTs = seed.generated_at || '';
    try {
      const raw = localStorage.getItem(LOCAL_DB_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.uncovered) && Array.isArray(parsed.workers)) {
          // Si el snapshot brigadas_bcn_data.js es más nuevo, refrescar vacaciones, plantilla y médicos
          if (seedTs && parsed.seed_generated_at !== seedTs) {
            if (Array.isArray(seed.absences)) parsed.absences = JSON.parse(JSON.stringify(seed.absences));
            if (Array.isArray(seed.workers)) parsed.workers = JSON.parse(JSON.stringify(seed.workers));
            if (Array.isArray(seed.medical)) parsed.medical = JSON.parse(JSON.stringify(seed.medical));
            if (Array.isArray(seed.cae)) parsed.cae = JSON.parse(JSON.stringify(seed.cae));
            parsed.seed_generated_at = seedTs;
            saveLocalDB(parsed);
          }
          return parsed;
        }
      }
    } catch (_) {}

    const db = {
      seed_generated_at: seedTs,
      workers: JSON.parse(JSON.stringify(seed.workers || [])),
      uncovered: JSON.parse(JSON.stringify(seed.uncovered || [])),
      absences: JSON.parse(JSON.stringify(seed.absences || [])),
      medical: JSON.parse(JSON.stringify(seed.medical || [])),
      special: JSON.parse(JSON.stringify(seed.special || [])),
      recurrences: JSON.parse(JSON.stringify(seed.recurrences || [])),
      cae: JSON.parse(JSON.stringify(seed.cae || [])),
      assignments: [],
      audit: [
        {
          id: 1,
          ts: seed.generated_at || nowIso(),
          actor: 'Sistema SIFU',
          action: 'INIT_SNAPSHOT',
          entity_id: 'DESCUBIERTOS-LIMPIEZA.xlsx',
          details: `Datos reales cargados (${(seed.uncovered || []).length} registros recientes / ${seed.total_historico_descubiertos || 0} históricos)`,
        },
      ],
      total_historico: seed.total_historico_descubiertos || (seed.uncovered || []).length,
    };
    saveLocalDB(db);
    return db;
  }

  let _bbcnSaveTimer = null;
  function saveLocalDB(db) {
    clearTimeout(_bbcnSaveTimer);
    _bbcnSaveTimer = setTimeout(() => {
      if (window.SifuIDB && typeof window.SifuIDB.set === 'function') {
        window.SifuIDB.set(LOCAL_DB_KEY, db);
      }
      const persistSync = () => {
        try {
          localStorage.setItem(LOCAL_DB_KEY, JSON.stringify(db));
        } catch (_) {}
      };
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(persistSync, { timeout: 1500 });
      } else {
        persistSync();
      }
    }, 350);
  }

  function addLocalAudit(db, action, entityId, details) {
    db.audit.unshift({
      id: (db.audit[0]?.id || 0) + 1,
      ts: nowIso(),
      actor: currentUserName(),
      action,
      entity_id: String(entityId),
      details,
    });
    if (db.audit.length > 200) db.audit.length = 200;
  }

  function nextId(arr) {
    return arr.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1;
  }

  function localRecommend(db, unc) {
    const fecha = unc.fecha;
    const recommended = [];
    const blocked = [];
    const cNorm = norm(unc.cliente);

    db.workers.forEach((w) => {
      const blocks = [];
      const warns = [];
      if (['BAJA_IT', 'VACACIONES', 'NO_DISPONIBLE'].includes(w.estado)) {
        blocks.push(`Estado actual: ${w.estado}`);
      }
      db.absences
        .filter((a) => a.worker_id === w.id && a.fecha_inicio <= fecha && a.fecha_fin >= fecha)
        .forEach((a) => blocks.push(`${a.tipo} (${a.fecha_inicio} → ${a.fecha_fin})`));
      db.medical
        .filter((m) => m.worker_id === w.id && m.fecha === fecha)
        .forEach((m) => {
          if (m.restriccion_tipo === 'DIA_COMPLETO') blocks.push(`${m.tipo} (día completo)`);
          else if (overlap(unc.hora_inicio, unc.hora_fin, m.hora_inicio, m.hora_fin)) {
            blocks.push(`Solape ${m.tipo} (${m.hora_inicio}-${m.hora_fin})`);
          } else {
            warns.push(`Tiene ${m.tipo} ${m.hora_inicio || ''}-${m.hora_fin || ''}`);
          }
        });
      let horasHoy = 0;
      db.uncovered
        .filter((u) => u.id !== unc.id && u.fecha === fecha && u.assigned_worker_id === w.id && u.estado !== 'CANCELADO')
        .forEach((u) => {
          horasHoy += Number(u.horas || 0);
          if (overlap(unc.hora_inicio, unc.hora_fin, u.hora_inicio, u.hora_fin)) {
            blocks.push(`Solape con ${u.cliente} (${u.hora_inicio}-${u.hora_fin})`);
          }
        });
      const caeRec = db.cae.find((c) => c.worker_id === w.id && cNorm && (norm(c.cliente).includes(cNorm) || cNorm.includes(norm(c.cliente))));
      const caeSem = caeRec ? caeRec.semaforo : unc.requiere_cae ? 'SIN_REGISTRO' : 'NO_APLICA';
      if (caeSem === 'ROJO') blocks.push(`CAE BLOQUEADO: ${caeRec.observaciones || 'Falta revisión/acceso'}`);
      else if (caeSem === 'AMARILLO') warns.push(`CAE en trámite (${caeRec.jira_ticket || 'sin JIRA'})`);

      const pDisp = horasHoy === 0 ? 30 : horasHoy + Number(unc.horas || 0) <= (w.max_horas_dia || 8) ? 20 : 5;
      const hasVeh = Boolean(w.vehiculo_empresa || w.vehiculo_propio || w.tiene_moto);
      const pZona = w.zona_operativa === unc.zona_operativa ? 22 : hasVeh ? 13 : 6;
      const pCae = caeSem === 'VERDE' ? 20 : caeSem === 'NO_APLICA' ? 15 : 5;
      const pCat = w.es_emergencias ? 14 : w.es_brigada ? 11 : 8;
      const score = pDisp + pZona + pCae + pCat + 5;

      const item = {
        worker_id: w.id,
        nombre: w.nombre,
        telefono: w.telefono || '',
        categoria: w.categoria,
        vehiculo_empresa: Boolean(w.vehiculo_empresa),
        vehiculo_propio: Boolean(w.vehiculo_propio),
        tiene_moto: Boolean(w.tiene_moto),
        poblacion: w.poblacion || '',
        zona_operativa: w.zona_operativa || 'BCN_METRO',
        horas_hoy: Math.round(horasHoy * 10) / 10,
        horas_semana: 0,
        cae_semaforo: caeSem,
        score,
        breakdown: { disponibilidad: pDisp, zona: pZona, cae: pCae, categoria: pCat, equidad_historial: 5 },
        warnings: warns,
        block_reasons: blocks,
        is_blocked: blocks.length > 0,
      };
      if (blocks.length) blocked.push(item);
      else recommended.push(item);
    });

    recommended.sort((a, b) => b.score - a.score || a.horas_hoy - b.horas_hoy);
    return { ok: true, uncovered: unc, recommended, blocked };
  }

  function handleLocalApi(path, options = {}) {
    const db = getLocalDB();
    const method = (options.method || 'GET').toUpperCase();
    const body = options.body ? JSON.parse(options.body) : {};
    const [cleanPath, qs] = path.split('?');
    const params = new URLSearchParams(qs || '');

    if (cleanPath === '/dashboard') {
      const f = params.get('fecha') || state.fecha;
      const dayU = db.uncovered.filter((u) => u.fecha === f);
      const vacToday = new Set(db.absences.filter((a) => a.tipo === 'VACACIONES' && a.fecha_inicio <= f && a.fecha_fin >= f).map((a) => a.worker_id));
      const hUnc = dayU.filter((u) => ['ASIGNADO', 'CUBIERTO'].includes(u.estado)).reduce((s, x) => s + Number(x.horas || 0), 0);
      const daySp = db.special.filter((s) => s.fecha === f && s.estado !== 'CANCELADO');
      const hSp = daySp.reduce((s, x) => s + Number(x.horas || 0), 0);
      return {
        ok: true,
        fecha: f,
        kpis: {
          pendientes_hoy: dayU.filter((u) => ['PENDIENTE', 'EN_BUSQUEDA'].includes(u.estado)).length,
          asignados_hoy: dayU.filter((u) => u.estado === 'ASIGNADO').length,
          cubiertos_hoy: dayU.filter((u) => u.estado === 'CUBIERTO').length,
          brigadas_programadas_hoy: daySp.length,
          trabajadores_disponibles: Math.max(0, db.workers.filter((w) => w.estado === 'ACTIVO').length - vacToday.size),
          trabajadores_baja: db.workers.filter((w) => w.estado === 'BAJA_IT').length,
          trabajadores_vacaciones: vacToday.size + db.workers.filter((w) => w.estado === 'VACACIONES').length,
          visitas_medicas_hoy: db.medical.filter((m) => m.fecha === f).length,
          horas_asignadas_hoy: Math.round((hUnc + hSp) * 10) / 10,
          servicios_sin_asignar: dayU.filter((u) => u.estado === 'PENDIENTE' && !u.assigned_worker_id).length,
          cae_bloqueados: db.cae.filter((c) => c.semaforo === 'ROJO').length,
          cae_pendientes: db.cae.filter((c) => c.semaforo === 'AMARILLO').length,
        },
        meta: { total_historico_descubiertos: db.total_historico || db.uncovered.length },
      };
    }

    if (cleanPath === '/uncovered' && method === 'GET') {
      let items = [...db.uncovered];
      const f = params.get('fecha');
      const fd = params.get('fecha_desde');
      const fh = params.get('fecha_hasta');
      const est = params.get('estado');
      const prio = params.get('prioridad');
      const q = norm(params.get('q'));
      if (f) items = items.filter((u) => u.fecha === f);
      if (fd) items = items.filter((u) => u.fecha >= fd);
      if (fh) items = items.filter((u) => u.fecha <= fh);
      if (est && est !== 'TODOS') items = items.filter((u) => u.estado === est);
      if (prio && prio !== 'TODAS') items = items.filter((u) => u.prioridad === prio);
      if (q) {
        items = items.filter(
          (u) =>
            norm(u.cliente).includes(q) ||
            norm(u.assigned_worker_name).includes(q) ||
            norm(u.trabajador_texto).includes(q) ||
            norm(u.observaciones).includes(q)
        );
      }
      if (fd && fh) {
        items.sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)) || String(a.assigned_worker_name || a.trabajador_texto || 'ZZZ').localeCompare(String(b.assigned_worker_name || b.trabajador_texto || 'ZZZ')) || String(a.hora_inicio || '').localeCompare(String(b.hora_inicio || '')));
      } else {
        const order = { PENDIENTE: 1, EN_BUSQUEDA: 2, ASIGNADO: 3, CUBIERTO: 4, CANCELADO: 5 };
        items.sort((a, b) => (order[a.estado] || 9) - (order[b.estado] || 9) || String(b.fecha).localeCompare(String(a.fecha)));
      }
      return { ok: true, count: items.length, items: items.slice(0, 500) };
    }

    if (cleanPath === '/uncovered' && method === 'POST') {
      const id = nextId(db.uncovered);
      const hrs = body.horas != null ? Number(body.horas) : calcHours(body.hora_inicio, body.hora_fin);
      const item = {
        id,
        code: `DSC-${String(body.fecha || state.fecha).replace(/-/g, '')}-${String(id).padStart(5, '0')}`,
        fecha: (body.fecha || state.fecha).slice(0, 10),
        cliente: body.cliente || 'SIN CLIENTE',
        centro: body.centro || '',
        zona_operativa: body.zona_operativa || 'BCN_METRO',
        motivo: (body.motivo || 'OTRO').toUpperCase(),
        hora_inicio: body.hora_inicio || '08:00',
        hora_fin: body.hora_fin || '14:00',
        horas: hrs,
        prioridad: (body.prioridad || 'MEDIA').toUpperCase(),
        requiere_cae: Number(body.requiere_cae || 0),
        requiere_vehiculo: Number(body.requiere_vehiculo || 0),
        estado: (body.estado || 'PENDIENTE').toUpperCase(),
        observaciones: body.observaciones || '',
        obs_color: '',
        trabajador_texto: '',
        assigned_worker_id: null,
        assigned_worker_name: null,
      };
      db.uncovered.unshift(item);
      db.total_historico = (db.total_historico || 0) + 1;
      addLocalAudit(db, 'CREATE_UNCOVERED', id, `Creado ${item.code} · ${item.cliente}`);
      saveLocalDB(db);
      return { ok: true, item };
    }

    const mUnc = cleanPath.match(/^\/uncovered\/(\d+)$/);
    if (mUnc) {
      const id = Number(mUnc[1]);
      const idx = db.uncovered.findIndex((u) => u.id === id);
      if (idx === -1) throw new Error('Fila no encontrada');
      if (method === 'DELETE') {
        const rem = db.uncovered.splice(idx, 1)[0];
        addLocalAudit(db, 'DELETE_UNCOVERED', id, `Eliminado ${rem.cliente}`);
        saveLocalDB(db);
        return { ok: true };
      }
      if (method === 'PATCH') {
        const u = db.uncovered[idx];
        Object.assign(u, body);
        if (body.hora_inicio !== undefined || body.hora_fin !== undefined) {
          u.horas = calcHours(u.hora_inicio, u.hora_fin);
        }
        if (body.trabajador_texto !== undefined) {
          const tn = norm(body.trabajador_texto);
          if (!tn || tn === 'DESCUBIERTO') {
            u.estado = 'PENDIENTE';
            u.trabajador_texto = '';
            u.assigned_worker_id = null;
            u.assigned_worker_name = null;
          } else {
            u.estado = tn.includes('PARA EL') ? 'ASIGNADO' : 'CUBIERTO';
            const matchW = db.workers.find((w) => norm(w.nombre) === tn || norm(w.nombre).startsWith(tn));
            if (matchW) {
              u.assigned_worker_id = matchW.id;
              u.assigned_worker_name = matchW.nombre;
            }
          }
        }
        addLocalAudit(db, 'UPDATE_UNCOVERED', id, `Editado ${u.cliente} (${u.estado})`);
        saveLocalDB(db);
        return { ok: true, item: u };
      }
    }

    const mRec = cleanPath.match(/^\/recommend\/(\d+)$/);
    if (mRec) {
      const u = db.uncovered.find((x) => x.id === Number(mRec[1]));
      if (!u) throw new Error('Descubierto no encontrado');
      return localRecommend(db, u);
    }

    if (cleanPath === '/assignments' && method === 'GET') {
      const items = db.uncovered
        .filter((u) => u.assigned_worker_name || u.trabajador_texto)
        .slice(0, 120)
        .map((u) => ({
          id: u.active_assignment_id || u.id,
          uncovered_id: u.id,
          worker_id: u.assigned_worker_id || 0,
          code: u.code,
          fecha: u.fecha,
          cliente: u.cliente,
          hora_inicio: u.hora_inicio,
          hora_fin: u.hora_fin,
          horas: u.horas,
          worker_name: u.assigned_worker_name || u.trabajador_texto,
          worker_phone: u.assigned_worker_phone || '',
          worker_categoria: u.assigned_worker_categoria || 'BRIGADA',
          estado_asignacion: u.estado === 'CUBIERTO' ? 'ACEPTADO' : 'ENVIADO_WA',
          assigned_by_name: currentUserName(),
          assigned_at: u.updated_at || u.fecha,
        }));
      return { ok: true, items };
    }

    if (cleanPath === '/assignments' && method === 'POST') {
      const u = db.uncovered.find((x) => x.id === Number(body.uncovered_id));
      const w = db.workers.find((x) => x.id === Number(body.worker_id));
      if (!u || !w) throw new Error('Datos inválidos');
      u.assigned_worker_id = w.id;
      u.assigned_worker_name = w.nombre;
      u.assigned_worker_phone = w.telefono || '';
      u.trabajador_texto = w.nombre.toUpperCase();
      u.estado = body.mark_covered ? 'CUBIERTO' : 'ASIGNADO';
      u.estado_asignacion = body.mark_covered ? 'ACEPTADO' : 'ENVIADO_WA';
      u.active_assignment_id = u.id;
      const msg = buildServiceWaMsg(u);
      addLocalAudit(db, 'ASSIGN_WORKER', u.id, `Asignado ${w.nombre} a ${u.cliente}`);
      saveLocalDB(db);
      return {
        ok: true,
        assignment_id: u.id,
        uncovered_estado: u.estado,
        whatsapp: body.send_whatsapp ? { telefono: w.telefono || '', mensaje: msg, wa_link: buildWaLink(w.telefono, msg) } : null,
      };
    }

    const mResp = cleanPath.match(/^\/assignments\/(\d+)\/respond$/);
    if (mResp) {
      const u = db.uncovered.find((x) => x.active_assignment_id === Number(mResp[1]) || x.id === Number(mResp[1]));
      if (u) {
        if (body.respuesta === 'ACEPTADO') {
          u.estado = 'CUBIERTO';
          u.estado_asignacion = 'ACEPTADO';
        } else {
          u.estado = 'PENDIENTE';
          u.assigned_worker_id = null;
          u.assigned_worker_name = null;
          u.trabajador_texto = '';
        }
        saveLocalDB(db);
      }
      return { ok: true };
    }

    if (cleanPath === '/whatsapp/send') {
      const w = db.workers.find((x) => x.id === Number(body.worker_id));
      const u = db.uncovered.find((x) => x.active_assignment_id === Number(body.assignment_id) || x.id === Number(body.assignment_id));
      const msg = body.custom_message || (u ? buildServiceWaMsg(u) : 'Servicio asignado desde Brigadas BCN');
      return { ok: true, telefono: w?.telefono || '', mensaje: msg, wa_link: buildWaLink(w?.telefono, msg) };
    }

    if (cleanPath === '/calendar') {
      const s = params.get('start'), e = params.get('end');
      return {
        ok: true,
        start: s,
        end: e,
        workers: db.workers,
        uncovered: db.uncovered.filter((u) => u.fecha >= s && u.fecha <= e && u.estado !== 'CANCELADO'),
        specials: db.special.filter((x) => x.fecha >= s && x.fecha <= e),
        absences: db.absences.filter((a) => a.fecha_inicio <= e && a.fecha_fin >= s),
        medical: db.medical.filter((m) => m.fecha >= s && m.fecha <= e),
      };
    }

    if (cleanPath === '/workers' && method === 'GET') return { ok: true, items: db.workers };
    if (cleanPath === '/workers' && method === 'POST') {
      const item = { id: nextId(db.workers), ...body, nombre_normalizado: norm(body.nombre) };
      db.workers.push(item);
      saveLocalDB(db);
      return { ok: true, item };
    }
    const mW = cleanPath.match(/^\/workers\/(\d+)$/);
    if (mW && method === 'PATCH') {
      const w = db.workers.find((x) => x.id === Number(mW[1]));
      if (w) Object.assign(w, body);
      saveLocalDB(db);
      return { ok: true, item: w };
    }

    if (cleanPath === '/absences' && method === 'GET') {
      const items = db.absences.map((a) => ({
        ...a,
        conflicts_count: db.uncovered.filter(
          (u) => u.assigned_worker_id === a.worker_id && u.fecha >= a.fecha_inicio && u.fecha <= a.fecha_fin
        ).length,
      }));
      return { ok: true, items };
    }
    if (cleanPath === '/absences' && method === 'POST') {
      const w = db.workers.find((x) => x.id === Number(body.worker_id));
      const item = { id: nextId(db.absences), ...body, worker_name: w?.nombre || '', worker_categoria: w?.categoria || '' };
      db.absences.unshift(item);
      const conflicts = db.uncovered.filter((u) => u.assigned_worker_id === item.worker_id && u.fecha >= item.fecha_inicio && u.fecha <= item.fecha_fin);
      saveLocalDB(db);
      return { ok: true, id: item.id, conflicts: { total: conflicts.length } };
    }
    const mAbDel = cleanPath.match(/^\/absences\/(\d+)$/);
    if (mAbDel && method === 'DELETE') {
      db.absences = db.absences.filter((x) => x.id !== Number(mAbDel[1]));
      saveLocalDB(db);
      return { ok: true };
    }

    if (cleanPath === '/medical' && method === 'GET') return { ok: true, items: db.medical };
    if (cleanPath === '/medical' && method === 'POST') {
      const w = db.workers.find((x) => x.id === Number(body.worker_id));
      db.medical.unshift({ id: nextId(db.medical), ...body, worker_name: w?.nombre || '' });
      saveLocalDB(db);
      return { ok: true };
    }
    const mMedDel = cleanPath.match(/^\/medical\/(\d+)$/);
    if (mMedDel && method === 'DELETE') {
      db.medical = db.medical.filter((x) => x.id !== Number(mMedDel[1]));
      saveLocalDB(db);
      return { ok: true };
    }

    if (cleanPath === '/special' && method === 'GET') return { ok: true, items: db.special };
    if (cleanPath === '/special' && method === 'POST') {
      const w = db.workers.find((x) => x.id === Number(body.responsable_id));
      db.special.unshift({ id: nextId(db.special), ...body, horas: calcHours(body.hora_inicio, body.hora_fin), responsable_name: w?.nombre || '', operarios_names: w?.nombre || '', estado: 'PROGRAMADO' });
      saveLocalDB(db);
      return { ok: true };
    }
    const mSp = cleanPath.match(/^\/special\/(\d+)$/);
    if (mSp) {
      if (method === 'PATCH') {
        const s = db.special.find((x) => x.id === Number(mSp[1]));
        if (s) Object.assign(s, body);
      } else if (method === 'DELETE') {
        db.special = db.special.filter((x) => x.id !== Number(mSp[1]));
      }
      saveLocalDB(db);
      return { ok: true };
    }

    if (cleanPath === '/recurrences') return { ok: true, items: db.recurrences };
    if (cleanPath === '/cae' && method === 'GET') {
      const f = params.get('semaforo');
      return { ok: true, items: f && f !== 'TODOS' ? db.cae.filter((c) => c.semaforo === f) : db.cae };
    }
    if (cleanPath === '/cae' && method === 'POST') {
      const w = db.workers.find((x) => x.id === Number(body.worker_id));
      const vals = [body.formacion_ok, body.accesos_ok, body.revision_medica_ok, body.documentacion_ok];
      const semaforo = vals.some((v) => ['BLOQUEADO', 'CADUCADO'].includes(v)) ? 'ROJO' : vals.every((v) => v === 'OK') ? 'VERDE' : 'AMARILLO';
      const idx = db.cae.findIndex((c) => c.worker_id === Number(body.worker_id) && norm(c.cliente) === norm(body.cliente));
      const rec = { id: idx >= 0 ? db.cae[idx].id : nextId(db.cae), ...body, semaforo, worker_name: w?.nombre || '' };
      if (idx >= 0) db.cae[idx] = rec;
      else db.cae.unshift(rec);
      saveLocalDB(db);
      return { ok: true, semaforo };
    }

    if (cleanPath === '/reports') {
      const byMes = {}, byCli = {}, byTrab = {}, byEsp = {};
      db.uncovered.forEach((u) => {
        const m = String(u.fecha).slice(0, 7);
        byMes[m] = byMes[m] || { mes: m, total: 0, cubiertos: 0, pendientes: 0, horas: 0 };
        byMes[m].total++;
        if (u.estado === 'CUBIERTO') byMes[m].cubiertos++;
        if (u.estado === 'PENDIENTE') byMes[m].pendientes++;
        byMes[m].horas = Math.round((byMes[m].horas + Number(u.horas || 0)) * 10) / 10;

        byCli[u.cliente] = byCli[u.cliente] || { cliente: u.cliente, total: 0, cubiertos: 0, horas: 0 };
        byCli[u.cliente].total++;
        if (u.estado === 'CUBIERTO') byCli[u.cliente].cubiertos++;
        byCli[u.cliente].horas = Math.round((byCli[u.cliente].horas + Number(u.horas || 0)) * 10) / 10;

        const tn = u.assigned_worker_name || u.trabajador_texto;
        if (tn && norm(tn) !== 'DESCUBIERTO') {
          byTrab[tn] = byTrab[tn] || { nombre: tn, categoria: u.assigned_worker_categoria || 'BRIGADA', coberturas: 0, horas: 0 };
          byTrab[tn].coberturas++;
          byTrab[tn].horas = Math.round((byTrab[tn].horas + Number(u.horas || 0)) * 10) / 10;
        }
      });
      db.special.forEach((s) => {
        byEsp[s.tipo_trabajo] = byEsp[s.tipo_trabajo] || { tipo_trabajo: s.tipo_trabajo, total: 0, realizados: 0, horas: 0 };
        byEsp[s.tipo_trabajo].total++;
        if (s.estado === 'REALIZADO') byEsp[s.tipo_trabajo].realizados++;
        byEsp[s.tipo_trabajo].horas = Math.round((byEsp[s.tipo_trabajo].horas + Number(s.horas || 0)) * 10) / 10;
      });
      return {
        ok: true,
        descubiertos_por_mes: Object.values(byMes).sort((a, b) => a.mes.localeCompare(b.mes)),
        descubiertos_por_cliente: Object.values(byCli).sort((a, b) => b.total - a.total).slice(0, 15),
        coberturas_por_trabajador: Object.values(byTrab).sort((a, b) => b.coberturas - a.coberturas).slice(0, 20),
        servicios_especiales: Object.values(byEsp),
      };
    }

    if (cleanPath === '/audit') return { ok: true, items: db.audit };
    if (cleanPath === '/catalog/services') {
      const seen = new Set();
      const items = [];
      db.uncovered.forEach((u) => {
        if (u.cliente && !seen.has(u.cliente)) {
          seen.add(u.cliente);
          items.push({ cliente: u.cliente, centro: u.centro || '' });
        }
      });
      return { ok: true, items };
    }
    if (cleanPath === '/morning-brief') {
      const f = params.get('fecha') || state.fecha;
      const d = handleLocalApi(`/dashboard?fecha=${f}`);
      const k = d.kpis;
      const pend = db.uncovered.filter((u) => u.fecha === f && ['PENDIENTE', 'EN_BUSQUEDA'].includes(u.estado));
      const lines = [
        `📊 *PARTE OPERATIVO BRIGADAS BCN — ${fmtDateES(f)}*`,
        '────────────────────────────',
        `🔴 Pendientes: ${k.pendientes_hoy}  |  🟡 Asignados: ${k.asignados_hoy}  |  🟢 Cubiertos: ${k.cubiertos_hoy}`,
        `🔵 Brigadas hoy: ${k.brigadas_programadas_hoy}  |  ⏱️ Horas asignadas: ${k.horas_asignadas_hoy} h`,
        `👷 Disponibles: ${k.trabajadores_disponibles}  |  🏥 Bajas IT: ${k.trabajadores_baja}  |  🏖️ Vacaciones: ${k.trabajadores_vacaciones}`,
      ];
      if (pend.length) {
        lines.push('\n🚨 *DESCUBIERTOS PENDIENTES:*');
        pend.forEach((p) => lines.push(`• ${p.cliente} (${p.hora_inicio}-${p.hora_fin})`));
      }
      return { ok: true, fecha: f, text: lines.join('\n') };
    }

    return { ok: true, items: [] };
  }

  // --------------------------------------------------------------------------
  // ADAPTADOR SUPABASE CLOUD TIEMPO REAL (GRATIS · MULTIUSUARIO DESDE INTERNET)
  // --------------------------------------------------------------------------

  function getCloudConfig() {
    const cfg = window.BRIGADAS_CLOUD_CONFIG || {};
    if (cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY) {
      return { url: cfg.SUPABASE_URL.replace(/\/$/, ''), key: cfg.SUPABASE_ANON_KEY.trim(), pollMs: (cfg.POLL_SECONDS || 6) * 1000 };
    }
    return null;
  }

  async function supaFetch(table, method = 'GET', body = null, query = '', prefer = '') {
    const cfg = getCloudConfig();
    const headers = {
      apikey: cfg.key,
      'Content-Type': 'application/json',
    };
    if (cfg.key.startsWith('eyJ')) {
      headers.Authorization = `Bearer ${cfg.key}`;
    }
    if (prefer) headers.Prefer = prefer;
    const res = await fetch(`${cfg.url}/rest/v1/${table}${query ? `?${query}` : ''}`, {
      method,
      headers,
      cache: 'no-store',
      body: body != null ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`Supabase ${res.status}`);
    const txt = await res.text();
    return txt ? JSON.parse(txt) : [];
  }

  async function handleCloudApi(path, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const body = options.body ? JSON.parse(options.body) : {};
    const [cleanPath, qs] = path.split('?');
    const params = new URLSearchParams(qs || '');

    if (cleanPath === '/uncovered' && method === 'GET') {
      const hasRange = Boolean(params.get('fecha') || params.get('fecha_desde') || params.get('fecha_hasta'));
      const q = [hasRange ? 'order=fecha.asc,code.asc,id.asc' : 'order=fecha.desc,code.desc,id.desc', 'limit=1000'];
      if (params.get('fecha')) q.push(`fecha=eq.${encodeURIComponent(params.get('fecha'))}`);
      if (params.get('fecha_desde')) q.push(`fecha=gte.${encodeURIComponent(params.get('fecha_desde'))}`);
      if (params.get('fecha_hasta')) q.push(`fecha=lte.${encodeURIComponent(params.get('fecha_hasta'))}`);
      if (params.get('estado') && params.get('estado') !== 'TODOS') q.push(`estado=eq.${encodeURIComponent(params.get('estado'))}`);
      const rawQ = String(params.get('q') || '').trim();
      if (rawQ) {
        const safeQ = encodeURIComponent(`*${rawQ.replace(/[(),*]/g, '')}*`);
        q.push(`or=(cliente.ilike.${safeQ},trabajador_texto.ilike.${safeQ},assigned_worker_name.ilike.${safeQ},observaciones.ilike.${safeQ})`);
      }
      const items = await supaFetch('brigada_uncovered', 'GET', null, q.join('&'));
      return { ok: true, count: items.length, items };
    }

    if (cleanPath === '/uncovered' && method === 'POST') {
      const hrs = body.horas != null ? Number(body.horas) : calcHours(body.hora_inicio, body.hora_fin);
      const code = `DSC-${String(body.fecha || state.fecha).replace(/-/g, '')}-${Date.now().toString().slice(-5)}`;
      const rec = {
        code,
        fecha: (body.fecha || state.fecha).slice(0, 10),
        cliente: body.cliente || 'SIN CLIENTE',
        centro: body.centro || '',
        zona_operativa: body.zona_operativa || 'BCN_METRO',
        motivo: (body.motivo || 'OTRO').toUpperCase(),
        hora_inicio: body.hora_inicio || '08:00',
        hora_fin: body.hora_fin || '14:00',
        horas: hrs,
        prioridad: (body.prioridad || 'MEDIA').toUpperCase(),
        estado: (body.estado || 'PENDIENTE').toUpperCase(),
        observaciones: body.observaciones || '',
        updated_by_name: currentUserName(),
      };
      const rows = await supaFetch('brigada_uncovered', 'POST', rec, '', 'return=representation');
      supaFetch('brigada_audit', 'POST', { actor: currentUserName(), action: 'CREATE_UNCOVERED', entity_id: String(rows[0]?.id || ''), details: `${rec.cliente} (${rec.fecha})` }).catch(() => {});
      return { ok: true, item: rows[0] || rec };
    }

    const mUnc = cleanPath.match(/^\/uncovered\/(\d+)$/);
    if (mUnc) {
      const id = Number(mUnc[1]);
      if (method === 'DELETE') {
        await supaFetch('brigada_uncovered', 'DELETE', null, `id=eq.${id}`);
        return { ok: true };
      }
      if (method === 'PATCH') {
        const patch = { ...body, updated_by_name: currentUserName(), updated_at: new Date().toISOString() };
        delete patch.estado_manual;
        if (patch.hora_inicio !== undefined || patch.hora_fin !== undefined) {
          const cur = state.uncovered.find((x) => x.id === id) || {};
          patch.horas = calcHours(patch.hora_inicio ?? cur.hora_inicio, patch.hora_fin ?? cur.hora_fin);
        }
        if (patch.trabajador_texto !== undefined) {
          const tn = norm(patch.trabajador_texto);
          if (!tn || tn === 'DESCUBIERTO') {
            patch.estado = 'PENDIENTE';
            patch.trabajador_texto = '';
            patch.assigned_worker_name = '';
            patch.row_color = 'red';
          } else {
            patch.estado = tn.includes('PARA EL') ? 'ASIGNADO' : 'CUBIERTO';
            patch.assigned_worker_name = patch.trabajador_texto;
            patch.row_color = tn.includes('PARA EL') ? 'yellow' : 'green';
          }
        }
        const rows = await supaFetch('brigada_uncovered', 'PATCH', patch, `id=eq.${id}`, 'return=representation');
        return { ok: true, item: rows[0] || patch };
      }
    }

    if (cleanPath === '/workers' && method === 'GET') {
      const items = await supaFetch('brigada_workers', 'GET', null, 'order=categoria.asc,nombre.asc');
      return { ok: true, items };
    }
    if (cleanPath === '/workers' && method === 'POST') {
      const rows = await supaFetch('brigada_workers', 'POST', { ...body, nombre_normalizado: norm(body.nombre) }, '', 'return=representation');
      return { ok: true, item: rows[0] };
    }
    const mW = cleanPath.match(/^\/workers\/(\d+)$/);
    if (mW && method === 'PATCH') {
      const rows = await supaFetch('brigada_workers', 'PATCH', body, `id=eq.${mW[1]}`, 'return=representation');
      return { ok: true, item: rows[0] };
    }

    if (cleanPath === '/absences' && method === 'GET') {
      const items = await supaFetch('brigada_absences', 'GET', null, 'order=fecha_inicio.asc');
      return { ok: true, items: items || [] };
    }
    if (cleanPath === '/absences' && method === 'POST') {
      const w = (state.workers || []).find((x) => Number(x.id) === Number(body.worker_id));
      const payload = {
        worker_name: w?.nombre || body.worker_name || '',
        worker_categoria: w?.categoria || 'BRIGADA',
        tipo: body.tipo || 'VACACIONES',
        fecha_inicio: body.fecha_inicio,
        fecha_fin: body.fecha_fin || body.fecha_inicio,
        estado: body.estado || 'APROBADA',
        observaciones: body.observaciones || '',
      };
      const rows = await supaFetch('brigada_absences', 'POST', payload, '', 'return=representation');
      return { ok: true, id: rows[0]?.id, item: rows[0] };
    }
    const mAb = cleanPath.match(/^\/absences\/(\d+)$/);
    if (mAb && method === 'DELETE') {
      await supaFetch('brigada_absences', 'DELETE', null, `id=eq.${mAb[1]}`);
      return { ok: true };
    }

    if (cleanPath === '/dashboard') {
      const f = params.get('fecha') || state.fecha;
      const [dayU, wk] = await Promise.all([
        supaFetch('brigada_uncovered', 'GET', null, `fecha=eq.${encodeURIComponent(f)}`),
        state.workers.length ? Promise.resolve(state.workers) : supaFetch('brigada_workers', 'GET', null, 'select=id,estado'),
      ]);
      const hUnc = dayU.filter((u) => ['ASIGNADO', 'CUBIERTO'].includes(u.estado)).reduce((s, x) => s + Number(x.horas || 0), 0);
      return {
        ok: true,
        fecha: f,
        kpis: {
          pendientes_hoy: dayU.filter((u) => ['PENDIENTE', 'EN_BUSQUEDA'].includes(u.estado)).length,
          asignados_hoy: dayU.filter((u) => u.estado === 'ASIGNADO').length,
          cubiertos_hoy: dayU.filter((u) => u.estado === 'CUBIERTO').length,
          brigadas_programadas_hoy: 0,
          trabajadores_disponibles: wk.filter((w) => w.estado === 'ACTIVO').length,
          trabajadores_baja: wk.filter((w) => w.estado === 'BAJA_IT').length,
          trabajadores_vacaciones: wk.filter((w) => w.estado === 'VACACIONES').length,
          visitas_medicas_hoy: 0,
          horas_asignadas_hoy: Math.round(hUnc * 10) / 10,
          servicios_sin_asignar: dayU.filter((u) => u.estado === 'PENDIENTE').length,
        },
        meta: { total_historico_descubiertos: dayU.length },
      };
    }

    // Para vistas secundarias (recomendador, informes, calendario, etc.) reutilizamos la lógica local enriquecida
    return handleLocalApi(path, options);
  }

  // --------------------------------------------------------------------------
  // CAPA API UNIFICADA (SUPABASE CLOUD ↔ LIVE SQLITE ↔ MOTOR LOCAL PRO)
  // --------------------------------------------------------------------------

  function shouldUseLocalDirectly() {
    if (state.backendMode === 'local') return true;
    if (window.SifuCloudRBAC && window.SifuCloudRBAC.isOnlineStaticHost()) return true;
    const tok = sessionStorage.getItem('sifu_rbac_access_token') || '';
    if (!tok || tok.startsWith('cloud_') || tok.startsWith('gh_')) return true;
    return false;
  }

  async function api(path, options = {}) {
    if (getCloudConfig()) {
      try {
        state.backendMode = 'cloud';
        return await handleCloudApi(path, options);
      } catch (cloudErr) {
        console.warn('[Brigadas Cloud fallback]', cloudErr.message);
      }
    }
    if (shouldUseLocalDirectly()) {
      state.backendMode = 'local';
      return handleLocalApi(path, options);
    }

    try {
      const tok = sessionStorage.getItem('sifu_rbac_access_token') || '';
      const fetchOpts = {
        ...options,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}`, ...(options.headers || {}) },
      };
      if (window.location.origin === API_ORIGIN) fetchOpts.credentials = 'include';
      const res = await fetch(API_BASE + path, fetchOpts);
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        // Fallback automático sin bloquear al usuario (ej. token cloud en servidor local)
        state.backendMode = 'local';
        return handleLocalApi(path, options);
      }
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.detail || `Error HTTP ${res.status}`);
      }
      state.backendMode = 'live';
      return await res.json();
    } catch (err) {
      // Error de red -> trabajar al 100% con Motor Local Pro
      state.backendMode = 'local';
      return handleLocalApi(path, options);
    }
  }

  // --------------------------------------------------------------------------
  // CARGA DE DATOS POR SECCIÓN
  // --------------------------------------------------------------------------

  function getWeekDays(refIso) {
    const d = new Date((refIso || state.fecha).slice(0, 10) + 'T00:00:00');
    const diffToMon = d.getDay() === 0 ? -6 : 1 - d.getDay();
    const mon = new Date(d.getFullYear(), d.getMonth(), d.getDate() + diffToMon);
    const days = [];
    for (let i = 0; i < 7; i++) {
      const cur = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + i);
      days.push(toLocalIso(cur));
    }
    return days;
  }

  /**
   * Devuelve los días mostrados en la vista semanal de la Hoja Diaria.
   * Si estamos viendo la semana actual y hoy es viernes/fin de semana (el siguiente día hábil cae en la semana siguiente),
   * añade ese siguiente día hábil (Lunes) al final para que aparezca desplegado y listo para trabajar.
   */
  function getDisplayWeekDays(refIso) {
    const days = getWeekDays(refIso);
    const todayIso = toLocalIso(new Date());
    const nextBizIso = getNextBusinessDayIso();
    if (days.includes(todayIso) && !days.includes(nextBizIso)) {
      days.push(nextBizIso);
    }
    return days;
  }

  async function loadDashboardAndUncovered() {
    const qParams = new URLSearchParams();
    if (state.dateScope === 'day') {
      qParams.set('fecha', state.fecha);
    } else if (state.dateScope === 'week') {
      const days = getDisplayWeekDays(state.fecha);
      qParams.set('fecha_desde', days[0]);
      qParams.set('fecha_hasta', days[days.length - 1]);
    } else if (state.dateScope === 'all_recent' && state.histMonth) {
      const [yy, mm] = state.histMonth.split('-').map(Number);
      const lastDay = new Date(yy, mm, 0).getDate();
      qParams.set('fecha_desde', `${state.histMonth}-01`);
      qParams.set('fecha_hasta', `${state.histMonth}-${String(lastDay).padStart(2, '0')}`);
    }
    if (state.filters.estado !== 'TODOS') qParams.set('estado', state.filters.estado);
    if (state.filters.prioridad !== 'TODAS') qParams.set('prioridad', state.filters.prioridad);
    if (state.filters.q && state.dateScope === 'all_recent') qParams.set('q', state.filters.q);
    qParams.set('limit', '1000');

    const reqs = [
      api(`/dashboard?fecha=${encodeURIComponent(state.fecha)}`),
      api(`/uncovered?${qParams.toString()}`),
    ];
    if (state.workers.length === 0) reqs.push(api('/workers'));
    const results = await Promise.all(reqs);
    state.dashboard = results[0];
    state.uncovered = results[1].items || [];
    if (results[2]) state.workers = results[2].items || [];
    state.lastLiveHash = JSON.stringify(
      state.uncovered.map((u) => [u.id, u.fecha, u.cliente, u.trabajador_texto, u.assigned_worker_name, u.hora_inicio, u.hora_fin, u.estado, u.row_color, u.obs_color, u.observaciones])
    );
    state.lastLiveTime = new Date().toTimeString().slice(0, 8);
  }

  async function loadCurrentTabData() {
    try {
      if (state.activeTab === 'dashboard') {
        const [, abRes] = await Promise.all([
          loadDashboardAndUncovered(),
          api('/absences').catch(() => null),
        ]);
        if (abRes && Array.isArray(abRes.items) && abRes.items.length) {
          state.absences = abRes.items;
        }
        if (state.selectedUncoveredId) {
          try {
            state.recommendations = await api(`/recommend/${state.selectedUncoveredId}`);
          } catch (_) {
            state.selectedUncoveredId = null;
            state.recommendations = null;
          }
        }
      } else if (state.activeTab === 'assignments') {
        const res = await api('/assignments?limit=150');
        state.assignments = res.items || [];
      } else if (state.activeTab === 'calendar') {
        const { start, end } = getCalendarRange();
        state.calendarData = await api(`/calendar?start=${start}&end=${end}`);
      } else if (state.activeTab === 'workers') {
        const [wk, cae] = await Promise.all([api('/workers'), api('/cae')]);
        state.workers = wk.items || [];
        state.cae = cae.items || [];
      } else if (state.activeTab === 'absences') {
        const [ab, wk] = await Promise.all([api('/absences'), api('/workers')]);
        state.absences = ab.items || [];
        state.workers = wk.items || [];
      } else if (state.activeTab === 'medical') {
        const [med, wk] = await Promise.all([api('/medical'), api('/workers')]);
        state.medical = med.items || [];
        state.workers = wk.items || [];
      } else if (state.activeTab === 'special') {
        const [sp, rec, wk] = await Promise.all([api('/special'), api('/recurrences'), api('/workers')]);
        state.special = sp.items || [];
        state.recurrences = rec.items || [];
        state.workers = wk.items || [];
      } else if (state.activeTab === 'cae') {
        const [cae, wk] = await Promise.all([api(`/cae?semaforo=${encodeURIComponent(state.caeFilter)}`), api('/workers')]);
        state.cae = cae.items || [];
        state.workers = wk.items || [];
      } else if (state.activeTab === 'reports') {
        const [rep, aud] = await Promise.all([api('/reports'), api('/audit?limit=100')]);
        state.reports = rep;
        state.audit = aud.items || [];
      }
      render();
    } catch (err) {
      toast(err.message, true);
    }
  }

  function getCalendarRange() {
    if (state.calendarMode === 'day') return { start: state.fecha, end: state.fecha, days: [state.fecha] };
    const days = getWeekDays(state.fecha);
    return { start: days[0], end: days[6], days };
  }

  // --------------------------------------------------------------------------
  // RENDERIZADO PRINCIPAL
  // --------------------------------------------------------------------------

  function patchCopilotPanel() {
    const panel = document.getElementById('bbcn-copilot-panel');
    if (panel) {
      panel.outerHTML = renderCopilotPanel();
      return true;
    }
    return false;
  }

  function patchExcelBody() {
    const tbody = document.getElementById('bbcn-excel-tbody');
    if (!tbody || state.activeTab !== 'dashboard' || state.weekLayout === 'board_7d') return false;
    tbody.innerHTML = buildExcelTbodyHtml();
    return true;
  }

  function render() {
    if (!state.container) return;
    saveUiState();
    const d = state.dashboard;
    const totalHist = d?.meta?.total_historico_descubiertos ?? state.uncovered.length;
    const liveClock = state.lastLiveTime ? ` ${state.lastLiveTime}` : '';
    const modeBadge =
      state.backendMode === 'cloud'
        ? `<span id="bbcn-live-badge" class="bbcn-badge b-green bbcn-live-compact" title="Nube Tiempo Real · Histórico: ${totalHist} registros">☁️${liveClock || ' Live'}</span>`
        : state.backendMode === 'live'
        ? `<span id="bbcn-live-badge" class="bbcn-badge b-green bbcn-live-compact" title="SQLite Live · Histórico: ${totalHist} registros">🟢${liveClock || ' Live'}</span>`
        : `<span id="bbcn-live-badge" class="bbcn-badge b-amber bbcn-live-compact" title="Guardado automático local + datos reales del Excel · Histórico: ${totalHist} registros">⚡ Pro</span>`;

    state.container.innerHTML = `
      <div class="bbcn-root">
        <div class="bbcn-unified-menu">
          <div class="bbcn-um-top">
            <div class="bbcn-um-brand">
              <button class="bbcn-btn bbcn-btn-xs bbcn-btn-ghost" onclick="document.getElementById('ent-btn-toggle-sidebar')?.click()" title="Mostrar / Ocultar menú lateral">☰</button>
              <span class="bbcn-um-title" title="Despacho Diario de Faena, Descubiertos, Emergencias, Brigadas & CAE · Histórico: ${totalHist} registros">🛠️ BRIGADAS BCN</span>
              ${modeBadge}
            </div>

            <div class="bbcn-um-controls">
              <div class="bbcn-um-date">
                <button class="bbcn-btn bbcn-btn-xs bbcn-btn-ghost" onclick="window.BrigadasBCN.shiftFecha(-1)" title="Día anterior">◀</button>
                <input type="date" class="bbcn-date-picker bbcn-date-compact" value="${esc(state.fecha)}"
                  onchange="window.BrigadasBCN.setFecha(this.value)" />
                <button class="bbcn-btn bbcn-btn-xs bbcn-btn-ghost" onclick="window.BrigadasBCN.shiftFecha(1)" title="Día siguiente">▶</button>
              </div>
              <button class="bbcn-btn bbcn-btn-xs ${state.copilotOpen ? 'bbcn-btn-primary' : 'bbcn-btn-ghost'}" onclick="window.BrigadasBCN.toggleCopilot()" title="Mostrar / Ocultar Mesa de Despacho (Cubrir, Equipo y SAP HO)">
                🎯 Despacho
              </button>
              <button class="bbcn-btn bbcn-btn-xs bbcn-btn-wa" onclick="window.BrigadasBCN.openDailyDispatchModal()" title="Enviar la faena completa del día agrupada por cada trabajador">
                📲 Faena WA
              </button>
              <button class="bbcn-btn bbcn-btn-xs bbcn-btn-primary" onclick="window.BrigadasBCN.openNewUncoveredModal()" title="Nuevo Descubierto (atajo: tecla N)">
                ➕ Nuevo
              </button>
              <button class="bbcn-btn bbcn-btn-xs bbcn-btn-ghost" onclick="window.BrigadasBCN.forceRefresh()" title="Refrescar datos ahora desde la nube">
                🔄
              </button>
              <div class="bbcn-um-more-wrap">
                <button class="bbcn-btn bbcn-btn-xs bbcn-btn-ghost" onclick="window.BrigadasBCN.toggleMoreMenu(event)" title="Más opciones (Parte Matutino, Exportar Excel)">
                  ⋯
                </button>
                <div id="bbcn-more-dropdown" class="bbcn-um-dropdown" onclick="event.stopPropagation()">
                  <button class="bbcn-um-dd-item" onclick="document.getElementById('bbcn-more-dropdown')?.classList.remove('open');window.BrigadasBCN.openMorningBrief()">
                    📋 Parte Matutino
                  </button>
                  <button class="bbcn-um-dd-item" onclick="document.getElementById('bbcn-more-dropdown')?.classList.remove('open');window.BrigadasBCN.exportExcel()">
                    📥 Exportar Excel
                  </button>
                  <div class="bbcn-um-dd-meta">Histórico: <b>${totalHist}</b> registros</div>
                </div>
              </div>
            </div>
          </div>

          <div class="bbcn-um-nav">
            <div class="bbcn-tabs bbcn-tabs-compact">
              ${TABS.map(
                (t) => `
                <button class="bbcn-tab ${state.activeTab === t.id ? 'active' : ''}"
                  onclick="window.BrigadasBCN.switchTab('${t.id}')" title="${esc(t.fullLabel || t.label)}">
                  <span>${t.icon}</span><span>${t.label}</span>
                </button>`
              ).join('')}
            </div>
            ${state.activeTab === 'dashboard' ? renderDashboardKPIs() : ''}
          </div>
        </div>

        <div id="bbcn-view-content">${renderActiveView()}</div>
      </div>
    `;
  }

  function renderActiveView() {
    switch (state.activeTab) {
      case 'dashboard': return renderDispatchBoard();
      case 'assignments': return renderAssignmentsView();
      case 'calendar': return renderCalendarView();
      case 'workers': return renderWorkersView();
      case 'absences': return renderAbsencesView();
      case 'medical': return renderMedicalView();
      case 'special': return renderSpecialView();
      case 'cae': return renderCaeView();
      case 'reports': return renderReportsView();
      default: return renderDispatchBoard();
    }
  }

  // --------------------------------------------------------------------------
  // 5.0 KPIs COMPACTOS + HOJA VIVA ESTILO EXCEL (1ª PLANA)
  // --------------------------------------------------------------------------

  function renderDashboardKPIs() {
    const k = state.dashboard?.kpis || {};
    const pills = [
      { cls: 'p-red', text: `🔴 ${k.pendientes_hoy ?? 0}`, title: `Pendientes hoy: ${k.pendientes_hoy ?? 0} (clic para filtrar)`, action: "window.BrigadasBCN.quickFilter('PENDIENTE')" },
      { cls: 'p-green', text: `🟢 ${k.cubiertos_hoy ?? 0}`, title: `Cubiertos hoy: ${k.cubiertos_hoy ?? 0} (clic para filtrar)`, action: "window.BrigadasBCN.quickFilter('CUBIERTO')" },
      { cls: 'p-amber', text: `🟡 ${k.asignados_hoy ?? 0}`, title: `Asignados WA: ${k.asignados_hoy ?? 0} (clic para filtrar)`, action: "window.BrigadasBCN.quickFilter('ASIGNADO')" },
      { cls: 'p-green', text: `👷 ${k.trabajadores_disponibles ?? 0}`, title: `Disponibles hoy: ${k.trabajadores_disponibles ?? 0} (clic para abrir Mesa de Despacho)`, action: "window.BrigadasBCN.toggleCopilot()" },
      { cls: 'p-red', text: `🏥 ${k.trabajadores_baja ?? 0}`, title: `Baja IT: ${k.trabajadores_baja ?? 0}`, action: '' },
      { cls: 'p-amber', text: `🏖️ ${k.trabajadores_vacaciones ?? 0}`, title: `Vacaciones: ${k.trabajadores_vacaciones ?? 0} (clic para ver Vacaciones)`, action: "window.BrigadasBCN.switchTab('absences')" },
      { cls: 'p-purple', text: `🩺 ${k.visitas_medicas_hoy ?? 0}`, title: `Médicos hoy: ${k.visitas_medicas_hoy ?? 0} (clic para ver Médicos)`, action: "window.BrigadasBCN.switchTab('medical')" },
      { cls: 'p-blue', text: `⏱️ ${k.horas_asignadas_hoy ?? 0}h`, title: `Horas asignadas hoy: ${k.horas_asignadas_hoy ?? 0}h`, action: '' },
    ];
    return `<div class="xl-kpi-strip xl-kpi-inline">${pills.map((p) => `<div class="xl-kpi-pill ${p.cls}" title="${esc(p.title)}"${p.action ? ` onclick="${p.action}"` : ' style="cursor:default;"'}>${p.text}</div>`).join('')}</div>`;
  }

  function excelDateMeta(isoDate) {
    const months = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
    const days = ['DOMINGO', 'LUNES', 'MARTES', 'MIERCOLES', 'JUEVES', 'VIERNES', 'SABADO'];
    const dt = new Date((isoDate || state.fecha).slice(0, 10) + 'T00:00:00');
    if (isNaN(dt.getTime())) return { mes: '—', dia: '—', numDia: '', sem: '—', dayCls: 'xl-day-3' };
    const dow = dt.getDay();
    const numDia = dow === 0 ? 7 : dow;
    const tmp = new Date(Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate()));
    const dayNum = tmp.getUTCDay() || 7;
    tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil(((tmp - yearStart) / 86400000 + 1) / 7);
    return { mes: `${months[dt.getMonth()]} ${dt.getFullYear()}`, dia: days[dow], numDia, sem: `SEM ${weekNo}`, dayCls: `xl-day-${dow}` };
  }

  function fmtShortExcelDate(iso) {
    const mShort = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
    const p = String(iso || '').slice(0, 10).split('-');
    if (p.length !== 3) return iso;
    return `${Number(p[2])}-${mShort[Number(p[1]) - 1] || p[1]}`;
  }

  function renderExcelDataRow(u) {
    const isSel = u.id === state.selectedUncoveredId;
    const dm = excelDateMeta(u.fecha);
    const est = (u.estado || 'PENDIENTE').toUpperCase();
    const hasWorker = Boolean(
      (u.trabajador_texto && norm(u.trabajador_texto) !== 'DESCUBIERTO') ||
      (u.assigned_worker_name && norm(u.assigned_worker_name) !== 'DESCUBIERTO')
    );
    // Color de CLIENTE + TRABAJADOR: respeta color/estado elegido (si viene de importación con trabajador sin estado explícito, verde)
    const rowColor = u.row_color || (
      est === 'CUBIERTO' ? 'green'
      : est === 'ASIGNADO' ? 'yellow'
      : est === 'EN_BUSQUEDA' ? 'blue'
      : est === 'CANCELADO' ? 'gray'
      : hasWorker && u.estado_manual !== true ? 'green'
      : 'red'
    );
    const stCls =
      rowColor === 'green' ? 'xl-st-cubierto'
      : rowColor === 'darkgreen' ? 'xl-st-confirm'
      : rowColor === 'yellow' ? 'xl-st-asignado'
      : rowColor === 'blue' ? 'xl-st-azul'
      : rowColor === 'gray' ? 'xl-st-cancelado'
      : 'xl-st-pendiente';
    const colorDot =
      rowColor === 'green' ? '🟢'
      : rowColor === 'darkgreen' ? '✅'
      : rowColor === 'yellow' ? '🟡'
      : rowColor === 'blue' ? '🔵'
      : '🔴';
    const trabDisplay =
      (u.trabajador_texto && u.trabajador_texto.trim()) ||
      (u.assigned_worker_name && u.assigned_worker_name.toUpperCase()) ||
      (rowColor === 'red' ? 'DESCUBIERTO' : '');
    const obsCls =
      u.obs_color === 'yellow' ? 'xl-obs-yellow'
      : u.obs_color === 'mint' ? 'xl-obs-mint'
      : u.obs_color === 'purple' ? 'xl-obs-purple'
      : u.obs_color === 'red' ? 'xl-obs-red'
      : 'xl-obs-normal';
    const hoInfo = u.cliente ? resolveHoProjects(u.cliente) : null;
    const hoBadge = hoInfo && hoInfo.primaryId
      ? `<span class="bbcn-mono" title="SAP HO: ${esc(hoInfo.primaryId)}${hoInfo.matchedProjects[0]?.denominacion ? ` · ${esc(hoInfo.matchedProjects[0].denominacion)}` : ''} (clic para copiar)"
          onclick="event.stopPropagation();navigator.clipboard?.writeText('${esc(hoInfo.primaryId)}');window.BrigadasBCN.toast('📋 Proyecto HO copiado: ${esc(hoInfo.primaryId)}');"
          style="font-size:9.5px;font-weight:700;color:#1e40af;background:#dbeafe;border:1px solid #93c5fd;border-radius:4px;padding:1px 4px;white-space:nowrap;cursor:pointer;flex-shrink:0;margin-right:3px;">${esc(hoInfo.primaryId)}</span>`
      : '';
    return `
      <tr class="${isSel ? 'row-selected' : ''}" data-unc-id="${u.id}">
        <td class="${dm.dayCls}" title="Cambiar fecha">
          <input type="date" class="xl-cell-input xl-cell-date" value="${esc(u.fecha)}"
            onchange="window.BrigadasBCN.inlineUpdate(${u.id}, {fecha: this.value})" />
        </td>
        <td class="${dm.dayCls}" style="padding:0 3px;white-space:nowrap;font-size:11px;">${dm.mes}</td>
        <td class="${dm.dayCls}" style="padding:0 3px;white-space:nowrap;font-size:11px;">${dm.dia}</td>
        <td class="${dm.dayCls}" style="padding:0 3px;font-size:11px;">${dm.numDia}</td>
        <td class="${dm.dayCls}" style="padding:0 3px;white-space:nowrap;font-size:11px;">${dm.sem}</td>
        <td class="${stCls}">
          <div style="display:flex;align-items:center;gap:3px;">
            <input type="text" class="xl-cell-input" style="flex:1;min-width:75px;" value="${esc(u.cliente)}"
              onblur="if(this.value !== this.defaultValue) window.BrigadasBCN.inlineUpdate(${u.id}, {cliente: this.value})"
              onkeydown="if(event.key==='Enter') this.blur()" />
            ${hoBadge}
          </div>
        </td>
        <td class="${stCls}">
          <input type="text" class="xl-cell-input" list="bbcn-workers-dl" value="${esc(trabDisplay)}"
            placeholder="DESCUBIERTO"
            onchange="window.BrigadasBCN.inlineUpdate(${u.id}, {trabajador_texto: this.value})" />
        </td>
        <td style="background:#fff;">
          <input type="text" class="xl-cell-input xl-cell-time" value="${esc(u.hora_inicio || '')}" placeholder="08:00"
            onblur="if(this.value !== this.defaultValue) window.BrigadasBCN.inlineUpdate(${u.id}, {hora_inicio: this.value})"
            onkeydown="if(event.key==='Enter') this.blur()" />
        </td>
        <td style="background:#fff;">
          <input type="text" class="xl-cell-input xl-cell-time" value="${esc(u.hora_fin || '')}" placeholder="14:00"
            onblur="if(this.value !== this.defaultValue) window.BrigadasBCN.inlineUpdate(${u.id}, {hora_fin: this.value})"
            onkeydown="if(event.key==='Enter') this.blur()" />
        </td>
        <td class="xl-col-h">${Number(u.horas || 0).toFixed(1)}</td>
        <td class="${obsCls}" title="${esc(u.observaciones || '')}">
          <input type="text" class="xl-cell-input xl-left" spellcheck="true" placeholder="Escribir observación..." value="${esc(u.observaciones || '')}"
            onblur="if(this.value !== this.defaultValue) window.BrigadasBCN.inlineUpdate(${u.id}, {observaciones: this.value})"
            onkeydown="if(event.key==='Enter') this.blur()" />
        </td>
        <td class="xl-actions-cell">
          <button class="xl-act-btn" title="Cambiar color de fila (Verde / Amarillo / Rojo / Azul)"
            onclick="window.BrigadasBCN.cycleRowColor(${u.id}, '${rowColor}')">${colorDot}</button>
          <button class="xl-act-btn" title="Duplicar servicio a otro(s) día(s)" onclick="window.BrigadasBCN.openDuplicateModal(${u.id})">📋</button>
          ${u.assigned_worker_id ? `<button class="xl-act-btn" title="Enviar servicio por WhatsApp" onclick="window.BrigadasBCN.resendWhatsApp(${u.active_assignment_id || u.id}, ${u.assigned_worker_id})">💬</button>` : ''}
          <button class="xl-act-btn" title="Eliminar fila" onclick="window.BrigadasBCN.deleteUncoveredRow(${u.id})">🗑️</button>
        </td>
      </tr>`;
  }

  function renderExcelBlankRow(fechaIso, slotIdx, isLastOfDay) {
    const dm = excelDateMeta(fechaIso);
    const rk = `b_${fechaIso}_${slotIdx}`;
    return `
      <tr>
        <td class="${dm.dayCls}" style="font-weight:600;white-space:nowrap;padding:0 5px;">${fmtShortExcelDate(fechaIso)}</td>
        <td class="${dm.dayCls}" style="padding:0 5px;white-space:nowrap;">${dm.mes}</td>
        <td class="${dm.dayCls}" style="padding:0 5px;white-space:nowrap;">${dm.dia}</td>
        <td class="${dm.dayCls}" style="padding:0 4px;">${dm.numDia}</td>
        <td class="${dm.dayCls}" style="padding:0 5px;white-space:nowrap;">${dm.sem}</td>
        <td style="background:#fff;">
          <input id="${rk}_cli" type="text" class="xl-cell-input" placeholder=""
            onkeydown="if(event.key==='Enter') window.BrigadasBCN.commitBlankRow('${fechaIso}', '${rk}')"
            onblur="if(this.value.trim()) window.BrigadasBCN.commitBlankRow('${fechaIso}', '${rk}')" />
        </td>
        <td style="background:#fff;">
          <input id="${rk}_trab" type="text" class="xl-cell-input" list="bbcn-workers-dl" placeholder=""
            onkeydown="if(event.key==='Enter') window.BrigadasBCN.commitBlankRow('${fechaIso}', '${rk}')" />
        </td>
        <td style="background:#fff;">
          <input id="${rk}_ini" type="text" class="xl-cell-input xl-cell-time" placeholder=""
            onkeydown="if(event.key==='Enter') window.BrigadasBCN.commitBlankRow('${fechaIso}', '${rk}')" />
        </td>
        <td style="background:#fff;">
          <input id="${rk}_fin" type="text" class="xl-cell-input xl-cell-time" placeholder=""
            onkeydown="if(event.key==='Enter') window.BrigadasBCN.commitBlankRow('${fechaIso}', '${rk}')" />
        </td>
        <td class="xl-col-h">0.0</td>
        <td style="background:#fff;">
          <input id="${rk}_obs" type="text" class="xl-cell-input xl-left" placeholder=""
            onkeydown="if(event.key==='Enter') window.BrigadasBCN.commitBlankRow('${fechaIso}', '${rk}')" />
        </td>
        <td class="xl-actions-cell">
          <button class="xl-act-btn" title="Guardar esta línea" onclick="window.BrigadasBCN.commitBlankRow('${fechaIso}', '${rk}')">💾</button>
          <button class="xl-act-btn" title="Eliminar esta línea vacía" onclick="window.BrigadasBCN.removeBlankRow('${fechaIso}')">🗑️</button>
          ${isLastOfDay ? `<button class="xl-act-btn" title="Añadir 3 líneas vacías más a este día" onclick="window.BrigadasBCN.addMoreBlankRows('${fechaIso}', 3)">+3</button>` : ''}
        </td>
      </tr>`;
  }

  function getColValue(u, colKey) {
    const dm = excelDateMeta(u.fecha);
    switch (colKey) {
      case 'fecha': return fmtShortExcelDate(u.fecha);
      case 'mes': return dm.mes;
      case 'dia': return dm.dia;
      case 'num': return String(dm.numDia);
      case 'sem': return dm.sem;
      case 'cliente': return String(u.cliente || '').trim().toUpperCase();
      case 'trabajador': return String((u.trabajador_texto && u.trabajador_texto.trim()) || u.assigned_worker_name || 'DESCUBIERTO').trim().toUpperCase();
      case 'hini': return String(u.hora_inicio || '');
      case 'hfin': return String(u.hora_fin || '');
      case 'horas': return Number(u.horas || 0).toFixed(1);
      case 'obs': return String(u.observaciones || '').trim();
      default: return '';
    }
  }

  function hasActiveColFilters() {
    return Object.values(state.colFilters).some((v) => {
      if (Array.isArray(v)) return v.length > 0;
      return String(v || '').trim() !== '';
    });
  }

  function hasAnyActiveFilter() {
    return hasActiveColFilters() || String(state.filters.q || '').trim() !== '';
  }

  function matchesGlobalSearch(u) {
    const q = norm(state.filters.q);
    if (!q) return true;
    const dm = excelDateMeta(u.fecha);
    const haystack = norm(
      [
        u.cliente,
        u.centro,
        u.trabajador_texto,
        u.assigned_worker_name,
        u.observaciones,
        u.fecha,
        fmtShortExcelDate(u.fecha),
        dm.dia,
        dm.mes,
        dm.sem,
        u.hora_inicio,
        u.hora_fin,
        u.estado,
      ].join(' ')
    );
    return q.split(' ').filter(Boolean).every((tok) => haystack.includes(tok));
  }

  function matchesColFilters(u) {
    if (!matchesGlobalSearch(u)) return false;
    for (const [k, fv] of Object.entries(state.colFilters)) {
      if (Array.isArray(fv)) {
        if (fv.length === 0) continue;
        const val = getColValue(u, k);
        if (!fv.includes(val)) return false;
      } else if (String(fv || '').trim() !== '') {
        const val = getColValue(u, k);
        if (!norm(val).includes(norm(fv))) return false;
      }
    }
    return true;
  }

  function closeColFilterMenu() {
    const old = document.getElementById('xl-af-popover');
    if (old) old.remove();
  }

  function closeCalendarPicker() {
    const old = document.getElementById('bbcn-cal-picker');
    if (old) old.remove();
  }

  function renderCalendarPickerInner(viewYear, viewMonth, openMode = 'week') {
    const monthNamesShort = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
    const monthNamesFull = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
    const todayIso = toLocalIso(new Date());
    const activeWeekSet = new Set(getWeekDays(state.fecha));
    const ymStr = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}`;

    const firstOfMonth = new Date(viewYear, viewMonth, 1);
    const firstDow = firstOfMonth.getDay() === 0 ? 7 : firstOfMonth.getDay(); // 1=Lun .. 7=Dom
    const gridStart = new Date(viewYear, viewMonth, 1 - (firstDow - 1));

    const weeksRows = [];
    for (let w = 0; w < 6; w++) {
      const cells = [];
      let mondayIso = '';
      let hasCurrentMonth = false;
      for (let d = 0; d < 7; d++) {
        const cur = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + w * 7 + d);
        const iso = toLocalIso(cur);
        if (d === 0) mondayIso = iso;
        const inMonth = cur.getMonth() === viewMonth;
        if (inMonth) hasCurrentMonth = true;
        const isToday = iso === todayIso;
        const isSel = iso === state.fecha;
        const inActiveWeek = activeWeekSet.has(iso);
        cells.push(`
          <button type="button" class="bbcn-cp-day ${inMonth ? '' : 'is-other'} ${inActiveWeek ? 'in-week' : ''} ${isSel ? 'is-sel' : ''} ${isToday ? 'is-today' : ''}"
            onclick="window.BrigadasBCN.pickCalDate('${iso}', '${openMode}')"
            title="${fmtDateES(iso)}">${cur.getDate()}</button>`);
      }
      if (!hasCurrentMonth && w >= 4) break;
      const semNum = excelDateMeta(mondayIso).sem.replace('SEM ', 'S');
      weeksRows.push(`
        <div class="bbcn-cp-row">
          <button type="button" class="bbcn-cp-sem" title="Ver semana completa desde ${fmtShortExcelDate(mondayIso)}"
            onclick="window.BrigadasBCN.pickCalDate('${mondayIso}', 'week')">${semNum}</button>
          ${cells.join('')}
        </div>`);
    }

    return `
      <div class="bbcn-cp-head">
        <button type="button" class="bbcn-btn bbcn-btn-sm" onclick="window.BrigadasBCN.navCalPicker(${viewYear - 1}, ${viewMonth}, '${openMode}')" title="Año anterior">◀</button>
        <span class="bbcn-cp-year">${monthNamesFull[viewMonth]} ${viewYear}</span>
        <button type="button" class="bbcn-btn bbcn-btn-sm" onclick="window.BrigadasBCN.navCalPicker(${viewYear + 1}, ${viewMonth}, '${openMode}')" title="Año siguiente">▶</button>
      </div>

      <div class="bbcn-cp-months">
        ${monthNamesShort.map((m, idx) => `
          <button type="button" class="bbcn-cp-mbtn ${idx === viewMonth ? 'active' : ''}"
            onclick="window.BrigadasBCN.navCalPicker(${viewYear}, ${idx}, '${openMode}')">${m}</button>`).join('')}
      </div>

      <div class="bbcn-cp-grid">
        <div class="bbcn-cp-row bbcn-cp-dow">
          <span class="bbcn-cp-sem-h">SEM</span>
          <span>L</span><span>M</span><span>X</span><span>J</span><span>V</span><span>S</span><span>D</span>
        </div>
        ${weeksRows.join('')}
      </div>

      <div class="bbcn-cp-mode">
        <span style="font-size:11px;font-weight:700;color:#475569;">Al pulsar un día abrir:</span>
        <button type="button" class="bbcn-btn bbcn-btn-sm ${openMode === 'week' ? 'bbcn-btn-primary' : ''}"
          onclick="window.BrigadasBCN.navCalPicker(${viewYear}, ${viewMonth}, 'week')">Semana (L–D)</button>
        <button type="button" class="bbcn-btn bbcn-btn-sm ${openMode === 'day' ? 'bbcn-btn-primary' : ''}"
          onclick="window.BrigadasBCN.navCalPicker(${viewYear}, ${viewMonth}, 'day')">Solo ese día</button>
      </div>

      <div class="bbcn-cp-foot">
        <button type="button" class="bbcn-btn bbcn-btn-sm" style="flex:1;justify-content:center;"
          onclick="window.BrigadasBCN.pickCalMonth('${ymStr}')" title="Ver todos los servicios de ${monthNamesFull[viewMonth]} ${viewYear}">
          📂 Ver mes completo (${monthNamesShort[viewMonth]} ${viewYear})
        </button>
        <input type="date" class="bbcn-input" style="padding:3px 6px;font-size:11.5px;width:125px;" value="${esc(state.fecha)}"
          title="Ir a fecha exacta" onchange="if(this.value) window.BrigadasBCN.pickCalDate(this.value, '${openMode}')" />
      </div>`;
  }

  function renderThExcel(colKey, label, cls, extraStyle = '') {
    const fv = state.colFilters[colKey];
    const isActive = Array.isArray(fv) ? fv.length > 0 : String(fv || '').trim() !== '';
    return `
      <th class="${cls}" style="${extraStyle}">
        <div class="xl-th-inner">
          <span class="xl-th-title">${label}</span>
          <button type="button" class="xl-af-btn ${isActive ? 'active' : ''}" title="Filtrar ${label}"
            onclick="window.BrigadasBCN.openColFilterMenu(event, '${colKey}', '${label}')">${isActive ? '▼' : '▾'}</button>
        </div>
      </th>`;
  }

  function getDayStats(dayRows) {
    let pend = 0, asig = 0, cub = 0, horas = 0;
    dayRows.forEach((u) => {
      const est = String(u.estado || 'PENDIENTE').toUpperCase();
      if (est === 'CANCELADO') return;
      if (est === 'CUBIERTO') cub++;
      else if (est === 'ASIGNADO') asig++;
      else pend++;
      horas += Number(u.horas || 0);
    });
    return {
      total: pend + asig + cub,
      pend,
      asig,
      cub,
      horas: Math.round(horas * 10) / 10,
    };
  }

  function renderWeekDaysStrip(weekDays, byDay) {
    const todayIso = toLocalIso(new Date());
    const nextBizIso = getNextBusinessDayIso();
    const shortNames = ['DOM', 'LUN', 'MAR', 'MIÉ', 'JUE', 'VIE', 'SÁB'];
    const isWeekMode = state.dateScope === 'week';

    return `
      <div class="bbcn-week-strip">
        ${weekDays.map((dayIso) => {
          const dt = new Date(dayIso + 'T00:00:00');
          const dow = dt.getDay();
          const dm = excelDateMeta(dayIso);
          const isToday = dayIso === todayIso;
          const isNextBiz = dayIso === nextBizIso;
          const isSelected = dayIso === state.fecha;
          const isWeekend = dow === 0 || dow === 6;
          const dayRows = byDay[dayIso] || [];
          const st = getDayStats(dayRows);
          const hasStats = isWeekMode || isSelected;

          let statsHtml = '';
          if (!hasStats) {
            statsHtml = `<div class="bbcn-wd-meta muted">Clic para ver</div>`;
          } else if (st.total === 0) {
            statsHtml = `<div class="bbcn-wd-meta muted">Sin servicios</div>`;
          } else {
            statsHtml = `
              <div class="bbcn-wd-pills">
                ${st.pend > 0 ? `<span class="wd-pill wd-red" title="Pendientes">🔴 ${st.pend}</span>` : ''}
                ${st.asig > 0 ? `<span class="wd-pill wd-amber" title="Asignados">🟡 ${st.asig}</span>` : ''}
                ${st.cub > 0 ? `<span class="wd-pill wd-green" title="Cubiertos">🟢 ${st.cub}</span>` : ''}
                <span class="wd-pill wd-hrs" title="Horas totales">${st.horas}h</span>
              </div>`;
          }

          return `
            <div class="bbcn-wd-card ${dm.dayCls} ${isSelected ? 'is-selected' : ''} ${isToday ? 'is-today' : ''} ${isNextBiz ? 'is-next-biz' : ''} ${isWeekend ? 'is-weekend' : ''}"
                 onclick="window.BrigadasBCN.focusWeekDay('${dayIso}')"
                 title="Ir a ${dm.dia} ${fmtShortExcelDate(dayIso)}">
              <div class="bbcn-wd-top">
                <span class="bbcn-wd-name">${shortNames[dow]} <b>${fmtShortExcelDate(dayIso)}</b></span>
                <div style="display:flex;align-items:center;gap:3px;">
                  ${isNextBiz ? '<span class="bbcn-wd-next-tag" title="Siguiente día hábil de trabajo">HÁBIL</span>' : (isToday ? '<span class="bbcn-wd-today-tag">HOY</span>' : '')}
                  <button type="button" class="bbcn-wd-add" title="Añadir línea en ${dm.dia} ${fmtShortExcelDate(dayIso)}"
                    onclick="event.stopPropagation(); window.BrigadasBCN.quickAddToDay('${dayIso}')">+</button>
                </div>
              </div>
              ${statsHtml}
            </div>`;
        }).join('')}
      </div>`;
  }

  function isDayCollapsed(dayIso) {
    if (state.collapsedDays[dayIso] !== undefined) return Boolean(state.collapsedDays[dayIso]);
    return String(dayIso) !== getNextBusinessDayIso();
  }

  function renderExcelDayBanner(dayIso, dayRows) {
    const dm = excelDateMeta(dayIso);
    const todayIso = toLocalIso(new Date());
    const nextBizIso = getNextBusinessDayIso();
    const isToday = dayIso === todayIso;
    const isNextBiz = dayIso === nextBizIso;
    const isCollapsed = isDayCollapsed(dayIso);
    const st = getDayStats(dayRows);

    return `
      <tr id="xl-day-anchor-${dayIso}" class="xl-day-group-row ${dm.dayCls} ${isToday ? 'is-today' : ''} ${isNextBiz ? 'is-next-biz' : ''}">
        <td colspan="12">
          <div class="xl-day-banner">
            <div class="xl-day-banner-left" onclick="window.BrigadasBCN.toggleCollapseDay('${dayIso}')" title="Plegar o desplegar este día">
              <span class="xl-day-chevron">${isCollapsed ? '▸' : '▾'}</span>
              <span class="xl-day-title">📅 ${dm.dia} ${fmtShortExcelDate(dayIso)}</span>
              <span class="xl-day-sem">${dm.sem}</span>
              ${isNextBiz ? '<span class="bbcn-wd-next-tag">PRÓX. HÁBIL</span>' : ''}
              ${isToday ? '<span class="bbcn-wd-today-tag">HOY</span>' : ''}
            </div>
            <div class="xl-day-banner-stats">
              <span class="xl-day-stat">📋 <b>${st.total}</b> serv.</span>
              ${st.pend > 0 ? `<span class="xl-day-stat st-red">🔴 <b>${st.pend}</b> pend.</span>` : ''}
              ${st.asig > 0 ? `<span class="xl-day-stat st-amber">🟡 <b>${st.asig}</b> asig.</span>` : ''}
              ${st.cub > 0 ? `<span class="xl-day-stat st-green">🟢 <b>${st.cub}</b> cub.</span>` : ''}
              <span class="xl-day-stat">⏱️ <b>${st.horas}h</b></span>
            </div>
            <div class="xl-day-banner-actions">
              <button type="button" class="xl-day-btn" onclick="window.BrigadasBCN.quickAddToDay('${dayIso}')" title="Añadir línea editable en este día">➕ Línea</button>
              <button type="button" class="xl-day-btn" onclick="window.BrigadasBCN.viewSingleDay('${dayIso}')" title="Ver solo este día">👁️ Solo día</button>
              <button type="button" class="xl-day-btn xl-day-btn-wa" onclick="window.BrigadasBCN.openDailyDispatchModal('${dayIso}')" title="Enviar faena de este día por WhatsApp">📲 Faena</button>
            </div>
          </div>
        </td>
      </tr>`;
  }

  function buildExcelTbodyHtml(byDayOverride = null) {
    const weekDays = getDisplayWeekDays(state.fecha);
    const filtering = hasAnyActiveFilter();
    const filteredList = filtering ? state.uncovered.filter(matchesColFilters) : state.uncovered;

    let rowsHtml = '';
    if (state.dateScope === 'week' && state.weekLayout === 'all_together') {
      const weekSet = new Set(weekDays);
      const weekRows = filteredList.filter((u) => weekSet.has(u.fecha));
      const seenDay = new Set();
      weekRows.forEach((u) => {
        let rowHtml = renderExcelDataRow(u);
        if (!seenDay.has(u.fecha)) {
          seenDay.add(u.fecha);
          rowHtml = rowHtml.replace('<tr ', `<tr id="xl-day-anchor-${u.fecha}" `);
        }
        rowsHtml += rowHtml;
      });
      if (!filtering) {
        for (let i = 0; i < 2; i++) {
          rowsHtml += renderExcelBlankRow(state.fecha, i, i === 1);
        }
      }
    } else if (state.dateScope === 'week' || state.dateScope === 'day') {
      const targetDays = state.dateScope === 'week' ? weekDays : [state.fecha];
      const byDay = byDayOverride || {};
      if (!byDayOverride) {
        targetDays.forEach((d) => (byDay[d] = []));
        filteredList.forEach((u) => {
          if (byDay[u.fecha]) byDay[u.fecha].push(u);
        });
      }

      targetDays.forEach((dayIso) => {
        const dayRows = byDay[dayIso] || [];
        if (filtering && dayRows.length === 0) return;
        if (state.dateScope === 'week') {
          rowsHtml += renderExcelDayBanner(dayIso, dayRows);
          if (isDayCollapsed(dayIso) && !filtering) return;
        }
        dayRows.forEach((u) => {
          rowsHtml += renderExcelDataRow(u);
        });
        if (!filtering) {
          const dow = new Date(dayIso + 'T00:00:00').getDay();
          const baseBlanks = state.dateScope === 'day' ? 6 : (dow === 0 || dow === 6 ? 1 : 2);
          const totalBlanks = Math.max(0, baseBlanks + (state.extraBlankRowsByDay[dayIso] || 0));
          for (let i = 0; i < totalBlanks; i++) {
            rowsHtml += renderExcelBlankRow(dayIso, i, i === totalBlanks - 1);
          }
        }
      });
    } else {
      rowsHtml = filteredList.map((u) => renderExcelDataRow(u)).join('');
      if (!filtering) {
        for (let i = 0; i < 5; i++) {
          rowsHtml += renderExcelBlankRow(state.fecha, i, i === 4);
        }
      }
    }

    if (!rowsHtml) {
      rowsHtml = `<tr><td colspan="12" style="padding:20px;color:#64748b;background:#fff;">No hay filas que coincidan con el filtro aplicado. <button class="bbcn-btn bbcn-btn-sm" onclick="window.BrigadasBCN.clearColFilters()">🧹 Limpiar filtros y búsqueda</button></td></tr>`;
    }
    return rowsHtml;
  }

  function renderWeekBoard7Days(weekDays, byDay) {
    const todayIso = toLocalIso(new Date());
    return `
      <div class="bbcn-week-board-7d">
        ${weekDays.map((dayIso) => {
          const dm = excelDateMeta(dayIso);
          const isToday = dayIso === todayIso;
          const dayRows = byDay[dayIso] || [];
          const st = getDayStats(dayRows);
          return `
            <div class="bbcn-wb-col ${isToday ? 'is-today' : ''}">
              <div class="bbcn-wb-head ${dm.dayCls}">
                <div class="bbcn-wb-head-top">
                  <span><b>${dm.dia}</b> ${fmtShortExcelDate(dayIso)} ${isToday ? '<span class="bbcn-wd-today-tag">HOY</span>' : ''}</span>
                  <div style="display:flex;gap:3px;">
                    <button type="button" class="bbcn-wd-add" title="Añadir servicio en ${dm.dia}"
                      onclick="window.BrigadasBCN.setWeekLayout('by_day'); setTimeout(()=>window.BrigadasBCN.quickAddToDay('${dayIso}'), 50)">+</button>
                    <button type="button" class="bbcn-wd-add" title="Enviar faena WhatsApp de ${dm.dia}"
                      onclick="window.BrigadasBCN.openDailyDispatchModal('${dayIso}')">📲</button>
                  </div>
                </div>
                <div class="bbcn-wb-head-stats">
                  <span><b>${st.total}</b> serv.</span>
                  ${st.pend > 0 ? `<span class="wd-pill wd-red">🔴 ${st.pend}</span>` : ''}
                  ${st.asig > 0 ? `<span class="wd-pill wd-amber">🟡 ${st.asig}</span>` : ''}
                  ${st.cub > 0 ? `<span class="wd-pill wd-green">🟢 ${st.cub}</span>` : ''}
                  <span class="wd-pill wd-hrs">${st.horas}h</span>
                </div>
              </div>
              <div class="bbcn-wb-list">
                ${dayRows.length === 0
                  ? `<div class="bbcn-wb-empty">Sin servicios<br><button type="button" class="xl-day-btn" style="margin-top:6px;" onclick="window.BrigadasBCN.setWeekLayout('by_day'); setTimeout(()=>window.BrigadasBCN.quickAddToDay('${dayIso}'), 50)">➕ Añadir</button></div>`
                  : dayRows.map((u) => {
                      const est = (u.estado || 'PENDIENTE').toUpperCase();
                      const hasW = Boolean((u.trabajador_texto && norm(u.trabajador_texto) !== 'DESCUBIERTO') || (u.assigned_worker_name && norm(u.assigned_worker_name) !== 'DESCUBIERTO'));
                      const rowColor = u.row_color || (est === 'CUBIERTO' ? 'green' : est === 'ASIGNADO' ? 'yellow' : est === 'EN_BUSQUEDA' ? 'blue' : est === 'CANCELADO' ? 'gray' : hasW && u.estado_manual !== true ? 'green' : 'red');
                      const stCls = rowColor === 'green' ? 'xl-st-cubierto' : rowColor === 'darkgreen' ? 'xl-st-confirm' : rowColor === 'yellow' ? 'xl-st-asignado' : rowColor === 'blue' ? 'xl-st-azul' : rowColor === 'gray' ? 'xl-st-cancelado' : 'xl-st-pendiente';
                      const trab = (u.trabajador_texto && u.trabajador_texto.trim()) || (u.assigned_worker_name && u.assigned_worker_name.toUpperCase()) || 'DESCUBIERTO';
                      return `
                        <div class="bbcn-wb-card ${stCls}" onclick="window.BrigadasBCN.openAssignDrawer(${u.id})" title="Clic para abrir Motor de Asignación">
                          <div class="bbcn-wb-cli">${esc(u.cliente)}</div>
                          <div class="bbcn-wb-trab">👷 ${esc(trab)}</div>
                          <div class="bbcn-wb-foot">
                            <span class="bbcn-mono">${esc(u.hora_inicio || '--:--')}–${esc(u.hora_fin || '--:--')}</span>
                            <div style="display:flex;align-items:center;gap:4px;">
                              <span class="bbcn-wb-hrs">${Number(u.horas || 0).toFixed(1)}h</span>
                              <button type="button" class="xl-act-btn" style="padding:1px 4px;font-size:10px;" title="Duplicar a otro(s) día(s)"
                                onclick="event.stopPropagation(); window.BrigadasBCN.openDuplicateModal(${u.id})">📋</button>
                            </div>
                          </div>
                          ${u.observaciones ? `<div class="bbcn-wb-obs">📝 ${esc(u.observaciones)}</div>` : ''}
                        </div>`;
                    }).join('')}
              </div>
            </div>`;
        }).join('')}
      </div>`;
  }

  function renderDispatchBoard() {
    const hasDrawer = Boolean(state.selectedUncoveredId && state.recommendations);
    const showRightPanel = hasDrawer || state.copilotOpen;
    const isDrawerMinimized = showRightPanel && state.copilotMinimized;
    const weekDays = getDisplayWeekDays(state.fecha);
    const weekMeta = excelDateMeta(weekDays[0]);
    const filtering = hasAnyActiveFilter();
    const filteredList = filtering ? state.uncovered.filter(matchesColFilters) : state.uncovered;
    const byDay = {};
    weekDays.forEach((d) => (byDay[d] = []));
    filteredList.forEach((u) => {
      if (byDay[u.fecha]) byDay[u.fecha].push(u);
    });
    const weekAllRows = weekDays.flatMap((d) => byDay[d] || []);
    const weekStats = getDayStats(weekAllRows);
    const rowsHtml = buildExcelTbodyHtml(state.dateScope === 'week' ? byDay : null);
    const allCollapsed = weekDays.every((d) => isDayCollapsed(d));

    return `
      <datalist id="bbcn-workers-dl">
        <option value="DESCUBIERTO"></option>
        ${_buildOfficialRoster(state.workers).map((w) => `<option value="${esc(w.nombre.toUpperCase())}"></option>`).join('')}
      </datalist>

      <div class="bbcn-dispatch-layout ${!showRightPanel ? 'no-drawer' : (isDrawerMinimized ? 'drawer-minimized' : '')}">
        <div class="bbcn-card">
          <div class="bbcn-toolbar bbcn-toolbar-compact">
            <div class="bbcn-tb-group">
              <div class="bbcn-week-nav">
                <button class="bbcn-btn bbcn-btn-xs" onclick="window.BrigadasBCN.shiftFecha(-7)" title="Semana anterior">◀</button>
                <button class="bbcn-btn bbcn-btn-xs ${state.dateScope === 'week' ? 'bbcn-btn-primary' : ''}"
                  onclick="window.BrigadasBCN.openCalendarPicker(event)" title="Elegir cualquier año, mes, semana o día del año">
                  📆 ${weekMeta.sem}: ${fmtShortExcelDate(weekDays[0])}–${fmtShortExcelDate(weekDays[6])}${weekDays.length > 7 ? `+${fmtShortExcelDate(weekDays[7])}` : ''} ▾
                </button>
                <button class="bbcn-btn bbcn-btn-xs" onclick="window.BrigadasBCN.shiftFecha(7)" title="Semana siguiente">▶</button>
                <button class="bbcn-btn bbcn-btn-xs" onclick="window.BrigadasBCN.goToday()" title="Ir a hoy">Hoy</button>
                <button class="bbcn-btn bbcn-btn-xs" onclick="window.BrigadasBCN.goNextBusinessDay()" title="Ir al siguiente día hábil de trabajo">Próx.</button>
              </div>
              <select class="bbcn-select bbcn-select-compact" title="Cambiar vista"
                onchange="window.BrigadasBCN.setViewMode(this.value)">
                <option value="by_day" ${state.dateScope === 'week' && state.weekLayout === 'by_day' ? 'selected' : ''}>📅 Por días</option>
                <option value="all_together" ${state.dateScope === 'week' && state.weekLayout === 'all_together' ? 'selected' : ''}>📊 Todos (${weekStats.total})</option>
                <option value="board_7d" ${state.dateScope === 'week' && state.weekLayout === 'board_7d' ? 'selected' : ''}>🗓️ Tablero 7D</option>
                <option value="day" ${state.dateScope === 'day' ? 'selected' : ''}>📌 Solo ${fmtShortExcelDate(state.fecha)}</option>
                <option value="all_recent" ${state.dateScope === 'all_recent' ? 'selected' : ''}>📋 Histórico Excel</option>
              </select>
              ${state.dateScope === 'all_recent' ? `
                <input type="month" class="bbcn-input bbcn-input-compact"
                  value="${esc(state.histMonth)}" title="Filtrar histórico por mes concreto (vacío = últimos 1.000)"
                  onchange="window.BrigadasBCN.setHistMonth(this.value)" />
                ${state.histMonth ? `<button class="bbcn-btn bbcn-btn-xs" onclick="window.BrigadasBCN.setHistMonth('')" title="Ver todos los meses recientes">Todos</button>` : ''}` : ''}
              ${state.dateScope === 'week' && state.weekLayout === 'by_day' ? `
                <button class="bbcn-btn bbcn-btn-xs" onclick="window.BrigadasBCN.toggleCollapseAllWeek()" title="${allCollapsed ? 'Expandir todos los días de la semana' : 'Plegar todos los días de la semana'}">
                  ${allCollapsed ? '📂' : '🗂️'}
                </button>` : ''}
              <input id="bbcn-global-search" class="bbcn-input bbcn-input-compact" style="width:170px;" placeholder="🔍 Buscar..."
                value="${esc(state.filters.q)}" oninput="window.BrigadasBCN.setFilter('q', this.value)" />
              <select class="bbcn-select bbcn-select-compact" onchange="window.BrigadasBCN.setFilter('estado', this.value)" title="Filtrar por estado">
                ${['TODOS', 'PENDIENTE', 'EN_BUSQUEDA', 'ASIGNADO', 'CUBIERTO', 'CANCELADO']
                  .map((e) => `<option value="${e}" ${state.filters.estado === e ? 'selected' : ''}>${e === 'TODOS' ? 'Estado: Todos' : e}</option>`).join('')}
              </select>
              ${hasAnyActiveFilter() ? `<button class="bbcn-btn bbcn-btn-xs bbcn-btn-danger" onclick="window.BrigadasBCN.clearColFilters()" title="Quitar todos los filtros y búsqueda">🧹</button>` : ''}
            </div>
            <div class="bbcn-tb-meta">
              ${state.dateScope === 'week' ? `<span class="bbcn-week-summary-pill" title="Resumen semanal"><b>${weekStats.total}</b> · 🔴<b>${weekStats.pend}</b> · 🟡<b>${weekStats.asig}</b> · 🟢<b>${weekStats.cub}</b> · ⏱️<b>${weekStats.horas}h</b></span>` : ''}
              ${!showRightPanel ? `<button class="bbcn-btn bbcn-btn-xs bbcn-btn-primary" onclick="window.BrigadasBCN.toggleCopilot()" title="Abrir Planificador de Rutas">🗺️ Rutas</button>` : ''}
              <span class="bbcn-help-dot" title="Escribe en cualquier línea vacía y pulsa Enter · 🟢 Color fila · 📋 Duplicar · 💬 WA">?</span>
            </div>
          </div>

          ${state.dateScope !== 'all_recent' && !(state.dateScope === 'week' && state.weekLayout === 'board_7d') ? renderWeekDaysStrip(weekDays, byDay) : ''}

          ${state.dateScope === 'week' && state.weekLayout === 'board_7d'
            ? renderWeekBoard7Days(weekDays, byDay)
            : `<div class="bbcn-excel-wrap">
            <table class="bbcn-excel-table">
              <thead>
                <tr>
                  ${renderThExcel('fecha', 'FECHA', 'xl-th-salmon')}
                  ${renderThExcel('mes', 'MES', 'xl-th-salmon')}
                  ${renderThExcel('dia', 'DIA', 'xl-th-salmon')}
                  ${renderThExcel('num', 'N', 'xl-th-salmon')}
                  ${renderThExcel('sem', 'SEM', 'xl-th-salmon')}
                  ${renderThExcel('cliente', 'CLIENTE', 'xl-th-salmon', 'min-width:135px;')}
                  ${renderThExcel('trabajador', 'TRABAJADOR', 'xl-th-salmon', 'min-width:105px;')}
                  ${renderThExcel('hini', 'H ini', 'xl-th-cyan')}
                  ${renderThExcel('hfin', 'H fin', 'xl-th-cyan')}
                  ${renderThExcel('horas', 'H', 'xl-th-pink')}
                  ${renderThExcel('obs', 'OBSERVACIONES', 'xl-th-purple', 'min-width:115px;')}
                  <th class="xl-th-dark">
                    ACCIONES ${hasActiveColFilters() ? `<button class="xl-af-btn active" style="margin-left:4px;" title="Limpiar todos los filtros" onclick="window.BrigadasBCN.clearColFilters()">✕</button>` : ''}
                  </th>
                </tr>
              </thead>
              <tbody id="bbcn-excel-tbody">
                ${rowsHtml}
              </tbody>
            </table>
          </div>`}
        </div>
        ${hasDrawer ? renderAssignDrawer() : (state.copilotOpen ? renderCopilotPanel() : '')}
      </div>
    `;
  }

  // --------------------------------------------------------------------------
  // 🧠 PANEL COPILOTO INTELIGENTE (DERECHA): HISTORIAL POR SERVICIO Y OPERARIO + CAE
  // --------------------------------------------------------------------------

  let _histCacheKey = '';
  let _histCacheVal = null;
  let _sapIdxSource = null;
  let _sapByFirstToken = null;
  let _caeIdxSource = null;
  let _caeByFirstToken = null;
  const _planCache = new Map();

  function _getSapIndex(saphoHistory) {
    if (_sapIdxSource === saphoHistory && _sapByFirstToken) return _sapByFirstToken;
    const map = new Map();
    for (let i = 0; i < saphoHistory.length; i++) {
      const h = saphoHistory[i];
      const wn = norm(h.worker_nombre);
      if (!wn) continue;
      const ft = wn.split(' ')[0].slice(0, 4);
      const entry = {
        ...h,
        _wn: wn,
        _base: _hoBaseCode(h.id_proyecto),
        _pidUp: String(h.id_proyecto || '').toUpperCase(),
        _hay: norm(`${h.cliente} ${h.denominacion} ${h.id_proyecto}`),
        _fecha: String(h.ultima_fecha || '').slice(0, 10),
      };
      let arr = map.get(ft);
      if (!arr) { arr = []; map.set(ft, arr); }
      arr.push(entry);
    }
    _sapIdxSource = saphoHistory;
    _sapByFirstToken = map;
    return map;
  }

  function _getCaeIndex(caeList) {
    if (_caeIdxSource === caeList && _caeByFirstToken) return _caeByFirstToken;
    const map = new Map();
    for (let i = 0; i < caeList.length; i++) {
      const c = caeList[i];
      const wn = norm(c.worker_name);
      if (!wn) continue;
      const ft = wn.split(' ')[0].slice(0, 4);
      const entry = {
        ...c,
        _wn: wn,
        _cliNorm: norm(c.cliente),
      };
      let arr = map.get(ft);
      if (!arr) { arr = []; map.set(ft, arr); }
      arr.push(entry);
    }
    _caeIdxSource = caeList;
    _caeByFirstToken = map;
    return map;
  }

  function getAllHistoricalRecords() {
    const seed = window.BRIGADAS_BCN_DATA || {};
    const caeArr = (state.cae && state.cae.length ? state.cae : seed.cae) || [];
    const workersArr = (state.workers && state.workers.length ? state.workers : seed.workers) || [];
    const key = `${(state.uncovered || []).length}|${state.lastLiveHash || ''}|${workersArr.length}|${caeArr.length}|${(seed.uncovered || []).length}`;
    if (_histCacheVal && _histCacheKey === key) return _histCacheVal;

    const merged = [];
    const seen = new Set();
    const srcA = state.uncovered || [];
    const srcB = seed.uncovered || [];
    for (let i = 0; i < srcA.length; i++) {
      const u = srcA[i];
      const k = u.code || `id_${u.id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      merged.push(u);
    }
    for (let i = 0; i < srcB.length; i++) {
      const u = srcB[i];
      const k = u.code || `id_${u.id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      merged.push(u);
    }
    _histCacheKey = key;
    _histCacheVal = {
      uncovered: merged,
      special: seed.special || state.special || [],
      cae: caeArr,
      workers: workersArr,
      saphoHistory: seed.sapho_history || [],
      hoAliases: seed.ho_aliases || [],
      hoTypos: seed.ho_typos || {},
      hoProjects: seed.ho_projects || [],
    };
    return _histCacheVal;
  }

  const _HO_STOPWORDS = new Set([
    'SL', 'SA', 'SAU', 'SLU', 'DE', 'DEL', 'LA', 'EL', 'LOS', 'LAS', 'Y', 'EN', 'A', 'POR', 'PARA',
    'CON', 'SIN', 'LIMPIEZA', 'SERVICIO', 'SERVICIOS', 'MANANA', 'TARDE', 'NOCHE', 'EXTRA', 'HORAS',
    'RECUPERAR', 'CUBRIR', 'TURNO', 'BAJA', 'URGENTE', 'BRIGADA', 'EMERGENCIA', 'ES', 'RRMM', 'OFICINA', 'OFICINAS',
  ]);
  const _HO_SIBLING_GROUPS = [
    ['PGOC018081L', 'PIEC018000', 'PIEC018081', 'PIEC001000', 'PGOC018081A'], // SIFU Famades / SSCC Centrales / Cobalto
  ];
  const _hoResolveCache = new Map();

  function _hoBaseCode(pid) {
    const s = String(pid || '').trim().toUpperCase();
    if (!s) return '';
    const idx = s.indexOf('-');
    return idx > 0 ? s.slice(0, idx) : s;
  }

  function _hoCleanTokens(raw, typos) {
    const clean = norm(String(raw || '').replace(/\(.*?\)/g, ' ')).replace(/[^A-Z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    const out = [];
    clean.split(/\s+/).forEach((tok) => {
      if (!tok) return;
      const fixed = (typos && typos[tok]) ? typos[tok] : tok;
      fixed.split(/\s+/).forEach((sub) => {
        if (sub.length >= 2 && !_HO_STOPWORDS.has(sub)) out.push(sub);
      });
    });
    return out;
  }

  function resolveHoProjects(rawQuery) {
    const qRaw = String(rawQuery || '').trim();
    const cacheKey = norm(qRaw);
    if (!cacheKey) return { primaryId: '', primaryBase: '', matchedProjects: [], matchBases: new Set(), aliasLabel: '', tokens: [] };
    if (_hoResolveCache.has(cacheKey)) return _hoResolveCache.get(cacheKey);

    const seed = window.BRIGADAS_BCN_DATA || {};
    const hoAliases = seed.ho_aliases || [];
    const hoTypos = seed.ho_typos || {};
    const hoProjects = seed.ho_projects || [];

    const qClean = norm(qRaw).replace(/[^A-Z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    const qFixedWords = qClean.split(/\s+/).map((w) => hoTypos[w] || w).join(' ');
    const tokens = _hoCleanTokens(qRaw, hoTypos);

    const matchedProjects = [];
    const seenIds = new Set();
    const matchBases = new Set();
    let aliasLabel = '';

    const pushProject = (pid, fallbackLabel = '', viaAlias = false) => {
      const id = String(pid || '').trim().toUpperCase();
      if (!id || seenIds.has(id)) return;
      seenIds.add(id);
      const base = _hoBaseCode(id);
      if (base) matchBases.add(base);
      const cat = hoProjects.find((p) => String(p.id || '').toUpperCase() === id)
        || hoProjects.find((p) => _hoBaseCode(p.id) === base);
      matchedProjects.push({
        id: cat?.id || id,
        base,
        label: fallbackLabel || cat?.d || cat?.c || id,
        denominacion: cat?.d || '',
        cliente: cat?.c || '',
        direccion: cat?.dir || '',
        poblacion: cat?.p || '',
        viaAlias,
      });
    };

    // 1. Alias verificados (priorizar los más específicos = más tokens / más largos)
    const matchedAliases = [];
    hoAliases.forEach((al) => {
      const toks = (al.tokens || []).map((t) => norm(t)).filter(Boolean);
      if (!toks.length) return;
      const ok = toks.every((t) => {
        if (t.length <= 3) {
          return new RegExp(`(^|\\s)${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`).test(qFixedWords);
        }
        return qFixedWords.includes(t);
      });
      if (ok) {
        matchedAliases.push({ ...al, score: toks.length * 100 + toks.join('').length });
      }
    });
    matchedAliases.sort((a, b) => b.score - a.score);
    if (matchedAliases.length > 0) {
      const top = matchedAliases[0];
      aliasLabel = top.label || '';
      pushProject(top.id, top.label, true);
      // Si pertenece a un grupo hermano (ej. SIFU Famades / SSCC Centrales), incluir los códigos relacionados
      const sib = _HO_SIBLING_GROUPS.find((grp) => grp.includes(String(top.id || '').toUpperCase()));
      if (sib) {
        sib.forEach((code) => pushProject(code, '', true));
      }
    }

    // 2. Búsqueda directa en catálogo oficial SAP HO (por código de proyecto, denominación, cliente o dirección)
    if (hoProjects.length) {
      const sigTokens = tokens.filter((t) => t.length >= 3);
      for (let i = 0; i < hoProjects.length; i++) {
        const p = hoProjects[i];
        const pidU = String(p.id || '').toUpperCase();
        const hay = norm(`${p.id} ${p.d} ${p.c} ${p.dir} ${p.p}`);
        if (pidU === cacheKey || (cacheKey.length >= 6 && pidU.includes(cacheKey))) {
          pushProject(p.id, p.d || p.c, false);
        } else if (sigTokens.length > 0 && sigTokens.every((t) => hay.includes(t))) {
          // Deduplicar por base_code para no repetir -P1 / -P2-C001 / -P2-C018 en el catálogo visual
          const b = _hoBaseCode(p.id);
          if (!matchBases.has(b)) {
            pushProject(p.id, p.d || p.c, false);
          }
        }
        if (matchedProjects.length >= 6) break;
      }
    }

    const res = {
      primaryId: matchedProjects[0]?.id || '',
      primaryBase: matchedProjects[0]?.base || '',
      matchedProjects,
      matchBases,
      aliasLabel,
      tokens: tokens.filter((t) => t.length >= 3),
    };
    if (_hoResolveCache.size > 600) _hoResolveCache.clear();
    _hoResolveCache.set(cacheKey, res);
    return res;
  }

  function _recencyMeta(isoDate) {
    if (!isoDate) return { days: 99999, label: 'Sin fecha', color: '#64748b', bg: '#f1f5f9', barColor: '#94a3b8' };
    const todayStr = new Date().toISOString().slice(0, 10);
    const d1 = new Date(`${todayStr}T12:00:00`);
    const d2 = new Date(`${String(isoDate).slice(0, 10)}T12:00:00`);
    const diff = Math.round((d1 - d2) / 86400000);
    if (isNaN(diff)) return { days: 99999, label: isoDate, color: '#64748b', bg: '#f1f5f9', barColor: '#94a3b8' };
    if (diff <= 0) return { days: 0, label: diff < 0 ? `Prog. ${fmtShortExcelDate(isoDate)}` : '🔥 HOY', color: '#047857', bg: '#dcfce7', barColor: '#10b981' };
    if (diff === 1) return { days: 1, label: '⚡ Ayer', color: '#047857', bg: '#dcfce7', barColor: '#10b981' };
    if (diff <= 14) return { days: diff, label: `Hace ${diff}d`, color: '#047857', bg: '#dcfce7', barColor: '#10b981' };
    if (diff <= 45) return { days: diff, label: `Hace ${diff}d`, color: '#1d4ed8', bg: '#dbeafe', barColor: '#3b82f6' };
    if (diff <= 180) return { days: diff, label: `Hace ${Math.round(diff / 30)}m`, color: '#1d4ed8', bg: '#eff6ff', barColor: '#60a5fa' };
    if (diff <= 365) return { days: diff, label: `Hace ${Math.round(diff / 30)}m`, color: '#b45309', bg: '#fef3c7', barColor: '#f59e0b' };
    return { days: diff, label: `Hace ${(diff / 365).toFixed(1).replace('.0', '')}a`, color: '#64748b', bg: '#f1f5f9', barColor: '#94a3b8' };
  }

  const _EXCLUDED_COPILOT_WORKERS = [
    'ALBA VALVERDE', 'ALEJANDRO VASALLO', 'AMANDA PAOLA', 'CARLA PLA',
    'JAVIER ALFOCEA', 'JOAQUIN MARIO', 'JULIO ORTIZ', 'SERGIO TOMAS',
    'YULIANO', 'YOVANY', 'MARC', 'MARIO',
    // Excluidos definitivos solicitados por Operaciones
    'ARTURO RODRIGUEZ', 'CRISTALES CAPGEMINI', 'CAPGEMINI', 'CARMEN FERNANDEZ',
    'CUBIERTO', 'CUBRIR A FRAN', 'CUBRIR', 'ANDY RUEDA', 'DESCUBIERTO',
    'LAURA', 'QUESADA', 'JORDI DELGADO', 'JARAMILLO', 'CESAR WINDSOR',
  ];

  // Plantilla OFICIAL real de Brigadas y Emergencias (pestaña TRABAJADORES de DESCUBIERTOS-LIMPIEZA.xlsx)
  const _OFFICIAL_TRABAJADORES = [
    { nombre: 'Sergio Cunalata',        es_brigada: 1, es_emergencias: 0, estado: 'BAJA_IT', vehiculo_empresa: 0, vehiculo_propio: 0, tiene_moto: 0, matricula: '',         aliases: ['SERGIO CUNALATA', 'CUNALATA'] },
    { nombre: 'Jonathan Sena',          es_brigada: 1, es_emergencias: 0, estado: 'ACTIVO',  vehiculo_empresa: 0, vehiculo_propio: 0, tiene_moto: 0, matricula: '',         aliases: ['JONATHAN SENA', 'JONATHAN'] },
    { nombre: 'Antonio Fernandez Bria', es_brigada: 1, es_emergencias: 0, estado: 'BAJA_IT', vehiculo_empresa: 1, vehiculo_propio: 0, tiene_moto: 0, matricula: '2487 MKM', aliases: ['ANTONIO FERNANDEZ BRIA', 'ANTONIO FERNANDEZ'] },
    { nombre: 'Aitor Feijoo',           es_brigada: 1, es_emergencias: 0, estado: 'ACTIVO',  vehiculo_empresa: 1, vehiculo_propio: 0, tiene_moto: 0, matricula: '4261 MBV', aliases: ['AITOR FEIJOO', 'AITOR'] },
    { nombre: 'Ramón Bernal',           es_brigada: 1, es_emergencias: 0, estado: 'ACTIVO',  vehiculo_empresa: 0, vehiculo_propio: 1, tiene_moto: 0, matricula: '',         aliases: ['RAMON BERNAL', 'RAMON'] },
    { nombre: 'Pere Queralt',           es_brigada: 1, es_emergencias: 0, estado: 'ACTIVO',  vehiculo_empresa: 0, vehiculo_propio: 1, tiene_moto: 0, matricula: '',         aliases: ['PERE QUERALT', 'PERE'] },
    { nombre: 'Lupe Villanueva',        es_brigada: 0, es_emergencias: 1, estado: 'ACTIVO',  vehiculo_empresa: 0, vehiculo_propio: 0, tiene_moto: 1, matricula: '',         aliases: ['LUPE VILLANUEVA', 'LUPE'] },
    { nombre: 'Maria Luisa Lezcano',    es_brigada: 0, es_emergencias: 1, estado: 'BAJA_IT', vehiculo_empresa: 0, vehiculo_propio: 1, tiene_moto: 0, matricula: '',         aliases: ['MARIA LUISA LEZCANO', 'M LUISA LEZCANO', 'MARIA LUISA'] },
    { nombre: 'Jesus Aylagas',          es_brigada: 0, es_emergencias: 1, estado: 'ACTIVO',  vehiculo_empresa: 0, vehiculo_propio: 0, tiene_moto: 0, matricula: '',         aliases: ['JESUS AYLAGAS', 'AYLAGAS', 'JESUS'] },
    { nombre: 'Monica Lafuente',        es_brigada: 0, es_emergencias: 1, estado: 'ACTIVO',  vehiculo_empresa: 0, vehiculo_propio: 1, tiene_moto: 1, matricula: '',         aliases: ['MONICA LAFUENTE', 'MONICA'] },
    { nombre: 'Gloria Edith Franco',    es_brigada: 0, es_emergencias: 1, estado: 'ACTIVO',  vehiculo_empresa: 0, vehiculo_propio: 0, tiene_moto: 1, matricula: '',         aliases: ['GLORIA EDITH FRANCO', 'GLORIA FRANCO', 'GLORIA'] },
    { nombre: 'Andrea Pimenta',         es_brigada: 0, es_emergencias: 1, estado: 'ACTIVO',  vehiculo_empresa: 0, vehiculo_propio: 0, tiene_moto: 1, matricula: '',         aliases: ['ANDREA PIMENTA', 'ANDREA'] },
    { nombre: 'Meritxell Galindo',      es_brigada: 0, es_emergencias: 1, estado: 'ACTIVO',  vehiculo_empresa: 0, vehiculo_propio: 0, tiene_moto: 1, matricula: '',         aliases: ['MERITXELL GALINDO', 'MERITXELL'] },
    { nombre: 'Manuel Gomez Pachon',    es_brigada: 1, es_emergencias: 0, estado: 'BAJA_IT', vehiculo_empresa: 0, vehiculo_propio: 0, tiene_moto: 0, matricula: '',         aliases: ['MANUEL GOMEZ PACHON', 'MANUEL GOMEZ'] },
    { nombre: 'Roberto Feijo',          es_brigada: 1, es_emergencias: 0, estado: 'ACTIVO',  vehiculo_empresa: 0, vehiculo_propio: 0, tiene_moto: 1, matricula: '',         aliases: ['ROBERTO FEIJO', 'ROBER FEIJO', 'ROBERTO'] },
    { nombre: 'Angie Jaqueline',        es_brigada: 0, es_emergencias: 1, estado: 'ACTIVO',  vehiculo_empresa: 0, vehiculo_propio: 1, tiene_moto: 1, matricula: '',         aliases: ['ANGIE JAQUELINE', 'ANGY JAQUELIN', 'ANGIE'] },
    { nombre: 'Niculai Sorin',          es_brigada: 0, es_emergencias: 1, estado: 'ACTIVO',  vehiculo_empresa: 0, vehiculo_propio: 1, tiene_moto: 0, matricula: '',         aliases: ['NICULAI SORIN', 'SORIN'] },
    { nombre: 'Carlos Alfredo Medrano', es_brigada: 0, es_emergencias: 1, estado: 'ACTIVO',  vehiculo_empresa: 1, vehiculo_propio: 0, tiene_moto: 0, matricula: '0992 NLK', aliases: ['CARLOS ALFREDO MEDRANO', 'CARLOS MEDRANO', 'CAROS MEDRANO'] },
    { nombre: 'Ibrahim',                es_brigada: 0, es_emergencias: 1, estado: 'ACTIVO',  vehiculo_empresa: 0, vehiculo_propio: 1, tiene_moto: 0, matricula: '',         aliases: ['IBRAHIM'] },
    // Suplentes activos de las bajas IT (columnas 1º y 2º SUPLENTE de TRABAJADORES)
    { nombre: 'Luis Navarro',           es_brigada: 1, es_emergencias: 0, estado: 'ACTIVO',  vehiculo_empresa: 1, vehiculo_propio: 0, tiene_moto: 0, matricula: '2487 MKM', aliases: ['LUIS NAVARRO'] },
    { nombre: 'David Fernandez',        es_brigada: 1, es_emergencias: 0, estado: 'ACTIVO',  vehiculo_empresa: 0, vehiculo_propio: 0, tiene_moto: 0, matricula: '',         aliases: ['DAVID FERNANDEZ'] },
    { nombre: 'David Medina',           es_brigada: 1, es_emergencias: 0, estado: 'ACTIVO',  vehiculo_empresa: 0, vehiculo_propio: 0, tiene_moto: 0, matricula: '',         aliases: ['DAVID MEDINA', 'DAVID MEDINA ESCOZ'] },
  ];

  function _matchOfficialWorker(rawName) {
    const rn = norm(rawName);
    if (!rn) return null;
    for (let i = 0; i < _OFFICIAL_TRABAJADORES.length; i++) {
      const of = _OFFICIAL_TRABAJADORES[i];
      if (rn === norm(of.nombre) || of.aliases.some((a) => rn === a || (a.length >= 6 && rn.includes(a)))) {
        return of;
      }
      if (_samePersonFuzzy(rn, of.nombre)) return of;
    }
    return null;
  }

  function _buildOfficialRoster(rawWorkers) {
    const src = Array.isArray(rawWorkers) ? rawWorkers : [];
    return _OFFICIAL_TRABAJADORES.map((of, idx) => {
      // Buscar ficha existente en BD/Supabase para heredar teléfono, población, zona, id, dni
      const matches = src.filter((w) => {
        const wn = norm(w?.nombre);
        if (!wn) return false;
        return wn === norm(of.nombre) || of.aliases.includes(wn) || _samePersonFuzzy(wn, of.nombre);
      });
      // Preferir el registro que tenga teléfono o población
      matches.sort((a, b) => ((b.telefono ? 2 : 0) + (b.poblacion ? 1 : 0)) - ((a.telefono ? 2 : 0) + (a.poblacion ? 1 : 0)));
      const base = matches[0] || {};
      return {
        ...base,
        id: base.id || (9000 + idx),
        nombre: of.nombre,
        es_brigada: of.es_brigada,
        es_emergencias: of.es_emergencias,
        en_equipo_gerard: 1,
        estado: of.estado,
        vehiculo_empresa: of.vehiculo_empresa,
        vehiculo_propio: of.vehiculo_propio,
        tiene_moto: of.tiene_moto,
        matricula: of.matricula || base.matricula || '',
        max_horas_dia: Number(base.max_horas_dia || 8),
        zona_operativa: base.zona_operativa || 'BCN_METRO',
        poblacion: base.poblacion || '',
        telefono: base.telefono || '',
        _aliases: of.aliases,
      };
    });
  }

  function _isWorkerExcluded(wOrName) {
    if (wOrName && typeof wOrName === 'object' && wOrName.estado === 'NO_DISPONIBLE') return true;
    const wn = norm(typeof wOrName === 'object' ? wOrName?.nombre : wOrName);
    if (!wn) return true;
    const lettersOnly = wn.replace(/[^A-Z]/g, '');
    if (lettersOnly.length < 3) return true;
    return _EXCLUDED_COPILOT_WORKERS.some((ex) => {
      if (ex.length <= 6 && !ex.includes(' ')) {
        return new RegExp(`(^|\\s)${ex}(\\s|$)`).test(wn);
      }
      return wn.includes(ex);
    });
  }

  function _samePersonFuzzy(nameA, nameB) {
    const a = norm(nameA);
    const b = norm(nameB);
    if (!a || !b) return false;
    if (a === b || a.startsWith(b) || b.startsWith(a)) return true;
    const ta = a.split(' ').filter((x) => x.length >= 3);
    const tb = b.split(' ').filter((x) => x.length >= 3);
    if (!ta.length || !tb.length) return false;
    // Coincidencia por prefijo de nombre (5+ chars: ROBER/ROBERTO, JONAT/JONATHAN) + mismo apellido
    const p1 = ta[0].slice(0, 5);
    const p2 = tb[0].slice(0, 5);
    const firstOk = p1.length >= 4 && (ta[0].startsWith(p2) || tb[0].startsWith(p1));
    if (firstOk && ta.length >= 2 && tb.length >= 2) {
      const restA = ta.slice(1);
      const restB = tb.slice(1);
      if (restA.some((x) => restB.some((y) => x.slice(0, 5) === y.slice(0, 5)))) return true;
    }
    return false;
  }

  function _getWorkerVacations(workerName, workerId, refDate) {
    const seed = window.BRIGADAS_BCN_DATA || {};
    const absences = (state.absences && state.absences.length ? state.absences : seed.absences) || [];
    const dRef = String(refDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const msRef = new Date(`${dRef}T12:00:00`).getTime();

    let activeVac = null;
    let upcomingVac = null;
    let minDaysUntil = 9999;

    absences.forEach((a) => {
      if (String(a.estado || '').toUpperCase() === 'DENEGADA') return;
      const idMatch = workerId != null && Number(a.worker_id) === Number(workerId);
      const nameMatch = _samePersonFuzzy(a.worker_name || '', workerName || '');
      if (!idMatch && !nameMatch) return;

      const f1 = String(a.fecha_inicio || '').slice(0, 10);
      const f2 = String(a.fecha_fin || f1).slice(0, 10);
      if (!f1) return;

      if (f1 <= dRef && f2 >= dRef) {
        const daysLeft = Math.max(0, Math.round((new Date(`${f2}T12:00:00`).getTime() - msRef) / 86400000));
        activeVac = { ...a, fecha_inicio: f1, fecha_fin: f2, daysLeft };
      } else if (f1 > dRef) {
        const daysUntil = Math.round((new Date(`${f1}T12:00:00`).getTime() - msRef) / 86400000);
        if (daysUntil >= 1 && daysUntil <= 35 && daysUntil < minDaysUntil) {
          minDaysUntil = daysUntil;
          upcomingVac = { ...a, fecha_inicio: f1, fecha_fin: f2, daysUntil };
        }
      }
    });

    return { activeVac, upcomingVac };
  }

  function _workerLiveProfile(workerName, targetDate, workers, uncoveredAll) {
    const seed = window.BRIGADAS_BCN_DATA || {};
    const medical = (state.medical && state.medical.length ? state.medical : seed.medical) || [];
    const wn = norm(workerName);
    const firstTok = wn.split(' ')[0] || '';
    const wRec = workers.find((w) => {
      const n = norm(w.nombre);
      return n === wn || (firstTok.length >= 4 && (n.startsWith(wn) || wn.startsWith(n)));
    }) || null;

    const fechaRef = targetDate || new Date().toISOString().slice(0, 10);
    let blockReason = '';
    if (wRec && wRec.estado && wRec.estado !== 'ACTIVO') {
      blockReason = wRec.estado.replace(/_/g, ' ');
    }
    const { activeVac, upcomingVac } = _getWorkerVacations(wRec?.nombre || workerName, wRec?.id, fechaRef);
    if (activeVac) {
      blockReason = `🏖️ ${activeVac.tipo || 'VACACIONES'} (${fmtShortExcelDate(activeVac.fecha_inicio)}–${fmtShortExcelDate(activeVac.fecha_fin)})`;
    }
    if (wRec) {
      const med = medical.find((m) => (Number(m.worker_id) === Number(wRec.id) || _samePersonFuzzy(m.worker_name || '', wRec.nombre)) && m.fecha === fechaRef);
      if (med && !blockReason) blockReason = `🩺 ${med.tipo || 'MÉDICO'} ${med.hora_inicio || ''}${med.hora_fin ? '-' + med.hora_fin : ''}`;
    }

    // Carga del día en uncovered (con lista de franjas para detectar solapes reales)
    let horasDia = 0;
    let serviciosDia = 0;
    const dayItems = [];
    const seenIds = new Set();
    const listDay = [...(state.uncovered || []), ...(uncoveredAll || [])];
    listDay.forEach((u) => {
      if (u.fecha !== fechaRef) return;
      const uk = u.code || `id_${u.id}`;
      if (seenIds.has(uk)) return;
      seenIds.add(uk);
      const t = norm(u.trabajador_texto || u.assigned_worker_name || '');
      if (!t || t === 'DESCUBIERTO') return;
      if (t === wn || (firstTok.length >= 4 && (t === firstTok || t.startsWith(wn) || wn.startsWith(t)))) {
        horasDia += Number(u.horas || 0);
        serviciosDia++;
        dayItems.push({
          id: u.id,
          cliente: u.cliente,
          hora_inicio: u.hora_inicio || '',
          hora_fin: u.hora_fin || '',
          horas: Number(u.horas || 0),
          zona: u.zona_operativa || '',
        });
      }
    });

    const maxH = Number(wRec?.max_horas_dia || 8);
    return {
      worker: wRec,
      telefono: wRec?.telefono || '',
      poblacion: wRec?.poblacion || '',
      zona: wRec?.zona_operativa || '',
      vehiculo: wRec?.vehiculo_empresa ? '🚐 Veh. empresa' : wRec?.vehiculo_propio ? '🚗 Coche propio' : wRec?.tiene_moto ? '🛵 Moto' : '',
      hasVehicle: Boolean(wRec?.vehiculo_empresa || wRec?.vehiculo_propio || wRec?.tiene_moto),
      blockReason,
      activeVac,
      upcomingVac,
      horasDia: Math.round(horasDia * 10) / 10,
      serviciosDia,
      dayItems,
      maxH,
      libresH: Math.max(0, Math.round((maxH - horasDia) * 10) / 10),
      fechaRef,
    };
  }

  function _isoOffsetDays(days) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return d.toISOString().slice(0, 10);
  }

  function _minGapMinutes(h1Ini, h1Fin, h2Ini, h2Fin) {
    const a1 = toMin(h1Ini), b1 = toMin(h1Fin), a2 = toMin(h2Ini), b2 = toMin(h2Fin);
    if (a1 == null || b1 == null || a2 == null || b2 == null) return 999;
    if (a1 < b2 && a2 < b1) return -1; // Solape
    if (b1 <= a2) return a2 - b1;
    if (b2 <= a1) return a1 - b2;
    return 999;
  }

  /**
   * MOTOR DE INTELIGENCIA OPERATIVA DIARIA (Plan Mañana / Día Objetivo)
   * Analiza todos los servicios del día, detecta conflictos, calcula picos horarios,
   * propone un Plan Óptimo global sin solapes (scoring multi-factor SAP HO + recencia + CAE + zona + carga)
   * y genera el Radar de Plantilla Disponible.
   */
  // --------------------------------------------------------------------------
  // 🗺️ MOTOR DE PLANIFICACIÓN DE RUTAS, TRASLADOS Y TIMELINE (06:00–22:00)
  // --------------------------------------------------------------------------

  const _ZONE_CORRIDORS = [
    { key: 'BAIX_LLOBREGAT', label: 'Baix Llobregat', re: /CORNELLA|VILADECANS|PRAT|AEROPUERTO|GAVA|CASTELLDEFELS|SANT BOI|ESPLUGUES|SANT JOAN DESPI|SANT FELIU|MARTORELL|ABRERA|MOLINS|CERVELLO|PALLEJA|TINTORE|VUELING|IDOM/ },
    { key: 'HOSPITALET', label: "L'Hospitalet", re: /HOSPITALET|BELLVITGE|GRAN VIA|FIRA|EUROPA/ },
    { key: 'VALLES', label: 'Vallès', re: /SABADELL|TERRASSA|SANT CUGAT|CERDANYOLA|RUBI|BARBERA|RIPOLLET|GRANOLLERS|MOLLET|MONTCADA|PARETS|MONTMELO|POLINYA|PALAU/ },
    { key: 'BESOS_MARESME', label: 'Besòs / Maresme', re: /BADALONA|SANTA COLOMA|SANT ADRIA|MATARO|PREMIA|MASNOU|VILASSAR|MONTGAT|TIANA/ },
    { key: 'BCN_CIUDAD', label: 'BCN Ciudad', re: /BARCELONA|DIAGONAL|EIXAMPLE|POBLENOU|SANTS|ZONA FRANCA|22@|SSCC|CENTRALES|CONCENTRIX|CAPGEMINI|SYRA|UNISONO|SOSMATIC|SOMOS|FOTOGRAFIC|EYSA|GAM/ },
  ];

  function _inferZoneCorridor(text, fallbackZona) {
    const t = norm(`${text || ''} ${fallbackZona || ''}`);
    for (const z of _ZONE_CORRIDORS) {
      if (z.re.test(t)) return { key: z.key, label: z.label };
    }
    if (fallbackZona && norm(fallbackZona) !== 'BCN_METRO') {
      return { key: norm(fallbackZona), label: String(fallbackZona) };
    }
    return { key: 'BCN_METRO', label: 'BCN Metro' };
  }

  function _workerMobility(w) {
    if (!w) return { icon: '🚇', label: 'T.P.', hasVehicle: false };
    if (w.vehiculo_empresa) return { icon: '🚐', label: 'Furgoneta', hasVehicle: true };
    if (w.vehiculo_propio) return { icon: '🚗', label: 'Coche', hasVehicle: true };
    if (w.tiene_moto) return { icon: '🏍️', label: 'Moto', hasVehicle: true };
    return { icon: '🚇', label: 'T.P.', hasVehicle: false };
  }

  function _evalTransition(prevItem, nextItem, worker) {
    const e1 = toMin(prevItem?.hora_fin);
    const s2 = toMin(nextItem?.hora_inicio);
    if (e1 == null || s2 == null) return { gapMin: null, sameZone: true, status: 'ok', label: 'Sin horario' };
    const gapMin = s2 - e1;
    const z1 = prevItem.zoneKey || 'BCN_METRO';
    const z2 = nextItem.zoneKey || 'BCN_METRO';
    const sameZone = z1 === z2 || z1 === 'BCN_METRO' || z2 === 'BCN_METRO';
    const mob = _workerMobility(worker);
    if (gapMin < 0) return { gapMin, sameZone, status: 'bad', label: `⛔ Solape (${Math.abs(gapMin)}m)` };
    const minNeeded = sameZone ? (mob.hasVehicle ? 15 : 25) : (mob.hasVehicle ? 30 : 45);
    if (gapMin < minNeeded) {
      return { gapMin, sameZone, status: 'tight', label: `⚠️ ${gapMin}m justo · ${sameZone ? 'misma zona' : 'cambio zona'} (${mob.icon})` };
    }
    if (gapMin <= 120) {
      return { gapMin, sameZone, status: 'ok', label: `✅ ${gapMin}m traslado · ${sameZone ? 'misma zona' : 'cambio zona'} (${mob.icon})` };
    }
    const hrs = Math.round((gapMin / 60) * 10) / 10;
    return { gapMin, sameZone, status: 'split', label: `⏸️ Turno partido (${hrs}h pausa)` };
  }

  function _computeFreeWindows(items) {
    const START = 360; // 06:00
    const END = 1320;  // 22:00
    const busy = (items || [])
      .map((it) => ({ a: toMin(it.hora_inicio), b: toMin(it.hora_fin) }))
      .filter((x) => x.a != null && x.b != null && x.b > x.a)
      .sort((x, y) => x.a - y.a);
    if (!busy.length) return ['06:00–22:00 (todo el día)'];
    const fmtM = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const wins = [];
    let cur = START;
    busy.forEach((b) => {
      const aClamped = Math.max(START, b.a);
      const bClamped = Math.min(END, b.b);
      if (aClamped - cur >= 90) wins.push(`${fmtM(cur)}–${fmtM(aClamped)}`);
      if (bClamped > cur) cur = bClamped;
    });
    if (END - cur >= 90) wins.push(`${fmtM(cur)}–${fmtM(END)}`);
    return wins;
  }

  function _renderTimelineBar(stops, highlightRow = null) {
    const START = 360; // 06:00
    const SPAN = 960;  // 16h hasta 22:00
    const toPct = (min) => Math.max(0, Math.min(100, ((min - START) / SPAN) * 100));

    const blocksHtml = (stops || []).map((st) => {
      const a = toMin(st.hora_inicio);
      const b = toMin(st.hora_fin);
      if (a == null || b == null || b <= a) return '';
      const left = toPct(a);
      const width = Math.max(3, toPct(b) - left);
      const cls = st.confirmed ? 'is-conf' : 'is-prop';
      return `<div class="bbcn-tl-block ${cls}" style="left:${left.toFixed(1)}%;width:${width.toFixed(1)}%;" title="${esc(st.hora_inicio)}–${esc(st.hora_fin)} · ${esc(st.cliente)} (${st.confirmed ? 'Confirmado' : 'Propuesto'})"></div>`;
    }).join('');

    let targetHtml = '';
    if (highlightRow && highlightRow.hora_inicio && highlightRow.hora_fin) {
      const a = toMin(highlightRow.hora_inicio);
      const b = toMin(highlightRow.hora_fin);
      if (a != null && b != null && b > a) {
        const left = toPct(a);
        const width = Math.max(3, toPct(b) - left);
        targetHtml = `<div class="bbcn-tl-target" style="left:${left.toFixed(1)}%;width:${width.toFixed(1)}%;" title="Franja a cubrir: ${esc(highlightRow.hora_inicio)}–${esc(highlightRow.hora_fin)}"></div>`;
      }
    }

    return `
      <div class="bbcn-tl-wrap">
        <div class="bbcn-tl-track">
          <div class="bbcn-tl-tick" style="left:25%;"></div>
          <div class="bbcn-tl-tick" style="left:50%;"></div>
          <div class="bbcn-tl-tick" style="left:75%;"></div>
          ${blocksHtml}
          ${targetHtml}
        </div>
        <div class="bbcn-tl-axis">
          <span>06h</span><span>10h</span><span>14h</span><span>18h</span><span>22h</span>
        </div>
      </div>`;
  }

  function buildDayIntelligencePlan(customDate) {
    const { uncovered, cae, workers, saphoHistory } = getAllHistoricalRecords();
    const seed = window.BRIGADAS_BCN_DATA || {};
    const medical = (state.medical && state.medical.length ? state.medical : seed.medical) || [];

    const todayIso = toLocalIso(new Date());
    const targetDate = String(customDate || state.copilotPlanDate || getNextBusinessDayIso()).slice(0, 10);
    const planCacheKey = `${targetDate}|${state.lastLiveHash || ''}|${(state.uncovered || []).length}|${(state.absences || []).length}|${workers.length}|${medical.length}|${cae.length}`;
    if (_planCache.has(planCacheKey)) return _planCache.get(planCacheKey);

    const sapIdx = _getSapIndex(saphoHistory);
    const caeIdx = _getCaeIndex(cae);

    // 1. Servicios únicos del día objetivo
    const dayRows = [];
    const seen = new Set();
    [...(state.uncovered || []), ...(uncovered || [])].forEach((u) => {
      if (u.fecha !== targetDate) return;
      const k = u.code || `id_${u.id}`;
      if (seen.has(k)) return;
      seen.add(k);
      if (String(u.estado || '').toUpperCase() === 'CANCELADO') return;
      dayRows.push(u);
    });

    // Operarios activos esta semana (para distinguir brigada habitual real vs plantilla secundaria)
    const weekSet = new Set(getDisplayWeekDays(targetDate));
    const activeWeekWorkers = new Set();
    (state.uncovered || []).forEach((u) => {
      if (!weekSet.has(u.fecha)) return;
      const t = norm(u.trabajador_texto || u.assigned_worker_name || '');
      if (t && t !== 'DESCUBIERTO') activeWeekWorkers.add(t);
    });

    const isRowUnassigned = (u) => {
      const t = norm(u.trabajador_texto || u.assigned_worker_name || '');
      return !t || t === 'DESCUBIERTO' || t.startsWith('PARA EL') || String(u.estado || '').toUpperCase() === 'PENDIENTE';
    };

    const pendingRows = dayRows.filter(isRowUnassigned);
    const coveredRows = dayRows.filter((u) => !isRowUnassigned(u));
    const pendingHours = Math.round(pendingRows.reduce((s, u) => s + Number(u.horas || 0), 0) * 10) / 10;
    const coveredHours = Math.round(coveredRows.reduce((s, u) => s + Number(u.horas || 0), 0) * 10) / 10;

    // 2. Picos por franja horaria
    const slots = {
      manana: { label: '🌅 Mañana', sub: '06–12h', cov: 0, pend: 0 },
      mediodia: { label: '☀️ Mediodía', sub: '12–16h', cov: 0, pend: 0 },
      tarde: { label: '🌆 Tarde', sub: '16–22h', cov: 0, pend: 0 },
    };
    dayRows.forEach((u) => {
      const m = toMin(u.hora_inicio);
      const bucket = m == null || m < 720 ? slots.manana : m < 960 ? slots.mediodia : slots.tarde;
      if (isRowUnassigned(u)) bucket.pend++;
      else bucket.cov++;
    });

    // 3. Agenda virtual por trabajador: SOLO plantilla real oficial (pestaña TRABAJADORES)
    const activeWorkers = _buildOfficialRoster(workers);

    const virtualSched = {};
    const vacAlertsActive = [];
    const vacAlertsUpcoming = [];

    activeWorkers.forEach((w) => {
      const wn = norm(w.nombre);
      let blockReason = '';
      if (w.estado && w.estado !== 'ACTIVO') blockReason = w.estado.replace(/_/g, ' ');
      const { activeVac, upcomingVac } = _getWorkerVacations(w.nombre, w.id, targetDate);
      if (activeVac) {
        blockReason = `🏖️ VACACIONES (${fmtShortExcelDate(activeVac.fecha_inicio)}–${fmtShortExcelDate(activeVac.fecha_fin)})`;
        if (!vacAlertsActive.some((x) => _samePersonFuzzy(x.worker.nombre, w.nombre))) {
          vacAlertsActive.push({ worker: w, vac: activeVac });
        }
      } else if (upcomingVac) {
        if (!vacAlertsUpcoming.some((x) => _samePersonFuzzy(x.worker.nombre, w.nombre))) {
          vacAlertsUpcoming.push({ worker: w, vac: upcomingVac });
        }
      }
      const meds = medical.filter((m) => (Number(m.worker_id) === Number(w.id) || _samePersonFuzzy(m.worker_name || '', w.nombre)) && m.fecha === targetDate);
      const wZone = _inferZoneCorridor(w.poblacion || '', w.zona_operativa || '');
      const isHabitual = Boolean(
        w.es_brigada === 1 ||
        w.es_emergencias === 1 ||
        Array.from(activeWeekWorkers).some((aw) => _samePersonFuzzy(aw, w.nombre))
      );
      virtualSched[wn] = {
        worker: w,
        zone: wZone,
        mobility: _workerMobility(w),
        isHabitual,
        items: [], // confirmados + propuestos
        horas: 0,
        maxH: Number(w.max_horas_dia || 8),
        blockReason,
        activeVac,
        upcomingVac,
        meds,
      };
    });
    vacAlertsUpcoming.sort((a, b) => a.vac.daysUntil - b.vac.daysUntil);

    const matchWorkerKey = (rawName) => {
      const t = norm(rawName);
      if (!t || t === 'DESCUBIERTO') return null;
      if (virtualSched[t]) return t;
      const of = _matchOfficialWorker(t);
      if (of) {
        const ok = norm(of.nombre);
        if (virtualSched[ok]) return ok;
      }
      const ft = t.split(' ')[0];
      if (ft.length < 4) return null;
      return Object.keys(virtualSched).find((k) => _samePersonFuzzy(k, t)) || null;
    };

    // Cargar servicios YA cubiertos y detectar conflictos reales
    const conflicts = [];
    coveredRows.forEach((u) => {
      const tRaw = (u.trabajador_texto && u.trabajador_texto.trim()) || u.assigned_worker_name || '';
      const wk = matchWorkerKey(tRaw);
      if (!wk) return;
      const sc = virtualSched[wk];
      const hoU = resolveHoProjects(u.cliente);
      const svcZone = _inferZoneCorridor(`${u.cliente} ${hoU.matchedProjects[0]?.poblacion || ''}`, u.zona_operativa);
      if (sc.blockReason) {
        conflicts.push({ type: 'ABSENCE', rowId: u.id, text: `${sc.worker.nombre} está de ${sc.blockReason} pero asignado a ${u.cliente}` });
      }
      sc.meds.forEach((m) => {
        if (!m.hora_inicio || !m.hora_fin || overlap(u.hora_inicio, u.hora_fin, m.hora_inicio, m.hora_fin)) {
          conflicts.push({ type: 'MEDICAL', rowId: u.id, text: `${sc.worker.nombre} tiene visita médica (${m.hora_inicio || 'día'}) y está en ${u.cliente} (${u.hora_inicio || ''})` });
        }
      });
      sc.items.forEach((prev) => {
        if (overlap(prev.hora_inicio, prev.hora_fin, u.hora_inicio, u.hora_fin)) {
          conflicts.push({ type: 'OVERLAP', rowId: u.id, text: `Solape de ${sc.worker.nombre}: ${prev.cliente} (${prev.hora_inicio}-${prev.hora_fin}) y ${u.cliente} (${u.hora_inicio}-${u.hora_fin})` });
        }
      });
      const redCae = cae.find((c) => c.semaforo === 'ROJO' && _samePersonFuzzy(c.worker_name || '', sc.worker.nombre) && (norm(c.cliente).includes(norm(u.cliente)) || (hoU.primaryBase && resolveHoProjects(c.cliente).primaryBase === hoU.primaryBase)));
      if (redCae) {
        conflicts.push({ type: 'CAE', rowId: u.id, text: `CAE ROJO: ${sc.worker.nombre} en ${u.cliente} (${redCae.observaciones || 'bloqueado'})` });
      }
      sc.items.push({
        id: u.id,
        confirmed: true,
        cliente: u.cliente,
        hora_inicio: u.hora_inicio || '',
        hora_fin: u.hora_fin || '',
        horas: Number(u.horas || 0),
        zoneKey: svcZone.key,
        zoneLabel: svcZone.label,
        observaciones: u.observaciones || '',
      });
      sc.horas = Math.round((sc.horas + Number(u.horas || 0)) * 10) / 10;
    });

    Object.values(virtualSched).forEach((sc) => {
      if (sc.horas > sc.maxH + 0.5) {
        conflicts.push({ type: 'OVERLOAD', text: `Sobrecarga: ${sc.worker.nombre} suma ${sc.horas}h / ${sc.maxH}h máx.` });
      }
    });

    // 4. Planificador Óptimo de Rutas (CAE primero, luego cronológico 06h -> 22h para encadenar turnos compactos)
    const orderedPending = [...pendingRows].sort((a, b) =>
      (Number(b.requiere_cae || 0) - Number(a.requiere_cae || 0)) ||
      ((toMin(a.hora_inicio) ?? 9999) - (toMin(b.hora_inicio) ?? 9999)) ||
      (Number(b.horas || 0) - Number(a.horas || 0))
    );
    const proposals = [];

    orderedPending.forEach((u) => {
      const hoRes = resolveHoProjects(u.cliente);
      const uNorm = norm(u.cliente);
      const uHours = Number(u.horas || 0) || calcHours(u.hora_inicio, u.hora_fin) || 2;
      const svcZone = _inferZoneCorridor(`${u.cliente} ${hoRes.matchedProjects[0]?.poblacion || ''}`, u.zona_operativa);
      const candidates = [];

      Object.entries(virtualSched).forEach(([wk, sc]) => {
        if (sc.blockReason) return;
        if (sc.meds.some((m) => !m.hora_inicio || !m.hora_fin || overlap(u.hora_inicio, u.hora_fin, m.hora_inicio, m.hora_fin))) return;
        if (sc.items.some((it) => overlap(it.hora_inicio, it.hora_fin, u.hora_inicio, u.hora_fin))) return;
        if (sc.horas + uHours > sc.maxH + 0.5) return;

        // Validar traslado viable con servicios ya en su ruta
        let worstGap = 999;
        let chainMatch = null;
        let impossibleTransfer = false;
        sc.items.forEach((it) => {
          const g = _minGapMinutes(it.hora_inicio, it.hora_fin, u.hora_inicio, u.hora_fin);
          if (g >= 0 && g < worstGap) {
            worstGap = g;
            const sameZ = it.zoneKey === svcZone.key || it.zoneKey === 'BCN_METRO' || svcZone.key === 'BCN_METRO';
            const minReq = sameZ ? (sc.mobility.hasVehicle ? 15 : 25) : (sc.mobility.hasVehicle ? 25 : 40);
            if (g < minReq) impossibleTransfer = true;
            chainMatch = { gap: g, sameZ, prevCli: it.cliente };
          }
        });
        if (impossibleTransfer) return;

        const wFt = wk.split(' ')[0].slice(0, 4);
        const wCaeList = caeIdx.get(wFt) || [];
        const caeMatch = wCaeList.find((c) => {
          if (!_samePersonFuzzy(c._wn, wk)) return false;
          return c._cliNorm.includes(uNorm) || uNorm.includes(c._cliNorm) || (hoRes.primaryBase && resolveHoProjects(c.cliente).primaryBase === hoRes.primaryBase);
        });
        if (caeMatch?.semaforo === 'ROJO') return;

        // Historial SAP HO real (búsqueda O(1) por bucket de trabajador)
        let sapJorn = 0;
        let lastDate = '';
        const wSapList = sapIdx.get(wFt) || [];
        for (let si = 0; si < wSapList.length; si++) {
          const h = wSapList[si];
          if (!_samePersonFuzzy(h._wn, wk)) continue;
          const hit = (hoRes.matchBases.size > 0 && (hoRes.matchBases.has(h._base) || hoRes.matchBases.has(h._pidUp)))
            || (uNorm.length >= 4 && h._hay.includes(uNorm));
          if (hit) {
            sapJorn += Number(h.jornadas || 0);
            if (h._fecha && h._fecha <= todayIso && h._fecha > lastDate) lastDate = h._fecha;
          }
        }

        let score = 20;
        const reasons = [];
        if (sapJorn > 0) {
          score += 30;
          if (lastDate) {
            const rec = _recencyMeta(lastDate);
            if (rec.days <= 14) { score += 18; reasons.push(`Conoce (${rec.label.replace(/^[^\w]+/, '').toLowerCase()})`); }
            else if (rec.days <= 45) { score += 12; reasons.push(`Conoce (${rec.label.toLowerCase()})`); }
            else { score += 6; reasons.push(`${sapJorn}d SAP`); }
          } else {
            score += 6;
            reasons.push(`${sapJorn}d SAP`);
          }
        }
        if (caeMatch?.semaforo === 'VERDE') {
          score += 16;
          reasons.push('CAE OK');
        }
        if (sc.zone.key === svcZone.key) {
          score += 12;
          reasons.push(svcZone.label);
        }
        if (sc.mobility.hasVehicle) {
          score += sc.items.length > 0 ? 10 : 5;
        }
        // Priorizar encadenamiento eficiente en misma zona (compactar rutas!)
        if (chainMatch && chainMatch.gap >= 15 && chainMatch.gap <= 90) {
          score += chainMatch.sameZ ? 18 : 8;
          reasons.push(`Encadena +${chainMatch.gap}m`);
        } else if (sc.items.length > 0 && worstGap > 180) {
          score -= 8; // penalizar turno partido largo si hay alguien mejor
        }
        if (sc.isHabitual) score += 6;

        score = Math.max(10, Math.min(100, Math.round(score)));
        if (!reasons.length) reasons.push(`${sc.mobility.icon} ${sc.zone.label}`);
        const libresTras = Math.max(0, Math.round((sc.maxH - sc.horas - uHours) * 10) / 10);

        candidates.push({
          wk,
          worker: sc.worker,
          mobility: sc.mobility,
          zone: sc.zone,
          score,
          sapJorn,
          lastDate,
          cae: caeMatch?.semaforo || null,
          horasAntes: sc.horas,
          libresTras,
          reasons,
          shortReason: reasons.slice(0, 2).join(' · '),
        });
      });

      candidates.sort((a, b) => b.score - a.score || b.sapJorn - a.sapJorn || a.horasAntes - b.horasAntes);
      const best = candidates[0] || null;
      const alt = candidates[1] || null;
      if (best) {
        const sc = virtualSched[best.wk];
        sc.items.push({
          id: u.id,
          confirmed: false,
          cliente: u.cliente,
          hora_inicio: u.hora_inicio || '',
          hora_fin: u.hora_fin || '',
          horas: uHours,
          zoneKey: svcZone.key,
          zoneLabel: svcZone.label,
          observaciones: u.observaciones || '',
          reason: best.shortReason,
          score: best.score,
          alt,
        });
        sc.horas = Math.round((sc.horas + uHours) * 10) / 10;
      }
      proposals.push({
        uncovered: u,
        zone: svcZone,
        hoId: hoRes.primaryId,
        best,
        alt,
        totalCandidates: candidates.length,
        noCandidateReason: best ? '' : 'Sin operario libre sin solape/traslado viable',
      });
    });

    // 5. Construir RUTAS agrupadas por operario (confirmadas + propuestas ordenadas cronológicamente)
    const workerRoutes = [];
    Object.values(virtualSched).forEach((sc) => {
      if (!sc.items.length) return;
      const sortedStops = [...sc.items].sort((a, b) => (toMin(a.hora_inicio) ?? 9999) - (toMin(b.hora_inicio) ?? 9999));
      const stopsWithTrans = sortedStops.map((st, idx) => ({
        ...st,
        transitionFromPrev: idx > 0 ? _evalTransition(sortedStops[idx - 1], st, sc.worker) : null,
      }));
      const confirmedStops = stopsWithTrans.filter((s) => s.confirmed);
      const proposedStops = stopsWithTrans.filter((s) => !s.confirmed);
      const horasConfirmadas = Math.round(confirmedStops.reduce((s, x) => s + Number(x.horas || 0), 0) * 10) / 10;
      const horasPropuestas = Math.round(proposedStops.reduce((s, x) => s + Number(x.horas || 0), 0) * 10) / 10;
      const horasTotal = Math.round((horasConfirmadas + horasPropuestas) * 10) / 10;
      const ocupacionPct = Math.min(125, Math.round((horasTotal / Math.max(1, sc.maxH)) * 100));
      workerRoutes.push({
        worker: sc.worker,
        mobility: sc.mobility,
        zone: sc.zone,
        stops: stopsWithTrans,
        confirmedCount: confirmedStops.length,
        proposedCount: proposedStops.length,
        horasConfirmadas,
        horasPropuestas,
        horasTotal,
        maxH: sc.maxH,
        libres: Math.max(0, Math.round((sc.maxH - horasTotal) * 10) / 10),
        ocupacionPct,
        freeWindows: _computeFreeWindows(stopsWithTrans),
      });
    });

    // Ordenar rutas: primero las que tienen paradas por confirmar (con más paradas/horas), luego las confirmadas
    workerRoutes.sort((a, b) =>
      (b.proposedCount > 0 ? 1 : 0) - (a.proposedCount > 0 ? 1 : 0) ||
      b.proposedCount - a.proposedCount ||
      b.horasTotal - a.horasTotal ||
      a.worker.nombre.localeCompare(b.worker.nombre, 'es')
    );

    const unrouted = proposals.filter((p) => !p.best);
    const avgOccupancyPct = workerRoutes.length
      ? Math.round(workerRoutes.reduce((s, r) => s + Math.min(100, r.ocupacionPct), 0) / workerRoutes.length)
      : 0;

    // 6. Agenda real por operario (solo servicios confirmados, para Timeline de Huecos)
    const teamAgenda = Object.values(virtualSched).map((sc) => {
      const assignedItems = sc.items
        .filter((it) => it.confirmed)
        .sort((a, b) => (toMin(a.hora_inicio) ?? 9999) - (toMin(b.hora_inicio) ?? 9999));
      const horasAsig = Math.round(assignedItems.reduce((s, it) => s + Number(it.horas || 0), 0) * 10) / 10;
      const libres = sc.blockReason ? 0 : Math.max(0, Math.round((sc.maxH - horasAsig) * 10) / 10);
      return {
        worker: sc.worker,
        mobility: sc.mobility,
        zone: sc.zone,
        isHabitual: sc.isHabitual,
        items: assignedItems,
        freeWindows: sc.blockReason ? [] : _computeFreeWindows(assignedItems),
        horasAsig,
        maxH: sc.maxH,
        libres,
        blockReason: sc.blockReason,
        activeVac: sc.activeVac,
        upcomingVac: sc.upcomingVac,
        meds: sc.meds,
      };
    });

    const availRadar = teamAgenda
      .filter((a) => !a.blockReason)
      .map((a) => ({
        worker: a.worker,
        mobility: a.mobility,
        zone: a.zone,
        isHabitual: a.isHabitual,
        horasPlan: a.horasAsig,
        maxH: a.maxH,
        libres: a.libres,
        servicios: a.items.length,
        items: a.items,
        freeWindows: a.freeWindows,
        meds: a.meds,
        upcomingVac: a.upcomingVac,
      }))
      .sort((a, b) => (b.isHabitual ? 1 : 0) - (a.isHabitual ? 1 : 0) || b.libres - a.libres);

    const totalFreeHours = Math.round(availRadar.reduce((s, a) => s + a.libres, 0) * 10) / 10;

    const result = {
      targetDate,
      dayRows,
      pendingRows,
      coveredRows,
      pendingHours,
      coveredHours,
      slots,
      conflicts,
      proposals,
      workerRoutes,
      unrouted,
      avgOccupancyPct,
      teamAgenda,
      availRadar,
      totalFreeHours,
      vacAlertsActive,
      vacAlertsUpcoming,
    };
    if (_planCache.size > 8) _planCache.clear();
    _planCache.set(planCacheKey, result);
    return result;
  }

  function _buildRowCandidates(focusedRow, targetDate, plan, histData) {
    const { uncovered, cae, workers, saphoHistory } = histData;
    const todayIso = toLocalIso(new Date());
    const hoRes = resolveHoProjects(focusedRow.cliente || '');
    const svcZone = _inferZoneCorridor(`${focusedRow.cliente || ''} ${hoRes.matchedProjects[0]?.poblacion || ''}`, focusedRow.zona_operativa);
    const q = norm(focusedRow.cliente || '');
    const byKey = {};

    if (q) {
      saphoHistory.forEach((h) => {
        if (_isWorkerExcluded(h.worker_nombre)) return;
        const ofW = _matchOfficialWorker(h.worker_nombre);
        if (!ofW) return;
        const hay = norm(`${h.cliente} ${h.denominacion} ${h.id_proyecto} ${h.poblacion || ''}`);
        const hBase = _hoBaseCode(h.id_proyecto);
        const matchByCode = hoRes.matchBases.size > 0 && (hoRes.matchBases.has(hBase) || hoRes.matchBases.has(String(h.id_proyecto || '').toUpperCase()));
        const matchByText = hay.includes(q) || (hoRes.tokens.length > 0 && hoRes.tokens.every((t) => hay.includes(t)));
        if (!matchByCode && !matchByText) return;
        const key = norm(h.worker_nombre);
        const existingKey = Object.keys(byKey).find((k) => _samePersonFuzzy(k, key));
        const tk = existingKey || key;
        if (!byKey[tk]) {
          byKey[tk] = { nombre: String(h.worker_nombre || '').toUpperCase(), sapJornadas: 0, excelVeces: 0, ultima: '', knowsCenter: true };
        }
        byKey[tk].sapJornadas += Number(h.jornadas || 0);
        const hf = String(h.ultima_fecha || '').slice(0, 10);
        if (hf && hf <= todayIso && hf > byKey[tk].ultima) byKey[tk].ultima = hf;
      });

      uncovered.forEach((u) => {
        if (u.id === focusedRow.id) return;
        const uCli = norm(u.cliente);
        const matchDirect = uCli.includes(q) || (hoRes.tokens.length > 0 && hoRes.tokens.every((t) => uCli.includes(t)));
        const matchAlias = !matchDirect && hoRes.primaryBase && uCli && resolveHoProjects(u.cliente).primaryBase === hoRes.primaryBase;
        if (!matchDirect && !matchAlias) return;
        const tName = String((u.trabajador_texto && u.trabajador_texto.trim()) || u.assigned_worker_name || '').trim().toUpperCase();
        if (!tName || norm(tName) === 'DESCUBIERTO' || _isWorkerExcluded(tName)) return;
        const key = norm(tName);
        const existingKey = Object.keys(byKey).find((k) => _samePersonFuzzy(k, key));
        const tk = existingKey || key;
        if (!byKey[tk]) {
          byKey[tk] = { nombre: tName, sapJornadas: 0, excelVeces: 0, ultima: '', knowsCenter: true };
        }
        byKey[tk].excelVeces++;
        const uf = String(u.fecha || '').slice(0, 10);
        if (uf && uf <= todayIso && uf > byKey[tk].ultima) byKey[tk].ultima = uf;
      });
    }

    (plan.teamAgenda || []).forEach((a) => {
      if (a.blockReason) return;
      const key = norm(a.worker.nombre);
      if (Object.keys(byKey).some((k) => _samePersonFuzzy(k, key))) return;
      if (a.libres >= Math.min(2, Number(focusedRow.horas || 2))) {
        byKey[key] = { nombre: String(a.worker.nombre || '').toUpperCase(), sapJornadas: 0, excelVeces: 0, ultima: '', knowsCenter: false };
      }
    });

    const rowHours = Number(focusedRow.horas || 0) || calcHours(focusedRow.hora_inicio, focusedRow.hora_fin) || 0;
    const enriched = Object.values(byKey).map((c) => {
      const rec = _recencyMeta(c.ultima);
      const live = _workerLiveProfile(c.nombre, targetDate, workers, uncovered);
      const wRec = workers.find((w) => _samePersonFuzzy(w.nombre, c.nombre));
      const mob = _workerMobility(wRec);
      const wZone = _inferZoneCorridor(wRec?.poblacion || '', wRec?.zona_operativa || '');
      const overlapItem = focusedRow.hora_inicio && focusedRow.hora_fin
        ? (live.dayItems || []).find((it) => it.id !== focusedRow.id && overlap(it.hora_inicio, it.hora_fin, focusedRow.hora_inicio, focusedRow.hora_fin))
        : null;

      // Calcular encadenamiento con servicios existentes ese día
      let chainNote = '';
      let chainBonus = 0;
      if (!overlapItem && focusedRow.hora_inicio && focusedRow.hora_fin && (live.dayItems || []).length) {
        let bestGap = 999;
        let bestPrev = null;
        live.dayItems.forEach((it) => {
          if (it.id === focusedRow.id) return;
          const g = _minGapMinutes(it.hora_inicio, it.hora_fin, focusedRow.hora_inicio, focusedRow.hora_fin);
          if (g >= 0 && g < bestGap) { bestGap = g; bestPrev = it; }
        });
        if (bestPrev) {
          const prevZ = _inferZoneCorridor(bestPrev.cliente, bestPrev.zona);
          const sameZ = prevZ.key === svcZone.key || prevZ.key === 'BCN_METRO' || svcZone.key === 'BCN_METRO';
          if (bestGap < (sameZ ? (mob.hasVehicle ? 15 : 25) : (mob.hasVehicle ? 25 : 40))) {
            chainNote = `⚠️ Solo ${bestGap}m con ${bestPrev.cliente.slice(0, 14)}`;
            chainBonus = -90;
          } else if (bestGap <= 90) {
            chainNote = `🔗 Encadena +${bestGap}m (${sameZ ? 'misma zona' : 'otra zona'})`;
            chainBonus = sameZ ? 95 : 40;
          }
        }
      }

      const caeMatch = q ? cae.find((x) => _samePersonFuzzy(x.worker_name || '', c.nombre) && (norm(x.cliente).includes(q) || q.includes(norm(x.cliente)) || (hoRes.primaryBase && resolveHoProjects(x.cliente).primaryBase === hoRes.primaryBase))) : null;
      const caeStatus = caeMatch?.semaforo || null;
      const overLimit = !live.blockReason && rowHours > 0 && (live.horasDia + rowHours > live.maxH + 0.5);
      const isBlocked = Boolean(live.blockReason || overlapItem || caeStatus === 'ROJO');
      const sameZone = wZone.key === svcZone.key;

      let rankScore = 0;
      if (!isBlocked) rankScore += 1000;
      if (!overLimit) rankScore += 120;
      if (c.knowsCenter) rankScore += 280;
      if (caeStatus === 'VERDE') rankScore += 140;
      if (c.ultima && rec.days <= 14) rankScore += 120;
      else if (c.ultima && rec.days <= 45) rankScore += 70;
      if (sameZone) rankScore += 70;
      if (mob.hasVehicle) rankScore += 35;
      rankScore += chainBonus;
      rankScore += Math.min(40, live.libresH * 4);

      return { ...c, rec, live, mob, wZone, chainNote, overlapItem, cae: caeStatus, overLimit, isBlocked, sameZone, rankScore };
    });

    enriched.sort((a, b) => b.rankScore - a.rankScore || b.live.libresH - a.live.libresH);
    return { hoRes, svcZone, candidates: enriched };
  }

  function _renderDeskDateStrip(plan) {
    const todayIso = toLocalIso(new Date());
    const nextBizIso = getNextBusinessDayIso();
    const targetDate = plan.targetDate;
    const totalAus = (plan.teamAgenda || []).filter((a) => a.blockReason).length;

    return `
      <div class="bbcn-desk-datebar">
        <div class="bbcn-desk-date-btns">
          <button type="button" class="bbcn-desk-pill ${targetDate === nextBizIso ? 'active' : ''}"
            onclick="window.BrigadasBCN.setCopilotPlanDate('${nextBizIso}')" title="Siguiente día hábil de trabajo">
            🎯 ${excelDateMeta(nextBizIso).dia.slice(0, 3)} ${fmtShortExcelDate(nextBizIso)}
          </button>
          <button type="button" class="bbcn-desk-pill ${targetDate === todayIso ? 'active' : ''}"
            onclick="window.BrigadasBCN.setCopilotPlanDate('${todayIso}')" title="Ver hoy">
            Hoy ${fmtShortExcelDate(todayIso)}
          </button>
          <input type="date" class="bbcn-desk-date-input" value="${esc(targetDate)}"
            onchange="window.BrigadasBCN.setCopilotPlanDate(this.value)" title="Elegir otra fecha" />
        </div>
        <div class="bbcn-desk-summary-line">
          <span class="bbcn-desk-stat ${plan.pendingRows.length ? 'is-red' : 'is-green'}">
            ${plan.pendingRows.length ? `🔴 <b>${plan.pendingRows.length}</b> pend. (${plan.pendingHours}h)` : '✅ 0 pend.'}
          </span>
          <span class="bbcn-desk-stat">🗺️ <b>${plan.workerRoutes.length}</b> rutas</span>
          ${plan.avgOccupancyPct ? `<span class="bbcn-desk-stat" title="Ocupación media de las rutas del día">⚡ <b>${plan.avgOccupancyPct}%</b></span>` : ''}
          ${plan.conflicts.length ? `<span class="bbcn-desk-stat is-red">⚠️ <b>${plan.conflicts.length}</b></span>` : ''}
          ${totalAus ? `<span class="bbcn-desk-stat is-amber">🏖️ <b>${totalAus}</b></span>` : ''}
        </div>
      </div>`;
  }

  function _renderCompactAbsences(plan) {
    const activeAus = (plan.teamAgenda || []).filter((a) => a.blockReason);
    const upcoming = plan.vacAlertsUpcoming || [];
    if (!activeAus.length && !upcoming.length) return '';
    return `
      <details class="bbcn-desk-details">
        <summary>
          <span>🏖️ Ausencias hoy: <b>${activeAus.length}</b>${upcoming.length ? ` · Próx. vac.: <b>${upcoming.length}</b>` : ''}</span>
          <span class="bbcn-desk-details-hint">ver ▾</span>
        </summary>
        <div class="bbcn-desk-details-body">
          ${activeAus.map((a) => `<div class="bbcn-desk-aus-row"><b>${esc(a.worker.nombre)}</b><span>${esc(a.blockReason)}</span></div>`).join('')}
          ${upcoming.slice(0, 5).map((x) => `<div class="bbcn-desk-aus-row is-soon"><b>${esc(x.worker.nombre)}</b><span>⏰ en ${x.vac.daysUntil}d (${fmtShortExcelDate(x.vac.fecha_inicio)}–${fmtShortExcelDate(x.vac.fecha_fin)})</span></div>`).join('')}
        </div>
      </details>`;
  }

  function _renderCompactConflicts(plan) {
    if (!plan.conflicts.length) return '';
    return `
      <div class="bbcn-desk-alert-box">
        <div class="bbcn-desk-alert-title">⚠️ ${plan.conflicts.length} conflicto${plan.conflicts.length > 1 ? 's' : ''} detectado${plan.conflicts.length > 1 ? 's' : ''}</div>
        ${plan.conflicts.slice(0, 4).map((c) => `
          <div class="bbcn-desk-alert-item">
            <span>• ${esc(c.text)}</span>
            ${c.rowId ? `<button type="button" class="bbcn-desk-mini-btn" onclick="window.BrigadasBCN.scrollToRowId(${c.rowId})">Ir</button>` : ''}
          </div>`).join('')}
      </div>`;
  }

  function _renderFocusedRowCoverage(focusedRow, plan, histData) {
    const { hoRes, svcZone, candidates } = _buildRowCandidates(focusedRow, focusedRow.fecha || plan.targetDate, plan, histData);
    const readyCands = candidates.filter((c) => !c.isBlocked);
    const blockedCands = candidates.filter((c) => c.isBlocked && c.knowsCenter);
    const curWorker = (focusedRow.trabajador_texto && focusedRow.trabajador_texto.trim()) || focusedRow.assigned_worker_name || 'DESCUBIERTO';
    const isPend = norm(curWorker) === 'DESCUBIERTO' || !norm(curWorker);

    return `
      <div class="bbcn-desk-focus-card ${isPend ? 'is-pend' : 'is-cov'}">
        <div class="bbcn-desk-focus-top">
          <button type="button" class="bbcn-desk-back-btn" onclick="window.BrigadasBCN.clearFocusedRow()">← Rutas del día</button>
          <span class="bbcn-mono" style="font-size:10.5px;color:#334155;font-weight:700;">${esc(focusedRow.hora_inicio || '--:--')}–${esc(focusedRow.hora_fin || '--:--')} (${focusedRow.horas || 0}h)</span>
        </div>
        <div class="bbcn-desk-focus-cli">${esc(focusedRow.cliente)}</div>
        <div class="bbcn-desk-focus-meta">
          <span>📍 ${esc(svcZone.label)} · Actual: <b style="color:${isPend ? '#dc2626' : '#047857'};">${esc(curWorker)}</b></span>
          ${hoRes.primaryId ? `<button type="button" class="bbcn-desk-ho-chip" title="Copiar código HO" onclick="navigator.clipboard?.writeText('${esc(hoRes.primaryId)}');window.BrigadasBCN.toast('📋 Copiado ${esc(hoRes.primaryId)}');">${esc(hoRes.primaryId)}</button>` : ''}
        </div>
        ${focusedRow.observaciones ? `<div class="bbcn-desk-focus-obs">📝 ${esc(focusedRow.observaciones)}</div>` : ''}
      </div>

      <div class="bbcn-desk-sec-title">
        <span>⚡ Mejores encajes de ruta (${readyCands.length})</span>
      </div>

      ${readyCands.length === 0
        ? '<div class="bbcn-desk-empty">Sin operarios libres sin solape en esta franja. Mira <b>⏱️ Huecos</b> para reajustar turnos.</div>'
        : readyCands.slice(0, 10).map((c, idx) => {
          const loadPct = Math.min(100, Math.round((c.live.horasDia / Math.max(1, c.live.maxH)) * 100));
          const loadCol = c.overLimit ? '#f59e0b' : loadPct >= 85 ? '#f59e0b' : '#10b981';
          return `
            <div class="bbcn-desk-cand ${idx === 0 ? 'is-best' : ''}">
              <div class="bbcn-desk-cand-head">
                <div class="bbcn-desk-cand-name">${idx === 0 ? '🥇 ' : ''}${c.mob.icon} ${esc(c.nombre)}</div>
                <div class="bbcn-desk-cand-tags">
                  ${c.knowsCenter ? `<span class="bbcn-desk-tag tag-green">★ Conoce${c.ultima ? ' · ' + c.rec.label.replace(/^[^\w]+/, '') : ''}</span>` : ''}
                  ${c.cae === 'VERDE' ? '<span class="bbcn-desk-tag tag-green">CAE</span>' : ''}
                  ${c.sameZone ? `<span class="bbcn-desk-tag tag-blue">${esc(c.wZone.label)}</span>` : ''}
                </div>
              </div>
              <div class="bbcn-desk-cand-sub">
                <span><b>${c.live.horasDia}h/${c.live.maxH}h</b> (${c.live.libresH}h libres)</span>
                ${c.chainNote ? `<span style="font-weight:700;color:${c.chainNote.startsWith('⚠️') ? '#b45309' : '#1d4ed8'};">· ${esc(c.chainNote)}</span>` : '<span>· Turno limpio</span>'}
              </div>
              <div class="bbcn-load-bar"><div style="width:${loadPct}%;height:100%;background:${loadCol};"></div></div>
              <div class="bbcn-desk-cand-actions">
                <button type="button" class="bbcn-btn bbcn-btn-sm bbcn-btn-success" style="flex:1;justify-content:center;font-weight:700;"
                  onclick="window.BrigadasBCN.assignAndNext(${focusedRow.id}, '${esc(c.nombre)}')">
                  ⚡ Asignar
                </button>
                ${c.live.telefono ? `<a class="bbcn-btn bbcn-btn-sm" href="${esc(buildWaLink(c.live.telefono, buildServiceWaMsg(focusedRow)))}" target="_blank" title="Enviar este servicio por WhatsApp" style="text-decoration:none;">💬 WA</a>` : ''}
                ${c.live.telefono ? `<a class="bbcn-btn bbcn-btn-sm" href="tel:${esc(c.live.telefono)}" title="Llamar" style="text-decoration:none;">📞</a>` : ''}
              </div>
            </div>`;
        }).join('')}

      ${blockedCands.length > 0 ? `
        <details class="bbcn-desk-details" style="margin-top:4px;">
          <summary>
            <span>🚫 Conocen el centro pero no disponibles (${blockedCands.length})</span>
            <span class="bbcn-desk-details-hint">ver ▾</span>
          </summary>
          <div class="bbcn-desk-details-body">
            ${blockedCands.slice(0, 8).map((c) => {
              const reason = c.cae === 'ROJO' ? '🔴 CAE ROJO' : c.live.blockReason ? `🚫 ${c.live.blockReason}` : `⛔ Solapa: ${c.overlapItem.cliente} (${c.overlapItem.hora_inicio}-${c.overlapItem.hora_fin})`;
              return `<div class="bbcn-desk-aus-row"><b>${esc(c.nombre)}</b><span style="color:#b91c1c;">${esc(reason)}</span></div>`;
            }).join('')}
          </div>
        </details>` : ''}
    `;
  }

  function renderRoutesModeHtml(plan, focusedRow, histData) {
    if (focusedRow) {
      return _renderFocusedRowCoverage(focusedRow, plan, histData);
    }

    const targetDate = plan.targetDate;
    const conflictsHtml = _renderCompactConflicts(plan);
    const absencesHtml = _renderCompactAbsences(plan);
    const totalProposed = plan.proposals.filter((p) => p.best).length;

    const topBar = `
      <div style="display:flex;gap:5px;">
        ${totalProposed > 0 ? `
          <button type="button" class="bbcn-btn bbcn-btn-sm bbcn-btn-success" style="flex:1;justify-content:center;font-weight:800;"
            onclick="window.BrigadasBCN.applyOptimalPlan('${esc(targetDate)}')">
            🚀 Confirmar todas las rutas (${totalProposed})
          </button>` : `
          <button type="button" class="bbcn-btn bbcn-btn-sm bbcn-btn-wa" style="flex:1;justify-content:center;font-weight:800;"
            onclick="window.BrigadasBCN.openDailyDispatchModal('${esc(targetDate)}')">
            📲 Enviar Faenas WA (${plan.coveredRows.length})
          </button>`}
        <button type="button" class="bbcn-btn bbcn-btn-sm" title="Copiar resumen operativo para WhatsApp"
          onclick="window.BrigadasBCN.copyOptimalPlanWhatsApp('${esc(targetDate)}')">📋</button>
      </div>`;

    const unroutedHtml = plan.unrouted.length ? `
      <div class="bbcn-desk-alert-box">
        <div class="bbcn-desk-alert-title">🚨 Sin ruta viable (${plan.unrouted.length}) — asignar manual:</div>
        ${plan.unrouted.map((p) => `
          <div class="bbcn-desk-alert-item">
            <span><b>${esc(p.uncovered.cliente)}</b> (${esc(p.uncovered.hora_inicio || '--:--')}–${esc(p.uncovered.hora_fin || '--:--')})</span>
            <button type="button" class="bbcn-desk-mini-btn" onclick="window.BrigadasBCN.focusCopilotRow(${p.uncovered.id})">Buscar</button>
          </div>`).join('')}
      </div>` : '';

    if (plan.workerRoutes.length === 0) {
      return `
        ${conflictsHtml}
        ${absencesHtml}
        ${unroutedHtml}
        <div class="bbcn-desk-empty">No hay servicios planificados el ${fmtShortExcelDate(targetDate)}.</div>`;
    }

    const routesHtml = plan.workerRoutes.map((r) => {
      const occColor = r.ocupacionPct >= 80 ? '#059669' : r.ocupacionPct >= 50 ? '#2563eb' : '#d97706';
      const hasProp = r.proposedCount > 0;
      return `
        <div class="bbcn-route-card ${hasProp ? 'has-prop' : 'is-done'}">
          <div class="bbcn-route-head">
            <div style="min-width:0;">
              <div class="bbcn-route-who">${r.mobility.icon} <b>${esc(r.worker.nombre)}</b></div>
              <div class="bbcn-route-sub">${esc(r.mobility.label)} · ${esc(r.zone.label)} · ${r.stops.length} parada${r.stops.length > 1 ? 's' : ''}</div>
            </div>
            <div style="text-align:right;flex-shrink:0;">
              <span class="bbcn-route-occ" style="background:${occColor};">${r.horasTotal}h/${r.maxH}h · ${r.ocupacionPct}%</span>
              ${r.libres > 0 ? `<div style="font-size:9px;color:#64748b;margin-top:1px;">${r.libres}h libres</div>` : ''}
            </div>
          </div>

          ${_renderTimelineBar(r.stops)}

          <div class="bbcn-route-stops">
            ${r.stops.map((st, idx) => `
              ${st.transitionFromPrev ? `
                <div class="bbcn-route-trans is-${st.transitionFromPrev.status}">
                  ↳ ${esc(st.transitionFromPrev.label)}
                </div>` : ''}
              <div class="bbcn-route-stop ${st.confirmed ? 'is-conf' : 'is-prop'}">
                <div class="bbcn-route-stop-main" onclick="window.BrigadasBCN.scrollToRowId(${st.id})" title="Ir a esta fila en la tabla">
                  <span class="bbcn-mono bbcn-route-time">${esc(st.hora_inicio || '--:--')}–${esc(st.hora_fin || '--:--')}</span>
                  <b class="bbcn-route-cli">${esc(st.cliente)}</b>
                  <span class="bbcn-route-hrs">${st.horas}h</span>
                </div>
                <div class="bbcn-route-stop-meta">
                  <span>📍 ${esc(st.zoneLabel)}${st.reason ? ` · ${esc(st.reason)}` : ''}</span>
                  ${st.confirmed
                    ? '<span class="bbcn-desk-tag tag-green">✓ Asignado</span>'
                    : `<button type="button" class="bbcn-desk-mini-btn" onclick="window.BrigadasBCN.focusCopilotRow(${st.id})" title="Cambiar operario de esta parada">Cambiar</button>`}
                </div>
              </div>`).join('')}
          </div>

          <div class="bbcn-route-actions">
            ${hasProp ? `
              <button type="button" class="bbcn-btn bbcn-btn-sm bbcn-btn-success" style="flex:1;justify-content:center;font-weight:800;"
                onclick="window.BrigadasBCN.confirmWorkerRoute('${esc(targetDate)}', '${esc(r.worker.nombre)}')">
                ⚡ Confirmar Ruta (${r.proposedCount})
              </button>` : `
              <button type="button" class="bbcn-btn bbcn-btn-sm bbcn-btn-wa" style="flex:1;justify-content:center;font-weight:700;"
                onclick="window.BrigadasBCN.sendWorkerRouteWA('${esc(targetDate)}', '${esc(r.worker.nombre)}')">
                📲 Enviar Ruta WA
              </button>`}
            ${hasProp ? `
              <button type="button" class="bbcn-btn bbcn-btn-sm" title="Enviar ruta por WhatsApp"
                onclick="window.BrigadasBCN.sendWorkerRouteWA('${esc(targetDate)}', '${esc(r.worker.nombre)}')">💬</button>` : ''}
            ${r.worker.telefono ? `<a class="bbcn-btn bbcn-btn-sm" href="tel:${esc(r.worker.telefono)}" title="Llamar a ${esc(r.worker.nombre)}" style="text-decoration:none;">📞</a>` : ''}
          </div>
        </div>`;
    }).join('');

    return `
      ${conflictsHtml}
      ${absencesHtml}
      ${topBar}
      ${unroutedHtml}
      <div class="bbcn-desk-sec-title">
        <span>🗺️ Rutas optimizadas del ${fmtShortExcelDate(targetDate)} (${plan.workerRoutes.length})</span>
        <span style="font-size:9.5px;color:#64748b;font-weight:600;">🟢 Conf. · 🔵 Prop.</span>
      </div>
      ${routesHtml}
    `;
  }

  function renderSlotsModeHtml(plan, focusedRow, histData) {
    if (focusedRow) {
      return _renderFocusedRowCoverage(focusedRow, plan, histData);
    }

    const sf = state.copilotSlotFilter || 'all';
    const slotMatch = (u) => {
      if (sf === 'all') return true;
      const m = toMin(u.hora_inicio);
      if (sf === 'manana') return m == null || m < 720;
      if (sf === 'mediodia') return m != null && m >= 720 && m < 960;
      return m != null && m >= 960;
    };

    const filtered = [...plan.proposals]
      .filter((p) => slotMatch(p.uncovered))
      .sort((a, b) => (toMin(a.uncovered.hora_inicio) ?? 9999) - (toMin(b.uncovered.hora_inicio) ?? 9999));

    return `
      <div class="bbcn-desk-filter-row">
        <button type="button" class="bbcn-desk-fbtn ${sf === 'all' ? 'active' : ''}" onclick="window.BrigadasBCN.setCopilotSlotFilter('all')">Todas (${plan.proposals.length})</button>
        <button type="button" class="bbcn-desk-fbtn ${sf === 'manana' ? 'active' : ''}" onclick="window.BrigadasBCN.setCopilotSlotFilter('manana')">🌅 ${plan.slots.manana.pend}</button>
        <button type="button" class="bbcn-desk-fbtn ${sf === 'mediodia' ? 'active' : ''}" onclick="window.BrigadasBCN.setCopilotSlotFilter('mediodia')">☀️ ${plan.slots.mediodia.pend}</button>
        <button type="button" class="bbcn-desk-fbtn ${sf === 'tarde' ? 'active' : ''}" onclick="window.BrigadasBCN.setCopilotSlotFilter('tarde')">🌆 ${plan.slots.tarde.pend}</button>
      </div>

      ${filtered.length === 0
        ? '<div class="bbcn-desk-empty">✅ No hay descubiertos pendientes en esta franja horaria.</div>'
        : filtered.map((p) => {
          const u = p.uncovered;
          return `
            <div class="bbcn-desk-queue-card ${p.best ? '' : 'is-hard'}">
              <div class="bbcn-desk-q-head" onclick="window.BrigadasBCN.scrollToRowId(${u.id})" title="Ir a esta fila">
                <b class="bbcn-desk-q-cli">${esc(u.cliente)}</b>
                <span class="bbcn-mono bbcn-desk-q-time">${esc(u.hora_inicio || '--:--')}–${esc(u.hora_fin || '--:--')} · ${u.horas || 0}h</span>
              </div>
              <div style="font-size:9.5px;color:#64748b;">📍 ${esc(p.zone.label)}${u.observaciones ? ` · 📝 ${esc(u.observaciones.slice(0, 32))}` : ''}</div>
              ${p.best ? `
                <div class="bbcn-desk-q-rec">
                  <div class="bbcn-desk-q-who">
                    <b>${p.best.mobility.icon} ${esc(p.best.worker.nombre)}</b>
                    <span>${esc(p.best.shortReason)} · ${p.best.libresTras}h libres</span>
                  </div>
                  <div class="bbcn-desk-q-btns">
                    <button type="button" class="bbcn-btn bbcn-btn-sm bbcn-btn-success" style="padding:3px 8px;font-weight:700;"
                      onclick="window.BrigadasBCN.assignAndNext(${u.id}, '${esc(p.best.worker.nombre.toUpperCase())}')">
                      ⚡ Asignar
                    </button>
                    ${p.alt ? `<button type="button" class="bbcn-btn bbcn-btn-sm" style="padding:3px 6px;" title="2ª opción: ${esc(p.alt.worker.nombre)} (${esc(p.alt.shortReason)})"
                      onclick="window.BrigadasBCN.assignAndNext(${u.id}, '${esc(p.alt.worker.nombre.toUpperCase())}')">2º: ${esc(p.alt.worker.nombre.split(' ')[0])}</button>` : ''}
                    <button type="button" class="bbcn-btn bbcn-btn-sm" style="padding:3px 6px;" onclick="window.BrigadasBCN.focusCopilotRow(${u.id})" title="Ver todos">🔍</button>
                  </div>
                </div>` : `
                <div class="bbcn-desk-q-rec is-none">
                  <span style="font-size:10.5px;color:#991b1b;font-weight:700;">❌ Sin libre viable</span>
                  <button type="button" class="bbcn-btn bbcn-btn-sm" style="padding:3px 8px;" onclick="window.BrigadasBCN.focusCopilotRow(${u.id})">🔍 Buscar</button>
                </div>`}
            </div>`;
        }).join('')}
    `;
  }

  function renderTeamModeHtml(plan, focusedRow) {
    const filter = state.copilotTeamFilter || 'brigada';
    const q = norm(state.copilotQuery || '');
    const agenda = plan.teamAgenda || [];

    const countActivos = agenda.filter((a) => !a.blockReason).length;
    const countBrig = agenda.filter((a) => !a.blockReason && a.worker.es_brigada === 1).length;
    const countEmerg = agenda.filter((a) => !a.blockReason && a.worker.es_emergencias === 1).length;
    const countAus = agenda.filter((a) => Boolean(a.blockReason)).length;

    let list = agenda.filter((a) => {
      if (filter === 'brigada') return !a.blockReason;
      if (filter === 'only_brig') return !a.blockReason && a.worker.es_brigada === 1;
      if (filter === 'only_emerg') return !a.blockReason && a.worker.es_emergencias === 1;
      if (filter === 'absent') return Boolean(a.blockReason);
      return !a.blockReason;
    });

    if (q) {
      list = list.filter((a) => norm(`${a.worker.nombre} ${a.worker.poblacion || ''} ${a.zone.label}`).includes(q));
    }

    // Si hay una fila enfocada, priorizar arriba los que encajan sin solape en esa franja
    list.sort((a, b) => {
      if (focusedRow && focusedRow.hora_inicio && focusedRow.hora_fin) {
        const ovA = a.items.some((it) => it.id !== focusedRow.id && overlap(it.hora_inicio, it.hora_fin, focusedRow.hora_inicio, focusedRow.hora_fin)) ? 1 : 0;
        const ovB = b.items.some((it) => it.id !== focusedRow.id && overlap(it.hora_inicio, it.hora_fin, focusedRow.hora_inicio, focusedRow.hora_fin)) ? 1 : 0;
        if (ovA !== ovB) return ovA - ovB;
      }
      if (filter === 'busy') return b.horasAsig - a.horasAsig;
      return (b.items.length > 0 ? 1 : 0) - (a.items.length > 0 ? 1 : 0) || b.libres - a.libres || a.worker.nombre.localeCompare(b.worker.nombre, 'es');
    });

    const focusBar = focusedRow ? `
      <div class="bbcn-desk-assign-banner">
        <div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
          📌 Encajar: <b>${esc(focusedRow.cliente)}</b> (${esc(focusedRow.hora_inicio || '--:--')}–${esc(focusedRow.hora_fin || '--:--')})
        </div>
        <button type="button" class="bbcn-desk-mini-btn" onclick="window.BrigadasBCN.clearFocusedRow()" title="Soltar fila">✕</button>
      </div>` : '';

    return `
      ${focusBar}
      <div class="bbcn-desk-filter-row">
        <button type="button" class="bbcn-desk-fbtn ${filter === 'brigada' ? 'active' : ''}" onclick="window.BrigadasBCN.setCopilotTeamFilter('brigada')">✅ Activos (${countActivos})</button>
        <button type="button" class="bbcn-desk-fbtn ${filter === 'only_brig' ? 'active' : ''}" onclick="window.BrigadasBCN.setCopilotTeamFilter('only_brig')">🛠️ Brig. (${countBrig})</button>
        <button type="button" class="bbcn-desk-fbtn ${filter === 'only_emerg' ? 'active' : ''}" onclick="window.BrigadasBCN.setCopilotTeamFilter('only_emerg')">🚨 Emer. (${countEmerg})</button>
        <button type="button" class="bbcn-desk-fbtn ${filter === 'absent' ? 'active' : ''}" onclick="window.BrigadasBCN.setCopilotTeamFilter('absent')">🏥/🏖️ (${countAus})</button>
      </div>
      <div style="display:flex;gap:5px;">
        <input id="bbcn-copilot-search" class="bbcn-input" style="flex:1;font-size:11.5px;padding:5px 8px;"
          placeholder="🔍 Filtrar operario o zona..." value="${esc(state.copilotQuery || '')}"
          oninput="window.BrigadasBCN.setCopilotQuery(this.value, true)" />
        ${state.copilotQuery ? `<button class="bbcn-btn bbcn-btn-sm" onclick="window.BrigadasBCN.setCopilotQuery('')">✕</button>` : ''}
      </div>

      ${list.length === 0
        ? '<div class="bbcn-desk-empty">No hay operarios en este filtro.</div>'
        : list.slice(0, 40).map((a) => {
          const hasOverlap = focusedRow && focusedRow.hora_inicio && focusedRow.hora_fin
            ? a.items.some((it) => it.id !== focusedRow.id && overlap(it.hora_inicio, it.hora_fin, focusedRow.hora_inicio, focusedRow.hora_fin))
            : false;
          const canAssignHere = Boolean(focusedRow && !a.blockReason && !hasOverlap);
          return `
            <div class="bbcn-desk-worker-card ${a.blockReason ? 'is-aus' : ''}">
              <div class="bbcn-desk-w-top">
                <div style="min-width:0;">
                  <b class="bbcn-desk-w-name">${a.mobility.icon} ${esc(a.worker.nombre)}</b>
                  <div class="bbcn-desk-w-meta">
                    ${esc(a.mobility.label)} · ${esc(a.zone.label)}
                    ${a.meds.length ? ` · <span style="color:#b45309;font-weight:700;">🩺 ${esc(a.meds[0].hora_inicio || 'Médico')}</span>` : ''}
                    ${a.worker.telefono ? ` · <a href="tel:${esc(a.worker.telefono)}" style="color:#1d4ed8;text-decoration:none;font-weight:700;">📞</a>` : ''}
                  </div>
                </div>
                <div style="text-align:right;flex-shrink:0;">
                  ${a.blockReason
                    ? `<span class="bbcn-badge b-red" style="font-size:9.5px;">${esc(a.blockReason.slice(0, 22))}</span>`
                    : `<span class="bbcn-badge ${a.libres > 0 ? 'b-green' : 'b-slate'}" style="font-size:10px;">${a.libres > 0 ? `${a.libres}h libres` : 'Completo'}</span>
                       <div style="font-size:9px;color:#64748b;margin-top:1px;">${a.horasAsig}h/${a.maxH}h</div>`}
                </div>
              </div>
              ${!a.blockReason ? _renderTimelineBar(a.items, focusedRow) : ''}
              ${!a.blockReason && a.freeWindows.length ? `<div class="bbcn-desk-free-win">⏱️ Huecos: <b>${esc(a.freeWindows.join(' · '))}</b></div>` : ''}
              ${a.items.length > 0 ? `
                <div class="bbcn-desk-shifts">
                  ${a.items.map((it) => `
                    <button type="button" class="bbcn-desk-shift-pill" onclick="window.BrigadasBCN.scrollToRowId(${it.id})" title="Ir a ${esc(it.cliente)}">
                      <span class="bbcn-mono">${esc(it.hora_inicio || '--:--')}–${esc(it.hora_fin || '--:--')}</span> ${esc(it.cliente.slice(0, 18))}
                    </button>`).join('')}
                </div>` : ''}
              ${canAssignHere ? `
                <button type="button" class="bbcn-btn bbcn-btn-sm bbcn-btn-success" style="width:100%;justify-content:center;margin-top:6px;padding:3px 8px;font-size:10.5px;"
                  onclick="window.BrigadasBCN.assignAndNext(${focusedRow.id}, '${esc(a.worker.nombre.toUpperCase())}')">
                  ⚡ Encajar ${esc(focusedRow.cliente.slice(0, 20))} aquí
                </button>` : (focusedRow && hasOverlap ? '<div style="font-size:9.5px;color:#b91c1c;margin-top:4px;font-weight:700;">⛔ Solapa con la franja seleccionada</div>' : '')}
            </div>`;
        }).join('')}
    `;
  }

  function renderHistoryModeHtml(plan, focusedRow, histData) {
    const { uncovered, cae, workers, saphoHistory } = histData;
    const todayIso = toLocalIso(new Date());
    const sub = state.copilotHistorySub || 'service';
    const qRaw = state.copilotQuery || (sub === 'service' && focusedRow ? focusedRow.cliente : '');
    const q = norm(qRaw);
    const targetDate = plan.targetDate;

    const topControls = `
      <div class="bbcn-desk-filter-row">
        <button type="button" class="bbcn-desk-fbtn ${sub === 'service' ? 'active' : ''}" onclick="window.BrigadasBCN.setCopilotHistorySub('service')">🏢 Por Centro / HO</button>
        <button type="button" class="bbcn-desk-fbtn ${sub === 'worker' ? 'active' : ''}" onclick="window.BrigadasBCN.setCopilotHistorySub('worker')">👷 Por Operario</button>
      </div>
      <div style="display:flex;gap:5px;">
        <input id="bbcn-copilot-search" class="bbcn-input" style="flex:1;font-size:12px;padding:5px 8px;"
          placeholder="${sub === 'service' ? '🔍 Buscar cliente o código proyecto HO...' : '🔍 Buscar operario...'}"
          value="${esc(qRaw)}"
          oninput="window.BrigadasBCN.setCopilotQuery(this.value, true)" />
        ${qRaw ? `<button class="bbcn-btn bbcn-btn-sm" onclick="window.BrigadasBCN.clearCopilotQuery()" title="Limpiar">✕</button>` : ''}
      </div>`;

    if (!q) {
      return `
        ${topControls}
        <div class="bbcn-desk-empty">
          ${sub === 'service'
            ? 'Escribe un cliente o nº de proyecto HO (o haz clic en una fila del Excel) para ver quién ha trabajado allí y su CAE.'
            : 'Escribe el nombre de un operario para ver en qué centros oficiales de SAP HO ha trabajado recientemente.'}
        </div>`;
    }

    if (sub === 'service') {
      const hoRes = resolveHoProjects(qRaw);
      const byWorker = {};
      saphoHistory.forEach((h) => {
        if (_isWorkerExcluded(h.worker_nombre)) return;
        const hay = norm(`${h.cliente} ${h.denominacion} ${h.id_proyecto} ${h.poblacion || ''}`);
        const hBase = _hoBaseCode(h.id_proyecto);
        const matchByCode = hoRes.matchBases.size > 0 && (hoRes.matchBases.has(hBase) || hoRes.matchBases.has(String(h.id_proyecto || '').toUpperCase()));
        const matchByText = hay.includes(q) || (hoRes.tokens.length > 0 && hoRes.tokens.every((t) => hay.includes(t)));
        if (!matchByCode && !matchByText) return;
        const key = norm(h.worker_nombre);
        if (!byWorker[key]) {
          byWorker[key] = { nombre: String(h.worker_nombre || '').toUpperCase(), sapJornadas: 0, ultima: '' };
        }
        byWorker[key].sapJornadas += Number(h.jornadas || 0);
        const hf = String(h.ultima_fecha || '').slice(0, 10);
        if (hf && hf <= todayIso && hf > byWorker[key].ultima) byWorker[key].ultima = hf;
      });

      const list = Object.values(byWorker)
        .map((w) => {
          const rec = _recencyMeta(w.ultima);
          const live = _workerLiveProfile(w.nombre, targetDate, workers, uncovered);
          const caeM = cae.find((c) => _samePersonFuzzy(c.worker_name || '', w.nombre) && (norm(c.cliente).includes(q) || q.includes(norm(c.cliente))));
          return { ...w, rec, live, cae: caeM?.semaforo || null };
        })
        .sort((a, b) => String(b.ultima || '').localeCompare(String(a.ultima || '')) || b.sapJornadas - a.sapJornadas);

      const hoHtml = hoRes.matchedProjects.length ? `
        <div class="bbcn-desk-ho-box">
          <div style="font-size:10px;font-weight:800;color:#1e40af;margin-bottom:3px;">📋 Proyectos SAP HO (clic para copiar):</div>
          <div style="display:flex;flex-wrap:wrap;gap:4px;">
            ${hoRes.matchedProjects.slice(0, 4).map((p) => `
              <button type="button" class="bbcn-desk-ho-chip" title="${esc(p.denominacion || p.label)}"
                onclick="navigator.clipboard?.writeText('${esc(p.id)}');window.BrigadasBCN.toast('📋 Copiado ${esc(p.id)}');">${esc(p.id)}</button>`).join('')}
          </div>
        </div>` : '';

      return `
        ${topControls}
        ${hoHtml}
        <div class="bbcn-desk-sec-title"><span>👷 Con historial en "${esc(qRaw)}" (${list.length})</span></div>
        ${list.length === 0
          ? '<div class="bbcn-desk-empty">Sin imputaciones previas en SAP HO para esta búsqueda.</div>'
          : list.slice(0, 20).map((w) => `
            <div class="bbcn-desk-cand">
              <div class="bbcn-desk-cand-head">
                <div class="bbcn-desk-cand-name">${esc(w.nombre)}</div>
                <div class="bbcn-desk-cand-tags">
                  <span class="bbcn-desk-tag tag-slate">${w.sapJornadas}d SAP</span>
                  <span style="font-size:9.5px;font-weight:800;padding:1px 6px;border-radius:999px;background:${w.rec.bg};color:${w.rec.color};">${w.rec.label}</span>
                  ${w.cae ? estadoBadge(w.cae) : ''}
                </div>
              </div>
              <div class="bbcn-desk-cand-sub">
                <span>Últ.: <b>${fmtDateES(w.ultima)}</b></span>
                ${w.live.blockReason
                  ? `<span style="color:#b91c1c;font-weight:700;">· 🚫 ${esc(w.live.blockReason)}</span>`
                  : `<span>· ${fmtShortExcelDate(targetDate)}: <b>${w.live.libresH}h libres</b></span>`}
              </div>
              ${focusedRow && !w.live.blockReason && w.cae !== 'ROJO' ? `
                <button type="button" class="bbcn-btn bbcn-btn-sm bbcn-btn-success" style="width:100%;justify-content:center;margin-top:5px;padding:3px 8px;font-size:10.5px;"
                  onclick="window.BrigadasBCN.assignAndNext(${focusedRow.id}, '${esc(w.nombre)}')">
                  ⚡ Asignar a ${esc(focusedRow.cliente.slice(0, 20))}
                </button>` : ''}
            </div>`).join('')}
      `;
    }

    const sapRows = saphoHistory
      .filter((h) => norm(h.worker_nombre).includes(q) || norm(h.sap_worker_id).includes(q))
      .sort((a, b) => String(b.ultima_fecha || '').localeCompare(String(a.ultima_fecha || '')) || b.jornadas - a.jornadas);

    return `
      ${topControls}
      <div class="bbcn-desk-sec-title"><span>✅ Centros en SAP HO (${sapRows.length})</span></div>
      ${sapRows.length === 0
        ? '<div class="bbcn-desk-empty">Sin imputaciones en SAP HO para este operario.</div>'
        : sapRows.slice(0, 25).map((h) => {
          const rec = _recencyMeta(h.ultima_fecha);
          return `
            <div class="bbcn-desk-cand">
              <div class="bbcn-desk-cand-head">
                <div class="bbcn-desk-cand-name">${esc(h.cliente)}</div>
                <div class="bbcn-desk-cand-tags">
                  <span class="bbcn-desk-tag tag-green">${h.jornadas}d</span>
                  <span style="font-size:9.5px;font-weight:800;padding:1px 5px;border-radius:999px;background:${rec.bg};color:${rec.color};">${rec.label}</span>
                </div>
              </div>
              <div class="bbcn-desk-cand-sub">
                <button type="button" class="bbcn-desk-ho-chip" title="Copiar ${esc(h.id_proyecto)}"
                  onclick="navigator.clipboard?.writeText('${esc(h.id_proyecto)}');window.BrigadasBCN.toast('📋 Copiado ${esc(h.id_proyecto)}');">${esc(h.id_proyecto)}</button>
                <span>Últ.: <b>${fmtDateES(h.ultima_fecha)}</b></span>
                ${h.horarios_sample ? `<span>· 🕒 ${esc(h.horarios_sample)}</span>` : ''}
              </div>
            </div>`;
        }).join('')}
    `;
  }

  function renderCopilotPanel() {
    const histData = getAllHistoricalRecords();
    const focusedRow = state.copilotFocusedRowId
      ? state.uncovered.find((x) => Number(x.id) === Number(state.copilotFocusedRowId))
      : null;

    let mode = state.copilotMode || 'routes';
    if (mode === 'dispatch' || mode === 'plan') mode = 'routes';
    if (mode === 'service' || mode === 'worker') mode = 'history';

    const targetDate = String(state.copilotPlanDate || (focusedRow && focusedRow.fecha) || getNextBusinessDayIso()).slice(0, 10);
    const plan = buildDayIntelligencePlan(targetDate);
    const hasSapData = histData.saphoHistory.length > 0;

    let bodyHtml = '';
    if (mode === 'routes') {
      bodyHtml = renderRoutesModeHtml(plan, focusedRow, histData);
    } else if (mode === 'slots') {
      bodyHtml = renderSlotsModeHtml(plan, focusedRow, histData);
    } else if (mode === 'team') {
      bodyHtml = renderTeamModeHtml(plan, focusedRow);
    } else {
      bodyHtml = renderHistoryModeHtml(plan, focusedRow, histData);
    }

    if (state.copilotMinimized) {
      return `
        <div class="bbcn-card bbcn-drawer is-minimized" id="bbcn-copilot-panel">
          <button class="bbcn-btn bbcn-btn-sm bbcn-btn-ghost bbcn-drawer-rail-btn" onclick="window.BrigadasBCN.toggleCopilotMinimize()" title="Restaurar Planificador de Rutas" aria-label="Restaurar Planificador de Rutas">◂</button>
          <button type="button" class="bbcn-drawer-rail-body" onclick="window.BrigadasBCN.toggleCopilotMinimize()" title="Clic para desplegar el Planificador de Rutas">
            <span style="font-size:16px;">🗺️</span>
            ${plan.pendingRows.length ? `<span class="bbcn-drawer-rail-badge" title="${plan.pendingRows.length} pendiente(s)">${plan.pendingRows.length}</span>` : ''}
            <span class="bbcn-drawer-rail-label">Planificador de Rutas</span>
          </button>
          <button class="bbcn-btn bbcn-btn-sm bbcn-btn-ghost bbcn-drawer-rail-btn" onclick="window.BrigadasBCN.closeCopilot()" title="Cerrar panel" aria-label="Cerrar panel">✕</button>
        </div>
      `;
    }

    return `
      <div class="bbcn-card bbcn-drawer" id="bbcn-copilot-panel">
        <div class="bbcn-card-header" style="background:linear-gradient(135deg,#0f172a,#1e3a8a);color:#fff;flex-shrink:0;padding:8px 11px;">
          <div class="bbcn-card-title" style="color:#fff;font-size:13px;">
            🗺️ Planificador de Rutas
            ${hasSapData ? '<span class="bbcn-badge b-green" style="font-size:9px;">SAP HO</span>' : ''}
          </div>
          <div style="display:flex;gap:4px;align-items:center;">
            <button class="bbcn-btn bbcn-btn-sm bbcn-btn-ghost" onclick="window.BrigadasBCN.toggleCopilotMinimize()" title="Minimizar panel" aria-label="Minimizar panel">—</button>
            <button class="bbcn-btn bbcn-btn-sm bbcn-btn-ghost" onclick="window.BrigadasBCN.closeCopilot()" title="Cerrar panel" aria-label="Cerrar panel">✕</button>
          </div>
        </div>
        <div style="padding:8px 10px;background:#f8fafc;border-bottom:1px solid #e2e8f0;display:flex;flex-direction:column;gap:6px;flex-shrink:0;">
          <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:4px;">
            <button class="bbcn-btn bbcn-btn-sm ${mode === 'routes' ? 'bbcn-btn-primary' : ''}" style="justify-content:center;padding:5px 4px;font-size:10.5px;font-weight:700;"
              onclick="window.BrigadasBCN.setCopilotMode('routes')" title="Rutas optimizadas por operario">
              🗺️ Rutas ${plan.workerRoutes.length ? `(${plan.workerRoutes.length})` : ''}
            </button>
            <button class="bbcn-btn bbcn-btn-sm ${mode === 'slots' ? 'bbcn-btn-primary' : ''}" style="justify-content:center;padding:5px 4px;font-size:10.5px;font-weight:700;"
              onclick="window.BrigadasBCN.setCopilotMode('slots')" title="Pendientes por franja horaria">
              📋 ${plan.pendingRows.length ? `<span class="bbcn-desk-tab-badge">${plan.pendingRows.length}</span>` : '0'}
            </button>
            <button class="bbcn-btn bbcn-btn-sm ${mode === 'team' ? 'bbcn-btn-primary' : ''}" style="justify-content:center;padding:5px 4px;font-size:10.5px;font-weight:700;"
              onclick="window.BrigadasBCN.setCopilotMode('team')" title="Timeline de huecos 06h–22h">
              ⏱️ Huecos
            </button>
            <button class="bbcn-btn bbcn-btn-sm ${mode === 'history' ? 'bbcn-btn-primary' : ''}" style="justify-content:center;padding:5px 4px;font-size:10.5px;font-weight:700;"
              onclick="window.BrigadasBCN.setCopilotMode('history')" title="Historial SAP HO y CAE">
              🔎 SAP
            </button>
          </div>
          ${mode !== 'history' ? _renderDeskDateStrip(plan) : ''}
        </div>
        <div class="bbcn-cand-list" id="bbcn-copilot-body">
          ${bodyHtml}
        </div>
      </div>
    `;
  }

  function renderAssignDrawer() {
    const rec = state.recommendations;
    if (!rec) return '';
    const u = rec.uncovered;
    const cands = rec.recommended || [];
    const blocked = rec.blocked || [];
    if (state.copilotMinimized) {
      return `
        <div class="bbcn-card bbcn-drawer is-minimized">
          <button class="bbcn-btn bbcn-btn-sm bbcn-btn-ghost bbcn-drawer-rail-btn" onclick="window.BrigadasBCN.toggleCopilotMinimize()" title="Restaurar Motor de Asignación" aria-label="Restaurar Motor de Asignación">◂</button>
          <button type="button" class="bbcn-drawer-rail-body" onclick="window.BrigadasBCN.toggleCopilotMinimize()" title="Clic para desplegar Motor de Asignación">
            <span style="font-size:16px;">⚡</span>
            <span class="bbcn-drawer-rail-label">Motor de Asignación</span>
          </button>
          <button class="bbcn-btn bbcn-btn-sm bbcn-btn-ghost bbcn-drawer-rail-btn" onclick="window.BrigadasBCN.closeAssignDrawer()" title="Cerrar panel" aria-label="Cerrar panel">✕</button>
        </div>
      `;
    }
    return `
      <div class="bbcn-card bbcn-drawer">
        <div class="bbcn-card-header" style="background:#0f172a;color:#fff;">
          <div class="bbcn-card-title" style="color:#fff;">⚡ 5.2 Motor de Asignación</div>
          <div style="display:flex;gap:4px;align-items:center;">
            <button class="bbcn-btn bbcn-btn-sm bbcn-btn-ghost" onclick="window.BrigadasBCN.toggleCopilotMinimize()" title="Minimizar panel" aria-label="Minimizar panel">—</button>
            <button class="bbcn-btn bbcn-btn-sm bbcn-btn-ghost" onclick="window.BrigadasBCN.closeAssignDrawer()" title="Cerrar panel" aria-label="Cerrar panel">✕</button>
          </div>
        </div>
        <div style="padding:12px 14px;background:#f8fafc;border-bottom:1px solid #e2e8f0;">
          <div style="font-weight:800;font-size:14px;">${esc(u.cliente)}</div>
          <div style="font-size:12px;color:#475569;margin-top:2px;">📅 ${fmtDateES(u.fecha)} · 🕒 <span class="bbcn-mono">${esc(u.hora_inicio)}–${esc(u.hora_fin)} (${u.horas}h)</span></div>
        </div>
        <div class="bbcn-cand-list">
          <div style="font-size:11.5px;font-weight:800;color:#047857;text-transform:uppercase;">🏆 Ranking Recomendado (${cands.length} libres)</div>
          ${cands.slice(0, 15).map((c, idx) => `
            <div class="bbcn-cand-card ${idx === 0 ? 'top-pick' : ''}">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                <div><b>#${idx + 1} ${esc(c.nombre)}</b> <span class="bbcn-badge b-blue">${esc(c.categoria)}</span></div>
                <span class="bbcn-score-pill">${c.score} pts</span>
              </div>
              <div style="font-size:11.5px;color:#475569;margin-top:4px;display:flex;flex-wrap:wrap;gap:6px;">
                <span>📍 ${esc(c.poblacion || c.zona_operativa)}</span>
                <span>${c.vehiculo_empresa ? '🚐 Emp.' : c.vehiculo_propio ? '🚗 Prop.' : c.tiene_moto ? '🏍️ Moto' : '🚶'}</span>
                <span>⏱️ Hoy: <b>${c.horas_hoy}h</b></span>
                <span>🛡️ CAE: <b>${esc(c.cae_semaforo)}</b></span>
              </div>
              ${c.warnings.length ? `<div style="font-size:11px;color:#b45309;margin-top:3px;">⚠️ ${esc(c.warnings.join(' · '))}</div>` : ''}
              <div style="display:flex;gap:6px;margin-top:8px;">
                <button class="bbcn-btn bbcn-btn-sm bbcn-btn-wa" style="flex:1;justify-content:center;"
                  onclick="window.BrigadasBCN.assignWorker(${u.id}, ${c.worker_id}, true, false, false)">💬 Asignar + WhatsApp</button>
                <button class="bbcn-btn bbcn-btn-sm bbcn-btn-success"
                  onclick="window.BrigadasBCN.assignWorker(${u.id}, ${c.worker_id}, false, true, false)">✅ Cubrir</button>
              </div>
            </div>`).join('')}
          <button class="bbcn-btn bbcn-btn-sm" style="width:100%;justify-content:center;" onclick="window.BrigadasBCN.toggleBlockedCands()">
            🚫 ${state.showBlockedCands ? 'Ocultar' : 'Ver'} bloqueados (${blocked.length})
          </button>
          ${state.showBlockedCands ? blocked.map((c) => `
            <div class="bbcn-cand-card blocked">
              <b>${esc(c.nombre)}</b>
              <div style="font-size:11px;color:#991b1b;margin-top:3px;">${esc(c.block_reasons.join(' · '))}</div>
              <button class="bbcn-btn bbcn-btn-sm" style="margin-top:5px;" onclick="window.BrigadasBCN.assignWorker(${u.id}, ${c.worker_id}, true, false, true)">⚠️ Forzar + WA</button>
            </div>`).join('') : ''}
        </div>
      </div>
    `;
  }

  // --------------------------------------------------------------------------
  // PANEL ESTRELLA: 📲 ENVIAR FAENA DIARIA AGRUPADA POR TRABAJADOR
  // --------------------------------------------------------------------------

  async function openDailyDispatchModal(fechaOverride = null) {
    try {
      const targetFecha = fechaOverride || state.fecha;
      const [uncRes, spRes, wkRes] = await Promise.all([
        api(`/uncovered?fecha=${encodeURIComponent(targetFecha)}&limit=300`),
        api('/special'),
        state.workers.length ? Promise.resolve({ items: state.workers }) : api('/workers'),
      ]);
      const dayUnc = (uncRes.items || []).filter((u) => u.estado !== 'CANCELADO');
      const daySp = (spRes.items || []).filter((s) => s.fecha === targetFecha && s.estado !== 'CANCELADO');
      const workers = wkRes.items || [];
      const sentMap = JSON.parse(localStorage.getItem(FAENA_SENT_KEY) || '{}');

      const byWorker = {};
      const pending = [];

      dayUnc.forEach((u) => {
        const name = (u.trabajador_texto || u.assigned_worker_name || '').trim();
        if (!name || norm(name) === 'DESCUBIERTO') {
          pending.push(u);
          return;
        }
        const key = norm(name);
        if (!byWorker[key]) {
          const wObj = workers.find((w) => norm(w.nombre) === key || norm(w.nombre).startsWith(key));
          byWorker[key] = { name: name.toUpperCase(), phone: wObj?.telefono || u.assigned_worker_phone || '', items: [] };
        }
        byWorker[key].items.push({
          tipo: 'COBERTURA',
          cliente: u.cliente,
          hini: u.hora_inicio || '--:--',
          hfin: u.hora_fin || '--:--',
          horas: Number(u.horas || 0),
          obs: u.observaciones || '',
        });
      });

      daySp.forEach((s) => {
        const names = (s.operarios_names || s.responsable_name || '').split(',').map((x) => x.trim()).filter(Boolean);
        names.forEach((name) => {
          const key = norm(name);
          if (!byWorker[key]) {
            const wObj = workers.find((w) => norm(w.nombre) === key);
            byWorker[key] = { name: name.toUpperCase(), phone: wObj?.telefono || '', items: [] };
          }
          byWorker[key].items.push({
            tipo: s.tipo_trabajo || 'ESPECIAL',
            cliente: s.cliente,
            hini: s.hora_inicio || '--:--',
            hfin: s.hora_fin || '--:--',
            horas: Number(s.horas || 0),
            obs: s.observaciones || '',
          });
        });
      });

      const groups = Object.values(byWorker).sort((a, b) => a.name.localeCompare(b.name));
      const dm = excelDateMeta(targetFecha);

      const cardsHtml = groups.length === 0
        ? `<div style="padding:24px;text-align:center;color:#64748b;">No hay servicios asignados a trabajadores para el <b>${fmtDateES(targetFecha)}</b>. Cambia la fecha arriba (◀ / ▶) para ver otro día.</div>`
        : `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(390px,1fr));gap:12px;">
            ${groups.map((g, idx) => {
              g.items.sort((a, b) => String(a.hini).localeCompare(String(b.hini)));
              const totalH = Math.round(g.items.reduce((s, x) => s + x.horas, 0) * 10) / 10;
              const sentKey = `${targetFecha}::${norm(g.name)}`;
              const isSent = Boolean(sentMap[sentKey]);
              const lines = [
                `🧹 *FAENA DIARIA BRIGADA BCN*`,
                `📅 *${dm.dia} ${fmtDateES(targetFecha)}* · 👷 *${g.name}*`,
                `────────────────────`,
                ...g.items.map((it, i) => `${i + 1}. *${it.cliente}*\n   🕒 ${it.hini} - ${it.hfin} (${it.horas}h)${it.obs ? `\n   📝 ${it.obs}` : ''}`),
                `────────────────────`,
                `⏱️ *TOTAL HORAS:* ${totalH}h`,
                `Responder: ✅ *ACEPTADO*  ❌ *NO DISPONIBLE*`,
              ];
              const fullMsg = lines.join('\n');
              const waLink = buildWaLink(g.phone, fullMsg);
              return `
                <div class="bbcn-card" style="padding:12px 14px;border-left:4px solid ${isSent ? '#10b981' : '#2563eb'};">
                  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                    <div>
                      <b style="font-size:14px;">👷 ${esc(g.name)}</b>
                      <span class="bbcn-badge b-blue" style="margin-left:6px;">${g.items.length} serv. · ${totalH}h</span>
                    </div>
                    ${isSent ? '<span class="bbcn-badge b-green">✅ Enviada</span>' : '<span class="bbcn-badge b-amber">Pendiente envío</span>'}
                  </div>
                  <div style="font-size:12px;background:#f8fafc;border-radius:8px;padding:8px 10px;margin-bottom:10px;line-height:1.45;">
                    ${g.items.map((it) => `<div>• <b>${esc(it.cliente)}</b> <span class="bbcn-mono">(${esc(it.hini)}–${esc(it.hfin)} · ${it.horas}h)</span>${it.obs ? `<br><span style="color:#64748b;margin-left:10px;">📝 ${esc(it.obs)}</span>` : ''}</div>`).join('')}
                  </div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    <a class="bbcn-btn bbcn-btn-sm bbcn-btn-wa" href="${waLink}" target="_blank" rel="noopener"
                      onclick="window.BrigadasBCN.markFaenaSent('${esc(sentKey)}')">💬 Enviar WhatsApp</a>
                    <button class="bbcn-btn bbcn-btn-sm" onclick="navigator.clipboard.writeText(decodeURIComponent('${encodeURIComponent(fullMsg)}'));window.BrigadasBCN.markFaenaSent('${esc(sentKey)}');window.BrigadasBCN.toast('📋 Faena de ${esc(g.name)} copiada');">📋 Copiar</button>
                  </div>
                </div>`;
            }).join('')}
          </div>`;

      openModal(
        `📲 Despacho de Faena Diaria — ${dm.dia} ${fmtDateES(targetFecha)} (${groups.length} trabajadores · ${pending.length} descubiertos sin cubrir)`,
        `
        ${pending.length > 0 ? `<div class="bbcn-alert-conflict">🚨 Atención: aún quedan <b>${pending.length} servicios DESCUBIERTOS</b> sin asignar hoy (${pending.slice(0, 4).map((p) => esc(p.cliente)).join(', ')}${pending.length > 4 ? '...' : ''}).</div>` : ''}
        ${cardsHtml}
        `,
        true
      );
    } catch (e) {
      toast(e.message, true);
    }
  }

  // --------------------------------------------------------------------------
  // VISTAS 5.2 A 5.9 (ASIGNACIONES, CALENDARIO, EQUIPO, VAC, MED, ESP, CAE, BI)
  // --------------------------------------------------------------------------

  function renderAssignmentsView() {
    return `<div class="bbcn-card"><div class="bbcn-card-header"><div class="bbcn-card-title">⚡ 5.2 Cola de Asignaciones y WhatsApp</div></div><div class="bbcn-table-wrap"><table class="bbcn-table"><thead><tr><th>Fecha</th><th>Cliente</th><th>Horario</th><th>Trabajador</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>${state.assignments.map((a) => `<tr><td class="bbcn-mono">${fmtDateES(a.fecha)}</td><td><b>${esc(a.cliente)}</b></td><td class="bbcn-mono">${esc(a.hora_inicio)}–${esc(a.hora_fin)} (${a.horas}h)</td><td><b>${esc(a.worker_name)}</b></td><td>${estadoBadge(a.estado_asignacion)}</td><td><button class="bbcn-btn bbcn-btn-sm bbcn-btn-wa" onclick="window.BrigadasBCN.resendWhatsApp(${a.id}, ${a.worker_id})">💬 WA</button></td></tr>`).join('')}</tbody></table></div></div>`;
  }

  function renderCalendarView() {
    const cal = state.calendarData;
    if (!cal) return '<div class="bbcn-card" style="padding:20px;">Cargando calendario...</div>';
    const { days } = getCalendarRange();
    const dayNames = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
    const pendingByDay = {};
    days.forEach((d) => (pendingByDay[d] = []));
    (cal.uncovered || []).forEach((u) => {
      if (!u.assigned_worker_id && (!u.trabajador_texto || norm(u.trabajador_texto) === 'DESCUBIERTO') && pendingByDay[u.fecha]) {
        pendingByDay[u.fecha].push(u);
      }
    });
    return `
      <div class="bbcn-card">
        <div class="bbcn-card-header">
          <div class="bbcn-card-title">📅 5.3 Calendario Operativo (${fmtDateES(days[0])} – ${fmtDateES(days[days.length - 1])})</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <span class="bbcn-badge b-red">■ Sin cubrir</span><span class="bbcn-badge b-amber">■ Asignado</span><span class="bbcn-badge b-green">■ Cubierto</span><span class="bbcn-badge b-blue">■ Brigadas</span>
            <button class="bbcn-btn bbcn-btn-sm ${state.calendarMode === 'day' ? 'bbcn-btn-primary' : ''}" onclick="window.BrigadasBCN.setCalendarMode('day')">Día</button>
            <button class="bbcn-btn bbcn-btn-sm ${state.calendarMode === 'week' ? 'bbcn-btn-primary' : ''}" onclick="window.BrigadasBCN.setCalendarMode('week')">Semana</button>
            <button class="bbcn-btn bbcn-btn-sm" onclick="window.BrigadasBCN.shiftFecha(-7)">◀ Sem.</button>
            <button class="bbcn-btn bbcn-btn-sm" onclick="window.BrigadasBCN.shiftFecha(7)">Sem. ▶</button>
          </div>
        </div>
        <div class="bbcn-table-wrap" style="max-height:660px;">
          <table class="bbcn-cal-grid">
            <thead><tr><th class="bbcn-cal-worker">Recurso</th>${days.map((d) => `<th>${dayNames[new Date(d + 'T00:00:00').getDay()]} ${fmtDateES(d)}</th>`).join('')}</tr></thead>
            <tbody>
              <tr><td class="bbcn-cal-worker" style="background:#fef2f2;color:#991b1b;">🚨 SIN CUBRIR</td>${days.map((d) => `<td style="background:#fff5f5;">${(pendingByDay[d] || []).map((u) => `<div class="bbcn-cal-ev ev-red" onclick="window.BrigadasBCN.jumpToAssign(${u.id})"><b>${esc(u.cliente)}</b><br>${esc(u.hora_inicio)}–${esc(u.hora_fin)}</div>`).join('') || '—'}</td>`).join('')}</tr>
              ${(cal.workers || []).slice(0, 45).map((w) => `<tr><td class="bbcn-cal-worker">${esc(w.nombre)}<div style="font-size:10px;color:#64748b;">${esc(w.categoria)}</div></td>${days.map((d) => {
                const evs = [];
                (cal.absences || []).filter((a) => a.worker_id === w.id && a.fecha_inicio <= d && a.fecha_fin >= d).forEach((a) => evs.push(`<div class="bbcn-cal-ev ev-purple">🏖️ ${esc(a.tipo)}</div>`));
                (cal.medical || []).filter((m) => m.worker_id === w.id && m.fecha === d).forEach((m) => evs.push(`<div class="bbcn-cal-ev ev-purple">🩺 ${esc(m.tipo)} ${esc(m.hora_inicio || '')}</div>`));
                (cal.specials || []).filter((s) => (s.worker_ids || '').split(',').includes(String(w.id)) && s.fecha === d).forEach((s) => evs.push(`<div class="bbcn-cal-ev ev-blue">🔵 ${esc(s.cliente)}</div>`));
                (cal.uncovered || []).filter((u) => u.assigned_worker_id === w.id && u.fecha === d).forEach((u) => evs.push(`<div class="bbcn-cal-ev ${u.estado === 'CUBIERTO' ? 'ev-green' : 'ev-amber'}" onclick="window.BrigadasBCN.jumpToAssign(${u.id})"><b>${esc(u.cliente)}</b> ${esc(u.hora_inicio)}–${esc(u.hora_fin)}</div>`));
                return `<td>${evs.join('')}</td>`;
              }).join('')}</tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  function renderWorkersView() {
    const caeByWorker = {};
    (state.cae || []).forEach((c) => {
      const k = norm(c.worker_name);
      if (!caeByWorker[k]) caeByWorker[k] = { verde: 0, amarillo: 0, rojo: 0, total: 0 };
      caeByWorker[k].total++;
      if (c.semaforo === 'VERDE') caeByWorker[k].verde++;
      else if (c.semaforo === 'ROJO') caeByWorker[k].rojo++;
      else caeByWorker[k].amarillo++;
    });

    // Complementar en_equipo_gerard desde el snapshot real si viene de Supabase sin la columna extra
    const seedGerardNames = new Set(
      ((window.BRIGADAS_BCN_DATA && window.BRIGADAS_BCN_DATA.workers) || [])
        .filter((x) => x.en_equipo_gerard === 1)
        .map((x) => norm(x.nombre))
    );

    const baseWorkers = _buildOfficialRoster(state.workers);
    const enriched = baseWorkers.map((w) => {
      const wn = norm(w.nombre);
      const isGerard = true;
      const caeInfo = caeByWorker[wn] || { verde: 0, amarillo: 0, rojo: 0, total: 0 };
      return { ...w, _isGerard: isGerard, _cae: caeInfo };
    });

    const gerardCount = enriched.filter((w) => w._isGerard).length;
    const q = norm(state.workersQuery);
    const list = enriched.filter((w) => {
      if (state.workersFilter === 'GERARD' && !w._isGerard) return false;
      if (state.workersFilter === 'BRIGADA' && w.categoria !== 'BRIGADA' && !w.es_brigada) return false;
      if (state.workersFilter === 'EMERGENCIAS' && w.categoria !== 'EMERGENCIAS' && !w.es_emergencias) return false;
      if (state.workersFilter === 'CAE' && w._cae.total === 0) return false;
      if (q && !norm(`${w.nombre} ${w.dni || ''} ${w.telefono || ''} ${w.poblacion || ''} ${w.matricula || ''}`).includes(q)) return false;
      return true;
    });

    return `
      <div class="bbcn-card">
        <div class="bbcn-card-header">
          <div class="bbcn-card-title">
            👷 5.4 Equipo Brigadas &amp; Emergencias (${list.length} mostrados / ${enriched.length} totales)
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <button class="bbcn-btn bbcn-btn-sm ${state.workersFilter === 'GERARD' ? 'bbcn-btn-primary' : ''}"
              onclick="window.BrigadasBCN.setWorkersFilter('GERARD')">⭐ Equipo GERARD SERRA (${gerardCount})</button>
            <button class="bbcn-btn bbcn-btn-sm ${state.workersFilter === 'TODOS' ? 'bbcn-btn-primary' : ''}"
              onclick="window.BrigadasBCN.setWorkersFilter('TODOS')">Todos (${enriched.length})</button>
            <button class="bbcn-btn bbcn-btn-sm ${state.workersFilter === 'BRIGADA' ? 'bbcn-btn-primary' : ''}"
              onclick="window.BrigadasBCN.setWorkersFilter('BRIGADA')">Brigada</button>
            <button class="bbcn-btn bbcn-btn-sm ${state.workersFilter === 'EMERGENCIAS' ? 'bbcn-btn-primary' : ''}"
              onclick="window.BrigadasBCN.setWorkersFilter('EMERGENCIAS')">Emergencias</button>
            <button class="bbcn-btn bbcn-btn-sm ${state.workersFilter === 'CAE' ? 'bbcn-btn-primary' : ''}"
              onclick="window.BrigadasBCN.setWorkersFilter('CAE')">🛡️ Con CAE</button>
            <button class="bbcn-btn bbcn-btn-sm bbcn-btn-success" onclick="window.BrigadasBCN.syncGerardHo()" title="Sincronizar plantilla de GERARD SERRA (00059409) desde HO SAP">
              🔄 Sync HO SAP (Gerard)
            </button>
            <button class="bbcn-btn bbcn-btn-primary bbcn-btn-sm" onclick="window.BrigadasBCN.openWorkerModal()">➕ Nuevo</button>
          </div>
        </div>
        <div class="bbcn-toolbar">
          <input class="bbcn-input" style="min-width:260px;" placeholder="🔍 Buscar por nombre, DNI, teléfono, población, matrícula..."
            value="${esc(state.workersQuery)}" oninput="window.BrigadasBCN.setWorkersQuery(this.value)" />
          <span style="font-size:12px;color:#475569;">Pulsa <b>📜 Historial y CAE</b> en cualquier operario para ver todos los clientes donde ha trabajado y sus acreditaciones CAE.</span>
        </div>
        <div class="bbcn-table-wrap">
          <table class="bbcn-table">
            <thead>
              <tr>
                <th>Operario / HO SAP</th>
                <th>Teléfono WA / DNI</th>
                <th>Categoría / Contrato</th>
                <th>Vehículo / Zona</th>
                <th>CAE</th>
                <th>Estado</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              ${list.map((w) => `
                <tr>
                  <td>
                    <b>${esc(w.nombre)}</b>
                    ${w._isGerard ? '<span class="bbcn-badge b-blue" style="margin-left:5px;font-size:10px;">⭐ GERARD SERRA</span>' : ''}
                    ${w.sap_worker_id ? `<div class="bbcn-mono" style="font-size:10.5px;color:#64748b;">SAP ID: ${esc(w.sap_worker_id)}</div>` : ''}
                  </td>
                  <td>
                    <div class="bbcn-mono">📞 ${esc(w.telefono || 'Sin teléfono')}</div>
                    ${w.dni ? `<div class="bbcn-mono" style="font-size:10.5px;color:#64748b;">DNI: ${esc(w.dni)}</div>` : ''}
                  </td>
                  <td>
                    <span class="bbcn-badge b-blue">${esc(w.categoria)}</span>
                    ${w.horas_semana ? `<div style="font-size:11px;color:#475569;margin-top:2px;">${w.horas_semana}h/sem · ${esc(w.tipo_contrato || '')}</div>` : ''}
                  </td>
                  <td>
                    ${w.vehiculo_empresa ? '🚐 Emp.' : w.vehiculo_propio ? '🚗 Prop.' : w.tiene_moto ? '🏍️ Moto' : '—'}
                    <span class="bbcn-mono">${esc(w.matricula || '')}</span>
                    <div style="font-size:11px;color:#64748b;">${esc(w.poblacion || '—')} · ${esc(w.zona_operativa || '')}</div>
                  </td>
                  <td>
                    ${w._cae.total > 0
                      ? `${w._cae.verde ? `<span class="bbcn-badge b-green">🟢 ${w._cae.verde}</span> ` : ''}${w._cae.amarillo ? `<span class="bbcn-badge b-amber">🟡 ${w._cae.amarillo}</span> ` : ''}${w._cae.rojo ? `<span class="bbcn-badge b-red">🔴 ${w._cae.rojo}</span>` : ''}`
                      : '<span style="color:#94a3b8;font-size:11px;">Sin CAE reg.</span>'}
                  </td>
                  <td>${estadoBadge(w.estado)}</td>
                  <td>
                    <div style="display:flex;gap:5px;flex-wrap:wrap;">
                      <button class="bbcn-btn bbcn-btn-sm bbcn-btn-primary" onclick="window.BrigadasBCN.openWorkerHistoryModal(${w.id}, '${esc(w.nombre)}')">📜 Historial y CAE</button>
                      <button class="bbcn-btn bbcn-btn-sm" onclick='window.BrigadasBCN.openWorkerModal(${JSON.stringify(w).replace(/'/g, "&#39;")})'>✏️</button>
                    </div>
                  </td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  async function openWorkerHistoryModal(workerId, workerName) {
    try {
      let data = null;
      if (state.backendMode === 'live') {
        data = await api(`/workers/${workerId}/history`);
      } else {
        // Construir historial completo combinando snapshot real + datos actuales (funciona 100% en Supabase Cloud / Online)
        const seed = window.BRIGADAS_BCN_DATA || {};
        const db = getLocalDB();
        const w = state.workers.find((x) => x.id === workerId) || db.workers.find((x) => norm(x.nombre) === norm(workerName)) || { id: workerId, nombre: workerName };
        const nFull = norm(w.nombre);
        const tokens = nFull.split(' ').filter((t) => t.length >= 3);
        const matchesName = (txt) => {
          const nt = norm(txt);
          if (!nt) return false;
          if (nt === nFull || nt.includes(nFull) || nFull.includes(nt)) return true;
          if (tokens.length >= 2 && nt.includes(tokens[0]) && nt.includes(tokens[1])) return true;
          if (tokens.length >= 2 && (nt === tokens[1] || nt === tokens[0]) && nt.length >= 4) return true;
          return false;
        };

        const caeRows = (db.cae || seed.cae || []).filter((c) => c.worker_id === w.id || matchesName(c.worker_name));
        const allUnc = [...state.uncovered, ...(db.uncovered || [])];
        const seenU = new Set();
        const myUnc = [];
        allUnc.forEach((u) => {
          if (seenU.has(u.id)) return;
          if (u.assigned_worker_id === w.id || matchesName(u.trabajador_texto) || matchesName(u.assigned_worker_name)) {
            seenU.add(u.id);
            myUnc.push({ ...u, origen: 'COBERTURA' });
          }
        });
        const mySpec = (db.special || seed.special || [])
          .filter((s) => s.responsable_id === w.id || matchesName(s.responsable_name) || matchesName(s.operarios_names))
          .map((s) => ({ ...s, origen: s.tipo_trabajo || 'ESPECIAL' }));

        const historial = [...myUnc, ...mySpec].sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || '')));
        const byCli = {};
        historial.forEach((s) => {
          const cli = String(s.cliente || 'SIN CLIENTE').trim().toUpperCase();
          if (!byCli[cli]) {
            const cMatch = caeRows.find((c) => norm(c.cliente) && (norm(c.cliente).includes(norm(cli)) || norm(cli).includes(norm(c.cliente))));
            byCli[cli] = { cliente: cli, veces: 0, horas: 0, ultima_fecha: s.fecha || '', cae_semaforo: cMatch?.semaforo || null, cae_jira: cMatch?.jira_ticket || '' };
          }
          byCli[cli].veces++;
          byCli[cli].horas = Math.round((byCli[cli].horas + Number(s.horas || 0)) * 10) / 10;
        });
        const clientes_resumen = Object.values(byCli).sort((a, b) => b.veces - a.veces || b.horas - a.horas);
        data = {
          worker: w,
          cae: caeRows,
          clientes_resumen,
          historial: historial.slice(0, 150),
          totales: {
            servicios: historial.length,
            horas: Math.round(historial.reduce((s, x) => s + Number(x.horas || 0), 0) * 10) / 10,
            clientes_distintos: clientes_resumen.length,
            cae_verde: caeRows.filter((c) => c.semaforo === 'VERDE').length,
            cae_rojo: caeRows.filter((c) => c.semaforo === 'ROJO').length,
          },
        };
      }

      const w = data.worker;
      const t = data.totales;
      openModal(
        `📜 Ficha Operativa, Historial y CAE — ${esc(w.nombre)}`,
        `
        <div class="xl-kpi-strip" style="margin-bottom:14px;">
          <div class="xl-kpi-pill p-blue">📋 Servicios trabajados: ${t.servicios}</div>
          <div class="xl-kpi-pill p-blue">⏱️ Horas acumuladas: ${t.horas}h</div>
          <div class="xl-kpi-pill p-purple">🏢 Clientes distintos: ${t.clientes_distintos}</div>
          <div class="xl-kpi-pill p-green">🟢 CAE Autorizados: ${t.cae_verde}</div>
          <div class="xl-kpi-pill p-red">🔴 CAE Bloqueados: ${t.cae_rojo}</div>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">
          <div class="bbcn-card">
            <div class="bbcn-card-header"><div class="bbcn-card-title">🛡️ Acreditaciones CAE (${data.cae.length})</div></div>
            <div class="bbcn-table-wrap" style="max-height:220px;">
              <table class="bbcn-table">
                <thead><tr><th>Cliente</th><th>Semáforo</th><th>JIRA / Obs.</th></tr></thead>
                <tbody>
                  ${data.cae.length === 0
                    ? '<tr><td colspan="3" style="color:#64748b;text-align:center;padding:14px;">Sin registros CAE específicos</td></tr>'
                    : data.cae.map((c) => `<tr><td><b>${esc(c.cliente)}</b></td><td>${estadoBadge(c.semaforo)}</td><td style="font-size:11px;">${c.jira_ticket ? `<b>${esc(c.jira_ticket)}</b> ` : ''}${esc(c.observaciones || '—')}</td></tr>`).join('')}
                </tbody>
              </table>
            </div>
          </div>

          <div class="bbcn-card">
            <div class="bbcn-card-header"><div class="bbcn-card-title">🏢 Clientes donde ha trabajado (${data.clientes_resumen.length})</div></div>
            <div class="bbcn-table-wrap" style="max-height:220px;">
              <table class="bbcn-table">
                <thead><tr><th>Cliente</th><th>Veces</th><th>Horas</th><th>CAE</th><th>Última</th></tr></thead>
                <tbody>
                  ${data.clientes_resumen.length === 0
                    ? '<tr><td colspan="5" style="color:#64748b;text-align:center;padding:14px;">Sin historial registrado todavía</td></tr>'
                    : data.clientes_resumen.map((c) => `<tr><td><b>${esc(c.cliente)}</b></td><td class="bbcn-mono"><b>${c.veces}</b></td><td class="bbcn-mono">${c.horas}h</td><td>${c.cae_semaforo ? estadoBadge(c.cae_semaforo) : '—'}</td><td class="bbcn-mono">${fmtDateES(c.ultima_fecha)}</td></tr>`).join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div class="bbcn-card">
          <div class="bbcn-card-header"><div class="bbcn-card-title">📅 Historial Detallado de Servicios (${data.historial.length})</div></div>
          <div class="bbcn-table-wrap" style="max-height:240px;">
            <table class="bbcn-table">
              <thead><tr><th>Fecha</th><th>Tipo</th><th>Cliente</th><th>Horario</th><th>Horas</th><th>Observaciones</th></tr></thead>
              <tbody>
                ${data.historial.length === 0
                  ? '<tr><td colspan="6" style="color:#64748b;text-align:center;padding:14px;">Sin servicios registrados</td></tr>'
                  : data.historial.map((h) => `<tr><td class="bbcn-mono">${fmtDateES(h.fecha)}</td><td><span class="bbcn-badge b-blue">${esc(h.origen || 'COBERTURA')}</span></td><td><b>${esc(h.cliente)}</b></td><td class="bbcn-mono">${esc(h.hora_inicio || '--:--')}–${esc(h.hora_fin || '--:--')}</td><td class="bbcn-mono">${h.horas || 0}h</td><td style="font-size:11.5px;">${esc(h.observaciones || '—')}</td></tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
        `,
        true
      );
    } catch (e) {
      toast(e.message, true);
    }
  }

  function renderAbsencesView() {
    return `<div class="bbcn-card"><div class="bbcn-card-header"><div class="bbcn-card-title">🏖️ 5.5 Vacaciones y Ausencias (${state.absences.length})</div><button class="bbcn-btn bbcn-btn-primary bbcn-btn-sm" onclick="window.BrigadasBCN.openAbsenceModal()">➕ Registrar Ausencia</button></div><div class="bbcn-table-wrap"><table class="bbcn-table"><thead><tr><th>Trabajador</th><th>Tipo</th><th>Desde</th><th>Hasta</th><th>Estado</th><th>Conflictos</th><th>Acciones</th></tr></thead><tbody>${state.absences.map((a) => `<tr><td><b>${esc(a.worker_name)}</b></td><td><span class="bbcn-badge b-purple">${esc(a.tipo)}</span></td><td class="bbcn-mono">${fmtDateES(a.fecha_inicio)}</td><td class="bbcn-mono">${fmtDateES(a.fecha_fin)}</td><td>${estadoBadge(a.estado)}</td><td>${a.conflicts_count > 0 ? `<span class="bbcn-badge b-red">⚠️ ${a.conflicts_count}</span>` : '<span class="bbcn-badge b-green">OK</span>'}</td><td><button class="bbcn-btn bbcn-btn-sm" onclick="window.BrigadasBCN.deleteAbsence(${a.id})">🗑️</button></td></tr>`).join('')}</tbody></table></div></div>`;
  }

  function renderMedicalView() {
    return `<div class="bbcn-card"><div class="bbcn-card-header"><div class="bbcn-card-title">🩺 5.6 Médicos y Permisos (${state.medical.length})</div><button class="bbcn-btn bbcn-btn-primary bbcn-btn-sm" onclick="window.BrigadasBCN.openMedicalModal()">➕ Registrar Visita</button></div><div class="bbcn-table-wrap"><table class="bbcn-table"><thead><tr><th>Fecha</th><th>Trabajador</th><th>Tipo</th><th>Horario</th><th>Restricción</th><th>Acción</th></tr></thead><tbody>${state.medical.map((m) => `<tr><td class="bbcn-mono">${fmtDateES(m.fecha)}</td><td><b>${esc(m.worker_name)}</b></td><td><span class="bbcn-badge b-purple">${esc(m.tipo)}</span></td><td class="bbcn-mono">${esc(m.hora_inicio || '--:--')}–${esc(m.hora_fin || '--:--')}</td><td>${esc(m.restriccion_texto || m.restriccion_tipo)}</td><td><button class="bbcn-btn bbcn-btn-sm" onclick="window.BrigadasBCN.deleteMedical(${m.id})">🗑️</button></td></tr>`).join('')}</tbody></table></div></div>`;
  }

  function renderSpecialView() {
    return `<div class="bbcn-card"><div class="bbcn-card-header"><div class="bbcn-card-title">🪟 5.7 Cristales, Moquetas y Especiales</div><div style="display:flex;gap:6px;"><button class="bbcn-btn bbcn-btn-sm ${state.specialSubtab === 'plan' ? 'bbcn-btn-primary' : ''}" onclick="window.BrigadasBCN.setSpecialSubtab('plan')">Planificación (${state.special.length})</button><button class="bbcn-btn bbcn-btn-sm ${state.specialSubtab === 'rec' ? 'bbcn-btn-primary' : ''}" onclick="window.BrigadasBCN.setSpecialSubtab('rec')">🔁 Frecuencias (${state.recurrences.length})</button><button class="bbcn-btn bbcn-btn-sm bbcn-btn-primary" onclick="window.BrigadasBCN.openSpecialModal()">➕ Nuevo Especial</button></div></div>${state.specialSubtab === 'plan' ? `<div class="bbcn-table-wrap"><table class="bbcn-table"><thead><tr><th>Fecha</th><th>Tipo</th><th>Cliente</th><th>Operarios</th><th>Horas</th><th>Gestor</th><th>Estado</th><th>Acción</th></tr></thead><tbody>${state.special.map((s) => `<tr><td class="bbcn-mono">${fmtDateES(s.fecha)}</td><td><span class="bbcn-badge b-blue">${esc(s.tipo_trabajo)}</span></td><td><b>${esc(s.cliente)}</b></td><td>${esc(s.operarios_names || s.responsable_name || '—')}</td><td class="bbcn-mono">${s.horas || 0}h</td><td>${esc(s.gestor_nombre || '—')}</td><td>${estadoBadge(s.estado)}</td><td>${s.estado !== 'REALIZADO' ? `<button class="bbcn-btn bbcn-btn-sm bbcn-btn-success" onclick="window.BrigadasBCN.markSpecialDone(${s.id})">✅</button>` : ''} <button class="bbcn-btn bbcn-btn-sm" onclick="window.BrigadasBCN.deleteSpecial(${s.id})">🗑️</button></td></tr>`).join('')}</tbody></table></div>` : `<div class="bbcn-table-wrap"><table class="bbcn-table"><thead><tr><th>Cliente</th><th>Frecuencia</th><th>Día</th><th>Operarios</th><th>Obs.</th></tr></thead><tbody>${state.recurrences.map((r) => `<tr><td><b>${esc(r.cliente)}</b></td><td><span class="bbcn-badge b-purple">${esc(r.frecuencia)}</span></td><td>${esc(r.dia_preferente || '—')}</td><td>${r.operarios_req}</td><td>${esc(r.observaciones || '—')}</td></tr>`).join('')}</tbody></table></div>`}</div>`;
  }

  function renderCaeView() {
    return `<div class="bbcn-card"><div class="bbcn-card-header"><div class="bbcn-card-title">🛡️ 5.8 CAE Brigadas (${state.cae.length})</div><div style="display:flex;gap:6px;">${['TODOS', 'ROJO', 'AMARILLO', 'VERDE'].map((f) => `<button class="bbcn-btn bbcn-btn-sm ${state.caeFilter === f ? 'bbcn-btn-primary' : ''}" onclick="window.BrigadasBCN.setCaeFilter('${f}')">${f}</button>`).join('')}<button class="bbcn-btn bbcn-btn-sm bbcn-btn-primary" onclick="window.BrigadasBCN.openCaeModal()">➕ Actualizar CAE</button></div></div><div class="bbcn-table-wrap"><table class="bbcn-table"><thead><tr><th>Semáforo</th><th>Cliente</th><th>Trabajador</th><th>Formación</th><th>Accesos</th><th>Rev. Médica</th><th>JIRA / Obs.</th></tr></thead><tbody>${state.cae.map((c) => `<tr><td>${estadoBadge(c.semaforo)}</td><td><b>${esc(c.cliente)}</b></td><td><b>${esc(c.worker_name)}</b></td><td>${esc(c.formacion_ok)}</td><td>${esc(c.accesos_ok)}</td><td>${esc(c.revision_medica_ok)}</td><td>${c.jira_ticket ? `<span class="bbcn-badge b-blue">${esc(c.jira_ticket)}</span> ` : ''}${esc(c.observaciones || '—')}</td></tr>`).join('')}</tbody></table></div></div>`;
  }

  function renderReportsView() {
    const r = state.reports || {};
    return `
      <div class="bbcn-reports-grid">
        <div class="bbcn-card"><div class="bbcn-card-header"><div class="bbcn-card-title">📈 Descubiertos por Mes</div></div><div class="bbcn-table-wrap" style="max-height:280px;"><table class="bbcn-table"><thead><tr><th>Mes</th><th>Total</th><th>Cubiertos</th><th>Horas</th></tr></thead><tbody>${(r.descubiertos_por_mes || []).map((x) => `<tr><td class="bbcn-mono"><b>${esc(x.mes)}</b></td><td>${x.total}</td><td>${x.cubiertos}</td><td class="bbcn-mono">${x.horas}h</td></tr>`).join('')}</tbody></table></div></div>
        <div class="bbcn-card"><div class="bbcn-card-header"><div class="bbcn-card-title">🏢 Top Clientes</div></div><div class="bbcn-table-wrap" style="max-height:280px;"><table class="bbcn-table"><thead><tr><th>Cliente</th><th>Total</th><th>Horas</th></tr></thead><tbody>${(r.descubiertos_por_cliente || []).map((x) => `<tr><td><b>${esc(x.cliente)}</b></td><td>${x.total}</td><td class="bbcn-mono">${x.horas}h</td></tr>`).join('')}</tbody></table></div></div>
        <div class="bbcn-card"><div class="bbcn-card-header"><div class="bbcn-card-title">🏆 Coberturas por Trabajador</div></div><div class="bbcn-table-wrap" style="max-height:280px;"><table class="bbcn-table"><thead><tr><th>Trabajador</th><th>Coberturas</th><th>Horas</th></tr></thead><tbody>${(r.coberturas_por_trabajador || []).map((x) => `<tr><td><b>${esc(x.nombre)}</b></td><td><b>${x.coberturas}</b></td><td class="bbcn-mono">${x.horas}h</td></tr>`).join('')}</tbody></table></div></div>
      </div>
      <div class="bbcn-card" style="margin-top:14px;"><div class="bbcn-card-header"><div class="bbcn-card-title">📜 Auditoría de Cambios</div></div><div class="bbcn-table-wrap" style="max-height:260px;"><table class="bbcn-table"><thead><tr><th>Fecha</th><th>Usuario</th><th>Acción</th><th>Detalle</th></tr></thead><tbody>${state.audit.map((a) => `<tr><td class="bbcn-mono">${esc(a.ts)}</td><td><b>${esc(a.actor)}</b></td><td><span class="bbcn-badge b-slate">${esc(a.action)}</span></td><td>${esc(a.details)}</td></tr>`).join('')}</tbody></table></div></div>`;
  }

  // --------------------------------------------------------------------------
  // MODALES DE ALTA
  // --------------------------------------------------------------------------

  async function openNewUncoveredModal() {
    openModal('➕ Nuevo Descubierto', `
      <form onsubmit="window.BrigadasBCN.submitUncovered(event)">
        <div class="bbcn-form-grid">
          <div class="bbcn-field"><label>Fecha *</label><input class="bbcn-input" name="fecha" type="date" value="${esc(state.fecha)}" required /></div>
          <div class="bbcn-field"><label>Prioridad</label><select class="bbcn-select" name="prioridad"><option value="ALTA">⚡ ALTA</option><option value="CRITICA">🔥 CRÍTICA</option><option value="MEDIA" selected>Media</option></select></div>
          <div class="bbcn-field full"><label>Cliente *</label><input class="bbcn-input" name="cliente" placeholder="Ej: VUELING TERMINAL 2" required /></div>
          <div class="bbcn-field"><label>Motivo</label><select class="bbcn-select" name="motivo"><option value="BAJA_IT">Baja IT</option><option value="VACACIONES">Vacaciones</option><option value="AUSENCIA">Ausencia</option><option value="PERMISO">Permiso</option><option value="SIN_INCORPORACION">Sin incorporación</option><option value="OTRO">Otro</option></select></div>
          <div class="bbcn-field"><label>Hora Inicio / Fin</label><div style="display:flex;gap:6px;"><input class="bbcn-input" name="hora_inicio" type="time" value="08:00" /><input class="bbcn-input" name="hora_fin" type="time" value="14:00" /></div></div>
          <div class="bbcn-field full"><label>Observaciones</label><textarea class="bbcn-input" name="observaciones" rows="2"></textarea></div>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
          <button type="button" class="bbcn-btn" onclick="window.BrigadasBCN.closeModal()">Cancelar</button>
          <button type="submit" class="bbcn-btn bbcn-btn-primary">💾 Crear</button>
        </div>
      </form>`);
  }

  function openWorkerModal(w = null) {
    const isEdit = Boolean(w);
    openModal(isEdit ? `✏️ Editar: ${esc(w.nombre)}` : '➕ Nuevo Trabajador', `
      <form onsubmit="window.BrigadasBCN.submitWorker(event, ${isEdit ? w.id : 'null'})">
        <div class="bbcn-form-grid">
          <div class="bbcn-field"><label>Nombre *</label><input class="bbcn-input" name="nombre" value="${esc(w?.nombre || '')}" required /></div>
          <div class="bbcn-field"><label>Teléfono WhatsApp</label><input class="bbcn-input" name="telefono" value="${esc(w?.telefono || '')}" placeholder="6XXXXXXXX" /></div>
          <div class="bbcn-field"><label>Categoría</label><select class="bbcn-select" name="categoria">${['BRIGADA', 'EMERGENCIAS', 'JEFE_BRIGADA', 'PREPARADOR'].map((c) => `<option value="${c}" ${w?.categoria === c ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
          <div class="bbcn-field"><label>Estado</label><select class="bbcn-select" name="estado">${['ACTIVO', 'VACACIONES', 'BAJA_IT', 'NO_DISPONIBLE'].map((e) => `<option value="${e}" ${w?.estado === e ? 'selected' : ''}>${e}</option>`).join('')}</select></div>
          <div class="bbcn-field"><label>Población</label><input class="bbcn-input" name="poblacion" value="${esc(w?.poblacion || '')}" /></div>
          <div class="bbcn-field"><label>Matrícula</label><input class="bbcn-input" name="matricula" value="${esc(w?.matricula || '')}" /></div>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
          <button type="button" class="bbcn-btn" onclick="window.BrigadasBCN.closeModal()">Cancelar</button>
          <button type="submit" class="bbcn-btn bbcn-btn-primary">💾 Guardar</button>
        </div>
      </form>`);
  }

  function openAbsenceModal() {
    openModal('🏖️ Registrar Vacaciones / Ausencia', `
      <form onsubmit="window.BrigadasBCN.submitAbsence(event)">
        <div class="bbcn-form-grid">
          <div class="bbcn-field full"><label>Trabajador</label><select class="bbcn-select" name="worker_id">${state.workers.map((w) => `<option value="${w.id}">${esc(w.nombre)}</option>`).join('')}</select></div>
          <div class="bbcn-field"><label>Tipo</label><select class="bbcn-select" name="tipo"><option value="VACACIONES">Vacaciones</option><option value="BAJA_IT">Baja IT</option><option value="PERMISO">Permiso</option></select></div>
          <div class="bbcn-field"><label>Estado</label><select class="bbcn-select" name="estado"><option value="APROBADA">Aprobada</option><option value="SOLICITADA">Solicitada</option></select></div>
          <div class="bbcn-field"><label>Inicio</label><input class="bbcn-input" name="fecha_inicio" type="date" value="${esc(state.fecha)}" required /></div>
          <div class="bbcn-field"><label>Fin</label><input class="bbcn-input" name="fecha_fin" type="date" value="${esc(state.fecha)}" required /></div>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;"><button type="submit" class="bbcn-btn bbcn-btn-primary">💾 Guardar</button></div>
      </form>`);
  }

  function openMedicalModal() {
    openModal('🩺 Registrar Visita Médica / Permiso', `
      <form onsubmit="window.BrigadasBCN.submitMedical(event)">
        <div class="bbcn-form-grid">
          <div class="bbcn-field full"><label>Trabajador</label><select class="bbcn-select" name="worker_id">${state.workers.map((w) => `<option value="${w.id}">${esc(w.nombre)}</option>`).join('')}</select></div>
          <div class="bbcn-field"><label>Fecha</label><input class="bbcn-input" name="fecha" type="date" value="${esc(state.fecha)}" required /></div>
          <div class="bbcn-field"><label>Tipo</label><select class="bbcn-select" name="tipo"><option value="VISITA_MEDICA">Visita Médica</option><option value="HORAS_SINDICALES">Horas Sindicales</option></select></div>
          <div class="bbcn-field"><label>Hora Ini / Fin</label><div style="display:flex;gap:6px;"><input class="bbcn-input" name="hora_inicio" type="time" value="09:00" /><input class="bbcn-input" name="hora_fin" type="time" value="12:00" /></div></div>
          <div class="bbcn-field full"><label>Restricción</label><input class="bbcn-input" name="restriccion_texto" placeholder="Ej: No puede trabajar por la tarde" /></div>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;"><button type="submit" class="bbcn-btn bbcn-btn-primary">💾 Guardar</button></div>
      </form>`);
  }

  function openSpecialModal() {
    openModal('🪟 Nuevo Servicio Especial', `
      <form onsubmit="window.BrigadasBCN.submitSpecial(event)">
        <div class="bbcn-form-grid">
          <div class="bbcn-field full"><label>Cliente *</label><input class="bbcn-input" name="cliente" required /></div>
          <div class="bbcn-field"><label>Tipo</label><select class="bbcn-select" name="tipo_trabajo"><option value="CRISTALES">Cristales</option><option value="MOQUETAS">Moquetas</option><option value="FREGADORAS">Fregadoras</option><option value="LIMPIEZA_ESPECIAL">Limpieza Especial</option><option value="PRESUPUESTO">Presupuesto</option></select></div>
          <div class="bbcn-field"><label>Fecha</label><input class="bbcn-input" name="fecha" type="date" value="${esc(state.fecha)}" required /></div>
          <div class="bbcn-field"><label>Responsable</label><select class="bbcn-select" name="responsable_id"><option value="">—</option>${state.workers.map((w) => `<option value="${w.id}">${esc(w.nombre)}</option>`).join('')}</select></div>
          <div class="bbcn-field"><label>Gestor</label><input class="bbcn-input" name="gestor_nombre" /></div>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;"><button type="submit" class="bbcn-btn bbcn-btn-primary">💾 Programar</button></div>
      </form>`);
  }

  function openCaeModal() {
    openModal('🛡️ Actualizar CAE', `
      <form onsubmit="window.BrigadasBCN.submitCae(event)">
        <div class="bbcn-form-grid">
          <div class="bbcn-field full"><label>Trabajador</label><select class="bbcn-select" name="worker_id">${state.workers.map((w) => `<option value="${w.id}">${esc(w.nombre)}</option>`).join('')}</select></div>
          <div class="bbcn-field full"><label>Cliente *</label><input class="bbcn-input" name="cliente" required /></div>
          ${['formacion_ok:Formación', 'accesos_ok:Accesos', 'revision_medica_ok:Rev. Médica', 'documentacion_ok:Documentación'].map((p) => { const [k, l] = p.split(':'); return `<div class="bbcn-field"><label>${l}</label><select class="bbcn-select" name="${k}"><option value="OK">OK</option><option value="PENDIENTE">PENDIENTE</option><option value="BLOQUEADO">BLOQUEADO</option></select></div>`; }).join('')}
          <div class="bbcn-field"><label>JIRA</label><input class="bbcn-input" name="jira_ticket" /></div>
          <div class="bbcn-field"><label>Obs.</label><input class="bbcn-input" name="observaciones" /></div>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;"><button type="submit" class="bbcn-btn bbcn-btn-primary">💾 Guardar</button></div>
      </form>`);
  }

  let _lastTypingTs = 0;
  document.addEventListener('input', () => { _lastTypingTs = Date.now(); }, true);

  async function silentLiveRefresh(forceToast = false) {
    if (document.hidden && !forceToast) return;
    if (!document.querySelector('.bbcn-root')) return;
    if (state.activeTab !== 'dashboard') return;
    if (!forceToast && Date.now() - _lastTypingTs < 2500) return;
    if (document.getElementById('bbcn-modal-root') || document.getElementById('xl-af-popover')) return;
    try {
      const qParams = new URLSearchParams();
      if (state.dateScope === 'day') {
        qParams.set('fecha', state.fecha);
      } else if (state.dateScope === 'week') {
        const days = getDisplayWeekDays(state.fecha);
        qParams.set('fecha_desde', days[0]);
        qParams.set('fecha_hasta', days[days.length - 1]);
      } else if (state.dateScope === 'all_recent' && state.histMonth) {
        const [yy, mm] = state.histMonth.split('-').map(Number);
        const lastDay = new Date(yy, mm, 0).getDate();
        qParams.set('fecha_desde', `${state.histMonth}-01`);
        qParams.set('fecha_hasta', `${state.histMonth}-${String(lastDay).padStart(2, '0')}`);
      }
      if (state.filters.estado !== 'TODOS') qParams.set('estado', state.filters.estado);
      if (state.filters.q && state.dateScope === 'all_recent') qParams.set('q', state.filters.q);
      qParams.set('limit', '1000');

      const [dash, unc] = await Promise.all([
        api(`/dashboard?fecha=${encodeURIComponent(state.fecha)}`),
        api(`/uncovered?${qParams.toString()}`),
      ]);
      const items = unc.items || [];
      const hash = JSON.stringify(
        items.map((u) => [u.id, u.fecha, u.cliente, u.trabajador_texto, u.assigned_worker_name, u.hora_inicio, u.hora_fin, u.estado, u.row_color, u.obs_color, u.observaciones])
      );
      state.lastLiveTime = new Date().toTimeString().slice(0, 8);
      const badgeEl = document.getElementById('bbcn-live-badge');
      if (badgeEl && state.backendMode === 'cloud') {
        badgeEl.textContent = `☁️ ${state.lastLiveTime}`;
        badgeEl.title = `Nube Tiempo Real · Actualizado ${state.lastLiveTime}`;
      }
      if (hash !== state.lastLiveHash) {
        const wrap = document.querySelector('.bbcn-excel-wrap');
        const prevScroll = wrap ? wrap.scrollTop : 0;
        state.dashboard = dash;
        state.uncovered = items;
        state.lastLiveHash = hash;
        const tbody = document.getElementById('bbcn-excel-tbody');
        const kpiEl = document.querySelector('.xl-kpi-strip');
        if (tbody) {
          tbody.innerHTML = buildExcelTbodyHtml();
          if (kpiEl) kpiEl.outerHTML = renderDashboardKPIs();
          if (wrap) wrap.scrollTop = prevScroll;
        } else {
          render();
        }
        toast('⚡ Actualizado en tiempo real');
      } else if (forceToast) {
        toast(`✅ Al día (${state.lastLiveTime})`);
      }
    } catch (_) {}
  }

  // --------------------------------------------------------------------------
  // MOTOR DE USABILIDAD EXCEL PRO (FLECHAS, ENTER, COPIAR/PEGAR, CLIC DERECHO)
  // --------------------------------------------------------------------------

  function closeExcelCtxMenu() {
    const old = document.getElementById('xl-ctx-menu');
    if (old) old.remove();
  }

  function bindExcelGridInteractions() {
    if (window.__bbcnExcelGridBound) return;
    window.__bbcnExcelGridBound = true;

    // 1. Navegación con flechas, Enter y borrado rápido estilo Excel
    document.addEventListener('keydown', (e) => {
      const inp = e.target;
      if (!inp || !inp.classList || !inp.classList.contains('xl-cell-input')) return;
      const tr = inp.closest('tr');
      const tbody = tr?.closest('#bbcn-excel-tbody');
      if (!tbody) return;

      const rowInputs = Array.from(tr.querySelectorAll('input.xl-cell-input'));
      const colIdx = rowInputs.indexOf(inp);
      if (colIdx < 0) return;

      const moveToRow = (targetTr, targetCol) => {
        if (!targetTr) return;
        const nextInputs = Array.from(targetTr.querySelectorAll('input.xl-cell-input'));
        const dest = nextInputs[Math.min(targetCol, nextInputs.length - 1)];
        if (dest) {
          dest.focus();
          if (dest.type === 'text') dest.select();
        }
      };

      if (e.key === 'ArrowDown' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        if (inp.value !== inp.defaultValue) inp.dispatchEvent(new Event('blur'));
        moveToRow(tr.nextElementSibling, colIdx);
      } else if (e.key === 'ArrowUp' || (e.key === 'Enter' && e.shiftKey)) {
        e.preventDefault();
        if (inp.value !== inp.defaultValue) inp.dispatchEvent(new Event('blur'));
        moveToRow(tr.previousElementSibling, colIdx);
      } else if (e.key === 'ArrowRight' && inp.type === 'text' && inp.selectionStart === inp.value.length) {
        if (colIdx + 1 < rowInputs.length) {
          e.preventDefault();
          const dest = rowInputs[colIdx + 1];
          dest.focus();
          if (dest.type === 'text') dest.select();
        }
      } else if (e.key === 'ArrowLeft' && inp.type === 'text' && inp.selectionStart === 0) {
        if (colIdx > 0) {
          e.preventDefault();
          const dest = rowInputs[colIdx - 1];
          dest.focus();
          if (dest.type === 'text') dest.select();
        }
      }
    });

    // 2. Pegado multi-columna directo desde Excel (Ctrl+V con tabuladores \t)
    document.addEventListener('paste', (e) => {
      const inp = e.target;
      if (!inp || !inp.classList || !inp.classList.contains('xl-cell-input')) return;
      const text = (e.clipboardData || window.clipboardData)?.getData('text') || '';
      if (!text.includes('\t')) return; // pegado normal de 1 celda
      const tr = inp.closest('tr');
      if (!tr?.closest('#bbcn-excel-tbody')) return;
      e.preventDefault();
      const parts = text.replace(/\r/g, '').split('\n')[0].split('\t');
      const rowInputs = Array.from(tr.querySelectorAll('input.xl-cell-input'));
      const startIdx = rowInputs.indexOf(inp);
      parts.forEach((val, offset) => {
        const dest = rowInputs[startIdx + offset];
        if (dest && dest.type === 'text') {
          dest.value = val.trim();
        }
      });
      const uncId = tr.dataset.uncId ? Number(tr.dataset.uncId) : null;
      if (uncId) {
        const patch = {};
        if (rowInputs[1]) patch.cliente = rowInputs[1].value;
        if (rowInputs[2]) patch.trabajador_texto = rowInputs[2].value;
        if (rowInputs[3]) patch.hora_inicio = rowInputs[3].value;
        if (rowInputs[4]) patch.hora_fin = rowInputs[4].value;
        if (rowInputs[5]) patch.observaciones = rowInputs[5].value;
        window.BrigadasBCN.inlineUpdate(uncId, patch);
      } else {
        toast('📥 Pegado en fila vacía — pulsa Enter o 💾 para guardar');
      }
    });

    // 3. Menú contextual con Clic Derecho en cualquier celda de la hoja
    document.addEventListener('contextmenu', (e) => {
      const td = e.target.closest('#bbcn-excel-tbody td');
      if (!td) return;
      const tr = td.closest('tr');
      const uncId = tr?.dataset?.uncId ? Number(tr.dataset.uncId) : null;
      const inp = td.querySelector('input.xl-cell-input');
      e.preventDefault();
      closeExcelCtxMenu();

      const menu = document.createElement('div');
      menu.id = 'xl-ctx-menu';
      menu.className = 'xl-ctx-menu';
      const x = Math.min(window.innerWidth - 250, e.clientX);
      const y = Math.min(window.innerHeight - 360, e.clientY);
      menu.style.left = `${Math.max(8, x)}px`;
      menu.style.top = `${Math.max(8, y)}px`;
      menu.onclick = (ev) => ev.stopPropagation();

      menu.innerHTML = `
        <button class="xl-ctx-item" id="ctx-copy"><span>📋 Copiar celda</span><span style="color:#94a3b8;font-size:10px;">Ctrl+C</span></button>
        <button class="xl-ctx-item" id="ctx-paste"><span>📥 Pegar</span><span style="color:#94a3b8;font-size:10px;">Ctrl+V</span></button>
        <button class="xl-ctx-item" id="ctx-clear"><span>🧹 Borrar celda</span><span style="color:#94a3b8;font-size:10px;">Supr</span></button>
        ${uncId ? `
          <div class="xl-ctx-sep"></div>
          <div style="font-size:10.5px;font-weight:700;color:#64748b;padding:2px 8px;">COLOR DE FILA (CLIENTE / TRAB.)</div>
          <div class="xl-ctx-swatches">
            <button class="xl-swatch" style="background:#d9f2d0;" title="Verde suave (Cubierto)" onclick="window.BrigadasBCN.setRowColorDirect(${uncId}, 'green')"></button>
            <button class="xl-swatch" style="background:#00b050;" title="Verde intenso (Confirmado)" onclick="window.BrigadasBCN.setRowColorDirect(${uncId}, 'darkgreen')"></button>
            <button class="xl-swatch" style="background:#ffff00;" title="Amarillo (Aviso / Asignado)" onclick="window.BrigadasBCN.setRowColorDirect(${uncId}, 'yellow')"></button>
            <button class="xl-swatch" style="background:#ff4d4d;" title="Rojo (Descubierto / Urgente)" onclick="window.BrigadasBCN.setRowColorDirect(${uncId}, 'red')"></button>
            <button class="xl-swatch" style="background:#bae6fd;" title="Azul (Brigada / Especial)" onclick="window.BrigadasBCN.setRowColorDirect(${uncId}, 'blue')"></button>
          </div>
          <div style="font-size:10.5px;font-weight:700;color:#64748b;padding:2px 8px;">COLOR DE OBSERVACIONES</div>
          <div class="xl-ctx-swatches">
            <button class="xl-swatch" style="background:#ffffff;" title="Blanco" onclick="window.BrigadasBCN.setObsColorDirect(${uncId}, '')"></button>
            <button class="xl-swatch" style="background:#ffff00;" title="Amarillo" onclick="window.BrigadasBCN.setObsColorDirect(${uncId}, 'yellow')"></button>
            <button class="xl-swatch" style="background:#4ee4b6;" title="Verde menta" onclick="window.BrigadasBCN.setObsColorDirect(${uncId}, 'mint')"></button>
            <button class="xl-swatch" style="background:#7b1fa2;" title="Morado" onclick="window.BrigadasBCN.setObsColorDirect(${uncId}, 'purple')"></button>
            <button class="xl-swatch" style="background:#ff1744;" title="Rojo" onclick="window.BrigadasBCN.setObsColorDirect(${uncId}, 'red')"></button>
          </div>
          <div class="xl-ctx-sep"></div>
          <button class="xl-ctx-item" onclick="window.BrigadasBCN.duplicateRow(${uncId})"><span>📑 Duplicar fila</span></button>
          <button class="xl-ctx-item" onclick="window.BrigadasBCN.closeExcelCtxMenu();window.BrigadasBCN.openAssignDrawer(${uncId})"><span>⚡ Asignar con Motor Inteligente</span></button>
          <button class="xl-ctx-item" style="color:#b91c1c;" onclick="window.BrigadasBCN.closeExcelCtxMenu();window.BrigadasBCN.deleteUncoveredRow(${uncId})"><span>🗑️ Eliminar fila</span></button>
        ` : ''}
      `;
      document.body.appendChild(menu);

      menu.querySelector('#ctx-copy').onclick = () => {
        const txt = inp ? inp.value : td.textContent.trim();
        navigator.clipboard?.writeText(txt).then(() => toast('📋 Copiado')).catch(() => {});
        closeExcelCtxMenu();
      };
      menu.querySelector('#ctx-paste').onclick = async () => {
        try {
          const txt = await navigator.clipboard.readText();
          if (inp && txt != null) {
            inp.value = txt.trim();
            inp.dispatchEvent(new Event('change'));
            inp.dispatchEvent(new Event('blur'));
          }
        } catch (_) { toast('Usa Ctrl+V directamente en la celda', true); }
        closeExcelCtxMenu();
      };
      menu.querySelector('#ctx-clear').onclick = () => {
        if (inp) {
          inp.value = '';
          inp.dispatchEvent(new Event('change'));
          inp.dispatchEvent(new Event('blur'));
        }
        closeExcelCtxMenu();
      };
      setTimeout(() => document.addEventListener('click', closeExcelCtxMenu, { once: true }), 10);
    });
  }

  // --------------------------------------------------------------------------
  // API PÚBLICA
  // --------------------------------------------------------------------------

  function syncSidebarSubItem(tabId) {
    const items = document.querySelectorAll('#subitems-brigada_bcn .ent-nav-subitem');
    items.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.submodule === tabId);
    });
  }

  window.BrigadasBCN = {
    async mount(viewport, initialTab) {
      state.container = viewport;
      if (_savedUi.fecha && /^\d{4}-\d{2}-\d{2}$/.test(_savedUi.fecha)) state.fecha = _savedUi.fecha;
      else if (!state.fecha) state.fecha = toLocalIso(new Date());
      if (['week', 'day', 'all_recent'].includes(_savedUi.dateScope)) state.dateScope = _savedUi.dateScope;
      if (['by_day', 'all_together', 'board_7d'].includes(_savedUi.weekLayout)) state.weekLayout = _savedUi.weekLayout;
      if (typeof _savedUi.copilotOpen === 'boolean') state.copilotOpen = _savedUi.copilotOpen;
      const validTabs = TABS.map((t) => t.id);
      let pendingAction = null;
      if (initialTab && String(initialTab).startsWith('action:')) {
        pendingAction = String(initialTab).slice(7);
        if (!validTabs.includes(state.activeTab)) state.activeTab = 'dashboard';
      } else if (initialTab && validTabs.includes(initialTab)) {
        state.activeTab = initialTab;
      } else if (_savedUi.activeTab && validTabs.includes(_savedUi.activeTab)) {
        state.activeTab = _savedUi.activeTab;
      } else if (!validTabs.includes(state.activeTab)) {
        state.activeTab = 'dashboard';
      }
      bindExcelGridInteractions();
      if (!state.keyListenerBound) {
        state.keyListenerBound = true;
        document.addEventListener('keydown', (e) => {
          if (!document.querySelector('.bbcn-root')) return;
          if (e.key === 'Escape') closeModal();
          if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
          if (e.key.toLowerCase() === 'n') { e.preventDefault(); openNewUncoveredModal(); }
        });
      }
      if (!window.__bbcnRowFocusBound) {
        window.__bbcnRowFocusBound = true;
        document.addEventListener('focusin', (e) => {
          const tr = e.target?.closest?.('#bbcn-excel-tbody tr[data-unc-id]');
          if (!tr || !state.copilotOpen) return;
          const uid = Number(tr.dataset.uncId);
          if (uid && uid !== state.copilotFocusedRowId) {
            state.copilotFocusedRowId = uid;
            const row = state.uncovered.find((x) => Number(x.id) === uid);
            if (row?.fecha) state.copilotPlanDate = String(row.fecha).slice(0, 10);
            if (state.copilotMode !== 'team' && state.copilotMode !== 'history') {
              state.copilotMode = 'routes';
            }
            if (state.copilotMode !== 'team') state.copilotQuery = '';
            clearTimeout(window.__bbcnFocusRafTimer);
            window.__bbcnFocusRafTimer = setTimeout(() => {
              requestAnimationFrame(() => {
                const panel = document.getElementById('bbcn-copilot-panel');
                if (panel) panel.outerHTML = renderCopilotPanel();
              });
            }, 35);
          }
        });
      }
      if (state.uncovered.length === 0 && window.BRIGADAS_BCN_DATA?.uncovered?.length) {
        const weekSet = new Set(getDisplayWeekDays(state.fecha));
        state.uncovered = window.BRIGADAS_BCN_DATA.uncovered.filter((u) => weekSet.has(u.fecha));
        if (!state.workers.length && window.BRIGADAS_BCN_DATA.workers) state.workers = window.BRIGADAS_BCN_DATA.workers;
        if (!state.absences.length && window.BRIGADAS_BCN_DATA.absences) state.absences = window.BRIGADAS_BCN_DATA.absences;
      }
      render();
      syncSidebarSubItem(state.activeTab);
      await loadCurrentTabData();
      if (pendingAction === 'new') this.openNewUncoveredModal();
      else if (pendingAction === 'faena') this.openDailyDispatchModal();
      else if (pendingAction === 'dispatch') { state.copilotOpen = !state.copilotOpen; render(); }
      else if (pendingAction === 'brief') this.openMorningBrief();
      else if (pendingAction === 'export') this.exportExcel();
      // Auto-refresco silencioso en tiempo real cuando está conectado a Supabase Cloud
      const cloudCfg = getCloudConfig();
      if (cloudCfg && !window.__bbcnCloudPoller) {
        window.__bbcnCloudPoller = setInterval(silentLiveRefresh, cloudCfg.pollMs || 3000);
      }
    },
    switchTab(id) {
      const validTabs = TABS.map((t) => t.id);
      state.activeTab = validTabs.includes(id) ? id : 'dashboard';
      try {
        localStorage.setItem('sifu_ent_last_route_v1', JSON.stringify({ moduleId: 'brigada_bcn', subModuleId: state.activeTab }));
      } catch (_) {}
      saveUiState();
      syncSidebarSubItem(state.activeTab);
      render();
      loadCurrentTabData();
    },
    async forceRefresh() {
      toast('🔄 Actualizando datos...');
      if (!window.__bbcnRowFocusBound) {
        window.__bbcnRowFocusBound = true;
        document.addEventListener('focusin', (e) => {
          const tr = e.target?.closest?.('#bbcn-excel-tbody tr[data-unc-id]');
          if (!tr || !state.copilotOpen) return;
          const uid = Number(tr.dataset.uncId);
          if (uid && uid !== state.copilotFocusedRowId) {
            state.copilotFocusedRowId = uid;
            const row = state.uncovered.find((x) => Number(x.id) === uid);
            if (row?.fecha) state.copilotPlanDate = String(row.fecha).slice(0, 10);
            if (state.copilotMode !== 'team' && state.copilotMode !== 'history') {
              state.copilotMode = 'routes';
            }
            if (state.copilotMode !== 'team') state.copilotQuery = '';
            clearTimeout(window.__bbcnFocusRafTimer);
            window.__bbcnFocusRafTimer = setTimeout(() => {
              requestAnimationFrame(() => {
                const panel = document.getElementById('bbcn-copilot-panel');
                if (panel) panel.outerHTML = renderCopilotPanel();
              });
            }, 35);
          }
        });
      }
      await loadCurrentTabData();
      toast(`✅ Actualizado (${new Date().toTimeString().slice(0, 8)})`);
    },
    setFecha(f) { if (f) { state.fecha = f; loadCurrentTabData(); } },
    shiftFecha(days) {
      const d = new Date(state.fecha + 'T00:00:00');
      d.setDate(d.getDate() + days);
      state.fecha = toLocalIso(d);
      loadCurrentTabData();
    },
    goToday() {
      const todayIso = toLocalIso(new Date());
      state.fecha = todayIso;
      state.dateScope = 'week';
      state.collapsedDays = {};
      getDisplayWeekDays(todayIso).forEach((d) => { state.collapsedDays[d] = d !== todayIso; });
      loadCurrentTabData();
    },
    goNextBusinessDay() {
      const todayIso = toLocalIso(new Date());
      const nextBiz = getNextBusinessDayIso();
      const todayDisplay = getDisplayWeekDays(todayIso);
      state.fecha = todayDisplay.includes(nextBiz) ? todayIso : nextBiz;
      state.dateScope = 'week';
      state.collapsedDays = {};
      state.copilotPlanDate = nextBiz;
      loadCurrentTabData().then(() => {
        requestAnimationFrame(() => {
          const anchor = document.getElementById(`xl-day-anchor-${nextBiz}`);
          if (anchor) {
            anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
            anchor.classList.add('xl-day-flash');
            setTimeout(() => anchor.classList.remove('xl-day-flash'), 1200);
          }
        });
      });
    },
    focusWeekDay(dayIso) {
      state.fecha = dayIso;
      if (state.dateScope === 'day') {
        loadCurrentTabData();
        return;
      }
      state.collapsedDays[dayIso] = false;
      if (!patchExcelBody()) render();
      requestAnimationFrame(() => {
        const anchor = document.getElementById(`xl-day-anchor-${dayIso}`);
        if (anchor) {
          anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
          anchor.classList.add('xl-day-flash');
          setTimeout(() => anchor.classList.remove('xl-day-flash'), 1200);
        }
      });
    },
    viewSingleDay(dayIso) {
      state.fecha = dayIso;
      state.dateScope = 'day';
      loadCurrentTabData();
    },
    toggleCollapseDay(dayIso) {
      state.collapsedDays[dayIso] = !isDayCollapsed(dayIso);
      if (!patchExcelBody()) render();
    },
    toggleCollapseAllWeek() {
      const weekDays = getDisplayWeekDays(state.fecha);
      const allCollapsed = weekDays.every((d) => isDayCollapsed(d));
      weekDays.forEach((d) => {
        state.collapsedDays[d] = !allCollapsed;
      });
      if (!patchExcelBody()) render();
    },
    quickAddToDay(dayIso) {
      state.fecha = dayIso;
      state.collapsedDays[dayIso] = false;
      const dow = new Date(dayIso + 'T00:00:00').getDay();
      const baseBlanks = state.dateScope === 'day' ? 6 : (dow === 0 || dow === 6 ? 1 : 2);
      const curBlanks = Math.max(0, baseBlanks + (state.extraBlankRowsByDay[dayIso] || 0));
      if (curBlanks === 0) {
        state.extraBlankRowsByDay[dayIso] = (state.extraBlankRowsByDay[dayIso] || 0) + 1;
      } else {
        state.extraBlankRowsByDay[dayIso] = (state.extraBlankRowsByDay[dayIso] || 0) + 1;
      }
      if (state.dateScope === 'day') {
        loadCurrentTabData().then(() => {
          const inp = document.querySelector(`input[id^="b_${dayIso}_"][id$="_cli"]`);
          if (inp) { inp.scrollIntoView({ behavior: 'smooth', block: 'center' }); inp.focus(); }
        });
        return;
      }
      render();
      requestAnimationFrame(() => {
        const inputs = document.querySelectorAll(`input[id^="b_${dayIso}_"][id$="_cli"]`);
        const target = inputs[inputs.length - 1];
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
          target.focus();
        }
      });
    },
    setDateScope(s) { closeCalendarPicker(); state.dateScope = s; loadCurrentTabData(); },
    setHistMonth(m) { closeCalendarPicker(); state.histMonth = m || ''; state.dateScope = 'all_recent'; loadCurrentTabData(); },
    openCalendarPicker(ev) {
      ev.stopPropagation();
      const existing = document.getElementById('bbcn-cal-picker');
      if (existing) {
        closeCalendarPicker();
        return;
      }
      closeColFilterMenu();
      const rect = ev.currentTarget.getBoundingClientRect();
      const dt = new Date((state.fecha || toLocalIso(new Date())).slice(0, 10) + 'T00:00:00');
      const pop = document.createElement('div');
      pop.id = 'bbcn-cal-picker';
      pop.className = 'bbcn-cal-picker';
      const left = Math.min(window.innerWidth - 335, Math.max(8, rect.left));
      pop.style.top = `${rect.bottom + 6}px`;
      pop.style.left = `${left}px`;
      pop.onclick = (e) => e.stopPropagation();
      pop.innerHTML = renderCalendarPickerInner(dt.getFullYear(), dt.getMonth(), state.dateScope === 'day' ? 'day' : 'week');
      document.body.appendChild(pop);
      setTimeout(() => document.addEventListener('click', closeCalendarPicker, { once: true }), 10);
    },
    navCalPicker(year, month, openMode = 'week') {
      const pop = document.getElementById('bbcn-cal-picker');
      if (!pop) return;
      pop.innerHTML = renderCalendarPickerInner(year, month, openMode);
    },
    pickCalDate(iso, scope = 'week') {
      closeCalendarPicker();
      state.fecha = iso;
      state.dateScope = scope === 'day' ? 'day' : 'week';
      loadCurrentTabData();
    },
    pickCalMonth(ymStr) {
      closeCalendarPicker();
      state.histMonth = ymStr;
      state.dateScope = 'all_recent';
      loadCurrentTabData();
    },
    setWeekLayout(mode) {
      state.weekLayout = ['by_day', 'all_together', 'board_7d'].includes(mode) ? mode : 'by_day';
      state.dateScope = 'week';
      render();
    },
    setViewMode(val) {
      closeCalendarPicker();
      if (val === 'day' || val === 'all_recent') {
        state.dateScope = val;
        loadCurrentTabData();
        return;
      }
      const needLoad = state.dateScope !== 'week';
      state.dateScope = 'week';
      state.weekLayout = ['by_day', 'all_together', 'board_7d'].includes(val) ? val : 'by_day';
      if (needLoad) loadCurrentTabData();
      else render();
    },
    toggleMoreMenu(ev) {
      if (ev) ev.stopPropagation();
      const dd = document.getElementById('bbcn-more-dropdown');
      if (!dd) return;
      const isOpen = dd.classList.toggle('open');
      if (isOpen) {
        setTimeout(() => {
          document.addEventListener('click', () => {
            const el = document.getElementById('bbcn-more-dropdown');
            if (el) el.classList.remove('open');
          }, { once: true });
        }, 10);
      }
    },
    setFilter(k, v) {
      state.filters[k] = v;
      if (k === 'q') {
        clearTimeout(window.__bbcnGlobalSearchTimer);
        window.__bbcnGlobalSearchTimer = setTimeout(() => {
          if (!patchExcelBody()) render();
        }, 75);
        if (state.dateScope === 'all_recent') {
          clearTimeout(window.__bbcnSearchTimer);
          window.__bbcnSearchTimer = setTimeout(() => {
            loadCurrentTabData();
          }, 300);
        }
        return;
      }
      loadCurrentTabData();
    },
    openColFilterMenu(ev, colKey, label) {
      ev.stopPropagation();
      closeColFilterMenu();
      const rect = ev.currentTarget.getBoundingClientRect();
      const uniqSet = new Set();
      state.uncovered.forEach((u) => uniqSet.add(getColValue(u, colKey)));
      const values = Array.from(uniqSet).sort((a, b) => a.localeCompare(b));
      const current = state.colFilters[colKey];
      const selected = Array.isArray(current) && current.length > 0 ? new Set(current) : new Set(values);

      const pop = document.createElement('div');
      pop.id = 'xl-af-popover';
      pop.className = 'xl-af-popover';
      const left = Math.min(window.innerWidth - 260, Math.max(8, rect.left - 190));
      pop.style.top = `${rect.bottom + 4}px`;
      pop.style.left = `${left}px`;
      pop.onclick = (e) => e.stopPropagation();

      pop.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
          <b style="font-size:12px;">Filtro: ${esc(label)}</b>
          <div style="display:flex;gap:4px;">
            <button class="xl-act-btn" title="Ordenar A-Z" onclick="window.BrigadasBCN.sortByCol('${colKey}', 1)">A↓Z</button>
            <button class="xl-act-btn" title="Ordenar Z-A" onclick="window.BrigadasBCN.sortByCol('${colKey}', -1)">Z↓A</button>
          </div>
        </div>
        <input id="xl-af-search" class="xl-filter-input" placeholder="🔍 Buscar y pulsar Enter..." style="margin-bottom:4px;" />
        <label class="xl-af-item" style="font-weight:700;border-bottom:1px solid #e2e8f0;padding-bottom:4px;">
          <input type="checkbox" id="xl-af-all" ${selected.size === values.length ? 'checked' : ''} /> <span id="xl-af-all-lbl">(Seleccionar todo)</span>
        </label>
        <div class="xl-af-list" id="xl-af-list">
          ${values.map((v) => `
            <label class="xl-af-item" data-val="${esc(norm(v))}">
              <input type="checkbox" class="xl-af-chk" value="${esc(v)}" ${selected.has(v) ? 'checked' : ''} />
              <span>${esc(v || '(Vacías)')}</span>
            </label>`).join('')}
        </div>
        <div style="display:flex;justify-content:space-between;gap:6px;margin-top:6px;">
          <button class="bbcn-btn bbcn-btn-sm" onclick="window.BrigadasBCN.applyColFilter('${colKey}', [])">Borrar filtro</button>
          <button class="bbcn-btn bbcn-btn-sm bbcn-btn-primary" onclick="window.BrigadasBCN.confirmColFilter('${colKey}')">Aceptar</button>
        </div>
      `;
      document.body.appendChild(pop);

      const allChk = pop.querySelector('#xl-af-all');
      const allLbl = pop.querySelector('#xl-af-all-lbl');
      allChk.onchange = () => {
        pop.querySelectorAll('.xl-af-item[data-val]').forEach((lbl) => {
          if (lbl.style.display !== 'none') lbl.querySelector('input').checked = allChk.checked;
        });
      };
      const searchIn = pop.querySelector('#xl-af-search');
      searchIn.oninput = () => {
        const q = norm(searchIn.value);
        let visCount = 0;
        let visChecked = 0;
        pop.querySelectorAll('.xl-af-item[data-val]').forEach((lbl) => {
          const match = !q || lbl.dataset.val.includes(q);
          lbl.style.display = match ? 'flex' : 'none';
          if (match) {
            visCount++;
            if (q) lbl.querySelector('input').checked = true;
            if (lbl.querySelector('input').checked) visChecked++;
          }
        });
        allChk.checked = visCount > 0 && visChecked === visCount;
        allLbl.textContent = q ? `(Resultados visibles: ${visCount})` : '(Seleccionar todo)';
      };
      searchIn.onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          window.BrigadasBCN.confirmColFilter(colKey);
        } else if (e.key === 'Escape') {
          closeColFilterMenu();
        }
      };
      searchIn.focus();
      setTimeout(() => document.addEventListener('click', closeColFilterMenu, { once: true }), 10);
    },
    confirmColFilter(colKey) {
      const pop = document.getElementById('xl-af-popover');
      if (!pop) return;
      const searchVal = norm(pop.querySelector('#xl-af-search')?.value || '');
      const allLabels = Array.from(pop.querySelectorAll('.xl-af-item[data-val]'));
      const activeLabels = searchVal ? allLabels.filter((lbl) => lbl.style.display !== 'none') : allLabels;
      const checked = activeLabels
        .map((lbl) => lbl.querySelector('.xl-af-chk'))
        .filter((c) => c && c.checked)
        .map((c) => c.value);

      if (!searchVal && checked.length === allLabels.length) {
        state.colFilters[colKey] = '';
      } else if (checked.length === 0) {
        state.colFilters[colKey] = ['__NO_MATCH__'];
      } else {
        state.colFilters[colKey] = checked;
      }
      closeColFilterMenu();
      render();
    },
    applyColFilter(colKey, arr) {
      state.colFilters[colKey] = arr.length ? arr : '';
      closeColFilterMenu();
      render();
    },
    sortByCol(colKey, dir) {
      state.uncovered.sort((a, b) => getColValue(a, colKey).localeCompare(getColValue(b, colKey)) * dir);
      closeColFilterMenu();
      render();
    },
    clearColFilters() {
      Object.keys(state.colFilters).forEach((k) => (state.colFilters[k] = ''));
      const hadGlobalQ = Boolean(state.filters.q);
      state.filters.q = '';
      closeColFilterMenu();
      if (hadGlobalQ && state.dateScope === 'all_recent') loadCurrentTabData();
      else render();
    },
    quickFilter(est) { state.filters.estado = est; state.dateScope = 'day'; state.activeTab = 'dashboard'; loadCurrentTabData(); },
    setCalendarMode(m) { state.calendarMode = m; loadCurrentTabData(); },
    setSpecialSubtab(s) { state.specialSubtab = s; render(); },
    setCaeFilter(f) { state.caeFilter = f; loadCurrentTabData(); },
    setWorkersFilter(f) { state.workersFilter = f; render(); },
    setWorkersQuery(q) {
      state.workersQuery = q;
      clearTimeout(window.__bbcnWorkersQueryTimer);
      window.__bbcnWorkersQueryTimer = setTimeout(() => render(), 180);
    },
    openWorkerHistoryModal,
    async syncGerardHo() {
      toast('🔄 Sincronizando equipo GERARD SERRA desde HO SAP...');
      try {
        const res = await fetch(`${API_BASE}/sync-gerard-ho`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${sessionStorage.getItem('sifu_rbac_access_token') || ''}` },
        });
        if (res.ok) {
          const j = await res.json();
          toast(`✅ HO SAP sincronizado: ${j.synced} trabajadores de GERARD SERRA`);
          if (!window.__bbcnRowFocusBound) {
        window.__bbcnRowFocusBound = true;
        document.addEventListener('focusin', (e) => {
          const tr = e.target?.closest?.('#bbcn-excel-tbody tr[data-unc-id]');
          if (!tr || !state.copilotOpen) return;
          const uid = Number(tr.dataset.uncId);
          if (uid && uid !== state.copilotFocusedRowId) {
            state.copilotFocusedRowId = uid;
            const row = state.uncovered.find((x) => Number(x.id) === uid);
            if (row?.fecha) state.copilotPlanDate = String(row.fecha).slice(0, 10);
            if (state.copilotMode !== 'team' && state.copilotMode !== 'history') {
              state.copilotMode = 'routes';
            }
            if (state.copilotMode !== 'team') state.copilotQuery = '';
            clearTimeout(window.__bbcnFocusRafTimer);
            window.__bbcnFocusRafTimer = setTimeout(() => {
              requestAnimationFrame(() => {
                const panel = document.getElementById('bbcn-copilot-panel');
                if (panel) panel.outerHTML = renderCopilotPanel();
              });
            }, 35);
          }
        });
      }
      await loadCurrentTabData();
        } else {
          toast('Ejecuta python scripts/sync_gerard_serra_ho.py en el PC con VPN SAP para refrescar desde HO SAP', true);
        }
      } catch (_) {
        toast('Sincronización HO SAP disponible desde el PC con acceso a SAP (o ejecutando sync_gerard_serra_ho.py)', true);
      }
    },
    jumpToAssign(id) { state.activeTab = 'dashboard'; state.selectedUncoveredId = id; loadCurrentTabData(); },
    async openAssignDrawer(id) {
      state.selectedUncoveredId = id;
      state.showBlockedCands = false;
      state.copilotMinimized = false;
      state.recommendations = await api(`/recommend/${id}`);
      render();
    },
    closeAssignDrawer() { state.selectedUncoveredId = null; state.recommendations = null; state.copilotMinimized = false; render(); },
    toggleBlockedCands() { state.showBlockedCands = !state.showBlockedCands; render(); },
    async assignWorker(uncId, wId, sendWa, markCov, force) {
      const res = await api('/assignments', { method: 'POST', body: JSON.stringify({ uncovered_id: uncId, worker_id: wId, send_whatsapp: sendWa, mark_covered: markCov, force_override: force }) });
      if (res.whatsapp) {
        if (navigator.clipboard) navigator.clipboard.writeText(res.whatsapp.mensaje).catch(() => {});
        window.open(res.whatsapp.wa_link, '_blank', 'noopener');
        toast('💬 Asignado y WhatsApp abierto');
      } else toast('✅ Cubierto');
      if (!window.__bbcnRowFocusBound) {
        window.__bbcnRowFocusBound = true;
        document.addEventListener('focusin', (e) => {
          const tr = e.target?.closest?.('#bbcn-excel-tbody tr[data-unc-id]');
          if (!tr || !state.copilotOpen) return;
          const uid = Number(tr.dataset.uncId);
          if (uid && uid !== state.copilotFocusedRowId) {
            state.copilotFocusedRowId = uid;
            const row = state.uncovered.find((x) => Number(x.id) === uid);
            if (row?.fecha) state.copilotPlanDate = String(row.fecha).slice(0, 10);
            if (state.copilotMode !== 'team' && state.copilotMode !== 'history') {
              state.copilotMode = 'routes';
            }
            if (state.copilotMode !== 'team') state.copilotQuery = '';
            clearTimeout(window.__bbcnFocusRafTimer);
            window.__bbcnFocusRafTimer = setTimeout(() => {
              requestAnimationFrame(() => {
                const panel = document.getElementById('bbcn-copilot-panel');
                if (panel) panel.outerHTML = renderCopilotPanel();
              });
            }, 35);
          }
        });
      }
      await loadCurrentTabData();
      // Auto-refresco silencioso en tiempo real cuando está conectado a Supabase Cloud
      const cloudCfg = getCloudConfig();
      if (cloudCfg && !window.__bbcnCloudPoller) {
        window.__bbcnCloudPoller = setInterval(silentLiveRefresh, cloudCfg.pollMs || 3000);
      }
    },
    async resendWhatsApp(aid, wid) {
      const res = await api('/whatsapp/send', { method: 'POST', body: JSON.stringify({ assignment_id: aid, worker_id: wid }) });
      if (navigator.clipboard) navigator.clipboard.writeText(res.mensaje).catch(() => {});
      window.open(res.wa_link, '_blank', 'noopener');
      toast('💬 Plantilla WhatsApp abierta');
    },
    async inlineUpdate(id, patch) {
      await api(`/uncovered/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
      toast('💾 Guardado');
      if (!window.__bbcnRowFocusBound) {
        window.__bbcnRowFocusBound = true;
        document.addEventListener('focusin', (e) => {
          const tr = e.target?.closest?.('#bbcn-excel-tbody tr[data-unc-id]');
          if (!tr || !state.copilotOpen) return;
          const uid = Number(tr.dataset.uncId);
          if (uid && uid !== state.copilotFocusedRowId) {
            state.copilotFocusedRowId = uid;
            const row = state.uncovered.find((x) => Number(x.id) === uid);
            if (row?.fecha) state.copilotPlanDate = String(row.fecha).slice(0, 10);
            if (state.copilotMode !== 'team' && state.copilotMode !== 'history') {
              state.copilotMode = 'routes';
            }
            if (state.copilotMode !== 'team') state.copilotQuery = '';
            clearTimeout(window.__bbcnFocusRafTimer);
            window.__bbcnFocusRafTimer = setTimeout(() => {
              requestAnimationFrame(() => {
                const panel = document.getElementById('bbcn-copilot-panel');
                if (panel) panel.outerHTML = renderCopilotPanel();
              });
            }, 35);
          }
        });
      }
      await loadCurrentTabData();
      // Auto-refresco silencioso en tiempo real cuando está conectado a Supabase Cloud
      const cloudCfg = getCloudConfig();
      if (cloudCfg && !window.__bbcnCloudPoller) {
        window.__bbcnCloudPoller = setInterval(silentLiveRefresh, cloudCfg.pollMs || 3000);
      }
    },
    async cycleRowColor(id, currentColor) {
      const order = ['green', 'darkgreen', 'yellow', 'red', 'blue'];
      const next = order[(order.indexOf(currentColor || 'green') + 1) % order.length];
      const mapEstado = { green: 'CUBIERTO', darkgreen: 'CUBIERTO', yellow: 'ASIGNADO', red: 'PENDIENTE', blue: 'EN_BUSQUEDA' };
      await this.inlineUpdate(id, { estado: mapEstado[next], row_color: next, estado_manual: true });
    },
    async cycleObsColor(id, current) {
      const order = ['', 'yellow', 'mint', 'purple', 'red'];
      await this.inlineUpdate(id, { obs_color: order[(order.indexOf(current || '') + 1) % order.length] });
    },
    async setRowColorDirect(id, color) {
      closeExcelCtxMenu();
      const mapEstado = { green: 'CUBIERTO', darkgreen: 'CUBIERTO', yellow: 'ASIGNADO', red: 'PENDIENTE', blue: 'EN_BUSQUEDA' };
      await this.inlineUpdate(id, { estado: mapEstado[color] || 'CUBIERTO', row_color: color, estado_manual: true });
    },
    async setObsColorDirect(id, color) {
      closeExcelCtxMenu();
      await this.inlineUpdate(id, { obs_color: color });
    },
    async duplicateRow(id) {
      closeExcelCtxMenu();
      const orig = state.uncovered.find((x) => x.id === id);
      if (!orig) return;
      const res = await api('/uncovered', {
        method: 'POST',
        body: JSON.stringify({
          fecha: orig.fecha,
          cliente: orig.cliente,
          centro: orig.centro || '',
          hora_inicio: orig.hora_inicio || '08:00',
          hora_fin: orig.hora_fin || '14:00',
          horas: orig.horas || 0,
          estado: orig.estado || 'PENDIENTE',
          observaciones: orig.observaciones || '',
        }),
      });
      if (orig.trabajador_texto || orig.assigned_worker_name || orig.obs_color) {
        await api(`/uncovered/${res.item.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            trabajador_texto: orig.trabajador_texto || orig.assigned_worker_name || '',
            obs_color: orig.obs_color || '',
          }),
        });
      }
      toast(`📑 Fila duplicada (${orig.cliente})`);
      if (!window.__bbcnRowFocusBound) {
        window.__bbcnRowFocusBound = true;
        document.addEventListener('focusin', (e) => {
          const tr = e.target?.closest?.('#bbcn-excel-tbody tr[data-unc-id]');
          if (!tr || !state.copilotOpen) return;
          const uid = Number(tr.dataset.uncId);
          if (uid && uid !== state.copilotFocusedRowId) {
            state.copilotFocusedRowId = uid;
            const row = state.uncovered.find((x) => Number(x.id) === uid);
            if (row?.fecha) state.copilotPlanDate = String(row.fecha).slice(0, 10);
            if (state.copilotMode !== 'team' && state.copilotMode !== 'history') {
              state.copilotMode = 'routes';
            }
            if (state.copilotMode !== 'team') state.copilotQuery = '';
            clearTimeout(window.__bbcnFocusRafTimer);
            window.__bbcnFocusRafTimer = setTimeout(() => {
              requestAnimationFrame(() => {
                const panel = document.getElementById('bbcn-copilot-panel');
                if (panel) panel.outerHTML = renderCopilotPanel();
              });
            }, 35);
          }
        });
      }
      await loadCurrentTabData();
    },
    closeExcelCtxMenu,
    toggleCopilot() {
      if (!state.copilotOpen || state.copilotMinimized) {
        state.copilotOpen = true;
        state.copilotMinimized = false;
      } else {
        state.copilotOpen = false;
      }
      render();
    },
    toggleCopilotMinimize() {
      state.copilotMinimized = !state.copilotMinimized;
      render();
    },
    closeCopilot() {
      state.copilotOpen = false;
      state.copilotMinimized = false;
      render();
    },
    setCopilotMode(m) {
      state.copilotMode = m;
      state.copilotQuery = '';
      if (!patchCopilotPanel()) render();
    },
    setCopilotTeamFilter(f) {
      state.copilotTeamFilter = f || 'brigada';
      const panel = document.getElementById('bbcn-copilot-panel');
      if (panel) {
        panel.outerHTML = renderCopilotPanel();
        return;
      }
      render();
    },
    setCopilotSlotFilter(sf) {
      state.copilotSlotFilter = sf || 'all';
      const panel = document.getElementById('bbcn-copilot-panel');
      if (panel) {
        panel.outerHTML = renderCopilotPanel();
        return;
      }
      render();
    },
    async confirmWorkerRoute(targetDate, workerName) {
      const plan = buildDayIntelligencePlan(targetDate);
      const route = (plan.workerRoutes || []).find((r) => _samePersonFuzzy(r.worker.nombre, workerName));
      if (!route) return toast('No se encontró la ruta de este operario.', true);
      const pendingStops = route.stops.filter((s) => !s.confirmed && s.id);
      if (!pendingStops.length) return toast('Esta ruta ya está confirmada.');
      let okCount = 0;
      for (const st of pendingStops) {
        try {
          await this.inlineUpdate(st.id, { trabajador_texto: route.worker.nombre.toUpperCase() });
          okCount++;
        } catch (e) {
          console.warn('Error confirmando parada:', e);
        }
      }
      toast(`✅ Ruta confirmada para ${route.worker.nombre}: ${okCount}/${pendingStops.length} parada(s) asignadas (${route.horasTotal}h)`);
      const panel = document.getElementById('bbcn-copilot-panel');
      if (panel) panel.outerHTML = renderCopilotPanel();
    },
    sendWorkerRouteWA(targetDate, workerName) {
      const plan = buildDayIntelligencePlan(targetDate);
      const route = (plan.workerRoutes || []).find((r) => _samePersonFuzzy(r.worker.nombre, workerName));
      if (!route || !route.stops.length) return toast('No hay paradas en la ruta de este operario.', true);
      const dm = excelDateMeta(plan.targetDate);
      const lines = [
        `Hola ${route.worker.nombre.split(' ')[0]}, esta es tu *RUTA DE FAENA* para el *${dm.dia} ${fmtDateES(plan.targetDate)}*:`,
        '',
      ];
      route.stops.forEach((st, idx) => {
        lines.push(`${idx + 1}. *${st.hora_inicio || '--:--'}–${st.hora_fin || '--:--'}* (${st.horas}h) — *${st.cliente}*`);
        if (st.observaciones) lines.push(`   📝 ${st.observaciones}`);
      });
      lines.push('', `⏱️ *Total jornada:* ${route.horasTotal}h`, 'Por favor, confírmame con un 👍 que lo has recibido. ¡Gracias!');
      const txt = lines.join('\n');
      if (route.worker.telefono) {
        window.open(buildWaLink(route.worker.telefono, txt), '_blank');
      } else {
        navigator.clipboard?.writeText(txt)
          .then(() => toast(`📋 Ruta de ${route.worker.nombre} copiada (sin teléfono en ficha)`))
          .catch(() => toast('No se pudo copiar la ruta', true));
      }
    },
    setCopilotHistorySub(sub) {
      state.copilotHistorySub = sub === 'worker' ? 'worker' : 'service';
      state.copilotQuery = '';
      const panel = document.getElementById('bbcn-copilot-panel');
      if (panel) {
        panel.outerHTML = renderCopilotPanel();
        return;
      }
      render();
    },
    clearFocusedRow() {
      state.copilotFocusedRowId = null;
      const panel = document.getElementById('bbcn-copilot-panel');
      if (panel) {
        panel.outerHTML = renderCopilotPanel();
        return;
      }
      render();
    },
    scrollToRowId(uid) {
      const row = state.uncovered.find((x) => Number(x.id) === Number(uid));
      if (row?.fecha) {
        state.collapsedDays[row.fecha] = false;
        state.copilotPlanDate = String(row.fecha).slice(0, 10);
      }
      state.copilotFocusedRowId = Number(uid);
      render();
      requestAnimationFrame(() => {
        const tr = document.querySelector(`#bbcn-excel-tbody tr[data-unc-id="${uid}"]`);
        if (tr) {
          tr.scrollIntoView({ behavior: 'smooth', block: 'center' });
          tr.classList.add('xl-day-flash');
          setTimeout(() => tr.classList.remove('xl-day-flash'), 1200);
        }
      });
    },
    async assignAndNext(uid, workerName) {
      const row = state.uncovered.find((x) => Number(x.id) === Number(uid));
      const targetDate = String((row && row.fecha) || state.copilotPlanDate || getNextBusinessDayIso()).slice(0, 10);
      await this.inlineUpdate(uid, { trabajador_texto: String(workerName || '').toUpperCase() });
      // Buscar el siguiente descubierto pendiente del mismo día para agilizar el despacho
      const nextPend = state.uncovered.find((u) => {
        if (Number(u.id) === Number(uid)) return false;
        if (String(u.fecha || '').slice(0, 10) !== targetDate) return false;
        if (String(u.estado || '').toUpperCase() === 'CANCELADO') return false;
        const t = norm(u.trabajador_texto || u.assigned_worker_name || '');
        return !t || t === 'DESCUBIERTO' || t.startsWith('PARA EL') || String(u.estado || '').toUpperCase() === 'PENDIENTE';
      });
      state.copilotFocusedRowId = nextPend ? nextPend.id : null;
      const panel = document.getElementById('bbcn-copilot-panel');
      if (panel) panel.outerHTML = renderCopilotPanel();
    },
    setCopilotSort(s) {
      state.copilotSort = s;
      const panel = document.getElementById('bbcn-copilot-panel');
      if (panel) {
        const tmp = document.createElement('div');
        tmp.innerHTML = renderCopilotPanel();
        const newBody = tmp.querySelector('#bbcn-copilot-body');
        const curBody = document.getElementById('bbcn-copilot-body');
        if (newBody && curBody) {
          curBody.innerHTML = newBody.innerHTML;
          curBody.scrollTop = 0;
          return;
        }
      }
      render();
    },
    setCopilotQuery(q, keepFocus = false) {
      state.copilotQuery = q;
      if (keepFocus) {
        clearTimeout(window.__bbcnQueryTimer);
        window.__bbcnQueryTimer = setTimeout(() => {
          const panel = document.getElementById('bbcn-copilot-panel');
          if (panel) {
            const tmp = document.createElement('div');
            tmp.innerHTML = renderCopilotPanel();
            const newBody = tmp.querySelector('#bbcn-copilot-body');
            const curBody = document.getElementById('bbcn-copilot-body');
            if (newBody && curBody) curBody.innerHTML = newBody.innerHTML;
          }
        }, 110);
        return;
      }
      render();
    },
    setCopilotPlanDate(iso) {
      state.copilotPlanDate = String(iso || '').slice(0, 10);
      state.copilotFocusedRowId = null;
      const panel = document.getElementById('bbcn-copilot-panel');
      if (panel) {
        panel.outerHTML = renderCopilotPanel();
        return;
      }
      render();
    },
    async applyOptimalPlan(targetDate) {
      const plan = buildDayIntelligencePlan(targetDate);
      const actionable = plan.proposals.filter((p) => p.best && p.uncovered?.id);
      if (!actionable.length) return toast('No hay asignaciones automáticas aplicables para esta fecha.');
      const preview = actionable.slice(0, 8).map((p) => `• ${p.uncovered.cliente} (${p.uncovered.hora_inicio || '--:--'}) → ${p.best.worker.nombre}`).join('\n');
      const ok = window.confirm(
        `¿Aplicar el Plan Óptimo IA para el ${fmtDateES(plan.targetDate)}?\n\nSe asignarán ${actionable.length} servicio(s) sin solapes ni conflictos:\n${preview}${actionable.length > 8 ? `\n... y ${actionable.length - 8} más` : ''}`
      );
      if (!ok) return;
      let applied = 0;
      for (const p of actionable) {
        try {
          await this.inlineUpdate(p.uncovered.id, { trabajador_texto: p.best.worker.nombre.toUpperCase() });
          applied++;
        } catch (e) {
          console.warn('Error aplicando asignación del plan:', e);
        }
      }
      toast(`🚀 Plan Óptimo aplicado: ${applied}/${actionable.length} servicios asignados para el ${fmtDateES(plan.targetDate)}`);
    },
    copyOptimalPlanWhatsApp(targetDate) {
      const plan = buildDayIntelligencePlan(targetDate);
      const lines = [
        `🧠 *PLAN OPERATIVO BRIGADAS — ${fmtDateES(plan.targetDate)}*`,
        `📊 Total servicios: ${plan.dayRows.length} | Pendientes: ${plan.pendingRows.length} (${plan.pendingHours}h) | Conflictos: ${plan.conflicts.length}`,
      ];
      if (plan.conflicts.length) {
        lines.push('', '⚠️ *ALERTAS A REVISAR:*');
        plan.conflicts.slice(0, 5).forEach((c) => lines.push(`• ${c.text}`));
      }
      if (plan.proposals.length) {
        lines.push('', '🎯 *PROPUESTA DE COBERTURA IA:*');
        plan.proposals.forEach((p) => {
          const u = p.uncovered;
          const h = u.hora_inicio && u.hora_fin ? `${u.hora_inicio}-${u.hora_fin}` : `${u.horas || 0}h`;
          if (p.best) {
            lines.push(`• ${u.cliente} (${h}) → *${p.best.worker.nombre}* (${p.best.score} pts · ${p.best.shortReason})`);
          } else {
            lines.push(`• ${u.cliente} (${h}) → ❌ SIN CANDIDATO LIBRE (${p.noCandidateReason || 'revisar'})`);
          }
        });
      } else {
        lines.push('', '✅ Todos los servicios del día están cubiertos.');
      }
      const txt = lines.join('\n');
      navigator.clipboard?.writeText(txt).then(() => toast('📋 Briefing WhatsApp del Plan copiado')).catch(() => toast('No se pudo copiar al portapapeles', true));
    },
    clearCopilotQuery() {
      state.copilotQuery = '';
      state.copilotFocusedRowId = null;
      if (!patchCopilotPanel()) render();
    },
    focusCopilotRow(uid) {
      const row = state.uncovered.find((x) => Number(x.id) === Number(uid));
      if (row?.fecha) state.copilotPlanDate = String(row.fecha).slice(0, 10);
      state.copilotFocusedRowId = Number(uid);
      state.copilotMode = 'routes';
      state.copilotQuery = '';
      if (!patchCopilotPanel()) render();
    },
    openDuplicateModal(id) {
      const u = state.uncovered.find((x) => Number(x.id) === Number(id));
      if (!u) return toast('No se encontró la fila a duplicar', true);
      const originIso = (u.fecha || state.fecha).slice(0, 10);
      const weekDays = getWeekDays(originIso);
      const nextWeekDate = (() => {
        const d = new Date(originIso + 'T00:00:00');
        d.setDate(d.getDate() + 7);
        return toLocalIso(d);
      })();
      const nextDayDate = (() => {
        const d = new Date(originIso + 'T00:00:00');
        d.setDate(d.getDate() + 1);
        return toLocalIso(d);
      })();
      const trab = (u.trabajador_texto && u.trabajador_texto.trim()) || (u.assigned_worker_name && u.assigned_worker_name.toUpperCase()) || '';
      const hasWorker = Boolean(trab && norm(trab) !== 'DESCUBIERTO');
      const shortNames = ['DOM', 'LUN', 'MAR', 'MIÉ', 'JUE', 'VIE', 'SÁB'];

      const weekChipsHtml = weekDays.map((dayIso) => {
        const dt = new Date(dayIso + 'T00:00:00');
        const dow = dt.getDay();
        const dm = excelDateMeta(dayIso);
        const isOrigin = dayIso === originIso;
        const isNextDay = dayIso === nextDayDate;
        return `
          <label class="bbcn-dup-day-chip ${dm.dayCls} ${isOrigin ? 'is-origin' : ''}">
            <input type="checkbox" class="bbcn-dup-chk" value="${dayIso}" ${isNextDay ? 'checked' : ''} />
            <span><b>${shortNames[dow]}</b> ${fmtShortExcelDate(dayIso)}${isOrigin ? ' <em>(origen)</em>' : ''}</span>
          </label>`;
      }).join('');

      openModal(
        `📋 Duplicar servicio — ¿Dónde lo quieres poner?`,
        `
        <div class="bbcn-dup-summary">
          <div style="font-weight:800;font-size:14px;color:#0f172a;">${esc(u.cliente)}</div>
          <div style="font-size:12px;color:#334155;margin-top:3px;display:flex;flex-wrap:wrap;gap:10px;">
            <span>📅 Origen: <b>${fmtDateES(originIso)}</b></span>
            <span>👷 <b>${esc(trab || 'DESCUBIERTO')}</b></span>
            <span>🕒 <span class="bbcn-mono">${esc(u.hora_inicio || '--:--')}–${esc(u.hora_fin || '--:--')} (${Number(u.horas || 0).toFixed(1)}h)</span></span>
          </div>
          ${u.observaciones ? `<div style="font-size:11.5px;color:#475569;margin-top:4px;">📝 ${esc(u.observaciones)}</div>` : ''}
        </div>

        <div style="margin-top:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:6px;">
            <label style="font-size:12px;font-weight:800;color:#0f172a;">1. Elige uno o varios días de esta semana:</label>
            <div style="display:flex;gap:4px;flex-wrap:wrap;">
              <button type="button" class="bbcn-btn bbcn-btn-sm" onclick="window.BrigadasBCN.dupSelectPreset('rest_lv', '${originIso}')">Resto L–V</button>
              <button type="button" class="bbcn-btn bbcn-btn-sm" onclick="window.BrigadasBCN.dupSelectPreset('all_lv', '${originIso}')">Toda L–V</button>
              <button type="button" class="bbcn-btn bbcn-btn-sm" onclick="window.BrigadasBCN.dupSelectPreset('same_day', '${originIso}')">Mismo día</button>
              <button type="button" class="bbcn-btn bbcn-btn-sm" onclick="window.BrigadasBCN.dupSelectPreset('none', '${originIso}')">Ninguno</button>
            </div>
          </div>
          <div class="bbcn-dup-days-grid">${weekChipsHtml}</div>
        </div>

        <div style="margin-top:12px;padding-top:10px;border-top:1px solid #e2e8f0;">
          <label style="font-size:12px;font-weight:800;color:#0f172a;display:block;margin-bottom:6px;">2. O añade cualquier otra fecha (otra semana / mes):</label>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <input type="date" id="bbcn-dup-custom-date" class="bbcn-input" value="" />
            <button type="button" class="bbcn-btn bbcn-btn-sm" onclick="window.BrigadasBCN.dupAddCustomDate()">➕ Añadir fecha</button>
            <button type="button" class="bbcn-btn bbcn-btn-sm" onclick="window.BrigadasBCN.dupAddCustomDate('${nextWeekDate}')">⏭️ Sem. sig. (${fmtShortExcelDate(nextWeekDate)})</button>
          </div>
          <div id="bbcn-dup-extra-dates" style="display:flex;flex-wrap:wrap;gap:5px;margin-top:6px;"></div>
        </div>

        <div style="margin-top:12px;padding:8px 10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;display:flex;flex-wrap:wrap;gap:14px;">
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;cursor:pointer;">
            <input type="checkbox" id="bbcn-dup-keep-worker" ${hasWorker ? 'checked' : ''} />
            Mantener trabajador asignado (${esc(trab || 'ninguno')})
          </label>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;cursor:pointer;">
            <input type="checkbox" id="bbcn-dup-keep-obs" checked />
            Mantener observaciones y colores
          </label>
        </div>

        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
          <button type="button" class="bbcn-btn" onclick="window.BrigadasBCN.closeModal()">Cancelar</button>
          <button type="button" id="bbcn-dup-submit-btn" class="bbcn-btn bbcn-btn-primary" onclick="window.BrigadasBCN.confirmDuplicateRow(${u.id})">📋 Duplicar ahora</button>
        </div>
        `
      );
    },
    dupSelectPreset(preset, originIso) {
      const chks = Array.from(document.querySelectorAll('.bbcn-dup-chk'));
      chks.forEach((c) => {
        const d = c.value;
        const dow = new Date(d + 'T00:00:00').getDay();
        const isWeekday = dow >= 1 && dow <= 5;
        if (preset === 'none') c.checked = false;
        else if (preset === 'same_day') c.checked = d === originIso;
        else if (preset === 'all_lv') c.checked = isWeekday;
        else if (preset === 'rest_lv') c.checked = isWeekday && d > originIso;
      });
    },
    dupAddCustomDate(explicitIso = null) {
      const inp = document.getElementById('bbcn-dup-custom-date');
      const val = explicitIso || (inp ? inp.value : '');
      if (!val) return toast('Elige primero una fecha en el calendario', true);
      const wrap = document.getElementById('bbcn-dup-extra-dates');
      if (!wrap) return;
      if (wrap.querySelector(`[data-extra-date="${val}"]`)) return;
      const chip = document.createElement('span');
      chip.className = 'bbcn-badge b-blue';
      chip.dataset.extraDate = val;
      chip.style.cursor = 'pointer';
      chip.innerHTML = `📅 ${fmtDateES(val)} <b style="margin-left:4px;" onclick="this.parentElement.remove()">✕</b>`;
      wrap.appendChild(chip);
      if (!explicitIso && inp) inp.value = '';
    },
    async confirmDuplicateRow(id) {
      const u = state.uncovered.find((x) => Number(x.id) === Number(id));
      if (!u) return;
      const dates = [];
      document.querySelectorAll('.bbcn-dup-chk:checked').forEach((c) => dates.push(c.value));
      document.querySelectorAll('#bbcn-dup-extra-dates [data-extra-date]').forEach((el) => {
        if (el.dataset.extraDate && !dates.includes(el.dataset.extraDate)) dates.push(el.dataset.extraDate);
      });
      const customVal = document.getElementById('bbcn-dup-custom-date')?.value;
      if (customVal && !dates.includes(customVal)) dates.push(customVal);

      if (dates.length === 0) return toast('Selecciona al menos una fecha destino', true);

      const keepWorker = Boolean(document.getElementById('bbcn-dup-keep-worker')?.checked);
      const keepObs = Boolean(document.getElementById('bbcn-dup-keep-obs')?.checked);
      const trab = keepWorker
        ? ((u.trabajador_texto && u.trabajador_texto.trim()) || (u.assigned_worker_name && u.assigned_worker_name.toUpperCase()) || '')
        : '';
      const hasValidWorker = Boolean(trab && norm(trab) !== 'DESCUBIERTO');
      const btn = document.getElementById('bbcn-dup-submit-btn');
      if (btn) { btn.disabled = true; btn.textContent = `⏳ Duplicando (${dates.length})...`; }

      try {
        for (const targetDate of dates) {
          const res = await api('/uncovered', {
            method: 'POST',
            body: JSON.stringify({
              fecha: targetDate,
              cliente: u.cliente,
              centro: u.centro || '',
              zona_operativa: u.zona_operativa || 'BCN_METRO',
              motivo: u.motivo || 'OTRO',
              hora_inicio: u.hora_inicio || '08:00',
              hora_fin: u.hora_fin || '14:00',
              horas: u.horas != null ? Number(u.horas) : calcHours(u.hora_inicio, u.hora_fin),
              prioridad: u.prioridad || 'MEDIA',
              observaciones: keepObs ? (u.observaciones || '') : '',
              estado: hasValidWorker ? (u.estado || 'CUBIERTO') : 'PENDIENTE',
            }),
          });
          const newId = res?.item?.id;
          if (newId) {
            const patch = {};
            if (hasValidWorker) patch.trabajador_texto = trab;
            if (keepObs && u.row_color && hasValidWorker) patch.row_color = u.row_color;
            if (keepObs && u.obs_color) patch.obs_color = u.obs_color;
            if (Object.keys(patch).length > 0) {
              await api(`/uncovered/${newId}`, { method: 'PATCH', body: JSON.stringify(patch) });
            }
          }
        }
        closeModal();
        toast(`📋 Duplicado en ${dates.length} fecha(s): ${dates.map(fmtShortExcelDate).join(', ')}`);
        if (!window.__bbcnRowFocusBound) {
        window.__bbcnRowFocusBound = true;
        document.addEventListener('focusin', (e) => {
          const tr = e.target?.closest?.('#bbcn-excel-tbody tr[data-unc-id]');
          if (!tr || !state.copilotOpen) return;
          const uid = Number(tr.dataset.uncId);
          if (uid && uid !== state.copilotFocusedRowId) {
            state.copilotFocusedRowId = uid;
            const row = state.uncovered.find((x) => Number(x.id) === uid);
            if (row?.fecha) state.copilotPlanDate = String(row.fecha).slice(0, 10);
            if (state.copilotMode !== 'team' && state.copilotMode !== 'history') {
              state.copilotMode = 'routes';
            }
            if (state.copilotMode !== 'team') state.copilotQuery = '';
            clearTimeout(window.__bbcnFocusRafTimer);
            window.__bbcnFocusRafTimer = setTimeout(() => {
              requestAnimationFrame(() => {
                const panel = document.getElementById('bbcn-copilot-panel');
                if (panel) panel.outerHTML = renderCopilotPanel();
              });
            }, 35);
          }
        });
      }
      await loadCurrentTabData();
      } catch (e) {
        if (btn) { btn.disabled = false; btn.textContent = '📋 Duplicar ahora'; }
        toast(e.message, true);
      }
    },
    async commitBlankRow(fechaIso, rk) {
      const cliEl = document.getElementById(`${rk}_cli`);
      const trabEl = document.getElementById(`${rk}_trab`);
      const iniEl = document.getElementById(`${rk}_ini`);
      const finEl = document.getElementById(`${rk}_fin`);
      const obsEl = document.getElementById(`${rk}_obs`);
      const cliente = (cliEl?.value || '').trim();
      if (!cliente) return;
      if (cliEl.dataset.saving === '1') return;
      cliEl.dataset.saving = '1';
      const trab = (trabEl?.value || '').trim();
      const hini = (iniEl?.value || '08:00').trim();
      const hfin = (finEl?.value || '14:00').trim();
      const obs = (obsEl?.value || '').trim();
      try {
        const res = await api('/uncovered', {
          method: 'POST',
          body: JSON.stringify({
            fecha: fechaIso,
            cliente,
            hora_inicio: hini,
            hora_fin: hfin,
            observaciones: obs,
            estado: trab && norm(trab) !== 'DESCUBIERTO' ? 'CUBIERTO' : 'PENDIENTE',
          }),
        });
        if (trab && norm(trab) !== 'DESCUBIERTO') {
          await api(`/uncovered/${res.item.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ trabajador_texto: trab }),
          });
        }
        toast(`💾 Añadido en ${fmtShortExcelDate(fechaIso)}: ${cliente}`);
        if (!window.__bbcnRowFocusBound) {
        window.__bbcnRowFocusBound = true;
        document.addEventListener('focusin', (e) => {
          const tr = e.target?.closest?.('#bbcn-excel-tbody tr[data-unc-id]');
          if (!tr || !state.copilotOpen) return;
          const uid = Number(tr.dataset.uncId);
          if (uid && uid !== state.copilotFocusedRowId) {
            state.copilotFocusedRowId = uid;
            const row = state.uncovered.find((x) => Number(x.id) === uid);
            if (row?.fecha) state.copilotPlanDate = String(row.fecha).slice(0, 10);
            if (state.copilotMode !== 'team' && state.copilotMode !== 'history') {
              state.copilotMode = 'routes';
            }
            if (state.copilotMode !== 'team') state.copilotQuery = '';
            clearTimeout(window.__bbcnFocusRafTimer);
            window.__bbcnFocusRafTimer = setTimeout(() => {
              requestAnimationFrame(() => {
                const panel = document.getElementById('bbcn-copilot-panel');
                if (panel) panel.outerHTML = renderCopilotPanel();
              });
            }, 35);
          }
        });
      }
      await loadCurrentTabData();
      } catch (e) {
        cliEl.dataset.saving = '';
        toast(e.message, true);
      }
    },
    addMoreBlankRows(fechaIso, count = 3) {
      state.extraBlankRowsByDay[fechaIso] = (state.extraBlankRowsByDay[fechaIso] || 0) + count;
      render();
    },
    removeBlankRow(fechaIso) {
      state.extraBlankRowsByDay[fechaIso] = (state.extraBlankRowsByDay[fechaIso] || 0) - 1;
      render();
    },
    async addQuickRow() {
      const fecha = document.getElementById('xl-new-fecha')?.value || state.fecha;
      const cliente = (document.getElementById('xl-new-cliente')?.value || '').trim();
      const trab = (document.getElementById('xl-new-trab')?.value || '').trim();
      const hini = (document.getElementById('xl-new-hini')?.value || '08:00').trim();
      const hfin = (document.getElementById('xl-new-hfin')?.value || '14:00').trim();
      const obs = (document.getElementById('xl-new-obs')?.value || '').trim();
      if (!cliente) return toast('Escribe un cliente para añadir la fila', true);
      const res = await api('/uncovered', { method: 'POST', body: JSON.stringify({ fecha, cliente, hora_inicio: hini, hora_fin: hfin, observaciones: obs, estado: trab && norm(trab) !== 'DESCUBIERTO' ? 'CUBIERTO' : 'PENDIENTE' }) });
      if (trab && norm(trab) !== 'DESCUBIERTO') {
        await api(`/uncovered/${res.item.id}`, { method: 'PATCH', body: JSON.stringify({ trabajador_texto: trab }) });
      }
      toast(`➕ Fila añadida (${cliente})`);
      if (!window.__bbcnRowFocusBound) {
        window.__bbcnRowFocusBound = true;
        document.addEventListener('focusin', (e) => {
          const tr = e.target?.closest?.('#bbcn-excel-tbody tr[data-unc-id]');
          if (!tr || !state.copilotOpen) return;
          const uid = Number(tr.dataset.uncId);
          if (uid && uid !== state.copilotFocusedRowId) {
            state.copilotFocusedRowId = uid;
            const row = state.uncovered.find((x) => Number(x.id) === uid);
            if (row?.fecha) state.copilotPlanDate = String(row.fecha).slice(0, 10);
            if (state.copilotMode !== 'team' && state.copilotMode !== 'history') {
              state.copilotMode = 'routes';
            }
            if (state.copilotMode !== 'team') state.copilotQuery = '';
            clearTimeout(window.__bbcnFocusRafTimer);
            window.__bbcnFocusRafTimer = setTimeout(() => {
              requestAnimationFrame(() => {
                const panel = document.getElementById('bbcn-copilot-panel');
                if (panel) panel.outerHTML = renderCopilotPanel();
              });
            }, 35);
          }
        });
      }
      await loadCurrentTabData();
      // Auto-refresco silencioso en tiempo real cuando está conectado a Supabase Cloud
      const cloudCfg = getCloudConfig();
      if (cloudCfg && !window.__bbcnCloudPoller) {
        window.__bbcnCloudPoller = setInterval(silentLiveRefresh, cloudCfg.pollMs || 3000);
      }
    },
    async deleteUncoveredRow(id) {
      if (!confirm('¿Eliminar esta fila?')) return;
      await api(`/uncovered/${id}`, { method: 'DELETE' });
      toast('🗑️ Eliminada');
      if (!window.__bbcnRowFocusBound) {
        window.__bbcnRowFocusBound = true;
        document.addEventListener('focusin', (e) => {
          const tr = e.target?.closest?.('#bbcn-excel-tbody tr[data-unc-id]');
          if (!tr || !state.copilotOpen) return;
          const uid = Number(tr.dataset.uncId);
          if (uid && uid !== state.copilotFocusedRowId) {
            state.copilotFocusedRowId = uid;
            const row = state.uncovered.find((x) => Number(x.id) === uid);
            if (row?.fecha) state.copilotPlanDate = String(row.fecha).slice(0, 10);
            if (state.copilotMode !== 'team' && state.copilotMode !== 'history') {
              state.copilotMode = 'routes';
            }
            if (state.copilotMode !== 'team') state.copilotQuery = '';
            clearTimeout(window.__bbcnFocusRafTimer);
            window.__bbcnFocusRafTimer = setTimeout(() => {
              requestAnimationFrame(() => {
                const panel = document.getElementById('bbcn-copilot-panel');
                if (panel) panel.outerHTML = renderCopilotPanel();
              });
            }, 35);
          }
        });
      }
      await loadCurrentTabData();
      // Auto-refresco silencioso en tiempo real cuando está conectado a Supabase Cloud
      const cloudCfg = getCloudConfig();
      if (cloudCfg && !window.__bbcnCloudPoller) {
        window.__bbcnCloudPoller = setInterval(silentLiveRefresh, cloudCfg.pollMs || 3000);
      }
    },
    openDailyDispatchModal,
    markFaenaSent(key) {
      const map = JSON.parse(localStorage.getItem(FAENA_SENT_KEY) || '{}');
      map[key] = nowIso();
      localStorage.setItem(FAENA_SENT_KEY, JSON.stringify(map));
    },
    openNewUncoveredModal,
    async submitUncovered(ev) {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const res = await api('/uncovered', { method: 'POST', body: JSON.stringify(Object.fromEntries(fd.entries())) });
      closeModal();
      state.selectedUncoveredId = res.item.id;
      toast('✅ Descubierto creado');
      if (!window.__bbcnRowFocusBound) {
        window.__bbcnRowFocusBound = true;
        document.addEventListener('focusin', (e) => {
          const tr = e.target?.closest?.('#bbcn-excel-tbody tr[data-unc-id]');
          if (!tr || !state.copilotOpen) return;
          const uid = Number(tr.dataset.uncId);
          if (uid && uid !== state.copilotFocusedRowId) {
            state.copilotFocusedRowId = uid;
            const row = state.uncovered.find((x) => Number(x.id) === uid);
            if (row?.fecha) state.copilotPlanDate = String(row.fecha).slice(0, 10);
            if (state.copilotMode !== 'team' && state.copilotMode !== 'history') {
              state.copilotMode = 'routes';
            }
            if (state.copilotMode !== 'team') state.copilotQuery = '';
            clearTimeout(window.__bbcnFocusRafTimer);
            window.__bbcnFocusRafTimer = setTimeout(() => {
              requestAnimationFrame(() => {
                const panel = document.getElementById('bbcn-copilot-panel');
                if (panel) panel.outerHTML = renderCopilotPanel();
              });
            }, 35);
          }
        });
      }
      await loadCurrentTabData();
      // Auto-refresco silencioso en tiempo real cuando está conectado a Supabase Cloud
      const cloudCfg = getCloudConfig();
      if (cloudCfg && !window.__bbcnCloudPoller) {
        window.__bbcnCloudPoller = setInterval(silentLiveRefresh, cloudCfg.pollMs || 3000);
      }
    },
    openWorkerModal,
    async submitWorker(ev, id) {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      await api(id ? `/workers/${id}` : '/workers', { method: id ? 'PATCH' : 'POST', body: JSON.stringify(Object.fromEntries(fd.entries())) });
      closeModal(); toast('✅ Guardado'); await loadCurrentTabData();
    },
    openAbsenceModal,
    async submitAbsence(ev) {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const b = Object.fromEntries(fd.entries()); b.worker_id = Number(b.worker_id);
      await api('/absences', { method: 'POST', body: JSON.stringify(b) });
      closeModal(); toast('✅ Ausencia guardada'); await loadCurrentTabData();
    },
    async deleteAbsence(id) { await api(`/absences/${id}`, { method: 'DELETE' }); await loadCurrentTabData(); },
    openMedicalModal,
    async submitMedical(ev) {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const b = Object.fromEntries(fd.entries()); b.worker_id = Number(b.worker_id);
      await api('/medical', { method: 'POST', body: JSON.stringify(b) });
      closeModal(); toast('✅ Guardado'); await loadCurrentTabData();
    },
    async deleteMedical(id) { await api(`/medical/${id}`, { method: 'DELETE' }); await loadCurrentTabData(); },
    openSpecialModal,
    async submitSpecial(ev) {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const b = Object.fromEntries(fd.entries()); b.responsable_id = b.responsable_id ? Number(b.responsable_id) : null;
      await api('/special', { method: 'POST', body: JSON.stringify(b) });
      closeModal(); toast('✅ Programado'); await loadCurrentTabData();
    },
    async markSpecialDone(id) { await api(`/special/${id}`, { method: 'PATCH', body: JSON.stringify({ estado: 'REALIZADO' }) }); await loadCurrentTabData(); },
    async deleteSpecial(id) { await api(`/special/${id}`, { method: 'DELETE' }); await loadCurrentTabData(); },
    openCaeModal,
    async submitCae(ev) {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const b = Object.fromEntries(fd.entries()); b.worker_id = Number(b.worker_id);
      await api('/cae', { method: 'POST', body: JSON.stringify(b) });
      closeModal(); toast('🛡️ CAE actualizado'); await loadCurrentTabData();
    },
    async openMorningBrief() {
      const res = await api(`/morning-brief?fecha=${encodeURIComponent(state.fecha)}`);
      openModal(`📋 Parte Matutino (${fmtDateES(res.fecha)})`, `<textarea id="bbcn-brief-txt" class="bbcn-input bbcn-mono" rows="11" style="width:100%;box-sizing:border-box;">${esc(res.text)}</textarea><div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;"><button class="bbcn-btn bbcn-btn-wa" onclick="navigator.clipboard.writeText(document.getElementById('bbcn-brief-txt').value);window.BrigadasBCN.toast('📋 Copiado');">📋 Copiar</button></div>`);
    },
    async exportExcel() {
      if (state.backendMode === 'live') {
        const tok = sessionStorage.getItem('sifu_rbac_access_token') || '';
        const res = await fetch(`${API_BASE}/export-excel`, { headers: { Authorization: `Bearer ${tok}` } });
        if (res.ok) {
          const url = URL.createObjectURL(await res.blob());
          const a = document.createElement('a'); a.href = url; a.download = `BRIGADAS_BCN_${state.fecha}.xlsx`; a.click();
          URL.revokeObjectURL(url); return toast('📥 Excel exportado');
        }
      }
      // Fallback CSV instantáneo compatible con Excel en Modo Online
      const rows = [['FECHA', 'ESTADO', 'CLIENTE', 'TRABAJADOR', 'H_INI', 'H_FIN', 'HORAS', 'OBSERVACIONES']];
      state.uncovered.forEach((u) => rows.push([u.fecha, u.estado, u.cliente, u.trabajador_texto || u.assigned_worker_name || 'DESCUBIERTO', u.hora_inicio, u.hora_fin, u.horas, u.observaciones]));
      const csv = '\uFEFF' + rows.map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(';')).join('\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
      a.download = `BRIGADAS_BCN_${state.fecha}.csv`;
      a.click();
      toast('📥 Exportado para Excel (.csv)');
    },
    closeModal,
    toast,
  };
})();
