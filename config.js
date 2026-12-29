/**
 * 小學同學會協作中心 — 公開前端設定檔
 * ⚠️ 注意：此檔案會託管在 GitHub Pages 上，請勿在此填寫任何同學個資或通關密語！
 */
window.REUNION_CONFIG = {
  // 部署完 Google Apps Script 網頁應用程式後，將「網頁應用程式網址 (/exec)」貼在這裡：
  // 範例：'https://script.google.com/macros/s/AKfycbxxxxxxxxxxxxxxxx/exec'
  DEFAULT_API_URL: 'https://script.google.com/macros/s/AKfycbwSOBHP1EVAK0geIKnRqNVB_fUZRWYb37s2gw_JygKUAABMuMS7kMn0w6nLqpO3gahi/exec',

  // 網站預設標題（連線 Google 試算表後，會自動以「進度總覽」中的活動標題覆蓋）
  APP_TITLE: '信班小學同學會｜全員集結協作中心',
  APP_SUBTITLE: '目標：湊齊當年信班每一位同學，一起重溫童年時光！',

  // 圖片上傳壓縮參數（確保手機高畫質照片快速上傳至 Google 雲端硬碟）
  IMAGE_MAX_DIM: 1600,
  IMAGE_QUALITY: 0.84,
  MAX_DOC_MB: 8
};
