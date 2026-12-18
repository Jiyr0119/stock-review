/**
 * cloud.js — WorkBuddy 云服务封装（账号登录 / 云数据库读写 / 角色）
 *
 * 本项目是纯 HTML 静态站、无构建步骤：SDK 由 index.html 以 CDN IIFE 引入，
 * 浏览器全局为 WorkBuddyCloud（不是裸 createWorkBuddyCloud）。
 * 所有数据库访问走 cloud.database（SDK 自带会话与 publishableKey），
 * 绝不手写 /.cloud/** fetch、绝不 mock 会话、绝不匿名登录。
 *
 * 读取失败一律回退随站发布的 ./data/picks.json，保证离线可用。
 */
const PUBLIC_CONFIG = {
  endpoint: 'https://stock-review-ledger.app.workbuddy.host',
  oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
  publishableKey: 'wbpk_vDpy2SN8sRc5N32M6FYsEy_d2xwAbTl9ELtMVYcnjRUJOpelrUrqUNf',
};

/** 唯一的 SDK 初始化点：SDK 未加载时返回 null，调用方走离线兜底 */
function initCloud() {
  const factory = typeof globalThis !== 'undefined'
    ? globalThis.WorkBuddyCloud?.createWorkBuddyCloud
    : null;
  if (typeof factory !== 'function') {
    console.warn('[cloud] WorkBuddy Cloud SDK 未加载，使用离线数据');
    return null;
  }
  try {
    return factory(PUBLIC_CONFIG);
  } catch (err) {
    console.warn('[cloud] SDK 初始化失败，使用离线数据：', err?.message);
    return null;
  }
}

/** createWorkBuddyCloud 单例；SDK 未加载时为 null */
export const cloud = initCloud();

let currentRoleCache = null;

/** 内存缓存的角色：'admin' | 'user' | null */
export function currentRole() {
  return currentRoleCache;
}

export function setCurrentRole(role) {
  currentRoleCache = role === 'admin' || role === 'user' ? role : null;
}

/** 安全读取当前会话；任何异常都收敛为 null，不打印 uid/token */
async function getSessionSafe() {
  if (!cloud?.auth || typeof cloud.auth.getSession !== 'function') return null;
  try {
    const { data: session, error } = await cloud.auth.getSession();
    if (error) {
      console.warn('[cloud] 会话恢复失败：', error?.message);
      return null;
    }
    return session || null;
  } catch (err) {
    console.warn('[cloud] 会话读取异常：', err?.message);
    return null;
  }
}

/** 只清理 OAuth 回调三参数，保留 sharecode 等业务参数与 hash */
function cleanCallbackParams(url) {
  let cleaned = false;
  for (const key of ['code', 'state', 'provider']) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key);
      cleaned = true;
    }
  }
  if (cleaned && typeof history !== 'undefined' && typeof history.replaceState === 'function') {
    history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  }
}

/**
 * 启动时调用（必须在路由守卫之前）：处理 OAuth 回调，或恢复既有会话。
 * 只支持 provider=workbuddy；只调用 handleWorkBuddyCallback。
 * @returns {Promise<object|null>} session 或 null
 */
export async function restoreAuthFromUrl() {
  if (!cloud?.auth) return null;

  let url;
  try {
    url = new URL(location.href);
  } catch (_) {
    return getSessionSafe();
  }

  const hasCallback = url.searchParams.has('code') || url.searchParams.has('error');
  if (!hasCallback) return getSessionSafe();

  const provider = url.searchParams.get('provider');
  if (provider !== 'workbuddy') {
    console.warn('[cloud] 忽略不支持的 OAuth provider，按未登录继续');
    cleanCallbackParams(url);
    return null;
  }

  const handler = cloud.auth.handleWorkBuddyCallback;
  if (typeof handler !== 'function') {
    console.warn('[cloud] 当前 SDK 缺少 handleWorkBuddyCallback，无法完成登录');
    return null;
  }

  try {
    const { data: session, error } = await handler.call(cloud.auth);
    if (error) {
      console.warn('[cloud] 登录回调失败：', error?.message);
      return null;
    }
    if (session) {
      cleanCallbackParams(url);
      return session;
    }
    return getSessionSafe();
  } catch (err) {
    console.warn('[cloud] 登录回调异常：', err?.message);
    return null;
  }
}

/**
 * 登录后查 user_roles；无行则 insert({role:'user'})（user_id 由 DB 默认 auth.uid() 填），再查一次。
 * 仅在内存中缓存角色，不写 localStorage，不打印 uid/token。
 * @returns {Promise<'admin'|'user'|null>}
 */
