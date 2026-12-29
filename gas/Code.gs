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
  // 4. 籌備小隊共用通關密語（請自行修改成只有同學知道的密碼，例如國小縮寫+畢業年）
  PASSCODE: 'xinban2027'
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

function verifyPasscode(token) {
  return String(token || '').trim() === String(CONFIG.PASSCODE).trim();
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

    if (!verifyPasscode(params.token)) {
      return jsonResponse({ ok: false, error: '通關密語不正確，請重新輸入。', code: 'UNAUTHORIZED' });
    }

    if (action === 'all') {
      return jsonResponse(getAllData());
    }

    if (action === 'photo') {
      return jsonResponse(getAuthorizedPhoto(params.id));
    }

    return jsonResponse({ ok: false, error: '未知的查詢指令：' + action });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const body = JSON.parse(raw);

    if (!verifyPasscode(body.token)) {
      return jsonResponse({ ok: false, error: '通關密語不正確，無法寫入資料。', code: 'UNAUTHORIZED' });
    }

    const action = body.action || '';
    const payload = body.payload || {};

    if (!lock.tryLock(15000)) {
      return jsonResponse({ ok: false, error: '目前有其他同學同時編輯中，請稍候 2 秒再試。' });
    }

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
        result = addTask(payload);
        break;
      case 'updateTask':
        result = updateTask(payload);
        break;
      case 'updateSettings':
        result = updateSettings(payload);
        break;
      default:
        result = { ok: false, error: '不支援的操作：' + action };
    }

    return jsonResponse(result);
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    try { lock.releaseLock(); } catch (_) {}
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

  // 2. Classmates
  const classmates = readTable(ss.getSheetByName(SHEETS.CLASSMATES), function(r) {
    return {
      id: String(r[0] || '').trim(),
      name: String(r[1] || '').trim(),
      phone8: String(r[2] || '').trim(),
      phone7: String(r[3] || '').trim(),
      address: String(r[4] || '').trim(),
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
      driveUrl: String(r[6] || '').trim(),
      likes: Number(r[7]) || 0,
      comments: comments,
      uploadedAt: String(r[9] || '').trim(),
      note: String(r[10] || '').trim()
    };
  });

  // 6. Files
  const files = readTable(ss.getSheetByName(SHEETS.FILES), function(r) {
    return {
      id: String(r[0] || '').trim(),
      name: String(r[1] || '').trim(),
      category: String(r[2] || '其他資料').trim(),
      description: String(r[3] || '').trim(),
      uploader: String(r[4] || '').trim(),
      fileId: String(r[5] || '').trim(),
      driveUrl: String(r[6] || '').trim(),
      uploadedAt: String(r[7] || '').trim()
    };
  });

  // 7. Tasks
  const tasks = readTable(ss.getSheetByName(SHEETS.TASKS), function(r) {
    return {
      id: String(r[0] || '').trim(),
      phase: String(r[1] || '階段一：尋人').trim(),
      title: String(r[2] || '').trim(),
      owner: String(r[3] || '').trim(),
      dueDate: String(r[4] || '').trim(),
      status: String(r[5] || '未開始').trim(),
      note: String(r[6] || '').trim()
    };
  });

  return {
    ok: true,
    syncedAt: formatNow(),
    driveUploadFolderUrl: CONFIG.UPLOAD_FOLDER_ID ? ('https://drive.google.com/drive/folders/' + CONFIG.UPLOAD_FOLDER_ID) : '',
    driveMemoryFolderUrl: CONFIG.MEMORY_FOLDER_ID ? ('https://drive.google.com/drive/folders/' + CONFIG.MEMORY_FOLDER_ID) : '',
    sheetUrl: ss.getUrl(),
    settings: settings,
    classmates: classmates,
    restaurants: restaurants,
    dates: dates,
    memories: memories,
    files: files,
    tasks: tasks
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
  const fileSheet = ss.getSheetByName(SHEETS.FILES);
  if (fileSheet && fileSheet.getLastRow() >= 2) {
    fileSheet.getRange(2, 6, fileSheet.getLastRow() - 1, 1).getValues().forEach(function(r) {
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

function updateClassmate(p) {
  const sheet = getSpreadsheet().getSheetByName(SHEETS.CLASSMATES);
  const row = findRowById(sheet, p.id);
  if (row < 0) return { ok: false, error: '找不到同學編號：' + p.id };

  const cur = sheet.getRange(row, 1, 1, 11).getValues()[0];
  const updated = [
    cur[0],
    p.name !== undefined ? String(p.name).trim() : cur[1],
    p.phone8 !== undefined ? String(p.phone8).trim() : cur[2],
    p.phone7 !== undefined ? String(p.phone7).trim() : cur[3],
    p.address !== undefined ? String(p.address).trim() : cur[4],
    p.status !== undefined ? String(p.status).trim() : cur[5],
    p.contact !== undefined ? String(p.contact).trim() : cur[6],
    p.owner !== undefined ? String(p.owner).trim() : cur[7],
    String(p.updatedBy || '同學').trim(),
    p.note !== undefined ? String(p.note).trim() : cur[9],
    formatNow()
  ];
  sheet.getRange(row, 1, 1, 11).setValues([updated]);
  return { ok: true, id: cur[0], updatedAt: updated[10] };
}

function addClassmate(p) {
  const sheet = getSpreadsheet().getSheetByName(SHEETS.CLASSMATES);
  const id = nextCode(sheet, 'C');
  const now = formatNow();
  sheet.appendRow([
    id,
    String(p.name || '').trim(),
    String(p.phone8 || '').trim(),
    String(p.phone7 || '').trim(),
    String(p.address || '').trim(),
    String(p.status || '未聯繫').trim(),
    String(p.contact || '').trim(),
    String(p.owner || '').trim(),
    String(p.updatedBy || '同學').trim(),
    String(p.note || '').trim(),
    now
  ]);
  return { ok: true, id: id, updatedAt: now };
}

function resolveGoogleMapsMeta(rawUrl, fallbackName, fallbackArea) {
  let name = String(fallbackName || '').trim();
  let area = String(fallbackArea || '').trim();
  let cuisine = '';
  let highlights = '';
  let photo = '';
  let finalUrl = String(rawUrl || '').trim();

  if (!finalUrl || !/^https?:\/\//i.test(finalUrl)) {
    return { name: name || '推薦餐廳', area: area, cuisine: cuisine, highlights: highlights, photo: photo, url: finalUrl };
  }

  try {
    // 1. 展開 Google Maps 短網址（maps.app.goo.gl / goo.gl/maps，最多追蹤 3 次跳轉）
    for (let hop = 0; hop < 3; hop++) {
      if (!/maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\//i.test(finalUrl)) break;
      const r0 = UrlFetchApp.fetch(finalUrl, {
        followRedirects: false,
        muteHttpExceptions: true,
        headers: { 'Accept-Language': 'zh-TW,zh;q=0.9' }
      });
      const hdrs = r0.getHeaders() || {};
      const loc = hdrs['Location'] || hdrs['location'];
      if (!loc) break;
      finalUrl = String(loc).trim();
    }

    // 2. 從展開後的 /maps/place/<名稱>/ 或 ?q=<名稱> 擷取精確店名
    const pm = finalUrl.match(/\/maps\/place\/([^/@?]+)/i) || finalUrl.match(/[?&](?:q|query)=([^&]+)/i);
    if (pm && pm[1]) {
      const decoded = decodeURIComponent(pm[1].replace(/\+/g, ' ')).trim();
      if (decoded && !/^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(decoded) && (!name || name === 'Google Maps 推薦餐廳')) {
        name = decoded;
      }
    }

    // 3. 用 Apps Script 內建 Google Maps 服務反查精確中文地址（免 API Key）
    if (!area) {
      const pinMatch = finalUrl.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) || finalUrl.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
      if (pinMatch) {
        try {
          const geo = Maps.newGeocoder().setLanguage('zh-TW').reverseGeocode(parseFloat(pinMatch[1]), parseFloat(pinMatch[2]));
          if (geo && geo.status === 'OK' && geo.results && geo.results.length > 0) {
            area = String(geo.results[0].formatted_address || '').replace(/^台灣/, '').trim();
          }
        } catch (_) {}
      }
    }

    // 4. 額外嘗試讀取 og:title / og:description / og:image（餐廳實景圖）
    try {
      const resp = UrlFetchApp.fetch(finalUrl, {
        followRedirects: true,
        muteHttpExceptions: true,
        headers: {
          'User-Agent': 'facebookexternalhit/1.1',
          'Accept-Language': 'zh-TW,zh;q=0.9'
        }
      });
      const html = resp.getContentText('UTF-8') || '';
      const ogTitle = (html.match(/<meta[^>]+(?:property|itemprop)="og:title"[^>]+content="([^"]+)"/i) ||
                       html.match(/<meta[^>]+content="([^"]+)"[^>]+(?:property|itemprop)="og:title"/i) || [])[1] || '';
      const ogDesc = (html.match(/<meta[^>]+(?:property|itemprop)="og:description"[^>]+content="([^"]+)"/i) ||
                      html.match(/<meta[^>]+content="([^"]+)"[^>]+(?:property|itemprop)="og:description"/i) || [])[1] || '';
      const ogImg = (html.match(/<meta[^>]+(?:property|itemprop)="og:image"[^>]+content="([^"]+)"/i) ||
                     html.match(/<meta[^>]+content="([^"]+)"[^>]+(?:property|itemprop)="og:image"/i) || [])[1] || '';

      if (ogTitle && ogTitle !== 'Google Maps' && ogTitle !== 'Google 地圖') {
        const cleanTitle = ogTitle.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');
        const parts = cleanTitle.split(/\s*[·・]\s*/);
        if (parts[0] && (!name || name === 'Google Maps 推薦餐廳')) name = parts[0].trim();
        if (parts.length > 1 && !area) area = parts.slice(1).join(' ').trim();
      }
      if (ogDesc && !/Find local businesses|尋找本地商家/i.test(ogDesc)) {
        cuisine = ogDesc.replace(/&amp;/g, '&').replace(/&#39;/g, "'").trim();
        if (/自助餐|buffet|吃到飽/i.test(cuisine)) highlights = '吃到飽';
      }
      if (ogImg && !/staticmap/i.test(ogImg)) {
        photo = ogImg.replace(/&amp;/g, '&').trim();
      }
    } catch (_) {}
  } catch (_) {}

  return {
    name: name || 'Google Maps 推薦餐廳',
    area: area,
    cuisine: cuisine,
    highlights: highlights,
    photo: photo,
    url: String(rawUrl || finalUrl).trim()
  };
}

function addRestaurant(p) {
  const sheet = getSpreadsheet().getSheetByName(SHEETS.RESTAURANTS);
  const id = nextCode(sheet, 'R');
  const recommender = String(p.recommender || '同學').trim();
  const initialVoters = recommender ? [recommender] : [];
  const meta = resolveGoogleMapsMeta(p.url, p.name, p.area);

  sheet.appendRow([
    id,
    meta.name,
    meta.area || String(p.area || '').trim(),
    meta.cuisine || String(p.cuisine || '').trim(),
    String(p.budget || '').trim(),
    String(p.transit || meta.highlights || '').trim(),
    meta.url,
    recommender,
    String(p.reason || '').trim(),
    initialVoters.length,
    initialVoters.join(', '),
    String(p.photo || meta.photo || '').trim()
  ]);
  return { ok: true, id: id, resolved: meta };
}

function voteRestaurant(p) {
  const sheet = getSpreadsheet().getSheetByName(SHEETS.RESTAURANTS);
  const row = findRowById(sheet, p.id);
  if (row < 0) return { ok: false, error: '找不到餐廳編號：' + p.id };

  const voter = String(p.voter || '').trim();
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
  const proposer = String(p.proposer || '同學').trim();
  const yesList = proposer ? [proposer] : [];
  sheet.appendRow([
    id,
    String(p.date || '').trim(),
    String(p.slot || '中午 12:00').trim(),
    String(p.note || '').trim(),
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

  const voter = String(p.voter || '').trim();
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
  const folder = DriveApp.getFolderById(CONFIG.MEMORY_FOLDER_ID);
  const mimeType = String(p.mimeType || 'image/jpeg');
  const safeName = (String(p.fileName || ('memory_' + Date.now() + '.jpg'))).replace(/[\\/:*?"<>|]/g, '_');
  const bytes = Utilities.base64Decode(p.base64Data);
  const blob = Utilities.newBlob(bytes, mimeType, safeName);
  const file = folder.createFile(blob);

  const sheet = getSpreadsheet().getSheetByName(SHEETS.MEMORIES);
  const id = nextCode(sheet, 'M');
  const now = formatNow();
  const driveUrl = file.getUrl();
  const fileId = file.getId();

  sheet.appendRow([
    id,
    String(p.title || '未命名回憶').trim(),
    String(p.era || '國小時期').trim(),
    String(p.story || '').trim(),
    String(p.uploader || '同學').trim(),
    fileId,
    driveUrl,
    1,
    '[]',
    now,
    String(p.note || '').trim()
  ]);

  return { ok: true, id: id, fileId: fileId, driveUrl: driveUrl, uploadedAt: now };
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

  const text = String(p.text || '').trim();
  if (!text) return { ok: false, error: '請輸入留言內容。' };

  let comments = [];
  try {
    const parsed = JSON.parse(String(sheet.getRange(row, 9).getValue() || '[]'));
    if (Array.isArray(parsed)) comments = parsed;
  } catch (_) {}

  const entry = {
    author: String(p.author || '同學').trim(),
    text: text,
    time: formatNow()
  };
  comments.push(entry);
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

  const uploader = normalizeNameGs(sheet.getRange(row, 5).getValue());
  const fileId = String(sheet.getRange(row, 6).getValue() || '').trim();

  // 讀取「進度總覽」設定中的「總召集人」名單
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

  const isAdmin = admins.some(function(a) {
    return a === actor || (actor.length >= 2 && a.indexOf(actor) >= 0) || (a.length >= 2 && actor.indexOf(a) >= 0);
  });
  const isUploader = uploader && (
    uploader === actor ||
    (actor.length >= 2 && uploader.indexOf(actor) >= 0) ||
    (uploader.length >= 2 && actor.indexOf(uploader) >= 0)
  );

  if (!isAdmin && !isUploader) {
    return { ok: false, error: '只有總召集人或照片上傳者可以刪除這張照片。' };
  }

  sheet.deleteRow(row);
  if (fileId) {
    try { DriveApp.getFileById(fileId).setTrashed(true); } catch (_) {}
  }
  return { ok: true, id: p.id };
}

function uploadFile(p) {
  if (!p.base64Data) return { ok: false, error: '請選擇要上傳的檔案。' };
  const folder = DriveApp.getFolderById(CONFIG.UPLOAD_FOLDER_ID);
  const mimeType = String(p.mimeType || 'application/octet-stream');
  const safeName = String(p.fileName || ('file_' + Date.now())).replace(/[\\/:*?"<>|]/g, '_');
  const bytes = Utilities.base64Decode(p.base64Data);
  const blob = Utilities.newBlob(bytes, mimeType, safeName);
  const file = folder.createFile(blob);

  const sheet = getSpreadsheet().getSheetByName(SHEETS.FILES);
  const id = nextCode(sheet, 'F');
  const now = formatNow();
  const driveUrl = file.getUrl();
  const fileId = file.getId();

  sheet.appendRow([
    id,
    safeName,
    String(p.category || '其他資料').trim(),
    String(p.description || '').trim(),
    String(p.uploader || '同學').trim(),
    fileId,
    driveUrl,
    now
  ]);

  return { ok: true, id: id, fileId: fileId, driveUrl: driveUrl, uploadedAt: now };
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
