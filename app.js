/* ==========================================================================
   香港家居資訊與九巴 30X 實時班次顯示板 - 主程式 (app.js)
   嚴格相容 iPad mini 2 (iOS 12.5.7 / Safari 12)
   - 純 ES5 / 安全原生 JS 語法
   - 不使用 ?.、??、replaceAll、Array.at、Object.fromEntries、Promise.allSettled
   - 使用標準 XMLHttpRequest 搭配原生 timeout，避免連線掛起與記憶體洩漏
   - 所有日期解析均使用正則拆解，避免 Safari 12 出現 Invalid Date / NaN
   ========================================================================== */

(function () {
  'use strict';

  var CFG = window.DASHBOARD_CONFIG || {};
  var BUS_CFG = CFG.bus || {};
  var WX_CFG = CFG.weather || {};
  var ALMANAC_CFG = CFG.almanac || {};
  var NIGHT_CFG = CFG.nightMode || {};
  var SYS_CFG = CFG.system || {};

  var WEEKDAYS_TC = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  var HKT_OFFSET_MS = 8 * 60 * 60 * 1000;
  var BOOT_TIME_MS = Date.now();

  var state = {
    // 巴士站定位資訊
    busStopId: BUS_CFG.stopId || '',
    busDirection: BUS_CFG.direction || '',
    busOfficialStopName: BUS_CFG.officialStopName || '',
    busDestName: BUS_CFG.displayDestName || '黃埔花園',

    // 上次成功資料（斷線保護用）
    lastBusData: null,
    lastBusSuccessMs: null,
    lastWeatherSuccessMs: null,
    busError: false,
    weatherError: false,
    isRefreshing: false,

    // 計時器參考
    busTimerId: null,
    weatherTimerId: null,

    // 夜間模式設定: 'auto' | 'on' | 'off'
    nightPref: 'auto',
    nightActive: false,

    // 記錄上次圖片 URL、倒數區間及農曆日期，避免重覆重繪
    currentWxIconCode: null,
    lastCountdownRenderSec: -1,
    lastAlmanacDateKey: ''
  };

  /* ------------------------------------------------------------------------
     DOM 快捷輔助函式
     ------------------------------------------------------------------------ */
  function $(id) {
    return document.getElementById(id);
  }

  function pad2(num) {
    return num < 10 ? '0' + num : '' + num;
  }

  function trimStr(val) {
    if (typeof val !== 'string') {
      return '';
    }
    return val.replace(/^\s+|\s+$/g, '');
  }

  /* ------------------------------------------------------------------------
     安全 localStorage 讀寫（防 Safari 無痕模式拋出例外）
     ------------------------------------------------------------------------ */
  function storageGet(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }

  function storageSet(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch (e) {
      // 忽略配額或無痕模式錯誤
    }
  }

  /* ------------------------------------------------------------------------
     安全日期與香港時間 (UTC+8) 處理（絕不直接將含空格字串傳入 new Date()）
     ------------------------------------------------------------------------ */
  function parseIsoTimestamp(str) {
    if (!str || typeof str !== 'string') {
      return null;
    }
    var cleaned = trimStr(str);
    var re = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?)?(Z|([+-])(\d{2}):?(\d{2}))?$/;
    var m = re.exec(cleaned);
    if (!m) {
      return null;
    }

    var year = parseInt(m[1], 10);
    var month = parseInt(m[2], 10) - 1;
    var day = parseInt(m[3], 10);
    var hour = m[4] ? parseInt(m[4], 10) : 0;
    var minute = m[5] ? parseInt(m[5], 10) : 0;
    var second = m[6] ? parseInt(m[6], 10) : 0;

    var utcMs = Date.UTC(year, month, day, hour, minute, second);
    if (isNaN(utcMs)) {
      return null;
    }

    // 處理時區偏移：若無標示則視為香港時間 (+08:00)
    if (m[7] === 'Z') {
      return utcMs;
    }
    if (m[8] && m[9] && m[10]) {
      var sign = m[8] === '+' ? 1 : -1;
      var tzH = parseInt(m[9], 10);
      var tzM = parseInt(m[10], 10);
      var offsetMs = sign * (tzH * 60 + tzM) * 60 * 1000;
      return utcMs - offsetMs;
    }

    return utcMs - HKT_OFFSET_MS;
  }

  function parseCompactDate(yyyymmdd) {
    if (!yyyymmdd || typeof yyyymmdd !== 'string') {
      return null;
    }
    var m = /^(\d{4})(\d{2})(\d{2})$/.exec(trimStr(yyyymmdd));
    if (!m) {
      return null;
    }
    return {
      year: parseInt(m[1], 10),
      month: parseInt(m[2], 10),
      day: parseInt(m[3], 10)
    };
  }

  function getHKTParts(epochMs) {
    var safeMs = typeof epochMs === 'number' && !isNaN(epochMs) ? epochMs : Date.now();
    var d = new Date(safeMs + HKT_OFFSET_MS);
    var year = d.getUTCFullYear();
    var month = d.getUTCMonth() + 1;
    var day = d.getUTCDate();
    var hour = d.getUTCHours();
    var minute = d.getUTCMinutes();
    var second = d.getUTCSeconds();

    return {
      year: year,
      month: month,
      day: day,
      weekday: d.getUTCDay(),
      hour: hour,
      minute: minute,
      second: second,
      totalMinutes: hour * 60 + minute,
      dateKey: year + '-' + pad2(month) + '-' + pad2(day)
    };
  }

  function formatHHMM(epochMs) {
    if (typeof epochMs !== 'number' || isNaN(epochMs)) {
      return '--:--';
    }
    var p = getHKTParts(epochMs);
    return pad2(p.hour) + ':' + pad2(p.minute);
  }

  function formatHHMMSS(epochMs) {
    if (typeof epochMs !== 'number' || isNaN(epochMs)) {
      return '--:--:--';
    }
    var p = getHKTParts(epochMs);
    return pad2(p.hour) + ':' + pad2(p.minute) + ':' + pad2(p.second);
  }

  function parseHHMMToMinutes(str, fallbackMinutes) {
    if (!str || typeof str !== 'string') {
      return fallbackMinutes;
    }
    var m = /^(\d{1,2}):(\d{2})$/.exec(trimStr(str));
    if (!m) {
      return fallbackMinutes;
    }
    return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  }

  function isTimeInRange(nowMinutes, startMinutes, endMinutes) {
    if (startMinutes <= endMinutes) {
      return nowMinutes >= startMinutes && nowMinutes < endMinutes;
    }
    // 跨午夜時段，例如 23:30 至 06:30
    return nowMinutes >= startMinutes || nowMinutes < endMinutes;
  }

  /* ------------------------------------------------------------------------
     相容 iOS 12 Safari 的安全 JSON 請求（XMLHttpRequest + timeout）
     ------------------------------------------------------------------------ */
  function appendCacheBuster(url) {
    var sep = url.indexOf('?') === -1 ? '?' : '&';
    return url + sep + '_t=' + Date.now();
  }

  function requestJSON(url, timeoutMs, bustCache) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      var finished = false;
      var ms = timeoutMs || SYS_CFG.apiTimeoutMs || 12000;
      var reqUrl = bustCache ? appendCacheBuster(url) : url;

      function done(err, data) {
        if (finished) {
          return;
        }
        finished = true;
        if (err) {
          reject(err);
        } else {
          resolve(data);
        }
      }

      try {
        xhr.open('GET', reqUrl, true);
        xhr.timeout = ms;
        xhr.onreadystatechange = function () {
          if (xhr.readyState !== 4) {
            return;
          }
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              var parsed = JSON.parse(xhr.responseText);
              done(null, parsed);
            } catch (parseErr) {
              done(new Error('JSON parse failed'));
            }
          } else {
            done(new Error('HTTP ' + xhr.status));
          }
        };
        xhr.onerror = function () {
          done(new Error('Network error'));
        };
        xhr.ontimeout = function () {
          done(new Error('Request timeout'));
        };
        xhr.send();
      } catch (e) {
        done(e);
      }
    });
  }

  /* ------------------------------------------------------------------------
     時鐘、夜間模式與每日 04:00 防洩漏自動重載
     ------------------------------------------------------------------------ */
  function applyNightMode(hkt) {
    var startMin = parseHHMMToMinutes(NIGHT_CFG.autoStart, 23 * 60 + 30);
    var endMin = parseHHMMToMinutes(NIGHT_CFG.autoEnd, 6 * 60 + 30);
    var shouldDim = false;

    if (state.nightPref === 'on') {
      shouldDim = true;
    } else if (state.nightPref === 'off') {
      shouldDim = false;
    } else {
      shouldDim = isTimeInRange(hkt.totalMinutes, startMin, endMin);
    }

    var dimmer = $('night-dimmer');
    var pill = $('night-status-pill');
    var btn = $('btn-night');

    if (state.nightActive !== shouldDim) {
      state.nightActive = shouldDim;
      if (dimmer) {
        var opacityVal = typeof NIGHT_CFG.dimOpacity === 'number' ? NIGHT_CFG.dimOpacity : 0.58;
        dimmer.style.opacity = shouldDim ? String(opacityVal) : '0';
      }
      if (shouldDim) {
        document.body.className = 'is-night';
      } else {
        document.body.className = '';
      }
    }

    if (pill) {
      pill.className = shouldDim ? 'mode-pill' : 'mode-pill is-hidden';
    }

    if (btn) {
      if (state.nightPref === 'auto') {
        btn.textContent = shouldDim ? '夜間：自動(開)' : '夜間：自動';
        btn.className = shouldDim ? 'ctrl-btn is-active' : 'ctrl-btn';
      } else if (state.nightPref === 'on') {
        btn.textContent = '夜間：手動開';
        btn.className = 'ctrl-btn is-active';
      } else {
        btn.textContent = '夜間：手動關';
        btn.className = 'ctrl-btn';
      }
    }
  }

  function checkDailyReload(hkt) {
    // 啟動後首 90 秒不執行重載，避免在 04:00 當分鐘重複重新整理
    if (Date.now() - BOOT_TIME_MS < 90000) {
      return;
    }
    var reloadMin = parseHHMMToMinutes(SYS_CFG.dailyReloadTime, 4 * 60);
    if (hkt.totalMinutes === reloadMin) {
      var guardKey = SYS_CFG.reloadGuardKey || 'hk_dash_last_reload_date_v1';
      var lastDate = storageGet(guardKey);
      if (lastDate !== hkt.dateKey) {
        storageSet(guardKey, hkt.dateKey);
        window.location.reload();
      }
    }
  }

  /* ------------------------------------------------------------------------
     傳統農曆、干支、節氣、沖煞與通勝「宜／忌」（100% 本機計算 + 香港繁體轉換）
     ------------------------------------------------------------------------ */
  var S2HK_CHAR_MAP = {
    '节': '節', '万': '萬', '圣': '聖', '梁': '樑', '东': '東', '习': '習',
    '艺': '藝', '会': '會', '亲': '親', '坟': '墳', '门': '門', '饰': '飾',
    '墙': '牆', '儿': '兒', '学': '學', '殓': '殮', '国': '國', '残': '殘',
    '货': '貨', '财': '財', '动': '動', '劳': '勞', '渔': '漁', '寿': '壽',
    '帐': '帳', '启': '啟', '钻': '鑽', '庆': '慶', '诞': '誕', '坏': '壞',
    '绘': '繪', '处': '處', '妇': '婦', '机': '機', '满': '滿', '涂': '塗',
    '党': '黨', '军': '軍', '开': '開', '仓': '倉', '厕': '廁', '归': '歸',
    '宁': '寧', '惊': '驚', '蛰': '蟄', '执': '執', '扫': '掃', '挂': '掛',
    '师': '師', '马': '馬', '斋': '齋', '断': '斷', '蚁': '蟻', '无': '無',
    '种': '種', '树': '樹', '医': '醫', '费': '費', '权': '權', '养': '養',
    '猪': '豬', '发': '髮', '猎': '獵', '盖': '蓋', '竖': '豎', '筑': '築',
    '纳': '納', '经': '經', '络': '絡', '结': '結', '网': '網', '产': '產',
    '腊': '臘', '丧': '喪', '补': '補', '订': '訂', '词': '詞', '讼': '訟',
    '诸': '諸', '谢': '謝', '谷': '穀', '进': '進', '庙': '廟', '桥': '橋',
    '车': '車', '阳': '陽', '针': '針', '闭': '閉', '问': '問', '闰': '閏',
    '雇': '僱', '佣': '傭', '馀': '餘', '鸡': '雞', '龙': '龍', '头': '頭'
  };

  function toTraditionalHK(str) {
    if (!str || typeof str !== 'string') {
      return '';
    }
    var out = '';
    for (var i = 0; i < str.length; i++) {
      var ch = str.charAt(i);
      out += S2HK_CHAR_MAP[ch] ? S2HK_CHAR_MAP[ch] : ch;
    }
    return out;
  }

  function formatAlmanacList(arr, maxCount) {
    if (!arr || !arr.length) {
      return '無';
    }
    var limit = maxCount && maxCount > 0 ? maxCount : 7;
    var list = [];
    for (var i = 0; i < arr.length && list.length < limit; i++) {
      var item = toTraditionalHK(trimStr(arr[i]));
      if (item) {
        list.push(item);
      }
    }
    return list.length > 0 ? list.join('・') : '無';
  }

  function renderLunarAlmanac(hkt) {
    if (state.lastAlmanacDateKey === hkt.dateKey) {
      return;
    }

    var almanacBox = $('almanac-box');
    var lunarDateEl = $('lunar-date');
    var lunarMetaEl = $('lunar-meta');
    var jieqiEl = $('lunar-jieqi-pill');
    var yiEl = $('almanac-yi');
    var jiEl = $('almanac-ji');

    if (ALMANAC_CFG.enabled === false || typeof window.Solar === 'undefined') {
      if (almanacBox) almanacBox.className = 'almanac-box is-hidden';
      if (lunarMetaEl) lunarMetaEl.className = 'lunar-meta is-hidden';
      if (lunarDateEl) lunarDateEl.textContent = '';
      if (jieqiEl) jieqiEl.className = 'jieqi-pill is-hidden';
      state.lastAlmanacDateKey = hkt.dateKey;
      return;
    }

    try {
      var solar = window.Solar.fromYmd(hkt.year, hkt.month, hkt.day);
      var lunar = solar.getLunar();

      var yearGz = toTraditionalHK(lunar.getYearInGanZhi());
      var zodiac = toTraditionalHK(lunar.getYearShengXiao());
      var monthCn = toTraditionalHK(lunar.getMonthInChinese());
      var dayCn = toTraditionalHK(lunar.getDayInChinese());
      var monthGz = toTraditionalHK(lunar.getMonthInGanZhi());
      var dayGz = toTraditionalHK(lunar.getDayInGanZhi());
      var chongZodiac = toTraditionalHK(lunar.getDayChongShengXiao());
      var shaDir = toTraditionalHK(lunar.getDaySha());
      var zhiXing = toTraditionalHK(lunar.getZhiXing());

      // 農曆月日
      if (lunarDateEl) {
        lunarDateEl.textContent = '農曆' + monthCn + '月' + dayCn;
      }

      // 傳統節日或廿四節氣徽章
      if (jieqiEl) {
        var fests = lunar.getFestivals ? lunar.getFestivals() : [];
        var todayJq = lunar.getJieQi ? toTraditionalHK(lunar.getJieQi()) : '';
        var badgeText = '';

        if (fests && fests.length > 0) {
          badgeText = toTraditionalHK(fests[0]);
        } else if (todayJq) {
          badgeText = '節氣：' + todayJq;
        } else if (lunar.getNextJieQi) {
          var nextJq = lunar.getNextJieQi();
          if (nextJq && nextJq.getName && nextJq.getSolar) {
            var jqSolar = nextJq.getSolar();
            badgeText = toTraditionalHK(nextJq.getName()) + ' ' + jqSolar.getMonth() + '/' + jqSolar.getDay();
          }
        }

        if (badgeText) {
          jieqiEl.textContent = badgeText;
          jieqiEl.className = 'jieqi-pill';
        } else {
          jieqiEl.className = 'jieqi-pill is-hidden';
        }
      }

      // 干支紀年、建除十二神及沖煞
      if (lunarMetaEl) {
        var metaParts = [
          yearGz + zodiac + '年・' + monthGz + '月・' + dayGz + '日',
          zhiXing ? (zhiXing + '日') : '',
          (chongZodiac && shaDir) ? ('沖' + chongZodiac + '煞' + shaDir) : ''
        ];
        var cleanMeta = [];
        for (var m = 0; m < metaParts.length; m++) {
          if (metaParts[m]) {
            cleanMeta.push(metaParts[m]);
          }
        }
        lunarMetaEl.textContent = cleanMeta.join('　');
        lunarMetaEl.className = 'lunar-meta';
      }

      // 通勝「宜」與「忌」
      var maxYi = typeof ALMANAC_CFG.maxYiItems === 'number' ? ALMANAC_CFG.maxYiItems : 7;
      var maxJi = typeof ALMANAC_CFG.maxJiItems === 'number' ? ALMANAC_CFG.maxJiItems : 7;
      if (yiEl) {
        yiEl.textContent = formatAlmanacList(lunar.getDayYi(), maxYi);
      }
      if (jiEl) {
        jiEl.textContent = formatAlmanacList(lunar.getDayJi(), maxJi);
      }
      if (almanacBox) {
        almanacBox.className = 'almanac-box';
      }

      state.lastAlmanacDateKey = hkt.dateKey;
    } catch (e) {
      if (almanacBox) almanacBox.className = 'almanac-box is-hidden';
    }
  }

  function tickClock() {
    var nowMs = Date.now();
    var hkt = getHKTParts(nowMs);

    var hmEl = $('clock-hm');
    var secEl = $('clock-sec');
    var dateEl = $('clock-date');

    if (hmEl) {
      hmEl.textContent = pad2(hkt.hour) + ':' + pad2(hkt.minute);
    }
    if (secEl) {
      secEl.textContent = ':' + pad2(hkt.second);
    }
    if (dateEl) {
      dateEl.textContent = hkt.year + '年' + hkt.month + '月' + hkt.day + '日 ' + WEEKDAYS_TC[hkt.weekday];
    }

    renderLunarAlmanac(hkt);
    applyNightMode(hkt);
    checkDailyReload(hkt);

    // 每 10 秒以現有 ETA 重新計算一次剩餘分鐘，確保分鐘倒數與過站切換準確
    var bucket10s = Math.floor(nowMs / 10000);
    if (state.lastBusData && bucket10s !== state.lastCountdownRenderSec) {
      state.lastCountdownRenderSec = bucket10s;
      renderBusDepartures(state.lastBusData);
    }
  }

  /* ------------------------------------------------------------------------
     底部狀態列更新
     ------------------------------------------------------------------------ */
  function updateStatusBar() {
    var busTimeEl = $('status-bus-time');
    var wxTimeEl = $('status-weather-time');
    var errEl = $('status-error');
    var livePill = $('bus-live-pill');

    if (busTimeEl) {
      busTimeEl.textContent = '九巴更新：' + (state.lastBusSuccessMs ? formatHHMMSS(state.lastBusSuccessMs) : '--:--:--');
    }
    if (wxTimeEl) {
      wxTimeEl.textContent = '天氣更新：' + (state.lastWeatherSuccessMs ? formatHHMM(state.lastWeatherSuccessMs) : '--:--');
    }

    if (errEl) {
      if (state.busError && state.weatherError) {
        errEl.textContent = '更新失敗（保留上次紀錄）';
        errEl.className = 'status-error';
      } else if (state.busError) {
        errEl.textContent = '九巴更新失敗';
        errEl.className = 'status-error';
      } else if (state.weatherError) {
        errEl.textContent = '天氣更新失敗';
        errEl.className = 'status-error';
      } else {
        errEl.textContent = '';
        errEl.className = 'status-error is-hidden';
      }
    }

    if (livePill) {
      if (state.busError) {
        livePill.textContent = '更新失敗';
        livePill.className = 'live-pill is-stale';
      } else if (isBusLateNightNow()) {
        livePill.textContent = '深夜省電 (5分鐘)';
        livePill.className = 'live-pill is-late';
      } else {
        livePill.textContent = '實時更新 (30秒)';
        livePill.className = 'live-pill';
      }
    }
  }

  /* ------------------------------------------------------------------------
     香港天文台天氣模組 (HKO Open Data API)
     ------------------------------------------------------------------------ */
  function getWeatherShortLabel(code) {
    var c = parseInt(code, 10);
    if (c === 50) return '晴';
    if (c === 51 || c === 52) return '晴雲';
    if (c === 53 || c === 54) return '驟雨';
    if (c === 60 || c === 61) return '多雲';
    if (c === 62 || c === 63 || c === 64) return '有雨';
    if (c === 65) return '雷暴';
    if (c >= 70 && c <= 77) return '夜間';
    if (c === 80) return '大風';
    if (c === 81) return '乾燥';
    if (c === 82) return '潮濕';
    if (c === 83 || c === 84 || c === 85) return '有霧';
    if (c === 90 || c === 91) return '酷熱';
    if (c === 92 || c === 93) return '寒冷';
    return '天氣';
  }

  function getHkoIconUrl(code) {
    return 'https://www.hko.gov.hk/images/HKOWxIconOutline/pic' + code + '.png';
  }

  function pickTemperatureStation(tempData) {
    if (!tempData || !tempData.length) {
      return null;
    }
    var prefs = WX_CFG.preferredStations && WX_CFG.preferredStations.length
      ? WX_CFG.preferredStations
      : ['荃灣可觀', '荃灣', '香港天文台'];

    var i, j, item, kw;

    // 依優先次序：先精確比對，再比對包含關鍵字
    for (i = 0; i < prefs.length; i++) {
      kw = prefs[i];
      for (j = 0; j < tempData.length; j++) {
        item = tempData[j];
        if (item && item.place === kw) {
          return item;
        }
      }
      for (j = 0; j < tempData.length; j++) {
        item = tempData[j];
        if (item && typeof item.place === 'string' && item.place.indexOf(kw) !== -1) {
          return item;
        }
      }
    }

    return tempData[0];
  }

  function collectStringList(raw) {
    var list = [];
    if (!raw) {
      return list;
    }
    if (typeof raw === 'string') {
      var s = trimStr(raw);
      if (s) {
        list.push(s);
      }
    } else if (Object.prototype.toString.call(raw) === '[object Array]') {
      for (var i = 0; i < raw.length; i++) {
        if (typeof raw[i] === 'string') {
          var item = trimStr(raw[i]);
          if (item) {
            list.push(item);
          }
        }
      }
    }
    return list;
  }

  function renderCurrentWeather(data) {
    if (!data) {
      return;
    }

    // 1. 氣溫
    var tempList = data.temperature && data.temperature.data ? data.temperature.data : [];
    var picked = pickTemperatureStation(tempList);
    if (picked && typeof picked.value === 'number' && !isNaN(picked.value)) {
      $('weather-temp').textContent = picked.value + '°';
      $('weather-station').textContent = picked.place || '香港';
    }

    // 2. 濕度與分區降雨提示（只在有雨時顯示）
    var humList = data.humidity && data.humidity.data ? data.humidity.data : [];
    if (humList.length > 0 && humList[0] && typeof humList[0].value === 'number') {
      $('weather-humidity').textContent = '濕度 ' + humList[0].value + '%';
    }

    var rainEl = $('weather-rain');
    if (rainEl) {
      var rainList = data.rainfall && data.rainfall.data ? data.rainfall.data : [];
      var targetDist = WX_CFG.rainfallDistrict || '荃灣';
      var rainVal = 0;
      for (var r = 0; r < rainList.length; r++) {
        if (rainList[r] && rainList[r].place && rainList[r].place.indexOf(targetDist) !== -1) {
          if (typeof rainList[r].max === 'number' && !isNaN(rainList[r].max)) {
            rainVal = rainList[r].max;
          }
          break;
        }
      }
      if (rainVal > 0) {
        rainEl.textContent = targetDist + '雨量 ' + rainVal + 'mm';
        rainEl.className = 'weather-rain';
      } else {
        rainEl.textContent = '';
        rainEl.className = 'weather-rain is-hidden';
      }
    }

    // 3. 天氣圖示
    var iconArr = data.icon;
    var iconCode = iconArr && iconArr.length > 0 ? iconArr[0] : null;
    if (iconCode && iconCode !== state.currentWxIconCode) {
      state.currentWxIconCode = iconCode;
      var imgEl = $('weather-icon-img');
      var fbEl = $('weather-icon-fallback');
      if (imgEl && fbEl) {
        fbEl.textContent = getWeatherShortLabel(iconCode);
        imgEl.onload = function () {
          imgEl.className = 'weather-icon-img';
          fbEl.className = 'weather-icon-fallback is-hidden';
        };
        imgEl.onerror = function () {
          imgEl.className = 'weather-icon-img is-hidden';
          fbEl.className = 'weather-icon-fallback';
        };
        imgEl.src = getHkoIconUrl(iconCode);
      }
    }

    // 4. 生效警告、熱帶氣旋訊息與特別天氣提示
    var warnings = collectStringList(data.warningMessage);
    var tcMsgs = collectStringList(data.tcmessage);
    for (var i = 0; i < tcMsgs.length; i++) {
      warnings.push(tcMsgs[i]);
    }
    var tips = collectStringList(data.specialWxTips);

    var warnBox = $('warning-box');
    var warnBadge = $('warning-badge');
    var warnText = $('warning-text');

    if (warnBox && warnBadge && warnText) {
      if (warnings.length > 0) {
        warnBox.className = 'warning-box is-active';
        warnBadge.textContent = warnings.length > 1 ? ('生效警告(' + warnings.length + ')') : '生效警告';
        if (warnings.length === 1) {
          warnText.textContent = warnings[0];
        } else {
          // 多項警告時精簡列出每項核心句首，避免第 2 項被裁切
          var conciseList = [];
          for (var w = 0; w < warnings.length; w++) {
            var part = warnings[w].split('。')[0];
            conciseList.push(part || warnings[w]);
          }
          warnText.textContent = conciseList.join('；');
        }
      } else if (tips.length > 0) {
        warnBox.className = 'warning-box is-tip';
        warnBadge.textContent = '特別提示';
        warnText.textContent = tips[0];
      } else {
        warnBox.className = 'warning-box is-calm';
        warnBadge.textContent = '天氣正常';
        warnText.textContent = '現時沒有生效天氣警告';
      }
    }

    // 記錄更新時間
    var updateMs = parseIsoTimestamp(data.updateTime);
    state.lastWeatherSuccessMs = updateMs || Date.now();
  }

  function shortenForecastText(text) {
    if (!text || typeof text !== 'string') {
      return '';
    }
    var cleaned = trimStr(text);
    var idx = cleaned.indexOf('。');
    if (idx > 0 && idx <= 18) {
      return cleaned.slice(0, idx);
    }
    return cleaned;
  }

  function shortenWeek(weekStr) {
    if (!weekStr || typeof weekStr !== 'string') {
      return '';
    }
    return weekStr.replace('星期', '週');
  }

  function renderForecast(data) {
    if (!data || !data.weatherForecast || !data.weatherForecast.length) {
      return;
    }

    var container = $('forecast-list');
    if (!container) {
      return;
    }

    var maxDays = WX_CFG.forecastDays || 7;
    var items = data.weatherForecast;
    var count = items.length < maxDays ? items.length : maxDays;
    var frag = document.createDocumentFragment();

    for (var i = 0; i < count; i++) {
      var fc = items[i];
      if (!fc) {
        continue;
      }

      var row = document.createElement('div');
      row.className = 'forecast-row';

      // 星期 + 日期
      var dayDiv = document.createElement('div');
      dayDiv.className = 'fc-day';

      var weekSpan = document.createElement('span');
      weekSpan.className = 'fc-week';
      weekSpan.textContent = shortenWeek(fc.week || '');

      var dateSpan = document.createElement('span');
      dateSpan.className = 'fc-date';
      var parsedDate = parseCompactDate(fc.forecastDate);
      dateSpan.textContent = parsedDate ? (parsedDate.month + '/' + parsedDate.day) : '';

      dayDiv.appendChild(weekSpan);
      dayDiv.appendChild(dateSpan);
      row.appendChild(dayDiv);

      // 圖示
      if (fc.ForecastIcon) {
        var iconImg = document.createElement('img');
        iconImg.className = 'fc-icon';
        iconImg.alt = '';
        iconImg.src = getHkoIconUrl(fc.ForecastIcon);
        iconImg.onerror = (function (el) {
          return function () {
            el.style.visibility = 'hidden';
          };
        })(iconImg);
        row.appendChild(iconImg);
      }

      // 天氣概況
      var descDiv = document.createElement('div');
      descDiv.className = 'fc-desc';
      descDiv.textContent = shortenForecastText(fc.forecastWeather || '');
      row.appendChild(descDiv);

      // 最低／最高溫
      var tempDiv = document.createElement('div');
      tempDiv.className = 'fc-temps';

      var minVal = fc.forecastMintemp && typeof fc.forecastMintemp.value === 'number'
        ? fc.forecastMintemp.value + '°'
        : '--';
      var maxVal = fc.forecastMaxtemp && typeof fc.forecastMaxtemp.value === 'number'
        ? fc.forecastMaxtemp.value + '°'
        : '--';

      var minSpan = document.createElement('span');
      minSpan.className = 'fc-min';
      minSpan.textContent = minVal;

      var slashSpan = document.createElement('span');
      slashSpan.className = 'fc-slash';
      slashSpan.textContent = '/';

      var maxSpan = document.createElement('span');
      maxSpan.className = 'fc-max';
      maxSpan.textContent = maxVal;

      tempDiv.appendChild(minSpan);
      tempDiv.appendChild(slashSpan);
      tempDiv.appendChild(maxSpan);
      row.appendChild(tempDiv);

      frag.appendChild(row);
    }

    container.innerHTML = '';
    container.appendChild(frag);
  }

  function fetchWeather() {
    var rhrUrl = 'https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=rhrread&lang=tc';
    var fndUrl = 'https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=fnd&lang=tc';

    var rhrOk = false;
    var fndOk = false;

    var p1 = requestJSON(rhrUrl, null, true).then(function (data) {
      renderCurrentWeather(data);
      rhrOk = true;
    }, function () {
      rhrOk = false;
    });

    var p2 = requestJSON(fndUrl, null, true).then(function (data) {
      renderForecast(data);
      fndOk = true;
    }, function () {
      fndOk = false;
    });

    return Promise.all([p1, p2]).then(function () {
      state.weatherError = !(rhrOk && fndOk);
      if (rhrOk && !state.lastWeatherSuccessMs) {
        state.lastWeatherSuccessMs = Date.now();
      }
      if (!rhrOk && !state.lastWeatherSuccessMs) {
        var warnText = $('warning-text');
        if (warnText) {
          warnText.textContent = '無法連接天文台，稍後自動重試';
        }
      }
      if (!fndOk) {
        var fcList = $('forecast-list');
        if (fcList && fcList.getElementsByClassName('forecast-row').length === 0) {
          fcList.innerHTML = '<div class="forecast-placeholder">無法載入天氣預報，稍後自動重試</div>';
        }
      }
      updateStatusBar();
    });
  }

  /* ------------------------------------------------------------------------
     九巴 30X 自動查站與快取後備機制 (KMB Open Data API v1)
     ------------------------------------------------------------------------ */
  function readCachedBusStop() {
    var raw = storageGet(SYS_CFG.stopCacheKey || 'hk_dash_kmb_stop_cache_v1');
    if (!raw) {
      return null;
    }
    try {
      var obj = JSON.parse(raw);
      if (
        obj &&
        obj.stopId &&
        obj.direction &&
        obj.route === (BUS_CFG.route || '30X') &&
        String(obj.serviceType) === String(BUS_CFG.serviceType || '1') &&
        obj.destKeyword === (BUS_CFG.destKeyword || '黃埔')
      ) {
        return obj;
      }
    } catch (e) {
      return null;
    }
    return null;
  }

  function saveCachedBusStop(info) {
    try {
      storageSet(SYS_CFG.stopCacheKey || 'hk_dash_kmb_stop_cache_v1', JSON.stringify(info));
    } catch (e) {
      // 忽略
    }
  }

  // 分批查詢站點詳細資料，避免舊裝置同時開啟過多連線
  function fetchStopsInBatches(stopIds, batchSize) {
    var results = [];
    var index = 0;
    var size = batchSize || 4;

    function runNextBatch() {
      if (index >= stopIds.length) {
        return Promise.resolve(results);
      }
      var slice = stopIds.slice(index, index + size);
      index += size;

      var promises = [];
      for (var i = 0; i < slice.length; i++) {
        (function (sid) {
          var url = 'https://data.etabus.gov.hk/v1/transport/kmb/stop/' + encodeURIComponent(sid);
          var p = requestJSON(url).then(function (res) {
            return res && res.data ? res.data : null;
          }, function () {
            return null;
          });
          promises.push(p);
        })(slice[i]);
      }

      return Promise.all(promises).then(function (batchData) {
        for (var j = 0; j < batchData.length; j++) {
          if (batchData[j]) {
            results.push(batchData[j]);
          }
        }
        return runNextBatch();
      });
    }

    return runNextBatch();
  }

  function resolveBusStopIfNeeded() {
    if (state.busStopId && state.busDirection) {
      return Promise.resolve(true);
    }

    // 1. 先檢查 localStorage 快取
    var cached = readCachedBusStop();
    if (cached) {
      state.busStopId = cached.stopId;
      state.busDirection = cached.direction;
      state.busOfficialStopName = cached.stopName || state.busOfficialStopName;
      state.busDestName = cached.destName || state.busDestName;
      updateBusHeader();
      return Promise.resolve(true);
    }

    // 2. 透過 KMB API 自動定位方向與 stop_id
    var route = encodeURIComponent(BUS_CFG.route || '30X');
    var serviceType = encodeURIComponent(BUS_CFG.serviceType || '1');
    var destKw = BUS_CFG.destKeyword || '黃埔';
    var stopKeywords = BUS_CFG.stopKeywords && BUS_CFG.stopKeywords.length
      ? BUS_CFG.stopKeywords
      : ['橫龍街', '橫窩仔街'];

    var noteEl = $('bus-1-note');
    if (noteEl) {
      noteEl.textContent = '首次啟動：正在自動查詢九巴 30X 站點編號...';
    }

    var outUrl = 'https://data.etabus.gov.hk/v1/transport/kmb/route/' + route + '/outbound/' + serviceType;
    var inUrl = 'https://data.etabus.gov.hk/v1/transport/kmb/route/' + route + '/inbound/' + serviceType;

    var outPromise = requestJSON(outUrl).then(function (r) { return r && r.data ? r.data : null; }, function () { return null; });
    var inPromise = requestJSON(inUrl).then(function (r) { return r && r.data ? r.data : null; }, function () { return null; });

    return Promise.all([outPromise, inPromise]).then(function (routes) {
      var chosen = null;
      var boundWord = '';

      if (routes[0] && typeof routes[0].dest_tc === 'string' && routes[0].dest_tc.indexOf(destKw) !== -1) {
        chosen = routes[0];
        boundWord = 'outbound';
      } else if (routes[1] && typeof routes[1].dest_tc === 'string' && routes[1].dest_tc.indexOf(destKw) !== -1) {
        chosen = routes[1];
        boundWord = 'inbound';
      }

      if (!chosen) {
        throw new Error('Cannot resolve KMB route direction');
      }

      var dirCode = chosen.bound || (boundWord === 'outbound' ? 'O' : 'I');
      var destTc = chosen.dest_tc || BUS_CFG.displayDestName || '黃埔花園';
      var rsUrl = 'https://data.etabus.gov.hk/v1/transport/kmb/route-stop/' + route + '/' + boundWord + '/' + serviceType;

      return requestJSON(rsUrl).then(function (rsRes) {
        var list = rsRes && rsRes.data ? rsRes.data : [];
        var stopIds = [];
        for (var i = 0; i < list.length; i++) {
          if (list[i] && list[i].stop) {
            stopIds.push(list[i].stop);
          }
        }

        return fetchStopsInBatches(stopIds, 4).then(function (stops) {
          var matched = null;
          var k, s;
          for (k = 0; k < stopKeywords.length && !matched; k++) {
            for (s = 0; s < stops.length; s++) {
              if (stops[s] && typeof stops[s].name_tc === 'string' && stops[s].name_tc.indexOf(stopKeywords[k]) !== -1) {
                matched = stops[s];
                break;
              }
            }
          }

          if (!matched || !matched.stop) {
            throw new Error('Cannot resolve KMB stop_id');
          }

          state.busStopId = matched.stop;
          state.busDirection = dirCode;
          state.busOfficialStopName = matched.name_tc || '';
          state.busDestName = destTc;

          saveCachedBusStop({
            route: BUS_CFG.route || '30X',
            serviceType: String(BUS_CFG.serviceType || '1'),
            destKeyword: destKw,
            stopId: state.busStopId,
            direction: state.busDirection,
            stopName: state.busOfficialStopName,
            destName: state.busDestName,
            cachedAt: Date.now()
          });

          updateBusHeader();
          return true;
        });
      });
    });
  }

  function updateBusHeader() {
    var routeEl = $('bus-route-badge');
    var stopEl = $('bus-stop-name');
    var officialEl = $('bus-official-stop');
    var destEl = $('bus-dest-name');

    if (routeEl) {
      routeEl.textContent = BUS_CFG.route || '30X';
    }
    if (stopEl) {
      stopEl.textContent = BUS_CFG.displayStopName || '橫龍街';
    }
    if (officialEl) {
      var offName = state.busOfficialStopName;
      if (offName && offName !== (BUS_CFG.displayStopName || '')) {
        officialEl.textContent = offName + '站';
        officialEl.className = 'bus-official-stop';
      } else {
        officialEl.className = 'bus-official-stop is-hidden';
      }
    }
    if (destEl) {
      destEl.textContent = state.busDestName || BUS_CFG.displayDestName || '黃埔花園';
    }
  }

  /* ------------------------------------------------------------------------
     九巴 30X 實時班次渲染
     ------------------------------------------------------------------------ */
  function getRemarkClass(rmkText, hasEta, isCompact) {
    var base = isCompact ? 'rmk-pill is-compact' : 'rmk-pill';
    if (!hasEta) {
      return base + ' is-scheduled';
    }
    if (rmkText === '實時班次') {
      return base + ' is-live';
    }
    if (rmkText.indexOf('尾班') !== -1 || rmkText.indexOf('暫停') !== -1) {
      return base + ' is-warning';
    }
    return base + ' is-scheduled';
  }

  function isBusDataStale(nowMs) {
    if (!state.busError || !state.lastBusSuccessMs) {
      return false;
    }
    return (nowMs - state.lastBusSuccessMs) > 120000;
  }

  function getShortEmptyHeadline(rawRmk, isExpired) {
    if (isExpired) {
      return '班次已過';
    }
    if (rawRmk && (rawRmk.indexOf('尾班') !== -1 || rawRmk.indexOf('最後班次') !== -1)) {
      return '已過尾班';
    }
    if (rawRmk && rawRmk.indexOf('暫停') !== -1) {
      return '暫停服務';
    }
    return '暫無班次';
  }

  function analyzeEtaItem(item, nowMs) {
    if (!item) {
      return {
        hasEta: false,
        isExpired: false,
        diffMin: null,
        isArriving: false,
        isSoon: false,
        etaText: '--:--',
        rmkText: '暫無班次',
        emptyHeadline: '暫無班次',
        emptyDetail: '可能已過服務時間或暫停服務'
      };
    }

    var rawRmk = trimStr(item.rmk_tc || '');
    var etaMs = parseIsoTimestamp(item.eta);

    if (etaMs === null) {
      return {
        hasEta: false,
        isExpired: false,
        diffMin: null,
        isArriving: false,
        isSoon: false,
        etaText: '--:--',
        rmkText: rawRmk || '暫無班次',
        emptyHeadline: getShortEmptyHeadline(rawRmk, false),
        emptyDetail: rawRmk || '可能已過服務時間或暫停服務'
      };
    }

    var diffMs = etaMs - nowMs;
    // 超過 90 秒前的舊班次視為已過站，絕不誤報「即將抵達」
    if (diffMs < -90000) {
      return {
        hasEta: false,
        isExpired: true,
        diffMin: null,
        isArriving: false,
        isSoon: false,
        etaText: formatHHMM(etaMs),
        rmkText: '已過站',
        emptyHeadline: '班次已過',
        emptyDetail: '正等待九巴更新最新班次資料'
      };
    }

    var diffMin = Math.floor(diffMs / 60000);
    var soonLimit = typeof BUS_CFG.soonThresholdMinutes === 'number' ? BUS_CFG.soonThresholdMinutes : 5;
    var isArriving = diffMin < 1;
    var isSoon = !isArriving && diffMin <= soonLimit;

    return {
      hasEta: true,
      isExpired: false,
      diffMin: diffMin < 0 ? 0 : diffMin,
      isArriving: isArriving,
      isSoon: isSoon,
      etaText: formatHHMM(etaMs),
      rmkText: rawRmk || '實時班次',
      emptyHeadline: '',
      emptyDetail: ''
    };
  }

  function renderBusDepartures(items) {
    var nowMs = Date.now();
    var list = items || [];
    var stale = isBusDataStale(nowMs);
    var staleMins = state.lastBusSuccessMs ? Math.floor((nowMs - state.lastBusSuccessMs) / 60000) : 0;

    // 若清單內有尚未過期的後續班次，自動略過已過站 (>90s) 的舊首班
    var activeList = [];
    for (var i = 0; i < list.length; i++) {
      var candidate = analyzeEtaItem(list[i], nowMs);
      if (candidate.isExpired) {
        continue;
      }
      activeList.push(list[i]);
    }
    var displayList = activeList.length > 0 ? activeList : list;

    // 第 1 班（主視覺 Hero）
    var first = analyzeEtaItem(displayList.length > 0 ? displayList[0] : null, nowMs);
    var heroEl = $('bus-hero');
    var numEl = $('bus-1-num');
    var unitEl = $('bus-1-unit');
    var etaEl = $('bus-1-eta');
    var rmkEl = $('bus-1-rmk');
    var alertEl = $('bus-1-alert');
    var noteEl = $('bus-1-note');

    if (heroEl && numEl && unitEl && etaEl && rmkEl && alertEl && noteEl) {
      if (!first.hasEta) {
        heroEl.className = stale ? 'bus-hero is-empty is-stale' : 'bus-hero is-empty';
        numEl.className = 'hero-num is-text-mode';
        numEl.textContent = first.emptyHeadline;
        unitEl.className = 'hero-unit is-hidden';
        etaEl.textContent = first.etaText;
        rmkEl.textContent = first.isExpired ? '等待更新' : '目前無預報';
        rmkEl.className = getRemarkClass('', false, false);
        if (stale) {
          alertEl.textContent = '資料過期 (' + staleMins + '分鐘前)';
          alertEl.className = 'alert-pill is-stale';
          noteEl.textContent = '連線中斷，保留上次紀錄並自動重試中';
        } else {
          alertEl.className = 'alert-pill is-hidden';
          noteEl.textContent = first.emptyDetail;
        }
      } else if (stale) {
        // 斷線且資料已過期超過 2 分鐘：保留數字但抑制綠／黃出門高亮，避免誤導
        heroEl.className = 'bus-hero is-stale';
        if (first.isArriving) {
          numEl.className = 'hero-num is-text-mode';
          numEl.textContent = '即將抵達';
          unitEl.className = 'hero-unit is-hidden';
        } else {
          numEl.className = 'hero-num';
          numEl.textContent = String(first.diffMin);
          unitEl.className = 'hero-unit';
          unitEl.textContent = '分鐘';
        }
        etaEl.textContent = first.etaText;
        rmkEl.textContent = first.rmkText;
        rmkEl.className = getRemarkClass(first.rmkText, true, false);
        alertEl.textContent = '資料過期 (' + staleMins + '分鐘前)';
        alertEl.className = 'alert-pill is-stale';
        noteEl.textContent = '九巴連線異常，以下為上次更新紀錄';
      } else if (first.isArriving) {
        heroEl.className = 'bus-hero is-arriving';
        numEl.className = 'hero-num is-text-mode';
        numEl.textContent = '即將抵達';
        unitEl.className = 'hero-unit is-hidden';
        etaEl.textContent = first.etaText;
        rmkEl.textContent = first.rmkText;
        rmkEl.className = getRemarkClass(first.rmkText, true, false);
        alertEl.textContent = '快將埋站';
        alertEl.className = 'alert-pill is-arriving';
        noteEl.textContent = '請立即出門前往巴士站';
      } else {
        heroEl.className = first.isSoon ? 'bus-hero is-soon' : 'bus-hero';
        numEl.className = 'hero-num';
        numEl.textContent = String(first.diffMin);
        unitEl.className = 'hero-unit';
        unitEl.textContent = '分鐘';
        etaEl.textContent = first.etaText;
        rmkEl.textContent = first.rmkText;
        rmkEl.className = getRemarkClass(first.rmkText, true, false);

        if (first.isSoon) {
          alertEl.textContent = '準備出門';
          alertEl.className = 'alert-pill is-soon';
          noteEl.textContent = '5 分鐘內到站，可以準備出發';
        } else {
          alertEl.className = 'alert-pill is-hidden';
          noteEl.textContent = first.rmkText === '實時班次' ? '衛星實時追蹤中' : '按時間表開出班次';
        }
      }
    }

    // 第 2 班與第 3 班
    var idx;
    for (idx = 2; idx <= 3; idx++) {
      var info = analyzeEtaItem(displayList.length >= idx ? displayList[idx - 1] : null, nowMs);
      var cdEl = $('bus-' + idx + '-countdown');
      var timeEl = $('bus-' + idx + '-eta');
      var badgeEl = $('bus-' + idx + '-rmk');

      if (!cdEl || !timeEl || !badgeEl) {
        continue;
      }

      if (!info.hasEta) {
        cdEl.textContent = info.emptyHeadline;
        cdEl.className = 'upcoming-countdown is-empty';
        timeEl.textContent = info.etaText;
        badgeEl.textContent = info.isExpired ? '已過站' : '無班次';
        badgeEl.className = getRemarkClass('', false, true);
      } else if (info.isArriving) {
        cdEl.textContent = '即將抵達';
        cdEl.className = stale ? 'upcoming-countdown' : 'upcoming-countdown is-arriving';
        timeEl.textContent = info.etaText;
        badgeEl.textContent = info.rmkText;
        badgeEl.className = getRemarkClass(info.rmkText, true, true);
      } else {
        cdEl.textContent = info.diffMin + ' 分鐘';
        cdEl.className = (!stale && info.isSoon) ? 'upcoming-countdown is-soon' : 'upcoming-countdown';
        timeEl.textContent = info.etaText;
        badgeEl.textContent = info.rmkText;
        badgeEl.className = getRemarkClass(info.rmkText, true, true);
      }
    }
  }

  function fetchBusEta() {
    var route = encodeURIComponent(BUS_CFG.route || '30X');
    var serviceType = encodeURIComponent(BUS_CFG.serviceType || '1');
    var maxCount = BUS_CFG.maxDepartures || 3;

    return resolveBusStopIfNeeded().then(function () {
      var url = 'https://data.etabus.gov.hk/v1/transport/kmb/eta/' +
        encodeURIComponent(state.busStopId) + '/' + route + '/' + serviceType;
      // 必須加上 _t 防快取參數，避開九巴 API 回傳 Cache-Control: max-age=300 導致 Safari 12 讀到舊班次
      return requestJSON(url, null, true);
    }).then(function (res) {
      var rawList = res && res.data && Object.prototype.toString.call(res.data) === '[object Array]'
        ? res.data
        : [];

      // 嚴格過濾符合目標方向 (dir) 之班次
      var filtered = [];
      for (var i = 0; i < rawList.length; i++) {
        var row = rawList[i];
        if (!row) {
          continue;
        }
        if (state.busDirection && row.dir !== state.busDirection) {
          continue;
        }
        filtered.push(row);
      }

      // 按 eta_seq 由小至大排序
      filtered.sort(function (a, b) {
        var seqA = typeof a.eta_seq === 'number' ? a.eta_seq : 99;
        var seqB = typeof b.eta_seq === 'number' ? b.eta_seq : 99;
        return seqA - seqB;
      });

      var sliced = filtered.slice(0, maxCount);
      state.lastBusData = sliced;
      state.lastBusSuccessMs = Date.now();
      state.busError = false;

      renderBusDepartures(sliced);
      updateStatusBar();
    }, function () {
      // 斷線保護：保留上次成功畫面，僅在狀態列提示更新失敗
      state.busError = true;
      if (state.lastBusData) {
        renderBusDepartures(state.lastBusData);
      } else {
        var noteEl = $('bus-1-note');
        if (noteEl) {
          noteEl.textContent = '無法連接九巴伺服器，稍後自動重試';
        }
      }
      updateStatusBar();
    });
  }

  /* ------------------------------------------------------------------------
     分級排程控制
     ------------------------------------------------------------------------ */
  function isBusLateNightNow() {
    var hkt = getHKTParts(Date.now());
    var startMin = parseHHMMToMinutes(BUS_CFG.lateNightStart, 1 * 60 + 30);
    var endMin = parseHHMMToMinutes(BUS_CFG.lateNightEnd, 5 * 60 + 30);
    return isTimeInRange(hkt.totalMinutes, startMin, endMin);
  }

  function scheduleNextBusFetch() {
    if (state.busTimerId) {
      clearTimeout(state.busTimerId);
      state.busTimerId = null;
    }
    var delay = isBusLateNightNow()
      ? (BUS_CFG.refreshLateNightMs || 300000)
      : (BUS_CFG.refreshNormalMs || 30000);

    state.busTimerId = setTimeout(function () {
      fetchBusEta().then(scheduleNextBusFetch, scheduleNextBusFetch);
    }, delay);
  }

  function scheduleNextWeatherFetch() {
    if (state.weatherTimerId) {
      clearTimeout(state.weatherTimerId);
      state.weatherTimerId = null;
    }
    var delay = WX_CFG.refreshMs || 900000;
    state.weatherTimerId = setTimeout(function () {
      fetchWeather().then(scheduleNextWeatherFetch, scheduleNextWeatherFetch);
    }, delay);
  }

  /* ------------------------------------------------------------------------
     使用者操作事件（手動刷新、夜間模式切換、喚醒自動補刷新）
     ------------------------------------------------------------------------ */
  function handleManualRefresh() {
    if (state.isRefreshing) {
      return;
    }
    state.isRefreshing = true;

    var btn = $('btn-refresh');
    if (btn) {
      btn.textContent = '更新中...';
    }

    var finish = function () {
      state.isRefreshing = false;
      if (btn) {
        btn.textContent = '立即刷新';
      }
      scheduleNextBusFetch();
      scheduleNextWeatherFetch();
    };

    Promise.all([fetchBusEta(), fetchWeather()]).then(finish, finish);
  }

  function handleForegroundResume() {
    if (document.hidden) {
      return;
    }
    var nowMs = Date.now();
    tickClock();

    // iPad 從休眠或背景切回前景時，若資料已超過 20 秒／10 分鐘即刻補抓最新資料
    if (!state.lastBusSuccessMs || (nowMs - state.lastBusSuccessMs) > 20000) {
      fetchBusEta().then(scheduleNextBusFetch, scheduleNextBusFetch);
    }
    if (!state.lastWeatherSuccessMs || (nowMs - state.lastWeatherSuccessMs) > 600000) {
      fetchWeather().then(scheduleNextWeatherFetch, scheduleNextWeatherFetch);
    }
  }

  function handleToggleNightMode() {
    if (state.nightPref === 'auto') {
      state.nightPref = state.nightActive ? 'off' : 'on';
    } else if (state.nightPref === 'on') {
      state.nightPref = 'off';
    } else {
      state.nightPref = 'auto';
    }
    storageSet(SYS_CFG.nightPrefKey || 'hk_dash_night_pref_v1', state.nightPref);
    applyNightMode(getHKTParts(Date.now()));
  }

  function supportsPassiveEvents() {
    var supported = false;
    try {
      var opts = Object.defineProperty({}, 'passive', {
        get: function () {
          supported = true;
          return true;
        }
      });
      window.addEventListener('testpassive', null, opts);
      window.removeEventListener('testpassive', null, opts);
    } catch (e) {
      supported = false;
    }
    return supported;
  }

  function bindEvents() {
    var refreshBtn = $('btn-refresh');
    var nightBtn = $('btn-night');

    if (refreshBtn) {
      refreshBtn.addEventListener('click', handleManualRefresh, false);
    }
    if (nightBtn) {
      nightBtn.addEventListener('click', handleToggleNightMode, false);
    }

    document.addEventListener('visibilitychange', handleForegroundResume, false);
    window.addEventListener('pageshow', handleForegroundResume, false);
    window.addEventListener('focus', handleForegroundResume, false);

    // 禁止滑動回彈（相容 Safari 12 passive 規範，不干擾按鈕點擊）
    var touchOpts = supportsPassiveEvents() ? { passive: false } : false;
    document.addEventListener('touchmove', function (e) {
      if (e && typeof e.preventDefault === 'function') {
        e.preventDefault();
      }
    }, touchOpts);
  }

  /* ------------------------------------------------------------------------
     初始化啟動
     ------------------------------------------------------------------------ */
  function init() {
    var savedNight = storageGet(SYS_CFG.nightPrefKey || 'hk_dash_night_pref_v1');
    if (savedNight === 'auto' || savedNight === 'on' || savedNight === 'off') {
      state.nightPref = savedNight;
    }

    updateBusHeader();
    bindEvents();

    // 1. 時鐘立即啟動並每秒更新
    tickClock();
    setInterval(tickClock, 1000);

    // 2. 立即載入九巴 30X 與天文台天氣，完成後按分級間隔排程
    fetchBusEta().then(scheduleNextBusFetch, scheduleNextBusFetch);
    fetchWeather().then(scheduleNextWeatherFetch, scheduleNextWeatherFetch);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, false);
  } else {
    init();
  }
})();