export async function ensureRole() {
  if (!cloud?.database) return null;
  const session = await getSessionSafe();
  if (!session?.user?.id) {
    currentRoleCache = null;
    return null;
  }
  const uid = session.user.id;

  try {
    let { data, error } = await cloud.database
      .from('user_roles')
      .select('role')
      .eq('user_id', uid)
      .maybeSingle();
    if (error) {
      console.warn('[cloud] 角色查询失败：', error?.message);
      return null;
    }

    if (!data) {
      const inserted = await cloud.database
        .from('user_roles')
        .insert({ role: 'user' })
        .select();
      if (inserted.error) {
        console.warn('[cloud] 角色初始化失败：', inserted.error?.message);
        return null;
      }
      ({ data, error } = await cloud.database
        .from('user_roles')
        .select('role')
        .eq('user_id', uid)
        .maybeSingle());
      if (error) {
        console.warn('[cloud] 角色复查失败：', error?.message);
        return null;
      }
    }

    currentRoleCache = data?.role === 'admin' ? 'admin' : 'user';
    return currentRoleCache;
  } catch (err) {
    console.warn('[cloud] 角色检查异常：', err?.message);
    return null;
  }
}

/** 发起 WorkBuddy 账号登录：同标签页跳转，redirectTo 为站点根路径并保留业务参数 */
export async function loginWithWorkBuddy() {
  if (!cloud?.auth || typeof cloud.auth.signInWithOAuth !== 'function') {
    throw new Error('云服务未加载，暂时无法登录');
  }
  const back = new URL(location.href);
  back.pathname = '/';
  for (const key of ['code', 'state', 'provider']) back.searchParams.delete(key);

  const { data, error } = await cloud.auth.signInWithOAuth({
    provider: 'workbuddy',
    redirectTo: back.toString(),
  });
  if (error) throw error;
  if (!data?.url) throw new Error('登录服务未返回跳转地址');
  location.assign(data.url);
}

/** 退出登录：清空内存角色，调用方负责重建页面状态 */
export async function logoutCloud() {
  currentRoleCache = null;
  if (!cloud?.auth || typeof cloud.auth.signOut !== 'function') return;
  try {
    await cloud.auth.signOut();
  } catch (err) {
    console.warn('[cloud] 退出登录异常：', err?.message);
  }
}

/** PostgREST numeric 可能是字符串；null 保持 null */
function toNumberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** jsonb signal_tags 归一化为字符串数组 */
function toTags(value) {
  if (Array.isArray(value)) return value.map((t) => String(t)).filter(Boolean);
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map((t) => String(t)).filter(Boolean) : [];
    } catch (_) {
      return [];
    }
  }
  return [];
}

