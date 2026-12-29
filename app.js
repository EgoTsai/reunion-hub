(() => {
  'use strict';

  const CFG = window.REUNION_CONFIG || {
    DEFAULT_API_URL: '',
    APP_TITLE: '雙城信班小學同學會｜2027 特別動員　目標：同學會聚餐，全班到齊大合照',
    APP_SUBTITLE: '目標：同學會聚餐，全班到齊大合照',
    IMAGE_MAX_DIM: 1600,
    IMAGE_QUALITY: 0.84,
    MAX_DOC_MB: 8
  };

  function normalizeGoalText(text) {
    return String(text || '').replace(/目標：全班到齊大合照/g, '目標：同學會聚餐，全班到齊大合照');
  }

  const STORAGE_KEYS = {
    API_URL: 'reunion_api_url',
    PASSCODE: 'reunion_passcode',
    NICKNAME: 'reunion_nickname',
    AUTO_LOGIN: 'reunion_auto_login_v1',
    THEME: 'reunion_theme_v3',
    LIKED_MEMORIES: 'reunion_liked_memories_v1',
    DEMO_DATA: 'reunion_demo_data_v3'
  };

  const TAB_LABELS = {
    overview: '簽到本',
    classmates: '通訊錄',
    memories: '照片佈告欄',
    restaurants: '餐廳推薦',
    dates: '日期投票'
  };

  const state = {
    mode: 'live', // 'live' | 'demo'
    theme: 'light', // 預設 'light' (暖色淡色) | 'dark' (藍黑高對比)
    apiUrl: '',
    passcode: '',
    nickname: '',
    supportsPostRead: true,
    data: null,
    activeTab: 'overview',
    navHistory: [],
    openModals: [],
    lastHomeBackAt: 0,
    historyGuardArmed: false,
    boardPage: 0,
    cmFilterStatus: 'ALL',
    cmFilterStreet: '',
    cmSearch: '',
    memFilterEra: 'ALL',
    fileFilterCat: 'ALL',
    checkinMode: 'existing', // 'existing' | 'new'
    photoCache: new Map(), // fileId -> dataUrl
    photoLoading: new Set(),
    lightboxIndex: -1,
    lightboxList: [],
    slideshowTimer: null,
    slideshowIndex: 0,
    slideshowPlaying: true
  };

  // ---------- Helpers ----------
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));
  function setText(sel, val) { const el = $(sel); if (el) el.textContent = val; }
  function renderSplitTitle(el, titleStr) {
    if (!el) return;
    const parts = String(titleStr || '').split(/[｜|]/).map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      el.innerHTML = `<span class="title-line">${esc(parts[0])}</span><span class="title-line title-line-sub">${esc(parts.slice(1).join('｜'))}</span>`;
    } else {
      el.innerHTML = `<span class="title-line">${esc(titleStr)}</span>`;
    }
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeUrl(url) {
    const u = String(url || '').trim();
    if (!u) return '';
    try {
      const parsed = new URL(u);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.href;
    } catch (_) {}
    return '';
  }

  function isTrustedImageUrl(url) {
    const u = safeUrl(url);
    if (!u) return false;
    try {
      const parsed = new URL(u);
      if (parsed.protocol !== 'https:') return false;
      const host = parsed.hostname.toLowerCase();
      return (
        host === 'lh3.googleusercontent.com' ||
        host === 'lh5.googleusercontent.com' ||
        host === 'maps.gstatic.com' ||
        host === 'streetviewpixels-pa.googleapis.com'
      );
    } catch (_) {
      return false;
    }
  }

  const BLOCKED_UPLOAD_EXT_RE = /\.(exe|bat|cmd|com|msi|scr|pif|ps1|vbs|vbe|js|jse|wsf|wsh|hta|url|lnk|reg|dll|sh|html?|svg|php|jsp|asp)$/i;

  function formatNow() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function parseTimestamp(str) {
    const s = String(str || '').trim();
    if (!s) return 0;
    const norm = s.replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})/, '$1T$2:00');
    const t = Date.parse(norm);
    return isNaN(t) ? 0 : t;
  }

  function formatDisplayDate(str) {
    const s = String(str || '').trim();
    if (!s) return '';
    const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
    if (m) return m[1];
    const d = new Date(s);
    if (!isNaN(d.getTime())) {
      const pad = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }
    return s;
  }

  function getLikedSet() {
    try {
      const arr = JSON.parse(localStorage.getItem(STORAGE_KEYS.LIKED_MEMORIES) || '[]');
      return new Set(Array.isArray(arr) ? arr : []);
    } catch (_) {
      return new Set();
    }
  }

  function hasLikedMemory(memId) {
    const liked = getLikedSet();
    const who = normalizeName(state.nickname);
    return liked.has(memId) || (who && liked.has(`${who}::${memId}`));
  }

  function markMemoryLiked(memId) {
    const liked = getLikedSet();
    liked.add(memId);
    const who = normalizeName(state.nickname);
    if (who) liked.add(`${who}::${memId}`);
    try {
      localStorage.setItem(STORAGE_KEYS.LIKED_MEMORIES, JSON.stringify(Array.from(liked)));
    } catch (_) {}
  }

  function formatPhoneDisplay(raw) {
    const s = String(raw || '').trim().replace(/^'/, '');
    if (/^9\d{8}$/.test(s)) return '0' + s;
    return s;
  }

  function getClassmateEmail(c) {
    const raw = String((c && (c.email || c.owner)) || '').trim();
    return raw.includes('@') ? raw : '';
  }

  function formatWeekday(dateStr) {
    if (!dateStr) return '';
    const d = new Date(dateStr + 'T00:00:00');
    if (isNaN(d.getTime())) return dateStr;
    const days = ['日', '一', '二', '三', '四', '五', '六'];
    return `${dateStr} (${days[d.getDay()]})`;
  }

  function normalizeName(str) {
    return String(str || '').replace(/\s+/g, '').replace(/[（(].*?[）)]/g, '').trim();
  }

  function findMyClassmateCard() {
    if (!state.data || !state.nickname) return null;
    const me = normalizeName(state.nickname);
    if (!me) return null;
    const list = state.data.classmates || [];
    return list.find((c) => normalizeName(c.name) === me)
      || list.find((c) => me.length >= 2 && normalizeName(c.name).includes(me))
      || null;
  }

  function isAdminUser() {
    const me = normalizeName(state.nickname);
    if (!me || !state.data) return false;
    const rawAdmins = String((state.data.settings || {})['總召集人'] || '');
    const admins = rawAdmins.split(/[,，、/]+/).map(normalizeName).filter(Boolean);
    return admins.some((a) => a === me);
  }

  function canEditClassmate(c) {
    if (!c) return false;
    if (isAdminUser()) return true;
    const me = normalizeName(state.nickname);
    if (!me) return false;
    const target = normalizeName(c.name);
    return Boolean(target && target === me);
  }

  function canDeleteMemory(m) {
    if (!m) return false;
    const me = normalizeName(state.nickname);
    if (!me) return false;
    if (isAdminUser()) return true;
    const up = normalizeName(m.uploader);
    return Boolean(up && up === me);
  }

  function getDistinctMemoryStory(m) {
    if (!m) return '';
    const title = String(m.title || '').trim();
    const story = String(m.story || '').trim();
    if (!story || story === title) return '';
    return story;
  }

  function applyTheme(theme) {
    const next = theme === 'light' ? 'light' : 'dark';
    state.theme = next;
    document.documentElement.setAttribute('data-theme', next);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', next === 'dark' ? '#0A0D12' : '#EEF1F2');
    $$('[data-toggle-theme]').forEach((btn) => {
      btn.textContent = next === 'dark' ? '☀️ 淡色' : '🌙 暗色';
      btn.title = next === 'dark' ? '切換為淡色光影漸層介面' : '切換為暗色曜石微光介面';
    });
    try { localStorage.setItem(STORAGE_KEYS.THEME, next); } catch (_) {}
  }

  function toast(msg, type = 'info') {
    const container = $('#toast-container');
    const el = document.createElement('div');
    el.className = `toast ${type === 'success' ? 'toast-success' : type === 'error' ? 'toast-error' : ''}`;
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s';
      setTimeout(() => el.remove(), 260);
    }, 3400);
  }

  function openModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.remove('hidden');
    state.openModals = state.openModals.filter((m) => m !== id);
    state.openModals.push(id);
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
    state.openModals = state.openModals.filter((m) => m !== id);
  }

  function updateBackButtons() {
    const prevTab = state.navHistory.length ? state.navHistory[state.navHistory.length - 1] : 'overview';
    const prevLabel = TAB_LABELS[prevTab] || '簽到本';
    $$('[data-nav-back]').forEach((btn) => {
      btn.title = `回上一頁（${prevLabel}）`;
      btn.setAttribute('aria-label', `回上一頁（${prevLabel}）`);
    });
    const ovBack = $('#btn-overview-back');
    if (ovBack) {
      ovBack.classList.toggle('hidden', state.navHistory.length === 0);
    }
  }

  function armHistoryGuard() {
    try {
      if (!state.historyGuardArmed) {
        window.history.replaceState({ reunionGuard: 'base' }, '');
        window.history.pushState({ reunionGuard: 'active' }, '');
        state.historyGuardArmed = true;
      } else {
        window.history.pushState({ reunionGuard: 'active' }, '');
      }
    } catch (_) {}
  }

  function handleNavBack(opts = {}) {
    const fromPopstate = Boolean(opts.fromPopstate);

    // 1. 若正在播放全螢幕幻燈片，先關閉幻燈片
    const ss = $('#slideshow-overlay');
    if (ss && !ss.classList.contains('hidden')) {
      stopSlideshow();
      if (fromPopstate) armHistoryGuard();
      return;
    }

    // 2. 若有開啟的彈窗／燈箱，先關閉最上層那一個
    if (state.openModals.length > 0) {
      const topModal = state.openModals[state.openModals.length - 1];
      closeModal(topModal);
      if (fromPopstate) armHistoryGuard();
      return;
    }

    // 3. 若站內瀏覽歷程有上一頁，返回上一頁
    if (state.navHistory.length > 0) {
      const prevTab = state.navHistory.pop();
      switchTab(prevTab, { fromBack: true });
      if (fromPopstate) armHistoryGuard();
      return;
    }

    // 4. 若目前不在總覽頁，返回進度總覽
    if (state.activeTab !== 'overview') {
      switchTab('overview', { fromBack: true });
      if (fromPopstate) armHistoryGuard();
      return;
    }

    // 5. 已在首頁且由手機／瀏覽器返回鍵觸發：防誤觸保護（2.5 秒內連按兩次才離開）
    if (fromPopstate) {
      const now = Date.now();
      if (now - state.lastHomeBackAt < 2500) {
        state.historyGuardArmed = false;
        window.history.back();
      } else {
        state.lastHomeBackAt = now;
        armHistoryGuard();
        toast('💡 已在首頁！2 秒內再按一次返回即可離開');
      }
    }
  }

  function parseHashApiUrl() {
    // 若已於 config.js 鎖定官方後端網址，拒絕外部 #api= 覆寫以防釣魚偷取通關密語
    if (CFG.DEFAULT_API_URL) {
      if (window.location.hash && window.location.hash.includes('api=')) {
        try { window.history.replaceState(null, '', window.location.pathname + window.location.search); } catch (_) {}
      }
      return '';
    }
    const hash = window.location.hash || '';
    const m = hash.match(/api=([^&]+)/);
    if (m && m[1]) {
      try {
        const decoded = decodeURIComponent(m[1]).trim();
        if (/^https:\/\/script\.google\.com\/macros\/s\/[a-zA-Z0-9_-]+\/exec$/i.test(decoded)) {
          return decoded;
        }
      } catch (_) {}
    }
    return '';
  }

  // ---------- Demo Mode Sample Data (100% Fictional, Zero PII) ----------
  function makeSampleSvgPhoto(bg1, bg2, emoji, title, sub) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${bg1}"/>
          <stop offset="100%" stop-color="${bg2}"/>
        </linearGradient>
      </defs>
      <rect width="800" height="600" fill="url(#g)"/>
      <rect x="34" y="34" width="732" height="532" rx="18" fill="none" stroke="rgba(255,255,255,0.45)" stroke-width="3" stroke-dasharray="10 8"/>
      <text x="400" y="255" font-size="112" text-anchor="middle">${emoji}</text>
      <text x="400" y="365" font-size="38" font-family="serif" font-weight="700" fill="#FFFFFF" text-anchor="middle">${title}</text>
      <text x="400" y="420" font-size="22" font-family="sans-serif" fill="rgba(255,255,255,0.88)" text-anchor="middle">${sub}</text>
    </svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  function createDemoData() {
    const saved = localStorage.getItem(STORAGE_KEYS.DEMO_DATA);
    if (saved) {
      try { return JSON.parse(saved); } catch (_) {}
    }
    const p1 = makeSampleSvgPhoto('#0D2345', '#1E4E79', '🏫', '新店雙城國小校園（展示範例）', '安康路三段322號・共同的童年記憶');
    const p2 = makeSampleSvgPhoto('#5C2B1E', '#9C512B', '🚌', '畢業旅行遊覽車合影（範例）', '大家一起唱卡拉OK的午後');
    const p3 = makeSampleSvgPhoto('#143B34', '#266B5D', '📜', '泛黃的手寫通訊錄（範例）', '一切的起點！準備找齊全班');

    return {
      syncedAt: formatNow() + ' (展示模式)',
      driveUploadFolderUrl: '',
      driveMemoryFolderUrl: '',
      sheetUrl: '',
      settings: {
        '活動標題': '雙城信班小學同學會｜2027 特別動員　目標：同學會聚餐，全班到齊大合照',
        '活動副標': '目標：同學會聚餐，全班到齊大合照',
        '目標日期暫定': '2027 農曆大年初三～初五（投票中）',
        'LINE群組連結': '',
        '最新公告': '1. 上線簽到留下資料　2. 上傳照片創造回憶　3. 準備吃大餐'
      },
      classmates: [
        { id: 'C01', name: '王小明（範例）', phone8: '02-2210-0001', phone7: '2100001', address: '新北市新店區富貴街範例1號', status: '已確認出席', contact: 'LINE: ming_demo', owner: '發起人', updatedBy: '王小明', note: '已上線簽到！好久不見大家！', updatedAt: '2026-12-29' },
        { id: 'C02', name: '陳小華（範例）', phone8: '02-2215-0002', phone7: '2150002', address: '新北市新店區安康路三段範例2號', status: '已聯繫', contact: 'LINE: hua_demo', owner: '發起人', updatedBy: '陳小華', note: '已簽到並更新聯絡方式，幫忙找如意街鄰居', updatedAt: '2026-12-29' },
        { id: 'C03', name: '林美玲（範例）', phone8: '02-2210-0003', phone7: '2100003', address: '新北市新店區如意街範例3號', status: '尋找中', contact: '', owner: '陳小華', updatedBy: '陳小華', note: '老家市話有撥通，長輩答應轉交 LINE', updatedAt: '2026-12-29' },
        { id: 'C04', name: '張志豪（範例）', phone8: '02-2215-0004', phone7: '2150004', address: '新北市新店區安泰路範例4號', status: '未聯繫', contact: '', owner: '', updatedBy: '系統建檔', note: '歡迎點「我來聯繫」認領撥打升碼市話', updatedAt: '2026-12-29' },
        { id: 'C05', name: '黃淑芬（範例）', phone8: '02-2217-0005', phone7: '2170005', address: '新北市新店區北宜路二段範例5號', status: '未聯繫', contact: '', owner: '', updatedBy: '系統建檔', note: '尚未聯絡', updatedAt: '2026-12-29' }
      ],
      restaurants: [
        { id: 'R01', name: '新店大坪林合菜包廂餐廳（範例）', area: '捷運大坪林站', cuisine: '台菜合菜', budget: 'NT$ 650–850', transit: '獨立30人包廂、近捷運好停車', url: '', recommender: '王小明', reason: '圓桌好聊天、獨立空間還能投影播放時光回憶錄！', votes: 3, voters: ['王小明', '陳小華', '發起人'] },
        { id: 'R02', name: '裕隆城／小碧潭聚餐餐廳（範例）', area: '捷運七張／小碧潭', cuisine: '義式／港點', budget: 'NT$ 700–1,000', transit: '商場地下室大型停車場', url: '', recommender: '陳小華', reason: '帶小朋友或長輩同行最方便，吃飽還能喝咖啡續攤', votes: 2, voters: ['陳小華', '發起人'] }
      ],
      dates: [
        { id: 'D01', date: '2027-02-08 (一) 大年初三', slot: '中午 12:00', note: '農曆大年初三春節連假聚餐', proposer: '籌備小組', yesCount: 3, yesList: ['發起人', '王小明', '陳小華'], noList: [] },
        { id: 'D02', date: '2027-02-09 (二) 大年初四', slot: '中午 12:00', note: '農曆大年初四春節補假聚餐', proposer: '籌備小組', yesCount: 2, yesList: ['發起人', '陳小華'], noList: ['王小明'] },
        { id: 'D03', date: '2027-02-10 (三) 大年初五', slot: '中午 12:00', note: '農曆大年初五連假收假前大團聚', proposer: '籌備小組', yesCount: 2, yesList: ['王小明', '發起人'], noList: [] }
      ],
      memories: [
        { id: 'M01', title: '新店雙城國小校園（範例）', era: '雙城校園', story: '安康路三段322號！滿滿的童年回憶都在這裡。', uploader: '發起人', fileId: 'demo-p1', driveUrl: '', dataUrl: p1, likes: 5, comments: [{ author: '王小明', text: '雙城國小變化好大但還是好懷念！', time: '2026-12-29 14:20' }], uploadedAt: '2026-12-29', note: '' },
        { id: 'M02', title: '畢業旅行遊覽車大合唱（範例）', era: '畢業旅行', story: '沿路唱不停、零食整車傳著吃，絕對是最難忘的兩天一夜！', uploader: '王小明', fileId: 'demo-p2', driveUrl: '', dataUrl: p2, likes: 3, comments: [], uploadedAt: '2026-12-29', note: '' },
        { id: 'M03', title: '泛黃的信班手寫通訊錄（範例）', era: '泛黃紀念物', story: '翻出這張老通訊錄的那一刻，就決定一定要把大家再聚在一起！', uploader: '陳小華', fileId: 'demo-p3', driveUrl: '', dataUrl: p3, likes: 4, comments: [], uploadedAt: '2026-12-29', note: '' }
      ],
      files: [
        { id: 'F01', name: '信班原始通訊錄（範例）.jpg', category: '通訊錄', description: '原始手寫通訊錄高解析掃描檔', uploader: '發起人', fileId: 'demo-f1', driveUrl: '', uploadedAt: '2026-12-29' }
      ],
      tasks: [
        { id: 'T01', phase: '階段一：尋人', title: '建立線上協作網站並數位化通訊錄', owner: '發起人', dueDate: '2026-12-29', status: '已完成', note: '已完成建檔' },
        { id: 'T02', phase: '階段一：尋人', title: '邀已找到的同學上線簽到、上傳畢業紀念冊補齊全班名單', owner: '籌備小組', dueDate: '2027-01-05', status: '進行中', note: '優先聯絡同街巷鄰居' },
        { id: 'T03', phase: '階段二：定案', title: '完成初三～初五日期投票與餐廳推薦投票', owner: '全體同學', dueDate: '2027-01-25', status: '未開始', note: '過年餐廳需提早訂位！' }
      ]
    };
  }

  function saveDemoData() {
    if (state.mode === 'demo' && state.data) {
      try {
        localStorage.setItem(STORAGE_KEYS.DEMO_DATA, JSON.stringify(state.data));
      } catch (_) {}
    }
  }

  // ---------- API Communication (CORS-safe for Google Apps Script) ----------
  async function apiGet(action, extraParams = {}) {
    const qs = new URLSearchParams({
      action,
      token: state.passcode,
      ...extraParams
    });
    const url = `${state.apiUrl}${state.apiUrl.includes('?') ? '&' : '?'}${qs.toString()}`;
    const res = await fetch(url, { method: 'GET' });
    if (!res.ok) throw new Error(`伺服器回應異常 (${res.status})`);
    const json = await res.json();
    if (!json.ok) throw new Error(json.error || '讀取失敗');
    return json;
  }

  async function apiPost(action, payload) {
    const res = await fetch(state.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        token: state.passcode,
        action,
        payload
      })
    });
    if (!res.ok) throw new Error(`伺服器回應異常 (${res.status})`);
    const json = await res.json();
    if (!json.ok) throw new Error(json.error || '寫入失敗');
    return json;
  }

  async function apiRead(action, extraParams = {}) {
    if (state.supportsPostRead) {
      try {
        return await apiPost(action, extraParams);
      } catch (err) {
        if (/不支援的操作/.test(String(err && err.message ? err.message : ''))) {
          state.supportsPostRead = false;
        } else {
          throw err;
        }
      }
    }
    return apiGet(action, extraParams);
  }

  async function syncAll(silent = false) {
    if (state.mode === 'demo') {
      state.data = createDemoData();
      state.data.memories.forEach((m) => {
        if (m.fileId && m.dataUrl) state.photoCache.set(m.fileId, m.dataUrl);
      });
      renderAll();
      return;
    }
    const btn = $('#btn-refresh');
    if (btn) btn.disabled = true;
    try {
      const data = await apiRead('all');
      state.data = data;
      renderAll();
      if (!silent) toast('✅ 已同步最新 Google 雲端資料', 'success');
    } catch (err) {
      toast('❌ 同步失敗：' + err.message, 'error');
      throw err;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ---------- Private Photo Loader (Secure GAS Proxy + Memory Cache) ----------
  async function loadMemoryPhoto(fileId) {
    if (!fileId) return '';
    if (state.photoCache.has(fileId)) return state.photoCache.get(fileId);
    if (state.mode === 'demo') {
      const found = (state.data.memories || []).find((m) => m.fileId === fileId);
      if (found && found.dataUrl) {
        state.photoCache.set(fileId, found.dataUrl);
        return found.dataUrl;
      }
      return '';
    }
    if (state.photoLoading.has(fileId)) return '';
    state.photoLoading.add(fileId);
    try {
      const res = await apiRead('photo', { id: fileId });
      if (res.dataUrl) {
        state.photoCache.set(fileId, res.dataUrl);
        $$(`img[data-photo-id="${CSS.escape(fileId)}"]`).forEach((img) => {
          img.src = res.dataUrl;
          img.classList.remove('hidden');
          const ph = img.parentElement && img.parentElement.querySelector('.photo-placeholder');
          if (ph) ph.classList.add('hidden');
        });
        return res.dataUrl;
      }
    } catch (err) {
      console.warn('Photo load failed:', fileId, err);
    } finally {
      state.photoLoading.delete(fileId);
    }
    return '';
  }

  // ---------- Client-side Image Compression ----------
  function compressImage(file, maxDim = CFG.IMAGE_MAX_DIM, quality = CFG.IMAGE_QUALITY) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('無法讀取照片檔案'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('圖片格式無法解析，請改選 JPG / PNG 圖片'));
        img.onload = () => {
          let w = img.naturalWidth;
          let h = img.naturalHeight;
          if (w > maxDim || h > maxDim) {
            const ratio = Math.min(maxDim / w, maxDim / h);
            w = Math.round(w * ratio);
            h = Math.round(h * ratio);
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          const base64Data = dataUrl.split(',')[1];
          resolve({
            dataUrl,
            base64Data,
            mimeType: 'image/jpeg',
            fileName: (file.name || 'memory').replace(/\.[^.]+$/, '') + '.jpg'
          });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('讀取檔案失敗'));
      reader.onload = () => {
        const result = String(reader.result || '');
        const idx = result.indexOf(',');
        resolve({
          base64Data: idx >= 0 ? result.slice(idx + 1) : result,
          mimeType: file.type || 'application/octet-stream',
          fileName: file.name || 'upload.bin'
        });
      };
      reader.readAsDataURL(file);
    });
  }

  // ---------- Check-in Modal Helpers ----------
  function openCheckinModal(forceMode = null, focusFieldId = null) {
    if (!state.data) return;
    const myCard = forceMode === 'new' ? null : findMyClassmateCard();

    if (myCard) {
      setText('#modal-checkin-title', '✏️ 更新我的簽到資料');
      $('#ci-id').value = myCard.id;
      $('#ci-name').value = myCard.name || '';
      $('#ci-contact').value = myCard.contact || '';
      $('#ci-phone8').value = formatPhoneDisplay(myCard.phone8);
      $('#ci-email').value = getClassmateEmail(myCard);
      $('#ci-note').value = myCard.note || '';
      $('#btn-submit-checkin').textContent = '💾 儲存簽到資料';
    } else {
      setText('#modal-checkin-title', '✍️ 同學上線簽到');
      $('#ci-id').value = '';
      $('#ci-name').value = state.nickname || '';
      $('#ci-contact').value = '';
      $('#ci-phone8').value = '';
      $('#ci-email').value = '';
      $('#ci-note').value = '';
      $('#btn-submit-checkin').textContent = '🎉 完成上線簽到';
    }

    openModal('modal-checkin');
    if (focusFieldId) {
      setTimeout(() => {
        const el = document.getElementById(focusFieldId);
        if (el) { el.focus(); el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      }, 120);
    }
  }

  function openUploadMemoryModal() {
    $('#form-memory').reset();
    setText('#mem-auto-uploader', state.nickname || '同學');
    $('#mem-preview-img').classList.add('hidden');
    $('#mem-preview-empty').classList.remove('hidden');
    const countEl = $('#mem-file-count');
    if (countEl) { countEl.textContent = ''; countEl.classList.add('hidden'); }
    openModal('modal-memory');
  }

  function openUploadDocModal() {
    const form = $('#form-upload-doc');
    if (form) form.reset();
    setText('#doc-auto-uploader', state.nickname || '同學');
    const emptyEl = $('#doc-preview-empty');
    const selEl = $('#doc-file-selected');
    if (emptyEl) emptyEl.classList.remove('hidden');
    if (selEl) { selEl.textContent = ''; selEl.classList.add('hidden'); }
    openModal('modal-upload-doc');
  }

  function textToBase64Utf8(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    bytes.forEach((b) => { bin += String.fromCharCode(b); });
    return btoa(bin);
  }

  // ---------- Rendering ----------
  function renderAll() {
    if (!state.data) return;
    renderHeader();
    renderOverview();
    renderClassmates();
    renderMemories();
    renderRestaurants();
    renderDates();
  }

  function renderHeader() {
    const s = state.data.settings || {};
    const title = normalizeGoalText(s['活動標題'] || CFG.APP_TITLE);
    document.title = title;
    renderSplitTitle($('#app-title'), title);
    renderSplitTitle($('#auth-title'), title);
    setText('#current-user-name', state.nickname || '同學');
    setText('#sync-time', `同步：${state.data.syncedAt || formatNow()}`);

    const pill = $('#mode-pill');
    if (pill) {
      pill.textContent = '☁️ 雲端同步';
      pill.className = 'pill pill-live';
    }

    const cm = state.data.classmates || [];
    const found = cm.filter((c) => c.status === '已聯繫' || c.status === '已確認出席').length;
    const memCount = (state.data.memories || []).length;
    setText('#badge-classmates', `已簽 ${found}`);
    setText('#badge-memories', String(memCount));
    setText('#mbadge-classmates', String(found));
    setText('#mbadge-memories', String(memCount));
  }

  function renderOverview() {
    const d = state.data;
    const s = d.settings || {};
    setText('#overview-subtitle', normalizeGoalText(s['活動副標'] || CFG.APP_SUBTITLE));
    const annEl = $('#overview-announcement');
    const annText = String(s['最新公告'] || '').trim();
    if (annEl) {
      annEl.textContent = annText;
      annEl.classList.toggle('hidden', !annText);
    }

    // Update personalized Check-in CTA banner
    const myCard = findMyClassmateCard();
    const banner = $('#checkin-cta-banner');
    if (myCard && (myCard.status === '已確認出席' || myCard.status === '已聯繫')) {
      banner.classList.add('is-checked-in');
      setText('#checkin-cta-title', `🎉 ${myCard.name} 已完成簽到`);
      setText('#btn-banner-checkin', '✏️ 修改我的資料');
    } else {
      banner.classList.remove('is-checked-in');
      setText('#checkin-cta-title', '已聯絡上的同學，請先花 10 秒上線簽到！');
      setText('#btn-banner-checkin', '✍️ 立即上線簽到');
    }

    const lineBtn = $('#btn-line-group');
    const lineUrl = safeUrl(s['LINE群組連結']);
    if (lineUrl) {
      lineBtn.href = lineUrl;
      lineBtn.classList.remove('hidden');
    } else {
      lineBtn.classList.add('hidden');
    }

    const cm = d.classmates || [];

    // Signed-in classmates strip + greetings
    const signedList = cm
      .filter((c) => c.status === '已確認出席' || c.status === '已聯繫')
      .sort((a, b) => parseTimestamp(b.updatedAt) - parseTimestamp(a.updatedAt));
    setText('#signed-in-count', String(signedList.length));
    const pillsEl = $('#signed-in-pills');
    if (!signedList.length) {
      pillsEl.innerHTML = `<span class="muted-text">尚無人簽到</span>`;
    } else {
      pillsEl.innerHTML = signedList.map((c) => {
        const icon = c.status === '已確認出席' ? '🎉' : '✅';
        return `<span class="signed-pill">${icon} ${esc(c.name)}</span>`;
      }).join('');
    }

    const greetingsEl = $('#signed-in-greetings');
    const prevBtn = $('#btn-board-prev');
    const nextBtn = $('#btn-board-next');
    const pageInfoEl = $('#class-board-page-info');
    const writeBtn = $('#btn-board-write');
    if (writeBtn) {
      writeBtn.textContent = (myCard && String(myCard.note || '').trim()) ? '✏️ 修改我的話' : '✍️ 寫留言';
    }
    if (greetingsEl) {
      const BOARD_PAGE_SIZE = 5;
      const allGreetings = signedList.filter((c) => String(c.note || '').trim().length > 0);
      const totalPages = Math.max(1, Math.ceil(allGreetings.length / BOARD_PAGE_SIZE));
      if (state.boardPage >= totalPages) state.boardPage = totalPages - 1;
      if (state.boardPage < 0) state.boardPage = 0;

      const start = state.boardPage * BOARD_PAGE_SIZE;
      const visibleGreetings = allGreetings.slice(start, start + BOARD_PAGE_SIZE);
      setText('#class-board-sub', allGreetings.length ? `給全班同學的一句話（共 ${allGreetings.length} 則）` : '給全班同學的一句話');

      if (pageInfoEl) pageInfoEl.textContent = `${state.boardPage + 1} / ${totalPages}`;
      if (prevBtn) prevBtn.disabled = state.boardPage <= 0;
      if (nextBtn) nextBtn.disabled = state.boardPage >= totalPages - 1;

      if (!visibleGreetings.length) {
        greetingsEl.innerHTML = `<div class="chalk-empty">黑板還空空的，點右上角「✍️ 寫留言」留一句話給全班同學吧！</div>`;
      } else {
        greetingsEl.innerHTML = visibleGreetings.map((c) => {
          const icon = c.status === '已確認出席' ? '🎉' : '✅';
          const dt = formatDisplayDate(c.updatedAt);
          return `
            <div class="chalk-note">
              <div class="chalk-note-head">
                <strong>${icon} ${esc(c.name)}</strong>
                ${dt ? `<span class="chalk-note-date">${esc(dt)}</span>` : ''}
              </div>
              <p class="chalk-note-text">「${esc(c.note)}」</p>
            </div>`;
        }).join('');
      }
    }

    // Top date
    const sortedDates = [...(d.dates || [])].sort((a, b) => (b.yesCount || 0) - (a.yesCount || 0));
    if (sortedDates.length && sortedDates[0].yesCount > 0) {
      $('#focus-date').textContent = `${sortedDates[0].date} ${sortedDates[0].slot}（${sortedDates[0].yesCount} 人可出席）`;
    } else {
      $('#focus-date').textContent = s['目標日期暫定'] || '2027 農曆大年初三～初五（投票中）';
    }

    // Top restaurant
    const sortedRest = [...(d.restaurants || [])].sort((a, b) => (b.votes || 0) - (a.votes || 0));
    if (sortedRest.length && sortedRest[0].votes > 0) {
      $('#focus-restaurant').textContent = `${sortedRest[0].name}（${sortedRest[0].votes} 票）`;
    } else if (sortedRest.length) {
      $('#focus-restaurant').textContent = `目前有 ${sortedRest.length} 家候選餐廳，等你來投票`;
    } else {
      $('#focus-restaurant').textContent = '尚無推薦餐廳';
    }

    // Overview memory preview (latest 3)
    const mems = [...(d.memories || [])].reverse().slice(0, 3);
    const previewEl = $('#overview-memory-preview');
    if (!mems.length) {
      previewEl.innerHTML = `<div class="empty-state" style="grid-column:1/-1;padding:24px;">佈告欄還沒有照片，快來釘上第一張吧！</div>`;
    } else {
      previewEl.innerHTML = mems.map((m, idx) => {
        const cached = state.photoCache.get(m.fileId) || m.dataUrl || '';
        const pinColor = ['pin-red', 'pin-yellow', 'pin-blue'][idx % 3];
        return `
          <div class="mini-polaroid" data-open-memory="${esc(m.id)}">
            <span class="mini-pin ${pinColor}" aria-hidden="true"></span>
            <img data-photo-id="${esc(m.fileId)}" src="${esc(cached)}" class="${cached ? '' : 'hidden'}" alt="${esc(m.title)}" />
            <div class="photo-placeholder ${cached ? 'hidden' : ''}">📷<span>載入中...</span></div>
            <div class="mini-polaroid-cap">${esc(m.title)}</div>
          </div>`;
      }).join('');
      mems.forEach((m) => { if (m.fileId && !state.photoCache.has(m.fileId)) loadMemoryPhoto(m.fileId); });
    }
  }

  function renderClassmates() {
    const list = state.data.classmates || [];
    const q = state.cmSearch.trim().toLowerCase();
    const myCard = findMyClassmateCard();

    const filtered = list.filter((c) => {
      const isSigned = c.status === '已聯繫' || c.status === '已確認出席' || c.status === '無法出席';
      if (state.cmFilterStatus === 'SIGNED' && !isSigned) {
        return false;
      } else if (state.cmFilterStatus === 'UNSIGNED' && isSigned) {
        return false;
      }
      if (q) {
        const hay = `${c.id} ${c.name} ${c.phone8} ${c.contact} ${c.owner} ${c.note}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const grid = $('#classmates-grid');
    if (!filtered.length) {
      grid.innerHTML = `
        <div class="empty-state" style="grid-column:1/-1;">
          <p style="margin:0 0 12px;">找不到符合「${esc(state.cmSearch || '條件')}」的同學資料</p>
          <button class="btn btn-sm btn-primary" data-create-new-card="1">✍️ 立即上線簽到</button>
        </div>`;
      return;
    }

    grid.innerHTML = filtered.map((c) => {
      const isSelf = myCard && myCard.id === c.id;
      const canEdit = canEditClassmate(c);
      const isSigned = c.status === '已聯繫' || c.status === '已確認出席' || c.status === '無法出席';
      const phoneDisp = formatPhoneDisplay(c.phone8);
      const dialDigits = phoneDisp.replace(/[^\d]/g, '');
      const email = getClassmateEmail(c);

      return `
        <article class="cm-card ${isSelf ? 'is-self' : ''}">
          <div class="cm-card-head">
            <div class="cm-name-wrap">
              <span class="cm-id mono">${esc(c.id)}</span>
              <span class="cm-name">${esc(c.name)}</span>
              ${isSigned ? `<span class="cm-signed-tag">✅ 已簽到</span>` : ''}
              ${isSelf ? `<span class="cm-self-tag">⭐ 我</span>` : ''}
            </div>
            ${canEdit ? `<button type="button" class="btn btn-xs ${isSelf ? 'btn-primary' : 'btn-outline'}" data-edit-cm="${esc(c.id)}">✏️ 修改</button>` : ''}
          </div>
          <div class="cm-info">
            ${c.contact ? `
            <div class="cm-row">
              <span class="cm-row-icon">💬</span>
              <div><strong>LINE：${esc(c.contact)}</strong> <button class="link-btn" data-copy="${esc(c.contact)}">複製</button></div>
            </div>` : ''}
            ${phoneDisp ? `
            <div class="cm-row">
              <span class="cm-row-icon">📞</span>
              <div>
                <a class="phone-link mono" href="tel:${esc(dialDigits)}">${esc(phoneDisp)}</a> <button class="link-btn" data-copy="${esc(phoneDisp)}">複製</button>
              </div>
            </div>` : ''}
            ${email ? `
            <div class="cm-row">
              <span class="cm-row-icon">✉️</span>
              <div>
                <a class="map-link" href="mailto:${esc(email)}">${esc(email)}</a> <button class="link-btn" data-copy="${esc(email)}">複製</button>
              </div>
            </div>` : ''}
            ${c.note ? `<div class="cm-note">📝 ${esc(c.note)}</div>` : ''}
          </div>
        </article>`;
    }).join('');
  }

  function renderMemories() {
    const list = [...(state.data.memories || [])].reverse();
    state.lightboxList = list;

    const wall = $('#memories-wall');
    if (!list.length) {
      wall.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">佈告欄還空空的，點右上角「📌 釘上新照片」成為第一位分享者！</div>`;
      return;
    }

    const pinColors = ['pin-red', 'pin-blue', 'pin-yellow', 'pin-green', 'pin-orange'];

    wall.innerHTML = list.map((m, idx) => {
      const cached = state.photoCache.get(m.fileId) || m.dataUrl || '';
      const commentCount = (m.comments || []).length;
      const storyText = getDistinctMemoryStory(m);
      const canDel = canDeleteMemory(m);
      const pinCls = pinColors[idx % pinColors.length];
      return `
        <article class="polaroid-card" data-open-memory="${esc(m.id)}">
          <span class="pushpin ${pinCls}" aria-hidden="true"></span>
          <div class="polaroid-photo-wrap">
            ${canDel ? `<button type="button" class="polaroid-delete-btn" data-delete-memory="${esc(m.id)}" title="刪除這張照片" aria-label="刪除這張照片">🗑️</button>` : ''}
            <img data-photo-id="${esc(m.fileId)}" src="${esc(cached)}" class="${cached ? '' : 'hidden'}" alt="${esc(m.title)}" />
            <div class="photo-placeholder ${cached ? 'hidden' : ''}">📷<span>讀取照片中...</span></div>
          </div>
          <div class="polaroid-body">
            <h3 class="polaroid-title serif">${esc(m.title)}</h3>
            ${storyText ? `<p class="polaroid-story">${esc(storyText)}</p>` : ''}
            <div class="polaroid-foot">
              <span>👤 ${esc(m.uploader)}・${esc(formatDisplayDate(m.uploadedAt))}</span>
              <span class="polaroid-stats">
                <span>👍 ${m.likes || 0}</span>
                <span>💬 ${commentCount}</span>
              </span>
            </div>
          </div>
        </article>`;
    }).join('');

    list.forEach((m) => {
      if (m.fileId && !state.photoCache.has(m.fileId)) {
        loadMemoryPhoto(m.fileId);
      }
    });
  }

  function parseGoogleMapsInput(rawText) {
    const raw = String(rawText || '').trim();
    const urlMatch = raw.match(/https?:\/\/[^\s]+/i);
    let url = urlMatch ? urlMatch[0].replace(/[),。]+$/, '') : '';
    const nonUrlLines = raw
      .replace(/https?:\/\/[^\s]+/gi, '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    let name = nonUrlLines[0] || '';
    let area = nonUrlLines.slice(1).join(' ');

    if (!name && url) {
      try {
        const placeMatch = url.match(/\/maps\/place\/([^/@?]+)/i);
        const queryMatch = url.match(/[?&](?:q|query)=([^&]+)/i);
        if (placeMatch && placeMatch[1]) {
          name = decodeURIComponent(placeMatch[1].replace(/\+/g, ' ')).trim();
        } else if (queryMatch && queryMatch[1]) {
          name = decodeURIComponent(queryMatch[1].replace(/\+/g, ' ')).trim();
        }
      } catch (_) {}
    }

    if (!url && name) {
      url = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(raw)}`;
    }
    if (!name) {
      name = url ? 'Google Maps 推薦餐廳' : raw;
    }

    return { name, area, url };
  }

  function resolveRestaurantPhotoInfo(r) {
    const rawPhoto = String(r.photo || '').trim();
    if (/^drive:/i.test(rawPhoto)) {
      return { driveFileId: rawPhoto.replace(/^drive:/i, '').trim(), directUrl: '' };
    }
    if (isTrustedImageUrl(rawPhoto)) {
      return { driveFileId: '', directUrl: rawPhoto };
    }
    const files = (state.data && state.data.files) || [];
    const matched = files.find((f) => {
      const desc = String(f.description || '').trim();
      const fname = String(f.name || '').trim();
      return f.fileId && (
        desc.includes(`REST:${r.id}`) ||
        (f.category === '場勘餐廳' && r.id && fname.includes(`_${r.id}_`))
      );
    });
    if (matched) return { driveFileId: matched.fileId, directUrl: '' };
    return { driveFileId: '', directUrl: '' };
  }

  function renderRestaurants() {
    const list = [...(state.data.restaurants || [])].sort((a, b) => (b.votes || 0) - (a.votes || 0));
    const maxVotes = list.length ? Math.max(...list.map((r) => r.votes || 0)) : 0;
    const grid = $('#restaurants-grid');

    if (!list.length) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">還沒有推薦餐廳，點上方「＋ 推薦餐廳」分享第一家吧！</div>`;
      return;
    }

    const driveIdsToLoad = [];

    grid.innerHTML = list.map((r) => {
      const isLeader = maxVotes > 0 && r.votes === maxVotes;
      const votedByMe = (r.voters || []).includes(state.nickname);
      const link = safeUrl(r.url) || (r.name ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${r.name} ${r.area || ''}`.trim())}` : '');
      const isPlaceholderTitle = !r.name || r.name === 'Google Maps 推薦餐廳' || r.name.includes('（範例）');
      const embedQuery = (!isPlaceholderTitle ? `${r.name} ${r.area || ''}`.trim() : '');

      const photoInfo = resolveRestaurantPhotoInfo(r);
      let middleVisualHtml = '';
      if (photoInfo.driveFileId) {
        const cached = state.photoCache.get(photoInfo.driveFileId) || '';
        if (!cached) driveIdsToLoad.push(photoInfo.driveFileId);
        middleVisualHtml = `
          <a class="rest-photo-wrap" href="${esc(link || '#')}" target="_blank" rel="noopener noreferrer" title="點擊開啟 Google Maps 詳情">
            <img data-photo-id="${esc(photoInfo.driveFileId)}" src="${esc(cached)}" class="${cached ? '' : 'hidden'}" alt="${esc(r.name)}" />
            <div class="photo-placeholder ${cached ? 'hidden' : ''}">🍽️<span>載入餐廳照片...</span></div>
          </a>`;
      } else if (photoInfo.directUrl) {
        middleVisualHtml = `
          <a class="rest-photo-wrap" href="${esc(link || '#')}" target="_blank" rel="noopener noreferrer" title="點擊開啟 Google Maps 詳情">
            <img src="${esc(photoInfo.directUrl)}" referrerpolicy="no-referrer" alt="${esc(r.name)}" loading="lazy" />
          </a>`;
      } else if (embedQuery) {
        middleVisualHtml = `<iframe class="rest-map-embed" loading="lazy" referrerpolicy="no-referrer-when-downgrade" src="https://maps.google.com/maps?q=${encodeURIComponent(embedQuery)}&hl=zh-TW&z=16&output=embed" title="${esc(r.name)} 地圖"></iframe>`;
      }

      const highlightTags = String(r.transit || '')
        .split(/[・·、,，/｜|]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (r.budget) highlightTags.push(`💰 ${r.budget}`);

      return `
        <article class="rest-card ${isLeader ? 'is-leader' : ''}">
          <div class="rest-head">
            <h3 class="rest-title serif">${isLeader ? '🏆 ' : ''}${esc(r.name)}</h3>
            <span class="vote-pill mono">👍 ${r.votes || 0} 票</span>
          </div>
          ${(r.area || r.cuisine) ? `
          <div class="rest-tags">
            ${r.area ? `<span class="meta-tag">📍 ${esc(r.area)}</span>` : ''}
            ${r.cuisine ? `<span class="meta-tag">⭐ ${esc(r.cuisine)}</span>` : ''}
          </div>` : ''}
          ${middleVisualHtml}
          ${highlightTags.length ? `
          <div class="rest-highlights">
            ${highlightTags.map((tag) => `<span class="rest-highlight-chip">✨ ${esc(tag)}</span>`).join('')}
          </div>` : ''}
          ${r.reason ? `<p class="rest-reason">📝 ${esc(r.reason)} — <strong>${esc(r.recommender || '同學')}</strong></p>` : `<p class="muted-text" style="margin:0;">推薦人：${esc(r.recommender || '同學')}</p>`}
          <div class="rest-foot">
            <div>
              ${link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer" class="btn btn-xs btn-outline">🗺️ Google Maps 詳情 ↗</a>` : ''}
            </div>
            <button class="btn btn-sm ${votedByMe ? 'btn-secondary' : 'btn-primary'}" data-vote-rest="${esc(r.id)}">
              ${votedByMe ? '✓ 已投這家（取消）' : '👍 投這家一票'}
            </button>
          </div>
        </article>`;
    }).join('');

    driveIdsToLoad.forEach((fid) => loadMemoryPhoto(fid));
  }

  function renderDates() {
    const list = state.data.dates || [];
    const maxYes = list.length ? Math.max(...list.map((d) => d.yesCount || 0)) : 0;
    const grid = $('#dates-grid');

    if (!list.length) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">尚無候選日期，點右上角提議第一個日期吧！</div>`;
      return;
    }

    const totalRespondents = Math.max(1, maxYes, (state.data.classmates || []).filter((c) => c.status === '已聯繫' || c.status === '已確認出席').length);

    grid.innerHTML = list.map((d) => {
      const isLeader = maxYes > 0 && d.yesCount === maxYes;
      const myYes = (d.yesList || []).includes(state.nickname);
      const myNo = (d.noList || []).includes(state.nickname);
      const barPct = Math.min(100, Math.round(((d.yesCount || 0) / totalRespondents) * 100));

      return `
        <article class="date-card ${isLeader ? 'is-leader' : ''}">
          <div>
            <div class="date-big mono">${isLeader ? '⭐ ' : ''}${esc(d.date)}</div>
            <div class="date-slot">${esc(d.slot)}${d.note ? `・${esc(d.note)}` : ''}</div>
          </div>
          <div>
            <div style="display:flex;justify-content:space-between;font-size:0.84rem;margin-bottom:5px;">
              <strong>✅ 可出席：${d.yesCount || 0} 人</strong>
              <span class="muted-text">❌ 不方便：${(d.noList || []).length} 人</span>
            </div>
            <div class="date-bar-track"><div class="date-bar-fill" style="width:${barPct}%"></div></div>
          </div>
          <div class="voters-line">
            <div>✅ ${d.yesList.length ? esc(d.yesList.join('、')) : '尚無人表態'}</div>
            ${d.noList.length ? `<div>❌ ${esc(d.noList.join('、'))}</div>` : ''}
          </div>
          <div class="date-actions">
            <button class="btn btn-sm btn-outline btn-vote-yes ${myYes ? 'active' : ''}" data-vote-date="${esc(d.id)}" data-choice="${myYes ? 'clear' : 'yes'}">
              ${myYes ? '✓ 我可以' : '✅ 我可以'}
            </button>
            <button class="btn btn-sm btn-outline btn-vote-no ${myNo ? 'active' : ''}" data-vote-date="${esc(d.id)}" data-choice="${myNo ? 'clear' : 'no'}">
              ${myNo ? '✓ 不方便' : '❌ 不方便'}
            </button>
          </div>
        </article>`;
    }).join('');
  }

  // ---------- Lightbox & Slideshow ----------
  async function openLightboxById(memId) {
    const allMems = [...(state.data.memories || [])].reverse();
    const list = state.lightboxList.length ? state.lightboxList : allMems;
    let idx = list.findIndex((m) => m.id === memId);
    if (idx < 0) {
      state.lightboxList = allMems;
      idx = allMems.findIndex((m) => m.id === memId);
    }
    if (idx < 0) return;
    state.lightboxIndex = idx;
    await renderLightboxCurrent();
    openModal('modal-lightbox');
  }

  async function renderLightboxCurrent() {
    const m = state.lightboxList[state.lightboxIndex];
    if (!m) return;
    setText('#lb-meta', `👤 ${m.uploader}・${formatDisplayDate(m.uploadedAt)}`);
    setText('#lb-title', m.title);
    const lbStory = $('#lb-story');
    const distinctStory = getDistinctMemoryStory(m);
    if (lbStory) {
      lbStory.textContent = distinctStory;
      lbStory.classList.toggle('hidden', !distinctStory);
    }

    const delBtn = $('#lb-delete-btn');
    if (delBtn) {
      delBtn.classList.toggle('hidden', !canDeleteMemory(m));
      delBtn.disabled = false;
    }

    const likeBtn = $('#lb-like-btn');
    if (likeBtn) {
      const alreadyLiked = hasLikedMemory(m.id);
      likeBtn.classList.toggle('is-liked', alreadyLiked);
      likeBtn.disabled = alreadyLiked;
      likeBtn.innerHTML = `${alreadyLiked ? '👍 已按讚' : '👍 按讚'} (<span id="lb-likes">${m.likes || 0}</span>)`;
    }

    const imgEl = $('#lb-img');
    const cached = state.photoCache.get(m.fileId) || m.dataUrl || '';
    imgEl.src = cached;
    imgEl.alt = m.title;
    if (!cached && m.fileId) {
      const loaded = await loadMemoryPhoto(m.fileId);
      if (loaded) imgEl.src = loaded;
    }

    const comments = m.comments || [];
    const listEl = $('#lb-comments-list');
    if (!comments.length) {
      listEl.innerHTML = `<div class="muted-text" style="padding:6px 0;">還沒有同學留言，快寫下你的第一句童年回憶！</div>`;
    } else {
      listEl.innerHTML = comments.map((cm) => `
        <div class="comment-item">
          <strong>${esc(cm.author)}</strong><span class="comment-time">${esc(cm.time || '')}</span>
          <div>${esc(cm.text)}</div>
        </div>`).join('');
    }
  }

  async function startSlideshow() {
    const list = [...(state.data.memories || [])].reverse();
    if (!list.length) {
      toast('目前照片佈告欄還沒有照片喔！請先釘上照片。', 'error');
      return;
    }
    state.lightboxList = list;
    state.slideshowIndex = 0;
    state.slideshowPlaying = true;
    $('#ss-toggle-play').textContent = '⏸️ 暫停';
    $('#slideshow-overlay').classList.remove('hidden');
    await renderSlideshowFrame();
    restartSlideshowTimer();
  }

  async function renderSlideshowFrame() {
    const list = state.lightboxList;
    if (!list.length) return;
    const m = list[state.slideshowIndex % list.length];
    $('#ss-era').textContent = `第 ${(state.slideshowIndex % list.length) + 1} / ${list.length} 張`;
    $('#ss-title').textContent = m.title;
    $('#ss-story').textContent = getDistinctMemoryStory(m);
    $('#ss-footer').textContent = `由 ${m.uploader} 分享 👍 ${m.likes || 0}`;

    let src = state.photoCache.get(m.fileId) || m.dataUrl || '';
    $('#ss-img').src = src;
    if (!src && m.fileId) {
      src = await loadMemoryPhoto(m.fileId);
      if (src) $('#ss-img').src = src;
    }
  }

  function restartSlideshowTimer() {
    clearInterval(state.slideshowTimer);
    if (!state.slideshowPlaying) return;
    state.slideshowTimer = setInterval(() => {
      state.slideshowIndex = (state.slideshowIndex + 1) % state.lightboxList.length;
      renderSlideshowFrame();
    }, 5500);
  }

  function stopSlideshow() {
    clearInterval(state.slideshowTimer);
    $('#slideshow-overlay').classList.add('hidden');
  }

  // ---------- Mutations ----------
  async function mutate(action, payload, demoUpdater, successMsg) {
    if (state.mode === 'demo') {
      demoUpdater();
      saveDemoData();
      renderAll();
      if (successMsg) toast(successMsg, 'success');
      return { ok: true };
    }
    const res = await apiPost(action, payload);
    await syncAll(true);
    if (successMsg) toast(successMsg, 'success');
    return res;
  }

  // ---------- Event Binding ----------
  function switchTab(tabId, opts = {}) {
    if (!tabId) return;
    if (!opts.fromBack && state.activeTab && state.activeTab !== tabId) {
      state.navHistory.push(state.activeTab);
      if (state.navHistory.length > 30) state.navHistory.shift();
    }
    state.activeTab = tabId;
    $$('.nav-tab, .mnav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabId));
    $$('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabId}`));
    updateBackButtons();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function buildExternalShareUrl() {
    const baseUrl = window.location.origin + window.location.pathname;
    const isCustomApi = state.apiUrl && state.apiUrl !== CFG.DEFAULT_API_URL;
    // 加上 ?openExternalBrowser=1，讓 LINE App 點擊連結時自動以系統外部瀏覽器（Safari / Chrome）開啟
    const withExternal = `${baseUrl}?openExternalBrowser=1`;
    return isCustomApi ? `${withExternal}#api=${encodeURIComponent(state.apiUrl)}` : withExternal;
  }

  function checkLineInAppBrowser() {
    const ua = navigator.userAgent || '';
    if (!/\bLine\//i.test(ua)) return;
    const banner = $('#line-browser-banner');
    if (banner) banner.classList.remove('hidden');

    const openBtn = $('#btn-open-external-browser');
    if (openBtn) {
      openBtn.addEventListener('click', () => {
        const u = new URL(window.location.href);
        u.searchParams.set('openExternalBrowser', '1');
        window.location.href = u.toString();
      });
    }
    const closeBtn = $('#btn-dismiss-line-banner');
    if (closeBtn && banner) {
      closeBtn.addEventListener('click', () => banner.classList.add('hidden'));
    }
  }

  function enterApp(mode) {
    state.mode = mode;
    state.navHistory = [];
    state.openModals = [];
    $('#auth-screen').classList.add('hidden');
    $('#app-shell').classList.remove('hidden');
    updateBackButtons();
    armHistoryGuard();
  }

  function leaveApp() {
    try {
      localStorage.setItem(STORAGE_KEYS.AUTO_LOGIN, '0');
      localStorage.removeItem(STORAGE_KEYS.PASSCODE);
      sessionStorage.removeItem(STORAGE_KEYS.PASSCODE);
    } catch (_) {}
    state.passcode = '';
    state.data = null;
    state.photoCache.clear();
    state.navHistory = [];
    state.openModals = [];
    const passInput = $('#login-passcode');
    if (passInput) {
      passInput.value = '';
      passInput.type = 'password';
    }
    $('#app-shell').classList.add('hidden');
    $('#auth-screen').classList.remove('hidden');
  }

  function init() {
    // 偵測是否仍在 LINE 內建瀏覽器中開啟，提供一鍵跳轉外部瀏覽器提示
    checkLineInAppBrowser();

    // Initialize theme (defaults to 'light' 暖色調淡色系)
    const savedTheme = localStorage.getItem(STORAGE_KEYS.THEME) || 'light';
    applyTheme(savedTheme);

    const hashApi = parseHashApiUrl();
    const resolvedApi = CFG.DEFAULT_API_URL || hashApi || localStorage.getItem(STORAGE_KEYS.API_URL) || '';
    const savedNick = localStorage.getItem(STORAGE_KEYS.NICKNAME) || '';
    const savedPass = sessionStorage.getItem(STORAGE_KEYS.PASSCODE) || localStorage.getItem(STORAGE_KEYS.PASSCODE) || '';

    if (hashApi && !CFG.DEFAULT_API_URL) {
      localStorage.setItem(STORAGE_KEYS.API_URL, hashApi);
    }

    state.apiUrl = resolvedApi;
    $('#login-nickname').value = savedNick;
    // 不將通關密語預填到可見輸入框，防止共用電腦透過顯示明碼按鈕外洩
    $('#login-passcode').value = '';

    const togglePassBtn = $('#btn-toggle-passcode');
    if (togglePassBtn) {
      togglePassBtn.addEventListener('click', () => {
        const input = $('#login-passcode');
        const showing = input.type === 'text';
        input.type = showing ? 'password' : 'text';
        $('#eye-icon-open').classList.toggle('hidden', !showing);
        $('#eye-icon-closed').classList.toggle('hidden', showing);
        togglePassBtn.title = showing ? '顯示明碼' : '隱藏密語';
      });
    }

    // Live login form
    $('#auth-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = $('#auth-error');
      errBox.classList.add('hidden');

      const nick = $('#login-nickname').value.trim();
      const apiUrl = state.apiUrl || CFG.DEFAULT_API_URL || '';
      const pass = $('#login-passcode').value.trim();

      if (!nick) { errBox.textContent = '請輸入你的姓名或綽號'; errBox.classList.remove('hidden'); return; }
      if (!apiUrl) {
        errBox.textContent = '系統尚未設定後端連線網址，請聯繫發起人。';
        errBox.classList.remove('hidden');
        return;
      }

      const btn = $('#btn-login');
      btn.disabled = true;
      btn.textContent = '⏳ 驗證並同步中...';

      state.mode = 'live';
      state.nickname = nick;
      state.apiUrl = apiUrl;
      state.passcode = pass;

      try {
        await syncAll(true);
        localStorage.setItem(STORAGE_KEYS.NICKNAME, nick);
        localStorage.setItem(STORAGE_KEYS.API_URL, apiUrl);
        localStorage.setItem(STORAGE_KEYS.PASSCODE, pass);
        localStorage.setItem(STORAGE_KEYS.AUTO_LOGIN, '1');
        enterApp('live');
        toast(`🎉 歡迎回來，${nick}！`, 'success');
      } catch (err) {
        errBox.textContent = '登入失敗：' + err.message;
        errBox.classList.remove('hidden');
      } finally {
        btn.disabled = false;
        btn.textContent = '🔓 進入協作基地';
      }
    });

    // 若之前已成功登入（非手動登出），重新打開或誤觸返回後自動保持登入，免重輸密語
    if (resolvedApi && savedNick && savedPass && localStorage.getItem(STORAGE_KEYS.AUTO_LOGIN) !== '0') {
      const btn = $('#btn-login');
      btn.disabled = true;
      btn.textContent = '⏳ 自動登入中...';
      state.mode = 'live';
      state.nickname = savedNick;
      state.apiUrl = resolvedApi;
      state.passcode = savedPass;
      syncAll(true)
        .then(() => {
          localStorage.setItem(STORAGE_KEYS.AUTO_LOGIN, '1');
          enterApp('live');
        })
        .catch(() => {
          try {
            localStorage.removeItem(STORAGE_KEYS.PASSCODE);
            sessionStorage.removeItem(STORAGE_KEYS.PASSCODE);
            localStorage.setItem(STORAGE_KEYS.AUTO_LOGIN, '0');
          } catch (_) {}
          state.passcode = '';
          btn.disabled = false;
          btn.textContent = '🔓 進入協作基地';
        });
    }

    // 攔截手機／瀏覽器返回鍵：優先關閉彈窗或回到站內上一頁，避免誤觸直接離開網站
    window.addEventListener('popstate', () => {
      if ($('#app-shell').classList.contains('hidden')) return;
      handleNavBack({ fromPopstate: true });
    });

    $('#btn-logout').addEventListener('click', () => {
      if (confirm('確定要登出或切換帳號嗎？')) leaveApp();
    });
    $('#btn-refresh').addEventListener('click', () => syncAll(false));

    $('#btn-user-badge').addEventListener('click', () => {
      const next = prompt('修改你在協作網站上的署名（用於簽到、投票與照片佈告欄上傳）：', state.nickname);
      if (next && next.trim()) {
        state.nickname = next.trim();
        localStorage.setItem(STORAGE_KEYS.NICKNAME, state.nickname);
        renderAll();
        toast(`👤 已更新署名為「${state.nickname}」`, 'success');
      }
    });

    // Check-in & Class Board triggers
    $('#btn-open-checkin').addEventListener('click', () => openCheckinModal());
    $('#btn-banner-checkin').addEventListener('click', () => openCheckinModal());
    $('#btn-cm-checkin').addEventListener('click', () => openCheckinModal());
    const boardWriteBtn = $('#btn-board-write');
    if (boardWriteBtn) boardWriteBtn.addEventListener('click', () => openCheckinModal(null, 'ci-note'));
    const boardPrevBtn = $('#btn-board-prev');
    if (boardPrevBtn) {
      boardPrevBtn.addEventListener('click', () => {
        if (state.boardPage > 0) {
          state.boardPage -= 1;
          renderOverview();
        }
      });
    }
    const boardNextBtn = $('#btn-board-next');
    if (boardNextBtn) {
      boardNextBtn.addEventListener('click', () => {
        state.boardPage += 1;
        renderOverview();
      });
    }
    $('#form-checkin').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('#btn-submit-checkin');
      const prevTxt = btn.textContent;
      btn.disabled = true;
      btn.textContent = '⏳ 正在寫入雲端簽到...';

      const id = $('#ci-id').value.trim();
      const name = $('#ci-name').value.trim();
      const contact = $('#ci-contact').value.trim();
      const phoneRaw = $('#ci-phone8').value.trim();
      const phone8 = /^0\d+/.test(phoneRaw) ? `'${phoneRaw}` : phoneRaw;
      const email = $('#ci-email').value.trim();
      const note = $('#ci-note').value.trim();

      try {
        if (id) {
          const payload = { id, name, status: '已確認出席', contact, phone8, owner: email, note, actor: state.nickname || name, updatedBy: name || state.nickname };
          await mutate('updateClassmate', payload, () => {
            const c = state.data.classmates.find((x) => x.id === id);
            if (c) Object.assign(c, payload, { phone8: phoneRaw, updatedAt: formatNow() });
          }, `🎉 ${name} 的簽到資料已更新！`);
        } else {
          const payload = { name, status: '已確認出席', contact, phone8, phone7: '', address: '', owner: email, note, updatedBy: name || state.nickname };
          await mutate('addClassmate', payload, () => {
            const nextId = 'C' + String(state.data.classmates.length + 1).padStart(2, '0');
            state.data.classmates.push({ ...payload, phone8: phoneRaw, id: nextId, updatedAt: formatNow() });
          }, `🎉 ${name} 上線簽到成功！`);
        }

        if (name) {
          state.nickname = name;
          localStorage.setItem(STORAGE_KEYS.NICKNAME, name);
          renderAll();
        }
        closeModal('modal-checkin');
      } catch (err) {
        toast('❌ 簽到失敗：' + err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = prevTxt;
      }
    });

    // Quick upload memory & document triggers
    $('#btn-quick-upload-mem').addEventListener('click', openUploadMemoryModal);
    $('#btn-banner-upload-mem').addEventListener('click', openUploadMemoryModal);
    $('#btn-open-upload-memory').addEventListener('click', openUploadMemoryModal);

    const quickDocBtn = $('#btn-quick-upload-doc');
    if (quickDocBtn) quickDocBtn.addEventListener('click', openUploadDocModal);
    const bannerDocBtn = $('#btn-banner-upload-doc');
    if (bannerDocBtn) bannerDocBtn.addEventListener('click', openUploadDocModal);

    const docFileInput = $('#doc-file');
    if (docFileInput) {
      docFileInput.addEventListener('change', (e) => {
        const f = e.target.files && e.target.files[0];
        const emptyEl = $('#doc-preview-empty');
        const selEl = $('#doc-file-selected');
        if (!f) {
          if (emptyEl) emptyEl.classList.remove('hidden');
          if (selEl) selEl.classList.add('hidden');
          return;
        }
        const mb = (f.size / (1024 * 1024)).toFixed(2);
        if (emptyEl) emptyEl.classList.add('hidden');
        if (selEl) {
          selEl.textContent = `📄 ${f.name}（${mb} MB）`;
          selEl.classList.remove('hidden');
        }
      });
    }

    const docForm = $('#form-upload-doc');
    if (docForm) {
      docForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const file = $('#doc-file').files && $('#doc-file').files[0];
        const rawLink = ($('#doc-link').value || '').trim();
        const link = rawLink ? safeUrl(rawLink) : '';
        const note = ($('#doc-note').value || '').trim();

        if (!file && !rawLink) {
          toast('請選擇檔案，或貼上 Google Doc／雲端連結！', 'error');
          return;
        }
        if (rawLink && !link) {
          toast('連結格式無效，請貼上以 https:// 開頭的網址！', 'error');
          return;
        }
        if (file && BLOCKED_UPLOAD_EXT_RE.test(file.name || '')) {
          toast('基於資安防護，不允許上傳執行檔、腳本或網頁檔（請改傳 PDF／圖片／Office 文件）。', 'error');
          return;
        }
        if (file && file.size > (CFG.MAX_DOC_MB || 8) * 1024 * 1024) {
          toast(`檔案太大囉！單檔上限 ${CFG.MAX_DOC_MB || 8} MB，大檔建議改貼 Google 雲端連結。`, 'error');
          return;
        }

        const btn = $('#btn-submit-doc');
        btn.disabled = true;
        btn.textContent = '⏳ 上傳中...';
        const uploaderName = state.nickname || '同學';

        try {
          let payload;
          if (file) {
            const encoded = await fileToBase64(file);
            const desc = [note, link ? `連結：${link}` : ''].filter(Boolean).join('｜');
            payload = {
              fileName: encoded.fileName,
              mimeType: encoded.mimeType,
              base64Data: encoded.base64Data,
              category: '同學提供資料',
              description: desc,
              externalUrl: link,
              uploader: uploaderName
            };
          } else {
            const safeLabel = (note || 'Google文件連結').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
            const noteBody = `標題：${note || '同學分享連結'}\n網址：${link}\n上傳者：${uploaderName}\n時間：${formatNow()}\n`;
            payload = {
              fileName: `${safeLabel}.txt`,
              mimeType: 'text/plain',
              base64Data: textToBase64Utf8(noteBody),
              category: '線上文件連結',
              description: [note, link].filter(Boolean).join('｜'),
              externalUrl: link,
              uploader: uploaderName
            };
          }
          await apiPost('uploadFile', payload);
          toast('📁 資料已成功傳送給總召集人歸檔！', 'success');
          closeModal('modal-upload-doc');
        } catch (err) {
          toast('❌ 上傳失敗：' + err.message, 'error');
        } finally {
          btn.disabled = false;
          btn.textContent = '☁️ 確認上傳';
        }
      });
    }

    // Share invite link modal（極簡 3 行，附帶 ?openExternalBrowser=1 讓 LINE 以外部瀏覽器開啟）
    $('#btn-share-invite').addEventListener('click', () => {
      const inviteUrl = buildExternalShareUrl();
      const s = (state.data && state.data.settings) || {};
      const msg = [
        `🏫 ${normalizeGoalText(s['活動標題'] || CFG.APP_TITLE)}`,
        `🔗 網址：${inviteUrl}`,
        `🔑 通關密語：${state.passcode ? state.passcode : '（請填入通關密語）'}`
      ].join('\n');
      $('#invite-text').value = msg;
      openModal('modal-invite');
    });

    $('#btn-copy-invite').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText($('#invite-text').value);
        toast('📋 已複製 LINE 邀請訊息！直接貼給同學即可', 'success');
      } catch (_) {
        $('#invite-text').select();
        document.execCommand('copy');
        toast('📋 已複製邀請訊息！', 'success');
      }
    });

    // Navigation tabs (Desktop topbar + Mobile bottom nav) & delegated shortcuts
    $$('.nav-tab, .mnav-btn').forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
    document.body.addEventListener('click', (e) => {
      const themeBtn = e.target.closest('[data-toggle-theme]');
      if (themeBtn) {
        const next = state.theme === 'dark' ? 'light' : 'dark';
        applyTheme(next);
        toast(next === 'dark' ? '🌙 已切換為「曜石微光」暗色系' : '☀️ 已切換為「和霧漸層」淡色系');
        return;
      }

      const navBackBtn = e.target.closest('[data-nav-back]');
      if (navBackBtn) {
        handleNavBack();
        return;
      }

      const gotoBtn = e.target.closest('[data-goto]');
      if (gotoBtn) switchTab(gotoBtn.dataset.goto);

      const closeTarget = e.target.closest('[data-close-modal]');
      if (closeTarget) closeModal(closeTarget.dataset.closeModal);

      const uploadMemBtn = e.target.closest('[data-open-upload-mem]');
      if (uploadMemBtn) openUploadMemoryModal();

      const createNewCardBtn = e.target.closest('[data-create-new-card]');
      if (createNewCardBtn) openCheckinModal();

      const copyBtn = e.target.closest('[data-copy]');
      if (copyBtn) {
        navigator.clipboard?.writeText(copyBtn.dataset.copy);
        toast(`📋 已複製：${copyBtn.dataset.copy}`, 'success');
      }
    });

    // Classmates filters & actions
    $('#classmate-search').addEventListener('input', (e) => { state.cmSearch = e.target.value; renderClassmates(); });
    $('#status-filters').addEventListener('click', (e) => {
      const b = e.target.closest('.filter-chip');
      if (!b) return;
      $$('#status-filters .filter-chip').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      state.cmFilterStatus = b.dataset.status;
      renderClassmates();
    });

    $('#classmates-grid').addEventListener('click', (e) => {
      const editBtn = e.target.closest('[data-edit-cm]');
      if (!editBtn) return;
      const c = state.data.classmates.find((x) => x.id === editBtn.dataset.editCm);
      if (!c) return;
      if (!canEditClassmate(c)) {
        toast('只能修改自己的聯絡資料喔！', 'error');
        return;
      }
      $('#modal-classmate-title').textContent = `✏️ 修改：${c.name}`;
      $('#cm-id').value = c.id;
      $('#cm-name').value = c.name;
      $('#cm-contact').value = c.contact || '';
      $('#cm-phone8').value = formatPhoneDisplay(c.phone8);
      $('#cm-email').value = getClassmateEmail(c);
      $('#cm-note').value = c.note || '';
      openModal('modal-classmate');
    });

    $('#form-classmate').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = $('#cm-id').value.trim();
      const existing = id ? (state.data.classmates || []).find((x) => x.id === id) : null;
      const contact = $('#cm-contact').value.trim();
      const phoneRaw = $('#cm-phone8').value.trim();
      const phone8 = /^0\d+/.test(phoneRaw) ? `'${phoneRaw}` : phoneRaw;
      const email = $('#cm-email').value.trim();
      const nextStatus = existing
        ? ((existing.status === '未聯繫' || existing.status === '尋找中') && contact ? '已聯繫' : existing.status)
        : '已聯繫';

      const payload = {
        id,
        name: $('#cm-name').value.trim(),
        status: nextStatus,
        phone8,
        contact,
        owner: email,
        note: $('#cm-note').value.trim(),
        actor: state.nickname,
        updatedBy: state.nickname
      };
      try {
        if (id) {
          await mutate('updateClassmate', payload, () => {
            const c = state.data.classmates.find((x) => x.id === id);
            if (c) Object.assign(c, payload, { phone8: phoneRaw, updatedAt: formatNow() });
          }, '💾 已儲存修改！');
        } else {
          await mutate('addClassmate', { ...payload, phone7: '', address: '' }, () => {
            const nextId = 'C' + String(state.data.classmates.length + 1).padStart(2, '0');
            state.data.classmates.push({ ...payload, phone8: phoneRaw, phone7: '', address: '', id: nextId, updatedAt: formatNow() });
          }, '🎉 已建立新同學名片！');
        }
        closeModal('modal-classmate');
      } catch (err) {
        toast('❌ 儲存失敗：' + err.message, 'error');
      }
    });

    // Memories
    $('#mem-file').addEventListener('change', (e) => {
      const files = e.target.files ? Array.from(e.target.files) : [];
      if (!files.length) return;
      const url = URL.createObjectURL(files[0]);
      $('#mem-preview-img').src = url;
      $('#mem-preview-img').classList.remove('hidden');
      $('#mem-preview-empty').classList.add('hidden');
      const countEl = $('#mem-file-count');
      if (countEl) {
        if (files.length > 1) {
          countEl.textContent = `已選擇 ${files.length} 張照片`;
          countEl.classList.remove('hidden');
        } else {
          countEl.classList.add('hidden');
        }
      }
    });

    $('#form-memory').addEventListener('submit', async (e) => {
      e.preventDefault();
      const files = $('#mem-file').files ? Array.from($('#mem-file').files) : [];
      if (!files.length) { toast('請選擇照片', 'error'); return; }
      const btn = $('#btn-submit-memory');
      btn.disabled = true;

      const uploaderName = state.nickname || '同學';
      const noteText = ($('#mem-note') ? $('#mem-note').value : '').trim();

      try {
        for (let i = 0; i < files.length; i++) {
          btn.textContent = files.length > 1 ? `⏳ 上傳中 (${i + 1}/${files.length})...` : '⏳ 上傳中...';
          const compressed = await compressImage(files[i]);
          const autoTitle = noteText
            ? (files.length > 1 ? `${noteText} (${i + 1})` : noteText)
            : `${uploaderName} 分享的照片`;
          const payload = {
            title: autoTitle,
            era: '國小時期',
            story: '',
            uploader: uploaderName,
            fileName: compressed.fileName,
            mimeType: compressed.mimeType,
            base64Data: compressed.base64Data
          };
          const res = await apiPost('uploadMemory', payload);
          if (res.fileId) state.photoCache.set(res.fileId, compressed.dataUrl);
        }
        await syncAll(true);
        toast(files.length > 1 ? `📌 已釘上 ${files.length} 張照片到佈告欄！` : '📌 照片已釘上佈告欄！', 'success');
        closeModal('modal-memory');
      } catch (err) {
        toast('❌ 上傳失敗：' + err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = '☁️ 一鍵上傳';
      }
    });

    async function handleDeleteMemory(memId, closeLightboxAfter = false) {
      const target = (state.data && state.data.memories || []).find((x) => x.id === memId);
      if (!target) return;
      if (!canDeleteMemory(target)) {
        toast('只有總召集人或照片上傳者可以刪除這張照片。', 'error');
        return;
      }
      if (!confirm(`確定要刪除「${target.title}」這張照片嗎？刪除後將無法復原。`)) return;
      try {
        await mutate(
          'deleteMemory',
          { id: memId, actor: state.nickname },
          () => {
            state.data.memories = (state.data.memories || []).filter((x) => x.id !== memId);
          },
          '🗑️ 已刪除這張照片'
        );
        if (closeLightboxAfter) closeModal('modal-lightbox');
      } catch (err) {
        const msg = String(err && err.message ? err.message : err);
        if (msg.includes('不支援的操作')) {
          toast('❌ 後端尚未更新至最新版，請總召集人至 Apps Script 貼上新版程式碼並部署「新版本」即可啟用刪除功能！', 'error');
        } else {
          toast('❌ 刪除失敗：' + msg, 'error');
        }
      }
    }

    document.body.addEventListener('click', (e) => {
      const delCardBtn = e.target.closest('[data-delete-memory]');
      if (delCardBtn) {
        e.stopPropagation();
        handleDeleteMemory(delCardBtn.dataset.deleteMemory, false);
        return;
      }
      const memCard = e.target.closest('[data-open-memory]');
      if (memCard) openLightboxById(memCard.dataset.openMemory);
    });

    const lbDelBtn = $('#lb-delete-btn');
    if (lbDelBtn) {
      lbDelBtn.addEventListener('click', () => {
        const m = state.lightboxList[state.lightboxIndex];
        if (m) handleDeleteMemory(m.id, true);
      });
    }

    $('#lb-prev').addEventListener('click', () => {
      if (!state.lightboxList.length) return;
      state.lightboxIndex = (state.lightboxIndex - 1 + state.lightboxList.length) % state.lightboxList.length;
      renderLightboxCurrent();
    });
    $('#lb-next').addEventListener('click', () => {
      if (!state.lightboxList.length) return;
      state.lightboxIndex = (state.lightboxIndex + 1) % state.lightboxList.length;
      renderLightboxCurrent();
    });

    $('#lb-like-btn').addEventListener('click', async () => {
      const m = state.lightboxList[state.lightboxIndex];
      if (!m) return;
      if (hasLikedMemory(m.id)) {
        toast('👍 你已經按過這張照片的讚囉！');
        return;
      }
      const btn = $('#lb-like-btn');
      btn.disabled = true;
      try {
        await mutate(
          'likeMemory',
          { id: m.id, liker: state.nickname },
          () => {
            const target = state.data.memories.find((x) => x.id === m.id);
            if (target) target.likes = (target.likes || 0) + 1;
          },
          '👍 按讚成功！'
        );
        markMemoryLiked(m.id);
        const refreshed = state.data.memories.find((x) => x.id === m.id);
        if (refreshed) {
          state.lightboxList[state.lightboxIndex] = refreshed;
          renderLightboxCurrent();
        }
      } catch (err) {
        btn.disabled = false;
        toast('❌ 按讚失敗：' + err.message, 'error');
      }
    });

    $('#form-memory-comment').addEventListener('submit', async (e) => {
      e.preventDefault();
      const m = state.lightboxList[state.lightboxIndex];
      const input = $('#lb-comment-input');
      const text = input.value.trim();
      if (!m || !text) return;
      try {
        await mutate(
          'commentMemory',
          { id: m.id, author: state.nickname, text },
          () => {
            const target = state.data.memories.find((x) => x.id === m.id);
            if (target) {
              target.comments = target.comments || [];
              target.comments.push({ author: state.nickname, text, time: formatNow() });
            }
          },
          '💬 懷舊留言已送出！'
        );
        input.value = '';
        const refreshed = state.data.memories.find((x) => x.id === m.id);
        if (refreshed) {
          state.lightboxList[state.lightboxIndex] = refreshed;
          renderLightboxCurrent();
        }
      } catch (err) {
        toast('❌ 留言失敗：' + err.message, 'error');
      }
    });

    // Slideshow controls
    $('#btn-start-slideshow').addEventListener('click', startSlideshow);
    $('#ss-close').addEventListener('click', stopSlideshow);
    const ssBackBtn = $('#ss-back');
    if (ssBackBtn) ssBackBtn.addEventListener('click', stopSlideshow);
    $('#ss-toggle-play').addEventListener('click', () => {
      state.slideshowPlaying = !state.slideshowPlaying;
      $('#ss-toggle-play').textContent = state.slideshowPlaying ? '⏸️ 暫停' : '▶️ 繼續播放';
      restartSlideshowTimer();
    });
    $('#ss-prev').addEventListener('click', () => {
      state.slideshowIndex = (state.slideshowIndex - 1 + state.lightboxList.length) % state.lightboxList.length;
      renderSlideshowFrame();
      restartSlideshowTimer();
    });
    $('#ss-next').addEventListener('click', () => {
      state.slideshowIndex = (state.slideshowIndex + 1) % state.lightboxList.length;
      renderSlideshowFrame();
      restartSlideshowTimer();
    });

    document.addEventListener('keydown', (e) => {
      if (!$('#slideshow-overlay').classList.contains('hidden')) {
        if (e.key === 'Escape') stopSlideshow();
        if (e.key === 'ArrowRight') $('#ss-next').click();
        if (e.key === 'ArrowLeft') $('#ss-prev').click();
      } else if (!$('#modal-lightbox').classList.contains('hidden')) {
        if (e.key === 'Escape') closeModal('modal-lightbox');
        if (e.key === 'ArrowRight' && document.activeElement.tagName !== 'INPUT') $('#lb-next').click();
        if (e.key === 'ArrowLeft' && document.activeElement.tagName !== 'INPUT') $('#lb-prev').click();
      }
    });

    // Restaurants
    $('#btn-open-add-restaurant').addEventListener('click', () => {
      $('#form-restaurant').reset();
      openModal('modal-restaurant');
    });

    $('#form-restaurant').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('#btn-submit-rest');
      if (btn) { btn.disabled = true; btn.textContent = '⏳ 正在讀取 Google Maps 資訊...'; }

      const rawMap = $('#rest-map-input').value.trim();
      const parsed = parseGoogleMapsInput(rawMap);
      const payload = {
        rawMap,
        name: parsed.name,
        area: parsed.area,
        cuisine: '',
        budget: '',
        transit: '',
        url: parsed.url,
        reason: $('#rest-reason').value.trim(),
        recommender: state.nickname
      };
      try {
        await mutate('addRestaurant', payload, () => {
          const id = 'R' + String(state.data.restaurants.length + 1).padStart(2, '0');
          state.data.restaurants.push({ ...payload, id, votes: 1, voters: [state.nickname] });
        }, '🍽️ 已新增推薦餐廳並投下一票！');
        closeModal('modal-restaurant');
      } catch (err) {
        toast('❌ 新增餐廳失敗：' + err.message, 'error');
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '👍 新增並投它一票'; }
      }
    });

    $('#restaurants-grid').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-vote-rest]');
      if (!btn) return;
      const id = btn.dataset.voteRest;
      try {
        await mutate('voteRestaurant', { id, voter: state.nickname }, () => {
          const r = state.data.restaurants.find((x) => x.id === id);
          if (!r) return;
          r.voters = r.voters || [];
          const i = r.voters.indexOf(state.nickname);
          if (i >= 0) r.voters.splice(i, 1); else r.voters.push(state.nickname);
          r.votes = r.voters.length;
        }, '👍 已更新餐廳投票！');
      } catch (err) {
        toast('❌ 投票失敗：' + err.message, 'error');
      }
    });

    // Dates
    $('#btn-open-add-date').addEventListener('click', () => {
      $('#form-date').reset();
      openModal('modal-date');
    });

    $('#form-date').addEventListener('submit', async (e) => {
      e.preventDefault();
      const rawDate = $('#date-picker').value;
      const payload = {
        date: formatWeekday(rawDate),
        slot: $('#date-slot').value,
        note: $('#date-note').value.trim(),
        proposer: state.nickname
      };
      try {
        await mutate('addDate', payload, () => {
          const id = 'D' + String(state.data.dates.length + 1).padStart(2, '0');
          state.data.dates.push({ ...payload, id, yesCount: 1, yesList: [state.nickname], noList: [] });
        }, '📅 已新增候選日期並標記你可出席！');
        closeModal('modal-date');
      } catch (err) {
        toast('❌ 新增日期失敗：' + err.message, 'error');
      }
    });

    $('#dates-grid').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-vote-date]');
      if (!btn) return;
      const id = btn.dataset.voteDate;
      const choice = btn.dataset.choice;
      try {
        await mutate('voteDate', { id, voter: state.nickname, choice }, () => {
          const d = state.data.dates.find((x) => x.id === id);
          if (!d) return;
          d.yesList = (d.yesList || []).filter((x) => x !== state.nickname);
          d.noList = (d.noList || []).filter((x) => x !== state.nickname);
          if (choice === 'yes') d.yesList.push(state.nickname);
          if (choice === 'no') d.noList.push(state.nickname);
          d.yesCount = d.yesList.length;
        }, '📅 已更新你的出席投票！');
      } catch (err) {
        toast('❌ 投票失敗：' + err.message, 'error');
      }
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
