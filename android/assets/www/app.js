/* ============================================================
   呐喊同人站 · App 逻辑
   资源同步：GitHub 仓库 recourse/ 文件夹 → 每个游戏一个 game.json
   更新机制：本地 localStorage 记录"已确认版本"，启动自动同步对比版本号，
            有更新的游戏显示更新角标；进入详情页查看更新记录，点击「已确认」后清除角标
   同步时机：仅应用启动（startup）与用户手动刷新（manual）时拉取资源，其余时候一律用本地缓存
   ============================================================ */

const APP_VERSION = '1.2.0'; // 应用自身版本号（v1.2.0）

const CONFIG = {
  repo: 'nevermore-glimpse/Nada_fan_Station',
  branch: 'main',
  author: '玛俐大小姐想让我告白',
  // 本地调试模式：加 ?local=1 参数时直接读本仓库相对路径（配合本地静态服务器）
  mirrors: location.search.includes('local') ? [p => p] : [
    p => `https://nevermore-glimpse.github.io/Nada_fan_Station/${p}`,
    p => `https://cdn.jsdelivr.net/gh/nevermore-glimpse/Nada_fan_Station@main/${p}`,
    p => `https://fastly.jsdelivr.net/gh/nevermore-glimpse/Nada_fan_Station@main/${p}`,
    p => `https://gcore.jsdelivr.net/gh/nevermore-glimpse/Nada_fan_Station@main/${p}`,
    p => `https://testingcf.jsdelivr.net/gh/nevermore-glimpse/Nada_fan_Station@main/${p}`,
    p => `https://raw.githubusercontent.com/nevermore-glimpse/Nada_fan_Station/main/${p}`,
  ],
  api: 'https://api.github.com/repos/nevermore-glimpse/Nada_fan_Station',
};

const LS = {
  seen: 'nada_seen_versions',      // {gameId: 已确认的版本号}
  cache: 'nada_games_cache',       // 上次成功拉取的游戏数据
  fav: 'nada_favorites',           // 收藏 id 列表
  init: 'nada_initialized',        // 首次安装标记（首装不显示更新角标）
  theme: 'nada_theme',             // 'light' | 'dark'
  sortOrder: 'nada_sort_order',    // 首页按时间排序方向：'desc' | 'asc'
};

// 应用更新固定网盘入口
const UPDATE_LINKS = {
  quark: 'https://pan.quark.cn/s/5f34df726541',
  baidu: 'https://pan.baidu.com/s/1tH_90AyPVnGOIHcKJppWEA?pwd=msv6',
  baiduCode: 'msv6',
};

// HTML 转义（更新记录/标题等由用户填写，可按纯文本或换行展示）
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* ---------------- 存储工具 ---------------- */
const store = {
  get(k, def) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch { return def; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

/* ---------------- 网络工具 ---------------- */
let preferredMirror = 0; // 记住本次会话可用的最快端点

async function fetchWithFallback(path, { bust = false, timeout = 12000 } = {}) {
  const urls = [];
  const q = bust ? (path.includes('?') ? '&' : '?') + 't=' + Date.now() : '';
  for (let i = 0; i < CONFIG.mirrors.length; i++) {
    urls.push([(i + preferredMirror) % CONFIG.mirrors.length, CONFIG.mirrors[(i + preferredMirror) % CONFIG.mirrors.length](path) + q]);
  }
  for (const [idx, url] of urls) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeout);
      const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
      clearTimeout(timer);
      if (!res.ok) continue;
      preferredMirror = idx;
      return await res.json();
    } catch { /* 换下一个端点 */ }
  }
  // 所有镜像失败 → GitHub Contents API 兜底（base64 解码）
  try {
    return await fetchJsonViaApi(path);
  } catch { /* 全部失败 */ }
  throw new Error('all-mirrors-failed');
}

// 通过 GitHub API 读取仓库文件内容（JSON / 文本兜底通道）
// ETag 条件请求：内容未变返回 304，直接用本地缓存，且 304 不计入 GitHub 限流配额
const LS_ETAGS = 'nada_etags';
async function fetchJsonViaApi(path) {
  const etags = store.get(LS_ETAGS, {});
  const headers = { 'Accept': 'application/vnd.github+json' };
  if (etags[path]) headers['If-None-Match'] = etags[path];
  const res = await fetch(`${CONFIG.api}/contents/${path}?ref=${CONFIG.branch}`, {
    cache: 'no-store', headers,
  });
  if (res.status === 304) {
    const cached = store.get('nada_apicache_' + path, null);
    if (cached) return cached;
    throw new Error('304-without-cache');
  }
  if (!res.ok) throw new Error('api-failed ' + res.status);
  const j = await res.json();
  if (j.encoding !== 'base64' || typeof j.content !== 'string') throw new Error('bad-api-content');
  const bin = atob(j.content.replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes));
  const etag = res.headers.get('ETag');
  if (etag) {
    etags[path] = etag;
    store.set(LS_ETAGS, etags);
    store.set('nada_apicache_' + path, parsed);
  }
  return parsed;
}

// API 图片 data URI 会话级缓存（CDN 全挂时避免反复拉取同一张图）
const apiImgCache = new Map();

// 通过 GitHub API 把图片转 data URI（img 标签最终兜底，绕过一切 CDN 问题）
async function apiImageToDataUri(gameFolder, relPath) {
  const key = gameFolder + '/' + relPath;
  if (apiImgCache.has(key)) return apiImgCache.get(key);
  const res = await fetch(`${CONFIG.api}/contents/recourse/${gameFolder}/${relPath}?ref=${CONFIG.branch}`, {
    cache: 'no-store', headers: { 'Accept': 'application/vnd.github+json' },
  });
  if (!res.ok) throw new Error('api-image-failed ' + res.status);
  const j = await res.json();
  if (typeof j.content !== 'string') throw new Error('bad-api-image');
  const mime = /\.png$/i.test(relPath) ? 'image/png' : /\.gif$/i.test(relPath) ? 'image/gif' : 'image/jpeg';
  const uri = `data:${mime};base64,${j.content.replace(/\s/g, '')}`;
  apiImgCache.set(key, uri);
  return uri;
}

