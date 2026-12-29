/**
 * 小學同學會（信班）協作中心 — Google Apps Script 後端 API
 *
 * 使用方式：
 * 1. 開啟你的「小學同學會（信班）籌備協作總表」Google 試算表
 * 2. 點選上方選單「擴充功能」→「Apps Script」
 * 3. 將此檔案完整貼上，並填入下方 CONFIG 區的四個設定值（試算表 ID、資料夾 ID、通關密語）
 * 4. 點選右上角「部署」→「新增部署作業」→ 類型選「網頁應用程式」
 *    - 執行身分：我（你的 Google 帳號）
 *    - 誰可以存取：所有人（網站端會由本程式驗證「通關密語」，未輸入正確密語不會回傳任何資料）
 * 5. 複製部署後的網頁應用程式網址 (/exec)，貼到 GitHub 網站的連線設定或 config.js 即可啟用！
 */

const CONFIG = {
  // 1. Google 試算表 ID（網址中 /d/ 與 /edit 之間的那串英數）
  SPREADSHEET_ID: 'YOUR_SPREADSHEET_ID',
  // 2. 「同學會雲端資料上傳區」Google Drive 資料夾 ID
  UPLOAD_FOLDER_ID: 'YOUR_UPLOAD_FOLDER_ID',
  // 3. 「時光回憶錄照片」Google Drive 資料夾 ID
  MEMORY_FOLDER_ID: 'YOUR_MEMORY_FOLDER_ID',
  // 4. 籌備小隊共用通關密語：建議設於 Apps Script「專案設定 → 指令碼屬性（PASSCODE）」，切勿把真實密語推上公開 GitHub！
  PASSCODE: 'CHANGE_ME_SET_IN_SCRIPT_PROPERTIES'
};

const SECURITY = {
  MAX_AUTH_FAILS: 10,
  AUTH_LOCK_SEC: 300,
  MAX_PHOTO_BYTES: 5 * 1024 * 1024,
  MAX_FILE_BYTES: 10 * 1024 * 1024,
  ALLOWED_IMAGE_MIMES: {
    'image/jpeg': true,
    'image/png': true,
    'image/webp': true,
    'image/gif': true
  },
  BLOCKED_FILE_EXT_RE: /\.(exe|bat|cmd|com|msi|scr|pif|ps1|vbs|vbe|js|jse|wsf|wsh|hta|url|lnk|reg|dll|sh|html?|svg|php|jsp|asp)$/i
};

