/*
 * Vektor CCTV — Плагин видеонаблюдения для Lampa TV (Strict ES5)
 * Поддержка: Hikvision DVR / NVR (живые каналы + архив с диска регистратора) и IP-камеры
 * Платформы: Android TV, Samsung Tizen 4+, LG WebOS 4+, Браузер
 * Автообновление: загружается через lampa.js (GitHub Pages + jsDelivr CDN)
 */
(function () {
    'use strict';

    var PLUGIN_VERSION = '2.9.8';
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
        PREVIEW_SEC: 'vektor_cctv_preview_mode_v4',
        PLAYER_MODE: 'vektor_cctv_player_mode',
        SCAN_SUBNET: 'vektor_cctv_scan_subnet',
        DEVICES: 'vektor_cctv_devices_v1',
        CLOUD_ENABLED: 'vektor_cctv_cloud_enabled',
        CLOUD_AUTH_MODE: 'vektor_cctv_cloud_auth_mode',
        CLOUD_SERVER: 'vektor_cctv_cloud_server',
        CLOUD_ACCOUNT: 'vektor_cctv_cloud_account',
        CLOUD_PASSWORD: 'vektor_cctv_cloud_password',
        CLOUD_DDNS_HOST: 'vektor_cctv_cloud_ddns_host',
        CLOUD_DDNS_PORT: 'vektor_cctv_cloud_ddns_port',
        CLOUD_DDNS_RTSP: 'vektor_cctv_cloud_ddns_rtsp',
        CLOUD_DDNS_HTTPS: 'vektor_cctv_cloud_ddns_https',
        CLOUD_HC_DEVICES: 'vektor_cctv_cloud_hc_devices_v1',
        CLOUD_HC_DOMAIN: 'vektor_cctv_cloud_hc_domain',
        CLOUD_HC_SESSION: 'vektor_cctv_cloud_hc_session',
        CLOUD_HC_REFRESH: 'vektor_cctv_cloud_hc_refresh',
        CLOUD_HC_USER_ID: 'vektor_cctv_cloud_hc_userid',
        CLOUD_HC_SHOW_SEPARATE: 'vektor_cctv_cloud_hc_show_separate',
        CLOUD_NAME: 'vektor_cctv_cloud_name',
        CLOUD_REGION: 'vektor_cctv_cloud_region',
        CLOUD_SERIAL: 'vektor_cctv_cloud_serial',
        CLOUD_VERIFY_CODE: 'vektor_cctv_cloud_verify_code',
        CLOUD_APP_KEY: 'vektor_cctv_cloud_app_key',
        CLOUD_APP_SECRET: 'vektor_cctv_cloud_app_secret',
        CLOUD_ACCESS_TOKEN: 'vektor_cctv_cloud_access_token',
        CLOUD_CHANNELS: 'vektor_cctv_cloud_channels',
        MULTI_MODE: 'vektor_cctv_multi_mode'
    };

    var HIKCONNECT_SERVERS = {
        auto: { label: 'Авто · api.hik-connect.com', base: 'https://api.hik-connect.com' },
        sg: { label: 'Сингапур · apiisgp.hik-connect.com', base: 'https://apiisgp.hik-connect.com' },
        eu: { label: 'Европа · apiieu.hik-connect.com', base: 'https://apiieu.hik-connect.com' },
        ru: { label: 'РФ / СНГ · api.hik-connectru.com', base: 'https://api.hik-connectru.com' },
        us: { label: 'США · apiius.hik-connect.com', base: 'https://apiius.hik-connect.com' },
        guarding: { label: 'Guarding Vision · api.guardingvision.com', base: 'https://api.guardingvision.com' }
    };

    var EZVIZ_REGIONS = {
        sg: { label: 'Сингапур · litedev.sgp.hik-connect.com (isgpopen)', base: 'https://isgpopen.ezvizlife.com', dvrHost: 'litedev.sgp.hik-connect.com' },
        eu: { label: 'Европа · litedev.eu.hik-connect.com (ieuopen)', base: 'https://ieuopen.ezvizlife.com', dvrHost: 'litedev.eu.hik-connect.com' },
        ru: { label: 'РФ / СНГ · litedev.rus.hik-connect.com (iruopen)', base: 'https://iruopen.ezvizlife.com', dvrHost: 'litedev.rus.hik-connect.com' },
        global: { label: 'Глобальный · litedev.hik-connect.com (open)', base: 'https://open.ezvizlife.com', dvrHost: 'litedev.hik-connect.com' },
        us: { label: 'США · litedev.us.hik-connect.com (iusopen)', base: 'https://iusopen.ezvizlife.com', dvrHost: 'litedev.us.hik-connect.com' },
        cn: { label: 'Китай · open.ys7.com', base: 'https://open.ys7.com', dvrHost: 'litedev.ys7.com' }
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
        hikConnectSessionId: '',
        hikConnectRefreshId: '',
        hikConnectApiDomain: '',
        hikConnectUserId: '',
        digestChallenges: {},
        authFailStreak: {},
        authCooldownUntil: {},
        dvrClockMode: {},
        preferredStreamByCam: {},
        mjpegUnsupportedByCam: {},
        hiResParamDisabled: {},
        activeAborts: [],
        lastArchiveCamKey: '',
        lastArchiveDate: '',
        activeLiveCamKey: '',
        activeLiveCameras: [],
        homeActiveCount: 0,
        fullscreenRefCount: 0,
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

    function generateUuidV4() {
        var hex = '0123456789ABCDEF';
        var out = '';
        for (var i = 0; i < 36; i++) {
            if (i === 8 || i === 13 || i === 18 || i === 23) {
                out += '-';
            } else if (i === 14) {
                out += '4';
            } else if (i === 19) {
                out += hex[(Math.floor(Math.random() * 4) + 8)];
            } else {
                out += hex[Math.floor(Math.random() * 16)];
            }
        }
        return out;
    }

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

    function setFullscreenChromeHidden(active) {
        try {
            if (!document || !document.body) return;
            if (active) {
                runtimeState.fullscreenRefCount += 1;
                if (document.body.className.indexOf('vk-tv-fullscreen') < 0) {
                    document.body.className = (document.body.className ? (document.body.className + ' ') : '') + 'vk-tv-fullscreen';
                }
            } else {
                runtimeState.fullscreenRefCount = Math.max(0, runtimeState.fullscreenRefCount - 1);
                if (runtimeState.fullscreenRefCount <= 0) {
                    document.body.className = document.body.className.replace(/\s*\bvk-tv-fullscreen\b/g, '').trim();
                }
            }
        } catch (e) {}
    }

    function resetFullscreenChrome() {
        runtimeState.fullscreenRefCount = 0;
        try {
            if (document && document.body) {
                document.body.className = document.body.className.replace(/\s*\bvk-tv-fullscreen\b/g, '').trim();
            }
        } catch (e) {}
    }

    function focusModalRowAt(wrap, rowIdx) {
        if (!wrap || !wrap.length) return;
        setTimeout(function () {
            try {
                var rows = wrap.find('.selector');
                if (!rows.length) return;
                var idx = Math.max(0, Math.min(rows.length - 1, parseInt(rowIdx, 10) || 0));
                var target = rows[idx];
                if (window.Lampa && Lampa.Controller && typeof Lampa.Controller.collectionFocus === 'function') {
                    Lampa.Controller.collectionFocus(target, wrap);
                }
                if (target && typeof target.scrollIntoView === 'function') {
                    try { target.scrollIntoView({ block: 'nearest' }); } catch (e0) {}
                }
            } catch (e) {}
        }, 50);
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
        var raw = String(getPref(KEYS.PREVIEW_SEC, 'smooth'));
        if (raw === 'smooth' || raw === 'live' || raw === '5' || raw === '10' || raw === 'once' || raw === '0') return raw;
        return 'smooth';
    }

    function getPreviewModeLabel(modeVal) {
        var m = modeVal || getPreviewMode();
        if (m === 'smooth') return 'Плавно (5–10 к/с · живое видео)';
        if (m === 'live') return 'Обновление (~1.5–2 сек)';
        if (m === 'once') return 'Один кадр при входе';
        if (m === '0') return 'Выкл';
        return 'Раз в ' + m + ' сек';
    }

    function getAspectRatioMode() {
        var a = String(getPref(KEYS.ASPECT_RATIO, '16:9'));
        if (a === '16:9' || a === 'fill' || a === 'original' || a === '4:3') return a;
        return '16:9';
    }

    function getAspectRatioLabel(modeVal) {
        var a = modeVal || getAspectRatioMode();
        if (a === 'fill') return 'Весь экран';
        if (a === 'original') return 'Оригинал';
        if (a === '4:3') return '4:3';
        return '16:9';
    }

    function getCameraSourceFilter() {
        var v = String(getPref(KEYS.CLOUD_HC_SHOW_SEPARATE, 'lan') || 'lan').trim();
        if (v === 'cloud') return 'cloud';
        if (v === 'both' || v === '1') return 'both';
        return 'lan';
    }

    function getCameraSourceFilterLabel(modeVal) {
        var m = modeVal || getCameraSourceFilter();
        if (m === 'cloud') return 'Только облако';
        if (m === 'both') return 'Показывать отдельно';
        return 'Только LAN';
    }

    function getNextCameraSourceFilter(modeVal) {
        var m = modeVal || getCameraSourceFilter();
        if (m === 'lan') return 'cloud';
        if (m === 'cloud') return 'both';
        return 'lan';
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
        var r = EZVIZ_REGIONS[regionKey] || EZVIZ_REGIONS.sg;
        return r.label;
    }

    function detectCloudRegionFromServer(rawStr) {
        var s = String(rawStr || '').toLowerCase();
        if (!s) return '';
        if (s.indexOf('sgp') >= 0 || s.indexOf('isgpopen') >= 0 || s.indexOf('singapore') >= 0 || s.indexOf('sg.') >= 0) return 'sg';
        if (s.indexOf('rus') >= 0 || s.indexOf('iruopen') >= 0 || s.indexOf('.ru') >= 0) return 'ru';
        if (s.indexOf('ieuopen') >= 0 || s.indexOf('.eu.') >= 0 || s.indexOf('europe') >= 0) return 'eu';
        if (s.indexOf('iusopen') >= 0 || s.indexOf('.us.') >= 0 || s.indexOf('litedev.us') >= 0) return 'us';
        if (s.indexOf('ys7.com') >= 0 || s.indexOf('china') >= 0) return 'cn';
        if (s.indexOf('open.ezvizlife.com') >= 0 || s.indexOf('litedev.hik-connect.com') >= 0) return 'global';
        return '';
    }

    function countDigits(str) {
        var n = 0;
        for (var i = 0; i < str.length; i++) {
            var ch = str.charCodeAt(i);
            if (ch >= 48 && ch <= 57) n += 1;
        }
        return n;
    }

    function parseHikConnectQrText(rawText) {
        var out = { region: '', serial: '', verifyCode: '' };
        var text = String(rawText || '').trim();
        if (!text) return out;

        out.region = detectCloudRegionFromServer(text);

        // Extract query parameters if QR contains a URL or hik/ezviz scheme
        var snParam = text.match(/(?:^|[?&;,\s])(?:sn|serial|deviceSerial)\s*[:=]\s*([A-Za-z0-9]{6,18})/i);
        if (snParam && snParam[1]) {
            out.serial = snParam[1].toUpperCase();
        }
        var codeParam = text.match(/(?:^|[?&;,\s])(?:code|vcode|verify|verificationCode|pwd)\s*[:=]\s*([A-Za-z0-9]{4,16})/i);
        if (codeParam && codeParam[1]) {
            out.verifyCode = codeParam[1];
        }

        // Split lines / whitespace / separators for standard multi-line Hik-Connect QR payloads
        var parts = text.split(/[\r\n,;|\s]+/);
        for (var i = 0; i < parts.length; i++) {
            var tok = String(parts[i] || '').trim();
            if (!tok) continue;
            var up = tok.toUpperCase();
            if (!out.serial && /^[A-Z0-9]{9}$/.test(up) && countDigits(up) >= 5) {
                out.serial = up;
                continue;
            }
            if (!out.serial && /^[A-Z]{1,2}\d{7,10}$/.test(up)) {
                out.serial = up;
                continue;
            }
        }
        if (!out.verifyCode && out.serial) {
            for (var j = 0; j < parts.length; j++) {
                var t2 = String(parts[j] || '').trim();
                var up2 = t2.toUpperCase();
                if (!t2 || up2 === out.serial) continue;
                if (/^[A-Z]{6}$/.test(up2) && up2 !== 'EZVIZ' && up2 !== 'ONLINE') {
                    out.verifyCode = t2;
                    break;
                }
            }
        }
        return out;
    }

    function getMultiMode() {
        return String(getPref(KEYS.MULTI_MODE, 'mjpeg')) === 'parallel' ? 'parallel' : 'mjpeg';
    }

    function getMultiModeLabel(m) {
        return (m || getMultiMode()) === 'mjpeg' ? 'Живой MJPEG' : 'Быстрые кадры';
    }

    function getHikConnectServerLabel(srvKey) {
        var key = String(srvKey || 'auto').trim().toLowerCase();
        if (HIKCONNECT_SERVERS[key]) return HIKCONNECT_SERVERS[key].label;
        return key || HIKCONNECT_SERVERS.auto.label;
    }

    function getCloudAuthModeLabel(mode) {
        if (mode === 'ddns') return 'Hik-Connect DDNS (Сервер + Пароль)';
        if (mode === 'ezviz') return 'EZVIZ Open Platform (AppKey)';
        return 'Аккаунт Hik-Connect (Сервер + Пароль)';
    }

    function getHikConnectDevicesFromPrefs() {
        var raw = getPref(KEYS.CLOUD_HC_DEVICES, '');
        if (!raw) return { devices: [], cameras: [] };
        try {
            var parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
            if (parsed && typeof parsed === 'object') {
                return {
                    devices: Object.prototype.toString.call(parsed.devices) === '[object Array]' ? parsed.devices : [],
                    cameras: Object.prototype.toString.call(parsed.cameras) === '[object Array]' ? parsed.cameras : []
                };
            }
        } catch (e) {}
        return { devices: [], cameras: [] };
    }

    function saveHikConnectDevicesToPrefs(data) {
        try {
            setPref(KEYS.CLOUD_HC_DEVICES, JSON.stringify({
                devices: (data && data.devices) || [],
                cameras: (data && data.cameras) || []
            }));
            runtimeState.devicesDirty = true;
        } catch (e) {}
    }

    function getCloudConfigFromPrefs() {
        var reg = String(getPref(KEYS.CLOUD_REGION, 'sg') || 'sg');
        if (!EZVIZ_REGIONS[reg]) reg = 'sg';
        var chCount = parseInt(getPref(KEYS.CLOUD_CHANNELS, '8'), 10);
        if (!chCount || chCount < 1) chCount = 8;
        if (chCount > 32) chCount = 32;
        var authMode = String(getPref(KEYS.CLOUD_AUTH_MODE, '') || '').trim();
        if (authMode !== 'hikconnect' && authMode !== 'ddns' && authMode !== 'ezviz') {
            // Preserve legacy EZVIZ mode only if user actually configured AppKey/Token previously
            var hasLegacyEzviz = Boolean(getPref(KEYS.CLOUD_APP_KEY, '') || getPref(KEYS.CLOUD_ACCESS_TOKEN, ''));
            authMode = hasLegacyEzviz ? 'ezviz' : 'hikconnect';
        }
        var ddnsPort = parseInt(getPref(KEYS.CLOUD_DDNS_PORT, '80'), 10);
        if (!ddnsPort || ddnsPort < 1 || ddnsPort > 65535) ddnsPort = 80;
        var ddnsRtsp = parseInt(getPref(KEYS.CLOUD_DDNS_RTSP, '554'), 10);
        if (!ddnsRtsp || ddnsRtsp < 1 || ddnsRtsp > 65535) ddnsRtsp = 554;
        return {
            enabled: String(getPref(KEYS.CLOUD_ENABLED, '0')) === '1',
            authMode: authMode,
            cloudServer: String(getPref(KEYS.CLOUD_SERVER, 'auto') || 'auto').trim(),
            cloudAccount: String(getPref(KEYS.CLOUD_ACCOUNT, '') || '').trim(),
            cloudPassword: String(getPref(KEYS.CLOUD_PASSWORD, '') || ''),
            ddnsHost: String(getPref(KEYS.CLOUD_DDNS_HOST, '') || '').trim(),
            ddnsPort: ddnsPort,
            ddnsRtsp: ddnsRtsp,
            ddnsHttps: String(getPref(KEYS.CLOUD_DDNS_HTTPS, '0')) === '1',
            name: String(getPref(KEYS.CLOUD_NAME, 'Облако Hik-Connect') || 'Облако Hik-Connect').trim(),
            cloudRegion: reg,
            cloudSerial: String(getPref(KEYS.CLOUD_SERIAL, '') || '').trim().toUpperCase(),
            cloudVerifyCode: String(getPref(KEYS.CLOUD_VERIFY_CODE, '') || '').trim(),
            cloudAppKey: String(getPref(KEYS.CLOUD_APP_KEY, '') || '').trim(),
            cloudAppSecret: String(getPref(KEYS.CLOUD_APP_SECRET, '') || '').trim(),
            cloudAccessToken: String(getPref(KEYS.CLOUD_ACCESS_TOKEN, '') || '').trim(),
            channelCount: chCount
        };
    }

    function saveCloudConfigToPrefs(cfg) {
        setPref(KEYS.CLOUD_ENABLED, cfg.enabled ? '1' : '0');
        setPref(KEYS.CLOUD_AUTH_MODE, (cfg.authMode === 'ddns' || cfg.authMode === 'ezviz') ? cfg.authMode : 'hikconnect');
        setPref(KEYS.CLOUD_SERVER, String(cfg.cloudServer || 'auto').trim());
        setPref(KEYS.CLOUD_ACCOUNT, String(cfg.cloudAccount || '').trim());
        setPref(KEYS.CLOUD_PASSWORD, String(cfg.cloudPassword || ''));
        setPref(KEYS.CLOUD_DDNS_HOST, String(cfg.ddnsHost || '').trim());
        setPref(KEYS.CLOUD_DDNS_PORT, String(cfg.ddnsPort || (cfg.ddnsHttps ? 443 : 80)));
        setPref(KEYS.CLOUD_DDNS_RTSP, String(cfg.ddnsRtsp || 554));
        setPref(KEYS.CLOUD_DDNS_HTTPS, cfg.ddnsHttps ? '1' : '0');
        setPref(KEYS.CLOUD_NAME, String(cfg.name || 'Облако Hik-Connect').trim());
        setPref(KEYS.CLOUD_REGION, EZVIZ_REGIONS[cfg.cloudRegion] ? cfg.cloudRegion : 'sg');
        setPref(KEYS.CLOUD_SERIAL, String(cfg.cloudSerial || '').trim().toUpperCase());
        setPref(KEYS.CLOUD_VERIFY_CODE, String(cfg.cloudVerifyCode || '').trim());
        setPref(KEYS.CLOUD_APP_KEY, String(cfg.cloudAppKey || '').trim());
        setPref(KEYS.CLOUD_APP_SECRET, String(cfg.cloudAppSecret || '').trim());
        setPref(KEYS.CLOUD_ACCESS_TOKEN, String(cfg.cloudAccessToken || '').trim());
        setPref(KEYS.CLOUD_CHANNELS, String(Math.max(1, Math.min(32, parseInt(cfg.channelCount, 10) || 8))));
        delete runtimeState.cloudTokens['cloud-prefs'];
        runtimeState.devicesDirty = true;
    }

    function openCloudHelpModalStandalone(onBack) {
        var helpWrap = $(
            '<div class="vk-tv-list" style="padding:0.4em 0;">' +
                '<div class="vk-tv-notice" style="margin-bottom:0.8em;">' +
                    '<b>Как подключить облако Hik-Connect (без AppKey и ключей разработчика):</b><br/><br/>' +
                    '1. <b>Аккаунт Hik-Connect (как в мобильном приложении):</b> выберите сервер (обычно <b>Авто</b> или Сингапур/Европа/РФ), введите ваш <b>логин</b> (Email или телефон Hik-Connect) и <b>пароль</b>, затем нажмите «Войти и загрузить камеры». Регистратор и все его каналы загрузятся автоматически.<br/><br/>' +
                    '2. <b>Hik-Connect DDNS / Внешний сервер:</b> если в приложении Hik-Connect включён DDNS (например <span style="color:#93C5FD;">myhome.hik-connect.com</span>), просто укажите сервер, логин (<span style="color:#93C5FD;">admin</span>) и пароль регистратора — сразу заработает живое видео HD/SD и архив.<br/><br/>' +
                    '3. <b>Подсказка для Smart TV:</b> если браузер телевизора блокирует прямой запрос к <span style="color:#93C5FD;">api.hik-connect.com</span> из-за CORS, подключите ПК-шлюз Vektor NVR — он автоматически выполнит вход в Hik-Connect за телевизор.<br/><br/>' +
                    '4. <b>EZVIZ Open Platform:</b> нужен только тем, у кого уже есть AppKey / AppSecret в кабинете open.ezvizlife.com.' +
                '</div>' +
            '</div>'
        );
        var closeRow = $('<div class="vk-tv-row selector"><div class="vk-tv-row-main"><div class="vk-tv-row-title">Понятно, вернуться назад</div></div><div class="vk-tv-row-right">OK</div></div>');
        closeRow.on('hover:enter', function () {
            Lampa.Modal.close();
            if (onBack) onBack();
        });
        helpWrap.append(closeRow);
        Lampa.Modal.open({
            title: 'Справка: Облако Hik-Connect',
            html: helpWrap,
            size: 'medium',
            onBack: function () {
                Lampa.Modal.close();
                if (onBack) onBack();
            }
        });
    }

    function openCloudSettingsModal(onSaved, onBackCancel) {
        var cfg = getCloudConfigFromPrefs();
        var hcServerOrder = ['auto', 'sg', 'eu', 'ru', 'us', 'guarding'];
        var regionOrder = ['sg', 'eu', 'ru', 'global', 'us', 'cn'];
        var authModes = ['hikconnect', 'ddns', 'ezviz'];
        var modalOpen = false;
        var wrap = $('<div class="vk-tv-list" style="padding:0.35em 0;"></div>');

        function populateWrap(restoreFocusIdx) {
            wrap.empty();
            var rowCount = 0;

            function addRow(title, sub, val, fn, rowStyle) {
                var myIdx = rowCount;
                rowCount += 1;
                var r = $(
                    '<div class="vk-tv-row selector"' + (rowStyle ? (' style="' + rowStyle + '"') : '') + '>' +
                        '<div class="vk-tv-row-main">' +
                            '<div class="vk-tv-row-title">' + escHtml(title) + '</div>' +
                            (sub ? '<div class="vk-tv-row-sub">' + escHtml(sub) + '</div>' : '') +
                        '</div>' +
                        '<div class="vk-tv-row-right">' + escHtml(val) + '</div>' +
                    '</div>'
                );
                var rightNode = r.find('.vk-tv-row-right')[0];
                var subNode = r.find('.vk-tv-row-sub')[0] || null;
                r.on('hover:enter', function () {
                    fn(r, rightNode, subNode, myIdx);
                });
                wrap.append(r);
                return r;
            }

            // Row 0: Connection Method (updates wrap IN-PLACE without closing/reopening Modal!)
            addRow(
                'Способ подключения к облаку',
                'Нажмите OK для переключения: Аккаунт Hik-Connect · DDNS · EZVIZ Open Platform',
                getCloudAuthModeLabel(cfg.authMode),
                function (_r, _right, _sub, myIdx) {
                    var idx = authModes.indexOf(cfg.authMode);
                    cfg.authMode = authModes[(idx + 1) % authModes.length];
                    saveCloudConfigToPrefs(cfg);
                    populateWrap(myIdx);
                },
                'background:#13203A;border-color:#2563EB;'
            );

            // Row 1: Enable/Disable toggle (updates IN-PLACE, zero reload!)
            addRow(
                'Облако Hik-Connect',
                'Все изменения сохраняются автоматически без перезагрузки окна',
                cfg.enabled ? 'ВКЛЮЧЕНО' : 'ВЫКЛЮЧЕНО',
                function (r, rightNode) {
                    cfg.enabled = !cfg.enabled;
                    saveCloudConfigToPrefs(cfg);
                    if (rightNode) rightNode.textContent = cfg.enabled ? 'ВКЛЮЧЕНО' : 'ВЫКЛЮЧЕНО';
                    if (r && r[0]) {
                        r[0].style.background = cfg.enabled ? '#11261B' : '';
                        r[0].style.borderColor = cfg.enabled ? '#22C55E' : '';
                    }
                    notify(cfg.enabled ? 'Облако включено' : 'Облако выключено');
                },
                cfg.enabled ? 'background:#11261B;border-color:#22C55E;' : ''
            );

            if (cfg.authMode === 'hikconnect') {
                // SIMPLE HIK-CONNECT MOBILE FLOW: Server + Account + Password ONLY!
                addRow(
                    'Сервер облака Hik-Connect',
                    'Обычно «Авто» (сервер подбирается сам по аккаунту, как в приложении Hik-Connect)',
                    getHikConnectServerLabel(cfg.cloudServer),
                    function (_r, rightNode) {
                        var idx = hcServerOrder.indexOf(cfg.cloudServer);
                        cfg.cloudServer = hcServerOrder[(idx + 1) % hcServerOrder.length];
                        saveCloudConfigToPrefs(cfg);
                        if (rightNode) rightNode.textContent = getHikConnectServerLabel(cfg.cloudServer);
                    }
                );

                addRow(
                    'Логин (Email или телефон Hik-Connect)',
                    'Учётная запись из мобильного приложения Hik-Connect',
                    cfg.cloudAccount || 'Не задан',
                    function (_r, _right, _sub, myIdx) {
                        openModalInput({
                            title: 'Логин Hik-Connect (Email или номер телефона)',
                            value: cfg.cloudAccount,
                            free: true,
                            nosave: true
                        }, function (v) {
                            if (v !== undefined && v !== null) {
                                cfg.cloudAccount = String(v).trim();
                                saveCloudConfigToPrefs(cfg);
                            }
                        }, function () { openOrRefresh(myIdx); });
                    }
                );

                addRow(
                    'Пароль Hik-Connect',
                    'Пароль от аккаунта Hik-Connect (AppKey и AppSecret НЕ нужны)',
                    cfg.cloudPassword ? '•••••• (задан)' : 'Не задан',
                    function (_r, _right, _sub, myIdx) {
                        openModalInput({
                            title: 'Пароль аккаунта Hik-Connect',
                            value: cfg.cloudPassword,
                            free: true,
                            nosave: true
                        }, function (v) {
                            if (v !== undefined && v !== null) {
                                cfg.cloudPassword = String(v);
                                saveCloudConfigToPrefs(cfg);
                            }
                        }, function () { openOrRefresh(myIdx); });
                    }
                );

                addRow(
                    'Код подтверждения / пароль DVR (необязательно)',
                    'Оставьте пустым, если не нужно; используется для расшифровки или прямого видео',
                    cfg.cloudVerifyCode ? '•••••• (задан)' : 'Не задан',
                    function (_r, _right, _sub, myIdx) {
                        openModalInput({
                            title: 'Verification Code или пароль DVR (опционально)',
                            value: cfg.cloudVerifyCode,
                            free: true,
                            nosave: true
                        }, function (v) {
                            if (v !== undefined && v !== null) {
                                cfg.cloudVerifyCode = String(v).trim();
                                saveCloudConfigToPrefs(cfg);
                            }
                        }, function () { openOrRefresh(myIdx); });
                    }
                );

                var cachedHc = getHikConnectDevicesFromPrefs();
                var savedSess = String(runtimeState.hikConnectSessionId || getPref(KEYS.CLOUD_HC_SESSION, '') || '').trim();
                var savedDom = String(runtimeState.hikConnectApiDomain || getPref(KEYS.CLOUD_HC_DOMAIN, '') || '').trim();
                var isHcConnected = Boolean(savedSess);
                var hcBtnTitle = isHcConnected
                    ? 'Облако Hik-Connect подключено — обновить список камер'
                    : 'Войти в облако Hik-Connect и загрузить камеры';
                var hcBtnRight = isHcConnected ? 'Подключено ✓' : 'Подключить';
                var hcBtnStyle = isHcConnected
                    ? 'background:#11261B;border-color:#22C55E;'
                    : 'background:#2563EB;border-color:#3B82F6;';
                var hcCountSub = isHcConnected
                    ? ('Подключено (' + (savedDom || 'Hik-Connect') + ') · Устройств: ' + cachedHc.devices.length + ', камер: ' + cachedHc.cameras.length + ' · Нажмите OK для обновления')
                    : (cachedHc.cameras.length > 0
                        ? ('Загружено устройств: ' + cachedHc.devices.length + ', камер: ' + cachedHc.cameras.length)
                        : 'Войти по логину и паролю, получить список ваших регистраторов и камер');

                function runHikConnectLoginFlow(rowEl, rightNode, subNode, imageCode, focusIdx) {
                    if (!cfg.cloudAccount || !cfg.cloudPassword) {
                        notify('Введите логин и пароль аккаунта Hik-Connect');
                        return;
                    }
                    if (rightNode) rightNode.textContent = 'Вход...';
                    if (subNode) subNode.textContent = 'Подключение к облаку Hik-Connect (проверка сервера и аккаунта)...';
                    notify('Подключение к облаку Hik-Connect...');
                    loginHikConnectAccount(cfg, function (res) {
                        if (res && res.ok) {
                            cfg.enabled = true;
                            saveCloudConfigToPrefs(cfg);
                            var camCnt = (res.cameras && res.cameras.length) ? res.cameras.length : 0;
                            var devCnt = (res.devices && res.devices.length) ? res.devices.length : 0;
                            if (rightNode) rightNode.textContent = 'Подключено ✓';
                            if (subNode) subNode.textContent = 'Подключено (' + (res.apiDomain || 'Hik-Connect') + ') · Устройств: ' + devCnt + ', камер: ' + camCnt;
                            if (rowEl && rowEl[0]) {
                                rowEl[0].style.background = '#11261B';
                                rowEl[0].style.borderColor = '#22C55E';
                            }
                            notify('Облако Hik-Connect подключено! Устройств: ' + devCnt + ', камер: ' + camCnt);
                            populateWrap(typeof focusIdx === 'number' ? focusIdx : 0);
                            return;
                        }
                        if (res && res.captchaRequired) {
                            if (rightNode) rightNode.textContent = 'Капча';
                            if (subNode) subNode.textContent = 'Hik-Connect запросил код с картинки — введите символы капчи';
                            var capWrap = $('<div class="vk-tv-list" style="padding:0.4em 0;"></div>');
                            if (res.captchaImage) {
                                capWrap.append(
                                    '<div style="text-align:center;margin-bottom:0.9em;padding:0.7em;background:#0F172A;border-radius:0.6em;">' +
                                        '<img src="' + escHtml(res.captchaImage) + '" alt="CAPTCHA" style="max-width:260px;height:auto;border-radius:0.35em;background:#fff;padding:4px;" />' +
                                        '<div style="margin-top:0.5em;font-size:0.85em;color:#CBD5E1;">Введите символы с картинки (требование безопасности Hik-Connect)</div>' +
                                    '</div>'
                                );
                            }
                            var enterCapRow = $('<div class="vk-tv-row selector" style="background:#2563EB;border-color:#3B82F6;"><div class="vk-tv-row-main"><div class="vk-tv-row-title">Ввести код с картинки</div><div class="vk-tv-row-sub">Откроется клавиатура для ввода 4 символов</div></div><div class="vk-tv-row-right">Ввести</div></div>');
                            enterCapRow.on('hover:enter', function () {
                                Lampa.Modal.close();
                                Lampa.Input.edit({ title: 'Код с картинки Hik-Connect', value: '', free: true, nosave: true }, function (codeVal) {
                                    var cleanCode = String(codeVal || '').trim();
                                    openOrRefresh(typeof focusIdx === 'number' ? focusIdx : 0);
                                    if (cleanCode) {
                                        setTimeout(function () {
                                            runHikConnectLoginFlow(rowEl, rightNode, subNode, cleanCode, focusIdx);
                                        }, 180);
                                    }
                                });
                            });
                            capWrap.append(enterCapRow);
                            var cancelCapRow = $('<div class="vk-tv-row selector"><div class="vk-tv-row-main"><div class="vk-tv-row-title">Отмена</div></div><div class="vk-tv-row-right">Назад</div></div>');
                            cancelCapRow.on('hover:enter', function () {
                                Lampa.Modal.close();
                                openOrRefresh(typeof focusIdx === 'number' ? focusIdx : 0);
                            });
                            capWrap.append(cancelCapRow);
                            modalOpen = false;
                            Lampa.Modal.close();
                            Lampa.Modal.open({
                                title: 'Проверка безопасности Hik-Connect',
                                html: capWrap,
                                size: 'medium',
                                onBack: function () {
                                    Lampa.Modal.close();
                                    openOrRefresh(typeof focusIdx === 'number' ? focusIdx : 0);
                                }
                            });
                            return;
                        }
                        if (rightNode) rightNode.textContent = 'Повторить';
                        var errText = (res && res.error) ? res.error : 'Нет ответа сервера Hik-Connect';
                        if (subNode) subNode.textContent = errText;
                        notify('Hik-Connect: ' + errText);
                    }, imageCode || '');
                }

                addRow(
                    'Лимит каналов из облака',
                    'Убирает пустые IP-слоты гибридных регистраторов (по умолчанию 8 кан.)',
                    'До ' + (cfg.channelCount || 8) + ' кан.',
                    function (_r, rightNode) {
                        var opts = [4, 8, 12, 16, 32];
                        var idx = opts.indexOf(Number(cfg.channelCount) || 8);
                        cfg.channelCount = opts[(idx + 1) % opts.length];
                        saveCloudConfigToPrefs(cfg);
                        if (rightNode) rightNode.textContent = 'До ' + cfg.channelCount + ' кан.';
                    }
                );

                var srcFilter = getCameraSourceFilter();
                addRow(
                    'Источник камер в списке',
                    'Только LAN (локальный DVR), Только облако (Hik-Connect) или Показывать отдельно без повторов',
                    getCameraSourceFilterLabel(srcFilter),
                    function (_r, rightNode) {
                        srcFilter = getNextCameraSourceFilter(srcFilter);
                        setPref(KEYS.CLOUD_HC_SHOW_SEPARATE, srcFilter);
                        if (rightNode) rightNode.textContent = getCameraSourceFilterLabel(srcFilter);
                    }
                );

                addRow(
                    hcBtnTitle,
                    hcCountSub,
                    hcBtnRight,
                    function (r, rightNode, subNode, myIdx) {
                        runHikConnectLoginFlow(r, rightNode, subNode, '', myIdx);
                    },
                    hcBtnStyle
                );

                if (isHcConnected) {
                    addRow(
                        'Выйти из аккаунта Hik-Connect',
                        'Очистить текущую сессию и список облачных камер (логин и пароль останутся в полях)',
                        'Выйти',
                        function (_r, _right, _sub, myIdx) {
                            runtimeState.hikConnectSessionId = '';
                            runtimeState.hikConnectRefreshId = '';
                            runtimeState.hikConnectApiDomain = '';
                            runtimeState.hikConnectUserId = '';
                            setPref(KEYS.CLOUD_HC_SESSION, '');
                            setPref(KEYS.CLOUD_HC_REFRESH, '');
                            setPref(KEYS.CLOUD_HC_DOMAIN, '');
                            setPref(KEYS.CLOUD_HC_USER_ID, '');
                            saveHikConnectDevicesToPrefs({ devices: [], cameras: [] });
                            notify('Сессия Hik-Connect сброшена');
                            populateWrap(Math.max(0, myIdx - 1));
                        },
                        'background:#2A1215;border-color:#7F1D1D;'
                    );
                }
            } else if (cfg.authMode === 'ddns') {
                // SIMPLE HIK-CONNECT DDNS / SERVER + PASSWORD FLOW!
                addRow(
                    'Сервер / Домен Hik-Connect DDNS (или IP)',
                    'Например: myhome.hik-connect.com или внешний IP-адрес регистратора',
                    cfg.ddnsHost || 'Не указан',
                    function (_r, _right, _sub, myIdx) {
                        openModalInput({
                            title: 'Домен Hik-Connect DDNS или IP-адрес',
                            value: cfg.ddnsHost,
                            free: true,
                            nosave: true
                        }, function (v) {
                            if (v !== undefined && v !== null) {
                                cfg.ddnsHost = String(v).trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
                                saveCloudConfigToPrefs(cfg);
                            }
                        }, function () { openOrRefresh(myIdx); });
                    }
                );

                addRow(
                    'Логин регистратора',
                    'Обычно admin',
                    cfg.cloudAccount || 'admin',
                    function (_r, _right, _sub, myIdx) {
                        openModalInput({
                            title: 'Логин регистратора Hikvision (обычно admin)',
                            value: cfg.cloudAccount || 'admin',
                            free: true,
                            nosave: true
                        }, function (v) {
                            if (v !== undefined && v !== null) {
                                cfg.cloudAccount = String(v).trim();
                                saveCloudConfigToPrefs(cfg);
                            }
                        }, function () { openOrRefresh(myIdx); });
                    }
                );

                addRow(
                    'Пароль регистратора',
                    'Пароль от видеорегистратора Hikvision',
                    cfg.cloudPassword ? '•••••• (задан)' : 'Не задан',
                    function (_r, _right, _sub, myIdx) {
                        openModalInput({
                            title: 'Пароль регистратора Hikvision',
                            value: cfg.cloudPassword,
                            free: true,
                            nosave: true
                        }, function (v) {
                            if (v !== undefined && v !== null) {
                                cfg.cloudPassword = String(v);
                                saveCloudConfigToPrefs(cfg);
                            }
                        }, function () { openOrRefresh(myIdx); });
                    }
                );

                addRow(
                    'Протокол (HTTP / HTTPS)',
                    'Для удалённого доступа по порту 443 включите HTTPS',
                    cfg.ddnsHttps ? ('HTTPS :' + cfg.ddnsPort) : ('HTTP :' + cfg.ddnsPort),
                    function (_r, rightNode) {
                        cfg.ddnsHttps = !cfg.ddnsHttps;
                        if (cfg.ddnsHttps && cfg.ddnsPort === 80) cfg.ddnsPort = 443;
                        else if (!cfg.ddnsHttps && cfg.ddnsPort === 443) cfg.ddnsPort = 80;
                        saveCloudConfigToPrefs(cfg);
                        if (rightNode) rightNode.textContent = cfg.ddnsHttps ? ('HTTPS :' + cfg.ddnsPort) : ('HTTP :' + cfg.ddnsPort);
                    }
                );

                addRow(
                    'Порт HTTP/HTTPS и RTSP',
                    'Нажмите OK, чтобы изменить HTTP-порт (обычно 80, 8080 или 443)',
                    'HTTP :' + cfg.ddnsPort + ' / RTSP :' + cfg.ddnsRtsp,
                    function (_r, _right, _sub, myIdx) {
                        openModalInput({
                            title: 'HTTP/HTTPS порт регистратора (80, 8080, 443)',
                            value: String(cfg.ddnsPort),
                            free: true,
                            nosave: true
                        }, function (v) {
                            var p = parseInt(v, 10);
                            if (p > 0 && p <= 65535) {
                                cfg.ddnsPort = p;
                                saveCloudConfigToPrefs(cfg);
                            }
                        }, function () { openOrRefresh(myIdx); });
                    }
                );

                addRow(
                    'Количество каналов',
                    'Сколько каналов показать (автоопределяется при проверке)',
                    String(cfg.channelCount) + ' кан.',
                    function (_r, rightNode) {
                        var choices = [4, 8, 16, 32, 1, 2];
                        var idx = choices.indexOf(cfg.channelCount);
                        cfg.channelCount = choices[(idx + 1) % choices.length];
                        saveCloudConfigToPrefs(cfg);
                        if (rightNode) rightNode.textContent = String(cfg.channelCount) + ' кан.';
                    }
                );

                addRow(
                    'Проверить и включить Hik-Connect DDNS',
                    'Проверить соединение по ISAPI и сразу добавить каналы',
                    'Подключить',
                    function (_r, rightNode, subNode) {
                        if (!isValidHostOrIp(cfg.ddnsHost)) {
                            notify('Укажите корректный сервер/домен DDNS или IP-адрес');
                            return;
                        }
                        if (rightNode) rightNode.textContent = 'Проверка...';
                        var testDev = {
                            ip: cfg.ddnsHost,
                            httpPort: cfg.ddnsPort,
                            rtspPort: cfg.ddnsRtsp,
                            useHttps: cfg.ddnsHttps,
                            username: cfg.cloudAccount || 'admin',
                            password: cfg.cloudPassword || ''
                        };
                        inspectHikvisionDirect(testDev, function (info) {
                            cfg.enabled = true;
                            if (info && info.ok) {
                                if (info.channelCount) cfg.channelCount = info.channelCount;
                                if (info.deviceName) cfg.name = info.deviceName;
                                saveCloudConfigToPrefs(cfg);
                                if (rightNode) rightNode.textContent = 'Готово ✓';
                                if (subNode) subNode.textContent = 'Подключено: ' + (info.model || 'Hikvision') + ' (' + cfg.channelCount + ' кан.)';
                                notify('DDNS подключён: ' + (info.model || cfg.ddnsHost) + ' (' + cfg.channelCount + ' кан.)');
                            } else {
                                saveCloudConfigToPrefs(cfg);
                                if (rightNode) rightNode.textContent = 'Сохранено';
                                var msg = (info && info.error) ? info.error : 'Сохранено (откройте камеры на главном экране)';
                                if (subNode) subNode.textContent = msg;
                                notify('DDNS сохранён и включён (' + cfg.channelCount + ' кан.)');
                            }
                        });
                    },
                    'background:#2563EB;border-color:#3B82F6;'
                );
            } else {
                // OPTIONAL ADVANCED MODE: EZVIZ Open Platform (AppKey / AppSecret / Token)
                addRow(
                    'Вставить из QR-кода Hik-Connect / сервера',
                    'Автоподбор региона, серийного номера и кода подтверждения',
                    'Вставить',
                    function (_r, _right, _sub, myIdx) {
                        openModalInput({
                            title: 'Текст QR-кода или сервер (напр. litedev.sgp.hik-connect.com)',
                            value: '',
                            free: true,
                            nosave: true
                        }, function (v) {
                            if (!v) return;
                            var parsed = parseHikConnectQrText(v);
                            var hits = [];
                            if (parsed.region) { cfg.cloudRegion = parsed.region; hits.push('регион ' + parsed.region.toUpperCase()); }
                            if (parsed.serial) { cfg.cloudSerial = parsed.serial; hits.push('SN ' + parsed.serial); }
                            if (parsed.verifyCode) { cfg.cloudVerifyCode = parsed.verifyCode; hits.push('код задан'); }
                            saveCloudConfigToPrefs(cfg);
                            notify(hits.length > 0 ? ('Распознано: ' + hits.join(', ')) : 'Не удалось распознать QR/сервер');
                        }, function () { openOrRefresh(myIdx); });
                    }
                );

                addRow('Регион облака EZVIZ', 'Сверьте с Server Address на DVR', getCloudRegionLabel(cfg.cloudRegion), function (_r, rightNode) {
                    var idx = regionOrder.indexOf(cfg.cloudRegion);
                    cfg.cloudRegion = regionOrder[(idx + 1) % regionOrder.length];
                    saveCloudConfigToPrefs(cfg);
                    if (rightNode) rightNode.textContent = getCloudRegionLabel(cfg.cloudRegion);
                });

                addRow('Серийный номер DVR (Serial)', '9 символов с наклейки регистратора', cfg.cloudSerial || 'Не указан', function (_r, _right, _sub, myIdx) {
                    openModalInput({ title: 'Серийный номер DVR (напр. C12345678)', value: cfg.cloudSerial, free: true, nosave: true }, function (v) {
                        if (v !== undefined && v !== null) {
                            cfg.cloudSerial = String(v).trim().toUpperCase();
                            saveCloudConfigToPrefs(cfg);
                        }
                    }, function () { openOrRefresh(myIdx); });
                });

                addRow('Verification Code (опционально)', 'Нужен только если на DVR включено шифрование потока', cfg.cloudVerifyCode ? '•••••• (задан)' : 'Пусто', function (_r, _right, _sub, myIdx) {
                    openModalInput({ title: 'Verification Code (6 символов)', value: cfg.cloudVerifyCode, free: true, nosave: true }, function (v) {
                        if (v !== undefined && v !== null) {
                            cfg.cloudVerifyCode = String(v).trim();
                            saveCloudConfigToPrefs(cfg);
                        }
                    }, function () { openOrRefresh(myIdx); });
                });

                addRow('AppKey (open.ezvizlife.com)', 'Ключ приложения EZVIZ Open Platform', cfg.cloudAppKey ? (cfg.cloudAppKey.slice(0, 6) + '…') : 'Не задан', function (_r, _right, _sub, myIdx) {
                    openModalInput({ title: 'AppKey (EZVIZ Open Platform)', value: cfg.cloudAppKey, free: true, nosave: true }, function (v) {
                        if (v !== undefined && v !== null) {
                            cfg.cloudAppKey = String(v).trim();
                            saveCloudConfigToPrefs(cfg);
                        }
                    }, function () { openOrRefresh(myIdx); });
                });

                addRow('AppSecret (open.ezvizlife.com)', 'Секретный ключ приложения', cfg.cloudAppSecret ? '•••••• (задан)' : 'Не задан', function (_r, _right, _sub, myIdx) {
                    openModalInput({ title: 'AppSecret (EZVIZ Open Platform)', value: cfg.cloudAppSecret, free: true, nosave: true }, function (v) {
                        if (v !== undefined && v !== null) {
                            cfg.cloudAppSecret = String(v).trim();
                            saveCloudConfigToPrefs(cfg);
                        }
                    }, function () { openOrRefresh(myIdx); });
                });

                addRow('Access Token (вместо AppKey/Secret)', 'Опционально, если уже есть готовый токен', cfg.cloudAccessToken ? '•••••• (задан)' : 'Авто по AppKey', function (_r, _right, _sub, myIdx) {
                    openModalInput({ title: 'Access Token (опционально)', value: cfg.cloudAccessToken, free: true, nosave: true }, function (v) {
                        if (v !== undefined && v !== null) {
                            cfg.cloudAccessToken = String(v).trim();
                            saveCloudConfigToPrefs(cfg);
                        }
                    }, function () { openOrRefresh(myIdx); });
                });

                addRow('Количество каналов', 'Сколько камер показать (1–32)', String(cfg.channelCount) + ' кан.', function (_r, rightNode) {
                    var choices = [4, 8, 16, 32, 1, 2];
                    var idx = choices.indexOf(cfg.channelCount);
                    cfg.channelCount = choices[(idx + 1) % choices.length];
                    saveCloudConfigToPrefs(cfg);
                    if (rightNode) rightNode.textContent = String(cfg.channelCount) + ' кан.';
                });

                addRow('Проверить EZVIZ Open Platform (канал 1)', 'Запросить HLS-поток по AppKey/Token', 'Тест', function (_r, rightNode, subNode) {
                    if (!cfg.cloudSerial || cfg.cloudSerial.length < 5) {
                        notify('Введите серийный номер регистратора');
                        return;
                    }
                    if (!cfg.cloudAccessToken && (!cfg.cloudAppKey || !cfg.cloudAppSecret)) {
                        notify('Укажите AppKey + AppSecret или Access Token (или переключите режим на «Аккаунт Hik-Connect» сверху)');
                        return;
                    }
                    if (rightNode) rightNode.textContent = 'Тест...';
                    resolveCloudCameraLiveUrl({
                        deviceId: 'cloud-prefs',
                        channelNumber: 1,
                        cloudRegion: cfg.cloudRegion,
                        cloudSerial: cfg.cloudSerial,
                        cloudVerifyCode: cfg.cloudVerifyCode,
                        cloudAppKey: cfg.cloudAppKey,
                        cloudAppSecret: cfg.cloudAppSecret,
                        cloudAccessToken: cfg.cloudAccessToken
                    }, 'main', function (res) {
                        if (res && res.ok) {
                            cfg.enabled = true;
                            saveCloudConfigToPrefs(cfg);
                            if (rightNode) rightNode.textContent = 'Готово ✓';
                            if (subNode) subNode.textContent = 'Облако EZVIZ отвечает, HLS поток готов';
                            notify('Успешно! Облако EZVIZ отвечает, HLS поток готов');
                        } else {
                            if (rightNode) rightNode.textContent = 'Ошибка';
                            var em = (res && res.error) ? res.error : 'нет ответа сервера';
                            if (subNode) subNode.textContent = em;
                            notify('Ошибка облака: ' + em);
                        }
                    });
                }, 'background:#2563EB;border-color:#3B82F6;');
            }

            addRow('Справка по подключению облака Hik-Connect', 'Как подключиться без AppKey', 'Открыть', function () {
                modalOpen = false;
                Lampa.Modal.close();
                openCloudHelpModalStandalone(function () { openOrRefresh(0); });
            });

            addRow('Готово (перейти к камерам)', 'Все параметры уже сохранены', 'Закрыть', function () {
                saveCloudConfigToPrefs(cfg);
                modalOpen = false;
                Lampa.Modal.close();
                if (onSaved) onSaved(cfg);
                else Lampa.Controller.toggle('content');
            });

            if (modalOpen) {
                try {
                    if (window.Lampa && Lampa.Controller && typeof Lampa.Controller.collectionSet === 'function') {
                        Lampa.Controller.collectionSet(wrap);
                    }
                } catch (e) {}
                if (restoreFocusIdx !== undefined && restoreFocusIdx !== null) {
                    focusModalRowAt(wrap, restoreFocusIdx);
                }
            }
        }

        function openOrRefresh(focusIdx) {
            modalOpen = false;
            populateWrap(focusIdx);
            modalOpen = true;
            Lampa.Modal.open({
                title: 'Облако Hik-Connect · v' + PLUGIN_VERSION,
                html: wrap,
                size: 'medium',
                onBack: function () {
                    modalOpen = false;
                    saveCloudConfigToPrefs(cfg);
                    Lampa.Modal.close();
                    if (onBackCancel) onBackCancel();
                    else if (onSaved) onSaved(cfg);
                    else Lampa.Controller.toggle('content');
                }
            });
            if (focusIdx !== undefined && focusIdx !== null && focusIdx > 0) {
                focusModalRowAt(wrap, focusIdx);
            }
        }

        openOrRefresh(0);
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
            for (var fk in runtimeState.authFailStreak) {
                if (fk.indexOf(prefix) === 0) delete runtimeState.authFailStreak[fk];
            }
            for (var uk in runtimeState.authCooldownUntil) {
                if (uk.indexOf(prefix) === 0) delete runtimeState.authCooldownUntil[uk];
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
        var s = String(hdr);
        var dIdx = s.search(/\bDigest\s+/i);
        if (dIdx >= 0) s = s.slice(dIdx + 6);
        var nextScheme = s.search(/,\s*(?:Basic|Bearer|NTLM|Negotiate)\s+/i);
        if (nextScheme >= 0) s = s.slice(0, nextScheme);
        var out = {};
        var re = /([a-zA-Z0-9_-]+)=(?:"([^"]+)"|([^\s,]+))/g;
        var m;
        while ((m = re.exec(s)) !== null) {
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

    function parseHikvision401Xml(xmlStr, ip, port, hadDigestChallenge) {
        var txt = String(xmlStr || '');
        var unlockM = txt.match(/<unlockTime[^>]*>(\d+)<\/unlockTime>/i);
        var retryM = txt.match(/<retryLoginTime[^>]*>(\d+)<\/retryLoginTime>/i);
        var lockM = txt.match(/<lockStatus[^>]*>([^<]+)<\/lockStatus>/i);
        var subM = txt.match(/<subStatusCode[^>]*>([^<]+)<\/subStatusCode>/i);
        var subCode = subM ? String(subM[1]).trim().toLowerCase() : '';
        var lockStatus = lockM ? String(lockM[1]).trim().toLowerCase() : '';
        var unlockSec = unlockM ? (parseInt(unlockM[1], 10) || 0) : 0;
        var retryLeft = retryM ? parseInt(retryM[1], 10) : -1;

        var isLocked = (
            subCode === 'userlocked' ||
            subCode === 'lock' ||
            lockStatus === 'lock' ||
            unlockSec > 0 ||
            retryLeft === 0
        );
        if (isLocked) {
            var mins = unlockSec > 0 ? Math.max(1, Math.ceil(unlockSec / 60)) : 30;
            return {
                locked: true,
                unlockSec: unlockSec,
                error: 'Регистратор ' + ip + ':' + port + ' временно заблокировал вход с этого ТВ (Illegal Login Lock, осталось ~' + mins + ' мин). Перезагрузите DVR или подождите разблокировки!'
            };
        }
        if (retryLeft > 0) {
            return {
                locked: false,
                unlockSec: 0,
                error: 'Регистратор ' + ip + ':' + port + ' отклонил пароль (HTTP 401 · осталось попыток: ' + retryLeft + '). Проверьте логин и пароль.'
            };
        }
        if (!hadDigestChallenge) {
            return {
                locked: false,
                unlockSec: 0,
                error: 'HTTP 401 на ' + ip + ':' + port + ' — проверьте пароль или включите «digest/basic» в настройках WEB-аутентификации Hikvision (если ранее было много ошибок входа, перезагрузите DVR).'
            };
        }
        return {
            locked: false,
            unlockSec: 0,
            error: 'Неверный логин/пароль или временная блокировка IP на ' + ip + ':' + port + ' (HTTP 401). Если пароль верный — перезагрузите DVR, чтобы сбросить блокировку входа.'
        };
    }

    function xhrHikvisionDirect(method, cam, pathWithQuery, opts, cb) {
        opts = opts || {};
        var httpPort = cam.httpPort || (cam.useHttps ? 443 : 80);
        var user = cam.username || 'admin';
        var pass = cam.password || '';
        var url = getCamHttpScheme(cam) + '://' + cam.ip + ':' + httpPort + pathWithQuery;
        var cacheKey = cam.ip + ':' + httpPort + ':' + user;
        var credKey = cacheKey + ':' + md5Hex(pass).slice(0, 8);
        var timeoutMs = opts.timeoutMs || 4500;
        var cancelled = false;
        var activeXhr = null;

        // Prevent hammering Hikvision DVR with failing credentials (avoids 30-min Illegal Login Lock!)
        var coolUntil = runtimeState.authCooldownUntil[credKey] || 0;
        if (!opts.bypassAuthCooldown && coolUntil > Date.now()) {
            setTimeout(function () {
                cb({
                    ok: false,
                    status: 401,
                    authFailed: true,
                    corsBlocked: false,
                    error: 'Пауза после HTTP 401 на ' + cam.ip + ':' + httpPort + ' (защита от блокировки DVR — если пароль верный, перезагрузите регистратор или нажмите «Проверить пароль»)'
                });
            }, 0);
            return function () {};
        }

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

        function sendReq(authHeader, attempt, sentNonce) {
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
                    runtimeState.authFailStreak[credKey] = 0;
                    delete runtimeState.authCooldownUntil[credKey];
                    finish({
                        ok: true,
                        status: xhr.status,
                        blob: opts.responseType === 'blob' ? xhr.response : null,
                        text: opts.responseType === 'blob' ? '' : String(xhr.responseText || ''),
                        authMode: authHeader ? (authHeader.indexOf('Digest') === 0 ? 'digest' : 'basic') : 'open'
                    });
                    return;
                }

                var wwwAuth = '';
                try { wwwAuth = xhr.getResponseHeader('WWW-Authenticate') || ''; } catch (e4) {}
                var parsed = parseDigestHeader(wwwAuth);

                if (xhr.status === 401 && attempt < 2) {
                    var isStale = Boolean(parsed && String(parsed.stale || '').toLowerCase() === 'true');
                    var alreadyTriedDigest = Boolean(authHeader && authHeader.indexOf('Digest') === 0);
                    var isFreshNonce = Boolean(parsed && sentNonce && parsed.nonce && parsed.nonce !== sentNonce);
                    // Retry Digest on initial challenge, stale=true, OR when Hikvision rotates to a brand-new nonce!
                    if (parsed && (!alreadyTriedDigest || isStale || isFreshNonce)) {
                        parsed.nc = 0;
                        runtimeState.digestChallenges[cacheKey] = parsed;
                        sendReq(buildDigestAuthHeader(method, pathWithQuery, user, pass, parsed), attempt + 1, parsed.nonce);
                        return;
                    }
                    // If browser hid WWW-Authenticate (no Digest parsed), try Basic once
                    if (!parsed && (!authHeader || authHeader.indexOf('Basic') !== 0)) {
                        var basicHdr = buildBasicAuthHeader(user, pass);
                        if (basicHdr) {
                            sendReq(basicHdr, attempt + 1, '');
                            return;
                        }
                    }
                }

                if (xhr.status === 401) {
                    delete runtimeState.digestChallenges[cacheKey];
                    var streak = (runtimeState.authFailStreak[credKey] || 0) + 1;
                    runtimeState.authFailStreak[credKey] = streak;
                    if (streak >= 2) {
                        runtimeState.authCooldownUntil[credKey] = Date.now() + 25000;
                    }
                    var finalize401 = function (bodyTxt) {
                        var diag = parseHikvision401Xml(bodyTxt, cam.ip, httpPort, Boolean(parsed));
                        if (diag.locked) {
                            runtimeState.authCooldownUntil[credKey] = Date.now() + Math.min(60000, Math.max(25000, (diag.unlockSec || 30) * 1000));
                        }
                        finish({
                            ok: false,
                            status: 401,
                            authFailed: true,
                            locked: diag.locked,
                            corsBlocked: false,
                            error: diag.error
                        });
                    };
                    if (opts.responseType === 'blob' && xhr.response && typeof FileReader === 'function') {
                        try {
                            var fr = new FileReader();
                            fr.onload = function () { finalize401(String(fr.result || '')); };
                            fr.onerror = function () { finalize401(''); };
                            fr.readAsText(xhr.response);
                            return;
                        } catch (ef) {}
                    }
                    var raw401 = '';
                    try { raw401 = String(xhr.responseText || ''); } catch (et) {}
                    finalize401(raw401);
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
            sendReq(buildDigestAuthHeader(method, pathWithQuery, user, pass, cached), 1, cached.nonce || '');
        } else {
            sendReq('', 0, '');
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
                    cb({ ok: false, authFailed: true, locked: Boolean(res.locked), status: 401, error: res.error });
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
            timeoutMs: 4500,
            bypassAuthCooldown: true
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
        var regionKey = cam.cloudRegion || 'sg';
        var regionObj = EZVIZ_REGIONS[regionKey] || EZVIZ_REGIONS.sg;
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
    // Hik-Connect Cloud Account Client (Server + Account + Password, NO AppKey)
    // -------------------------------------------------------------------------

    function resolveHikConnectClientBase(serverKey) {
        var s = String(serverKey || 'auto').trim().toLowerCase();
        if (HIKCONNECT_SERVERS[s]) return HIKCONNECT_SERVERS[s].base;
        if (s.indexOf('sgp') >= 0 || s.indexOf('isgp') >= 0) return HIKCONNECT_SERVERS.sg.base;
        if (s.indexOf('rus') >= 0 || s.indexOf('iru') >= 0) return HIKCONNECT_SERVERS.ru.base;
        if (s.indexOf('.eu.') >= 0 || s.indexOf('ieu') >= 0) return HIKCONNECT_SERVERS.eu.base;
        if (s.indexOf('.us.') >= 0 || s.indexOf('ius') >= 0) return HIKCONNECT_SERVERS.us.base;
        return HIKCONNECT_SERVERS.auto.base;
    }

    function mapHikConnectClientError(code, rawMsg) {
        var c = String(code || '');
        if (c === '1012' || c === '1013' || c === '1014' || c === '1226' || c === '10004') {
            return 'Неверный логин (email/телефон), пароль или регион аккаунта Hik-Connect. Проверьте регистр букв и что введён пароль именно от аккаунта Hik-Connect (не пароль DVR).';
        }
        if (c === '1011' || c === '1101') return 'Неверный код с картинки (капча) — введите символы заново.';
        if (c === '1015' || c === '1020') return 'Hik-Connect запросил проверку капчей (код 1015). Введите символы с картинки или войдите через шлюз Vektor NVR.';
        if (c === '6002') return 'В приложении Hik-Connect включена «Привязка терминала» (код 6002). Отключите Terminal Binding в настройках аккаунта Hik-Connect.';
        if (c === '10002' || c === '10003') return 'Сессия Hik-Connect истекла — выполните вход повторно.';
        if (c === '20002') return 'Устройство сейчас не в сети в облаке Hik-Connect.';
        return rawMsg ? ('Hik-Connect (' + c + '): ' + rawMsg) : ('Ошибка входа Hik-Connect (код ' + c + ')');
    }

    function loginHikConnectAccount(cfg, cb, imageCode) {
        var account = String((cfg && cfg.cloudAccount) || '').trim();
        var password = String((cfg && cfg.cloudPassword) || '');
        var serverKey = String((cfg && cfg.cloudServer) || 'auto').trim();
        var capCode = String(imageCode || '').trim();
        if (!account || !password) {
            cb({ ok: false, error: 'Введите логин (email/телефон) и пароль аккаунта Hik-Connect' });
            return;
        }
        var pwdMd5 = md5Hex(password).toLowerCase();

        function saveAndFinish(res) {
            var sess = String(res.sessionId || '').trim();
            var refSess = String(res.refreshSessionId || '').trim();
            var dom = String(res.apiDomain || 'api.hik-connect.com').trim();
            var uid = String(res.userId || '').trim();
            runtimeState.hikConnectSessionId = sess;
            if (refSess) runtimeState.hikConnectRefreshId = refSess;
            runtimeState.hikConnectApiDomain = dom;
            if (uid) runtimeState.hikConnectUserId = uid;
            setPref(KEYS.CLOUD_HC_SESSION, sess);
            if (refSess) setPref(KEYS.CLOUD_HC_REFRESH, refSess);
            setPref(KEYS.CLOUD_HC_DOMAIN, dom);
            if (uid) setPref(KEYS.CLOUD_HC_USER_ID, uid);
            saveHikConnectDevicesToPrefs({
                devices: res.devices || [],
                cameras: res.cameras || []
            });
            cb({
                ok: true,
                sessionId: sess,
                refreshSessionId: refSess,
                apiDomain: dom,
                userId: uid,
                devices: res.devices || [],
                cameras: res.cameras || []
            });
        }

        function tryBridgeHikConnectLogin(directErr) {
            if (!shouldUseBridge()) {
                cb({
                    ok: false,
                    error: directErr || 'Браузер ТВ заблокировал прямой запрос к api.hik-connect.com (CORS). Подключите ПК Vektor NVR или используйте режим «Hik-Connect DDNS».'
                });
                return;
            }
            var reqBody = {
                server: serverKey,
                account: account,
                passwordMd5: pwdMd5
            };
            if (capCode) reqBody.imageCode = capCode;
            httpJson('POST', getBridgeUrl() + '/api/lampa/cloud/hikconnect/login', reqBody, 18000, function (res) {
                if (res && res.ok) {
                    saveAndFinish(res);
                } else if (res && res.captchaRequired) {
                    cb({
                        ok: false,
                        code: res.code || '1015',
                        captchaRequired: true,
                        captchaImage: res.captchaImage || '',
                        apiDomain: res.apiDomain || '',
                        error: res.error || 'Требуется ввод капчи Hik-Connect'
                    });
                } else {
                    cb({ ok: false, error: (res && res.error) ? res.error : (directErr || 'Ошибка входа Hik-Connect') });
                }
            }, function (err) {
                cb({ ok: false, error: directErr || ('Ошибка входа Hik-Connect: ' + err) });
            });
        }

        // If Vektor NVR PC bridge is online, use it first (supports full Hik-Connect 7.x login/v6 RSA + CAPTCHA + bypasses CORS!)
        if (shouldUseBridge()) {
            tryBridgeHikConnectLogin('');
            return;
        }

        // Direct TV XHR login to Hik-Connect Cloud API (for Android TV / Tizen / WebOS builds allowing cross-origin)
        var featureCode = md5Hex('vektor-lampa-hc-' + account.toLowerCase()).toLowerCase();
        var startBase = resolveHikConnectClientBase(serverKey);

        var acctVariants = [account];
        if (account.indexOf('@') >= 0 && account.toLowerCase() !== account) {
            acctVariants.push(account.toLowerCase());
        } else if (/^\+\d[\d\s-]{6,}$/.test(account)) {
            var comp = account.replace(/[\s-]/g, '');
            if (comp !== account) acctVariants.push(comp);
            var noP = comp.replace(/^\+/, '');
            if (noP && acctVariants.indexOf(noP) < 0) acctVariants.push(noP);
        }

        var regionBases = [startBase];
        var fallbacks = [
            'https://api.hik-connect.com',
            'https://apiieu.hik-connect.com',
            'https://apiisgp.hik-connect.com',
            'https://api.hik-connectru.com',
            'https://apiius.hik-connect.com'
        ];
        for (var fi = 0; fi < fallbacks.length; fi++) {
            if (regionBases.indexOf(fallbacks[fi]) < 0) regionBases.push(fallbacks[fi]);
        }

        var attempts = [];
        for (var bi = 0; bi < regionBases.length; bi++) {
            for (var ai = 0; ai < acctVariants.length; ai++) {
                attempts.push({ base: regionBases[bi], acct: acctVariants[ai] });
            }
        }
        var attemptIdx = 0;
        var lastErrorMsg = '';

    // Pure ES5 RSA-PKCS#1 v1.5 encryption (SPKI DER Base64 -> Ciphertext Base64) for Hik-Connect 7.x login/v6 on Smart TVs
    function rsaEncryptPkcs1v15Base64(spkiB64, plaintextUtf8) {
        var b64Chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
        function b64ToBytes(str) {
            var clean = String(str || '').replace(/[^A-Za-z0-9+/=]/g, '');
            var out = [];
            for (var i = 0; i < clean.length; i += 4) {
                var c1 = b64Chars.indexOf(clean.charAt(i));
                var c2 = b64Chars.indexOf(clean.charAt(i + 1));
                var c3 = clean.charAt(i + 2) === '=' ? -1 : b64Chars.indexOf(clean.charAt(i + 2));
                var c4 = clean.charAt(i + 3) === '=' ? -1 : b64Chars.indexOf(clean.charAt(i + 3));
                if (c1 < 0 || c2 < 0) break;
                out.push(((c1 << 2) | (c2 >> 4)) & 255);
                if (c3 >= 0) out.push((((c2 & 15) << 4) | (c3 >> 2)) & 255);
                if (c4 >= 0) out.push((((c3 & 3) << 6) | c4) & 255);
            }
            return out;
        }
        function bytesToB64(bytes) {
            var out = '';
            for (var i = 0; i < bytes.length; i += 3) {
                var a = bytes[i];
                var b = (i + 1 < bytes.length) ? bytes[i + 1] : 0;
                var c = (i + 2 < bytes.length) ? bytes[i + 2] : 0;
                out += b64Chars.charAt((a >> 2) & 63);
                out += b64Chars.charAt(((a & 3) << 4) | ((b >> 4) & 15));
                out += (i + 1 < bytes.length) ? b64Chars.charAt(((b & 15) << 2) | ((c >> 6) & 3)) : '=';
                out += (i + 2 < bytes.length) ? b64Chars.charAt(c & 63) : '=';
            }
            return out;
        }
        function readDerLen(arr, pos) {
            var b = arr[pos];
            if (b < 128) return { len: b, next: pos + 1 };
            var n = b & 127;
            var v = 0;
            for (var i = 0; i < n; i++) v = (v * 256) + arr[pos + 1 + i];
            return { len: v, next: pos + 1 + n };
        }
        function parseSpkiRsa(der) {
            var p = 0;
            if (der[p++] !== 0x30) return null;
            p = readDerLen(der, p).next;
            if (der[p++] !== 0x30) return null;
            var alg = readDerLen(der, p);
            p = alg.next + alg.len;
            if (der[p++] !== 0x03) return null;
            p = readDerLen(der, p).next;
            p += 1;
            if (der[p++] !== 0x30) return null;
            p = readDerLen(der, p).next;
            if (der[p++] !== 0x02) return null;
            var nMeta = readDerLen(der, p);
            var nBytes = der.slice(nMeta.next, nMeta.next + nMeta.len);
            while (nBytes.length > 1 && nBytes[0] === 0) nBytes.shift();
            p = nMeta.next + nMeta.len;
            if (der[p++] !== 0x02) return null;
            var eMeta = readDerLen(der, p);
            var eBytes = der.slice(eMeta.next, eMeta.next + eMeta.len);
            while (eBytes.length > 1 && eBytes[0] === 0) eBytes.shift();
            return { n: nBytes, e: eBytes };
        }
        var BASE = 32768;
        function trimLimbs(a) {
            while (a.length > 1 && a[a.length - 1] === 0) a.pop();
            return a;
        }
        function bytesToBig(bytes) {
            var res = [0];
            for (var i = 0; i < bytes.length; i++) {
                var carry = bytes[i];
                for (var j = 0; j < res.length; j++) {
                    var v = res[j] * 256 + carry;
                    res[j] = v & 32767;
                    carry = v >>> 15;
                }
                while (carry > 0) {
                    res.push(carry & 32767);
                    carry = carry >>> 15;
                }
            }
            return trimLimbs(res);
        }
        function bigToBytes(big, targetLen) {
            var tmp = big.slice();
            var out = [];
            for (var k = 0; k < targetLen; k++) {
                var rem = 0;
                for (var i = tmp.length - 1; i >= 0; i--) {
                    var cur = rem * BASE + tmp[i];
                    tmp[i] = Math.floor(cur / 256);
                    rem = cur % 256;
                }
                out.push(rem);
                trimLimbs(tmp);
            }
            out.reverse();
            return out;
        }
        function cmpBig(a, b) {
            if (a.length !== b.length) return a.length > b.length ? 1 : -1;
            for (var i = a.length - 1; i >= 0; i--) {
                if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
            }
            return 0;
        }
        function mulBig(a, b) {
            var res = [];
            var len = a.length + b.length;
            for (var z = 0; z < len; z++) res.push(0);
            for (var i = 0; i < a.length; i++) {
                var ai = a[i];
                if (ai === 0) continue;
                var carry = 0;
                for (var j = 0; j < b.length; j++) {
                    var v = res[i + j] + ai * b[j] + carry;
                    res[i + j] = v & 32767;
                    carry = Math.floor(v / BASE);
                }
                var idx = i + b.length;
                while (carry > 0) {
                    var v2 = res[idx] + carry;
                    res[idx] = v2 & 32767;
                    carry = Math.floor(v2 / BASE);
                    idx++;
                }
            }
            return trimLimbs(res);
        }
        function shlBits(x, s) {
            if (s === 0) return x.slice();
            var out = [];
            var carry = 0;
            for (var i = 0; i < x.length; i++) {
                var v = (x[i] << s) | carry;
                out.push(v & 32767);
                carry = v >>> 15;
            }
            if (carry) out.push(carry);
            return trimLimbs(out);
        }
        function shrBits(x, s) {
            if (s === 0) return x.slice();
            var out = [];
            var carry = 0;
            for (var i = x.length - 1; i >= 0; i--) {
                var v = (carry << 15) | x[i];
                out[i] = v >>> s;
                carry = v & ((1 << s) - 1);
            }
            return trimLimbs(out);
        }
        function modBig(a, m) {
            if (cmpBig(a, m) < 0) return a.slice();
            var shift = 0;
            var t = m[m.length - 1];
            while (t < 16384) { t <<= 1; shift++; }
            var u = shlBits(a, shift);
            var v = shlBits(m, shift);
            var n = v.length;
            var v1 = v[n - 1];
            var v2 = n >= 2 ? v[n - 2] : 0;
            u.push(0);
            while (u.length <= n) u.push(0);
            for (var j = u.length - 1 - n; j >= 0; j--) {
                var uj = u[j + n] || 0;
                var uj1 = u[j + n - 1] || 0;
                var uj2 = (j + n - 2 >= 0) ? (u[j + n - 2] || 0) : 0;
                var qhat = Math.floor((uj * BASE + uj1) / v1);
                var rhat = (uj * BASE + uj1) % v1;
                if (qhat >= BASE) { qhat = BASE - 1; rhat = (uj * BASE + uj1) - qhat * v1; }
                while (rhat < BASE && qhat * v2 > rhat * BASE + uj2) {
                    qhat--;
                    rhat += v1;
                }
                if (qhat === 0) continue;
                var borrow = 0;
                for (var k = 0; k < n; k++) {
                    var p = qhat * v[k];
                    var sub = u[j + k] - (p & 32767) - borrow;
                    borrow = Math.floor(p / BASE);
                    while (sub < 0) { sub += BASE; borrow++; }
                    u[j + k] = sub;
                }
                var topSub = (u[j + n] || 0) - borrow;
                if (topSub < 0) {
                    u[j + n] = topSub + BASE;
                    var carry = 0;
                    for (var k2 = 0; k2 < n; k2++) {
                        var sum = u[j + k2] + v[k2] + carry;
                        u[j + k2] = sum & 32767;
                        carry = sum >>> 15;
                    }
                    u[j + n] = (u[j + n] + carry) & 32767;
                } else {
                    u[j + n] = topSub;
                }
            }
            return shrBits(trimLimbs(u), shift);
        }
        function modPow(base, expBytes, mod) {
            var res = [1];
            var cur = modBig(base, mod);
            for (var i = expBytes.length - 1; i >= 0; i--) {
                var eb = expBytes[i];
                for (var bit = 0; bit < 8; bit++) {
                    if ((eb & (1 << bit)) !== 0) {
                        res = modBig(mulBig(res, cur), mod);
                    }
                    if (i > 0 || (eb >>> (bit + 1)) > 0) {
                        cur = modBig(mulBig(cur, cur), mod);
                    }
                }
            }
            return res;
        }
        try {
            var der = b64ToBytes(spkiB64);
            var key = parseSpkiRsa(der);
            if (!key || !key.n.length || !key.e.length) return '';
            var kLen = key.n.length;
            var msgStr = unescape(encodeURIComponent(String(plaintextUtf8 || '')));
            var msgBytes = [];
            for (var mi = 0; mi < msgStr.length; mi++) msgBytes.push(msgStr.charCodeAt(mi) & 255);
            var psLen = kLen - msgBytes.length - 3;
            if (psLen < 8) return '';
            var em = [0, 2];
            for (var pi = 0; pi < psLen; pi++) em.push(1 + Math.floor(Math.random() * 255));
            em.push(0);
            for (var mj = 0; mj < msgBytes.length; mj++) em.push(msgBytes[mj]);
            var cBig = modPow(bytesToBig(em), key.e, bytesToBig(key.n));
            return bytesToB64(bigToBytes(cBig, kLen));
        } catch (e) {
            return '';
        }
    }

    function sendDirectHikConnectLoginV6OrV2(baseUrl, acctStr, pwdMd5, featureCode, capCode, redirectFlag, cb) {
        function setHcHeaders(xhr, isPost) {
            try {
                if (isPost) xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
                xhr.setRequestHeader('clientType', '55');
                xhr.setRequestHeader('clientVersion', '7.0.220.1028');
                xhr.setRequestHeader('osVersion', '14');
                xhr.setRequestHeader('netType', 'WIFI');
                xhr.setRequestHeader('appChannel', 'googlePlay');
                xhr.setRequestHeader('customno', '1000002');
                xhr.setRequestHeader('lang', 'en-US');
                xhr.setRequestHeader('appId', 'HikConnect2022');
                xhr.setRequestHeader('featureCode', featureCode);
            } catch (eh) {}
        }

        function postForm(endpointPath, bodyStr, onResp) {
            var xhr = new XMLHttpRequest();
            var done = false;
            xhr.open('POST', baseUrl + endpointPath, true);
            xhr.timeout = 10000;
            setHcHeaders(xhr, true);
            xhr.onreadystatechange = function () {
                if (xhr.readyState !== 4 || done) return;
                done = true;
                if (xhr.status === 0) { onResp({ netErr: true, status: 0, data: null }); return; }
                var data = null;
                try { data = JSON.parse(xhr.responseText || '{}'); } catch (ep) { data = null; }
                onResp({ netErr: false, status: xhr.status, data: data });
            };
            xhr.ontimeout = function () { if (!done) { done = true; onResp({ netErr: true, timeout: true, status: 0, data: null }); } };
            xhr.onerror = function () { if (!done) { done = true; onResp({ netErr: true, status: 0, data: null }); } };
            try { xhr.send(bodyStr); } catch (es) { if (!done) { done = true; onResp({ netErr: true, status: 0, data: null }); } }
        }

        function fallbackV2() {
            var b2 = 'account=' + encodeURIComponent(acctStr) + '&password=' + encodeURIComponent(pwdMd5);
            if (capCode) b2 += '&imageCode=' + encodeURIComponent(capCode);
            postForm('/v3/users/login/v2', b2, cb);
        }

        // First fetch RSA public key from /v3/users/publickey and run Hik-Connect 7.x login/v6!
        var pkXhr = new XMLHttpRequest();
        var pkDone = false;
        pkXhr.open('GET', baseUrl + '/v3/users/publickey', true);
        pkXhr.timeout = 6000;
        setHcHeaders(pkXhr, false);
        pkXhr.onreadystatechange = function () {
            if (pkXhr.readyState !== 4 || pkDone) return;
            pkDone = true;
            if (pkXhr.status === 0) {
                cb({ netErr: true, status: 0, data: null });
                return;
            }
            var pkData = null;
            try { pkData = JSON.parse(pkXhr.responseText || '{}'); } catch (epk) { pkData = null; }
            var spkiB64 = pkData && pkData.publicKey ? String(pkData.publicKey).trim() : '';
            var encPwd = spkiB64 ? rsaEncryptPkcs1v15Base64(spkiB64, pwdMd5 + ',' + Math.floor(Date.now() / 1000)) : '';
            if (!encPwd) {
                fallbackV2();
                return;
            }
            var cuName = 'VmVrdG9yIE5WUiBUVg==';
            var b6 =
                'account=' + encodeURIComponent(acctStr) +
                '&password=' + encodeURIComponent(encPwd) +
                '&featureCode=' + encodeURIComponent(featureCode) +
                '&cuName=' + encodeURIComponent(cuName) +
                '&longitude=&latitude=&smsToken=' +
                '&redirect=' + encodeURIComponent(redirectFlag || '') +
                '&pushRegisterJson=' + encodeURIComponent('[{"channel":99}]') +
                '&pushExtJson=' + encodeURIComponent('{"language":"default"}') +
                '&msgType=0&supportSelectRegion=false&checkSign=true';
            if (capCode) b6 += '&imageCode=' + encodeURIComponent(capCode);
            postForm('/v3/users/login/v6', b6, function (r6) {
                if (r6 && !r6.netErr && r6.data && r6.data.meta) {
                    var c6 = String(r6.data.meta.code);
                    if (c6 === '200' || r6.data.loginSession || c6 === '1011' || c6 === '1013' || c6 === '1014' || c6 === '1015' || c6 === '1100' || c6 === '1101' || c6 === '1226' || c6 === '6002') {
                        cb(r6);
                        return;
                    }
                }
                fallbackV2();
            });
        };
        pkXhr.ontimeout = function () { if (!pkDone) { pkDone = true; fallbackV2(); } };
        pkXhr.onerror = function () { if (!pkDone) { pkDone = true; cb({ netErr: true, status: 0, data: null }); } };
        try { pkXhr.send(null); } catch (e0) { if (!pkDone) { pkDone = true; fallbackV2(); } }
    }

    function sendDirectLogin(baseUrl, acctStr, canRedirect, redirectFlag) {
            function tryNextAttempt(errTxt) {
                if (errTxt) lastErrorMsg = errTxt;
                attemptIdx += 1;
                if (attemptIdx < attempts.length) {
                    sendDirectLogin(attempts[attemptIdx].base, attempts[attemptIdx].acct, true, '');
                    return;
                }
                cb({
                    ok: false,
                    error: lastErrorMsg || 'Неверный логин/пароль или нет связи с сервером Hik-Connect.'
                });
            }

            sendDirectHikConnectLoginV6OrV2(baseUrl, acctStr, pwdMd5, featureCode, capCode, redirectFlag || '', function (resp) {
                if (!resp || resp.netErr) {
                    tryNextAttempt(resp && resp.timeout ? 'Таймаут ответа Hik-Connect' : ('Нет соединения с ' + baseUrl.replace(/^https?:\/\//i, '')));
                    return;
                }
                var data = resp.data;
                if (!data) {
                    tryNextAttempt('Некорректный ответ Hik-Connect (HTTP ' + resp.status + ')');
                    return;
                }
                var meta = data.meta || {};
                var code = String(meta.code !== undefined ? meta.code : (data.code || resp.status));
                if (code !== '200') {
                    var redir = data.loginArea && data.loginArea.apiDomain ? String(data.loginArea.apiDomain).trim() : '';
                    if (canRedirect && redir && /^[a-z0-9.-]+\.(hik-connect|hik-connectru|ezvizlife|ezviz|guardingvision)\.com$/i.test(redir)) {
                        sendDirectLogin('https://' + redir, acctStr, false, '1');
                        return;
                    }
                    if (code === '1015' || code === '1011' || code === '1101') {
                        var capImgUrl = baseUrl + '/v3/captcha?account=' + encodeURIComponent(acctStr) + '&featureCode=' + encodeURIComponent(featureCode) + '&_t=' + Date.now();
                        cb({
                            ok: false,
                            code: code,
                            captchaRequired: true,
                            captchaImage: capImgUrl,
                            apiDomain: baseUrl.replace(/^https?:\/\//i, ''),
                            error: mapHikConnectClientError(code, meta.message || '')
                        });
                        return;
                    }
                    if (code === '6002') {
                        cb({ ok: false, code: code, error: mapHikConnectClientError(code, meta.message || '') });
                        return;
                    }
                    if (code === '1226' || code === '1013' || code === '1014') {
                        tryNextAttempt(mapHikConnectClientError(code, meta.message || ''));
                        return;
                    }
                    cb({ ok: false, code: code, error: mapHikConnectClientError(code, meta.message || '') });
                    return;
                }
                var sessId = data.loginSession && data.loginSession.sessionId ? String(data.loginSession.sessionId).trim() : '';
                var refSessId = data.loginSession && data.loginSession.refreshSessionId ? String(data.loginSession.refreshSessionId).trim() : '';
                var userId = data.loginUser && data.loginUser.userId ? String(data.loginUser.userId).trim() : '';
                var apiDom = (data.loginArea && data.loginArea.apiDomain)
                    ? String(data.loginArea.apiDomain).trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
                    : baseUrl.replace(/^https?:\/\//i, '');
                if (!sessId) {
                    cb({ ok: false, error: 'Hik-Connect не вернул sessionId (возможно требуется подтверждение входа в мобильном приложении)' });
                    return;
                }
                fetchDirectHikConnectPageList(apiDom, sessId, featureCode, userId, function (listRes) {
                    saveAndFinish({
                        sessionId: sessId,
                        refreshSessionId: refSessId,
                        apiDomain: apiDom,
                        userId: userId,
                        devices: (listRes && listRes.devices) || [],
                        cameras: (listRes && listRes.cameras) || []
                    });
                });
            });
        }

        sendDirectLogin(attempts[0].base, attempts[0].acct, true, '');
    }

    function fetchDirectHikConnectPageList(apiDomain, sessionId, featureCode, userId, cb) {
        var filterParam = 'TIME_PLAN,CONNECTION,SWITCH,STATUS,STATUS_EXT,WIFI,NODISTURB,P2P,KMS,HIDDNS';

        function hcGetJson(urlPath, onDone) {
            var xhr = new XMLHttpRequest();
            var done = false;
            xhr.open('GET', 'https://' + apiDomain + urlPath, true);
            xhr.timeout = 10000;
            try {
                xhr.setRequestHeader('sessionId', sessionId);
                if (userId) xhr.setRequestHeader('userId', userId);
                xhr.setRequestHeader('clientType', '55');
                xhr.setRequestHeader('clientVersion', '7.0.220.1028');
                xhr.setRequestHeader('osVersion', '14');
                xhr.setRequestHeader('netType', 'WIFI');
                xhr.setRequestHeader('appChannel', 'googlePlay');
                xhr.setRequestHeader('customno', '1000002');
                xhr.setRequestHeader('appId', 'HikConnect2022');
                if (featureCode) xhr.setRequestHeader('featureCode', featureCode);
            } catch (e) {}
            xhr.onreadystatechange = function () {
                if (xhr.readyState !== 4 || done) return;
                done = true;
                var json = {};
                try { json = JSON.parse(xhr.responseText || '{}'); } catch (ep) { json = {}; }
                onDone(json || {});
            };
            xhr.ontimeout = function () { if (!done) { done = true; onDone({}); } };
            xhr.onerror = function () { if (!done) { done = true; onDone({}); } };
            try { xhr.send(); } catch (es) { if (!done) { done = true; onDone({}); } }
        }

        function cleanIpVal(v) {
            var s = String(v || '').trim();
            return (s && s !== '0.0.0.0') ? s : '';
        }

        function parseDevicesAndFetchCameras(devPage, resPage) {
            var rawDevs = (devPage && Object.prototype.toString.call(devPage.deviceInfos) === '[object Array]' && devPage.deviceInfos.length > 0)
                ? devPage.deviceInfos
                : ((resPage && Object.prototype.toString.call(resPage.deviceInfos) === '[object Array]') ? resPage.deviceInfos : []);
            var pageCams = [];
            if (devPage && Object.prototype.toString.call(devPage.cameraInfos) === '[object Array]') {
                pageCams = pageCams.concat(devPage.cameraInfos);
            }
            if (resPage && Object.prototype.toString.call(resPage.cameraInfos) === '[object Array]') {
                pageCams = pageCams.concat(resPage.cameraInfos);
            }

            var connMap = (devPage && devPage.connectionInfos) || (devPage && devPage.CONNECTION) || (resPage && resPage.connectionInfos) || (resPage && resPage.CONNECTION) || {};
            var ddnsMap = (devPage && devPage.hiddnsInfos) || (devPage && devPage.HIDDNS) || (resPage && resPage.hiddnsInfos) || (resPage && resPage.HIDDNS) || {};
            var statusMap = (devPage && devPage.statusInfos) || (devPage && devPage.STATUS) || (resPage && resPage.statusInfos) || (resPage && resPage.STATUS) || {};
            var wifiMap = (devPage && devPage.wifiInfos) || (resPage && resPage.wifiInfos) || {};

            var devices = [];
            for (var i = 0; i < rawDevs.length; i++) {
                var d = rawDevs[i] || {};
                var ser = String(d.deviceSerial || d.fullSerial || '').trim().toUpperCase();
                if (!ser) continue;
                var conn = connMap[ser] || {};
                var ddns = ddnsMap[ser] || {};
                var st = statusMap[ser] || {};
                var wifi = wifiMap[ser] || {};
                var isOnline = st.globalStatus !== undefined ? Number(st.globalStatus) === 1 : Number(d.status) === 1;
                var isEnc = Number(d.isEncrypt) === 1 || Number(st.isEncrypt) === 1 ||
                    Boolean(st.optionals && typeof st.optionals === 'object' && Number(st.optionals.isEncrypt) === 1);
                devices.push({
                    deviceSerial: ser,
                    name: String(d.name || d.deviceName || ser || 'Hikvision DVR').trim(),
                    model: String(d.deviceType || d.model || 'Hikvision').trim(),
                    status: isOnline ? 'online' : 'offline',
                    localIp: cleanIpVal(conn.localIp) || cleanIpVal(wifi.address) || cleanIpVal(d.localIp),
                    localHttpPort: parseInt(conn.localHttpPort || d.localHttpPort || '80', 10) || 80,
                    localRtspPort: parseInt(conn.localRtspPort || d.localRtspPort || '554', 10) || 554,
                    netIp: cleanIpVal(conn.netIp) || cleanIpVal(ddns.domainIp) || cleanIpVal(d.netIp),
                    netHttpPort: parseInt(ddns.httpPort || conn.netHttpPort || '0', 10) || 0,
                    netRtspPort: parseInt(ddns.rtspPort || conn.netRtspPort || '0', 10) || 0,
                    ddnsDomain: String(ddns.domain || d.ddnsDomain || '').trim(),
                    isEncrypted: isEnc,
                    channelCount: parseInt(d.channelNumber || d.cameraNum || '0', 10) || 0
                });
            }

            var cameras = [];
            var seenCamKey = {};
            function pushCam(ser, chNo, name, coverUrl) {
                var cleanSer = String(ser || '').trim().toUpperCase();
                if (!cleanSer) return;
                var ch = Math.max(1, parseInt(chNo, 10) || 1);
                var k = cleanSer + ':' + ch;
                if (seenCamKey[k]) return;
                seenCamKey[k] = true;
                cameras.push({
                    deviceSerial: cleanSer,
                    channelNo: ch,
                    name: String(name || ('Канал ' + pad2(ch))).trim(),
                    coverUrl: (typeof coverUrl === 'string' && isSafeHttpUrl(coverUrl)) ? coverUrl : ''
                });
            }

            function isVisibleHcCam(c) {
                if (!c || typeof c !== 'object') return false;
                if (c.isShow === 0 || c.isShow === false || c.isShown === 0 || c.isShown === false) return false;
                if (c.isZeroChannel === 1 || c.channelType === 2) return false;
                var ch = parseInt(c.channelNo || c.cameraNo || '0', 10) || 0;
                if (ch <= 0) return false;
                return true;
            }

            function isActiveHcCam(c) {
                if (!isVisibleHcCam(c)) return false;
                if (c.enable === 0 || c.enable === false) return false;
                if (c.status === 0 || c.status === '0' || c.cameraStatus === 0 || c.cameraStatus === '0') return false;
                if (c.onlineStatus === 0 || c.onlineStatus === '0') return false;
                if (c.deviceChannelInfo && typeof c.deviceChannelInfo === 'object') {
                    var dci = c.deviceChannelInfo;
                    if (dci.signalStatus === 0 || dci.signalStatus === '0') return false;
                    if (dci.online === 0 || dci.online === false || dci.enable === 0 || dci.enable === false) return false;
                }
                return true;
            }

            function selectBestCams(list) {
                var active = [];
                var visible = [];
                for (var idx = 0; idx < list.length; idx++) {
                    var item = list[idx];
                    if (isActiveHcCam(item)) active.push(item);
                    if (isVisibleHcCam(item)) visible.push(item);
                }
                var out = active.length > 0 ? active : visible;
                out.sort(function (a, b) {
                    return (parseInt(a.channelNo || a.cameraNo || '1', 10) || 1) - (parseInt(b.channelNo || b.cameraNo || '1', 10) || 1);
                });
                // Hybrid Hikvision DVRs (e.g. 8 analog + 10 empty IP slots = 18) report status=1 on all slots;
                // prefer slots that actually uploaded a cameraCover thumbnail when > 8 channels are returned!
                if (out.length > 8) {
                    var withCover = [];
                    for (var ci = 0; ci < out.length; ci++) {
                        var cov = String(out[ci].cameraCover || out[ci].picUrl || '').trim();
                        if (cov && isSafeHttpUrl(cov)) withCover.push(out[ci]);
                    }
                    if (withCover.length > 0 && withCover.length < out.length) {
                        out = withCover;
                    }
                }
                // Strip trailing generic empty IP slots (ch > 8 named IPCamera / IP Camera / D01..)
                if (out.length > 8) {
                    var nonEmptyIp = [];
                    for (var ii = 0; ii < out.length; ii++) {
                        var cNo = parseInt(out[ii].channelNo || out[ii].cameraNo || '1', 10) || 1;
                        var cNm = String(out[ii].cameraName || out[ii].name || '').trim();
                        if (cNo > 8 && /^(IP\s*Camera|IPCamera|IP\s*Камера|D\d{1,2})\b/i.test(cNm)) continue;
                        nonEmptyIp.push(out[ii]);
                    }
                    if (nonEmptyIp.length > 0) out = nonEmptyIp;
                }
                // Respect user's cloud channel limit (default 8)
                var cloudLimit = parseInt(getPref(KEYS.CLOUD_CHANNELS, '8'), 10) || 8;
                if (cloudLimit > 0 && out.length > cloudLimit) {
                    out = out.slice(0, cloudLimit);
                }
                return out;
            }

            var devIdx = 0;
            function fetchNextDeviceCameras() {
                if (devIdx >= devices.length) {
                    // Merge any cameras returned directly by pagelist only for devices not populated by cameras/info
                    var chosenPageCams = selectBestCams(pageCams);
                    for (var j = 0; j < chosenPageCams.length; j++) {
                        var pc = chosenPageCams[j];
                        var pSer = String(pc.deviceSerial || '').trim().toUpperCase();
                        var alreadyForDev = false;
                        for (var ec = 0; ec < cameras.length; ec++) {
                            if (cameras[ec].deviceSerial === pSer) { alreadyForDev = true; break; }
                        }
                        if (alreadyForDev) continue;
                        var pCh = parseInt(pc.channelNo || pc.cameraNo || '1', 10) || 1;
                        pushCam(pSer, pCh, pc.cameraName || pc.name || ('Канал ' + pad2(pCh)), pc.cameraCover || '');
                    }
                    // Fallback: if a DVR/NVR exists in devices but cameras/info returned 0 rows, expose its channels
                    for (var fd = 0; fd < devices.length; fd++) {
                        var fDev = devices[fd];
                        var hasCam = false;
                        for (var fc = 0; fc < cameras.length; fc++) {
                            if (cameras[fc].deviceSerial === fDev.deviceSerial) { hasCam = true; break; }
                        }
                        if (!hasCam) {
                            var cnt = Math.max(1, Math.min(16, fDev.channelCount || 4));
                            for (var k = 1; k <= cnt; k++) {
                                pushCam(fDev.deviceSerial, k, fDev.name + ' · Канал ' + pad2(k), '');
                            }
                        }
                    }
                    cb({ devices: devices, cameras: cameras });
                    return;
                }
                var curDev = devices[devIdx];
                devIdx += 1;
                hcGetJson('/v3/userdevices/v1/cameras/info?deviceSerial=' + encodeURIComponent(curDev.deviceSerial), function (infoJson) {
                    var infoList = (infoJson && Object.prototype.toString.call(infoJson.cameraInfos) === '[object Array]')
                        ? infoJson.cameraInfos
                        : [];
                    var chosen = selectBestCams(infoList);
                    for (var ci = 0; ci < chosen.length; ci++) {
                        var c = chosen[ci];
                        var chNo = parseInt(c.channelNo || c.cameraNo || '1', 10) || 1;
                        pushCam(
                            c.deviceSerial || curDev.deviceSerial,
                            chNo,
                            c.cameraName || c.name || (curDev.name + ' · Канал ' + pad2(chNo)),
                            c.cameraCover || ''
                        );
                    }
                    fetchNextDeviceCameras();
                });
            }

            fetchNextDeviceCameras();
        }

        // Primary Hik-Connect 7.x endpoint: devices/pagelist (fallback to resources/pagelist if empty)
        hcGetJson('/v3/userdevices/v1/devices/pagelist?groupId=-1&limit=50&offset=0&filter=' + filterParam, function (devPage) {
            var hasDevs = devPage && Object.prototype.toString.call(devPage.deviceInfos) === '[object Array]' && devPage.deviceInfos.length > 0;
            if (hasDevs) {
                parseDevicesAndFetchCameras(devPage, {});
            } else {
                hcGetJson('/v3/userdevices/v1/resources/pagelist?groupId=-1&limit=50&offset=0&filter=' + filterParam, function (resPage) {
                    parseDevicesAndFetchCameras(devPage, resPage);
                });
            }
        });
    }

    function decryptHikEncodeBlobDirect(arrayBuf, verifyCode, cb) {
        try {
            var bytes = new Uint8Array(arrayBuf);
            // Unencrypted JPEG (FF D8) or PNG (89 50)
            if (bytes.length > 4 && ((bytes[0] === 0xFF && bytes[1] === 0xD8) || (bytes[0] === 0x89 && bytes[1] === 0x50))) {
                var plainBlob = new Blob([bytes], { type: 'image/jpeg' });
                cb({ ok: true, url: URL.createObjectURL(plainBlob), isBlob: true });
                return;
            }
            // Check Hik-Connect "hikencode" encrypted image wrapper
            var magic = '';
            for (var mi = 0; mi < Math.min(9, bytes.length); mi++) magic += String.fromCharCode(bytes[mi]);
            if (magic !== 'hikencode') {
                var rawBlob = new Blob([bytes], { type: 'image/jpeg' });
                cb({ ok: true, url: URL.createObjectURL(rawBlob), isBlob: true });
                return;
            }
            if (!verifyCode) {
                cb({ ok: false, error: 'Снимок зашифрован Hik-Connect — укажите Код подтверждения (Verification Code) в настройках Облака или отключите шифрование потока.' });
                return;
            }
            if (!window.crypto || !window.crypto.subtle) {
                cb({ ok: false, error: 'Браузер ТВ не поддерживает WebCrypto для расшифровки hikencode — отключите шифрование видео на регистраторе.' });
                return;
            }
            // Exact Hik-Connect layout (verified against Hik-Connect 7.x app):
            // 48-byte header starting with "hikencode", then AES-128-CBC PKCS#7 ciphertext.
            // Key = UTF-8 verification code zero-padded to 16 bytes; IV = "01234567" zero-padded to 16 bytes.
            var cipherBytes = bytes.length > 48 ? bytes.subarray(48) : bytes.subarray(16);
            var encLen = cipherBytes.length - (cipherBytes.length % 16);
            if (encLen < 16) {
                cb({ ok: false, error: 'Некорректная длина зашифрованного снимка Hik-Connect.' });
                return;
            }
            var encSlice = cipherBytes.subarray(0, encLen);

            var keyPrimary = new Uint8Array(16);
            var vcUtf8 = unescape(encodeURIComponent(String(verifyCode || '')));
            for (var kp = 0; kp < Math.min(16, vcUtf8.length); kp++) {
                keyPrimary[kp] = vcUtf8.charCodeAt(kp) & 255;
            }
            var ivPrimary = new Uint8Array(16);
            var ivShort = '01234567';
            for (var ip = 0; ip < ivShort.length; ip++) {
                ivPrimary[ip] = ivShort.charCodeAt(ip) & 255;
            }

            // Secondary fallback (legacy MD5 key + 16-byte IV)
            var keyHex = md5Hex(verifyCode).toLowerCase();
            var keyFallback = new Uint8Array(16);
            var ivFallback = new Uint8Array(16);
            var ivFull = '0123456789abcdef';
            for (var kf = 0; kf < 16; kf++) {
                keyFallback[kf] = keyHex.charCodeAt(kf) & 255;
                ivFallback[kf] = ivFull.charCodeAt(kf) & 255;
            }

            function tryAesPair(keyArr, ivArr, nextFn) {
                window.crypto.subtle.importKey('raw', keyArr, { name: 'AES-CBC' }, false, ['decrypt']).then(function (cryptoKey) {
                    return window.crypto.subtle.decrypt({ name: 'AES-CBC', iv: ivArr }, cryptoKey, encSlice);
                }).then(function (plainBuf) {
                    var pb = new Uint8Array(plainBuf);
                    if (pb.length > 4 && pb[0] === 0xFF && pb[1] === 0xD8) {
                        cb({ ok: true, url: URL.createObjectURL(new Blob([pb], { type: 'image/jpeg' })), isBlob: true });
                    } else if (nextFn) {
                        nextFn();
                    } else {
                        cb({ ok: false, error: 'Неверный код подтверждения (Verification Code) для расшифровки снимка Hik-Connect.' });
                    }
                }).catch(function () {
                    if (nextFn) nextFn();
                    else cb({ ok: false, error: 'Не удалось расшифровать снимок Hik-Connect (проверьте Verification Code или отключите шифрование).' });
                });
            }
            tryAesPair(keyPrimary, ivPrimary, function () {
                tryAesPair(keyFallback, ivFallback, null);
            });
        } catch (e) {
            cb({ ok: false, error: 'Ошибка расшифровки снимка: ' + String(e) });
        }
    }

    function refreshHikConnectSessionDirect(cb) {
        var apiDom = runtimeState.hikConnectApiDomain || String(getPref(KEYS.CLOUD_HC_DOMAIN, 'api.hik-connect.com') || 'api.hik-connect.com').trim();
        var refSess = runtimeState.hikConnectRefreshId || String(getPref(KEYS.CLOUD_HC_REFRESH, '') || '').trim();
        var cfg = getCloudConfigFromPrefs();
        var feat = md5Hex('vektor-lampa-hc-' + String(cfg.cloudAccount || 'tv').toLowerCase()).toLowerCase();

        function fallbackRelogin() {
            if (!cfg.cloudAccount || !cfg.cloudPassword) {
                cb(false);
                return;
            }
            loginHikConnectDirect(cfg, function (r) {
                cb(Boolean(r && r.ok && r.sessionId));
            }, '');
        }

        if (!refSess || !apiDom) {
            fallbackRelogin();
            return;
        }
        var xhr = new XMLHttpRequest();
        var done = false;
        xhr.open('PUT', 'https://' + apiDom + '/v3/apigateway/login', true);
        xhr.timeout = 8000;
        try {
            xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded; charset=UTF-8');
            xhr.setRequestHeader('clientType', '55');
            xhr.setRequestHeader('clientVersion', '7.0.220.1028');
            xhr.setRequestHeader('osVersion', '14');
            xhr.setRequestHeader('netType', 'WIFI');
            xhr.setRequestHeader('appChannel', 'googlePlay');
            xhr.setRequestHeader('customno', '1000002');
            xhr.setRequestHeader('appId', 'HikConnect2022');
            xhr.setRequestHeader('featureCode', feat);
        } catch (e) {}
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4 || done) return;
            done = true;
            var j = {};
            try { j = JSON.parse(xhr.responseText || '{}'); } catch (ep) { j = {}; }
            var si = j.sessionInfo || j.loginSession || {};
            var nextSess = String(si.sessionId || '').trim();
            var nextRef = String(si.refreshSessionId || '').trim();
            if (nextSess) {
                runtimeState.hikConnectSessionId = nextSess;
                setPref(KEYS.CLOUD_HC_SESSION, nextSess);
                if (nextRef) {
                    runtimeState.hikConnectRefreshId = nextRef;
                    setPref(KEYS.CLOUD_HC_REFRESH, nextRef);
                }
                cb(true);
            } else {
                fallbackRelogin();
            }
        };
        xhr.ontimeout = function () { if (!done) { done = true; fallbackRelogin(); } };
        xhr.onerror = function () { if (!done) { done = true; fallbackRelogin(); } };
        var body = 'refreshSessionId=' + encodeURIComponent(refSess) +
            '&featureCode=' + encodeURIComponent(feat) +
            '&checkRedirect=true&cuName=' + encodeURIComponent('VmVrdG9yIE5WUiBUVg==');
        try { xhr.send(body); } catch (es) { if (!done) { done = true; fallbackRelogin(); } }
    }

    function fetchHikConnectCloudSnapshot(cam, cb) {
        var sessId = runtimeState.hikConnectSessionId || String(getPref(KEYS.CLOUD_HC_SESSION, '') || '').trim();
        var apiDom = runtimeState.hikConnectApiDomain || String(getPref(KEYS.CLOUD_HC_DOMAIN, 'api.hik-connect.com') || 'api.hik-connect.com').trim();
        var userId = runtimeState.hikConnectUserId || String(getPref(KEYS.CLOUD_HC_USER_ID, '') || '').trim();
        var serial = String(cam.cloudSerial || '').trim().toUpperCase();
        var chNo = cam.channelNumber || 1;
        if (!sessId || !serial) {
            if (cam.cloudCoverUrl && isSafeHttpUrl(cam.cloudCoverUrl)) {
                cb({ ok: true, url: cam.cloudCoverUrl, isBlob: false, mode: 'Hik-Connect Cover' });
            } else {
                cb({ ok: false, error: 'Выполните вход в облако Hik-Connect в настройках' });
            }
            return;
        }
        if (shouldUseBridge()) {
            httpJson('POST', getBridgeUrl() + '/api/lampa/cloud/hikconnect/snapshot', {
                apiDomain: apiDom,
                sessionId: sessId,
                deviceSerial: serial,
                channelNo: chNo,
                isEncrypted: Boolean(cam.isEncrypted),
                verificationCode: cam.cloudVerifyCode || ''
            }, 12000, function (res) {
                if (res && res.ok && res.imageDataUrl && /^data:image\//i.test(res.imageDataUrl)) {
                    cb({ ok: true, url: res.imageDataUrl, isBlob: false, mode: 'Hik-Connect Cloud' });
                } else if (res && res.ok && isSafeHttpUrl(res.picUrl)) {
                    cb({ ok: true, url: res.picUrl, isBlob: false, mode: 'Hik-Connect Cloud' });
                } else if (cam.cloudCoverUrl && isSafeHttpUrl(cam.cloudCoverUrl)) {
                    cb({ ok: true, url: cam.cloudCoverUrl, isBlob: false, mode: 'Hik-Connect Cover' });
                } else {
                    cb({ ok: false, error: (res && res.error) ? res.error : 'Нет снимка из облака Hik-Connect' });
                }
            }, function () {
                if (cam.cloudCoverUrl && isSafeHttpUrl(cam.cloudCoverUrl)) {
                    cb({ ok: true, url: cam.cloudCoverUrl, isBlob: false, mode: 'Hik-Connect Cover' });
                } else {
                    cb({ ok: false, error: 'Ошибка запроса снимка Hik-Connect' });
                }
            });
            return;
        }

        var cfg = getCloudConfigFromPrefs();
        var feat = md5Hex('vektor-lampa-hc-' + String(cfg.cloudAccount || 'tv').toLowerCase()).toLowerCase();

        function fallbackCover(errMsg) {
            if (cam.cloudCoverUrl && isSafeHttpUrl(cam.cloudCoverUrl)) {
                cb({ ok: true, url: cam.cloudCoverUrl, isBlob: false, mode: 'Hik-Connect Cover' });
            } else {
                cb({ ok: false, error: errMsg || 'Облако Hik-Connect не вернуло снимок для этого канала' });
            }
        }

        function requestCapture(isEncFlag, allowRefresh, allowPlainRetry) {
            var curSess = runtimeState.hikConnectSessionId || sessId;
            var curDom = runtimeState.hikConnectApiDomain || apiDom;
            var capXhr = new XMLHttpRequest();
            var capDone = false;
            var capQuery = 'deviceSerial=' + encodeURIComponent(serial) +
                '&channelNo=' + encodeURIComponent(String(chNo)) +
                '&isEncrypted=' + (isEncFlag ? '1' : '0');
            capXhr.open('PUT', 'https://' + curDom + '/v3/devices/security/capture?' + capQuery, true);
            capXhr.timeout = 12000;
            try {
                capXhr.setRequestHeader('sessionId', curSess);
                if (userId) capXhr.setRequestHeader('userId', userId);
                capXhr.setRequestHeader('clientType', '55');
                capXhr.setRequestHeader('clientVersion', '7.0.220.1028');
                capXhr.setRequestHeader('osVersion', '14');
                capXhr.setRequestHeader('netType', 'WIFI');
                capXhr.setRequestHeader('appChannel', 'googlePlay');
                capXhr.setRequestHeader('customno', '1000002');
                capXhr.setRequestHeader('appId', 'HikConnect2022');
                capXhr.setRequestHeader('featureCode', feat);
            } catch (e) {}

            capXhr.onreadystatechange = function () {
                if (capXhr.readyState !== 4 || capDone) return;
                capDone = true;
                var j = {};
                try { j = JSON.parse(capXhr.responseText || '{}'); } catch (ep) { j = {}; }
                var meta = (j.meta && typeof j.meta === 'object') ? j.meta : {};
                var metaCode = String(meta.code !== undefined ? meta.code : (j.code || capXhr.status || ''));
                var metaMsg = String(meta.message || j.msg || '').trim();

                // Auto-refresh expired Hik-Connect sessionId once
                if (allowRefresh && (capXhr.status === 401 || metaCode === '10002' || metaCode === '10003' || metaCode === '20002')) {
                    refreshHikConnectSessionDirect(function (refOk) {
                        if (refOk) {
                            requestCapture(isEncFlag, false, allowPlainRetry);
                        } else {
                            fallbackCover('Сессия Hik-Connect истекла — нажмите «Подключить» в настройках Облака.');
                        }
                    });
                    return;
                }

                // Official Hik-Connect response puts picUrl inside j.captureInfo.picUrl!
                var capInfo = (j.captureInfo && typeof j.captureInfo === 'object') ? j.captureInfo : {};
                var dataObj = (j.data && typeof j.data === 'object') ? j.data : {};
                var picUrl = String(capInfo.picUrl || dataObj.picUrl || j.picUrl || '').trim();
                if (!picUrl || !isSafeHttpUrl(picUrl)) {
                    if (isEncFlag && allowPlainRetry) {
                        requestCapture(false, allowRefresh, false);
                        return;
                    }
                    var errDetail = metaCode && metaCode !== '200'
                        ? ('Hik-Connect код ' + metaCode + (metaMsg ? (': ' + metaMsg) : ''))
                        : (metaMsg || ('Нет picUrl в ответе Hik-Connect (HTTP ' + (capXhr.status || 0) + ')'));
                    fallbackCover(errDetail);
                    return;
                }

                // Unencrypted mode (Stream Encryption OFF on DVR): load picUrl directly in <img> (no CORS issues!)
                if (!isEncFlag) {
                    cb({ ok: true, url: picUrl, isBlob: false, mode: 'Hik-Connect Cloud' });
                    return;
                }

                // Encrypted mode: fetch bytes & decrypt hikencode (also handles plain JPEG if encryption was turned off!)
                var imgXhr = new XMLHttpRequest();
                imgXhr.open('GET', picUrl, true);
                imgXhr.responseType = 'arraybuffer';
                imgXhr.timeout = 9000;
                imgXhr.onreadystatechange = function () {
                    if (imgXhr.readyState !== 4) return;
                    if (imgXhr.status >= 200 && imgXhr.status < 300 && imgXhr.response) {
                        decryptHikEncodeBlobDirect(imgXhr.response, cam.cloudVerifyCode || '', function (decRes) {
                            if (decRes && decRes.ok) {
                                cb({ ok: true, url: decRes.url, isBlob: Boolean(decRes.isBlob), mode: 'Hik-Connect Cloud' });
                            } else if (allowPlainRetry) {
                                requestCapture(false, false, false);
                            } else {
                                fallbackCover(decRes && decRes.error ? decRes.error : '');
                            }
                        });
                    } else {
                        // If CORS blocked XHR to storage server, try direct <img> URL (works if encryption is OFF!)
                        cb({ ok: true, url: picUrl, isBlob: false, mode: 'Hik-Connect Cloud' });
                    }
                };
                imgXhr.ontimeout = function () {
                    cb({ ok: true, url: picUrl, isBlob: false, mode: 'Hik-Connect Cloud' });
                };
                imgXhr.onerror = function () {
                    cb({ ok: true, url: picUrl, isBlob: false, mode: 'Hik-Connect Cloud' });
                };
                try { imgXhr.send(); } catch (ei) {
                    cb({ ok: true, url: picUrl, isBlob: false, mode: 'Hik-Connect Cloud' });
                }
            };
            capXhr.ontimeout = function () { if (!capDone) { capDone = true; fallbackCover('Таймаут снимка Hik-Connect'); } };
            capXhr.onerror = function () { if (!capDone) { capDone = true; fallbackCover('Ошибка сети при запросе к ' + curDom); } };
            try { capXhr.send(null); } catch (es) { if (!capDone) { capDone = true; fallbackCover('Не удалось отправить запрос в Hik-Connect'); } }
        }

        requestCapture(Boolean(cam.isEncrypted), true, Boolean(cam.isEncrypted));
    }

    // -------------------------------------------------------------------------
    // Unified Camera List (Local TV Devices -> Vektor NVR Bridge -> Cloud)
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
        var cMode = getDvrClockMode(cam);
        return (
            'rtsp://' + auth + cam.ip + ':' + port +
            '/Streaming/tracks/' + ch + '01/?starttime=' +
            formatCompactDvrTime(startDate, cMode) + '&endtime=' + formatCompactDvrTime(endDate, cMode)
        );
    }

    function getAllCameras() {
        var result = [];
        var seenKey = {};
        var localDevByIp = {};
        var localCamByIpCh = {};

        // 1) Local saved DVR / NVR / IP cameras FIRST (real DVR credentials & exact channel count!)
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
                    if (seenKey[cKey]) continue;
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
                        cloudKind: 'ezviz',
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
            localDevByIp[d.ip] = d;
            var count = d.deviceKind === 'dvr' ? Math.max(1, Math.min(32, parseInt(d.channelCount, 10) || 4)) : 1;
            var customNames = Object.prototype.toString.call(d.channelNames) === '[object Array]' ? d.channelNames : [];
            for (var ch = 1; ch <= count; ch++) {
                var key = d.ip + ':' + ch;
                if (seenKey[key]) continue;
                seenKey[key] = true;
                var chTitle = customNames[ch - 1]
                    ? customNames[ch - 1]
                    : (d.deviceKind === 'dvr' ? (d.name + ' · Канал ' + pad2(ch)) : d.name);
                var localCam = {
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
                };
                localCamByIpCh[key] = localCam;
                result.push(localCam);
            }
        }

        // 2) Vektor NVR PC Bridge cameras SECOND (deduplicated by ip:channel)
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

        // 3) Hik-Connect Cloud / DDNS / EZVIZ THIRD (never duplicates local DVR or sends cloud password to LAN IP!)
        var cloudCfg = getCloudConfigFromPrefs();
        if (cloudCfg.enabled) {
            if (cloudCfg.authMode === 'hikconnect') {
                var hcData = getHikConnectDevicesFromPrefs();
                var devBySerial = {};
                for (var hd = 0; hd < hcData.devices.length; hd++) {
                    var dObj = hcData.devices[hd];
                    if (dObj && dObj.deviceSerial) devBySerial[dObj.deviceSerial] = dObj;
                }
                var hcPerDevCount = {};
                var hcMaxPerDev = cloudCfg.channelCount || 8;
                var srcFilterMode = getCameraSourceFilter();
                for (var hc = 0; hc < hcData.cameras.length; hc++) {
                    var cObj = hcData.cameras[hc];
                    if (!cObj || !cObj.deviceSerial) continue;
                    var parentDev = devBySerial[cObj.deviceSerial] || {};
                    var hCh = cObj.channelNo || 1;
                    var hasLocalSameIp = Boolean(parentDev.localIp && localDevByIp[parentDev.localIp]);

                    if (hasLocalSameIp) {
                        var existingLocal = localCamByIpCh[parentDev.localIp + ':' + hCh];
                        if (existingLocal) {
                            existingLocal.isHikConnectCloud = true;
                            existingLocal.cloudKind = 'hikconnect';
                            existingLocal.cloudSerial = cObj.deviceSerial;
                            existingLocal.cloudCoverUrl = cObj.coverUrl || '';
                            existingLocal.cloudVerifyCode = cloudCfg.cloudVerifyCode || '';
                            existingLocal.isEncrypted = Boolean(parentDev.isEncrypted);
                        }
                        if (srcFilterMode === 'lan') continue;
                    }

                    hcPerDevCount[cObj.deviceSerial] = (hcPerDevCount[cObj.deviceSerial] || 0) + 1;
                    if (hcPerDevCount[cObj.deviceSerial] > hcMaxPerDev) continue;

                    var hcKey = 'hc:' + cObj.deviceSerial + ':' + hCh;
                    if (seenKey[hcKey]) continue;
                    seenKey[hcKey] = true;

                    var baseCloudName = cObj.name || ((parentDev.name || 'Hik-Connect') + ' · Канал ' + pad2(hCh));
                    // Pure Hik-Connect Cloud camera: NEVER send Hik-Connect account password to local IP port 80!
                    result.push({
                        key: hcKey,
                        source: 'cloud',
                        deviceId: 'cloud-prefs',
                        cameraId: null,
                        name: (hasLocalSameIp && srcFilterMode === 'both') ? (baseCloudName + ' (Облако)') : baseCloudName,
                        deviceName: parentDev.name || 'Hik-Connect',
                        deviceKind: 'cloud',
                        cloudKind: 'hikconnect',
                        isHikConnectCloud: true,
                        ip: 'cloud:' + cObj.deviceSerial,
                        cloudLocalIp: parentDev.localIp || '',
                        httpPort: 443,
                        rtspPort: 554,
                        useHttps: true,
                        isRemoteHost: true,
                        channelNumber: hCh,
                        username: '',
                        password: '',
                        cloudSerial: cObj.deviceSerial,
                        cloudCoverUrl: cObj.coverUrl || '',
                        cloudVerifyCode: cloudCfg.cloudVerifyCode || '',
                        isEncrypted: Boolean(parentDev.isEncrypted),
                        model: (parentDev.model || 'Hik-Connect') + ' (Облако)',
                        resolution: 'Hik-Connect Cloud',
                        status: parentDev.status || 'online'
                    });
                }
            } else if (cloudCfg.authMode === 'ddns' && isValidHostOrIp(cloudCfg.ddnsHost)) {
                for (var dCh = 1; dCh <= cloudCfg.channelCount; dCh++) {
                    var dKey = cloudCfg.ddnsHost + ':' + dCh;
                    if (seenKey[dKey]) continue;
                    seenKey[dKey] = true;
                    result.push({
                        key: 'ddns:' + cloudCfg.ddnsHost + ':' + dCh,
                        source: 'local',
                        deviceId: 'cloud-prefs',
                        cameraId: null,
                        name: (cloudCfg.name || 'Hik-Connect DDNS') + ' · Канал ' + pad2(dCh),
                        deviceName: cloudCfg.name || 'Hik-Connect DDNS',
                        deviceKind: 'dvr',
                        ip: cloudCfg.ddnsHost,
                        httpPort: cloudCfg.ddnsPort || (cloudCfg.ddnsHttps ? 443 : 80),
                        rtspPort: cloudCfg.ddnsRtsp || 554,
                        useHttps: Boolean(cloudCfg.ddnsHttps),
                        isRemoteHost: !isValidPrivateIp(cloudCfg.ddnsHost),
                        channelNumber: dCh,
                        username: cloudCfg.cloudAccount || 'admin',
                        password: cloudCfg.cloudPassword || '',
                        model: 'Hik-Connect DDNS',
                        resolution: 'HD',
                        status: 'online'
                    });
                }
            } else if (cloudCfg.cloudSerial && cloudCfg.cloudSerial.length >= 5) {
                for (var pCh = 1; pCh <= cloudCfg.channelCount; pCh++) {
                    var pKey = 'cloud:' + cloudCfg.cloudSerial + ':' + pCh;
                    if (seenKey[pKey]) continue;
                    seenKey[pKey] = true;
                    result.push({
                        key: pKey,
                        source: 'cloud',
                        deviceId: 'cloud-prefs',
                        cameraId: null,
                        name: cloudCfg.name + ' · Канал ' + pad2(pCh),
                        deviceName: cloudCfg.name,
                        deviceKind: 'cloud',
                        cloudKind: 'ezviz',
                        ip: 'cloud:' + cloudCfg.cloudSerial,
                        httpPort: 443,
                        rtspPort: 554,
                        useHttps: true,
                        isRemoteHost: true,
                        channelNumber: pCh,
                        username: '',
                        password: '',
                        cloudRegion: cloudCfg.cloudRegion,
                        cloudSerial: cloudCfg.cloudSerial,
                        cloudVerifyCode: cloudCfg.cloudVerifyCode,
                        cloudAppKey: cloudCfg.cloudAppKey,
                        cloudAppSecret: cloudCfg.cloudAppSecret,
                        cloudAccessToken: cloudCfg.cloudAccessToken,
                        model: 'Облако EZVIZ Open Platform',
                        resolution: 'HLS Cloud',
                        status: 'online'
                    });
                }
            }
        }

        // Apply 3-way Camera Source Filter: 'lan' (Только LAN), 'cloud' (Только облако), 'both' (Показывать отдельно)
        var finalFilter = getCameraSourceFilter();
        if (finalFilter === 'cloud' || finalFilter === 'lan') {
            var lanOnly = [];
            var cloudOnly = [];
            for (var rIdx = 0; rIdx < result.length; rIdx++) {
                var rc = result[rIdx];
                if (rc.deviceKind === 'cloud') cloudOnly.push(rc);
                else lanOnly.push(rc);
            }
            if (finalFilter === 'cloud' && cloudOnly.length > 0) return cloudOnly;
            if (finalFilter === 'lan' && lanOnly.length > 0) return lanOnly;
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

    function getMjpegUrlForCamera(cam, quality, fullHd, cb) {
        if (!shouldUseBridge() || !runtimeState.bridgeFfmpeg || cam.deviceKind === 'cloud') {
            cb(null);
            return;
        }
        ensureDeviceToken(cam, function (tok) {
            if (!tok) {
                cb(null);
                return;
            }
            var q = quality === 'sub' ? 'sub' : 'main';
            var fullParam = fullHd ? '&full=1' : '';
            var base = getBridgeUrl();
            var bKey = getBridgeKey();
            var keySuffix = bKey ? ('&key=' + encodeURIComponent(bKey)) : '';
            if (tok.indexOf('cam:') === 0) {
                cb(base + '/api/lampa/mjpeg/camera/' + encodeURIComponent(tok.slice(4)) + '?quality=' + q + fullParam + keySuffix + '&t=' + Date.now());
            } else {
                cb(base + '/api/lampa/mjpeg/token/' + encodeURIComponent(tok) + '/' + (cam.channelNumber || 1) + '?quality=' + q + fullParam + keySuffix + '&t=' + Date.now());
            }
        });
    }

    // -------------------------------------------------------------------------
    // Playback Launcher (Live & Hikvision Archive -> Lampa.Player)
    // -------------------------------------------------------------------------

    function getLampaPlatformTag() {
        try {
            if (!window.Lampa || !Lampa.Platform || typeof Lampa.Platform.is !== 'function') return 'browser';
            if (Lampa.Platform.is('android')) return 'android';
            if (Lampa.Platform.is('webos')) return 'webos';
            if (Lampa.Platform.is('tizen')) return 'tizen';
            if (Lampa.Platform.is('orsay')) return 'orsay';
            if (Lampa.Platform.is('netcast')) return 'netcast';
            if (Lampa.Platform.is('apple_tv')) return 'apple_tv';
            if (Lampa.Platform.is('nw')) return 'nw';
            return 'browser';
        } catch (e) {
            return 'browser';
        }
    }

    function getLampaPlatformDisplayName() {
        var tag = getLampaPlatformTag();
        if (tag === 'android') return 'Android TV';
        if (tag === 'webos') return 'LG WebOS';
        if (tag === 'tizen') return 'Samsung Tizen';
        if (tag === 'orsay') return 'Samsung Orsay';
        if (tag === 'netcast') return 'LG NetCast';
        if (tag === 'apple_tv') return 'Apple TV';
        if (tag === 'nw') return 'Desktop (NW.js)';
        return 'Браузер / Smart TV';
    }

    function canPlatformPlayRawRtsp() {
        // Android TV Lampa supports launching external players (VLC / MX Player / Vimu / Nova) via launch_player='android'
        return getLampaPlatformTag() === 'android';
    }

    function openExternalRtspOnTv(payload, playlist) {
        var tag = getLampaPlatformTag();
        var item = {};
        for (var k in payload) {
            if (Object.prototype.hasOwnProperty.call(payload, k)) item[k] = payload[k];
        }
        if (tag === 'android') {
            // Force Lampa.Player to invoke Android external player (VLC / MX / Vimu) instead of HTML5 <video>!
            item.launch_player = 'android';
        } else if (tag === 'webos') {
            item.launch_player = 'webos';
        } else if (tag === 'tizen') {
            item.launch_player = 'tizen';
        }

        var listOut = [];
        if (playlist && playlist.length > 0) {
            for (var i = 0; i < playlist.length; i++) {
                var p = {};
                for (var pk in playlist[i]) {
                    if (Object.prototype.hasOwnProperty.call(playlist[i], pk)) p[pk] = playlist[i][pk];
                }
                if (item.launch_player) p.launch_player = item.launch_player;
                listOut.push(p);
            }
        }

        if (tag === 'android' && (!window.Lampa || !Lampa.Player || typeof Lampa.Player.play !== 'function')) {
            if (window.Lampa && Lampa.Android && typeof Lampa.Android.openPlayer === 'function') {
                notify('Открытие RTSP во внешнем плеере Android (VLC / MX)...');
                Lampa.Android.openPlayer(item.url, item);
                return;
            }
        }

        if (tag === 'android') {
            notify('Запуск RTSP во внешнем плеере Android (выберите VLC / MX Player)...');
        } else {
            notify('Запуск RTSP (' + getLampaPlatformDisplayName() + ')...');
        }
        Lampa.Player.play(item);
        if (listOut.length > 1 && Lampa.Player && typeof Lampa.Player.playlist === 'function') {
            Lampa.Player.playlist(listOut);
        }
    }

    function openRtspUnsupportedModal(cam, allCameras, rtspPayload, rtspPlaylist, isArchive) {
        var wrap = $('<div class="vk-tv-list" style="padding:0.4em 0;"></div>');
        var platName = getLampaPlatformDisplayName();
        var reasonText = isArchive
            ? ('Ваша платформа (' + platName + ') не имеет встроенного декодера RTSP (rtsp://), поэтому встроенный плеер Lampa показывает «Видео не найдено или повреждено». Для просмотра архива напрямую без ПК нужен Android TV с установленным VLC / MX Player, либо для любого ТВ (WebOS / Tizen / браузер) — ПК-шлюз Vektor NVR, который конвертирует RTSP-архив в плавный HLS 25 к/с.')
            : ('Ваша платформа (' + platName + ') не декодирует поток rtsp:// во встроенном плеере, поэтому появляется «Видео не найдено или повреждено». Для плавного живого просмотра без ПК используйте наш HTTP-просмотр (MJPEG / потоковые кадры) или подключите ПК-шлюз Vektor NVR (HLS 25 к/с).');
        wrap.append('<div class="vk-tv-notice" style="margin-bottom:0.8em;">' + escHtml(reasonText) + '</div>');

        if (!isArchive) {
            var btnHttpLive = $(
                '<div class="vk-tv-row selector" style="background:#2563EB;border-color:#3B82F6;">' +
                    '<div class="vk-tv-row-main">' +
                        '<div class="vk-tv-row-title">Открыть плавный живой поток (HTTP MJPEG / без RTSP)</div>' +
                        '<div class="vk-tv-row-sub">Работает на ' + escHtml(platName) + ' без ПК (переключает плеер в режим «Авто»)</div>' +
                    '</div>' +
                    '<div class="vk-tv-row-right">Открыть</div>' +
                '</div>'
            );
            btnHttpLive.on('hover:enter', function () {
                setPref(KEYS.PLAYER_MODE, 'auto');
                Lampa.Modal.close();
                openDirectLiveViewer(cam, allCameras);
            });
            wrap.append(btnHttpLive);
        }

        var btnBridge = $(
            '<div class="vk-tv-row selector" style="background:#11261B;border-color:#22C55E;">' +
                '<div class="vk-tv-row-main">' +
                    '<div class="vk-tv-row-title">Подключить ПК-шлюз Vektor NVR (25 к/с HLS + Архив)</div>' +
                    '<div class="vk-tv-row-sub">ПК в вашей сети переводит RTSP с DVR в HLS 25 к/с с перемоткой и ускорением 2×/4×/8×</div>' +
                '</div>' +
                '<div class="vk-tv-row-right">Настроить</div>' +
            '</div>'
        );
        btnBridge.on('hover:enter', function () {
            Lampa.Modal.close();
            Lampa.Activity.push({ url: '', title: 'Устройства и сканер сети', component: 'vektor_cctv_devices', page: 1 });
        });
        wrap.append(btnBridge);

        var btnForceRtsp = $(
            '<div class="vk-tv-row selector">' +
                '<div class="vk-tv-row-main">' +
                    '<div class="vk-tv-row-title">Всё равно попробовать RTSP через системный плеер</div>' +
                    '<div class="vk-tv-row-sub">На ' + escHtml(platName) + ' может не открыться без VLC/Android · ' + escHtml(rtspPayload.title || 'RTSP') + '</div>' +
                '</div>' +
                '<div class="vk-tv-row-right">RTSP</div>' +
            '</div>'
        );
        btnForceRtsp.on('hover:enter', function () {
            Lampa.Modal.close();
            openExternalRtspOnTv(rtspPayload, rtspPlaylist);
        });
        wrap.append(btnForceRtsp);

        Lampa.Modal.open({
            title: isArchive ? ('Архив Hikvision на ' + platName) : ('RTSP на ' + platName),
            html: wrap,
            size: 'medium',
            onBack: function () {
                Lampa.Modal.close();
                Lampa.Controller.toggle('content');
            }
        });
    }

    function launchDirectRtspPlayer(cam, allCameras, skipPlatformGuard) {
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
        var payload = {
            title: cam.name + ' · Live',
            url: primaryUrl,
            quality: {
                'HD (Основной)': mainRtsp,
                'SD (Лёгкий)': subRtsp
            }
        };
        if (!skipPlatformGuard && !canPlatformPlayRawRtsp()) {
            openRtspUnsupportedModal(cam, allCameras, payload, playlist, false);
            return;
        }
        openExternalRtspOnTv(payload, playlist);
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

    function playCloudCamera(cam, allCameras) {
        if (cam && cam.cloudKind === 'hikconnect') {
            openDirectLiveViewer(cam, allCameras);
            return;
        }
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
            playCloudCamera(cam, allCameras);
            return;
        }

        var prefQuality = getDefaultQuality();
        var playerMode = getPlayerMode();
        var canBridgeThisCam = shouldUseBridge() && (cam.source === 'bridge' || isValidPrivateIp(cam.ip));
        var useHls = canBridgeThisCam && playerMode !== 'rtsp' && forceMode !== 'direct_live' && forceMode !== 'rtsp';

        if (forceMode === 'rtsp' || (!useHls && playerMode === 'rtsp')) {
            launchDirectRtspPlayer(cam, allCameras, false);
            return;
        }

        if (!useHls) {
            // Direct mode on LG WebOS / Tizen / Browser without PC: open built-in HTTP Digest MJPEG / Pipelined Live Viewer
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

    function canUseBuiltInHlsVideo() {
        try {
            if (window.Hls && typeof window.Hls.isSupported === 'function' && window.Hls.isSupported()) {
                return true;
            }
            var testV = document.createElement('video');
            if (testV && typeof testV.canPlayType === 'function') {
                var canHls = testV.canPlayType('application/vnd.apple.mpegurl') || testV.canPlayType('application/x-mpegURL');
                if (canHls === 'probably' || canHls === 'maybe') return true;
            }
        } catch (e) {}
        return false;
    }

    function canUseDirectMseArchive() {
        try {
            if (typeof window.MediaSource !== 'function' || typeof window.MediaSource.isTypeSupported !== 'function') {
                return false;
            }
            if (!window.MediaSource.isTypeSupported('video/mp4; codecs="avc1.42E01E"') &&
                !window.MediaSource.isTypeSupported('video/mp4; codecs="avc1.4D401F"') &&
                !window.MediaSource.isTypeSupported('video/mp4; codecs="avc1.640028"')) {
                return false;
            }
            return true;
        } catch (e) {
            return false;
        }
    }

    function playHikvisionArchiveSegment(cam, segment, allSegments, dateYmd) {
        if (cam && cam.deviceKind === 'cloud') {
            var localMatchDev = null;
            var localList = getLocalDevices();
            for (var li = 0; li < localList.length; li++) {
                var ld = localList[li];
                if (!ld || ld.deviceKind === 'cloud' || !ld.ip) continue;
                if (cam.cloudLocalIp && ld.ip === cam.cloudLocalIp) {
                    localMatchDev = ld;
                    break;
                }
            }
            if (localMatchDev) {
                cam = {
                    key: cam.key,
                    source: 'local',
                    deviceId: localMatchDev.id,
                    cameraId: null,
                    name: cam.name,
                    deviceName: localMatchDev.name || cam.deviceName,
                    deviceKind: localMatchDev.deviceKind || 'dvr',
                    ip: localMatchDev.ip,
                    httpPort: localMatchDev.httpPort || (localMatchDev.useHttps ? 443 : 80),
                    rtspPort: localMatchDev.rtspPort || 554,
                    useHttps: Boolean(localMatchDev.useHttps),
                    channelNumber: cam.channelNumber || 1,
                    username: localMatchDev.username || 'admin',
                    password: localMatchDev.password || ''
                };
            } else {
                notify('Список записей загружен из Hik-Connect, но облачное видео передаётся по TCP (ysproto), недоступному браузеру ТВ. Добавьте DVR по локальному IP или DDNS.');
                return;
            }
        }
        var playerMode = getPlayerMode();
        var canBridge = shouldUseBridge() && (cam.source === 'bridge' || isValidPrivateIp(cam.ip));
        var useHls = canBridge && playerMode !== 'rtsp';
        var titleStr = cam.name + ' · Архив ' + formatIsoToLocalHms(segment.startTime) + '–' + formatIsoToLocalHms(segment.endTime);

        var segList = (allSegments && allSegments.length) ? allSegments : [segment];
        var segIndex = 0;
        for (var si = 0; si < segList.length; si++) {
            if (segList[si] === segment || (segList[si].startTime === segment.startTime && segList[si].endTime === segment.endTime)) {
                segIndex = si;
                break;
            }
        }

        if (!useHls) {
            // PC-free direct archive playback on LG WebOS / Tizen / Browser via HTTP /ISAPI/ContentMgmt/download -> ES5 MPEG-PS -> fMP4 MSE!
            // On non-Android TVs (WebOS/Tizen), raw RTSP never works, so ALWAYS prefer built-in HTTP MSE player even if playerMode === 'rtsp'.
            var useDirectMse = (!canPlatformPlayRawRtsp() || playerMode !== 'rtsp') && canUseDirectMseArchive() && isValidHostOrIp(cam.ip);
            if (useDirectMse) {
                runtimeState.activeArchivePlayback = {
                    mode: 'direct_mse',
                    cam: cam,
                    segment: segment,
                    allSegments: segList,
                    segIndex: segIndex,
                    dateYmd: dateYmd || formatLocalDateYmd(new Date()),
                    hlsUrl: '',
                    title: titleStr
                };
                Lampa.Activity.push({
                    url: '',
                    title: titleStr,
                    component: 'vektor_cctv_archive_player',
                    page: 1
                });
                return;
            }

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
            var archPayload = { title: titleStr, url: directUrl };
            if (!canPlatformPlayRawRtsp()) {
                openRtspUnsupportedModal(cam, [], archPayload, directPlaylist, true);
                return;
            }
            openExternalRtspOnTv(archPayload, directPlaylist);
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
            var fullHlsUrl = getBridgeUrl() + res.hlsUrl;
            if (canUseBuiltInHlsVideo()) {
                var segList = (allSegments && allSegments.length) ? allSegments : [segment];
                var segIndex = 0;
                for (var si = 0; si < segList.length; si++) {
                    if (segList[si] === segment || (segList[si].startTime === segment.startTime && segList[si].endTime === segment.endTime)) {
                        segIndex = si;
                        break;
                    }
                }
                runtimeState.activeArchivePlayback = {
                    cam: cam,
                    segment: segment,
                    allSegments: segList,
                    segIndex: segIndex,
                    dateYmd: dateYmd || formatLocalDateYmd(new Date()),
                    hlsUrl: fullHlsUrl,
                    title: titleStr
                };
                Lampa.Activity.push({
                    url: '',
                    title: titleStr,
                    component: 'vektor_cctv_archive_player',
                    page: 1
                });
                return;
            }
            Lampa.Player.play({
                title: titleStr,
                url: fullHlsUrl
            });
        }, function (err) {
            notify('Ошибка воспроизведения архива: ' + err);
        });
    }

    // -------------------------------------------------------------------------
    // Direct Mode Hikvision Archive Search (Auto-detects DVR Local-Z vs UTC clock!)
    // -------------------------------------------------------------------------

    function parseIsoAsLocalWallClock(isoStr) {
        var m = String(isoStr || '').match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})/);
        if (!m) return Date.parse(isoStr);
        return new Date(
            parseInt(m[1], 10),
            parseInt(m[2], 10) - 1,
            parseInt(m[3], 10),
            parseInt(m[4], 10),
            parseInt(m[5], 10),
            parseInt(m[6], 10)
        ).getTime();
    }

    function formatCompactDvrTime(dateObj, clockMode) {
        if (clockMode === 'utc') return formatCompactUtc(dateObj);
        return (
            String(dateObj.getFullYear()) +
            pad2(dateObj.getMonth() + 1) +
            pad2(dateObj.getDate()) + 'T' +
            pad2(dateObj.getHours()) +
            pad2(dateObj.getMinutes()) +
            pad2(dateObj.getSeconds()) + 'Z'
        );
    }

    function getDvrClockMode(cam) {
        if (cam && cam.ip && runtimeState.dvrClockMode[cam.ip]) {
            return runtimeState.dvrClockMode[cam.ip];
        }
        // Most Hikvision Turbo HD / NVR firmwares interpret ISAPI 'Z' timestamps as DVR local wall-clock time
        return 'local_z';
    }

    function parseHikvisionSearchXml(xmlText, trackId, channelNumber, dayStartMs, clockMode) {
        var xmlStr = String(xmlText || '');
        var items = [];
        var regex = /<searchMatchItem\b[\s\S]*?<\/searchMatchItem>/gi;
        var useLocalZ = clockMode !== 'utc';
        var m;
        while ((m = regex.exec(xmlStr)) !== null) {
            var blk = m[0];
            var st = (blk.match(/<startTime[^>]*>([^<]+)<\/startTime>/i) || [])[1] || '';
            var et = (blk.match(/<endTime[^>]*>([^<]+)<\/endTime>/i) || [])[1] || '';
            var uri = ((blk.match(/<playbackURI[^>]*>([^<]+)<\/playbackURI>/i) || [])[1] || '').replace(/&amp;/g, '&');
            if (!st || !et || !uri) continue;
            var sMs = useLocalZ ? parseIsoAsLocalWallClock(st) : Date.parse(st);
            var eMs = useLocalZ ? parseIsoAsLocalWallClock(et) : Date.parse(et);
            if (isNaN(sMs) || isNaN(eMs)) continue;
            var sizeM = uri.match(/[?&]size=(\d+)/i);
            var metaStr = (blk.match(/<metadataDescriptor[^>]*>([^<]+)<\/metadataDescriptor>/i) || [])[1] || blk;
            var recType = 'continuous';
            if (/alarm|pir|intrusion|linedetection|fielddetection/i.test(metaStr)) recType = 'alarm';
            else if (/motion|vmd|smart|event/i.test(metaStr)) recType = 'motion';
            items.push({
                id: 'direct-' + sMs + '-' + items.length,
                trackId: trackId,
                channelNumber: channelNumber || 1,
                startTime: new Date(sMs).toISOString(),
                endTime: new Date(eMs).toISOString(),
                rawStartTime: st,
                rawEndTime: et,
                clockMode: useLocalZ ? 'local_z' : 'utc',
                startMinute: Math.max(0, Math.min(1439, Math.floor((sMs - dayStartMs) / 60000))),
                endMinute: Math.max(1, Math.min(1440, Math.ceil((eMs - dayStartMs) / 60000))),
                durationSec: Math.max(1, Math.round((eMs - sMs) / 1000)),
                sizeBytes: sizeM ? parseInt(sizeM[1], 10) : 0,
                recordType: recType,
                playbackUri: uri
            });
        }
        return items;
    }

    function parseHikvisionSearchMeta(xmlText) {
        var xmlStr = String(xmlText || '');
        var totM = xmlStr.match(/<totalMatches[^>]*>(\d+)<\/totalMatches>/i);
        var numM = xmlStr.match(/<numOfMatches[^>]*>(\d+)<\/numOfMatches>/i);
        var statusM = xmlStr.match(/<responseStatusStrg[^>]*>([^<]+)<\/responseStatusStrg>/i);
        return {
            totalMatches: totM ? parseInt(totM[1], 10) : (numM ? parseInt(numM[1], 10) : 0),
            numOfMatches: numM ? parseInt(numM[1], 10) : 0,
            responseStatusStrg: statusM ? String(statusM[1]).trim().toUpperCase() : ''
        };
    }

    function searchHikvisionArchiveDirect(cam, dateYmd, timeRange, cb) {
        if (typeof timeRange === 'function') {
            cb = timeRange;
            timeRange = null;
        }
        if (!cam || cam.deviceKind === 'cloud' || !isValidHostOrIp(cam.ip)) {
            cb({
                ok: false,
                items: [],
                error: 'Эта камера подключена только через облако без прямого IP/DDNS. Выберите камеру локального DVR/NVR кнопкой «Камера» выше.'
            });
            return;
        }
        var parts = dateYmd.split('-');
        var yr = parseInt(parts[0], 10);
        var mo = parseInt(parts[1], 10) - 1;
        var dy = parseInt(parts[2], 10);
        var startH = (timeRange && typeof timeRange.startHour === 'number') ? Math.max(0, Math.min(23, Math.floor(timeRange.startHour))) : 0;
        var endH = (timeRange && typeof timeRange.endHour === 'number') ? Math.max(startH + 1, Math.min(24, Math.floor(timeRange.endHour))) : 24;

        var dayStartLocalMs = new Date(yr, mo, dy, 0, 0, 0).getTime();
        var winStartDt = new Date(yr, mo, dy, startH, 0, 0);
        var winEndDt = endH >= 24 ? new Date(yr, mo, dy, 23, 59, 59) : new Date(yr, mo, dy, endH, 0, 0);
        if (endH < 24) winEndDt = new Date(winEndDt.getTime() - 1000);

        var startIsoUtc = winStartDt.toISOString().replace(/\.\d{3}Z$/, 'Z');
        var endIsoUtc = winEndDt.toISOString().replace(/\.\d{3}Z$/, 'Z');
        var startIsoLocalZ = dateYmd + 'T' + pad2(startH) + ':00:00Z';
        var endIsoLocalZ = endH >= 24 ? (dateYmd + 'T23:59:59Z') : (dateYmd + 'T' + pad2(endH - 1) + ':59:59Z');

        var ch = cam.channelNumber || 1;
        var candidateTracks = [String(ch) + '01', String(ch) + '02', String(ch)];
        var prefMode = getDvrClockMode(cam);
        var winLocal = { mode: 'local_z', startIso: startIsoLocalZ, endIso: endIsoLocalZ, dayStartMs: dayStartLocalMs };
        var winUtc = { mode: 'utc', startIso: startIsoUtc, endIso: endIsoUtc, dayStartMs: dayStartLocalMs };
        var windows = prefMode === 'utc' ? [winUtc] : [winLocal];
        if (startIsoLocalZ !== startIsoUtc) {
            windows.push(prefMode === 'utc' ? winLocal : winUtc);
        }

        var pageSize = 50;
        var maxPages = 16; // up to 800 recordings per query
        var maxTotal = pageSize * maxPages;
        var isToday = dateYmd === formatLocalDateYmd(new Date());
        var hasTzOffset = Math.abs(new Date().getTimezoneOffset()) >= 30;
        var forcedByUser = Boolean(timeRange && timeRange.forceClockMode);

        function buildXml(trackId, startIso, endIso, position, variant) {
            var posTag = variant === 'modern' ? 'searchResultPosition' : 'searchResultPostion';
            var metaXml = variant === 'minimal'
                ? ''
                : '<metadataList><metadataDescriptor>//recordType.meta.std-cgi.com</metadataDescriptor></metadataList>';
            return (
                '<?xml version="1.0" encoding="utf-8"?>' +
                '<CMSearchDescription version="2.0" xmlns="http://www.isapi.org/ver20/XMLSchema">' +
                '<searchID>' + generateUuidV4() + '</searchID>' +
                '<trackList><trackID>' + trackId + '</trackID></trackList>' +
                '<timeSpanList><timeSpan><startTime>' + startIso + '</startTime><endTime>' + endIso + '</endTime></timeSpan></timeSpanList>' +
                '<maxResults>' + pageSize + '</maxResults>' +
                '<' + posTag + '>' + (position || 0) + '</' + posTag + '>' +
                metaXml +
                '</CMSearchDescription>'
            );
        }

        var plan = [];
        for (var wi = 0; wi < windows.length; wi++) {
            for (var ti = 0; ti < candidateTracks.length; ti++) {
                plan.push({ win: windows[wi], trackId: candidateTracks[ti] });
            }
        }
        var planIdx = 0;
        var anySucceeded = false;
        var lastErr = '';

        function fetchAllPagesForEntry(entry, onEntryDone) {
            var collected = [];
            var seenUri = {};
            var position = 0;
            var pageIdx = 0;
            var totalMatches = 0;
            var activeVariant = 'legacy';

            function fetchOnePage() {
                var xmlBody = buildXml(entry.trackId, entry.win.startIso, entry.win.endIso, position, activeVariant);
                xhrHikvisionDirect('POST', cam, '/ISAPI/ContentMgmt/search', {
                    responseType: 'text',
                    contentType: 'application/xml; charset=utf-8',
                    body: xmlBody,
                    timeoutMs: 6500
                }, function (res) {
                    if (res && res.status === 400 && pageIdx === 0 && activeVariant === 'legacy') {
                        activeVariant = 'modern';
                        fetchOnePage();
                        return;
                    }
                    if (res && res.status === 400 && pageIdx === 0 && activeVariant === 'modern') {
                        activeVariant = 'minimal';
                        fetchOnePage();
                        return;
                    }
                    if (!res || !res.ok) {
                        if (collected.length > 0) {
                            onEntryDone({ ok: true, items: collected, totalMatches: Math.max(totalMatches, collected.length) });
                            return;
                        }
                        onEntryDone(res || { ok: false, error: 'Нет ответа DVR' });
                        return;
                    }

                    var pageItems = parseHikvisionSearchXml(res.text, entry.trackId, ch, entry.win.dayStartMs, entry.win.mode);
                    var meta = parseHikvisionSearchMeta(res.text);
                    if (meta.totalMatches > totalMatches) totalMatches = meta.totalMatches;

                    var addedNow = 0;
                    for (var pi = 0; pi < pageItems.length; pi++) {
                        var it = pageItems[pi];
                        var uKey = it.playbackUri || (it.startTime + '-' + it.endTime);
                        if (seenUri[uKey]) continue;
                        seenUri[uKey] = true;
                        it.id = 'direct-' + entry.trackId + '-' + collected.length;
                        collected.push(it);
                        addedNow += 1;
                    }

                    position += pageItems.length;
                    pageIdx += 1;

                    var hasMore = (
                        addedNow > 0 &&
                        pageItems.length > 0 &&
                        pageIdx < maxPages &&
                        collected.length < maxTotal &&
                        meta.responseStatusStrg !== 'OK' &&
                        meta.responseStatusStrg !== 'NO MATCHES' &&
                        (meta.responseStatusStrg === 'MORE' || pageItems.length >= pageSize)
                    );

                    if (hasMore) {
                        fetchOnePage();
                    } else {
                        collected.sort(function (a, b) {
                            return Date.parse(a.startTime) - Date.parse(b.startTime);
                        });
                        onEntryDone({
                            ok: true,
                            items: collected,
                            totalMatches: Math.max(totalMatches, collected.length)
                        });
                    }
                });
            }

            fetchOnePage();
        }

        function runNextPlan() {
            if (planIdx >= plan.length) {
                if (anySucceeded) {
                    cb({ ok: true, items: [], totalMatches: 0, trackIdUsed: candidateTracks[0] });
                    return;
                }
                if (!window.Lampa || !Lampa.Reguest) {
                    cb({
                        ok: false,
                        corsBlocked: true,
                        items: [],
                        error: lastErr || 'Прямой ISAPI-запрос архива заблокирован браузером ТВ (CORS). Используйте быстрый переход по часам ниже или локальный шлюз Vektor NVR.'
                    });
                    return;
                }
                var authBasic = buildBasicAuthHeader(cam.username || 'admin', cam.password || '');
                var net = new Lampa.Reguest();
                net.timeout(6500);
                var proto = cam.useHttps ? 'https://' : 'http://';
                var targetUrl = proto + cam.ip + ':' + (cam.httpPort || (cam.useHttps ? 443 : 80)) + '/ISAPI/ContentMgmt/search';
                var fbXml = buildXml(candidateTracks[0], startIsoLocalZ, endIsoLocalZ, 0, 'legacy');
                net.native(
                    targetUrl,
                    function (xmlText) {
                        var fbItems = parseHikvisionSearchXml(xmlText, candidateTracks[0], ch, dayStartLocalMs, 'local_z');
                        var fbMeta = parseHikvisionSearchMeta(xmlText);
                        cb({
                            ok: true,
                            items: fbItems,
                            totalMatches: Math.max(fbMeta.totalMatches, fbItems.length),
                            trackIdUsed: candidateTracks[0]
                        });
                    },
                    function () {
                        cb({
                            ok: false,
                            corsBlocked: true,
                            items: [],
                            error: lastErr || 'Прямой ISAPI-запрос архива ограничен браузером ТВ (Digest/CORS). Используйте быстрый переход по часам ниже или подключите ПК-шлюз Vektor NVR.'
                        });
                    },
                    fbXml,
                    {
                        dataType: 'text',
                        headers: authBasic ? { 'Content-Type': 'application/xml', Authorization: authBasic } : { 'Content-Type': 'application/xml' }
                    }
                );
                return;
            }
            var entry = plan[planIdx];
            planIdx += 1;
            fetchAllPagesForEntry(entry, function (res) {
                if (res && res.authFailed) {
                    cb({ ok: false, items: [], error: res.error });
                    return;
                }
                if (res && res.ok) {
                    anySucceeded = true;
                    if (res.items && res.items.length > 0) {
                        // Auto-detect whether this DVR stores Local-Time-with-Z vs true UTC on today's date!
                        if (!forcedByUser && isToday && hasTzOffset && entry.win.mode === 'local_z' && windows.length > 1) {
                            var lastIt = res.items[res.items.length - 1];
                            var utcEndMs = Date.parse(lastIt.rawEndTime || '');
                            var locEndMs = parseIsoAsLocalWallClock(lastIt.rawEndTime || '');
                            var nowMs = Date.now();
                            if (!isNaN(utcEndMs) && utcEndMs > nowMs + 10 * 60000) {
                                // UTC interpretation is in the future -> 100% confirmed Local-Z DVR!
                                runtimeState.dvrClockMode[cam.ip] = 'local_z';
                            } else if (!isNaN(utcEndMs) && !isNaN(locEndMs) &&
                                       Math.abs(nowMs - utcEndMs) < 90 * 60000 &&
                                       (nowMs - locEndMs) > 2.5 * 3600000) {
                                // UTC interpretation matches current time while Local-Z is hours behind -> true UTC DVR!
                                runtimeState.dvrClockMode[cam.ip] = 'utc';
                                var utcEntry = { win: winUtc, trackId: entry.trackId };
                                fetchAllPagesForEntry(utcEntry, function (uRes) {
                                    if (uRes && uRes.ok && uRes.items && uRes.items.length > 0) {
                                        cb({
                                            ok: true,
                                            items: uRes.items,
                                            totalMatches: uRes.totalMatches || uRes.items.length,
                                            trackIdUsed: entry.trackId,
                                            clockMode: 'utc'
                                        });
                                    } else {
                                        cb({
                                            ok: true,
                                            items: res.items,
                                            totalMatches: res.totalMatches || res.items.length,
                                            trackIdUsed: entry.trackId,
                                            clockMode: 'local_z'
                                        });
                                    }
                                });
                                return;
                            }
                        }
                        if (!runtimeState.dvrClockMode[cam.ip]) {
                            runtimeState.dvrClockMode[cam.ip] = entry.win.mode;
                        }
                        cb({
                            ok: true,
                            items: res.items,
                            totalMatches: res.totalMatches || res.items.length,
                            trackIdUsed: entry.trackId,
                            clockMode: entry.win.mode
                        });
                        return;
                    }
                    runNextPlan();
                    return;
                }
                if (res && res.error) lastErr = res.error;
                if (res && res.corsBlocked) {
                    planIdx = plan.length;
                }
                runNextPlan();
            });
        }

        runNextPlan();
    }

    function searchHikvisionArchiveCloud(cam, dateYmd, timeRange, cb) {
        if (typeof timeRange === 'function') {
            cb = timeRange;
            timeRange = null;
        }
        var sessId = String(runtimeState.hikConnectSessionId || getPref(KEYS.CLOUD_HC_SESSION, '') || '').trim();
        var apiDom = String(runtimeState.hikConnectApiDomain || getPref(KEYS.CLOUD_HC_DOMAIN, 'api.hik-connect.com') || 'api.hik-connect.com').trim();
        var userId = String(runtimeState.hikConnectUserId || getPref(KEYS.CLOUD_HC_USER_ID, '') || '').trim();
        var serial = String((cam && cam.cloudSerial) || '').trim().toUpperCase();
        var ch = (cam && cam.channelNumber) ? cam.channelNumber : 1;
        if (!sessId || !serial) {
            cb({
                ok: false,
                items: [],
                error: 'Выполните вход в аккаунт Hik-Connect в разделе «Облако» для загрузки облачного архива.'
            });
            return;
        }

        if (shouldUseBridge()) {
            var body = {
                apiDomain: apiDom,
                sessionId: sessId,
                userId: userId,
                deviceSerial: serial,
                channelNumber: ch,
                date: dateYmd,
                tzOffsetMinutes: new Date().getTimezoneOffset()
            };
            if (timeRange && typeof timeRange.startHour === 'number') body.startHour = timeRange.startHour;
            if (timeRange && typeof timeRange.endHour === 'number') body.endHour = timeRange.endHour;
            httpJson('POST', getBridgeUrl() + '/api/lampa/cloud/hikconnect/recordings', body, 22000, function (res) {
                cb(res || { ok: false, items: [], error: 'Пустой ответ облачного архива' });
            }, function (err) {
                cb({ ok: false, items: [], error: 'Ошибка облачного архива Hik-Connect: ' + err });
            });
            return;
        }

        // Direct TV XHR via Hik-Connect Cloud REST (/v3/streaming/v2/records -> /v3/streaming/records -> ISAPI fallback)
        var parts = dateYmd.split('-');
        var yr = parseInt(parts[0], 10);
        var mo = parseInt(parts[1], 10) - 1;
        var dy = parseInt(parts[2], 10);
        var startH = (timeRange && typeof timeRange.startHour === 'number') ? Math.max(0, Math.min(23, Math.floor(timeRange.startHour))) : 0;
        var endH = (timeRange && typeof timeRange.endHour === 'number') ? Math.max(startH + 1, Math.min(24, Math.floor(timeRange.endHour))) : 24;
        var dayStartDt = new Date(yr, mo, dy, 0, 0, 0);
        var startIsoNoZ = dateYmd + 'T' + pad2(startH) + ':00:00';
        var endIsoNoZ = endH >= 24 ? (dateYmd + 'T23:59:59') : (dateYmd + 'T' + pad2(endH - 1) + ':59:59');
        var startIsoQuery = startIsoNoZ + 'Z';
        var endIsoQuery = endIsoNoZ + 'Z';
        var dayStartMs = dayStartDt.getTime();
        var trackId = String(ch) + '01';
        var pageSize = 50;
        var maxPages = 8;
        var collected = [];
        var seenUri = {};
        var position = 0;
        var pageIdx = 0;
        var totalMatches = 0;
        var cfg = getCloudConfigFromPrefs();
        var featureCode = md5Hex('vektor-lampa-hc-' + String(cfg.cloudAccount || 'tv').toLowerCase()).toLowerCase();

        function parseCloudStampMs(rawVal) {
            if (rawVal === undefined || rawVal === null || rawVal === '') return NaN;
            if (typeof rawVal === 'number') {
                return rawVal > 1e12 ? rawVal : (rawVal > 1e9 ? rawVal * 1000 : NaN);
            }
            var s = String(rawVal).trim();
            if (/^\d{10,13}$/.test(s)) {
                var num = parseInt(s, 10);
                return num > 1e12 ? num : num * 1000;
            }
            var compact = s.match(/^(\d{4})(\d{2})(\d{2})T?(\d{2})(\d{2})(\d{2})Z?$/i);
            if (compact) {
                return new Date(
                    parseInt(compact[1], 10),
                    parseInt(compact[2], 10) - 1,
                    parseInt(compact[3], 10),
                    parseInt(compact[4], 10),
                    parseInt(compact[5], 10),
                    parseInt(compact[6], 10)
                ).getTime();
            }
            var locMs = parseIsoAsLocalWallClock(s.replace(' ', 'T'));
            if (!isNaN(locMs)) return locMs;
            return Date.parse(s);
        }

        function extractRecordsList(obj) {
            if (!obj) return [];
            if (Object.prototype.toString.call(obj) === '[object Array]') return obj;
            if (typeof obj !== 'object') return [];
            var keys = ['records', 'record', 'files', 'fileList', 'videos', 'videoList', 'data'];
            for (var ki = 0; ki < keys.length; ki++) {
                var k = keys[ki];
                if (obj[k] !== undefined && obj[k] !== null) {
                    var found = extractRecordsList(obj[k]);
                    if (found.length > 0 || Object.prototype.toString.call(obj[k]) === '[object Array]') return found;
                }
            }
            return [];
        }

        function mapCloudRecords(rawList) {
            var out = [];
            var seenKey = {};
            for (var ri = 0; ri < rawList.length; ri++) {
                var rec = rawList[ri];
                if (!rec || typeof rec !== 'object') continue;
                var bRaw = rec.B !== undefined ? rec.B : (rec.begin !== undefined ? rec.begin : (rec.beginTime !== undefined ? rec.beginTime : rec.startTime));
                var eRaw = rec.E !== undefined ? rec.E : (rec.end !== undefined ? rec.end : (rec.endTime !== undefined ? rec.endTime : rec.stopTime));
                var sMs = parseCloudStampMs(bRaw);
                var eMs = parseCloudStampMs(eRaw);
                if (isNaN(sMs) || isNaN(eMs) || eMs <= sMs) continue;
                var dKey = sMs + '-' + eMs;
                if (seenKey[dKey]) continue;
                seenKey[dKey] = true;
                var rtRaw = String(rec.recType || rec.recordType || rec.type || '').toLowerCase();
                var rType = (rtRaw === '2' || rtRaw.indexOf('alarm') >= 0) ? 'alarm' : ((rtRaw === '1' || rtRaw.indexOf('motion') >= 0 || rtRaw.indexOf('event') >= 0) ? 'motion' : 'continuous');
                out.push({
                    id: 'hc-rec-' + ch + '-' + out.length,
                    trackId: trackId,
                    channelNumber: ch,
                    startTime: new Date(sMs).toISOString(),
                    endTime: new Date(eMs).toISOString(),
                    durationSec: Math.max(1, Math.round((eMs - sMs) / 1000)),
                    sizeBytes: Number(rec.size || rec.fileSize || 0) || 0,
                    recordType: rType,
                    clockMode: 'local_z',
                    playbackUri: String(rec.playbackURI || rec.playbackUri || '').trim()
                });
            }
            out.sort(function (a, b) { return Date.parse(a.startTime) - Date.parse(b.startTime); });
            return out;
        }

        function queryStreamingRecords(useV1, allowRefresh, onDone) {
            var curSess = runtimeState.hikConnectSessionId || sessId;
            var curDom = runtimeState.hikConnectApiDomain || apiDom;
            var path = useV1
                ? ('/v3/streaming/records?deviceSerial=' + encodeURIComponent(serial) +
                   '&channelNo=' + encodeURIComponent(String(ch)) +
                   '&startTime=' + encodeURIComponent(startIsoNoZ) +
                   '&stopTime=' + encodeURIComponent(endIsoNoZ) +
                   '&size=100')
                : ('/v3/streaming/v2/records?deviceSerial=' + encodeURIComponent(serial) +
                   '&channelNo=' + encodeURIComponent(String(ch)) +
                   '&startTime=' + encodeURIComponent(startIsoNoZ) +
                   '&stopTime=' + encodeURIComponent(endIsoNoZ) +
                   '&size=100&sortBy=0&requireLabel=0');
            var rxhr = new XMLHttpRequest();
            var rdone = false;
            rxhr.open('GET', 'https://' + curDom + path, true);
            rxhr.timeout = 12000;
            try {
                rxhr.setRequestHeader('sessionId', curSess);
                if (userId) rxhr.setRequestHeader('userId', userId);
                rxhr.setRequestHeader('clientType', '55');
                rxhr.setRequestHeader('clientVersion', '7.0.220.1028');
                rxhr.setRequestHeader('osVersion', '14');
                rxhr.setRequestHeader('netType', 'WIFI');
                rxhr.setRequestHeader('appChannel', 'googlePlay');
                rxhr.setRequestHeader('customno', '1000002');
                rxhr.setRequestHeader('appId', 'HikConnect2022');
                rxhr.setRequestHeader('featureCode', featureCode);
            } catch (e) {}
            rxhr.onreadystatechange = function () {
                if (rxhr.readyState !== 4 || rdone) return;
                rdone = true;
                var j = {};
                try { j = JSON.parse(rxhr.responseText || '{}'); } catch (ep) { j = {}; }
                var meta = (j.meta && typeof j.meta === 'object') ? j.meta : {};
                var mCode = String(meta.code !== undefined ? meta.code : (j.code || rxhr.status || ''));
                if (allowRefresh && (rxhr.status === 401 || mCode === '10002' || mCode === '10003' || mCode === '20002')) {
                    refreshHikConnectSessionDirect(function (refOk) {
                        if (refOk) queryStreamingRecords(useV1, false, onDone);
                        else onDone({ ok: false, code: mCode, error: 'Сессия Hik-Connect истекла — переподключите Облако в настройках.' });
                    });
                    return;
                }
                if (mCode === '2009' && !useV1) {
                    queryStreamingRecords(true, allowRefresh, onDone);
                    return;
                }
                if (rxhr.status >= 200 && rxhr.status < 300 && (mCode === '200' || mCode === '0' || mCode === '')) {
                    var mapped = mapCloudRecords(extractRecordsList(j));
                    if (mapped.length > 0) {
                        onDone({ ok: true, items: mapped, totalMatches: mapped.length, trackIdUsed: trackId, cloudSource: true });
                        return;
                    }
                    if (!useV1) {
                        queryStreamingRecords(true, allowRefresh, onDone);
                        return;
                    }
                    onDone({ ok: true, items: [], totalMatches: 0, trackIdUsed: trackId, cloudSource: true });
                    return;
                }
                if (!useV1) {
                    queryStreamingRecords(true, allowRefresh, onDone);
                    return;
                }
                onDone({ ok: false, code: mCode, error: meta.message || ('HTTP ' + (rxhr.status || 0)) });
            };
            rxhr.ontimeout = function () {
                if (!rdone) {
                    rdone = true;
                    if (!useV1) queryStreamingRecords(true, allowRefresh, onDone);
                    else onDone({ ok: false, error: 'Таймаут запроса облачного архива' });
                }
            };
            rxhr.onerror = function () {
                if (!rdone) {
                    rdone = true;
                    if (!useV1) queryStreamingRecords(true, allowRefresh, onDone);
                    else onDone({ ok: false, error: 'Ошибка сети облачного архива' });
                }
            };
            try { rxhr.send(null); } catch (es) {
                if (!rdone) {
                    rdone = true;
                    onDone({ ok: false, error: 'Не удалось отправить запрос в Hik-Connect' });
                }
            }
        }

        function fetchCloudPage() {
            var curSess = runtimeState.hikConnectSessionId || sessId;
            var curDom = runtimeState.hikConnectApiDomain || apiDom;
            var xmlBody =
                '<?xml version="1.0" encoding="utf-8"?>' +
                '<CMSearchDescription version="2.0" xmlns="http://www.isapi.org/ver20/XMLSchema">' +
                '<searchID>' + generateUuidV4() + '</searchID>' +
                '<trackList><trackID>' + trackId + '</trackID></trackList>' +
                '<timeSpanList><timeSpan><startTime>' + startIsoQuery + '</startTime><endTime>' + endIsoQuery + '</endTime></timeSpan></timeSpanList>' +
                '<maxResults>' + pageSize + '</maxResults>' +
                '<searchResultPostion>' + position + '</searchResultPostion>' +
                '<metadataList><metadataDescriptor>//recordType.meta.std-cgi.com</metadataDescriptor></metadataList>' +
                '</CMSearchDescription>';
            var transData = 'POST /ISAPI/ContentMgmt/search\r\n' + xmlBody;
            var formStr =
                'subSerial=' + encodeURIComponent(serial) +
                '&cmdId=19713' +
                '&transmissionData=' + encodeURIComponent(transData);

            var xhr = new XMLHttpRequest();
            var done = false;
            xhr.open('POST', 'https://' + curDom + '/api/device/isapi', true);
            xhr.timeout = 12000;
            try {
                xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded; charset=UTF-8');
                xhr.setRequestHeader('sessionId', curSess);
                if (userId) xhr.setRequestHeader('userId', userId);
                xhr.setRequestHeader('clientType', '55');
                xhr.setRequestHeader('clientVersion', '7.0.220.1028');
                xhr.setRequestHeader('osVersion', '14');
                xhr.setRequestHeader('netType', 'WIFI');
                xhr.setRequestHeader('appChannel', 'googlePlay');
                xhr.setRequestHeader('customno', '1000002');
                xhr.setRequestHeader('appId', 'HikConnect2022');
                xhr.setRequestHeader('featureCode', featureCode);
            } catch (e) {}

            xhr.onreadystatechange = function () {
                if (xhr.readyState !== 4 || done) return;
                done = true;
                if (xhr.status < 200 || xhr.status >= 300) {
                    if (collected.length > 0) {
                        cb({ ok: true, items: collected, totalMatches: Math.max(totalMatches, collected.length), cloudSource: true });
                    } else {
                        cb({ ok: false, items: [], error: 'Облако Hik-Connect вернуло HTTP ' + (xhr.status || 0) + ' при поиске архива.' });
                    }
                    return;
                }
                var json = {};
                try { json = JSON.parse(xhr.responseText || '{}'); } catch (ep) { json = {}; }
                var xmlText = '';
                if (typeof json.data === 'string') xmlText = json.data;
                else if (typeof json.response === 'string') xmlText = json.response;
                else if (typeof json.transmissionData === 'string') xmlText = json.transmissionData;
                else if (xhr.responseText && xhr.responseText.indexOf('<CMSearchResult') >= 0) xmlText = xhr.responseText;

                if (!xmlText || xmlText.indexOf('<') < 0) {
                    var rc = String((json.meta && json.meta.code) || json.resultCode || '');
                    if (collected.length > 0) {
                        cb({ ok: true, items: collected, totalMatches: Math.max(totalMatches, collected.length), cloudSource: true });
                    } else if (rc && rc !== '0' && rc !== '200') {
                        cb({ ok: false, items: [], error: mapHikConnectClientError(rc, (json.meta && json.meta.message) || json.msg || '') });
                    } else {
                        cb({ ok: true, items: [], totalMatches: 0, cloudSource: true });
                    }
                    return;
                }

                var pageItems = parseHikvisionSearchXml(xmlText, trackId, ch, dayStartMs, 'local_z');
                var meta = parseHikvisionSearchMeta(xmlText);
                if (meta.totalMatches > totalMatches) totalMatches = meta.totalMatches;

                var added = 0;
                for (var pi = 0; pi < pageItems.length; pi++) {
                    var it = pageItems[pi];
                    var uKey = it.playbackUri || (it.startTime + '-' + it.endTime);
                    if (seenUri[uKey]) continue;
                    seenUri[uKey] = true;
                    it.id = 'hc-' + trackId + '-' + collected.length;
                    collected.push(it);
                    added += 1;
                }
                position += pageItems.length;
                pageIdx += 1;

                var hasMore = (
                    added > 0 &&
                    pageItems.length > 0 &&
                    pageIdx < maxPages &&
                    meta.responseStatusStrg !== 'OK' &&
                    meta.responseStatusStrg !== 'NO MATCHES' &&
                    (meta.responseStatusStrg === 'MORE' || pageItems.length >= pageSize)
                );
                if (hasMore) {
                    fetchCloudPage();
                } else {
                    collected.sort(function (a, b) {
                        return Date.parse(a.startTime) - Date.parse(b.startTime);
                    });
                    cb({
                        ok: true,
                        items: collected,
                        totalMatches: Math.max(totalMatches, collected.length),
                        trackIdUsed: trackId,
                        cloudSource: true
                    });
                }
            };
            xhr.ontimeout = function () {
                if (!done) {
                    done = true;
                    cb(collected.length > 0
                        ? { ok: true, items: collected, totalMatches: collected.length, cloudSource: true }
                        : { ok: false, items: [], error: 'Таймаут запроса архива через облако Hik-Connect.' });
                }
            };
            xhr.onerror = function () {
                if (!done) {
                    done = true;
                    cb(collected.length > 0
                        ? { ok: true, items: collected, totalMatches: collected.length, cloudSource: true }
                        : { ok: false, items: [], error: 'Ошибка сети при запросе облачного архива Hik-Connect.' });
                }
            };
            try { xhr.send(formStr); } catch (es) {
                if (!done) {
                    done = true;
                    cb({ ok: false, items: [], error: 'Не удалось отправить запрос архива в Hik-Connect.' });
                }
            }
        }

        queryStreamingRecords(false, true, function (recRes) {
            if (recRes && recRes.ok && recRes.items && recRes.items.length > 0) {
                cb(recRes);
                return;
            }
            fetchCloudPage();
        });
    }

    function queryHikvisionArchive(cam, dateYmd, timeRange, cb) {
        if (typeof timeRange === 'function') {
            cb = timeRange;
            timeRange = null;
        }
        if (!cam) {
            cb({ ok: false, items: [], error: 'Камера не выбрана.' });
            return;
        }
        if (cam.deviceKind === 'cloud') {
            if (cam.cloudKind === 'hikconnect' && cam.cloudSerial) {
                searchHikvisionArchiveCloud(cam, dateYmd, timeRange, cb);
                return;
            }
            cb({
                ok: false,
                items: [],
                error: 'Облачная камера EZVIZ не отдаёт список записей напрямую. Выберите камеру Hik-Connect или локального регистратора Hikvision.'
            });
            return;
        }
        if (shouldUseBridge() && (cam.source === 'bridge' || isValidPrivateIp(cam.ip))) {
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
            if (timeRange && typeof timeRange.startHour === 'number') payload.startHour = timeRange.startHour;
            if (timeRange && typeof timeRange.endHour === 'number') payload.endHour = timeRange.endHour;
            httpJson('POST', getBridgeUrl() + '/api/lampa/hikvision/recordings', payload, 18000, function (res) {
                if ((!res || !res.ok) && cam.isHikConnectCloud && cam.cloudSerial) {
                    searchHikvisionArchiveCloud(cam, dateYmd, timeRange, cb);
                    return;
                }
                cb(res || { ok: false, items: [], error: 'Пустой ответ сервера' });
            }, function (err) {
                if (cam.isHikConnectCloud && cam.cloudSerial) {
                    searchHikvisionArchiveCloud(cam, dateYmd, timeRange, cb);
                    return;
                }
                cb({ ok: false, items: [], error: err });
            });
            return;
        }
        searchHikvisionArchiveDirect(cam, dateYmd, timeRange, function (res) {
            if ((!res || !res.ok) && cam.isHikConnectCloud && cam.cloudSerial) {
                searchHikvisionArchiveCloud(cam, dateYmd, timeRange, cb);
                return;
            }
            cb(res);
        });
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
            /* Prevent Lampa .head / .menu / .navigation-bar from overlapping Fullscreen Multi-Screen and Live Viewer */
            'body.vk-tv-fullscreen .head, body.vk-tv-fullscreen .menu, body.vk-tv-fullscreen .navigation-bar { display: none !important; visibility: hidden !important; opacity: 0 !important; pointer-events: none !important; }' +
            'body.vk-tv-fullscreen .wrap, body.vk-tv-fullscreen .wrap__content, body.vk-tv-fullscreen .activity, body.vk-tv-fullscreen .activity__body { padding: 0 !important; margin: 0 !important; left: 0 !important; top: 0 !important; width: 100% !important; height: 100% !important; max-width: none !important; }' +

            /* Opaque dark control-room backdrop so Lampa posters/background never bleed behind CCTV text */
            '.vk-tv-root { position: relative; z-index: 2; min-height: 100vh; background: #080B10; padding: 1.8em 3.2em 5.5em 3.2em; box-sizing: border-box; width: 100%; color: #E2E8F0; font-variant-numeric: tabular-nums; }' +
            '.vk-tv-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 1em; padding: 1em 1.25em; background: #0F141D; border: 1px solid #1F2A3C; border-radius: 0.6em; margin-bottom: 1.3em; }' +
            '.vk-tv-title-group { display: flex; flex-direction: column; gap: 0.25em; }' +
            '.vk-tv-title { font-size: 1.65em; font-weight: 700; color: #FFFFFF; letter-spacing: -0.01em; }' +
            '.vk-tv-subtitle { font-size: 0.9em; color: #8B9BB4; }' +
            '.vk-tv-toolbar { display: flex; flex-wrap: wrap; gap: 0.6em; align-items: center; }' +
            '.vk-tv-btn { display: inline-flex; align-items: center; gap: 0.55em; padding: 0.65em 1.1em; background: #151C28; border: 1px solid #263449; border-radius: 0.45em; color: #E2E8F0; font-size: 0.94em; font-weight: 600; cursor: pointer; transition: transform 0.14s ease, background 0.14s ease, border-color 0.14s ease; white-space: nowrap; }' +
            '.vk-tv-btn.vk-primary { background: #2563EB; border-color: #3B82F6; color: #FFFFFF; }' +
            '.vk-tv-btn.vk-active { background: #1E3A8A; border-color: #60A5FA; color: #FFFFFF; }' +
            '.vk-tv-btn.vk-danger { background: #2A1215; border-color: #7F1D1D; color: #FCA5A5; }' +
            '.vk-tv-btn.focus, .vk-tv-btn:hover { background: #FFFFFF; color: #080B10; border-color: #FFFFFF; transform: scale(1.03); }' +

            '.vk-tv-grid { display: flex; flex-wrap: wrap; margin: 0; width: 100%; box-sizing: border-box; }' +
            '.vk-tv-col-2 { width: 50%; padding: 0.5em; box-sizing: border-box; flex: 0 0 50%; max-width: 50%; min-width: 0; }' +
            '.vk-tv-col-3 { width: 33.3333%; padding: 0.5em; box-sizing: border-box; flex: 0 0 33.3333%; max-width: 33.3333%; min-width: 0; }' +
            '.vk-tv-col-4 { width: 25%; padding: 0.5em; box-sizing: border-box; flex: 0 0 25%; max-width: 25%; min-width: 0; }' +

            '.vk-tv-card { position: relative; background: #0F141D; border: 2px solid #1F2A3C; border-radius: 0.5em; overflow: hidden; cursor: pointer; box-sizing: border-box; transition: border-color 0.14s ease, box-shadow 0.14s ease; }' +
            '.vk-tv-card.focus, .vk-tv-card:hover { border-color: #FFFFFF; box-shadow: inset 0 0 0 2px #FFFFFF, 0 0 0 2px #2563EB; z-index: 5; }' +
            '.vk-tv-thumb { position: relative; width: 100%; padding-top: 56.25%; height: 0; background: #080B10; overflow: hidden; }' +
            '.vk-tv-thumb img { position: absolute; top: 0; left: 0; width: 100%; height: 100%; object-fit: fill; display: block; }' +
            '.vk-tv-thumb-placeholder { position: absolute; top: 0; right: 0; bottom: 0; left: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.4em; color: #64748B; font-size: 0.9em; padding: 0.6em; text-align: center; z-index: 1; box-sizing: border-box; }' +
            '.vk-tv-thumb-osd { position: absolute; left: 0; right: 0; bottom: 0; padding: 1.4em 0.8em 0.55em; background: linear-gradient(to top, rgba(8,11,16,0.92), rgba(8,11,16,0)); display: flex; justify-content: space-between; align-items: flex-end; font-size: 0.82em; color: #CBD5E1; z-index: 3; pointer-events: none; box-sizing: border-box; }' +
            '.vk-tv-thumb-live { position: absolute; top: 0.45em; left: 0.55em; padding: 0.16em 0.48em; background: rgba(5,8,13,0.78); border: 1px solid rgba(74,222,128,0.35); border-radius: 0.3em; font-size: 0.72em; font-weight: 700; color: #4ADE80; z-index: 4; pointer-events: none; }' +
            '.vk-tv-card-body { padding: 0.8em 0.95em; display: flex; flex-direction: column; gap: 0.25em; box-sizing: border-box; }' +
            '.vk-tv-card-title { font-size: 1.05em; font-weight: 600; color: #FFFFFF; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }' +
            '.vk-tv-card-meta { font-size: 0.84em; color: #8B9BB4; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }' +
            '.vk-tv-status-ok { color: #4ADE80; font-weight: 600; }' +
            '.vk-tv-status-warn { color: #F59E0B; font-weight: 600; }' +
            '.vk-tv-status-err { color: #F87171; font-weight: 600; }' +

            '.vk-tv-empty { background: #0F141D; border: 1px solid #1F2A3C; border-radius: 0.6em; padding: 2.4em 2em; text-align: center; max-width: 48em; margin: 1.8em auto; }' +
            '.vk-tv-empty h2 { font-size: 1.45em; font-weight: 700; color: #FFFFFF; margin: 0 0 0.5em; }' +
            '.vk-tv-empty p { font-size: 0.98em; color: #94A3B8; line-height: 1.5; margin: 0 0 1.4em; }' +
            '.vk-tv-empty-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.75em; }' +

            '.vk-tv-timeline-box { background: #0F141D; border: 1px solid #1F2A3C; border-radius: 0.55em; padding: 0.95em 1.2em; margin-bottom: 1.15em; }' +
            '.vk-tv-timeline-bar { position: relative; height: 2.5em; background: #070B12; border: 2px solid #263449; border-radius: 0.4em; overflow: hidden; margin: 0.55em 0 0.35em; cursor: pointer; box-sizing: border-box; transition: border-color 0.14s ease, box-shadow 0.14s ease; }' +
            '.vk-tv-timeline-bar.focus, .vk-tv-timeline-bar:hover { border-color: #FFFFFF; box-shadow: 0 0 0 2px rgba(59,130,246,0.6); }' +
            '.vk-tv-timeline-seg { position: absolute; top: 0; bottom: 0; background: #2563EB; min-width: 2px; pointer-events: none; }' +
            '.vk-tv-timeline-seg.vk-motion { background: #D97706; }' +
            '.vk-tv-timeline-seg.vk-alarm { background: #DC2626; }' +
            '.vk-tl-cursor { position: absolute; top: 0; bottom: 0; width: 4px; background: #FACC15; box-shadow: 0 0 10px rgba(250,204,21,1); z-index: 5; pointer-events: none; }' +
            '.vk-tl-cursor-cap { position: absolute; top: 0; left: -5px; width: 13px; height: 7px; background: #FACC15; border-radius: 0 0 3px 3px; }' +
            '.vk-tl-meta { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.6em; font-size: 0.9em; color: #CBD5E1; }' +
            '.vk-tl-time-badge { display: inline-block; padding: 0.14em 0.55em; background: #1E293B; border: 1px solid #FACC15; border-radius: 0.32em; color: #FDE047; font-weight: 700; font-variant-numeric: tabular-nums; }' +
            '.vk-tl-zoom-badge { display: inline-block; padding: 0.14em 0.55em; background: #13203A; border: 1px solid #3B82F6; border-radius: 0.32em; color: #93C5FD; font-weight: 700; font-size: 0.88em; }' +
            '.vk-tl-hint { font-size: 0.8em; color: #94A3B8; margin-top: 0.35em; }' +
            '.vk-tl-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 0.45em; margin-top: 0.6em; }' +
            '.vk-tl-controls .vk-tv-btn { padding: 0.42em 0.85em; font-size: 0.86em; }' +
            '.vk-tv-timeline-hours { display: flex; justify-content: space-between; font-size: 0.78em; color: #94A3B8; font-variant-numeric: tabular-nums; }' +

            /* Fullscreen Archive Player with bottom zoomable timeline & playback speed */
            '.vk-arch-wrap { position: fixed; top: 0; right: 0; bottom: 0; left: 0; background: #000000; z-index: 60; display: flex; flex-direction: column; color: #E2E8F0; overflow: hidden; }' +
            '.vk-arch-top { display: flex; align-items: center; justify-content: space-between; gap: 1em; padding: 0.65em 2.2em; background: rgba(7,11,18,0.9); border-bottom: 1px solid #1F2A3C; flex-shrink: 0; }' +
            '.vk-arch-title { font-size: 1.18em; font-weight: 700; color: #FFFFFF; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }' +
            '.vk-arch-status { font-size: 0.88em; color: #93C5FD; font-variant-numeric: tabular-nums; white-space: nowrap; }' +
            '.vk-arch-stage { flex: 1; min-height: 0; position: relative; background: #000000; display: flex; align-items: center; justify-content: center; overflow: hidden; }' +
            '.vk-arch-video { width: 100%; height: 100%; object-fit: fill; background: #000000; display: block; flex-shrink: 0; }' +
            '.vk-arch-hud { background: rgba(8,12,20,0.94); border-top: 1px solid #1F2A3C; padding: 0.65em 2.2em 0.85em; flex-shrink: 0; }' +
            '.vk-arch-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 0.45em; margin-top: 0.55em; }' +
            '.vk-arch-bar .vk-tv-btn { padding: 0.44em 0.88em; font-size: 0.86em; }' +

            '.vk-tv-list { display: flex; flex-direction: column; gap: 0.55em; }' +
            '.vk-tv-row { display: flex; align-items: center; justify-content: space-between; gap: 1em; padding: 0.85em 1.15em; background: #0F141D; border: 1px solid #1F2A3C; border-radius: 0.5em; cursor: pointer; box-sizing: border-box; transition: border-color 0.14s ease, background 0.14s ease; }' +
            '.vk-tv-row.focus, .vk-tv-row:hover { background: #1B2942; border-color: #FFFFFF; box-shadow: inset 0 0 0 1px #FFFFFF; }' +
            '.vk-tv-row-main { display: flex; flex-direction: column; gap: 0.22em; min-width: 0; flex: 1 1 auto; }' +
            '.vk-tv-row-title { font-size: 1.02em; font-weight: 600; color: #FFFFFF; }' +
            '.vk-tv-row-sub { font-size: 0.85em; color: #CBD5E1; line-height: 1.3; word-break: break-word; }' +
            '.vk-tv-row-right { font-size: 0.88em; color: #E2E8F0; font-weight: 600; white-space: nowrap; flex-shrink: 0; max-width: 42%; overflow: hidden; text-overflow: ellipsis; text-align: right; }' +

            '.vk-tv-section-label { font-size: 0.92em; font-weight: 600; color: #94A3B8; margin: 1.2em 0 0.6em; }' +
            '.vk-tv-notice { background: #151C28; border: 1px solid #263449; border-radius: 0.5em; padding: 0.9em 1.15em; margin-bottom: 1.1em; color: #CBD5E1; font-size: 0.92em; line-height: 1.45; }' +
            '.vk-tv-backtop-wrap { display: flex; justify-content: center; margin-top: 1.6em; }' +
            '.vk-tv-scrollbar { position: fixed; top: 5.5em; right: 0.8em; bottom: 2.5em; width: 6px; background: rgba(31,42,60,0.75); border-radius: 4px; z-index: 40; pointer-events: none; display: none; }' +
            '.vk-tv-scrollbar-thumb { position: absolute; left: 0; right: 0; top: 0; height: 24%; background: #3B82F6; border-radius: 4px; transition: top 0.16s ease, height 0.16s ease; }' +

            /* Dedicated non-overlapping Full-Viewport Multi-Screen Wall (WebOS 4 / Tizen 4 / Android TV safe) */
            '.vk-multi-wall { position: fixed; top: 0; right: 0; bottom: 0; left: 0; background: #05080D; z-index: 50; display: flex; flex-direction: column; padding: 0.7em 1.8em 0.85em 1.8em; box-sizing: border-box; color: #E2E8F0; overflow: hidden; }' +
            '.vk-multi-top { display: flex; flex-wrap: nowrap; align-items: center; justify-content: space-between; gap: 0.8em; padding-bottom: 0.55em; flex-shrink: 0; }' +
            '.vk-multi-title-wrap { min-width: 0; overflow: hidden; }' +
            '.vk-multi-title { font-size: 1.25em; font-weight: 700; color: #FFFFFF; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }' +
            '.vk-multi-sub { font-size: 0.82em; color: #94A3B8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }' +
            '.vk-multi-stage { flex: 1; min-height: 0; position: relative; overflow: hidden; width: 100%; }' +
            '.vk-multi-table { width: 100%; height: 100%; border-collapse: separate; border-spacing: 6px; table-layout: fixed; margin: 0; }' +
            '.vk-multi-td { padding: 0; margin: 0; vertical-align: top; overflow: hidden; }' +
            '.vk-multi-cell { position: relative; width: 100%; height: 100%; background: #0A0F17; border: 2px solid #1F2A3C; border-radius: 6px; overflow: hidden; box-sizing: border-box; cursor: pointer; }' +
            '.vk-multi-cell.focus, .vk-multi-cell:hover { border-color: #FFFFFF; box-shadow: inset 0 0 0 2px #FFFFFF, inset 0 0 0 4px #2563EB; }' +
            '.vk-multi-img { position: absolute; top: 0; left: 0; width: 100%; height: 100%; display: block; opacity: 0; pointer-events: none; background: #000000; object-fit: fill; }' +
            '.vk-multi-img.vk-show { opacity: 1; z-index: 2; }' +
            '.vk-multi-cell.vk-fit-contain .vk-multi-img { object-fit: contain; }' +
            '.vk-multi-ph { position: absolute; top: 0; right: 0; bottom: 0; left: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.3em; color: #94A3B8; font-size: 0.88em; padding: 0.5em; text-align: center; z-index: 1; box-sizing: border-box; background: #0A0F17; }' +
            '.vk-multi-osd-top { position: absolute; top: 0; left: 0; right: 0; padding: 0.35em 0.55em; background: linear-gradient(to bottom, rgba(5,8,13,0.82), rgba(5,8,13,0)); display: flex; justify-content: space-between; align-items: center; font-size: 0.78em; font-weight: 600; color: #F1F5F9; z-index: 4; pointer-events: none; box-sizing: border-box; }' +
            '.vk-multi-osd-bot { position: absolute; bottom: 0; left: 0; right: 0; padding: 0.45em 0.55em 0.32em; background: linear-gradient(to top, rgba(5,8,13,0.88), rgba(5,8,13,0)); display: flex; justify-content: space-between; align-items: center; font-size: 0.76em; color: #CBD5E1; z-index: 4; pointer-events: none; box-sizing: border-box; font-variant-numeric: tabular-nums; }' +
            '.vk-multi-dot-ok { color: #4ADE80; }' +
            '.vk-multi-dot-wait { color: #FBBF24; }' +
            '.vk-multi-dot-err { color: #F87171; }' +
            '.vk-multi-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 0.45em; padding-top: 0.6em; flex-shrink: 0; }' +
            '.vk-multi-bar .vk-tv-btn { padding: 0.48em 0.9em; font-size: 0.86em; }' +

            '.vk-live-wrap { position: fixed; top: 0; right: 0; bottom: 0; left: 0; background: #000000; z-index: 55; display: flex; flex-direction: column; padding: 1.1em 2.8em 1.3em 2.8em; box-sizing: border-box; color: #E2E8F0; }' +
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

        var modalOpen = false;
        var wrap = $('<div class="vk-tv-list" style="padding:0.4em 0;"></div>');

        function populateModal(restoreFocusIdx) {
            wrap.empty();
            var rowCount = 0;

            function addField(label, valueText, onClick, subText, rowStyle) {
                var myIdx = rowCount;
                rowCount += 1;
                var row = $(
                    '<div class="vk-tv-row selector"' + (rowStyle ? (' style="' + rowStyle + '"') : '') + '>' +
                        '<div class="vk-tv-row-main">' +
                            '<div class="vk-tv-row-title">' + escHtml(label) + '</div>' +
                            (subText ? '<div class="vk-tv-row-sub">' + escHtml(subText) + '</div>' : '') +
                        '</div>' +
                        '<div class="vk-tv-row-right">' + escHtml(valueText) + '</div>' +
                    '</div>'
                );
                var rightNode = row.find('.vk-tv-row-right')[0];
                var subNode = row.find('.vk-tv-row-sub')[0] || null;
                var titleNode = row.find('.vk-tv-row-title')[0] || null;
                row.on('hover:enter', function () {
                    onClick(row, rightNode, subNode, myIdx, titleNode);
                });
                wrap.append(row);
                return row;
            }

            var kindLabel = dev.deviceKind === 'cloud'
                ? 'Облако EZVIZ Open Platform'
                : (dev.deviceKind === 'camera'
                    ? 'Отдельная IP-камера (IP или DDNS)'
                    : 'Видеорегистратор Hikvision (IP или DDNS)');

            addField('Тип подключения', kindLabel, function (_r, _right, _sub, myIdx) {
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
                populateModal(myIdx);
            });

            addField('Название', dev.name, function (_r, _right, _sub, myIdx) {
                modalOpen = false;
                openModalInput({ title: 'Название устройства', value: dev.name, free: true, nosave: true }, function (v) {
                    if (v && String(v).trim()) dev.name = String(v).trim();
                }, function () { openOrRefresh(myIdx); });
            });

            if (dev.deviceKind === 'cloud') {
                var regionOrder = ['sg', 'eu', 'ru', 'global', 'us', 'cn'];
                addField('Регион облака', getCloudRegionLabel(dev.cloudRegion), function (_r, rightNode) {
                    var idx = regionOrder.indexOf(dev.cloudRegion);
                    dev.cloudRegion = regionOrder[(idx + 1) % regionOrder.length];
                    if (rightNode) rightNode.textContent = getCloudRegionLabel(dev.cloudRegion);
                }, 'Должен совпадать с регионом вашего аккаунта');

                addField('Серийный номер (Serial)', dev.cloudSerial || 'Не указан', function (_r, _right, _sub, myIdx) {
                    modalOpen = false;
                    openModalInput({ title: 'Серийный номер DVR (9 символов, напр. C12345678)', value: dev.cloudSerial, free: true, nosave: true }, function (v) {
                        if (v !== undefined && v !== null) dev.cloudSerial = String(v).trim().toUpperCase();
                    }, function () { openOrRefresh(myIdx); });
                });

                addField('Код подтверждения (Verification Code)', dev.cloudVerifyCode ? '•••••• (задан)' : 'Не задан', function (_r, _right, _sub, myIdx) {
                    modalOpen = false;
                    openModalInput({ title: '6-значный код шифрования потока с наклейки DVR', value: dev.cloudVerifyCode, free: true, nosave: true }, function (v) {
                        if (v !== undefined && v !== null) dev.cloudVerifyCode = String(v).trim();
                    }, function () { openOrRefresh(myIdx); });
                }, 'Нужен если на регистраторе включено шифрование потока');

                addField('AppKey (EZVIZ Open Platform)', dev.cloudAppKey ? (String(dev.cloudAppKey).slice(0, 6) + '…') : 'Не задан', function (_r, _right, _sub, myIdx) {
                    modalOpen = false;
                    openModalInput({ title: 'AppKey из кабинета EZVIZ Open Platform', value: dev.cloudAppKey, free: true, nosave: true }, function (v) {
                        if (v !== undefined && v !== null) dev.cloudAppKey = String(v).trim();
                    }, function () { openOrRefresh(myIdx); });
                });

                addField('AppSecret (EZVIZ Open Platform)', dev.cloudAppSecret ? '•••••• (задан)' : 'Не задан', function (_r, _right, _sub, myIdx) {
                    modalOpen = false;
                    openModalInput({ title: 'AppSecret из кабинета EZVIZ Open Platform', value: dev.cloudAppSecret, free: true, nosave: true }, function (v) {
                        if (v !== undefined && v !== null) dev.cloudAppSecret = String(v).trim();
                    }, function () { openOrRefresh(myIdx); });
                });

                addField('Access Token (вместо AppKey/Secret)', dev.cloudAccessToken ? '•••••• (задан)' : 'Авто по AppKey', function (_r, _right, _sub, myIdx) {
                    modalOpen = false;
                    openModalInput({ title: 'Готовый Access Token (опционально)', value: dev.cloudAccessToken, free: true, nosave: true }, function (v) {
                        if (v !== undefined && v !== null) dev.cloudAccessToken = String(v).trim();
                    }, function () { openOrRefresh(myIdx); });
                });

                addField('Количество каналов', String(dev.channelCount) + ' кан.', function (_r, rightNode) {
                    var choices = [4, 8, 16, 32, 1, 2];
                    var idx = choices.indexOf(dev.channelCount);
                    dev.channelCount = choices[(idx + 1) % choices.length];
                    if (rightNode) rightNode.textContent = String(dev.channelCount) + ' кан.';
                });

                addField('Справка по облаку', 'Открыть', function () {
                    modalOpen = false;
                    Lampa.Modal.close();
                    openCloudHelpModal();
                });

                addField('Проверить облако (получить HLS для канала 1)', 'Тест', function (_r, rightNode) {
                    if (!dev.cloudSerial || dev.cloudSerial.length < 5) {
                        notify('Введите серийный номер регистратора (9 символов)');
                        return;
                    }
                    if (!dev.cloudAccessToken && (!dev.cloudAppKey || !dev.cloudAppSecret)) {
                        notify('Для входа без AppKey откройте «Облако Hik-Connect» на главном экране');
                        return;
                    }
                    if (rightNode) rightNode.textContent = 'Тест...';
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
                            if (rightNode) rightNode.textContent = 'Готово ✓';
                            notify('Облако подключено! Поток HLS готов');
                        } else {
                            if (rightNode) rightNode.textContent = 'Ошибка';
                            notify('Ошибка облака: ' + (res && res.error ? res.error : 'нет ответа'));
                        }
                    });
                }, 'Проверка серийного номера, кода шифрования и ключей API');

                addField('Сохранить облачный DVR и открыть камеры', 'Готово', function () {
                    if (!dev.cloudSerial || dev.cloudSerial.length < 5) {
                        notify('Введите серийный номер регистратора');
                        return;
                    }
                    dev.ip = 'cloud:' + dev.cloudSerial;
                    dev.model = 'Hikvision Cloud (' + getCloudRegionLabel(dev.cloudRegion) + ')';
                    upsertLocalDevice(dev);
                    modalOpen = false;
                    Lampa.Modal.close();
                    notify('Облако сохранено: ' + dev.name);
                    if (onSaved) onSaved(dev, 'saved');
                }, '', 'background:#2563EB;border-color:#3B82F6;');
            } else {
                addField('IP-адрес или домен (Hik-Connect DDNS)', dev.ip, function (_r, _right, _sub, myIdx) {
                    modalOpen = false;
                    openModalInput({ title: 'Локальный IP, внешний IP или домен DDNS', value: dev.ip, free: true, nosave: true }, function (v) {
                        if (v && String(v).trim()) dev.ip = String(v).trim();
                    }, function () { openOrRefresh(myIdx); });
                }, 'Напр. 192.168.1.64 или myhome.hik-connect.com');

                var httpPortTitleNode = null;
                var httpPortRightNode = null;

                addField('Протокол подключения', dev.useHttps ? 'HTTPS (защищённый)' : 'HTTP (стандартный)', function (_r, rightNode) {
                    dev.useHttps = !dev.useHttps;
                    if (dev.useHttps && dev.httpPort === 80) dev.httpPort = 443;
                    else if (!dev.useHttps && dev.httpPort === 443) dev.httpPort = 80;
                    if (rightNode) rightNode.textContent = dev.useHttps ? 'HTTPS (защищённый)' : 'HTTP (стандартный)';
                    if (httpPortTitleNode) httpPortTitleNode.textContent = (dev.useHttps ? 'HTTPS' : 'HTTP') + '-порт (ISAPI / фотопоток)';
                    if (httpPortRightNode) httpPortRightNode.textContent = String(dev.httpPort);
                }, 'Включите HTTPS для удалённого DDNS / проброса порта 443');

                addField('Логин', dev.username, function (_r, _right, _sub, myIdx) {
                    modalOpen = false;
                    openModalInput({ title: 'Логин Hikvision (обычно admin)', value: dev.username, free: true, nosave: true }, function (v) {
                        if (v !== undefined && v !== null) dev.username = String(v).trim();
                    }, function () { openOrRefresh(myIdx); });
                });

                addField('Пароль', dev.password ? '•••••• (задан)' : 'Не задан', function (_r, _right, _sub, myIdx) {
                    modalOpen = false;
                    openModalInput({ title: 'Пароль устройства', value: dev.password, free: true, nosave: true }, function (v) {
                        if (v !== undefined && v !== null) dev.password = String(v);
                    }, function () { openOrRefresh(myIdx); });
                });

                if (dev.deviceKind === 'dvr') {
                    addField('Количество каналов', String(dev.channelCount) + ' кан.', function (_r, rightNode) {
                        var choices = [4, 8, 16, 32, 1, 2];
                        var idx = choices.indexOf(dev.channelCount);
                        dev.channelCount = choices[(idx + 1) % choices.length];
                        if (rightNode) rightNode.textContent = String(dev.channelCount) + ' кан.';
                    });
                }

                var portRow = addField((dev.useHttps ? 'HTTPS' : 'HTTP') + '-порт (ISAPI / фотопоток)', String(dev.httpPort), function (_r, _right, _sub, myIdx) {
                    modalOpen = false;
                    openModalInput({ title: 'Порт Hikvision (80, 8080 или 443 для HTTPS)', value: String(dev.httpPort), free: true, nosave: true }, function (v) {
                        var p = parseInt(v, 10);
                        if (p > 0 && p <= 65535) dev.httpPort = p;
                    }, function () { openOrRefresh(myIdx); });
                });
                httpPortTitleNode = portRow.find('.vk-tv-row-title')[0] || null;
                httpPortRightNode = portRow.find('.vk-tv-row-right')[0] || null;

                addField('RTSP-порт (для плеера RTSP)', String(dev.rtspPort), function (_r, _right, _sub, myIdx) {
                    modalOpen = false;
                    openModalInput({ title: 'RTSP порт Hikvision (обычно 554)', value: String(dev.rtspPort), free: true, nosave: true }, function (v) {
                        var p = parseInt(v, 10);
                        if (p > 0 && p <= 65535) dev.rtspPort = p;
                    }, function () { openOrRefresh(myIdx); });
                });

                addField('Проверить пароль и автоопределить каналы (ISAPI)', 'Проверить', function (_r, rightNode, subNode, myIdx) {
                    if (!isValidHostOrIp(dev.ip)) {
                        notify('Введите корректный IP-адрес или домен (например 192.168.1.64 или home.ddns.net)');
                        return;
                    }
                    if (rightNode) rightNode.textContent = 'Опрос...';
                    notify('Опрос Hikvision ISAPI ' + dev.ip + '...');
                    var onInfo = function (info) {
                        if (info && info.ok) {
                            dev.model = info.model || dev.model;
                            if (info.deviceName) dev.name = info.deviceName;
                            dev.channelCount = info.channelCount || dev.channelCount;
                            dev.deviceKind = dev.channelCount > 1 ? 'dvr' : 'camera';
                            if (info.channels && Object.prototype.toString.call(info.channels) === '[object Array]') {
                                dev.channelNames = [];
                                for (var k = 0; k < info.channels.length; k++) {
                                    dev.channelNames.push(info.channels[k].name || ('Канал ' + pad2(k + 1)));
                                }
                            } else if (info.channelNames && info.channelNames.length) {
                                dev.channelNames = info.channelNames;
                            }
                            notify('Подключено: ' + dev.model + ' (' + dev.channelCount + ' кан.)');
                            populateModal(myIdx);
                        } else {
                            if (rightNode) rightNode.textContent = 'Проверить';
                            var em = (info && info.error) ? info.error : 'нет ответа (можно сохранить и открыть камеру)';
                            if (subNode) subNode.textContent = em;
                            notify('Проверка ISAPI: ' + em);
                        }
                    };
                    if (shouldUseBridge() && isValidPrivateIp(dev.ip) && !dev.useHttps) {
                        httpJson('POST', getBridgeUrl() + '/api/lampa/hikvision/inspect', {
                            ip: dev.ip,
                            httpPort: dev.httpPort,
                            rtspPort: dev.rtspPort,
                            username: dev.username,
                            password: dev.password
                        }, 7000, onInfo, function (err) {
                            if (rightNode) rightNode.textContent = 'Проверить';
                            notify('Ошибка проверки: ' + err);
                        });
                    } else {
                        inspectHikvisionDirect(dev, onInfo);
                    }
                }, 'Опросить Hikvision напрямую (HTTP Digest) или через шлюз');

                addField('Сохранить и открыть камеры', 'Готово', function () {
                    if (!isValidHostOrIp(dev.ip)) {
                        notify('Укажите корректный IP-адрес или домен DDNS');
                        return;
                    }
                    upsertLocalDevice(dev);
                    modalOpen = false;
                    Lampa.Modal.close();
                    notify('Сохранено: ' + dev.name);
                    if (onSaved) onSaved(dev, 'saved');
                }, '', 'background:#2563EB;border-color:#3B82F6;');
            }

            if (isExistingSaved) {
                addField('Удалить устройство', 'Удалить', function () {
                    removeLocalDevice(dev.id);
                    modalOpen = false;
                    Lampa.Modal.close();
                    notify('Устройство удалено');
                    if (onSaved) onSaved(null, 'deleted');
                }, '', 'background:#2A1215;border-color:#7F1D1D;');
            }

            if (modalOpen) {
                try {
                    if (window.Lampa && Lampa.Controller && typeof Lampa.Controller.collectionSet === 'function') {
                        Lampa.Controller.collectionSet(wrap);
                    }
                } catch (e) {}
                if (restoreFocusIdx !== undefined && restoreFocusIdx !== null) {
                    focusModalRowAt(wrap, restoreFocusIdx);
                }
            }
        }

        function openOrRefresh(focusIdx) {
            populateModal(focusIdx);
            if (!modalOpen) {
                modalOpen = true;
                Lampa.Modal.open({
                    title: isExistingSaved ? 'Настройка устройства' : 'Добавить Hikvision (LAN / DDNS)',
                    html: wrap,
                    size: 'medium',
                    onBack: function () {
                        modalOpen = false;
                        Lampa.Modal.close();
                        Lampa.Controller.toggle('content');
                    }
                });
                if (focusIdx !== undefined && focusIdx !== null && focusIdx > 0) {
                    focusModalRowAt(wrap, focusIdx);
                }
            }
        }

        function renderModal() {
            openOrRefresh(0);
        }

        openOrRefresh(0);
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
            if (aspectMode === 'fill') {
                boxEl.className = 'vk-live-frame-box';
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
            var candidates = [
                { url: buildHikvisionMjpegUrl(cam, quality, true), q: quality },
                { url: buildHikvisionMjpegUrl(cam, 'sub', true), q: 'sub' },
                { url: buildHikvisionMjpegUrl(cam, quality, false), q: quality },
                { url: buildHikvisionMjpegUrl(cam, 'sub', false), q: 'sub' }
            ];
            var layers = root.find('.vk-live-layer');
            var img = layers[0];
            if (!img) return;
            var cv = root.find('.vk-live-canvas')[0];
            if (cv) cv.style.display = 'none';

            function tryIdx(i) {
                if (destroyed || myToken !== runningToken) return;
                if (i >= candidates.length) {
                    if (onFail) onFail();
                    return;
                }
                var cand = candidates[i];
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
                    activeProtocolLabel = 'MJPEG (' + (cand.q === 'sub' ? 'SD' : 'HD') + ')';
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
                img.src = cand.url;
            }
            tryIdx(0);
        }

        function startDigestMjpegStream(cam, myToken, onFail) {
            if (typeof fetch !== 'function' || typeof Uint8Array !== 'function' || !window.URL || typeof window.URL.createObjectURL !== 'function') {
                if (onFail) onFail();
                return;
            }
            var ch = cam.channelNumber || 1;
            var httpPort = cam.httpPort || (cam.useHttps ? 443 : 80);
            var scheme = getCamHttpScheme(cam);
            var user = cam.username || 'admin';
            var pass = cam.password || '';
            var cacheKey = cam.ip + ':' + httpPort + ':' + user;
            var reqPaths = quality === 'sub'
                ? ['/ISAPI/Streaming/channels/' + ch + '02/httpPreview']
                : ['/ISAPI/Streaming/channels/' + ch + '01/httpPreview', '/ISAPI/Streaming/channels/' + ch + '02/httpPreview'];

            var aborted = false;
            var activeCtrl = null;
            var activeReader = null;
            var firstFrameTimer = null;
            var gotAnyFrame = false;

            function cleanupMjpeg() {
                aborted = true;
                if (firstFrameTimer) { clearTimeout(firstFrameTimer); firstFrameTimer = null; }
                if (activeReader) {
                    try { activeReader.cancel(); } catch (e0) {}
                    activeReader = null;
                }
                if (activeCtrl) {
                    try { activeCtrl.abort(); } catch (e1) {}
                    activeCtrl = null;
                }
            }
            activeCancel = cleanupMjpeg;

            function concatU8(a, b) {
                if (!a || !a.length) return b;
                var out = new Uint8Array(a.length + b.length);
                out.set(a, 0);
                out.set(b, a.length);
                return out;
            }

            function findJpegMarker(buf, b0, b1, fromIdx) {
                var end = buf.length - 1;
                for (var idx = fromIdx || 0; idx < end; idx++) {
                    if (buf[idx] === b0 && buf[idx + 1] === b1) return idx;
                }
                return -1;
            }

            function tryPath(pIdx) {
                if (aborted || destroyed || myToken !== runningToken) return;
                if (pIdx >= reqPaths.length) {
                    cleanupMjpeg();
                    activeCancel = null;
                    if (onFail) onFail();
                    return;
                }
                var reqPath = reqPaths[pIdx];
                var streamQual = reqPath.indexOf('02/httpPreview') >= 0 ? 'sub' : 'main';
                var fullUrl = scheme + '://' + cam.ip + ':' + httpPort + reqPath;

                function openFetch(authHdr, attempt) {
                    if (aborted || destroyed || myToken !== runningToken) return;
                    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
                    activeCtrl = ctrl;
                    var hdrs = {};
                    if (authHdr) hdrs.Authorization = authHdr;

                    if (firstFrameTimer) clearTimeout(firstFrameTimer);
                    firstFrameTimer = setTimeout(function () {
                        if (!gotAnyFrame && !aborted && !destroyed && myToken === runningToken) {
                            if (activeReader) { try { activeReader.cancel(); } catch (et0) {} activeReader = null; }
                            if (activeCtrl) { try { activeCtrl.abort(); } catch (et1) {} activeCtrl = null; }
                            tryPath(pIdx + 1);
                        }
                    }, 2800);

                    fetch(fullUrl, {
                        method: 'GET',
                        headers: hdrs,
                        cache: 'no-store',
                        signal: ctrl ? ctrl.signal : undefined
                    }).then(function (resp) {
                        if (aborted || destroyed || myToken !== runningToken) return;
                        if (resp.status === 401 && attempt < 2) {
                            var wwwAuth = resp.headers && resp.headers.get ? (resp.headers.get('WWW-Authenticate') || '') : '';
                            var parsed = parseDigestHeader(wwwAuth);
                            if (parsed) {
                                parsed.nc = 0;
                                runtimeState.digestChallenges[cacheKey] = parsed;
                                openFetch(buildDigestAuthHeader('GET', reqPath, user, pass, parsed), attempt + 1);
                                return;
                            }
                            if (!authHdr || authHdr.indexOf('Basic') !== 0) {
                                var bHdr = buildBasicAuthHeader(user, pass);
                                if (bHdr) {
                                    openFetch(bHdr, attempt + 1);
                                    return;
                                }
                            }
                        }
                        if (!resp.ok || !resp.body || typeof resp.body.getReader !== 'function') {
                            if (firstFrameTimer) { clearTimeout(firstFrameTimer); firstFrameTimer = null; }
                            tryPath(pIdx + 1);
                            return;
                        }

                        var reader = resp.body.getReader();
                        activeReader = reader;
                        var carry = new Uint8Array(0);
                        var painting = false;
                        var pendingBlob = null;

                        function paintBlob(blob, byteLen) {
                            if (aborted || destroyed || myToken !== runningToken) return;
                            painting = true;
                            var bUrl = window.URL.createObjectURL(blob);
                            activeProtocolLabel = 'Поток MJPEG (' + (streamQual === 'sub' ? 'SD' : 'HD') + ')';
                            commitFrameIntoDoubleBuffer(cam, myToken, {
                                ok: true,
                                url: bUrl,
                                isBlob: true,
                                byteSize: byteLen,
                                quality: streamQual
                            }, function () {
                                painting = false;
                                if (pendingBlob && !aborted && !destroyed && myToken === runningToken) {
                                    var nextObj = pendingBlob;
                                    pendingBlob = null;
                                    paintBlob(nextObj.blob, nextObj.len);
                                }
                            }, true);
                        }

                        function pump() {
                            if (aborted || destroyed || myToken !== runningToken) return;
                            reader.read().then(function (chunkRes) {
                                if (aborted || destroyed || myToken !== runningToken) return;
                                if (chunkRes.done) {
                                    if (!gotAnyFrame) tryPath(pIdx + 1);
                                    else startCurrentCamera();
                                    return;
                                }
                                if (chunkRes.value && chunkRes.value.length) {
                                    carry = concatU8(carry, chunkRes.value);
                                    if (carry.length > 3 * 1024 * 1024) {
                                        carry = new Uint8Array(0);
                                    }
                                    var latestFrameBytes = null;
                                    while (carry.length >= 4) {
                                        var soi = findJpegMarker(carry, 0xFF, 0xD8, 0);
                                        if (soi < 0) {
                                            carry = new Uint8Array(0);
                                            break;
                                        }
                                        if (soi > 0) carry = carry.subarray(soi);
                                        var eoi = findJpegMarker(carry, 0xFF, 0xD9, 2);
                                        if (eoi < 0) break;
                                        var frameEnd = eoi + 2;
                                        var frameSlice = carry.slice(0, frameEnd);
                                        carry = carry.subarray(frameEnd);
                                        if (frameSlice.length > 512) {
                                            latestFrameBytes = frameSlice;
                                        }
                                    }
                                    if (latestFrameBytes) {
                                        if (!gotAnyFrame) {
                                            gotAnyFrame = true;
                                            if (firstFrameTimer) { clearTimeout(firstFrameTimer); firstFrameTimer = null; }
                                        }
                                        var jBlob = new Blob([latestFrameBytes], { type: 'image/jpeg' });
                                        if (painting) {
                                            pendingBlob = { blob: jBlob, len: latestFrameBytes.length };
                                        } else {
                                            paintBlob(jBlob, latestFrameBytes.length);
                                        }
                                    }
                                }
                                pump();
                            }, function () {
                                if (aborted || destroyed || myToken !== runningToken) return;
                                if (!gotAnyFrame) tryPath(pIdx + 1);
                            });
                        }
                        pump();
                    }, function () {
                        if (aborted || destroyed || myToken !== runningToken) return;
                        if (firstFrameTimer) { clearTimeout(firstFrameTimer); firstFrameTimer = null; }
                        tryPath(pIdx + 1);
                    });
                }

                var cachedCh = runtimeState.digestChallenges[cacheKey];
                if (cachedCh) {
                    openFetch(buildDigestAuthHeader('GET', reqPath, user, pass, cachedCh), 1);
                } else {
                    openFetch('', 0);
                }
            }

            tryPath(0);
        }

        function startBridgeMjpeg(cam, myToken, onFail) {
            var layers = root.find('.vk-live-layer');
            var img = layers[0];
            if (!img) { if (onFail) onFail(); return; }
            var cv = root.find('.vk-live-canvas')[0];
            if (cv) cv.style.display = 'none';
            getMjpegUrlForCamera(cam, quality, true, function (mUrl) {
                if (destroyed || myToken !== runningToken) return;
                if (!mUrl) { if (onFail) onFail(); return; }
                var settled = false;
                var timer = setTimeout(function () {
                    if (settled || destroyed || myToken !== runningToken) return;
                    settled = true;
                    img.onload = null;
                    img.onerror = null;
                    if (onFail) onFail();
                }, 5500);
                img.onload = function () {
                    if (destroyed || myToken !== runningToken) return;
                    settled = true;
                    clearTimeout(timer);
                    frameWidth = img.naturalWidth || (quality === 'sub' ? 640 : 1920);
                    frameHeight = img.naturalHeight || (quality === 'sub' ? 360 : 1080);
                    lastFrameBytes = 0;
                    activeProtocolLabel = 'Шлюз MJPEG ' + (quality === 'sub' ? 'SD 12 к/с' : 'Full HD 25 к/с');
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
                    if (onFail) onFail();
                };
                img.src = mUrl;
            });
        }

        function startHikConnectCloudLoop(cam, myToken) {
            var hasShownCloudFrame = false;
            var cloudFailCount = 0;
            function pullCloud() {
                if (destroyed || myToken !== runningToken) return;
                var t0 = Date.now();
                fetchHikConnectCloudSnapshot(cam, function (res) {
                    if (destroyed || myToken !== runningToken) return;
                    if (res && res.ok && res.url) {
                        hasShownCloudFrame = true;
                        cloudFailCount = 0;
                        lastLatencyMs = Date.now() - t0;
                        activeProtocolLabel = res.mode || 'Hik-Connect Cloud';
                        commitFrameIntoDoubleBuffer(cam, myToken, res, function () {
                            if (destroyed || myToken !== runningToken) return;
                            nextFrameTimer = setTimeout(pullCloud, 4500);
                        });
                    } else {
                        cloudFailCount += 1;
                        if (hasShownCloudFrame) {
                            // Keep previous live cloud frame on screen during rate-limit/timeout and retry quietly
                            activeProtocolLabel = 'Облако Hik-Connect (ожидание кадра...)';
                            updateHeaderMeta(cam);
                            nextFrameTimer = setTimeout(pullCloud, Math.min(15000, 5000 + cloudFailCount * 2000));
                            return;
                        }
                        activeProtocolLabel = 'Облако Hik-Connect';
                        updateHeaderMeta(cam);
                        showDiag(
                            'Камера в облаке Hik-Connect (' + (cam.cloudSerial || '') + ')',
                            ((res && res.error) || 'Нет кадра из облака') + '. Для плавного 25 к/с потока используйте локальный IP регистратора (192.168.x.x) или Hik-Connect DDNS.',
                            true
                        );
                    }
                });
            }
            pullCloud();
        }

        function commitFrameIntoDoubleBuffer(cam, myToken, res, onCommitted, fastSwap) {
            var layers = root.find('.vk-live-layer');
            if (layers.length < 2) {
                if (res.isBlob) safeRevokeBlobUrl(res.url, 50);
                if (onCommitted) onCommitted();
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
                        safeRevokeBlobUrl(oldBlobForNextSlot, 1200);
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
                    if (elapsed >= 1.2) {
                        currentFps = frameCount / elapsed;
                        frameCount = 0;
                        fpsWindowStart = Date.now();
                    }
                    updateHeaderMeta(cam);
                    if (onCommitted) onCommitted();
                }

                if (fastSwap && filterMode === 'off') {
                    finalizeFlip();
                    return;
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
                    nextFrameTimer = setTimeout(onCommitted, 250);
                }
            };

            nextImg.src = res.url;
        }

        function startSnapshotLoop(cam, myToken) {
            // 2-lane pipelined frame pumper: smooth 6-10 FPS without Hikvision HTTPd Digest nc collisions!
            var failStreak = 0;
            var authTransientCount = 0;
            var hasShownFrame = false;
            var seqCounter = 0;
            var lastCommittedSeq = 0;
            var painting = false;
            var queuedFrame = null;
            var laneCancels = [];
            var laneTimers = [];
            var avgLat = 220;
            var maxLanes = cam.isRemoteHost ? 1 : 2;

            activeCancel = function () {
                for (var ci = 0; ci < laneCancels.length; ci++) {
                    try { if (laneCancels[ci]) laneCancels[ci](); } catch (e0) {}
                }
                laneCancels = [];
                for (var ti = 0; ti < laneTimers.length; ti++) {
                    try { clearTimeout(laneTimers[ti]); } catch (e1) {}
                }
                laneTimers = [];
                if (queuedFrame && queuedFrame.res && queuedFrame.res.isBlob && queuedFrame.res.url) {
                    safeRevokeBlobUrl(queuedFrame.res.url, 50);
                }
                queuedFrame = null;
            };

            function displayOrderedFrame(mySeq, res, latMs) {
                if (destroyed || myToken !== runningToken) {
                    if (res && res.isBlob && res.url) safeRevokeBlobUrl(res.url, 50);
                    return;
                }
                if (mySeq <= lastCommittedSeq) {
                    if (res && res.isBlob && res.url) safeRevokeBlobUrl(res.url, 50);
                    return;
                }
                if (painting) {
                    if (queuedFrame && queuedFrame.seq < mySeq) {
                        if (queuedFrame.res && queuedFrame.res.isBlob && queuedFrame.res.url) {
                            safeRevokeBlobUrl(queuedFrame.res.url, 50);
                        }
                        queuedFrame = { seq: mySeq, res: res, latMs: latMs };
                    } else if (!queuedFrame) {
                        queuedFrame = { seq: mySeq, res: res, latMs: latMs };
                    } else if (res && res.isBlob && res.url) {
                        safeRevokeBlobUrl(res.url, 50);
                    }
                    return;
                }
                painting = true;
                lastCommittedSeq = mySeq;
                lastLatencyMs = latMs;
                var streamTag = res.quality === 'sub' ? 'SD' : 'HD';
                activeProtocolLabel = (res.mode || 'Поток кадров') + ' (' + streamTag + ')';
                commitFrameIntoDoubleBuffer(cam, myToken, res, function () {
                    painting = false;
                    if (queuedFrame && !destroyed && myToken === runningToken) {
                        var nxt = queuedFrame;
                        queuedFrame = null;
                        displayOrderedFrame(nxt.seq, nxt.res, nxt.latMs);
                    }
                }, true);
            }

            function runLane(laneIdx) {
                if (destroyed || myToken !== runningToken) return;
                var mySeq = ++seqCounter;
                var t0 = Date.now();
                var cancelFn = fetchDirectCameraFrameSmart(cam, quality, 4500, function (res) {
                    laneCancels[laneIdx] = null;
                    if (destroyed || myToken !== runningToken) {
                        if (res && res.isBlob && res.url) safeRevokeBlobUrl(res.url, 50);
                        return;
                    }
                    if (res && res.ok && res.url) {
                        failStreak = 0;
                        authTransientCount = 0;
                        hasShownFrame = true;
                        var lat = Math.max(20, Date.now() - t0);
                        avgLat = Math.round(avgLat * 0.7 + lat * 0.3);
                        displayOrderedFrame(mySeq, res, lat);
                        var paceMs = Math.max(40, Math.min(150, Math.round(avgLat / (maxLanes + 1))));
                        laneTimers[laneIdx] = setTimeout(function () { runLane(laneIdx); }, paceMs);
                        return;
                    }

                    failStreak += 1;
                    if (res && res.authFailed) {
                        // If stream was already running smoothly and DVR rotated Digest nonce, recover silently!
                        if (hasShownFrame && !res.locked && authTransientCount < 3) {
                            authTransientCount += 1;
                            var hPort = cam.httpPort || (cam.useHttps ? 443 : 80);
                            var cKey = cam.ip + ':' + hPort + ':' + (cam.username || 'admin');
                            delete runtimeState.digestChallenges[cKey];
                            laneTimers[laneIdx] = setTimeout(function () { runLane(laneIdx); }, 350 * authTransientCount);
                            return;
                        }
                        stopStream();
                        activeProtocolLabel = res.locked ? 'Блокировка DVR' : 'Ошибка 401';
                        updateHeaderMeta(cam);
                        showDiag(
                            res.locked ? 'Регистратор временно заблокировал вход (Illegal Login Lock)' : 'Ошибка авторизации Hikvision (HTTP 401)',
                            (res && res.error) ? res.error : ('Регистратор ' + cam.ip + ':' + (cam.httpPort || 80) + ' отклонил учётные данные (' + (cam.username || 'admin') + '). Нажмите «Настроить DVR» ниже и проверьте пароль.'),
                            true
                        );
                        return;
                    }

                    if (failStreak === 1 && !hasShownFrame && streamMode === 'auto' && laneIdx === 0) {
                        activeProtocolLabel = 'Пробуем MJPEG...';
                        updateHeaderMeta(cam);
                        startMjpegDirect(cam, myToken, function () {
                            if (destroyed || myToken !== runningToken) return;
                            activeProtocolLabel = 'Нет прямого HTTP';
                            updateHeaderMeta(cam);
                            var hintMsg = (res && res.corsBlocked)
                                ? ('Браузер ТВ блокирует прямой HTTP-запрос с авторизацией к ' + cam.ip + ':' + (cam.httpPort || 80) + ' (CORS / Digest). Включите ISAPI и «digest/basic» в настройках Hikvision или запустите Vektor NVR на ПК в локальной сети для плавного HD 25 к/с.')
                                : ('Регистратор ' + cam.ip + ':' + (cam.httpPort || 80) + ' не отвечает по HTTP (' + ((res && res.error) || 'таймаут') + '). Проверьте IP, HTTP-порт (80/8080) и питание камеры.');
                            showDiag('Нет изображения в прямом режиме ТВ', hintMsg, true);
                        });
                        return;
                    }

                    if (failStreak >= (hasShownFrame ? 6 : 3)) {
                        stopStream();
                        activeProtocolLabel = 'Нет связи';
                        updateHeaderMeta(cam);
                        showDiag(
                            'Не удалось загрузить кадр с ' + cam.ip,
                            ((res && res.error) || 'Нет ответа регистратора') + '. Проверьте пароль, HTTP-порт или нажмите «Обновить».',
                            true
                        );
                        return;
                    }

                    laneTimers[laneIdx] = setTimeout(function () { runLane(laneIdx); }, 650);
                });
                laneCancels[laneIdx] = cancelFn;
            }

            // Stagger lanes evenly so frames arrive smoothly instead of colliding on Digest nc
            for (var li = 0; li < maxLanes; li++) {
                (function (idx) {
                    laneTimers[idx] = setTimeout(function () { runLane(idx); }, idx * 140);
                })(li);
            }
        }

        function startCurrentCamera() {
            stopStream();
            abortAllDirectRequests();
            var cam = getCurrentCam();
            if (!cam) return;
            if (cam.deviceKind === 'cloud' && cam.cloudKind !== 'hikconnect') {
                playCloudCamera(cam, cameras);
                return;
            }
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
            activeProtocolLabel = cam.deviceKind === 'cloud'
                ? 'Облако Hik-Connect...'
                : (streamMode === 'mjpeg' ? 'MJPEG...' : ('Загрузка ' + (quality === 'sub' ? 'SD...' : 'HD...')));
            updateHeaderMeta(cam);
            showDiag('Подключение к ' + cam.name + '...', 'Запрос канала CH ' + pad2(cam.channelNumber) + ' (' + cam.ip + ')...', false);

            if (cam.deviceKind === 'cloud' && cam.cloudKind === 'hikconnect') {
                startHikConnectCloudLoop(cam, myToken);
                return;
            }

            if (shouldUseBridge() && runtimeState.bridgeFfmpeg && (cam.source === 'bridge' || isValidPrivateIp(cam.ip)) && streamMode !== 'snapshot') {
                startBridgeMjpeg(cam, myToken, function () {
                    if (destroyed || myToken !== runningToken) return;
                    startSnapshotLoop(cam, myToken);
                });
                return;
            }

            var mjpegCacheKey = cam.key + ':' + quality;

            if (streamMode === 'mjpeg') {
                startDigestMjpegStream(cam, myToken, function () {
                    if (destroyed || myToken !== runningToken) return;
                    startMjpegDirect(cam, myToken, function () {
                        if (destroyed || myToken !== runningToken) return;
                        showDiag(
                            'MJPEG поток недоступен на этом канале',
                            'Переключите режим на «Авто» (3-канальный поток кадров) или включите MJPEG на доп. потоке в веб-настройках Hikvision. Для честного Full HD 25 к/с без настроек DVR запустите Vektor NVR на ПК.',
                            true
                        );
                    });
                });
            } else if (streamMode === 'auto' && !runtimeState.mjpegUnsupportedByCam[mjpegCacheKey]) {
                // Try continuous HTTP Digest MJPEG stream FIRST (15-25 FPS direct!), instantly fall back to 3-lane snapshot pumper
                startDigestMjpegStream(cam, myToken, function () {
                    if (destroyed || myToken !== runningToken) return;
                    runtimeState.mjpegUnsupportedByCam[mjpegCacheKey] = true;
                    startSnapshotLoop(cam, myToken);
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

            var btnEdit = $('<div class="vk-tv-btn selector" id="vk-live-edit-btn"><span>Настроить</span></div>');
            btnEdit.on('hover:enter', function () {
                var activeCam = getCurrentCam();
                if (!activeCam) return;
                if (activeCam.deviceId === 'cloud-prefs' || activeCam.deviceKind === 'cloud') {
                    stopStream();
                    openCloudSettingsModal(function () {
                        cameras = getAllCameras();
                        startCurrentCamera();
                        bindLiveCtrl();
                    }, function () {
                        bindLiveCtrl();
                    });
                    return;
                }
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

        var chromeHidden = false;
        function setChrome(hide) {
            if (hide && !chromeHidden) {
                chromeHidden = true;
                setFullscreenChromeHidden(true);
            } else if (!hide && chromeHidden) {
                chromeHidden = false;
                setFullscreenChromeHidden(false);
            }
        }

        this.create = function () {
            window.addEventListener('resize', onWindowResize);
            setChrome(true);
            renderViewer();
            this.activity.toggle();
            if (!streamRunning) startCurrentCamera();
            return this.render();
        };
        this.start = function () {
            setChrome(true);
            bindLiveCtrl();
            if (!destroyed && !streamRunning) {
                startCurrentCamera();
            }
        };
        this.pause = function () { setChrome(false); stopStream(); };
        this.stop = function () { setChrome(false); stopStream(); };
        this.render = function () { return root; };
        this.destroy = function () {
            destroyed = true;
            setChrome(false);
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

        var smoothTimers = [];
        var smoothMjpegImgs = [];
        var tileFpsStamps = {};
        var smoothRunning = false;

        function clearRefreshTimer() {
            snapshotGen += 1;
            snapshotQueueBusy = false;
            smoothRunning = false;
            if (activeCancel) {
                try { activeCancel(); } catch (e) {}
                activeCancel = null;
            }
            for (var st = 0; st < smoothTimers.length; st++) {
                try { clearTimeout(smoothTimers[st]); } catch (e2) {}
            }
            smoothTimers = [];
            for (var mi = 0; mi < smoothMjpegImgs.length; mi++) {
                try {
                    smoothMjpegImgs[mi].onload = null;
                    smoothMjpegImgs[mi].onerror = null;
                    smoothMjpegImgs[mi].removeAttribute('src');
                } catch (e3) {}
            }
            smoothMjpegImgs = [];
            tileFpsStamps = {};
            if (refreshTimer) {
                clearTrackedInterval(refreshTimer);
                refreshTimer = null;
            }
        }

        function fmtHomeClock(ms) {
            var d = new Date(ms || Date.now());
            return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
        }

        function recordTileFps(camKey) {
            var now = Date.now();
            var arr = tileFpsStamps[camKey];
            if (!arr) {
                arr = [];
                tileFpsStamps[camKey] = arr;
            }
            arr.push(now);
            while (arr.length > 0 && (now - arr[0]) > 3500) {
                arr.shift();
            }
            if (arr.length < 2) return 0;
            var span = (now - arr[0]) / 1000;
            if (span < 0.25) return 0;
            return (arr.length - 1) / span;
        }

        function applyTileImage(camKey, imgUrl, isBlob, onLoaded, showFps) {
            if (destroyed || !imgUrl) {
                if (isBlob) safeRevokeBlobUrl(imgUrl, 50);
                if (onLoaded) onLoaded(false);
                return;
            }
            var safeKey = String(camKey || '').replace(/"/g, '');
            var imgEl = html.find('img[data-cam-key="' + safeKey + '"]');
            if (!imgEl.length) {
                if (isBlob) safeRevokeBlobUrl(imgUrl, 50);
                if (onLoaded) onLoaded(false);
                return;
            }
            var prevBlob = tileBlobs[camKey];

            // Preload offscreen so card NEVER flickers black while updating in real time
            var pre = new Image();
            pre.onload = function () {
                pre.onload = null;
                pre.onerror = null;
                if (destroyed) {
                    if (isBlob) safeRevokeBlobUrl(imgUrl, 50);
                    return;
                }
                if (isBlob) tileBlobs[camKey] = imgUrl;
                else delete tileBlobs[camKey];
                var node = imgEl[0];
                if (node) node.src = imgUrl;
                imgEl.show();
                imgEl.siblings('.vk-tv-thumb-placeholder').hide();
                var liveBadge = imgEl.siblings('.vk-tv-thumb-live');
                if (liveBadge.length) {
                    var fpsVal = showFps ? recordTileFps(camKey) : 0;
                    var badgeTxt = fpsVal >= 1.5
                        ? ('● LIVE ' + (fpsVal >= 9.5 ? Math.round(fpsVal) : fpsVal.toFixed(1)) + ' к/с')
                        : ('● LIVE ' + fmtHomeClock(Date.now()));
                    liveBadge.text(badgeTxt).show();
                }
                if (pre.naturalWidth > 0 && pre.naturalHeight > 0) {
                    var resBadge = imgEl.siblings('.vk-tv-thumb-osd').find('.vk-tv-res-tag');
                    if (resBadge.length) {
                        var qLbl = getDefaultQuality() === 'sub' ? 'SD' : 'HD';
                        resBadge.text(qLbl + ' · ' + pre.naturalWidth + '×' + pre.naturalHeight);
                    }
                }
                if (prevBlob && prevBlob !== imgUrl) {
                    safeRevokeBlobUrl(prevBlob, 1200);
                }
                if (onLoaded) onLoaded(true);
            };
            pre.onerror = function () {
                pre.onload = null;
                pre.onerror = null;
                if (isBlob) safeRevokeBlobUrl(imgUrl, 100);
                if (onLoaded) onLoaded(false);
            };
            pre.src = imgUrl;
        }

        function getVisibleLiveQueue(liveCams) {
            var vh = window.innerHeight || 720;
            var visible = [];
            for (var i = 0; i < liveCams.length; i++) {
                var c = liveCams[i];
                var safeK = String(c.key || '').replace(/"/g, '');
                var imgNode = html.find('img[data-cam-key="' + safeK + '"]')[0];
                if (!imgNode || !imgNode.parentNode || typeof imgNode.parentNode.getBoundingClientRect !== 'function') continue;
                var rect = imgNode.parentNode.getBoundingClientRect();
                if (rect.height > 0 && rect.bottom >= -140 && rect.top <= vh + 140) {
                    visible.push(c);
                }
            }
            if (visible.length > 0) return visible;
            var fallbackMax = Math.min(liveCams.length, Math.max(4, getGridCols() * 2));
            return liveCams.slice(0, fallbackMax);
        }

        function startSmoothHomeStream(cameras) {
            var myGen = snapshotGen;
            var prefQ = getDefaultQuality();
            var liveCams = [];
            var cloudCams = [];
            for (var qi = 0; qi < cameras.length; qi++) {
                var ci = cameras[qi];
                if (!ci) continue;
                if (ci.deviceKind === 'cloud') {
                    if (ci.cloudKind === 'hikconnect') cloudCams.push(ci);
                } else {
                    liveCams.push(ci);
                }
            }

            // Refresh Hik-Connect cloud-only snapshots slowly so cloud rate-limits are respected
            if (cloudCams.length > 0) {
                refreshSnapshots(cloudCams);
                refreshTimer = trackInterval(setInterval(function () {
                    if (!destroyed && myGen === snapshotGen) refreshSnapshots(cloudCams);
                }, 6000));
            }

            if (!liveCams.length) return;
            smoothRunning = true;

            // Fast path: When PC Vektor NVR bridge is online & <= 4 cameras, attach true 10-12 FPS MJPEG streams!
            var bridgeLiveEligible = [];
            if (shouldUseBridge() && liveCams.length <= 4) {
                for (var bi = 0; bi < liveCams.length; bi++) {
                    if (liveCams[bi].source === 'bridge' || isValidPrivateIp(liveCams[bi].ip)) {
                        bridgeLiveEligible.push(liveCams[bi]);
                    }
                }
            }

            if (bridgeLiveEligible.length === liveCams.length && bridgeLiveEligible.length > 0) {
                var mjpegFailed = false;
                for (var mi = 0; mi < bridgeLiveEligible.length; mi++) {
                    (function (cam) {
                        getMjpegUrlForCamera(cam, prefQ, false, function (mjpegUrl) {
                            if (destroyed || myGen !== snapshotGen || mjpegFailed) return;
                            if (!mjpegUrl) {
                                if (!mjpegFailed) {
                                    mjpegFailed = true;
                                    startSmoothFrameWorkers(liveCams, myGen, prefQ);
                                }
                                return;
                            }
                            var safeK = String(cam.key || '').replace(/"/g, '');
                            var imgEl = html.find('img[data-cam-key="' + safeK + '"]');
                            var imgNode = imgEl[0];
                            if (!imgNode) return;
                            smoothMjpegImgs.push(imgNode);
                            imgNode.onload = function () {
                                if (destroyed || myGen !== snapshotGen) return;
                                imgEl.show();
                                imgEl.siblings('.vk-tv-thumb-placeholder').hide();
                                var liveBadge = imgEl.siblings('.vk-tv-thumb-live');
                                if (liveBadge.length) {
                                    liveBadge.text('● LIVE ' + (prefQ === 'sub' ? '10' : '12') + ' к/с').show();
                                }
                                if (imgNode.naturalWidth > 0 && imgNode.naturalHeight > 0) {
                                    var resBadge = imgEl.siblings('.vk-tv-thumb-osd').find('.vk-tv-res-tag');
                                    if (resBadge.length) {
                                        resBadge.text((prefQ === 'sub' ? 'SD' : 'HD') + ' · ' + imgNode.naturalWidth + '×' + imgNode.naturalHeight);
                                    }
                                }
                            };
                            imgNode.onerror = function () {
                                if (destroyed || myGen !== snapshotGen) return;
                                if (!mjpegFailed) {
                                    mjpegFailed = true;
                                    for (var ci0 = 0; ci0 < smoothMjpegImgs.length; ci0++) {
                                        try { smoothMjpegImgs[ci0].removeAttribute('src'); } catch (e0) {}
                                    }
                                    smoothMjpegImgs = [];
                                    startSmoothFrameWorkers(liveCams, myGen, prefQ);
                                }
                            };
                            imgNode.src = mjpegUrl;
                        });
                    })(bridgeLiveEligible[mi]);
                }
                return;
            }

            startSmoothFrameWorkers(liveCams, myGen, prefQ);
        }

        function startSmoothFrameWorkers(liveCams, myGen, prefQ) {
            if (destroyed || myGen !== snapshotGen || !liveCams.length) return;
            var rrCursor = 0;
            var inFlightByKey = {};
            var localCancels = [];
            var workerCount = Math.min(shouldUseBridge() ? 4 : 4, liveCams.length);

            activeCancel = function () {
                for (var ci = 0; ci < localCancels.length; ci++) {
                    try { localCancels[ci](); } catch (e) {}
                }
                localCancels = [];
            };

            function pickNextCam() {
                var vis = getVisibleLiveQueue(liveCams);
                var n = vis.length;
                for (var k = 0; k < n; k++) {
                    var c = vis[(rrCursor + k) % n];
                    if (c && !inFlightByKey[c.key]) {
                        rrCursor = (rrCursor + k + 1) % n;
                        return c;
                    }
                }
                return null;
            }

            function runWorkerLoop() {
                if (destroyed || myGen !== snapshotGen) return;
                var cam = pickNextCam();
                if (!cam) {
                    smoothTimers.push(setTimeout(runWorkerLoop, 60));
                    return;
                }
                inFlightByKey[cam.key] = true;

                var finishStep = function (hadOk) {
                    delete inFlightByKey[cam.key];
                    if (destroyed || myGen !== snapshotGen) return;
                    var delayMs = hadOk ? (shouldUseBridge() ? 25 : 30) : 450;
                    smoothTimers.push(setTimeout(runWorkerLoop, delayMs));
                };

                if (shouldUseBridge() && (cam.source === 'bridge' || isValidPrivateIp(cam.ip))) {
                    getSnapshotUrlForCamera(cam, prefQ, function (snapUrl) {
                        if (destroyed || myGen !== snapshotGen) { delete inFlightByKey[cam.key]; return; }
                        if (snapUrl) {
                            applyTileImage(cam.key, snapUrl, false, finishStep, true);
                        } else {
                            finishStep(false);
                        }
                    });
                    return;
                }

                var cFn = fetchDirectCameraFrameSmart(cam, prefQ, 2800, function (res) {
                    if (destroyed || myGen !== snapshotGen) {
                        if (res && res.isBlob && res.url) safeRevokeBlobUrl(res.url, 50);
                        delete inFlightByKey[cam.key];
                        return;
                    }
                    if (res && res.ok && res.url) {
                        applyTileImage(cam.key, res.url, Boolean(res.isBlob), finishStep, true);
                    } else {
                        finishStep(false);
                    }
                });
                if (typeof cFn === 'function') localCancels.push(cFn);
            }

            for (var w = 0; w < workerCount; w++) {
                (function (d) {
                    smoothTimers.push(setTimeout(runWorkerLoop, d));
                })(w * 30);
            }
        }

        function refreshSnapshots(cameras) {
            if (destroyed || !cameras || !cameras.length) return;
            if (snapshotQueueBusy) return;
            snapshotQueueBusy = true;
            var myGen = snapshotGen;
            var prefQ = getDefaultQuality();

            var queue = [];
            for (var qi = 0; qi < cameras.length; qi++) {
                var cItem = cameras[qi];
                if (!cItem) continue;
                if (cItem.deviceKind === 'cloud' && cItem.cloudKind !== 'hikconnect') continue;
                queue.push(cItem);
            }
            if (!queue.length) {
                snapshotQueueBusy = false;
                return;
            }

            var idx = 0;
            var inFlight = 0;
            var maxConc = Math.min(shouldUseBridge() ? 4 : 3, queue.length);
            var localCancels = [];

            activeCancel = function () {
                for (var ci = 0; ci < localCancels.length; ci++) {
                    try { localCancels[ci](); } catch (e) {}
                }
                localCancels = [];
            };

            function launchWorker() {
                if (destroyed || myGen !== snapshotGen) {
                    if (inFlight <= 0) {
                        snapshotQueueBusy = false;
                        activeCancel = null;
                    }
                    return;
                }
                if (idx >= queue.length) {
                    if (inFlight <= 0) {
                        snapshotQueueBusy = false;
                        activeCancel = null;
                    }
                    return;
                }
                var cam = queue[idx];
                idx += 1;
                inFlight += 1;

                var doneOne = function () {
                    inFlight -= 1;
                    if (destroyed || myGen !== snapshotGen) {
                        if (inFlight <= 0) snapshotQueueBusy = false;
                        return;
                    }
                    setTimeout(launchWorker, 30);
                };

                if (cam.deviceKind === 'cloud' && cam.cloudKind === 'hikconnect') {
                    fetchHikConnectCloudSnapshot(cam, function (res) {
                        if (destroyed || myGen !== snapshotGen) { doneOne(); return; }
                        if (res && res.ok && res.url) {
                            applyTileImage(cam.key, res.url, Boolean(res.isBlob), doneOne, false);
                        } else {
                            doneOne();
                        }
                    });
                    return;
                }

                if (shouldUseBridge() && (cam.source === 'bridge' || isValidPrivateIp(cam.ip))) {
                    getSnapshotUrlForCamera(cam, prefQ, function (snapUrl) {
                        if (destroyed || myGen !== snapshotGen) { doneOne(); return; }
                        if (snapUrl) {
                            applyTileImage(cam.key, snapUrl, false, doneOne, false);
                        } else {
                            doneOne();
                        }
                    });
                    return;
                }

                var cFn = fetchDirectCameraFrameSmart(cam, prefQ, 3200, function (res) {
                    if (destroyed || myGen !== snapshotGen) {
                        if (res && res.isBlob && res.url) safeRevokeBlobUrl(res.url, 50);
                        doneOne();
                        return;
                    }
                    if (res && res.ok && res.url) {
                        applyTileImage(cam.key, res.url, Boolean(res.isBlob), doneOne, false);
                    } else {
                        doneOne();
                    }
                });
                if (typeof cFn === 'function') localCancels.push(cFn);
            }

            for (var w = 0; w < maxConc; w++) {
                (function (delay) {
                    setTimeout(launchWorker, delay);
                })(w * 35);
            }
        }

        function startSnapshotSchedule(cameras, forceNow) {
            clearRefreshTimer();
            var pMode = getPreviewMode();
            if (!cameras || !cameras.length || pMode === '0') return;
            if (pMode === 'smooth') {
                hasLoadedOnce = true;
                startSmoothHomeStream(cameras);
                return;
            }
            if (pMode === 'once') {
                if (forceNow || !hasLoadedOnce) {
                    hasLoadedOnce = true;
                    refreshSnapshots(cameras);
                }
                return;
            }
            var intervalMs = pMode === 'live'
                ? (shouldUseBridge() ? 1400 : 2000)
                : Math.max(2000, (parseInt(pMode, 10) || 5) * 1000);
            hasLoadedOnce = true;
            refreshSnapshots(cameras);
            refreshTimer = trackInterval(setInterval(function () {
                refreshSnapshots(cameras);
            }, intervalMs));
        }

        function renderContent() {
            clearRefreshTimer();
            revokeTileBlobs();
            hasLoadedOnce = false;
            html.empty();

            var cameras = getAllCameras();
            lastCameras = cameras;
            var cols = getGridCols();
            var curQual = getDefaultQuality();
            var modeLabel = shouldUseBridge()
                ? ('Шлюз Vektor NVR · ' + (runtimeState.bridgeFfmpeg ? ('Живой HD 16:9 · ' + getHlsProcessingLabel()) : 'Без FFmpeg'))
                : (getConnectionMode() === 'direct' ? 'Прямой режим (без ПК)' : 'Прямой режим (шлюз ПК не в сети)');

            var header = $(
                '<div class="vk-tv-header">' +
                    '<div class="vk-tv-title-group">' +
                        '<div class="vk-tv-title">Vektor CCTV · Камеры</div>' +
                        '<div class="vk-tv-subtitle">' + escHtml('v' + PLUGIN_VERSION + ' · ' + cameras.length + ' кан. · ' + (curQual === 'sub' ? 'SD' : 'HD') + ' · ' + modeLabel) + '</div>' +
                    '</div>' +
                    '<div class="vk-tv-toolbar"></div>' +
                '</div>'
            );

            var toolbar = header.find('.vk-tv-toolbar');

            var btnMulti = $('<div class="vk-tv-btn vk-primary selector">' + ICON_GRID + '<span>Мультиэкран</span></div>');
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

            var btnCloudTop = $('<div class="vk-tv-btn selector"><span>Облако Hik-Connect</span></div>');
            tvScroll.bindFocus(btnCloudTop, true, function (e) { lastFocused = e.target; });
            btnCloudTop.on('hover:enter', function () {
                clearRefreshTimer();
                openCloudSettingsModal(function () {
                    if (!destroyed) {
                        renderContent();
                        bindController();
                    }
                }, function () {
                    if (!destroyed) {
                        startSnapshotSchedule(lastCameras, false);
                        bindController();
                    }
                });
            });
            toolbar.append(btnCloudTop);

            var btnDevices = $('<div class="vk-tv-btn selector">' + ICON_SCAN + '<span>Сканер и DVR</span></div>');
            tvScroll.bindFocus(btnDevices, true, function (e) { lastFocused = e.target; });
            btnDevices.on('hover:enter', function () {
                clearRefreshTimer();
                abortAllDirectRequests();
                Lampa.Activity.push({ url: '', title: 'Устройства и сканер сети', component: 'vektor_cctv_devices', page: 1 });
            });
            toolbar.append(btnDevices);

            if (cameras.length > 0) {
                var btnHomeQual = $('<div class="vk-tv-btn selector"><span>Поток: ' + (curQual === 'sub' ? 'SD' : 'HD') + '</span></div>');
                tvScroll.bindFocus(btnHomeQual, true, function (e) { lastFocused = e.target; });
                btnHomeQual.on('hover:enter', function () {
                    var nextQ = getDefaultQuality() === 'main' ? 'sub' : 'main';
                    setPref(KEYS.QUALITY, nextQ);
                    btnHomeQual.find('span').text('Поток: ' + (nextQ === 'sub' ? 'SD' : 'HD'));
                    html.find('.vk-tv-res-tag').text(nextQ === 'sub' ? 'SD' : 'HD');
                    notify('Переключено на поток: ' + (nextQ === 'sub' ? 'SD (Лёгкий)' : 'HD (Основной)'));
                    startSnapshotSchedule(cameras, true);
                });
                toolbar.append(btnHomeQual);

                var fmtSpeedBtn = function (pm) {
                    if (pm === 'smooth') return 'Видео: 5–10 к/с';
                    if (pm === 'live') return 'Видео: ~2 сек';
                    if (pm === 'once') return 'Видео: 1 кадр';
                    if (pm === '0') return 'Видео: Выкл';
                    return 'Видео: ' + pm + ' сек';
                };
                var btnSpeed = $('<div class="vk-tv-btn selector"><span>' + escHtml(fmtSpeedBtn(getPreviewMode())) + '</span></div>');
                tvScroll.bindFocus(btnSpeed, true, function (e) { lastFocused = e.target; });
                btnSpeed.on('hover:enter', function () {
                    var seq = ['smooth', 'live', 'once', '0'];
                    var curS = getPreviewMode();
                    var nxtS = seq[(seq.indexOf(curS) + 1) % seq.length];
                    setPref(KEYS.PREVIEW_SEC, nxtS);
                    btnSpeed.find('span').text(fmtSpeedBtn(nxtS));
                    notify('Главный экран: ' + getPreviewModeLabel(nxtS));
                    startSnapshotSchedule(cameras, true);
                });
                toolbar.append(btnSpeed);
            }

            if (shouldUseBridge()) {
                var btnProc = $('<div class="vk-tv-btn selector"><span>' + escHtml(getHlsProcessingMode() === 'hd169' ? 'HD 16:9 (деинт.)' : 'Оригинал (копия)') + '</span></div>');
                tvScroll.bindFocus(btnProc, true, function (e) { lastFocused = e.target; });
                btnProc.on('hover:enter', function () {
                    var nextProc = getHlsProcessingMode() === 'hd169' ? 'original' : 'hd169';
                    setPref(KEYS.HLS_PROC, nextProc);
                    btnProc.find('span').text(nextProc === 'hd169' ? 'HD 16:9 (деинт.)' : 'Оригинал (копия)');
                    notify('Режим шлюза: ' + getHlsProcessingLabel(nextProc));
                });
                toolbar.append(btnProc);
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
                        '<p>Подключите видеорегистратор Hikvision в локальной сети, по Hik-Connect DDNS или войдите в Облако Hik-Connect (только сервер, логин и пароль — без AppKey).</p>' +
                        '<div class="vk-tv-empty-actions"></div>' +
                    '</div>'
                );
                var actions = emptyBox.find('.vk-tv-empty-actions');
                var cloudBtn = $('<div class="vk-tv-btn vk-primary selector"><span>Облако Hik-Connect (Сервер + Пароль)</span></div>');
                tvScroll.bindFocus(cloudBtn, true);
                cloudBtn.on('hover:enter', function () {
                    openCloudSettingsModal(function () {
                        lastFocused = null;
                        renderContent();
                        bindController();
                    });
                });
                var addBtn = $('<div class="vk-tv-btn selector">' + ICON_SCAN + '<span>Сканировать сеть / Добавить DVR</span></div>');
                tvScroll.bindFocus(addBtn, true);
                addBtn.on('hover:enter', function () {
                    Lampa.Activity.push({ url: '', title: 'Устройства и сканер сети', component: 'vektor_cctv_devices', page: 1 });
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
                actions.append(cloudBtn).append(addBtn).append(manualBtn);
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
                        ? ('Облако Hik-Connect · CH ' + pad2(cam.channelNumber) + ' · Нажмите OK')
                        : ('Канал ' + pad2(cam.channelNumber) + ' · ' + cam.ip);
                    var metaLine = isCloud
                        ? ('Облако Hik-Connect · SN ' + (cam.cloudSerial || ''))
                        : ((cam.useHttps ? 'HTTPS ' : '') + cam.ip + ' · ' + (cam.model || 'Hikvision') + ' · ' + (cam.source === 'bridge' ? 'Vektor NVR' : (cam.isRemoteHost ? 'DDNS / Удалённо' : 'Прямой')));
                    var card = $(
                        '<div class="vk-tv-card selector">' +
                            '<div class="vk-tv-thumb">' +
                                '<img data-cam-key="' + escHtml(cam.key) + '" alt="' + escHtml(cam.name) + '" style="display:none;" />' +
                                '<div class="vk-tv-thumb-live" style="display:none;">● LIVE</div>' +
                                '<div class="vk-tv-thumb-placeholder">' +
                                    ICON_PLAY +
                                    '<span>' + escHtml(placeholderSub) + '</span>' +
                                '</div>' +
                                '<div class="vk-tv-thumb-osd">' +
                                    '<span>CH ' + escHtml(pad2(cam.channelNumber)) + '</span>' +
                                    '<span class="vk-tv-res-tag">' + escHtml(isCloud ? 'CLOUD' : (curQual === 'sub' ? 'SD' : 'HD')) + '</span>' +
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
            } else if (lastCameras.length > 0 && getPreviewMode() !== 'once' && getPreviewMode() !== '0' && !refreshTimer && !smoothRunning) {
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

        if (cam.deviceId === 'cloud-prefs' || cam.deviceKind === 'cloud') {
            var itemCloudEdit = $('<div class="vk-tv-row selector"><div class="vk-tv-row-main"><div class="vk-tv-row-title">Настроить облако Hikvision / EZVIZ</div><div class="vk-tv-row-sub">Серийный номер, код подтверждения, регион и ключи</div></div><div class="vk-tv-row-right">Облако</div></div>');
            itemCloudEdit.on('hover:enter', function () {
                Lampa.Modal.close();
                openCloudSettingsModal(onUpdated, function () {
                    Lampa.Controller.toggle('content');
                });
            });
            wrap.append(itemCloudEdit);
        } else if (cam.source === 'local' && cam.deviceId) {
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
        var wall = $('<div class="vk-multi-wall"></div>');
        var layoutCount = 4;
        var pageIndex = 0;
        var multiQuality = getDefaultQuality(); // Respect user's HD/SD choice (defaults to HD!)
        var multiMode = getMultiMode(); // 'mjpeg' | 'parallel'
        var fitMode = getAspectRatioMode() === 'original' ? 'contain' : 'fill';
        var paused = false;
        var multiGen = 0;
        var workersActive = false;
        var workers = {}; // camKey -> { cancel, timer, running, activeIdx, blobs, lastOkAt, fails, frames, winStart, fps, lastDims }
        var tileRefs = {}; // camKey -> { cell, imgA, imgB, ph, statusEl, dot, timeEl, qualEl }
        var observedMultiDims = {}; // { main: 'WxH', sub: 'WxH' }
        var lastSlice = [];
        var totalPagesCache = 1;
        var stageEl = null;
        var tableEl = null;
        var topEl = null;
        var barEl = null;
        var subTitleEl = null;
        var destroyed = false;
        var chromeHidden = false;

        function setChrome(hide) {
            if (hide && !chromeHidden) {
                chromeHidden = true;
                setFullscreenChromeHidden(true);
            } else if (!hide && chromeHidden) {
                chromeHidden = false;
                setFullscreenChromeHidden(false);
            }
        }

        function fmtClock(ms) {
            var d = new Date(ms || Date.now());
            return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
        }

        function clearTileImgs(camKey) {
            var ref = tileRefs[camKey];
            if (!ref) return;
            if (ref.imgA) {
                ref.imgA.onload = null;
                ref.imgA.onerror = null;
                try { ref.imgA.src = ''; } catch (e1) {}
            }
            if (ref.imgB) {
                ref.imgB.onload = null;
                ref.imgB.onerror = null;
                try { ref.imgB.src = ''; } catch (e2) {}
            }
        }

        function stopAllWorkers() {
            workersActive = false;
            multiGen += 1;
            for (var k in workers) {
                if (workers.hasOwnProperty(k) && workers[k]) {
                    var w = workers[k];
                    w.running = false;
                    if (w.timer) {
                        clearTimeout(w.timer);
                        w.timer = null;
                    }
                    if (w.cancel) {
                        try { w.cancel(); } catch (e) {}
                        w.cancel = null;
                    }
                    if (w.blobs) {
                        safeRevokeBlobUrl(w.blobs[0], 300);
                        safeRevokeBlobUrl(w.blobs[1], 300);
                    }
                    if (w.isMjpeg) {
                        clearTileImgs(k);
                    }
                }
            }
            workers = {};
        }

        function updateTileBadge(camKey, stateKind, badgeText, phMsg, qualText) {
            var ref = tileRefs[camKey];
            if (!ref) return;
            if (ref.dot) {
                ref.dot.className = stateKind === 'ok'
                    ? 'vk-multi-dot-ok'
                    : (stateKind === 'err' ? 'vk-multi-dot-err' : 'vk-multi-dot-wait');
                ref.dot.textContent = '●';
            }
            if (ref.timeEl && badgeText !== undefined) {
                ref.timeEl.textContent = badgeText;
            }
            if (ref.statusEl && phMsg !== undefined) {
                ref.statusEl.textContent = phMsg;
            }
            if (ref.qualEl && qualText !== undefined) {
                ref.qualEl.textContent = qualText;
            }
        }

        function applyWallGeometry() {
            if (destroyed || !wall.length) return;
            var rootNode = wall[0];
            var vw = window.innerWidth || (document.documentElement ? document.documentElement.clientWidth : 1280) || 1280;
            var vh = window.innerHeight || (document.documentElement ? document.documentElement.clientHeight : 720) || 720;
            rootNode.style.width = vw + 'px';
            rootNode.style.height = vh + 'px';

            if (!stageEl || !tableEl) return;
            var padX = 28;
            var topH = topEl ? (topEl.offsetHeight || 54) : 54;
            var barH = barEl ? (barEl.offsetHeight || 56) : 56;
            var availW = Math.max(320, vw - padX * 2);
            var availH = Math.max(200, vh - topH - barH - 22);

            stageEl.style.width = availW + 'px';
            stageEl.style.height = availH + 'px';
            tableEl.style.width = availW + 'px';
            tableEl.style.height = availH + 'px';

            var cols = layoutCount === 4 ? 2 : 3;
            var rows = 2;
            var gap = 6;
            var tdW = Math.floor((availW - gap * (cols + 1)) / cols);
            var tdH = Math.floor((availH - gap * (rows + 1)) / rows);
            if (tdW < 80) tdW = 80;
            if (tdH < 60) tdH = 60;

            var tds = tableEl.getElementsByTagName('td');
            for (var i = 0; i < tds.length; i++) {
                tds[i].style.width = tdW + 'px';
                tds[i].style.height = tdH + 'px';
            }
        }

        function onWinResize() {
            applyWallGeometry();
        }

        function ensureWorker(camKey) {
            if (!workers[camKey]) {
                workers[camKey] = {
                    cancel: null,
                    timer: null,
                    running: false,
                    isMjpeg: false,
                    activeIdx: 0,
                    blobs: ['', ''],
                    lastOkAt: 0,
                    fails: 0,
                    frames: 0,
                    winStart: Date.now(),
                    fps: 0,
                    lastDims: ''
                };
            }
            return workers[camKey];
        }

        function swapTileFrame(camKey, imgUrl, isBlob, actualQual, onDone) {
            if (destroyed || !imgUrl) {
                if (isBlob) safeRevokeBlobUrl(imgUrl, 50);
                if (onDone) onDone(false);
                return;
            }
            var ref = tileRefs[camKey];
            if (!ref || !ref.imgA || !ref.imgB) {
                if (isBlob) safeRevokeBlobUrl(imgUrl, 50);
                if (onDone) onDone(false);
                return;
            }
            var w = ensureWorker(camKey);
            var nextIdx = 1 - w.activeIdx;
            var nextImg = nextIdx === 0 ? ref.imgA : ref.imgB;
            var prevImg = nextIdx === 0 ? ref.imgB : ref.imgA;
            var oldBlob = w.blobs[nextIdx];

            nextImg.onload = function () {
                nextImg.onload = null;
                nextImg.onerror = null;
                if (destroyed) {
                    if (isBlob) safeRevokeBlobUrl(imgUrl, 50);
                    return;
                }
                w.blobs[nextIdx] = isBlob ? imgUrl : '';
                if (oldBlob && oldBlob !== imgUrl) {
                    safeRevokeBlobUrl(oldBlob, 1200);
                }
                nextImg.className = 'vk-multi-img vk-show';
                prevImg.className = 'vk-multi-img';
                w.activeIdx = nextIdx;
                w.lastOkAt = Date.now();
                w.fails = 0;

                w.frames += 1;
                var elap = (w.lastOkAt - w.winStart) / 1000;
                if (elap >= 1.8) {
                    w.fps = w.frames / elap;
                    w.frames = 0;
                    w.winStart = w.lastOkAt;
                }

                var nw = nextImg.naturalWidth || 0;
                var nh = nextImg.naturalHeight || 0;
                if (nw > 0 && nh > 0) {
                    w.lastDims = nw + '×' + nh;
                    observedMultiDims[multiQuality] = w.lastDims;
                    updateSubTitle(totalPagesCache);
                }

                if (ref.ph) ref.ph.style.display = 'none';
                var fpsStr = w.fps >= 0.3 ? (' · ' + w.fps.toFixed(1) + ' к/с') : '';
                var qLbl = (actualQual || multiQuality) === 'sub' ? 'SD' : 'HD';
                var qTag = qLbl + (w.lastDims ? (' ' + w.lastDims) : '');
                updateTileBadge(camKey, 'ok', 'LIVE ' + fmtClock(w.lastOkAt) + fpsStr, undefined, qTag);
                if (onDone) onDone(true);
            };
            nextImg.onerror = function () {
                nextImg.onload = null;
                nextImg.onerror = null;
                if (isBlob) safeRevokeBlobUrl(imgUrl, 100);
                if (onDone) onDone(false);
            };
            nextImg.src = imgUrl;
        }

        function startTileWorker(cam, myGen) {
            var key = cam.key;
            var w = ensureWorker(key);
            w.running = true;

            if (cam.deviceKind === 'cloud') {
                if (cam.cloudKind === 'hikconnect') {
                    function tickCloud() {
                        if (destroyed || paused || myGen !== multiGen || !w.running) { w.running = false; return; }
                        fetchHikConnectCloudSnapshot(cam, function (res) {
                            if (destroyed || paused || myGen !== multiGen || !w.running) return;
                            if (res && res.ok && res.url) {
                                swapTileFrame(key, res.url, Boolean(res.isBlob), 'main', function () {
                                    if (destroyed || paused || myGen !== multiGen || !w.running) return;
                                    w.timer = setTimeout(tickCloud, 2800);
                                });
                            } else {
                                updateTileBadge(key, 'wait', 'Hik-Connect', 'Облако Hik-Connect (OK — открыть)', 'CLOUD');
                                w.timer = setTimeout(tickCloud, 5000);
                            }
                        });
                    }
                    tickCloud();
                    return;
                }
                updateTileBadge(key, 'wait', 'Облако HLS', 'Облако HLS (OK — открыть)', 'CLOUD');
                w.running = false;
                return;
            }

            var useBridgeNow = shouldUseBridge() && (cam.source === 'bridge' || isValidPrivateIp(cam.ip));
            // Use true live MJPEG for 2x2 (4 tiles fits under HTTP/1.1 6-connection browser limit!)
            var wantBridgeMjpeg = useBridgeNow && runtimeState.bridgeFfmpeg && multiMode === 'mjpeg' && layoutCount <= 4;

            function startPollingLoop() {
                if (destroyed || paused || myGen !== multiGen || !w.running) {
                    w.running = false;
                    return;
                }
                w.isMjpeg = false;

                function tickTile() {
                    if (destroyed || paused || myGen !== multiGen || !w.running) {
                        w.running = false;
                        return;
                    }

                    if (useBridgeNow) {
                        getSnapshotUrlForCamera(cam, multiQuality, function (snapUrl) {
                            if (destroyed || paused || myGen !== multiGen || !w.running) return;
                            if (snapUrl) {
                                swapTileFrame(key, snapUrl, false, multiQuality, function (ok) {
                                    if (destroyed || paused || myGen !== multiGen || !w.running) return;
                                    if (!ok) {
                                        w.fails += 1;
                                        updateTileBadge(key, 'err', 'Ошибка', 'Нет кадра со шлюза');
                                    }
                                    // Warm live worker serves fresh frames in <5ms -> smooth 6-8 FPS!
                                    w.timer = setTimeout(tickTile, ok ? 120 : 1000);
                                });
                            } else {
                                w.fails += 1;
                                updateTileBadge(key, 'err', 'Нет связи', 'Нет кадра со шлюза');
                                w.timer = setTimeout(tickTile, 1200);
                            }
                        });
                        return;
                    }

                    w.cancel = fetchDirectCameraFrameSmart(cam, multiQuality, 4200, function (res) {
                        w.cancel = null;
                        if (destroyed || paused || myGen !== multiGen || !w.running) {
                            if (res && res.isBlob && res.url) safeRevokeBlobUrl(res.url, 50);
                            return;
                        }
                        if (res && res.ok && res.url) {
                            swapTileFrame(key, res.url, Boolean(res.isBlob), res.quality || multiQuality, function (ok) {
                                if (destroyed || paused || myGen !== multiGen || !w.running) return;
                                if (!ok) {
                                    w.fails += 1;
                                    updateTileBadge(key, 'err', 'Ошибка кадра', 'Ошибка декодирования кадра');
                                }
                                // Zero artificial throttle — pull next frame immediately!
                                w.timer = setTimeout(tickTile, ok ? 35 : 800);
                            });
                        } else {
                            w.fails += 1;
                            var isAuth = Boolean(res && res.authFailed);
                            var errTxt = isAuth ? 'Ошибка 401' : ((res && res.timeout) ? 'Таймаут' : 'Нет сигнала');
                            var phTxt = isAuth ? 'Ошибка пароля (401)' : ((res && res.timeout) ? 'Нет ответа камеры' : 'Нет сигнала');
                            updateTileBadge(key, 'err', errTxt, phTxt);
                            w.timer = setTimeout(tickTile, isAuth ? 2800 : 900);
                        }
                    });
                }

                tickTile();
            }

            // 1) Bridge Live MJPEG (1280x720 HD @ 12 FPS or 640x360 SD @ 10 FPS!)
            if (wantBridgeMjpeg) {
                var refB = tileRefs[key];
                if (!refB || !refB.imgA) return;
                w.isMjpeg = true;
                updateTileBadge(key, 'wait', 'MJPEG...', 'Подключение живого видео...', multiQuality === 'sub' ? 'SD 10 к/с' : 'HD 12 к/с');
                getMjpegUrlForCamera(cam, multiQuality, false, function (mUrl) {
                    if (destroyed || paused || myGen !== multiGen || !w.running) return;
                    if (!mUrl) {
                        startPollingLoop();
                        return;
                    }
                    var settledB = false;
                    var fallbackTimerB = setTimeout(function () {
                        if (settledB || destroyed || paused || myGen !== multiGen || !w.running) return;
                        settledB = true;
                        clearTileImgs(key);
                        startPollingLoop();
                    }, 5500);

                    refB.imgA.onload = function () {
                        if (destroyed || paused || myGen !== multiGen || !w.running) return;
                        settledB = true;
                        clearTimeout(fallbackTimerB);
                        refB.imgA.className = 'vk-multi-img vk-show';
                        if (refB.imgB) refB.imgB.className = 'vk-multi-img';
                        if (refB.ph) refB.ph.style.display = 'none';
                        var bw = refB.imgA.naturalWidth || (multiQuality === 'sub' ? 640 : 1280);
                        var bh = refB.imgA.naturalHeight || (multiQuality === 'sub' ? 360 : 720);
                        var bLbl = (multiQuality === 'sub' ? 'SD ' : 'HD ') + bw + '×' + bh;
                        updateTileBadge(key, 'ok', 'MJPEG LIVE · ' + (multiQuality === 'sub' ? '10 к/с' : '12 к/с'), undefined, bLbl);
                    };
                    refB.imgA.onerror = function () {
                        if (destroyed || paused || myGen !== multiGen || !w.running) return;
                        settledB = true;
                        clearTimeout(fallbackTimerB);
                        clearTileImgs(key);
                        startPollingLoop();
                    };
                    refB.imgA.src = mUrl;
                });
                return;
            }

            // 2) Direct native Hikvision MJPEG with automatic fallback to fast parallel frames
            if (!useBridgeNow && multiMode === 'mjpeg') {
                var refD = tileRefs[key];
                if (!refD || !refD.imgA) return;
                w.isMjpeg = true;
                updateTileBadge(key, 'wait', 'MJPEG...', 'Подключение MJPEG...');
                var mjpegUrl = buildHikvisionMjpegUrl(cam, multiQuality, true);
                var sep = mjpegUrl.indexOf('?') >= 0 ? '&' : '?';
                var settledD = false;
                var fallbackTimerD = setTimeout(function () {
                    if (settledD || destroyed || paused || myGen !== multiGen || !w.running) return;
                    settledD = true;
                    clearTileImgs(key);
                    startPollingLoop();
                }, 3200);
                refD.imgA.onload = function () {
                    if (destroyed || paused || myGen !== multiGen || !w.running) return;
                    settledD = true;
                    clearTimeout(fallbackTimerD);
                    refD.imgA.className = 'vk-multi-img vk-show';
                    if (refD.imgB) refD.imgB.className = 'vk-multi-img';
                    if (refD.ph) refD.ph.style.display = 'none';
                    var dw = refD.imgA.naturalWidth || 0;
                    var dh = refD.imgA.naturalHeight || 0;
                    var dTag = (multiQuality === 'sub' ? 'SD' : 'HD') + (dw > 0 ? (' ' + dw + '×' + dh) : '');
                    updateTileBadge(key, 'ok', 'MJPEG LIVE', undefined, dTag);
                };
                refD.imgA.onerror = function () {
                    if (destroyed || paused || myGen !== multiGen || !w.running) return;
                    settledD = true;
                    clearTimeout(fallbackTimerD);
                    clearTileImgs(key);
                    startPollingLoop();
                };
                refD.imgA.src = mjpegUrl + sep + '_t=' + Date.now();
                return;
            }

            startPollingLoop();
        }

        function startAllParallelWorkers(slice) {
            stopAllWorkers();
            if (destroyed || paused || !slice || !slice.length) return;
            workersActive = true;
            var myGen = multiGen;
            for (var i = 0; i < slice.length; i++) {
                startTileWorker(slice[i], myGen);
            }
        }

        function updateSubTitle(totalPages) {
            totalPagesCache = totalPages || totalPagesCache || 1;
            if (!subTitleEl) return;
            var isBridge = shouldUseBridge();
            var modeLbl = isBridge
                ? (runtimeState.bridgeFfmpeg && multiMode === 'mjpeg' && layoutCount <= 4 ? 'Шлюз Живой MJPEG 12 к/с' : 'Шлюз 16:9 (быстрый поток)')
                : getMultiModeLabel(multiMode);
            var sameDimsHint = '';
            if (!isBridge && observedMultiDims.main && observedMultiDims.sub && observedMultiDims.main === observedMultiDims.sub) {
                sameDimsHint = ' · DVR отдаёт одинаковый JPEG ' + observedMultiDims.main + ' (подключите ПК Vektor NVR для 720p/1080p 12 к/с)';
            }
            subTitleEl.textContent = 'Стр. ' + (pageIndex + 1) + '/' + totalPagesCache +
                ' · ' + (multiQuality === 'main' ? 'HD' : 'SD') +
                ' · ' + modeLbl +
                sameDimsHint +
                (sameDimsHint ? '' : ' · OK — открыть на весь экран');
        }

        function renderMulti() {
            stopAllWorkers();
            tileRefs = {};
            wall.empty();
            stageEl = null;
            tableEl = null;
            topEl = null;
            barEl = null;
            subTitleEl = null;

            var cameras = getAllCameras();
            var totalPages = Math.max(1, Math.ceil(cameras.length / layoutCount));
            totalPagesCache = totalPages;
            if (pageIndex >= totalPages) pageIndex = 0;

            var start = pageIndex * layoutCount;
            var slice = cameras.slice(start, start + layoutCount);
            lastSlice = slice;

            var top = $(
                '<div class="vk-multi-top">' +
                    '<div class="vk-multi-title-wrap">' +
                        '<div class="vk-multi-title">Мультиэкран · ' + (layoutCount === 4 ? '2×2' : '3×2') + '</div>' +
                        '<div class="vk-multi-sub"></div>' +
                    '</div>' +
                    '<div class="vk-tv-toolbar" id="vk-multi-top-actions"></div>' +
                '</div>'
            );
            topEl = top[0];
            subTitleEl = top.find('.vk-multi-sub')[0] || null;
            updateSubTitle(totalPages);

            var topActions = top.find('#vk-multi-top-actions');
            var bCloud = $('<div class="vk-tv-btn selector"><span>Облако Hik-Connect</span></div>');
            bCloud.on('hover:enter', function () {
                stopAllWorkers();
                openCloudSettingsModal(function () {
                    renderMulti();
                    bindCtrl();
                }, function () {
                    if (!paused && lastSlice.length) startAllParallelWorkers(lastSlice);
                    bindCtrl();
                });
            });
            topActions.append(bCloud);

            var bBackTop = $('<div class="vk-tv-btn selector"><span>Назад</span></div>');
            bBackTop.on('hover:enter', function () { Lampa.Activity.backward(); });
            topActions.append(bBackTop);
            wall.append(top);

            if (slice.length === 0) {
                var emptyBox = $('<div class="vk-tv-empty"><h2>Камеры не добавлены</h2><p>Нажмите «Облако Hik-Connect» сверху или добавьте регистратор в разделе «Сканер и DVR».</p></div>');
                wall.append(emptyBox);
                applyWallGeometry();
                return;
            }

            var stage = $('<div class="vk-multi-stage"></div>');
            stageEl = stage[0];
            var table = document.createElement('table');
            table.className = 'vk-multi-table';
            var tbody = document.createElement('tbody');
            tableEl = table;

            var cols = layoutCount === 4 ? 2 : 3;
            var rows = 2;

            for (var r = 0; r < rows; r++) {
                var tr = document.createElement('tr');
                for (var c = 0; c < cols; c++) {
                    var idx = r * cols + c;
                    var td = document.createElement('td');
                    td.className = 'vk-multi-td';

                    if (idx < slice.length) {
                        (function (cam) {
                            var initStatus = cam.deviceKind === 'cloud'
                                ? 'Облако Hik-Connect (OK — открыть)'
                                : 'Подключение видео...';
                            var cell = document.createElement('div');
                            cell.className = 'vk-multi-cell selector' + (fitMode === 'contain' ? ' vk-fit-contain' : '');

                            var imgA = document.createElement('img');
                            imgA.className = 'vk-multi-img';
                            imgA.alt = cam.name;
                            var imgB = document.createElement('img');
                            imgB.className = 'vk-multi-img';
                            imgB.alt = cam.name;

                            var ph = document.createElement('div');
                            ph.className = 'vk-multi-ph';
                            var phName = document.createElement('div');
                            phName.style.fontWeight = '600';
                            phName.style.color = '#E2E8F0';
                            phName.textContent = cam.name;
                            var phStatus = document.createElement('div');
                            phStatus.style.fontSize = '0.88em';
                            phStatus.style.color = '#94A3B8';
                            phStatus.textContent = initStatus;
                            ph.appendChild(phName);
                            ph.appendChild(phStatus);

                            var osdTop = document.createElement('div');
                            osdTop.className = 'vk-multi-osd-top';
                            var osdName = document.createElement('span');
                            osdName.textContent = cam.name;
                            var osdCh = document.createElement('span');
                            osdCh.textContent = 'CH ' + pad2(cam.channelNumber);
                            osdTop.appendChild(osdName);
                            osdTop.appendChild(osdCh);

                            var osdBot = document.createElement('div');
                            osdBot.className = 'vk-multi-osd-bot';
                            var leftBot = document.createElement('span');
                            var dot = document.createElement('span');
                            dot.className = 'vk-multi-dot-wait';
                            dot.textContent = '●';
                            var timeEl = document.createElement('span');
                            timeEl.style.marginLeft = '0.35em';
                            timeEl.textContent = cam.deviceKind === 'cloud' ? 'Облако' : 'Подключение...';
                            leftBot.appendChild(dot);
                            leftBot.appendChild(timeEl);

                            var rightBot = document.createElement('span');
                            rightBot.textContent = multiQuality === 'main' ? 'HD' : 'SD';
                            osdBot.appendChild(leftBot);
                            osdBot.appendChild(rightBot);

                            cell.appendChild(imgA);
                            cell.appendChild(imgB);
                            cell.appendChild(ph);
                            cell.appendChild(osdTop);
                            cell.appendChild(osdBot);

                            tileRefs[cam.key] = {
                                cell: cell,
                                imgA: imgA,
                                imgB: imgB,
                                ph: ph,
                                statusEl: phStatus,
                                dot: dot,
                                timeEl: timeEl,
                                qualEl: rightBot
                            };

                            $(cell).on('hover:enter', function () {
                                stopAllWorkers();
                                playLiveCamera(cam, cameras);
                            });

                            td.appendChild(cell);
                        })(slice[idx]);
                    } else {
                        var emptyCell = document.createElement('div');
                        emptyCell.className = 'vk-multi-cell';
                        emptyCell.style.opacity = '0.35';
                        var emptyPh = document.createElement('div');
                        emptyPh.className = 'vk-multi-ph';
                        emptyPh.textContent = 'Свободный слот';
                        emptyCell.appendChild(emptyPh);
                        td.appendChild(emptyCell);
                    }

                    tr.appendChild(td);
                }
                tbody.appendChild(tr);
            }
            table.appendChild(tbody);
            stage.append(table);
            wall.append(stage);

            var bar = $('<div class="vk-multi-bar"></div>');
            barEl = bar[0];

            function makeBtn(label, active, onClick) {
                var b = $('<div class="vk-tv-btn selector' + (active ? ' vk-active' : '') + '"><span>' + escHtml(label) + '</span></div>');
                b.on('hover:enter', onClick);
                bar.append(b);
                return b;
            }

            makeBtn('4 камеры (2×2)', layoutCount === 4, function () {
                if (layoutCount === 4) return;
                layoutCount = 4;
                pageIndex = 0;
                renderMulti();
                bindCtrl();
            });
            makeBtn('6 камер (3×2)', layoutCount === 6, function () {
                if (layoutCount === 6) return;
                layoutCount = 6;
                pageIndex = 0;
                renderMulti();
                bindCtrl();
            });
            var bQual = makeBtn('Поток: ' + (multiQuality === 'main' ? 'HD' : 'SD'), multiQuality === 'main', function () {
                multiQuality = multiQuality === 'main' ? 'sub' : 'main';
                setPref(KEYS.QUALITY, multiQuality);
                var nodeQ = bQual && bQual[0];
                var spansQ = nodeQ ? nodeQ.getElementsByTagName('span') : null;
                if (spansQ && spansQ[0]) spansQ[0].textContent = 'Поток: ' + (multiQuality === 'main' ? 'HD' : 'SD');
                if (nodeQ) nodeQ.className = 'vk-tv-btn selector' + (multiQuality === 'main' ? ' vk-active' : '');
                for (var tk in tileRefs) {
                    if (tileRefs.hasOwnProperty(tk) && tileRefs[tk] && tileRefs[tk].qualEl) {
                        tileRefs[tk].qualEl.textContent = multiQuality === 'main' ? 'HD' : 'SD';
                    }
                }
                updateSubTitle(totalPages);
                notify('Мультиэкран: переключено на ' + (multiQuality === 'main' ? 'HD (основной поток)' : 'SD (лёгкий поток)'));
                if (!paused && lastSlice.length) startAllParallelWorkers(lastSlice);
            });
            var bMode = makeBtn('Режим: ' + getMultiModeLabel(multiMode), false, function () {
                multiMode = multiMode === 'mjpeg' ? 'parallel' : 'mjpeg';
                setPref(KEYS.MULTI_MODE, multiMode);
                var nodeM = bMode && bMode[0];
                var spansM = nodeM ? nodeM.getElementsByTagName('span') : null;
                if (spansM && spansM[0]) spansM[0].textContent = 'Режим: ' + getMultiModeLabel(multiMode);
                updateSubTitle(totalPages);
                if (!paused && lastSlice.length) startAllParallelWorkers(lastSlice);
            });
            var bFit = makeBtn('Экран: ' + (fitMode === 'contain' ? 'Оригинал' : '16:9'), false, function () {
                fitMode = fitMode === 'contain' ? 'fill' : 'contain';
                for (var k in tileRefs) {
                    if (tileRefs.hasOwnProperty(k) && tileRefs[k] && tileRefs[k].cell) {
                        var cls = tileRefs[k].cell.className.replace(/\s*vk-fit-contain\b/g, '');
                        tileRefs[k].cell.className = fitMode === 'contain' ? (cls + ' vk-fit-contain') : cls;
                    }
                }
                var node = bFit && bFit[0];
                var spans = node ? node.getElementsByTagName('span') : null;
                if (spans && spans[0]) spans[0].textContent = 'Экран: ' + (fitMode === 'contain' ? 'Оригинал' : '16:9');
            });

            var bPause = makeBtn(paused ? 'Старт' : 'Пауза', paused, function () {
                paused = !paused;
                var node = bPause && bPause[0];
                var spans = node ? node.getElementsByTagName('span') : null;
                if (spans && spans[0]) spans[0].textContent = paused ? 'Старт' : 'Пауза';
                if (node) node.className = 'vk-tv-btn selector' + (paused ? ' vk-active' : '');
                if (paused) stopAllWorkers();
                else startAllParallelWorkers(lastSlice);
            });

            if (totalPages > 1) {
                makeBtn('След. каналы (' + (pageIndex + 1) + '/' + totalPages + ')', false, function () {
                    pageIndex = (pageIndex + 1) % totalPages;
                    renderMulti();
                    bindCtrl();
                });
            }

            wall.append(bar);
            applyWallGeometry();
            setTimeout(function () { if (!destroyed) applyWallGeometry(); }, 60);
            startAllParallelWorkers(slice);
        }

        function bindCtrl() {
            Lampa.Controller.add('content', {
                toggle: function () {
                    Lampa.Controller.collectionSet(wall);
                    Lampa.Controller.collectionFocus(false, wall);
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
            if (window.addEventListener) window.addEventListener('resize', onWinResize);
            setChrome(true);
            renderMulti();
            this.activity.toggle();
            return this.render();
        };
        this.start = function () {
            setChrome(true);
            applyWallGeometry();
            if (!workersActive && !paused && lastSlice.length > 0) startAllParallelWorkers(lastSlice);
            bindCtrl();
        };
        this.pause = function () { setChrome(false); stopAllWorkers(); };
        this.stop = function () { setChrome(false); stopAllWorkers(); };
        this.render = function () { return wall; };
        this.destroy = function () {
            destroyed = true;
            setChrome(false);
            if (window.removeEventListener) window.removeEventListener('resize', onWinResize);
            stopAllWorkers();
            tileRefs = {};
            wall.remove();
        };
    }

    // -------------------------------------------------------------------------
    // Shared Archive Timeline Helpers (Zoomable Scrubber)
    // -------------------------------------------------------------------------

    var ARCHIVE_ZOOM_LEVELS = [
        { mult: 1,  spanMin: 1440, stepMin: 15,  label: '1× · 24ч' },
        { mult: 2,  spanMin: 720,  stepMin: 10,  label: '2× · 12ч' },
        { mult: 4,  spanMin: 360,  stepMin: 5,   label: '4× · 6ч' },
        { mult: 12, spanMin: 120,  stepMin: 2,   label: '12× · 2ч' },
        { mult: 24, spanMin: 60,   stepMin: 1,   label: '24× · 1ч' },
        { mult: 48, spanMin: 30,   stepMin: 0.5, label: '48× · 30м' }
    ];

    function clampArchiveMinute(m) {
        if (isNaN(m) || m < 0) return 0;
        if (m > 1439.5) return 1439.5;
        return m;
    }

    function formatMinuteOfDay(minVal, includeSec) {
        var totalSec = Math.max(0, Math.min(86399, Math.round((Number(minVal) || 0) * 60)));
        var hh = Math.floor(totalSec / 3600);
        var mm = Math.floor((totalSec % 3600) / 60);
        var ss = totalSec % 60;
        if (includeSec || ss > 0) return pad2(hh) + ':' + pad2(mm) + ':' + pad2(ss);
        return pad2(hh) + ':' + pad2(mm);
    }

    function getDayStartMs(dateYmd) {
        var parts = String(dateYmd || formatLocalDateYmd(new Date())).split('-');
        return new Date(parseInt(parts[0], 10), (parseInt(parts[1], 10) || 1) - 1, parseInt(parts[2], 10) || 1, 0, 0, 0).getTime();
    }

    function getSegmentMinuteRange(seg, dayStartMs) {
        var sMin = typeof seg.startMinute === 'number' ? seg.startMinute : 0;
        var eMin = typeof seg.endMinute === 'number' ? seg.endMinute : (sMin + 1);
        if (seg.startTime && seg.endTime && dayStartMs) {
            var sMs = Date.parse(seg.startTime);
            var eMs = Date.parse(seg.endTime);
            if (!isNaN(sMs) && !isNaN(eMs)) {
                sMin = Math.max(0, Math.min(1440, (sMs - dayStartMs) / 60000));
                eMin = Math.max(sMin + 0.1, Math.min(1440, (eMs - dayStartMs) / 60000));
            }
        }
        return { start: sMin, end: eMin };
    }

    function findSegmentAtMinute(list, minVal, dayStartMs) {
        if (!list || !list.length) return null;
        for (var i = 0; i < list.length; i++) {
            var r = getSegmentMinuteRange(list[i], dayStartMs);
            if (minVal >= r.start - 0.15 && minVal <= r.end + 0.15) return list[i];
        }
        return null;
    }

    function findNearestSegment(list, minVal, dayStartMs) {
        if (!list || !list.length) return null;
        var nextHit = null;
        var nextDiff = 1e9;
        var bestAny = null;
        var bestDist = 1e9;
        for (var i = 0; i < list.length; i++) {
            var seg = list[i];
            var r = getSegmentMinuteRange(seg, dayStartMs);
            if (minVal >= r.start && minVal <= r.end) return seg;
            if (r.start >= minVal) {
                var fd = r.start - minVal;
                if (fd < nextDiff) {
                    nextDiff = fd;
                    nextHit = seg;
                }
            }
            var dist = Math.min(Math.abs(minVal - r.start), Math.abs(minVal - r.end));
            if (dist < bestDist) {
                bestDist = dist;
                bestAny = seg;
            }
        }
        if (nextHit && nextDiff <= 60) return nextHit;
        return bestAny;
    }

    function rewritePlaybackUriStartTime(uri, targetDate, clockMode) {
        if (!uri || !/^rtsp:\/\//i.test(uri)) return '';
        var clean = String(uri).replace(/&amp;/g, '&');
        var newStamp = formatCompactDvrTime(targetDate, clockMode);
        if (/([?&])starttime=[^&]*/i.test(clean)) {
            return clean.replace(/([?&])starttime=[^&]*/i, '$1starttime=' + newStamp);
        }
        return clean;
    }

    function buildSegmentAtMinute(dateYmd, minVal, list, cam) {
        var dayStartMs = getDayStartMs(dateYmd);
        var clkMode = cam ? getDvrClockMode(cam) : 'local_z';
        var hit = findSegmentAtMinute(list, minVal, dayStartMs);
        var targetMs = dayStartMs + Math.round(clampArchiveMinute(minVal) * 60000);
        if (!hit && list && list.length > 0) {
            var nearest = findNearestSegment(list, minVal, dayStartMs);
            if (nearest) return nearest;
        }
        if (hit) {
            var segClk = hit.clockMode || clkMode;
            var hitStartMs = Date.parse(hit.startTime);
            var hitEndMs = Date.parse(hit.endTime);
            if (!isNaN(hitStartMs) && !isNaN(hitEndMs)) {
                // If cursor is close to segment start (< 30s) or at very end, play original segment URI untouched
                if (Math.abs(targetMs - hitStartMs) <= 30000 || targetMs >= hitEndMs - 5000) return hit;
                var slicedStartMs = Math.max(hitStartMs, Math.min(hitEndMs - 5000, targetMs));
                var endMs = Math.max(slicedStartMs + 60000, hitEndMs);
                // Preserve &name=...&size=... from DVR search result (required by Hikvision /ContentMgmt/download!)
                var slicedUri = rewritePlaybackUriStartTime(hit.playbackUri, new Date(slicedStartMs), segClk);
                return {
                    id: 'scrub-' + slicedStartMs,
                    trackId: hit.trackId || '',
                    channelNumber: hit.channelNumber || 1,
                    startTime: new Date(slicedStartMs).toISOString(),
                    endTime: new Date(endMs).toISOString(),
                    durationSec: Math.max(15, Math.round((endMs - slicedStartMs) / 1000)),
                    sizeBytes: hit.sizeBytes || 0,
                    recordType: hit.recordType || 'continuous',
                    clockMode: segClk,
                    playbackUri: slicedUri,
                    originalPlaybackUri: hit.playbackUri || ''
                };
            }
            return hit;
        }
        var endDefaultMs = targetMs + 30 * 60000;
        return {
            id: 'scrub-' + targetMs,
            startTime: new Date(targetMs).toISOString(),
            endTime: new Date(endDefaultMs).toISOString(),
            durationSec: 1800,
            sizeBytes: 0,
            recordType: 'continuous',
            clockMode: clkMode,
            playbackUri: '',
            originalPlaybackUri: ''
        };
    }

    function paintZoomableTimelineDom(barNode, hoursNode, list, dayStartMs, zoomIdx, viewStartMin, cursorMin) {
        if (!barNode) return;
        var z = ARCHIVE_ZOOM_LEVELS[zoomIdx] || ARCHIVE_ZOOM_LEVELS[0];
        var span = z.spanMin;
        var vStart = Math.max(0, Math.min(1440 - span, viewStartMin));
        var vEnd = vStart + span;

        var segHtml = '';
        for (var i = 0; i < (list || []).length; i++) {
            var seg = list[i];
            var r = getSegmentMinuteRange(seg, dayStartMs);
            if (r.end < vStart || r.start > vEnd) continue;
            var clStart = Math.max(vStart, r.start);
            var clEnd = Math.min(vEnd, r.end);
            var leftPct = ((clStart - vStart) / span) * 100;
            var widthPct = Math.max(0.35, ((clEnd - clStart) / span) * 100);
            var cls = seg.recordType === 'alarm' ? 'vk-alarm' : (seg.recordType === 'motion' ? 'vk-motion' : '');
            segHtml += '<div class="vk-tv-timeline-seg ' + cls + '" style="left:' + leftPct.toFixed(2) + '%;width:' + widthPct.toFixed(2) + '%;"></div>';
        }
        var curPct = Math.max(0, Math.min(100, ((cursorMin - vStart) / span) * 100));
        segHtml += '<div class="vk-tl-cursor" style="left:' + curPct.toFixed(2) + '%;"><div class="vk-tl-cursor-cap"></div></div>';
        barNode.innerHTML = segHtml;

        if (hoursNode) {
            var tickHtml = '';
            var ticks = 8;
            for (var t = 0; t <= ticks; t++) {
                var tm = vStart + (span * t) / ticks;
                var hh = Math.floor(tm / 60);
                var mm = Math.round(tm % 60);
                if (mm >= 60) { hh += 1; mm = 0; }
                tickHtml += '<span>' + pad2(hh) + ':' + pad2(mm) + '</span>';
            }
            hoursNode.innerHTML = tickHtml;
        }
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
        var timeRange = { id: 'all', label: 'Весь день (00–24)', startHour: 0, endHour: 24 };
        var filterType = 'all';
        var loading = false;
        var segments = [];
        var totalMatchesOnDvr = 0;
        var loadedRangeStart = 0;
        var loadedRangeEnd = 0;
        var searchError = '';
        var destroyed = false;

        // Interactive zoomable scrubber state
        var zoomIdx = 0;
        var viewStartMin = 0;
        var cursorMin = 720;
        var currentFiltered = [];
        var activeScrubberEl = null;
        var activeBarNode = null;
        var activeHoursNode = null;
        var activeTimeNode = null;
        var activeZoomNode = null;
        var activeSegInfoNode = null;
        var activePlayBtnLabel = null;

        var TIME_PRESETS = [
            { id: 'all', label: 'Весь день', startHour: 0, endHour: 24 },
            { id: 'night', label: 'Ночь 00–06', startHour: 0, endHour: 6 },
            { id: 'morning', label: 'Утро 06–12', startHour: 6, endHour: 12 },
            { id: 'day', label: 'День 12–18', startHour: 12, endHour: 18 },
            { id: 'evening', label: 'Вечер 18–24', startHour: 18, endHour: 24 }
        ];

        function clampViewportToCursor() {
            var z = ARCHIVE_ZOOM_LEVELS[zoomIdx] || ARCHIVE_ZOOM_LEVELS[0];
            var span = z.spanMin;
            cursorMin = clampArchiveMinute(cursorMin);
            if (cursorMin < viewStartMin) {
                viewStartMin = Math.max(0, cursorMin - span * 0.15);
            } else if (cursorMin > viewStartMin + span) {
                viewStartMin = Math.min(1440 - span, cursorMin - span * 0.85);
            }
            viewStartMin = Math.max(0, Math.min(1440 - span, viewStartMin));
        }

        function setZoomLevel(nextIdx) {
            var clamped = Math.max(0, Math.min(ARCHIVE_ZOOM_LEVELS.length - 1, nextIdx));
            zoomIdx = clamped;
            var span = ARCHIVE_ZOOM_LEVELS[zoomIdx].spanMin;
            viewStartMin = Math.max(0, Math.min(1440 - span, cursorMin - span / 2));
            paintTimelineInPlace();
        }

        function scrubTimelineBy(deltaMin) {
            cursorMin = clampArchiveMinute(cursorMin + deltaMin);
            clampViewportToCursor();
            paintTimelineInPlace();
        }

        function paintTimelineInPlace() {
            if (!activeBarNode) return;
            var dayStartMs = getDayStartMs(selectedDate);
            var z = ARCHIVE_ZOOM_LEVELS[zoomIdx] || ARCHIVE_ZOOM_LEVELS[0];
            paintZoomableTimelineDom(activeBarNode, activeHoursNode, currentFiltered, dayStartMs, zoomIdx, viewStartMin, cursorMin);
            var timeStr = formatMinuteOfDay(cursorMin, z.stepMin < 1);
            if (activeTimeNode) activeTimeNode.textContent = 'Курсор: ' + timeStr;
            if (activeZoomNode) activeZoomNode.textContent = 'Зум ' + z.label + ' · шаг ' + (z.stepMin < 1 ? '30с' : (z.stepMin + 'м'));
            if (activePlayBtnLabel) activePlayBtnLabel.textContent = '▶ Смотреть с ' + timeStr;
            if (activeSegInfoNode) {
                var hit = findSegmentAtMinute(currentFiltered, cursorMin, dayStartMs);
                if (hit) {
                    var tLbl = hit.recordType === 'alarm' ? 'Тревога' : (hit.recordType === 'motion' ? 'Движение' : 'Запись');
                    activeSegInfoNode.textContent = tLbl + ': ' + formatIsoToLocalHms(hit.startTime) + '–' + formatIsoToLocalHms(hit.endTime);
                } else {
                    var near = findNearestSegment(currentFiltered, cursorMin, dayStartMs);
                    if (near) {
                        activeSegInfoNode.textContent = 'Нет записи в ' + timeStr + ' · ближайшая: ' + formatIsoToLocalHms(near.startTime) + '–' + formatIsoToLocalHms(near.endTime);
                    } else {
                        activeSegInfoNode.textContent = 'Прямой переход по треку на ' + timeStr;
                    }
                }
            }
        }

        function playAtCursor() {
            if (!selectedCam) return;
            var segToPlay = buildSegmentAtMinute(selectedDate, cursorMin, currentFiltered, selectedCam);
            playHikvisionArchiveSegment(selectedCam, segToPlay, currentFiltered, selectedDate);
        }

        function syncViewportToTimeRange() {
            var startH = timeRange.startHour || 0;
            var endH = timeRange.endHour || 24;
            var spanH = Math.max(1, endH - startH);
            if (spanH <= 1) zoomIdx = 4;      // 24x (1h)
            else if (spanH <= 2) zoomIdx = 3; // 12x (2h)
            else if (spanH <= 6) zoomIdx = 2; // 4x (6h)
            else if (spanH <= 12) zoomIdx = 1;// 2x (12h)
            else zoomIdx = 0;                 // 1x (24h)
            var spanMin = ARCHIVE_ZOOM_LEVELS[zoomIdx].spanMin;
            var winMinStart = startH * 60;
            var winMinEnd = endH * 60;
            viewStartMin = Math.max(0, Math.min(1440 - spanMin, winMinStart));
            if (segments.length > 0) {
                var dayStartMs = getDayStartMs(selectedDate);
                var chosen = null;
                for (var si = segments.length - 1; si >= 0; si--) {
                    var sr = getSegmentMinuteRange(segments[si], dayStartMs);
                    if (sr.end >= winMinStart && sr.start <= winMinEnd) {
                        chosen = sr;
                        break;
                    }
                }
                if (chosen) {
                    cursorMin = clampArchiveMinute(Math.max(winMinStart, Math.min(winMinEnd - 1, chosen.start)));
                } else {
                    cursorMin = clampArchiveMinute(viewStartMin + spanMin / 2);
                }
            } else {
                cursorMin = clampArchiveMinute(viewStartMin + spanMin / 2);
            }
            clampViewportToCursor();
        }

        function buildDateChoices() {
            var arr = [];
            for (var i = 0; i < 14; i++) {
                arr.push(formatLocalDateYmd(new Date(Date.now() - i * 86400000)));
            }
            return arr;
        }

        function loadSegments(forceClockMode) {
            if (!selectedCam) {
                renderArchive();
                bindCtrl();
                return;
            }
            var reqStartH = timeRange.startHour;
            var reqEndH = timeRange.endHour;
            loading = true;
            searchError = '';
            segments = [];
            totalMatchesOnDvr = 0;
            loadedRangeStart = 0;
            loadedRangeEnd = 0;
            renderArchive();
            bindCtrl();

            queryHikvisionArchive(selectedCam, selectedDate, {
                startHour: reqStartH,
                endHour: reqEndH,
                forceClockMode: Boolean(forceClockMode)
            }, function (res) {
                if (destroyed) return;
                loading = false;
                if (res && res.ok) {
                    segments = Object.prototype.toString.call(res.items) === '[object Array]' ? res.items : [];
                    totalMatchesOnDvr = Number(res.totalMatches) || segments.length;
                    loadedRangeStart = reqStartH;
                    loadedRangeEnd = reqEndH;
                    searchError = '';
                } else {
                    segments = [];
                    totalMatchesOnDvr = 0;
                    loadedRangeStart = 0;
                    loadedRangeEnd = 0;
                    searchError = (res && res.error) ? res.error : 'Не удалось загрузить список записей с Hikvision';
                }
                syncViewportToTimeRange();
                renderArchive();
                bindCtrl();
            });
        }

        function openTimeJumpPrompt() {
            if (!selectedCam) return;
            var wrap = $('<div class="vk-tv-list" style="padding:0.3em 0;"></div>');

            var manualRow = $(
                '<div class="vk-tv-row selector" style="background:#2563EB;border-color:#3B82F6;">' +
                    '<div class="vk-tv-row-main">' +
                        '<div class="vk-tv-row-title">Ввести точное время (ЧЧ:ММ)</div>' +
                        '<div class="vk-tv-row-sub">Сразу запустить запись с указанной минуты на регистраторе</div>' +
                    '</div>' +
                    '<div class="vk-tv-row-right">Клавиатура</div>' +
                '</div>'
            );
            manualRow.on('hover:enter', function () {
                Lampa.Modal.close();
                Lampa.Input.edit({
                    title: 'Время начала на регистраторе (ЧЧ:ММ)',
                    value: formatMinuteOfDay(cursorMin, false),
                    free: true,
                    nosave: true
                }, function (val) {
                    var m = String(val || '').trim().match(/^(\d{1,2})[:.](\d{2})$/);
                    if (!m) {
                        notify('Введите время в формате ЧЧ:ММ, например 14:30');
                        bindCtrl();
                        return;
                    }
                    var hh = Math.min(23, Math.max(0, parseInt(m[1], 10)));
                    var mm = Math.min(59, Math.max(0, parseInt(m[2], 10)));
                    cursorMin = clampArchiveMinute(hh * 60 + mm);
                    clampViewportToCursor();
                    paintTimelineInPlace();
                    playAtCursor();
                });
            });
            wrap.append(manualRow);

            var todayYmd = formatLocalDateYmd(new Date());
            var maxHour = selectedDate === todayYmd ? new Date().getHours() : 23;
            for (var hr = maxHour; hr >= 0; hr--) {
                (function (h) {
                    var activeH = timeRange.id === ('hour-' + h);
                    var hLabel = pad2(h) + ':00 — ' + pad2(h + 1) + ':00';
                    var hRow = $(
                        '<div class="vk-tv-row selector" style="' + (activeH ? 'border-color:#2563EB;background:#13203A;' : '') + '">' +
                            '<div class="vk-tv-row-main">' +
                                '<div class="vk-tv-row-title">Показать записи за ' + hLabel + '</div>' +
                                '<div class="vk-tv-row-sub">Загружает все отрезки именно за этот час без обрезки</div>' +
                            '</div>' +
                            '<div class="vk-tv-row-right">' + (activeH ? 'Выбрано' : 'Открыть') + '</div>' +
                        '</div>'
                    );
                    hRow.on('hover:enter', function () {
                        timeRange = { id: 'hour-' + h, label: pad2(h) + ':00–' + pad2(h + 1) + ':00', startHour: h, endHour: h + 1 };
                        Lampa.Modal.close();
                        loadSegments();
                    });
                    wrap.append(hRow);
                })(hr);
            }

            Lampa.Modal.open({
                title: 'Выбор часа · ' + formatDisplayDate(selectedDate),
                html: wrap,
                size: 'medium',
                onBack: function () { Lampa.Modal.close(); Lampa.Controller.toggle('content'); }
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
                        timeRange = { id: 'all', label: 'Весь день (00–24)', startHour: 0, endHour: 24 };
                        Lampa.Modal.close();
                        loadSegments(false);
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
                        timeRange = { id: 'all', label: 'Весь день (00–24)', startHour: 0, endHour: 24 };
                        Lampa.Modal.close();
                        loadSegments(false);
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
                        timeRange = { id: 'all', label: 'Весь день (00–24)', startHour: 0, endHour: 24 };
                        loadSegments(false);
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
            activeScrubberEl = null;
            activeBarNode = null;
            activeHoursNode = null;
            activeTimeNode = null;
            activeZoomNode = null;
            activeSegInfoNode = null;
            activePlayBtnLabel = null;

            var filtered = [];
            var motionCount = 0;
            var contCount = 0;
            for (var fi0 = 0; fi0 < segments.length; fi0++) {
                var seg0 = segments[fi0];
                var isMot = (seg0.recordType === 'motion' || seg0.recordType === 'alarm');
                if (isMot) motionCount += 1;
                else contCount += 1;
                if (filterType === 'all') filtered.push(seg0);
                else if (filterType === 'motion' && isMot) filtered.push(seg0);
                else if (filterType === 'continuous' && !isMot) filtered.push(seg0);
            }
            currentFiltered = filtered;

            var header = $(
                '<div class="vk-tv-header">' +
                    '<div class="vk-tv-title-group">' +
                        '<div class="vk-tv-title">Архив регистратора Hikvision</div>' +
                        '<div class="vk-tv-subtitle">' +
                            (selectedCam
                                ? escHtml(selectedCam.name + ' · ' + formatDisplayDate(selectedDate) + ' · ' + timeRange.label)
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

            var btnJump = $('<div class="vk-tv-btn selector"><span>Час / Время: ' + escHtml(timeRange.id.indexOf('hour-') === 0 ? timeRange.label : 'Выбрать') + '</span></div>');
            tvScroll.bindFocus(btnJump, true);
            btnJump.on('hover:enter', openTimeJumpPrompt);
            tb.append(btnJump);

            if (selectedCam && selectedCam.ip) {
                var curClk = getDvrClockMode(selectedCam);
                var btnClock = $('<div class="vk-tv-btn selector"><span>Время: ' + (curClk === 'utc' ? 'UTC' : 'Лок.') + '</span></div>');
                tvScroll.bindFocus(btnClock, true);
                btnClock.on('hover:enter', function () {
                    var nextClk = getDvrClockMode(selectedCam) === 'utc' ? 'local_z' : 'utc';
                    runtimeState.dvrClockMode[selectedCam.ip] = nextClk;
                    notify('Часы регистратора: ' + (nextClk === 'utc' ? 'UTC' : 'Локальное время'));
                    loadSegments(true);
                });
                tb.append(btnClock);
            }

            var btnRefresh = $('<div class="vk-tv-btn selector"><span>Обновить</span></div>');
            tvScroll.bindFocus(btnRefresh, true);
            btnRefresh.on('hover:enter', function () { loadSegments(false); });
            tb.append(btnRefresh);

            html.append(header);

            if (!selectedCam) {
                html.append('<div class="vk-tv-empty"><h2>Нет доступных камер</h2><p>Добавьте регистратор Hikvision в разделе «Сканер и DVR» или подключите облако Hik-Connect, чтобы просматривать архив.</p></div>');
                tvScroll.scrollToTop();
                return;
            }

            // Time-of-day quick period bar: smoothly zooms timeline when full day is already loaded
            var periodRow = $('<div class="vk-tv-toolbar" style="margin-bottom:0.75em;"></div>');
            for (var pi = 0; pi < TIME_PRESETS.length; pi++) {
                (function (pr) {
                    var pb = $('<div class="vk-tv-btn selector ' + (timeRange.id === pr.id ? 'vk-active' : '') + '"><span>' + escHtml(pr.label) + '</span></div>');
                    tvScroll.bindFocus(pb, true);
                    pb.on('hover:enter', function () {
                        if (timeRange.id === pr.id) return;
                        timeRange = { id: pr.id, label: pr.label, startHour: pr.startHour, endHour: pr.endHour };
                        if (segments.length > 0 && !searchError && totalMatchesOnDvr <= segments.length &&
                            loadedRangeStart <= pr.startHour && loadedRangeEnd >= pr.endHour) {
                            syncViewportToTimeRange();
                            renderArchive();
                            bindCtrl();
                            return;
                        }
                        loadSegments(false);
                    });
                    periodRow.append(pb);
                })(TIME_PRESETS[pi]);
            }
            html.append(periodRow);

            var filterRow = $('<div class="vk-tv-toolbar" style="margin-bottom:0.95em;"></div>');
            var filters = [
                { id: 'all', label: 'Все (' + segments.length + ')' },
                { id: 'motion', label: 'Движение / тревога (' + motionCount + ')' },
                { id: 'continuous', label: 'Постоянная (' + contCount + ')' }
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

            // Interactive Zoomable Timeline Scrubber
            var tlBox = $(
                '<div class="vk-tv-timeline-box">' +
                    '<div class="vk-tl-meta">' +
                        '<div>' +
                            '<span style="margin-right:0.6em;">Шкала · ' + escHtml(formatDisplayDate(selectedDate)) + '</span>' +
                            '<span class="vk-tl-time-badge"></span> ' +
                            '<span class="vk-tl-zoom-badge"></span>' +
                        '</div>' +
                        '<div class="vk-tl-seg-info" style="color:#E2E8F0;font-weight:600;"></div>' +
                        '<div style="color:#94A3B8;font-size:0.9em;">Показано: ' + escHtml(String(filtered.length)) + (totalMatchesOnDvr > segments.length ? (' из ' + totalMatchesOnDvr) : '') + '</div>' +
                    '</div>' +
                    '<div class="vk-tv-timeline-bar selector"></div>' +
                    '<div class="vk-tv-timeline-hours"></div>' +
                    '<div class="vk-tl-hint">Наведите фокус на шкалу: ◀ / ▶ пульта — перемотка курсора, OK — запустить видео с выбранного времени.</div>' +
                    '<div class="vk-tl-controls"></div>' +
                '</div>'
            );
            var bar = tlBox.find('.vk-tv-timeline-bar');
            tvScroll.bindFocus(bar, false);
            bar.on('hover:enter', function () {
                playAtCursor();
            });
            bar.on('click', function (evt) {
                try {
                    var rect = bar[0].getBoundingClientRect();
                    if (rect && rect.width > 0) {
                        var ratio = Math.max(0, Math.min(1, (evt.clientX - rect.left) / rect.width));
                        var span = ARCHIVE_ZOOM_LEVELS[zoomIdx].spanMin;
                        cursorMin = clampArchiveMinute(viewStartMin + ratio * span);
                        paintTimelineInPlace();
                    }
                } catch (e) {}
            });

            var tlCtrls = tlBox.find('.vk-tl-controls');
            var btnFirstRec = $('<div class="vk-tv-btn selector"><span>⏮ В начало</span></div>');
            tvScroll.bindFocus(btnFirstRec, false);
            btnFirstRec.on('hover:enter', function () {
                if (currentFiltered.length > 0) {
                    var r0 = getSegmentMinuteRange(currentFiltered[0], getDayStartMs(selectedDate));
                    cursorMin = clampArchiveMinute(r0.start);
                } else {
                    cursorMin = 0;
                }
                clampViewportToCursor();
                paintTimelineInPlace();
            });
            tlCtrls.append(btnFirstRec);

            var btnZoomOut = $('<div class="vk-tv-btn selector"><span>🔍− Уменьшить</span></div>');
            tvScroll.bindFocus(btnZoomOut, false);
            btnZoomOut.on('hover:enter', function () { setZoomLevel(zoomIdx - 1); });
            tlCtrls.append(btnZoomOut);

            var btnZoomIn = $('<div class="vk-tv-btn selector"><span>🔍+ Приблизить</span></div>');
            tvScroll.bindFocus(btnZoomIn, false);
            btnZoomIn.on('hover:enter', function () { setZoomLevel(zoomIdx + 1); });
            tlCtrls.append(btnZoomIn);

            var btnStepBack = $('<div class="vk-tv-btn selector"><span>◀ Назад</span></div>');
            tvScroll.bindFocus(btnStepBack, false);
            btnStepBack.on('hover:enter', function () { scrubTimelineBy(-ARCHIVE_ZOOM_LEVELS[zoomIdx].stepMin); });
            tlCtrls.append(btnStepBack);

            var btnStepFwd = $('<div class="vk-tv-btn selector"><span>Вперёд ▶</span></div>');
            tvScroll.bindFocus(btnStepFwd, false);
            btnStepFwd.on('hover:enter', function () { scrubTimelineBy(ARCHIVE_ZOOM_LEVELS[zoomIdx].stepMin); });
            tlCtrls.append(btnStepFwd);

            var btnLastRec = $('<div class="vk-tv-btn selector"><span>К последней ⏭</span></div>');
            tvScroll.bindFocus(btnLastRec, false);
            btnLastRec.on('hover:enter', function () {
                if (currentFiltered.length > 0) {
                    var rLast = getSegmentMinuteRange(currentFiltered[currentFiltered.length - 1], getDayStartMs(selectedDate));
                    cursorMin = clampArchiveMinute(rLast.start);
                } else {
                    cursorMin = 1435;
                }
                clampViewportToCursor();
                paintTimelineInPlace();
            });
            tlCtrls.append(btnLastRec);

            var btnPlayCur = $('<div class="vk-tv-btn vk-primary selector"><span class="vk-tl-play-lbl">▶ Смотреть</span></div>');
            tvScroll.bindFocus(btnPlayCur, false);
            btnPlayCur.on('hover:enter', playAtCursor);
            tlCtrls.append(btnPlayCur);

            activeScrubberEl = bar;
            activeBarNode = bar[0];
            activeHoursNode = tlBox.find('.vk-tv-timeline-hours')[0];
            activeTimeNode = tlBox.find('.vk-tl-time-badge')[0];
            activeZoomNode = tlBox.find('.vk-tl-zoom-badge')[0];
            activeSegInfoNode = tlBox.find('.vk-tl-seg-info')[0];
            activePlayBtnLabel = btnPlayCur.find('.vk-tl-play-lbl')[0];
            paintTimelineInPlace();

            html.append(tlBox);

            if (loading) {
                html.append('<div class="vk-tv-notice">Загрузка всех страниц архива с Hikvision (' + escHtml(selectedCam.ip) + ' · ' + escHtml(timeRange.label) + ')...</div>');
                return;
            }

            if (totalMatchesOnDvr > segments.length) {
                html.append('<div class="vk-tv-notice">На регистраторе за этот период более ' + escHtml(String(segments.length)) + ' записей (всего ' + escHtml(String(totalMatchesOnDvr)) + '). Выберите нужную часть дня (Утро / День / Вечер) или конкретный час выше, чтобы увидеть все отрезки без обрезки.</div>');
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
                            }, [], selectedDate);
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
                html.append('<div class="vk-tv-empty"><h2>Записей за выбранную дату не найдено</h2><p>На жёстком диске регистратора Hikvision нет отрезков по каналу ' + escHtml(pad2(selectedCam.channelNumber)) + ' за ' + escHtml(formatDisplayDate(selectedDate)) + '. Выберите другую дату или воспользуйтесь шкалой / кнопкой «Час / Время».</p></div>');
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
                        playHikvisionArchiveSegment(selectedCam, segItem, filtered, selectedDate);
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
                left: function () {
                    if (activeScrubberEl && activeScrubberEl.hasClass('focus')) {
                        scrubTimelineBy(-ARCHIVE_ZOOM_LEVELS[zoomIdx].stepMin);
                        return;
                    }
                    if (navCanMove('left')) navMove('left'); else Lampa.Controller.toggle('menu');
                },
                right: function () {
                    if (activeScrubberEl && activeScrubberEl.hasClass('focus')) {
                        scrubTimelineBy(ARCHIVE_ZOOM_LEVELS[zoomIdx].stepMin);
                        return;
                    }
                    if (navCanMove('right')) navMove('right');
                },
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
                    selectedCam = null;
                    for (var ni = 0; ni < cameras.length; ni++) {
                        if (cameras[ni] && cameras[ni].deviceKind !== 'cloud') {
                            selectedCam = cameras[ni];
                            break;
                        }
                    }
                    if (!selectedCam) selectedCam = cameras[0];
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
    // Direct TV Archive Playback Engine (Strict ES5)
    // HTTP Digest /ISAPI/ContentMgmt/download -> MPEG-PS Demuxer -> fMP4 -> MSE
    // Enables PC-free Hikvision archive playback on LG WebOS / Tizen / Browser!
    // -------------------------------------------------------------------------

    function buildHikvisionDownloadXml(cam, segObj, overrideUri) {
        var ch = (cam && cam.channelNumber) ? cam.channelNumber : 1;
        var clkMode = (segObj && segObj.clockMode) ? segObj.clockMode : getDvrClockMode(cam);
        var rawUri = overrideUri || (segObj && segObj.playbackUri) || '';
        var uri = (rawUri && /^rtsp:\/\//i.test(rawUri))
            ? rawUri
            : ('rtsp://' + cam.ip + '/Streaming/tracks/' + ch + '01/?starttime=' +
               formatCompactDvrTime(new Date(segObj.startTime), clkMode) + '&endtime=' +
               formatCompactDvrTime(new Date(segObj.endTime), clkMode));
        var safeUri = String(uri).replace(/&amp;/g, '&').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        return (
            '<?xml version="1.0" encoding="utf-8"?>' +
            '<downloadRequest version="1.0" xmlns="http://www.isapi.org/ver20/XMLSchema">' +
            '<playbackURI>' + safeUri + '</playbackURI>' +
            '</downloadRequest>'
        );
    }

    function createHikvisionPsToFmp4Remuxer(callbacks) {
        callbacks = callbacks || {};
        var psBuf = new Uint8Array(0);
        var nalBuf = new Uint8Array(0);
        var lastPts = -1;
        var basePts = -1;
        var lastEmittedPts = -1;
        var detectedCodec = 'unknown'; // 'h264' | 'hevc'
        var spsNal = null;
        var ppsNal = null;
        var initEmitted = false;
        var gotKeyframe = false;
        var seqNum = 1;
        var curFrameNals = [];
        var curFrameIsKey = false;
        var curFramePts = -1;
        var pendingSamples = [];
        var totalFrames = 0;

        function concatU8(a, b) {
            if (!a || a.length === 0) return b ? new Uint8Array(b) : new Uint8Array(0);
            if (!b || b.length === 0) return a;
            var out = new Uint8Array(a.length + b.length);
            out.set(a, 0);
            out.set(b, a.length);
            return out;
        }

        function concatList(arr) {
            var total = 0;
            var i;
            for (i = 0; i < arr.length; i++) total += arr[i].length;
            var out = new Uint8Array(total);
            var off = 0;
            for (i = 0; i < arr.length; i++) {
                out.set(arr[i], off);
                off += arr[i].length;
            }
            return out;
        }

        function u32be(v) {
            return new Uint8Array([(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
        }

        function u16be(v) {
            return new Uint8Array([(v >>> 8) & 255, v & 255]);
        }

        function strBytes(s) {
            var out = new Uint8Array(s.length);
            for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 255;
            return out;
        }

        function mp4Box(type4, parts) {
            var total = 8;
            var i;
            for (i = 0; i < parts.length; i++) total += parts[i].length;
            var out = new Uint8Array(total);
            out[0] = (total >>> 24) & 255;
            out[1] = (total >>> 16) & 255;
            out[2] = (total >>> 8) & 255;
            out[3] = total & 255;
            out[4] = type4.charCodeAt(0) & 255;
            out[5] = type4.charCodeAt(1) & 255;
            out[6] = type4.charCodeAt(2) & 255;
            out[7] = type4.charCodeAt(3) & 255;
            var off = 8;
            for (i = 0; i < parts.length; i++) {
                out.set(parts[i], off);
                off += parts[i].length;
            }
            return out;
        }

        function mp4FullBox(type4, version, flags, parts) {
            var hdr = new Uint8Array([version & 255, (flags >>> 16) & 255, (flags >>> 8) & 255, flags & 255]);
            return mp4Box(type4, [hdr].concat(parts));
        }

        function hex2(n) {
            var s = (n & 255).toString(16).toUpperCase();
            return s.length < 2 ? ('0' + s) : s;
        }

        function parseH264SpsSize(sps) {
            try {
                // Remove Annex-B emulation prevention bytes (00 00 03 -> 00 00)
                var rbsp = [];
                for (var i = 1; i < sps.length; i++) {
                    if (i >= 3 && sps[i] === 3 && sps[i - 1] === 0 && sps[i - 2] === 0) continue;
                    rbsp.push(sps[i]);
                }
                var bitPos = 0;
                function readBits(n) {
                    var v = 0;
                    for (var k = 0; k < n; k++) {
                        var byteIdx = bitPos >> 3;
                        if (byteIdx >= rbsp.length) return 0;
                        var shift = 7 - (bitPos & 7);
                        v = (v << 1) | ((rbsp[byteIdx] >> shift) & 1);
                        bitPos += 1;
                    }
                    return v;
                }
                function readUE() {
                    var zeros = 0;
                    while (zeros < 32 && readBits(1) === 0) zeros += 1;
                    if (zeros === 0) return 0;
                    return ((1 << zeros) - 1) + readBits(zeros);
                }
                function readSE() {
                    var v = readUE();
                    return (v & 1) ? ((v + 1) >> 1) : -(v >> 1);
                }
                var profileIdc = readBits(8);
                readBits(8); // constraint flags
                readBits(8); // level_idc
                readUE();    // seq_parameter_set_id
                if (profileIdc === 100 || profileIdc === 110 || profileIdc === 122 || profileIdc === 244 ||
                    profileIdc === 44 || profileIdc === 83 || profileIdc === 86 || profileIdc === 118 ||
                    profileIdc === 128 || profileIdc === 138 || profileIdc === 139 || profileIdc === 134) {
                    var chromaFmt = readUE();
                    if (chromaFmt === 3) readBits(1);
                    readUE();
                    readUE();
                    readBits(1);
                    if (readBits(1)) {
                        var lim = chromaFmt !== 3 ? 8 : 12;
                        for (var si = 0; si < lim; si++) {
                            if (readBits(1)) {
                                var sz = si < 6 ? 16 : 64;
                                var lastScale = 8, nextScale = 8;
                                for (var sj = 0; sj < sz; sj++) {
                                    if (nextScale !== 0) {
                                        var d = readSE();
                                        nextScale = (lastScale + d + 256) % 256;
                                    }
                                    lastScale = nextScale === 0 ? lastScale : nextScale;
                                }
                            }
                        }
                    }
                }
                readUE(); // log2_max_frame_num_minus4
                var pocType = readUE();
                if (pocType === 0) {
                    readUE();
                } else if (pocType === 1) {
                    readBits(1);
                    readSE();
                    readSE();
                    var numRef = readUE();
                    for (var ri = 0; ri < numRef; ri++) readSE();
                }
                readUE(); // max_num_ref_frames
                readBits(1); // gaps_in_frame_num_value_allowed_flag
                var picW = readUE();
                var picH = readUE();
                var frameMbsOnly = readBits(1);
                if (!frameMbsOnly) readBits(1);
                readBits(1); // direct_8x8_inference_flag
                var cropL = 0, cropR = 0, cropT = 0, cropB = 0;
                if (readBits(1)) {
                    cropL = readUE();
                    cropR = readUE();
                    cropT = readUE();
                    cropB = readUE();
                }
                var w = ((picW + 1) * 16) - (cropL + cropR) * 2;
                var h = ((2 - frameMbsOnly) * (picH + 1) * 16) - (cropT + cropB) * 2;
                if (w >= 160 && w <= 7680 && h >= 120 && h <= 4320) {
                    return { width: w, height: h };
                }
            } catch (e) {}
            return { width: 1920, height: 1080 };
        }

        function buildFmp4InitSegment(sps, pps, width, height) {
            var ftyp = mp4Box('ftyp', [
                strBytes('isom'), u32be(512),
                strBytes('isom'), strBytes('iso2'), strBytes('avc1'), strBytes('mp41')
            ]);

            var matrix = concatList([
                u32be(0x00010000), u32be(0), u32be(0),
                u32be(0), u32be(0x00010000), u32be(0),
                u32be(0), u32be(0), u32be(0x40000000)
            ]);

            var mvhd = mp4FullBox('mvhd', 0, 0, [
                u32be(0), u32be(0), u32be(90000), u32be(0),
                u32be(0x00010000), u16be(0x0100), new Uint8Array(10),
                matrix, new Uint8Array(24), u32be(2)
            ]);

            var tkhd = mp4FullBox('tkhd', 0, 3, [
                u32be(0), u32be(0), u32be(1), u32be(0), u32be(0),
                new Uint8Array(8), u16be(0), u16be(0), u16be(0), u16be(0),
                matrix, u32be((width & 0xFFFF) << 16), u32be((height & 0xFFFF) << 16)
            ]);

            var mdhd = mp4FullBox('mdhd', 0, 0, [
                u32be(0), u32be(0), u32be(90000), u32be(0), u16be(0x55C4), u16be(0)
            ]);

            var hdlr = mp4FullBox('hdlr', 0, 0, [
                u32be(0), strBytes('vide'), new Uint8Array(12), strBytes('VideoHandler\0')
            ]);

            var vmhd = mp4FullBox('vmhd', 0, 1, [new Uint8Array(8)]);
            var urlBox = mp4FullBox('url ', 0, 1, []);
            var dref = mp4FullBox('dref', 0, 0, [u32be(1), urlBox]);
            var dinf = mp4Box('dinf', [dref]);

            var avcC = mp4Box('avcC', [
                new Uint8Array([
                    1,
                    sps.length > 1 ? sps[1] : 0x4D,
                    sps.length > 2 ? sps[2] : 0x00,
                    sps.length > 3 ? sps[3] : 0x1F,
                    0xFF, 0xE1
                ]),
                u16be(sps.length), sps,
                new Uint8Array([1]),
                u16be(pps.length), pps
            ]);

            var avc1 = mp4Box('avc1', [
                new Uint8Array(6), u16be(1), new Uint8Array(16),
                u16be(width), u16be(height),
                u32be(0x00480000), u32be(0x00480000), u32be(0), u16be(1),
                new Uint8Array(32), u16be(0x0018), u16be(0xFFFF),
                avcC
            ]);

            var stsd = mp4FullBox('stsd', 0, 0, [u32be(1), avc1]);
            var stts = mp4FullBox('stts', 0, 0, [u32be(0)]);
            var stsc = mp4FullBox('stsc', 0, 0, [u32be(0)]);
            var stsz = mp4FullBox('stsz', 0, 0, [u32be(0), u32be(0)]);
            var stco = mp4FullBox('stco', 0, 0, [u32be(0)]);
            var stbl = mp4Box('stbl', [stsd, stts, stsc, stsz, stco]);
            var minf = mp4Box('minf', [vmhd, dinf, stbl]);
            var mdia = mp4Box('mdia', [mdhd, hdlr, minf]);
            var trak = mp4Box('trak', [tkhd, mdia]);

            var trex = mp4FullBox('trex', 0, 0, [
                u32be(1), u32be(1), u32be(3600), u32be(0), u32be(0x00010000)
            ]);
            var mvex = mp4Box('mvex', [trex]);
            var moov = mp4Box('moov', [mvhd, trak, mvex]);
            return concatList([ftyp, moov]);
        }

        function buildFmp4MediaSegment(samples) {
            if (!samples || samples.length === 0) return null;
            var baseDecode = samples[0].dts;
            var sampleParts = [];
            var trunRows = [];
            for (var i = 0; i < samples.length; i++) {
                var s = samples[i];
                var dur = (i + 1 < samples.length)
                    ? (samples[i + 1].dts - s.dts)
                    : (s.duration || 3600);
                if (dur < 900 || dur > 30000) dur = 3600;
                var flags = s.isKey ? 0x02000000 : 0x01010000;
                trunRows.push(u32be(dur), u32be(s.data.length), u32be(flags));
                sampleParts.push(s.data);
            }

            var mfhd = mp4FullBox('mfhd', 0, 0, [u32be(seqNum)]);
            seqNum += 1;
            var tfhd = mp4FullBox('tfhd', 0, 0x020000, [u32be(1)]);
            var dtsHi = Math.floor(baseDecode / 4294967296);
            var dtsLo = baseDecode >>> 0;
            var tfdt = mp4FullBox('tfdt', 1, 0, [u32be(dtsHi), u32be(dtsLo)]);

            var trunPlaceholder = mp4FullBox('trun', 0, 0x000701, [u32be(samples.length), u32be(0)].concat(trunRows));
            var traf = mp4Box('traf', [tfhd, tfdt, trunPlaceholder]);
            var moof = mp4Box('moof', [mfhd, traf]);

            // Patch trun data_offset (= moof.length + 8) at exact offset inside moof:
            // moofHdr(8) + mfhd(16) + trafHdr(8) + tfhd(16) + tfdt(20) + trunHdr(8) + trunVerFlags(4) + trunCount(4) = 84
            var dataOffset = moof.length + 8;
            var offPos = 8 + mfhd.length + 8 + tfhd.length + tfdt.length + 16;
            moof[offPos] = (dataOffset >>> 24) & 255;
            moof[offPos + 1] = (dataOffset >>> 16) & 255;
            moof[offPos + 2] = (dataOffset >>> 8) & 255;
            moof[offPos + 3] = dataOffset & 255;

            var mdat = mp4Box('mdat', sampleParts);
            return concatList([moof, mdat]);
        }

        function emitPendingFragment() {
            if (!initEmitted || pendingSamples.length === 0) return;
            var frag = buildFmp4MediaSegment(pendingSamples);
            pendingSamples = [];
            if (frag && callbacks.onFragment) callbacks.onFragment(frag, totalFrames);
        }

        function flushAccessUnit() {
            if (curFrameNals.length === 0) return;
            var nals = curFrameNals;
            var isKey = curFrameIsKey;
            var pts = curFramePts;
            curFrameNals = [];
            curFrameIsKey = false;
            curFramePts = -1;

            if (isKey) gotKeyframe = true;
            if (!gotKeyframe) return;

            if (!initEmitted && spsNal && ppsNal) {
                var dims = parseH264SpsSize(spsNal);
                var codec = 'avc1.' +
                    hex2(spsNal.length > 1 ? spsNal[1] : 0x4D) +
                    hex2(spsNal.length > 2 ? spsNal[2] : 0x00) +
                    hex2(spsNal.length > 3 ? spsNal[3] : 0x1F);
                var initSeg = buildFmp4InitSegment(spsNal, ppsNal, dims.width, dims.height);
                initEmitted = true;
                if (callbacks.onInit) callbacks.onInit(initSeg, codec, dims.width, dims.height);
            }
            if (!initEmitted) return;

            var relPts;
            if (pts >= 0) {
                if (basePts < 0) basePts = pts;
                relPts = pts - basePts;
                if (relPts < 0) relPts = lastEmittedPts >= 0 ? (lastEmittedPts + 3600) : 0;
                if (lastEmittedPts >= 0 && relPts <= lastEmittedPts) {
                    relPts = lastEmittedPts + 3600;
                }
            } else {
                relPts = lastEmittedPts >= 0 ? (lastEmittedPts + 3600) : 0;
            }
            lastEmittedPts = relPts;

            // Convert NAL list to length-prefixed AVCC sample payload
            var avccParts = [];
            for (var i = 0; i < nals.length; i++) {
                avccParts.push(u32be(nals[i].length), nals[i]);
            }
            var sampleData = concatList(avccParts);
            totalFrames += 1;

            // Flush previous batch right before each new keyframe OR every 12 frames for fast startup!
            if (isKey && pendingSamples.length > 0) {
                emitPendingFragment();
            }
            pendingSamples.push({ dts: relPts, duration: 3600, isKey: isKey, data: sampleData });
            if (pendingSamples.length >= 12) {
                emitPendingFragment();
            }
        }

        function handleNalUnit(nal) {
            if (!nal || nal.length < 2) return;
            if (detectedCodec === 'hevc') return;

            // Heuristic HEVC detection when PSM is absent
            if (detectedCodec === 'unknown' && !spsNal) {
                var h265Type = (nal[0] >> 1) & 0x3F;
                var h264Type = nal[0] & 0x1F;
                if ((h265Type === 32 || h265Type === 33 || h265Type === 34) && (nal[1] & 0x07) === 1 && h264Type !== 7 && h264Type !== 8) {
                    detectedCodec = 'hevc';
                    if (callbacks.onUnsupportedCodec) callbacks.onUnsupportedCodec('H.265 / HEVC');
                    return;
                }
            }

            var nt = nal[0] & 0x1F;
            if (nt === 7) {
                detectedCodec = 'h264';
                spsNal = new Uint8Array(nal);
                return;
            }
            if (nt === 8) {
                ppsNal = new Uint8Array(nal);
                return;
            }
            if (nt === 9) {
                if (curFrameNals.length > 0) flushAccessUnit();
                return;
            }
            if (nt === 5 || nt === 1) {
                // In H.264 slice header, first_mb_in_slice == 0 encodes as leading 1 bit (0x80) in nal[1]
                var isNewPic = (nal[1] & 0x80) !== 0;
                if (curFrameNals.length > 0 && isNewPic) {
                    flushAccessUnit();
                }
                if (curFrameNals.length === 0) {
                    curFramePts = lastPts;
                }
                if (nt === 5) curFrameIsKey = true;
                curFrameNals.push(new Uint8Array(nal));
            }
        }

        function feedAnnexB(bytes, pts) {
            if (pts >= 0) lastPts = pts;
            nalBuf = concatU8(nalBuf, bytes);
            var len = nalBuf.length;
            var startPositions = [];
            var startLens = [];
            var i = 0;
            while (i + 3 < len) {
                if (nalBuf[i] === 0 && nalBuf[i + 1] === 0) {
                    if (nalBuf[i + 2] === 1) {
                        startPositions.push(i);
                        startLens.push(3);
                        i += 3;
                        continue;
                    }
                    if (nalBuf[i + 2] === 0 && i + 3 < len && nalBuf[i + 3] === 1) {
                        startPositions.push(i);
                        startLens.push(4);
                        i += 4;
                        continue;
                    }
                }
                i += 1;
            }
            if (startPositions.length < 2) {
                // Keep buffer bounded if garbage data arrives
                if (nalBuf.length > 2 * 1024 * 1024) nalBuf = nalBuf.subarray(nalBuf.length - 65536);
                return;
            }
            for (var s = 0; s + 1 < startPositions.length; s++) {
                var nalStart = startPositions[s] + startLens[s];
                var nalEnd = startPositions[s + 1];
                if (nalEnd > nalStart) {
                    handleNalUnit(nalBuf.subarray(nalStart, nalEnd));
                }
            }
            nalBuf = new Uint8Array(nalBuf.subarray(startPositions[startPositions.length - 1]));
        }

        function parsePsmCodec(buf, pos, len) {
            try {
                // PSM layout: 4 startcode + 2 len + 2 flags + 2 psiLen + psi + 2 esmLen + entries...
                if (len < 10) return;
                var psiLen = (buf[pos + 8] << 8) | buf[pos + 9];
                var esmPos = pos + 10 + psiLen;
                if (esmPos + 2 > pos + 6 + len) return;
                var esmLen = (buf[esmPos] << 8) | buf[esmPos + 1];
                var p = esmPos + 2;
                var endP = Math.min(pos + 6 + len - 4, p + esmLen);
                while (p + 4 <= endP) {
                    var sType = buf[p];
                    var esId = buf[p + 1];
                    var esInfoLen = (buf[p + 2] << 8) | buf[p + 3];
                    if (esId >= 0xE0 && esId <= 0xEF) {
                        if (sType === 0x1B) detectedCodec = 'h264';
                        else if (sType === 0x24) {
                            detectedCodec = 'hevc';
                            if (callbacks.onUnsupportedCodec) callbacks.onUnsupportedCodec('H.265 / HEVC');
                        }
                    }
                    p += 4 + esInfoLen;
                }
            } catch (e) {}
        }

        function pushChunk(chunkU8) {
            if (!chunkU8 || chunkU8.length === 0) return;
            psBuf = concatU8(psBuf, chunkU8);
            var pos = 0;
            var len = psBuf.length;

            while (pos + 4 <= len) {
                // Scan for 00 00 01 start code
                if (psBuf[pos] !== 0 || psBuf[pos + 1] !== 0 || psBuf[pos + 2] !== 1) {
                    pos += 1;
                    continue;
                }
                var sid = psBuf[pos + 3];

                if (sid === 0xBA) {
                    // MPEG-2 PS Pack Header
                    if (pos + 14 > len) break;
                    var stuff = psBuf[pos + 13] & 0x07;
                    if (pos + 14 + stuff > len) break;
                    pos += 14 + stuff;
                    continue;
                }

                if (sid === 0xBB || sid === 0xBC || sid === 0xBD || sid === 0xBE || sid === 0xBF || (sid >= 0xC0 && sid <= 0xDF)) {
                    if (pos + 6 > len) break;
                    var skipLen = (psBuf[pos + 4] << 8) | psBuf[pos + 5];
                    if (pos + 6 + skipLen > len) break;
                    if (sid === 0xBC) parsePsmCodec(psBuf, pos, skipLen);
                    pos += 6 + skipLen;
                    continue;
                }

                if (sid >= 0xE0 && sid <= 0xEF) {
                    // Video PES packet
                    if (pos + 9 > len) break;
                    var pesLen = (psBuf[pos + 4] << 8) | psBuf[pos + 5];
                    var flags2 = psBuf[pos + 7];
                    var hdrLen = psBuf[pos + 8];
                    var payStart = pos + 9 + hdrLen;
                    var pktEnd;

                    if (pesLen > 0) {
                        pktEnd = pos + 6 + pesLen;
                        if (pktEnd > len) break;
                    } else {
                        // Unbounded PES: scan for next PS/PES start code
                        pktEnd = -1;
                        for (var sc = payStart; sc + 4 <= len; sc++) {
                            if (psBuf[sc] === 0 && psBuf[sc + 1] === 0 && psBuf[sc + 2] === 1) {
                                var nxt = psBuf[sc + 3];
                                if (nxt === 0xBA || nxt === 0xBB || nxt === 0xBC || nxt === 0xBD || nxt === 0xBE || nxt === 0xBF || (nxt >= 0xC0 && nxt <= 0xEF)) {
                                    pktEnd = sc;
                                    break;
                                }
                            }
                        }
                        if (pktEnd < 0) break;
                    }

                    var pts = -1;
                    if ((flags2 & 0x80) && hdrLen >= 5 && pos + 14 <= len) {
                        var b0 = psBuf[pos + 9];
                        var b1 = psBuf[pos + 10];
                        var b2 = psBuf[pos + 11];
                        var b3 = psBuf[pos + 12];
                        var b4 = psBuf[pos + 13];
                        pts = ((b0 & 0x0E) * 536870912) + ((b1 & 0xFF) << 22) + ((b2 & 0xFE) << 14) + ((b3 & 0xFF) << 7) + ((b4 & 0xFE) >> 1);
                    }

                    if (payStart < pktEnd) {
                        feedAnnexB(psBuf.subarray(payStart, pktEnd), pts);
                    }
                    pos = pktEnd;
                    continue;
                }

                // Unknown start code byte: skip past 00 00 01
                pos += 3;
            }

            if (pos > 0) {
                psBuf = new Uint8Array(psBuf.subarray(pos));
            }
            if (psBuf.length > 4 * 1024 * 1024) {
                psBuf = new Uint8Array(psBuf.subarray(psBuf.length - 65536));
            }
        }

        function finish() {
            if (nalBuf.length > 4) {
                var off = (nalBuf[0] === 0 && nalBuf[1] === 0 && nalBuf[2] === 0 && nalBuf[3] === 1) ? 4 : 3;
                if (nalBuf.length > off) handleNalUnit(nalBuf.subarray(off));
            }
            flushAccessUnit();
            emitPendingFragment();
        }

        return {
            pushChunk: pushChunk,
            finish: finish,
            getStats: function () { return { frames: totalFrames, codec: detectedCodec, initEmitted: initEmitted }; }
        };
    }

    function startDirectHikvisionArchiveMse(cam, segObj, videoEl, speedGetter, callbacks) {
        callbacks = callbacks || {};
        var stopped = false;
        var abortCtrl = typeof AbortController === 'function' ? new AbortController() : null;
        var mediaSource = null;
        var msUrl = '';
        var sourceBuffer = null;
        var appendQueue = [];
        var appending = false;
        var streamDone = false;
        var bytesLoaded = 0;
        var containerMode = 'detect'; // 'detect' | 'ps' | 'mp4'
        var rawMp4Chunks = [];
        var codecLabel = '';
        var resLabel = '';
        var playStarted = false;
        var evictCounter = 0;
        var activeUri = (segObj && segObj.playbackUri) ? segObj.playbackUri : '';
        var usedFallbackOriginalUri = false;

        function setStatus(txt) {
            if (!stopped && callbacks.onStatus) callbacks.onStatus(txt);
        }
        function failWith(msg) {
            if (stopped) return;
            if (callbacks.onError) callbacks.onError(msg);
        }

        function tryFallbackOriginalUri() {
            if (stopped || usedFallbackOriginalUri) return false;
            var orig = (segObj && segObj.originalPlaybackUri) ? segObj.originalPlaybackUri : '';
            if (!orig || orig === activeUri || !/^rtsp:\/\//i.test(orig)) return false;
            usedFallbackOriginalUri = true;
            activeUri = orig;
            bytesLoaded = 0;
            containerMode = 'detect';
            rawMp4Chunks = [];
            streamDone = false;
            setStatus('HTTP · Запуск отрезка с начала...');
            var fallbackXml = buildHikvisionDownloadXml(cam, segObj, activeUri);
            openDigestDownloadFetch('POST', '/ISAPI/ContentMgmt/download', fallbackXml, true);
            return true;
        }

        function stop() {
            if (stopped) return;
            stopped = true;
            appendQueue = [];
            if (abortCtrl) { try { abortCtrl.abort(); } catch (e) {} abortCtrl = null; }
            if (mediaSource && mediaSource.readyState === 'open') {
                try { mediaSource.endOfStream(); } catch (e2) {}
            }
            if (msUrl) {
                try { URL.revokeObjectURL(msUrl); } catch (e3) {}
                msUrl = '';
            }
        }

        function pumpAppendQueue() {
            if (stopped || appending || !sourceBuffer || sourceBuffer.updating) return;
            if (appendQueue.length === 0) {
                if (streamDone && mediaSource && mediaSource.readyState === 'open') {
                    try { mediaSource.endOfStream(); } catch (e) {}
                }
                return;
            }
            // Evict old played buffer > 25s behind currentTime to keep Smart TV RAM low
            evictCounter += 1;
            if (evictCounter % 15 === 0 && videoEl && videoEl.currentTime > 30 && sourceBuffer.buffered && sourceBuffer.buffered.length > 0) {
                var bStart = sourceBuffer.buffered.start(0);
                var trimTo = videoEl.currentTime - 25;
                if (trimTo > bStart + 5) {
                    appending = true;
                    try {
                        sourceBuffer.remove(bStart, trimTo);
                        return;
                    } catch (er) {
                        appending = false;
                    }
                }
            }
            var nextBuf = appendQueue.shift();
            appending = true;
            try {
                sourceBuffer.appendBuffer(nextBuf);
            } catch (e) {
                appending = false;
                if (e && e.name === 'QuotaExceededError' && videoEl && sourceBuffer.buffered && sourceBuffer.buffered.length > 0) {
                    appendQueue.unshift(nextBuf);
                    var qs = sourceBuffer.buffered.start(0);
                    var qe = Math.max(qs + 5, (videoEl.currentTime || 0) - 5);
                    if (qe > qs + 1) {
                        appending = true;
                        try { sourceBuffer.remove(qs, qe); } catch (e2) { appending = false; }
                    }
                }
            }
        }

        function queueMediaBuf(u8) {
            if (stopped || !u8 || u8.length === 0) return;
            appendQueue.push(u8);
            pumpAppendQueue();
        }

        var remuxer = createHikvisionPsToFmp4Remuxer({
            onInit: function (initSeg, codecStr, w, h) {
                if (stopped || !mediaSource || mediaSource.readyState !== 'open') return;
                codecLabel = 'H.264';
                resLabel = w + '×' + h;
                var candidates = [
                    'video/mp4; codecs="' + codecStr + '"',
                    'video/mp4; codecs="avc1.4D401F"',
                    'video/mp4; codecs="avc1.640028"',
                    'video/mp4; codecs="avc1.42E01E"'
                ];
                var chosenMime = '';
                for (var ci = 0; ci < candidates.length; ci++) {
                    if (window.MediaSource.isTypeSupported(candidates[ci])) {
                        chosenMime = candidates[ci];
                        break;
                    }
                }
                if (!chosenMime) {
                    failWith('Браузер ТВ не поддерживает MSE-профиль ' + codecStr);
                    return;
                }
                try {
                    sourceBuffer = mediaSource.addSourceBuffer(chosenMime);
                    sourceBuffer.mode = 'segments';
                    sourceBuffer.addEventListener('updateend', function () {
                        appending = false;
                        if (!playStarted && videoEl && videoEl.buffered && videoEl.buffered.length > 0) {
                            playStarted = true;
                            try {
                                var bStart0 = videoEl.buffered.start(0);
                                if (videoEl.currentTime < bStart0 - 0.1) videoEl.currentTime = bStart0;
                            } catch (es) {}
                            try { videoEl.playbackRate = speedGetter ? speedGetter() : 1; } catch (e0) {}
                            try {
                                var p = videoEl.play();
                                if (p && typeof p.catch === 'function') p.catch(function () {});
                            } catch (e1) {}
                        }
                        pumpAppendQueue();
                    });
                    sourceBuffer.addEventListener('error', function () {
                        appending = false;
                    });
                    queueMediaBuf(initSeg);
                    setStatus('HTTP · ' + codecLabel + ' ' + resLabel + ' · Буферизация...');
                } catch (err) {
                    failWith('Ошибка инициализации видео MSE: ' + String(err));
                }
            },
            onFragment: function (fragU8) {
                queueMediaBuf(fragU8);
            },
            onUnsupportedCodec: function (name) {
                failWith('Запись закодирована в ' + name + '. Переключите кодирование канала на H.264 в настройках DVR или используйте ПК-шлюз Vektor NVR.');
                stop();
            }
        });

        function openDigestDownloadFetch(method, pathWithQuery, xmlBody, allowFallbackGet) {
            var httpPort = cam.httpPort || (cam.useHttps ? 443 : 80);
            var user = cam.username || 'admin';
            var pass = cam.password || '';
            var baseUrl = getCamHttpScheme(cam) + '://' + cam.ip + ':' + httpPort;
            var cacheKey = cam.ip + ':' + httpPort + ':' + user;

            // XHR blob fallback for older Smart TVs without window.fetch
            if (typeof window.fetch !== 'function') {
                setStatus('HTTP XHR · Загрузка отрезка с ' + cam.ip + '...');
                xhrHikvisionDirect(method, cam, pathWithQuery, {
                    responseType: 'blob',
                    contentType: method === 'POST' ? 'application/xml; charset=utf-8' : '',
                    body: method === 'POST' ? xmlBody : null,
                    timeoutMs: 30000
                }, function (bRes) {
                    if (stopped) return;
                    if (!bRes || !bRes.ok || !bRes.blob) {
                        if (tryFallbackOriginalUri()) return;
                        failWith((bRes && bRes.error) ? bRes.error : 'Не удалось загрузить запись с регистратора по HTTP.');
                        return;
                    }
                    var fr = new FileReader();
                    fr.onload = function () {
                        if (stopped || !fr.result) return;
                        var allU8 = new Uint8Array(fr.result);
                        bytesLoaded = allU8.length;
                        if (allU8.length >= 12 && allU8[4] === 0x66 && allU8[5] === 0x74 && allU8[6] === 0x79 && allU8[7] === 0x70) {
                            var bUrl = URL.createObjectURL(new Blob([allU8], { type: 'video/mp4' }));
                            msUrl = bUrl;
                            videoEl.src = bUrl;
                            try { videoEl.play(); } catch (ep) {}
                        } else {
                            remuxer.pushChunk(allU8);
                            remuxer.finish();
                            streamDone = true;
                            pumpAppendQueue();
                        }
                    };
                    fr.onerror = function () { failWith('Ошибка чтения видеопотока'); };
                    fr.readAsArrayBuffer(bRes.blob);
                });
                return;
            }

            function doFetchWithAuth(authHdr, attempt, sentNonce) {
                if (stopped) return;
                var hdrs = {};
                if (method === 'POST') hdrs['Content-Type'] = 'application/xml; charset=utf-8';
                if (authHdr) hdrs.Authorization = authHdr;
                var fetchOpts = {
                    method: method,
                    headers: hdrs,
                    signal: abortCtrl ? abortCtrl.signal : undefined
                };
                if (method === 'POST' && xmlBody) fetchOpts.body = xmlBody;

                window.fetch(baseUrl + pathWithQuery, fetchOpts).then(function (resp) {
                    if (stopped) return;
                    if (resp.status === 401 && attempt < 2) {
                        var wwwAuth = resp.headers ? (resp.headers.get('www-authenticate') || '') : '';
                        var parsed = parseDigestHeader(wwwAuth);
                        var isStale = Boolean(parsed && String(parsed.stale || '').toLowerCase() === 'true');
                        var isFreshNonce = Boolean(parsed && parsed.nonce && parsed.nonce !== sentNonce);
                        var triedDigest = Boolean(authHdr && authHdr.indexOf('Digest') === 0);
                        if (parsed && (!triedDigest || isStale || isFreshNonce)) {
                            parsed.nc = 0;
                            runtimeState.digestChallenges[cacheKey] = parsed;
                            doFetchWithAuth(buildDigestAuthHeader(method, pathWithQuery, user, pass, parsed), attempt + 1, parsed.nonce || '');
                            return;
                        }
                        if (!parsed && (!authHdr || authHdr.indexOf('Basic') !== 0)) {
                            var bHdr = buildBasicAuthHeader(user, pass);
                            if (bHdr) {
                                doFetchWithAuth(bHdr, attempt + 1, '');
                                return;
                            }
                        }
                        resp.text().then(function (txt401) {
                            failWith(parseHikvision401Xml(txt401, cam.ip, httpPort, Boolean(parsed)).error);
                        }, function () {
                            failWith(parseHikvision401Xml('', cam.ip, httpPort, Boolean(parsed)).error);
                        });
                        return;
                    }
                    if (resp.status === 401) {
                        resp.text().then(function (txt401) {
                            failWith(parseHikvision401Xml(txt401, cam.ip, httpPort, true).error);
                        }, function () {
                            failWith(parseHikvision401Xml('', cam.ip, httpPort, true).error);
                        });
                        return;
                    }
                    if ((resp.status === 400 || resp.status === 405) && allowFallbackGet && method === 'POST') {
                        var ch = cam.channelNumber || 1;
                        var clkMode = (segObj && segObj.clockMode) ? segObj.clockMode : getDvrClockMode(cam);
                        var uri = (activeUri && /^rtsp:\/\//i.test(activeUri))
                            ? activeUri
                            : ('rtsp://' + cam.ip + '/Streaming/tracks/' + ch + '01/?starttime=' +
                               formatCompactDvrTime(new Date(segObj.startTime), clkMode) + '&endtime=' +
                               formatCompactDvrTime(new Date(segObj.endTime), clkMode));
                        openDigestDownloadFetch('GET', '/ISAPI/ContentMgmt/download?playbackURI=' + encodeURIComponent(uri), null, false);
                        return;
                    }
                    if (!resp.ok) {
                        if (tryFallbackOriginalUri()) return;
                        failWith('Регистратор вернул HTTP ' + resp.status + ' при загрузке архива.');
                        return;
                    }
                    if (!resp.body || typeof resp.body.getReader !== 'function') {
                        // Fallback for browsers without ReadableStream: load bounded ArrayBuffer
                        setStatus('Загрузка отрезка с DVR...');
                        return resp.arrayBuffer().then(function (ab) {
                            if (stopped) return;
                            var allU8 = new Uint8Array(ab);
                            bytesLoaded = allU8.length;
                            if (allU8.length >= 12 && allU8[4] === 0x66 && allU8[5] === 0x74 && allU8[6] === 0x79 && allU8[7] === 0x70) {
                                var bUrl = URL.createObjectURL(new Blob([allU8], { type: 'video/mp4' }));
                                msUrl = bUrl;
                                videoEl.src = bUrl;
                                try { videoEl.play(); } catch (ep) {}
                            } else {
                                remuxer.pushChunk(allU8);
                                remuxer.finish();
                                streamDone = true;
                                pumpAppendQueue();
                                if (!remuxer.getStats().initEmitted && !tryFallbackOriginalUri()) {
                                    failWith('В ответе регистратора не найдено видео H.264 (' + formatBytes(bytesLoaded) + ').');
                                }
                            }
                        });
                    }

                    var reader = resp.body.getReader();
                    function readLoop() {
                        if (stopped) {
                            try { reader.cancel(); } catch (ec) {}
                            return;
                        }
                        // Backpressure: pause network read if > 18s buffered ahead or appendQueue large
                        if (appendQueue.length >= 12 || (videoEl && videoEl.buffered && videoEl.buffered.length > 0 &&
                            (videoEl.buffered.end(videoEl.buffered.length - 1) - (videoEl.currentTime || 0)) > 18)) {
                            setTimeout(readLoop, 350);
                            return;
                        }
                        reader.read().then(function (step) {
                            if (stopped) {
                                try { reader.cancel(); } catch (ec2) {}
                                return;
                            }
                            if (step.done) {
                                if (containerMode === 'mp4' && rawMp4Chunks.length > 0) {
                                    var mp4Url = URL.createObjectURL(new Blob(rawMp4Chunks, { type: 'video/mp4' }));
                                    msUrl = mp4Url;
                                    videoEl.src = mp4Url;
                                    try { videoEl.play(); } catch (ep2) {}
                                } else {
                                    remuxer.finish();
                                    if (!remuxer.getStats().initEmitted) {
                                        if (tryFallbackOriginalUri()) return;
                                        streamDone = true;
                                        pumpAppendQueue();
                                        failWith('В ответе регистратора не найдено видео H.264 (' + formatBytes(bytesLoaded) + '). Возможно, запись пуста или используется H.265.');
                                        return;
                                    }
                                    streamDone = true;
                                    pumpAppendQueue();
                                }
                                return;
                            }
                            var chunk = step.value;
                            if (chunk && chunk.length > 0) {
                                bytesLoaded += chunk.length;
                                if (containerMode === 'detect') {
                                    if (chunk.length >= 8 && chunk[4] === 0x66 && chunk[5] === 0x74 && chunk[6] === 0x79 && chunk[7] === 0x70) {
                                        containerMode = 'mp4';
                                        setStatus('Прямой MP4 · загрузка...');
                                    } else {
                                        containerMode = 'ps';
                                        setStatus('Прямой HTTP · разбор потока DVR...');
                                    }
                                }
                                if (containerMode === 'mp4') {
                                    rawMp4Chunks.push(chunk);
                                    if (bytesLoaded > 60 * 1024 * 1024) {
                                        try { reader.cancel(); } catch (ec3) {}
                                        var mp4Url2 = URL.createObjectURL(new Blob(rawMp4Chunks, { type: 'video/mp4' }));
                                        msUrl = mp4Url2;
                                        videoEl.src = mp4Url2;
                                        try { videoEl.play(); } catch (ep3) {}
                                        return;
                                    }
                                } else {
                                    remuxer.pushChunk(chunk);
                                }
                                if (callbacks.onProgress) callbacks.onProgress(bytesLoaded, codecLabel, resLabel);
                            }
                            readLoop();
                        }).catch(function (err) {
                            if (!stopped) failWith('Поток архива прерван: ' + String(err && err.message ? err.message : err));
                        });
                    }
                    readLoop();
                }).catch(function (err) {
                    if (!stopped) {
                        failWith('Браузер ТВ не смог открыть HTTP-поток архива ' + cam.ip + ':' + httpPort + ' (' + String(err && err.message ? err.message : err) + ').');
                    }
                });
            }

            var cached = runtimeState.digestChallenges[cacheKey];
            if (cached) {
                doFetchWithAuth(buildDigestAuthHeader(method, pathWithQuery, user, pass, cached), 1, cached.nonce || '');
            } else {
                doFetchWithAuth('', 0, '');
            }
        }

        setStatus('Подключение к архиву ' + cam.ip + ':' + (cam.httpPort || 80) + '...');
        mediaSource = new window.MediaSource();
        msUrl = URL.createObjectURL(mediaSource);
        videoEl.src = msUrl;
        mediaSource.addEventListener('sourceopen', function () {
            if (stopped) return;
            var xmlBody = buildHikvisionDownloadXml(cam, segObj, activeUri);
            openDigestDownloadFetch('POST', '/ISAPI/ContentMgmt/download', xmlBody, true);
        });

        return {
            stop: stop,
            getBytesLoaded: function () { return bytesLoaded; },
            getMeta: function () { return { codec: codecLabel, res: resLabel }; }
        };
    }

    // -------------------------------------------------------------------------
    // Component 3B: Fullscreen Archive Player with Zoomable Bottom Timeline & Speed (vektor_cctv_archive_player)
    // Supports BOTH PC Bridge HLS AND Direct TV HTTP MSE (no PC needed on LG WebOS!)
    // -------------------------------------------------------------------------

    function VektorArchivePlayerComponent() {
        var html = $('<div class="vk-arch-wrap"></div>');
        var ctx = runtimeState.activeArchivePlayback || null;
        var destroyed = false;
        var hlsInst = null;
        var mseHandle = null;
        var videoEl = null;
        var stageNode = null;
        var diagOverlay = null;
        var tickTimer = null;
        var SPEED_STEPS = [1, 2, 4, 8];
        var speedIdx = 0;
        var aspectMode = getAspectRatioMode();
        var zoomIdx = 2; // Default 4x (6h) during playback for easy scrubbing
        var viewStartMin = 0;
        var cursorMin = 0;
        var userScrubbing = false;
        var playMode = (ctx && ctx.mode) ? ctx.mode : 'bridge_hls';
        var currentSeg = ctx ? ctx.segment : null;
        var allSegments = (ctx && ctx.allSegments) ? ctx.allSegments : [];
        var segIndex = ctx ? (ctx.segIndex || 0) : 0;
        var dateYmd = (ctx && ctx.dateYmd) ? ctx.dateYmd : formatLocalDateYmd(new Date());
        var cam = ctx ? ctx.cam : null;
        var activeHlsUrl = ctx ? ctx.hlsUrl : '';
        var mseStatusPrefix = '';

        var scrubberEl = null;
        var barNode = null;
        var hoursNode = null;
        var statusNode = null;
        var titleNode = null;
        var timeBadgeNode = null;
        var zoomBadgeNode = null;
        var segInfoNode = null;
        var playPauseLabel = null;
        var speedBtnLabel = null;
        var aspectBtnLabel = null;

        function applyArchiveVideoAspect() {
            if (!videoEl || !stageNode) return;
            if (aspectMode === 'original') {
                videoEl.style.width = '100%';
                videoEl.style.height = '100%';
                videoEl.style.objectFit = 'contain';
                return;
            }
            if (aspectMode === 'fill') {
                videoEl.style.width = '100%';
                videoEl.style.height = '100%';
                videoEl.style.objectFit = 'fill';
                return;
            }
            var sw = stageNode.clientWidth || (window.innerWidth || 1280);
            var sh = stageNode.clientHeight || Math.max(240, (window.innerHeight || 720) - 180);
            var targetRatio = aspectMode === '4:3' ? (4 / 3) : (16 / 9);
            var boxW = sw;
            var boxH = Math.round(sw / targetRatio);
            if (boxH > sh) {
                boxH = sh;
                boxW = Math.round(sh * targetRatio);
            }
            videoEl.style.width = boxW + 'px';
            videoEl.style.height = boxH + 'px';
            videoEl.style.objectFit = 'fill';
        }

        function onArchiveResize() {
            if (!destroyed) applyArchiveVideoAspect();
        }

        function getCurSegStartMin() {
            if (!currentSeg) return 0;
            return getSegmentMinuteRange(currentSeg, getDayStartMs(dateYmd)).start;
        }

        function syncViewportToCursor() {
            var span = ARCHIVE_ZOOM_LEVELS[zoomIdx].spanMin;
            cursorMin = clampArchiveMinute(cursorMin);
            if (cursorMin < viewStartMin || cursorMin > viewStartMin + span) {
                viewStartMin = Math.max(0, Math.min(1440 - span, cursorMin - span / 2));
            }
            viewStartMin = Math.max(0, Math.min(1440 - span, viewStartMin));
        }

        function hideDiag() {
            if (diagOverlay) diagOverlay.hide();
        }

        function showDiag(title, desc) {
            if (!diagOverlay) return;
            diagOverlay.find('.vk-live-diag-title').text(title);
            diagOverlay.find('.vk-live-diag-desc').text(desc);
            diagOverlay.show();
        }

        function repaintTimeline() {
            if (!barNode) return;
            var dayStartMs = getDayStartMs(dateYmd);
            var z = ARCHIVE_ZOOM_LEVELS[zoomIdx] || ARCHIVE_ZOOM_LEVELS[0];
            paintZoomableTimelineDom(barNode, hoursNode, allSegments, dayStartMs, zoomIdx, viewStartMin, cursorMin);
            if (timeBadgeNode) timeBadgeNode.textContent = formatMinuteOfDay(cursorMin, true);
            if (zoomBadgeNode) zoomBadgeNode.textContent = 'Зум ' + z.label;
            if (segInfoNode) {
                var hit = findSegmentAtMinute(allSegments, cursorMin, dayStartMs);
                segInfoNode.textContent = userScrubbing
                    ? ('OK — перейти к ' + formatMinuteOfDay(cursorMin, true))
                    : (hit ? ('Запись ' + formatIsoToLocalHms(hit.startTime) + '–' + formatIsoToLocalHms(hit.endTime)) : formatDisplayDate(dateYmd));
            }
        }

        function updateStatusText() {
            if (!statusNode || !videoEl) return;
            var spd = SPEED_STEPS[speedIdx] || 1;
            var curS = Math.floor(videoEl.currentTime || 0);
            var durS = isFinite(videoEl.duration) ? Math.floor(videoEl.duration) : 0;
            var stLabel = videoEl.paused ? 'ПАУЗА' : ('▶ ' + spd + '×');
            var extra = '';
            if (playMode === 'direct_mse' && mseHandle) {
                var meta = mseHandle.getMeta();
                var mb = mseHandle.getBytesLoaded();
                extra = (meta.res ? (meta.res + ' · ') : '') + (mb > 0 ? (formatBytes(mb) + ' · ') : '');
            }
            if (curS > 0 || durS > 0) {
                statusNode.textContent = (playMode === 'direct_mse' ? 'HTTP · ' : 'HLS · ') + extra + stLabel + ' · ' + formatDuration(curS) + (durS > 0 ? (' / ' + formatDuration(durS)) : '');
            } else if (mseStatusPrefix) {
                statusNode.textContent = mseStatusPrefix;
            }
            if (playPauseLabel) playPauseLabel.textContent = videoEl.paused ? '▶ Продолжить' : '⏸ Пауза';
            if (speedBtnLabel) speedBtnLabel.textContent = 'Скорость: ' + spd + '×';
        }

        function destroyActiveStream() {
            if (mseHandle) {
                try { mseHandle.stop(); } catch (em) {}
                mseHandle = null;
            }
            if (hlsInst) {
                try { hlsInst.destroy(); } catch (e) {}
                hlsInst = null;
            }
            if (videoEl) {
                try { videoEl.pause(); } catch (e1) {}
                try { videoEl.removeAttribute('src'); videoEl.load(); } catch (e2) {}
            }
        }

        function attachHlsStream(url, titleText) {
            if (destroyed || !videoEl) return;
            destroyActiveStream();
            hideDiag();
            activeHlsUrl = url;
            if (titleNode && titleText) titleNode.textContent = titleText;
            if (statusNode) statusNode.textContent = 'HLS · Буферизация...';
            var spd = SPEED_STEPS[speedIdx] || 1;
            if (window.Hls && typeof window.Hls.isSupported === 'function' && window.Hls.isSupported()) {
                hlsInst = new window.Hls({
                    enableWorker: true,
                    lowLatencyMode: false,
                    backBufferLength: 30
                });
                hlsInst.loadSource(url);
                hlsInst.attachMedia(videoEl);
                hlsInst.on(window.Hls.Events.MANIFEST_PARSED, function () {
                    if (destroyed || !videoEl) return;
                    try { videoEl.playbackRate = spd; } catch (e) {}
                    try {
                        var pr = videoEl.play();
                        if (pr && typeof pr.catch === 'function') pr.catch(function () {});
                    } catch (e2) {}
                });
                hlsInst.on(window.Hls.Events.ERROR, function (_ev, data) {
                    if (data && data.fatal && statusNode) {
                        statusNode.textContent = 'Ошибка HLS — нажмите «Плеер Lampa»';
                    }
                });
            } else {
                videoEl.src = url;
                try { videoEl.playbackRate = spd; } catch (e3) {}
                try {
                    var pr2 = videoEl.play();
                    if (pr2 && typeof pr2.catch === 'function') pr2.catch(function () {});
                } catch (e4) {}
            }
        }

        function loadSegmentDirectMse(segObj) {
            if (!cam || !segObj || destroyed || !videoEl) return;
            destroyActiveStream();
            hideDiag();
            currentSeg = segObj;
            cursorMin = getCurSegStartMin();
            userScrubbing = false;
            syncViewportToCursor();
            repaintTimeline();

            var titleStr = cam.name + ' · Архив ' + formatIsoToLocalHms(segObj.startTime) + '–' + formatIsoToLocalHms(segObj.endTime);
            if (titleNode) titleNode.textContent = titleStr;
            mseStatusPrefix = 'HTTP · Подключение к ' + cam.ip + '...';
            if (statusNode) statusNode.textContent = mseStatusPrefix;

            mseHandle = startDirectHikvisionArchiveMse(cam, segObj, videoEl, function () {
                return SPEED_STEPS[speedIdx] || 1;
            }, {
                onStatus: function (st) {
                    mseStatusPrefix = st;
                    if (statusNode) statusNode.textContent = st;
                },
                onProgress: function (bytes, codec, res) {
                    if (videoEl && videoEl.currentTime > 0) hideDiag();
                    if (codec && res && (!videoEl || videoEl.currentTime <= 0)) {
                        mseStatusPrefix = 'HTTP · ' + codec + ' ' + res + ' · ' + formatBytes(bytes);
                        if (statusNode) statusNode.textContent = mseStatusPrefix;
                    }
                },
                onError: function (errMsg) {
                    if (destroyed) return;
                    mseStatusPrefix = 'Ошибка прямого архива';
                    if (statusNode) statusNode.textContent = mseStatusPrefix;
                    showDiag('Не удалось воспроизвести архив напрямую', errMsg);
                }
            });
        }

        function loadSegment(segObj) {
            if (!cam || !segObj || destroyed) return;
            if (playMode === 'direct_mse') {
                loadSegmentDirectMse(segObj);
                return;
            }
            currentSeg = segObj;
            cursorMin = getCurSegStartMin();
            userScrubbing = false;
            syncViewportToCursor();
            repaintTimeline();

            var titleStr = cam.name + ' · Архив ' + formatIsoToLocalHms(segObj.startTime) + '–' + formatIsoToLocalHms(segObj.endTime);
            if (titleNode) titleNode.textContent = titleStr;
            if (statusNode) statusNode.textContent = 'Загрузка отрезка с DVR...';

            var procMode = getHlsProcessingMode();
            var payload = cam.source === 'bridge'
                ? {
                    cameraId: cam.cameraId,
                    channelNumber: cam.channelNumber,
                    playbackUri: segObj.playbackUri || '',
                    startTime: segObj.startTime,
                    endTime: segObj.endTime,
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
                    playbackUri: segObj.playbackUri || '',
                    startTime: segObj.startTime,
                    endTime: segObj.endTime,
                    processing: procMode,
                    label: titleStr
                };

            httpJson('POST', getBridgeUrl() + '/api/lampa/stream/playback', payload, 12000, function (res) {
                if (destroyed) return;
                if (!res || !res.ok || !res.hlsUrl) {
                    notify('Ошибка отрезка: ' + (res && res.error ? res.error : 'нет ответа'));
                    if (statusNode) statusNode.textContent = 'Ошибка загрузки';
                    return;
                }
                attachHlsStream(getBridgeUrl() + res.hlsUrl, titleStr);
            }, function (err) {
                if (destroyed) return;
                notify('Ошибка архива: ' + err);
                if (statusNode) statusNode.textContent = 'Ошибка сети';
            });
        }

        function jumpToCursorTime() {
            var dayStartMs = getDayStartMs(dateYmd);
            if (currentSeg && videoEl && videoEl.buffered && videoEl.buffered.length > 0) {
                var r = getSegmentMinuteRange(currentSeg, dayStartMs);
                if (cursorMin >= r.start && cursorMin <= r.end) {
                    var offsetSec = Math.max(0, (cursorMin - r.start) * 60);
                    var bStart = videoEl.buffered.start(0);
                    var bEnd = videoEl.buffered.end(videoEl.buffered.length - 1);
                    if (offsetSec >= bStart && offsetSec < bEnd - 1) {
                        videoEl.currentTime = offsetSec;
                        userScrubbing = false;
                        repaintTimeline();
                        updateStatusText();
                        return;
                    }
                }
            }
            var targetSeg = buildSegmentAtMinute(dateYmd, cursorMin, allSegments, cam);
            loadSegment(targetSeg);
        }

        function seekSeconds(deltaSec) {
            if (!videoEl) return;
            var cur = videoEl.currentTime || 0;
            var next = cur + deltaSec;
            if (playMode === 'direct_mse' && videoEl.buffered && videoEl.buffered.length > 0) {
                var bStart = videoEl.buffered.start(0);
                var bEnd = videoEl.buffered.end(videoEl.buffered.length - 1);
                if (next < bStart || next > bEnd - 1) {
                    cursorMin = clampArchiveMinute(getCurSegStartMin() + (next / 60));
                    syncViewportToCursor();
                    repaintTimeline();
                    loadSegment(buildSegmentAtMinute(dateYmd, cursorMin, allSegments, cam));
                    return;
                }
            } else {
                if (next < 0) {
                    if (segIndex > 0 && allSegments[segIndex - 1]) {
                        segIndex -= 1;
                        loadSegment(allSegments[segIndex]);
                        return;
                    }
                    next = 0;
                } else if (isFinite(videoEl.duration) && next > videoEl.duration - 1) {
                    if (segIndex + 1 < allSegments.length) {
                        segIndex += 1;
                        loadSegment(allSegments[segIndex]);
                        return;
                    }
                    next = Math.max(0, videoEl.duration - 1);
                }
            }
            try { videoEl.currentTime = next; } catch (e) {}
            cursorMin = clampArchiveMinute(getCurSegStartMin() + (next / 60));
            syncViewportToCursor();
            repaintTimeline();
            updateStatusText();
        }

        function bindPlayerCtrl() {
            Lampa.Controller.add('content', {
                toggle: function () {
                    Lampa.Controller.collectionSet(html);
                    Lampa.Controller.collectionFocus(scrubberEl ? scrubberEl[0] : false, html);
                },
                left: function () {
                    if (scrubberEl && scrubberEl.hasClass('focus')) {
                        userScrubbing = true;
                        cursorMin = clampArchiveMinute(cursorMin - ARCHIVE_ZOOM_LEVELS[zoomIdx].stepMin);
                        syncViewportToCursor();
                        repaintTimeline();
                        return;
                    }
                    if (navCanMove('left')) navMove('left');
                },
                right: function () {
                    if (scrubberEl && scrubberEl.hasClass('focus')) {
                        userScrubbing = true;
                        cursorMin = clampArchiveMinute(cursorMin + ARCHIVE_ZOOM_LEVELS[zoomIdx].stepMin);
                        syncViewportToCursor();
                        repaintTimeline();
                        return;
                    }
                    if (navCanMove('right')) navMove('right');
                },
                up: function () { if (navCanMove('up')) navMove('up'); },
                down: function () { if (navCanMove('down')) navMove('down'); },
                back: function () { Lampa.Activity.backward(); }
            });
            Lampa.Controller.toggle('content');
        }

        this.create = function () {
            if (!ctx || (!activeHlsUrl && playMode !== 'direct_mse') || !cam || !currentSeg) {
                html.html('<div class="vk-tv-empty"><h2>Запись не выбрана</h2></div>');
                return this.render();
            }
            cursorMin = getCurSegStartMin();
            syncViewportToCursor();

            var topBar = $(
                '<div class="vk-arch-top">' +
                    '<div class="vk-arch-title">' + escHtml(ctx.title || 'Архив Hikvision') + '</div>' +
                    '<div class="vk-arch-status">Запуск...</div>' +
                '</div>'
            );
            titleNode = topBar.find('.vk-arch-title')[0];
            statusNode = topBar.find('.vk-arch-status')[0];
            html.append(topBar);

            var stage = $(
                '<div class="vk-arch-stage">' +
                    '<video class="vk-arch-video" autoplay playsinline></video>' +
                    '<div class="vk-live-diag" style="display:none;position:absolute;background:rgba(8,12,20,0.92);border:1px solid #263449;border-radius:0.65em;">' +
                        '<div class="vk-live-diag-title"></div>' +
                        '<div class="vk-live-diag-desc" style="color:#CBD5E1;font-size:0.92em;line-height:1.45;"></div>' +
                    '</div>' +
                '</div>'
            );
            stageNode = stage[0];
            videoEl = stage.find('video')[0];
            diagOverlay = stage.find('.vk-live-diag');
            if (videoEl) {
                videoEl.addEventListener('loadedmetadata', onArchiveResize);
            }
            html.append(stage);

            var hud = $(
                '<div class="vk-arch-hud">' +
                    '<div class="vk-tl-meta">' +
                        '<div>' +
                            '<span class="vk-tl-time-badge"></span> ' +
                            '<span class="vk-tl-zoom-badge"></span>' +
                        '</div>' +
                        '<div class="vk-tl-seg-info" style="color:#E2E8F0;font-weight:600;"></div>' +
                    '</div>' +
                    '<div class="vk-tv-timeline-bar selector"></div>' +
                    '<div class="vk-tv-timeline-hours"></div>' +
                    '<div class="vk-arch-bar"></div>' +
                '</div>'
            );
            scrubberEl = hud.find('.vk-tv-timeline-bar');
            barNode = scrubberEl[0];
            hoursNode = hud.find('.vk-tv-timeline-hours')[0];
            timeBadgeNode = hud.find('.vk-tl-time-badge')[0];
            zoomBadgeNode = hud.find('.vk-tl-zoom-badge')[0];
            segInfoNode = hud.find('.vk-tl-seg-info')[0];

            scrubberEl.on('hover:enter', function () {
                jumpToCursorTime();
            });
            scrubberEl.on('click', function (evt) {
                try {
                    var rect = barNode.getBoundingClientRect();
                    if (rect && rect.width > 0) {
                        var ratio = Math.max(0, Math.min(1, (evt.clientX - rect.left) / rect.width));
                        cursorMin = clampArchiveMinute(viewStartMin + ratio * ARCHIVE_ZOOM_LEVELS[zoomIdx].spanMin);
                        userScrubbing = true;
                        repaintTimeline();
                        jumpToCursorTime();
                    }
                } catch (e) {}
            });

            var barBtns = hud.find('.vk-arch-bar');
            var btnPlay = $('<div class="vk-tv-btn vk-primary selector"><span>⏸ Пауза</span></div>');
            playPauseLabel = btnPlay.find('span')[0];
            btnPlay.on('hover:enter', function () {
                if (!videoEl) return;
                if (videoEl.paused) {
                    try { videoEl.play(); } catch (e) {}
                } else {
                    try { videoEl.pause(); } catch (e2) {}
                }
                updateStatusText();
            });
            barBtns.append(btnPlay);

            var btnBack30 = $('<div class="vk-tv-btn selector"><span>◀ −30с</span></div>');
            btnBack30.on('hover:enter', function () { seekSeconds(-30); });
            barBtns.append(btnBack30);

            var btnFwd30 = $('<div class="vk-tv-btn selector"><span>+30с ▶</span></div>');
            btnFwd30.on('hover:enter', function () { seekSeconds(30); });
            barBtns.append(btnFwd30);

            var btnSpeed = $('<div class="vk-tv-btn selector"><span>Скорость: 1×</span></div>');
            speedBtnLabel = btnSpeed.find('span')[0];
            btnSpeed.on('hover:enter', function () {
                speedIdx = (speedIdx + 1) % SPEED_STEPS.length;
                var spd = SPEED_STEPS[speedIdx];
                if (videoEl) {
                    try { videoEl.playbackRate = spd; } catch (e) {}
                }
                updateStatusText();
                notify('Скорость воспроизведения: ' + spd + '×');
            });
            barBtns.append(btnSpeed);

            var btnAspect = $('<div class="vk-tv-btn selector"><span>Формат: ' + escHtml(getAspectRatioLabel(aspectMode)) + '</span></div>');
            aspectBtnLabel = btnAspect.find('span')[0];
            btnAspect.on('hover:enter', function () {
                aspectMode = aspectMode === '16:9' ? 'fill' : (aspectMode === 'fill' ? 'original' : '16:9');
                setPref(KEYS.ASPECT_RATIO, aspectMode);
                if (aspectBtnLabel) aspectBtnLabel.textContent = 'Формат: ' + getAspectRatioLabel(aspectMode);
                applyArchiveVideoAspect();
                notify('Формат кадра: ' + getAspectRatioLabel(aspectMode));
            });
            barBtns.append(btnAspect);

            var btnZOut = $('<div class="vk-tv-btn selector"><span>🔍−</span></div>');
            btnZOut.on('hover:enter', function () {
                zoomIdx = Math.max(0, zoomIdx - 1);
                syncViewportToCursor();
                repaintTimeline();
            });
            barBtns.append(btnZOut);

            var btnZIn = $('<div class="vk-tv-btn selector"><span>🔍+</span></div>');
            btnZIn.on('hover:enter', function () {
                zoomIdx = Math.min(ARCHIVE_ZOOM_LEVELS.length - 1, zoomIdx + 1);
                syncViewportToCursor();
                repaintTimeline();
            });
            barBtns.append(btnZIn);

            if (allSegments.length > 1) {
                var btnPrev = $('<div class="vk-tv-btn selector"><span>⏮ Пред.</span></div>');
                btnPrev.on('hover:enter', function () {
                    if (segIndex > 0) {
                        segIndex -= 1;
                        loadSegment(allSegments[segIndex]);
                    } else {
                        notify('Это первый отрезок');
                    }
                });
                barBtns.append(btnPrev);

                var btnNext = $('<div class="vk-tv-btn selector"><span>След. ⏭</span></div>');
                btnNext.on('hover:enter', function () {
                    if (segIndex + 1 < allSegments.length) {
                        segIndex += 1;
                        loadSegment(allSegments[segIndex]);
                    } else {
                        notify('Это последний отрезок');
                    }
                });
                barBtns.append(btnNext);
            }

            if (playMode === 'direct_mse') {
                var btnRetry = $('<div class="vk-tv-btn selector"><span>Повторить</span></div>');
                btnRetry.on('hover:enter', function () { loadSegmentDirectMse(currentSeg); });
                barBtns.append(btnRetry);

                var btnRtsp = $('<div class="vk-tv-btn selector"><span>Внеш. RTSP</span></div>');
                btnRtsp.on('hover:enter', function () {
                    var rtspUrl = buildDirectPlaybackRtsp(cam, new Date(currentSeg.startTime), new Date(currentSeg.endTime), currentSeg.playbackUri);
                    openExternalRtspOnTv({ title: titleNode ? titleNode.textContent : 'Архив', url: rtspUrl }, []);
                });
                barBtns.append(btnRtsp);
            } else {
                var btnNative = $('<div class="vk-tv-btn selector"><span>Плеер Lampa</span></div>');
                btnNative.on('hover:enter', function () {
                    if (!activeHlsUrl) return;
                    Lampa.Player.play({
                        title: titleNode ? titleNode.textContent : 'Архив Hikvision',
                        url: activeHlsUrl
                    });
                });
                barBtns.append(btnNative);
            }

            html.append(hud);
            repaintTimeline();
            applyArchiveVideoAspect();
            setTimeout(onArchiveResize, 80);
            if (window.addEventListener) window.addEventListener('resize', onArchiveResize);

            if (playMode === 'direct_mse') {
                loadSegmentDirectMse(currentSeg);
            } else {
                attachHlsStream(activeHlsUrl, ctx.title || 'Архив Hikvision');
            }

            tickTimer = setInterval(function () {
                if (destroyed || !videoEl) return;
                updateStatusText();
                if (!userScrubbing && !videoEl.paused && videoEl.currentTime > 0) {
                    cursorMin = clampArchiveMinute(getCurSegStartMin() + (videoEl.currentTime / 60));
                    syncViewportToCursor();
                    repaintTimeline();
                }
            }, 600);

            return this.render();
        };

        this.start = function () {
            setFullscreenChromeHidden(true);
            bindPlayerCtrl();
            setTimeout(onArchiveResize, 50);
        };
        this.pause = function () {
            if (videoEl) { try { videoEl.pause(); } catch (e) {} }
            setFullscreenChromeHidden(false);
        };
        this.render = function () { return html; };
        this.destroy = function () {
            destroyed = true;
            if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
            if (window.removeEventListener) window.removeEventListener('resize', onArchiveResize);
            if (videoEl) {
                try { videoEl.removeEventListener('loadedmetadata', onArchiveResize); } catch (e0) {}
            }
            destroyActiveStream();
            setFullscreenChromeHidden(false);
            html.remove();
        };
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

            var btnAddCloud = $('<div class="vk-tv-btn selector"><span>+ Облако Hik-Connect</span></div>');
            tvScroll.bindFocus(btnAddCloud, true);
            btnAddCloud.on('hover:enter', function () {
                openCloudSettingsModal(function (cfg) {
                    if (cfg && cfg.enabled) {
                        navigateToCamerasHome();
                        return;
                    }
                    renderDevices();
                    bindCtrl();
                }, function () {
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

            var cloudCfg = getCloudConfigFromPrefs();
            var hasAnyCloudData = Boolean(cloudCfg.enabled || cloudCfg.cloudAccount || cloudCfg.ddnsHost || cloudCfg.cloudSerial);
            if (hasAnyCloudData) {
                var cloudSubDesc = 'Выключено · нажмите OK, чтобы включить (нужны только Сервер + Логин + Пароль)';
                if (cloudCfg.enabled) {
                    if (cloudCfg.authMode === 'ddns') {
                        cloudSubDesc = 'Включено · Hik-Connect DDNS · ' + (cloudCfg.ddnsHost || 'домен не указан') + ' · ' + cloudCfg.channelCount + ' кан.';
                    } else if (cloudCfg.authMode === 'ezviz') {
                        cloudSubDesc = 'Включено · EZVIZ Open Platform · SN ' + (cloudCfg.cloudSerial || '—') + ' · ' + getCloudRegionLabel(cloudCfg.cloudRegion) + ' · ' + cloudCfg.channelCount + ' кан.';
                    } else {
                        cloudSubDesc = 'Включено · Аккаунт Hik-Connect · ' + (cloudCfg.cloudAccount || 'не указан') + ' · ' + getHikServerLabel(cloudCfg.cloudServer);
                    }
                }
                var cloudBanner = $(
                    '<div class="vk-tv-row selector" style="' + (cloudCfg.enabled ? 'border-color:#22C55E;background:#11261B;margin-bottom:0.8em;' : 'margin-bottom:0.8em;') + '">' +
                        '<div class="vk-tv-row-main">' +
                            '<div class="vk-tv-row-title">Облако Hik-Connect (Сервер + Логин + Пароль)</div>' +
                            '<div class="vk-tv-row-sub">' + escHtml(cloudSubDesc) + '</div>' +
                        '</div>' +
                        '<div class="vk-tv-row-right">' + (cloudCfg.enabled ? 'Настроить' : 'Включить') + '</div>' +
                    '</div>'
                );
                tvScroll.bindFocus(cloudBanner, false);
                cloudBanner.on('hover:enter', function () {
                    openCloudSettingsModal(function () {
                        renderDevices();
                        bindCtrl();
                    }, function () {
                        renderDevices();
                        bindCtrl();
                    });
                });
                html.append(cloudBanner);
            }

            html.append('<div class="vk-tv-section-label">Сохранённые устройства на телевизоре (' + localDevs.length + ')</div>');
            if (localDevs.length === 0) {
                html.append('<div class="vk-tv-notice">Пока нет сохранённых устройств. Нажмите «Сканировать сеть», «+ DVR / DDNS» или «+ Облако Hik-Connect» (достаточно Сервера, Логина и Пароля).</div>');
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
        function getModeLabel(m) {
            return m === 'auto'
                ? 'Авто (Шлюз + Прямой)'
                : (m === 'bridge' ? 'Через шлюз Vektor NVR' : 'Напрямую к Hikvision (без ПК)');
        }
        function getPlayerModeLabel(p) {
            return p === 'auto'
                ? 'Авто (Живой поток / HLS)'
                : (p === 'hls' ? 'Встроенный HLS-плеер' : 'Прямой RTSP (внешний плеер)');
        }
        function getBridgeStatusText() {
            return runtimeState.bridgeOnline
                ? (runtimeState.bridgeAuthRequired && !runtimeState.bridgeAuthenticated
                    ? 'В сети, но требуется пароль доступа'
                    : ('В сети · камер: ' + runtimeState.bridgeCameras.length))
                : 'Не используется';
        }

        function render(focusIdx) {
            var wrap = $('<div class="vk-tv-list"></div>');
            var rowCount = 0;

            function addRow(title, sub, val, fn, rowStyle) {
                var myIdx = rowCount;
                rowCount += 1;
                var r = $(
                    '<div class="vk-tv-row selector"' + (rowStyle ? (' style="' + rowStyle + '"') : '') + '>' +
                        '<div class="vk-tv-row-main"><div class="vk-tv-row-title">' + escHtml(title) + '</div>' + (sub ? '<div class="vk-tv-row-sub">' + escHtml(sub) + '</div>' : '') + '</div>' +
                        '<div class="vk-tv-row-right">' + escHtml(val) + '</div>' +
                    '</div>'
                );
                var rightNode = r.find('.vk-tv-row-right')[0];
                var subNode = r.find('.vk-tv-row-sub')[0] || null;
                r.on('hover:enter', function () {
                    fn(r, rightNode, subNode, myIdx);
                });
                wrap.append(r);
                return r;
            }

            var cloudCfgQ = getCloudConfigFromPrefs();
            var cloudValQ = cloudCfgQ.enabled
                ? ('ВКЛ · ' + (cloudCfgQ.authMode === 'ddns' ? (cloudCfgQ.ddnsHost || 'DDNS') : (cloudCfgQ.cloudAccount || cloudCfgQ.cloudSerial || 'Hik-Connect')))
                : 'ВЫКЛ (настроить)';
            addRow(
                'Облако Hik-Connect (Сервер + Пароль)',
                'Вход по аккаунту Hik-Connect или DDNS (AppKey не требуется)',
                cloudValQ,
                function (_r, _right, _sub, myIdx) {
                    Lampa.Modal.close();
                    openCloudSettingsModal(function () { render(myIdx); }, function () { render(myIdx); });
                },
                cloudCfgQ.enabled ? 'border-color:#22C55E;background:#11261B;' : 'border-color:#2563EB;background:#13203A;'
            );

            addRow(
                'Источник камер в списке',
                'Только LAN (локальный DVR), Только облако (Hik-Connect) или Показывать отдельно',
                getCameraSourceFilterLabel(),
                function (_r, rightNode) {
                    var nextSrc = getNextCameraSourceFilter();
                    setPref(KEYS.CLOUD_HC_SHOW_SEPARATE, nextSrc);
                    runtimeState.devicesDirty = true;
                    if (rightNode) rightNode.textContent = getCameraSourceFilterLabel(nextSrc);
                }
            );

            addRow('Режим мультиэкрана', 'Живой MJPEG — плавное видео 10–12 к/с; Быстрые кадры — для 6+ камер', getMultiModeLabel(), function (_r, rightNode) {
                var nextM = getMultiMode() === 'mjpeg' ? 'parallel' : 'mjpeg';
                setPref(KEYS.MULTI_MODE, nextM);
                if (rightNode) rightNode.textContent = getMultiModeLabel(nextM);
            });

            addRow('Режим подключения', 'Авто: использует ПК-шлюз Vektor NVR если доступен, иначе напрямую с ТВ', getModeLabel(getConnectionMode()), function (_r, rightNode) {
                var cur = getConnectionMode();
                var next = cur === 'auto' ? 'direct' : (cur === 'direct' ? 'bridge' : 'auto');
                setPref(KEYS.MODE, next);
                if (rightNode) rightNode.textContent = getModeLabel(next);
            });

            addRow('Качество потока (HD / SD)', 'HD (основной поток X01 — 1080p/720p) или SD (доп. поток X02 — лёгкий)', getDefaultQuality() === 'sub' ? 'SD (Лёгкий)' : 'HD (Основной)', function (_r, rightNode) {
                var nextQ = getDefaultQuality() === 'main' ? 'sub' : 'main';
                setPref(KEYS.QUALITY, nextQ);
                if (rightNode) rightNode.textContent = nextQ === 'sub' ? 'SD (Лёгкий)' : 'HD (Основной)';
            });

            addRow('Пропорции изображения', '16:9 исправляет горизонтальное сжатие Hikvision 1080p-Lite (960×1080)', getAspectRatioLabel(getAspectRatioMode()), function (_r, rightNode) {
                var a = getAspectRatioMode();
                var nextA = a === '16:9' ? 'original' : (a === 'original' ? '4:3' : '16:9');
                setPref(KEYS.ASPECT_RATIO, nextA);
                if (rightNode) rightNode.textContent = getAspectRatioLabel(nextA);
            });

            addRow('Фильтр картинки (прямой режим)', 'Построчный деинтерлейс и повышение резкости без потери чёткости', getFilterModeLabel(), function (_r, rightNode) {
                var nextF = getNextFilterMode(getFilterMode());
                setPref(KEYS.FILTER_MODE, nextF);
                if (rightNode) rightNode.textContent = getFilterModeLabel(nextF);
            });

            addRow('Режим видеоплеера', 'Авто: HLS / живой поток для Smart TV; RTSP для внешнего плеера VLC', getPlayerModeLabel(getPlayerMode()), function (_r, rightNode) {
                var curP = getPlayerMode();
                var nextP = curP === 'auto' ? 'hls' : (curP === 'hls' ? 'rtsp' : 'auto');
                setPref(KEYS.PLAYER_MODE, nextP);
                if (rightNode) rightNode.textContent = getPlayerModeLabel(nextP);
            });

            addRow('Обновление главного экрана', 'По умолчанию «Плавно (5–10 к/с · живое видео)» — живой поток прямо на плитках', getPreviewModeLabel(getPreviewMode()), function (_r, rightNode) {
                var opts = ['smooth', 'live', '5', '10', 'once', '0'];
                var idx = opts.indexOf(getPreviewMode());
                var nextOpt = opts[(idx + 1) % opts.length];
                setPref(KEYS.PREVIEW_SEC, nextOpt);
                if (rightNode) rightNode.textContent = getPreviewModeLabel(nextOpt);
            });

            var bridgeUrlRightNode = null;
            var bridgeUrlRow = addRow('Адрес ПК-шлюза Vektor NVR (необязательно)', 'Даёт плавный HD 1080p 25 к/с, 12 к/с мультиэкран и прокси для Hik-Connect', getBridgeUrl() || 'Не задан', function (_r, _right, _sub, myIdx) {
                openModalInput({ title: 'URL Vektor NVR (например http://192.168.1.10:3000)', value: getBridgeUrl(), free: true, nosave: true }, function (v) {
                    if (v !== undefined && v !== null) setPref(KEYS.BRIDGE, String(v).trim().replace(/\/+$/, ''));
                }, function () { render(myIdx); });
            });
            bridgeUrlRightNode = bridgeUrlRow.find('.vk-tv-row-right')[0] || null;

            addRow('Пароль ПК-шлюза (необязательно)', 'Заполняется только при удалённом подключении к ПК Vektor NVR', getBridgeKey() ? '•••••• (задан)' : 'Не задан', function (_r, _right, _sub, myIdx) {
                openModalInput({ title: 'Пароль удалённого шлюза Vektor NVR', value: getBridgeKey(), free: true, nosave: true }, function (v) {
                    if (v !== undefined && v !== null) setPref(KEYS.BRIDGE_KEY, String(v).trim());
                }, function () { render(myIdx); });
            });

            addRow('Обработка видео на ПК-шлюзе', 'Чёткий HD 16:9 (деинтерлейс + 1080p) или Оригинал', getHlsProcessingLabel(), function (_r, rightNode) {
                var nextProc = getHlsProcessingMode() === 'hd169' ? 'original' : 'hd169';
                setPref(KEYS.HLS_PROC, nextProc);
                if (rightNode) rightNode.textContent = getHlsProcessingLabel(nextProc);
            });

            var bridgeTestSubNode = null;
            addRow('Найти ПК Vektor NVR в сети', 'Автопоиск компьютера со шлюзом (:3000)', 'Найти', function (_r, rightNode) {
                if (rightNode) rightNode.textContent = 'Поиск...';
                notify('Поиск ПК Vektor NVR в локальной сети...');
                startAutoBridgeDiscovery(function (hit) {
                    if (hit && hit.bridgeUrl) {
                        setPref(KEYS.BRIDGE, hit.bridgeUrl);
                        setPref(KEYS.MODE, 'auto');
                        if (bridgeUrlRightNode) bridgeUrlRightNode.textContent = hit.bridgeUrl;
                        checkBridgeHealth(true, function (ok) {
                            if (rightNode) rightNode.textContent = ok ? 'Найден ✓' : 'Нужен ключ';
                            if (bridgeTestSubNode) bridgeTestSubNode.textContent = 'Статус: ' + getBridgeStatusText();
                            notify(ok ? ('Подключён Vektor NVR: ' + hit.ip + ':3000') : ('Найден ПК ' + hit.ip + ', но нужен пароль шлюза'));
                        });
                    } else {
                        if (rightNode) rightNode.textContent = 'Не найден';
                        notify('ПК Vektor NVR в локальной сети не найден');
                    }
                }, true);
            });

            var bridgeTestRow = addRow('Проверить связь с ПК-шлюзом', 'Статус: ' + getBridgeStatusText(), 'Тест', function (_r, rightNode, subNode) {
                if (rightNode) rightNode.textContent = 'Тест...';
                checkBridgeHealth(true, function (ok) {
                    if (rightNode) rightNode.textContent = ok ? 'В сети ✓' : 'Офлайн';
                    if (subNode) subNode.textContent = 'Статус: ' + getBridgeStatusText();
                    notify(ok ? 'Шлюз Vektor NVR доступен (' + runtimeState.bridgeCameras.length + ' кам.)' : (runtimeState.bridgeOnline && runtimeState.bridgeAuthRequired ? 'Шлюз требует пароль удалённого доступа' : 'ПК-шлюз не подключён — работает прямой режим без ПК'));
                });
            });
            bridgeTestSubNode = bridgeTestRow.find('.vk-tv-row-sub')[0] || null;

            var loaderMeta = (window.VektorLampaLoader && window.VektorLampaLoader.getMeta)
                ? window.VektorLampaLoader.getMeta()
                : null;
            var verSub = 'Установлена v' + PLUGIN_VERSION + (loaderMeta && loaderMeta.sha ? (' · #' + String(loaderMeta.sha).slice(0, 7)) : '');
            addRow('Проверить обновление плагина', verSub, 'Обновить', function (_r, rightNode) {
                if (!window.VektorLampaLoader || typeof window.VektorLampaLoader.checkForUpdate !== 'function') {
                    notify('Установлена версия v' + PLUGIN_VERSION + ' (подключите через lampa.js для автообновлений)');
                    return;
                }
                if (rightNode) rightNode.textContent = 'Проверка...';
                notify('Проверка обновлений Vektor CCTV...');
                window.VektorLampaLoader.checkForUpdate(function (info) {
                    if (!info || !info.ok) {
                        if (rightNode) rightNode.textContent = 'Ошибка';
                        notify('Не удалось проверить обновление: ' + (info && info.error ? info.error : 'нет сети'));
                        return;
                    }
                    if (info.hasUpdate) {
                        notify('Найдено обновление v' + (info.remoteVersion || PLUGIN_VERSION) + ', загружаю...');
                        Lampa.Modal.close();
                        window.VektorLampaLoader.applyUpdateAndReload(info.remoteSha);
                    } else {
                        if (rightNode) rightNode.textContent = 'Актуальна ✓';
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
            if (focusIdx !== undefined && focusIdx !== null && focusIdx > 0) {
                focusModalRowAt(wrap, focusIdx);
            }
        }
        render(0);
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

            // --- HIK-CONNECT CLOUD (SERVER + ACCOUNT + PASSWORD, NO APPKEY REQUIRED) ---
            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: KEYS.CLOUD_ENABLED,
                    type: 'select',
                    values: {
                        '0': 'Выключено',
                        '1': 'Включено (камеры сразу в списке)'
                    },
                    default: '0'
                },
                field: {
                    name: 'Облако Hik-Connect',
                    description: 'Подключение по аккаунту Hik-Connect или DDNS (без AppKey и ключей разработчика)'
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: KEYS.CLOUD_AUTH_MODE,
                    type: 'select',
                    values: {
                        hikconnect: 'Аккаунт Hik-Connect (Сервер + Логин + Пароль)',
                        ddns: 'Hik-Connect DDNS (Домен + Пароль DVR)',
                        ezviz: 'EZVIZ Open Platform (расширенный)'
                    },
                    default: 'hikconnect'
                },
                field: {
                    name: 'Облако: способ подключения',
                    description: 'Выберите обычный вход Hik-Connect или DDNS'
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: KEYS.CLOUD_SERVER,
                    type: 'select',
                    values: {
                        auto: 'Авто · api.hik-connect.com',
                        sg: 'Сингапур · apiisgp.hik-connect.com',
                        eu: 'Европа · apiieu.hik-connect.com',
                        ru: 'РФ / СНГ · api.hik-connectru.com',
                        us: 'США · apiius.hik-connect.com',
                        guarding: 'Guarding Vision · api.guardingvision.com'
                    },
                    default: 'auto'
                },
                field: {
                    name: 'Облако: сервер Hik-Connect',
                    description: 'Оставьте «Авто» — регион определится сам по вашему аккаунту'
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: KEYS.CLOUD_ACCOUNT,
                    type: 'input',
                    values: '',
                    default: ''
                },
                field: {
                    name: 'Облако: логин (Email / Телефон или admin)',
                    description: 'Учётная запись Hik-Connect (или логин DVR для DDNS)'
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: KEYS.CLOUD_PASSWORD,
                    type: 'input',
                    values: '',
                    default: ''
                },
                field: {
                    name: 'Облако: пароль',
                    description: 'Пароль от аккаунта Hik-Connect (или пароль DVR для DDNS)'
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: KEYS.CLOUD_DDNS_HOST,
                    type: 'input',
                    values: '',
                    default: ''
                },
                field: {
                    name: 'Облако DDNS: домен или внешний IP (опционально)',
                    description: 'Например myhome.hik-connect.com (только для режима DDNS)'
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: 'vektor_cctv_test_cloud',
                    type: 'button'
                },
                field: {
                    name: 'Войти в облако Hik-Connect и загрузить камеры',
                    description: 'Проверяет вход по серверу, логину и паролю и загружает все камеры'
                },
                onChange: function () {
                    var c = getCloudConfigFromPrefs();
                    if (c.authMode === 'hikconnect') {
                        if (!c.cloudAccount || !c.cloudPassword) {
                            notify('Сначала укажите логин и пароль аккаунта Hik-Connect');
                            return;
                        }
                        notify('Вход в облако Hik-Connect...');
                        loginHikConnectAccount(c, function (res) {
                            if (res && res.ok) {
                                setPref(KEYS.CLOUD_ENABLED, '1');
                                runtimeState.devicesDirty = true;
                                notify('Облако Hik-Connect подключено! Камер: ' + ((res.cameras && res.cameras.length) || 0));
                            } else {
                                notify('Hik-Connect: ' + (res && res.error ? res.error : 'нет ответа'));
                            }
                        });
                        return;
                    }
                    if (c.authMode === 'ddns') {
                        if (!isValidHostOrIp(c.ddnsHost)) {
                            notify('Укажите домен Hik-Connect DDNS или IP-адрес');
                            return;
                        }
                        setPref(KEYS.CLOUD_ENABLED, '1');
                        runtimeState.devicesDirty = true;
                        notify('DDNS включён: ' + c.ddnsHost);
                        return;
                    }
                    if (!c.cloudSerial || c.cloudSerial.length < 5) {
                        notify('Откройте «Облако Hik-Connect» на главном экране для настройки EZVIZ Open Platform');
                        return;
                    }
                    notify('Проверка облака EZVIZ...');
                    resolveCloudCameraLiveUrl({
                        deviceId: 'cloud-prefs',
                        channelNumber: 1,
                        cloudRegion: c.cloudRegion,
                        cloudSerial: c.cloudSerial,
                        cloudVerifyCode: c.cloudVerifyCode,
                        cloudAppKey: c.cloudAppKey,
                        cloudAppSecret: c.cloudAppSecret,
                        cloudAccessToken: c.cloudAccessToken
                    }, 'main', function (res) {
                        if (res && res.ok) {
                            setPref(KEYS.CLOUD_ENABLED, '1');
                            runtimeState.devicesDirty = true;
                            notify('Успешно! Облако EZVIZ работает, камеры включены');
                        } else {
                            notify('Ошибка облака: ' + (res && res.error ? res.error : 'нет ответа сервера'));
                        }
                    });
                }
            });

            // --- LIVE PREVIEW & MULTI-SCREEN DISPLAY SETTINGS ---
            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: KEYS.PREVIEW_SEC,
                    type: 'select',
                    values: {
                        smooth: 'Плавно (5–10 к/с · живое видео)',
                        live: 'Обновление (~1.5–2 сек)',
                        '5': 'Раз в 5 сек',
                        '10': 'Раз в 10 сек',
                        once: 'Один кадр при входе',
                        '0': 'Выкл'
                    },
                    default: 'smooth'
                },
                field: {
                    name: 'Обновление камер на главном экране',
                    description: 'Режим «Плавно (5–10 к/с)» показывает живое видео прямо на карточках'
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: KEYS.MULTI_MODE,
                    type: 'select',
                    values: {
                        mjpeg: 'Живой MJPEG (плавно 10–12 к/с)',
                        parallel: 'Быстрые кадры (все камеры сразу)'
                    },
                    default: 'mjpeg'
                },
                field: {
                    name: 'Режим мультиэкрана',
                    description: 'Живой MJPEG даёт плавное видео; при 6+ камерах автоматически оптимизируется'
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: KEYS.MODE,
                    type: 'select',
                    values: {
                        auto: 'Авто (прямой ТВ + облако + шлюз если есть)',
                        direct: 'Только напрямую с ТВ (без ПК)',
                        bridge: 'Только ПК-шлюз Vektor NVR'
                    },
                    default: 'auto'
                },
                field: {
                    name: 'Режим подключения',
                    description: 'Для работы без компьютера оставьте Авто или «Только напрямую с ТВ»'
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
                    name: 'Качество видео по умолчанию (одна камера)',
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
                    name: 'Подсеть для сканирования LAN',
                    description: 'Первые три числа локальной сети, например 192.168.1 или 192.168.0'
                }
            });

            // --- OPTIONAL PC GATEWAY SETTINGS ---
            Lampa.SettingsApi.addParam({
                component: 'vektor_cctv_settings',
                param: {
                    name: KEYS.BRIDGE,
                    type: 'input',
                    values: '',
                    default: DEFAULT_BRIDGE_URL
                },
                field: {
                    name: 'ПК-шлюз Vektor NVR (необязательно)',
                    description: 'Оставьте пустым, если ПК не используется. Например http://192.168.1.10:3000'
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
                    name: 'Пароль ПК-шлюза (необязательно)',
                    description: 'Нужен только если вы подключили свой ПК Vektor NVR из другой сети'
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
                    name: 'Обработка видео на ПК-шлюзе (необязательно)',
                    description: 'Применяется только при использовании ПК-шлюза Vektor NVR'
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
        resetFullscreenChrome();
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
        Lampa.Component.add('vektor_cctv_archive_player', VektorArchivePlayerComponent);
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