// 游戏封面/截图 URL（img 加载失败时自动换下一个端点，最终走 API data URI）
function assetUrl(gameFolder, relPath) {
  return CONFIG.mirrors[preferredMirror](`recourse/${gameFolder}/${relPath}`);
}
function nextAssetUrl(gameFolder, relPath, failedIdx) {
  const next = (failedIdx + 1) % CONFIG.mirrors.length;
  return { url: CONFIG.mirrors[next](`recourse/${gameFolder}/${relPath}`), idx: next };
}
function bindImgFallback(imgEl, gameFolder, relPath) {
  imgEl.dataset.mirror = preferredMirror;
  imgEl.addEventListener('error', function handler() {
    const cur = parseInt(imgEl.dataset.mirror || '0', 10);
    const rel = `recourse/${gameFolder}/${relPath}`;
    // 1. 还有下一个镜像 → 换端点
    if (cur < CONFIG.mirrors.length - 1) {
      const { url, idx } = nextAssetUrl(gameFolder, relPath, cur);
      imgEl.dataset.mirror = idx;
      imgEl.src = url;
      return;
    }
    // 2. 镜像全挂 → weserv 图片代理（不占 GitHub API 限流配额）
    if (!imgEl.dataset.weserv) {
      imgEl.dataset.weserv = '1';
      imgEl.classList.add('img-loading');
      imgEl.src = `https://images.weserv.nl/?url=raw.githubusercontent.com/nevermore-glimpse/Nada_fan_Station/main/${rel}&w=720`;
      return;
    }
    // 3. 代理也挂 → GitHub API 转 data URI（受限于 60 次/小时，最后手段，只试一次）
    imgEl.removeEventListener('error', handler);
    if (imgEl.dataset.apiTried) return;
    imgEl.dataset.apiTried = '1';
    imgEl.classList.add('img-loading');
    apiImageToDataUri(gameFolder, relPath)
      .then(uri => { imgEl.src = uri; imgEl.classList.remove('img-loading'); })
      .catch(() => imgEl.classList.remove('img-loading'));
  });
}

/* ---------------- 资源列表同步 ---------------- */
async function listGameFolders() {
  // 并行取两路：镜像 index.json（快） + GitHub API 目录扫描（永远最新），合并去重
  // 避免某些 CDN 长缓存导致新收录游戏迟迟不出现
  const [idxRes, apiRes] = await Promise.allSettled([fetchIndexJson(), fetchApiFolders()]);
  const set = new Set();
  if (idxRes.status === 'fulfilled') idxRes.value.forEach(f => set.add(f));
  if (apiRes.status === 'fulfilled') apiRes.value.forEach(f => set.add(f));
  if (!set.size) throw new Error('list-folders-failed');
  return [...set];
}

async function fetchIndexJson() {
  const idx = await fetchWithFallback('recourse/index.json', { bust: true, timeout: 8000 });
  if (idx && Array.isArray(idx.games) && idx.games.length) return idx.games.map(g => g.id || g);
  return [];
}

async function fetchApiFolders() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  const res = await fetch(`${CONFIG.api}/contents/recourse?ref=${CONFIG.branch}&t=${Date.now()}`, {
    signal: ctrl.signal, cache: 'no-store',
    headers: { 'Accept': 'application/vnd.github+json' },
  });
  clearTimeout(timer);
  if (!res.ok) throw new Error('api-failed ' + res.status);
  const list = await res.json();
  return list.filter(x => x.type === 'dir').map(x => x.name);
}

async function loadGames() {
  const folders = await listGameFolders();
  const results = await Promise.allSettled(
    folders.map(async f => {
      // 本地调试模式直接读相对路径
      if (location.search.includes('local')) {
        return fetchWithFallback(`recourse/${f}/game.json`, { bust: true });
      }
      // game.json 优先走 GitHub API（ETag 条件请求：无变化 304 零流量零限流消耗），失败再用镜像
      try {
        return await fetchJsonViaApi(`recourse/${f}/game.json`);
      } catch {
        return fetchWithFallback(`recourse/${f}/game.json`, { bust: true });
      }
    })
  );
  const games = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled' && r.value && r.value.id) {
      games.push({ ...r.value, _folder: folders[i] });
    }
  });
  if (!games.length) throw new Error('empty-games');
  games.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  return games;
}

/* ---------------- 更新检测 ---------------- */
// 返回带 hasUpdate 标记的游戏数组
function markUpdates(games) {
  const seen = store.get(LS.seen, {});
  return games.map(g => ({
    ...g,
    isNew: seen[g.id] === undefined,                                          // 新收录的游戏
    hasUpdate: seen[g.id] !== undefined && seen[g.id] !== g.version,          // 版本号变化的游戏
  }));
}

function seenCount(games) {
  const seen = store.get(LS.seen, {});
  return games.filter(g => seen[g.id] === undefined || seen[g.id] !== g.version).length;
}

/* ---------------- 主题（白天 / 黑夜模式，持久化） ---------------- */
function applyTheme(theme) {
  const t = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = t === 'dark' ? '#0F1220' : '#7B61FF';
}
function currentTheme() {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}
function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  store.set(LS.theme, next);   // 持久化：重启应用保持上次选择的模式
  return next;
}
// 尽早应用已保存的主题，避免启动闪白
applyTheme(store.get(LS.theme, 'light'));

/* ---------------- 状态 ---------------- */
const state = {
  games: [],
  filtered: [],
  activeTag: '全部',
  keyword: '',
  sortOrder: store.get(LS.sortOrder, 'desc') === 'asc' ? 'asc' : 'desc', // 按时间：desc 降序 / asc 升序
  recentOnly: false,       // 最近更新：只看最近三天有更新的游戏
  loading: false,
  syncing: false,          // 资源同步进行中（防止重复请求）
  loadError: false,
  currentTab: 'home',
  detailId: null,
  appUpdate: null,   // {version, url, name, assets} 应用自身有新版本时
};

/* ---------------- DOM ---------------- */
const $ = s => document.querySelector(s);
const el = {
  gameList: $('#game-list'),
  homeState: $('#home-state'),
  favList: $('#fav-list'),
  favState: $('#fav-state'),
  mineBody: $('#mine-body'),
  tagChips: $('#tag-chips'),
  searchInput: $('#search-input'),
  updateBanner: $('#update-banner'),
  updateBannerText: $('#update-banner-text'),
  detail: $('#page-detail'),
  detailScroll: $('#detail-scroll'),
  detailBack: $('#detail-back'),
  toast: $('#toast'),
  pull: $('#pull-indicator'),
  btnRefresh: $('#btn-refresh'),
  btnSortDir: $('#btn-sort-dir'),
  btnRecent: $('#btn-recent'),
  updateModal: $('#update-modal'),
  updateModalVer: $('#update-modal-ver'),
  updateModalSub: $('#update-modal-sub'),
  updateModalBody: $('#update-modal-body'),
  updateModalClose: $('#update-modal-close'),
};

