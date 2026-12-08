// ============================================
// SISTEMA DE PERSISTENCIA ASÍNCRONA CON INDEXEDDB (v2.0)
// ============================================
(function () {
  'use strict';

  const DB_PERSIST_NAME = 'SifuPersistDB';
  const DB_PERSIST_VERSION = 1;
  const STORE_PERSIST_NAME = 'AppState';
  let _dbPromise = null;

  function openPersistDB() {
    if (_dbPromise) return _dbPromise;
    _dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        return reject(new Error('IndexedDB no soportado'));
      }
      const request = indexedDB.open(DB_PERSIST_NAME, DB_PERSIST_VERSION);
      request.onerror = () => { _dbPromise = null; reject(request.error); };
      request.onsuccess = () => resolve(request.result);
      request.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_PERSIST_NAME)) {
          db.createObjectStore(STORE_PERSIST_NAME);
        }
      };
    });
    return _dbPromise;
  }

  async function idbSet(key, value) {
    try {
      const db = await openPersistDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction([STORE_PERSIST_NAME], 'readwrite');
        tx.objectStore(STORE_PERSIST_NAME).put(value, String(key));
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    } catch (_) {
      return false;
    }
  }

  async function idbGet(key) {
    try {
      const db = await openPersistDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction([STORE_PERSIST_NAME], 'readonly');
        const req = tx.objectStore(STORE_PERSIST_NAME).get(String(key));
        req.onsuccess = () => resolve(req.result !== undefined ? req.result : null);
        req.onerror = () => reject(req.error);
      });
    } catch (_) {
      return null;
    }
  }

  async function idbDel(key) {
    try {
      const db = await openPersistDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction([STORE_PERSIST_NAME], 'readwrite');
        tx.objectStore(STORE_PERSIST_NAME).delete(String(key));
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    } catch (_) {
      return false;
    }
  }

  window.SifuIDB = { set: idbSet, get: idbGet, del: idbDel };
  window.saveStateToIndexedDB = (stateData) => idbSet('appState', stateData);
  window.loadStateFromIndexedDB = () => idbGet('appState');
})();
