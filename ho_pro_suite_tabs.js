/**
 * ============================================================================
 * SAP S/4HANA HO PRO SUITE — SUB-MÓDULOS 2.6 A 2.10
 *  2.6 Semáforo Pre-Cierre de Nómina
 *  2.7 Detector de Solapes Dual P1/P2
 *  2.8 Asistente de Cierre de Vacaciones HO (100% cuadrado + choques centro)
 *  2.9 Vista Previa Antes/Después & Historial Deshacer (Undo)
 *  2.10 Cruce Directo Cuadrante SAP HO vs Fichaje Real CTI
 * ============================================================================
 */
(function () {
  'use strict';

  const _loc = window.location;
  const _isLocal = ['localhost', '127.0.0.1', ''].includes(_loc.hostname);
  const API_BASE = /github\.io$/i.test(_loc.hostname)
    ? ''
    : (_isLocal ? (_loc.port === '5010' ? '' : 'http://127.0.0.1:5010') : _loc.origin);
  const HOProState = {
    gestor: 'todos',
    managers: [],
    lastExportData: null
  };

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toast(msg, type = 'info') {
    if (window.SifuEnterprisePlatform && typeof window.SifuEnterprisePlatform.showToast === 'function') {
      window.SifuEnterprisePlatform.showToast(msg, type);
    } else {
      console.log(`[HO PRO][${type}] ${msg}`);
    }
  }

  async function apiGet(path) {
    const r = await fetch(`${API_BASE}${path}`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  }

  async function apiPost(path, body) {
    const r = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  }

  async function ensureManagers() {
    if (HOProState.managers.length) return HOProState.managers;
    try {
      const res = await apiGet('/api/v2/managers');
      HOProState.managers = res.managers || [];
    } catch (e) {
      HOProState.managers = [];
    }
    return HOProState.managers;
  }

  function renderGestorToolbar(title, subtitle, onChangeFnName, exportTitle) {
    const opts = `<option value="todos" ${HOProState.gestor === 'todos' ? 'selected' : ''}>👥 Todos los Gestores (${HOProState.managers.length || 10})</option>` +
      HOProState.managers.map(m =>
        `<option value="${esc(m.name)}" ${HOProState.gestor === m.name ? 'selected' : ''}>${m.name.toLowerCase().includes('coscolin') ? '⭐ ' : ''}${esc(m.name)}</option>`
      ).join('');
    return `
      <div class="ent-section-card" style="margin-bottom:14px; padding:14px 18px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px;">
        <div>
          <div style="font-size:16px; font-weight:900; color:#004b93;">${title}</div>
          <div style="font-size:12px; color:#64748b; margin-top:2px;">${subtitle}</div>
        </div>
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <select onchange="HOProSuite.setGestor(this.value, '${onChangeFnName}')" style="padding:7px 12px; border-radius:8px; border:2px solid #0284c7; font-weight:700; font-size:12.5px; color:#0f172a; background:#fff;">
            ${opts}
          </select>
          ${exportTitle ? `
            <button class="srev-btn srev-btn-wa" onclick="HOProSuite.exportExcel('${esc(exportTitle)}')">📊 Excel (.xlsx)</button>
            <button class="srev-btn srev-btn-primary" onclick="HOProSuite.exportPDF('${esc(exportTitle)}')">📄 PDF</button>
          ` : ''}
        </div>
      </div>
    `;
  }

  function setGestor(val, renderFnName) {
    HOProState.gestor = val || 'todos';
    const box = document.getElementById('ent-sap-sub-container');
    if (box && typeof HOProSuite[renderFnName] === 'function') {
      HOProSuite[renderFnName](box);
    }
  }

  function exportExcel(title) {
    const d = HOProState.lastExportData;
    if (!d || !d.rows || !d.rows.length) {
      toast('No hay filas para exportar.', 'warning');
      return;
    }
    const base = `${title.replace(/[^a-zA-Z0-9_-]/g, '_')}_${new Date().toISOString().slice(0, 10)}`;
    if (window.XLSX && window.XLSX.utils) {
      const ws = window.XLSX.utils.aoa_to_sheet([d.columns, ...d.rows]);
      ws['!cols'] = d.columns.map(() => ({ wch: 22 }));
      const wb = window.XLSX.utils.book_new();
      window.XLSX.utils.book_append_sheet(wb, ws, 'SAP_HO');
      window.XLSX.writeFile(wb, `${base}.xlsx`);
      toast(`📊 Descargado ${base}.xlsx`, 'success');
    } else {
      const csv = [d.columns.join(';')].concat(d.rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';'))).join('\r\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' }));
      a.download = `${base}.csv`;
      a.click();
    }
  }

  function exportPDF(title) {
    const el = document.getElementById('ent-sap-sub-container');
    if (!el) return;
    if (typeof window.html2pdf === 'function') {
      toast('📄 Generando informe PDF...', 'info');
      window.html2pdf().set({
        margin: 8,
        filename: `${title.replace(/[^a-zA-Z0-9_-]/g, '_')}_${new Date().toISOString().slice(0, 10)}.pdf`,
        html2canvas: { scale: 1.8, useCORS: true },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'landscape' }
      }).from(el).save();
    } else {
      window.print();
    }
  }

  // ==========================================================================
  // 2.6 SEMÁFORO PRE-CIERRE DE NÓMINA
  // ==========================================================================
  async function renderPreCierre(container) {
    await ensureManagers();
    container.innerHTML = `<div class="ent-section-card" style="text-align:center; padding:36px;">⏳ Auditando bloqueantes de pre-cierre de nómina en SAP HO...</div>`;
    try {
      const data = await apiGet(`/api/v2/ho/precierre?gestor=${encodeURIComponent(HOProState.gestor)}`);
      const s = data.summary;
      HOProState.lastExportData = {
        columns: ['Severidad', 'Bloqueante', 'Operario', 'DNI', 'Gestor', 'Centro', 'Sociedad', 'Detalle', 'Teléfono'],
        rows: data.issues.map(i => [i.severidad, i.bloqueante, i.operario, i.dni, i.gestor, i.centro, i.sociedad, i.detalle, i.telefono || ''])
      };
      const readyColor = s.readiness_pct >= 85 ? '#15803d' : (s.readiness_pct >= 65 ? '#d97706' : '#dc2626');

      container.innerHTML = `
        ${renderGestorToolbar('✅ 2.6 Semáforo Pre-Cierre de Nómina (SAP HO)', 'Auditoría automática de los 5 bloqueantes antes del cierre mensual (días 25–30).', 'renderPreCierre', 'PreCierre_Nomina_HO')}
        <div class="srev-kpi-grid">
          <div class="srev-kpi-card" style="border-top:4px solid ${readyColor};">
            <div class="srev-kpi-label">Listo para Nómina</div>
            <div class="srev-kpi-val" style="color:${readyColor};">${s.readiness_pct}%</div>
            <div class="srev-kpi-sub">${s.total_incidencias} bloqueantes (${s.criticos} críticos)</div>
          </div>
          <div class="srev-kpi-card"><div class="srev-kpi-label">Fichando sin Cuadrante HO</div><div class="srev-kpi-val" style="color:#dc2626;">${s.sin_cuadrante_ho}</div><div class="srev-kpi-sub">Riesgo de no cobrar nómina</div></div>
          <div class="srev-kpi-card"><div class="srev-kpi-label">Exceso Horas &gt; Contrato</div><div class="srev-kpi-val" style="color:#d97706;">${s.exceso_horas}</div><div class="srev-kpi-sub">&gt; +15h sobre jornada pactada</div></div>
          <div class="srev-kpi-card"><div class="srev-kpi-label">Bajas IT Sin Suplente</div><div class="srev-kpi-val" style="color:#004b93;">${s.bajas_sin_suplente}</div><div class="srev-kpi-sub">Pendientes de sustituto en HO</div></div>
          <div class="srev-kpi-card"><div class="srev-kpi-label">Contratos Vencen &lt;30d</div><div class="srev-kpi-val" style="color:#7c3aed;">${s.contratos_vencer}</div><div class="srev-kpi-sub">Renovaciones o bajas fin contrato</div></div>
        </div>

        <div class="srev-two-col">
          <div class="srev-card">
            <div class="srev-card-header"><h3>📊 Preparación Pre-Nómina por Gestor</h3></div>
            <div class="srev-table-wrap">
              <table class="srev-table">
                <thead><tr><th>Gestor</th><th>Plant.</th><th>Sin HO</th><th>Exceso</th><th>Bajas</th><th>Fin C.</th><th>% Listo</th></tr></thead>
                <tbody>
                  ${data.by_gestor.map(g => `
                    <tr>
                      <td><strong>${esc(g.gestor)}</strong></td>
                      <td>${g.plantilla}</td>
                      <td>${g.sin_cuadrante_ho}</td>
                      <td>${g.exceso_horas}</td>
                      <td>${g.bajas_sin_suplente}</td>
                      <td>${g.fin_contrato}</td>
                      <td><span class="srev-badge ${g.readiness_pct >= 85 ? 'ok' : (g.readiness_pct >= 65 ? 'warning' : 'critical')}">${g.readiness_pct}%</span></td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>

          <div class="srev-card">
            <div class="srev-card-header"><h3>🚨 Incidencias Bloqueantes a Corregir (${data.issues.length})</h3></div>
            <div class="srev-table-wrap" style="max-height:52vh; overflow-y:auto;">
              <table class="srev-table">
                <thead><tr><th>Sev.</th><th>Bloqueante</th><th>Operario</th><th>Gestor</th><th>Detalle</th></tr></thead>
                <tbody>
                  ${data.issues.map(i => `
                    <tr>
                      <td><span class="srev-badge ${i.severidad === 'CRÍTICO' ? 'critical' : (i.severidad === 'ALTO' ? 'warning' : 'info')}">${esc(i.severidad)}</span></td>
                      <td><strong>${esc(i.bloqueante)}</strong></td>
                      <td><strong>${esc(i.operario)}</strong><br><small style="color:#64748b;">${esc(i.dni)} · ${esc(i.sociedad)}</small></td>
                      <td>${esc(i.gestor)}</td>
                      <td style="font-size:11.5px;">${esc(i.detalle)}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `;
    } catch (e) {
      container.innerHTML = `<div class="ent-section-card">⚠️ Inicia el cerebro SQLite (:5010) con <code>Iniciar_SIFU_Unified_Pro.bat</code>. Error: ${esc(e.message)}</div>`;
    }
  }

  // ==========================================================================
  // 2.7 DETECTOR DE SOLAPES DUAL P1/P2 Y DOBLE IMPUTACIÓN
  // ==========================================================================
  async function renderSolapes(container) {
    await ensureManagers();
    container.innerHTML = `<div class="ent-section-card" style="text-align:center; padding:36px;">⏳ Escaneando solapes SIFU (P1) / EPID (P2) y dobles imputaciones...</div>`;
    try {
      const data = await apiGet(`/api/v2/ho/solapes?gestor=${encodeURIComponent(HOProState.gestor)}`);
      const s = data.summary;
      HOProState.lastExportData = {
        columns: ['Severidad', 'Tipo', 'Entidad', 'Código/DNI', 'Gestor', 'Sociedades', 'Detalle'],
        rows: data.alerts.map(a => [a.severidad, a.tipo, a.entidad, a.codigo, a.gestor, a.sociedades, a.detalle])
      };

      container.innerHTML = `
        ${renderGestorToolbar('🔍 2.7 Detector de Solapes Dual (SIFU P1 vs EPID P2)', 'Detecta dobles altas por DNI, posibles dobles imputaciones horarias y conflictos entre sociedades P1/P2.', 'renderSolapes', 'Solapes_Dual_P1_P2')}
        <div class="srev-kpi-grid">
          <div class="srev-kpi-card"><div class="srev-kpi-label">Total Alertas Dual</div><div class="srev-kpi-val" style="color:#dc2626;">${s.total_alertas}</div><div class="srev-kpi-sub">Revisión preventiva nómina y facturación</div></div>
          <div class="srev-kpi-card"><div class="srev-kpi-label">Doble Alta por DNI</div><div class="srev-kpi-val" style="color:#b91c1c;">${s.doble_alta_dni}</div><div class="srev-kpi-sub">Mismo DNI en múltiples registros/sociedades</div></div>
          <div class="srev-kpi-card"><div class="srev-kpi-label">Posible Doble Imputación</div><div class="srev-kpi-val" style="color:#d97706;">${s.doble_imputacion_horaria}</div><div class="srev-kpi-sub">&gt;185h/mes o exceso &gt;+30h sobre contrato</div></div>
          <div class="srev-kpi-card"><div class="srev-kpi-label">Conflictos Servicio P1/P2</div><div class="srev-kpi-val" style="color:#004b93;">${s.conflictos_p1_p2}</div><div class="srev-kpi-sub">Servicios con proyecto dual sin cuadrar</div></div>
        </div>

        <div class="srev-card">
          <div class="srev-card-header"><h3>📋 Detalle de Solapes y Anomalías Detectadas (${data.alerts.length})</h3></div>
          <div class="srev-table-wrap" style="max-height:58vh; overflow-y:auto;">
            <table class="srev-table">
              <thead><tr><th>Sev.</th><th>Tipo</th><th>Operario / Servicio</th><th>Código / DNI</th><th>Gestor</th><th>Sociedad</th><th>Detalle</th></tr></thead>
              <tbody>
                ${data.alerts.length === 0
                  ? '<tr><td colspan="7" style="text-align:center; color:#15803d; font-weight:700; padding:24px;">✅ Sin solapes ni dobles imputaciones detectadas con este filtro.</td></tr>'
                  : data.alerts.map(a => `
                    <tr>
                      <td><span class="srev-badge ${a.severidad === 'CRÍTICO' ? 'critical' : (a.severidad === 'ALTO' ? 'warning' : 'info')}">${esc(a.severidad)}</span></td>
                      <td><strong>${esc(a.tipo)}</strong></td>
                      <td><strong>${esc(a.entidad)}</strong></td>
                      <td style="font-family:monospace;">${esc(a.codigo)}</td>
                      <td>${esc(a.gestor)}</td>
                      <td><span class="srev-badge info">${esc(a.sociedades)}</span></td>
                      <td style="font-size:11.5px;">${esc(a.detalle)}</td>
                    </tr>
                  `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;
    } catch (e) {
      container.innerHTML = `<div class="ent-section-card">⚠️ Error cargando 2.7 Solapes: ${esc(e.message)}</div>`;
    }
  }

  // ==========================================================================
  // 2.8 ASISTENTE DE CIERRE DE VACACIONES HO (100% CUADRADO + CHOQUES CENTRO)
  // ==========================================================================
  async function renderCierreVacaciones(container) {
    await ensureManagers();
    container.innerHTML = `<div class="ent-section-card" style="text-align:center; padding:36px;">⏳ Calculando vacaciones pendientes sin asignar y choques por centro en SAP HO...</div>`;
    try {
      const data = await apiGet(`/api/v2/ho/cierre-vacaciones?gestor=${encodeURIComponent(HOProState.gestor)}`);
      const k = data.kpis;
      HOProState.lastExportData = {
        columns: ['Operario', 'DNI', 'Gestor', 'Sociedad', 'Proyecto HO', 'Totales', 'Imputados', 'Faltan Sin Asignar', 'Teléfono'],
        rows: data.items.map(i => [i.nombre, i.dni, i.gestor, i.sociedad_code, i.proyecto, i.vac_totales, i.vac_tomados, i.vac_restantes, i.telefono || ''])
      };

      container.innerHTML = `
        ${renderGestorToolbar('🏖️ 2.8 Asistente de Cierre de Vacaciones HO (100% Cuadrado)', `Lectura oficial SAP HO: ${esc(data.ho_timestamp)} · Detecta choques en el mismo centro y reclama fechas en 1 clic.`, 'renderCierreVacaciones', 'Cierre_Vacaciones_HO')}
        <div class="srev-kpi-grid">
          <div class="srev-kpi-card" style="border-top:4px solid #f59e0b;"><div class="srev-kpi-label">Días Sin Asignar (Sin Baja)</div><div class="srev-kpi-val" style="color:#d97706;">${k.dias_pendientes_sin_baja} d</div><div class="srev-kpi-sub">En ${k.op_con_pendientes_sin_baja} operarios planificables</div></div>
          <div class="srev-kpi-card" style="border-top:4px solid #ef4444;"><div class="srev-kpi-label">Urgente: Con 0d Imputados</div><div class="srev-kpi-val" style="color:#dc2626;">${k.op_con_cero_imputados_sin_baja}</div><div class="srev-kpi-sub">Sin ninguna fecha metida en 2026</div></div>
          <div class="srev-kpi-card"><div class="srev-kpi-label">Bloqueados Baja IT</div><div class="srev-kpi-val">${k.dias_pendientes_en_baja} d</div><div class="srev-kpi-sub">${k.en_baja_it} bajas · Total Global HO: ${k.dias_pendientes_total}d</div></div>
          <div class="srev-kpi-card"><div class="srev-kpi-label">Centros con Riesgo Choque</div><div class="srev-kpi-val" style="color:#004b93;">${data.total_choques}</div><div class="srev-kpi-sub">2+ operarios pendientes en mismo servicio</div></div>
        </div>

        <div class="srev-two-col">
          <div class="srev-card">
            <div class="srev-card-header"><h3>⚠️ Alerta de Choques de Vacaciones por Centro (${data.total_choques})</h3></div>
            <div class="srev-table-wrap" style="max-height:52vh; overflow-y:auto;">
              <table class="srev-table">
                <thead><tr><th>Proyecto / Centro</th><th>Gestor</th><th>Op. Pend.</th><th>Días Acum.</th><th>Operarios (Evitar Solape)</th></tr></thead>
                <tbody>
                  ${data.choques_centro.length === 0
                    ? '<tr><td colspan="5" style="text-align:center; color:#15803d;">✅ Sin riesgos de choque múltiple en un mismo centro.</td></tr>'
                    : data.choques_centro.map(c => `
                      <tr>
                        <td><strong>${esc(c.proyecto)}</strong></td>
                        <td>${esc(c.gestor)}</td>
                        <td><span class="srev-badge ${c.riesgo === 'CRÍTICO' ? 'critical' : 'warning'}">${c.operarios_pendientes} op</span></td>
                        <td><strong>${c.dias_acumulados} d</strong></td>
                        <td style="font-size:11px;">${c.nombres.map(n => esc(n)).join(' · ')}</td>
                      </tr>
                    `).join('')}
                </tbody>
              </table>
            </div>
          </div>

          <div class="srev-card">
            <div class="srev-card-header"><h3>📲 Reclamar Fechas por WhatsApp / Llamada (${data.items.length} operarios)</h3></div>
            <div class="srev-table-wrap" style="max-height:52vh; overflow-y:auto;">
              <table class="srev-table">
                <thead><tr><th>Operario</th><th>Proyecto</th><th>Imput.</th><th>Faltan</th><th>Acción 1-Clic</th></tr></thead>
                <tbody>
                  ${data.items.slice(0, 80).map(it => `
                    <tr>
                      <td><strong>${esc(it.nombre)}</strong><br><small style="color:#64748b;">${esc(it.gestor)} · ${esc(it.sociedad_code)}</small></td>
                      <td style="font-size:11.5px;">${esc(it.proyecto || '-')}</td>
                      <td>${it.vac_tomados}/${it.vac_totales}d</td>
                      <td><span class="srev-badge ${it.vac_tomados === 0 ? 'critical' : 'warning'}">-${it.vac_restantes}d</span></td>
                      <td style="white-space:nowrap;">
                        ${it.tel_href ? `<a class="srev-btn srev-btn-ghost" style="padding:4px 7px; font-size:11px;" href="${esc(it.tel_href)}">📞</a>` : ''}
                        <a class="srev-btn srev-btn-wa" style="padding:4px 8px; font-size:11px;" href="${esc(it.whatsapp_url)}" target="_blank" rel="noopener">📲 Pedir Fechas</a>
                      </td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `;
    } catch (e) {
      container.innerHTML = `<div class="ent-section-card">⚠️ Error cargando 2.8 Cierre Vacaciones: ${esc(e.message)}</div>`;
    }
  }

  // ==========================================================================
  // 2.9 VISTA PREVIA ANTES/DESPUÉS & HISTORIAL CON DESHACER (UNDO)
  // ==========================================================================
  async function renderHistorialDeshacer(container) {
    await ensureManagers();
    container.innerHTML = `<div class="ent-section-card" style="text-align:center; padding:36px;">⏳ Cargando historial auditado de órdenes SAP HO...</div>`;
    try {
      const data = await apiGet('/api/v2/ho/historial?limit=30');
      HOProState.lastExportData = {
        columns: ['ID', 'Fecha', 'Actor', 'Tipo Orden', 'Entidad', 'Antes', 'Después', 'Estado SAP', 'Revertido'],
        rows: data.orders.map(o => [o.id, o.ts, o.actor, o.tipo_orden, o.entidad_nombre, o.estado_antes, o.estado_despues, o.sap_status, o.revertido ? 'SÍ' : 'NO'])
      };

      container.innerHTML = `
        ${renderGestorToolbar('↩️ 2.9 Vista Previa Antes/Después & Historial Deshacer (SAP HO)', 'Previsualiza el impacto exacto antes de grabar una orden en SAP HO y revierte cualquier acción en 1 clic.', 'renderHistorialDeshacer', 'Historial_Ordenes_HO')}
        <div class="srev-two-col">
          <div class="srev-card">
            <div class="srev-card-header"><h3>🧪 Simulador Seguro "Antes / Después"</h3></div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
              <label style="font-size:11.5px; font-weight:700;">Tipo de Orden
                <select id="ho29-tipo" style="width:100%; padding:8px; margin-top:4px; border:1px solid #cbd5e1; border-radius:8px;">
                  <option value="SUSTITUIR">⚡ Sustituir Operario</option>
                  <option value="VACACIONES">🏖️ Imputar Vacaciones (VC)</option>
                  <option value="BAJA_IT">🩺 Registrar Baja IT</option>
                  <option value="TURNO">📅 Modificar Turno</option>
                </select>
              </label>
              <label style="font-size:11.5px; font-weight:700;">Operario / ID SAP
                <input id="ho29-entidad" type="text" placeholder="Ej. EDISON SUAREZ o 00043863" style="width:100%; padding:8px; margin-top:4px; border:1px solid #cbd5e1; border-radius:8px;">
              </label>
              <label style="font-size:11.5px; font-weight:700;">Centro / Servicio
                <input id="ho29-centro" type="text" placeholder="Ej. INDRA ROC BORONAT" style="width:100%; padding:8px; margin-top:4px; border:1px solid #cbd5e1; border-radius:8px;">
              </label>
              <label style="font-size:11.5px; font-weight:700;">Fechas / Suplente
                <input id="ho29-fechas" type="text" placeholder="Ej. 26/11 - 30/11 · Suplente..." style="width:100%; padding:8px; margin-top:4px; border:1px solid #cbd5e1; border-radius:8px;">
              </label>
            </div>
            <div style="display:flex; gap:8px; margin-top:12px;">
              <button class="srev-btn srev-btn-ghost" onclick="HOProSuite.runOrderPreview(false)">👁️ Vista Previa Antes/Después</button>
              <button class="srev-btn srev-btn-primary" onclick="HOProSuite.runOrderPreview(true)">⚡ Grabar Orden (Reversible)</button>
            </div>
            <div id="ho29-preview-box" style="margin-top:12px;"></div>
          </div>

          <div class="srev-card">
            <div class="srev-card-header"><h3>📜 Últimas Órdenes Grabadas (${data.orders.length})</h3></div>
            <div class="srev-table-wrap" style="max-height:52vh; overflow-y:auto;">
              <table class="srev-table">
                <thead><tr><th>Fecha</th><th>Orden</th><th>Detalle</th><th>Estado</th><th>Acción</th></tr></thead>
                <tbody>
                  ${data.orders.length === 0
                    ? '<tr><td colspan="5" style="text-align:center; color:#64748b; padding:20px;">Aún no hay órdenes grabadas desde 2.9. Prueba el simulador a la izquierda.</td></tr>'
                    : data.orders.map(o => `
                      <tr>
                        <td style="font-size:11px;">${esc(o.ts)}</td>
                        <td><span class="srev-badge info">${esc(o.tipo_orden)}</span><br><strong>${esc(o.entidad_nombre)}</strong></td>
                        <td style="font-size:11.5px;">${esc(o.estado_despues)}</td>
                        <td>${o.revertido ? '<span class="srev-badge warning">↩️ REVERTIDA</span>' : `<span class="srev-badge ok">${esc(o.sap_status)}</span>`}</td>
                        <td>${o.revertido ? '—' : `<button class="srev-btn srev-btn-ghost" style="padding:4px 8px; font-size:11px;" onclick="HOProSuite.revertOrder(${o.id})">↩️ Deshacer</button>`}</td>
                      </tr>
                    `).join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `;
    } catch (e) {
      container.innerHTML = `<div class="ent-section-card">⚠️ Error cargando 2.9 Historial: ${esc(e.message)}</div>`;
    }
  }

  async function runOrderPreview(execute) {
    const tipo = document.getElementById('ho29-tipo')?.value || 'SUSTITUIR';
    const ent = (document.getElementById('ho29-entidad')?.value || '').trim();
    const centro = (document.getElementById('ho29-centro')?.value || '').trim();
    const fechas = (document.getElementById('ho29-fechas')?.value || '').trim();
    if (!ent) {
      toast('Indica un operario o ID SAP primero.', 'warning');
      return;
    }
    try {
      const res = await apiPost('/api/v2/ho/simular-orden', {
        actor: HOProState.gestor !== 'todos' ? HOProState.gestor : 'Alejandro Coscolin',
        tipo_orden: tipo,
        entidad_id: ent,
        entidad_nombre: ent,
        centro,
        fechas,
        suplente_nombre: fechas,
        ejecutar: execute
      });
      const pbox = document.getElementById('ho29-preview-box');
      if (pbox) {
        pbox.innerHTML = `
          <div style="border:1px solid #bfdbfe; background:#eff6ff; border-radius:10px; padding:12px; font-size:12px;">
            <div style="color:#dc2626; font-weight:700;">◀ ANTES: ${esc(res.antes)}</div>
            <div style="color:#15803d; font-weight:800; margin-top:4px;">▶ DESPUÉS: ${esc(res.despues)}</div>
            <div style="color:#475569; margin-top:4px;">${execute ? `✅ Orden #${res.order_id} grabada (${esc(res.sap_status)})` : `👁️ ${esc(res.impacto)}`}</div>
          </div>
        `;
      }
      if (execute) {
        toast(`✅ Orden #${res.order_id} grabada y auditable (puedes deshacerla en 1 clic).`, 'success');
        const box = document.getElementById('ent-sap-sub-container');
        if (box) renderHistorialDeshacer(box);
      }
    } catch (e) {
      toast(`Error en orden: ${e.message}`, 'error');
    }
  }

  async function revertOrder(orderId) {
    try {
      await apiPost(`/api/v2/ho/revertir/${orderId}`, {});
      toast(`↩️ Orden #${orderId} revertida y registrada en auditoría.`, 'success');
      const box = document.getElementById('ent-sap-sub-container');
      if (box) renderHistorialDeshacer(box);
    } catch (e) {
      toast(`Error revirtiendo: ${e.message}`, 'error');
    }
  }

  // ==========================================================================
  // 2.10 CRUCE DIRECTO CUADRANTE SAP HO VS FICHAJE REAL CTI
  // ==========================================================================
  async function renderCruceCTI(container) {
    await ensureManagers();
    container.innerHTML = `<div class="ent-section-card" style="text-align:center; padding:36px;">⏳ Cruzando cuadrantes SAP HO contra fichajes reales CTI/gcalidad...</div>`;
    try {
      const data = await apiGet(`/api/v2/ho/cruce-cti?gestor=${encodeURIComponent(HOProState.gestor)}`);
      const s = data.summary;
      HOProState.lastExportData = {
        columns: ['Discrepancia', 'Operario', 'DNI', 'Gestor', 'Centro', 'Sociedad', 'Horario', 'Estado Hoy', 'Horas HO', 'Teléfono'],
        rows: [
          ...data.ho_sin_fichaje.map(i => ['HO SIN FICHAJE CTI', i.nombre, i.dni, i.gestor, i.centro, i.sociedad, i.horario, i.estado_hoy, i.consumidas_ho, i.telefono]),
          ...data.cti_sin_ho.map(i => ['FICHAJE CTI SIN HORAS HO', i.nombre, i.dni, i.gestor, i.centro, i.sociedad, i.horario, i.estado_hoy, i.consumidas_ho, i.telefono])
        ]
      };

      container.innerHTML = `
        ${renderGestorToolbar('⚖️ 2.10 Cruce Directo Cuadrante SAP HO vs Fichaje Real CTI', 'Dos columnas limpias con solo las discrepancias reales: posibles descubiertos hoy vs operarios fichando sin horas en HO.', 'renderCruceCTI', 'Cruce_HO_vs_CTI')}
        <div class="srev-kpi-grid">
          <div class="srev-kpi-card" style="border-top:4px solid #ef4444;"><div class="srev-kpi-label">En HO pero SIN Fichaje Hoy</div><div class="srev-kpi-val" style="color:#dc2626;">${s.total_ho_sin_fichaje}</div><div class="srev-kpi-sub">Posible descubierto real en el puesto</div></div>
          <div class="srev-kpi-card" style="border-top:4px solid #f59e0b;"><div class="srev-kpi-label">Fichando CTI pero 0h en HO</div><div class="srev-kpi-val" style="color:#d97706;">${s.total_cti_sin_ho}</div><div class="srev-kpi-sub">Falta cargar turno en SAP HO (riesgo nómina)</div></div>
          <div class="srev-kpi-card"><div class="srev-kpi-label">Total Discrepancias</div><div class="srev-kpi-val" style="color:#004b93;">${s.total_discrepancias}</div><div class="srev-kpi-sub">Listo para llamar, WhatsApp o exportar Excel</div></div>
        </div>

        <div class="srev-two-col">
          <div class="srev-card">
            <div class="srev-card-header"><h3>🚨 Tiene Turno en HO pero NO ha Fichado (${data.ho_sin_fichaje.length})</h3></div>
            <div class="srev-table-wrap" style="max-height:54vh; overflow-y:auto;">
              <table class="srev-table">
                <thead><tr><th>Operario</th><th>Centro / Turno</th><th>Contacto 1-Clic</th></tr></thead>
                <tbody>
                  ${data.ho_sin_fichaje.length === 0
                    ? '<tr><td colspan="3" style="text-align:center; color:#15803d; font-weight:700;">✅ Todos los turnos previstos en HO han fichado.</td></tr>'
                    : data.ho_sin_fichaje.map(i => `
                      <tr>
                        <td><strong>${esc(i.nombre)}</strong><br><small style="color:#64748b;">${esc(i.gestor)} · ${esc(i.sociedad)}</small></td>
                        <td style="font-size:11.5px;"><strong>${esc(i.centro)}</strong><br>🕒 ${esc(i.horario)}</td>
                        <td style="white-space:nowrap;">
                          ${i.tel_href ? `<a class="srev-btn srev-btn-ghost" style="padding:4px 7px; font-size:11px;" href="${esc(i.tel_href)}">📞</a>` : ''}
                          <a class="srev-btn srev-btn-wa" style="padding:4px 8px; font-size:11px;" href="${esc(i.whatsapp_url)}" target="_blank" rel="noopener">📲</a>
                        </td>
                      </tr>
                    `).join('')}
                </tbody>
              </table>
            </div>
          </div>

          <div class="srev-card">
            <div class="srev-card-header"><h3>⚠️ Ha Fichado en CTI pero tiene 0h en HO (${data.cti_sin_ho.length})</h3></div>
            <div class="srev-table-wrap" style="max-height:54vh; overflow-y:auto;">
              <table class="srev-table">
                <thead><tr><th>Operario</th><th>Centro / CTI</th><th>Horas HO</th></tr></thead>
                <tbody>
                  ${data.cti_sin_ho.length === 0
                    ? '<tr><td colspan="3" style="text-align:center; color:#15803d; font-weight:700;">✅ Todos los fichajes CTI tienen cuadrante imputado en HO.</td></tr>'
                    : data.cti_sin_ho.map(i => `
                      <tr>
                        <td><strong>${esc(i.nombre)}</strong><br><small style="color:#64748b;">${esc(i.gestor)} · ${esc(i.sociedad)}</small></td>
                        <td style="font-size:11.5px;"><strong>${esc(i.centro)}</strong><br><span class="srev-badge ok">${esc(i.estado_hoy)}</span> (${i.horas_fichadas}h CTI)</td>
                        <td><span class="srev-badge critical">0h en HO</span></td>
                      </tr>
                    `).join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `;
    } catch (e) {
      container.innerHTML = `<div class="ent-section-card">⚠️ Error cargando 2.10 Cruce HO vs CTI: ${esc(e.message)}</div>`;
    }
  }

  window.HOProSuite = {
    setGestor,
    exportExcel,
    exportPDF,
    renderPreCierre,
    renderSolapes,
    renderCierreVacaciones,
    renderHistorialDeshacer,
    runOrderPreview,
    revertOrder,
    renderCruceCTI
  };
})();