/* ---------------- 图标片段 ---------------- */
const ICONS = {
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>',
  update: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M12 5v3M12 16v3M5 12h3M16 12h3"/><circle cx="12" cy="12" r="3.2" fill="currentColor" stroke="none"/></svg>',
  fav: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7.5-4.7-9.8-9.2C.7 8.9 2.3 5.5 5.6 5.1c2-.3 3.9.7 5 2.3H12c1.1-1.6 3-2.6 5-2.3 3.3.4 4.9 3.8 3.4 6.7C19.5 16.3 12 21 12 21z"/></svg>',
  heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7.5-4.7-9.8-9.2C.7 8.9 2.3 5.5 5.6 5.1c2-.3 3.9.7 5 2.3H12c1.1-1.6 3-2.6 5-2.3 3.3.4 4.9 3.8 3.4 6.7C19.5 16.3 12 21 12 21z"/></svg>',
  cloud: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 19a4.5 4.5 0 1 1 .4-8.98A6 6 0 0 1 18.6 8.2 4 4 0 0 1 18 19H6.5z"/><path d="M12 11v6M9.5 14.5L12 12l2.5 2.5"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
  broom: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 4l-7.5 7.5M11 13l-6.2 4.4a1 1 0 0 0 .2 1.7l3.4 1.4a1 1 0 0 0 1.2-.5L13 14"/><path d="M13 13l4-8 3 2-4 7.5"/></svg>',
  github: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.11-1.47-1.11-1.47-.9-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.9 1.52 2.34 1.08 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.64 0 0 .84-.27 2.75 1.02a9.56 9.56 0 0 1 5 0c1.91-1.3 2.75-1.02 2.75-1.02.55 1.37.2 2.39.1 2.64.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.85v2.75c0 .27.18.58.69.48A10 10 0 0 0 12 2z"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 8h.01M12 11v5"/></svg>',
  box: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8l-9-5-9 5v8l9 5 9-5V8z"/><path d="M3 8l9 5 9-5M12 13v8"/></svg>',
  alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5h.01"/></svg>',
  moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
  sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  fire: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22c4 0 7-3 7-7 0-3-2-5-3.5-7C14 10 12.5 10 12 6c-2 1.5-3 4-3 6-1-1-2-2-2-3.5C5.6 10.4 5 12.6 5 15c0 4 3 7 7 7z"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M7 11l5 5 5-5M4 20h16"/></svg>',
};

/* ---------------- 渲染：游戏卡片 ---------------- */
function gameCardHTML(g, { showFav = true } = {}) {
  const favs = store.get(LS.fav, []);
  const faved = favs.includes(g.id);
  const cover = g.cover ? assetUrl(g._folder, g.cover) : '';
  return `
  <article class="game-card" data-id="${g.id}">
    ${g.isNew ? `<span class="update-badge new">${ICONS.update}新</span>` : (g.hasUpdate ? `<span class="update-badge">${ICONS.update}更新</span>` : '')}
    ${cover ? `<img class="game-cover" src="${cover}" alt="${g.title}封面" crossorigin="anonymous" data-folder="${g._folder}" data-path="${g.cover}" loading="lazy">` : `<div class="game-cover"></div>`}
    <div class="game-card-main">
      <h3 class="game-name">${g.title || g.id}</h3>
      <div class="game-meta">
        <span class="ver-badge">v${g.version || '1.0'}</span>
        ${(g.tags || []).slice(0, 2).map(t => `<span class="game-tag">${t}</span>`).join('')}
      </div>
      <p class="game-desc">${g.description || ''}</p>
    </div>
    ${showFav ? `<button class="fav-btn ${faved ? 'faved' : ''}" data-fav="${g.id}" aria-label="收藏">${ICONS.fav}</button>` : ''}
  </article>`;
}

/* ---------------- IndexedDB 图片持久缓存 ----------------
   键 = 游戏文件夹/图片路径 + updatedAt：版本不变直接用本地缓存零网络加载，
   只有资源更新（updatedAt/版本变化）才重新拉取 */
let _idbPromise = null;
function idb() {
  if (!_idbPromise) {
    _idbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open('nada_img_cache', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('img');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return _idbPromise;
}
async function idbGet(key) {
  try {
    const db = await idb();
    return await new Promise(r => {
      const t = db.transaction('img').objectStore('img').get(key);
      t.onsuccess = () => r(t.result || null);
      t.onerror = () => r(null);
    });
  } catch { return null; }
}
async function idbPut(key, blob) {
  try {
    const db = await idb();
    await new Promise(r => {
      const t = db.transaction('img', 'readwrite');
      t.objectStore('img').put(blob, key);
      t.oncomplete = () => r();
      t.onerror = () => r();
    });
  } catch { /* 缓存失败不影响功能 */ }
}

function bindImgFallbacks(container) {
  container.querySelectorAll('img.game-cover, .shots img, .detail-hero img').forEach(img => hydrateImage(img));
}

// 图片水合：先查 IndexedDB 缓存（按版本），命中零网络加载；未命中走降级链并在成功后写缓存
async function hydrateImage(img) {
  const folder = img.dataset.folder, relPath = img.dataset.path;
  if (!folder || !relPath) return;
  const g = state.games.find(x => x._folder === folder);
  const key = `${folder}/${relPath}|${(g && (g.updatedAt || g.version)) || ''}`;
  const cached = await idbGet(key);
  if (cached) {
    img.src = URL.createObjectURL(cached);
    return;
  }
  // 成功加载（无论来自哪个端点）后转 blob 写入缓存
  img.addEventListener('load', function onOk() {
    img.removeEventListener('load', onOk);
    if (!img.naturalWidth) return;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext('2d').drawImage(img, 0, 0);
      const type = /\.png$/i.test(relPath) ? 'image/png' : 'image/jpeg';
      canvas.toBlob(async blob => { if (blob && blob.size < 500000) await idbPut(key, blob); }, type, 0.85);
    } catch { /* 画布污染等异常忽略 */ }
  });
  // 走多级降级链
  bindImgFallback(img, folder, relPath);
}

// listEl/stateEl 传入容器；list 传入要渲染的数据（不传则用首页过滤结果 state.filtered）
function renderGameList(listEl, stateEl, list, { showFav = true } = {}) {
  if (state.loading && !state.games.length) {
    listEl.innerHTML = '';
    stateEl.innerHTML = `<div class="skel-card"></div><div class="skel-card" style="margin-top:14px"></div><div class="skel-card" style="margin-top:14px"></div>`;
    return;
  }
  if (state.loadError) {
    listEl.innerHTML = '';
    stateEl.innerHTML = `
      <div class="state-block">
        <div class="state-ic error">${ICONS.alert}</div>
        <p class="state-text">资源加载失败，请检查网络后重试</p>
        <button class="state-retry" data-retry>重新加载</button>
      </div>`;
    return;
  }
  if (!list.length) {
    listEl.innerHTML = '';
    stateEl.innerHTML = `
      <div class="state-block">
        <div class="state-ic">${ICONS.box}</div>
        <p class="state-text">${state.keyword ? '没有找到相关游戏' : '这里还没有内容'}</p>
      </div>`;
    return;
  }
  stateEl.innerHTML = '';
  listEl.innerHTML = list.map(g => gameCardHTML(g, { showFav })).join('');
  bindImgFallbacks(listEl);
}

/* ---------------- 渲染：首页过滤 chips ---------------- */
function renderChips() {
  const tags = new Set(['全部']);
  state.games.forEach(g => (g.tags || []).forEach(t => tags.add(t)));
  el.tagChips.innerHTML = [...tags].map(t =>
    `<button class="chip ${state.activeTag === t ? 'on' : ''}" data-tag="${t}">${t}</button>`
  ).join('');
}

/* ---------------- 首页：最近更新判断 + 按时间排序 ---------------- */
function parseUpdatedAt(g) {
  const s = String(g.updatedAt || '').trim();
  if (!s) return null;
  const t = Date.parse(s.length <= 10 ? s + 'T00:00:00' : s);
  return Number.isNaN(t) ? null : t;
}

// 最近三天更新：今天、昨天、前天（按本地日历日计算）
function isRecentGame(g, days = 3) {
  const t = parseUpdatedAt(g);
  if (t == null) return false;
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (days - 1));
  return t >= start.getTime();
}

