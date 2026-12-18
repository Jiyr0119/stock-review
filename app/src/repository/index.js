/**
 * repository/index.js — DataRepository 工厂
 *
 * 用法：
 *   import { createRepository } from './repository/index.js';
 *   const repo = createRepository({ mode: 'local' });   // 阶段A
 *   // 阶段B 接 cloud-service 时只需传 mode: 'cloud' 并注入对应 adapter。
 */

import { DataRepository } from './DataRepository.js';
import { LocalAdapter } from './LocalAdapter.js';

/**
 * @param {{mode?:'local'|'cloud', storage?:object, idbFactory?:object, cloudAdapter?:object, keys?:object}} options
 * @returns {DataRepository}
 */
export function createRepository(options = {}) {
  const mode = options.mode || 'local';
  if (mode === 'local') {
    return new LocalAdapter({
      storage: options.storage,
      idbFactory: options.idbFactory,
      keys: options.keys,
    });
  }
  if (mode === 'cloud') {
    if (!options.cloudAdapter) {
      throw new Error('mode=cloud 需要传入 cloudAdapter（阶段B cloud-service 实现）');
    }
    return options.cloudAdapter;
  }
  throw new Error(`未知的 repository mode：${mode}`);
}

export { DataRepository, LocalAdapter };
export default createRepository;
