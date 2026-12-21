/*
 * Vektor CCTV — Плагин видеонаблюдения для Lampa TV (Strict ES5)
 * Поддержка: Hikvision DVR / NVR (живые каналы + архив с диска регистратора) и IP-камеры
 * Платформы: Android TV, Samsung Tizen 4+, LG WebOS 4+, Браузер
 * Автообновление: загружается через lampa.js (GitHub Pages + jsDelivr CDN)
 */
(function () {
    'use strict';

    var PLUGIN_VERSION = '2.5.0';
    var PLUGIN_ID = 'vektor_lampa';

    function parseSemver(v) {
        var parts = String(v || '0.0.0').replace(/^v/i, '').split('.');
        return [
            parseInt(parts[0], 10) || 0,
            parseInt(parts[1], 10) || 0,
            parseInt(parts[2], 10) || 0
        ];
    }

    function compareSemver(a, b) {
        var pa = parseSemver(a);
        var pb = parseSemver(b);
        for (var i = 0; i < 3; i++) {
            if (pa[i] > pb[i]) return 1;
            if (pa[i] < pb[i]) return -1;
        }
        return 0;
    }

    // Intercept older cached version if a newer build is loaded by lampa.js
    if (window.__VEKTOR_ACTIVE_VERSION__) {
        var cmp = compareSemver(PLUGIN_VERSION, window.__VEKTOR_ACTIVE_VERSION__);
        if (cmp < 0 && !window.__VEKTOR_FORCE_RELOAD__) {
            return;
        }
        if (cmp === 0 && !window.__VEKTOR_FORCE_RELOAD__) {
            return;
        }
        if (typeof window.__VEKTOR_DESTROY__ === 'function') {
            try { window.__VEKTOR_DESTROY__(); } catch (e) {}
        }
    }

    window.__VEKTOR_FORCE_RELOAD__ = false;
    window.__VEKTOR_ACTIVE_VERSION__ = PLUGIN_VERSION;
    window.__VEKTOR_BOOT_SEQ__ = (window.__VEKTOR_BOOT_SEQ__ || 0) + 1;
    var MY_BOOT_SEQ = window.__VEKTOR_BOOT_SEQ__;

    var DEFAULT_BRIDGE_URL = String(window.__VEKTOR_DEFAULT_BRIDGE__ || '').replace(/\/+$/, '');

    var KEYS = {
        MODE: 'vektor_cctv_mode',
        BRIDGE: 'vektor_cctv_bridge_url',
        BRIDGE_KEY: 'vektor_cctv_bridge_key',
        HLS_PROC: 'vektor_cctv_hls_proc',
        QUALITY: 'vektor_cctv_quality',
        ASPECT_RATIO: 'vektor_cctv_aspect',
        DEINTERLACE: 'vektor_cctv_deinterlace',
        FILTER_MODE: 'vektor_cctv_filter_v2',
        GRID_COLS: 'vektor_cctv_grid_cols',
        PREVIEW_SEC: 'vektor_cctv_preview_mode_v2',
        PLAYER_MODE: 'vektor_cctv_player_mode',
        SCAN_SUBNET: 'vektor_cctv_scan_subnet',
        DEVICES: 'vektor_cctv_devices_v1'
    };

    var EZVIZ_REGIONS = {
        eu: { label: 'Европа (ieuopen.ezvizlife.com)', base: 'https://ieuopen.ezvizlife.com' },
        global: { label: 'Глобальный (open.ezvizlife.com)', base: 'https://open.ezvizlife.com' },
        sg: { label: 'Азия / Сингапур (isgpopen.ezvizlife.com)', base: 'https://isgpopen.ezvizlife.com' },
        us: { label: 'США (iusopen.ezvizlife.com)', base: 'https://iusopen.ezvizlife.com' },
        ru: { label: 'РФ / СНГ (iruopen.ezvizlife.com)', base: 'https://iruopen.ezvizlife.com' },
        cn: { label: 'Китай (open.ys7.com)', base: 'https://open.ys7.com' }
    };

    var runtimeState = {
        bridgeOnline: false,
        bridgeAuthRequired: false,
        bridgeAuthenticated: true,
        bridgeCheckedAt: 0,
        bridgeFfmpeg: false,
        bridgeDefaultProc: 'hd169',
        bridgeCameras: [],
        discoveredBridge: null,
        bridgeAutoScanDone: false,
        bridgeAutoScanRunning: false,
        deviceTokens: {},
        cloudTokens: {},
        digestChallenges: {},
        preferredStreamByCam: {},
        hiResParamDisabled: {},
        activeAborts: [],
        lastArchiveCamKey: '',
        lastArchiveDate: '',
        activeLiveCamKey: '',
        activeLiveCameras: [],
        homeActiveCount: 0,
        devicesDirty: false,
        booted: false,
        bootFallbackTimer: null,
        activeTimers: []
    };

    var ICON_CCTV = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8.5L14.5 4l3.5 7.5L5.5 16 2 8.5z"/><path d="M16.5 10.5l3.5-1.2 1.2 3-3.5 1.2"/><path d="M7.5 15.2V19a1.5 1.5 0 0 1-1.5 1.5H3"/></svg>';
    var ICON_PLAY = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
    var ICON_GRID = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>';
    var ICON_ARCHIVE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>';
    var ICON_SCAN = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><line x1="12" y1="12" x2="18.5" y2="5.5"/></svg>';
    var ICON_SETTINGS = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';

    // -------------------------------------------------------------------------
    // Utilities (Strict ES5 + HTML Escaping)
    // -------------------------------------------------------------------------

    function escHtml(val) {
        return String(val == null ? '' : val)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function pad2(n) {
        n = Math.floor(Number(n) || 0);
        return n < 10 ? '0' + n : String(n);
    }

    function formatLocalDateYmd(dateObj) {
        var d = dateObj || new Date();
        return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    }

    function formatDisplayDate(ymd) {
        if (!ymd || ymd.length < 10) return ymd || '';
        var today = formatLocalDateYmd(new Date());
        var yest = formatLocalDateYmd(new Date(Date.now() - 86400000));
        var parts = ymd.split('-');
        var shortStr = parts[2] + '.' + parts[1];
        if (ymd === today) return 'Сегодня (' + shortStr + ')';
        if (ymd === yest) return 'Вчера (' + shortStr + ')';
        return shortStr + '.' + parts[0];
    }

    function formatIsoToLocalHms(iso) {
        var d = new Date(iso);
        if (isNaN(d.getTime())) return '--:--:--';
        return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
    }

    function formatDuration(sec) {
        sec = Math.max(0, Math.round(Number(sec) || 0));
        var h = Math.floor(sec / 3600);
        var m = Math.floor((sec % 3600) / 60);
        var s = sec % 60;
        if (h > 0) return h + 'ч ' + pad2(m) + 'м';
        if (m > 0) return m + 'м ' + pad2(s) + 'с';
        return s + 'с';
    }

    function formatBytes(bytes) {
        bytes = Number(bytes) || 0;
        if (bytes <= 0) return '—';
        if (bytes >= 1073741824) return (bytes / 1073741824).toFixed(2) + ' ГБ';
        if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' МБ';
        return Math.round(bytes / 1024) + ' КБ';
    }

    function formatCompactUtc(dateObj) {
        return (
            dateObj.getUTCFullYear() +
            pad2(dateObj.getUTCMonth() + 1) +
            pad2(dateObj.getUTCDate()) +
            'T' +
            pad2(dateObj.getUTCHours()) +
            pad2(dateObj.getUTCMinutes()) +
            pad2(dateObj.getUTCSeconds()) +
            'Z'
        );
    }

    function encodeCred(v) {
        return encodeURIComponent(String(v || '')).replace(/[!'()*]/g, function (c) {
            return '%' + c.charCodeAt(0).toString(16).toUpperCase();
        });
    }

    function isValidPrivateIp(ip) {
        var parts = String(ip || '').trim().split('.');
        if (parts.length !== 4) return false;
        var nums = [];
        for (var i = 0; i < 4; i++) {
            if (!/^\d+$/.test(parts[i])) return false;
            var n = parseInt(parts[i], 10);
            if (n < 0 || n > 255) return false;
            nums.push(n);
        }
        if (nums[0] === 10) return true;
        if (nums[0] === 172 && nums[1] >= 16 && nums[1] <= 31) return true;
        if (nums[0] === 192 && nums[1] === 168) return true;
        return false;
    }

    function isValidHostOrIp(host) {
        var s = String(host || '').trim();
        if (!s || s.length > 180) return false;
        if (/^https?:\/\//i.test(s)) return false;
        if (/\s|[\/\\?#@]/.test(s)) return false;
        if (isValidPrivateIp(s)) return true;
        // Public IPv4
        var parts = s.split('.');
        if (parts.length === 4) {
            var allNum = true;
            for (var i = 0; i < 4; i++) {
                if (!/^\d+$/.test(parts[i])) { allNum = false; break; }
                var n = parseInt(parts[i], 10);
                if (n < 0 || n > 255) { allNum = false; break; }
            }
            if (allNum) return true;
        }
        // Domain / Hik-Connect DDNS (e.g. myhome.hik-connect.com, cam.ddns.net)
        return /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/.test(s);
    }

    function isSafeHttpUrl(u) {
        return /^https?:\/\/[^\s"'<>]+$/i.test(String(u || '').trim());
    }

    function notify(msg) {
        if (window.Lampa && Lampa.Noty && Lampa.Noty.show) {
            Lampa.Noty.show(String(msg || ''));
        }
    }

    // Real Lampa TV exposes spatial Navigator on window.Navigator (NOT Lampa.Navigator)
    function getSpatialNavigator() {
        if (window.Navigator && typeof window.Navigator.canmove === 'function') {
            return window.Navigator;
        }
        if (window.Lampa && window.Lampa.Navigator && typeof window.Lampa.Navigator.canmove === 'function') {
            return window.Lampa.Navigator;
        }
        return null;
    }

    function navCanMove(dir) {
        var nav = getSpatialNavigator();
        if (!nav) return false;
        try {
            return Boolean(nav.canmove(dir));
        } catch (e) {
            return false;
        }
    }

    function navMove(dir) {
        var nav = getSpatialNavigator();
        if (!nav || typeof nav.move !== 'function') return;
        try {
            nav.move(dir);
        } catch (e) {}
    }

    function safeScrollUpdate(scrollObj, el) {
        if (!scrollObj || typeof scrollObj.update !== 'function') return;
        try { scrollObj.update(el, true); } catch (e) {}
    }

    function createTvScrollHelper(scrollObj, rootEl) {
        var barTrack = $('<div class="vk-tv-scrollbar"><div class="vk-tv-scrollbar-thumb"></div></div>');
        var barThumb = barTrack.find('.vk-tv-scrollbar-thumb');
        var mountedBar = false;

        function ensureBar() {
            if (mountedBar) return;
            try {
                var host = scrollObj && scrollObj.render ? scrollObj.render() : null;
                if (host && host.length) {
                    host.append(barTrack);
                    mountedBar = true;
                }
            } catch (e) {}
        }

        function initMinus() {
            ensureBar();
            if (scrollObj && typeof scrollObj.minus === 'function') {
                try { scrollObj.minus(); } catch (e) {}
            }
        }

        function syncBar(focusedEl) {
            ensureBar();
            try {
                var rootNode = rootEl && rootEl[0] ? rootEl[0] : null;
                if (!rootNode) return;
                var totalH = rootNode.scrollHeight || rootNode.offsetHeight || 1;
                var viewH = window.innerHeight ? (window.innerHeight - 90) : 620;
                if (totalH <= viewH + 40) {
                    barTrack.hide();
                    return;
                }
                barTrack.show();
                var ratio = Math.max(0.12, Math.min(0.85, viewH / totalH));
                var thumbPct = ratio * 100;
                var posRatio = 0;
                var focusNode = focusedEl && focusedEl[0] ? focusedEl[0] : focusedEl;
                if (focusNode && focusNode.getBoundingClientRect && rootNode.getBoundingClientRect) {
                    var relTop = focusNode.getBoundingClientRect().top - rootNode.getBoundingClientRect().top;
                    var maxScroll = Math.max(1, totalH - viewH);
                    posRatio = Math.max(0, Math.min(1, relTop / maxScroll));
                }
                var topPct = posRatio * (100 - thumbPct);
                barThumb[0].style.height = thumbPct.toFixed(1) + '%';
                barThumb[0].style.top = topPct.toFixed(1) + '%';
            } catch (e) {}
        }

        function scrollToTop() {
            if (scrollObj) {
                if (typeof scrollObj.reset === 'function') {
                    try { scrollObj.reset(); } catch (e) {}
                }
                try {
                    var body = scrollObj.render().find('.scroll__body');
                    if (body && body[0]) {
                        body[0].style.transform = 'translate3d(0, 0, 0)';
                        body[0].style.webkitTransform = 'translate3d(0, 0, 0)';
                    }
                    var content = scrollObj.render()[0];
                    if (content) content.scrollTop = 0;
                } catch (e2) {}
            }
            syncBar(null);
        }

        function bindFocus(el, isTopHeader, extraFn) {
            if (!el || !el.on) return;
            el.on('hover:focus', function (evt) {
                if (isTopHeader) {
                    scrollToTop();
                    safeScrollUpdate(scrollObj, el);
                } else {
                    safeScrollUpdate(scrollObj, el);
                    syncBar(el);
                }
                if (extraFn) extraFn(evt);
            });
        }

        function destroy() {
            try { barTrack.remove(); } catch (e) {}
            mountedBar = false;
        }

        return {
            initMinus: initMinus,
            syncBar: syncBar,
            scrollToTop: scrollToTop,
            bindFocus: bindFocus,
            destroy: destroy
        };
    }

    function openModalInput(opts, onApply, onReopen) {
        try { Lampa.Modal.close(); } catch (e) {}
        setTimeout(function () {
            Lampa.Input.edit(opts, function (val) {
                try {
                    if (onApply) onApply(val);
                } finally {
                    if (onReopen) {
                        setTimeout(function () { onReopen(); }, 30);
                    }
                }
            });
        }, 40);
    }

    function trackInterval(id) {
        runtimeState.activeTimers.push(id);
        return id;
    }

    function clearTrackedInterval(id) {
        if (!id) return;
        clearInterval(id);
        var next = [];
        for (var i = 0; i < runtimeState.activeTimers.length; i++) {
            if (runtimeState.activeTimers[i] !== id) next.push(runtimeState.activeTimers[i]);
        }
        runtimeState.activeTimers = next;
    }

    // -------------------------------------------------------------------------
    // Storage Helpers (Lampa.Storage + localStorage fallback)
    // -------------------------------------------------------------------------

    function getPref(key, fallback) {
        var val;
        if (window.Lampa && Lampa.Storage && typeof Lampa.Storage.get === 'function') {
            try {
                val = Lampa.Storage.get(key, '');
                if (val !== undefined && val !== null && val !== '') return val;
            } catch (e) {}
        }
        try {
            val = window.localStorage.getItem(key);
            if (val !== undefined && val !== null && val !== '') return val;
        } catch (e2) {}
        return fallback;
    }

    function setPref(key, value) {
        if (window.Lampa && Lampa.Storage && typeof Lampa.Storage.set === 'function') {
            try { Lampa.Storage.set(key, value); } catch (e) {}
        }
        try { window.localStorage.setItem(key, String(value)); } catch (e2) {}
    }

    function getBridgeUrl() {
        var raw = String(getPref(KEYS.BRIDGE, DEFAULT_BRIDGE_URL) || '').trim();
        return raw.replace(/\/+$/, '');
    }

    function getBridgeKey() {
        return String(getPref(KEYS.BRIDGE_KEY, '') || '').trim();
    }

    function getHlsProcessingMode() {
        var p = String(getPref(KEYS.HLS_PROC, 'hd169'));
        return p === 'original' ? 'original' : 'hd169';
    }

    function getHlsProcessingLabel(modeVal) {
        var m = modeVal || getHlsProcessingMode();
        return m === 'original' ? 'Оригинал (без нагрузки)' : 'Чёткий HD 16:9 (деинтерлейс)';
    }

    function getConnectionMode() {
        var m = String(getPref(KEYS.MODE, 'auto'));
        if (m === 'direct' || m === 'bridge' || m === 'auto') return m;
        return 'auto';
    }

    function getDefaultQuality() {
        return String(getPref(KEYS.QUALITY, 'main')) === 'sub' ? 'sub' : 'main';
    }

    function getPlayerMode() {
        var p = String(getPref(KEYS.PLAYER_MODE, 'auto'));
        if (p === 'hls' || p === 'rtsp' || p === 'auto') return p;
        return 'auto';
    }

    function getGridCols() {
        var c = parseInt(getPref(KEYS.GRID_COLS, '3'), 10);
        if (c === 2 || c === 3 || c === 4) return c;
        return 3;
    }

    function getPreviewMode() {
        var raw = String(getPref(KEYS.PREVIEW_SEC, 'once'));
        if (raw === 'once' || raw === '0' || raw === '10' || raw === '15') return raw;
        return 'once';
    }

    function getPreviewModeLabel(modeVal) {
        var m = modeVal || getPreviewMode();
        if (m === 'once') return 'Один кадр при входе';
        if (m === '0') return 'Выкл';
        return 'Раз в ' + m + ' сек';
    }

    function getAspectRatioMode() {
        var a = String(getPref(KEYS.ASPECT_RATIO, '16:9'));
        if (a === '16:9' || a === 'original' || a === '4:3') return a;
        return '16:9';
    }

    function getAspectRatioLabel(modeVal) {
        var a = modeVal || getAspectRatioMode();
        if (a === 'original') return 'Оригинал';
        if (a === '4:3') return '4:3';
        return '16:9';
    }

    function getFilterMode() {
        var v = String(getPref(KEYS.FILTER_MODE, ''));
        if (v === 'off' || v === 'deint' || v === 'sharp' || v === 'both') return v;
        return String(getPref(KEYS.DEINTERLACE, '0')) === '1' ? 'deint' : 'off';
    }

    function getFilterModeLabel(modeVal) {
        var m = modeVal || getFilterMode();
        if (m === 'deint') return 'Деинтерлейс';
        if (m === 'sharp') return 'Чёткость+';
        if (m === 'both') return 'Деинт + Чёткость+';
        return 'Выкл';
    }

    function getNextFilterMode(cur) {
        if (cur === 'off') return 'deint';
        if (cur === 'deint') return 'sharp';
        if (cur === 'sharp') return 'both';
        return 'off';
    }

    function getCloudRegionLabel(regionKey) {
        var r = EZVIZ_REGIONS[regionKey] || EZVIZ_REGIONS.eu;
        return r.label;
    }

    function registerDirectAbort(fn) {
        if (typeof fn !== 'function') return;
        runtimeState.activeAborts.push(fn);
    }

    function unregisterDirectAbort(fn) {
        if (typeof fn !== 'function') return;
        var next = [];
        for (var i = 0; i < runtimeState.activeAborts.length; i++) {
            if (runtimeState.activeAborts[i] !== fn) next.push(runtimeState.activeAborts[i]);
        }
        runtimeState.activeAborts = next;
    }

    function abortAllDirectRequests() {
        var list = runtimeState.activeAborts.slice();
        runtimeState.activeAborts = [];
        for (var i = 0; i < list.length; i++) {
            try { list[i](); } catch (e) {}
        }
    }

    function safeRevokeBlobUrl(url, delayMs) {
        if (!url || !window.URL || typeof window.URL.revokeObjectURL !== 'function') return;
        if (delayMs && delayMs > 0) {
            setTimeout(function () {
                try { window.URL.revokeObjectURL(url); } catch (e) {}
            }, delayMs);
        } else {
            try { window.URL.revokeObjectURL(url); } catch (e2) {}
        }
    }

    function normalizeDeviceIp(ip) {
        return String(ip || '').trim();
    }

    function dedupeDeviceList(list) {
        if (Object.prototype.toString.call(list) !== '[object Array]') return [];
        var byKey = {};
        var order = [];
        for (var i = 0; i < list.length; i++) {
            var item = list[i];
            if (!item) continue;
            var dKey = '';
            if (item.deviceKind === 'cloud') {
                if (!item.cloudSerial) continue;
                dKey = 'cloud:' + String(item.cloudSerial || '').trim().toUpperCase();
            } else {
                if (!item.ip) continue;
                dKey = normalizeDeviceIp(item.ip) + ':' + String(item.rtspPort || 554);
            }
            if (!byKey[dKey]) {
                order.push(dKey);
            }
            byKey[dKey] = item;
        }
        var out = [];
        for (var j = 0; j < order.length; j++) {
            out.push(byKey[order[j]]);
        }
        return out;
    }

    function getLocalDevices() {
        var raw = getPref(KEYS.DEVICES, '[]');
        var list = [];
        if (Object.prototype.toString.call(raw) === '[object Array]') {
            list = raw;
        } else {
            try {
                var parsed = JSON.parse(String(raw || '[]'));
                list = Object.prototype.toString.call(parsed) === '[object Array]' ? parsed : [];
            } catch (e) {
                list = [];
            }
        }
        var cleaned = dedupeDeviceList(list);
        if (cleaned.length !== list.length) {
            saveLocalDevices(cleaned);
        }
        return cleaned;
    }

    function saveLocalDevices(list) {
        var cleaned = dedupeDeviceList(list || []);
        setPref(KEYS.DEVICES, JSON.stringify(cleaned));
        runtimeState.devicesDirty = true;
        return cleaned;
    }

    function findLocalDeviceById(id) {
        if (!id) return null;
        var list = getLocalDevices();
        for (var i = 0; i < list.length; i++) {
            if (list[i].id === id) return list[i];
        }
        return null;
    }

    function findLocalDeviceByIp(ip) {
        var target = normalizeDeviceIp(ip);
        if (!target) return null;
        var list = getLocalDevices();
        for (var i = 0; i < list.length; i++) {
            if (list[i].deviceKind !== 'cloud' && normalizeDeviceIp(list[i].ip) === target) return list[i];
        }
        return null;
    }

    function upsertLocalDevice(dev) {
        var list = getLocalDevices();
        var isCloud = dev.deviceKind === 'cloud';
        var targetIp = isCloud ? '' : normalizeDeviceIp(dev.ip);
        var targetSerial = isCloud ? String(dev.cloudSerial || '').trim().toUpperCase() : '';
        if (isCloud) {
            dev.cloudSerial = targetSerial;
            dev.ip = '';
        } else {
            dev.ip = targetIp;
        }
        var found = false;
        for (var i = 0; i < list.length; i++) {
            var same = list[i].id === dev.id ||
                (!isCloud && list[i].deviceKind !== 'cloud' && normalizeDeviceIp(list[i].ip) === targetIp) ||
                (isCloud && list[i].deviceKind === 'cloud' && String(list[i].cloudSerial || '').trim().toUpperCase() === targetSerial);
            if (same) {
                dev.id = list[i].id || dev.id;
                list[i] = dev;
                found = true;
                break;
            }
        }
        if (!found) list.push(dev);
        if (!isCloud && targetIp) {
            var prefix = targetIp + ':';
            for (var ck in runtimeState.digestChallenges) {
                if (ck.indexOf(prefix) === 0) delete runtimeState.digestChallenges[ck];
            }
        }
        if (isCloud && dev.id) {
            delete runtimeState.cloudTokens[dev.id];
        }
        return saveLocalDevices(list);
    }

    function removeLocalDevice(id) {
        var list = getLocalDevices();
        var out = [];
        for (var i = 0; i < list.length; i++) {
            if (list[i].id !== id) out.push(list[i]);
        }
        return saveLocalDevices(out);
    }

    // -------------------------------------------------------------------------
    // Pure ES5 MD5 + HTTP Digest Auth Engine (Direct Hikvision ISAPI on WebOS)
    // -------------------------------------------------------------------------

    function md5Hex(input) {
        var str = '';
        try { str = unescape(encodeURIComponent(String(input || ''))); } catch (e) { str = String(input || ''); }
        function add32(a, b) { return (a + b) & 0xFFFFFFFF; }
        function cmn(q, a, b, x, s, t) {
            a = add32(add32(a, q), add32(x, t));
            return add32((a << s) | (a >>> (32 - s)), b);
        }
        function ff(a, b, c, d, x, s, t) { return cmn((b & c) | ((~b) & d), a, b, x, s, t); }
        function gg(a, b, c, d, x, s, t) { return cmn((b & d) | (c & (~d)), a, b, x, s, t); }
        function hh(a, b, c, d, x, s, t) { return cmn(b ^ c ^ d, a, b, x, s, t); }
        function ii(a, b, c, d, x, s, t) { return cmn(c ^ (b | (~d)), a, b, x, s, t); }
        function md5blk(s) {
            var out = [];
            for (var i = 0; i < 64; i += 4) {
                out[i >> 2] = s.charCodeAt(i) + (s.charCodeAt(i + 1) << 8) + (s.charCodeAt(i + 2) << 16) + (s.charCodeAt(i + 3) << 24);
            }
            return out;
        }
        function md5cycle(x, k) {
            var a = x[0], b = x[1], c = x[2], d = x[3];
            a = ff(a, b, c, d, k[0], 7, -680876936); d = ff(d, a, b, c, k[1], 12, -389564586); c = ff(c, d, a, b, k[2], 17, 606105819); b = ff(b, c, d, a, k[3], 22, -1044525330);
            a = ff(a, b, c, d, k[4], 7, -176418897); d = ff(d, a, b, c, k[5], 12, 1200080426); c = ff(c, d, a, b, k[6], 17, -1473231341); b = ff(b, c, d, a, k[7], 22, -45705983);
            a = ff(a, b, c, d, k[8], 7, 1770035416); d = ff(d, a, b, c, k[9], 12, -1958414417); c = ff(c, d, a, b, k[10], 17, -42063); b = ff(b, c, d, a, k[11], 22, -1990404162);
            a = ff(a, b, c, d, k[12], 7, 1804603682); d = ff(d, a, b, c, k[13], 12, -40341101); c = ff(c, d, a, b, k[14], 17, -1502002290); b = ff(b, c, d, a, k[15], 22, 1236535329);
            a = gg(a, b, c, d, k[1], 5, -165796510); d = gg(d, a, b, c, k[6], 9, -1069501632); c = gg(c, d, a, b, k[11], 14, 643717713); b = gg(b, c, d, a, k[0], 20, -373897302);
            a = gg(a, b, c, d, k[5], 5, -701558691); d = gg(d, a, b, c, k[10], 9, 38016083); c = gg(c, d, a, b, k[15], 14, -660478335); b = gg(b, c, d, a, k[4], 20, -405537848);
            a = gg(a, b, c, d, k[9], 5, 568446438); d = gg(d, a, b, c, k[14], 9, -1019803690); c = gg(c, d, a, b, k[3], 14, -187363961); b = gg(b, c, d, a, k[8], 20, 1163531501);
            a = gg(a, b, c, d, k[13], 5, -1444681467); d = gg(d, a, b, c, k[2], 9, -51403784); c = gg(c, d, a, b, k[7], 14, 1735328473); b = gg(b, c, d, a, k[12], 20, -1926607734);
            a = hh(a, b, c, d, k[5], 4, -378558); d = hh(d, a, b, c, k[8], 11, -2022574463); c = hh(c, d, a, b, k[11], 16, 1839030562); b = hh(b, c, d, a, k[14], 23, -35309556);
            a = hh(a, b, c, d, k[1], 4, -1530992060); d = hh(d, a, b, c, k[4], 11, 1272893353); c = hh(c, d, a, b, k[7], 16, -155497632); b = hh(b, c, d, a, k[10], 23, -1094730640);
            a = hh(a, b, c, d, k[13], 4, 681279174); d = hh(d, a, b, c, k[0], 11, -358537222); c = hh(c, d, a, b, k[3], 16, -722521979); b = hh(b, c, d, a, k[6], 23, 76029189);
            a = hh(a, b, c, d, k[9], 4, -640364487); d = hh(d, a, b, c, k[12], 11, -421815835); c = hh(c, d, a, b, k[15], 16, 530742520); b = hh(b, c, d, a, k[2], 23, -995338651);
            a = ii(a, b, c, d, k[0], 6, -198630844); d = ii(d, a, b, c, k[7], 10, 1126891415); c = ii(c, d, a, b, k[14], 15, -1416354905); b = ii(b, c, d, a, k[5], 21, -57434055);
            a = ii(a, b, c, d, k[12], 6, 1700485571); d = ii(d, a, b, c, k[3], 10, -1894986606); c = ii(c, d, a, b, k[10], 15, -1051523); b = ii(b, c, d, a, k[1], 21, -2054922799);
            a = ii(a, b, c, d, k[8], 6, 1873313359); d = ii(d, a, b, c, k[15], 10, -30611744); c = ii(c, d, a, b, k[6], 15, -1560198380); b = ii(b, c, d, a, k[13], 21, 1309151649);
            a = ii(a, b, c, d, k[4], 6, -145523070); d = ii(d, a, b, c, k[11], 10, -1120210379); c = ii(c, d, a, b, k[2], 15, 718787259); b = ii(b, c, d, a, k[9], 21, -343485551);
            x[0] = add32(a, x[0]); x[1] = add32(b, x[1]); x[2] = add32(c, x[2]); x[3] = add32(d, x[3]);
        }
        var n = str.length;
        var state = [1732584193, -271733879, -1732584194, 271733878];
        var i;
        for (i = 64; i <= n; i += 64) {
            md5cycle(state, md5blk(str.substring(i - 64, i)));
        }
        str = str.substring(i - 64);
        var tail = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        for (i = 0; i < str.length; i++) {
            tail[i >> 2] |= str.charCodeAt(i) << ((i % 4) << 3);
        }
        tail[i >> 2] |= 0x80 << ((i % 4) << 3);
        if (i > 55) {
            md5cycle(state, tail);
            for (i = 0; i < 16; i++) tail[i] = 0;
        }
        tail[14] = n * 8;
        md5cycle(state, tail);
        var hexChars = '0123456789abcdef';
        var res = '';
        for (i = 0; i < 4; i++) {
            for (var j = 0; j < 4; j++) {
                res += hexChars.charAt((state[i] >> (j * 8 + 4)) & 0x0F) + hexChars.charAt((state[i] >> (j * 8)) & 0x0F);
            }
        }
        return res;
    }

    function parseDigestHeader(hdr) {
        if (!hdr || !/digest/i.test(hdr)) return null;
        var out = {};
        var re = /([a-zA-Z0-9_-]+)=(?:"([^"]+)"|([^\s,]+))/g;
        var m;
        while ((m = re.exec(hdr)) !== null) {
            out[m[1].toLowerCase()] = m[2] !== undefined ? m[2] : m[3];
        }
        return out.realm && out.nonce ? out : null;
    }

    function buildDigestAuthHeader(method, uri, user, pass, ch) {
        ch.nc = (ch.nc || 0) + 1;
        var ncHex = ('00000000' + ch.nc.toString(16)).slice(-8);
        var cnonce = md5Hex(String(Date.now()) + ':' + String(Math.random())).slice(0, 16);
        var ha1 = md5Hex(user + ':' + ch.realm + ':' + pass);
        var ha2 = md5Hex(method + ':' + uri);
        var qopVal = ch.qop ? (ch.qop.indexOf('auth') >= 0 ? 'auth' : ch.qop.split(',')[0]) : '';
        var respHash = qopVal
            ? md5Hex(ha1 + ':' + ch.nonce + ':' + ncHex + ':' + cnonce + ':' + qopVal + ':' + ha2)
            : md5Hex(ha1 + ':' + ch.nonce + ':' + ha2);

        var header = 'Digest username="' + user + '", realm="' + ch.realm + '", nonce="' + ch.nonce + '", uri="' + uri + '", response="' + respHash + '"';
        if (qopVal) {
            header += ', qop=' + qopVal + ', nc=' + ncHex + ', cnonce="' + cnonce + '"';
        }
        if (ch.opaque) {
            header += ', opaque="' + ch.opaque + '"';
        }
        return header;
    }

    function buildBasicAuthHeader(user, pass) {
        try {
            return 'Basic ' + btoa(unescape(encodeURIComponent(String(user || '') + ':' + String(pass || ''))));
        } catch (e) {
            try { return 'Basic ' + btoa(String(user || '') + ':' + String(pass || '')); } catch (e2) { return ''; }
        }
    }

    function getCamHttpScheme(cam) {
        return cam && cam.useHttps ? 'https' : 'http';
    }

    function xhrHikvisionDirect(method, cam, pathWithQuery, opts, cb) {
        opts = opts || {};
        var httpPort = cam.httpPort || (cam.useHttps ? 443 : 80);
        var user = cam.username || 'admin';
        var pass = cam.password || '';
        var url = getCamHttpScheme(cam) + '://' + cam.ip + ':' + httpPort + pathWithQuery;
        var cacheKey = cam.ip + ':' + httpPort + ':' + user;
        var timeoutMs = opts.timeoutMs || 4500;
        var cancelled = false;
        var activeXhr = null;

        function cancelReq() {
            if (cancelled) return;
            cancelled = true;
            unregisterDirectAbort(cancelReq);
            if (activeXhr) {
                try {
                    activeXhr.onreadystatechange = null;
                    activeXhr.ontimeout = null;
                    activeXhr.onerror = null;
                    activeXhr.abort();
                } catch (e) {}
                activeXhr = null;
            }
        }
        registerDirectAbort(cancelReq);

        function finish(result) {
            if (cancelled) return;
            unregisterDirectAbort(cancelReq);
            activeXhr = null;
            cb(result);
        }

        function sendReq(authHeader, attempt) {
            if (cancelled) return;
            var xhr = new XMLHttpRequest();
            activeXhr = xhr;
            var settled = false;
            xhr.open(method, url, true);
            xhr.timeout = timeoutMs;
            if (opts.responseType) {
                try { xhr.responseType = opts.responseType; } catch (e) {}
            }
            if (opts.contentType) {
                try { xhr.setRequestHeader('Content-Type', opts.contentType); } catch (e2) {}
            }
            if (authHeader) {
                try { xhr.setRequestHeader('Authorization', authHeader); } catch (e3) {}
            }

            xhr.onreadystatechange = function () {
                if (xhr.readyState !== 4 || settled || cancelled) return;
                settled = true;

                if (xhr.status >= 200 && xhr.status < 300) {
                    finish({
                        ok: true,
                        status: xhr.status,
                        blob: opts.responseType === 'blob' ? xhr.response : null,
                        text: opts.responseType === 'blob' ? '' : String(xhr.responseText || ''),
                        authMode: authHeader ? (authHeader.indexOf('Digest') === 0 ? 'digest' : 'basic') : 'open'
                    });
                    return;
                }

                if (xhr.status === 401 && attempt < 2) {
                    var wwwAuth = '';
                    try { wwwAuth = xhr.getResponseHeader('WWW-Authenticate') || ''; } catch (e4) {}
                    var parsed = parseDigestHeader(wwwAuth);
                    if (parsed) {
                        parsed.nc = 0;
                        runtimeState.digestChallenges[cacheKey] = parsed;
                        sendReq(buildDigestAuthHeader(method, pathWithQuery, user, pass, parsed), attempt + 1);
                        return;
                    }
                    if (!authHeader || authHeader.indexOf('Basic') !== 0) {
                        var basicHdr = buildBasicAuthHeader(user, pass);
                        if (basicHdr) {
                            sendReq(basicHdr, attempt + 1);
                            return;
                        }
                    }
                }

                if (xhr.status === 401) {
                    delete runtimeState.digestChallenges[cacheKey];
                    finish({ ok: false, status: 401, authFailed: true, corsBlocked: false, error: 'Неверный логин или пароль Hikvision (HTTP 401)' });
                    return;
                }

                if (xhr.status === 0) {
                    finish({ ok: false, status: 0, authFailed: false, corsBlocked: true, error: 'Нет прямого XHR-ответа (CORS или недоступен HTTP :' + httpPort + ')' });
                    return;
                }

                finish({ ok: false, status: xhr.status, authFailed: false, corsBlocked: false, error: 'Ответ регистратора HTTP ' + xhr.status });
            };

            xhr.ontimeout = function () {
                if (settled || cancelled) return;
                settled = true;
                finish({ ok: false, status: 0, timeout: true, corsBlocked: false, error: 'Таймаут ответа от ' + cam.ip + ':' + httpPort });
            };
            xhr.onerror = function () {
                if (settled || cancelled) return;
                settled = true;
                finish({ ok: false, status: 0, corsBlocked: true, error: 'Ошибка сети/CORS при обращении к ' + cam.ip + ':' + httpPort });
            };
            try {
                xhr.send(opts.body !== undefined ? opts.body : null);
            } catch (err) {
                if (!settled && !cancelled) {
                    settled = true;
                    finish({ ok: false, status: 0, corsBlocked: true, error: String(err) });
                }
            }
        }

        var cached = runtimeState.digestChallenges[cacheKey];
        if (cached) {
            sendReq(buildDigestAuthHeader(method, pathWithQuery, user, pass, cached), 1);
        } else {
            sendReq('', 0);
        }

        return cancelReq;
    }

    function buildDirectHttpAuthPrefix(cam) {
        if (!cam.username) return '';
        return cam.password
            ? (encodeCred(cam.username) + ':' + encodeCred(cam.password) + '@')
            : (encodeCred(cam.username) + '@');
    }

    function buildHikvisionPicturePath(cam, quality, withHiResParams) {
        var ch = cam.channelNumber || 1;
        var streamDigit = quality === 'main' ? '1' : '2';
        var base = '/ISAPI/Streaming/channels/' + ch + '0' + streamDigit + '/picture';
        if (withHiResParams && quality === 'main' && !runtimeState.hiResParamDisabled[cam.ip]) {
            return base + '?snapShotImageType=JPEG&videoResolutionWidth=1920&videoResolutionHeight=1080';
        }
        return base;
    }

    function buildHikvisionMjpegUrl(cam, quality, withCreds) {
        var ch = cam.channelNumber || 1;
        var streamDigit = quality === 'main' ? '1' : '2';
        var auth = withCreds ? buildDirectHttpAuthPrefix(cam) : '';
        return getCamHttpScheme(cam) + '://' + auth + cam.ip + ':' + (cam.httpPort || (cam.useHttps ? 443 : 80)) + '/ISAPI/Streaming/channels/' + ch + '0' + streamDigit + '/httpPreview';
    }

    function buildHikvisionPictureUrl(cam, quality, withCreds, withHiResParams) {
        var auth = withCreds ? buildDirectHttpAuthPrefix(cam) : '';
        var p = buildHikvisionPicturePath(cam, quality, withHiResParams);
        var sep = p.indexOf('?') >= 0 ? '&' : '?';
        return getCamHttpScheme(cam) + '://' + auth + cam.ip + ':' + (cam.httpPort || (cam.useHttps ? 443 : 80)) + p + sep + 't=' + Date.now();
    }

    function fetchDirectCameraFrame(cam, quality, timeoutMs, cb) {
        var cancelled = false;
        var activeCancel = null;
        var activeProbe = null;
        var activeProbeTimer = null;

        function cancelAll() {
            if (cancelled) return;
            cancelled = true;
            unregisterDirectAbort(cancelAll);
            if (activeCancel) {
                try { activeCancel(); } catch (e) {}
                activeCancel = null;
            }
            if (activeProbeTimer) {
                clearTimeout(activeProbeTimer);
                activeProbeTimer = null;
            }
            if (activeProbe) {
                try {
                    activeProbe.onload = null;
                    activeProbe.onerror = null;
                    activeProbe.src = '';
                } catch (e2) {}
                activeProbe = null;
            }
        }
        registerDirectAbort(cancelAll);

        var tryHiRes = quality === 'main' && !runtimeState.hiResParamDisabled[cam.ip];
        var picPath = buildHikvisionPicturePath(cam, quality, tryHiRes);
        var sep0 = picPath.indexOf('?') >= 0 ? '&' : '?';

        function runXhrPath(reqPath, canRetryPlain) {
            activeCancel = xhrHikvisionDirect('GET', cam, reqPath, {
                responseType: 'blob',
                timeoutMs: timeoutMs || 4500
            }, function (res) {
                activeCancel = null;
                if (cancelled) return;
                if (res && res.ok && res.blob && res.blob.size > 100 && window.URL && typeof window.URL.createObjectURL === 'function') {
                    unregisterDirectAbort(cancelAll);
                    var blobUrl = window.URL.createObjectURL(res.blob);
                    cb({
                        ok: true,
                        url: blobUrl,
                        isBlob: true,
                        byteSize: res.blob.size || 0,
                        quality: quality,
                        mode: res.authMode === 'digest' ? 'HTTP Digest' : 'HTTP Direct'
                    });
                    return;
                }
                if (res && res.authFailed) {
                    unregisterDirectAbort(cancelAll);
                    cb({ ok: false, authFailed: true, status: 401, error: res.error });
                    return;
                }
                // If DVR rejected explicit high-res query parameters with 400/403/500, remember and retry plain path
                if (canRetryPlain && res && res.status && res.status >= 400 && res.status !== 401) {
                    runtimeState.hiResParamDisabled[cam.ip] = true;
                    var plainPath = buildHikvisionPicturePath(cam, quality, false) + '?t=' + Date.now();
                    runXhrPath(plainPath, false);
                    return;
                }
                // If DVR responded with explicit HTTP error (400/403/404/500/503) over XHR, don't waste 5s on <img> fallback
                if (res && res.status && res.status >= 400 && res.status !== 401) {
                    unregisterDirectAbort(cancelAll);
                    cb({ ok: false, status: res.status, error: res.error });
                    return;
                }
                // Fallback for CORS-restricted browsers: try high-res params first on main, then plain with/without creds
                var tryUrls = [];
                if (tryHiRes) {
                    tryUrls.push(buildHikvisionPictureUrl(cam, quality, true, true));
                }
                tryUrls.push(buildHikvisionPictureUrl(cam, quality, true, false));
                tryUrls.push(buildHikvisionPictureUrl(cam, quality, false, false));

                function tryImg(idx) {
                    if (cancelled) return;
                    if (idx >= tryUrls.length) {
                        unregisterDirectAbort(cancelAll);
                        cb({
                            ok: false,
                            corsBlocked: Boolean(res && res.corsBlocked),
                            timeout: Boolean(res && res.timeout),
                            error: (res && res.error) ? res.error : 'Не удалось получить кадр с Hikvision'
                        });
                        return;
                    }
                    var testUrl = tryUrls[idx];
                    var probe = new Image();
                    activeProbe = probe;
                    var done = false;
                    activeProbeTimer = setTimeout(function () {
                        if (done || cancelled) return;
                        done = true;
                        probe.onload = null;
                        probe.onerror = null;
                        activeProbe = null;
                        tryImg(idx + 1);
                    }, Math.min(2800, timeoutMs || 2800));
                    probe.onload = function () {
                        if (done || cancelled) return;
                        done = true;
                        clearTimeout(activeProbeTimer);
                        activeProbeTimer = null;
                        activeProbe = null;
                        if (probe.naturalWidth > 0) {
                            unregisterDirectAbort(cancelAll);
                            cb({
                                ok: true,
                                url: testUrl,
                                isBlob: false,
                                byteSize: 0,
                                quality: quality,
                                width: probe.naturalWidth,
                                height: probe.naturalHeight,
                                mode: 'Прямой JPEG'
                            });
                        } else {
                            tryImg(idx + 1);
                        }
                    };
                    probe.onerror = function () {
                        if (done || cancelled) return;
                        done = true;
                        clearTimeout(activeProbeTimer);
                        activeProbeTimer = null;
                        activeProbe = null;
                        if (tryHiRes && idx === 0) {
                            runtimeState.hiResParamDisabled[cam.ip] = true;
                        }
                        tryImg(idx + 1);
                    };
                    probe.src = testUrl;
                }
                tryImg(0);
            });
        }

        runXhrPath(picPath + sep0 + 't=' + Date.now(), tryHiRes);
        return cancelAll;
    }

    function fetchDirectCameraFrameSmart(cam, preferredQuality, timeoutMs, cb) {
        var cancelled = false;
        var primary = preferredQuality === 'sub' ? 'sub' : 'main';
        var fallback = primary === 'main' ? 'sub' : 'main';
        var curCancel = null;

        function cancelSmart() {
            if (cancelled) return;
            cancelled = true;
            if (curCancel) {
                try { curCancel(); } catch (e) {}
                curCancel = null;
            }
        }

        curCancel = fetchDirectCameraFrame(cam, primary, timeoutMs, function (res) {
            curCancel = null;
            if (cancelled) return;
            if (res && res.ok) {
                cb(res);
                return;
            }
            if (res && res.authFailed) {
                cb(res);
                return;
            }
            // Auto-fallback to alternate stream (e.g. if X02 sub-stream is disabled or X01 rejected)
            curCancel = fetchDirectCameraFrame(cam, fallback, Math.min(3500, timeoutMs || 3500), function (res2) {
                curCancel = null;
                if (cancelled) return;
                if (res2 && res2.ok) {
                    cb(res2);
                } else {
                    cb(res || res2);
                }
            });
        });

        return cancelSmart;
    }

    function inspectHikvisionDirect(dev, cb) {
        xhrHikvisionDirect('GET', dev, '/ISAPI/System/deviceInfo', {
            responseType: 'text',
            timeoutMs: 4500
        }, function (res) {
            if (!res || !res.ok) {
                cb({ ok: false, error: (res && res.error) ? res.error : 'Нет ответа ISAPI' });
                return;
            }
            var xml = res.text || '';
            var model = (xml.match(/<model[^>]*>([^<]+)<\/model>/i) || [])[1] || '';
            var devName = (xml.match(/<deviceName[^>]*>([^<]+)<\/deviceName>/i) || [])[1] || '';
            // Try to fetch video input channels count & names
            xhrHikvisionDirect('GET', dev, '/ISAPI/System/Video/inputs/channels', {
                responseType: 'text',
                timeoutMs: 4500
            }, function (chRes) {
                var chNames = [];
                if (chRes && chRes.ok && chRes.text) {
                    var blocks = chRes.text.match(/<VideoInputChannel\b[\s\S]*?<\/VideoInputChannel>/gi) || [];
                    for (var i = 0; i < blocks.length; i++) {
                        var nm = (blocks[i].match(/<name[^>]*>([^<]+)<\/name>/i) || [])[1] || ('Канал ' + pad2(i + 1));
                        chNames.push(nm);
                    }
                }
                cb({
                    ok: true,
                    model: model || 'Hikvision DVR/NVR',
                    deviceName: devName || '',
                    channelCount: chNames.length > 0 ? chNames.length : (dev.channelCount || 8),
                    channelNames: chNames
                });
            });
        });
    }

    // -------------------------------------------------------------------------
    // HTTP Helpers (ES5 XMLHttpRequest)
    // -------------------------------------------------------------------------

    function httpJson(method, url, body, timeoutMs, onSuccess, onError) {
        var xhr = new XMLHttpRequest();
        var done = false;
        xhr.open(method, url, true);
        xhr.timeout = timeoutMs || 8000;
        if (body !== null && body !== undefined) {
            xhr.setRequestHeader('Content-Type', 'application/json');
        }
        var bridgeBase = getBridgeUrl();
        var bridgeKey = getBridgeKey();
        if (bridgeKey && bridgeBase && String(url || '').indexOf(bridgeBase) === 0) {
            try {
                xhr.setRequestHeader('Authorization', 'Bearer ' + bridgeKey);
                xhr.setRequestHeader('X-Vektor-Key', bridgeKey);
            } catch (eAuth) {}
        }
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4 || done) return;
            done = true;
            var parsed = null;
            try {
                parsed = xhr.responseText ? JSON.parse(xhr.responseText) : {};
            } catch (e) {
                parsed = { raw: xhr.responseText };
            }
            if (xhr.status >= 200 && xhr.status < 300) {
                if (onSuccess) onSuccess(parsed, xhr.status);
            } else {
                var msg = (parsed && parsed.error) ? parsed.error : ('HTTP ' + (xhr.status || 0));
                if (onError) onError(msg, xhr.status, parsed);
            }
        };
        xhr.ontimeout = function () {
            if (done) return;
            done = true;
            if (onError) onError('Превышено время ожидания ответа', 0, null);
        };
        xhr.onerror = function () {
            if (done) return;
            done = true;
            if (onError) onError('Нет связи с сервером', 0, null);
        };
        try {
            xhr.send(body !== null && body !== undefined ? JSON.stringify(body) : null);
        } catch (err) {
            if (!done) {
                done = true;
                if (onError) onError(String(err), 0, null);
            }
        }
    }

    function httpFormPost(url, paramsObj, timeoutMs, onSuccess, onError) {
        var xhr = new XMLHttpRequest();
        var done = false;
        var pairs = [];
        for (var k in paramsObj) {
            if (paramsObj.hasOwnProperty(k) && paramsObj[k] !== undefined && paramsObj[k] !== null && paramsObj[k] !== '') {
                pairs.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(paramsObj[k])));
            }
        }
        xhr.open('POST', url, true);
        xhr.timeout = timeoutMs || 9000;
        try {
            xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
        } catch (e) {}
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4 || done) return;
            done = true;
            var parsed = null;
            try {
                parsed = xhr.responseText ? JSON.parse(xhr.responseText) : {};
            } catch (e2) {
                parsed = { raw: xhr.responseText };
            }
            if (xhr.status >= 200 && xhr.status < 300) {
                if (onSuccess) onSuccess(parsed, xhr.status);
            } else {
                if (onError) onError(xhr.status === 0 ? 'CORS/сеть' : ('HTTP ' + xhr.status), xhr.status, parsed);
            }
        };
        xhr.ontimeout = function () {
            if (done) return;
            done = true;
            if (onError) onError('Таймаут ответа облака', 0, null);
        };
        xhr.onerror = function () {
            if (done) return;
            done = true;
            if (onError) onError('CORS/сеть', 0, null);
        };
        try {
            xhr.send(pairs.join('&'));
        } catch (err) {
            if (!done) {
                done = true;
                if (onError) onError(String(err), 0, null);
            }
        }
    }

    function shouldUseBridge() {
        var mode = getConnectionMode();
        if (mode === 'direct') return false;
        return Boolean(getBridgeUrl()) && runtimeState.bridgeOnline && runtimeState.bridgeAuthenticated;
    }

    function checkBridgeHealth(force, cb) {
        var url = getBridgeUrl();
        var mode = getConnectionMode();
        if (mode === 'direct' || !url) {
            runtimeState.bridgeOnline = false;
            runtimeState.bridgeAuthRequired = false;
            runtimeState.bridgeAuthenticated = true;
            runtimeState.bridgeCameras = [];
            if (cb) cb(false);
            return;
        }
        if (!force && Date.now() - runtimeState.bridgeCheckedAt < 15000) {
            if (cb) cb(runtimeState.bridgeOnline && runtimeState.bridgeAuthenticated);
            return;
        }
        httpJson('GET', url + '/api/lampa/ping', null, 3200, function (data) {
            runtimeState.bridgeOnline = Boolean(data && data.ok);
            runtimeState.bridgeAuthRequired = Boolean(data && data.authRequired);
            runtimeState.bridgeAuthenticated = data && data.authenticated !== undefined ? Boolean(data.authenticated) : true;
            runtimeState.bridgeFfmpeg = Boolean(data && data.ffmpegAvailable);
            if (data && (data.defaultProcessing === 'hd169' || data.defaultProcessing === 'original')) {
                runtimeState.bridgeDefaultProc = data.defaultProcessing;
            }
            runtimeState.bridgeCheckedAt = Date.now();
            if (runtimeState.bridgeOnline && runtimeState.bridgeAuthenticated) {
                httpJson('GET', url + '/api/lampa/cameras', null, 4000, function (camData) {
                    runtimeState.bridgeCameras = (camData && Object.prototype.toString.call(camData.cameras) === '[object Array]') ? camData.cameras : [];
                    if (cb) cb(true);
                }, function () {
                    if (cb) cb(true);
                });
            } else {
                runtimeState.bridgeCameras = [];
                if (cb) cb(false);
            }
        }, function () {
            runtimeState.bridgeOnline = false;
            runtimeState.bridgeAuthRequired = false;
            runtimeState.bridgeAuthenticated = true;
            runtimeState.bridgeCheckedAt = Date.now();
            if (cb) cb(false);
        });
    }

    function detectPreferredLanPrefixForBridge() {
        var devs = getLocalDevices();
        for (var i = 0; i < devs.length; i++) {
            if (devs[i] && devs[i].deviceKind !== 'cloud' && isValidPrivateIp(devs[i].ip)) {
                var p = devs[i].ip.split('.');
                return p[0] + '.' + p[1] + '.' + p[2];
            }
        }
        return String(getPref(KEYS.SCAN_SUBNET, '192.168.1')).replace(/\.+$/, '');
    }

    function startAutoBridgeDiscovery(onFound, forceRun) {
        if (getConnectionMode() === 'direct') return function () {};
        if (runtimeState.bridgeOnline && runtimeState.bridgeAuthenticated) return function () {};
        if (runtimeState.bridgeAutoScanRunning) return function () {};
        if (!forceRun && (runtimeState.bridgeAutoScanDone || runtimeState.discoveredBridge)) {
            if (runtimeState.discoveredBridge && onFound) onFound(runtimeState.discoveredBridge);
            return function () {};
        }

        runtimeState.bridgeAutoScanRunning = true;
        var cancelled = false;
        var prefix = detectPreferredLanPrefixForBridge();
        if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(prefix)) prefix = '192.168.1';

        var current = 1;
        var maxHost = 254;
        var inFlight = 0;
        var concurrency = 12;
        var foundHit = null;

        function finishDiscovery() {
            runtimeState.bridgeAutoScanRunning = false;
            runtimeState.bridgeAutoScanDone = true;
        }

        function probeNext() {
            if (cancelled || foundHit) {
                if (inFlight <= 0) finishDiscovery();
                return;
            }
            if (current > maxHost) {
                if (inFlight <= 0) finishDiscovery();
                return;
            }
            var ip = prefix + '.' + current;
            current += 1;
            inFlight += 1;
            httpJson('GET', 'http://' + ip + ':3000/api/lampa/ping', null, 850, function (data) {
                inFlight -= 1;
                if (cancelled || foundHit) {
                    if (inFlight <= 0) finishDiscovery();
                    return;
                }
                if (data && data.ok) {
                    foundHit = {
                        ip: ip,
                        bridgeUrl: 'http://' + ip + ':3000',
                        cameraCount: data.cameraCount || 0,
                        ffmpegAvailable: Boolean(data.ffmpegAvailable),
                        authRequired: Boolean(data.authRequired)
                    };
                    runtimeState.discoveredBridge = foundHit;
                    finishDiscovery();
                    if (onFound) onFound(foundHit);
                    return;
                }
                probeNext();
            }, function () {
                inFlight -= 1;
                if (!cancelled && !foundHit) {
                    probeNext();
                } else if (inFlight <= 0) {
                    finishDiscovery();
                }
            });
        }

        for (var i = 0; i < concurrency; i++) {
            probeNext();
        }

        return function cancelAutoScan() {
            cancelled = true;
            runtimeState.bridgeAutoScanRunning = false;
        };
    }

    // -------------------------------------------------------------------------
    // Hikvision / EZVIZ Cloud Open Platform Live Stream Resolver (No PC needed)
    // -------------------------------------------------------------------------

    function mapEzvizErrorRu(code, rawMsg) {
        var c = String(code || '');
        if (c === '10002') return 'Токен облака истёк — проверьте AppKey/AppSecret в настройках устройства';
        if (c === '10005') return 'Неверный AppKey или AppSecret облака Hikvision / EZVIZ';
        if (c === '20002') return 'Регистратор не в сети в облаке (проверьте «Доступ к платформе» на DVR)';
        if (c === '20007') return 'Серийный номер не найден в этом облачном аккаунте';
        if (c === '20018') return 'Неверный код подтверждения (Verification Code) или шифрование видеопотока';
        if (c === '60020') return 'Облако не выдало HLS для этого канала (проверьте номер канала и шифрование)';
        return rawMsg ? ('Облако (' + c + '): ' + rawMsg) : ('Ошибка облака Hikvision/EZVIZ (' + c + ')');
    }

    function resolveCloudCameraLiveUrl(cam, quality, cb) {
        var regionKey = cam.cloudRegion || 'eu';
        var regionObj = EZVIZ_REGIONS[regionKey] || EZVIZ_REGIONS.eu;
        var serial = String(cam.cloudSerial || '').trim().toUpperCase();
        var chNo = cam.channelNumber || 1;
        var qCode = quality === 'sub' ? '2' : '1';
        var vCode = String(cam.cloudVerifyCode || '').trim();
        var cachedTok = (cam.deviceId && runtimeState.cloudTokens[cam.deviceId]) ? runtimeState.cloudTokens[cam.deviceId] : '';
        var tokenToUse = cachedTok || String(cam.cloudAccessToken || '').trim();

        function tryBridgeCloudProxy(directErr) {
            if (!shouldUseBridge()) {
                cb({
                    ok: false,
                    error: directErr || 'Браузер ТВ заблокировал прямой запрос к облаку (CORS). Подключите шлюз Vektor NVR или проверьте ключи.'
                });
                return;
            }
            httpJson('POST', getBridgeUrl() + '/api/lampa/cloud/ezviz/live', {
                region: regionKey,
                appKey: cam.cloudAppKey || '',
                appSecret: cam.cloudAppSecret || '',
                accessToken: tokenToUse,
                deviceSerial: serial,
                channelNo: chNo,
                verificationCode: vCode,
                quality: quality === 'sub' ? 'sub' : 'main'
            }, 10000, function (res) {
                if (res && res.ok && isSafeHttpUrl(res.hlsUrl)) {
                    if (res.accessToken && cam.deviceId) {
                        runtimeState.cloudTokens[cam.deviceId] = res.accessToken;
                    }
                    cb({ ok: true, hlsUrl: res.hlsUrl, via: 'bridge' });
                } else {
                    cb({ ok: false, error: (res && res.error) ? res.error : (directErr || 'Ошибка облака Hikvision') });
                }
            }, function (err) {
                cb({ ok: false, error: directErr || ('Ошибка облака: ' + err) });
            });
        }

        function requestLiveWithToken(tok) {
            var liveParams = {
                accessToken: tok,
                deviceSerial: serial,
                channelNo: chNo,
                protocol: '2',
                quality: qCode
            };
            if (vCode) liveParams.code = vCode;

            httpFormPost(regionObj.base + '/api/lapp/v2/live/address/get', liveParams, 9000, function (res) {
                var code = String((res && res.code) || '');
                var hls = res && res.data && res.data.url ? String(res.data.url).trim() : '';
                if (code === '200' && isSafeHttpUrl(hls)) {
                    cb({ ok: true, hlsUrl: hls, via: 'direct' });
                    return;
                }
                if (code === '10002' && cam.cloudAppKey && cam.cloudAppSecret && tok === cachedTok) {
                    if (cam.deviceId) delete runtimeState.cloudTokens[cam.deviceId];
                    fetchTokenThenLive();
                    return;
                }
                cb({ ok: false, error: mapEzvizErrorRu(code, res && res.msg) });
            }, function (err) {
                tryBridgeCloudProxy(err === 'CORS/сеть' ? '' : err);
            });
        }

        function fetchTokenThenLive() {
            if (!cam.cloudAppKey || !cam.cloudAppSecret) {
                cb({ ok: false, error: 'Укажите Access Token или AppKey + AppSecret в настройках облачного устройства' });
                return;
            }
            httpFormPost(regionObj.base + '/api/lapp/token/get', {
                appKey: cam.cloudAppKey,
                appSecret: cam.cloudAppSecret
            }, 9000, function (res) {
                var code = String((res && res.code) || '');
                var newTok = res && res.data && res.data.accessToken ? String(res.data.accessToken).trim() : '';
                if (code === '200' && newTok) {
                    if (cam.deviceId) runtimeState.cloudTokens[cam.deviceId] = newTok;
                    requestLiveWithToken(newTok);
                } else {
                    cb({ ok: false, error: mapEzvizErrorRu(code, res && res.msg) });
                }
            }, function (err) {
                tryBridgeCloudProxy(err === 'CORS/сеть' ? '' : err);
            });
        }

        if (tokenToUse) {
            requestLiveWithToken(tokenToUse);
        } else {
            fetchTokenThenLive();
        }
    }

    // -------------------------------------------------------------------------
    // Unified Camera List (Local TV Devices + Cloud Devices + Vektor NVR)
    // -------------------------------------------------------------------------

    function buildDirectLiveRtsp(cam, quality) {
        var port = cam.rtspPort || 554;
        var ch = cam.channelNumber || 1;
        var streamDigit = quality === 'sub' ? '2' : '1';
        var auth = '';
        if (cam.username) {
            auth = cam.password
                ? encodeCred(cam.username) + ':' + encodeCred(cam.password) + '@'
                : encodeCred(cam.username) + '@';
        }
        return 'rtsp://' + auth + cam.ip + ':' + port + '/Streaming/Channels/' + ch + '0' + streamDigit;
    }

    function buildDirectPlaybackRtsp(cam, startDate, endDate, playbackUri) {
        var port = cam.rtspPort || 554;
        var ch = cam.channelNumber || 1;
        var auth = '';
        if (cam.username) {
            auth = cam.password
                ? encodeCred(cam.username) + ':' + encodeCred(cam.password) + '@'
                : encodeCred(cam.username) + '@';
        }
        if (playbackUri && /^rtsp:\/\//i.test(playbackUri)) {
            var withoutProto = playbackUri.replace(/^rtsp:\/\//i, '');
            var slashIdx = withoutProto.indexOf('/');
            var pathPart = slashIdx >= 0 ? withoutProto.slice(slashIdx) : ('/Streaming/tracks/' + ch + '01/');
            return 'rtsp://' + auth + cam.ip + ':' + port + pathPart;
        }
        return (
            'rtsp://' + auth + cam.ip + ':' + port +
            '/Streaming/tracks/' + ch + '01/?starttime=' +
            formatCompactUtc(startDate) + '&endtime=' + formatCompactUtc(endDate)
        );
    }

    function getAllCameras() {
        var result = [];
        var seenKey = {};

        var localDevs = getLocalDevices();
        for (var i = 0; i < localDevs.length; i++) {
            var d = localDevs[i];
            if (!d) continue;
            if (d.deviceKind === 'cloud') {
                if (!d.cloudSerial) continue;
                var cCount = Math.max(1, Math.min(32, parseInt(d.channelCount, 10) || 4));
                var cNames = Object.prototype.toString.call(d.channelNames) === '[object Array]' ? d.channelNames : [];
                for (var cch = 1; cch <= cCount; cch++) {
                    var cKey = 'cloud:' + String(d.cloudSerial).toUpperCase() + ':' + cch;
                    seenKey[cKey] = true;
                    var cTitle = cNames[cch - 1]
                        ? cNames[cch - 1]
                        : ((d.name || 'Облако Hikvision') + ' · Канал ' + pad2(cch));
                    result.push({
                        key: 'cloud:' + d.id + ':' + cch,
                        source: 'cloud',
                        deviceId: d.id,
                        cameraId: null,
                        name: cTitle,
                        deviceName: d.name || 'Облако Hikvision',
                        deviceKind: 'cloud',
                        ip: String(d.cloudSerial).toUpperCase(),
                        httpPort: 443,
                        rtspPort: 554,
                        useHttps: true,
                        channelNumber: cch,
                        username: '',
                        password: '',
                        cloudRegion: d.cloudRegion || 'eu',
                        cloudSerial: String(d.cloudSerial).toUpperCase(),
                        cloudVerifyCode: d.cloudVerifyCode || '',
                        cloudAppKey: d.cloudAppKey || '',
                        cloudAppSecret: d.cloudAppSecret || '',
                        cloudAccessToken: d.cloudAccessToken || '',
                        model: 'Облако Hikvision / EZVIZ',
                        resolution: 'HLS Cloud',
                        status: 'online'
                    });
                }
                continue;
            }

            if (!d.ip) continue;
            var count = d.deviceKind === 'dvr' ? Math.max(1, Math.min(32, parseInt(d.channelCount, 10) || 4)) : 1;
            var customNames = Object.prototype.toString.call(d.channelNames) === '[object Array]' ? d.channelNames : [];
            for (var ch = 1; ch <= count; ch++) {
                var key = d.ip + ':' + ch;
                seenKey[key] = true;
                var chTitle = customNames[ch - 1]
                    ? customNames[ch - 1]
                    : (d.deviceKind === 'dvr' ? (d.name + ' · Канал ' + pad2(ch)) : d.name);
                result.push({
                    key: 'local:' + d.id + ':' + ch,
                    source: 'local',
                    deviceId: d.id,
                    cameraId: null,
                    name: chTitle,
                    deviceName: d.name,
                    deviceKind: d.deviceKind || 'dvr',
                    ip: d.ip,
                    httpPort: d.httpPort || (d.useHttps ? 443 : 80),
                    rtspPort: d.rtspPort || 554,
                    useHttps: Boolean(d.useHttps),
                    isRemoteHost: !isValidPrivateIp(d.ip),
                    channelNumber: ch,
                    username: d.username || 'admin',
                    password: d.password || '',
                    model: d.model || (d.deviceKind === 'dvr' ? 'Hikvision DVR/NVR' : 'IP-камера'),
                    resolution: d.resolution || 'HD',
                    status: 'online'
                });
            }
        }

        if (runtimeState.bridgeOnline && runtimeState.bridgeAuthenticated && runtimeState.bridgeCameras.length > 0) {
            for (var j = 0; j < runtimeState.bridgeCameras.length; j++) {
                var bc = runtimeState.bridgeCameras[j];
                var bCh = bc.channelNumber || 1;
                var bKey = bc.ip + ':' + bCh;
                if (seenKey[bKey]) continue;
                seenKey[bKey] = true;
                result.push({
                    key: 'bridge:' + bc.id,
                    source: 'bridge',
                    deviceId: null,
                    cameraId: bc.id,
                    name: bc.name || ('Камера ' + pad2(bCh)),
                    deviceName: bc.brandLabel || 'Hikvision',
                    deviceKind: bc.deviceKind || 'dvr',
                    ip: bc.ip,
                    httpPort: bc.httpPort || 80,
                    rtspPort: bc.port || 554,
                    useHttps: false,
                    isRemoteHost: false,
                    channelNumber: bCh,
                    username: bc.username || 'admin',
                    password: '',
                    model: bc.model || 'Hikvision',
                    resolution: bc.resolution || '1080p',
                    status: bc.status || 'online'
                });
            }
        }

        return result;
    }

    function ensureDeviceToken(cam, cb) {
        if (!shouldUseBridge() || cam.deviceKind === 'cloud') {
            cb(null);
            return;
        }
        if (cam.source === 'bridge' && cam.cameraId) {
            cb('cam:' + cam.cameraId);
            return;
        }
        if (!isValidPrivateIp(cam.ip)) {
            cb(null);
            return;
        }
        var cacheKey = cam.ip + ':' + cam.httpPort + ':' + cam.rtspPort + ':' + cam.username + ':' + cam.channelNumber;
        if (runtimeState.deviceTokens[cacheKey]) {
            cb(runtimeState.deviceTokens[cacheKey]);
            return;
        }
        httpJson(
            'POST',
            getBridgeUrl() + '/api/lampa/device-token',
            {
                ip: cam.ip,
                httpPort: cam.httpPort,
                rtspPort: cam.rtspPort,
                username: cam.username,
                password: cam.password
            },
            4000,
            function (res) {
                if (res && res.token) {
                    runtimeState.deviceTokens[cacheKey] = res.token;
                    cb(res.token);
                } else {
                    cb(null);
                }
            },
            function () { cb(null); }
        );
    }

    function getSnapshotUrlForCamera(cam, quality, cb) {
        if (!shouldUseBridge() || cam.deviceKind === 'cloud') {
            cb(null);
            return;
        }
        ensureDeviceToken(cam, function (tok) {
            if (!tok) {
                cb(null);
                return;
            }
            var q = quality === 'main' ? 'main' : 'sub';
            var base = getBridgeUrl();
            var bKey = getBridgeKey();
            var keySuffix = bKey ? ('&key=' + encodeURIComponent(bKey)) : '';
            if (tok.indexOf('cam:') === 0) {
                cb(base + '/api/lampa/snapshot/camera/' + encodeURIComponent(tok.slice(4)) + '?quality=' + q + keySuffix + '&t=' + Date.now());
            } else {
                cb(base + '/api/lampa/snapshot/token/' + encodeURIComponent(tok) + '/' + (cam.channelNumber || 1) + '?quality=' + q + keySuffix + '&t=' + Date.now());
            }
        });
    }

    // -------------------------------------------------------------------------
    // Playback Launcher (Live & Hikvision Archive -> Lampa.Player)
    // -------------------------------------------------------------------------

    function launchDirectRtspPlayer(cam, allCameras) {
        var prefQuality = getDefaultQuality();
        var mainRtsp = buildDirectLiveRtsp(cam, 'main');
        var subRtsp = buildDirectLiveRtsp(cam, 'sub');
        var primaryUrl = prefQuality === 'sub' ? subRtsp : mainRtsp;
        var playlist = [];
        for (var i = 0; i < (allCameras || []).length; i++) {
            var c = allCameras[i];
            if (c.deviceKind === 'cloud') continue;
            playlist.push({
                title: c.name,
                url: buildDirectLiveRtsp(c, prefQuality),
                quality: {
                    'HD (Основной)': buildDirectLiveRtsp(c, 'main'),
                    'SD (Лёгкий)': buildDirectLiveRtsp(c, 'sub')
                }
            });
        }
        notify('Запуск RTSP: ' + cam.name);
        Lampa.Player.play({
            title: cam.name + ' · Live',
            url: primaryUrl,
            quality: {
                'HD (Основной)': mainRtsp,
                'SD (Лёгкий)': subRtsp
            }
        });
        if (playlist.length > 1 && Lampa.Player.playlist) {
            Lampa.Player.playlist(playlist);
        }
    }

    function openDirectLiveViewer(cam, allCameras) {
        runtimeState.activeLiveCamKey = cam.key;
        runtimeState.activeLiveCameras = (allCameras && allCameras.length) ? allCameras : getAllCameras();
        Lampa.Activity.push({
            url: '',
            title: cam.name,
            component: 'vektor_cctv_live',
            camKey: cam.key,
            page: 1
        });
    }

    function playCloudCamera(cam) {
        var prefQuality = getDefaultQuality();
        notify('Подключение к облаку Hikvision / EZVIZ (' + cam.name + ')...');
        resolveCloudCameraLiveUrl(cam, prefQuality, function (primaryRes) {
            if (!primaryRes || !primaryRes.ok || !isSafeHttpUrl(primaryRes.hlsUrl)) {
                notify('Облако: ' + (primaryRes && primaryRes.error ? primaryRes.error : 'нет ответа'));
                return;
            }
            var altQuality = prefQuality === 'sub' ? 'main' : 'sub';
            resolveCloudCameraLiveUrl(cam, altQuality, function (altRes) {
                var mainUrl = prefQuality === 'main' ? primaryRes.hlsUrl : (altRes && altRes.ok ? altRes.hlsUrl : primaryRes.hlsUrl);
                var subUrl = prefQuality === 'sub' ? primaryRes.hlsUrl : (altRes && altRes.ok ? altRes.hlsUrl : primaryRes.hlsUrl);
                Lampa.Player.play({
                    title: cam.name + ' · Облако HLS',
                    url: primaryRes.hlsUrl,
                    quality: {
                        'HD (Облако)': mainUrl,
                        'SD (Облако)': subUrl
                    }
                });
            });
        });
    }

    function playLiveCamera(cam, allCameras, forceMode) {
        if (cam && cam.deviceKind === 'cloud') {
            playCloudCamera(cam);
            return;
        }

        var prefQuality = getDefaultQuality();
        var playerMode = getPlayerMode();
        var canBridgeThisCam = shouldUseBridge() && (cam.source === 'bridge' || isValidPrivateIp(cam.ip));
        var useHls = canBridgeThisCam && playerMode !== 'rtsp' && forceMode !== 'direct_live' && forceMode !== 'rtsp';

        if (forceMode === 'rtsp' || (!useHls && playerMode === 'rtsp')) {
            launchDirectRtspPlayer(cam, allCameras);
            return;
        }

        if (!useHls) {
            // Direct mode on LG WebOS / Tizen / Browser without PC: open built-in HTTP Digest / MJPEG Live Viewer
            openDirectLiveViewer(cam, allCameras);
            return;
        }

        var procMode = getHlsProcessingMode();
        var procLabel = procMode === 'original' ? 'Оригинал' : 'Чёткий HD 16:9';
        notify('Запуск ' + procLabel + ' (' + cam.name + ')...');

        var payload = cam.source === 'bridge'
            ? { cameraId: cam.cameraId, quality: prefQuality, processing: procMode }
            : {
                ip: cam.ip,
                httpPort: cam.httpPort,
                rtspPort: cam.rtspPort,
                channelNumber: cam.channelNumber,
                username: cam.username,
                password: cam.password,
                label: cam.name,
                quality: prefQuality,
                processing: procMode
            };

        httpJson('POST', getBridgeUrl() + '/api/lampa/stream/live', payload, 9000, function (res) {
            if (!res || !res.ok || !res.hlsUrl) {
                notify('Ошибка потока шлюза: ' + (res && res.error ? res.error : 'нет ответа'));
                return;
            }
            var base = getBridgeUrl();
            var urlMain = res.hlsUrlMain ? (base + res.hlsUrlMain) : (base + res.hlsUrl);
            var urlSub = res.hlsUrlSub ? (base + res.hlsUrlSub) : urlMain;
            var startUrl = prefQuality === 'sub' ? urlSub : urlMain;
            var activeProc = res.processing === 'original' ? 'Оригинал' : '16:9 Деинтерлейс';

            var qualityMap = {};
            qualityMap['HD (' + activeProc + ')'] = urlMain;
            qualityMap['SD (Лёгкий)'] = urlSub;

            Lampa.Player.play({
                title: cam.name + ' · ' + activeProc,
                url: startUrl,
                quality: qualityMap
            });
        }, function (err, status) {
            if (status === 401) {
                notify('Шлюз Vektor NVR требует пароль! Введите ключ в Настройках.');
            } else {
                notify('Не удалось открыть поток: ' + err);
            }
        });
    }

    function playHikvisionArchiveSegment(cam, segment, allSegments) {
        if (cam && cam.deviceKind === 'cloud') {
            notify('Просмотр архива доступен в локальном режиме или через шлюз Vektor NVR');
            return;
        }
        var playerMode = getPlayerMode();
        var canBridge = shouldUseBridge() && (cam.source === 'bridge' || isValidPrivateIp(cam.ip));
        var useHls = canBridge && playerMode !== 'rtsp';
        var titleStr = cam.name + ' · Архив ' + formatIsoToLocalHms(segment.startTime) + '–' + formatIsoToLocalHms(segment.endTime);

        if (!useHls) {
            var directUrl = buildDirectPlaybackRtsp(
                cam,
                new Date(segment.startTime),
                new Date(segment.endTime),
                segment.playbackUri
            );
            var directPlaylist = [];
            for (var i = 0; i < (allSegments || []).length; i++) {
                var seg = allSegments[i];
                directPlaylist.push({
                    title: cam.name + ' · ' + formatIsoToLocalHms(seg.startTime) + '–' + formatIsoToLocalHms(seg.endTime),
                    url: buildDirectPlaybackRtsp(cam, new Date(seg.startTime), new Date(seg.endTime), seg.playbackUri)
                });
            }
            notify('Запуск записи Hikvision (RTSP)...');
            Lampa.Player.play({ title: titleStr, url: directUrl });
            if (directPlaylist.length > 1 && Lampa.Player.playlist) {
                Lampa.Player.playlist(directPlaylist);
            }
            return;
        }

        notify('Загрузка записи с регистратора Hikvision...');
        var procMode = getHlsProcessingMode();
        var payload = cam.source === 'bridge'
            ? {
                cameraId: cam.cameraId,
                channelNumber: cam.channelNumber,
                playbackUri: segment.playbackUri,
                startTime: segment.startTime,
                endTime: segment.endTime,
                processing: procMode,
                label: titleStr
            }
            : {
                ip: cam.ip,
                httpPort: cam.httpPort,
                rtspPort: cam.rtspPort,
                channelNumber: cam.channelNumber,
                username: cam.username,
                password: cam.password,
                playbackUri: segment.playbackUri,
                startTime: segment.startTime,
                endTime: segment.endTime,
                processing: procMode,
                label: titleStr
            };

        httpJson('POST', getBridgeUrl() + '/api/lampa/stream/playback', payload, 10000, function (res) {
            if (!res || !res.ok || !res.hlsUrl) {
                notify('Ошибка архива: ' + (res && res.error ? res.error : 'нет ответа'));
                return;
            }
            Lampa.Player.play({
                title: titleStr,
                url: getBridgeUrl() + res.hlsUrl
            });
        }, function (err) {
            notify('Ошибка воспроизведения архива: ' + err);
        });
    }

    // -------------------------------------------------------------------------
    // Direct Mode Hikvision Archive Search (fallback via Lampa.Reguest / XML)
    // -------------------------------------------------------------------------

    function parseHikvisionSearchXml(xmlText, trackId, channelNumber, dayStartMs) {
        var items = [];
        var regex = /<searchMatchItem\b[\s\S]*?<\/searchMatchItem>/gi;
        var m;
        while ((m = regex.exec(String(xmlText || ''))) !== null) {
            var blk = m[0];
            var st = (blk.match(/<startTime[^>]*>([^<]+)<\/startTime>/i) || [])[1] || '';
            var et = (blk.match(/<endTime[^>]*>([^<]+)<\/endTime>/i) || [])[1] || '';
            var uri = ((blk.match(/<playbackURI[^>]*>([^<]+)<\/playbackURI>/i) || [])[1] || '').replace(/&amp;/g, '&');
            if (!st || !et || !uri) continue;
            var sMs = Date.parse(st);
            var eMs = Date.parse(et);
            if (isNaN(sMs) || isNaN(eMs)) continue;
            var sizeM = uri.match(/[?&]size=(\d+)/i);
            items.push({
                id: 'direct-' + sMs + '-' + items.length,
                trackId: trackId,
                channelNumber: channelNumber || 1,
                startTime: new Date(sMs).toISOString(),
                endTime: new Date(eMs).toISOString(),
                startMinute: Math.max(0, Math.min(1439, Math.floor((sMs - dayStartMs) / 60000))),
                endMinute: Math.max(1, Math.min(1440, Math.ceil((eMs - dayStartMs) / 60000))),
                durationSec: Math.max(1, Math.round((eMs - sMs) / 1000)),
                sizeBytes: sizeM ? parseInt(sizeM[1], 10) : 0,
                recordType: /motion|vmd/i.test(blk) ? 'motion' : (/alarm/i.test(blk) ? 'alarm' : 'continuous'),
                playbackUri: uri
            });
        }
        return items;
    }

    function searchHikvisionArchiveDirect(cam, dateYmd, cb) {
        var parts = dateYmd.split('-');
        var yr = parseInt(parts[0], 10);
        var mo = parseInt(parts[1], 10) - 1;
        var dy = parseInt(parts[2], 10);
        var startDt = new Date(yr, mo, dy, 0, 0, 0);
        var endDt = new Date(yr, mo, dy, 23, 59, 59);
        var startIso = startDt.toISOString().replace(/\.\d{3}Z$/, 'Z');
        var endIso = endDt.toISOString().replace(/\.\d{3}Z$/, 'Z');
        var trackId = String(cam.channelNumber || 1) + '01';
        var dayStartMs = startDt.getTime();

        var xmlBody =
            '<?xml version="1.0" encoding="utf-8"?>' +
            '<CMSearchDescription version="2.0" xmlns="http://www.isapi.org/ver20/XMLSchema">' +
            '<searchID>VEKTOR-TV-' + Date.now() + '</searchID>' +
            '<trackList><trackID>' + trackId + '</trackID></trackList>' +
            '<timeSpanList><timeSpan><startTime>' + startIso + '</startTime><endTime>' + endIso + '</endTime></timeSpan></timeSpanList>' +
            '<maxResults>60</maxResults>' +
            '<searchResultPostion>0</searchResultPostion>' +
            '<metadataList><metadataDescriptor>//recordType.meta.std-cgi.com</metadataDescriptor></metadataList>' +
            '</CMSearchDescription>';

        // First try direct XHR with full HTTP Digest MD5 authentication
        xhrHikvisionDirect('POST', cam, '/ISAPI/ContentMgmt/search', {
            responseType: 'text',
            contentType: 'application/xml',
            body: xmlBody,
            timeoutMs: 6500
        }, function (res) {
            if (res && res.ok) {
                cb({
                    ok: true,
                    items: parseHikvisionSearchXml(res.text, trackId, cam.channelNumber, dayStartMs),
                    trackIdUsed: trackId
                });
                return;
            }
            if (res && res.authFailed) {
                cb({ ok: false, items: [], error: res.error });
                return;
            }
            if (!window.Lampa || !Lampa.Reguest) {
                cb({
                    ok: false,
                    corsBlocked: true,
                    items: [],
                    error: 'Прямой ISAPI-запрос архива заблокирован браузером ТВ (CORS). Используйте быстрый переход по часам ниже или локальный шлюз Vektor NVR.'
                });
                return;
            }
            var authBasic = buildBasicAuthHeader(cam.username || 'admin', cam.password || '');
            var net = new Lampa.Reguest();
            net.timeout(6000);
            var targetUrl = 'http://' + cam.ip + ':' + (cam.httpPort || 80) + '/ISAPI/ContentMgmt/search';
            net.native(
                targetUrl,
                function (xmlText) {
                    cb({
                        ok: true,
                        items: parseHikvisionSearchXml(xmlText, trackId, cam.channelNumber, dayStartMs),
                        trackIdUsed: trackId
                    });
                },
                function () {
                    cb({
                        ok: false,
                        corsBlocked: true,
                        items: [],
                        error: 'Прямой ISAPI-запрос с ТВ ограничен (Digest/CORS). Используйте быстрый переход по часам ниже или локальный шлюз Vektor NVR.'
                    });
                },
                xmlBody,
                {
                    dataType: 'text',
                    headers: authBasic ? { 'Content-Type': 'application/xml', Authorization: authBasic } : { 'Content-Type': 'application/xml' }
                }
            );
        });
    }

    function queryHikvisionArchive(cam, dateYmd, cb) {
        if (shouldUseBridge()) {
            var payload = cam.source === 'bridge'
                ? { cameraId: cam.cameraId, channelNumber: cam.channelNumber, date: dateYmd, tzOffsetMinutes: new Date().getTimezoneOffset() }
                : {
                    ip: cam.ip,
                    httpPort: cam.httpPort,
                    username: cam.username,
                    password: cam.password,
                    channelNumber: cam.channelNumber,
                    date: dateYmd,
                    tzOffsetMinutes: new Date().getTimezoneOffset()
                };
            httpJson('POST', getBridgeUrl() + '/api/lampa/hikvision/recordings', payload, 12000, function (res) {
                cb(res || { ok: false, items: [], error: 'Пустой ответ сервера' });
            }, function (err) {
                cb({ ok: false, items: [], error: err });
            });
            return;
        }
        searchHikvisionArchiveDirect(cam, dateYmd, cb);
    }

    // -------------------------------------------------------------------------
    // Direct Browser/TV Subnet Scanner (Auto-Gateway + HTTP :80 + Vektor :3000)
    // -------------------------------------------------------------------------

    var COMMON_SUBNETS = ['192.168.1', '192.168.0', '192.168.100', '192.168.31', '192.168.8', '192.168.2', '10.0.0'];

    function detectLocalSubnetViaWebRTC(cb) {
        var RTCPeer = window.RTCPeerConnection || window.webkitRTCPeerConnection || window.mozRTCPeerConnection;
        if (!RTCPeer) {
            cb('');
            return;
        }
        var done = false;
        var pc = null;
        function finish(prefix) {
            if (done) return;
            done = true;
            try { if (pc) pc.close(); } catch (e) {}
            cb(prefix || '');
        }
        var timer = setTimeout(function () { finish(''); }, 1200);
        try {
            pc = new RTCPeer({ iceServers: [] });
            try { pc.createDataChannel('vk'); } catch (e2) {}
            pc.onicecandidate = function (evt) {
                if (!evt || !evt.candidate || !evt.candidate.candidate) return;
                var m = evt.candidate.candidate.match(/\b((?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3})\.\d{1,3}\b/);
                if (m && m[1]) {
                    clearTimeout(timer);
                    finish(m[1]);
                }
            };
            pc.createOffer().then(function (offer) {
                return pc.setLocalDescription(offer);
            }).catch(function () {
                clearTimeout(timer);
                finish('');
            });
        } catch (err) {
            clearTimeout(timer);
            finish('');
        }
    }

    function probeHttpNoCors(url, timeoutMs, cb) {
        var settled = false;
        var startedAt = Date.now();
        function finish(ok) {
            if (settled) return;
            settled = true;
            cb(ok, Date.now() - startedAt);
        }
        var timer = setTimeout(function () { finish(false); }, timeoutMs || 1800);

        if (typeof fetch === 'function') {
            var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
            if (ctrl) setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, Math.max(400, (timeoutMs || 1800) - 80));
            fetch(url, {
                method: 'GET',
                mode: 'no-cors',
                cache: 'no-store',
                signal: ctrl ? ctrl.signal : undefined
            }).then(function () {
                clearTimeout(timer);
                finish(true);
            }, function () {
                clearTimeout(timer);
                finish(false);
            });
        } else {
            var img = new Image();
            img.onload = function () { clearTimeout(timer); finish(true); };
            img.onerror = function () {
                var elapsed = Date.now() - startedAt;
                clearTimeout(timer);
                finish(elapsed < 450);
            };
            img.src = url + (url.indexOf('?') >= 0 ? '&' : '?') + 't=' + Date.now();
        }
    }

    function probeVektorBridgeAtIp(ip, cb) {
        httpJson('GET', 'http://' + ip + ':3000/api/lampa/ping', null, 1100, function (data) {
            if (data && data.ok) {
                cb({
                    ip: ip,
                    isVektorBridge: true,
                    bridgeUrl: 'http://' + ip + ':3000',
                    cameraCount: data.cameraCount || 0,
                    hint: 'Сервер Vektor NVR (:3000)'
                });
            } else {
                cb(null);
            }
        }, function () {
            cb(null);
        });
    }

    function probeSingleHostDirect(ip, done) {
        var bridgeChecked = false;
        var httpChecked = false;
        var bridgeHit = null;
        var httpHit = null;
        var emitted = false;

        function maybeFinish() {
            if (emitted) return;
            if (!bridgeChecked || !httpChecked) return;
            emitted = true;
            if (bridgeHit) {
                done(bridgeHit);
            } else if (httpHit) {
                done(httpHit);
            } else {
                done(null);
            }
        }

        probeVektorBridgeAtIp(ip, function (res) {
            bridgeChecked = true;
            bridgeHit = res;
            maybeFinish();
        });

        probeHttpNoCors('http://' + ip + '/', 1700, function (ok, latencyMs) {
            httpChecked = true;
            if (ok) {
                var isGateway = ip.slice(-2) === '.1';
                httpHit = {
                    ip: ip,
                    isVektorBridge: false,
                    hint: isGateway ? 'HTTP :80 (Роутер / Узел)' : 'HTTP :80 (Hikvision DVR / IP-камера / Веб)',
                    latencyMs: latencyMs
                };
            }
            maybeFinish();
        });
    }

    function autoDetectActiveSubnet(preferredPrefix, cb) {
        var cleanPref = String(preferredPrefix || '').replace(/\.+$/, '');
        var ordered = [];
        if (/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(cleanPref)) ordered.push(cleanPref);
        for (var i = 0; i < COMMON_SUBNETS.length; i++) {
            if (ordered.indexOf(COMMON_SUBNETS[i]) < 0) ordered.push(COMMON_SUBNETS[i]);
        }

        detectLocalSubnetViaWebRTC(function (rtcPrefix) {
            if (rtcPrefix && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(rtcPrefix)) {
                cb(rtcPrefix, 'webrtc');
                return;
            }
            // Fast parallel probe of .1 gateways across common LAN subnets
            var remaining = ordered.length;
            var matched = {};
            var finished = false;
            for (var j = 0; j < ordered.length; j++) {
                (function (pfx) {
                    probeHttpNoCors('http://' + pfx + '.1/', 1500, function (ok) {
                        if (ok) matched[pfx] = true;
                        remaining -= 1;
                        if (remaining <= 0 && !finished) {
                            finished = true;
                            for (var k = 0; k < ordered.length; k++) {
                                if (matched[ordered[k]]) {
                                    cb(ordered[k], 'gateway');
                                    return;
                                }
                            }
                            cb(ordered[0] || '192.168.1', 'fallback');
                        }
                    });
                })(ordered[j]);
            }
        });
    }

    function runDirectSubnetScan(subnetPrefix, onProgress, onComplete) {
        var prefix = String(subnetPrefix || '192.168.1').replace(/\.+$/, '');
        var parts = prefix.split('.');
        if (parts.length !== 3) prefix = '192.168.1';

        var found = [];
        var current = 1;
        var total = 254;
        var completed = 0;
        var concurrency = 10;
        var cancelled = false;

        function sortFound(list) {
            list.sort(function (a, b) {
                if (a.isVektorBridge && !b.isVektorBridge) return -1;
                if (!a.isVektorBridge && b.isVektorBridge) return 1;
                var pa = parseInt(a.ip.split('.')[3], 10);
                var pb = parseInt(b.ip.split('.')[3], 10);
                return pa - pb;
            });
        }

        function nextBatch() {
            if (cancelled) return;
            if (current > total) {
                if (completed >= total) {
                    sortFound(found);
                    onComplete(found);
                }
                return;
            }
            var ip = prefix + '.' + current;
            current += 1;
            probeSingleHostDirect(ip, function (res) {
                if (cancelled) return;
                completed += 1;
                if (res) found.push(res);
                if (onProgress) onProgress(completed, total, found.length, res);
                if (completed >= total) {
                    sortFound(found);
                    onComplete(found);
                } else {
                    nextBatch();
                }
            });
        }

        for (var i = 0; i < concurrency; i++) {
            nextBatch();
        }
        return function cancel() { cancelled = true; };
    }

    // -------------------------------------------------------------------------
    // Styles (10-Foot Dark Control Room with Safe TV Overscan Padding)
    // -------------------------------------------------------------------------

    function injectStyles() {
        var existing = document.getElementById('vektor-cctv-styles');
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
        var css = '' +
            '.vk-tv-root { padding: 0.8em 3.5em 5em 3.5em; box-sizing: border-box; width: 100%; color: #E2E8F0; font-variant-numeric: tabular-nums; }' +
            '.vk-tv-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 1em; padding: 1.1em 0 1.2em; border-bottom: 1px solid #1F2A3C; margin-bottom: 1.4em; }' +
            '.vk-tv-title-group { display: flex; flex-direction: column; gap: 0.25em; }' +
            '.vk-tv-title { font-size: 1.75em; font-weight: 700; color: #FFFFFF; letter-spacing: -0.01em; }' +
            '.vk-tv-subtitle { font-size: 0.92em; color: #8B9BB4; }' +
            '.vk-tv-toolbar { display: flex; flex-wrap: wrap; gap: 0.65em; align-items: center; }' +
            '.vk-tv-btn { display: inline-flex; align-items: center; gap: 0.55em; padding: 0.68em 1.15em; background: #151C28; border: 1px solid #263449; border-radius: 0.45em; color: #E2E8F0; font-size: 0.95em; font-weight: 600; cursor: pointer; transition: transform 0.14s ease, background 0.14s ease, border-color 0.14s ease; white-space: nowrap; }' +
            '.vk-tv-btn.vk-primary { background: #2563EB; border-color: #3B82F6; color: #FFFFFF; }' +
            '.vk-tv-btn.vk-active { background: #1E3A8A; border-color: #60A5FA; color: #FFFFFF; }' +
            '.vk-tv-btn.vk-danger { background: #2A1215; border-color: #7F1D1D; color: #FCA5A5; }' +
            '.vk-tv-btn.focus, .vk-tv-btn:hover { background: #FFFFFF; color: #080B10; border-color: #FFFFFF; transform: scale(1.03); }' +

            '.vk-tv-grid { display: flex; flex-wrap: wrap; margin: -0.65em; }' +
            '.vk-tv-col-2 { width: 50%; padding: 0.65em; box-sizing: border-box; }' +
            '.vk-tv-col-3 { width: 33.3333%; padding: 0.65em; box-sizing: border-box; }' +
            '.vk-tv-col-4 { width: 25%; padding: 0.65em; box-sizing: border-box; }' +

            '.vk-tv-card { background: #0F141D; border: 1px solid #1F2A3C; border-radius: 0.55em; overflow: hidden; cursor: pointer; transition: transform 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease; }' +
            '.vk-tv-card.focus, .vk-tv-card:hover { border-color: #FFFFFF; box-shadow: 0 0 0 3px #FFFFFF, 0 0 0 6px #2563EB; transform: scale(1.02); z-index: 5; position: relative; }' +
            '.vk-tv-thumb { position: relative; width: 100%; padding-top: 56.25%; background: #080B10; overflow: hidden; }' +
            '.vk-tv-thumb img { position: absolute; top: 0; left: 0; width: 100%; height: 100%; object-fit: fill; display: block; }' +
            '.vk-tile-layer { position: absolute; top: 0; left: 0; width: 100%; height: 100%; object-fit: fill; display: block; opacity: 0; pointer-events: none; transition: opacity 0.08s linear; background: #000000; }' +
            '.vk-tile-layer.vk-visible { opacity: 1; z-index: 2; }' +
            '.vk-tv-thumb-placeholder { position: absolute; top: 0; right: 0; bottom: 0; left: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.4em; color: #64748B; font-size: 0.9em; padding: 0.6em; text-align: center; z-index: 1; }' +
            '.vk-tv-thumb-osd { position: absolute; left: 0; right: 0; bottom: 0; padding: 1.6em 0.85em 0.6em; background: linear-gradient(to top, rgba(8,11,16,0.92), rgba(8,11,16,0)); display: flex; justify-content: space-between; align-items: flex-end; font-size: 0.85em; color: #CBD5E1; z-index: 3; pointer-events: none; }' +
            '.vk-tv-card-body { padding: 0.85em 1em; display: flex; flex-direction: column; gap: 0.3em; }' +
            '.vk-tv-card-title { font-size: 1.08em; font-weight: 600; color: #FFFFFF; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }' +
            '.vk-tv-card-meta { font-size: 0.86em; color: #8B9BB4; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }' +
            '.vk-tv-status-ok { color: #4ADE80; font-weight: 600; }' +
            '.vk-tv-status-warn { color: #F59E0B; font-weight: 600; }' +
            '.vk-tv-status-err { color: #F87171; font-weight: 600; }' +

            '.vk-tv-empty { background: #0F141D; border: 1px solid #1F2A3C; border-radius: 0.6em; padding: 2.8em 2em; text-align: center; max-width: 46em; margin: 2em auto; }' +
            '.vk-tv-empty h2 { font-size: 1.5em; font-weight: 700; color: #FFFFFF; margin: 0 0 0.5em; }' +
            '.vk-tv-empty p { font-size: 1em; color: #94A3B8; line-height: 1.5; margin: 0 0 1.4em; }' +
            '.vk-tv-empty-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.8em; }' +

            '.vk-tv-timeline-box { background: #0F141D; border: 1px solid #1F2A3C; border-radius: 0.55em; padding: 1em 1.2em; margin-bottom: 1.2em; }' +
            '.vk-tv-timeline-bar { position: relative; height: 2.1em; background: #080B10; border: 1px solid #1F2A3C; border-radius: 0.35em; overflow: hidden; margin: 0.65em 0 0.45em; }' +
            '.vk-tv-timeline-seg { position: absolute; top: 0; bottom: 0; background: #2563EB; min-width: 2px; }' +
            '.vk-tv-timeline-seg.vk-motion { background: #D97706; }' +
            '.vk-tv-timeline-seg.vk-alarm { background: #DC2626; }' +
            '.vk-tv-timeline-hours { display: flex; justify-content: space-between; font-size: 0.78em; color: #64748B; }' +

            '.vk-tv-list { display: flex; flex-direction: column; gap: 0.55em; }' +
            '.vk-tv-row { display: flex; align-items: center; justify-content: space-between; gap: 1em; padding: 0.9em 1.2em; background: #0F141D; border: 1px solid #1F2A3C; border-radius: 0.5em; cursor: pointer; transition: transform 0.14s ease, border-color 0.14s ease, background 0.14s ease; }' +
            '.vk-tv-row.focus, .vk-tv-row:hover { background: #1B2942; border-color: #FFFFFF; box-shadow: 0 0 0 2px #FFFFFF; transform: scale(1.01); }' +
            '.vk-tv-row-main { display: flex; flex-direction: column; gap: 0.22em; min-width: 0; }' +
            '.vk-tv-row-title { font-size: 1.05em; font-weight: 600; color: #FFFFFF; }' +
            '.vk-tv-row-sub { font-size: 0.88em; color: #8B9BB4; }' +
            '.vk-tv-row-right { font-size: 0.92em; color: #CBD5E1; font-weight: 600; white-space: nowrap; }' +

            '.vk-tv-section-label { font-size: 0.92em; font-weight: 600; color: #94A3B8; margin: 1.2em 0 0.6em; }' +
            '.vk-tv-multi-grid { display: flex; flex-wrap: wrap; margin: -0.35em; }' +
            '.vk-tv-multi-cell-4 { width: 50%; padding: 0.35em; box-sizing: border-box; }' +
            '.vk-tv-multi-cell-6 { width: 33.3333%; padding: 0.35em; box-sizing: border-box; }' +
            '.vk-tv-notice { background: #151C28; border: 1px solid #263449; border-radius: 0.5em; padding: 0.9em 1.15em; margin-bottom: 1.1em; color: #CBD5E1; font-size: 0.92em; line-height: 1.45; }' +
            '.vk-tv-backtop-wrap { display: flex; justify-content: center; margin-top: 1.6em; }' +
            '.vk-tv-scrollbar { position: fixed; top: 5.5em; right: 0.8em; bottom: 2.5em; width: 6px; background: rgba(31,42,60,0.75); border-radius: 4px; z-index: 40; pointer-events: none; display: none; }' +
            '.vk-tv-scrollbar-thumb { position: absolute; left: 0; right: 0; top: 0; height: 24%; background: #3B82F6; border-radius: 4px; transition: top 0.16s ease, height 0.16s ease; }' +

            '.vk-live-wrap { position: fixed; top: 0; right: 0; bottom: 0; left: 0; background: #000000; z-index: 95; display: flex; flex-direction: column; padding: 1.1em 2.8em 1.3em 2.8em; box-sizing: border-box; color: #E2E8F0; }' +
            '.vk-live-top { display: flex; align-items: center; justify-content: space-between; gap: 1em; padding-bottom: 0.7em; }' +
            '.vk-live-title { font-size: 1.38em; font-weight: 700; color: #FFFFFF; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }' +
            '.vk-live-meta { font-size: 0.88em; color: #94A3B8; font-variant-numeric: tabular-nums; white-space: nowrap; }' +
            '.vk-live-stage { flex: 1; min-height: 0; position: relative; background: #000000; border: 1px solid #1F2A3C; border-radius: 0.45em; overflow: hidden; display: flex; align-items: center; justify-content: center; }' +
            '.vk-live-frame-box { position: relative; background: #000000; overflow: hidden; display: none; flex-shrink: 0; }' +
            '.vk-live-layer { position: absolute; top: 0; left: 0; width: 100%; height: 100%; display: block; opacity: 0; background: #000000; pointer-events: none; object-fit: fill; }' +
            '.vk-live-layer.vk-visible { opacity: 1; z-index: 2; }' +
            '.vk-live-frame-box.vk-aspect-original .vk-live-layer { object-fit: contain; }' +
            '.vk-live-canvas { position: absolute; top: 0; left: 0; width: 100%; height: 100%; display: none; z-index: 3; background: #000000; object-fit: fill; }' +
            '.vk-live-frame-box.vk-aspect-original .vk-live-canvas { object-fit: contain; }' +
            '.vk-live-diag { max-width: 44em; padding: 1.8em 2em; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 0.8em; z-index: 5; }' +
            '.vk-live-diag-title { font-size: 1.25em; font-weight: 700; color: #FFFFFF; }' +
            '.vk-live-diag-text { font-size: 0.95em; color: #94A3B8; line-height: 1.5; }' +
            '.vk-live-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 0.55em; padding-top: 0.85em; }';

        var style = document.createElement('style');
        style.id = 'vektor-cctv-styles';
        style.type = 'text/css';
        style.appendChild(document.createTextNode(css));
        document.head.appendChild(style);
    }

    // -------------------------------------------------------------------------
    // Native Lampa Keyboard Wizard: Add / Edit Hikvision DVR or IP Camera
    // -------------------------------------------------------------------------

    function openDeviceWizard(existingDevice, onSaved) {
        var isExistingSaved = Boolean(existingDevice && existingDevice.id && findLocalDeviceById(existingDevice.id));
        var dev = existingDevice ? {
            id: existingDevice.id || ('dev-' + Date.now()),
            name: existingDevice.name || (existingDevice.deviceKind === 'cloud' ? 'Облако Hikvision' : 'Hikvision DVR'),
            deviceKind: existingDevice.deviceKind || 'dvr',
            ip: existingDevice.ip || '192.168.1.64',
            useHttps: Boolean(existingDevice.useHttps),
            httpPort: existingDevice.httpPort || (existingDevice.useHttps ? 443 : 80),
            rtspPort: existingDevice.rtspPort || 554,
            username: existingDevice.username || 'admin',
            password: existingDevice.password || '',
            channelCount: existingDevice.channelCount || (existingDevice.deviceKind === 'camera' ? 1 : 8),
            model: existingDevice.model || (existingDevice.deviceKind === 'cloud' ? 'Hikvision Cloud' : 'Hikvision'),
            channelNames: existingDevice.channelNames || [],
            cloudRegion: existingDevice.cloudRegion || 'eu',
            cloudSerial: existingDevice.cloudSerial || '',
            cloudVerifyCode: existingDevice.cloudVerifyCode || '',
            cloudAppKey: existingDevice.cloudAppKey || '',
            cloudAppSecret: existingDevice.cloudAppSecret || '',
            cloudAccessToken: existingDevice.cloudAccessToken || ''
        } : {
            id: 'dev-' + Date.now(),
            name: 'Hikvision DVR',
            deviceKind: 'dvr',
            ip: String(getPref(KEYS.SCAN_SUBNET, '192.168.1')) + '.64',
            useHttps: false,
            httpPort: 80,
            rtspPort: 554,
            username: 'admin',
            password: '',
            channelCount: 8,
            model: 'Hikvision DVR/NVR',
            channelNames: [],
            cloudRegion: 'eu',
            cloudSerial: '',
            cloudVerifyCode: '',
            cloudAppKey: '',
            cloudAppSecret: '',
            cloudAccessToken: ''
        };

        function openCloudHelpModal() {
            var helpWrap = $(
                '<div class="vk-tv-list" style="padding:0.4em 0;">' +
                    '<div class="vk-tv-notice" style="margin-bottom:0.8em;">' +
                        '<b>Как подключить облако Hikvision / EZVIZ с телевизора из другой сети:</b><br/><br/>' +
                        '1. <b>Серийный номер (9 символов)</b> и <b>Код подтверждения (6 букв, Verification Code)</b> указаны на наклейке снизу регистратора Hikvision и в меню регистратора: Настройки → Сеть → Доступ к платформе (Hik-Connect).<br/><br/>' +
                        '2. <b>AppKey и AppSecret</b> (или готовый <b>Access Token</b>) выдаются в кабинете разработчика EZVIZ Open Platform (open.ezvizlife.com) для вашего аккаунта, куда привязан регистратор.<br/><br/>' +
                        '3. Если на роутере дома настроен <b>Hik-Connect DDNS</b> или внешний IP — выберите тип «DVR/NVR (IP или DDNS)» и просто введите домен/IP без облачных ключей.<br/><br/>' +
                        '4. Если дома работает ПК с <b>Vektor NVR</b> — включите «Удалённый доступ» в программе на ПК и введите адрес шлюза и пароль в настройках плагина.' +
                    '</div>' +
                '</div>'
            );
            var closeRow = $('<div class="vk-tv-row selector"><div class="vk-tv-row-main"><div class="vk-tv-row-title">Понятно, вернуться к настройке</div></div><div class="vk-tv-row-right">OK</div></div>');
            closeRow.on('hover:enter', function () {
                Lampa.Modal.close();
                renderModal();
            });
            helpWrap.append(closeRow);
            Lampa.Modal.open({
                title: 'Справка по облаку Hikvision / EZVIZ',
                html: helpWrap,
                size: 'medium',
                onBack: function () {
                    Lampa.Modal.close();
                    renderModal();
                }
            });
        }

        function renderModal() {
            var wrap = $('<div class="vk-tv-list" style="padding:0.4em 0;"></div>');

            function addField(label, valueText, onClick, subText) {
                var row = $(
                    '<div class="vk-tv-row selector">' +
                        '<div class="vk-tv-row-main">' +
                            '<div class="vk-tv-row-title">' + escHtml(label) + '</div>' +
                            (subText ? '<div class="vk-tv-row-sub">' + escHtml(subText) + '</div>' : '') +
                        '</div>' +
                        '<div class="vk-tv-row-right">' + escHtml(valueText) + '</div>' +
                    '</div>'
                );
                row.on('hover:enter', onClick);
                wrap.append(row);
            }

            var kindLabel = dev.deviceKind === 'cloud'
                ? 'Облако Hikvision / EZVIZ (другая сеть)'
                : (dev.deviceKind === 'camera'
                    ? 'Отдельная IP-камера (IP или DDNS)'
                    : 'Видеорегистратор Hikvision (IP или DDNS)');

            addField('Тип подключения', kindLabel, function () {
                if (dev.deviceKind === 'dvr') {
                    dev.deviceKind = 'camera';
                    dev.channelCount = 1;
                } else if (dev.deviceKind === 'camera') {
                    dev.deviceKind = 'cloud';
                    if (dev.channelCount < 2) dev.channelCount = 8;
                    if (dev.name === 'Hikvision DVR') dev.name = 'Облако Hikvision';
                    dev.model = 'Hikvision Cloud';
                } else {
                    dev.deviceKind = 'dvr';
                    if (dev.channelCount < 2) dev.channelCount = 8;
                    if (dev.name === 'Облако Hikvision') dev.name = 'Hikvision DVR';
                    dev.model = 'Hikvision DVR/NVR';
                }
                Lampa.Modal.close();
                renderModal();
            });

            addField('Название', dev.name, function () {
                openModalInput({ title: 'Название устройства', value: dev.name, free: true, nosave: true }, function (v) {
                    if (v && String(v).trim()) dev.name = String(v).trim();
                }, renderModal);
            });

            if (dev.deviceKind === 'cloud') {
                var regionOrder = ['eu', 'global', 'sg', 'us', 'ru', 'cn'];
                addField('Регион облака', getCloudRegionLabel(dev.cloudRegion), function () {
                    var idx = regionOrder.indexOf(dev.cloudRegion);
                    dev.cloudRegion = regionOrder[(idx + 1) % regionOrder.length];
                    Lampa.Modal.close();
                    renderModal();
                }, 'Должен совпадать с регионом вашего аккаунта Hik-Connect / EZVIZ');

                addField('Серийный номер (Serial)', dev.cloudSerial || 'Не указан', function () {
                    openModalInput({ title: 'Серийный номер DVR (9 символов, напр. C12345678)', value: dev.cloudSerial, free: true, nosave: true }, function (v) {
                        if (v !== undefined && v !== null) dev.cloudSerial = String(v).trim().toUpperCase();
                    }, renderModal);
                });

                addField('Код подтверждения (Verification Code)', dev.cloudVerifyCode ? '•••••• (задан)' : 'Не задан', function () {
                    openModalInput({ title: '6-значный код шифрования потока с наклейки DVR', value: dev.cloudVerifyCode, free: true, nosave: true }, function (v) {
                        if (v !== undefined && v !== null) dev.cloudVerifyCode = String(v).trim();
                    }, renderModal);
                }, 'Нужен если на регистраторе включено шифрование потока');

                addField('AppKey (EZVIZ Open Platform)', dev.cloudAppKey ? (String(dev.cloudAppKey).slice(0, 6) + '…') : 'Не задан', function () {
                    openModalInput({ title: 'AppKey из кабинета EZVIZ Open Platform', value: dev.cloudAppKey, free: true, nosave: true }, function (v) {
                        if (v !== undefined && v !== null) dev.cloudAppKey = String(v).trim();
                    }, renderModal);
                });

                addField('AppSecret (EZVIZ Open Platform)', dev.cloudAppSecret ? '•••••• (задан)' : 'Не задан', function () {
                    openModalInput({ title: 'AppSecret из кабинета EZVIZ Open Platform', value: dev.cloudAppSecret, free: true, nosave: true }, function (v) {
                        if (v !== undefined && v !== null) dev.cloudAppSecret = String(v).trim();
                    }, renderModal);
                });

                addField('Access Token (вместо AppKey/Secret)', dev.cloudAccessToken ? '•••••• (задан)' : 'Авто по AppKey', function () {
                    openModalInput({ title: 'Готовый Access Token (опционально)', value: dev.cloudAccessToken, free: true, nosave: true }, function (v) {
                        if (v !== undefined && v !== null) dev.cloudAccessToken = String(v).trim();
                    }, renderModal);
                });

                addField('Количество каналов', String(dev.channelCount) + ' кан.', function () {
                    var choices = [4, 8, 16, 32, 1, 2];
                    var idx = choices.indexOf(dev.channelCount);
                    dev.channelCount = choices[(idx + 1) % choices.length];
                    Lampa.Modal.close();
                    renderModal();
                });

                addField('Справка: где взять код и ключи облака', 'Открыть', function () {
                    Lampa.Modal.close();
                    openCloudHelpModal();
                });

                var testCloudBtn = $('<div class="vk-tv-row selector"><div class="vk-tv-row-main"><div class="vk-tv-row-title">Проверить облако (получить HLS для канала 1)</div><div class="vk-tv-row-sub">Проверка серийного номера, кода шифрования и ключей API</div></div><div class="vk-tv-row-right">Тест</div></div>');
                testCloudBtn.on('hover:enter', function () {
                    if (!dev.cloudSerial || dev.cloudSerial.length < 5) {
                        notify('Введите серийный номер регистратора (9 символов)');
                        return;
                    }
                    if (!dev.cloudAccessToken && (!dev.cloudAppKey || !dev.cloudAppSecret)) {
                        notify('Укажите AppKey + AppSecret или готовый Access Token');
                        return;
                    }
                    notify('Проверка облака Hikvision (' + dev.cloudSerial + ')...');
                    resolveCloudCameraLiveUrl({
                        deviceId: dev.id,
                        channelNumber: 1,
                        cloudRegion: dev.cloudRegion,
                        cloudSerial: dev.cloudSerial,
                        cloudVerifyCode: dev.cloudVerifyCode,
                        cloudAppKey: dev.cloudAppKey,
                        cloudAppSecret: dev.cloudAppSecret,
                        cloudAccessToken: dev.cloudAccessToken
                    }, 'main', function (res) {
                        if (res && res.ok) {
                            notify('Облако подключено! Поток HLS готов (' + (res.via === 'bridge' ? 'через шлюз' : 'напрямую') + ')');
                        } else {
                            notify('Ошибка облака: ' + (res && res.error ? res.error : 'нет ответа'));
                        }
                    });
                });
                wrap.append(testCloudBtn);

                var saveCloudRow = $('<div class="vk-tv-row selector" style="background:#2563EB;border-color:#3B82F6;"><div class="vk-tv-row-main"><div class="vk-tv-row-title">Сохранить облачный DVR и открыть камеры</div></div><div class="vk-tv-row-right">Готово</div></div>');
                saveCloudRow.on('hover:enter', function () {
                    if (!dev.cloudSerial || dev.cloudSerial.length < 5) {
                        notify('Введите серийный номер регистратора');
                        return;
                    }
                    if (!dev.cloudAccessToken && (!dev.cloudAppKey || !dev.cloudAppSecret)) {
                        notify('Укажите AppKey + AppSecret или Access Token');
                        return;
                    }
                    dev.ip = 'cloud:' + dev.cloudSerial;
                    dev.model = 'Hikvision Cloud (' + getCloudRegionLabel(dev.cloudRegion) + ')';
                    upsertLocalDevice(dev);
                    Lampa.Modal.close();
                    notify('Облако сохранено: ' + dev.name);
                    if (onSaved) onSaved(dev, 'saved');
                });
                wrap.append(saveCloudRow);
            } else {
                addField('IP-адрес или домен (Hik-Connect DDNS)', dev.ip, function () {
                    openModalInput({ title: 'Локальный IP, внешний IP или домен DDNS', value: dev.ip, free: true, nosave: true }, function (v) {
                        if (v && String(v).trim()) dev.ip = String(v).trim();
                    }, renderModal);
                }, 'Напр. 192.168.1.64 или myhome.hik-connect.com');

                addField('Протокол подключения', dev.useHttps ? 'HTTPS (защищённый)' : 'HTTP (стандартный)', function () {
                    dev.useHttps = !dev.useHttps;
                    if (dev.useHttps && dev.httpPort === 80) dev.httpPort = 443;
                    else if (!dev.useHttps && dev.httpPort === 443) dev.httpPort = 80;
                    Lampa.Modal.close();
                    renderModal();
                }, 'Включите HTTPS для удалённого DDNS / проброса порта 443');

                addField('Логин', dev.username, function () {
                    openModalInput({ title: 'Логин Hikvision (обычно admin)', value: dev.username, free: true, nosave: true }, function (v) {
                        if (v !== undefined && v !== null) dev.username = String(v).trim();
                    }, renderModal);
                });

                addField('Пароль', dev.password ? '•••••• (задан)' : 'Не задан', function () {
                    openModalInput({ title: 'Пароль устройства', value: dev.password, free: true, nosave: true }, function (v) {
                        if (v !== undefined && v !== null) dev.password = String(v);
                    }, renderModal);
                });

                if (dev.deviceKind === 'dvr') {
                    addField('Количество каналов', String(dev.channelCount) + ' кан.', function () {
                        var choices = [4, 8, 16, 32, 1, 2];
                        var idx = choices.indexOf(dev.channelCount);
                        dev.channelCount = choices[(idx + 1) % choices.length];
                        Lampa.Modal.close();
                        renderModal();
                    });
                }

                addField((dev.useHttps ? 'HTTPS' : 'HTTP') + '-порт (ISAPI / фотопоток)', String(dev.httpPort), function () {
                    openModalInput({ title: 'Порт Hikvision (80, 8080 или 443 для HTTPS)', value: String(dev.httpPort), free: true, nosave: true }, function (v) {
                        var p = parseInt(v, 10);
                        if (p > 0 && p <= 65535) dev.httpPort = p;
                    }, renderModal);
                });

                addField('RTSP-порт (для плеера RTSP)', String(dev.rtspPort), function () {
                    openModalInput({ title: 'RTSP порт Hikvision (обычно 554)', value: String(dev.rtspPort), free: true, nosave: true }, function (v) {
                        var p = parseInt(v, 10);
                        if (p > 0 && p <= 65535) dev.rtspPort = p;
                    }, renderModal);
                });

                var probeBtn = $('<div class="vk-tv-row selector"><div class="vk-tv-row-main"><div class="vk-tv-row-title">Проверить пароль и автоопределить каналы (ISAPI)</div><div class="vk-tv-row-sub">Опросить Hikvision напрямую (HTTP Digest) или через шлюз</div></div><div class="vk-tv-row-right">Проверить</div></div>');
                probeBtn.on('hover:enter', function () {
                    if (!isValidHostOrIp(dev.ip)) {
                        notify('Введите корректный IP-адрес или домен (например 192.168.1.64 или home.ddns.net)');
                        return;
                    }
                    notify('Опрос Hikvision ISAPI ' + dev.ip + '...');
                    if (shouldUseBridge() && isValidPrivateIp(dev.ip) && !dev.useHttps) {
                        httpJson('POST', getBridgeUrl() + '/api/lampa/hikvision/inspect', {
                            ip: dev.ip,
                            httpPort: dev.httpPort,
                            rtspPort: dev.rtspPort,
                            username: dev.username,
                            password: dev.password
                        }, 7000, function (info) {
                            if (info && info.ok) {
                                dev.model = info.model || dev.model;
                                if (info.deviceName) dev.name = info.deviceName;
                                dev.channelCount = info.channelCount || dev.channelCount;
                                dev.deviceKind = dev.channelCount > 1 ? 'dvr' : 'camera';
                                dev.channelNames = [];
                                if (Object.prototype.toString.call(info.channels) === '[object Array]') {
                                    for (var k = 0; k < info.channels.length; k++) {
                                        dev.channelNames.push(info.channels[k].name || ('Канал ' + pad2(k + 1)));
                                    }
                                }
                                notify('Подключено: ' + dev.model + ' (' + dev.channelCount + ' кан.)');
                                Lampa.Modal.close();
                                renderModal();
                            } else {
                                notify('Ошибка: ' + (info && info.error ? info.error : 'нет ответа'));
                            }
                        }, function (err) {
                            notify('Ошибка проверки: ' + err);
                        });
                    } else {
                        inspectHikvisionDirect(dev, function (info) {
                            if (info && info.ok) {
                                dev.model = info.model || dev.model;
                                if (info.deviceName) dev.name = info.deviceName;
                                dev.channelCount = info.channelCount || dev.channelCount;
                                dev.deviceKind = dev.channelCount > 1 ? 'dvr' : 'camera';
                                if (info.channelNames && info.channelNames.length) dev.channelNames = info.channelNames;
                                notify('Подключено: ' + dev.model + ' (' + dev.channelCount + ' кан.)');
                                Lampa.Modal.close();
                                renderModal();
                            } else {
                                notify('Проверка ISAPI: ' + (info && info.error ? info.error : 'нет ответа (можно сохранить и открыть камеру)'));
                            }
                        });
                    }
                });
                wrap.append(probeBtn);

                var saveRow = $('<div class="vk-tv-row selector" style="background:#2563EB;border-color:#3B82F6;"><div class="vk-tv-row-main"><div class="vk-tv-row-title">Сохранить и открыть камеры</div></div><div class="vk-tv-row-right">Готово</div></div>');
                saveRow.on('hover:enter', function () {
                    if (!isValidHostOrIp(dev.ip)) {
                        notify('Укажите корректный IP-адрес или домен DDNS');
                        return;
                    }
                    upsertLocalDevice(dev);
                    Lampa.Modal.close();
                    notify('Сохранено: ' + dev.name);
                    if (onSaved) onSaved(dev, 'saved');
                });
                wrap.append(saveRow);
            }

            if (isExistingSaved) {
                var delRow = $('<div class="vk-tv-row selector" style="background:#2A1215;border-color:#7F1D1D;"><div class="vk-tv-row-main"><div class="vk-tv-row-title" style="color:#FCA5A5;">Удалить устройство</div></div><div class="vk-tv-row-right">Удалить</div></div>');
                delRow.on('hover:enter', function () {
                    removeLocalDevice(dev.id);
                    Lampa.Modal.close();
                    notify('Устройство удалено');
                    if (onSaved) onSaved(null, 'deleted');
                });
                wrap.append(delRow);
            }

            Lampa.Modal.open({
                title: isExistingSaved ? 'Настройка устройства' : 'Добавить Hikvision (LAN / DDNS / Облако)',
                html: wrap,
                size: 'medium',
                onBack: function () {
                    Lampa.Modal.close();
                    Lampa.Controller.toggle('content');
                }
            });
        }

        renderModal();
    }

    function navigateToCamerasHome() {
        runtimeState.devicesDirty = true;
        if (runtimeState.homeActiveCount > 0 && window.Lampa && Lampa.Activity && typeof Lampa.Activity.backward === 'function') {
            Lampa.Activity.backward();
            return;
        }
        openHomeScreen();
    }

    // -------------------------------------------------------------------------
    // Component 0: Fullscreen Direct Live Viewer (LG WebOS / Tizen / Browser)
    // -------------------------------------------------------------------------

    function VektorLiveComponent(object) {
        var root = $('<div class="vk-live-wrap"></div>');
        var cameras = (runtimeState.activeLiveCameras && runtimeState.activeLiveCameras.length)
            ? runtimeState.activeLiveCameras
            : getAllCameras();
        var currentIndex = 0;
        var targetKey = (object && object.camKey) || runtimeState.activeLiveCamKey || '';
        for (var ci = 0; ci < cameras.length; ci++) {
            if (cameras[ci].key === targetKey) {
                currentIndex = ci;
                break;
            }
        }
        var quality = getDefaultQuality();
        var aspectMode = getAspectRatioMode();
        var filterMode = getFilterMode();
        var streamMode = 'auto'; // 'auto' | 'mjpeg' | 'snapshot'
        var destroyed = false;
        var streamRunning = false;
        var runningToken = 0;
        var nextFrameTimer = null;
        var activeCancel = null;
        var activeLayerIdx = 0;
        var layerBlobs = ['', ''];
        var frameWidth = 0;
        var frameHeight = 0;
        var lastFrameBytes = 0;
        var observedDimsByQual = {};
        var frameCount = 0;
        var fpsWindowStart = Date.now();
        var currentFps = 0;
        var lastLatencyMs = 0;
        var activeProtocolLabel = 'Подключение...';

        function clearLayerBlobs() {
            for (var b = 0; b < 2; b++) {
                if (layerBlobs[b]) {
                    safeRevokeBlobUrl(layerBlobs[b], 400);
                    layerBlobs[b] = '';
                }
            }
        }

        function stopStream() {
            streamRunning = false;
            runningToken += 1;
            if (nextFrameTimer) {
                clearTimeout(nextFrameTimer);
                nextFrameTimer = null;
            }
            if (activeCancel) {
                try { activeCancel(); } catch (e) {}
                activeCancel = null;
            }
            var layers = root.find('.vk-live-layer');
            for (var li = 0; li < layers.length; li++) {
                var imgNode = layers[li];
                imgNode.onload = null;
                imgNode.onerror = null;
                try { imgNode.style.filter = ''; } catch (e1) {}
                try { imgNode.className = 'vk-live-layer'; } catch (e2) {}
                imgNode.src = '';
            }
            var cv = root.find('.vk-live-canvas')[0];
            if (cv) cv.style.display = 'none';
            clearLayerBlobs();
        }

        function getCurrentCam() {
            if (!cameras.length) return null;
            if (currentIndex < 0) currentIndex = cameras.length - 1;
            if (currentIndex >= cameras.length) currentIndex = 0;
            return cameras[currentIndex];
        }

        function applyAspectGeometry() {
            var stageEl = root.find('.vk-live-stage')[0];
            var boxEl = root.find('.vk-live-frame-box')[0];
            if (!stageEl || !boxEl) return;

            var sw = stageEl.clientWidth || (window.innerWidth ? window.innerWidth - 96 : 1180);
            var sh = stageEl.clientHeight || (window.innerHeight ? window.innerHeight - 160 : 560);
            if (sw < 100 || sh < 100) return;

            if (aspectMode === 'original') {
                boxEl.className = 'vk-live-frame-box vk-aspect-original';
                boxEl.style.width = sw + 'px';
                boxEl.style.height = sh + 'px';
                return;
            }

            var targetRatio = aspectMode === '4:3' ? (4 / 3) : (16 / 9);
            var boxW = sw;
            var boxH = Math.round(sw / targetRatio);
            if (boxH > sh) {
                boxH = sh;
                boxW = Math.round(sh * targetRatio);
            }
            boxEl.className = 'vk-live-frame-box';
            boxEl.style.width = boxW + 'px';
            boxEl.style.height = boxH + 'px';
        }

        function onWindowResize() {
            if (!destroyed) applyAspectGeometry();
        }

        // True pixel-level comb-threshold deinterlace + 3x3 luminance unsharp mask
        // Preserves full vertical resolution on static areas (unlike old height-halving)
        function renderProcessedFrame(imgNode, mode) {
            var cv = root.find('.vk-live-canvas')[0];
            if (!cv || !imgNode || !imgNode.naturalWidth || !imgNode.naturalHeight || mode === 'off') {
                if (cv) cv.style.display = 'none';
                try { if (imgNode) imgNode.style.filter = ''; } catch (e0) {}
                return false;
            }
            try {
                var w = imgNode.naturalWidth;
                var h = imgNode.naturalHeight;
                if (cv.width !== w || cv.height !== h) {
                    cv.width = w;
                    cv.height = h;
                }
                var ctx = cv.getContext('2d');
                if (!ctx) return false;
                ctx.imageSmoothingEnabled = true;
                ctx.drawImage(imgNode, 0, 0, w, h);

                var imgData = ctx.getImageData(0, 0, w, h);
                var data = imgData.data;
                var rowStride = w * 4;
                var doDeint = mode === 'deint' || mode === 'both';
                var doSharp = mode === 'sharp' || mode === 'both';

                if (doDeint && h >= 4) {
                    var combThreshold = 15;
                    for (var y = 1; y < h - 1; y += 2) {
                        var rowOff = y * rowStride;
                        var upOff = rowOff - rowStride;
                        var dnOff = rowOff + rowStride;
                        for (var x = 0; x < rowStride; x += 4) {
                            var curR = data[rowOff + x];
                            var curG = data[rowOff + x + 1];
                            var curB = data[rowOff + x + 2];
                            var avgR = (data[upOff + x] + data[dnOff + x]) >> 1;
                            var avgG = (data[upOff + x + 1] + data[dnOff + x + 1]) >> 1;
                            var avgB = (data[upOff + x + 2] + data[dnOff + x + 2]) >> 1;
                            var diff = Math.abs(curG - avgG) + (Math.abs(curR - avgR) >> 1) + (Math.abs(curB - avgB) >> 2);
                            if (diff > combThreshold) {
                                data[rowOff + x] = avgR;
                                data[rowOff + x + 1] = avgG;
                                data[rowOff + x + 2] = avgB;
                            }
                        }
                    }
                }

                if (doSharp && w >= 4 && h >= 4) {
                    var copy = new Uint8ClampedArray(data);
                    var amt = 0.42;
                    for (var sy = 1; sy < h - 1; sy++) {
                        var sRow = sy * rowStride;
                        var sUp = sRow - rowStride;
                        var sDn = sRow + rowStride;
                        for (var sx = 4; sx < rowStride - 4; sx += 4) {
                            var i0 = sRow + sx;
                            var r0 = copy[i0];
                            var g0 = copy[i0 + 1];
                            var b0 = copy[i0 + 2];
                            var lapR = (r0 << 2) - copy[sUp + sx] - copy[sDn + sx] - copy[i0 - 4] - copy[i0 + 4];
                            var lapG = (g0 << 2) - copy[sUp + sx + 1] - copy[sDn + sx + 1] - copy[i0 - 3] - copy[i0 + 5];
                            var lapB = (b0 << 2) - copy[sUp + sx + 2] - copy[sDn + sx + 2] - copy[i0 - 2] - copy[i0 + 6];
                            var nr = r0 + Math.round(lapR * amt);
                            var ng = g0 + Math.round(lapG * amt);
                            var nb = b0 + Math.round(lapB * amt);
                            data[i0] = nr < 0 ? 0 : (nr > 255 ? 255 : nr);
                            data[i0 + 1] = ng < 0 ? 0 : (ng > 255 ? 255 : ng);
                            data[i0 + 2] = nb < 0 ? 0 : (nb > 255 ? 255 : nb);
                        }
                    }
                }

                ctx.putImageData(imgData, 0, 0);
                cv.style.display = 'block';
                try { imgNode.style.filter = ''; } catch (e1) {}
                return true;
            } catch (e) {
                // CORS-tainted image fallback: crisp contrast boost without halving vertical resolution
                cv.style.display = 'none';
                try {
                    imgNode.style.filter = mode === 'off' ? '' : 'contrast(1.09) saturate(1.05)';
                } catch (e2) {}
                return false;
            }
        }

        function updateHeaderMeta(cam) {
            var qLbl = quality === 'main' ? 'HD' : 'SD';
            var dimText = '';
            if (frameWidth > 0 && frameHeight > 0) {
                dimText = ' · ' + frameWidth + '×' + frameHeight + (aspectMode !== 'original' ? (' → ' + aspectMode) : '');
            }
            var sizeText = '';
            if (lastFrameBytes > 0) {
                var kb = Math.max(1, Math.round(lastFrameBytes / 1024));
                sizeText = ' · ' + kb + ' КБ';
                if (currentFps > 0.2) {
                    var kbps = Math.round((lastFrameBytes * 8 * currentFps) / 1000);
                    sizeText += ' (~' + kbps + ' кбит/с)';
                }
            }
            var fpsText = currentFps > 0 ? (' · ' + currentFps.toFixed(1) + ' к/с') : '';
            var latText = lastLatencyMs > 0 ? (' · ' + lastLatencyMs + ' мс') : '';
            var fltText = filterMode !== 'off' ? (' · ' + getFilterModeLabel(filterMode)) : '';

            root.find('.vk-live-title').text(cam.name + ' · CH ' + pad2(cam.channelNumber));
            root.find('.vk-live-meta').text(
                cam.ip + ' · ' + qLbl + dimText + sizeText + ' · ' + activeProtocolLabel + fpsText + latText + fltText
            );

            var hintEl = root.find('.vk-live-hint');
            if (hintEl.length) {
                var sameLowRes = Boolean(
                    observedDimsByQual.main &&
                    observedDimsByQual.sub &&
                    observedDimsByQual.main === observedDimsByQual.sub &&
                    frameWidth > 0 &&
                    frameWidth <= 960
                );
                if (sameLowRes && !shouldUseBridge()) {
                    hintEl.text('Регистратор отдаёт одинаковый JPEG ' + frameWidth + '×' + frameHeight + ' для HD и SD. Для честного HD 1920×1080 25 к/с подключите ПК Vektor NVR кнопкой ниже.').show();
                } else {
                    hintEl.hide();
                }
            }
        }

        function showDiag(title, text, showEditHint) {
            var diag = root.find('.vk-live-diag');
            root.find('.vk-live-frame-box').hide();
            diag.find('.vk-live-diag-title').text(title);
            diag.find('.vk-live-diag-text').text(text);
            diag.show();
            if (showEditHint) {
                root.find('#vk-live-edit-btn').show();
            }
        }

        function startMjpegDirect(cam, myToken, onFail) {
            // Hikvision httpPreview works primarily on sub-stream (X02), try current quality first then sub
            var urls = [
                buildHikvisionMjpegUrl(cam, quality, true),
                buildHikvisionMjpegUrl(cam, 'sub', true),
                buildHikvisionMjpegUrl(cam, quality, false),
                buildHikvisionMjpegUrl(cam, 'sub', false)
            ];
            var layers = root.find('.vk-live-layer');
            var img = layers[0];
            if (!img) return;
            var cv = root.find('.vk-live-canvas')[0];
            if (cv) cv.style.display = 'none';

            function tryIdx(i) {
                if (destroyed || myToken !== runningToken) return;
                if (i >= urls.length) {
                    if (onFail) onFail();
                    return;
                }
                var settled = false;
                var timer = setTimeout(function () {
                    if (settled || destroyed || myToken !== runningToken) return;
                    settled = true;
                    img.onload = null;
                    img.onerror = null;
                    tryIdx(i + 1);
                }, 4000);

                img.onload = function () {
                    if (destroyed || myToken !== runningToken) return;
                    settled = true;
                    clearTimeout(timer);
                    frameWidth = img.naturalWidth || 0;
                    frameHeight = img.naturalHeight || 0;
                    lastFrameBytes = 0;
                    activeProtocolLabel = 'MJPEG поток';
                    root.find('.vk-live-diag').hide();
                    root.find('.vk-live-frame-box').show();
                    applyAspectGeometry();
                    img.className = 'vk-live-layer vk-visible';
                    if (layers[1]) layers[1].className = 'vk-live-layer';
                    updateHeaderMeta(cam);
                };
                img.onerror = function () {
                    if (settled || destroyed || myToken !== runningToken) return;
                    settled = true;
                    clearTimeout(timer);
                    tryIdx(i + 1);
                };
                img.src = urls[i];
            }
            tryIdx(0);
        }

        function commitFrameIntoDoubleBuffer(cam, myToken, res, onCommitted) {
            var layers = root.find('.vk-live-layer');
            if (layers.length < 2) {
                if (res.isBlob) safeRevokeBlobUrl(res.url, 50);
                return;
            }
            var nextIdx = 1 - activeLayerIdx;
            var nextImg = layers[nextIdx];
            var prevImg = layers[activeLayerIdx];
            var oldBlobForNextSlot = layerBlobs[nextIdx];

            nextImg.onload = function () {
                nextImg.onload = null;
                nextImg.onerror = null;
                if (destroyed || myToken !== runningToken) {
                    if (res.isBlob) safeRevokeBlobUrl(res.url, 100);
                    return;
                }
                frameWidth = nextImg.naturalWidth || 0;
                frameHeight = nextImg.naturalHeight || 0;
                if (res && res.byteSize) lastFrameBytes = res.byteSize;
                if (frameWidth > 0 && frameHeight > 0) {
                    observedDimsByQual[quality] = frameWidth + 'x' + frameHeight;
                }

                function finalizeFlip() {
                    if (destroyed || myToken !== runningToken) {
                        if (res.isBlob) safeRevokeBlobUrl(res.url, 100);
                        return;
                    }
                    layerBlobs[nextIdx] = res.isBlob ? res.url : '';
                    if (oldBlobForNextSlot && oldBlobForNextSlot !== res.url) {
                        safeRevokeBlobUrl(oldBlobForNextSlot, 1500);
                    }

                    root.find('.vk-live-diag').hide();
                    root.find('.vk-live-frame-box').show();
                    applyAspectGeometry();

                    var usedCanvas = false;
                    if (filterMode !== 'off') {
                        usedCanvas = renderProcessedFrame(nextImg, filterMode);
                    } else {
                        var cv = root.find('.vk-live-canvas')[0];
                        if (cv) cv.style.display = 'none';
                        try { nextImg.style.filter = ''; } catch (ef) {}
                    }

                    if (!usedCanvas) {
                        nextImg.className = 'vk-live-layer vk-visible';
                        prevImg.className = 'vk-live-layer';
                    } else {
                        nextImg.className = 'vk-live-layer';
                        prevImg.className = 'vk-live-layer';
                    }
                    activeLayerIdx = nextIdx;

                    frameCount += 1;
                    var elapsed = (Date.now() - fpsWindowStart) / 1000;
                    if (elapsed >= 1.5) {
                        currentFps = frameCount / elapsed;
                        frameCount = 0;
                        fpsWindowStart = Date.now();
                    }
                    updateHeaderMeta(cam);
                    if (onCommitted) onCommitted();
                }

                var raf = window.requestAnimationFrame || function (fn) { setTimeout(fn, 16); };
                if (typeof nextImg.decode === 'function') {
                    try {
                        nextImg.decode().then(function () {
                            raf(finalizeFlip);
                        }, function () {
                            raf(finalizeFlip);
                        });
                    } catch (e) {
                        raf(finalizeFlip);
                    }
                } else {
                    raf(finalizeFlip);
                }
            };

            nextImg.onerror = function () {
                nextImg.onload = null;
                nextImg.onerror = null;
                if (res.isBlob) safeRevokeBlobUrl(res.url, 200);
                if (!destroyed && myToken === runningToken && onCommitted) {
                    nextFrameTimer = setTimeout(onCommitted, 450);
                }
            };

            nextImg.src = res.url;
        }

        function startSnapshotLoop(cam, myToken) {
            var failStreak = 0;

            function pullNext() {
                if (destroyed || myToken !== runningToken) return;
                var t0 = Date.now();
                activeCancel = fetchDirectCameraFrameSmart(cam, quality, 4800, function (res) {
                    activeCancel = null;
                    if (destroyed || myToken !== runningToken) {
                        if (res && res.isBlob && res.url) safeRevokeBlobUrl(res.url, 50);
                        return;
                    }
                    if (res && res.ok && res.url) {
                        failStreak = 0;
                        lastLatencyMs = Date.now() - t0;
                        var streamTag = res.quality === 'sub' ? 'SD' : 'HD';
                        activeProtocolLabel = (res.mode || 'Фотопоток') + ' (' + streamTag + ')';
                        commitFrameIntoDoubleBuffer(cam, myToken, res, function () {
                            if (destroyed || myToken !== runningToken) return;
                            nextFrameTimer = setTimeout(pullNext, 16);
                        });
                        return;
                    }

                    failStreak += 1;
                    if (res && res.authFailed) {
                        activeProtocolLabel = 'Ошибка 401';
                        updateHeaderMeta(cam);
                        showDiag(
                            'Неверный логин или пароль Hikvision (HTTP 401)',
                            'Регистратор ' + cam.ip + ':' + (cam.httpPort || 80) + ' отклонил учётные данные (' + (cam.username || 'admin') + '). Нажмите «Настроить DVR» ниже и проверьте пароль.',
                            true
                        );
                        return;
                    }

                    if (failStreak === 1 && streamMode === 'auto') {
                        activeProtocolLabel = 'Пробуем MJPEG...';
                        updateHeaderMeta(cam);
                        startMjpegDirect(cam, myToken, function () {
                            if (destroyed || myToken !== runningToken) return;
                            activeProtocolLabel = 'Нет прямого HTTP';
                            updateHeaderMeta(cam);
                            var hintMsg = (res && res.corsBlocked)
                                ? ('Браузер LG WebOS блокирует прямой HTTP-запрос с авторизацией к ' + cam.ip + ':' + (cam.httpPort || 80) + ' (CORS / Digest). Включите ISAPI и «digest/basic» в настройках Hikvision или запустите Vektor NVR на ПК в локальной сети для плавного HD 25 к/с.')
                                : ('Регистратор ' + cam.ip + ':' + (cam.httpPort || 80) + ' не отвечает по HTTP (' + ((res && res.error) || 'таймаут') + '). Проверьте IP, HTTP-порт (80/8080) и питание камеры.');
                            showDiag('Нет изображения в прямом режиме LG WebOS', hintMsg, true);
                        });
                        return;
                    }

                    if (failStreak >= 2) {
                        activeProtocolLabel = 'Нет связи';
                        updateHeaderMeta(cam);
                        showDiag(
                            'Не удалось загрузить кадр с ' + cam.ip,
                            ((res && res.error) || 'Нет ответа регистратора') + '. Проверьте пароль, HTTP-порт или нажмите «Обновить».',
                            true
                        );
                        return;
                    }

                    nextFrameTimer = setTimeout(pullNext, 800);
                });
            }

            pullNext();
        }

        function startCurrentCamera() {
            stopStream();
            abortAllDirectRequests();
            var cam = getCurrentCam();
            if (!cam) return;
            streamRunning = true;
            runtimeState.activeLiveCamKey = cam.key;
            var myToken = runningToken;
            frameWidth = 0;
            frameHeight = 0;
            lastFrameBytes = 0;
            frameCount = 0;
            fpsWindowStart = Date.now();
            currentFps = 0;
            lastLatencyMs = 0;
            activeProtocolLabel = streamMode === 'mjpeg' ? 'MJPEG...' : 'Загрузка HD...';
            updateHeaderMeta(cam);
            showDiag('Подключение к ' + cam.name + '...', 'Запрос канала CH ' + pad2(cam.channelNumber) + ' с ' + cam.ip + ':' + (cam.httpPort || 80) + '...', false);

            if (streamMode === 'mjpeg') {
                startMjpegDirect(cam, myToken, function () {
                    if (destroyed || myToken !== runningToken) return;
                    showDiag(
                        'MJPEG поток недоступен на этом канале',
                        'Переключите режим на «Авто» (или включите MJPEG на доп. потоке в веб-настройках Hikvision). Для плавного 25 к/с без настроек DVR запустите Vektor NVR на ПК.',
                        true
                    );
                });
            } else {
                startSnapshotLoop(cam, myToken);
            }
        }

        function renderViewer() {
            root.empty();
            var cam = getCurrentCam();
            if (!cam) {
                root.append('<div class="vk-tv-empty"><h2>Камера не найдена</h2></div>');
                return;
            }

            root.append(
                '<div class="vk-live-top">' +
                    '<div class="vk-live-title">' + escHtml(cam.name) + '</div>' +
                    '<div class="vk-live-meta">Подключение...</div>' +
                '</div>' +
                '<div class="vk-live-hint" style="display:none;background:#1E293B;color:#FDE68A;border-bottom:1px solid #475569;padding:0.45em 1.2em;font-size:0.95em;text-align:center;"></div>' +
                '<div class="vk-live-stage">' +
                    '<div class="vk-live-frame-box">' +
                        '<img class="vk-live-layer" alt="' + escHtml(cam.name) + '" />' +
                        '<img class="vk-live-layer" alt="' + escHtml(cam.name) + '" />' +
                        '<canvas class="vk-live-canvas"></canvas>' +
                    '</div>' +
                    '<div class="vk-live-diag">' +
                        '<div class="vk-live-diag-title">Подключение...</div>' +
                        '<div class="vk-live-diag-text"></div>' +
                    '</div>' +
                '</div>' +
                '<div class="vk-live-bar"></div>'
            );

            var bar = root.find('.vk-live-bar');

            if (cameras.length > 1) {
                var btnPrev = $('<div class="vk-tv-btn selector"><span>◀ Пред.</span></div>');
                btnPrev.on('hover:enter', function () {
                    observedDimsByQual = {};
                    currentIndex = (currentIndex - 1 + cameras.length) % cameras.length;
                    startCurrentCamera();
                });
                bar.append(btnPrev);

                var btnNext = $('<div class="vk-tv-btn selector"><span>След. ▶</span></div>');
                btnNext.on('hover:enter', function () {
                    observedDimsByQual = {};
                    currentIndex = (currentIndex + 1) % cameras.length;
                    startCurrentCamera();
                });
                bar.append(btnNext);
            }

            var btnQual = $('<div class="vk-tv-btn vk-active selector"><span>Поток: ' + (quality === 'main' ? 'HD' : 'SD') + '</span></div>');
            btnQual.on('hover:enter', function () {
                quality = quality === 'main' ? 'sub' : 'main';
                setPref(KEYS.QUALITY, quality);
                btnQual.find('span').text('Поток: ' + (quality === 'main' ? 'HD' : 'SD'));
                startCurrentCamera();
            });
            bar.append(btnQual);

            var btnAspect = $('<div class="vk-tv-btn selector"><span>Формат: ' + getAspectRatioLabel(aspectMode) + '</span></div>');
            btnAspect.on('hover:enter', function () {
                aspectMode = aspectMode === '16:9' ? 'original' : (aspectMode === 'original' ? '4:3' : '16:9');
                setPref(KEYS.ASPECT_RATIO, aspectMode);
                btnAspect.find('span').text('Формат: ' + getAspectRatioLabel(aspectMode));
                applyAspectGeometry();
                var activeCam = getCurrentCam();
                if (activeCam) updateHeaderMeta(activeCam);
            });
            bar.append(btnAspect);

            var btnFilter = $('<div class="vk-tv-btn ' + (filterMode !== 'off' ? 'vk-active' : '') + ' selector"><span>Фильтр: ' + escHtml(getFilterModeLabel(filterMode)) + '</span></div>');
            btnFilter.on('hover:enter', function () {
                filterMode = getNextFilterMode(filterMode);
                setPref(KEYS.FILTER_MODE, filterMode);
                btnFilter.find('span').text('Фильтр: ' + getFilterModeLabel(filterMode));
                if (filterMode !== 'off') btnFilter.addClass('vk-active');
                else btnFilter.removeClass('vk-active');
                var layers = root.find('.vk-live-layer');
                var curImg = layers[activeLayerIdx];
                if (filterMode !== 'off' && curImg && curImg.naturalWidth > 0) {
                    if (renderProcessedFrame(curImg, filterMode)) {
                        curImg.className = 'vk-live-layer';
                    } else {
                        curImg.className = 'vk-live-layer vk-visible';
                    }
                } else {
                    var cv = root.find('.vk-live-canvas')[0];
                    if (cv) cv.style.display = 'none';
                    if (curImg && curImg.naturalWidth > 0) {
                        try { curImg.style.filter = ''; } catch (e3) {}
                        curImg.className = 'vk-live-layer vk-visible';
                    }
                }
                var activeCam = getCurrentCam();
                if (activeCam) updateHeaderMeta(activeCam);
            });
            bar.append(btnFilter);

            var modeLbl = streamMode === 'auto' ? 'Авто' : (streamMode === 'mjpeg' ? 'MJPEG' : 'Фотопоток');
            var btnMode = $('<div class="vk-tv-btn selector"><span>Режим: ' + modeLbl + '</span></div>');
            btnMode.on('hover:enter', function () {
                streamMode = streamMode === 'auto' ? 'mjpeg' : (streamMode === 'mjpeg' ? 'snapshot' : 'auto');
                var nextLbl = streamMode === 'auto' ? 'Авто' : (streamMode === 'mjpeg' ? 'MJPEG' : 'Фотопоток');
                btnMode.find('span').text('Режим: ' + nextLbl);
                startCurrentCamera();
            });
            bar.append(btnMode);

            if (!shouldUseBridge()) {
                var btnFindPc = $('<div class="vk-tv-btn vk-primary selector"><span>Найти ПК HD 25 к/с</span></div>');
                btnFindPc.on('hover:enter', function () {
                    notify('Поиск ПК Vektor NVR в локальной сети...');
                    startAutoBridgeDiscovery(function (hit) {
                        if (destroyed) return;
                        if (hit && hit.bridgeUrl) {
                            setPref(KEYS.BRIDGE, hit.bridgeUrl);
                            setPref(KEYS.MODE, 'auto');
                            notify('Найден Vektor NVR (' + hit.ip + ':3000), переключаю на HD 25 к/с...');
                            checkBridgeHealth(true, function (ok) {
                                if (destroyed) return;
                                if (ok && shouldUseBridge()) {
                                    var activeCam = getCurrentCam();
                                    stopStream();
                                    if (activeCam) playLiveCamera(activeCam, getAllCameras());
                                } else {
                                    notify('ПК найден (' + hit.ip + '), проверьте пароль шлюза в Настройках');
                                }
                            });
                        } else {
                            notify('ПК Vektor NVR в локальной сети не найден — укажите адрес в Настройках');
                        }
                    }, true);
                });
                bar.append(btnFindPc);
            }

            var btnArch = $('<div class="vk-tv-btn selector"><span>Архив</span></div>');
            btnArch.on('hover:enter', function () {
                var activeCam = getCurrentCam();
                if (!activeCam) return;
                stopStream();
                runtimeState.lastArchiveCamKey = activeCam.key;
                Lampa.Activity.push({ url: '', title: 'Архив Hikvision', component: 'vektor_cctv_archive', page: 1 });
            });
            bar.append(btnArch);

            var btnRtsp = $('<div class="vk-tv-btn selector"><span>RTSP-плеер</span></div>');
            btnRtsp.on('hover:enter', function () {
                var activeCam = getCurrentCam();
                if (!activeCam) return;
                stopStream();
                launchDirectRtspPlayer(activeCam, cameras);
            });
            bar.append(btnRtsp);

            var btnEdit = $('<div class="vk-tv-btn selector" id="vk-live-edit-btn"><span>Настроить DVR</span></div>');
            btnEdit.on('hover:enter', function () {
                var activeCam = getCurrentCam();
                if (!activeCam) return;
                var existing = findLocalDeviceById(activeCam.deviceId) || findLocalDeviceByIp(activeCam.ip);
                if (!existing) {
                    notify('Устройство синхронизировано с сервера Vektor NVR');
                    return;
                }
                stopStream();
                openDeviceWizard(existing, function () {
                    cameras = getAllCameras();
                    startCurrentCamera();
                    bindLiveCtrl();
                });
            });
            bar.append(btnEdit);

            var btnBack = $('<div class="vk-tv-btn vk-danger selector"><span>Назад</span></div>');
            btnBack.on('hover:enter', function () {
                Lampa.Activity.backward();
            });
            bar.append(btnBack);
        }

        function bindLiveCtrl() {
            Lampa.Controller.add('content', {
                toggle: function () {
                    Lampa.Controller.collectionSet(root);
                    Lampa.Controller.collectionFocus(false, root);
                },
                left: function () { if (navCanMove('left')) navMove('left'); },
                right: function () { if (navCanMove('right')) navMove('right'); },
                up: function () { if (navCanMove('up')) navMove('up'); },
                down: function () { if (navCanMove('down')) navMove('down'); },
                back: function () { Lampa.Activity.backward(); }
            });
            Lampa.Controller.toggle('content');
        }

        this.create = function () {
            window.addEventListener('resize', onWindowResize);
            renderViewer();
            this.activity.toggle();
            if (!streamRunning) startCurrentCamera();
            return this.render();
        };
        this.start = function () {
            bindLiveCtrl();
            if (!destroyed && !streamRunning) {
                startCurrentCamera();
            }
        };
        this.pause = function () { stopStream(); };
        this.stop = function () { stopStream(); };
        this.render = function () { return root; };
        this.destroy = function () {
            destroyed = true;
            window.removeEventListener('resize', onWindowResize);
            stopStream();
            root.remove();
        };
    }

    // -------------------------------------------------------------------------
    // Component 1: Home / Cameras Grid (vektor_cctv_home)
    // -------------------------------------------------------------------------

    function VektorHomeComponent() {
        var scroll = new Lampa.Scroll({ mask: true, over: true, step: 250 });
        var html = $('<div class="vk-tv-root"></div>');
        var tvScroll = createTvScrollHelper(scroll, html);
        var refreshTimer = null;
        var activeCancel = null;
        var lastFocused = null;
        var lastCameras = [];
        var tileBlobs = {};
        var snapshotQueueBusy = false;
        var snapshotGen = 0;
        var hasLoadedOnce = false;
        var discoveredBridgeInfo = null;
        var destroyed = false;

        function revokeTileBlobs() {
            for (var k in tileBlobs) {
                if (tileBlobs.hasOwnProperty(k) && tileBlobs[k]) {
                    safeRevokeBlobUrl(tileBlobs[k], 400);
                }
            }
            tileBlobs = {};
        }

        function clearRefreshTimer() {
            snapshotGen += 1;
            snapshotQueueBusy = false;
            if (activeCancel) {
                try { activeCancel(); } catch (e) {}
                activeCancel = null;
            }
            if (refreshTimer) {
                clearTrackedInterval(refreshTimer);
                refreshTimer = null;
            }
        }

        function applyTileImage(camKey, imgUrl, isBlob) {
            if (destroyed || !imgUrl) {
                if (isBlob) safeRevokeBlobUrl(imgUrl, 50);
                return;
            }
            var safeKey = String(camKey || '').replace(/"/g, '');
            var imgEl = html.find('img[data-cam-key="' + safeKey + '"]');
            if (!imgEl.length) {
                if (isBlob) safeRevokeBlobUrl(imgUrl, 50);
                return;
            }
            var prevBlob = tileBlobs[camKey];
            if (isBlob) tileBlobs[camKey] = imgUrl;
            else delete tileBlobs[camKey];

            var node = imgEl[0];
            node.onload = function () {
                node.onload = null;
                if (destroyed) return;
                imgEl.show();
                imgEl.siblings('.vk-tv-thumb-placeholder').hide();
                if (prevBlob && prevBlob !== imgUrl) {
                    safeRevokeBlobUrl(prevBlob, 1200);
                }
            };
            node.src = imgUrl;
        }

        function refreshSnapshots(cameras) {
            if (destroyed || !cameras || !cameras.length) return;
            if (shouldUseBridge()) {
                for (var i = 0; i < cameras.length; i++) {
                    if (cameras[i].deviceKind === 'cloud') continue;
                    (function (cam) {
                        getSnapshotUrlForCamera(cam, 'main', function (snapUrl) {
                            if (destroyed || !snapUrl) return;
                            applyTileImage(cam.key, snapUrl, false);
                        });
                    })(cameras[i]);
                }
                return;
            }

            // Direct mode without PC: fetch 1 clean HD stop-frame per channel sequentially (auto-fallback X01->X02)
            if (snapshotQueueBusy) return;
            snapshotQueueBusy = true;
            var myGen = snapshotGen;
            var idx = 0;

            function nextCam() {
                if (destroyed || myGen !== snapshotGen || idx >= cameras.length) {
                    snapshotQueueBusy = false;
                    activeCancel = null;
                    return;
                }
                var cam = cameras[idx];
                idx += 1;
                if (cam.deviceKind === 'cloud') {
                    setTimeout(nextCam, 20);
                    return;
                }
                activeCancel = fetchDirectCameraFrameSmart(cam, 'main', 3800, function (res) {
                    activeCancel = null;
                    if (destroyed || myGen !== snapshotGen) {
                        if (res && res.isBlob && res.url) safeRevokeBlobUrl(res.url, 50);
                        snapshotQueueBusy = false;
                        return;
                    }
                    if (res && res.ok && res.url) {
                        applyTileImage(cam.key, res.url, Boolean(res.isBlob));
                    }
                    setTimeout(nextCam, 120);
                });
            }
            nextCam();
        }

        function startSnapshotSchedule(cameras, forceNow) {
            clearRefreshTimer();
            var pMode = getPreviewMode();
            if (!cameras || !cameras.length || pMode === '0') return;
            if (pMode === 'once') {
                if (forceNow || !hasLoadedOnce) {
                    hasLoadedOnce = true;
                    refreshSnapshots(cameras);
                }
                return;
            }
            var sec = parseInt(pMode, 10) || 10;
            hasLoadedOnce = true;
            refreshSnapshots(cameras);
            refreshTimer = trackInterval(setInterval(function () {
                refreshSnapshots(cameras);
            }, Math.max(8000, sec * 1000)));
        }

        function renderContent() {
            clearRefreshTimer();
            revokeTileBlobs();
            hasLoadedOnce = false;
            html.empty();

            var cameras = getAllCameras();
            lastCameras = cameras;
            var cols = getGridCols();
            var modeLabel = shouldUseBridge()
                ? ('Шлюз Vektor NVR · ' + (runtimeState.bridgeFfmpeg ? ('HD 25 к/с · ' + getHlsProcessingLabel()) : 'Без FFmpeg'))
                : (getConnectionMode() === 'direct' ? 'Прямой режим (без ПК · HD 16:9)' : 'Прямой режим (шлюз ПК не в сети)');

            var header = $(
                '<div class="vk-tv-header">' +
                    '<div class="vk-tv-title-group">' +
                        '<div class="vk-tv-title">Vektor CCTV · Камеры</div>' +
                        '<div class="vk-tv-subtitle">' + escHtml('v' + PLUGIN_VERSION + ' · ' + cameras.length + ' кан. · ' + modeLabel) + '</div>' +
                    '</div>' +
                    '<div class="vk-tv-toolbar"></div>' +
                '</div>'
            );

            var toolbar = header.find('.vk-tv-toolbar');

            var btnMulti = $('<div class="vk-tv-btn selector">' + ICON_GRID + '<span>Мультиэкран</span></div>');
            tvScroll.bindFocus(btnMulti, true, function (e) { lastFocused = e.target; });
            btnMulti.on('hover:enter', function () {
                clearRefreshTimer();
                abortAllDirectRequests();
                Lampa.Activity.push({ url: '', title: 'Мультиэкран', component: 'vektor_cctv_multi', page: 1 });
            });
            toolbar.append(btnMulti);

            var btnArchive = $('<div class="vk-tv-btn selector">' + ICON_ARCHIVE + '<span>Архив Hikvision</span></div>');
            tvScroll.bindFocus(btnArchive, true, function (e) { lastFocused = e.target; });
            btnArchive.on('hover:enter', function () {
                clearRefreshTimer();
                abortAllDirectRequests();
                Lampa.Activity.push({ url: '', title: 'Архив Hikvision', component: 'vektor_cctv_archive', page: 1 });
            });
            toolbar.append(btnArchive);

            var btnDevices = $('<div class="vk-tv-btn selector">' + ICON_SCAN + '<span>Сканер / Облако</span></div>');
            tvScroll.bindFocus(btnDevices, true, function (e) { lastFocused = e.target; });
            btnDevices.on('hover:enter', function () {
                clearRefreshTimer();
                abortAllDirectRequests();
                Lampa.Activity.push({ url: '', title: 'Устройства, облако и сканер сети', component: 'vektor_cctv_devices', page: 1 });
            });
            toolbar.append(btnDevices);

            if (shouldUseBridge()) {
                var btnProc = $('<div class="vk-tv-btn selector"><span>' + escHtml(getHlsProcessingMode() === 'hd169' ? 'HD 16:9 (деинт.)' : 'Оригинал (копия)') + '</span></div>');
                tvScroll.bindFocus(btnProc, true, function (e) { lastFocused = e.target; });
                btnProc.on('hover:enter', function () {
                    var nextProc = getHlsProcessingMode() === 'hd169' ? 'original' : 'hd169';
                    setPref(KEYS.HLS_PROC, nextProc);
                    notify('Режим шлюза: ' + getHlsProcessingLabel(nextProc));
                    renderContent();
                    bindController();
                });
                toolbar.append(btnProc);
            }

            if (cameras.length > 0) {
                var btnReload = $('<div class="vk-tv-btn selector"><span>Обновить кадры</span></div>');
                tvScroll.bindFocus(btnReload, true, function (e) { lastFocused = e.target; });
                btnReload.on('hover:enter', function () {
                    notify('Обновляю стоп-кадры камер...');
                    startSnapshotSchedule(cameras, true);
                });
                toolbar.append(btnReload);
            }

            var btnGrid = $('<div class="vk-tv-btn selector"><span>Сетка ' + cols + '×</span></div>');
            tvScroll.bindFocus(btnGrid, true, function (e) { lastFocused = e.target; });
            btnGrid.on('hover:enter', function () {
                var nextCols = cols === 2 ? 3 : (cols === 3 ? 4 : 2);
                setPref(KEYS.GRID_COLS, String(nextCols));
                lastFocused = null;
                renderContent();
                bindController();
            });
            toolbar.append(btnGrid);

            var btnSettings = $('<div class="vk-tv-btn selector">' + ICON_SETTINGS + '<span>Настройки</span></div>');
            tvScroll.bindFocus(btnSettings, true, function (e) { lastFocused = e.target; });
            btnSettings.on('hover:enter', function () {
                clearRefreshTimer();
                openQuickSettingsModal(function () {
                    checkBridgeHealth(true, function () {
                        if (!destroyed) {
                            renderContent();
                            bindController();
                        }
                    });
                });
            });
            toolbar.append(btnSettings);

            html.append(header);

            // Banner 1: Remote Vektor NVR bridge requires password/key
            if (runtimeState.bridgeOnline && runtimeState.bridgeAuthRequired && !runtimeState.bridgeAuthenticated) {
                var authBanner = $(
                    '<div class="vk-tv-row selector" style="background:#3A2610;border-color:#F59E0B;margin-bottom:1.1em;">' +
                        '<div class="vk-tv-row-main">' +
                            '<div class="vk-tv-row-title" style="color:#FDE68A;">Шлюз Vektor NVR защищён паролем</div>' +
                            '<div class="vk-tv-row-sub">Введите пароль удалённого доступа, заданный в программе Vektor NVR на ПК, чтобы загрузить камеры HD 25 к/с</div>' +
                        '</div>' +
                        '<div class="vk-tv-row-right">Ввести пароль</div>' +
                    '</div>'
                );
                tvScroll.bindFocus(authBanner, true, function (e) { lastFocused = e.target; });
                authBanner.on('hover:enter', function () {
                    Lampa.Input.edit({
                        title: 'Пароль / ключ доступа к Vektor NVR',
                        value: getBridgeKey(),
                        free: true,
                        nosave: true
                    }, function (v) {
                        if (v !== undefined && v !== null) {
                            setPref(KEYS.BRIDGE_KEY, String(v).trim());
                            checkBridgeHealth(true, function () {
                                if (!destroyed) {
                                    notify(runtimeState.bridgeAuthenticated ? 'Доступ к Vektor NVR открыт!' : 'Неверный пароль шлюза');
                                    renderContent();
                                    bindController();
                                }
                            });
                        } else {
                            bindController();
                        }
                    });
                });
                html.append(authBanner);
            } else if (!shouldUseBridge() && discoveredBridgeInfo && discoveredBridgeInfo.bridgeUrl) {
                // Banner 2: Auto-discovered Vektor NVR PC on LAN
                var pcBanner = $(
                    '<div class="vk-tv-row selector" style="background:#13203A;border-color:#3B82F6;margin-bottom:1.1em;">' +
                        '<div class="vk-tv-row-main">' +
                            '<div class="vk-tv-row-title" style="color:#93C5FD;">Найден ПК Vektor NVR (' + escHtml(discoveredBridgeInfo.ip) + ':3000)</div>' +
                            '<div class="vk-tv-row-sub">Нажмите OK для подключения плавного HD 16:9 25 к/с без артефактов (камер на ПК: ' + escHtml(String(discoveredBridgeInfo.cameraCount || 0)) + ')</div>' +
                        '</div>' +
                        '<div class="vk-tv-row-right">Подключить</div>' +
                    '</div>'
                );
                tvScroll.bindFocus(pcBanner, true, function (e) { lastFocused = e.target; });
                pcBanner.on('hover:enter', function () {
                    setPref(KEYS.BRIDGE, discoveredBridgeInfo.bridgeUrl);
                    setPref(KEYS.MODE, 'auto');
                    notify('Подключение к Vektor NVR (' + discoveredBridgeInfo.ip + ')...');
                    checkBridgeHealth(true, function (ok) {
                        if (destroyed) return;
                        if (ok) {
                            discoveredBridgeInfo = null;
                            notify('Шлюз Vektor NVR подключён — работает HD 16:9 25 к/с!');
                        } else {
                            notify('Не удалось подключиться к шлюзу');
                        }
                        renderContent();
                        bindController();
                    });
                });
                html.append(pcBanner);
            }

            if (cameras.length === 0) {
                var emptyBox = $(
                    '<div class="vk-tv-empty">' +
                        '<h2>Камеры и регистраторы ещё не добавлены</h2>' +
                        '<p>Подключите видеорегистратор Hikvision в локальной сети, по Hik-Connect DDNS или через Облако Hikvision / EZVIZ (если ТВ находится в другой сети).</p>' +
                        '<div class="vk-tv-empty-actions"></div>' +
                    '</div>'
                );
                var actions = emptyBox.find('.vk-tv-empty-actions');
                var addBtn = $('<div class="vk-tv-btn vk-primary selector">' + ICON_SCAN + '<span>Сканировать сеть / Добавить DVR</span></div>');
                tvScroll.bindFocus(addBtn, true);
                addBtn.on('hover:enter', function () {
                    Lampa.Activity.push({ url: '', title: 'Устройства, облако и сканер сети', component: 'vektor_cctv_devices', page: 1 });
                });
                var cloudBtn = $('<div class="vk-tv-btn selector"><span>+ Облако Hikvision / EZVIZ</span></div>');
                tvScroll.bindFocus(cloudBtn, true);
                cloudBtn.on('hover:enter', function () {
                    openDeviceWizard({ deviceKind: 'cloud', name: 'Облако Hikvision', channelCount: 8, cloudRegion: 'eu' }, function () {
                        lastFocused = null;
                        renderContent();
                        bindController();
                    });
                });
                var manualBtn = $('<div class="vk-tv-btn selector"><span>Добавить по IP / DDNS</span></div>');
                tvScroll.bindFocus(manualBtn, true);
                manualBtn.on('hover:enter', function () {
                    openDeviceWizard(null, function () {
                        lastFocused = null;
                        renderContent();
                        bindController();
                    });
                });
                actions.append(addBtn).append(cloudBtn).append(manualBtn);
                html.append(emptyBox);
                tvScroll.scrollToTop();
                return;
            }

            var grid = $('<div class="vk-tv-grid"></div>');
            var colClass = cols === 2 ? 'vk-tv-col-2' : (cols === 4 ? 'vk-tv-col-4' : 'vk-tv-col-3');

            for (var i = 0; i < cameras.length; i++) {
                (function (cam) {
                    var col = $('<div class="' + colClass + '"></div>');
                    var isCloud = cam.deviceKind === 'cloud';
                    var placeholderSub = isCloud
                        ? ('Облако HLS · CH ' + pad2(cam.channelNumber) + ' · Нажмите OK')
                        : ('Канал ' + pad2(cam.channelNumber) + ' · ' + cam.ip);
                    var metaLine = isCloud
                        ? ('Облако Hikvision · SN ' + (cam.cloudSerial || '') + ' · ' + getCloudRegionLabel(cam.cloudRegion))
                        : ((cam.useHttps ? 'HTTPS ' : '') + cam.ip + ' · ' + (cam.model || 'Hikvision') + ' · ' + (cam.source === 'bridge' ? 'Vektor NVR' : (cam.isRemoteHost ? 'DDNS / Удалённо' : 'Прямой')));
                    var card = $(
                        '<div class="vk-tv-card selector">' +
                            '<div class="vk-tv-thumb">' +
                                '<img data-cam-key="' + escHtml(cam.key) + '" alt="' + escHtml(cam.name) + '" style="display:none;" />' +
                                '<div class="vk-tv-thumb-placeholder">' +
                                    ICON_PLAY +
                                    '<span>' + escHtml(placeholderSub) + '</span>' +
                                '</div>' +
                                '<div class="vk-tv-thumb-osd">' +
                                    '<span>CH ' + escHtml(pad2(cam.channelNumber)) + '</span>' +
                                    '<span>' + escHtml(isCloud ? 'CLOUD' : (getDefaultQuality() === 'sub' ? 'SD' : 'HD')) + '</span>' +
                                '</div>' +
                            '</div>' +
                            '<div class="vk-tv-card-body">' +
                                '<div class="vk-tv-card-title">' + escHtml(cam.name) + '</div>' +
                                '<div class="vk-tv-card-meta">' +
                                    escHtml(metaLine) +
                                '</div>' +
                            '</div>' +
                        '</div>'
                    );

                    tvScroll.bindFocus(card, false, function (e) {
                        lastFocused = e.target;
                    });

                    card.on('hover:enter', function () {
                        clearRefreshTimer();
                        abortAllDirectRequests();
                        playLiveCamera(cam, cameras);
                    });

                    card.on('hover:long', function () {
                        openCameraActionMenu(cam, cameras, function () {
                            renderContent();
                            bindController();
                        });
                    });

                    col.append(card);
                    grid.append(col);
                })(cameras[i]);
            }

            html.append(grid);

            if (cameras.length > 6) {
                var backTopWrap = $('<div class="vk-tv-backtop-wrap"></div>');
                var backTopBtn = $('<div class="vk-tv-btn selector"><span>▲ Наверх к меню</span></div>');
                tvScroll.bindFocus(backTopBtn, false);
                backTopBtn.on('hover:enter', function () {
                    tvScroll.scrollToTop();
                    lastFocused = null;
                    Lampa.Controller.collectionFocus(false, scroll.render());
                });
                backTopWrap.append(backTopBtn);
                html.append(backTopWrap);
            }

            setTimeout(function () {
                if (!destroyed) tvScroll.syncBar(lastFocused);
            }, 60);

            startSnapshotSchedule(cameras, true);
        }

        function bindController() {
            Lampa.Controller.add('content', {
                toggle: function () {
                    Lampa.Controller.collectionSet(scroll.render());
                    Lampa.Controller.collectionFocus(lastFocused || false, scroll.render());
                },
                left: function () {
                    if (navCanMove('left')) navMove('left');
                    else Lampa.Controller.toggle('menu');
                },
                right: function () {
                    if (navCanMove('right')) navMove('right');
                },
                up: function () {
                    if (navCanMove('up')) navMove('up');
                    else {
                        tvScroll.scrollToTop();
                        Lampa.Controller.toggle('head');
                    }
                },
                down: function () {
                    if (navCanMove('down')) navMove('down');
                },
                back: function () {
                    Lampa.Activity.backward();
                }
            });
            Lampa.Controller.toggle('content');
        }

        this.create = function () {
            var self = this;
            runtimeState.homeActiveCount += 1;
            this.activity.loader(true);
            scroll.append(html);
            tvScroll.initMinus();
            checkBridgeHealth(true, function () {
                if (destroyed) return;
                runtimeState.devicesDirty = false;
                renderContent();
                self.activity.loader(false);
                self.activity.toggle();

                if (!shouldUseBridge() && getConnectionMode() !== 'direct') {
                    startAutoBridgeDiscovery(function (hit) {
                        if (destroyed || shouldUseBridge() || !hit || !hit.bridgeUrl) return;
                        discoveredBridgeInfo = hit;
                        renderContent();
                        bindController();
                    }, false);
                }
            });
            return this.render();
        };

        this.start = function () {
            if (runtimeState.devicesDirty) {
                runtimeState.devicesDirty = false;
                lastFocused = null;
                tvScroll.scrollToTop();
                renderContent();
            } else if (lastCameras.length > 0 && getPreviewMode() !== 'once' && getPreviewMode() !== '0' && !refreshTimer) {
                startSnapshotSchedule(lastCameras, false);
            }
            bindController();
        };
        this.pause = function () { clearRefreshTimer(); };
        this.stop = function () { clearRefreshTimer(); };
        this.render = function () { return scroll.render(); };
        this.destroy = function () {
            destroyed = true;
            runtimeState.homeActiveCount = Math.max(0, runtimeState.homeActiveCount - 1);
            clearRefreshTimer();
            revokeTileBlobs();
            tvScroll.destroy();
            scroll.destroy();
            html.remove();
        };
    }

    function openCameraActionMenu(cam, allCameras, onUpdated) {
        var wrap = $('<div class="vk-tv-list"></div>');

        var itemLiveHd = $('<div class="vk-tv-row selector"><div class="vk-tv-row-main"><div class="vk-tv-row-title">Смотреть в HD (Основной поток)</div></div><div class="vk-tv-row-right">Live</div></div>');
        itemLiveHd.on('hover:enter', function () {
            Lampa.Modal.close();
            setPref(KEYS.QUALITY, 'main');
            playLiveCamera(cam, allCameras);
        });
        wrap.append(itemLiveHd);

        var itemLiveSd = $('<div class="vk-tv-row selector"><div class="vk-tv-row-main"><div class="vk-tv-row-title">Смотреть в SD (Лёгкий поток)</div></div><div class="vk-tv-row-right">Live</div></div>');
        itemLiveSd.on('hover:enter', function () {
            Lampa.Modal.close();
            setPref(KEYS.QUALITY, 'sub');
            playLiveCamera(cam, allCameras);
        });
        wrap.append(itemLiveSd);

        var itemArch = $('<div class="vk-tv-row selector"><div class="vk-tv-row-main"><div class="vk-tv-row-title">Открыть архив записей Hikvision</div><div class="vk-tv-row-sub">Записи с жёсткого диска регистратора для этого канала</div></div><div class="vk-tv-row-right">Архив</div></div>');
        itemArch.on('hover:enter', function () {
            Lampa.Modal.close();
            runtimeState.lastArchiveCamKey = cam.key;
            Lampa.Activity.push({ url: '', title: 'Архив Hikvision', component: 'vektor_cctv_archive', page: 1 });
        });
        wrap.append(itemArch);

        if (cam.source === 'local' && cam.deviceId) {
            var itemEdit = $('<div class="vk-tv-row selector"><div class="vk-tv-row-main"><div class="vk-tv-row-title">Настроить устройство</div></div><div class="vk-tv-row-right">Изменить</div></div>');
            itemEdit.on('hover:enter', function () {
                Lampa.Modal.close();
                var devs = getLocalDevices();
                var found = null;
                for (var i = 0; i < devs.length; i++) {
                    if (devs[i].id === cam.deviceId) { found = devs[i]; break; }
                }
                if (found) openDeviceWizard(found, onUpdated);
            });
            wrap.append(itemEdit);
        }

        Lampa.Modal.open({
            title: cam.name,
            html: wrap,
            size: 'medium',
            onBack: function () {
                Lampa.Modal.close();
                Lampa.Controller.toggle('content');
            }
        });
    }

    // -------------------------------------------------------------------------
    // Component 2: Multi-Screen Wall (vektor_cctv_multi)
    // -------------------------------------------------------------------------

    function VektorMultiComponent() {
        var scroll = new Lampa.Scroll({ mask: true, over: true, step: 250 });
        var html = $('<div class="vk-tv-root"></div>');
        var tvScroll = createTvScrollHelper(scroll, html);
        var layoutCount = 4;
        var pageIndex = 0;
        var multiQuality = getDefaultQuality();
        var paused = false;
        var loopTimer = null;
        var activeCancel = null;
        var tileState = {}; // camKey -> { activeIdx: 0|1, blobs: ['', ''] }
        var multiGen = 0;
        var loopActive = false;
        var lastSlice = [];
        var destroyed = false;

        function revokeAllTileBlobs() {
            for (var k in tileState) {
                if (tileState.hasOwnProperty(k) && tileState[k] && tileState[k].blobs) {
                    safeRevokeBlobUrl(tileState[k].blobs[0], 400);
                    safeRevokeBlobUrl(tileState[k].blobs[1], 400);
                }
            }
            tileState = {};
        }

        function stopLoop() {
            loopActive = false;
            multiGen += 1;
            if (loopTimer) {
                clearTimeout(loopTimer);
                loopTimer = null;
            }
            if (activeCancel) {
                try { activeCancel(); } catch (e) {}
                activeCancel = null;
            }
        }

        function setTileStatus(camKey, msg) {
            var safeKey = String(camKey || '').replace(/"/g, '');
            var el = html.find('.vk-multi-status[data-status-key="' + safeKey + '"]');
            if (el.length) el.text(msg);
        }

        function commitTileImage(camKey, imgUrl, isBlob, onDone) {
            if (destroyed || !imgUrl) {
                if (isBlob) safeRevokeBlobUrl(imgUrl, 50);
                if (onDone) onDone();
                return;
            }
            var safeKey = String(camKey || '').replace(/"/g, '');
            var thumbEl = html.find('.vk-tv-thumb[data-multi-thumb="' + safeKey + '"]');
            if (!thumbEl.length) {
                if (isBlob) safeRevokeBlobUrl(imgUrl, 50);
                if (onDone) onDone();
                return;
            }
            if (!tileState[camKey]) {
                tileState[camKey] = { activeIdx: 0, blobs: ['', ''] };
            }
            var st = tileState[camKey];
            var nextIdx = 1 - st.activeIdx;
            var layers = thumbEl.find('.vk-tile-layer');
            var nextImg = layers[nextIdx];
            var prevImg = layers[st.activeIdx];
            if (!nextImg || !prevImg) {
                if (isBlob) safeRevokeBlobUrl(imgUrl, 50);
                if (onDone) onDone();
                return;
            }
            var oldBlob = st.blobs[nextIdx];

            nextImg.onload = function () {
                nextImg.onload = null;
                nextImg.onerror = null;
                if (destroyed) {
                    if (isBlob) safeRevokeBlobUrl(imgUrl, 50);
                    return;
                }
                var raf = window.requestAnimationFrame || function (fn) { setTimeout(fn, 16); };
                raf(function () {
                    if (destroyed) {
                        if (isBlob) safeRevokeBlobUrl(imgUrl, 50);
                        return;
                    }
                    st.blobs[nextIdx] = isBlob ? imgUrl : '';
                    if (oldBlob && oldBlob !== imgUrl) {
                        safeRevokeBlobUrl(oldBlob, 1500);
                    }
                    nextImg.className = 'vk-tile-layer vk-visible';
                    prevImg.className = 'vk-tile-layer';
                    st.activeIdx = nextIdx;
                    thumbEl.find('.vk-tv-thumb-placeholder').hide();
                    if (onDone) onDone();
                });
            };
            nextImg.onerror = function () {
                nextImg.onload = null;
                nextImg.onerror = null;
                if (isBlob) safeRevokeBlobUrl(imgUrl, 100);
                if (onDone) onDone();
            };
            nextImg.src = imgUrl;
        }

        function startAdaptiveLoop(slice) {
            stopLoop();
            if (destroyed || paused || !slice || !slice.length) return;
            abortAllDirectRequests();
            loopActive = true;
            var myGen = multiGen;
            var idx = 0;

            function stepNext() {
                if (destroyed || paused || myGen !== multiGen) {
                    loopActive = false;
                    return;
                }
                if (idx >= slice.length) {
                    idx = 0;
                    // Brief pause between full rounds so DVR stays responsive
                    var roundPause = shouldUseBridge() ? 900 : 350;
                    loopTimer = setTimeout(stepNext, roundPause);
                    return;
                }
                var cam = slice[idx];
                idx += 1;

                if (cam.deviceKind === 'cloud') {
                    setTileStatus(cam.key, 'Облако HLS (OK — открыть)');
                    loopTimer = setTimeout(stepNext, 40);
                    return;
                }

                if (shouldUseBridge()) {
                    getSnapshotUrlForCamera(cam, multiQuality, function (snapUrl) {
                        if (destroyed || paused || myGen !== multiGen) return;
                        if (snapUrl) {
                            commitTileImage(cam.key, snapUrl, false, function () {
                                if (!destroyed && !paused && myGen === multiGen) {
                                    loopTimer = setTimeout(stepNext, 60);
                                }
                            });
                        } else {
                            setTileStatus(cam.key, 'Нет кадра со шлюза');
                            loopTimer = setTimeout(stepNext, 80);
                        }
                    });
                    return;
                }

                activeCancel = fetchDirectCameraFrameSmart(cam, multiQuality, 4500, function (res) {
                    activeCancel = null;
                    if (destroyed || paused || myGen !== multiGen) {
                        if (res && res.isBlob && res.url) safeRevokeBlobUrl(res.url, 50);
                        return;
                    }
                    if (res && res.ok && res.url) {
                        commitTileImage(cam.key, res.url, Boolean(res.isBlob), function () {
                            if (!destroyed && !paused && myGen === multiGen) {
                                loopTimer = setTimeout(stepNext, 80);
                            }
                        });
                    } else {
                        var errMsg = (res && res.authFailed)
                            ? 'Ошибка пароля (401)'
                            : ((res && res.timeout) ? 'Нет ответа камеры' : 'Нет сигнала');
                        setTileStatus(cam.key, errMsg);
                        loopTimer = setTimeout(stepNext, 120);
                    }
                });
            }

            stepNext();
        }

        function renderMulti() {
            stopLoop();
            revokeAllTileBlobs();
            html.empty();
            var cameras = getAllCameras();
            var totalPages = Math.max(1, Math.ceil(cameras.length / layoutCount));
            if (pageIndex >= totalPages) pageIndex = 0;

            var start = pageIndex * layoutCount;
            var slice = cameras.slice(start, start + layoutCount);
            lastSlice = slice;

            var header = $(
                '<div class="vk-tv-header">' +
                    '<div class="vk-tv-title-group">' +
                        '<div class="vk-tv-title">Мультиэкран · ' + (layoutCount === 4 ? '2×2' : '3×2') + '</div>' +
                        '<div class="vk-tv-subtitle">Страница ' + (pageIndex + 1) + ' из ' + totalPages + ' · Поток ' + (multiQuality === 'main' ? 'HD' : 'SD') + (shouldUseBridge() ? ' (шлюз 16:9)' : '') + ' · OK — открыть на весь экран</div>' +
                    '</div>' +
                    '<div class="vk-tv-toolbar"></div>' +
                '</div>'
            );
            var tb = header.find('.vk-tv-toolbar');

            var b4 = $('<div class="vk-tv-btn selector ' + (layoutCount === 4 ? 'vk-active' : '') + '"><span>4 камеры (2×2)</span></div>');
            tvScroll.bindFocus(b4, true);
            b4.on('hover:enter', function () { layoutCount = 4; pageIndex = 0; renderMulti(); bindCtrl(); });
            tb.append(b4);

            var b6 = $('<div class="vk-tv-btn selector ' + (layoutCount === 6 ? 'vk-active' : '') + '"><span>6 камер (3×2)</span></div>');
            tvScroll.bindFocus(b6, true);
            b6.on('hover:enter', function () { layoutCount = 6; pageIndex = 0; renderMulti(); bindCtrl(); });
            tb.append(b6);

            var bQual = $('<div class="vk-tv-btn selector"><span>Поток: ' + (multiQuality === 'main' ? 'HD' : 'SD') + '</span></div>');
            tvScroll.bindFocus(bQual, true);
            bQual.on('hover:enter', function () {
                multiQuality = multiQuality === 'main' ? 'sub' : 'main';
                renderMulti();
                bindCtrl();
            });
            tb.append(bQual);

            var bPause = $('<div class="vk-tv-btn selector"><span>' + (paused ? 'Старт' : 'Пауза') + '</span></div>');
            tvScroll.bindFocus(bPause, true);
            bPause.on('hover:enter', function () {
                paused = !paused;
                bPause.find('span').text(paused ? 'Старт' : 'Пауза');
                if (paused) stopLoop();
                else startAdaptiveLoop(lastSlice);
            });
            tb.append(bPause);

            if (totalPages > 1) {
                var bNext = $('<div class="vk-tv-btn selector"><span>Следующие каналы</span></div>');
                tvScroll.bindFocus(bNext, true);
                bNext.on('hover:enter', function () { pageIndex = (pageIndex + 1) % totalPages; renderMulti(); bindCtrl(); });
                tb.append(bNext);
            }

            html.append(header);

            if (slice.length === 0) {
                html.append('<div class="vk-tv-empty"><h2>Камеры не добавлены</h2><p>Добавьте регистратор Hikvision в разделе «Сканер / Облако».</p></div>');
                return;
            }

            var grid = $('<div class="vk-tv-multi-grid"></div>');
            var cellCls = layoutCount === 4 ? 'vk-tv-multi-cell-4' : 'vk-tv-multi-cell-6';

            for (var i = 0; i < slice.length; i++) {
                (function (cam) {
                    var cell = $('<div class="' + cellCls + '"></div>');
                    var initStatus = cam.deviceKind === 'cloud' ? 'Облако HLS (OK — открыть)' : 'Загрузка кадра...';
                    var card = $(
                        '<div class="vk-tv-card selector">' +
                            '<div class="vk-tv-thumb" data-multi-thumb="' + escHtml(cam.key) + '">' +
                                '<img class="vk-tile-layer" alt="' + escHtml(cam.name) + '" />' +
                                '<img class="vk-tile-layer" alt="' + escHtml(cam.name) + '" />' +
                                '<div class="vk-tv-thumb-placeholder">' +
                                    ICON_PLAY +
                                    '<span>' + escHtml(cam.name) + '</span>' +
                                    '<span class="vk-multi-status" data-status-key="' + escHtml(cam.key) + '" style="font-size:0.85em;color:#94A3B8;">' + escHtml(initStatus) + '</span>' +
                                '</div>' +
                                '<div class="vk-tv-thumb-osd">' +
                                    '<span>' + escHtml(cam.name) + '</span>' +
                                    '<span>CH ' + escHtml(pad2(cam.channelNumber)) + '</span>' +
                                '</div>' +
                            '</div>' +
                        '</div>'
                    );
                    tvScroll.bindFocus(card, false);
                    card.on('hover:enter', function () {
                        stopLoop();
                        abortAllDirectRequests();
                        playLiveCamera(cam, cameras);
                    });
                    cell.append(card);
                    grid.append(cell);
                })(slice[i]);
            }

            html.append(grid);
            setTimeout(function () { if (!destroyed) tvScroll.syncBar(null); }, 60);
            startAdaptiveLoop(slice);
        }

        function bindCtrl() {
            Lampa.Controller.add('content', {
                toggle: function () {
                    Lampa.Controller.collectionSet(scroll.render());
                    Lampa.Controller.collectionFocus(false, scroll.render());
                },
                left: function () { if (navCanMove('left')) navMove('left'); else Lampa.Controller.toggle('menu'); },
                right: function () { if (navCanMove('right')) navMove('right'); },
                up: function () {
                    if (navCanMove('up')) navMove('up');
                    else {
                        tvScroll.scrollToTop();
                        Lampa.Controller.toggle('head');
                    }
                },
                down: function () { if (navCanMove('down')) navMove('down'); },
                back: function () { Lampa.Activity.backward(); }
            });
            Lampa.Controller.toggle('content');
        }

        this.create = function () {
            scroll.append(html);
            tvScroll.initMinus();
            renderMulti();
            this.activity.toggle();
            return this.render();
        };
        this.start = function () {
            if (!loopActive && !paused && lastSlice.length > 0) startAdaptiveLoop(lastSlice);
            bindCtrl();
        };
        this.pause = function () { stopLoop(); };
        this.stop = function () { stopLoop(); };
        this.render = function () { return scroll.render(); };
        this.destroy = function () {
            destroyed = true;
            stopLoop();
            revokeAllTileBlobs();
            tvScroll.destroy();
            scroll.destroy();
            html.remove();
        };
    }

    // -------------------------------------------------------------------------
    // Component 3: Hikvision DVR / NVR Archive Playback (vektor_cctv_archive)
    // -------------------------------------------------------------------------

    function VektorArchiveComponent() {
        var scroll = new Lampa.Scroll({ mask: true, over: true, step: 250 });
        var html = $('<div class="vk-tv-root"></div>');
        var tvScroll = createTvScrollHelper(scroll, html);
        var cameras = [];
        var selectedCam = null;
        var selectedDate = runtimeState.lastArchiveDate || formatLocalDateYmd(new Date());
        var filterType = 'all';
        var loading = false;
        var segments = [];
        var searchError = '';
        var destroyed = false;

        function buildDateChoices() {
            var arr = [];
            for (var i = 0; i < 14; i++) {
                arr.push(formatLocalDateYmd(new Date(Date.now() - i * 86400000)));
            }
            return arr;
        }

        function loadSegments() {
            if (!selectedCam) {
                renderArchive();
                bindCtrl();
                return;
            }
            loading = true;
            searchError = '';
            segments = [];
            renderArchive();
            bindCtrl();

            queryHikvisionArchive(selectedCam, selectedDate, function (res) {
                if (destroyed) return;
                loading = false;
                if (res && res.ok) {
                    segments = Object.prototype.toString.call(res.items) === '[object Array]' ? res.items : [];
                    searchError = '';
                } else {
                    segments = [];
                    searchError = (res && res.error) ? res.error : 'Не удалось загрузить список записей с Hikvision';
                }
                renderArchive();
                bindCtrl();
            });
        }

        function openTimeJumpPrompt() {
            if (!selectedCam) return;
            Lampa.Input.edit({
                title: 'Время начала на регистраторе (ЧЧ:ММ)',
                value: '12:00',
                free: true,
                nosave: true
            }, function (val) {
                var m = String(val || '').trim().match(/^(\d{1,2})[:.](\d{2})$/);
                if (!m) {
                    notify('Введите время в формате ЧЧ:ММ, например 14:30');
                    return;
                }
                var hh = Math.min(23, Math.max(0, parseInt(m[1], 10)));
                var mm = Math.min(59, Math.max(0, parseInt(m[2], 10)));
                var parts = selectedDate.split('-');
                var startDt = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10), hh, mm, 0);
                var endDt = new Date(startDt.getTime() + 30 * 60000);
                playHikvisionArchiveSegment(selectedCam, {
                    id: 'jump-' + Date.now(),
                    startTime: startDt.toISOString(),
                    endTime: endDt.toISOString(),
                    durationSec: 1800,
                    sizeBytes: 0,
                    recordType: 'continuous',
                    playbackUri: ''
                }, []);
            });
        }

        function openCameraPicker() {
            var wrap = $('<div class="vk-tv-list"></div>');
            for (var i = 0; i < cameras.length; i++) {
                (function (cam) {
                    var active = selectedCam && selectedCam.key === cam.key;
                    var row = $(
                        '<div class="vk-tv-row selector" style="' + (active ? 'border-color:#2563EB;' : '') + '">' +
                            '<div class="vk-tv-row-main">' +
                                '<div class="vk-tv-row-title">' + escHtml(cam.name) + '</div>' +
                                '<div class="vk-tv-row-sub">' + escHtml(cam.ip + ' · Канал ' + pad2(cam.channelNumber)) + '</div>' +
                            '</div>' +
                            '<div class="vk-tv-row-right">' + (active ? 'Выбрано' : 'Открыть') + '</div>' +
                        '</div>'
                    );
                    row.on('hover:enter', function () {
                        selectedCam = cam;
                        runtimeState.lastArchiveCamKey = cam.key;
                        Lampa.Modal.close();
                        loadSegments();
                    });
                    wrap.append(row);
                })(cameras[i]);
            }
            Lampa.Modal.open({
                title: 'Выберите камеру Hikvision',
                html: wrap,
                size: 'medium',
                onBack: function () { Lampa.Modal.close(); Lampa.Controller.toggle('content'); }
            });
        }

        function openDatePicker() {
            var wrap = $('<div class="vk-tv-list"></div>');
            var dates = buildDateChoices();
            for (var i = 0; i < dates.length; i++) {
                (function (ymd) {
                    var active = selectedDate === ymd;
                    var row = $(
                        '<div class="vk-tv-row selector" style="' + (active ? 'border-color:#2563EB;' : '') + '">' +
                            '<div class="vk-tv-row-main"><div class="vk-tv-row-title">' + escHtml(formatDisplayDate(ymd)) + '</div></div>' +
                            '<div class="vk-tv-row-right">' + (active ? 'Выбрано' : ymd) + '</div>' +
                        '</div>'
                    );
                    row.on('hover:enter', function () {
                        selectedDate = ymd;
                        runtimeState.lastArchiveDate = ymd;
                        Lampa.Modal.close();
                        loadSegments();
                    });
                    wrap.append(row);
                })(dates[i]);
            }
            var customRow = $('<div class="vk-tv-row selector"><div class="vk-tv-row-main"><div class="vk-tv-row-title">Ввести дату вручную (ГГГГ-ММ-ДД)</div></div><div class="vk-tv-row-right">Клавиатура</div></div>');
            customRow.on('hover:enter', function () {
                Lampa.Modal.close();
                Lampa.Input.edit({ title: 'Дата архива (ГГГГ-ММ-ДД)', value: selectedDate, free: true, nosave: true }, function (v) {
                    if (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '').trim())) {
                        selectedDate = String(v).trim();
                        runtimeState.lastArchiveDate = selectedDate;
                        loadSegments();
                    } else {
                        notify('Формат даты: ГГГГ-ММ-ДД (например 2026-12-21)');
                    }
                });
            });
            wrap.append(customRow);

            Lampa.Modal.open({
                title: 'Выберите дату архива',
                html: wrap,
                size: 'medium',
                onBack: function () { Lampa.Modal.close(); Lampa.Controller.toggle('content'); }
            });
        }

        function renderArchive() {
            html.empty();

            var filtered = [];
            for (var fi0 = 0; fi0 < segments.length; fi0++) {
                var seg0 = segments[fi0];
                if (filterType === 'all') filtered.push(seg0);
                else if (filterType === 'motion' && (seg0.recordType === 'motion' || seg0.recordType === 'alarm')) filtered.push(seg0);
                else if (filterType === 'continuous' && seg0.recordType === 'continuous') filtered.push(seg0);
            }

            var header = $(
                '<div class="vk-tv-header">' +
                    '<div class="vk-tv-title-group">' +
                        '<div class="vk-tv-title">Архив регистратора Hikvision</div>' +
                        '<div class="vk-tv-subtitle">' +
                            (selectedCam
                                ? escHtml(selectedCam.name + ' · ' + formatDisplayDate(selectedDate) + ' · Записи с диска NVR/DVR')
                                : 'Выберите камеру или добавьте регистратор Hikvision') +
                        '</div>' +
                    '</div>' +
                    '<div class="vk-tv-toolbar"></div>' +
                '</div>'
            );

            var tb = header.find('.vk-tv-toolbar');

            var btnCam = $('<div class="vk-tv-btn vk-primary selector"><span>Камера: ' + escHtml(selectedCam ? selectedCam.name : 'Нет') + '</span></div>');
            tvScroll.bindFocus(btnCam, true);
            btnCam.on('hover:enter', openCameraPicker);
            tb.append(btnCam);

            var btnDate = $('<div class="vk-tv-btn selector"><span>Дата: ' + escHtml(formatDisplayDate(selectedDate)) + '</span></div>');
            tvScroll.bindFocus(btnDate, true);
            btnDate.on('hover:enter', openDatePicker);
            tb.append(btnDate);

            var btnJump = $('<div class="vk-tv-btn selector"><span>Перейти к ЧЧ:ММ</span></div>');
            tvScroll.bindFocus(btnJump, true);
            btnJump.on('hover:enter', openTimeJumpPrompt);
            tb.append(btnJump);

            var btnRefresh = $('<div class="vk-tv-btn selector"><span>Обновить</span></div>');
            tvScroll.bindFocus(btnRefresh, true);
            btnRefresh.on('hover:enter', loadSegments);
            tb.append(btnRefresh);

            html.append(header);

            if (!selectedCam) {
                html.append('<div class="vk-tv-empty"><h2>Нет доступных камер</h2><p>Добавьте регистратор Hikvision в разделе «Сканер и DVR», чтобы просматривать записи с его диска.</p></div>');
                tvScroll.scrollToTop();
                return;
            }

            var filterRow = $('<div class="vk-tv-toolbar" style="margin-bottom:1.1em;"></div>');
            var filters = [
                { id: 'all', label: 'Все записи (' + segments.length + ')' },
                { id: 'motion', label: 'По движению / тревоге' },
                { id: 'continuous', label: 'Постоянная запись' }
            ];
            for (var fi = 0; fi < filters.length; fi++) {
                (function (f) {
                    var fb = $('<div class="vk-tv-btn selector ' + (filterType === f.id ? 'vk-active' : '') + '"><span>' + escHtml(f.label) + '</span></div>');
                    tvScroll.bindFocus(fb, true);
                    fb.on('hover:enter', function () { filterType = f.id; renderArchive(); bindCtrl(); });
                    filterRow.append(fb);
                })(filters[fi]);
            }
            html.append(filterRow);

            var tlBox = $(
                '<div class="vk-tv-timeline-box">' +
                    '<div style="display:flex;justify-content:space-between;font-size:0.9em;color:#CBD5E1;">' +
                        '<span>Шкала записей за ' + escHtml(formatDisplayDate(selectedDate)) + '</span>' +
                        '<span>Найдено отрезков: ' + escHtml(String(filtered.length)) + '</span>' +
                    '</div>' +
                    '<div class="vk-tv-timeline-bar"></div>' +
                    '<div class="vk-tv-timeline-hours">' +
                        '<span>00:00</span><span>03:00</span><span>06:00</span><span>09:00</span><span>12:00</span><span>15:00</span><span>18:00</span><span>21:00</span><span>24:00</span>' +
                    '</div>' +
                '</div>'
            );
            var bar = tlBox.find('.vk-tv-timeline-bar');
            for (var ti = 0; ti < filtered.length; ti++) {
                var seg = filtered[ti];
                var leftPct = ((seg.startMinute || 0) / 1440) * 100;
                var widthPct = Math.max(0.4, (((seg.endMinute || 1) - (seg.startMinute || 0)) / 1440) * 100);
                var cls = seg.recordType === 'alarm' ? 'vk-alarm' : (seg.recordType === 'motion' ? 'vk-motion' : '');
                bar.append('<div class="vk-tv-timeline-seg ' + cls + '" style="left:' + leftPct.toFixed(2) + '%;width:' + widthPct.toFixed(2) + '%;"></div>');
            }
            html.append(tlBox);

            if (loading) {
                html.append('<div class="vk-tv-notice">Запрос списка записей с регистратора Hikvision (' + escHtml(selectedCam.ip) + ')...</div>');
                return;
            }

            if (searchError) {
                html.append('<div class="vk-tv-notice"><span class="vk-tv-status-warn">Примечание:</span> ' + escHtml(searchError) + '</div>');
                html.append('<div class="vk-tv-section-label">Быстрый запуск записи с регистратора по часам (прямой трек Hikvision)</div>');
                var hourList = $('<div class="vk-tv-list"></div>');
                var dParts = selectedDate.split('-');
                var hourCount = 0;
                for (var hr = 23; hr >= 0; hr--) {
                    (function (h) {
                        var hStart = new Date(parseInt(dParts[0], 10), parseInt(dParts[1], 10) - 1, parseInt(dParts[2], 10), h, 0, 0);
                        var hEnd = new Date(hStart.getTime() + 3600000);
                        if (hStart.getTime() > Date.now()) return;
                        hourCount += 1;
                        var hRow = $(
                            '<div class="vk-tv-row selector">' +
                                '<div class="vk-tv-row-main">' +
                                    '<div class="vk-tv-row-title">' + pad2(h) + ':00 — ' + pad2((h + 1) % 24) + ':00</div>' +
                                    '<div class="vk-tv-row-sub">Прямой запрос трека CH ' + pad2(selectedCam.channelNumber) + ' на ' + escHtml(selectedCam.ip) + '</div>' +
                                '</div>' +
                                '<div class="vk-tv-row-right">Воспроизвести</div>' +
                            '</div>'
                        );
                        tvScroll.bindFocus(hRow, false);
                        hRow.on('hover:enter', function () {
                            playHikvisionArchiveSegment(selectedCam, {
                                id: 'hr-' + h,
                                startTime: hStart.toISOString(),
                                endTime: hEnd.toISOString(),
                                durationSec: 3600,
                                sizeBytes: 0,
                                recordType: 'continuous',
                                playbackUri: ''
                            }, []);
                        });
                        hourList.append(hRow);
                    })(hr);
                }
                html.append(hourList);
                if (hourCount > 6) {
                    var hTopWrap = $('<div class="vk-tv-backtop-wrap"></div>');
                    var hTopBtn = $('<div class="vk-tv-btn selector"><span>▲ Наверх к меню</span></div>');
                    tvScroll.bindFocus(hTopBtn, false);
                    hTopBtn.on('hover:enter', function () {
                        tvScroll.scrollToTop();
                        Lampa.Controller.collectionFocus(false, scroll.render());
                    });
                    hTopWrap.append(hTopBtn);
                    html.append(hTopWrap);
                }
                setTimeout(function () { if (!destroyed) tvScroll.syncBar(null); }, 60);
                return;
            }

            if (filtered.length === 0) {
                html.append('<div class="vk-tv-empty"><h2>Записей за выбранную дату не найдено</h2><p>На жёстком диске регистратора Hikvision нет отрезков по каналу ' + escHtml(pad2(selectedCam.channelNumber)) + ' за ' + escHtml(formatDisplayDate(selectedDate)) + '. Выберите другую дату или нажмите «Перейти к ЧЧ:ММ».</p></div>');
                setTimeout(function () { if (!destroyed) tvScroll.syncBar(null); }, 60);
                return;
            }

            var listEl = $('<div class="vk-tv-list"></div>');
            var displayList = filtered.slice().reverse();
            for (var si = 0; si < displayList.length; si++) {
                (function (segItem) {
                    var typeLabel = segItem.recordType === 'alarm' ? 'Тревога' : (segItem.recordType === 'motion' ? 'Движение' : 'Постоянная');
                    var typeCls = segItem.recordType === 'alarm' ? 'vk-tv-status-err' : (segItem.recordType === 'motion' ? 'vk-tv-status-warn' : 'vk-tv-status-ok');
                    var row = $(
                        '<div class="vk-tv-row selector">' +
                            '<div class="vk-tv-row-main">' +
                                '<div class="vk-tv-row-title">' +
                                    escHtml(formatIsoToLocalHms(segItem.startTime) + ' — ' + formatIsoToLocalHms(segItem.endTime)) +
                                '</div>' +
                                '<div class="vk-tv-row-sub">' +
                                    '<span class="' + typeCls + '">' + escHtml(typeLabel) + '</span> · ' +
                                    escHtml('Длительность ' + formatDuration(segItem.durationSec) + ' · ' + formatBytes(segItem.sizeBytes) + ' · Трек ' + (segItem.trackId || '')) +
                                '</div>' +
                            '</div>' +
                            '<div class="vk-tv-row-right">' + ICON_PLAY + '</div>' +
                        '</div>'
                    );
                    tvScroll.bindFocus(row, false);
                    row.on('hover:enter', function () {
                        playHikvisionArchiveSegment(selectedCam, segItem, filtered);
                    });
                    listEl.append(row);
                })(displayList[si]);
            }
            html.append(listEl);

            if (displayList.length > 6) {
                var aTopWrap = $('<div class="vk-tv-backtop-wrap"></div>');
                var aTopBtn = $('<div class="vk-tv-btn selector"><span>▲ Наверх к меню</span></div>');
                tvScroll.bindFocus(aTopBtn, false);
                aTopBtn.on('hover:enter', function () {
                    tvScroll.scrollToTop();
                    Lampa.Controller.collectionFocus(false, scroll.render());
                });
                aTopWrap.append(aTopBtn);
                html.append(aTopWrap);
            }
            setTimeout(function () { if (!destroyed) tvScroll.syncBar(null); }, 60);
        }

        function bindCtrl() {
            Lampa.Controller.add('content', {
                toggle: function () {
                    Lampa.Controller.collectionSet(scroll.render());
                    Lampa.Controller.collectionFocus(false, scroll.render());
                },
                left: function () { if (navCanMove('left')) navMove('left'); else Lampa.Controller.toggle('menu'); },
                right: function () { if (navCanMove('right')) navMove('right'); },
                up: function () {
                    if (navCanMove('up')) navMove('up');
                    else {
                        tvScroll.scrollToTop();
                        Lampa.Controller.toggle('head');
                    }
                },
                down: function () { if (navCanMove('down')) navMove('down'); },
                back: function () { Lampa.Activity.backward(); }
            });
            Lampa.Controller.toggle('content');
        }

        this.create = function () {
            var self = this;
            this.activity.loader(true);
            scroll.append(html);
            tvScroll.initMinus();
            checkBridgeHealth(false, function () {
                if (destroyed) return;
                cameras = getAllCameras();
                if (cameras.length > 0) {
                    selectedCam = cameras[0];
                    if (runtimeState.lastArchiveCamKey) {
                        for (var i = 0; i < cameras.length; i++) {
                            if (cameras[i].key === runtimeState.lastArchiveCamKey) {
                                selectedCam = cameras[i];
                                break;
                            }
                        }
                    }
                }
                self.activity.loader(false);
                self.activity.toggle();
                loadSegments();
            });
            return this.render();
        };
        this.start = function () { bindCtrl(); };
        this.render = function () { return scroll.render(); };
        this.destroy = function () { destroyed = true; tvScroll.destroy(); scroll.destroy(); html.remove(); };
    }

    // -------------------------------------------------------------------------
    // Component 4: Devices & LAN Scanner (vektor_cctv_devices)
    // -------------------------------------------------------------------------

    function VektorDevicesComponent() {
        var scroll = new Lampa.Scroll({ mask: true, over: true, step: 250 });
        var html = $('<div class="vk-tv-root"></div>');
        var tvScroll = createTvScrollHelper(scroll, html);
        var scanning = false;
        var scanProgressText = '';
        var discovered = [];
        var cancelDirectScan = null;
        var destroyed = false;

        function stopScan() {
            if (cancelDirectScan) {
                cancelDirectScan();
                cancelDirectScan = null;
            }
            if (scanning) {
                scanning = false;
                scanProgressText = discovered.length > 0
                    ? ('Сканирование остановлено. Найдено устройств: ' + discovered.length)
                    : 'Сканирование остановлено';
                renderDevices();
                bindCtrl();
            }
        }

        function beginDirectScanForSubnet(subnet) {
            setPref(KEYS.SCAN_SUBNET, subnet);
            scanProgressText = 'Сканирование ' + subnet + '.1–254 (HTTP :80 + Vektor NVR :3000)...';
            renderDevices();
            bindCtrl();

            cancelDirectScan = runDirectSubnetScan(
                subnet,
                function (doneCount, totalCount, foundCount, newHit) {
                    if (destroyed) return;
                    if (newHit) {
                        discovered.push({
                            ip: newHit.ip,
                            isVektorBridge: Boolean(newHit.isVektorBridge),
                            bridgeUrl: newHit.bridgeUrl || '',
                            cameraCount: newHit.cameraCount || 0,
                            manufacturer: newHit.isVektorBridge ? 'Vektor NVR' : 'Локальное устройство',
                            model: newHit.hint || 'HTTP :80',
                            deviceKind: 'dvr',
                            defaultChannels: 8,
                            discoveryMethod: newHit.isVektorBridge ? 'Шлюз Vektor NVR (:3000)' : 'Прямой опрос ТВ'
                        });
                    }
                    var ipsPreview = '';
                    if (discovered.length > 0) {
                        var previewArr = [];
                        for (var p = 0; p < Math.min(6, discovered.length); p++) {
                            previewArr.push(discovered[p].ip);
                        }
                        ipsPreview = ' (' + previewArr.join(', ') + (discovered.length > 6 ? ', ...' : '') + ')';
                    }
                    html.find('#vk-scan-status').text('Сканирование ' + subnet + '.x: ' + doneCount + ' / ' + totalCount + ' · найдено ' + foundCount + ipsPreview);
                },
                function (foundList) {
                    if (destroyed) return;
                    scanning = false;
                    cancelDirectScan = null;
                    discovered = [];
                    for (var k = 0; k < foundList.length; k++) {
                        discovered.push({
                            ip: foundList[k].ip,
                            isVektorBridge: Boolean(foundList[k].isVektorBridge),
                            bridgeUrl: foundList[k].bridgeUrl || '',
                            cameraCount: foundList[k].cameraCount || 0,
                            manufacturer: foundList[k].isVektorBridge ? 'Vektor NVR' : 'Локальное устройство',
                            model: foundList[k].hint || 'HTTP :80',
                            deviceKind: 'dvr',
                            defaultChannels: 8,
                            discoveryMethod: foundList[k].isVektorBridge ? 'Шлюз Vektor NVR (:3000)' : 'Прямой опрос ТВ'
                        });
                    }
                    scanProgressText = discovered.length > 0
                        ? ('Найдено устройств в сети ' + subnet + '.x: ' + discovered.length + '. Выберите нужное устройство ниже.')
                        : 'В подсети ' + subnet + '.0/24 веб-устройств не найдено. Выберите другую подсеть кнопками выше или нажмите «+ Добавить DVR / IP-камеру» вручную.';
                    renderDevices();
                    bindCtrl();
                }
            );
        }

        function startScan(forceSubnet) {
            if (scanning) {
                stopScan();
                return;
            }
            scanning = true;
            discovered = [];
            var savedSubnet = String(forceSubnet || getPref(KEYS.SCAN_SUBNET, '192.168.1'));

            if (shouldUseBridge()) {
                scanProgressText = 'Сканирование локальной сети через шлюз (SADP + ONVIF + TCP)...';
                renderDevices();
                bindCtrl();
                httpJson('POST', getBridgeUrl() + '/api/lampa/scan', { subnetCidr: savedSubnet + '.0/24' }, 25000, function (res) {
                    if (destroyed) return;
                    scanning = false;
                    discovered = (res && Object.prototype.toString.call(res.devices) === '[object Array]') ? res.devices : [];
                    scanProgressText = discovered.length > 0
                        ? ('Найдено устройств в сети: ' + discovered.length)
                        : 'Новых устройств в подсети ' + savedSubnet + '.x не найдено';
                    renderDevices();
                    bindCtrl();
                }, function (err) {
                    if (destroyed) return;
                    scanning = false;
                    scanProgressText = 'Ошибка сканирования через шлюз: ' + err;
                    renderDevices();
                    bindCtrl();
                });
                return;
            }

            if (forceSubnet) {
                beginDirectScanForSubnet(savedSubnet);
                return;
            }

            scanProgressText = 'Автоопределение вашей локальной подсети...';
            renderDevices();
            bindCtrl();
            autoDetectActiveSubnet(savedSubnet, function (detectedPrefix, via) {
                if (destroyed || !scanning) return;
                if (detectedPrefix !== savedSubnet) {
                    notify('Определена подсеть: ' + detectedPrefix + '.x');
                }
                beginDirectScanForSubnet(detectedPrefix);
            });
        }

        function renderDevices() {
            html.empty();
            var localDevs = getLocalDevices();
            var activeSubnet = String(getPref(KEYS.SCAN_SUBNET, '192.168.1'));

            var header = $(
                '<div class="vk-tv-header">' +
                    '<div class="vk-tv-title-group">' +
                        '<div class="vk-tv-title">Устройства Hikvision и сканер сети</div>' +
                        '<div class="vk-tv-subtitle">Добавляйте DVR/NVR и IP-камеры напрямую по IP или найдите их в локальной сети</div>' +
                    '</div>' +
                    '<div class="vk-tv-toolbar"></div>' +
                '</div>'
            );
            var tb = header.find('.vk-tv-toolbar');

            var btnScan = $('<div class="vk-tv-btn ' + (scanning ? 'vk-danger' : 'vk-primary') + ' selector">' + ICON_SCAN + '<span>' + (scanning ? 'Стоп' : 'Сканировать сеть') + '</span></div>');
            tvScroll.bindFocus(btnScan, true);
            btnScan.on('hover:enter', function () { startScan(''); });
            tb.append(btnScan);

            var btnAddDvr = $('<div class="vk-tv-btn selector"><span>+ DVR / DDNS</span></div>');
            tvScroll.bindFocus(btnAddDvr, true);
            btnAddDvr.on('hover:enter', function () {
                openDeviceWizard(null, function (savedDev, action) {
                    if (action === 'saved') {
                        navigateToCamerasHome();
                        return;
                    }
                    renderDevices();
                    bindCtrl();
                });
            });
            tb.append(btnAddDvr);

            var btnAddCloud = $('<div class="vk-tv-btn selector"><span>+ Облако Hikvision</span></div>');
            tvScroll.bindFocus(btnAddCloud, true);
            btnAddCloud.on('hover:enter', function () {
                openDeviceWizard({ deviceKind: 'cloud', name: 'Облако Hikvision', channelCount: 8, cloudRegion: 'eu' }, function (savedDev, action) {
                    if (action === 'saved') {
                        navigateToCamerasHome();
                        return;
                    }
                    renderDevices();
                    bindCtrl();
                });
            });
            tb.append(btnAddCloud);

            var btnSubnet = $('<div class="vk-tv-btn selector"><span>Подсеть: ' + escHtml(activeSubnet) + '.x</span></div>');
            tvScroll.bindFocus(btnSubnet, true);
            btnSubnet.on('hover:enter', function () {
                Lampa.Input.edit({
                    title: 'Префикс подсети (например 192.168.1, 192.168.0 или 192.168.100)',
                    value: activeSubnet,
                    free: true,
                    nosave: true
                }, function (v) {
                    var clean = String(v || '').trim().replace(/\.0\/24$/, '').replace(/\.+$/, '');
                    if (/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(clean)) {
                        setPref(KEYS.SCAN_SUBNET, clean);
                        renderDevices();
                    } else if (clean) {
                        notify('Введите первые 3 числа IP, например 192.168.0');
                    }
                    bindCtrl();
                });
            });
            tb.append(btnSubnet);

            html.append(header);

            // Quick 1-click subnet presets for TV remote
            var presetBar = $('<div class="vk-tv-toolbar" style="margin-bottom:1.1em;"></div>');
            var quickPresets = ['192.168.1', '192.168.0', '192.168.100', '192.168.31', '10.0.0'];
            for (var pi = 0; pi < quickPresets.length; pi++) {
                (function (pfx) {
                    var pb = $('<div class="vk-tv-btn selector ' + (activeSubnet === pfx ? 'vk-active' : '') + '"><span>Скан ' + escHtml(pfx) + '.x</span></div>');
                    tvScroll.bindFocus(pb, true);
                    pb.on('hover:enter', function () {
                        if (scanning) stopScan();
                        startScan(pfx);
                    });
                    presetBar.append(pb);
                })(quickPresets[pi]);
            }
            html.append(presetBar);

            if (scanProgressText || scanning) {
                html.append('<div class="vk-tv-notice" id="vk-scan-status">' + escHtml(scanProgressText) + '</div>');
            }

            if (discovered.length > 0) {
                html.append('<div class="vk-tv-section-label">Найденные устройства в локальной сети (' + discovered.length + ')</div>');
                var discList = $('<div class="vk-tv-list"></div>');
                for (var di = 0; di < discovered.length; di++) {
                    (function (item) {
                        var isBridge = Boolean(item.isVektorBridge);
                        var existingDev = isBridge ? null : findLocalDeviceByIp(item.ip);
                        var rowStyle = isBridge
                            ? 'border-color:#2563EB;background:#13203A;'
                            : (existingDev ? 'border-color:#22C55E;background:#11261B;' : '');
                        var rightHtml = isBridge
                            ? 'Подключить шлюз'
                            : (existingDev ? '<span class="vk-tv-status-ok">Подключено ✓</span>' : 'Подключить');
                        var subText = isBridge
                            ? ('Шлюз Vektor NVR · камер на сервере: ' + (item.cameraCount || 0) + ' · HLS HD 16:9 25 к/с и архив')
                            : (existingDev
                                ? ('Уже подключено (' + existingDev.name + ', ' + (existingDev.channelCount || 4) + ' кан.) · Нажмите OK для настройки')
                                : ((item.discoveryMethod || 'LAN') + (item.mac ? ' · MAC ' + item.mac : '') + ' · Каналов: ' + (item.defaultChannels || 8)));
                        var row = $(
                            '<div class="vk-tv-row selector" style="' + rowStyle + '">' +
                                '<div class="vk-tv-row-main">' +
                                    '<div class="vk-tv-row-title">' + escHtml(item.ip + ' · ' + (item.manufacturer || 'Устройство') + ' ' + (item.model || '')) + '</div>' +
                                    '<div class="vk-tv-row-sub">' + escHtml(subText) + '</div>' +
                                '</div>' +
                                '<div class="vk-tv-row-right">' + rightHtml + '</div>' +
                            '</div>'
                        );
                        tvScroll.bindFocus(row, false);
                        row.on('hover:enter', function () {
                            if (isBridge && item.bridgeUrl) {
                                setPref(KEYS.BRIDGE, item.bridgeUrl);
                                setPref(KEYS.MODE, 'auto');
                                notify('Подключение к Vektor NVR (' + item.bridgeUrl + ')...');
                                checkBridgeHealth(true, function (ok) {
                                    notify(ok ? 'Шлюз Vektor NVR подключён!' : 'Не удалось подключиться к шлюзу');
                                    if (ok) {
                                        runtimeState.devicesDirty = true;
                                        navigateToCamerasHome();
                                    } else {
                                        renderDevices();
                                        bindCtrl();
                                    }
                                });
                                return;
                            }
                            var targetDev = existingDev || {
                                id: 'dev-' + Date.now(),
                                name: (item.manufacturer && item.manufacturer !== 'Локальное устройство' ? item.manufacturer : 'Hikvision') + ' (' + item.ip + ')',
                                deviceKind: item.deviceKind === 'camera' ? 'camera' : 'dvr',
                                ip: item.ip,
                                httpPort: 80,
                                rtspPort: 554,
                                username: 'admin',
                                password: '',
                                channelCount: item.defaultChannels || 8,
                                model: item.model || 'Hikvision',
                                channelNames: []
                            };
                            openDeviceWizard(targetDev, function (savedDev, action) {
                                if (action === 'saved') {
                                    navigateToCamerasHome();
                                    return;
                                }
                                renderDevices();
                                bindCtrl();
                            });
                        });
                        discList.append(row);
                    })(discovered[di]);
                }
                html.append(discList);
            }

            html.append('<div class="vk-tv-section-label">Сохранённые устройства на телевизоре (' + localDevs.length + ')</div>');
            if (localDevs.length === 0) {
                html.append('<div class="vk-tv-notice">Пока нет сохранённых устройств. Нажмите «Сканировать сеть», «+ DVR / DDNS» или «+ Облако Hikvision» (для просмотра из другой сети).</div>');
            } else {
                var savedList = $('<div class="vk-tv-list"></div>');
                for (var si = 0; si < localDevs.length; si++) {
                    (function (d) {
                        var subDesc = d.deviceKind === 'cloud'
                            ? ('Облако Hikvision / EZVIZ · SN ' + (d.cloudSerial || '—') + ' · ' + getCloudRegionLabel(d.cloudRegion) + ' · ' + (d.channelCount || 8) + ' кан.')
                            : ((d.useHttps ? 'HTTPS ' : 'HTTP ') + d.ip + ':' + (d.httpPort || 80) + ' / RTSP :' + (d.rtspPort || 554) + ' · ' + (d.deviceKind === 'dvr' ? ('DVR/NVR · ' + (d.channelCount || 4) + ' кан.') : 'IP-камера') + ' · Логин: ' + (d.username || 'admin'));
                        var row = $(
                            '<div class="vk-tv-row selector">' +
                                '<div class="vk-tv-row-main">' +
                                    '<div class="vk-tv-row-title">' + escHtml(d.name) + '</div>' +
                                    '<div class="vk-tv-row-sub">' + escHtml(subDesc) + '</div>' +
                                '</div>' +
                                '<div class="vk-tv-row-right">Настроить</div>' +
                            '</div>'
                        );
                        tvScroll.bindFocus(row, false);
                        row.on('hover:enter', function () {
                            openDeviceWizard(d, function (savedDev, action) {
                                if (action === 'saved') {
                                    navigateToCamerasHome();
                                    return;
                                }
                                renderDevices();
                                bindCtrl();
                            });
                        });
                        savedList.append(row);
                    })(localDevs[si]);
                }
                html.append(savedList);
            }

            if (runtimeState.bridgeOnline && runtimeState.bridgeCameras.length > 0) {
                html.append('<div class="vk-tv-section-label">Камеры, синхронизированные с сервера Vektor NVR (' + runtimeState.bridgeCameras.length + ')</div>');
                html.append('<div class="vk-tv-notice">Дополнительно загружено ' + runtimeState.bridgeCameras.length + ' камер из программы Vektor NVR по адресу ' + escHtml(getBridgeUrl()) + '.</div>');
            }

            if (discovered.length + localDevs.length > 6) {
                var dTopWrap = $('<div class="vk-tv-backtop-wrap"></div>');
                var dTopBtn = $('<div class="vk-tv-btn selector"><span>▲ Наверх к меню</span></div>');
                tvScroll.bindFocus(dTopBtn, false);
                dTopBtn.on('hover:enter', function () {
                    tvScroll.scrollToTop();
                    Lampa.Controller.collectionFocus(false, scroll.render());
                });
                dTopWrap.append(dTopBtn);
                html.append(dTopWrap);
            }
            setTimeout(function () { if (!destroyed) tvScroll.syncBar(null); }, 60);
        }

        function bindCtrl() {
            Lampa.Controller.add('content', {
                toggle: function () {
                    Lampa.Controller.collectionSet(scroll.render());
                    Lampa.Controller.collectionFocus(false, scroll.render());
                },
                left: function () { if (navCanMove('left')) navMove('left'); else Lampa.Controller.toggle('menu'); },
                right: function () { if (navCanMove('right')) navMove('right'); },
                up: function () {
                    if (navCanMove('up')) navMove('up');
                    else {
                        tvScroll.scrollToTop();
                        Lampa.Controller.toggle('head');
                    }
                },
                down: function () { if (navCanMove('down')) navMove('down'); },
                back: function () { Lampa.Activity.backward(); }
            });
            Lampa.Controller.toggle('content');
        }

        this.create = function () {
            scroll.append(html);
            tvScroll.initMinus();
            renderDevices();
            this.activity.toggle();
            return this.render();
        };
        this.start = function () { bindCtrl(); };
        this.render = function () { return scroll.render(); };
        this.destroy = function () {
            destroyed = true;
            if (cancelDirectScan) cancelDirectScan();
            tvScroll.destroy();
            scroll.destroy();
            html.remove();
        };
    }

    // -------------------------------------------------------------------------
    // Quick Settings Modal (includes Check for Updates via VektorLampaLoader)
    // -------------------------------------------------------------------------

    function openQuickSettingsModal(onDone) {
        function render() {
            var wrap = $('<div class="vk-tv-list"></div>');
            var mode = getConnectionMode();
            var modeName = mode === 'auto' ? 'Авто (Шлюз + Прямой)' : (mode === 'bridge' ? 'Через шлюз Vektor NVR' : 'Напрямую к Hikvision (без ПК)');
            var pMode = getPlayerMode();
            var pModeName = pMode === 'auto' ? 'Авто (Фотопоток/MJPEG или HLS)' : (pMode === 'hls' ? 'Встроенный HLS-плеер' : 'Прямой RTSP (внешний плеер)');

            function addRow(title, sub, val, fn) {
                var r = $(
                    '<div class="vk-tv-row selector">' +
                        '<div class="vk-tv-row-main"><div class="vk-tv-row-title">' + escHtml(title) + '</div>' + (sub ? '<div class="vk-tv-row-sub">' + escHtml(sub) + '</div>' : '') + '</div>' +
                        '<div class="vk-tv-row-right">' + escHtml(val) + '</div>' +
                    '</div>'
                );
                r.on('hover:enter', fn);
                wrap.append(r);
            }

            addRow('Режим подключения', 'Авто работает напрямую с Hikvision (WebOS/Tizen) или через шлюз Vektor NVR', modeName, function () {
                var next = mode === 'auto' ? 'direct' : (mode === 'direct' ? 'bridge' : 'auto');
                setPref(KEYS.MODE, next);
                Lampa.Modal.close();
                render();
            });

            addRow('Адрес сервера Vektor NVR (шлюз)', 'Локальный IP (http://192.168.x.x:3000) или внешний HTTPS-адрес туннеля', getBridgeUrl() || 'Не задан', function () {
                openModalInput({ title: 'URL Vektor NVR (напр. http://192.168.1.10:3000 или https://nvr.site.ru)', value: getBridgeUrl(), free: true, nosave: true }, function (v) {
                    if (v !== undefined && v !== null) setPref(KEYS.BRIDGE, String(v).trim().replace(/\/+$/, ''));
                }, render);
            });

            addRow('Пароль / ключ удалённого шлюза', 'Нужен при подключении из другой сети к защищённому ПК Vektor NVR', getBridgeKey() ? '•••••• (задан)' : 'Не задан', function () {
                openModalInput({ title: 'Пароль удалённого доступа Vektor NVR', value: getBridgeKey(), free: true, nosave: true }, function (v) {
                    if (v !== undefined && v !== null) setPref(KEYS.BRIDGE_KEY, String(v).trim());
                }, render);
            });

            addRow('Обработка видео на шлюзе ПК', 'Чёткий HD 16:9: деинтерлейс + 1920×1080 4 Мбит/с · Оригинал: без нагрузки на ПК', getHlsProcessingLabel(), function () {
                var nextProc = getHlsProcessingMode() === 'hd169' ? 'original' : 'hd169';
                setPref(KEYS.HLS_PROC, nextProc);
                Lampa.Modal.close();
                render();
            });

            addRow('Поток по умолчанию', 'HD (основной поток X01) даёт лучшую чёткость без шумов доп. потока', getDefaultQuality() === 'sub' ? 'SD (Лёгкий)' : 'HD (Основной)', function () {
                setPref(KEYS.QUALITY, getDefaultQuality() === 'main' ? 'sub' : 'main');
                Lampa.Modal.close();
                render();
            });

            addRow('Пропорции изображения', '16:9 исправляет горизонтальное сжатие Hikvision 1080p-Lite (960×1080)', getAspectRatioLabel(getAspectRatioMode()), function () {
                var a = getAspectRatioMode();
                var nextA = a === '16:9' ? 'original' : (a === 'original' ? '4:3' : '16:9');
                setPref(KEYS.ASPECT_RATIO, nextA);
                Lampa.Modal.close();
                render();
            });

            addRow('Фильтр картинки (прямой режим)', 'Настоящий построчный деинтерлейс и резкость (без потери вертикальной чёткости)', getFilterModeLabel(), function () {
                setPref(KEYS.FILTER_MODE, getNextFilterMode(getFilterMode()));
                Lampa.Modal.close();
                render();
            });

            addRow('Режим видеоплеера', 'Авто: прямой просмотр для LG WebOS/Smart TV (или HLS со шлюзом); RTSP для VLC', pModeName, function () {
                var nextP = pMode === 'auto' ? 'hls' : (pMode === 'hls' ? 'rtsp' : 'auto');
                setPref(KEYS.PLAYER_MODE, nextP);
                Lampa.Modal.close();
                render();
            });

            addRow('Превью на главном экране', '«Один кадр при входе» не перегружает процессор регистратора', getPreviewModeLabel(getPreviewMode()), function () {
                var opts = ['once', '10', '15', '0'];
                var idx = opts.indexOf(getPreviewMode());
                setPref(KEYS.PREVIEW_SEC, opts[(idx + 1) % opts.length]);
                Lampa.Modal.close();
                render();
            });

            addRow('Найти ПК Vektor NVR в локальной сети', 'Автопоиск компьютера с запущенным шлюзом (:3000) для плавного HD 25 к/с', 'Найти', function () {
                notify('Поиск ПК Vektor NVR в локальной сети...');
                startAutoBridgeDiscovery(function (hit) {
                    if (hit && hit.bridgeUrl) {
                        setPref(KEYS.BRIDGE, hit.bridgeUrl);
                        setPref(KEYS.MODE, 'auto');
                        checkBridgeHealth(true, function (ok) {
                            notify(ok ? ('Подключён Vektor NVR: ' + hit.ip + ':3000') : ('Найден ПК ' + hit.ip + ', но нужен пароль шлюза'));
                            Lampa.Modal.close();
                            render();
                        });
                    } else {
                        notify('ПК Vektor NVR в локальной сети не найден');
                    }
                }, true);
            });

            var bridgeStatusSub = runtimeState.bridgeOnline
                ? (runtimeState.bridgeAuthRequired && !runtimeState.bridgeAuthenticated
                    ? 'В сети, но требуется пароль доступа'
                    : ('В сети · камер: ' + runtimeState.bridgeCameras.length))
                : 'Не подключен';
            addRow('Проверить связь со шлюзом', 'Статус: ' + bridgeStatusSub, 'Тест', function () {
                checkBridgeHealth(true, function (ok) {
                    notify(ok ? 'Шлюз Vektor NVR доступен (' + runtimeState.bridgeCameras.length + ' кам.)' : (runtimeState.bridgeOnline && runtimeState.bridgeAuthRequired ? 'Шлюз требует пароль удалённого доступа' : 'Шлюз Vektor NVR недоступен — работает прямой режим'));
                    Lampa.Modal.close();
                    render();
                });
            });

            var loaderMeta = (window.VektorLampaLoader && window.VektorLampaLoader.getMeta)
                ? window.VektorLampaLoader.getMeta()
                : null;
            var verSub = 'Установлена v' + PLUGIN_VERSION + (loaderMeta && loaderMeta.sha ? (' · #' + String(loaderMeta.sha).slice(0, 7)) : '');
            addRow('Проверить обновление плагина', verSub, 'Обновить', function () {
                if (!window.VektorLampaLoader || typeof window.VektorLampaLoader.checkForUpdate !== 'function') {
                    notify('Установлена версия v' + PLUGIN_VERSION + ' (подключите через lampa.js для автообновлений)');
                    return;
                }
                notify('Проверка обновлений Vektor CCTV...');
                window.VektorLampaLoader.checkForUpdate(function (info) {
                    if (!info || !info.ok) {
                        notify('Не удалось проверить обновление: ' + (info && info.error ? info.error : 'нет сети'));
                        return;
                    }
                    if (info.hasUpdate) {
                        notify('Найдено обновление v' + (info.remoteVersion || PLUGIN_VERSION) + ', загружаю...');
                        Lampa.Modal.close();
                        window.VektorLampaLoader.applyUpdateAndReload(info.remoteSha);
                    } else {
                        notify('Установлена актуальная версия v' + PLUGIN_VERSION);
                    }
                });
            });

            Lampa.Modal.open({
                title: 'Настройки Vektor CCTV v' + PLUGIN_VERSION,
                html: wrap,
                size: 'medium',
                onBack: function () {
                    Lampa.Modal.close();
                    if (onDone) onDone();
                    else Lampa.Controller.toggle('content');
                }
            });
        }
        render();
    }

    // -------------------------------------------------------------------------
    // Register SettingsApi + Header Action Button (.head__actions) + Sidebar Menu
    // -------------------------------------------------------------------------

    function registerSettings() {
        if (!window.Lampa || !Lampa.SettingsApi || !Lampa.SettingsApi.addComponent) return;

        try {
            Lampa.SettingsApi.addComponent({
                component: 'vektor_cctv_settings',
                name: 'Vektor CCTV',
                icon: ICON_CCTV
            });

            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: KEYS.MODE,
                    type: 'select',
                    values: {
                        auto: 'Авто (Шлюз + Прямой)',
                        direct: 'Напрямую к Hikvision (без ПК)',
                        bridge: 'Только шлюз Vektor NVR (HLS)'
                    },
                    default: 'auto'
                },
                field: {
                    name: 'Режим подключения',
                    description: 'Авто показывает камеры напрямую на LG WebOS/Smart TV (фотопоток/MJPEG) или через шлюз Vektor NVR'
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: KEYS.BRIDGE,
                    type: 'input',
                    values: '',
                    default: DEFAULT_BRIDGE_URL
                },
                field: {
                    name: 'Адрес шлюза Vektor NVR',
                    description: 'Например http://192.168.1.10:3000 или внешний HTTPS-адрес туннеля'
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: KEYS.BRIDGE_KEY,
                    type: 'input',
                    values: '',
                    default: ''
                },
                field: {
                    name: 'Пароль удалённого доступа к шлюзу',
                    description: 'Задайте такой же пароль, как в программе Vektor NVR на ПК (для просмотра из другой сети)'
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: KEYS.HLS_PROC,
                    type: 'select',
                    values: {
                        hd169: 'Чёткий HD 16:9 (деинтерлейс + 1080p)',
                        original: 'Оригинал (без нагрузки на ПК)'
                    },
                    default: 'hd169'
                },
                field: {
                    name: 'Обработка видео на шлюзе ПК',
                    description: 'Чёткий HD 16:9 исправляет 960×1080 и убирает гребёнку; Оригинал копирует поток напрямую'
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: KEYS.QUALITY,
                    type: 'select',
                    values: { main: 'HD (Основной поток)', sub: 'SD (Дополнительный поток)' },
                    default: 'main'
                },
                field: {
                    name: 'Качество видео по умолчанию',
                    description: 'Основной поток HD (X01) обеспечивает лучшую чёткость без артефактов'
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: KEYS.ASPECT_RATIO,
                    type: 'select',
                    values: { '16:9': '16:9 (Широкоэкранный)', original: 'Оригинал', '4:3': '4:3' },
                    default: '16:9'
                },
                field: {
                    name: 'Пропорции видео',
                    description: '16:9 выравнивает узкие кадры Hikvision 1080p-Lite (960×1080)'
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: KEYS.FILTER_MODE,
                    type: 'select',
                    values: {
                        off: 'Выкл',
                        deint: 'Деинтерлейс (без мыла)',
                        sharp: 'Чёткость+',
                        both: 'Деинтерлейс + Чёткость+'
                    },
                    default: 'off'
                },
                field: {
                    name: 'Фильтр картинки (прямой режим)',
                    description: 'Построчный деинтерлейс и повышение резкости для прямого просмотра без ПК'
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: KEYS.PLAYER_MODE,
                    type: 'select',
                    values: { auto: 'Авто (Фотопоток/MJPEG или HLS)', hls: 'Встроенный HLS-плеер', rtsp: 'Прямой RTSP (внешний плеер)' },
                    default: 'auto'
                },
                field: {
                    name: 'Способ воспроизведения',
                    description: 'Для LG WebOS/Tizen используйте Авто; для VLC на Android TV можно выбрать RTSP'
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: KEYS.SCAN_SUBNET,
                    type: 'input',
                    values: '',
                    default: '192.168.1'
                },
                field: {
                    name: 'Подсеть для сканирования',
                    description: 'Первые три числа локальной сети, например 192.168.1 или 192.168.0'
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: 'vektor_cctv_check_update',
                    type: 'button'
                },
                field: {
                    name: 'Проверить обновление (v' + PLUGIN_VERSION + ')',
                    description: 'Загрузить свежую версию плагина с GitHub / jsDelivr без переустановки ссылки'
                },
                onChange: function () {
                    if (window.VektorLampaLoader && typeof window.VektorLampaLoader.checkForUpdate === 'function') {
                        notify('Проверка обновлений...');
                        window.VektorLampaLoader.checkForUpdate(function (info) {
                            if (info && info.ok && info.hasUpdate) {
                                notify('Обновление v' + (info.remoteVersion || '') + ' найдено, применяю...');
                                window.VektorLampaLoader.applyUpdateAndReload(info.remoteSha);
                            } else if (info && info.ok) {
                                notify('У вас уже последняя версия v' + PLUGIN_VERSION);
                            } else {
                                notify('Ошибка проверки обновлений');
                            }
                        });
                    } else {
                        notify('Версия v' + PLUGIN_VERSION);
                    }
                }
            });
        } catch (e) {}
    }

    function openHomeScreen() {
        Lampa.Activity.push({
            url: '',
            title: 'Vektor CCTV',
            component: 'vektor_cctv_home',
            page: 1
        });
    }

    function addHeaderButton() {
        if (typeof window.$ !== 'function') return;
        var headActions = $('.head__actions').eq(0);
        if (!headActions.length) return;
        headActions.find('.vektor-head-btn').remove();

        var btn = $(
            '<div class="head__action selector vektor-head-btn" title="Vektor CCTV">' +
                ICON_CCTV +
            '</div>'
        );
        btn.on('hover:enter', openHomeScreen);
        headActions.append(btn);
    }

    function addMenuButton() {
        if (typeof window.$ !== 'function') return;
        var menuList = $('.menu .menu__list').eq(0);
        if (!menuList.length) return;
        menuList.find('[data-action="vektor_cctv"]').remove();

        var item = $(
            '<li class="menu__item selector" data-action="vektor_cctv">' +
                '<div class="menu__ico">' + ICON_CCTV + '</div>' +
                '<div class="menu__text">Камеры</div>' +
            '</li>'
        );
        item.on('hover:enter', openHomeScreen);
        menuList.append(item);
    }

    function ensureButtonsMounted() {
        if (MY_BOOT_SEQ !== window.__VEKTOR_BOOT_SEQ__) return;
        if (typeof window.$ !== 'function') return;
        if (!$('.head__actions .vektor-head-btn').length) {
            addHeaderButton();
        }
        if (!$('.menu .menu__list [data-action="vektor_cctv"]').length) {
            addMenuButton();
        }
    }

    function registerPluginManifest() {
        try {
            if (!window.Lampa || !Lampa.Manifest) return;
            var entry = {
                type: 'other',
                version: PLUGIN_VERSION,
                name: 'Vektor CCTV',
                description: 'Видеонаблюдение Hikvision (живые камеры, мультиэкран, архив DVR/NVR)',
                component: 'vektor_cctv_home'
            };
            if (Array.isArray(Lampa.Manifest.plugins)) {
                var filtered = [];
                for (var i = 0; i < Lampa.Manifest.plugins.length; i++) {
                    if (!Lampa.Manifest.plugins[i] || Lampa.Manifest.plugins[i].component !== 'vektor_cctv_home') {
                        filtered.push(Lampa.Manifest.plugins[i]);
                    }
                }
                filtered.push(entry);
                Lampa.Manifest.plugins = filtered;
            } else {
                Lampa.Manifest.plugins = entry;
            }
        } catch (e) {}
    }

    function destroyPlugin() {
        abortAllDirectRequests();
        for (var i = 0; i < runtimeState.activeTimers.length; i++) {
            try { clearInterval(runtimeState.activeTimers[i]); } catch (e) {}
        }
        runtimeState.activeTimers = [];
        if (runtimeState.bootFallbackTimer) {
            clearTimeout(runtimeState.bootFallbackTimer);
            runtimeState.bootFallbackTimer = null;
        }
        if (typeof window.$ === 'function') {
            try { $('.head__actions .vektor-head-btn').remove(); } catch (e2) {}
            try { $('.menu .menu__list [data-action="vektor_cctv"]').remove(); } catch (e3) {}
        }
        if (window.Lampa && Lampa.Modal && typeof Lampa.Modal.close === 'function') {
            try { Lampa.Modal.close(); } catch (e4) {}
        }
        var styleEl = document.getElementById('vektor-cctv-styles');
        if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
    }

    window.__VEKTOR_DESTROY__ = destroyPlugin;
    window.VektorLampa = {
        VERSION: PLUGIN_VERSION,
        ID: PLUGIN_ID,
        open: openHomeScreen,
        destroy: destroyPlugin
    };

    function startPlugin() {
        if (MY_BOOT_SEQ !== window.__VEKTOR_BOOT_SEQ__) return;
        if (runtimeState.booted) return;
        if (!window.Lampa || !Lampa.Component) return;
        runtimeState.booted = true;

        injectStyles();

        if (DEFAULT_BRIDGE_URL && !getPref(KEYS.BRIDGE, '')) {
            setPref(KEYS.BRIDGE, DEFAULT_BRIDGE_URL);
        }

        Lampa.Component.add('vektor_cctv_home', VektorHomeComponent);
        Lampa.Component.add('vektor_cctv_live', VektorLiveComponent);
        Lampa.Component.add('vektor_cctv_multi', VektorMultiComponent);
        Lampa.Component.add('vektor_cctv_archive', VektorArchiveComponent);
        Lampa.Component.add('vektor_cctv_devices', VektorDevicesComponent);

        registerPluginManifest();
        registerSettings();
        addHeaderButton();
        addMenuButton();

        setTimeout(ensureButtonsMounted, 500);
        setTimeout(ensureButtonsMounted, 1800);
        setTimeout(ensureButtonsMounted, 3800);

        if (Lampa.Listener && Lampa.Listener.follow) {
            Lampa.Listener.follow('menu', function (e) {
                if (MY_BOOT_SEQ !== window.__VEKTOR_BOOT_SEQ__) return;
                if (e && e.type === 'end') {
                    addMenuButton();
                    addHeaderButton();
                }
            });
        }
    }

    if (window.appready) {
        startPlugin();
    } else {
        if (window.Lampa && Lampa.Listener && Lampa.Listener.follow) {
            Lampa.Listener.follow('app', function (e) {
                if (e && e.type === 'ready') startPlugin();
            });
        }
        runtimeState.bootFallbackTimer = setTimeout(function () {
            startPlugin();
        }, 1200);
    }
})();
