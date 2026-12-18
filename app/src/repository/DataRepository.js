/**
 * DataRepository.js — 数据访问统一接口（adapter 抽象）
 *
 * 口径出处：应用规划-蜂群方案.md 第二节「数据访问层（adapter 抽象，已裁决收口）」
 * 统一接口：createPick / saveReview / listReviews / upsertDailyQuotes / backfillTN / getStats
 *           / listTracks / getTradingCalendar / importCSV / exportCSV
 *
 * 阶段A：LocalAdapter（localStorage + IndexedDB）
 * 阶段B：换 cloud-service API 实现同一接口，UI 与看板零改动。
 *
 * 所有方法一律 async，统一返回 Promise（项目约定 §1.11）。
 * 派生字段只在 adapter 内计算，UI 只读。
 */
export class DataRepository {
  /** 新增/更新一条选股，唯一键 (user_id='local', code, pick_date) */
  async createPick(_pick) {
    throw new Error('DataRepository.createPick 未实现');
  }

  /** 保存某日复盘正文，签名 saveReview(date, review) */
  async saveReview(_date, _review) {
    throw new Error('DataRepository.saveReview 未实现');
  }

  /**
   * 列出已保存的复盘笔记（供 views/review.js 回显），签名 listReviews(date)。
   * date 为 YYYY-MM-DD：按 pick_date 过滤；date 为空/未传则返回全部。
   * 返回结构与 saveReview 落库结构一致：
   *   [{ user_id, pick_date, conclusion, did_right, did_wrong, next_rule,
   *      created_at, updated_at, sync_status }]
   * 无记录时返回 []（不返回 null），调用方无需判空即可安全取 reviews[0]。
   */
  async listReviews(_date) {
    throw new Error('DataRepository.listReviews 未实现');
  }

  /** 批量 upsert 当日收盘行情（客观字段），自动重算 drift_pct */
  async upsertDailyQuotes(_quotes) {
    throw new Error('DataRepository.upsertDailyQuotes 未实现');
  }

  /** 回填 T+N 收盘价，按 (code, pick_date, tn) 幂等，自动算 tn_return */
  async backfillTN(_payload) {
    throw new Error('DataRepository.backfillTN 未实现');
  }

  /** 统计聚合（结果必带样本量 n） */
  async getStats(_options = {}) {
    throw new Error('DataRepository.getStats 未实现');
  }

  /** 列出选股跟踪记录（含 forward_performance 子记录） */
  async listTracks(_filter = {}) {
    throw new Error('DataRepository.listTracks 未实现');
  }

  /** 交易日历（跳过周末 + 节假日） */
  async getTradingCalendar(_year) {
    throw new Error('DataRepository.getTradingCalendar 未实现');
  }

  /** 从 19 列 CSV 文本导入（ON CONFLICT DO NOTHING 幂等） */
  async importCSV(_text) {
    throw new Error('DataRepository.importCSV 未实现');
  }

  /** 导出 19 列 CSV（含 BOM，严格对齐 tracking/选股跟踪.csv） */
  async exportCSV(_filter = {}) {
    throw new Error('DataRepository.exportCSV 未实现');
  }

  /** 截图 Blob 存取（IndexedDB） */
  async saveScreenshot(_blob, _meta) {
    throw new Error('DataRepository.saveScreenshot 未实现');
  }

  async getScreenshot(_key) {
    throw new Error('DataRepository.getScreenshot 未实现');
  }
}

export default DataRepository;