/** 离线兜底：读取随站发布的 picks.json；两者都失败返回 null */
async function fetchOfflineSnapshot() {
  try {
    const resp = await fetch('./data/picks.json', { cache: 'no-store' });
    if (!resp || !resp.ok) return null;
    const data = await resp.json();
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch (err) {
    console.warn('[cloud] 离线副本读取失败：', err?.message);
    return null;
  }
}

/**
 * 云数据优先：dataset_meta(id=1) + picks + forward_performance 三表并行查，
 * 组装成与 app/data/picks.json v2 完全相同的结构后交给 syncPicks 复用合并逻辑。
 * 任一步失败 console.warn 后回退 picks.json；仍失败返回 null。
 */
export async function fetchSnapshot() {
  if (!cloud?.database) return fetchOfflineSnapshot();

  try {
    const [metaRes, picksRes, fpRes] = await Promise.all([
      cloud.database.from('dataset_meta').select('*').eq('id', 1).maybeSingle(),
      cloud.database.from('picks').select('*'),
      cloud.database.from('forward_performance').select('*'),
    ]);
    if (metaRes.error) throw new Error(metaRes.error.message || 'dataset_meta 查询失败');
    if (picksRes.error) throw new Error(picksRes.error.message || 'picks 查询失败');
    if (fpRes.error) throw new Error(fpRes.error.message || 'forward_performance 查询失败');
    if (!metaRes.data) throw new Error('dataset_meta 缺少 id=1 记录');

    const tnByKey = new Map();
    for (const fp of (Array.isArray(fpRes.data) ? fpRes.data : [])) {
      // 超短线只跟踪 T+5：旧数据中的 T+1/T+3 直接忽略，不进入快照、也不写回
      if (toNumberOrNull(fp.tn) !== 5) continue;
      const key = `${fp.code}|${fp.pick_date}`;
      if (!tnByKey.has(key)) tnByKey.set(key, []);
      tnByKey.get(key).push({
        tn: 5,
        target_date: fp.target_date ?? null,
        quote_date: fp.quote_date ?? null,
        tn_close: toNumberOrNull(fp.tn_close),
        status: fp.status ?? null,
      });
    }

    const records = (Array.isArray(picksRes.data) ? picksRes.data : []).map((p) => ({
      code: p.code,
      pick_date: p.pick_date,
      pick_time: p.pick_time ?? null,
      pick_price: toNumberOrNull(p.pick_price),
      name: p.name ?? '',
      signal_tags: toTags(p.signal_tags),
      signal_status: p.signal_status ?? null,
      sector: p.sector ?? null,
      sector_status: p.sector_status ?? null,
      credibility: p.credibility ?? null,
      credibility_status: p.credibility_status ?? null,
      reason: p.reason ?? null,
      reason_status: p.reason_status ?? null,
      plan_buy: p.plan_buy ?? null,
      plan_buy_status: p.plan_buy_status ?? null,
      plan_sell: p.plan_sell ?? null,
      plan_sell_status: p.plan_sell_status ?? null,
      forward_performance: tnByKey.get(`${p.code}|${p.pick_date}`) || [],
    }));

    const meta = metaRes.data;
    return {
      schema_version: 2,
      revision: toNumberOrNull(meta.revision) ?? 0,
      updated_at: meta.updated_at ?? null,
      source: meta.source ?? null,
      note: meta.note ?? null,
      records,
    };
  } catch (err) {
    console.warn('[cloud] 云端读取失败，回退离线副本：', err?.message);
    return fetchOfflineSnapshot();
  }
}

/** 把 RLS 拦截（空数组）转成带 code 的错误，便于上层统一按 42501 分支 */
function checkRows(data, error, action) {
  if (error) throw error; // 保留 PostgREST error.code（如 23505/42501）
  const affected = Array.isArray(data) ? data : [];
  if (affected.length === 0) {
    const err = new Error(`${action}失败：无写入权限或记录不存在`);
    err.code = '42501';
    throw err;
  }
  return affected;
}

/**
 * 管理员 upsert picks，冲突键 (code, pick_date)。
 * payload: { code, pick_date, pick_time, pick_price, name, signal_tags, reason, credibility }
 */
export async function savePickCloud(payload) {
  if (!cloud?.database) throw new Error('云服务未加载，无法写入');
  const tags = Array.isArray(payload.signal_tags)
    ? payload.signal_tags
    : toTags(payload.signal_tags);
  const row = {
    code: String(payload.code || '').trim(),
    pick_date: payload.pick_date,
    pick_time: payload.pick_time || null,
    pick_price: toNumberOrNull(payload.pick_price),
    name: payload.name || null,
    signal_tags: tags,
    reason: payload.reason || null,
    credibility: payload.credibility || null,
  };
  const { data, error } = await cloud.database
    .from('picks')
    .upsert(row, { onConflict: 'code,pick_date' })
    .select();
  return checkRows(data, error, '选股保存')[0];
}

/**
 * 管理员 upsert forward_performance（T+5 回填），冲突键 (code, pick_date, tn)。
 * 超短线只跟踪 T+5：tn 固定写 5，不再接受 1/3；三列冲突键与数据库唯一约束保持一致。
 * payload: { code, pick_date, tn_close, quote_date, status }
 */
export async function saveTNCloud(payload) {
  if (!cloud?.database) throw new Error('云服务未加载，无法写入');
  const row = {
    code: String(payload.code || '').trim(),
    pick_date: payload.pick_date,
    tn: 5,
    tn_close: toNumberOrNull(payload.tn_close),
    quote_date: payload.quote_date || null,
    status: payload.status || 'filled',
  };
  const { data, error } = await cloud.database
    .from('forward_performance')
    .upsert(row, { onConflict: 'code,pick_date,tn' })
    .select();
  return checkRows(data, error, 'T+5 回填')[0];
}

/**
 * 管理员提交后递增 dataset_meta.revision。
 * 注意：这是「先读当前值再 +1 写回」的非原子读改写，不是数据库 RPC / 原子自增；
 * 并发写入可能丢更新，属已知限制，按现状保留。写回校验 affected>0。
 * 不覆盖 source；note 由调用方传入。RLS 拒绝或 id=1 不存在时抛错，绝不谎报成功。
 */
export async function bumpRevision(note) {
  if (!cloud?.database) throw new Error('云服务未加载，无法更新版本号');
  const { data: meta, error: readError } = await cloud.database
    .from('dataset_meta')
    .select('revision, source, note')
    .eq('id', 1)
    .maybeSingle();
  if (readError) throw readError;
  if (!meta) throw new Error('dataset_meta 缺少 id=1 记录');

  const next = (toNumberOrNull(meta.revision) ?? 0) + 1;
  const { data, error } = await cloud.database
    .from('dataset_meta')
    .update({
      revision: next,
      updated_at: new Date().toISOString(),
      source: meta.source ?? null,
      note: typeof note === 'string' && note.trim() ? note : (meta.note ?? null),
    })
    .eq('id', 1)
    .select();
  checkRows(data, error, '版本号更新');
  return next;
}