// 纯按更新时间排序（asc 升序：旧→新；desc 降序：新→旧），同日按标题稳定排序
function compareByUpdatedAt(a, b, order) {
  const ta = parseUpdatedAt(a), tb = parseUpdatedAt(b);
  const va = ta == null ? -Infinity : ta;
  const vb = tb == null ? -Infinity : tb;
  if (va !== vb) return order === 'asc' ? va - vb : vb - va;
  return String(a.title || a.id).localeCompare(String(b.title || b.id), 'zh-CN');
}

function applyFilter() {
  const kw = state.keyword.trim().toLowerCase();
  let list = markUpdates(state.games).filter(g => {
    const tagOK = state.activeTag === '全部' || (g.tags || []).includes(state.activeTag);
    const kwOK = !kw || (g.title || '').toLowerCase().includes(kw) || (g.tags || []).some(t => t.toLowerCase().includes(kw));
    const recentOK = !state.recentOnly || isRecentGame(g);
    return tagOK && kwOK && recentOK;
  });
  // 按 updatedAt 排序，支持降序（新→旧）/ 升序（旧→新）
  list.sort((a, b) => compareByUpdatedAt(a, b, state.sortOrder));
  state.filtered = list;
}

function renderHome() {
  renderChips();
  applyFilter();
  renderGameList(el.gameList, el.homeState, state.filtered);
  // 排序 / 最近更新 工具条状态
  if (el.btnSortDir) {
    el.btnSortDir.classList.toggle('on', state.sortOrder === 'desc');
    const label = el.btnSortDir.querySelector('.sort-dir-label');
    if (label) label.textContent = state.sortOrder === 'desc' ? '降序 ↓' : '升序 ↑';
  }
  if (el.btnRecent) el.btnRecent.classList.toggle('on', state.recentOnly);
  // 更新提示条
  const n = seenCount(state.games);
  if (n > 0) {
    el.updateBanner.hidden = false;
    el.updateBannerText.textContent = `有 ${n} 个游戏发布了新版本，快去看看吧`;
  } else {
    el.updateBanner.hidden = true;
  }
}

function renderFavList() {
  const favs = store.get(LS.fav, []);
  const list = markUpdates(state.games).filter(g => favs.includes(g.id));
  if (state.loadError && !state.games.length) {
    el.favList.innerHTML = '';
    el.favState.innerHTML = `
      <div class="state-block">
        <div class="state-ic error">${ICONS.alert}</div>
        <p class="state-text">资源加载失败</p>
        <button class="state-retry" data-retry>重新加载</button>
      </div>`;
    return;
  }
  if (!list.length) {
    el.favList.innerHTML = '';
    el.favState.innerHTML = `
      <div class="state-block">
        <div class="state-ic">${ICONS.heart}</div>
        <p class="state-text">还没有收藏任何游戏</p>
      </div>`;
    return;
  }
  el.favState.innerHTML = '';
  el.favList.innerHTML = list.map(g => gameCardHTML(g)).join('');
  bindImgFallbacks(el.favList);
}

/* ---------------- 渲染：我的页 ---------------- */
function renderMine() {
  const total = state.games.length;
  const favs = store.get(LS.fav, []).length;
  const cacheTime = store.get(LS.cache, {}).fetchedAt;
  el.mineBody.innerHTML = `
    <div class="mine-hero">
      <div class="mine-hero-title">呐喊同人站</div>
      <div class="mine-hero-sub">分享宝可梦同人游戏 · 资源与 GitHub 仓库同步</div>
      <div class="mine-stats">
        <div class="mine-stat"><div class="mine-stat-num">${total}</div><div class="mine-stat-label">收录游戏</div></div>
        <div class="mine-stat"><div class="mine-stat-num">${favs}</div><div class="mine-stat-label">我的收藏</div></div>
        <div class="mine-stat"><div class="mine-stat-num">${seenCount(state.games)}</div><div class="mine-stat-label">待更新</div></div>
      </div>
    </div>
    <div class="menu-group">
      <button class="menu-row" data-action="theme">
        <span class="menu-ic" style="background:var(--primary-soft);color:var(--primary)">${currentTheme() === 'dark' ? ICONS.sun : ICONS.moon}</span>
        <span class="grow">${currentTheme() === 'dark' ? '切换为白天模式' : '切换为黑夜模式'}</span>
        <span style="font-size:11px;color:var(--text-light)">${currentTheme() === 'dark' ? '黑夜' : '白天'}</span>
        <svg class="menu-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 6l6 6-6 6"/></svg>
      </button>
      <button class="menu-row" data-action="refresh">
        <span class="menu-ic" style="background:var(--primary-soft);color:var(--primary)">${ICONS.refresh}</span>
        <span class="grow">检查资源更新</span>
        <span style="font-size:11px;color:var(--text-light)">${cacheTime ? new Date(cacheTime).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' 同步' : ''}</span>
        <svg class="menu-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 6l6 6-6 6"/></svg>
      </button>
      <button class="menu-row" data-action="clear">
        <span class="menu-ic" style="background:var(--warning-soft);color:var(--warning)">${ICONS.broom}</span>
        <span class="grow">清除缓存与更新记录</span>
        <svg class="menu-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 6l6 6-6 6"/></svg>
      </button>
      <button class="menu-row" data-action="appupdate">
        <span class="menu-ic" style="background:var(--primary-soft);color:var(--primary)">${ICONS.update}</span>
        <span class="grow">检查应用更新</span>
        ${state.appUpdate ? '<span class="ver-badge" style="background:var(--danger-soft);color:var(--danger)">有新版</span>' : ''}
        <svg class="menu-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 6l6 6-6 6"/></svg>
      </button>
    </div>
    ${state.appUpdate ? `
    <div class="menu-group app-update-card">
      <div class="app-update-head">
        <div class="app-update-title">发现新版本 v${esc(state.appUpdate.version)}</div>
        <div class="app-update-sub">${esc(state.appUpdate.name || '点击自动下载或前往网盘下载最新安装包')}（当前 v${APP_VERSION}）</div>
      </div>
      <div class="upd-options">${updateOptionsHTML(state.appUpdate)}</div>
    </div>` : ''}
    <div class="menu-group">
      <button class="menu-row" data-action="repo">
        <span class="menu-ic" style="background:var(--surface-mute);color:var(--text-main)">${ICONS.github}</span>
        <span class="grow">GitHub 仓库</span>
        <svg class="menu-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 6l6 6-6 6"/></svg>
      </button>
      <div class="menu-row" style="cursor:default">
        <span class="menu-ic" style="background:var(--success-soft);color:var(--success)">${ICONS.info}</span>
        <span class="grow">关于</span>
        <span style="font-size:11px;color:var(--text-light)">v${APP_VERSION} · ${CONFIG.author}</span>
      </div>
    </div>
    <p class="mine-foot">呐喊同人站 · 作者 ${CONFIG.author}<br>资源来自网络，仅供学习交流<br>请在体验后支持原作者</p>`;
}

