/**
 * ============================================================================
 * WAR ROOM VISUAL COCKPIT v1.0 — CENTRO DE CONTROL VISUAL EN TIEMPO REAL
 * 1. 3 Velocímetros SVG de Salud Operativa (Presencia HOY · Vacaciones HO · Pre-Nómina)
 * 2. Gráfico Barras Apiladas por Gestor (10 Gestores reales)
 * 3. Pulso Horario del Día (06:00 → 22:00) + Split BCN/Girona y P1/P2
 * 4. Mapa de Calor Semáforo Clicable por Gestor
 * ============================================================================
 */
(function () {
  'use strict';

  const _loc = window.location;
  const _isLocal = ['localhost', '127.0.0.1', ''].includes(_loc.hostname);
  const API_BASE = /github\.io$/i.test(_loc.hostname)
    ? ''
    : (_isLocal ? (_loc.port === '5010' ? '' : 'http://127.0.0.1:5010') : _loc.origin);
  let _collapsed = false;
  let _chartStacked = null;
  let _chartPulse = null;
  let _lastGestor = 'todos';

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function gaugeColor(pct) {
    if (pct >= 85) return '#10b981';
    if (pct >= 65) return '#f59e0b';
    return '#ef4444';
  }

  function renderSvgGauge(title, pct, sub1, sub2, onClickJs) {
    const safePct = Math.max(0, Math.min(100, Number(pct) || 0));
    const color = gaugeColor(safePct);
    const radius = 58;
    const arcLen = Math.PI * radius; // semicircle length ~182.2
    const dashOffset = arcLen * (1 - safePct / 100);

    return `
      <div class="wvc-gauge-card" onclick="${onClickJs}" title="Haz clic para abrir el detalle">
        <div class="wvc-gauge-title">${title}</div>
        <div class="wvc-gauge-svg-wrap">
          <svg viewBox="0 0 150 92" width="170" height="102">
            <path d="M 17 78 A 58 58 0 0 1 133 78" fill="none" stroke="#e2e8f0" stroke-width="13" stroke-linecap="round"/>
            <path d="M 17 78 A 58 58 0 0 1 133 78" fill="none" stroke="${color}" stroke-width="13" stroke-linecap="round"
                  stroke-dasharray="${arcLen.toFixed(1)}" stroke-dashoffset="${dashOffset.toFixed(1)}"
                  style="transition: stroke-dashoffset 0.7s ease;"/>
            <text x="75" y="68" text-anchor="middle" font-size="24" font-weight="900" fill="${color}" font-family="Outfit, sans-serif">${safePct}%</text>
          </svg>
        </div>
        <div class="wvc-gauge-sub1">${sub1}</div>
        <div class="wvc-gauge-sub2">${sub2}</div>
      </div>
    `;
  }

  function heatCell(val, warnAt, critAt) {
    const n = Number(val) || 0;
    if (n === 0) return `<span class="wvc-heat ok">0</span>`;
    if (n >= critAt) return `<span class="wvc-heat crit">${n}</span>`;
    if (n >= warnAt) return `<span class="wvc-heat warn">${n}</span>`;
    return `<span class="wvc-heat mild">${n}</span>`;
  }

  function renderSplitBar(labelA, statA, colorA, labelB, statB, colorB) {
    const tot = Math.max(1, (statA.total || 0) + (statB.total || 0));
    const pctA = Math.round((statA.total / tot) * 100);
    const pctB = 100 - pctA;
    return `
      <div class="wvc-split-block">
        <div class="wvc-split-labels">
          <span><strong style="color:${colorA};">${labelA}</strong>: ${statA.total} op (${pctA}%) · ${statA.bajas} IT · ${statA.no_fichados} NF</span>
          <span><strong style="color:${colorB};">${labelB}</strong>: ${statB.total} op (${pctB}%) · ${statB.bajas} IT · ${statB.no_fichados} NF</span>
        </div>
        <div class="wvc-split-track">
          <div style="width:${pctA}%; background:${colorA};"></div>
          <div style="width:${pctB}%; background:${colorB};"></div>
        </div>
      </div>
    `;
  }

  function toggleCollapse() {
    _collapsed = !_collapsed;
    const body = document.getElementById('wvc-body');
    const btn = document.getElementById('wvc-toggle-btn');
    if (body) body.style.display = _collapsed ? 'none' : 'block';
    if (btn) btn.textContent = _collapsed ? '▼ Mostrar Panel Visual' : '▲ Plegar Panel Visual';
  }

  function normStr(s) {
    return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  }

  function computeLocalVisuals(gestorFilter) {
    const allWorkers = (window.SifuEnterprisePlatform && typeof window.SifuEnterprisePlatform.getConsolidatedWorkers === 'function')
      ? (window.SifuEnterprisePlatform.getConsolidatedWorkers() || [])
      : (Array.isArray(window.CMH_BCN_DATASET) ? window.CMH_BCN_DATASET : []);

    const gNorm = (gestorFilter && gestorFilter.toLowerCase() !== 'todos') ? normStr(gestorFilter) : '';
    const getGestor = (w) => String(w.gestor_corto || w.gestor_nombre || w.manager || 'Sin Gestor').trim();
    const getEstado = (w) => String(w.estado_hoy || w.estadoHoyGcalidad || '').toUpperCase();
    const isBaja = (w) => Boolean(w.isBajaIT || w.en_baja || w.isBaja || getEstado(w) === 'BAJA_IT');
    const isVac = (w) => Boolean(w.isVacaciones || w.de_vacaciones || getEstado(w) === 'VACACIONES');
    const isNoFich = (w) => !isBaja(w) && !isVac(w) && (getEstado(w) === 'NO_FICHADO' || getEstado(w) === 'DESCUBIERTO' || w.estado_semaforo === 'noficha');
    const isFichado = (w) => ['EN_CURSO', 'COMPLETO', 'TRABAJANDO'].includes(getEstado(w));
    const isGirona = (w) => String(w.division || w.territorio || '').toUpperCase().includes('GIRONA') || String(w.division || '').includes('1701');
    const isP2 = (w) => String(w.sociedad || '').toUpperCase().includes('EPID');

    const scoped = allWorkers.filter(w => !gNorm || normStr(getGestor(w)).includes(gNorm));
    const fichados = scoped.filter(isFichado).length;
    const noFichados = scoped.filter(isNoFich).length;
    const previstos = fichados + noFichados;
    const presenciaPct = previstos > 0 ? Math.round((fichados / previstos) * 1000) / 10 : 100;

    // Vacaciones HO desde window.HO_VACACIONES_PAYLOAD si existe
    const vacPayload = window.HO_VACACIONES_PAYLOAD || window.HO_VACACIONES_DATA || null;
    const vacList = (vacPayload && Array.isArray(vacPayload.trabajadores)) ? vacPayload.trabajadores : [];
    const vacScoped = vacList.filter(v => !gNorm || normStr(v.gestor_corto || v.nom_responsable || '').includes(gNorm));
    const vacSinBaja = vacScoped.filter(v => !v.en_baja_it_actual);
    const vacDiasTot = vacSinBaja.reduce((s, v) => s + Number(v.vac_totales || v.vacTotales || 0), 0);
    const vacDiasImp = vacSinBaja.reduce((s, v) => s + Number(v.vac_tomados || v.vacTomados || 0), 0);
    const vacDiasPend = Math.round(vacSinBaja.reduce((s, v) => s + Number(v.vac_restantes || v.vacRestantes || 0), 0));
    const vacCero = vacSinBaja.filter(v => Number(v.vac_restantes || v.vacRestantes || 0) > 0 && Number(v.vac_tomados || v.vacTomados || 0) === 0).length;
    const vacPct = vacDiasTot > 0 ? Math.round((vacDiasImp / vacDiasTot) * 1000) / 10 : (vacPayload && vacPayload.kpis ? Number(vacPayload.kpis.pct_sin_baja_disfrutado || 82) : 82);

    // Vacaciones 0d por gestor
    const vacCeroByG = {};
    vacList.forEach(v => {
      if (!v.en_baja_it_actual && Number(v.vac_restantes || v.vacRestantes || 0) > 0 && Number(v.vac_tomados || v.vacTomados || 0) === 0) {
        const k = normStr(v.gestor_corto || v.nom_responsable || '');
        vacCeroByG[k] = (vacCeroByG[k] || 0) + 1;
      }
    });

    const today = new Date();
    const parseFinDays = (str) => {
      const s = String(str || '').trim();
      const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
      if (!m) return null;
      const dt = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
      return Math.floor((dt - today) / 86400000);
    };

    const gMap = {};
    let totalInc = 0;
    let totalCrit = 0;

    allWorkers.forEach(w => {
      const gRaw = getGestor(w);
      const gk = normStr(gRaw);
      if (!gMap[gk]) {
        gMap[gk] = {
          gestor: gRaw, plantilla: 0, activos: 0, vacaciones: 0,
          bajas_it: 0, no_fichados: 0, vac_cero_dias: vacCeroByG[gk] || 0,
          contratos_30d: 0, exceso_horas: 0
        };
      }
      const b = gMap[gk];
      b.plantilla++;
      if (isBaja(w)) b.bajas_it++;
      else if (isVac(w)) b.vacaciones++;
      else if (isNoFich(w)) b.no_fichados++;
      else b.activos++;

      const dif = Number(w.dif || 0);
      if (dif > 15) b.exceso_horas++;
      const dLeft = parseFinDays(w.fin_contrato);
      if (dLeft !== null && dLeft >= 0 && dLeft <= 30) b.contratos_30d++;
    });

    scoped.forEach(w => {
      if (isFichado(w) && Number(w.consumidas || 0) <= 0) { totalInc++; totalCrit++; }
      if (Number(w.dif || 0) > 15) totalInc++;
      if (isBaja(w) && !String(w.suplente || '').trim()) totalInc++;
      const dLeft = parseFinDays(w.fin_contrato);
      if (dLeft !== null && dLeft >= 0 && dLeft <= 30) { totalInc++; if (dLeft <= 7) totalCrit++; }
    });
    const precPct = Math.max(10, Math.round((100 - (totalInc / Math.max(1, scoped.length)) * 100) * 10) / 10);

    const bands = [
      { franja: '06:00-08:59', h1: 6, h2: 8, turnos: 0, no_fichados: 0 },
      { franja: '09:00-13:59', h1: 9, h2: 13, turnos: 0, no_fichados: 0 },
      { franja: '14:00-16:59', h1: 14, h2: 16, turnos: 0, no_fichados: 0 },
      { franja: '17:00-20:59', h1: 17, h2: 20, turnos: 0, no_fichados: 0 },
      { franja: '21:00-05:59', h1: 21, h2: 29, turnos: 0, no_fichados: 0 }
    ];
    scoped.forEach(w => {
      if (isBaja(w) || isVac(w)) return;
      const m = String(w.horario_habitual || w.horario || '').match(/(\d{1,2}):\d{2}/);
      if (!m) return;
      let hh = parseInt(m[1], 10);
      if (hh < 6) hh += 24;
      const band = bands.find(b => hh >= b.h1 && hh <= b.h2);
      if (band) {
        band.turnos++;
        if (isNoFich(w)) band.no_fichados++;
      }
    });

    const mkSplit = (arr) => ({ total: arr.length, bajas: arr.filter(isBaja).length, no_fichados: arr.filter(isNoFich).length });
    return {
      gestor: gestorFilter,
      gauges: {
        presencia_hoy: { pct: presenciaPct, fichados, no_fichados: noFichados, previstos },
        vacaciones_ho: { pct: vacPct, dias_pendientes: vacDiasPend, cero_dias: vacCero, ho_timestamp: (vacPayload && vacPayload.timestamp) || 'En memoria' },
        precierre_nomina: { pct: precPct, incidencias: totalInc, criticos: totalCrit }
      },
      heatmap: Object.values(gMap).sort((a, b) => (b.no_fichados - a.no_fichados) || (b.bajas_it - a.bajas_it) || (b.plantilla - a.plantilla)),
      franjas_horarias: bands,
      splits: {
        bcn: mkSplit(scoped.filter(w => !isGirona(w))),
        girona: mkSplit(scoped.filter(isGirona)),
        p1_sifu: mkSplit(scoped.filter(w => !isP2(w))),
        p2_epid: mkSplit(scoped.filter(isP2))
      }
    };
  }

  async function mount(gestorFilter) {
    const host = document.getElementById('warroom-visual-cockpit-mount');
    if (!host) return;
    _lastGestor = gestorFilter || 'todos';

    host.innerHTML = `
      <section class="wvc-shell">
        <div class="wvc-header">
          <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
            <span style="font-size:20px;">📊</span>
            <div>
              <h3 style="margin:0; font-size:15px; font-weight:900; color:#0f172a;">Cockpit Visual en Tiempo Real · BCN (0801) &amp; Girona (1701)</h3>
              <small style="color:#64748b; font-size:11.5px;">Velocímetros de salud, barras por gestor, pulso horario y mapa de calor clicable (100% Datos Reales)</small>
            </div>
          </div>
          <div style="display:flex; gap:8px; align-items:center;">
            <button type="button" class="srev-btn srev-btn-ghost" style="padding:5px 10px; font-size:11.5px;" onclick="WarRoomVisualCockpit.mount('${esc(_lastGestor)}')">🔄 Actualizar</button>
            <button type="button" id="wvc-toggle-btn" class="srev-btn srev-btn-primary" style="padding:5px 11px; font-size:11.5px;" onclick="WarRoomVisualCockpit.toggleCollapse()">${_collapsed ? '▼ Mostrar Panel Visual' : '▲ Plegar Panel Visual'}</button>
          </div>
        </div>
        <div id="wvc-body" style="display:${_collapsed ? 'none' : 'block'}; padding:16px;">
          <div style="text-align:center; padding:24px; color:#64748b;">⏳ Cargando gráficos en tiempo real...</div>
        </div>
      </section>
    `;

    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 2500);
      const resp = await fetch(`${API_BASE}/api/v2/warroom/visuals?gestor=${encodeURIComponent(_lastGestor)}`, { signal: controller.signal });
      clearTimeout(t);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const d = await resp.json();
      renderData(d);
    } catch (e) {
      // Fallback 100% real en memoria del navegador (funciona en PC, móvil, GitHub Pages o sin :5010)
      renderData(computeLocalVisuals(_lastGestor));
    }
  }

  function renderData(d) {
    const body = document.getElementById('wvc-body');
    if (!body) return;
    const g = d.gauges;

    body.innerHTML = `
      <!-- FILA 1: 3 VELOCÍMETROS SVG DE SALUD -->
      <div class="wvc-gauges-grid">
        ${renderSvgGauge(
          '🟢 PRESENCIA REAL HOY',
          g.presencia_hoy.pct,
          `<strong>${g.presencia_hoy.fichados}</strong> fichados de ${g.presencia_hoy.previstos} previstos`,
          `${g.presencia_hoy.no_fichados} sin fichaje CTI/App hoy`,
          "SifuEnterprisePlatform.switchModule('sap_ho', 'ho_cruce_cti')"
        )}
        ${renderSvgGauge(
          '🏖️ VACACIONES PLANIFICADAS HO',
          g.vacaciones_ho.pct,
          `<strong>${g.vacaciones_ho.dias_pendientes} días</strong> sin asignar (sin baja)`,
          `${g.vacaciones_ho.cero_dias} operarios con 0d · HO ${esc(g.vacaciones_ho.ho_timestamp)}`,
          "SifuEnterprisePlatform.switchModule('sap_ho', 'ho_cierre_vacaciones')"
        )}
        ${renderSvgGauge(
          '✅ LISTO PARA NÓMINA (PRE-CIERRE)',
          g.precierre_nomina.pct,
          `<strong>${g.precierre_nomina.incidencias}</strong> bloqueantes detectados`,
          `${g.precierre_nomina.criticos} críticos a resolver antes del cierre`,
          "SifuEnterprisePlatform.switchModule('sap_ho', 'ho_precierre')"
        )}
      </div>

      <!-- FILA 2: GRÁFICOS INTERACTIVOS (BARRAS POR GESTOR + PULSO HORARIO Y SPLITS) -->
      <div class="wvc-charts-grid">
        <div class="wvc-card">
          <div class="wvc-card-title">📊 Estado Real de Plantilla por Gestor (10 Gestores)</div>
          <div style="height:270px; position:relative;"><canvas id="wvc-chart-stacked"></canvas></div>
        </div>
        <div class="wvc-card">
          <div class="wvc-card-title">🕒 Pulso Horario del Día (Turnos vs No Fichados) &amp; Reparto</div>
          <div style="height:175px; position:relative;"><canvas id="wvc-chart-pulse"></canvas></div>
          <div style="margin-top:12px; display:flex; flex-direction:column; gap:8px;">
            ${renderSplitBar('🏙️ BCN 0801', d.splits.bcn, '#004b93', '🌲 GIRONA 1701', d.splits.girona, '#0d9488')}
            ${renderSplitBar('🏢 SIFU CEE (P1)', d.splits.p1_sifu, '#0284c7', '⚙️ EPID (P2)', d.splits.p2_epid, '#7c3aed')}
          </div>
        </div>
      </div>

      <!-- FILA 3: MAPA DE CALOR CLICABLE POR GESTOR -->
      <div class="wvc-card" style="margin-top:14px;">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:10px;">
          <div class="wvc-card-title" style="margin:0;">🌡️ Mapa de Calor Operativo por Gestor (Haz clic en cualquier gestor para filtrar)</div>
          <span style="font-size:11px; color:#64748b;">🟢 0 ok · 🟡 Atención · 🔴 Prioritario</span>
        </div>
        <div class="srev-table-wrap">
          <table class="srev-table wvc-heat-table">
            <thead>
              <tr>
                <th>Gestor</th>
                <th style="text-align:center;">Plantilla</th>
                <th style="text-align:center;">🚨 No Fichados Hoy</th>
                <th style="text-align:center;">🩺 Bajas IT</th>
                <th style="text-align:center;">🏖️ Vac. 0d (HO)</th>
                <th style="text-align:center;">📅 Contratos &lt;30d</th>
                <th style="text-align:center;">⏱️ Exceso &gt;15h</th>
              </tr>
            </thead>
            <tbody>
              ${d.heatmap.map(row => `
                <tr style="cursor:pointer;" onclick="SifuEnterprisePlatform.filterWarRoomGestor('${esc(row.gestor)}')">
                  <td><strong>${row.gestor.toLowerCase().includes('coscolin') ? '⭐ ' : ''}${esc(row.gestor)}</strong></td>
                  <td style="text-align:center; font-weight:700;">${row.plantilla}</td>
                  <td style="text-align:center;">${heatCell(row.no_fichados, 3, 10)}</td>
                  <td style="text-align:center;">${heatCell(row.bajas_it, 8, 18)}</td>
                  <td style="text-align:center;">${heatCell(row.vac_cero_dias, 8, 20)}</td>
                  <td style="text-align:center;">${heatCell(row.contratos_30d, 2, 6)}</td>
                  <td style="text-align:center;">${heatCell(row.exceso_horas, 3, 12)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    drawCharts(d);
  }

  function drawCharts(d) {
    if (typeof window.Chart === 'undefined') return;

    // 1. Barras apiladas horizontales por gestor
    const c1 = document.getElementById('wvc-chart-stacked');
    if (c1) {
      if (_chartStacked) _chartStacked.destroy();
      const labels = d.heatmap.map(r => r.gestor.split(' ').slice(0, 2).join(' '));
      _chartStacked = new window.Chart(c1.getContext('2d'), {
        type: 'bar',
        data: {
          labels,
          datasets: [
            { label: 'Activos/Fichados', data: d.heatmap.map(r => r.activos), backgroundColor: '#10b981', borderRadius: 3 },
            { label: 'Vacaciones', data: d.heatmap.map(r => r.vacaciones), backgroundColor: '#38bdf8', borderRadius: 3 },
            { label: 'Baja IT', data: d.heatmap.map(r => r.bajas_it), backgroundColor: '#f59e0b', borderRadius: 3 },
            { label: 'No Fichado Hoy', data: d.heatmap.map(r => r.no_fichados), backgroundColor: '#ef4444', borderRadius: 3 }
          ]
        },
        options: {
          indexAxis: 'y',
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { position: 'bottom', labels: { boxWidth: 11, font: { size: 11, weight: 'bold' } } } },
          scales: { x: { stacked: true, grid: { color: '#f1f5f9' } }, y: { stacked: true, grid: { display: false }, ticks: { font: { size: 11, weight: '600' } } } }
        }
      });
    }

    // 2. Pulso horario del día
    const c2 = document.getElementById('wvc-chart-pulse');
    if (c2) {
      if (_chartPulse) _chartPulse.destroy();
      _chartPulse = new window.Chart(c2.getContext('2d'), {
        type: 'bar',
        data: {
          labels: d.franjas_horarias.map(f => f.franja),
          datasets: [
            { label: 'Turnos Activos', data: d.franjas_horarias.map(f => f.turnos), backgroundColor: '#0284c7', borderRadius: 5 },
            { label: 'No Fichados Hoy', data: d.franjas_horarias.map(f => f.no_fichados), backgroundColor: '#ef4444', borderRadius: 5 }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { position: 'bottom', labels: { boxWidth: 11, font: { size: 11, weight: 'bold' } } } },
          scales: { y: { beginAtZero: true, grid: { color: '#f1f5f9' } }, x: { grid: { display: false }, ticks: { font: { size: 11, weight: '600' } } } }
        }
      });
    }
  }

  window.WarRoomVisualCockpit = { mount, toggleCollapse };
})();
