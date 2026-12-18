/**
 * localStorage.js — 结构化记录底层读写原语
 *
 * 职责边界：本模块只做 get/set JSON，不计算派生字段、不做业务校验。
 * 上位调用方：src/repository/LocalAdapter.js。
 * Node 测试环境无 localStorage 时自动回退到 MemoryStorage。
 */

/** 内存实现（Node / 隐私模式回退用），实现 Storage 的必要接口 */
export class MemoryStorage {
  constructor(initial = {}) {
    this.map = new Map(Object.entries(initial));
  }

  getItem(key) {
    const k = String(key);
    return this.map.has(k) ? this.map.get(k) : null;
  }

  setItem(key, value) {
    this.map.set(String(key), String(value));
  }

  removeItem(key) {
    this.map.delete(String(key));
  }

  clear() {
    this.map.clear();
  }

  key(index) {
    return Array.from(this.map.keys())[index] ?? null;
  }

  get length() {
    return this.map.size;
  }
}

/** 解析环境里可用的 Storage 实例 */
export function resolveStorage(candidate) {
  if (candidate && typeof candidate.getItem === 'function') return candidate;
  if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.getItem === 'function') {
    return localStorage;
  }
  return new MemoryStorage();
}

/** 读取 JSON；键不存在或解析失败时返回 fallback */
export function readJSON(storage, key, fallback = []) {
  try {
    const raw = storage.getItem(key);
    if (raw === null || raw === undefined || raw === '') return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch (err) {
    // 数据层不吞异常是约定，但此处为「读缓存失败回退空集」的容错边界，
    // 会向上抛出以便视图层提示用户，而不是静默丢弃。
    throw new Error(`读取本地数据失败（key=${key}）：${err.message}`);
  }
}

/**
 * 写入 JSON。
 * ROB-03：localStorage 配额约 5MB，写满时 setItem 抛 QuotaExceededError。
 * 这里统一捕获并换成带操作指引的中文错误，向上抛给 LocalAdapter 的事务层回滚，
 * 绝不静默吞掉，也不让调用方拿到浏览器原生的英文异常。
 */
export function writeJSON(storage, key, value) {
  let payload;
  try {
    payload = JSON.stringify(value);
  } catch (err) {
    throw new Error(`序列化本地数据失败（key=${key}）：${err.message}`);
  }
  try {
    storage.setItem(key, payload);
  } catch (err) {
    const name = err && err.name;
    const isQuota = name === 'QuotaExceededError'
      || name === 'NS_ERROR_DOM_QUOTA_REACHED'  // Firefox
      || (err && (err.code === 22 || err.code === 1014)); // 老版 WebKit
    if (isQuota) {
      throw new Error(
        `本地存储空间已满，数据未能保存（key=${key}）。`
        + '请先导出 CSV 归档并清理旧数据后重试，避免继续录入造成数据丢失。',
      );
    }
    throw new Error(`写入本地数据失败（key=${key}）：${err.message}`);
  }
}

/** 删键 */
export function removeJSON(storage, key) {
  storage.removeItem(key);
}