/* ---------------- 应用更新检查（软件自身，非资源） ---------------- */
function cmpVersion(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x - y;
  }
  return 0;
}

// 拉取最新 Release：直连 API 失败时走 gh-proxy 线路兜底（国内直连 api.github.com 常超时）
async function fetchLatestRelease() {
  const endpoints = [
    `${CONFIG.api}/releases/latest`,
    `https://gh-proxy.com/${CONFIG.api}/releases/latest`,
    `https://v4.gh-proxy.org/${CONFIG.api}/releases/latest`,
    `https://v6.gh-proxy.org/${CONFIG.api}/releases/latest`,
  ];
  for (const url of endpoints) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12000);
      const res = await fetch(url, {
        signal: ctrl.signal, cache: 'no-store',
        headers: { 'Accept': 'application/vnd.github+json' },
      });
      clearTimeout(timer);
      if (!res.ok) continue;
      return await res.json();
    } catch { /* 换下一条线路 */ }
  }
  throw new Error('release-api-failed');
}

async function checkAppUpdate() {
  try {
    const j = await fetchLatestRelease();
    const latest = String(j.tag_name || '').replace(/^v/i, '');
    if (latest && cmpVersion(latest, APP_VERSION) > 0) {
      return {
        version: latest,
        url: j.html_url,
        name: j.name || '',
        assets: (j.assets || []).map(a => ({
          id: a.id,
          name: a.name || '',
          url: a.browser_download_url || '',
          size: a.size || 0,
        })),
      };
    }
  } catch { /* 网络问题当作无更新处理 */ }
  return null;
}

/* ---------------- 应用更新：平台识别 / 自动下载 / 网盘入口 ---------------- */
function platformInfo() {
  const ua = navigator.userAgent || '';
  if (/android/i.test(ua)) return { key: 'android', label: 'Android', ext: /\.apk$/i };
  if (/windows|win32|win64|wow64/i.test(ua)) return { key: 'windows', label: 'Windows', ext: /\.exe$/i };
  return { key: 'web', label: '', ext: null };
}

function pickUpdateAsset(upd, p) {
  const assets = (upd && upd.assets) || [];
  if (!assets.length) return null;
  if (p.key === 'android' || p.key === 'windows') {
    return assets.find(a => p.ext.test(a.name))
      || assets.find(a => (p.key === 'android' ? /android|apk/i : /windows|win/i).test(a.name))
      || null;
  }
  return null;
}

function autoDownloadUrl(upd) {
  const p = platformInfo();
  const asset = pickUpdateAsset(upd, p);
  return asset ? asset.url : upd.url;
}

// 应用更新选项（1 自动下载 / 2 GitHub Release / 3 夸克网盘 / 4 百度网盘），每项均带「复制链接」
function updateOptionsHTML(upd) {
  if (!upd) return '';
  const p = platformInfo();
  const asset = pickUpdateAsset(upd, p);
  const autoUrl = asset ? asset.url : upd.url;
  const autoLabel = p.key === 'android' ? '自动下载 APK 并安装'
    : p.key === 'windows' ? '自动下载 EXE 并运行'
    : '自动下载安装包';
  return `
    <div class="upd-opt upd-opt-first">
      <button class="upd-main" data-upd-action="auto">${ICONS.download}<span>${autoLabel}</span></button>
      <button class="upd-copy" data-upd-copy="${esc(autoUrl)}">复制链接</button>
    </div>
    <div class="upd-opt">
      <button class="upd-main" data-upd-action="github">${ICONS.github}<span>打开 GitHub Release</span></button>
      <button class="upd-copy" data-upd-copy="${esc(upd.url)}">复制链接</button>
    </div>
    <div class="upd-opt">
      <button class="upd-main" data-upd-action="quark">${ICONS.cloud}<span>打开夸克网盘链接</span></button>
      <button class="upd-copy" data-upd-copy="${esc(UPDATE_LINKS.quark)}">复制链接</button>
    </div>
    <div class="upd-opt">
      <button class="upd-main" data-upd-action="baidu">${ICONS.cloud}<span>打开百度网盘链接<small class="upd-code">提取码 ${UPDATE_LINKS.baiduCode}</small></span></button>
      <button class="upd-copy" data-upd-copy="${esc(UPDATE_LINKS.baidu)}">复制链接</button>
    </div>`;
}

function openExternal(url) {
  if (!url) return;
  // Android WebView 原生桥：交给系统浏览器打开
  if (window.nadaNative && typeof window.nadaNative.openUrl === 'function') {
    try { window.nadaNative.openUrl(url); return; } catch { /* 回退 window.open */ }
  }
  // Windows 桌面端 pywebview：用系统默认浏览器打开
  if (window.pywebview && window.pywebview.api && typeof window.pywebview.api.open_url === 'function') {
    try { window.pywebview.api.open_url(url); return; } catch { /* 回退 window.open */ }
  }
  window.open(url, '_blank', 'noopener');
}

function triggerDownload(url, filename) {
  const a = document.createElement('a');
  a.href = url;
  if (filename) a.download = filename;
  a.target = '_blank';
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => a.remove(), 100);
}

