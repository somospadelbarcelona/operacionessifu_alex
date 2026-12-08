/**
 * ============================================================================
 * SIFU LAZY LOADER v1.0 — CARGA BAJO DEMANDA DE DATASETS Y LIBRERÍAS PESADAS
 * Reduce el payload de arranque de ~68 MB a < 4 MB cargando cada dataset
 * exclusivamente al entrar en el módulo que lo necesita.
 * ============================================================================
 */
(function (window, document) {
  'use strict';

  const REGISTRY = {
    carteras: {
      src: 'ho_carteras_data.js?v=20261207_10gestores_live',
      check: () => Boolean(window.HO_CARTERAS_PAYLOAD)
    },
    fichajes_contraste: {
      src: 'fichajes_contraste_data.js?v=20261123_v21_bajas_sap_fecha_fin',
      check: () => Boolean(window.FICHAJES_CONTRASTE_PAYLOAD),
      afterLoad: () => {
        // Deduplicación de 14,18 MB: HO_NOVIEMBRE_REAL comparte el mismo censo/cuadrantes
        if (!window.HO_NOVIEMBRE_REAL && window.FICHAJES_CONTRASTE_PAYLOAD) {
          window.HO_NOVIEMBRE_REAL = window.FICHAJES_CONTRASTE_PAYLOAD;
        }
        if (window.FichajesModule && typeof window.FichajesModule.refreshUI === 'function') {
          try { window.FichajesModule.refreshUI(); } catch (_) {}
        }
      }
    },
    fichajes_raw: {
      src: 'fichajes_data.js?v=20261123_v18_clean_real_punches',
      check: () => Boolean(window.FICHAJES_RAW_PAYLOAD)
    },
    vacaciones: {
      src: 'ho_vacaciones_data.js?v=20261028_2245',
      check: () => Boolean(window.HO_VACACIONES_PAYLOAD)
    },
    brigadas: {
      src: 'brigadas_bcn_data.js?v=20261207_brigadas_all',
      check: () => Boolean(window.BRIGADAS_BCN_SEED || window.BRIGADAS_BCN_DATA)
    },
    cmh: {
      src: 'cmh_bcn_data.js?v=20261123_v21_bajas_sap_fecha_fin',
      check: () => Boolean(window.CMH_BCN_DATASET || window.CMH_BCN_DATA)
    },
    xlsx: {
      src: 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js',
      check: () => typeof window.XLSX !== 'undefined'
    },
    html2pdf: {
      src: 'https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js',
      check: () => typeof window.html2pdf !== 'undefined'
    }
  };

  const _inFlight = new Map();

  function loadScript(key) {
    const entry = REGISTRY[key];
    if (!entry) return Promise.resolve();
    if (entry.check()) {
      if (entry.afterLoad) entry.afterLoad();
      return Promise.resolve();
    }
    if (_inFlight.has(key)) return _inFlight.get(key);

    const p = new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = entry.src;
      s.async = true;
      s.onload = () => {
        if (entry.afterLoad) {
          try { entry.afterLoad(); } catch (_) {}
        }
        _inFlight.delete(key);
        resolve(true);
      };
      s.onerror = () => {
        console.warn('[SifuLazyLoader] No se pudo cargar:', entry.src);
        _inFlight.delete(key);
        resolve(false);
      };
      document.head.appendChild(s);
    });
    _inFlight.set(key, p);
    return p;
  }

  function getRequiredDatasets(moduleId, subModuleId) {
    const sub = String(subModuleId || '').toLowerCase();
    switch (moduleId) {
      case 'time_tracking':
        return ['carteras', 'fichajes_contraste', 'fichajes_raw'];
      case 'sap_ho':
        if (sub.includes('vacac') || sub.includes('2.4')) {
          return ['carteras', 'vacaciones'];
        }
        return ['carteras', 'fichajes_contraste'];
      case 'brigada_bcn':
        return ['brigadas'];
      case 'cmh':
        return ['cmh'];
      case 'war_room':
      case 'censo_gestores':
        return ['carteras', 'fichajes_contraste'];
      case 'operations':
      case 'estudio_economico':
      case 'clientes':
        return ['carteras'];
      default:
        return [];
    }
  }

  function isReadyForModule(moduleId, subModuleId) {
    const reqs = getRequiredDatasets(moduleId, subModuleId);
    return reqs.every((k) => REGISTRY[k] && REGISTRY[k].check());
  }

  async function ensureForModule(moduleId, subModuleId) {
    const reqs = getRequiredDatasets(moduleId, subModuleId);
    if (!reqs.length) return true;
    await Promise.all(reqs.map((k) => loadScript(k)));
    return true;
  }

  function renderSkeleton(viewport, moduleId) {
    if (!viewport) return;
    const labels = {
      time_tracking: 'Cargando datos de Fichajes y Contraste...',
      sap_ho: 'Cargando cartera y cuadrantes SAP S/4HANA HO...',
      brigada_bcn: 'Cargando Brigadas BCN...',
      cmh: 'Cargando auditoría CMH Barcelona...',
      war_room: 'Preparando Centro de Control...'
    };
    const msg = labels[moduleId] || 'Cargando módulo...';
    viewport.innerHTML = `
      <div class="sifu-lazy-skeleton">
        <div style="font-size:14px; font-weight:700; color:#64748b; display:flex; align-items:center; gap:10px;">
          <span>⚡</span> <span>${msg}</span>
        </div>
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:14px;">
          <div class="sifu-skel-bar" style="height:82px;"></div>
          <div class="sifu-skel-bar" style="height:82px;"></div>
          <div class="sifu-skel-bar" style="height:82px;"></div>
          <div class="sifu-skel-bar" style="height:82px;"></div>
        </div>
        <div class="sifu-skel-bar" style="height:260px;"></div>
      </div>
    `;
  }

  // Precarga en segundo plano (solo en tiempo libre de CPU) de librerías de exportación
  function scheduleIdlePrefetch() {
    const run = () => {
      loadScript('xlsx');
      loadScript('html2pdf');
    };
    if (typeof requestIdleCallback === 'function') {
      setTimeout(() => requestIdleCallback(run, { timeout: 6000 }), 4000);
    } else {
      setTimeout(run, 5000);
    }
  }

  if (document.readyState === 'complete') {
    scheduleIdlePrefetch();
  } else {
    window.addEventListener('load', scheduleIdlePrefetch, { once: true });
  }

  window.SifuLazyLoader = {
    loadScript,
    ensureDataset: loadScript,
    ensureForModule,
    isReadyForModule,
    renderSkeleton,
    ensureXLSX: () => loadScript('xlsx'),
    ensureHtml2Pdf: () => loadScript('html2pdf')
  };
})(window, document);
