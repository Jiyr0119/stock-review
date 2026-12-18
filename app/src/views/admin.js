/**
 * views/admin.js — 管理（仅管理员可见，写入权限由数据库 RLS 兜底）
 *
 * 三种状态：未登录 → 登录引导；已登录非管理员 → 只读提示（不渲染任何保存按钮）；
 * 管理员 → 选股新增/更新 + T+5 回填两个表单，保存后递增 revision 并通知其它视图刷新。
 * 超短线只跟踪 T+5：回填完成即视为该批次归档（归档状态由 tn=5 记录派生，无需新字段）。
 * 错误严格按 error.code 分支：23505 重复、42501/空数组无权限、其他显示 message，绝不谎报成功。
 */
import {
  cloud, currentRole, loginWithWorkBuddy,
  savePickCloud, saveTNCloud, bumpRevision,
} from '../cloud.js';

const CODE_RE = /^\d{6}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function panel(html) {
  return `<div class="hint">${html}</div>`;
}

export function initAdmin(ctx) {
  const { toast, notifyAll } = ctx || {};
  const root = document.querySelector('[data-view="admin"]');
  if (!root) return { refresh() {} };

  root.innerHTML = panel('正在读取登录状态…');

  function showError(err, fallback) {
    const code = err?.code;
    if (code === '23505') {
      toast('保存失败：相同代码+日期（或 T+5）已存在，请勿重复提交', true);
    } else if (code === '42501' || err?.code === 'PGRST301') {
      toast('保存失败：当前账号没有写入权限（需要管理员角色）', true);
    } else {
      toast(`保存失败：${err?.message || fallback || '未知错误'}`, true);
    }
  }

  function renderAdmin() {
    const revisionNote = '管理员录入/回填';
    root.innerHTML = `
      <div class="hint">
        写入直接落云数据库，权限由数据库 RLS 校验：<b>仅管理员可写</b>。
        每次保存成功都会自动递增数据版本号（revision），其它视图随即刷新。
        代码为 6 位字符串（保留前导零），冲突时按 (代码, 日期) / (代码, 日期, T+5) 更新。
        超短线只跟踪 T+5；T+5 回填完成即视为该批次归档（由前端/数据层派生，无需新字段）。
      </div>
      <div class="grid-2">
        <div class="card">
          <div class="card-head"><div class="card-title">新增 / 更新选股</div><span class="card-sub">picks · upsert</span></div>
          <form data-form="pick" novalidate>
            <label class="field">代码（6 位）</label>
            <input type="text" name="code" placeholder="603119" maxlength="6" required>
            <div class="spacer"></div>
            <label class="field">入选日期 / 时间</label>
            <div class="grid-2" style="gap:12px">
              <input type="date" name="pick_date" required>
              <input type="text" name="pick_time" placeholder="10:06">
            </div>
            <div class="spacer"></div>
            <label class="field">入选价格 / 名称</label>
            <div class="grid-2" style="gap:12px">
              <input type="number" name="pick_price" step="0.01" min="0.01" placeholder="69.29" required>
              <input type="text" name="name" placeholder="股票名称">
            </div>
            <div class="spacer"></div>
            <label class="field">信号标签（逗号分隔）</label>
            <input type="text" name="signal_tags" placeholder="放量突破,资金流入">
            <div class="spacer"></div>
            <label class="field">可信度</label>
            <input type="text" name="credibility" placeholder="高 / 中 / 低">
            <div class="spacer"></div>
            <label class="field">理由</label>
            <textarea name="reason" rows="3" placeholder="入选依据（客观描述，不构成投资建议）"></textarea>
            <div class="btn-row"><button class="btn primary" type="submit">保存选股</button></div>
          </form>
        </div>
        <div class="card">
          <div class="card-head"><div class="card-title">T+5 回填</div><span class="card-sub">forward_performance · upsert · tn=5</span></div>
          <form data-form="tn" novalidate>
            <label class="field">代码 / 入选日期</label>
            <div class="grid-2" style="gap:12px">
              <input type="text" name="code" placeholder="603119" maxlength="6" required>
              <input type="date" name="pick_date" required>
            </div>
            <div class="spacer"></div>
            <label class="field">T+5 状态（tn 固定为 5）</label>
            <select name="status">
              <option value="filled">已回填 filled</option>
              <option value="pending">待补充 pending</option>
              <option value="not_due">未到期 not_due</option>
              <option value="missing">缺失 missing</option>
            </select>
            <div class="spacer"></div>
            <label class="field">收盘价 / 行情日期</label>
            <div class="grid-2" style="gap:12px">
              <input type="number" name="tn_close" step="0.01" min="0.01" placeholder="72.50">
              <input type="date" name="quote_date">
            </div>
            <div class="hint" style="margin-top:16px;margin-bottom:0">
              status=filled 必须同时填写收盘价与行情日期；未到期 / 待补充不要填收盘价，绝不编造收益。
            </div>
            <div class="btn-row"><button class="btn primary" type="submit">回填 T+5</button></div>
          </form>
        </div>
      </div>`;
  }

  async function refresh() {
    let session = null;
    try {
      const res = cloud?.auth ? await cloud.auth.getSession() : { data: null };
      session = res?.data || null;
    } catch (_) {
      session = null;
    }

    if (!session) {
      setLoginPanel('未登录：本页仅管理员可写入。请先使用 WorkBuddy 账号登录。');
      return;
    }
    if (currentRole() !== 'admin') {
      root.innerHTML = panel('当前账号为<b>只读用户</b>，无写入权限；如需录入请联系管理员开通角色。');
      return;
    }
    renderAdmin();
  }

  function setLoginPanel(message) {
    root.innerHTML = `${panel(message)}
      <div class="card tight">
        <button class="btn primary" data-act="login">使用 WorkBuddy 登录</button>
      </div>`;
  }

  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-act="login"]')) {
      loginWithWorkBuddy().catch((err) => showError(err, '登录跳转失败'));
    }
  });

  root.addEventListener('submit', async (e) => {
    const form = e.target.closest('form[data-form]');
    if (!form) return;
    e.preventDefault();
    if (currentRole() !== 'admin') {
      toast('只读用户无写入权限', true);
      return;
    }
    const submit = form.querySelector('button[type="submit"]');
    if (submit) submit.disabled = true;
    try {
      const fd = new FormData(form);
      const code = String(fd.get('code') || '').trim();
      const pickDate = String(fd.get('pick_date') || '').trim();
      if (!CODE_RE.test(code)) throw new Error('代码必须是 6 位数字');
      if (!DATE_RE.test(pickDate)) throw new Error('请填写合法的入选日期');

      if (form.dataset.form === 'pick') {
        const price = Number(fd.get('pick_price'));
        if (!Number.isFinite(price) || price <= 0) throw new Error('入选价格必须为正数');
        const tags = String(fd.get('signal_tags') || '')
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean);
        await savePickCloud({
          code,
          pick_date: pickDate,
          pick_time: String(fd.get('pick_time') || '').trim() || null,
          pick_price: price,
          name: String(fd.get('name') || '').trim(),
          signal_tags: tags,
          reason: String(fd.get('reason') || '').trim() || null,
          credibility: String(fd.get('credibility') || '').trim() || null,
        });
      } else if (form.dataset.form === 'tn') {
        const status = String(fd.get('status') || 'filled').trim();
        const quoteDate = String(fd.get('quote_date') || '').trim();
        const rawClose = String(fd.get('tn_close') || '').trim();
        const close = rawClose === '' ? null : Number(rawClose);
        if (status === 'filled' && (close === null || !Number.isFinite(close) || close <= 0 || !DATE_RE.test(quoteDate))) {
          throw new Error('已回填状态必须填写正的收盘价与合法行情日期');
        }
        // 超短线只跟踪 T+5：tn 由 saveTNCloud 固定写 5；回填完成即归档（由 tn=5 记录派生，无新字段）
        await saveTNCloud({
          code,
          pick_date: pickDate,
          tn: 5,
          tn_close: close,
          quote_date: quoteDate || null,
          status,
        });
      }

      await bumpRevision('管理员录入/回填');
      toast('已保存并更新数据版本号');
      if (typeof notifyAll === 'function') notifyAll('admin');
      await refresh();
    } catch (err) {
      showError(err, err?.message || '提交失败');
    } finally {
      if (submit) submit.disabled = false;
    }
  });

  return { refresh };
}

export default initAdmin;