async function autoDownloadUpdate(upd) {
  if (!upd) return;
  const p = platformInfo();
  const asset = pickUpdateAsset(upd, p);
  if (!asset || !asset.url) {
    toast('未找到适配当前平台的安装包，已打开 GitHub Release');
    openExternal(upd.url);
    return;
  }
  const filename = asset.name;
  // Android：原生下载管理器下载 APK，完成后自动拉起安装器；失败自动切换代理线路重试
  if (p.key === 'android' && window.nadaNative && typeof window.nadaNative.downloadUpdate === 'function') {
    try {
      const msg = window.nadaNative.downloadUpdate(asset.url, filename);
      toast(String(msg || '已开始下载安装包…'));
    } catch {
      toast('自动下载失败，请改用网盘或 GitHub 链接');
    }
    return;
  }
  // Windows（pywebview 桌面端）：Python 侧下载 exe 到「下载」目录并自动运行
  if (p.key === 'windows' && window.pywebview && window.pywebview.api && typeof window.pywebview.api.download_update === 'function') {
    try {
      const msg = await window.pywebview.api.download_update(asset.url, filename);
      toast(String(msg || '已开始下载安装包…'));
    } catch {
      toast('自动下载失败，请改用网盘或 GitHub 链接');
    }
    return;
  }
  // 浏览器兜底：直接触发下载
  toast('已开始下载：' + filename);
  triggerDownload(asset.url, filename);
}

function handleUpdateAction(action) {
  const upd = state.appUpdate;
  if (!upd) return;
  if (action === 'auto') autoDownloadUpdate(upd);
  else if (action === 'github') openExternal(upd.url);
  else if (action === 'quark') openExternal(UPDATE_LINKS.quark);
  else if (action === 'baidu') openExternal(UPDATE_LINKS.baidu);
}

function copyLink(url) {
  if (!url) return;
  copyText(url).then(() => toast('链接已复制')).catch(() => toast('复制失败，请长按链接复制'));
}

/* ---------------- 应用更新弹窗 ---------------- */
let updateModalShownFor = null;
function openUpdateModal(upd) {
  if (!upd || !el.updateModal) return;
  el.updateModalVer.textContent = 'v' + upd.version;
  el.updateModalSub.textContent = `当前版本 v${APP_VERSION}${upd.name ? ' · ' + upd.name : ''}`;
  el.updateModalBody.innerHTML = `<div class="upd-options">${updateOptionsHTML(upd)}</div>`;
  el.updateModal.hidden = false;
  requestAnimationFrame(() => el.updateModal.classList.add('open'));
}
function closeUpdateModal() {
  if (!el.updateModal || el.updateModal.hidden) return;
  el.updateModal.classList.remove('open');
  setTimeout(() => { el.updateModal.hidden = true; }, 220);
}
function maybeShowUpdateModal(upd, force = false) {
  if (!upd) return;
  if (!force && updateModalShownFor === upd.version) return;
  updateModalShownFor = upd.version;
  openUpdateModal(upd);
}

/* ---------------- 渲染：详情页 ---------------- */
// 更新记录：由仓库维护者在 game.json 的 updateLog 中填写（字符串或字符串数组均可）
function formatUpdateLog(log) {
  if (log == null) return '';
  const raw = Array.isArray(log) ? log : String(log).split(/\r?\n/);
  const lines = raw.map(s => String(s).trim()).filter(Boolean);
  if (!lines.length) return '';
  if (Array.isArray(log) || lines.length > 1) {
    return `<ul class="update-log-list">${lines.map(s => `<li>${esc(s)}</li>`).join('')}</ul>`;
  }
  return `<p>${esc(lines[0])}</p>`;
}

function renderDetail(g) {
  const cover = g.cover ? assetUrl(g._folder, g.cover) : '';
  // 是否待确认：新收录或版本变化，且用户尚未点「已确认」
  const seen = store.get(LS.seen, {});
  const pendingConfirm = seen[g.id] === undefined || seen[g.id] !== g.version;
  const logHTML = formatUpdateLog(g.updateLog);
  const showUpdateLog = !!logHTML || pendingConfirm;
  el.detailScroll.innerHTML = `
    <div class="detail-hero">
      ${cover ? `<img src="${cover}" alt="${esc(g.title)}" crossorigin="anonymous" data-folder="${esc(g._folder)}" data-path="${esc(g.cover)}">` : ''}
      <div class="detail-hero-info">
        <h2 class="detail-title">${esc(g.title || g.id)}</h2>
        <p class="detail-subtitle">${esc(g.subtitle || '')}</p>
      </div>
    </div>
    <div class="detail-body">
      <div class="detail-chips">
        <span class="detail-chip hl">v${esc(g.version || '1.0')}</span>
        ${(g.tags || []).map(t => `<span class="detail-chip">${esc(t)}</span>`).join('')}
      </div>

      ${showUpdateLog ? `
      <div class="detail-section update-log-section">
        <h3 class="detail-section-title">更新记录</h3>
        <div class="detail-card update-log-card">
          <div class="update-log-text">${logHTML || `<p class="update-log-empty">${pendingConfirm ? '本次更新暂无更新说明' : '暂无更新记录'}</p>`}</div>
          ${pendingConfirm
            ? `<button class="confirm-btn" data-confirm="${esc(g.id)}">${ICONS.check}<span>已确认</span></button>`
            : `<div><span class="confirmed-tag">${ICONS.check}已确认</span></div>`}
        </div>
      </div>` : ''}

      <div class="detail-section">
        <h3 class="detail-section-title">简介</h3>
        <div class="detail-card"><p class="detail-desc">${esc(g.description || '暂无简介')}</p></div>
      </div>

      ${g.authors ? `
      <div class="detail-section">
        <h3 class="detail-section-title">作者</h3>
        <div class="detail-card detail-authors">
          ${g.authors.original ? `<div class="author-row"><span class="author-label">原作者</span><span>${esc(g.authors.original)}</span></div>` : ''}
          ${g.authors.translation ? `<div class="author-row"><span class="author-label">汉化测试</span><span>${esc(g.authors.translation)}</span></div>` : ''}
        </div>
      </div>` : ''}

      ${(g.features || []).length ? `
      <div class="detail-section">
        <h3 class="detail-section-title">游戏特色</h3>
        <div class="detail-card feature-list">
          ${g.features.map(f => `<div class="feature-row"><span class="feature-ic">${ICONS.check}</span><span>${esc(f)}</span></div>`).join('')}
        </div>
      </div>` : ''}

      ${(g.images || []).length ? `
      <div class="detail-section">
        <h3 class="detail-section-title">游戏截图</h3>
        <div class="shots">
          ${g.images.map(p => `<img src="${assetUrl(g._folder, p)}" crossorigin="anonymous" data-folder="${esc(g._folder)}" data-path="${esc(p)}" alt="截图" loading="lazy">`).join('')}
        </div>
      </div>` : ''}

      <div class="detail-section">
        <h3 class="detail-section-title">下载资源</h3>
        <div class="dl-list">
          ${(g.links || []).map(l => `
          <div class="dl-row">
            <span class="dl-ic">${ICONS.cloud}</span>
            <div class="dl-main">
              <div class="dl-name">${esc(l.name || '网盘下载')}</div>
              ${l.code ? `<div class="dl-code">提取码 <b>${esc(l.code)}</b></div>` : `<div class="dl-code">${esc(l.url || '')}</div>`}
            </div>
            <div class="dl-actions">
              <button class="dl-btn ghost" data-dl-copy="${esc(l.url || '')}">复制</button>
              <button class="dl-btn" data-dl-open="${esc(l.url || '')}">打开</button>
            </div>
          </div>`).join('')}
        </div>
      </div>
    </div>`;
  bindImgFallbacks(el.detailScroll);
}

