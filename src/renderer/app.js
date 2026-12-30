/* global window, document, Image, FormData, FileReader */
(function () {
  'use strict';

  const api = window.flashnest;
  const icon = window.icon;

  const WEBVIEW_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  const DEFAULT_ONLINE = 'https://www.4399.com/';
  const GITHUB_URL = 'https://github.com/gwjczwy/flashnest';
  const CATEGORY_ORDER = ['冒险', '益智', '动作', '射击', '双人', '解谜', '体育', '休闲', '策略', '女生', '装扮', '格斗', '塔防', '棋牌', '经营', '养成', '音乐', '搞笑', '儿童', '其他'];
  const COVER_THEMES = [
    ['#1f9d55', '#0d6b3a', '#8ff0b2'],
    ['#e07b39', '#a8461c', '#ffd7a8'],
    ['#2f7ed8', '#174a8c', '#a9d5ff'],
    ['#8b5cf6', '#4c2ba8', '#d8c6ff'],
    ['#e05263', '#8f2334', '#ffc6ce'],
    ['#0f9b8e', '#075e58', '#a6f4eb'],
    ['#c58b16', '#7a4f06', '#ffe6a3'],
  ];

  const state = {
    games: [],
    prefs: {},
    stats: { count: 0, totalBytes: 0, playCount: 0 },
    runtimes: { players: [], browsers: [] },
    appInfo: {},
    serverBase: '',
    page: 'home',
    localQuery: '',
    localCategory: '全部',
    localSort: 'recent',
    openMenuId: null,
    sniffItems: [],
    sniffSaving: new Set(),
    sniffSaved: {},
    pendingOnlineUrl: null,
    onlineBootstrapped: false,
    onlineLoaded: false,
    webviewReady: false,
    onlineCurrentUrl: '',
    lastSavedOnlineUrl: '',
    modalDraft: null,
    modalCover: '',
    modalLocked: false,
    parsing: false,
    wxScan: null,
    wxScanning: false,
    wxCacheLoading: false,
    wxScanError: '',
    wxScanned: false,
    wxTab: 'local',
    wxSearchQuery: '',
    wxSearching: false,
    wxSearched: false,
    wxSearchedQuery: '',
    wxResults: [],
    wxSearchError: '',
    wxSearchSource: '',
    wxSearchAnonymous: false,
    wxSearchNotice: '',
    wxSearchSeq: 0,
    wxBusy: {},
  };

  // ---------------------------------------------------------------------------
  // 基础工具
  // ---------------------------------------------------------------------------

  const $ = (selector, root) => (root || document).querySelector(selector);
  const $$ = (selector, root) => Array.from((root || document).querySelectorAll(selector));

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function cssUrl(url) {
    return String(url || '').replace(/"/g, '%22').replace(/'/g, '%27').replace(/\)/g, '%29').replace(/\s/g, '%20');
  }

  function formatBytes(bytes) {
    const p = sizeParts(bytes);
    return p.value + ' ' + p.unit;
  }

  function sizeParts(bytes) {
    const n = Math.max(0, Number(bytes) || 0);
    const KB = 1024;
    const MB = KB * 1024;
    const GB = MB * 1024;
    if (n >= GB) return { value: (n / GB).toFixed(1).replace(/\.0$/, ''), unit: 'GB' };
    if (n >= MB) return { value: (n / MB).toFixed(1).replace(/\.0$/, ''), unit: 'MB' };
    if (n >= KB) return { value: (n / KB).toFixed(n >= 100 * KB ? 0 : 1).replace(/\.0$/, ''), unit: 'KB' };
    return { value: String(n), unit: 'B' };
  }

  function formatRelative(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startThat = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const days = Math.round((startToday - startThat) / 86400000);
    if (days <= 0) return '今天';
    if (days === 1) return '昨天';
    if (days < 7) return days + ' 天前';
    return (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }

  function hashString(value) {
    let h = 0;
    for (let i = 0; i < value.length; i++) h = ((h << 5) - h + value.charCodeAt(i)) | 0;
    return Math.abs(h);
  }

  function placeholderCover(title, category) {
    const text = Array.from(String(title || '游').trim())[0] || '游';
    const h = hashString(String(title || '') + String(category || ''));
    const theme = COVER_THEMES[h % COVER_THEMES.length];
    const rotate = 12 + (h % 5) * 7;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="512" height="512">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${theme[0]}"/><stop offset="1" stop-color="${theme[1]}"/></linearGradient>
        <radialGradient id="r" cx="0.78" cy="0.16" r="0.72"><stop offset="0" stop-color="${theme[2]}" stop-opacity="0.65"/><stop offset="1" stop-color="${theme[2]}" stop-opacity="0"/></radialGradient>
      </defs>
      <rect width="256" height="256" rx="56" fill="url(#g)"/><rect width="256" height="256" rx="56" fill="url(#r)"/>
      <g transform="rotate(${rotate} 128 128)" opacity="0.16" fill="none" stroke="#fff" stroke-width="18"><rect x="34" y="34" width="188" height="188" rx="40"/><rect x="74" y="74" width="108" height="108" rx="24"/></g>
      <circle cx="48" cy="208" r="7" fill="#fff" opacity="0.35"/><circle cx="212" cy="54" r="10" fill="#fff" opacity="0.22"/><circle cx="216" cy="196" r="4" fill="#fff" opacity="0.4"/>
      <text x="122" y="154" text-anchor="middle" font-family="PingFang SC,Microsoft YaHei,sans-serif" font-size="104" font-weight="800" fill="#fff">${escapeHtml(text)}</text>
      <text x="128" y="218" text-anchor="middle" font-family="PingFang SC,Microsoft YaHei,sans-serif" font-size="16" font-weight="600" letter-spacing="2" fill="#fff" opacity="0.72">${escapeHtml(category || 'Flash 小游戏')}</text>
    </svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  function logoMark(className) {
    return `<svg class="${className || ''}" viewBox="0 0 64 64" aria-hidden="true">
      <rect x="2" y="2" width="60" height="60" rx="17" fill="url(#fnLogoGrad)"/>
      <rect x="2" y="2" width="60" height="32" rx="17" fill="url(#fnLogoShine)"/>
      <path d="M18 16h23v9H29.5v6.5H39v8.5h-9.5V48H18V16Z" fill="#fff"/>
      <path d="M43 38.5v10.2a.7.7 0 0 0 1.06.6l8.2-5.1a.7.7 0 0 0 0-1.2l-8.2-5.1a.7.7 0 0 0-1.06.6Z" fill="#ffe08a"/>
    </svg>`;
  }

  function hydrateIcons(root) {
    $$('[data-ico]', root || document).forEach((el) => {
      el.innerHTML = icon(el.dataset.ico, Number(el.dataset.size) || 18);
    });
  }

  function coverSrc(game) {
    return `${state.serverBase}/cover/${encodeURIComponent(game.id)}?v=${encodeURIComponent(game.coverFile || 'ph')}`;
  }

  function looksLikeUrl(text) {
    const value = String(text || '').trim();
    if (!value || /\s/.test(value)) return false;
    return /^https?:\/\//i.test(value) || /^[\w-]+(\.[\w-]+)+(\/.*)?$/i.test(value);
  }

  function normalizeNavInput(raw) {
    let value = String(raw || '').trim();
    if (!value) return '';
    const shortcuts = {
      '4399': 'https://www.4399.com/',
      '7k7k': 'https://www.7k7k.com/',
    };
    if (shortcuts[value.toLowerCase()]) return shortcuts[value.toLowerCase()];
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = 'https://' + value;
    try {
      const u = new URL(value);
      if (!/^https?:$/i.test(u.protocol)) return '';
      return u.toString();
    } catch {
      return '';
    }
  }

  function prettyHost(url) {
    try {
      return new URL(url).hostname.replace(/^www\./i, '');
    } catch {
      return '';
    }
  }

  async function resolvePreviewCover(url, title, category) {
    const fallback = placeholderCover(title, category);
    if (!url || !/^https?:\/\//i.test(url)) return fallback;
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        resolve(ok ? url : fallback);
      };
      const img = new Image();
      img.onload = () => finish(true);
      img.onerror = () => finish(false);
      img.src = encodeURI(url);
      setTimeout(() => finish(false), 3200);
    });
  }

  // ---------------------------------------------------------------------------
  // 轻提示与弹窗
  // ---------------------------------------------------------------------------

  function showToast(message, type) {
    const stack = $('#toast-stack');
    if (!stack) return;
    const kind = type || 'success';
    const iconName = kind === 'error' ? 'alert' : kind === 'info' ? 'info' : 'checkCircle';
    const el = document.createElement('div');
    el.className = 'toast ' + kind;
    el.innerHTML = `${icon(iconName, 17)}<span>${escapeHtml(message)}</span>`;
    stack.appendChild(el);
    while (stack.children.length > 4) stack.removeChild(stack.firstElementChild);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 260);
    }, kind === 'error' ? (String(message).length > 40 ? 7200 : 4200) : (String(message).length > 40 ? 5600 : 2800));
  }

  function openModal(html, className) {
    const root = $('#modal-root');
    root.innerHTML = `<div class="modal-backdrop" data-modal-backdrop><div class="modal ${className || ''}" role="dialog" aria-modal="true">${html}</div></div>`;
    const backdrop = root.firstElementChild;
    backdrop.addEventListener('mousedown', (e) => {
      if (e.target === backdrop) closeModal();
    });
    $$('[data-close]', root).forEach((btn) => btn.addEventListener('click', closeModal));
  }

  function closeModal() {
    if (state.modalLocked) return;
    $('#modal-root').innerHTML = '';
    state.modalDraft = null;
    state.modalCover = '';
  }

  function setButtonBusy(btn, label) {
    if (!btn) return () => {};
    const original = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span>${escapeHtml(label || '处理中…')}`;
    return () => {
      btn.disabled = false;
      btn.innerHTML = original;
    };
  }

  function copyText(text) {
    // 仅用于欢迎页的提示；不涉及剪贴板读取
    return String(text || '');
  }

  // ---------------------------------------------------------------------------
  // 状态同步
  // ---------------------------------------------------------------------------

  async function refreshState() {
    const res = await api.getState();
    if (!res || !res.ok) {
      showToast('读取本地库失败，请重启应用再试', 'error');
      return;
    }
    applyState(res);
  }

  function applyState(res) {
    state.games = Array.isArray(res.games) ? res.games : [];
    state.prefs = res.prefs || {};
    state.stats = res.stats || state.stats;
    state.runtimes = res.runtimes || state.runtimes;
    state.appInfo = res.appInfo || state.appInfo;
    if (res.serverBase) state.serverBase = res.serverBase;
    applyLayoutPrefs();
    renderSidebar();
    if (state.page === 'home') renderHome();
    else if (state.page === 'local') renderLocal();
    else if (state.page === 'online') renderOnlineDynamic();
    else if (state.page === 'wx') renderWx();
    else if (state.page === 'settings') renderSettings();
  }

  /** 「本地游戏」只算 4399 / 7k7k 这类 Flash / H5 游戏；微信小游戏在它自己的页面里管理。 */
  function localGames() {
    return (state.games || []).filter((g) => g && g.kind !== 'wxgame');
  }

  /** 本地游戏页 / 首页 / 侧栏用的统计（排除微信小游戏）。 */
  function localStats() {
    const games = localGames();
    return {
      count: games.length,
      totalBytes: games.reduce((sum, g) => sum + (Number(g.size) || 0), 0),
      playCount: games.reduce((sum, g) => sum + (Number(g.playCount) || 0), 0),
    };
  }

  function renderSidebar() {
    const stats = localStats();
    const count = stats.count;
    const navCount = $('#nav-count');
    if (navCount) navCount.textContent = String(count);
    const size = formatBytes(stats.totalBytes);
    const sideSize = $('#side-size');
    if (sideSize) sideSize.textContent = size;
    const bar = $('#side-size-bar');
    if (bar) {
      const pct = stats.totalBytes > 0 ? Math.max(4, Math.min(100, (stats.totalBytes / (200 * 1024 * 1024)) * 100)) : 0;
      bar.style.width = pct + '%';
    }
  }

  // 左右两侧都可收起：侧栏缩成图标栏，嗅探结果缩成一条窄栏
  function applyLayoutPrefs() {
    const collapsed = !!state.prefs.sidebarCollapsed;
    const shell = $('.app-shell');
    if (shell) shell.classList.toggle('sidebar-collapsed', collapsed);
    const toggle = $('#sidebar-toggle');
    if (toggle) {
      const label = collapsed ? '展开侧栏' : '收起侧栏';
      toggle.title = label;
      toggle.setAttribute('aria-label', label);
    }
    const panel = $('#sniff-panel');
    if (panel) panel.classList.toggle('collapsed', state.prefs.sniffCollapsed !== false);
  }

  function recordGameUpdate(updated) {
    if (!updated) return;
    const idx = state.games.findIndex((g) => g.id === updated.id);
    if (idx >= 0) state.games[idx] = updated;
    state.stats = {
      ...state.stats,
      ...localStats(),
    };
  }

  // ---------------------------------------------------------------------------
  // 导航
  // ---------------------------------------------------------------------------

  function go(page, options) {
    const opts = options || {};
    const target = ['home', 'local', 'online', 'wx', 'settings'].includes(page) ? page : 'home';
    state.page = target;
    state.openMenuId = null;
    $$('.page').forEach((p) => p.classList.toggle('active', p.dataset.page === target));
    $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.nav === target));
    const activePage = $('#page-' + target);
    if (activePage) activePage.scrollTop = 0;

    if (target === 'home') renderHome();
    else if (target === 'local') renderLocal();
    else if (target === 'online') enterOnline();
    else if (target === 'wx') enterWx();
    else if (target === 'settings') renderSettings();

    if (!opts.skipSave) {
      api.updatePrefs({ lastPage: target }).then((res) => {
        if (res && res.ok) state.prefs = res.prefs;
      }).catch(() => {});
    }
  }

  function openOnlineUrl(url) {
    state.pendingOnlineUrl = url || null;
    go('online');
  }

  function enterOnline() {
    renderOnlineDynamic();
    syncSniffList();
    if (state.pendingOnlineUrl) {
      const target = state.pendingOnlineUrl;
      state.pendingOnlineUrl = null;
      navigateWebview(target);
      return;
    }
    if (!state.onlineBootstrapped) {
      navigateWebview(state.prefs.lastOnlineUrl || DEFAULT_ONLINE);
    }
  }

  // ---------------------------------------------------------------------------
  // 首页
  // ---------------------------------------------------------------------------

  function renderHome() {
    const host = $('#home-content');
    if (!host) return;
    const games = localGames();
    const hasGames = games.length > 0;
    const recent = recentGames(games).slice(0, 6);
    const stats = localStats();
    const size = sizeParts(stats.totalBytes);
    const playCount = stats.playCount;

    const recentHtml = hasGames
      ? `<div class="recent-grid">${recent.map(recentItemHtml).join('')}</div>`
      : `<div class="recent-empty">
          <div class="recent-empty-art">${icon('gift', 27)}</div>
          <h3>本地库还是空的</h3>
          <p>在「在线游戏」里逛 4399、7k7k，或者直接粘贴一个游戏页链接；保存过的游戏会排在这里，下次点开就能玩。</p>
          <div class="recent-empty-actions">
            <button class="btn btn-primary btn-sm" data-action="go-online" type="button">${icon('compass')}去在线找游戏</button>
            <button class="btn btn-white btn-sm" data-action="import-swf" type="button">${icon('upload')}导入本地 SWF</button>
          </div>
        </div>`;

    host.innerHTML = `
      <section class="hero-card">
        <div class="hero-inner">
          ${logoMark('hero-logo')}
          <h1>${hasGames ? '想玩的那一关，一直都在。' : '把童年小游戏，收进本地抽屉。'}</h1>
          <p class="hero-sub">${hasGames
            ? `本地已经收藏了 <b>${games.length}</b> 款小游戏。想重温旧游戏，粘贴游戏页链接就能继续收；也可以直接搜索本地库。`
            : '在 4399、7k7k 看到喜欢的 Flash 小游戏，一键保存到本地；下次打开，不用再等加载。'}</p>
          <form id="hero-form" class="hero-search-row" autocomplete="off">
            <div class="hero-search">
              ${icon('search', 19)}
              <input id="hero-input" type="text" placeholder="搜索本地游戏，或粘贴小游戏网址…" autocomplete="off" spellcheck="false" aria-label="搜索本地游戏或粘贴网址">
              <button class="hero-clear" id="hero-clear" type="button" hidden aria-label="清空">${icon('close', 13)}</button>
            </div>
            <button class="hero-search-btn" id="hero-submit" type="submit">${icon('search')}搜索</button>
          </form>
          <div class="hero-hint">
            ${icon('shield')} 支持 <b>4399</b>、<b>7k7k</b><span class="sep"></span>粘贴任意小游戏页链接<span class="sep"></span>自动识别 SWF 加载器<span class="sep"></span>直接输入文字可搜本地库
          </div>
        </div>
      </section>

      <section class="home-card recent-card">
        <div class="section-head">
          <h2>最近启动 <small>${hasGames ? '接着上次的进度继续' : '你的本地游戏会出现在这里'}</small></h2>
          ${hasGames ? `<button class="link-btn" data-action="go-local" type="button">全部游戏 ${icon('arrowRight', 14)}</button>` : ''}
        </div>
        ${recentHtml}
      </section>

      <div class="home-bottom">
        <section class="home-card">
          <div class="section-head">
            <h2>在线站点 <small>边逛边嗅探</small></h2>
            <button class="link-btn" data-action="go-online" type="button">打开在线游戏 ${icon('arrowRight', 14)}</button>
          </div>
          <div class="site-list">
            <button class="site-row" data-action="open-site" data-url="https://www.4399.com/" type="button">
              <span class="site-logo s4399">4399</span>
              <span class="site-row-text"><strong>4399 小游戏</strong><span>双人、冒险、益智，经典 Flash 集中地</span></span>
              <span class="site-row-tag">已适配</span>
              <span class="site-row-arrow">${icon('chevronRight', 16)}</span>
            </button>
            <button class="site-row" data-action="open-site" data-url="https://www.7k7k.com/" type="button">
              <span class="site-logo s7k7k">7k7k</span>
              <span class="site-row-text"><strong>7k7k 小游戏</strong><span>冒险、解谜、女生小游戏，直接带 SWF 地址</span></span>
              <span class="site-row-tag">已适配</span>
              <span class="site-row-arrow">${icon('chevronRight', 16)}</span>
            </button>
            <button class="site-row" data-action="open-online" type="button">
              <span class="site-logo sany">${icon('globe', 18)}</span>
              <span class="site-row-text"><strong>其他小游戏网站</strong><span>粘贴任意网址，自动嗅探页面里的 Flash 游戏</span></span>
              <span class="site-row-tag">自动嗅探</span>
              <span class="site-row-arrow">${icon('chevronRight', 16)}</span>
            </button>
          </div>
        </section>

        <section class="home-card">
          <div class="section-head">
            <h2>收藏概览 <small>只保存在这台电脑</small></h2>
          </div>
          <div class="stats-grid">
            <div class="stat-tile"><div class="stat-num">${games.length}<small>款</small></div><div class="stat-label">本地游戏</div></div>
            <div class="stat-tile"><div class="stat-num">${escapeHtml(size.value)}<small>${escapeHtml(size.unit)}</small></div><div class="stat-label">已占空间</div></div>
            <div class="stat-tile"><div class="stat-num">${playCount}<small>次</small></div><div class="stat-label">累计启动</div></div>
          </div>
          <div class="stats-note">${icon('info', 14)}<span>保存的就是当时那一版游戏，站点之后下架或改版，也不影响本地启动。</span></div>
        </section>
      </div>`;
  }

  function recentGames(games) {
    return games.slice().sort((a, b) => {
      const ta = new Date(a.lastPlayedAt || a.createdAt || 0).getTime();
      const tb = new Date(b.lastPlayedAt || b.createdAt || 0).getTime();
      return tb - ta;
    });
  }

  function recentItemHtml(game) {
    const cover = coverSrc(game);
    const meta = game.playCount > 0 ? `玩过 ${game.playCount} 次` : '还没玩过';
    return `<article class="recent-item entry-row" data-action="play" data-id="${escapeHtml(game.id)}" title="点击启动 ${escapeHtml(game.title)}">
      <span class="entry-icon" style="background-image:url('${escapeHtml(cover)}')"></span>
      <span class="entry-info">
        <span class="entry-title"><span class="entry-title-text">${escapeHtml(game.title)}</span></span>
        <span class="entry-meta">${meta} · ${escapeHtml(game.category || '其他')}</span>
      </span>
      <button class="entry-del-btn" data-action="delete" data-id="${escapeHtml(game.id)}" type="button" title="删除游戏" aria-label="删除 ${escapeHtml(game.title)}">${icon('trash', 15)}</button>
    </article>`;
  }

  async function handleHeroSearch() {
    if (state.parsing) return;
    const input = $('#hero-input');
    if (!input) return;
    const value = input.value.trim();
    if (!value) {
      state.localQuery = '';
      state.localCategory = '全部';
      go('local');
      return;
    }
    if (looksLikeUrl(value)) {
      const btn = $('#hero-submit');
      const restore = setButtonBusy(btn, '解析中…');
      $('#hero-clear').hidden = true;
      await parseUrlWithFeedback(value, null);
      restore();
      if ($('#hero-input')) $('#hero-clear').hidden = !$('#hero-input').value;
      return;
    }
    state.localQuery = value;
    state.localCategory = '全部';
    go('local');
  }

  // ---------------------------------------------------------------------------
  // 解析流程
  // ---------------------------------------------------------------------------

  function withTimeout(promise, ms, label) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${label}超时了，请检查网络后再试一次`)), ms);
      Promise.resolve(promise).then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
    });
  }

  // 右上角按钮：嗅探当前页面并下载游戏本体到本地（不自动打开游戏窗口）
  async function sniffAndDownloadCurrentPage(btn) {
    if (state.parsing) return;
    const url = state.onlineCurrentUrl || ($('#wb-address') && $('#wb-address').value) || '';
    if (!/^https?:\/\//i.test(url)) {
      showToast('先打开一个游戏页面，再点「嗅探并下载」', 'info');
      return;
    }
    state.parsing = true;
    const restore = btn ? setButtonBusy(btn, '正在嗅探下载…') : null;
    if (btn) btn.disabled = true;
    // 下载前先查重：这个游戏页已经保存过（或正在保存）就不重复解析/下载
    const pageKey = onlineGameKey(url);
    const already = pageKey ? findSavedGameByPageKey(pageKey) : null;
    if (already) {
      showToast('已在本地库里：' + already.title + '，不用重复下载', 'info');
      state.parsing = false;
      if (restore) restore();
      if (btn) btn.disabled = false;
      return;
    }
    if (pageKey && onlineSavingKeys.has(pageKey)) {
      showToast('这个游戏正在保存中，请稍候…', 'info');
      state.parsing = false;
      if (restore) restore();
      if (btn) btn.disabled = false;
      return;
    }
    if (pageKey) onlineSavingKeys.add(pageKey);
    try {
      await syncSniffList();
      let parsed = null;
      try { parsed = await withTimeout(api.parseUrl(url), 45000, '解析游戏页'); } catch { parsed = null; }
      if (parsed && parsed.ok && parsed.draft) {
        const draft = parsed.draft;
        if (api.sniffAdd) {
          const swf = draft.swfUrl || (draft.source && draft.source.swfUrl) || '';
          if (/\.swf(?:$|[?#])/i.test(swf)) {
            await api.sniffAdd({ url: swf, title: draft.title || '', pageUrl: (draft.source && draft.source.pageUrl) || url, size: Number(draft.size) || 0 }).catch(() => {});
          }
        }
        const saved = await withTimeout(api.saveDraft({ token: draft.token, draft }), 45000, '保存游戏');
        if (saved && saved.ok) {
          await refreshState();
          await syncSniffList();
          showToast((saved.duplicate ? '已在本地库里：' : '已嗅探并下载：') + saved.game.title, saved.duplicate ? 'info' : 'success');
          return;
        }
        if (draft.kind === 'h5') {
          showToast((saved && saved.error && saved.error.message) || '下载失败，请稍后再试', 'error');
          return;
        }
      }
      // 其他小游戏站解析器没命中时，用当前页面嗅探到的 SWF 逐个尝试保存
      const pageItems = state.sniffItems.filter((it) => it && it.url && (!it.pageUrl || it.pageUrl === url || it.pageUrl === state.onlineCurrentUrl));
      const candidates = pageItems.length ? pageItems : state.sniffItems;
      let lastErr = '';
      for (const item of candidates.slice(0, 6)) {
        let res = null;
        try {
          res = await withTimeout(api.saveSniffed({
            swfUrl: item.url,
            pageUrl: item.pageUrl || url,
            title: item.title || '',
            category: '其他',
            coverUrl: '',
          }), 30000, '保存游戏');
        } catch (e) { res = null; }
        if (res && res.ok) {
          await refreshState();
          await syncSniffList();
          showToast((res.duplicate ? '已在本地库里：' : '已嗅探并下载：') + res.game.title, res.duplicate ? 'info' : 'success');
          return;
        }
        lastErr = (res && res.error && res.error.message) || '';
      }
      showToast(lastErr || '这个页面没有嗅探到可下载的单机游戏', 'error');
    } catch (error) {
      showToast('嗅探下载失败：' + (error && error.message ? error.message : '未知错误'), 'error');
    } finally {
      state.parsing = false;
      if (pageKey) onlineSavingKeys.delete(pageKey);
      if (restore) restore();
      if (btn) btn.disabled = false;
    }
  }

  async function parseUrlWithFeedback(rawUrl, btn) {
    if (state.parsing) return;
    const url = String(rawUrl || '').trim();
    if (!url) {
      showToast('先粘贴一个小游戏页面链接', 'info');
      return;
    }
    state.parsing = true;
    const restore = btn ? setButtonBusy(btn, '解析中…') : null;
    if (btn) btn.disabled = true;
    try {
      const res = await withTimeout(api.parseUrl(url), 60000, '解析游戏页');
      if (!res || !res.ok) {
        showParseError(res && res.error);
        return;
      }
      await openParseModal(res.draft);
    } catch (error) {
      showToast('解析过程中出了点问题：' + (error && error.message ? error.message : '未知错误'), 'error');
    } finally {
      state.parsing = false;
      if (restore) restore();
    }
  }

  function showParseError(error) {
    const code = (error && error.code) || 'UNKNOWN';
    const message = (error && error.message) || '解析没有成功，请稍后再试。';
    let title = '解析没有成功';
    let kicker = '没有找到游戏';
    let tips = '小提示：先点进具体游戏详情页再试；不少新游戏是 HTML5 或 Unity 制作，本身不是 Flash，因此不能被 Flash 播放器保存到本地。';
    if (code === 'INVALID_URL') {
      title = '这个链接好像不完整';
      kicker = '链接有误';
      tips = '正确的游戏页链接一般以 https:// 开头，例如 https://www.4399.com/flash/17826.htm 。';
    } else if (code === 'UNSUPPORTED_PAGE' || code === 'NO_SWF') {
      title = '没有在这个页面找到可保存的游戏';
      tips = '可能是游戏专题页、需要登录后才能进入的页面，或者 HTML5 / Unity 入口藏在更深的页面里。先点进具体游戏页再解析；也可以直接在在线页面里浏览，加载到的 .swf 会被自动嗅探，4399 的 H5 / Unity 网页游戏会走 H5 保存流程。';
    } else if (code === 'H5_LOGIN_REQUIRED') {
      title = '这个 H5 游戏需要先登录';
      tips = '请到「在线游戏」页打开 4399 并登录一次（登录态会记住），然后回来重新解析、保存即可。';
    } else if (code === 'H5_CAPTURE_FAILED') {
      title = 'H5 游戏资源没有抓取成功';
      tips = '可能是页面加载太慢或被站点限制；稍后重试一次。也可以先在「在线游戏」页打开这个游戏页面确认能正常显示，再回来保存。';
    } else if (code === 'NETWORK' || code === 'TIMEOUT' || code === 'HTTP_ERROR') {
      title = '页面没有打开';
      kicker = '网络问题';
      tips = '请确认网络连接正常、网址可以访问后再试。4399 等站点偶尔会限制访问频率，稍等片刻通常就能恢复。';
    } else if (code === 'DOWNLOAD_FAILED') {
      title = '找到了游戏，但下载没成功';
      kicker = '下载失败';
      tips = '游戏资源可能已经失效，或者站点限制了外部访问。可以稍后再试，或在在线页面里播放一次，让嗅探器捕获实际加载的 .swf。';
    }
    openModal(`
      <button class="modal-close" data-close type="button" aria-label="关闭">${icon('close', 15)}</button>
      <div class="modal-body">
        <span class="modal-kicker amber">${icon('info', 12)} ${escapeHtml(kicker)}</span>
        <div class="notice-art amber">${icon('alert', 29)}</div>
        <h2 class="modal-title">${escapeHtml(title)}</h2>
        <p class="modal-desc">${escapeHtml(message)}</p>
        <div class="parse-note">${icon('sparkles', 14)}<span>${escapeHtml(tips)}</span></div>
        <div class="modal-actions">
          <button class="btn btn-ghost" data-close type="button">知道了</button>
          <button class="btn btn-primary" data-modal-action="go-online" type="button">${icon('compass')}去在线页看看</button>
        </div>
      </div>`);
    const goOnlineBtn = $('#modal-root [data-modal-action="go-online"]');
    if (goOnlineBtn) goOnlineBtn.addEventListener('click', () => { closeModal(); go('online'); });
  }

  async function openParseModal(draft) {
    if (!draft) return;
    state.modalDraft = draft;
    const isH5 = draft.kind === 'h5';
    const cover = await resolvePreviewCover(draft.coverUrl, draft.title, draft.category);
    state.modalCover = cover;
    const siteName = (draft.source && draft.source.siteName) || '小游戏网站';
    const pageUrl = (draft.source && draft.source.pageUrl) || draft.swfUrl || '';
    const chain = Array.isArray(draft.loaderChain) ? draft.loaderChain : [];
    const sourceRow = isH5
      ? `<div class="parse-source-row"><span>游戏入口</span><code title="${escapeHtml(draft.entryUrl || '')}">${escapeHtml(draft.entryUrl || '')}</code></div>`
      : `<div class="parse-source-row"><span>游戏文件</span><code title="${escapeHtml(draft.swfUrl || '')}">${escapeHtml(draft.swfUrl || '')}</code></div>
          ${chain.length > 1 ? `<div class="parse-source-row"><span>加载器</span><code title="${escapeHtml(chain.join(' → '))}">已自动穿过 ${chain.length} 层加载器，定位到真正的游戏文件</code></div>` : ''}`;
    const note = isH5
      ? '保存时会把网页游戏的页面、脚本、图片和音频抓取到本地（大约 10–30 秒）；之后不依赖原站点，离线也能启动。需要登录的 H5 页游请先在「在线游戏」页登录 4399。'
      : '保存时会把 SWF 和封面复制到本地，之后不依赖原站点，也不需要每次重新加载。';
    openModal(`
      <button class="modal-close" data-close type="button" aria-label="关闭">${icon('close', 15)}</button>
      <div class="modal-body">
        <span class="modal-kicker">${icon('sparkles', 12)} 解析成功 · 可以保存${isH5 ? ' · H5 网页游戏' : ''}</span>
        <div class="parse-top">
          <div class="parse-cover" style="background-image:url('${escapeHtml(cssUrl(cover))}')"></div>
          <div class="parse-info">
            <h2 class="parse-title">${escapeHtml(draft.title)}</h2>
            <div class="parse-tags">
              <span class="tag-pill green">${icon('checkCircle', 12)} ${escapeHtml(siteName)}</span>
              <span class="tag-pill">${escapeHtml(draft.category || '其他')}</span>
              ${isH5
                ? `<span class="tag-pill">${icon('globe', 12)} H5 / Unity Web</span><span class="tag-pill">保存时抓取资源</span>`
                : `<span class="tag-pill">${escapeHtml(formatBytes(draft.size))}</span><span class="tag-pill">${Number(draft.width) || 800} × ${Number(draft.height) || 600}</span>`}
            </div>
          </div>
        </div>
        <div class="parse-source">
          <div class="parse-source-row"><span>来源页面</span><code title="${escapeHtml(pageUrl)}">${escapeHtml(pageUrl)}</code></div>
          ${sourceRow}
        </div>
        <div class="parse-note">${icon('shield', 14)}<span>${escapeHtml(note)}</span></div>
        <div class="modal-actions">
          <button class="btn btn-ghost" data-close type="button">取消</button>
          <span class="spacer"></span>
          <button class="btn btn-white" data-modal-action="save-only" type="button">${icon('download')}仅保存到本地</button>
          <button class="btn btn-primary" data-modal-action="save-play" type="button">${icon('play')}保存并启动</button>
        </div>
      </div>`, 'wide');
    $$('#modal-root [data-modal-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const playAfter = btn.dataset.modalAction === 'save-play';
        await saveDraftFromModal(playAfter, btn);
      });
    });
  }

  async function saveDraftFromModal(playAfter, triggerBtn) {
    const draft = state.modalDraft;
    if (!draft || state.modalLocked) return;
    state.modalLocked = true;
    const allButtons = $$('#modal-root .modal-actions .btn');
    const isH5 = draft.kind === 'h5';
    const restore = setButtonBusy(triggerBtn, isH5
      ? (playAfter ? '正在抓取资源并启动…' : '正在抓取 H5 资源…')
      : (playAfter ? '保存并启动…' : '正在保存…'));
    allButtons.forEach((b) => { if (b !== triggerBtn) b.disabled = true; });
    try {
      const res = await withTimeout(api.saveDraft({ token: draft.token, draft }), isH5 ? 120000 : 60000, '保存游戏');
      if (!res || !res.ok) {
        showToast((res && res.error && res.error.message) || '保存失败，请稍后再试', 'error');
        restore();
        allButtons.forEach((b) => { b.disabled = false; });
        state.modalLocked = false;
        return;
      }
      const game = res.game;
      state.modalLocked = false;
      closeModal();
      await refreshState();
      showToast(res.duplicate ? `「${game.title}」已经在本地库里了` : `已保存到本地：${game.title}`, res.duplicate ? 'info' : 'success');
      if (playAfter) await playGame(game.id);
    } catch (error) {
      showToast('保存时出了点问题：' + (error && error.message ? error.message : '未知错误'), 'error');
      restore();
      allButtons.forEach((b) => { b.disabled = false; });
      state.modalLocked = false;
    }
  }

  // ---------------------------------------------------------------------------
  // 启动游戏 & 无 Flash 时的引导
  // ---------------------------------------------------------------------------

  // 旧版嗅探可能把 4399 的占位/检测 SWF（/jss/objtest.swf，约 484 字节）当成游戏保存；
  // 这种记录打开只会白屏，播放前先用它的来源页重新解析并修复成真实游戏文件。
  function isJunkSavedGame(g) {
    if (!g) return true;
    const urls = [g.swfUrl, g.source && g.source.swfUrl, g.source && g.source.finalSwfUrl];
    if (urls.some((u) => u && /(?:^|\/)jss\/|(?:^|\/)(?:objtest|detect|flashcheck|checkflash|cell)\w*\.swf$/i.test(String(u)))) return true;
    const size = Number(g.size) || 0;
    if (size > 0 && size < 900) return true;
    // 550x12 之类的极小画幅 SWF 是 4399 页面辅助文件，不是游戏本体
    const w = Number(g.width) || 0;
    const h = Number(g.height) || 0;
    if (w > 0 && w < 60) return true;
    if (h > 0 && h < 60) return true;
    return false;
  }

  async function playGame(id, options) {
    const target = Array.isArray(state.games) ? state.games.find((g) => g.id === id) : null;
    const sourcePage = target && target.source && (target.source.pageUrl || target.source.truePage);
    if (target && isJunkSavedGame(target) && /^https?:\/\//i.test(sourcePage || '')) {
      showToast('这个游戏之前保存的是页面辅助文件，正在重新解析真正的游戏…', 'info');
      try {
        const parsed = await withTimeout(api.parseUrl(sourcePage), 60000, '解析游戏页');
        if (parsed && parsed.ok && parsed.draft) {
          // 可能是修正后的 Flash，也可能是被误存成 Flash 的 H5 游戏（如《火柴人试炼地13》）
          const saved = await withTimeout(api.saveDraft({ token: parsed.draft.token, draft: parsed.draft }), 60000, '保存游戏');
          if (saved && saved.ok && saved.game && saved.game.id !== id) {
            await refreshState();
            showToast('已修复为真实游戏：' + saved.game.title, 'success');
            return playGame(saved.game.id, options);
          }
        }
      } catch (error) {
        // 下面统一提示
      }
      showToast('这个游戏之前保存的不是游戏本体，重新解析失败；请到在线页重新保存一次', 'error');
      return;
    }
    const res = await api.play(id, options || {});
    if (res && res.ok) {
      recordGameUpdate(res.game);
      renderSidebar();
      if (state.page === 'home') renderHome();
      else if (state.page === 'local') renderLocalBody();
      else if (state.page === 'online') renderOnlineDynamic();
      else if (state.page === 'wx') renderWx();
      // 同步一次统计数字（播放次数、最近启动）
      api.getState().then((fresh) => { if (fresh && fresh.ok) applyState(fresh); }).catch(() => {});
      if (res.engine === 'compatible') showToast('已用内置兼容内核打开游戏', 'info');
      else if (res.engine === 'h5') showToast('已打开 H5 小游戏', 'success');
      else if (res.engine === 'wxgame') showToast('已打开微信小游戏', 'success');
      else if (res.engine === 'player') showToast('已用本机 Flash 播放器启动游戏', 'success');
      else if (res.engine === 'browser') showToast('已用支持 Flash 的浏览器打开本地游戏', 'success');
      return;
    }
    if (res && res.code === 'NO_FLASH_RUNTIME') {
      openGuideModal(id, res.message);
      return;
    }
    const msg = (res && res.error && res.error.message) || (res && res.message) || '启动失败，请稍后再试';
    showToast(msg, 'error');
    if (res && res.error && res.error.code === 'FILE_MISSING') refreshState();
  }

  function openGuideModal(gameId, message) {
    const game = state.games.find((g) => g.id === gameId);
    if (!game) return;
    const generic = !message || message === 'NO_FLASH_RUNTIME' || /还没有检测到可用的\s*Flash\s*(?:播放环境|运行时)/i.test(message);
    const intro = generic ? '' : message;
    openModal(`
      <button class="modal-close" data-close type="button" aria-label="关闭">${icon('close', 15)}</button>
      <div class="modal-body">
        <span class="modal-kicker amber">${icon('info', 12)} 还差一个播放环境</span>
        <h2 class="modal-title">这台电脑还没有检测到可用的 Flash</h2>
        <p class="modal-desc">${escapeHtml(intro || '要启动「' + game.title + '」，需要本机 Flash 播放器或支持 Flash 的浏览器。你可以在下面三种方式里选一种：')}</p>
        <div class="guide-options">
          <div class="guide-option recommended">
            <span class="guide-num">${icon('monitor', 17)}</span>
            <div class="guide-option-text">
              <strong>用内置兼容内核先试玩</strong>
              <span>随应用附带的离线兼容内核，不用安装任何东西，大多数经典小游戏都能直接运行。</span>
            </div>
            <button class="btn btn-primary" data-guide="compatible" type="button">立即试玩</button>
          </div>
          <div class="guide-option">
            <span class="guide-num">${icon('zap', 17)}</span>
            <div class="guide-option-text">
              <strong>使用本机 Flash 独立播放器</strong>
              <span>已经装了 flashplayer.exe 的话可以直接选择它，之后本地游戏都会用它启动。</span>
            </div>
            <button class="btn btn-white" data-guide="player" type="button">选择程序</button>
          </div>
          <div class="guide-option">
            <span class="guide-num">${icon('globe', 17)}</span>
            <div class="guide-option-text">
              <strong>使用支持 Flash 的浏览器</strong>
              <span>360 极速 / 安全、QQ、搜狗等浏览器；应用会在本地播放页里打开游戏。</span>
            </div>
            <button class="btn btn-white" data-guide="browser" type="button">选择程序</button>
          </div>
        </div>
        <div class="parse-note">${icon('shield', 14)}<span>默认就是内置兼容内核，直接用一个窗口运行；对 Flash 行为要求苛刻的游戏，可在「设置 → 启动方式」里改用本机 Flash。</span></div>
        <div class="modal-actions">
          <button class="btn btn-ghost" data-close type="button">先不启动</button>
        </div>
      </div>`, 'wide');

    $$('#modal-root [data-guide]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const kind = btn.dataset.guide;
        if (kind === 'compatible') {
          closeModal();
          await playGame(gameId, { engine: 'compatible' });
          return;
        }
        const restore = setButtonBusy(btn, '选择中…');
        try {
          const picked = await api.chooseExecutable(kind);
          if (!picked || !picked.ok) {
            if (picked && !picked.canceled) showToast((picked.error && picked.error.message) || '没有选中可用的程序', 'error');
            restore();
            return;
          }
          const patch = kind === 'player'
            ? { playerPath: picked.path, launchMode: 'player' }
            : { browserPath: picked.path, launchMode: 'browser' };
          const updated = await api.updatePrefs(patch);
          if (!updated || !updated.ok) {
            showToast((updated && updated.error && updated.error.message) || '保存程序路径失败', 'error');
            restore();
            return;
          }
          state.prefs = updated.prefs;
          state.runtimes = updated.runtimes;
          closeModal();
          showToast(kind === 'player' ? '已选择 Flash 播放器' : '已选择 Flash 浏览器', 'success');
          await playGame(gameId);
        } catch (error) {
          restore();
          showToast('选择程序时出错：' + (error && error.message ? error.message : '未知错误'), 'error');
        }
      });
    });
  }

  // ---------------------------------------------------------------------------
  // 本地游戏页
  // ---------------------------------------------------------------------------

  function renderLocal() {
    const search = $('#local-search');
    if (search && search.value !== state.localQuery) search.value = state.localQuery;
    const sort = $('#local-sort');
    if (sort) sort.value = state.localSort;
    const clear = $('#local-search-clear');
    if (clear) clear.hidden = !state.localQuery;
    const subtitle = $('#local-subtitle');
    if (subtitle) {
      const total = localGames().length;
      subtitle.textContent = total > 0
        ? `已经收进本地的 ${total} 款小游戏，断网也能直接开玩；点开卡片即可启动。`
        : '已经收进本地的小游戏，断网也能直接开玩。';
    }
    renderLocalChips();
    renderLocalBody();
  }

  function getVisibleCategories() {
    const counts = new Map();
    for (const g of localGames()) {
      const c = g.category || '其他';
      counts.set(c, (counts.get(c) || 0) + 1);
    }
    const ordered = CATEGORY_ORDER.filter((c) => counts.has(c));
    for (const c of counts.keys()) if (!ordered.includes(c)) ordered.push(c);
    return ordered.map((name) => ({ name, count: counts.get(name) }));
  }

  function renderLocalChips() {
    const host = $('#local-chips');
    if (!host) return;
    const cats = getVisibleCategories();
    if (state.localCategory !== '全部' && !cats.some((c) => c.name === state.localCategory)) state.localCategory = '全部';
    const chips = [{ name: '全部', count: localGames().length }, ...cats];
    host.innerHTML = chips.map((c) => `<button class="chip ${c.name === state.localCategory ? 'active' : ''}" data-cat="${escapeHtml(c.name)}" type="button">${escapeHtml(c.name)}<b>${c.count}</b></button>`).join('');
  }

  function filteredGames() {
    const q = state.localQuery.trim().toLowerCase();
    let list = localGames().filter((g) => {
      if (state.localCategory !== '全部' && (g.category || '其他') !== state.localCategory) return false;
      if (!q) return true;
      const hay = [g.title, g.category, g.source && g.source.siteName].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(q);
    });
    const byRecent = (a, b) => new Date(b.lastPlayedAt || 0).getTime() - new Date(a.lastPlayedAt || 0).getTime();
    const sorters = {
      recent: (a, b) => {
        const ta = a.lastPlayedAt ? new Date(a.lastPlayedAt).getTime() : 0;
        const tb = b.lastPlayedAt ? new Date(b.lastPlayedAt).getTime() : 0;
        if (ta !== tb) return tb - ta;
        return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
      },
      added: (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime(),
      plays: (a, b) => (Number(b.playCount) || 0) - (Number(a.playCount) || 0) || byRecent(a, b),
      name: (a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN'),
      size: (a, b) => (Number(b.size) || 0) - (Number(a.size) || 0),
    };
    list = list.slice().sort(sorters[state.localSort] || sorters.recent);
    return list;
  }

  function renderLocalBody() {
    const host = $('#local-body');
    if (!host) return;
    const filtered = filteredGames();
    const total = localGames().length;
    const countEl = $('#local-result-count');
    if (countEl) {
      const filtering = state.localQuery.trim() || state.localCategory !== '全部';
      countEl.innerHTML = total === 0 ? '' : `共 <b>${total}</b> 款${filtering ? `，当前显示 <b>${filtered.length}</b> 款` : ''}`;
    }
    if (total === 0) {
      host.innerHTML = `<div class="empty-state">
        <div class="empty-art">${icon('archive', 37)}</div>
        <h3>本地库还是空的</h3>
        <p>去「在线游戏」里打开 4399 或 7k7k，点进任意一个 Flash 小游戏，右侧嗅探结果里就能一键保存；也可以把电脑里的 .swf 文件直接拖进窗口。</p>
        <div class="empty-actions">
          <button class="btn btn-primary" data-action="go-online" type="button">${icon('compass')}去在线找游戏</button>
          <button class="btn btn-white" data-action="import-swf" type="button">${icon('upload')}导入本地 SWF</button>
        </div>
      </div>`;
      return;
    }
    if (filtered.length === 0) {
      host.innerHTML = `<div class="empty-state">
        <div class="empty-art">${icon('search', 37)}</div>
        <h3>没有找到匹配的游戏</h3>
        <p>换个关键词，或者清除分类筛选再看看。</p>
        <div class="empty-actions">
          <button class="btn btn-primary" data-action="clear-filters" type="button">${icon('refresh')}清除搜索与筛选</button>
        </div>
      </div>`;
      return;
    }
    host.innerHTML = `<div class="game-grid">${filtered.map(gameCardHtml).join('')}</div>`;
  }

  function gameCardHtml(game) {
    const cover = coverSrc(game);
    const playLabel = game.playCount > 0 ? `玩过 ${game.playCount} 次` : '还没玩过';
    const siteName = (game.source && game.source.siteName) || '本地';
    const missing = game.exists === false;
    const tag = game.kind === 'wxgame' ? 'WX' : (game.kind === 'h5' ? 'H5' : 'SWF');
    return `<article class="game-card entry-row ${missing ? 'missing' : ''}" data-action="play" data-id="${escapeHtml(game.id)}" title="${missing ? '文件缺失' : '点击打开 ' + escapeHtml(game.title)}">
      <span class="entry-icon" style="background-image:url('${escapeHtml(cover)}')"></span>
      <div class="entry-info">
        <div class="entry-title"><span class="entry-title-text">${escapeHtml(game.title)}</span><span class="entry-kind">${tag}</span></div>
        <div class="entry-meta">${escapeHtml(siteName)} · ${escapeHtml(formatBytes(game.size))} · ${escapeHtml(playLabel)}${missing ? ' · 文件缺失' : ''}</div>
      </div>
      ${missing ? '' : `<button class="entry-fav-btn ${game.favorite ? 'active' : ''}" data-action="fav" data-id="${escapeHtml(game.id)}" type="button" title="${game.favorite ? '取消收藏' : '收藏'}">${icon('heart', 15)}</button>`}
      <button class="entry-del-btn" data-action="delete" data-id="${escapeHtml(game.id)}" type="button" title="删除游戏" aria-label="删除 ${escapeHtml(game.title)}">${icon('trash', 15)}</button>
    </article>`;
  }

  function openRenameModal(gameId) {
    const game = state.games.find((g) => g.id === gameId);
    if (!game) return;
    const cats = CATEGORY_ORDER.slice();
    if (game.category && !cats.includes(game.category)) cats.unshift(game.category);
    openModal(`
      <button class="modal-close" data-close type="button" aria-label="关闭">${icon('close', 15)}</button>
      <div class="modal-body">
        <span class="modal-kicker">${icon('edit', 12)} 编辑本地游戏</span>
        <h2 class="modal-title">重命名与分类</h2>
        <p class="modal-desc">只修改本地库里的显示信息，不会改动 SWF 文件本身。</p>
        <div class="form-field">
          <label for="rename-title">游戏名称</label>
          <input class="input" id="rename-title" type="text" maxlength="60" value="${escapeHtml(game.title)}" autocomplete="off">
        </div>
        <div class="form-field">
          <label for="rename-category">分类</label>
          <select class="select" id="rename-category">
            ${cats.map((c) => `<option value="${escapeHtml(c)}" ${c === (game.category || '其他') ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
          </select>
        </div>
        <div class="modal-actions">
          <button class="btn btn-ghost" data-close type="button">取消</button>
          <button class="btn btn-primary" id="rename-save" type="button">${icon('check')}保存修改</button>
        </div>
      </div>`);
    const input = $('#rename-title');
    if (input) { input.focus(); input.select(); }
    const save = async () => {
      const title = ($('#rename-title').value || '').trim();
      const category = $('#rename-category').value || '其他';
      if (!title) { showToast('游戏名称不能为空', 'error'); return; }
      const btn = $('#rename-save');
      const restore = setButtonBusy(btn, '保存中…');
      const res = await api.updateGame(gameId, { title, category });
      if (!res || !res.ok) {
        showToast((res && res.error && res.error.message) || '修改失败', 'error');
        restore();
        return;
      }
      closeModal();
      await refreshState();
      showToast('已更新游戏信息', 'success');
    };
    const btn = $('#rename-save');
    if (btn) btn.addEventListener('click', save);
    if (input) input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
  }

  // 删除两段确认：第一次点删除按钮变红，再点一次才执行；点别处 / Esc / 切页即恢复
  const pendingDelete = { key: null, btn: null, timer: null };

  function resetPendingDelete() {
    if (pendingDelete.timer) clearTimeout(pendingDelete.timer);
    pendingDelete.timer = null;
    const btn = pendingDelete.btn;
    if (btn) {
      btn.classList.remove('confirming');
      if (btn.dataset.prevTitle !== undefined) {
        btn.title = btn.dataset.prevTitle;
        delete btn.dataset.prevTitle;
      }
      if (btn.dataset.prevAria !== undefined) {
        if (btn.dataset.prevAria) btn.setAttribute('aria-label', btn.dataset.prevAria);
        else btn.removeAttribute('aria-label');
        delete btn.dataset.prevAria;
      }
    }
    pendingDelete.key = null;
    pendingDelete.btn = null;
  }

  async function performDeleteGame(gameId, btn) {
    const game = state.games.find((g) => g.id === gameId);
    btn.disabled = true;
    btn.classList.add('busy');
    try {
      const res = await api.removeGame(gameId);
      if (!res || !res.ok) {
        showToast((res && res.error && res.error.message) || '删除失败', 'error');
        return;
      }
      for (const k of Object.keys(state.sniffSaved || {})) {
        if (state.sniffSaved[k] && state.sniffSaved[k].gameId === gameId) delete state.sniffSaved[k];
      }
      if (res.state) applyState(res.state);
      else await refreshState();
      if (state.page === 'online') renderSniffList();
      const title = (game && game.title) || '游戏';
      showToast(res.trashed ? `已移除「${title}」，文件已放进回收站` : `已从本地库移除「${title}」`, 'success');
    } finally {
      btn.disabled = false;
      btn.classList.remove('busy');
    }
  }

  function handleDeleteButton(btn, gameId) {
    if (!btn || !gameId || btn.disabled) return;
    const key = 'game:' + gameId;
    if (pendingDelete.btn === btn && pendingDelete.key === key) {
      resetPendingDelete();
      performDeleteGame(gameId, btn);
      return;
    }
    resetPendingDelete();
    btn.dataset.prevTitle = btn.title || '';
    btn.dataset.prevAria = btn.getAttribute('aria-label') || '';
    btn.classList.add('confirming');
    btn.title = '再次点击确认删除';
    btn.setAttribute('aria-label', '再次点击确认删除');
    pendingDelete.btn = btn;
    pendingDelete.key = key;
    pendingDelete.timer = setTimeout(resetPendingDelete, 8000);
  }

  async function handleLocalAction(action, id, el) {
    const game = state.games.find((g) => g.id === id);
    if (action === 'play' && game) {
      if (game.exists === false) { showToast('这个游戏的文件不见了，请重新保存', 'error'); return; }
      await playGame(id);
    } else if (action === 'fav' && game) {
      const res = await api.updateGame(id, { favorite: !game.favorite });
      if (res && res.ok) {
        recordGameUpdate(res.game);
        renderLocalBody();
      } else showToast((res && res.error && res.error.message) || '操作失败', 'error');
    } else if (action === 'menu') {
      state.openMenuId = state.openMenuId === id ? null : id;
      renderLocalBody();
    } else if (action === 'guide' && game) {
      state.openMenuId = null;
      renderLocalBody();
      try {
        await api.showGuide(id);
      } catch (error) {
        showToast((error && error.message) || '打开操作指南失败', 'error');
      }
    } else if (action === 'rename' && game) {
      state.openMenuId = null;
      openRenameModal(id);
    } else if (action === 'reveal' && game) {
      state.openMenuId = null;
      renderLocalBody();
      const res = await api.revealGame(id);
      if (res && !res.ok) showToast((res.error && res.error.message) || '无法打开文件位置', 'error');
    } else if (action === 'delete' && game) {
      state.openMenuId = null;
      handleDeleteButton(el, id);
    } else if (action === 'clear-filters') {
      state.localQuery = '';
      state.localCategory = '全部';
      const search = $('#local-search');
      if (search) search.value = '';
      renderLocal();
    } else if (action === 'go-online') {
      go('online');
    } else if (action === 'import-swf') {
      importSwfFlow();
    }
  }

  // ---------------------------------------------------------------------------
  // 导入 SWF
  // ---------------------------------------------------------------------------

  async function importSwfFlow() {
    const res = await api.importSwf();
    if (!res || !res.ok) {
      showToast((res && res.error && res.error.message) || '导入失败', 'error');
      return;
    }
    if (res.canceled) return;
    await handleImportResults(res.results ? [].concat(res.results) : []);
  }

  async function handleImportResults(results) {
    const list = Array.isArray(results) ? results : [];
    const imported = [];
    const duplicates = [];
    const errors = [];
    for (const r of list) {
      if (r && r.game) (r.duplicate ? duplicates : imported).push(r.game);
      else if (r && r.error) errors.push(r.error.message || '导入失败');
    }
    for (const e of errors) showToast(e, 'error');
    if (imported.length) {
      showToast(imported.length === 1 ? `已导入：${imported[0].title}` : `已导入 ${imported.length} 个本地游戏`, 'success');
      state.localQuery = '';
      state.localCategory = '全部';
      go('local');
    } else if (duplicates.length) {
      showToast(duplicates.length === 1 ? `「${duplicates[0].title}」已经在本地库里了` : `${duplicates.length} 个游戏已经在本地库里了`, 'info');
      await refreshState();
    }
  }

  // ---------------------------------------------------------------------------
  // 在线游戏 & 嗅探
  // ---------------------------------------------------------------------------

  function setupWebview() {
    const wv = $('#game-webview');
    if (!wv) return;
    wv.setAttribute('useragent', WEBVIEW_UA);
    const start = $('#online-start');
    const addr = $('#wb-address');
    let loadTimer = null;
    let guestCssKey = null;
    let hSyncing = false;

    // 打开游戏页后，自动把横向可视区域对准游戏画面（操作指南等内容仍可左右拖动查看）
    const CENTER_GAME_JS = `(() => {
      try {
        const p = String(location.pathname || '') + String(location.search || '');
        const isGamePage = /(?:^|\\/)(?:flash|swf|game|games|h5|play|g)\\/|\\/flash\\/\\d+|\\.swf(?:$|\\?)/i.test(p);
        if (!isGamePage) return { ok: false, reason: 'not-game' };
        const el = document.documentElement;
        const max = Math.max(0, (el ? el.scrollWidth : 0) - window.innerWidth);
        if (max <= 4) return { ok: true, max: max, moved: false };
        const vw = window.innerWidth;
        const cands = [];
        const add = (node, priority) => {
          if (!node || !node.getBoundingClientRect) return;
          const r = node.getBoundingClientRect();
          if (r.width < 220 || r.height < 140) return;
          const cs = getComputedStyle(node);
          if (!cs || cs.display === 'none' || cs.visibility === 'hidden') return;
          cands.push({ priority: priority, area: r.width * r.height, cx: r.left + (window.scrollX || 0) + r.width / 2, tag: node.tagName });
        };
        document.querySelectorAll('embed, object, canvas').forEach((n) => add(n, 3));
        document.querySelectorAll('iframe').forEach((n) => {
          const hint = ((n.id || '') + ' ' + (n.className || '') + ' ' + (n.src || '')).toLowerCase();
          if (/game|play|4399|7k7k|swf|h5|unity|wasm/.test(hint)) add(n, 2);
        });
        document.querySelectorAll('#game, #game_frame, #gameFrame, [id*="game" i], [class*="game" i]').forEach((n) => add(n, 1));
        cands.sort((a, b) => (b.priority - a.priority) || (b.area - a.area));
        let target = cands.length ? (cands[0].cx - vw / 2) : (max / 2);
        target = Math.max(0, Math.min(max, Math.round(target)));
        window.scrollTo(target, window.scrollY || 0);
        return { ok: true, max: max, moved: target > 0, target: target, pick: cands.length ? cands[0].tag : 'page' };
      } catch (e) { return { ok: false, err: String(e && e.message || e) }; }
    })()`;

    let centerPending = false;
    let centerToken = 0;
    const hState = { x: 0, vw: 0, sw: 0 };
    let hSyncTimer = null;
    let scrollRaf = 0;
    let pendingScrollX = null;

    function hscrollEls() {
      return { bar: $('#webview-hscroll'), track: $('#hscroll-track'), thumb: $('#hscroll-thumb'), wrap: wv.parentElement };
    }

    function renderHScrollUI() {
      const { bar, track, thumb, wrap } = hscrollEls();
      if (!bar || !track || !thumb) return;
      const max = Math.max(0, hState.sw - hState.vw);
      const show = state.page === 'online' && max > 2 && hState.vw > 0;
      bar.hidden = !show;
      if (wrap) wrap.classList.toggle('has-hscroll', show);
      if (!show) return;
      const trackW = track.clientWidth || 0;
      if (trackW <= 0) return;
      const thumbW = Math.max(36, Math.round(trackW * (hState.vw / hState.sw)));
      thumb.style.width = thumbW + 'px';
      const range = Math.max(1, trackW - thumbW);
      const pos = Math.min(1, Math.max(0, hState.x / max)) * range;
      thumb.style.transform = `translateX(${Math.round(pos)}px)`;
    }

    function syncHScroll() {
      if (state.page !== 'online' || !state.webviewReady || !state.onlineLoaded || document.hidden || hSyncing) {
        if (state.page !== 'online' || !state.webviewReady) {
          hState.sw = 0;
          renderHScrollUI();
        }
        return;
      }
      hSyncing = true;
      wv.executeJavaScript('({x: Math.round(window.scrollX || 0), vw: window.innerWidth, sw: Math.max(document.documentElement ? document.documentElement.scrollWidth : 0, document.body ? document.body.scrollWidth : 0)})')
        .then((info) => {
          if (!info || !info.vw) return;
          hState.x = Number(info.x) || 0;
          hState.vw = Number(info.vw) || 0;
          hState.sw = Number(info.sw) || 0;
          renderHScrollUI();
        })
        .catch(() => { /* 页面跳转中忽略 */ })
        .finally(() => { hSyncing = false; });
    }

    function syncHScrollSoon(delay) {
      clearTimeout(hSyncTimer);
      hSyncTimer = setTimeout(syncHScroll, delay == null ? 120 : delay);
    }

    function scrollGuestTo(x) {
      pendingScrollX = Math.round(Number(x) || 0);
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        const nx = Math.max(0, pendingScrollX || 0);
        wv.executeJavaScript(`window.scrollTo(${nx}, window.scrollY || 0)`).catch(() => {});
      });
    }

    function scheduleCenter() {
      if (!centerPending) return;
      const token = ++centerToken;
      const delays = [260, 950, 1900];
      delays.forEach((delay, idx) => {
        setTimeout(() => {
          if (token !== centerToken || !centerPending) return;
          wv.executeJavaScript(CENTER_GAME_JS).then((res) => {
            if (token !== centerToken || !centerPending) return;
            if (res && res.reason === 'not-game') { centerPending = false; return; }
            if (res && res.ok && (res.moved || res.max <= 4 || idx === delays.length - 1)) {
              centerPending = false;
              syncHScrollSoon(80);
            }
          }).catch(() => {});
        }, delay);
      });
    }

    function prepareGuest() {
      // 4399 等站点用 <base target="_blank"> 打开链接，在 webview 里会变成新窗口请求而看起来点不动；
      // 统一改为当前窗口跳转。
      const script = `(() => {
        try {
          // 4399 等站点用 <base target="_blank"> 或 target="_blank" / window.open 打开游戏，
          // 在 webview 里会变成新窗口请求（或直接被拦截）而看起来点不动；统一改为当前页跳转。
          document.querySelectorAll('base[target]').forEach((b) => b.setAttribute('target', '_self'));
          const fixTarget = (a) => {
            const t = (a.getAttribute('target') || '').toLowerCase();
            if (t && t !== '_self') a.setAttribute('target', '_self');
          };
          document.querySelectorAll('a[target], area[target]').forEach(fixTarget);
          document.addEventListener('click', (e) => {
            const t = e.target;
            const a = t && t.closest ? t.closest('a[href], area[href]') : null;
            if (a) fixTarget(a);
          }, true);
          if (!window.__flashnestNavPatched) {
            window.__flashnestNavPatched = true;
            const go = (u) => {
              try {
                const s = typeof u === 'string' ? u : (u && u.href ? u.href : '');
                if (/^https?:\\/\\//i.test(s)) { location.href = s; return true; }
              } catch (e) {}
              return false;
            };
            const origOpen = window.open;
            window.open = function (url) {
              if (go(url)) return window;
              try { return origOpen ? origOpen.apply(window, arguments) : null; } catch (e) { return null; }
            };
          }
        } catch (e) {}
      })()`;
      try { wv.executeJavaScript(script).catch(() => {}); } catch { /* ignore */ }
      // 页面保持 100% 原始大小（清晰可读），超宽部分用底部自定义横向滚动条查看，不缩放页面。
      // 很多小游戏站给 body 设了 overflow-x: hidden，这里放开并把原生横向滚动条隐藏，由自定义滚动条接管。
      const css = `
        html { overflow-x: auto !important; }
        body { overflow-x: visible !important; }
        html::-webkit-scrollbar:horizontal { height: 0 !important; display: none !important; }
      `;
      // 每次导航先移除上次注入的样式，避免在页面之间来回切换时样式累积拖慢渲染
      if (guestCssKey) {
        const oldKey = guestCssKey;
        guestCssKey = null;
        try { wv.removeInsertedCSS(oldKey).catch(() => {}); } catch { /* ignore */ }
      }
      try {
        wv.insertCSS(css).then((key) => { guestCssKey = key; }).catch(() => {});
      } catch { /* ignore */ }
      // 清除旧版本可能按窗口宽度缩小后留在站点上的缩放，始终恢复 100%
      try { wv.setZoomFactor(1); } catch { /* ignore */ }
    }

    // 在线页里的 4399 / 7k7k 单机 Flash 游戏页：
    // Electron 没有 Flash 插件，4399 会在游戏位置显示“当前浏览器不支持打开游戏”的提示页。
    // 进入具体游戏页后自动解析并保存到本地，再用内置兼容内核（Ruffle）在独立窗口打开，
    // 点进游戏即可直接玩；本地已经保存过的直接启动，不会重复下载。
    let handledAutoFlashKey = '';
    let autoFlashBusy = false;
    // 正在自动/手动保存的 4399/7k7k 游戏页 key：避免自动保存还没结束时又点一次下载，重复抓同一游戏
    const onlineSavingKeys = new Set();

    function onlineGameKey(rawUrl) {
      let u;
      try { u = new URL(String(rawUrl || '')); } catch { return ''; }
      const host = u.hostname.replace(/^www\./i, '').toLowerCase();
      const path = u.pathname;
      let m;
      if (host === '4399.com') {
        m = /^\/flash\/(\d+)(?:_\d+)?\.html?$/i.exec(path);
        if (m) return '4399:' + m[1];
      } else if (host === '7k7k.com') {
        m = /^\/(?:swf|flash)\/(\d+)\.html?$/i.exec(path);
        if (m) return '7k7k:' + m[1];
      }
      return '';
    }

    function findSavedGameByPageKey(key) {
      if (!key || !Array.isArray(state.games)) return null;
      return state.games.find((g) => {
        const page = (g.source && (g.source.pageUrl || g.source.playPageUrl || g.source.truePage)) || '';
        return onlineGameKey(page) === key && !isJunkSavedGame(g);
      }) || null;
    }

    function recordParsedSniff(draft, pageUrl) {
      if (!draft || !api || !api.sniffAdd) return;
      const swf = draft.swfUrl || (draft.source && draft.source.swfUrl) || '';
      if (!/\.swf(?:$|[?#])/i.test(swf)) return;
      api.sniffAdd({
        url: swf,
        title: draft.title || '',
        pageUrl: (draft.source && (draft.source.pageUrl || draft.source.playPageUrl)) || pageUrl || '',
        size: Number(draft.size) || 0,
      }).catch(() => {});
    }

    async function openOnlineFlashGame(key, url) {
      if (!key || autoFlashBusy || onlineSavingKeys.has(key)) return;
      autoFlashBusy = true;
      onlineSavingKeys.add(key);
      try {
        // 已经保存过就什么都不做：进入页面只负责自动收录，不自动打开独立游戏窗口
        if (findSavedGameByPageKey(key)) return;
        showToast('检测到单机游戏，正在自动保存到本地…', 'info');
        const parsed = await withTimeout(api.parseUrl(url), 45000, '解析游戏页');
        if (!parsed || !parsed.ok) {
          const err = parsed && parsed.error;
          if (err && (err.code === 'NETWORK' || err.code === 'TIMEOUT')) {
            showToast('自动保存失败：' + (err.message || '网络问题'), 'error');
          } else if (err && err.code === 'H5_LOGIN_REQUIRED') {
            showToast('这个游戏需要先登录 4399，登录后会自动保存', 'error');
          }
          return;
        }
        const draft = parsed.draft;
        if (!draft) return;
        recordParsedSniff(draft, url);
        // Flash 与 H5/HTML5 都自动保存游戏本体到本地，但不自动弹游戏窗口（避免卡顿）
        const saved = await withTimeout(api.saveDraft({ token: draft.token, draft }), 45000, '保存游戏');
        if (!saved || !saved.ok) {
          showToast((saved && saved.error && saved.error.message) || '自动保存失败，可稍后手动保存', 'error');
          return;
        }
        await refreshState();
        showToast((saved.duplicate ? '已保存过：' : '已自动保存到本地：') + saved.game.title + '（到「本地游戏」里点开始游戏）', 'success');
      } catch (error) {
        showToast('自动保存失败：' + (error && error.message ? error.message : '未知错误'), 'error');
    } finally {
      autoFlashBusy = false;
      onlineSavingKeys.delete(key);
    }
  }

    function maybeAutoOpenOnlineFlash(rawUrl) {
      if (state.page !== 'online') return;
      const url = String(rawUrl || '');
      const key = onlineGameKey(url);
      if (!key) {
        // 回到首页 / 分类页 / 搜索页后复位，下次再点进同一个游戏仍会自动保存
        handledAutoFlashKey = '';
        return;
      }
      if (key === handledAutoFlashKey) return;
      handledAutoFlashKey = key;
      openOnlineFlashGame(key, url);
    }

    function setLoading(show) {
      const el = $('#webview-loading');
      if (el) el.classList.toggle('show', !!show);
    }

    function updateNavButtons() {
      let back = false;
      let forward = false;
      try {
        back = wv.canGoBack();
        forward = wv.canGoForward();
      } catch {
        back = false;
        forward = false;
      }
      const b = $('#wb-back');
      const f = $('#wb-forward');
      if (b) b.disabled = !back;
      if (f) f.disabled = !forward;
    }

    function updateTabs(url) {
      let host = '';
      try { host = new URL(url).hostname; } catch { host = ''; }
      $$('#site-tabs .site-tab').forEach((tab) => {
        let tabHost = '';
        try { tabHost = new URL(tab.dataset.url).hostname; } catch { tabHost = ''; }
        const root = tabHost.replace(/^www\./i, '');
        const active = !!host && (host === tabHost || host.endsWith('.' + root) || host.replace(/^www\./i, '') === root);
        tab.classList.toggle('active', active);
      });
    }

    function sync(urlOverride) {
      let url = urlOverride || '';
      if (!url) {
        try { url = wv.getURL(); } catch { url = ''; }
      }
      let title = '';
      try { title = wv.getTitle() || ''; } catch { title = ''; }
      if (/^https?:\/\//i.test(url)) {
        state.onlineCurrentUrl = url;
        if (document.activeElement !== addr) addr.value = url;
        if (state.lastSavedOnlineUrl !== url) {
          state.lastSavedOnlineUrl = url;
          state.prefs.lastOnlineUrl = url;
          api.updatePrefs({ lastOnlineUrl: url }).catch(() => {});
        }
      }
      updateNavButtons();
      updateTabs(state.onlineCurrentUrl);
      api.sniffSetContext({ pageUrl: state.onlineCurrentUrl || url || '', title }).catch(() => {});
      return { url, title };
    }

    wv.addEventListener('dom-ready', () => {
      state.webviewReady = true;
      sync();
      prepareGuest();
      syncHScrollSoon(380);
      setTimeout(syncSniffList, 600);
    });

    wv.addEventListener('did-start-loading', () => {
      setLoading(true);
      clearTimeout(loadTimer);
      loadTimer = setTimeout(() => setLoading(false), 25000);
      centerPending = true;
    });

    wv.addEventListener('did-stop-loading', () => {
      clearTimeout(loadTimer);
      setLoading(false);
      state.onlineLoaded = true;
      state.onlineBootstrapped = true;
      if (start) start.classList.add('hidden');
      sync();
      if (centerPending) scheduleCenter();
      syncHScrollSoon(240);
      if (state.page === 'online') syncSniffList();
    });

    wv.addEventListener('did-finish-load', () => {
      if (state.page !== 'online') return;
      sync();
      syncSniffList();
      maybeAutoOpenOnlineFlash(state.onlineCurrentUrl);
    });

    wv.addEventListener('did-navigate', (event) => {
      sync(event.url);
      centerPending = true;
      scheduleCenter();
    });

    wv.addEventListener('did-navigate-in-page', (event) => {
      if (event.isMainFrame) {
        sync(event.url);
        if (state.page === 'online') maybeAutoOpenOnlineFlash(event.url);
      }
    });

    wv.addEventListener('page-title-updated', (event) => {
      if (state.page === 'online') {
        api.sniffSetContext({ pageUrl: state.onlineCurrentUrl, title: (event && event.title) || '' }).catch(() => {});
      }
    });

    wv.addEventListener('did-fail-load', (event) => {
      if (event.errorCode === -3 || event.isMainFrame === false) return;
      clearTimeout(loadTimer);
      setLoading(false);
      state.webviewReady = true;
      state.onlineLoaded = false;
      state.onlineBootstrapped = false;
      if (start) start.classList.remove('hidden');
      updateNavButtons();
      const desc = event.errorDescription || '网络错误';
      showToast('页面打开失败：' + desc.replace(/^ERR_/, '').toLowerCase(), 'error');
    });

    $('#wb-address').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        navigateWebview(e.target.value);
        e.target.blur();
      }
    });
    $('#wb-go').addEventListener('click', () => navigateWebview($('#wb-address').value));
    $('#wb-back').addEventListener('click', () => { try { wv.goBack(); } catch { /* ignore */ } });
    $('#wb-forward').addEventListener('click', () => { try { wv.goForward(); } catch { /* ignore */ } });
    $('#wb-reload').addEventListener('click', () => {
      if (state.onlineLoaded) { try { wv.reload(); } catch { /* ignore */ } }
      else navigateWebview($('#wb-address').value || state.prefs.lastOnlineUrl || DEFAULT_ONLINE);
    });
    $('#wb-home').addEventListener('click', () => navigateWebview(DEFAULT_ONLINE));
    $('#wb-external').addEventListener('click', () => {
      const url = state.onlineCurrentUrl || $('#wb-address').value;
      if (/^https?:\/\//i.test(url)) api.openExternal(url);
      else showToast('还没有打开任何网页', 'info');
    });
    $('#site-tabs').addEventListener('click', (e) => {
      const tab = e.target.closest('.site-tab');
      if (tab) navigateWebview(tab.dataset.url);
    });
    $('#online-start').addEventListener('click', (e) => {
      const btn = e.target.closest('.start-site');
      if (btn) navigateWebview(btn.dataset.url);
    });

    // 自定义横向滚动条：拖动滑块、点击轨道、左右按钮
    const hTrack = $('#hscroll-track');
    const hThumb = $('#hscroll-thumb');
    if (hThumb && hTrack) {
      let drag = null;
      hThumb.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const trackW = hTrack.clientWidth || 1;
        const thumbW = hThumb.getBoundingClientRect().width || 36;
        drag = {
          startX: e.clientX,
          startScroll: hState.x,
          range: Math.max(1, trackW - thumbW),
          max: Math.max(1, hState.sw - hState.vw),
        };
        hThumb.classList.add('dragging');
        try { hThumb.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      });
      hThumb.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const dx = e.clientX - drag.startX;
        const target = Math.max(0, Math.min(drag.max, drag.startScroll + (dx / drag.range) * drag.max));
        hState.x = target;
        renderHScrollUI();
        scrollGuestTo(target);
      });
      const endDrag = () => {
        if (!drag) return;
        drag = null;
        hThumb.classList.remove('dragging');
        syncHScrollSoon(100);
      };
      hThumb.addEventListener('pointerup', endDrag);
      hThumb.addEventListener('pointercancel', endDrag);
      hThumb.addEventListener('lostpointercapture', endDrag);
      hTrack.addEventListener('pointerdown', (e) => {
        if (drag) return;
        const rect = hTrack.getBoundingClientRect();
        const thumbW = hThumb.getBoundingClientRect().width || 36;
        const max = Math.max(1, hState.sw - hState.vw);
        const usable = Math.max(1, rect.width - thumbW);
        const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left - thumbW / 2) / usable));
        const target = ratio * max;
        hState.x = target;
        renderHScrollUI();
        scrollGuestTo(target);
        syncHScrollSoon(140);
      });
    }
    const hStep = () => Math.max(140, Math.round((hState.vw || 800) * 0.45));
    $('#hscroll-left').addEventListener('click', () => {
      const target = Math.max(0, (hState.x || 0) - hStep());
      hState.x = target;
      renderHScrollUI();
      scrollGuestTo(target);
      syncHScrollSoon(120);
    });
    $('#hscroll-right').addEventListener('click', () => {
      const max = Math.max(0, hState.sw - hState.vw);
      const target = Math.min(max, (hState.x || 0) + hStep());
      hState.x = target;
      renderHScrollUI();
      scrollGuestTo(target);
      syncHScrollSoon(120);
    });

    // 页面内滚动（触控板横滑、滚轮）后同步滑块位置；放慢频率避免在重页面上反复执行脚本造成卡顿
    setInterval(() => {
      if (state.page === 'online' && state.webviewReady && state.onlineLoaded && !document.hidden) syncHScroll();
    }, 850);
    // 嗅探结果定时从主进程同步一次，避免页面内跳转或渲染层重载时漏掉嗅探事件、列表不刷新
    setInterval(() => {
      if (state.page === 'online' && state.webviewReady && !document.hidden) syncSniffList();
    }, 1500);
  }

  function navigateWebview(rawUrl) {
    const url = normalizeNavInput(rawUrl);
    if (!url) {
      showToast('请输入有效的网址，例如 www.4399.com', 'error');
      return false;
    }
    const wv = $('#game-webview');
    const start = $('#online-start');
    const addr = $('#wb-address');
    if (addr) addr.value = url;
    if (start) start.classList.add('hidden');
    const loading = $('#webview-loading');
    if (loading) loading.classList.add('show');
    state.onlineBootstrapped = true;
    state.onlineCurrentUrl = url;
    if (addr) addr.blur();
    // 新打开页面：等加载完成后默认对准游戏画面
    // （centerPending 在 did-navigate / did-start-loading 里置位，这里兜底首次直接设置 src 的情况）
    if (!state.webviewReady) {
      wv.src = url;
    } else {
      wv.loadURL(url).catch(() => {
        if (loading) loading.classList.remove('show');
      });
    }
    return true;
  }

  function renderOnlineDynamic() {
    renderSniffList();
    let host = '';
    try { host = new URL(state.onlineCurrentUrl || '').hostname; } catch { host = ''; }
    $$('#site-tabs .site-tab').forEach((tab) => {
      let tabHost = '';
      try { tabHost = new URL(tab.dataset.url).hostname; } catch { tabHost = ''; }
      const root = tabHost.replace(/^www\./i, '');
      tab.classList.toggle('active', !!host && host.replace(/^www\./i, '') === root);
    });
  }

  function sniffEmptyHtml() {
    return `<div class="sniff-empty">
      <div class="radar">
        <span class="radar-sweep"></span>
        <span class="radar-dot"></span>
        <span class="radar-dot d1"></span>
        <span class="radar-dot d2"></span>
      </div>
      <h4>正在等待游戏出现…</h4>
      <p>在左侧页面点开任意一个 Flash 小游戏，加载到的 .swf 会立刻出现在这里。</p>
      <div class="sniff-steps">
        <div class="sniff-step"><b>1</b><span>打开 4399、7k7k，或粘贴其他小游戏站链接</span></div>
        <div class="sniff-step"><b>2</b><span>点进一个具体的 Flash 游戏页面</span></div>
        <div class="sniff-step"><b>3</b><span>点「保存到本地」，以后离线也能玩</span></div>
      </div>
    </div>`;
  }

  function sniffItemHtml(item) {
    const saved = state.sniffSaved[item.id];
    const saving = state.sniffSaving.has(item.id);
    const host = item.host || prettyHost(item.url) || '未知来源';
    const initial = Array.from(host.replace(/^www\./i, ''))[0] || 'F';
    if (saved) {
      return `<div class="sniff-item entry-row sniff-row-saved" data-action="open-saved" data-game-id="${escapeHtml(saved.gameId)}" data-sniff-id="${escapeHtml(item.id)}" title="点击启动 ${escapeHtml(saved.title || item.title || host)}">
        <span class="sniff-thumb entry-icon-flat">${escapeHtml(initial.toUpperCase())}</span>
        <div class="entry-info">
          <div class="entry-title"><span class="entry-title-text">${escapeHtml(saved.title || item.title || host)}</span><span class="entry-kind">已保存</span></div>
          <div class="entry-meta">${escapeHtml(host)} · 点击直接打开</div>
        </div>
        <button class="entry-del-btn" data-action="sniff-delete" data-game-id="${escapeHtml(saved.gameId)}" type="button" title="删除游戏" aria-label="删除游戏">${icon('trash', 15)}</button>
      </div>`;
    }
    const actions = saving
      ? `<button class="sniff-save" type="button" disabled><span class="mini-spinner"></span>正在保存…</button>`
      : `<button class="sniff-save" data-action="save-sniff" data-id="${escapeHtml(item.id)}" type="button">${icon('download', 13)}保存到本地</button>`;
    return `<div class="sniff-item" data-sniff-id="${escapeHtml(item.id)}">
      <div class="sniff-item-main">
        <span class="sniff-thumb">${escapeHtml(initial.toUpperCase())}</span>
        <div class="sniff-info">
          <div class="sniff-name" title="${escapeHtml(item.title || '')}">${escapeHtml(item.title || host)}</div>
          <div class="sniff-host" title="${escapeHtml(item.url)}">${escapeHtml(host)} · ${escapeHtml((item.url.split('/').pop() || '').split('?')[0].slice(0, 28))}</div>
          <div class="sniff-meta"><span class="tag">SWF</span><span>${item.size > 0 ? escapeHtml(formatBytes(item.size)) : '大小未知'}</span></div>
        </div>
      </div>
      <div class="sniff-actions">${actions}</div>
    </div>`;
  }

  function renderSniffList() {
    const list = $('#sniff-list');
    const count = $('#sniff-count');
    const clear = $('#sniff-clear');
    const railCount = $('#sniff-rail-count');
    if (count) count.textContent = String(state.sniffItems.length);
    if (railCount) {
      railCount.textContent = String(state.sniffItems.length);
      railCount.classList.toggle('zero', state.sniffItems.length === 0);
    }
    if (clear) clear.style.visibility = state.sniffItems.length ? 'visible' : 'hidden';
    if (!list) return;
    list.innerHTML = state.sniffItems.length ? state.sniffItems.map(sniffItemHtml).join('') : sniffEmptyHtml();
  }

  let sniffSyncBusy = false;
  async function syncSniffList() {
    if (sniffSyncBusy || !api || !api.sniffList) return;
    sniffSyncBusy = true;
    try {
      const res = await api.sniffList();
      if (!res || !res.ok || !Array.isArray(res.items)) return;
      const items = res.items.slice(0, 60);
      const sig = (arr) => arr.map((x) => x.id).join(',');
      if (sig(items) === sig(state.sniffItems)) return;
      const grew = items.length > state.sniffItems.length;
      state.sniffItems = items;
      renderSniffList();
      const panel = $('#sniff-panel');
      if (grew && panel && panel.classList.contains('collapsed')) {
        panel.classList.remove('attention');
        void panel.offsetWidth;
        panel.classList.add('attention');
        clearTimeout(sniffPulseTimer);
        sniffPulseTimer = setTimeout(() => panel.classList.remove('attention'), 1900);
      }
    } catch {
      // 忽略：页面切换中
    } finally {
      sniffSyncBusy = false;
    }
  }

  async function saveSniffedItem(id) {
    const item = state.sniffItems.find((x) => x.id === id);
    if (!item || state.sniffSaving.has(id) || state.sniffSaved[id]) return;
    state.sniffSaving.add(id);
    renderSniffList();
    try {
      const res = await withTimeout(api.saveSniffed({
        swfUrl: item.url,
        pageUrl: item.pageUrl || state.onlineCurrentUrl || '',
        title: item.title || '',
        category: '其他',
        coverUrl: '',
      }), 60000, '保存游戏');
      if (!res || !res.ok) throw new Error((res && res.error && res.error.message) || '保存失败');
      state.sniffSaved[id] = { gameId: res.game.id, title: res.game.title };
      showToast(res.duplicate ? `「${res.game.title}」已经在本地库里了` : `已保存到本地：${res.game.title}`, res.duplicate ? 'info' : 'success');
      await refreshState();
    } catch (error) {
      showToast(error.message || '保存失败，请稍后再试', 'error');
    } finally {
      state.sniffSaving.delete(id);
      renderSniffList();
    }
  }

  let sniffPulseTimer = 0;

  function setSniffCollapsed(collapsed) {
    state.prefs.sniffCollapsed = !!collapsed;
    applyLayoutPrefs();
    api.updatePrefs({ sniffCollapsed: !!collapsed }).then((res) => { if (res && res.ok) state.prefs = res.prefs; }).catch(() => {});
  }

  function bindSniffEvents() {
    api.onSniffFound((item) => {
      if (!item || !item.url) return;
      if (state.sniffItems.some((x) => x.url === item.url)) return;
      state.sniffItems.unshift(item);
      if (state.sniffItems.length > 60) state.sniffItems.length = 60;
      renderSniffList();
      // 嗅探栏收起时闪一下提醒有新结果，但不强制展开抢空间
      const panel = $('#sniff-panel');
      if (panel && panel.classList.contains('collapsed')) {
        panel.classList.remove('attention');
        void panel.offsetWidth;
        panel.classList.add('attention');
        clearTimeout(sniffPulseTimer);
        sniffPulseTimer = setTimeout(() => panel.classList.remove('attention'), 1900);
      }
    });
    $('#sniff-toggle').addEventListener('click', () => setSniffCollapsed(false));
    $('#sniff-collapse').addEventListener('click', () => setSniffCollapsed(true));
    $('#sniff-clear').addEventListener('click', async () => {
      state.sniffItems = [];
      state.sniffSaved = {};
      state.sniffSaving.clear();
      renderSniffList();
      api.sniffClear().catch(() => {});
    });
    $('#sniff-list').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      if (action === 'save-sniff') await saveSniffedItem(btn.dataset.id);
      else if (action === 'open-saved') await playGame(btn.dataset.gameId);
      else if (action === 'sniff-delete') handleDeleteButton(btn, btn.dataset.gameId);
    });
  }

  // ---------------------------------------------------------------------------
  // 微信小游戏页
  // ---------------------------------------------------------------------------

  function wxInstalledGame(appid) {
    return (state.games || []).find((g) => g && g.kind === 'wxgame' && g.appid === appid) || null;
  }

  function wxIconHtml(iconUrl, name) {
    const fallback = placeholderCover(name || '微信小游戏', '微信小游戏');
    const src = iconUrl && /^(https?:|data:)/i.test(iconUrl) ? iconUrl : fallback;
    return `<span class="wx-icon"><img src="${escapeHtml(src)}" alt="" data-wx-icon data-fallback="${escapeHtml(fallback)}" draggable="false"></span>`;
  }

  function bindWxIcons(root) {
    $$('[data-wx-icon]', root || document).forEach((img) => {
      if (img.dataset.bound) return;
      img.dataset.bound = '1';
      img.addEventListener('error', () => {
        const fb = img.dataset.fallback;
        if (fb && img.src !== fb) img.src = fb;
      });
    });
  }

  function wxLocalRowHtml(item) {
    const installed = wxInstalledGame(item.appid);
    const meta = [
      item.version ? '版本 ' + item.version : '',
      item.engine || '',
      item.size ? formatBytes(item.size) : '',
    ].filter(Boolean).join(' · ') || '微信小游戏';
    if (installed) {
      return `<article class="wx-row entry-row" data-wx-action="play" data-id="${escapeHtml(installed.id)}" title="点击打开 ${escapeHtml(installed.title || item.name)}">
        ${wxIconHtml(coverSrc(installed) || item.icon, item.name)}
        <div class="entry-info wx-entry-info">
          <div class="entry-title"><span class="entry-title-text">${escapeHtml(item.name || installed.title)}</span><span class="wx-tag ok">已保存</span></div>
          <div class="entry-meta">${escapeHtml(meta)}</div>
        </div>
        <button class="entry-del-btn" data-wx-action="delete" data-id="${escapeHtml(installed.id)}" type="button" title="删除游戏" aria-label="删除游戏">${icon('trash', 15)}</button>
      </article>`;
    }
    return `<article class="wx-row entry-row" data-wx-action="add-local" data-appid="${escapeHtml(item.appid)}" title="点击添加到本地库">
      ${wxIconHtml(item.icon, item.name)}
      <div class="entry-info wx-entry-info">
        <div class="entry-title"><span class="entry-title-text">${escapeHtml(item.name)}</span></div>
        <div class="entry-meta">${escapeHtml(meta)} · 点击添加到本地</div>
      </div>
      <button class="entry-del-btn" data-wx-action="remove-cache" data-appid="${escapeHtml(item.appid)}" type="button" title="从缓存列表移除（不删微信文件）" aria-label="移除缓存记录">${icon('trash', 15)}</button>
    </article>`;
  }

  function wxLocalGameRowHtml(game) {
    const meta = [
      game.wxEngine || '',
      game.orientation === 'landscape' ? '横屏' : '竖屏',
      game.size ? formatBytes(game.size) : '',
      game.playCount ? `玩过 ${game.playCount} 次` : '',
    ].filter(Boolean).join(' · ');
    return `<article class="wx-row entry-row" data-wx-action="play" data-id="${escapeHtml(game.id)}" title="点击打开 ${escapeHtml(game.title)}">
      ${wxIconHtml(coverSrc(game), game.title)}
      <div class="entry-info wx-entry-info">
        <div class="entry-title"><span class="entry-title-text">${escapeHtml(game.title || '微信小游戏')}</span><span class="wx-tag ok">已保存</span></div>
        <div class="entry-meta">${escapeHtml(meta)}</div>
      </div>
      <button class="entry-del-btn" data-wx-action="delete" data-id="${escapeHtml(game.id)}" type="button" title="删除游戏" aria-label="删除 ${escapeHtml(game.title)}">${icon('trash', 15)}</button>
    </article>`;
  }

  function renderWxLocalGames() {
    const host = $('#wx-local-games');
    if (!host) return;
    const games = (state.games || []).filter((g) => g && g.kind === 'wxgame');
    const countEl = $('#wx-local-games-count');
    if (countEl) countEl.textContent = String(games.length);
    if (!games.length) {
      host.innerHTML = `<div class="wx-empty">${icon('wechat', 28)}<h4>本地还没有微信小游戏</h4><p>可以在上方搜索微信游戏点「下载」，或者切到「小游戏缓存」把本机微信里已有缓存的小游戏添加到本地。</p><button class="wx-action-btn" data-wx-action="switch-cache" type="button">${icon('archive', 13)}去小游戏缓存看看</button></div>`;
      return;
    }
    host.innerHTML = `<div class="wx-list">${games.map(wxLocalGameRowHtml).join('')}</div>`;
    bindWxIcons(host);
  }

  function renderWxLocal() {
    const host = $('#wx-local-body');
    const countEl = $('#wx-local-count');
    if (!host) return;
    const scan = state.wxScan;
    if (countEl) countEl.textContent = scan && Array.isArray(scan.games) ? String(scan.games.length) : '0';
    if ((state.wxScanning || state.wxCacheLoading) && !scan) {
      const tip = state.wxCacheLoading ? '正在读取上次扫描结果…' : '正在扫描本机微信缓存里的小游戏…';
      host.innerHTML = `<div class="wx-loading"><span class="spinner"></span><span>${tip}</span></div>`;
      return;
    }
    if (state.wxScanError) {
      host.innerHTML = `<div class="wx-empty">${icon('alert', 26)}<h4>扫描失败</h4><p>${escapeHtml(state.wxScanError)}</p></div>`;
      return;
    }
    if (!state.wxScanned || !scan) {
      host.innerHTML = `<div class="wx-empty">${icon('scan', 28)}<h4>还没有扫描</h4><p>点右上角「一键扫描本地微信小游戏」，会自动查找本机微信缓存里的游戏包。</p><button class="wx-action-btn" data-wx-action="scan" type="button">${icon('scan', 13)}开始扫描</button></div>`;
      return;
    }
    if (!scan.games.length) {
      host.innerHTML = `<div class="wx-empty">${icon('wechat', 28)}<h4>没有在本机微信缓存里找到小游戏</h4><p>这台电脑的微信里还没有缓存小游戏，或者微信版本较新、缓存目录不同。可以先用上方的搜索找找。</p><button class="wx-action-btn" data-wx-action="scan" type="button">${icon('refresh', 13)}重新扫描</button></div>`;
      return;
    }
    const miniNote = scan.miniPrograms > 0 ? `<div class="wx-note">${icon('info', 13)}已跳过 ${scan.miniPrograms} 个普通小程序，只列出小游戏。</div>` : '';
    host.innerHTML = miniNote + `<div class="wx-list">${scan.games.map(wxLocalRowHtml).join('')}</div>`;
    bindWxIcons(host);
  }

  function wxHighlight(text, query) {
    const raw = String(text || '');
    const tokens = [...new Set(String(query || '').trim().split(/\s+/).filter(Boolean))]
      .sort((a, b) => b.length - a.length);
    if (!tokens.length) return escapeHtml(raw);
    const re = new RegExp('(' + tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'ig');
    let out = '';
    let last = 0;
    let m;
    while ((m = re.exec(raw))) {
      if (m.index > last) out += escapeHtml(raw.slice(last, m.index));
      out += '<mark>' + escapeHtml(m[0]) + '</mark>';
      last = m.index + m[0].length;
      if (!m[0].length) re.lastIndex++;
    }
    out += escapeHtml(raw.slice(last));
    return out;
  }

  function wxResultRowHtml(item) {
    const installed = wxInstalledGame(item.appid);
    const busy = !!state.wxBusy[item.appid];
    const q = state.wxSearchQuery;
    const tags = [];
    if (installed) tags.push('<span class="wx-tag ok">已保存</span>');
    for (const t of (item.tags || []).slice(0, 2)) {
      tags.push(`<span class="wx-tag cat">${escapeHtml(t)}</span>`);
    }
    const iconUrl = item.icon || '';
    const meta = [item.appid, item.pkgNote || ''].filter(Boolean).join(' · ');
    const iconHtml = wxIconHtml(iconUrl, item.name);
    if (installed) {
      return `<article class="wx-row entry-row" data-wx-action="play" data-id="${escapeHtml(installed.id)}" title="点击打开 ${escapeHtml(installed.title || item.name)}">
        ${iconHtml}
        <div class="entry-info wx-entry-info">
          <div class="entry-title"><span class="entry-title-text">${wxHighlight(item.name, q)}</span>${tags.join('')}</div>
          <div class="entry-meta">${escapeHtml(meta)}</div>
        </div>
        <button class="entry-del-btn" data-wx-action="delete" data-id="${escapeHtml(installed.id)}" type="button" title="删除游戏" aria-label="删除游戏">${icon('trash', 15)}</button>
      </article>`;
    }
    const isLocal = item.status === 'local';
    const act = isLocal ? 'add-local' : 'download';
    const hint = busy ? '<span class="spinner sm"></span>' : `<span class="entry-hint">${isLocal ? '点击添加' : '点击下载'}</span>`;
    return `<article class="wx-row entry-row" data-wx-action="${act}" data-appid="${escapeHtml(item.appid)}" title="${isLocal ? '点击添加到本地库' : '点击下载到本地库'}">
      ${iconHtml}
      <div class="entry-info wx-entry-info">
        <div class="entry-title"><span class="entry-title-text">${wxHighlight(item.name, q)}</span>${tags.join('')}</div>
        <div class="entry-meta">${escapeHtml(meta)}</div>
      </div>
      <span class="entry-right-hint">${hint}</span>
    </article>`;
  }

  function renderWxSearchResults() {
    const host = $('#wx-search-results');
    if (!host) return;
    const q = state.wxSearchQuery.trim();
    if (!q) {
      // 不搜索时默认不显示任何结果
      host.hidden = true;
      host.innerHTML = '';
      return;
    }
    host.hidden = false;
    if (state.wxSearching && !state.wxResults.length) {
      host.innerHTML = `<div class="wx-loading"><span class="spinner"></span><span>正在微信服务器上搜索「${escapeHtml(q)}」…</span></div>`;
      return;
    }
    if (state.wxSearching) {
      // 已有旧结果时继续展示列表，顶部显示更新中（见下）
    } else if (state.wxSearchedQuery !== q) {
      // 输入了新的关键词还没按回车：不自动发请求，提示按回车
      host.innerHTML = `<div class="wx-empty">${icon('search', 28)}<h4>按回车搜索「${escapeHtml(q)}」</h4><p>输入完成后按回车键，才会向微信搜索这个小游戏；输入过程中不会自动发起请求。</p></div>`;
      return;
    } else if (state.wxSearchError) {
      host.innerHTML = `<div class="wx-empty">${icon('alert', 26)}<h4>搜索失败</h4><p>${escapeHtml(state.wxSearchError)}</p></div>`;
      return;
    } else if (!state.wxSearched && !state.wxResults.length) {
      host.innerHTML = `<div class="wx-loading"><span class="spinner"></span><span>正在搜索「${escapeHtml(q)}」…</span></div>`;
      return;
    }
    if (!state.wxResults.length) {
      host.innerHTML = `<div class="wx-empty">${icon('search', 28)}<h4>没有找到「${escapeHtml(q)}」相关的小游戏</h4><p>换个关键词试试，或者只输入游戏名的一部分。</p></div>`;
      return;
    }
    let note = '';
    if (state.wxSearching) {
      note = '<div class="wx-note"><span class="spinner sm"></span>正在更新搜索结果…</div>';
    } else if (state.wxSearchSource === 'fallback' && state.wxSearchNotice) {
      note = `<div class="wx-note warn">${icon('info', 13)}${escapeHtml(state.wxSearchNotice)}</div>`;
    } else if (state.wxSearchSource === 'wechat') {
      note = `<div class="wx-note">${icon('info', 13)}微信小游戏实时搜索 · 共 ${state.wxResults.length} 条结果</div>`;
    }
    host.innerHTML = note + `<div class="wx-list">${state.wxResults.map(wxResultRowHtml).join('')}</div>`;
    bindWxIcons(host);
  }

  function renderWx() {
    const input = $('#wx-search');
    if (input && input.value !== state.wxSearchQuery) input.value = state.wxSearchQuery;
    const clear = $('#wx-search-clear');
    if (clear) clear.hidden = !state.wxSearchQuery;
    const tab = state.wxTab === 'cache' ? 'cache' : 'local';
    $$('.wx-tab').forEach((btn) => {
      const on = btn.dataset.wxTab === tab;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const localPanel = $('[data-wx-panel="local"]');
    const cachePanel = $('[data-wx-panel="cache"]');
    if (localPanel) localPanel.hidden = tab !== 'local';
    if (cachePanel) cachePanel.hidden = tab !== 'cache';
    renderWxLocalGames();
    renderWxLocal();
    renderWxSearchResults();
  }

  async function wxScanFlow(button) {
    if (state.wxScanning) return;
    state.wxScanning = true;
    state.wxScanError = '';
    const restore = button && button.isConnected ? setButtonBusy(button, '正在扫描…') : null;
    renderWxLocal();
    try {
      const res = await api.wxScan();
      if (!res || !res.ok) {
        state.wxScanError = (res && res.error && res.error.message) || '扫描本机微信缓存失败';
        showToast(state.wxScanError, 'error');
      } else {
        state.wxScan = res;
        state.wxScanned = true;
        const games = Array.isArray(res.games) ? res.games : [];
        showToast(games.length
          ? `扫描到 ${games.length} 个本机小游戏${res.miniPrograms ? '，已跳过 ' + res.miniPrograms + ' 个普通小程序' : ''}`
          : '没有在本机微信缓存里扫到小游戏', games.length ? 'success' : 'info');
      }
    } catch (error) {
      state.wxScanError = '扫描本机微信缓存时出错：' + (error && error.message ? error.message : '未知错误');
      showToast(state.wxScanError, 'error');
    }
    state.wxScanning = false;
    if (restore) restore();
    renderWxLocal();
  }

  async function wxAddFlow(appid, button) {
    if (!appid || state.wxBusy[appid]) return;
    state.wxBusy[appid] = true;
    const restore = button && button.isConnected ? setButtonBusy(button, '正在添加…') : null;
    try {
      const res = await api.wxAdd(appid);
      if (!res || !res.ok) {
        showToast((res && res.error && res.error.message) || '添加到本地失败', 'error');
        return;
      }
      if (res.state) applyState(res.state);
      if (res.game && state.wxScan && Array.isArray(state.wxScan.games)) {
        const it = state.wxScan.games.find((g) => g.appid === appid);
        if (it) { it.installed = true; it.installedId = res.game.id; }
      }
      showToast(res.duplicate ? '已经在本地库里了' : `已添加「${res.game ? res.game.title : '小游戏'}」到本地库，可以在本地游戏里打开`, 'success');
      if (Array.isArray(res.warnings)) {
        for (const w of res.warnings.slice(0, 2)) if (w) showToast(String(w), 'info');
      }
    } catch (error) {
      showToast('添加小游戏时出错：' + (error && error.message ? error.message : '未知错误'), 'error');
    } finally {
      delete state.wxBusy[appid];
      if (restore) restore();
      if (state.page === 'wx') renderWx();
    }
  }

  function closeWxWaitModal() {
    const root = $('#modal-root');
    if (root && root.querySelector('.wx-wait-modal')) closeModal();
  }

  function openWxMacWaitModal(name) {
    const title = name || '这个小游戏';
    openModal(`
      <button class="modal-close" data-close type="button" aria-label="关闭">${icon('close', 15)}</button>
      <div class="modal-body">
        <span class="modal-kicker amber">${icon('wechat', 12)} 从微信导入</span>
        <h2 class="modal-title">请在微信里打开「${escapeHtml(title)}」</h2>
        <p class="modal-desc">已为你打开微信。Mac 版微信不支持被其他应用直接拉起小游戏，请在微信里搜索「${escapeHtml(title)}」并打开一次（或从最近使用 / 小程序面板点开）。微信拉取完代码包后，本应用会自动把它导入本地库，无需再点任何按钮。</p>
        <div class="parse-note">${icon('info', 14)}<span>正在等待微信下载完成…（最长等待 2 分钟，可以先把本窗口收起；导入成功后游戏会出现在本地游戏里）</span></div>
        <div class="modal-actions">
          <button class="btn btn-primary" data-close type="button">收起</button>
        </div>
      </div>`, 'wx-wait-modal');
  }

  function openWxLoginModal(name, qrDataUrl) {
    openModal(`
      <button class="modal-close" data-close type="button" aria-label="关闭">${icon('close', 15)}</button>
      <div class="modal-body">
        <span class="modal-kicker">${icon('wechat', 12)} 软件内下载</span>
        <h2 class="modal-title">扫码登录微信（只需一次）</h2>
        <p class="modal-desc">用手机微信扫码并在手机上点「确认」。确认后窗口会自动关闭并开始下载「${escapeHtml(name)}」。登录凭证只保存在本机应用数据目录，之后下载直接复用、不用再扫码，也不需要打开电脑微信客户端。</p>
        <div class="wx-qr-box">
          ${qrDataUrl
            ? `<img class="wx-qr-img" src="${qrDataUrl}" alt="微信登录二维码" />`
            : '<div class="wx-qr-empty">二维码生成中…</div>'}
        </div>
        <div class="parse-note">${icon('info', 14)}<span id="wx-login-status">请用手机微信扫码并确认…</span></div>
        <div class="modal-actions">
          <button class="btn btn-ghost" data-close type="button">取消</button>
          <button class="btn btn-primary" data-wx-login-refresh type="button">刷新二维码</button>
        </div>
      </div>`, 'wx-login-modal');
  }

  function openWxProgressModal(name, text) {
    openModal(`
      <div class="modal-body">
        <span class="modal-kicker">${icon('wechat', 12)} 软件内下载</span>
        <h2 class="modal-title">${escapeHtml(name)}</h2>
        <div class="wx-progress-box"><span class="spinner"></span><span id="wx-progress-text">${escapeHtml(text || '正在从微信平台下载代码包…')}</span></div>
        <p class="modal-desc">主包和全部分包会从微信平台拉取并自动解包入库，可能需要几十秒，请稍候。完成后会自动打开游戏。</p>
      </div>`, 'wx-progress-modal');
  }

  function closeWxProgressModal() {
    const root = $('#modal-root');
    if (root && root.querySelector('.wx-progress-modal')) closeModal();
  }

  /** 软件内扫码登录（单进程长连接轮询）：返回 Promise<boolean>，关闭弹窗/取消时返回 false。 */
  function wxRemoteLoginFlow(name) {
    return new Promise((resolve) => {
      let stopped = false;
      let attempt = 0;
      let currentGen = 0;
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const isOpen = () => !!document.querySelector('#modal-root .wx-login-modal');
      const setStatus = (text) => { const el = $('#wx-login-status'); if (el) el.textContent = text; };
      const finish = (ok) => {
        if (stopped) return;
        stopped = true;
        if (!ok && currentGen) api.wxRemoteLoginCancel(currentGen).catch(() => {});
        resolve(ok);
      };
      const stopByClose = () => {
        if (stopped) return;
        stopped = true;
        if (currentGen) api.wxRemoteLoginCancel(currentGen).catch(() => {});
        resolve(false);
      };

      const run = async () => {
        const myAttempt = ++attempt;
        setStatus('正在生成二维码…');
        let res = null;
        try { res = await api.wxRemoteLogin(); } catch { res = null; }
        if (stopped || myAttempt !== attempt) return;
        if (!res || !res.ok) {
          showToast((res && res.error && res.error.message) || '获取微信登录二维码失败', 'error');
          finish(false);
          return;
        }
        if (res.loggedIn) {
          stopped = true;
          currentGen = 0;
          resolve(true); // 复用已保存的登录态，无需弹窗
          return;
        }
        currentGen = res.gen;
        openWxLoginModal(name, res.qrDataUrl || '');
        const refreshBtn = $('#modal-root [data-wx-login-refresh]');
        if (refreshBtn) refreshBtn.addEventListener('click', () => {
          if (stopped) return;
          if (currentGen) api.wxRemoteLoginCancel(currentGen).catch(() => {});
          currentGen = 0;
          run(); // attempt 自增，旧轮询循环自动退出，不会叠加多个轮询器
        });

        while (!stopped && myAttempt === attempt) {
          if (!isOpen()) { stopByClose(); return; }
          let p = null;
          try { p = await api.wxRemoteLoginPoll(currentGen); } catch { p = null; }
          if (stopped || myAttempt !== attempt) return;
          if (!isOpen()) { stopByClose(); return; }
          const status = (p && p.status) || '';
          if (status === 'confirmed') {
            setStatus(`登录成功${p.nickName ? '（' + p.nickName + '）' : ''}，马上开始下载…`);
            currentGen = 0;
            await wait(250);
            if (stopped || myAttempt !== attempt) return;
            state.modalLocked = false;
            closeModal();
            stopped = true;
            resolve(true);
            return;
          }
          if (status === 'waiting') {
            setStatus('等待扫码…（扫码并在手机上确认后会自动跳转下载）');
          } else if (status === 'scanned') {
            setStatus('已扫码，请在手机上点「确认登录」…');
          } else if (status === 'finalizing') {
            setStatus('已确认，正在建立登录凭证…');
          } else if (status === 'expired' || status === 'cancelled') {
            setStatus('二维码已过期或被取消，请点「刷新二维码」重新扫码');
            return; // 保留弹窗与刷新按钮，不结束整个下载流程
          } else if (status === 'error') {
            const suffix = (p && p.retryable === false)
              ? '（冷却期内可关闭本弹窗稍后再试）'
              : '，可点「刷新二维码」重试';
            setStatus('登录失败：' + ((p && p.message) || '网络异常') + suffix);
            return;
          } else if (status === 'idle') {
            setStatus('登录会话已失效，请点「刷新二维码」');
            return;
          }
          await wait(600);
        }
      };
      run();
    });
  }

  async function wxDownloadFlow(appid, button) {
    if (!appid || state.wxBusy[appid]) return;
    const item = (state.wxResults || []).find((x) => x.appid === appid)
      || ((state.wxScan && state.wxScan.games) || []).find((g) => g.appid === appid);
    const name = item && item.name ? item.name : '这个小游戏';
    const isMac = (state.appInfo && state.appInfo.platform) === 'darwin';
    const hasRemote = !!(state.appInfo && state.appInfo.wxRemote);
    state.wxBusy[appid] = true;
    if (!hasRemote && isMac) openWxMacWaitModal(name);
    else if (hasRemote) openWxProgressModal(name, '正在连接微信平台，准备下载完整代码包…');
    else showToast('正在通过本机微信下载这个小游戏，可能需要十几秒…', 'info');
    renderWx();
    try {
      const orientation = item && item.orientation === 'portrait' ? 1 : item && item.orientation === 'landscape' ? 0 : undefined;
      const meta = { name, icon: (item && item.icon) || '' };
      let res = await api.wxDownload(appid, orientation, meta);
      if (res && !res.ok && res.error && res.error.code === 'WX_LOGIN_REQUIRED' && hasRemote) {
        closeWxProgressModal();
        const loggedIn = await wxRemoteLoginFlow(name);
        if (!loggedIn) {
          if (state.page === 'wx') renderWx();
          return;
        }
        openWxProgressModal(name, '登录成功！正在从微信平台下载代码包…');
        res = await api.wxDownload(appid, orientation, meta);
        // 若凭证刚好在下载时过期，允许再登录重试一次
        if (res && !res.ok && res.error && res.error.code === 'WX_LOGIN_REQUIRED') {
          closeWxProgressModal();
          const again = await wxRemoteLoginFlow(name);
          if (!again) { if (state.page === 'wx') renderWx(); return; }
          openWxProgressModal(name, '正在重新下载代码包…');
          res = await api.wxDownload(appid, orientation, meta);
        }
      }
      closeWxWaitModal();
      closeWxProgressModal();
      if (!res || !res.ok) {
        showToast((res && res.error && res.error.message) || '下载小游戏失败', 'error');
        return;
      }
      if (res.state) applyState(res.state);
      showToast(res.duplicate ? '这个小游戏已经在本地库里了' : `已下载「${res.game ? res.game.title : '小游戏'}」到本地库`, 'success');
      if (Array.isArray(res.warnings)) {
        for (const w of res.warnings.slice(0, 2)) if (w) showToast(String(w), 'info');
      }
      // 本地库变了：刷新内存里的本机缓存状态（走缓存接口，不重新全量扫描）
      if (state.wxScan) {
        try {
          const scan = api.wxScanCached ? await api.wxScanCached() : await api.wxScan();
          if (scan && scan.ok) state.wxScan = scan;
        } catch { /* ignore */ }
      }
      if (state.page === 'wx') { state.wxTab = 'local'; renderWx(); }
      // 下载完成后直接打开游戏
      if (res.game && res.game.id) playGame(res.game.id);
    } catch (error) {
      closeWxWaitModal();
      closeWxProgressModal();
      showToast('下载小游戏时出错：' + (error && error.message ? error.message : '未知错误'), 'error');
    } finally {
      closeWxWaitModal();
      closeWxProgressModal();
      delete state.wxBusy[appid];
      if (state.page === 'wx') renderWx();
    }
  }

  async function wxSearchFlow() {
    const seq = ++state.wxSearchSeq;
    const query = state.wxSearchQuery.trim();
    state.wxSearchError = '';
    if (!query) {
      // 没有输入关键词：清空结果，不发起搜索
      state.wxSearching = false;
      state.wxSearched = false;
      state.wxSearchedQuery = '';
      state.wxResults = [];
      state.wxSearchSource = '';
      if (state.page === 'wx') renderWxSearchResults();
      return;
    }
    state.wxSearching = true;
    renderWxSearchResults();
    try {
      const res = await api.wxSearch(query);
      if (seq !== state.wxSearchSeq) return;
      if (!res || !res.ok) {
        state.wxSearchError = (res && res.error && res.error.message) || '搜索小游戏失败';
      } else {
        state.wxResults = Array.isArray(res.results) ? res.results : [];
        state.wxSearched = true;
        state.wxSearchedQuery = query;
        state.wxSearchSource = res.source || '';
        state.wxSearchAnonymous = false;
        state.wxSearchNotice = res.source === 'fallback'
          ? `微信实时搜索暂不可用（${res.fallbackReason || '本机微信会话不可用'}），以下为本机缓存与内置目录的结果`
          : '';
      }
    } catch (error) {
      if (seq !== state.wxSearchSeq) return;
      state.wxSearchError = '搜索小游戏时出错：' + (error && error.message ? error.message : '未知错误');
    }
    state.wxSearching = false;
    if (state.page === 'wx') renderWxSearchResults();
  }

  async function wxLoadCachedScan() {
    if (state.wxScanning || state.wxCacheLoading) return;
    if (!api.wxScanCached) { wxScanFlow($('#wx-scan-btn')); return; }
    state.wxCacheLoading = true;
    renderWxLocal();
    try {
      const res = await api.wxScanCached();
      if (res && res.ok) {
        state.wxScan = res;
        state.wxScanned = true;
        state.wxScanError = '';
      } else if (res && res.error && res.error.message && !state.wxScan) {
        state.wxScanError = res.error.message;
      }
    } catch { /* 读取缓存失败不打断页面 */ }
    state.wxCacheLoading = false;
    if (state.page === 'wx') renderWx();
  }

  function enterWx() {
    renderWx();
    // 进来只读上次扫描缓存，不再自动全量扫描（想刷新手动点「一键扫描」）
    if (!state.wxScanned) wxLoadCachedScan();
    // 不搜索就不发搜索请求，结果默认留空
  }

  async function wxRemoveCacheFlow(appid) {
    if (!appid) return;
    if (state.wxScan && Array.isArray(state.wxScan.games)) {
      state.wxScan.games = state.wxScan.games.filter((g) => g && g.appid !== appid);
    }
    renderWxLocal();
    try {
      const res = await api.wxRemoveCacheEntry(appid);
      if (res && res.ok && res.scan) state.wxScan = res.scan;
    } catch { /* 本地已先移除 */ }
    showToast('已从缓存列表移除该记录（微信自身的缓存文件未改动）', 'info');
  }

  function handleWxAction(action, el) {
    if (!action) return;
    const btn = el && el.tagName === 'BUTTON' ? el : null;
    if (action === 'scan') wxScanFlow($('#wx-scan-btn'));
    else if (action === 'add-local') wxAddFlow(el.dataset.appid, btn);
    else if (action === 'download') wxDownloadFlow(el.dataset.appid, btn);
    else if (action === 'play') playGame(el.dataset.id);
    else if (action === 'delete') handleDeleteButton(el, el.dataset.id);
    else if (action === 'remove-cache') wxRemoveCacheFlow(el.dataset.appid);
    else if (action === 'switch-cache') { state.wxTab = 'cache'; renderWx(); }
    else if (action === 'switch-local') { state.wxTab = 'local'; renderWx(); }
  }

  function bindWxEvents() {
    const scanBtn = $('#wx-scan-btn');
    if (scanBtn) scanBtn.addEventListener('click', () => wxScanFlow(scanBtn));
    const page = $('#page-wx');
    if (!page) return;
    page.addEventListener('click', (e) => {
      const tabBtn = e.target.closest('[data-wx-tab]');
      if (tabBtn) {
        const next = tabBtn.dataset.wxTab === 'cache' ? 'cache' : 'local';
        if (next !== state.wxTab) { state.wxTab = next; renderWx(); }
        return;
      }
      const btn = e.target.closest('[data-wx-action]');
      if (!btn || btn.disabled) return;
      handleWxAction(btn.dataset.wxAction, btn);
    });
    const input = $('#wx-search');
    if (input) {
      input.addEventListener('input', () => {
        state.wxSearchQuery = input.value;
        const clear = $('#wx-search-clear');
        if (clear) clear.hidden = !state.wxSearchQuery;
        // 输入时只更新时间提示，不自动搜索；按回车后才发请求（避免频繁请求卡顿与限频）
        const q = state.wxSearchQuery.trim();
        if (q && q !== state.wxSearchedQuery && state.page === 'wx') renderWxSearchResults();
      });
      input.addEventListener('keydown', (e) => {
        // 中文输入法选词时的回车不算提交搜索
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          wxSearchFlow();
        }
      });
    }
    const clear = $('#wx-search-clear');
    if (clear) {
      clear.addEventListener('click', () => {
        state.wxSearchQuery = '';
        if (input) { input.value = ''; input.focus(); }
        clear.hidden = true;
        wxSearchFlow();
      });
    }
  }

  // ---------------------------------------------------------------------------
  // 设置页
  // ---------------------------------------------------------------------------

  function runtimeBoxHtml(kind) {
    const isPlayer = kind === 'player';
    const list = (isPlayer ? state.runtimes.players : state.runtimes.browsers) || [];
    const customPath = isPlayer ? state.prefs.playerPath : state.prefs.browserPath;
    const title = isPlayer ? 'Flash 独立播放器' : '支持 Flash 的浏览器';
    const emptyText = isPlayer
      ? '还没有检测到 Flash 独立播放器（如 flashplayer.exe）。可以点「选择程序」手动指定，或使用内置兼容预览。'
      : '还没有检测到支持 Flash 的浏览器。360 极速 / 安全、QQ、搜狗等浏览器通常可以直接使用。';
    const files = list.map((item) => `<div class="runtime-file" title="${escapeHtml(item.path)}">
        <span class="rt-dot"></span><span class="name">${escapeHtml(item.name)}</span><code>${escapeHtml(item.path)}</code>
      </div>`).join('');
    return `<div class="runtime-box">
      <div class="runtime-box-head">
        <span class="rt-ico">${icon(isPlayer ? 'zap' : 'globe', 15)}</span>
        <strong>${title}</strong>
        <span class="status-pill ${list.length ? 'ok' : 'none'}">${list.length ? '已检测到 ' + list.length + ' 个' : '未检测到'}</span>
      </div>
      <div class="runtime-path">${list.length ? files : `<div class="runtime-empty">${emptyText}</div>`}</div>
      <div class="runtime-actions">
        <button class="btn btn-white btn-sm" data-action="${isPlayer ? 'choose-player' : 'choose-browser'}" type="button">${icon('folder', 15)}选择程序…</button>
        ${customPath ? `<button class="text-btn" data-action="${isPlayer ? 'clear-player' : 'clear-browser'}" type="button">清除自定义路径</button>` : ''}
      </div>
    </div>`;
  }

  function renderSettings() {
    const host = $('#settings-content');
    if (!host) return;
    const mode = state.prefs.launchMode || 'compatible';
    const runtimes = state.runtimes || { players: [], browsers: [] };
    const size = sizeParts(localStats().totalBytes);
    const playCount = localStats().playCount;
    const modes = [
      { id: 'compatible', icon: 'monitor', title: '内置兼容内核', badge: '默认', desc: '点「开始游戏」直接用内置离线 Ruffle 内核独立窗口打开，不依赖本机 Flash。' },
      { id: 'player', icon: 'zap', title: '独立播放器', desc: '改用本机 Flash 独立播放器打开本地 .swf 文件。' },
      { id: 'browser', icon: 'globe', title: 'Flash 浏览器', desc: '用支持 Flash 的浏览器打开本地播放页，窗口更接近网页版。' },
    ];
    const version = (state.appInfo && state.appInfo.version) || '0.1.0';
    const dataDir = (state.appInfo && state.appInfo.dataDir) || '';

    host.innerHTML = `<div class="settings-wrap">
      <div class="page-head">
        <div>
          <div class="eyebrow">PREFERENCES</div>
          <h1>设置</h1>
          <p>选择本地游戏用什么方式启动，查看 Flash 环境检测结果，以及管理数据保存位置。</p>
        </div>
      </div>

      <section class="settings-card">
        <div class="settings-card-head">
          <div>
            <h2>${icon('play', 18)}启动方式</h2>
            <p>默认用内置兼容内核直接启动，不用装 Flash；只有你明确切到「独立播放器 / Flash 浏览器」才会调用本机程序。</p>
          </div>
          <button class="btn btn-white btn-sm" data-action="refresh-runtimes" type="button">${icon('refresh', 15)}重新检测</button>
        </div>
        <div class="mode-grid">
          ${modes.map((m) => `<button class="mode-option ${mode === m.id ? 'active' : ''}" data-action="set-mode" data-mode="${m.id}" type="button">
            <span class="mode-check">${icon('check', 11)}</span>
            <span class="mode-ico">${icon(m.icon, 17)}</span>
            <strong>${m.title}${m.badge ? `<em>${m.badge}</em>` : ''}</strong>
            <span class="mode-desc">${m.desc}</span>
          </button>`).join('')}
        </div>
        <div class="runtime-grid">
          ${runtimeBoxHtml('player')}
          ${runtimeBoxHtml('browser')}
        </div>
        <div class="rt-note">${icon('info', 14)}<span>默认「内置兼容内核」：点「开始游戏」直接在独立窗口里运行，操作指南收在窗口右侧的伸缩框里。对 Flash 行为要求苛刻的游戏，再切到「独立播放器」或「Flash 浏览器」；当前检测到 ${runtimes.players.length} 个播放器、${runtimes.browsers.length} 个 Flash 浏览器。</span></div>
      </section>

      <section class="settings-card">
        <div class="settings-card-head">
          <div>
            <h2>${icon('archive', 18)}存储与数据</h2>
            <p>游戏文件、封面和索引都保存在下面这个目录里；应用卸载时不会自动删除，方便你备份或迁移。</p>
          </div>
        </div>
        <div class="data-path">${icon('folder', 15)}<code title="${escapeHtml(dataDir)}">${escapeHtml(dataDir)}</code></div>
        <div class="settings-stats">
          <div class="stat-tile"><div class="stat-num">${state.games.length}<small>款</small></div><div class="stat-label">本地游戏</div></div>
          <div class="stat-tile"><div class="stat-num">${escapeHtml(size.value)}<small>${escapeHtml(size.unit)}</small></div><div class="stat-label">已占空间</div></div>
          <div class="stat-tile"><div class="stat-num">${playCount}<small>次</small></div><div class="stat-label">累计启动</div></div>
        </div>
        <div class="settings-actions">
          <button class="btn btn-primary" data-action="open-data-dir" type="button">${icon('folder')}打开数据目录</button>
          <button class="btn btn-white" data-action="import-swf" type="button">${icon('upload')}导入本地 SWF</button>
        </div>
      </section>

      <section class="settings-card">
        <div class="about-grid">
          ${logoMark('about-logo')}
          <div class="about-text">
            <h3>FlashNest 小游戏盒 <span class="about-version">v${escapeHtml(version)}</span></h3>
            <p>把 4399、7k7k 等站点上的经典 Flash 小游戏收进本地：在线页面自动嗅探、一键保存、离线启动。应用本身不依赖网络，运行时也不会再去下载任何组件。</p>
            <div class="about-chips">
              <span class="about-chip">${icon('check', 12)}4399 / 7k7k 页面解析</span>
              <span class="about-chip">${icon('check', 12)}全网 SWF 嗅探</span>
              <span class="about-chip">${icon('check', 12)}本机 Flash 优先</span>
              <span class="about-chip">${icon('check', 12)}内置离线兼容内核</span>
              <span class="about-chip">${icon('check', 12)}数据只存本机</span>
            </div>
            <div class="about-links">
              <button class="btn btn-white btn-sm" data-action="open-github" type="button">${icon('external', 15)}GitHub 仓库</button>
              <button class="btn btn-ghost btn-sm" data-action="open-data-dir" type="button">${icon('folder', 15)}本地数据目录</button>
            </div>
          </div>
        </div>
        <div class="disclaimer">FlashNest 是非官方的个人学习与怀旧工具，与 4399、7k7k、Adobe、Ruffle 均无关联。小游戏及其角色版权归原作者与对应站点所有，请仅保存你有权使用的游戏，不要用于商业传播。内置兼容内核基于开源项目 Ruffle（MIT / Apache-2.0）。</div>
      </section>
    </div>`;
    bindSettingsEvents();
  }

  function bindSettingsEvents() {
    const host = $('#settings-content');
    if (!host) return;
    host.onclick = async (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      if (action === 'set-mode') {
        const mode = btn.dataset.mode;
        const res = await api.updatePrefs({ launchMode: mode });
        if (!res || !res.ok) { showToast((res && res.error && res.error.message) || '设置失败', 'error'); return; }
        state.prefs = res.prefs;
        state.runtimes = res.runtimes;
        renderSettings();
        const label = { auto: '内置兼容内核', player: '独立播放器', browser: 'Flash 浏览器', compatible: '内置兼容内核' }[mode] || mode;
        showToast('启动方式已切换为：' + label, 'success');
      } else if (action === 'refresh-runtimes') {
        const restore = setButtonBusy(btn, '检测中…');
        const res = await api.getRuntimes();
        restore();
        if (res && res.ok) {
          state.runtimes = res.runtimes;
          renderSettings();
          const total = (res.runtimes.players.length + res.runtimes.browsers.length);
          showToast(total > 0 ? `检测完成：找到 ${total} 个可用程序` : '检测完成：暂未发现本机 Flash 程序，可以使用内置兼容预览', total > 0 ? 'success' : 'info');
        } else showToast('检测失败，请稍后再试', 'error');
      } else if (action === 'choose-player' || action === 'choose-browser') {
        const kind = action === 'choose-player' ? 'player' : 'browser';
        const restore = setButtonBusy(btn, '选择中…');
        const picked = await api.chooseExecutable(kind);
        if (!picked || !picked.ok) {
          restore();
          if (picked && !picked.canceled) showToast((picked.error && picked.error.message) || '没有选中可用的程序', 'error');
          return;
        }
        const patch = kind === 'player' ? { playerPath: picked.path } : { browserPath: picked.path };
        const res = await api.updatePrefs(patch);
        restore();
        if (!res || !res.ok) { showToast((res && res.error && res.error.message) || '保存失败', 'error'); return; }
        state.prefs = res.prefs;
        state.runtimes = res.runtimes;
        renderSettings();
        showToast(kind === 'player' ? `已选择 Flash 播放器：${picked.fileName || '自定义程序'}` : `已选择 Flash 浏览器：${picked.fileName || '自定义程序'}`, 'success');
      } else if (action === 'clear-player' || action === 'clear-browser') {
        const patch = action === 'clear-player' ? { playerPath: '' } : { browserPath: '' };
        const res = await api.updatePrefs(patch);
        if (res && res.ok) {
          state.prefs = res.prefs;
          state.runtimes = res.runtimes;
          renderSettings();
          showToast('已清除自定义路径', 'info');
        } else showToast('清除失败', 'error');
      } else if (action === 'open-data-dir') {
        const res = await api.openDataDir();
        if (res && !res.ok) showToast((res.error && res.error.message) || '无法打开数据目录', 'error');
      } else if (action === 'import-swf') {
        importSwfFlow();
      } else if (action === 'open-github') {
        const res = await api.openExternal(GITHUB_URL);
        if (res && !res.ok) showToast('无法打开浏览器', 'error');
      }
    };
  }

  // ---------------------------------------------------------------------------
  // 全局事件绑定
  // ---------------------------------------------------------------------------

  function bindStaticEvents() {
    // 侧栏导航
    $$('.nav-item').forEach((btn) => btn.addEventListener('click', () => go(btn.dataset.nav)));
    $('#side-tip-online').addEventListener('click', () => go('online'));
    $('#sidebar-toggle').addEventListener('click', () => {
      const next = !state.prefs.sidebarCollapsed;
      state.prefs.sidebarCollapsed = next;
      applyLayoutPrefs();
      api.updatePrefs({ sidebarCollapsed: next }).then((res) => { if (res && res.ok) state.prefs = res.prefs; }).catch(() => {});
    });

    // 首页（事件委托）
    const home = $('#home-content');
    home.addEventListener('submit', (e) => {
      if (e.target && e.target.id === 'hero-form') {
        e.preventDefault();
        handleHeroSearch();
      }
    });
    home.addEventListener('input', (e) => {
      if (e.target && e.target.id === 'hero-input') {
        const clear = $('#hero-clear');
        if (clear) clear.hidden = !e.target.value;
      }
    });
    home.addEventListener('click', (e) => {
      if (e.target.closest('#hero-clear')) {
        const input = $('#hero-input');
        if (input) { input.value = ''; input.focus(); }
        e.target.closest('#hero-clear').hidden = true;
        return;
      }
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      if (action === 'go-online') go('online');
      else if (action === 'go-local') go('local');
      else if (action === 'open-site') openOnlineUrl(btn.dataset.url);
      else if (action === 'open-online') go('online');
      else if (action === 'import-swf') importSwfFlow();
      else if (action === 'play') playGame(btn.dataset.id);
      else if (action === 'delete') handleLocalAction('delete', btn.dataset.id, btn);
    });

    // 本地页
    $('#btn-import-swf').addEventListener('click', importSwfFlow);
    $('#btn-local-online').addEventListener('click', () => go('online'));
    $('#local-search').addEventListener('input', (e) => {
      state.localQuery = e.target.value;
      const clear = $('#local-search-clear');
      if (clear) clear.hidden = !state.localQuery;
      renderLocalBody();
    });
    $('#local-search-clear').addEventListener('click', () => {
      state.localQuery = '';
      const input = $('#local-search');
      if (input) { input.value = ''; input.focus(); }
      $('#local-search-clear').hidden = true;
      renderLocalBody();
    });
    $('#local-sort').addEventListener('change', (e) => {
      state.localSort = e.target.value;
      renderLocalBody();
    });
    $('#local-chips').addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      state.localCategory = chip.dataset.cat || '全部';
      renderLocalChips();
      renderLocalBody();
    });
    $('#local-body').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      handleLocalAction(btn.dataset.action, btn.dataset.id, btn);
    });

    // 在线页静态按钮：嗅探并下载当前页面游戏（直接保存，不弹解析选择框）
    $('#btn-parse-current').addEventListener('click', async () => {
      await sniffAndDownloadCurrentPage($('#btn-parse-current'));
    });
    bindSniffEvents();
    bindWxEvents();

    // 全局：点击空白关闭卡片菜单、取消删除二次确认，ESC 关闭弹窗/取消确认
    document.addEventListener('click', (e) => {
      if (state.openMenuId && !e.target.closest('.card-menu') && !e.target.closest('[data-action="menu"]')) {
        state.openMenuId = null;
        if (state.page === 'local') renderLocalBody();
      }
      if (!e.target.closest('.entry-del-btn.confirming')) resetPendingDelete();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        resetPendingDelete();
        if ($('#modal-root').firstElementChild) closeModal();
        else if (state.openMenuId) { state.openMenuId = null; if (state.page === 'local') renderLocalBody(); }
      }
    });
    bindDragAndDrop();
  }

  function bindDragAndDrop() {
    const overlay = $('#drop-overlay');
    let depth = 0;
    const hasFiles = (e) => {
      const types = e.dataTransfer && e.dataTransfer.types;
      return !!types && Array.from(types).includes('Files');
    };
    window.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      overlay.classList.add('show');
    });
    window.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) overlay.classList.remove('show');
    });
    window.addEventListener('drop', async (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      overlay.classList.remove('show');
      const files = Array.from(e.dataTransfer.files || []);
      const swfs = files.filter((f) => /\.swf$/i.test(f.name));
      if (!swfs.length) {
        showToast('请拖入 .swf 格式的 Flash 游戏文件', 'error');
        return;
      }
      const paths = swfs.map((f) => {
        try { return api.getPathForFile(f); } catch { return ''; }
      }).filter(Boolean);
      if (!paths.length) {
        showToast('没有读取到文件路径，请点「导入 SWF」按钮选择文件', 'error');
        return;
      }
      const res = await api.importSwfPaths(paths);
      if (!res || !res.ok) {
        showToast((res && res.error && res.error.message) || '导入失败', 'error');
        return;
      }
      await handleImportResults(res.results || []);
    });
  }

  // ---------------------------------------------------------------------------
  // 启动
  // ---------------------------------------------------------------------------

  async function init() {
    hydrateIcons();
    bindStaticEvents();
    setupWebview();

    if (!api) {
      showToast('预加载脚本没有注入，请通过 FlashNest 应用启动', 'error');
      return;
    }

    try {
      const res = await api.getState();
      if (!res || !res.ok) {
        showToast('应用初始化失败，请重启后再试', 'error');
        return;
      }
      applyState(res);
      syncSniffList();
      const initial = ['home', 'local', 'online', 'wx', 'settings'].includes(state.prefs.lastPage) ? state.prefs.lastPage : 'home';
      go(initial, { skipSave: true });
    } catch (error) {
      showToast('应用启动时出错：' + (error && error.message ? error.message : '未知错误'), 'error');
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
