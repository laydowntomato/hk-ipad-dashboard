/* ==========================================================================
   香港家居資訊與九巴 30X 實時班次顯示板 - 設定檔 (config.js)
   相容 iPad mini 2 (iOS 12.5.7 / Safari 12)
   ========================================================================== */

window.DASHBOARD_CONFIG = {
  bus: {
    // 九巴路線與班次類型
    route: '30X',
    serviceType: '1',

    // 目的地關鍵字（用於自動辨識往黃埔方向）
    destKeyword: '黃埔',

    // 已透過九巴開放數據 API 核實：
    // 30X 往黃埔花園方向（bound: "O"）第 9 站為「荃灣橫窩仔街」（正對楊屋道橫龍街口），
    // 其 16 位 stop_id 為 "7F8529494720703C"。
    // （註：對面馬路「荃灣橫龍街」E090C46182471309 為往荃威花園方向 I）
    //
    // 如將 stopId 或 direction 留空 ''，網頁啟動時會自動查詢九巴 API 並寫入 localStorage 快取。
    direction: 'O',
    stopId: '7F8529494720703C',

    // 自動查站時按順序比對的站名關鍵字（優先找「橫龍街」，找不到時自動對應同路口的「橫窩仔街」）
    stopKeywords: ['橫龍街', '橫窩仔街'],

    // 畫面顯示文字
    displayStopName: '橫龍街',
    officialStopName: '荃灣橫窩仔街',
    displayDestName: '黃埔花園',

    // 顯示最多幾班車（主畫面 1 班 + 下方 2 班）
    maxDepartures: 3,

    // 剩餘分鐘數小於或等於此值時，以高亮色提示準備出門
    soonThresholdMinutes: 5,

    // 更新頻率（毫秒）：日間 30 秒，深夜 01:30–05:30 放慢至 5 分鐘
    refreshNormalMs: 30000,
    refreshLateNightMs: 300000,
    lateNightStart: '01:30',
    lateNightEnd: '05:30'
  },

  weather: {
    // 氣溫測站優先順序：先精確比對「荃灣可觀」，再後備任何含「荃灣」的分區，最後「香港天文台」
    preferredStations: ['荃灣可觀', '荃灣', '香港天文台'],

    // 分區雨量提示（只於過去一小時錄得降雨 > 0mm 時顯示）
    rainfallDistrict: '荃灣',

    // 九天預報顯示日數（預設顯示未來 7 天，配合 1024x768 單頁高度精簡排版）
    forecastDays: 7,

    // 天氣更新頻率：15 分鐘（毫秒）
    refreshMs: 900000
  },

  almanac: {
    // 啟用傳統農曆、干支、節氣、沖煞與通勝「宜／忌」（100% 本機離線計算）
    enabled: true,

    // 「宜」與「忌」各自最多顯示項目數（配合 1024x768 單行清晰閱讀）
    maxYiItems: 7,
    maxJiItems: 7
  },

  nightMode: {
    // 自動夜間調暗時段（香港時間 24 小時制）
    autoStart: '23:30',
    autoEnd: '06:30',

    // 夜間調暗遮罩透明度（0.0 至 0.85，數值越大畫面越暗）
    dimOpacity: 0.58
  },

  system: {
    // 每日自動重載時間（香港時間），防止舊版 Safari 長時間運行出現記憶體洩漏
    dailyReloadTime: '04:00',

    // 單一 API 請求逾時時間（毫秒）
    apiTimeoutMs: 12000,

    // localStorage 鍵名
    stopCacheKey: 'hk_dash_kmb_stop_cache_v1',
    nightPrefKey: 'hk_dash_night_pref_v1',
    reloadGuardKey: 'hk_dash_last_reload_date_v1'
  }
};