/* ---------------- 详情页打开/关闭（返回键支持） ---------------- */
function openDetail(id) {
  const g = state.games.find(x => x.id === id);
  if (!g) return;
  // 进入详情页不再自动清除更新标识：需用户在更新记录处点击「已确认」
  state.detailId = id;
  renderDetail(g);
  el.detail.hidden = false;
  requestAnimationFrame(() => el.detail.classList.add('open'));
  el.detailScroll.scrollTop = 0;
  // 写入一条历史记录：手机/浏览器返回键会触发 popstate 关闭详情页回到列表，
  // 而不是直接退出应用（详情页只是覆盖层，没有这条记录时返回即离开页面）
  if (!history.state || !history.state.detail) {
    history.pushState({ detail: true }, '', location.href);
  }
}

// 用户点击「已确认」：记录该版本为已读，才消除更新角标/更新提示计数
function confirmGameUpdate(id) {
  const g = state.games.find(x => x.id === id);
  if (!g) return;
  const seen = store.get(LS.seen, {});
  seen[id] = g.version;
  store.set(LS.seen, seen);
  toast('已确认更新');
  renderDetail(g);
  if (state.currentTab === 'home') renderHome();
  if (state.currentTab === 'fav') renderFavList();
  if (state.currentTab === 'mine') renderMine();
}

// 仅做视觉关闭（popstate 到来时由历史记录直接消费，不再回退历史）
function closeDetailVisual() {
  el.detail.classList.remove('open');
  state.detailId = null;
  setTimeout(() => { el.detail.hidden = true; }, 300);
  // 返回列表时重绘（未点确认的游戏角标保留）
  renderHome();
  renderFavList();
}

function closeDetail() {
  // 历史栈里还有详情页记录 → 先 history.back()，由 popstate 统一走 closeDetailVisual，
  // 保证历史栈干净（否则连按两次返回才能退出应用）
  if (history.state && history.state.detail) {
    history.back();
    return;
  }
  closeDetailVisual();
}

// 系统返回键 / 浏览器后退：详情页开着 → 关闭详情页而非退出应用
window.addEventListener('popstate', () => {
  if (!el.detail.hidden) closeDetailVisual();
});

/* ---------------- 数据加载流程 ----------------
   资源同步（资源更新）只在两个时机发生：
   1) 应用启动：refreshGames({ origin: 'startup' })
   2) 用户手动刷新：顶部刷新按钮 / 下拉刷新 / 我的页「检查资源更新」/ 重试按钮
   其它时刻（切换 Tab、打开详情、后台恢复等）一律使用内存或 localStorage 缓存，不自动请求。 */
async function refreshGames({ silent = false, origin = 'manual' } = {}) {
  if (origin !== 'startup' && origin !== 'manual') return;
  if (state.syncing) return;
  state.syncing = true;
  if (!silent) {
    state.loading = true;
    if (state.currentTab === 'home') renderHome();
    el.btnRefresh.classList.add('is-spinning');
  }
  try {
    const games = await loadGames();
    const isFirstRun = !store.get(LS.init, false);
    state.games = games;
    store.set(LS.cache, { games, fetchedAt: Date.now() });
    // 首次安装：静默记录所有版本，不显示更新角标
    if (isFirstRun) {
      const seen = {};
      games.forEach(g => { seen[g.id] = g.version; });
      store.set(LS.seen, seen);
      store.set(LS.init, true);
    }
    state.loadError = false;
  } catch (e) {
    // 拉取失败时回退到本地缓存
    const cache = store.get(LS.cache, null);
    if (cache && Array.isArray(cache.games) && cache.games.length) {
      state.games = cache.games;
      state.loadError = false;
      if (!silent) toast('网络不佳，已展示缓存资源');
    } else {
      state.loadError = true;
    }
  } finally {
    state.syncing = false;
    state.loading = false;
    el.btnRefresh.classList.remove('is-spinning');
    if (state.currentTab === 'home') renderHome();
    if (state.currentTab === 'fav') renderFavList();
    if (state.currentTab === 'mine') renderMine();
  }
}

/* ---------------- Toast ---------------- */
let toastTimer = null;
function toast(msg) {
  el.toast.textContent = msg;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.toast.hidden = true; }, 2200);
}

function copyText(text) {
  // Android WebView 原生桥：系统剪贴板（file:// 页面 navigator.clipboard 常不可用）
  if (window.nadaNative && typeof window.nadaNative.copyText === 'function') {
    try { window.nadaNative.copyText(text); return Promise.resolve(); } catch { /* 回退 */ }
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
  }
  return Promise.resolve(fallbackCopy(text));
}
function fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;opacity:0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); } catch {}
  document.body.removeChild(ta);
}

/* ---------------- Tab 切换 ---------------- */
function switchTab(tab) {
  state.currentTab = tab;
  document.querySelectorAll('.page').forEach(p => p.classList.toggle('active', p.id === 'page-' + tab));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t.dataset.tab === tab));
  if (tab === 'home') renderHome();
  if (tab === 'fav') renderFavList();
  if (tab === 'mine') renderMine();
}

