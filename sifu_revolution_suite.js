/**
 * ============================================================================
 * SIFU REVOLUTION SUITE PRO v2.0
 * 1. Paleta de Comandos Global (Ctrl + K)
 * 2. Motor de Cobertura Autónoma en 1 Clic (Matching + WhatsApp/Teams + SAP HO)
 * 3. P&L Vivo y Radar de Fuga de Margen (Simulador + Gestores + Centros)
 * 4. Radar Predictivo de Absentismo y Riesgo SLA
 * 5. Copiloto Operativo con IA Real (SQLite RAG + Gemini/OpenAI opcional)
 * 6. Morning Briefing 07:30 (Email, WhatsApp, Teams Webhook)
 * 7. Modo Móvil de Campo (Bottom Dock <= 768px)
 * ============================================================================
 */
(function () {
  'use strict';

  const _loc = window.location;
  const _isLocalHost = ['localhost', '127.0.0.1', ''].includes(_loc.hostname);
  const _isStaticHost = /github\.io$/i.test(_loc.hostname);
  const API_BASE = _isStaticHost
    ? ''
    : (_isLocalHost ? (_loc.port === '5010' ? '' : 'http://127.0.0.1:5010') : _loc.origin);

  const State = {
    apiOnline: false,
    health: null,
    suiteOpen: false,
    activeTab: 'coverage', // 'coverage' | 'pnl' | 'radar' | 'copilot' | 'briefing'
    gestorFilter: 'todos',
    territorioFilter: 'todos',
    selectedTarget: null,
    uncoveredList: [],
    candidates: [],
    coverageHistory: [],
    pnlData: null,
    radarData: null,
    briefingData: null,
    cmdOpen: false,
    cmdResults: [],
    cmdSelectedIdx: 0,
    chatMessages: [
      {
        role: 'bot',
        text: '👋 Soy tu Copiloto Operativo SIFU conectado en tiempo real al cerebro SQLite (BCN 0801 & Girona 1701). Pregúntame por márgenes, descubiertos, bajas IT, clientes o pídeme un informe ejecutivo.'
      }
    ],
    llmConfig: (() => {
      try {
        return JSON.parse(localStorage.getItem('sifu_rev_llm_cfg') || '{"provider":"auto","apiKey":"","model":""}');
      } catch (e) {
        return { provider: 'auto', apiKey: '', model: '' };
      }
    })(),
    sseSource: null
  };

  function esc(val) {
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(msg, type = 'info') {
    if (window.SifuEnterprisePlatform && typeof window.SifuEnterprisePlatform.showToast === 'function') {
      window.SifuEnterprisePlatform.showToast(msg, type);
      return;
    }
    console.log(`[SIFU PRO][${type}] ${msg}`);
  }

  async function apiFetch(path, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeout || 8000);
    try {
      const resp = await fetch(`${API_BASE}${path}`, {
        ...options,
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(options.headers || {})
        }
      });
      clearTimeout(timer);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return await resp.json();
    } catch (e) {
      clearTimeout(timer);
      throw e;
    }
  }

  // ==========================================================================
  // FALLBACK LOCAL EN MEMORIA (100% OPERATIVO EN INTERNET / GITHUB PAGES)
  // ==========================================================================
  function _normStr(s) {
    return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  }

  function _matchesGestorFilter(workerGestor, filterVal) {
    const f = _normStr(filterVal);
    if (!f || f === 'todos') return true;
    const g = _normStr(workerGestor);
    if (!g) return false;
    if (g.includes(f) || f.includes(g)) return true;
    // Coincidencia por apellido principal (ej. "Coscolin", "Garayshina", "Serra")
    const fTokens = f.split(/\s+/).filter(t => t.length >= 4);
    return fTokens.length > 0 && fTokens.every(t => g.includes(t));
  }

  async function ensureLocalDatasetsLoaded() {
    if (window.SifuLazyLoader && typeof window.SifuLazyLoader.ensureForModule === 'function') {
      try {
        await window.SifuLazyLoader.ensureForModule('war_room');
      } catch (e) {}
    }
  }

  function getLocalHoWorkers() {
    const hc = window.HO_CARTERAS_PAYLOAD;
    if (hc && Array.isArray(hc.trabajadores) && hc.trabajadores.length) return hc.trabajadores;
    return [];
  }

  function getLocalFichajesWorkers() {
    const fc = window.FICHAJES_CONTRASTE_PAYLOAD;
    if (fc && Array.isArray(fc.trabajadores) && fc.trabajadores.length) return fc.trabajadores;
    return [];
  }

  function computeLocalLiveSnapshot(gestorFilter) {
    const hoWorkers = getLocalHoWorkers();
    const fcWorkers = getLocalFichajesWorkers();

    // 1. No fichados hoy (desde contraste real CTI/App)
    const noFichadosList = fcWorkers.filter(w => {
      const est = String(w.estado_hoy || '').toUpperCase();
      if (est !== 'NO_FICHADO') return false;
      const gName = w.gestor_corto || w.gestor_nombre || '';
      return _matchesGestorFilter(gName, gestorFilter);
    });

    // 2. Vacaciones sin asignar HO (operarios activos sin baja con vac_restantes > 0)
    const hoFiltered = hoWorkers.filter(w => {
      const gName = w.responsable_corto || w.responsable_rrhh || w.gestor_proyecto_principal_nombre || '';
      return _matchesGestorFilter(gName, gestorFilter);
    });
    const vacList = hoFiltered
      .filter(w => !w.en_baja && Number(w.vac_restantes || 0) > 0)
      .sort((a, b) => Number(b.vac_restantes || 0) - Number(a.vac_restantes || 0));
    const diasPendSinBaja = Math.round(vacList.reduce((acc, w) => acc + Number(w.vac_restantes || 0), 0) * 10) / 10;
    const opCeroImputados = vacList.filter(w => Number(w.vac_tomados || 0) <= 0).length;

    // 3. Bajas IT sin suplente
    const bajasSource = hoFiltered.length ? hoFiltered : getLocalWorkers().filter(w => _matchesGestorFilter(w.gestor_corto || w.manager, gestorFilter));
    const bajasList = bajasSource.filter(w => {
      const isBaja = Boolean(w.en_baja || w.isBajaIT || String(w.estado_hoy || '').toUpperCase().includes('BAJA'));
      const sinSuplente = !String(w.suplente || '').trim();
      return isBaja && sinSuplente;
    });

    // 4. Contratos a vencer (próximos 60 días o vencidos en los últimos 7 días)
    const contratosList = hoFiltered
      .filter(w => {
        const d = w.dias_fin_contrato;
        if (d === null || d === undefined || d === '') return false;
        const n = Number(d);
        return Number.isFinite(n) && n >= -7 && n <= 60;
      })
      .sort((a, b) => Number(a.dias_fin_contrato) - Number(b.dias_fin_contrato));

    return {
      ho_ts: (window.HO_CARTERAS_PAYLOAD && window.HO_CARTERAS_PAYLOAD.timestamp) || '',
      fc_ts: (window.FICHAJES_CONTRASTE_PAYLOAD && window.FICHAJES_CONTRASTE_PAYLOAD.fecha_sincronizacion) || '',
      noFichadosList,
      vacList,
      bajasList,
      contratosList,
      kpis: {
        vac: {
          dias_pendientes_sin_baja: diasPendSinBaja,
          op_con_pendientes_sin_baja: vacList.length,
          op_con_cero_imputados_sin_baja: opCeroImputados
        },
        ho_ts: (window.HO_CARTERAS_PAYLOAD && window.HO_CARTERAS_PAYLOAD.timestamp) || '',
        no_fichados: noFichadosList.length,
        bajas: bajasList.length,
        contratos: contratosList.length
      }
    };
  }

  function buildLocalCopilotResponse(text, gestorFilter) {
    const snap = computeLocalLiveSnapshot(gestorFilter);
    const q = _normStr(text);
    const gestorLabel = (!gestorFilter || gestorFilter === 'todos') ? 'Todos los Gestores' : gestorFilter;

    if (q.includes('no ha fichado') || q.includes('no fichad') || q.includes('sin fichaje')) {
      const rows = snap.noFichadosList.map(w => [
        w.nombre || 'Sin nombre',
        w.servicio || w.cliente || 'Sin servicio',
        w.gestor_corto || w.gestor_nombre || '—',
        w.diagnostico_hoy || w.estado_hoy || 'NO_FICHADO',
        w.ultimo_fichaje || 'Sin registro'
      ]);
      return {
        role: 'bot',
        text: `### 🚨 No Fichados Hoy · ${gestorLabel}\nSe detectan **${rows.length} operarios** con turno planificado sin fichaje registrado en CTI/App${snap.fc_ts ? ` (sincronizado ${snap.fc_ts})` : ''}.`,
        table: {
          title: `No Fichados Hoy (${rows.length})`,
          columns: ['Operario', 'Servicio / Centro', 'Gestor', 'Estado Hoy', 'Último Fichaje'],
          rows
        },
        followups: ['¿Cuántas vacaciones pendientes sin asignar hay en HO?', '¿Qué bajas IT están sin suplente?', 'Contratos que vencen pronto'],
        mode: '☁️ Modo Web Autónomo (Datos SAP HO + Fichajes en vivo)'
      };
    }

    if (q.includes('vacacion')) {
      const rows = snap.vacList.map(w => [
        w.nombre || 'Sin nombre',
        w.proyecto_principal_nombre || w.cliente_principal || w.nom_centro || 'Sin centro',
        w.responsable_corto || w.responsable_rrhh || '—',
        `${Number(w.vac_restantes || 0)} d`,
        `${Number(w.vac_tomados || 0)} / ${Number(w.vac_totales || 0)} d`
      ]);
      return {
        role: 'bot',
        text: `### 🏖️ Vacaciones Sin Asignar HO · ${gestorLabel}\nTotal: **${snap.kpis.vac.dias_pendientes_sin_baja} días pendientes** repartidos en **${snap.kpis.vac.op_con_pendientes_sin_baja} operarios** activos sin baja (${snap.kpis.vac.op_con_cero_imputados_sin_baja} con 0 días disfrutados)${snap.ho_ts ? ` · Datos SAP HO: ${snap.ho_ts}` : ''}.`,
        table: {
          title: `Vacaciones Pendientes HO (${rows.length} operarios)`,
          columns: ['Operario', 'Servicio / Centro', 'Gestor', 'Pendientes', 'Tomados / Totales'],
          rows
        },
        followups: ['¿Quién no ha fichado hoy?', '¿Qué bajas IT están sin suplente?', 'Contratos que vencen pronto'],
        mode: '☁️ Modo Web Autónomo (Datos SAP HO en vivo)'
      };
    }

    if (q.includes('baja') || q.includes('suplente')) {
      const rows = snap.bajasList.map(w => [
        w.nombre || w.empleado || 'Sin nombre',
        w.proyecto_principal_nombre || w.cliente_principal || w.servicio || w.nom_centro || 'Sin centro',
        w.responsable_corto || w.gestor_corto || w.responsable_rrhh || '—',
        w.horario_habitual || `${w.horas_semana || '—'} h/sem`,
        w.telefono || '—'
      ]);
      return {
        role: 'bot',
        text: `### 🩺 Bajas IT Sin Suplente · ${gestorLabel}\nHay **${rows.length} operarios** en situación de Baja IT activa sin suplente asignado.`,
        table: {
          title: `Bajas IT Sin Suplente (${rows.length})`,
          columns: ['Operario', 'Servicio / Centro', 'Gestor', 'Jornada / Horario', 'Teléfono'],
          rows
        },
        followups: ['¿Quién no ha fichado hoy?', '¿Cuántas vacaciones pendientes sin asignar hay en HO?', 'Contratos que vencen pronto'],
        mode: '☁️ Modo Web Autónomo (Datos SAP HO en vivo)'
      };
    }

    if (q.includes('contrato') || q.includes('vence')) {
      const rows = snap.contratosList.map(w => [
        w.nombre || 'Sin nombre',
        w.proyecto_principal_nombre || w.cliente_principal || w.nom_centro || 'Sin centro',
        w.responsable_corto || w.responsable_rrhh || '—',
        w.tipo_contrato || 'Temporal',
        w.fin_contrato || '—',
        `${w.dias_fin_contrato} d`
      ]);
      return {
        role: 'bot',
        text: `### 📅 Contratos Próximos a Vencer (≤ 60 días) · ${gestorLabel}\nSe detectan **${rows.length} contratos temporales** próximos a vencimiento.`,
        table: {
          title: `Contratos a Vencer (${rows.length})`,
          columns: ['Operario', 'Servicio / Centro', 'Gestor', 'Tipo', 'Fin Contrato', 'Días'],
          rows
        },
        followups: ['¿Quién no ha fichado hoy?', '¿Cuántas vacaciones pendientes sin asignar hay en HO?', '¿Qué bajas IT están sin suplente?'],
        mode: '☁️ Modo Web Autónomo (Datos SAP HO en vivo)'
      };
    }

    if (q.includes('compara gestor') || q.includes('gestores')) {
      const byG = new Map();
      getLocalHoWorkers().forEach(w => {
        const g = (w.responsable_corto || w.responsable_rrhh || 'Sin gestor').trim();
        if (!byG.has(g)) byG.set(g, { gestor: g, op: 0, bajas: 0, vacD: 0, cont: 0 });
        const r = byG.get(g);
        r.op += 1;
        if (w.en_baja) r.bajas += 1;
        else if (Number(w.vac_restantes || 0) > 0) r.vacD += Number(w.vac_restantes || 0);
        if (w.dias_fin_contrato != null && Number(w.dias_fin_contrato) >= -7 && Number(w.dias_fin_contrato) <= 60) r.cont += 1;
      });
      const rows = Array.from(byG.values())
        .sort((a, b) => b.op - a.op)
        .map(r => [r.gestor, String(r.op), String(r.bajas), `${Math.round(r.vacD)} d`, String(r.cont)]);
      return {
        role: 'bot',
        text: `### 📊 Comparativa de Gestores (SAP HO)\nResumen operativo consolidado de los **${rows.length} gestores** activos.`,
        table: {
          title: `Comparativa de Gestores (${rows.length})`,
          columns: ['Gestor', 'Operarios', 'Bajas IT', 'Vac. Pendientes', 'Contratos ≤60d'],
          rows
        },
        followups: ['¿Quién no ha fichado hoy?', '¿Cuántas vacaciones pendientes sin asignar hay en HO?'],
        mode: '☁️ Modo Web Autónomo (Datos SAP HO en vivo)'
      };
    }

    // Búsqueda libre en HO + Fichajes
    const hoMatches = getLocalHoWorkers().filter(w => {
      const gName = w.responsable_corto || w.responsable_rrhh || '';
      if (!_matchesGestorFilter(gName, gestorFilter)) return false;
      const hay = _normStr(`${w.nombre} ${w.dni} ${w.proyecto_principal_nombre} ${w.cliente_principal} ${w.nom_centro} ${gName} ${w.sociedad}`);
      return hay.includes(q);
    });
    if (hoMatches.length) {
      const rows = hoMatches.slice(0, 60).map(w => [
        w.nombre || 'Sin nombre',
        w.proyecto_principal_nombre || w.cliente_principal || w.nom_centro || 'Sin centro',
        w.responsable_corto || w.responsable_rrhh || '—',
        w.en_baja ? 'BAJA IT' : (w.de_vacaciones ? 'VACACIONES' : (w.estado_hoy || 'ACTIVO')),
        `${Number(w.vac_restantes || 0)} d vac.`
      ]);
      return {
        role: 'bot',
        text: `### 🔍 Resultados para "${text}" · ${gestorLabel}\nEncontrados **${hoMatches.length} operarios** en cartera SAP HO.`,
        table: {
          title: `Coincidencias para "${text}" (${rows.length})`,
          columns: ['Operario', 'Servicio / Centro', 'Gestor', 'Estado', 'Vacaciones'],
          rows
        },
        followups: ['¿Quién no ha fichado hoy?', '¿Cuántas vacaciones pendientes sin asignar hay en HO?', '¿Qué bajas IT están sin suplente?'],
        mode: '☁️ Modo Web Autónomo (Datos SAP HO en vivo)'
      };
    }

    const hits = localSearchFallback(text).results;
    return {
      role: 'bot',
      text: hits.length
        ? `### 🔍 Resultados para "${text}"\n` + hits.slice(0, 10).map(h => `- **${h.title}** (${h.subtitle}) \`${h.badge}\``).join('\n')
        : `No se encontraron coincidencias para **"${text}"** en ${gestorLabel}. Prueba con un nombre, servicio, "vacaciones", "no fichados", "bajas" o "contratos".`,
      followups: ['¿Quién no ha fichado hoy?', '¿Cuántas vacaciones pendientes sin asignar hay en HO?', '¿Qué bajas IT están sin suplente?', 'Contratos que vencen pronto'],
      mode: '☁️ Modo Web Autónomo'
    };
  }

  function getLocalWorkers() {
    if (window.SifuEnterprisePlatform && typeof window.SifuEnterprisePlatform.getConsolidatedWorkers === 'function') {
      const w = window.SifuEnterprisePlatform.getConsolidatedWorkers();
      if (Array.isArray(w) && w.length) return w;
    }
    const ho = getLocalHoWorkers();
    if (ho.length) return ho;
    if (Array.isArray(window.CMH_BCN_DATASET)) return window.CMH_BCN_DATASET;
    return [];
  }

  function localSearchFallback(q) {
    const term = (q || '').toLowerCase().trim();
    const workers = getLocalWorkers();
    const hits = [];
    for (const w of workers) {
      const name = String(w.nombre || w.empleado || '');
      const dni = String(w.dni || w.dniGcalidad || '');
      const centro = String(w.servicio || w.centroServicio || '');
      const gestor = String(w.gestor_corto || w.manager || '');
      if (!term || `${name} ${dni} ${centro} ${gestor}`.toLowerCase().includes(term)) {
        const isBaja = Boolean(w.isBajaIT || w.en_baja);
        hits.push({
          type: 'worker',
          id: String(w.id || w.id_empleado || dni),
          dni,
          title: name || 'Sin nombre',
          subtitle: `${centro || 'Sin centro'} · Gestor: ${gestor}`,
          badge: isBaja ? 'BAJA IT' : (w.estadoHoyGcalidad || 'ACTIVO'),
          severity: isBaja ? 'critical' : 'ok'
        });
        if (hits.length >= 20) break;
      }
    }
    return { query: q, results: hits };
  }

  function localUncoveredFallback() {
    const workers = getLocalWorkers();
    const targets = workers
      .filter(w => Boolean(w.isBajaIT || w.en_baja) && !(w.suplente || '').trim())
      .map(w => ({
        target_type: 'worker_baja',
        target_id: String(w.id || w.id_empleado || w.dni || ''),
        title: `Baja IT: ${w.nombre || w.empleado}`,
        centro: w.servicio || w.centroServicio || 'Centro sin especificar',
        poblacion: w.division || 'BARCELONA',
        territorio: String(w.division || '').toUpperCase().includes('GIRONA') ? 'GIRONA' : 'BARCELONA',
        gestor: w.gestor_corto || w.manager || 'Alejandro Coscolin',
        sociedad_req: String(w.sociedad || '').toUpperCase().includes('EPID') ? 'P2' : 'P1',
        estado: 'BAJA_IT_SIN_SUPLENTE',
        motivo: `Baja IT activa sin suplente en CMH`,
        priority: 90
      }));
    return { total: targets.length, targets };
  }

  function localCandidatesFallback(target) {
    const workers = getLocalWorkers();
    const reqSoc = target.sociedad_req || 'P1';
    const cands = workers
      .filter(w => !w.isBajaIT && !w.en_baja && !w.isVacaciones && String(w.id || '') !== String(target.target_id))
      .map(w => {
        const wSoc = String(w.sociedad || '').toUpperCase().includes('EPID') ? 'P2' : 'P1';
        const dif = Number(w.dif || 0);
        let score = (wSoc === reqSoc ? 40 : 12) + (dif < -10 ? 35 : (dif < 0 ? 22 : 8));
        if ((w.gestor_corto || w.manager || '').toLowerCase().includes((target.gestor || '').toLowerCase())) score += 15;
        const nombre = w.nombre || w.empleado || 'Operario';
        const waText = `Hola ${nombre.split(' ')[0]}, cobertura urgente en ${target.centro} (${reqSoc}). ¿Tienes disponibilidad?`;
        return {
          id: String(w.id || w.id_empleado || ''),
          nombre,
          dni: w.dni || w.dniGcalidad || '',
          sociedad_code: wSoc,
          gestor: w.gestor_corto || w.manager || '',
          centro_actual: w.servicio || w.centroServicio || '',
          horas_disponibles: Math.max(0, Math.round(-dif * 10) / 10),
          match_score: Math.min(98, Math.round(score)),
          reasons: [
            wSoc === reqSoc ? `Misma sociedad (${reqSoc})` : `Sociedad cruzada (${wSoc})`,
            dif < 0 ? `+${Math.abs(Math.round(dif))}h libres` : 'Jornada completa'
          ],
          whatsapp_url: `https://wa.me/?text=${encodeURIComponent(waText)}`
        };
      })
      .sort((a, b) => b.match_score - a.match_score)
      .slice(0, 6);
    return { candidates: cands, total_evaluated: workers.length };
  }

  // ==========================================================================
  // CONEXIÓN AL CEREBRO SQLITE (5010) + SSE
  // ==========================================================================
  async function populateManagersDropdown() {
    const sel = document.getElementById('srev-global-gestor');
    if (!sel) return;
    let managers = [];

    if (State.apiOnline) {
      try {
        const res = await apiFetch('/api/v2/managers', { timeout: 3000 });
        managers = res.managers || [];
      } catch (e) {}
    }

    if (!managers.length) {
      const map = new Map();
      const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
      if (window.SifuEnterprisePlatform && typeof window.SifuEnterprisePlatform.getOfficialManagers === 'function') {
        (window.SifuEnterprisePlatform.getOfficialManagers() || []).forEach(m => {
          const name = m.corto || m.nombre || m.name || (typeof m === 'string' ? m : '');
          if (name) map.set(norm(name), { name, workers: 0, services: 0 });
        });
      }
      getLocalWorkers().forEach(w => {
        const name = (w.responsable_corto || w.gestor_corto || w.manager || w.responsable_rrhh || '').trim();
        if (!name) return;
        const k = norm(name);
        if (!map.has(k)) map.set(k, { name, workers: 0, services: 0 });
        map.get(k).workers += 1;
      });
      managers = Array.from(map.values()).sort((a, b) => {
        const aC = norm(a.name).includes('coscolin') ? 0 : 1;
        const bC = norm(b.name).includes('coscolin') ? 0 : 1;
        return aC - bC || (b.workers - a.workers) || a.name.localeCompare(b.name);
      });
    }

    const currentVal = State.gestorFilter || 'todos';
    sel.innerHTML = `<option value="todos" style="color:#0f172a;">👥 Todos los Gestores (${managers.length})</option>` +
      managers.map(m => {
        const star = m.name.toLowerCase().includes('coscolin') ? '⭐ ' : '';
        const counts = (m.workers || m.services) ? ` (${m.workers} op · ${m.services} srv)` : '';
        return `<option value="${esc(m.name)}" style="color:#0f172a;">${star}${esc(m.name)}${counts}</option>`;
      }).join('');
    sel.value = Array.from(sel.options).some(o => o.value === currentVal) ? currentVal : 'todos';
  }

  async function checkBrainHealth() {
    try {
      const h = await apiFetch('/api/v2/health', { timeout: 2500 });
      State.apiOnline = true;
      State.health = h;
      updateBrainPillUI();
      populateManagersDropdown();
      connectSSE();
    } catch (e) {
      State.apiOnline = false;
      State.health = null;
      updateBrainPillUI();
      populateManagersDropdown();
    }
  }

  function connectSSE() {
    if (State.sseSource || !State.apiOnline) return;
    try {
      const es = new EventSource(`${API_BASE}/api/v2/events`);
      es.addEventListener('coverage_dispatched', (ev) => {
        try {
          const d = JSON.parse(ev.data);
          toast(`⚡ Cobertura sincronizada: ${d.substitute_name} → ${d.target_id}`, 'success');
          if (State.suiteOpen && State.activeTab === 'coverage') loadCoverageData();
        } catch (e) {}
      });
      es.addEventListener('sync_complete', () => {
        if (State.suiteOpen) renderActiveTab();
      });
      es.onerror = () => {
        es.close();
        State.sseSource = null;
      };
      State.sseSource = es;
    } catch (e) {}
  }

  function updateBrainPillUI() {
    const dot = document.getElementById('srev-brain-dot-mini');
    const sbPill = document.getElementById('srev-sidebar-brain-status');
    const c = (State.health && State.health.counts) || {};
    if (dot) {
      dot.style.background = State.apiOnline ? '#10b981' : '#94a3b8';
      dot.style.boxShadow = State.apiOnline ? '0 0 0 3px rgba(16,185,129,0.35)' : 'none';
    }
    if (sbPill) {
      sbPill.classList.toggle('online', State.apiOnline);
      sbPill.innerHTML = State.apiOnline
        ? `<span class="srev-brain-dot"></span> SQLite :5010 (${c.workers || 0} op · ${c.services || 0} srv)`
        : `<span class="srev-brain-dot"></span> Modo Local (:5010 offline)`;
    }
  }

  // ==========================================================================
  // INYECCIÓN LIMPIA EN UI (HEADER + PALETA CTRL+K + SUITE OVERLAY + DOCK MÓVIL)
  // ==========================================================================
  function injectUI() {
    // 1. Paleta Ctrl+K
    if (!document.getElementById('srev-cmd-backdrop')) {
      const cmd = document.createElement('div');
      cmd.id = 'srev-cmd-backdrop';
      cmd.className = 'srev-cmd-backdrop';
      cmd.innerHTML = `
        <div class="srev-cmd-box" role="dialog" aria-label="Paleta de comandos SIFU">
          <div class="srev-cmd-input-wrap">
            <span style="font-size:18px;">🔍</span>
            <input id="srev-cmd-input" class="srev-cmd-input" type="text" placeholder="Buscar operario, DNI, cliente, proyecto SAP o comando (ej. Indra, P&L, Briefing)..." autocomplete="off">
            <span class="srev-kbd">ESC</span>
          </div>
          <div id="srev-cmd-results" class="srev-cmd-results"></div>
          <div class="srev-cmd-footer">
            <span>↑↓ Navegar · Enter Abrir · Ctrl+K Alternar</span>
            <span id="srev-cmd-engine-tag">Motor SQLite / Memoria</span>
          </div>
        </div>
      `;
      cmd.addEventListener('click', (e) => {
        if (e.target === cmd) closeCmdPalette();
      });
      document.body.appendChild(cmd);

      const inp = document.getElementById('srev-cmd-input');
      let debounce = null;
      inp.addEventListener('input', () => {
        clearTimeout(debounce);
        debounce = setTimeout(() => runCmdSearch(inp.value), 90);
      });
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); closeCmdPalette(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); moveCmdSelection(1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); moveCmdSelection(-1); }
        else if (e.key === 'Enter') { e.preventDefault(); executeSelectedCmd(); }
      });
    }

    // 2. Overlay Suite Pro
    if (!document.getElementById('srev-suite-overlay')) {
      const ov = document.createElement('div');
      ov.id = 'srev-suite-overlay';
      ov.className = 'srev-suite-overlay';
      ov.innerHTML = `
        <header class="srev-suite-topbar">
          <div class="srev-suite-brand">
            <span style="font-size:24px;">🚀</span>
            <div>
              <h2>SIFU ENTERPRISE PRO · CENTRO DE MANDO AUTÓNOMO</h2>
              <small>Delegación BCN (0801) &amp; Girona (1701) · Cerebro SQLite WAL + IA Operativa</small>
            </div>
          </div>
          <nav class="srev-suite-tabs" id="srev-suite-tabs">
            <button class="srev-tab-btn active" data-tab="copilot">🏠 Resumen de Hoy</button>
            <button class="srev-tab-btn" data-tab="coverage">⚡ Cubrir Puesto</button>
            <button class="srev-tab-btn" data-tab="briefing">☀️ Parte del Día</button>
          </nav>
          <div class="srev-suite-actions">
            <select id="srev-global-gestor" style="padding:6px 10px; border-radius:8px; border:1px solid rgba(255,255,255,0.3); background:rgba(255,255,255,0.12); color:#fff; font-weight:700; font-size:12px;">
              <option value="todos" style="color:#0f172a;">👥 Todos los Gestores</option>
            </select>
            <button class="srev-tab-btn" onclick="SifuRevolutionSuite.openCmdPalette()" title="Búsqueda global">🔍 Ctrl+K</button>
            <button class="srev-close-btn" onclick="SifuRevolutionSuite.closeSuite()">✕ Volver al Panel</button>
          </div>
        </header>
        <main class="srev-suite-body" id="srev-suite-body"></main>
      `;
      document.body.appendChild(ov);

      document.getElementById('srev-suite-tabs').addEventListener('click', (e) => {
        const btn = e.target.closest('.srev-tab-btn');
        if (!btn) return;
        switchTab(btn.getAttribute('data-tab'));
      });
      document.getElementById('srev-global-gestor').addEventListener('change', (e) => {
        State.gestorFilter = e.target.value;
        if (State.activeTab === 'copilot') {
          const cardPrompts = {
            no_fichados: '¿Quién no ha fichado hoy?',
            vacaciones: '¿Cuántas vacaciones pendientes sin asignar hay en HO?',
            bajas: '¿Qué bajas IT están sin suplente?',
            contratos: 'Contratos que vencen pronto'
          };
          selectCleanCard(_copilotActiveCard || 'vacaciones', cardPrompts[_copilotActiveCard || 'vacaciones']);
        } else {
          renderActiveTab();
        }
      });
    }

    // 3. Barra Móvil de Campo (<=768px)
    if (!document.getElementById('srev-mobile-dock')) {
      const dock = document.createElement('nav');
      dock.id = 'srev-mobile-dock';
      dock.className = 'srev-mobile-dock';
      dock.innerHTML = `
        <button class="srev-dock-btn" onclick="SifuRevolutionSuite.closeSuite(); window.SifuEnterprisePlatform && SifuEnterprisePlatform.switchModule('war_room')"><span class="ico">🏠</span>War Room</button>
        <button class="srev-dock-btn" onclick="SifuRevolutionSuite.openSuite('coverage')"><span class="ico">⚡</span>Cubrir</button>
        <button class="srev-dock-btn" onclick="SifuRevolutionSuite.openCmdPalette()"><span class="ico">🔍</span>Buscar</button>
        <button class="srev-dock-btn" onclick="SifuRevolutionSuite.openSuite('briefing')"><span class="ico">☀️</span>Briefing</button>
        <button class="srev-dock-btn" onclick="SifuRevolutionSuite.openSuite('copilot')"><span class="ico">🤖</span>IA Pro</button>
      `;
      document.body.appendChild(dock);
    }

    // 4. Inyectar controles en el Header de Enterprise Platform cuando esté montado
    mountHeaderBar();
  }

  function mountHeaderBar() {
    const tryInject = () => {
      let mounted = false;

      // 1. Un único botón compacto en .ent-header-right (sin desplazar el logo ni cortar el menú central)
      const headerRight = document.querySelector('.ent-header-right');
      if (headerRight && !document.getElementById('srev-compact-ia-btn')) {
        const btn = document.createElement('button');
        btn.id = 'srev-compact-ia-btn';
        btn.type = 'button';
        btn.className = 'srev-btn-suite-compact';
        btn.title = 'Abrir Suite Pro IA (Cobertura 1-Clic · P&L · Copiloto 0 Tokens · Briefing) · Atajo búsqueda: Ctrl+K';
        btn.innerHTML = `<span id="srev-brain-dot-mini" class="srev-brain-dot"></span> 🚀 IA Pro`;
        btn.addEventListener('click', () => openSuite('copilot'));
        headerRight.prepend(btn);
        mounted = true;
      }

      // 2. Bloque ultra-limpio en el menú lateral (.ent-sidebar-nav)
      const sidebarNav = document.querySelector('.ent-sidebar-nav');
      if (sidebarNav && !document.getElementById('srev-sidebar-block')) {
        const block = document.createElement('div');
        block.id = 'srev-sidebar-block';
        block.className = 'srev-sidebar-block';
        block.innerHTML = `
          <div class="srev-sidebar-title">🚀 ACCESO RÁPIDO PRO</div>
          <button type="button" class="srev-sb-btn primary" onclick="SifuRevolutionSuite.openSuite('copilot')">🏠 Resumen de Hoy (HO)</button>
          <button type="button" class="srev-sb-btn" onclick="SifuRevolutionSuite.openCmdPalette()">🔍 Buscar Rápido (Ctrl+K)</button>
          <button type="button" id="srev-sidebar-brain-status" class="srev-brain-pill" style="width:100%; justify-content:center; margin-top:2px;" onclick="SifuRevolutionSuite.forceBrainSync()">
            <span class="srev-brain-dot"></span> Conectando :5010...
          </button>
        `;
        sidebarNav.prepend(block);
        mounted = true;
      }

      if (mounted) updateBrainPillUI();
      return Boolean(document.getElementById('srev-compact-ia-btn') && document.getElementById('srev-sidebar-block'));
    };

    if (!tryInject()) {
      let attempts = 0;
      const iv = setInterval(() => {
        attempts++;
        if (tryInject() || attempts > 30) clearInterval(iv);
      }, 300);
    }
  }

  // ==========================================================================
  // PALETA DE COMANDOS CTRL + K
  // ==========================================================================
  const QUICK_COMMANDS = [
    { type: 'cmd', id: 'coverage', title: '⚡ Abrir Cobertura Autónoma en 1 Clic', subtitle: 'Matching algorítmico de suplentes P1/P2 + WhatsApp + SAP HO', badge: 'ACCIÓN' },
    { type: 'cmd', id: 'pnl', title: '💰 Abrir P&L Vivo y Radar de Fuga de Margen', subtitle: 'Cruza Facturación vs Coste Real, Horas Extra y Penalización SLA', badge: 'FINANZAS' },
    { type: 'cmd', id: 'radar', title: '🎯 Abrir Radar Predictivo de Absentismo y Burnout', subtitle: 'Detección estadística de servicios críticos y sobrecarga', badge: 'IA' },
    { type: 'cmd', id: 'copilot', title: '🤖 Abrir Copiloto Operativo IA', subtitle: 'Consultas en lenguaje natural sobre SQLite + Gemini/OpenAI', badge: 'IA' },
    { type: 'cmd', id: 'briefing', title: '☀️ Generar Morning Briefing 07:30', subtitle: 'Parte ejecutivo del día listo para Email, WhatsApp o Teams', badge: 'REPORTE' }
  ];

  function openCmdPalette() {
    State.cmdOpen = true;
    const bd = document.getElementById('srev-cmd-backdrop');
    const inp = document.getElementById('srev-cmd-input');
    if (bd) bd.classList.add('open');
    if (inp) {
      inp.value = '';
      setTimeout(() => inp.focus(), 30);
    }
    runCmdSearch('');
  }

  function closeCmdPalette() {
    State.cmdOpen = false;
    const bd = document.getElementById('srev-cmd-backdrop');
    if (bd) bd.classList.remove('open');
  }

  async function runCmdSearch(q) {
    const term = (q || '').trim().toLowerCase();
    const matchedCmds = QUICK_COMMANDS.filter(c => !term || `${c.title} ${c.subtitle}`.toLowerCase().includes(term));

    let entityHits = [];
    const tagEl = document.getElementById('srev-cmd-engine-tag');
    if (State.apiOnline) {
      try {
        const res = await apiFetch(`/api/v2/search?q=${encodeURIComponent(q)}&limit=18`);
        entityHits = res.results || [];
        if (tagEl) tagEl.textContent = `⚡ SQLite WAL :5010 (${entityHits.length} resultados)`;
      } catch (e) {
        entityHits = localSearchFallback(q).results;
        if (tagEl) tagEl.textContent = '💾 Motor Memoria Local';
      }
    } else {
      entityHits = localSearchFallback(q).results;
      if (tagEl) tagEl.textContent = '💾 Motor Memoria Local';
    }

    State.cmdResults = [...matchedCmds, ...entityHits];
    State.cmdSelectedIdx = 0;
    renderCmdResults();
  }

  function renderCmdResults() {
    const box = document.getElementById('srev-cmd-results');
    if (!box) return;
    if (!State.cmdResults.length) {
      box.innerHTML = `<div style="padding:28px; text-align:center; color:#64748b;">Sin coincidencias. Prueba con un nombre, DNI, cliente (ej. Indra) o comando.</div>`;
      return;
    }

    let html = '';
    let lastGroup = '';
    State.cmdResults.forEach((item, idx) => {
      const grp = item.type === 'cmd' ? 'Comandos Rápidos' : (item.type === 'service' ? 'Servicios & Proyectos SAP' : 'Trabajadores & Plantilla');
      if (grp !== lastGroup) {
        lastGroup = grp;
        html += `<div class="srev-cmd-group-title">${grp}</div>`;
      }
      const badgeCls = item.severity === 'critical' ? 'critical' : (item.severity === 'warning' ? 'warning' : (item.type === 'cmd' ? 'info' : 'ok'));
      html += `
        <div class="srev-cmd-item ${idx === State.cmdSelectedIdx ? 'selected' : ''}" data-idx="${idx}">
          <div>
            <div class="srev-cmd-item-title">${esc(item.title)}</div>
            <div class="srev-cmd-item-sub">${esc(item.subtitle || '')}</div>
          </div>
          <span class="srev-badge ${badgeCls}">${esc(item.badge || '')}</span>
        </div>
      `;
    });
    box.innerHTML = html;
    if (!box.__srevDelegated) {
      box.__srevDelegated = true;
      box.addEventListener('click', (ev) => {
        const el = ev.target && ev.target.closest ? ev.target.closest('.srev-cmd-item') : null;
        if (!el) return;
        State.cmdSelectedIdx = Number(el.getAttribute('data-idx'));
        executeSelectedCmd();
      });
    }
  }

  function moveCmdSelection(delta) {
    if (!State.cmdResults.length) return;
    const prevIdx = State.cmdSelectedIdx;
    State.cmdSelectedIdx = (State.cmdSelectedIdx + delta + State.cmdResults.length) % State.cmdResults.length;
    const box = document.getElementById('srev-cmd-results');
    if (box) {
      const prevEl = box.querySelector(`.srev-cmd-item[data-idx="${prevIdx}"]`);
      const nextEl = box.querySelector(`.srev-cmd-item[data-idx="${State.cmdSelectedIdx}"]`);
      if (prevEl) prevEl.classList.remove('selected');
      if (nextEl) {
        nextEl.classList.add('selected');
        nextEl.scrollIntoView({ block: 'nearest' });
        return;
      }
    }
    renderCmdResults();
  }

  function executeSelectedCmd() {
    const item = State.cmdResults[State.cmdSelectedIdx];
    if (!item) return;
    closeCmdPalette();

    if (item.type === 'cmd') {
      openSuite(item.id);
      return;
    }
    if (item.type === 'service') {
      openSuite('coverage');
      setTimeout(() => selectCoverageTargetById(item.id), 350);
      toast(`Abriendo servicio ${item.title} en Cobertura 1-Clic`, 'info');
      return;
    }
    if (item.type === 'worker') {
      if (item.severity === 'critical') {
        openSuite('coverage');
        setTimeout(() => selectCoverageTargetById(item.id), 350);
      } else {
        openSuite('copilot');
        const inp = document.getElementById('srev-chat-input');
        if (inp) {
          inp.value = `Dime todo sobre ${item.title}`;
          sendCopilotMessage();
        }
      }
    }
  }

  // ==========================================================================
  // SUITE PRO: NAVEGACIÓN Y RENDER DE TABS
  // ==========================================================================
  function openSuite(tab = 'coverage') {
    State.suiteOpen = true;
    const ov = document.getElementById('srev-suite-overlay');
    if (ov) ov.classList.add('open');
    switchTab(tab);
  }

  function closeSuite() {
    State.suiteOpen = false;
    const ov = document.getElementById('srev-suite-overlay');
    if (ov) ov.classList.remove('open');
  }

  function switchTab(tab) {
    State.activeTab = tab || 'coverage';
    document.querySelectorAll('#srev-suite-tabs .srev-tab-btn').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-tab') === State.activeTab);
    });
    renderActiveTab();
  }

  function renderActiveTab() {
    const body = document.getElementById('srev-suite-body');
    if (!body) return;
    body.classList.toggle('copilot-full', State.activeTab === 'copilot');
    if (State.activeTab === 'coverage') loadCoverageData();
    else if (State.activeTab === 'pnl') loadPnlData();
    else if (State.activeTab === 'radar') loadRadarData();
    else if (State.activeTab === 'copilot') renderCopilotView(body);
    else if (State.activeTab === 'briefing') loadBriefingData();
  }

  // --------------------------------------------------------------------------
  // TAB 1: ⚡ COBERTURA AUTÓNOMA EN 1 CLIC
  // --------------------------------------------------------------------------
  async function loadCoverageData() {
    const body = document.getElementById('srev-suite-body');
    body.innerHTML = `<div class="srev-card" style="text-align:center; padding:40px;">⏳ Analizando descubiertos reales y bajas IT sin suplente...</div>`;

    try {
      if (State.apiOnline) {
        const [unc, hist] = await Promise.all([
          apiFetch(`/api/v2/coverage/uncovered?gestor=${encodeURIComponent(State.gestorFilter)}&territorio=${encodeURIComponent(State.territorioFilter)}`),
          apiFetch('/api/v2/coverage/history?limit=15')
        ]);
        State.uncoveredList = unc.targets || [];
        State.coverageHistory = hist.items || [];
      } else {
        State.uncoveredList = localUncoveredFallback().targets;
        State.coverageHistory = [];
      }
    } catch (e) {
      State.uncoveredList = localUncoveredFallback().targets;
    }

    if (!State.selectedTarget && State.uncoveredList.length > 0) {
      State.selectedTarget = State.uncoveredList[0];
    }
    renderCoverageShell();
    if (State.selectedTarget) {
      loadCandidatesForTarget(State.selectedTarget);
    }
  }

  function selectCoverageTargetById(targetId) {
    const found = State.uncoveredList.find(t => String(t.target_id) === String(targetId));
    if (found) {
      State.selectedTarget = found;
      renderCoverageShell();
      loadCandidatesForTarget(found);
    }
  }

  function renderCoverageShell() {
    const body = document.getElementById('srev-suite-body');
    const totalNoFichados = State.uncoveredList.filter(t => t.target_type === 'no_fichado_hoy').length;
    const totalBajas = State.uncoveredList.filter(t => t.target_type === 'worker_baja').length;

    body.innerHTML = `
      <div class="srev-kpi-grid">
        <div class="srev-kpi-card">
          <div class="srev-kpi-label">🔥 Incendios Reales de HOY</div>
          <div class="srev-kpi-val" style="color:#dc2626;">${totalNoFichados}</div>
          <div class="srev-kpi-sub">Operarios con turno hoy SIN fichaje CTI/App</div>
        </div>
        <div class="srev-kpi-card">
          <div class="srev-kpi-label">🩺 Bajas IT Sin Suplente</div>
          <div class="srev-kpi-val" style="color:#d97706;">${totalBajas}</div>
          <div class="srev-kpi-sub">Total alertas activas sin ruido: ${State.uncoveredList.length}</div>
        </div>
        <div class="srev-kpi-card">
          <div class="srev-kpi-label">Coberturas Despachadas (SQLite)</div>
          <div class="srev-kpi-val" style="color:#004b93;">${State.coverageHistory.length}</div>
          <div class="srev-kpi-sub">Teléfonos reales activos · Regla Dual P1/P2</div>
        </div>
      </div>

      <div class="srev-two-col">
        <div class="srev-card">
          <div class="srev-card-header">
            <h3>🚨 Alertas Reales de HOY y Bajas IT (${State.uncoveredList.length})</h3>
            <span class="srev-badge critical">Cero ruido histórico</span>
          </div>
          <div class="srev-target-list" id="srev-target-list">
            ${State.uncoveredList.length === 0
              ? '<div style="padding:24px; text-align:center; color:#15803d; font-weight:700;">✅ ¡Todo cubierto! No hay fallos de fichaje hoy ni bajas sin suplente con este filtro.</div>'
              : State.uncoveredList.slice(0, 60).map(t => {
                  const isSel = State.selectedTarget && State.selectedTarget.target_id === t.target_id;
                  return `
                    <div class="srev-target-item ${isSel ? 'active' : ''}" data-tid="${esc(t.target_id)}">
                      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                        <strong style="font-size:13.5px;">${esc(t.title)}</strong>
                        <span class="srev-badge ${t.estado === 'NO_FICHADO_HOY' ? 'critical' : 'warning'}">${esc(t.sociedad_req)} · ${t.estado === 'NO_FICHADO_HOY' ? 'NO FICHADO HOY' : 'BAJA IT'}</span>
                      </div>
                      <div style="font-size:11.5px; color:#475569; margin-top:4px;">
                        📍 ${esc(t.centro)} · 👤 ${esc(t.gestor)} ${t.horario ? `· 🕒 ${esc(t.horario)}` : ''}
                      </div>
                      ${t.telefono ? `<div style="font-size:11px; color:#004b93; font-weight:700; margin-top:3px;">📞 ${esc(t.telefono)} <a href="${esc(t.tel_href)}" onclick="event.stopPropagation()" style="margin-left:6px; color:#0284c7; text-decoration:underline;">Llamar al titular</a></div>` : ''}
                      ${t.last_dispatch ? `<div style="font-size:11px; color:#047857; font-weight:700; margin-top:4px;">✅ Último despacho: ${esc(t.last_dispatch.substitute_name)} (${esc(t.last_dispatch.status)})</div>` : ''}
                    </div>
                  `;
                }).join('')}
          </div>
        </div>

        <div class="srev-card">
          <div class="srev-card-header">
            <h3>⚡ Top Suplentes Recomendados (1-Clic)</h3>
            <span class="srev-badge info" id="srev-cand-target-badge">${State.selectedTarget ? esc(State.selectedTarget.target_id) : 'Ninguno'}</span>
          </div>
          <div id="srev-candidates-box">
            <div style="padding:24px; text-align:center; color:#64748b;">Selecciona un servicio o baja a la izquierda.</div>
          </div>
        </div>
      </div>

      ${State.coverageHistory.length ? `
        <div class="srev-card">
          <div class="srev-card-header"><h3>📜 Historial Auditado de Coberturas (SQLite Multi-Usuario)</h3></div>
          <div class="srev-table-wrap">
            <table class="srev-table">
              <thead><tr><th>Fecha</th><th>Servicio / Objetivo</th><th>Suplente Asignado</th><th>Score</th><th>Canal</th><th>Estado SAP</th></tr></thead>
              <tbody>
                ${State.coverageHistory.map(h => `
                  <tr>
                    <td>${esc(h.created_at)}</td>
                    <td><strong>${esc(h.target_name)}</strong> <small style="color:#64748b;">(${esc(h.target_id)})</small></td>
                    <td><strong>${esc(h.substitute_name)}</strong></td>
                    <td><span class="srev-badge ok">${h.match_score}%</span></td>
                    <td>${esc(h.channel)}</td>
                    <td><span class="srev-badge info">${esc(h.sap_sync_status)}</span></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : ''}
    `;

    document.querySelectorAll('#srev-target-list .srev-target-item').forEach(el => {
      el.addEventListener('click', () => {
        selectCoverageTargetById(el.getAttribute('data-tid'));
      });
    });
  }

  async function loadCandidatesForTarget(target) {
    const box = document.getElementById('srev-candidates-box');
    if (!box) return;
    box.innerHTML = `<div style="padding:24px; text-align:center;">🧮 Evaluando plantilla compatible (P1/P2, horas contrato, bitácora)...</div>`;

    let data;
    try {
      if (State.apiOnline) {
        const qs = new URLSearchParams({
          target_id: target.target_id,
          sociedad_req: target.sociedad_req || 'P1',
          gestor: target.gestor || '',
          territorio: target.territorio || 'BARCELONA',
          centro: target.centro || '',
          limit: '6'
        });
        data = await apiFetch(`/api/v2/coverage/candidates?${qs.toString()}`);
      } else {
        data = localCandidatesFallback(target);
      }
    } catch (e) {
      data = localCandidatesFallback(target);
    }

    State.candidates = data.candidates || [];
    box.innerHTML = `
      <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:10px 14px; margin-bottom:14px; font-size:12px;">
        <strong>Objetivo:</strong> ${esc(target.title)} (${esc(target.centro)}) ·
        <strong>Sociedad requerida:</strong> <span class="srev-badge info">${esc(target.sociedad_req)}</span> ·
        <span style="color:#64748b;">${data.total_evaluated || 0} operarios evaluados</span>
      </div>
      ${State.candidates.map((c, idx) => `
        <div class="srev-cand-card">
          <div style="display:flex; align-items:center; gap:14px; flex:1; min-width:260px;">
            <div class="srev-score-ring">
              <span>${c.match_score}%</span>
              <span style="font-size:9px; font-weight:700;">MATCH</span>
            </div>
            <div>
              <div style="font-weight:800; font-size:14px; color:#0f172a;">#${idx + 1} ${esc(c.nombre)} <small style="color:#64748b; font-weight:600;">(${esc(c.dni || c.id)})</small></div>
              <div style="font-size:11.5px; color:#475569; margin-top:2px;">
                ${esc(c.sociedad_code)} · ${esc(c.centro_actual || 'Bolsa')} · Gestor: ${esc(c.gestor)} · <strong>+${c.horas_disponibles}h libres</strong>
              </div>
              <div class="srev-reasons">
                ${(c.reasons || []).map(r => `<span class="srev-reason-chip">✓ ${esc(r)}</span>`).join('')}
              </div>
            </div>
          </div>
          <div style="display:flex; gap:6px; flex-wrap:wrap;">
            ${c.tel_href ? `<a class="srev-btn srev-btn-ghost" href="${esc(c.tel_href)}">📞 ${esc(c.telefono)}</a>` : ''}
            <a class="srev-btn srev-btn-wa" href="${esc(c.whatsapp_url)}" target="_blank" rel="noopener"
               onclick="SifuRevolutionSuite.dispatchCoverage(${idx}, 'whatsapp', false)">📲 WhatsApp</a>
            <button class="srev-btn srev-btn-primary" onclick="SifuRevolutionSuite.dispatchCoverage(${idx}, 'sap_direct', true)">
              ⚡ Asignar + SAP HO
            </button>
          </div>
        </div>
      `).join('')}
    `;
  }

  async function dispatchCoverage(candIdx, channel, syncToSap) {
    const target = State.selectedTarget;
    const cand = State.candidates[candIdx];
    if (!target || !cand) return;

    if (!State.apiOnline) {
      toast(`📲 Cobertura preparada para ${cand.nombre} (inicia SQLite :5010 para persistencia multi-usuario y puente SAP).`, 'info');
      return;
    }

    try {
      const res = await apiFetch('/api/v2/coverage/dispatch', {
        method: 'POST',
        body: JSON.stringify({
          actor: State.gestorFilter !== 'todos' ? State.gestorFilter : 'Alejandro Coscolin',
          target_type: target.target_type,
          target_id: target.target_id,
          target_name: target.title,
          centro: target.centro,
          gestor: target.gestor,
          sociedad_req: target.sociedad_req,
          substitute_id: cand.id,
          substitute_name: cand.nombre,
          substitute_dni: cand.dni || '',
          match_score: cand.match_score,
          channel,
          sync_to_sap: syncToSap
        })
      });
      toast(`✅ Cobertura registrada (#${res.dispatch_id}): ${cand.nombre} → ${target.title} (${res.sap_sync_status})`, 'success');
      loadCoverageData();
    } catch (e) {
      toast(`Error registrando cobertura: ${e.message}`, 'error');
    }
  }

  // --------------------------------------------------------------------------
  // TAB 2: 💰 P&L VIVO Y RADAR DE FUGA DE MARGEN
  // --------------------------------------------------------------------------
  async function loadPnlData() {
    const body = document.getElementById('srev-suite-body');
    if (!State.apiOnline) {
      body.innerHTML = `<div class="srev-card"><h3>💰 P&amp;L Vivo requiere el Cerebro SQLite (:5010)</h3><p>Ejecuta <code>Iniciar_SIFU_Unified_Pro.bat</code> para activar el cruce financiero en tiempo real sobre CMH, Servicios SAP y Bajas IT.</p></div>`;
      return;
    }
    body.innerHTML = `<div class="srev-card" style="text-align:center; padding:40px;">⏳ Calculando P&amp;L vivo y fugas de margen...</div>`;
    try {
      const data = await apiFetch(`/api/v2/pnl/live?gestor=${encodeURIComponent(State.gestorFilter)}&territorio=${encodeURIComponent(State.territorioFilter)}`);
      State.pnlData = data;
      renderPnlView(body, data);
    } catch (e) {
      body.innerHTML = `<div class="srev-card">Error cargando P&amp;L: ${esc(e.message)}</div>`;
    }
  }

  function fmtEur(n) {
    return Number(n || 0).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
  }

  function renderPnlView(body, data) {
    const s = data.summary;
    const cfg = data.config;
    const marginColor = s.margen_neto_pct >= s.objetivo_pct ? '#15803d' : (s.margen_neto_pct >= 10 ? '#d97706' : '#dc2626');

    body.innerHTML = `
      <div class="srev-kpi-grid">
        <div class="srev-kpi-card">
          <div class="srev-kpi-label">Facturación Mensual Est.</div>
          <div class="srev-kpi-val">${fmtEur(s.facturacion_estimada)}</div>
          <div class="srev-kpi-sub">${s.horas_contrato.toLocaleString('es-ES')} h contrato (${s.workers_analizados} op)</div>
        </div>
        <div class="srev-kpi-card">
          <div class="srev-kpi-label">Fuga Horas Extra No Fact.</div>
          <div class="srev-kpi-val" style="color:#d97706;">-${fmtEur(s.fuga_horas_extra_eur)}</div>
          <div class="srev-kpi-sub">${s.horas_extra_no_facturadas} h extra/comp detectadas</div>
        </div>
        <div class="srev-kpi-card">
          <div class="srev-kpi-label">Riesgo Penalización SLA</div>
          <div class="srev-kpi-val" style="color:#dc2626;">-${fmtEur(s.riesgo_penalizacion_sla_eur)}</div>
          <div class="srev-kpi-sub">${s.servicios_descubiertos} servicios descubiertos</div>
        </div>
        <div class="srev-kpi-card">
          <div class="srev-kpi-label">Coste Absentismo IT</div>
          <div class="srev-kpi-val" style="color:#7c3aed;">-${fmtEur(s.coste_absentismo_it_eur)}</div>
          <div class="srev-kpi-sub">${s.bajas_it} bajas IT activas</div>
        </div>
        <div class="srev-kpi-card" style="border-top:4px solid ${marginColor};">
          <div class="srev-kpi-label">Margen Neto Vivo</div>
          <div class="srev-kpi-val" style="color:${marginColor};">${s.margen_neto_pct}%</div>
          <div class="srev-kpi-sub">${fmtEur(s.margen_neto_eur)} (Objetivo: ${s.objetivo_pct}%)</div>
        </div>
      </div>

      <div class="srev-card">
        <div class="srev-card-header">
          <h3>🎛️ Simulador de Tarifas y Penalizaciones (Persistente en SQLite)</h3>
          <button class="srev-btn srev-btn-primary" onclick="SifuRevolutionSuite.savePnlConfig()">💾 Recalcular y Guardar</button>
        </div>
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(170px, 1fr)); gap:12px;">
          <label style="font-size:11.5px; font-weight:700;">Tarifa Venta (€/h)<input id="pnl-tarifa" type="number" step="0.1" value="${cfg.tarifa_venta_hora}" style="width:100%; padding:7px; margin-top:4px; border:1px solid #cbd5e1; border-radius:7px;"></label>
          <label style="font-size:11.5px; font-weight:700;">Coste SIFU P1 (€/h)<input id="pnl-p1" type="number" step="0.1" value="${cfg.coste_hora_sifu_p1}" style="width:100%; padding:7px; margin-top:4px; border:1px solid #cbd5e1; border-radius:7px;"></label>
          <label style="font-size:11.5px; font-weight:700;">Coste EPID P2 (€/h)<input id="pnl-p2" type="number" step="0.1" value="${cfg.coste_hora_epid_p2}" style="width:100%; padding:7px; margin-top:4px; border:1px solid #cbd5e1; border-radius:7px;"></label>
          <label style="font-size:11.5px; font-weight:700;">Penalización SLA (€/día)<input id="pnl-sla" type="number" step="5" value="${cfg.penalizacion_sla_descubierto_dia}" style="width:100%; padding:7px; margin-top:4px; border:1px solid #cbd5e1; border-radius:7px;"></label>
          <label style="font-size:11.5px; font-weight:700;">Objetivo Margen (%)<input id="pnl-obj" type="number" step="0.5" value="${cfg.margen_objetivo_pct}" style="width:100%; padding:7px; margin-top:4px; border:1px solid #cbd5e1; border-radius:7px;"></label>
        </div>
      </div>

      <div class="srev-two-col">
        <div class="srev-card">
          <div class="srev-card-header"><h3>👥 Rentabilidad por Gestor</h3></div>
          <div class="srev-table-wrap">
            <table class="srev-table">
              <thead><tr><th>Gestor</th><th>Op.</th><th>Descub.</th><th>Facturación</th><th>Fuga+SLA</th><th>Margen %</th></tr></thead>
              <tbody>
                ${data.by_gestor.map(g => `
                  <tr>
                    <td><strong>${esc(g.name)}</strong></td>
                    <td>${g.workers}</td>
                    <td>${g.descubiertos > 0 ? `<span class="srev-badge critical">${g.descubiertos}</span>` : '0'}</td>
                    <td>${fmtEur(g.facturacion)}</td>
                    <td style="color:#dc2626; font-weight:700;">-${fmtEur(g.fuga_total)}</td>
                    <td><span class="srev-badge ${g.margen_pct >= cfg.margen_objetivo_pct ? 'ok' : (g.margen_pct >= 10 ? 'warning' : 'critical')}">${g.margen_pct}%</span></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>

        <div class="srev-card">
          <div class="srev-card-header"><h3>🔥 Top Centros con Fuga de Margen / SLA</h3></div>
          <div class="srev-table-wrap" style="max-height:52vh; overflow-y:auto;">
            <table class="srev-table">
              <thead><tr><th>Centro / Servicio</th><th>Gestor</th><th>H. Extra</th><th>Riesgo SLA</th><th>Fuga Total</th></tr></thead>
              <tbody>
                ${data.centros_fuga.map(c => `
                  <tr>
                    <td><strong>${esc(c.name)}</strong></td>
                    <td>${esc(c.gestor)}</td>
                    <td>${c.horas_extra}h</td>
                    <td>${fmtEur(c.riesgo_sla)}</td>
                    <td style="color:#dc2626; font-weight:800;">-${fmtEur(c.fuga_total)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  async function savePnlConfig() {
    try {
      await apiFetch('/api/v2/pnl/config', {
        method: 'POST',
        body: JSON.stringify({
          tarifa_venta_hora: Number(document.getElementById('pnl-tarifa').value),
          coste_hora_sifu_p1: Number(document.getElementById('pnl-p1').value),
          coste_hora_epid_p2: Number(document.getElementById('pnl-p2').value),
          penalizacion_sla_descubierto_dia: Number(document.getElementById('pnl-sla').value),
          margen_objetivo_pct: Number(document.getElementById('pnl-obj').value)
        })
      });
      toast('💰 Parámetros P&L guardados en SQLite y recalculados.', 'success');
      loadPnlData();
    } catch (e) {
      toast(`Error guardando tarifas: ${e.message}`, 'error');
    }
  }

  // --------------------------------------------------------------------------
  // TAB 3: 🎯 RADAR PREDICTIVO DE ABSENTISMO Y RIESGO SLA
  // --------------------------------------------------------------------------
  async function loadRadarData() {
    const body = document.getElementById('srev-suite-body');
    if (!State.apiOnline) {
      body.innerHTML = `<div class="srev-card"><h3>🎯 Radar Predictivo requiere el Cerebro SQLite (:5010)</h3><p>Ejecuta <code>Iniciar_SIFU_Unified_Pro.bat</code> para activar el análisis estadístico NumPy en vivo.</p></div>`;
      return;
    }
    body.innerHTML = `<div class="srev-card" style="text-align:center; padding:40px;">⏳ Ejecutando modelo estadístico NumPy sobre servicios y plantilla...</div>`;
    try {
      const data = await apiFetch(`/api/v2/predictive/radar?gestor=${encodeURIComponent(State.gestorFilter)}`);
      State.radarData = data;
      const m = data.metrics;
      body.innerHTML = `
        <div class="srev-kpi-grid">
          <div class="srev-kpi-card"><div class="srev-kpi-label">Servicios en Riesgo SLA</div><div class="srev-kpi-val" style="color:#dc2626;">${m.servicios_en_riesgo}</div><div class="srev-kpi-sub">${m.servicios_criticos} en nivel CRÍTICO</div></div>
          <div class="srev-kpi-card"><div class="srev-kpi-label">Operarios Riesgo Burnout</div><div class="srev-kpi-val" style="color:#d97706;">${m.operarios_riesgo_burnout}</div><div class="srev-kpi-sub">Sobrecarga &gt; 15h o Z-Score &gt; 1.3</div></div>
          <div class="srev-kpi-card"><div class="srev-kpi-label">Desviación Horaria Media</div><div class="srev-kpi-val">${m.desviacion_media_horas} h</div><div class="srev-kpi-sub">Std Dev NumPy: ±${m.desviacion_std_horas} h</div></div>
        </div>

        <div class="srev-two-col">
          <div class="srev-card">
            <div class="srev-card-header"><h3>🛡️ Contract &amp; SLA Guardian (Top Riesgo)</h3></div>
            <div class="srev-table-wrap" style="max-height:54vh; overflow-y:auto;">
              <table class="srev-table">
                <thead><tr><th>Servicio</th><th>Gestor</th><th>Score</th><th>Factores</th><th>Acción</th></tr></thead>
                <tbody>
                  ${data.risk_services.map(r => `
                    <tr>
                      <td><strong>${esc(r.servicio)}</strong><br><small style="color:#64748b;">${esc(r.id_proyecto)}</small></td>
                      <td>${esc(r.gestor)}</td>
                      <td><span class="srev-badge ${r.risk_level === 'CRÍTICO' ? 'critical' : 'warning'}">${r.risk_score}/100</span></td>
                      <td style="font-size:11.5px;">${r.factors.map(f => `• ${esc(f)}`).join('<br>')}</td>
                      <td><button class="srev-btn srev-btn-primary" onclick="SifuRevolutionSuite.openSuite('coverage'); setTimeout(() => SifuRevolutionSuite.selectTarget('${esc(r.id_proyecto)}'), 350)">⚡ Cubrir</button></td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>

          <div class="srev-card">
            <div class="srev-card-header"><h3>🔥 Alerta Temprana de Sobrecarga / Burnout</h3></div>
            <div class="srev-table-wrap" style="max-height:54vh; overflow-y:auto;">
              <table class="srev-table">
                <thead><tr><th>Operario</th><th>Gestor</th><th>Exceso</th><th>Z-Score</th><th>Riesgo IT</th></tr></thead>
                <tbody>
                  ${data.burnout_workers.length === 0
                    ? '<tr><td colspan="5" style="text-align:center; color:#15803d;">✅ Sin sobrecargas críticas detectadas.</td></tr>'
                    : data.burnout_workers.map(w => `
                      <tr>
                        <td><strong>${esc(w.nombre)}</strong><br><small style="color:#64748b;">${esc(w.centro)}</small></td>
                        <td>${esc(w.gestor)}</td>
                        <td style="color:#dc2626; font-weight:800;">+${w.exceso_horas}h</td>
                        <td>${w.z_score}σ</td>
                        <td><span class="srev-badge warning">${w.riesgo_absentismo_pct}%</span></td>
                      </tr>
                    `).join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `;
    } catch (e) {
      body.innerHTML = `<div class="srev-card">Error en Radar Predictivo: ${esc(e.message)}</div>`;
    }
  }

  // --------------------------------------------------------------------------
  // TAB 4: 🤖 COPILOTO AGÉNTICO SIFU v3.0 (0 TOKENS · 100% GRATUITO · ACCIONABLE)
  // --------------------------------------------------------------------------
  const _copilotTablesCache = {};
  let _copilotSpeechRec = null;
  let _copilotVoiceOut = false;

  function renderMarkdownLite(md) {
    return esc(md || '')
      .replace(/^### (.+)$/gm, '<div style="font-size:15.5px; font-weight:800; color:#004b93; margin:0 0 6px;">$1</div>')
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.+?)\*/g, '<em>$1</em>')
      .replace(/`([^`]+)`/g, '<code style="background:#f1f5f9; padding:1px 5px; border-radius:4px; font-family:monospace; color:#0f172a;">$1</code>')
      .replace(/^- (.+)$/gm, '<div style="margin:2px 0 2px 8px;">• $1</div>')
      .replace(/\n/g, '<br>');
  }

  function exportCopilotMessageExcel(msgIdx) {
    const m = State.chatMessages[msgIdx];
    if (!m) return;
    let headers = [];
    let rows = [];
    let sheetName = 'SIFU_Informe';

    if (m.table && Array.isArray(m.table.rows)) {
      headers = m.table.columns;
      rows = m.table.rows;
      sheetName = (m.table.title || 'Tabla_SIFU').slice(0, 28);
    } else if (Array.isArray(m.cards) && m.cards.length) {
      headers = ['ID', 'Nombre', 'DNI', 'Estado / Match', 'Sociedad', 'Centro / Servicio', 'Gestor', 'Teléfono', 'Detalle'];
      rows = m.cards.map(c => [c.id, c.title, c.dni, c.badge, c.sociedad, c.centro, c.gestor, c.telefono || '', c.subtitle || '']);
      sheetName = 'Operarios_SIFU';
    } else {
      headers = ['Fecha', 'Contenido'];
      rows = [[new Date().toLocaleString('es-ES'), (m.draft_email ? m.draft_email.body : m.text) || '']];
    }

    const fileBase = `${sheetName.replace(/[^a-zA-Z0-9_-]/g, '_')}_${new Date().toISOString().slice(0, 10)}`;
    if (window.XLSX && window.XLSX.utils) {
      const ws = window.XLSX.utils.aoa_to_sheet([headers, ...rows]);
      ws['!cols'] = headers.map(() => ({ wch: 22 }));
      const wb = window.XLSX.utils.book_new();
      window.XLSX.utils.book_append_sheet(wb, ws, sheetName.replace(/[:\\/?*\[\]]/g, '_'));
      window.XLSX.writeFile(wb, `${fileBase}.xlsx`);
      toast(`📊 Excel descargado: ${fileBase}.xlsx`, 'success');
    } else {
      const csvRows = [headers.join(';')].concat(rows.map(r => r.map(v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`).join(';')));
      const blob = new Blob(['\uFEFF' + csvRows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${fileBase}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      toast(`📥 CSV descargado: ${fileBase}.csv`, 'success');
    }
  }

  function exportCopilotMessagePDF(msgIdx) {
    const el = document.getElementById(`srev-bot-msg-${msgIdx}`);
    if (!el) return;
    const fileName = `SIFU_Informe_Operativo_${new Date().toISOString().slice(0, 10)}.pdf`;

    // Clonar limpio sin botones de acción para un PDF ejecutivo impecable
    const wrapper = document.createElement('div');
    wrapper.style.cssText = 'padding:18px; font-family:Outfit,Arial,sans-serif; color:#0f172a; background:#fff;';
    wrapper.innerHTML = `
      <div style="border-bottom:2px solid #004b93; padding-bottom:8px; margin-bottom:14px; display:flex; justify-content:space-between; align-items:center;">
        <div>
          <div style="font-size:16px; font-weight:900; color:#004b93;">GRUPO SIFU · INFORME OPERATIVO</div>
          <div style="font-size:11px; color:#64748b;">Delegación Barcelona (0801) &amp; Girona (1701) · Gestor: ${esc(State.gestorFilter)}</div>
        </div>
        <div style="font-size:11px; color:#475569;">${new Date().toLocaleString('es-ES')}</div>
      </div>
    `;
    const clone = el.cloneNode(true);
    clone.querySelectorAll('.srev-msg-export-bar, .srev-followup-row, button').forEach(n => n.remove());
    wrapper.appendChild(clone);

    if (typeof window.html2pdf === 'function') {
      toast('📄 Generando PDF ejecutivo...', 'info');
      window.html2pdf().set({
        margin: 8,
        filename: fileName,
        image: { type: 'jpeg', quality: 0.95 },
        html2canvas: { scale: 2, useCORS: true },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'landscape' }
      }).from(wrapper).save();
    } else {
      const w = window.open('', '_blank');
      if (w) {
        w.document.write(`<html><head><title>${fileName}</title></head><body>${wrapper.innerHTML}<script>window.print();<\/script></body></html>`);
        w.document.close();
      }
    }
  }

  function toggleCopilotSidebar() {
    const layout = document.getElementById('srev-copilot-layout');
    if (!layout) return;
    if (window.innerWidth <= 960) layout.classList.toggle('mobile-sidebar-show');
    else layout.classList.toggle('sidebar-hidden');
  }

  function exportCopilotTableCSV(tableId) {
    const tbl = _copilotTablesCache[tableId];
    if (!tbl) return;
    const csvRows = [tbl.columns.join(';')].concat(
      tbl.rows.map(r => r.map(v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`).join(';'))
    );
    const blob = new Blob(['\uFEFF' + csvRows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(tbl.title || 'SIFU_Export').replace(/[^a-zA-Z0-9_-]/g, '_')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast('📥 Tabla exportada a Excel/CSV con éxito.', 'success');
  }

  function renderBotMessageRich(m, msgIdx) {
    const hasExportable = (Array.isArray(m.cards) && m.cards.length) || (m.table && Array.isArray(m.table.rows)) || m.draft_email;
    let html = hasExportable ? `
      <div class="srev-msg-export-bar">
        <button class="srev-btn srev-btn-wa" style="padding:4px 10px; font-size:11px;" onclick="SifuRevolutionSuite.exportCopilotMessageExcel(${msgIdx})">📊 Descargar Excel (.xlsx)</button>
        <button class="srev-btn srev-btn-primary" style="padding:4px 10px; font-size:11px;" onclick="SifuRevolutionSuite.exportCopilotMessagePDF(${msgIdx})">📄 Descargar PDF</button>
      </div>
    ` : '';
    html += `<div>${renderMarkdownLite(m.text)}</div>`;

    if (Array.isArray(m.cards) && m.cards.length) {
      html += `<div class="srev-msg-card-grid">` + m.cards.map((c, ci) => `
        <div class="srev-inline-card ${c.severity || ''}">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
            <strong style="font-size:13px; color:#0f172a;">#${ci + 1} ${esc(c.title)}</strong>
            <span class="srev-badge ${c.severity || 'info'}">${esc(c.badge || '')}</span>
          </div>
          <div style="font-size:11.5px; color:#475569;">${esc(c.subtitle || '')}</div>
          <div style="display:flex; gap:5px; flex-wrap:wrap; margin-top:4px;">
            ${c.tel_href ? `<a class="srev-btn srev-btn-ghost" style="padding:4px 8px; font-size:11px;" href="${esc(c.tel_href)}">📞 ${esc(c.telefono)}</a>` : ''}
            ${c.whatsapp_url ? `<a class="srev-btn srev-btn-wa" style="padding:4px 8px; font-size:11px;" href="${esc(c.whatsapp_url)}" target="_blank" rel="noopener">📲 WhatsApp</a>` : ''}
            ${c.can_find_sub ? `<button class="srev-btn srev-btn-primary" style="padding:4px 8px; font-size:11px;" onclick="SifuRevolutionSuite.askPreset('Suplente para ${esc(c.title)}')">⚡ Buscar Suplente</button>` : ''}
          </div>
        </div>
      `).join('') + `</div>`;
    }

    if (m.table && Array.isArray(m.table.rows)) {
      const tid = `tbl_${msgIdx}`;
      _copilotTablesCache[tid] = m.table;
      html += `
        <div style="margin-top:12px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
            <span style="font-size:11.5px; font-weight:800; color:#475569;">${m.table.rows.length} registros reales</span>
            <button class="srev-btn srev-btn-primary" style="padding:4px 10px; font-size:11px;" onclick="SifuRevolutionSuite.exportCopilotTableCSV('${tid}')">📥 Exportar Excel/CSV</button>
          </div>
          <div class="srev-table-wrap" style="max-height:290px; overflow-y:auto; border:1px solid #e2e8f0; border-radius:8px;">
            <table class="srev-table">
              <thead><tr>${m.table.columns.map(col => `<th>${esc(col)}</th>`).join('')}</tr></thead>
              <tbody>${m.table.rows.map(row => `<tr>${row.map(cell => `<td>${esc(cell)}</td>`).join('')}</tr>`).join('')}</tbody>
            </table>
          </div>
        </div>
      `;
    }

    if (m.draft_email) {
      const draftId = `draft_${msgIdx}`;
      _copilotTablesCache[draftId] = m.draft_email;
      html += `
        <div style="margin-top:12px;">
          <pre class="srev-briefing-pre" style="max-height:240px; font-size:11.5px;">${esc(m.draft_email.body)}</pre>
          <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:8px;">
            <button class="srev-btn srev-btn-primary" onclick="SifuRevolutionSuite.copyCopilotDraft('${draftId}')">📋 Copiar Texto</button>
            <a class="srev-btn srev-btn-ghost" href="${esc(m.draft_email.mailto_url)}">📧 Abrir en Email</a>
            <a class="srev-btn srev-btn-wa" href="${esc(m.draft_email.whatsapp_url)}" target="_blank" rel="noopener">📲 Enviar WhatsApp</a>
          </div>
        </div>
      `;
    }

    if (Array.isArray(m.followups) && m.followups.length) {
      html += `<div class="srev-followup-row">` + m.followups.map(f =>
        `<button class="srev-btn srev-btn-ghost" style="padding:4px 9px; font-size:11px;" onclick="SifuRevolutionSuite.askPreset('${esc(f)}')">✨ ${esc(f)}</button>`
      ).join('') + `</div>`;
    }

    if (m.mode) {
      html += `<div style="font-size:10.5px; color:#64748b; margin-top:6px; text-align:right;">${esc(m.mode)}</div>`;
    }
    return html;
  }

  function copyCopilotDraft(draftId) {
    const d = _copilotTablesCache[draftId];
    if (!d) return;
    navigator.clipboard.writeText(d.body).then(() => toast('📋 Texto copiado al portapapeles.', 'success'));
  }

  function toggleVoiceInput() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      toast('Tu navegador no soporta dictado por voz (usa Chrome o Edge).', 'warning');
      return;
    }
    const btn = document.getElementById('srev-mic-btn');
    if (_copilotSpeechRec) {
      _copilotSpeechRec.stop();
      _copilotSpeechRec = null;
      if (btn) btn.classList.remove('recording');
      return;
    }
    const rec = new SR();
    rec.lang = 'es-ES';
    rec.interimResults = false;
    rec.onresult = (ev) => {
      const transcript = ev.results[0][0].transcript;
      const inp = document.getElementById('srev-chat-input');
      if (inp) {
        inp.value = transcript;
        sendCopilotMessage();
      }
    };
    rec.onend = () => {
      _copilotSpeechRec = null;
      if (btn) btn.classList.remove('recording');
    };
    _copilotSpeechRec = rec;
    if (btn) btn.classList.add('recording');
    rec.start();
    toast('🎙️ Escuchando en español... dime qué necesitas.', 'info');
  }

  function handleCopilotFileUpload(ev) {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result || '');
      sendCopilotMessage(`Analiza el archivo adjunto: ${file.name}`, content);
    };
    reader.readAsText(file);
    ev.target.value = '';
  }

  let _copilotActiveCard = 'vacaciones'; // 'no_fichados' | 'vacaciones' | 'bajas' | 'contratos'
  let _copilotLiveKpis = null;

  async function refreshCopilotLiveKpis() {
    if (!State.apiOnline) {
      await ensureLocalDatasetsLoaded();
      populateManagersDropdown();
      const snap = computeLocalLiveSnapshot(State.gestorFilter);
      _copilotLiveKpis = snap.kpis;
      const grid = document.getElementById('srev-clean-kpi-grid');
      if (grid) grid.innerHTML = buildCleanKpiCardsHtml();
      return;
    }
    try {
      const [vac, unc, rad] = await Promise.all([
        apiFetch(`/api/v2/vacaciones/pendientes?gestor=${encodeURIComponent(State.gestorFilter)}`, { timeout: 4000 }),
        apiFetch(`/api/v2/coverage/uncovered?gestor=${encodeURIComponent(State.gestorFilter)}`, { timeout: 4000 }),
        apiFetch(`/api/v2/predictive/radar?gestor=${encodeURIComponent(State.gestorFilter)}`, { timeout: 4000 })
      ]);
      const contratosCount = (rad.metrics && typeof rad.metrics.contratos_a_vencer === 'number')
        ? rad.metrics.contratos_a_vencer
        : (rad.risk_services || []).filter(r => r.estado === 'FIN_CONTRATO').length;
      _copilotLiveKpis = {
        vac: vac.kpis,
        ho_ts: vac.ho_timestamp,
        no_fichados: unc.no_fichados_hoy,
        bajas: unc.bajas_sin_suplente,
        contratos: contratosCount
      };
      const grid = document.getElementById('srev-clean-kpi-grid');
      if (grid) grid.innerHTML = buildCleanKpiCardsHtml();
    } catch (e) {}
  }

  function buildCleanKpiCardsHtml() {
    const k = _copilotLiveKpis;
    return `
      <button type="button" class="srev-clean-kpi k-red ${_copilotActiveCard === 'no_fichados' ? 'active' : ''}" onclick="SifuRevolutionSuite.selectCleanCard('no_fichados', '¿Quién no ha fichado hoy?')">
        <div class="k-top"><span>🚨 NO FICHADOS HOY</span><span class="k-arrow">Ver →</span></div>
        <div class="k-num">${k ? k.no_fichados : '—'}</div>
        <div class="k-sub">Operarios con turno sin fichaje CTI/App</div>
      </button>
      <button type="button" class="srev-clean-kpi k-amber ${_copilotActiveCard === 'vacaciones' ? 'active' : ''}" onclick="SifuRevolutionSuite.selectCleanCard('vacaciones', '¿Cuántas vacaciones pendientes sin asignar hay en HO?')">
        <div class="k-top"><span>🏖️ VACACIONES SIN ASIGNAR HO</span><span class="k-arrow">Ver →</span></div>
        <div class="k-num">${k && k.vac ? `${k.vac.dias_pendientes_sin_baja} d` : '—'}</div>
        <div class="k-sub">${k && k.vac ? `${k.vac.op_con_pendientes_sin_baja} operarios sin baja (${k.vac.op_con_cero_imputados_sin_baja} con 0d)` : 'Cuadrado 100% con SAP HO'}</div>
      </button>
      <button type="button" class="srev-clean-kpi k-blue ${_copilotActiveCard === 'bajas' ? 'active' : ''}" onclick="SifuRevolutionSuite.selectCleanCard('bajas', '¿Qué bajas IT están sin suplente?')">
        <div class="k-top"><span>🩺 BAJAS IT SIN SUPLENTE</span><span class="k-arrow">Ver →</span></div>
        <div class="k-num">${k ? k.bajas : '—'}</div>
        <div class="k-sub">Pulsa para ver y buscar suplente en 1 clic</div>
      </button>
      <button type="button" class="srev-clean-kpi k-purple ${_copilotActiveCard === 'contratos' ? 'active' : ''}" onclick="SifuRevolutionSuite.selectCleanCard('contratos', 'Contratos que vencen pronto')">
        <div class="k-top"><span>📅 CONTRATOS A VENCER</span><span class="k-arrow">Ver →</span></div>
        <div class="k-num">${k ? k.contratos : '—'}</div>
        <div class="k-sub">Temporales próximos a fin de contrato</div>
      </button>
    `;
  }

  function selectCleanCard(cardKey, promptText) {
    _copilotActiveCard = cardKey;
    // Mostrar siempre el resultado limpio arriba (sin apilar 20 mensajes viejos)
    State.chatMessages = [State.chatMessages[0]];
    askPreset(promptText);
  }

  function renderCopilotView(body) {
    const lastBotIdx = (() => {
      for (let i = State.chatMessages.length - 1; i >= 1; i--) {
        if (State.chatMessages[i].role === 'bot') return i;
      }
      return -1;
    })();

    body.innerHTML = `
      <div class="srev-clean-shell">
        <!-- 1. CUATRO NÚMEROS CLAROS (HAZ CLIC EN CUALQUIERA) -->
        <div class="srev-clean-kpi-grid" id="srev-clean-kpi-grid">
          ${buildCleanKpiCardsHtml()}
        </div>

        <!-- 2. UNA SOLA BARRA DE CONSULTA DIRECTA -->
        <div class="srev-clean-search-bar">
          <span style="font-size:17px;">🔍</span>
          <input id="srev-chat-input" type="text" placeholder="Escribe lo que necesites: un nombre, 'Indra', 'vacaciones', 'suplente para el 1', 'compara gestores', 'horas libres P1'..." onkeydown="if(event.key==='Enter') SifuRevolutionSuite.sendCopilotMessage()">
          <input type="file" id="srev-copilot-file" accept=".txt,.csv,.log,.eml" style="display:none;" onchange="SifuRevolutionSuite.handleCopilotFileUpload(event)">
          <button type="button" class="srev-mic-btn" title="Adjuntar correo o CSV" onclick="document.getElementById('srev-copilot-file').click()">📎</button>
          <button type="button" id="srev-mic-btn" class="srev-mic-btn" title="Dictar por voz" onclick="SifuRevolutionSuite.toggleVoiceInput()">🎤</button>
          <button type="button" class="srev-pro-exec-btn" onclick="SifuRevolutionSuite.sendCopilotMessage()">Consultar</button>
        </div>

        <!-- 3. RESULTADO PRINCIPAL ARRIBA Y A PANTALLA COMPLETA -->
        <div class="srev-clean-result-box" id="srev-chat-messages">
          ${lastBotIdx >= 0 ? `
            <div class="srev-msg bot" id="srev-bot-msg-${lastBotIdx}">
              ${renderBotMessageRich(State.chatMessages[lastBotIdx], lastBotIdx)}
            </div>
          ` : `
            <div class="srev-clean-empty">
              <div style="font-size:15px; font-weight:800; color:#0f172a; margin-bottom:6px;">Pulsa cualquiera de las 4 tarjetas de arriba para ver el detalle inmediato</div>
              <div style="font-size:12.5px; color:#64748b;">Todos los datos están cuadrados al 100% con SAP HO y listos para descargar en Excel (.xlsx) o PDF.</div>
            </div>
          `}
        </div>
      </div>
    `;

    refreshCopilotLiveKpis().then(() => {
      // Auto-cargar Vacaciones Sin Asignar HO la primera vez para que nunca salga vacío (tanto en :5010 como en web)
      if (lastBotIdx < 0 && !State._autoLoadedClean) {
        State._autoLoadedClean = true;
        selectCleanCard('vacaciones', '¿Cuántas vacaciones pendientes sin asignar hay en HO?');
      }
    });
  }

  function toggleVoiceOut(enabled) {
    _copilotVoiceOut = Boolean(enabled);
  }

  function clearCopilotChat() {
    State.chatMessages = [{
      role: 'bot',
      text: '### ⚡ Copiloto Operativo SIFU v3.0 listo (0 Tokens · 100% Gratuito)\nElige una habilidad a la izquierda, escríbeme un nombre/cliente/DNI, pulsa **🎤** para hablar o **📎** para analizar un archivo.',
      followups: ['¿Quién no ha fichado hoy?', 'Contratos que vencen', '¿Quién tiene horas libres?', 'Comparativa de gestores']
    }];
    renderCopilotView(document.getElementById('srev-suite-body'));
  }

  function saveLlmConfig() {
    State.llmConfig = {
      provider: document.getElementById('srev-llm-prov')?.value || 'local',
      apiKey: (document.getElementById('srev-llm-key')?.value || State.llmConfig.apiKey || '').trim(),
      model: ''
    };
    try { localStorage.setItem('sifu_rev_llm_cfg', JSON.stringify(State.llmConfig)); } catch (e) {}
    toast('🤖 Motor del Copiloto actualizado.', 'success');
    renderActiveTab();
  }

  function askPreset(promptText) {
    const inp = document.getElementById('srev-chat-input');
    if (inp) inp.value = promptText;
    sendCopilotMessage();
  }

  async function sendCopilotMessage(overrideText = null, attachmentText = null) {
    const inp = document.getElementById('srev-chat-input');
    const text = (overrideText != null ? overrideText : (inp ? inp.value : '')).trim();
    if (!text) return;
    if (inp && overrideText == null) inp.value = '';

    State.chatMessages.push({ role: 'user', text });
    State.chatMessages.push({ role: 'bot', text: '⏳ Consultando SQLite en tiempo real (0 tokens)...' });
    renderCopilotView(document.getElementById('srev-suite-body'));

    let botMsg = { role: 'bot', text: '' };
    try {
      if (State.apiOnline) {
        const res = await apiFetch('/api/v2/copilot/chat', {
          method: 'POST',
          timeout: 25000,
          body: JSON.stringify({
            message: text,
            gestor: State.gestorFilter,
            provider: State.llmConfig.provider || 'local',
            api_key: State.llmConfig.apiKey || null,
            session_id: 'sifu_main_session',
            attachment_text: attachmentText
          })
        });
        botMsg = {
          role: 'bot',
          text: res.answer || '',
          cards: res.cards || null,
          table: res.table || null,
          draft_email: res.draft_email || null,
          followups: res.followups || null,
          mode: res.mode || '⚡ Motor Agéntico Local (0 Tokens · Gratis)'
        };
      } else {
        await ensureLocalDatasetsLoaded();
        botMsg = buildLocalCopilotResponse(text, State.gestorFilter);
      }
    } catch (e) {
      botMsg.text = `⚠️ Error consultando al Copiloto: ${e.message}`;
    }

    State.chatMessages[State.chatMessages.length - 1] = botMsg;
    renderCopilotView(document.getElementById('srev-suite-body'));

    if (_copilotVoiceOut && 'speechSynthesis' in window && botMsg.text) {
      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(botMsg.text.replace(/[#*`]/g, '').slice(0, 320));
        u.lang = 'es-ES';
        window.speechSynthesis.speak(u);
      } catch (e) {}
    }
  }

  // --------------------------------------------------------------------------
  // TAB 5: ☀️ MORNING BRIEFING 07:30
  // --------------------------------------------------------------------------
  async function loadBriefingData() {
    const body = document.getElementById('srev-suite-body');
    if (!State.apiOnline) {
      await ensureLocalDatasetsLoaded();
      const snap = computeLocalLiveSnapshot(State.gestorFilter);
      const gLabel = (!State.gestorFilter || State.gestorFilter === 'todos') ? 'Toda la Delegación' : State.gestorFilter;
      const nowStr = new Date().toLocaleString('es-ES');
      const report = [
        `☀️ PARTE OPERATIVO SIFU · ${gLabel} (${nowStr})`,
        `====================================================`,
        `🚨 No fichados hoy (CTI/App): ${snap.kpis.no_fichados}`,
        `🏖️ Vacaciones sin asignar HO: ${snap.kpis.vac.dias_pendientes_sin_baja} días (${snap.kpis.vac.op_con_pendientes_sin_baja} operarios sin baja)`,
        `🩺 Bajas IT sin suplente: ${snap.kpis.bajas}`,
        `📅 Contratos a vencer (≤ 60d): ${snap.kpis.contratos}`,
        ``,
        `Top No Fichados Hoy:`,
        ...(snap.noFichadosList.slice(0, 10).map(w => ` - ${w.nombre} (${w.servicio || w.cliente || 'Sin servicio'}) · ${w.gestor_corto || ''}`)),
        ``,
        `Top Bajas IT sin Suplente:`,
        ...(snap.bajasList.slice(0, 10).map(w => ` - ${w.nombre} (${w.proyecto_principal_nombre || w.nom_centro || 'Sin centro'}) · ${w.responsable_corto || ''}`))
      ].join('\n');
      const waUrl = `https://wa.me/?text=${encodeURIComponent(report)}`;
      const mailUrl = `mailto:?subject=${encodeURIComponent('Parte Operativo SIFU - ' + gLabel)}&body=${encodeURIComponent(report)}`;
      State.briefingData = { generated_at: nowStr, text_report: report, whatsapp_url: waUrl, mailto_url: mailUrl };
      body.innerHTML = `
        <div class="srev-card">
          <div class="srev-card-header">
            <h3>☀️ Parte del Día (Modo Web) · ${esc(nowStr)}</h3>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <button class="srev-btn srev-btn-primary" onclick="SifuRevolutionSuite.copyBriefing()">📋 Copiar Informe</button>
              <a class="srev-btn srev-btn-ghost" href="${esc(mailUrl)}">📧 Abrir en Email</a>
              <a class="srev-btn srev-btn-wa" href="${esc(waUrl)}" target="_blank" rel="noopener">📲 Enviar WhatsApp</a>
            </div>
          </div>
          <pre class="srev-briefing-pre">${esc(report)}</pre>
        </div>
      `;
      return;
    }
    body.innerHTML = `<div class="srev-card" style="text-align:center; padding:40px;">⏳ Compilando Morning Briefing ejecutivo...</div>`;
    try {
      const b = await apiFetch(`/api/v2/briefing/morning?gestor=${encodeURIComponent(State.gestorFilter)}&territorio=${encodeURIComponent(State.territorioFilter)}`);
      State.briefingData = b;
      const savedWebhook = localStorage.getItem('sifu_teams_webhook') || '';
      body.innerHTML = `
        <div class="srev-card">
          <div class="srev-card-header">
            <h3>☀️ Morning Briefing Operativo · ${esc(b.generated_at)}</h3>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <button class="srev-btn srev-btn-primary" onclick="SifuRevolutionSuite.copyBriefing()">📋 Copiar Informe</button>
              <a class="srev-btn srev-btn-ghost" href="${esc(b.mailto_url)}">📧 Abrir en Email</a>
              <a class="srev-btn srev-btn-wa" href="${esc(b.whatsapp_url)}" target="_blank" rel="noopener">📲 Enviar WhatsApp</a>
            </div>
          </div>
          <pre class="srev-briefing-pre">${esc(b.text_report)}</pre>

          <div style="margin-top:16px; padding-top:14px; border-top:1px solid #e2e8f0; display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
            <strong style="font-size:12.5px;">💬 Envío Automático a Microsoft Teams:</strong>
            <input id="srev-teams-webhook" type="url" value="${esc(savedWebhook)}" placeholder="Pega aquí la URL del Incoming Webhook de Teams..." style="flex:1; min-width:260px; padding:8px 12px; border:1px solid #cbd5e1; border-radius:8px; font-size:12.5px;">
            <button class="srev-btn srev-btn-teams" onclick="SifuRevolutionSuite.sendBriefingToTeams()">Enviar a Teams Ahora</button>
          </div>
        </div>
      `;
    } catch (e) {
      body.innerHTML = `<div class="srev-card">Error generando Briefing: ${esc(e.message)}</div>`;
    }
  }

  function copyBriefing() {
    if (!State.briefingData) return;
    navigator.clipboard.writeText(State.briefingData.text_report)
      .then(() => toast('📋 Morning Briefing copiado al portapapeles.', 'success'))
      .catch(() => toast('No se pudo copiar automáticamente.', 'warning'));
  }

  async function sendBriefingToTeams() {
    const url = (document.getElementById('srev-teams-webhook')?.value || '').trim();
    if (!url) {
      toast('Pega primero la URL del Webhook de Microsoft Teams.', 'warning');
      return;
    }
    try { localStorage.setItem('sifu_teams_webhook', url); } catch (e) {}
    try {
      await apiFetch('/api/v2/briefing/send-teams', {
        method: 'POST',
        body: JSON.stringify({ webhook_url: url, gestor: State.gestorFilter, territorio: State.territorioFilter })
      });
      toast('✅ Morning Briefing enviado al canal de Microsoft Teams.', 'success');
    } catch (e) {
      toast(`Error enviando a Teams: ${e.message}`, 'error');
    }
  }

  async function forceBrainSync() {
    if (!State.apiOnline) {
      await checkBrainHealth();
      if (!State.apiOnline) {
        toast('Cerebro SQLite :5010 no detectado. Ejecuta Iniciar_SIFU_Unified_Pro.bat.', 'warning');
        return;
      }
    }
    try {
      toast('🔄 Re-indexando JSONs reales en SQLite WAL...', 'info');
      const res = await apiFetch('/api/v2/sync', { method: 'POST', timeout: 15000 });
      await checkBrainHealth();
      toast(`✅ SQLite actualizado en ${res.elapsed_sec}s (${res.counts.workers} op · ${res.counts.services} srv).`, 'success');
    } catch (e) {
      toast(`Error sincronizando SQLite: ${e.message}`, 'error');
    }
  }

  // ==========================================================================
  // ATAJOS DE TECLADO GLOBALES (CTRL + K)
  // ==========================================================================
  function bindGlobalHotkeys() {
    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (State.cmdOpen) closeCmdPalette();
        else openCmdPalette();
      } else if (e.key === 'Escape') {
        if (State.cmdOpen) closeCmdPalette();
        else if (State.suiteOpen) closeSuite();
      }
    });
  }

  // Exponer API pública
  window.SifuRevolutionSuite = {
    openCmdPalette,
    closeCmdPalette,
    openSuite,
    closeSuite,
    switchTab,
    dispatchCoverage,
    selectTarget: selectCoverageTargetById,
    savePnlConfig,
    saveLlmConfig,
    askPreset,
    sendCopilotMessage,
    exportCopilotTableCSV,
    exportCopilotMessageExcel,
    exportCopilotMessagePDF,
    toggleCopilotSidebar,
    selectCleanCard,
    copyCopilotDraft,
    toggleVoiceInput,
    toggleVoiceOut,
    handleCopilotFileUpload,
    clearCopilotChat,
    copyBriefing,
    sendBriefingToTeams,
    forceBrainSync
  };

  function boot() {
    injectUI();
    bindGlobalHotkeys();
    if (!_isStaticHost) {
      checkBrainHealth();
      setInterval(() => {
        if (document.hidden) return;
        checkBrainHealth();
      }, 60000);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    setTimeout(boot, 250);
  }
})();
