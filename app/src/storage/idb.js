/**
 * idb.js — 截图 Blob 附件的 IndexedDB 原语（原生 API，零第三方依赖）
 *
 * 职责边界：只存/取 Blob，不解析图片、不写结构化记录。
 * localStorage 装 Blob 会超限，故截图走 IndexedDB（出处：应用规划 FE 节）。
 */

import { IDB_CONFIG } from '../model/schema.js';

/** 解析 indexedDB 工厂；Node 环境返回 null，调用方据此报错 */
export function resolveIdbFactory(candidate) {
  if (candidate && typeof candidate.open === 'function') return candidate;
  if (typeof indexedDB !== 'undefined' && indexedDB && typeof indexedDB.open === 'function') return indexedDB;
  return null;
}

/**
 * ScreenshotStore：封装 open / put / get / delete。
 * 存储记录结构：{ key, blob, meta, created_at }
 */
export class ScreenshotStore {
  constructor({ factory, dbName = IDB_CONFIG.dbName, store = IDB_CONFIG.store, version = IDB_CONFIG.version } = {}) {
    this.factory = resolveIdbFactory(factory);
    this.dbName = dbName;
    this.store = store;
    this.version = version;
  }

  _open() {
    if (!this.factory) {
      return Promise.reject(new Error('当前环境不支持 IndexedDB，无法存取截图'));
    }
    return new Promise((resolve, reject) => {
      const request = this.factory.open(this.dbName, this.version);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(this.store)) {
          db.createObjectStore(this.store, { keyPath: 'key' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  /** 存一张截图，返回 key */
  async saveScreenshot(blob, meta = {}) {
    const key = meta.key || `${meta.code || 'na'}_${meta.pick_date || 'na'}_${Date.now()}`;
    const record = {
      key: String(key),
      blob,
      meta: { ...meta },
      created_at: new Date().toISOString(),
    };
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.store, 'readwrite');
      tx.objectStore(this.store).put(record);
      tx.oncomplete = () => { db.close(); resolve(record.key); };
      tx.onerror = () => { db.close(); reject(tx.error); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    });
  }

  /** 按 key 取截图记录；不存在返回 null */
  async getScreenshot(key) {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.store, 'readonly');
      const request = tx.objectStore(this.store).get(String(key));
      request.onsuccess = () => { db.close(); resolve(request.result || null); };
      request.onerror = () => { db.close(); reject(request.error); };
    });
  }

  /** 列出全部 key（便于清理/导出） */
  async listKeys() {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.store, 'readonly');
      const request = tx.objectStore(this.store).getAllKeys();
      request.onsuccess = () => { db.close(); resolve(request.result || []); };
      request.onerror = () => { db.close(); reject(request.error); };
    });
  }

  /** 删除一张截图 */
  async deleteScreenshot(key) {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.store, 'readwrite');
      tx.objectStore(this.store).delete(String(key));
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }
}