/* ---------------- 下拉刷新 ---------------- */
let pullStartY = 0, pulling = false;
document.addEventListener('touchstart', e => {
  const body = document.querySelector('.page.active .page-body');
  if (state.currentTab === 'home' && body && body.scrollTop <= 0 && !state.loading) {
    pullStartY = e.touches[0].clientY;
    pulling = true;
  }
}, { passive: true });
document.addEventListener('touchmove', e => {
  if (!pulling) return;
  const dy = e.touches[0].clientY - pullStartY;
  if (dy > 20 && dy < 140) el.pull.classList.add('show');
}, { passive: true });
document.addEventListener('touchend', () => {
  if (!pulling) return;
  pulling = false;
  if (el.pull.classList.contains('show')) {
    el.pull.classList.remove('show');
    refreshGames({ silent: true, origin: 'manual' }).then(() => toast('资源列表已刷新'));
  }
});

/* ---------------- 事件绑定 ---------------- */
// TabBar
document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => switchTab(t.dataset.tab)));

// 搜索
el.searchInput.addEventListener('input', () => {
  state.keyword = el.searchInput.value;
  applyFilter();
  renderGameList(el.gameList, el.homeState, state.filtered);
});

// chips（事件委托）
el.tagChips.addEventListener('click', e => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  state.activeTag = chip.dataset.tag;
  renderHome();
});

// 首页：按时间排序（降序/升序切换）
if (el.btnSortDir) {
  el.btnSortDir.addEventListener('click', () => {
    state.sortOrder = state.sortOrder === 'desc' ? 'asc' : 'desc';
    store.set(LS.sortOrder, state.sortOrder);
    renderHome();
    toast(state.sortOrder === 'desc' ? '按时间降序（新 → 旧）' : '按时间升序（旧 → 新）');
  });
}

// 首页：最近更新（仅显示最近三天更新的游戏）
if (el.btnRecent) {
  el.btnRecent.addEventListener('click', () => {
    state.recentOnly = !state.recentOnly;
    renderHome();
    if (state.recentOnly) {
      const n = state.filtered.length;
      toast(n > 0 ? `最近三天更新：${n} 个游戏` : '最近三天没有更新的游戏');
    }
  });
}

// 列表点击：进详情 / 收藏 / 重试
function bindListClick(listEl, stateEl) {
  listEl.addEventListener('click', e => {
    const favBtn = e.target.closest('[data-fav]');
    if (favBtn) {
      e.stopPropagation();
      toggleFav(favBtn.dataset.fav);
      return;
    }
    const card = e.target.closest('.game-card');
    if (card) openDetail(card.dataset.id);
  });
  stateEl.addEventListener('click', e => {
    if (e.target.closest('[data-retry]')) refreshGames({ origin: 'manual' });
  });
}
bindListClick(el.gameList, el.homeState);
bindListClick(el.favList, el.favState);

function toggleFav(id) {
  const favs = store.get(LS.fav, []);
  const i = favs.indexOf(id);
  if (i >= 0) { favs.splice(i, 1); toast('已取消收藏'); }
  else { favs.push(id); toast('已加入收藏'); }
  store.set(LS.fav, favs);
  if (state.currentTab === 'home') renderGameList(el.gameList, el.homeState, state.filtered);
  if (state.currentTab === 'fav') renderFavList();
}

// 详情页
el.detailBack.addEventListener('click', closeDetail);

// 详情页下载/复制/确认（事件委托）
el.detailScroll.addEventListener('click', e => {
  const confirmBtn = e.target.closest('[data-confirm]');
  if (confirmBtn) {
    confirmGameUpdate(confirmBtn.dataset.confirm);
    return;
  }
  const copyBtn = e.target.closest('[data-dl-copy]');
  if (copyBtn) {
    copyLink(copyBtn.dataset.dlCopy);
    return;
  }
  const openBtn = e.target.closest('[data-dl-open]');
  if (openBtn) {
    openExternal(openBtn.dataset.dlOpen);
    return;
  }
});

// 应用更新选项 & 弹窗（全局事件委托：我的页卡片与更新弹窗共用）
document.addEventListener('click', e => {
  const copyBtn = e.target.closest('[data-upd-copy]');
  if (copyBtn) {
    e.preventDefault();
    copyLink(copyBtn.dataset.updCopy);
    return;
  }
  const actBtn = e.target.closest('[data-upd-action]');
  if (actBtn) {
    e.preventDefault();
    handleUpdateAction(actBtn.dataset.updAction);
    return;
  }
  if (e.target.closest('#update-modal-close') || e.target === el.updateModal) {
    closeUpdateModal();
  }
});

// 我的页（事件委托）
el.mineBody.addEventListener('click', async e => {
  const row = e.target.closest('[data-action]');
  if (!row) return;
  const action = row.dataset.action;
  if (action === 'theme') {
    const next = toggleTheme();
    toast(next === 'dark' ? '已切换为黑夜模式' : '已切换为白天模式');
    renderMine();
  }
  if (action === 'refresh') {
    toast('正在检查资源更新…');
    refreshGames({ silent: true, origin: 'manual' }).then(() => {
      toast(seenCount(state.games) > 0 ? '发现新版本资源！' : '已是最新版本');
    });
  }
  if (action === 'clear') {
    localStorage.removeItem(LS.seen);
    localStorage.removeItem(LS.cache);
    localStorage.removeItem(LS.init);
    toast('缓存已清除，下次启动将重新同步');
    renderMine();
  }
  if (action === 'appupdate') {
    toast('正在检查应用更新…');
    const upd = await checkAppUpdate();
    if (upd) {
      state.appUpdate = upd;
      toast(`发现新版本 v${upd.version}！`);
      if (state.currentTab === 'mine') renderMine();
      openUpdateModal(upd);
    } else {
      toast(`已是最新版本（v${APP_VERSION}）`);
    }
  }
  if (action === 'repo') {
    openExternal(`https://github.com/${CONFIG.repo}`);
  }
});

// 手动刷新按钮（用户手动刷新：允许同步资源）
el.btnRefresh.addEventListener('click', () => {
  refreshGames({ silent: true, origin: 'manual' }).then(() => toast('资源列表已刷新'));
});

/* ---------------- 启动 ---------------- */
// 先渲染本地缓存（秒开），再后台同步最新资源
(function init() {
  // 刷新后 history.state 会保留：若残留详情页标记则清掉，避免返回键逻辑错乱
  if (history.state && history.state.detail) history.replaceState(null, '', location.href);
  const cache = store.get(LS.cache, null);
  if (cache && Array.isArray(cache.games) && cache.games.length) {
    state.games = cache.games;
  }
  renderHome();
  renderFavList();
  renderMine();
  // 资源同步：仅启动时执行一次（之后只有用户手动刷新才会再次同步）
  refreshGames({ origin: 'startup' });
  // 启动时静默检查一次应用自身更新（非阻塞，不影响资源同步）
  checkAppUpdate().then(upd => {
    if (upd) {
      state.appUpdate = upd;
      if (state.currentTab === 'mine') renderMine();
      maybeShowUpdateModal(upd);
    }
  });
})();