const SHEETS = {
  OVERVIEW: '進度總覽',
  CLASSMATES: '同學通訊錄',
  RESTAURANTS: '餐廳推薦',
  DATES: '日期投票',
  MEMORIES: '時光回憶錄',
  FILES: '雲端資料',
  TASKS: '籌備待辦'
};

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function constantTimeEqual(a, b) {
  const s1 = String(a || '');
  const s2 = String(b || '');
  const len = Math.max(s1.length, s2.length);
  let diff = s1.length ^ s2.length;
  for (let i = 0; i < len; i++) {
    diff |= (s1.charCodeAt(i) || 0) ^ (s2.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function getExpectedPasscode() {
  const prop = PropertiesService.getScriptProperties().getProperty('PASSCODE');
  const val = String(prop || CONFIG.PASSCODE || '').trim();
  if (!val || val === 'CHANGE_ME_SET_IN_SCRIPT_PROPERTIES') return '';
  return val;
}

function verifyPasscodeWithRateLimit(token) {
  const cache = CacheService.getScriptCache();
  const lockUntil = Number(cache.get('reunion_auth_lock_until') || '0');
  if (lockUntil && Date.now() < lockUntil) {
    return { ok: false, locked: true, error: '通關密語嘗試錯誤次數過多，請 5 分鐘後再試。' };
  }
  const expected = getExpectedPasscode();
  if (!expected) {
    return { ok: false, error: '後端尚未設定通關密語（請於 Apps Script 指令碼屬性設定 PASSCODE）。' };
  }
  const candidate = String(token || '').trim();
  if (constantTimeEqual(candidate, expected)) {
    cache.remove('reunion_auth_fails');
    return { ok: true };
  }
  const fails = (Number(cache.get('reunion_auth_fails') || '0') || 0) + 1;
  cache.put('reunion_auth_fails', String(fails), SECURITY.AUTH_LOCK_SEC);
  if (fails >= SECURITY.MAX_AUTH_FAILS) {
    cache.put('reunion_auth_lock_until', String(Date.now() + SECURITY.AUTH_LOCK_SEC * 1000), SECURITY.AUTH_LOCK_SEC);
    return { ok: false, locked: true, error: '通關密語錯誤次數過多，系統已暫時鎖定 5 分鐘。' };
  }
  return { ok: false, error: '通關密語不正確，請重新輸入。' };
}

/**
 * 防止 Google Sheets 公式注入（Formula Injection，如 =IMPORTDATA / =HYPERLINK 外洩整張表）
 */
function sanitizeSheetCell(val, maxLen) {
  let s = String(val == null ? '' : val).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
  if (maxLen && s.length > maxLen) s = s.slice(0, maxLen);
  if (!s) return '';
  if (s.charAt(0) === "'") {
    const rest = s.slice(1);
    if (/^0\d{7,10}$/.test(rest)) return s; // 保留台灣 0 開頭電話的單引號前綴
    return "'" + rest;
  }
  if (/^[=+\-@\t\r]/.test(s)) {
    return "'" + s;
  }
  return s;
}

function sanitizeSafeHttpsUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (!/^https:\/\/[^\s"'<>]+$/i.test(s)) return '';
  return s.slice(0, 1000);
}

function isAllowedGoogleMapsUrl(urlStr) {
  const s = String(urlStr || '').trim();
  if (!/^https:\/\//i.test(s)) return false;
  const m = s.match(/^https:\/\/([^/?#:]+)(\/[^?#]*)?/i);
  if (!m) return false;
  const host = m[1].toLowerCase();
  const path = (m[2] || '/').toLowerCase();
  if (host === 'maps.google.com' || host === 'maps.app.goo.gl') return true;
  if ((host === 'www.google.com' || host === 'google.com' || host === 'www.google.com.tw') && path.indexOf('/maps') === 0) return true;
  if (host === 'goo.gl' && path.indexOf('/maps') === 0) return true;
  if (host === 'g.co' && path.indexOf('/kgs/') === 0) return true;
  return false;
}

function isAllowedGooglePhotoUrl(urlStr) {
  const s = String(urlStr || '').trim();
  if (!/^https:\/\//i.test(s)) return false;
  const m = s.match(/^https:\/\/([^/?#:]+)/i);
  if (!m) return false;
  const host = m[1].toLowerCase();
  return (
    host === 'lh3.googleusercontent.com' ||
    host === 'lh5.googleusercontent.com' ||
    host === 'maps.gstatic.com' ||
    host === 'streetviewpixels-pa.googleapis.com'
  );
}

function getSpreadsheet() {
  if (CONFIG.SPREADSHEET_ID && CONFIG.SPREADSHEET_ID !== 'YOUR_SPREADSHEET_ID') {
    return SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  }
  return SpreadsheetApp.getActiveSpreadsheet();
}

function formatNow() {
  return Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd HH:mm');
}

function nextCode(sheet, prefix) {
  const lastRow = sheet.getLastRow();
  let maxNum = 0;
  if (lastRow >= 2) {
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    ids.forEach(function(r) {
      const m = String(r[0] || '').match(/(\d+)$/);
      if (m) {
        const n = parseInt(m[1], 10);
        if (n > maxNum) maxNum = n;
      }
    });
  }
  const next = maxNum + 1;
  return prefix + (next < 10 ? '0' + next : String(next));
}

function findRowById(sheet, id) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;
  const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0]).trim() === String(id).trim()) {
      return i + 2;
    }
  }
  return -1;
}

function parseList(str) {
  return String(str || '')
    .split(/[,，、]/)
    .map(function(s) { return s.trim(); })
    .filter(function(s) { return s.length > 0; });
}

function doGet(e) {
  try {
    const params = (e && e.parameter) ? e.parameter : {};
    const action = params.action || 'ping';

    if (action === 'ping') {
      return jsonResponse({ ok: true, service: 'reunion-hub', requiresPasscode: true });
    }

    const auth = verifyPasscodeWithRateLimit(params.token);
    if (!auth.ok) {
      return jsonResponse({ ok: false, error: auth.error, code: auth.locked ? 'RATE_LIMITED' : 'UNAUTHORIZED' });
    }

    if (action === 'all') {
      return jsonResponse(getAllData());
    }

    if (action === 'photo') {
      return jsonResponse(getAuthorizedPhoto(params.id));
    }

    return jsonResponse({ ok: false, error: '未知的查詢指令：' + action });
  } catch (err) {
    return jsonResponse({ ok: false, error: '伺服器處理失敗，請稍後再試。' });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  let lockAcquired = false;
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const body = JSON.parse(raw);

    const auth = verifyPasscodeWithRateLimit(body.token);
    if (!auth.ok) {
      return jsonResponse({ ok: false, error: auth.error, code: auth.locked ? 'RATE_LIMITED' : 'UNAUTHORIZED' });
    }

    const action = body.action || '';
    const payload = body.payload || {};

    // 唯讀查詢支援 POST（避免通關密語暴露於 URL Query String）
    if (action === 'all') {
      return jsonResponse(getAllData());
    }
    if (action === 'photo') {
      return jsonResponse(getAuthorizedPhoto(payload.id));
    }

    if (!lock.tryLock(15000)) {
      return jsonResponse({ ok: false, error: '目前有其他同學同時編輯中，請稍候 2 秒再試。' });
    }
    lockAcquired = true;

    let result;
    switch (action) {
      case 'updateClassmate':
        result = updateClassmate(payload);
        break;
      case 'addClassmate':
        result = addClassmate(payload);
        break;
      case 'addRestaurant':
        result = addRestaurant(payload);
        break;
      case 'voteRestaurant':
        result = voteRestaurant(payload);
        break;
      case 'addDate':
        result = addDate(payload);
        break;
      case 'voteDate':
        result = voteDate(payload);
        break;
      case 'uploadMemory':
        result = uploadMemory(payload);
        break;
      case 'likeMemory':
        result = likeMemory(payload);
        break;
      case 'commentMemory':
        result = commentMemory(payload);
        break;
      case 'deleteMemory':
        result = deleteMemory(payload);
        break;
      case 'uploadFile':
        result = uploadFile(payload);
        break;
      case 'addTask':
      case 'updateTask':
      case 'updateSettings':
        result = { ok: false, error: '此功能僅限總召集人於 Google 試算表後台管理。' };
        break;
      default:
        result = { ok: false, error: '不支援的操作：' + action };
    }

    return jsonResponse(result);
  } catch (err) {
    return jsonResponse({ ok: false, error: '伺服器寫入失敗，請稍後再試。' });
  } finally {
    if (lockAcquired) {
      try { lock.releaseLock(); } catch (_) {}
    }
  }
}

function getAllData() {
  const ss = getSpreadsheet();

  // 1. Settings from 進度總覽 rows 16-21
  const overviewSheet = ss.getSheetByName(SHEETS.OVERVIEW);
  const settings = {};
  if (overviewSheet) {
    const vals = overviewSheet.getRange('A16:B25').getValues();
    vals.forEach(function(r) {
      const k = String(r[0] || '').trim();
      if (k) settings[k] = String(r[1] || '').trim();
    });
  }

  // 2. Classmates（最小權限揭露：不回傳住址與舊 7 碼市話，僅保留在召集人私密試算表內）
  const classmates = readTable(ss.getSheetByName(SHEETS.CLASSMATES), function(r) {
    return {
      id: String(r[0] || '').trim(),
      name: String(r[1] || '').trim(),
      phone8: String(r[2] || '').trim(),
      status: String(r[5] || '未聯繫').trim() || '未聯繫',
      contact: String(r[6] || '').trim(),
      owner: String(r[7] || '').trim(),
      updatedBy: String(r[8] || '').trim(),
      note: String(r[9] || '').trim(),
      updatedAt: String(r[10] || '').trim()
    };
  });

  // 3. Restaurants
  const restaurants = readTable(ss.getSheetByName(SHEETS.RESTAURANTS), function(r) {
    const voters = parseList(r[10]);
    const votesNum = Number(r[9]) || voters.length;
    return {
      id: String(r[0] || '').trim(),
      name: String(r[1] || '').trim(),
      area: String(r[2] || '').trim(),
      cuisine: String(r[3] || '').trim(),
      budget: String(r[4] || '').trim(),
      transit: String(r[5] || '').trim(),
      url: String(r[6] || '').trim(),
      recommender: String(r[7] || '').trim(),
      reason: String(r[8] || '').trim(),
      votes: votesNum,
      voters: voters,
      photo: String(r[11] || '').trim()
    };
  });

  // 4. Dates
  const dates = readTable(ss.getSheetByName(SHEETS.DATES), function(r) {
    const yesList = parseList(r[6]);
    const noList = parseList(r[7]);
    return {
      id: String(r[0] || '').trim(),
      date: String(r[1] || '').trim(),
      slot: String(r[2] || '').trim(),
      note: String(r[3] || '').trim(),
      proposer: String(r[4] || '').trim(),
      yesCount: yesList.length,
      yesList: yesList,
      noList: noList
    };
  });

  // 5. Memories
  const memories = readTable(ss.getSheetByName(SHEETS.MEMORIES), function(r) {
    let comments = [];
    try {
      const parsed = JSON.parse(String(r[8] || '[]'));
      if (Array.isArray(parsed)) comments = parsed;
    } catch (_) {}
    return {
      id: String(r[0] || '').trim(),
      title: String(r[1] || '').trim(),
      era: String(r[2] || '國小時期').trim(),
      story: String(r[3] || '').trim(),
      uploader: String(r[4] || '').trim(),
      fileId: String(r[5] || '').trim(),
      likes: Number(r[7]) || 0,
      comments: comments,
      uploadedAt: String(r[9] || '').trim(),
      note: String(r[10] || '').trim()
    };
  });

  // 不回傳後台私密連結（sheetUrl、driveUrl、雲端資料、籌備待辦），避免任何同學在檢視封包時看到後台檔案
  return {
    ok: true,
    syncedAt: formatNow(),
    settings: settings,
    classmates: classmates,
    restaurants: restaurants,
    dates: dates,
    memories: memories
  };
}

function readTable(sheet, mapper) {
  if (!sheet) return [];
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];
  const rows = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
  return rows
    .filter(function(r) { return String(r[0] || '').trim() !== '' || String(r[1] || '').trim() !== ''; })
    .map(mapper);
}

/**
 * 安全代理讀取回憶錄照片（確認檔案 ID 屬於本活動登記之照片或資料夾，避免外洩其他雲端檔案）
 */
function getAuthorizedPhoto(fileId) {
  const id = String(fileId || '').trim();
  if (!id) return { ok: false, error: '缺少檔案 ID' };

  const ss = getSpreadsheet();
  const allowedIds = {};
  const memSheet = ss.getSheetByName(SHEETS.MEMORIES);
  if (memSheet && memSheet.getLastRow() >= 2) {
    memSheet.getRange(2, 6, memSheet.getLastRow() - 1, 1).getValues().forEach(function(r) {
      if (r[0]) allowedIds[String(r[0]).trim()] = true;
    });
  }
  const restSheet = ss.getSheetByName(SHEETS.RESTAURANTS);
  if (restSheet && restSheet.getLastRow() >= 2 && restSheet.getLastColumn() >= 12) {
    restSheet.getRange(2, 12, restSheet.getLastRow() - 1, 1).getValues().forEach(function(r) {
      const v = String(r[0] || '').trim();
      if (/^drive:/i.test(v)) allowedIds[v.replace(/^drive:/i, '').trim()] = true;
    });
  }

  if (!allowedIds[id]) {
    return { ok: false, error: '此檔案未登記在同學會清單中，拒絕存取。' };
  }

  const file = DriveApp.getFileById(id);
  const blob = file.getBlob();
  const mime = blob.getContentType() || 'image/jpeg';
  const b64 = Utilities.base64Encode(blob.getBytes());
  return {
    ok: true,
    id: id,
    mimeType: mime,
    dataUrl: 'data:' + mime + ';base64,' + b64
  };
}

function getAdminListGs(ss) {
  const admins = [];
  const overviewSheet = ss.getSheetByName(SHEETS.OVERVIEW);
  if (overviewSheet) {
    const vals = overviewSheet.getRange('A16:B25').getValues();
    vals.forEach(function(r) {
      if (String(r[0] || '').trim() === '總召集人') {
        String(r[1] || '').split(/[,，、/]+/).forEach(function(n) {
          const norm = normalizeNameGs(n);
          if (norm) admins.push(norm);
        });
      }
    });
  }
  return admins;
}

function isActorAllowedGs(ss, actorRaw, ownerRaw) {
  const actor = normalizeNameGs(actorRaw);
  if (!actor) return false;
  const admins = getAdminListGs(ss);
  const isAdmin = admins.some(function(a) { return a === actor; });
  if (isAdmin) return true;
  const owner = normalizeNameGs(ownerRaw);
  return Boolean(owner && owner === actor);
}

function updateClassmate(p) {
  const ss = getSpreadsheet();
  const sheet = ss.getSheetByName(SHEETS.CLASSMATES);
  const row = findRowById(sheet, p.id);
  if (row < 0) return { ok: false, error: '找不到同學編號：' + p.id };

  const cur = sheet.getRange(row, 1, 1, 11).getValues()[0];
  const actor = p.actor || p.updatedBy || '';
  if (!isActorAllowedGs(ss, actor, cur[1])) {
    return { ok: false, error: '僅限本人或總召集人可修改這張名片。' };
  }
  const updated = [
    cur[0],
    p.name !== undefined ? sanitizeSheetCell(p.name, 40) : cur[1],
    p.phone8 !== undefined ? sanitizeSheetCell(p.phone8, 25) : cur[2],
    cur[3], // phone7 僅由召集人於後台維護
    cur[4], // address 僅由召集人於後台維護
    p.status !== undefined ? sanitizeSheetCell(p.status, 20) : cur[5],
    p.contact !== undefined ? sanitizeSheetCell(p.contact, 80) : cur[6],
    p.owner !== undefined ? sanitizeSheetCell(p.owner, 120) : cur[7],
    sanitizeSheetCell(p.updatedBy || '同學', 40),
    p.note !== undefined ? sanitizeSheetCell(p.note, 500) : cur[9],
    formatNow()
  ];
  sheet.getRange(row, 1, 1, 11).setValues([updated]);
  return { ok: true, id: cur[0], updatedAt: updated[10] };
}

function addClassmate(p) {
  const name = sanitizeSheetCell(p.name, 40);
  if (!name) return { ok: false, error: '請輸入姓名。' };
  const sheet = getSpreadsheet().getSheetByName(SHEETS.CLASSMATES);
  const id = nextCode(sheet, 'C');
  const now = formatNow();
  sheet.appendRow([
    id,
    name,
    sanitizeSheetCell(p.phone8, 25),
    '',
    '',
    sanitizeSheetCell(p.status || '已確認出席', 20),
    sanitizeSheetCell(p.contact, 80),
    sanitizeSheetCell(p.owner, 120),
    sanitizeSheetCell(p.updatedBy || name, 40),
    sanitizeSheetCell(p.note, 500),
    now
  ]);
  return { ok: true, id: id, updatedAt: now };
}

function resolveGoogleMapsMeta(rawUrl, fallbackName, fallbackArea) {
  let name = sanitizeSheetCell(fallbackName, 80);
  let area = sanitizeSheetCell(fallbackArea, 120);
  let cuisine = '';
  let highlights = '';
  let photo = '';
  let finalUrl = sanitizeSafeHttpsUrl(rawUrl);

  // SSRF 防護：只允許對官方 Google Maps 網域發起請求，其餘外部網址絕不抓取
  if (!finalUrl || !isAllowedGoogleMapsUrl(finalUrl)) {
    return {
      name: name || '推薦餐廳',
      area: area,
      cuisine: cuisine,
      highlights: highlights,
      photo: photo,
      url: finalUrl
    };
  }

  try {
    // 1. 展開 Google Maps 短網址（每跳轉一次都重新驗證目標網域，嚴防 Open Redirect SSRF）
    for (let hop = 0; hop < 3; hop++) {
      if (!/maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs\//i.test(finalUrl)) break;
      const r0 = UrlFetchApp.fetch(finalUrl, {
        followRedirects: false,
        muteHttpExceptions: true,
        headers: { 'Accept-Language': 'zh-TW,zh;q=0.9' }
      });
      const hdrs = r0.getHeaders() || {};
      const loc = String(hdrs['Location'] || hdrs['location'] || '').trim();
      if (!loc || !isAllowedGoogleMapsUrl(loc)) break;
      finalUrl = loc;
    }

    // 2. 從展開後的 /maps/place/<名稱>/ 或 ?q=<名稱> 擷取精確店名
    const pm = finalUrl.match(/\/maps\/place\/([^/@?]+)/i) || finalUrl.match(/[?&](?:q|query)=([^&]+)/i);
    if (pm && pm[1]) {
      const decoded = decodeURIComponent(pm[1].replace(/\+/g, ' ')).trim();
      if (decoded && !/^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(decoded) && (!name || name === 'Google Maps 推薦餐廳')) {
        name = sanitizeSheetCell(decoded, 80);
      }
    }

    // 3. 用 Apps Script 內建 Google Maps 服務反查精確中文地址（免 API Key）
    if (!area) {
      const pinMatch = finalUrl.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) || finalUrl.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
      if (pinMatch) {
        try {
          const geo = Maps.newGeocoder().setLanguage('zh-TW').reverseGeocode(parseFloat(pinMatch[1]), parseFloat(pinMatch[2]));
          if (geo && geo.status === 'OK' && geo.results && geo.results.length > 0) {
            area = sanitizeSheetCell(String(geo.results[0].formatted_address || '').replace(/^台灣/, ''), 120);
          }
        } catch (_) {}
      }
    }

    // 4. 僅對已驗證的 Google Maps 頁面讀取 og:title / og:description / og:image（且禁止自動重導向至非 Google 網域）
    if (isAllowedGoogleMapsUrl(finalUrl)) {
      try {
        const resp = UrlFetchApp.fetch(finalUrl, {
          followRedirects: false,
          muteHttpExceptions: true,
          headers: {
            'User-Agent': 'facebookexternalhit/1.1',
            'Accept-Language': 'zh-TW,zh;q=0.9'
          }
        });
        const html = (resp.getContentText('UTF-8') || '').slice(0, 120000);
        const ogTitle = (html.match(/<meta[^>]+(?:property|itemprop)="og:title"[^>]+content="([^"]+)"/i) ||
                         html.match(/<meta[^>]+content="([^"]+)"[^>]+(?:property|itemprop)="og:title"/i) || [])[1] || '';
        const ogDesc = (html.match(/<meta[^>]+(?:property|itemprop)="og:description"[^>]+content="([^"]+)"/i) ||
                        html.match(/<meta[^>]+content="([^"]+)"[^>]+(?:property|itemprop)="og:description"/i) || [])[1] || '';
        const ogImg = (html.match(/<meta[^>]+(?:property|itemprop)="og:image"[^>]+content="([^"]+)"/i) ||
                       html.match(/<meta[^>]+content="([^"]+)"[^>]+(?:property|itemprop)="og:image"/i) || [])[1] || '';

        if (ogTitle && ogTitle !== 'Google Maps' && ogTitle !== 'Google 地圖') {
          const cleanTitle = ogTitle.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');
          const parts = cleanTitle.split(/\s*[·・]\s*/);
          if (parts[0] && (!name || name === 'Google Maps 推薦餐廳')) name = sanitizeSheetCell(parts[0], 80);
          if (parts.length > 1 && !area) area = sanitizeSheetCell(parts.slice(1).join(' '), 120);
        }
        if (ogDesc && !/Find local businesses|尋找本地商家/i.test(ogDesc)) {
          cuisine = sanitizeSheetCell(ogDesc.replace(/&amp;/g, '&').replace(/&#39;/g, "'"), 120);
          if (/自助餐|buffet|吃到飽/i.test(cuisine)) highlights = '吃到飽';
        }
        const candImg = ogImg.replace(/&amp;/g, '&').trim();
        if (candImg && !/staticmap/i.test(candImg) && isAllowedGooglePhotoUrl(candImg)) {
          photo = candImg;
        }
      } catch (_) {}
    }
  } catch (_) {}

  return {
    name: name || 'Google Maps 推薦餐廳',
    area: area,
    cuisine: cuisine,
    highlights: highlights,
    photo: photo,
    url: finalUrl
  };
}

function addRestaurant(p) {
  const sheet = getSpreadsheet().getSheetByName(SHEETS.RESTAURANTS);
  const id = nextCode(sheet, 'R');
  const recommender = sanitizeSheetCell(p.recommender || '同學', 40);
  const initialVoters = recommender ? [recommender] : [];
  const meta = resolveGoogleMapsMeta(p.url, p.name, p.area);
  const safePhoto = (p.photo && (/^drive:[a-zA-Z0-9_-]+$/i.test(String(p.photo).trim()) || isAllowedGooglePhotoUrl(p.photo)))
    ? String(p.photo).trim()
    : meta.photo;

  sheet.appendRow([
    id,
    sanitizeSheetCell(meta.name, 80),
    sanitizeSheetCell(meta.area || p.area, 120),
    sanitizeSheetCell(meta.cuisine || p.cuisine, 120),
    sanitizeSheetCell(p.budget, 40),
    sanitizeSheetCell(p.transit || meta.highlights, 120),
    meta.url,
    recommender,
    sanitizeSheetCell(p.reason, 400),
    initialVoters.length,
    initialVoters.join(', '),
    safePhoto || ''
  ]);
  return { ok: true, id: id, resolved: meta };
}

function voteRestaurant(p) {
  const sheet = getSpreadsheet().getSheetByName(SHEETS.RESTAURANTS);
  const row = findRowById(sheet, p.id);
  if (row < 0) return { ok: false, error: '找不到餐廳編號：' + p.id };

  const voter = sanitizeSheetCell(p.voter, 40);
  if (!voter) return { ok: false, error: '請先設定你的暱稱或姓名再投票。' };

  const voters = parseList(sheet.getRange(row, 11).getValue());
  const idx = voters.indexOf(voter);
  if (idx >= 0) {
    voters.splice(idx, 1);
  } else {
    voters.push(voter);
  }
  sheet.getRange(row, 10, 1, 2).setValues([[voters.length, voters.join(', ')]]);
  return { ok: true, id: p.id, votes: voters.length, voters: voters };
}

function addDate(p) {
  const sheet = getSpreadsheet().getSheetByName(SHEETS.DATES);
  const id = nextCode(sheet, 'D');
  const proposer = sanitizeSheetCell(p.proposer || '同學', 40);
  const yesList = proposer ? [proposer] : [];
  sheet.appendRow([
    id,
    sanitizeSheetCell(p.date, 40),
    sanitizeSheetCell(p.slot || '中午 12:00', 30),
    sanitizeSheetCell(p.note, 200),
    proposer,
    yesList.length,
    yesList.join(', '),
    ''
  ]);
  return { ok: true, id: id };
}

function voteDate(p) {
  const sheet = getSpreadsheet().getSheetByName(SHEETS.DATES);
  const row = findRowById(sheet, p.id);
  if (row < 0) return { ok: false, error: '找不到日期編號：' + p.id };

  const voter = sanitizeSheetCell(p.voter, 40);
  const choice = String(p.choice || 'yes'); // 'yes' | 'no' | 'clear'
  if (!voter) return { ok: false, error: '請先設定你的暱稱或姓名再投票。' };

  const yesList = parseList(sheet.getRange(row, 7).getValue()).filter(function(x) { return x !== voter; });
  const noList = parseList(sheet.getRange(row, 8).getValue()).filter(function(x) { return x !== voter; });

  if (choice === 'yes') yesList.push(voter);
  if (choice === 'no') noList.push(voter);

  sheet.getRange(row, 6, 1, 3).setValues([[yesList.length, yesList.join(', '), noList.join(', ')]]);
  return { ok: true, id: p.id, yesCount: yesList.length, yesList: yesList, noList: noList };
}

function uploadMemory(p) {
  if (!p.base64Data) return { ok: false, error: '請選擇要上傳的照片。' };
  const mimeType = String(p.mimeType || 'image/jpeg').toLowerCase().trim();
  if (!SECURITY.ALLOWED_IMAGE_MIMES[mimeType]) {
    return { ok: false, error: '僅允許上傳 JPG / PNG / WEBP / GIF 圖片檔案。' };
  }
  const bytes = Utilities.base64Decode(p.base64Data);
  if (bytes.length > SECURITY.MAX_PHOTO_BYTES) {
    return { ok: false, error: '照片檔案過大（上限 5 MB）。' };
  }
  const folder = DriveApp.getFolderById(CONFIG.MEMORY_FOLDER_ID);
  const safeName = (String(p.fileName || ('memory_' + Date.now() + '.jpg'))).replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
  const blob = Utilities.newBlob(bytes, mimeType, safeName);
  const file = folder.createFile(blob);

  const sheet = getSpreadsheet().getSheetByName(SHEETS.MEMORIES);
  const id = nextCode(sheet, 'M');
  const now = formatNow();
  const driveUrl = file.getUrl();
  const fileId = file.getId();

  sheet.appendRow([
    id,
    sanitizeSheetCell(p.title || '未命名回憶', 80),
    sanitizeSheetCell(p.era || '國小時期', 30),
    sanitizeSheetCell(p.story, 500),
    sanitizeSheetCell(p.uploader || '同學', 40),
    fileId,
    driveUrl,
    1,
    '[]',
    now,
    sanitizeSheetCell(p.note, 200)
  ]);

  return { ok: true, id: id, fileId: fileId, uploadedAt: now };
}

function likeMemory(p) {
  const sheet = getSpreadsheet().getSheetByName(SHEETS.MEMORIES);
  const row = findRowById(sheet, p.id);
  if (row < 0) return { ok: false, error: '找不到回憶照片：' + p.id };
  const likes = (Number(sheet.getRange(row, 8).getValue()) || 0) + 1;
  sheet.getRange(row, 8).setValue(likes);
  return { ok: true, id: p.id, likes: likes };
}

function commentMemory(p) {
  const sheet = getSpreadsheet().getSheetByName(SHEETS.MEMORIES);
  const row = findRowById(sheet, p.id);
  if (row < 0) return { ok: false, error: '找不到回憶照片：' + p.id };

  const text = sanitizeSheetCell(p.text, 300);
  if (!text) return { ok: false, error: '請輸入留言內容。' };

  let comments = [];
  try {
    const parsed = JSON.parse(String(sheet.getRange(row, 9).getValue() || '[]'));
    if (Array.isArray(parsed)) comments = parsed;
  } catch (_) {}

  const entry = {
    author: sanitizeSheetCell(p.author || '同學', 40),
    text: text,
    time: formatNow()
  };
  comments.push(entry);
  if (comments.length > 200) comments = comments.slice(-200);
  sheet.getRange(row, 9).setValue(JSON.stringify(comments));
  return { ok: true, id: p.id, comments: comments };
}

function normalizeNameGs(str) {
  return String(str || '').replace(/\s+/g, '').replace(/[（(].*?[）)]/g, '').trim();
}

function deleteMemory(p) {
  const ss = getSpreadsheet();
  const sheet = ss.getSheetByName(SHEETS.MEMORIES);
  const row = findRowById(sheet, p.id);
  if (row < 0) return { ok: false, error: '找不到回憶照片：' + p.id };

  const actor = normalizeNameGs(p.actor);
  if (!actor) return { ok: false, error: '請先登入再刪除照片。' };

  const uploaderRaw = sheet.getRange(row, 5).getValue();
  const fileId = String(sheet.getRange(row, 6).getValue() || '').trim();

  if (!isActorAllowedGs(ss, actor, uploaderRaw)) {
    return { ok: false, error: '只有總召集人或照片上傳者可以刪除這張照片。' };
  }

  sheet.deleteRow(row);
  if (fileId) {
    try { DriveApp.getFileById(fileId).setTrashed(true); } catch (_) {}
  }
  return { ok: true, id: p.id };
}

function uploadFile(p) {
  const sheet = getSpreadsheet().getSheetByName(SHEETS.FILES);
  const id = nextCode(sheet, 'F');
  const now = formatNow();
  const rawExtUrl = String(p.externalUrl || '').trim();
  const extUrl = rawExtUrl ? sanitizeSafeHttpsUrl(rawExtUrl) : '';
  if (rawExtUrl && !extUrl) {
    return { ok: false, error: '外部連結格式無效，僅支援 https:// 網址。' };
  }

  let fileId = '';
  let driveUrl = extUrl;
  let safeName = String(p.fileName || (extUrl ? '線上文件連結.txt' : ('file_' + Date.now()))).replace(/[\\/:*?"<>|]/g, '_').slice(0, 100);
  if (SECURITY.BLOCKED_FILE_EXT_RE.test(safeName)) {
    return { ok: false, error: '基於資安防護，不允許上傳此類型的執行檔或腳本檔。' };
  }

  if (p.base64Data) {
    const bytes = Utilities.base64Decode(p.base64Data);
    if (bytes.length > SECURITY.MAX_FILE_BYTES) {
      return { ok: false, error: '檔案超過 10 MB 上限，大檔請改貼雲端連結。' };
    }
    const folder = DriveApp.getFolderById(CONFIG.UPLOAD_FOLDER_ID);
    const mimeType = String(p.mimeType || 'application/octet-stream').trim();
    const blob = Utilities.newBlob(bytes, mimeType, safeName);
    const file = folder.createFile(blob);
    fileId = file.getId();
    if (!driveUrl) driveUrl = file.getUrl();
  } else if (!extUrl) {
    return { ok: false, error: '請選擇要上傳的檔案，或貼上雲端文件連結。' };
  }

  sheet.appendRow([
    id,
    sanitizeSheetCell(safeName, 100),
    sanitizeSheetCell(p.category || '其他資料', 30),
    sanitizeSheetCell(p.description, 400),
    sanitizeSheetCell(p.uploader || '同學', 40),
    fileId,
    driveUrl,
    now
  ]);

  return { ok: true, id: id, uploadedAt: now };
}

function addTask(p) {
  const sheet = getSpreadsheet().getSheetByName(SHEETS.TASKS);
  const id = nextCode(sheet, 'T');
  sheet.appendRow([
    id,
    String(p.phase || '階段一：尋人').trim(),
    String(p.title || '').trim(),
    String(p.owner || '籌備小組').trim(),
    String(p.dueDate || '').trim(),
    String(p.status || '未開始').trim(),
    String(p.note || '').trim()
  ]);
  return { ok: true, id: id };
}

function updateTask(p) {
  const sheet = getSpreadsheet().getSheetByName(SHEETS.TASKS);
  const row = findRowById(sheet, p.id);
  if (row < 0) return { ok: false, error: '找不到待辦編號：' + p.id };
  const cur = sheet.getRange(row, 1, 1, 7).getValues()[0];
  const updated = [
    cur[0],
    p.phase !== undefined ? String(p.phase).trim() : cur[1],
    p.title !== undefined ? String(p.title).trim() : cur[2],
    p.owner !== undefined ? String(p.owner).trim() : cur[3],
    p.dueDate !== undefined ? String(p.dueDate).trim() : cur[4],
    p.status !== undefined ? String(p.status).trim() : cur[5],
    p.note !== undefined ? String(p.note).trim() : cur[6]
  ];
  sheet.getRange(row, 1, 1, 7).setValues([updated]);
  return { ok: true, id: cur[0], status: updated[5] };
}

function updateSettings(p) {
  const sheet = getSpreadsheet().getSheetByName(SHEETS.OVERVIEW);
  const range = sheet.getRange('A16:B25');
  const vals = range.getValues();
  for (let i = 0; i < vals.length; i++) {
    const key = String(vals[i][0] || '').trim();
    if (key && p[key] !== undefined) {
      vals[i][1] = String(p[key]).trim();
    }
  }
  range.setValues(vals);
  return { ok: true };
}
