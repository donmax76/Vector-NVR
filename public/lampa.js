/*
 * Vektor CCTV — Вечный автообновляемый загрузчик для Lampa TV (Strict ES5)
 * Добавьте ссылку на этот файл в Lampa -> Настройки -> Расширения один раз.
 * Поддерживает GitHub Pages + jsDelivr CDN (с обходом 7-дневного кэша @main) и локальный сервер Vektor NVR.
 */
(function () {
    'use strict';

    if (window.__VEKTOR_LOADER_STARTED__) return;
    window.__VEKTOR_LOADER_STARTED__ = true;

    var PLUGIN_FILE = 'vektor_lampa.js';
    var MANIFEST_FILE = 'lampa_version.json';
    var BAKED_GH_USER = 'donmax76';
    var BAKED_GH_REPO = 'Vector-NVR';

    var STORAGE_SHA = 'vektor_loader_last_sha';
    var STORAGE_VER = 'vektor_loader_last_ver';

    var loaderState = {
        user: '',
        repo: '',
        selfBase: '',
        selfOrigin: '',
        isLocalOrCustom: false,
        activeSha: '',
        activeVersion: '',
        sourceUrl: ''
    };

    function readStore(key, fallback) {
        var v;
        if (window.Lampa && Lampa.Storage && typeof Lampa.Storage.get === 'function') {
            try {
                v = Lampa.Storage.get(key, '');
                if (v !== undefined && v !== null && v !== '') return String(v);
            } catch (e) {}
        }
        try {
            v = window.localStorage.getItem(key);
            if (v !== undefined && v !== null && v !== '') return String(v);
        } catch (e2) {}
        return fallback || '';
    }

    function writeStore(key, val) {
        if (window.Lampa && Lampa.Storage && typeof Lampa.Storage.set === 'function') {
            try { Lampa.Storage.set(key, String(val)); } catch (e) {}
        }
        try { window.localStorage.setItem(key, String(val)); } catch (e2) {}
    }

    function showToast(msg) {
        if (window.Lampa && Lampa.Noty && typeof Lampa.Noty.show === 'function') {
            try { Lampa.Noty.show(String(msg)); } catch (e) {}
        }
    }

    function detectScriptSrc() {
        if (document.currentScript && document.currentScript.src) {
            return String(document.currentScript.src);
        }
        var scripts = document.getElementsByTagName('script');
        for (var i = scripts.length - 1; i >= 0; i--) {
            var s = scripts[i].src || '';
            if (s.indexOf('lampa.js') >= 0) return String(s);
        }
        return '';
    }

    function resolveSourceConfig() {
        var src = detectScriptSrc();
        loaderState.sourceUrl = src;

        // 1) Parse GitHub Pages URL: https://<user>.github.io/<repo>/lampa.js
        var mPages = src.match(/^https?:\/\/([a-zA-Z0-9_-]+)\.github\.io\/([a-zA-Z0-9_.-]+)\//i);
        if (mPages) {
            loaderState.user = mPages[1];
            loaderState.repo = mPages[2];
        }

        // 2) Parse jsDelivr URL: https://cdn.jsdelivr.net/gh/<user>/<repo>@.../lampa.js
        if (!loaderState.user) {
            var mCdn = src.match(/^https?:\/\/cdn\.jsdelivr\.net\/gh\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_.-]+)(?:@[^\/]+)?\//i);
            if (mCdn) {
                loaderState.user = mCdn[1];
                loaderState.repo = mCdn[2];
            }
        }

        // 3) Parse raw.githubusercontent.com URL
        if (!loaderState.user) {
            var mRaw = src.match(/^https?:\/\/raw\.githubusercontent\.com\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_.-]+)\//i);
            if (mRaw) {
                loaderState.user = mRaw[1];
                loaderState.repo = mRaw[2];
            }
        }

        // 4) Fallback to baked GitHub Actions owner/repo if available
        if (!loaderState.user && BAKED_GH_USER.indexOf('__VEKTOR_') !== 0 && BAKED_GH_REPO.indexOf('__VEKTOR_') !== 0) {
            loaderState.user = BAKED_GH_USER;
            loaderState.repo = BAKED_GH_REPO;
        }

        // 5) Extract self base URL for local / LAN / custom host deployments
        var mOrigin = src.match(/^(https?:\/\/[^\/]+)(\/.*)?$/i);
        if (mOrigin) {
            loaderState.selfOrigin = mOrigin[1];
            var pathPart = (mOrigin[2] || '/').split('?')[0];
            var lastSlash = pathPart.lastIndexOf('/');
            loaderState.selfBase = mOrigin[1] + (lastSlash >= 0 ? pathPart.slice(0, lastSlash) : '');
        }

        var isGithubHosted = /github\.io|jsdelivr\.net|githubusercontent\.com/i.test(src);
        var isLocalHost = /^https?:\/\/(127\.0\.0\.1|localhost|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(src);
        loaderState.isLocalOrCustom = !isGithubHosted && Boolean(loaderState.selfBase);

        // Pass bridge origin automatically if loaded from Vektor NVR server (LAN or self-hosted)
        if ((isLocalHost || loaderState.isLocalOrCustom) && loaderState.selfOrigin && !window.__VEKTOR_DEFAULT_BRIDGE__) {
            var qBridge = src.match(/[?&]bridge=([^&]+)/i);
            if (qBridge && qBridge[1]) {
                try { window.__VEKTOR_DEFAULT_BRIDGE__ = decodeURIComponent(qBridge[1]); } catch (e) {}
            } else if (src.indexOf('standalone=1') < 0) {
                window.__VEKTOR_DEFAULT_BRIDGE__ = loaderState.selfOrigin;
            }
        }
    }

    function xhrGetJson(url, timeoutMs, onOk, onErr) {
        var xhr = new XMLHttpRequest();
        var settled = false;
        xhr.open('GET', url, true);
        xhr.timeout = timeoutMs || 3200;
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4 || settled) return;
            settled = true;
            if (xhr.status >= 200 && xhr.status < 300) {
                try {
                    onOk(JSON.parse(xhr.responseText || '{}'));
                } catch (e) {
                    onErr('Invalid JSON');
                }
            } else {
                onErr('HTTP ' + (xhr.status || 0));
            }
        };
        xhr.ontimeout = function () {
            if (settled) return;
            settled = true;
            onErr('Timeout');
        };
        xhr.onerror = function () {
            if (settled) return;
            settled = true;
            onErr('Network error');
        };
        try {
            xhr.send(null);
        } catch (err) {
            if (!settled) {
                settled = true;
                onErr(String(err));
            }
        }
    }

    function fetchFreshManifest(cb) {
        var ts = Date.now();

        // Case A: Local Vektor NVR or custom HTTPS host (non-GitHub)
        if (loaderState.isLocalOrCustom && loaderState.selfBase) {
            xhrGetJson(loaderState.selfBase + '/' + MANIFEST_FILE + '?t=' + ts, 3200, function (data) {
                cb({
                    ok: true,
                    sha: String(data.sha || ''),
                    version: String(data.version || ''),
                    source: 'self'
                });
            }, function () {
                cb({ ok: false, sha: readStore(STORAGE_SHA, ''), version: readStore(STORAGE_VER, ''), source: 'cache' });
            });
            return;
        }

        // Case B: GitHub Pages -> GitHub REST API -> jsDelivr manifest -> Cached SHA
        if (loaderState.user && loaderState.repo) {
            var pagesManifest = 'https://' + loaderState.user + '.github.io/' + loaderState.repo + '/' + MANIFEST_FILE + '?t=' + ts;
            xhrGetJson(pagesManifest, 2500, function (data) {
                cb({
                    ok: true,
                    sha: String(data.sha || ''),
                    version: String(data.version || ''),
                    source: 'github-pages'
                });
            }, function () {
                var ghApi = 'https://api.github.com/repos/' + loaderState.user + '/' + loaderState.repo + '/commits/main?t=' + ts;
                xhrGetJson(ghApi, 3200, function (commitData) {
                    var sha = commitData && commitData.sha ? String(commitData.sha) : '';
                    cb({
                        ok: Boolean(sha),
                        sha: sha || readStore(STORAGE_SHA, ''),
                        version: readStore(STORAGE_VER, ''),
                        source: sha ? 'github-api' : 'cache'
                    });
                }, function () {
                    var cdnManifest = 'https://cdn.jsdelivr.net/gh/' + loaderState.user + '/' + loaderState.repo + '@main/' + MANIFEST_FILE + '?t=' + ts;
                    xhrGetJson(cdnManifest, 3200, function (cdnData) {
                        cb({
                            ok: true,
                            sha: String(cdnData.sha || readStore(STORAGE_SHA, '')),
                            version: String(cdnData.version || readStore(STORAGE_VER, '')),
                            source: 'jsdelivr-manifest'
                        });
                    }, function () {
                        cb({
                            ok: false,
                            sha: readStore(STORAGE_SHA, ''),
                            version: readStore(STORAGE_VER, ''),
                            source: 'cache'
                        });
                    });
                });
            });
            return;
        }

        cb({ ok: false, sha: readStore(STORAGE_SHA, ''), version: readStore(STORAGE_VER, ''), source: 'none' });
    }

    function buildCandidateUrls(sha) {
        var list = [];
        var ts = Date.now();
        var cachedSha = readStore(STORAGE_SHA, '');
        var shortSha = sha ? String(sha).slice(0, 10) : String(ts);

        function pushUnique(url) {
            if (!url) return;
            for (var i = 0; i < list.length; i++) {
                if (list[i] === url) return;
            }
            list.push(url);
        }

        // 1) Local / self-hosted priority
        if (loaderState.isLocalOrCustom && loaderState.selfBase) {
            pushUnique(loaderState.selfBase + '/' + PLUGIN_FILE + '?t=' + ts);
        }

        if (loaderState.user && loaderState.repo) {
            var slug = loaderState.user + '/' + loaderState.repo;
            // 2) Immutable jsDelivr commit URL (bypasses 7-day @main cache!)
            if (sha) {
                pushUnique('https://cdn.jsdelivr.net/gh/' + slug + '@' + sha + '/' + PLUGIN_FILE);
            }
            // 3) GitHub Pages with commit query bust
            pushUnique('https://' + loaderState.user + '.github.io/' + loaderState.repo + '/' + PLUGIN_FILE + '?v=' + shortSha);
            // 4) Last known good commit on jsDelivr
            if (cachedSha && cachedSha !== sha) {
                pushUnique('https://cdn.jsdelivr.net/gh/' + slug + '@' + cachedSha + '/' + PLUGIN_FILE);
            }
            // 5) Final jsDelivr @main fallback
            pushUnique('https://cdn.jsdelivr.net/gh/' + slug + '@main/' + PLUGIN_FILE);
        }

        return list;
    }

    function loadScriptSequential(urls, idx, onLoaded, onAllFailed) {
        if (idx >= urls.length) {
            if (onAllFailed) onAllFailed();
            return;
        }
        var url = urls[idx];
        var s = document.createElement('script');
        s.type = 'text/javascript';
        s.async = true;
        s.src = url;

        var finished = false;
        var timer = setTimeout(function () {
            if (finished) return;
            finished = true;
            if (s.parentNode) s.parentNode.removeChild(s);
            loadScriptSequential(urls, idx + 1, onLoaded, onAllFailed);
        }, 7500);

        s.onload = function () {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            if (onLoaded) onLoaded(url);
        };
        s.onerror = function () {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            if (s.parentNode) s.parentNode.removeChild(s);
            loadScriptSequential(urls, idx + 1, onLoaded, onAllFailed);
        };

        (document.head || document.documentElement || document.body).appendChild(s);
    }

    function loadPluginWithMeta(meta, forceReload, onComplete) {
        var prevSha = readStore(STORAGE_SHA, '');
        var prevVer = readStore(STORAGE_VER, '');
        var targetSha = (meta && meta.sha) ? String(meta.sha) : '';

        if (forceReload) {
            window.__VEKTOR_FORCE_RELOAD__ = true;
        }

        var candidates = buildCandidateUrls(targetSha);
        loadScriptSequential(
            candidates,
            0,
            function () {
                var loadedVer = (window.VektorLampa && window.VektorLampa.VERSION)
                    ? String(window.VektorLampa.VERSION)
                    : (meta && meta.version ? String(meta.version) : '');

                loaderState.activeSha = targetSha || prevSha;
                loaderState.activeVersion = loadedVer;

                var changed = Boolean(
                    (prevVer && loadedVer && prevVer !== loadedVer) ||
                    (prevSha && targetSha && prevSha !== targetSha)
                );

                if (targetSha) writeStore(STORAGE_SHA, targetSha);
                if (loadedVer) writeStore(STORAGE_VER, loadedVer);

                if (changed || forceReload) {
                    showToast('Vektor CCTV обновлён до v' + (loadedVer || 'new'));
                }
                if (onComplete) onComplete(true, loadedVer);
            },
            function () {
                showToast('Vektor CCTV: не удалось загрузить скрипт плагина');
                if (onComplete) onComplete(false, '');
            }
        );
    }

    function checkForUpdate(cb) {
        fetchFreshManifest(function (info) {
            var currentVer = (window.VektorLampa && window.VektorLampa.VERSION) || loaderState.activeVersion || readStore(STORAGE_VER, '');
            var currentSha = loaderState.activeSha || readStore(STORAGE_SHA, '');
            var hasUpdate = Boolean(
                info.ok && (
                    (info.version && currentVer && info.version !== currentVer) ||
                    (info.sha && currentSha && info.sha !== currentSha)
                )
            );
            if (cb) {
                cb({
                    ok: info.ok,
                    hasUpdate: hasUpdate,
                    currentVersion: currentVer,
                    remoteVersion: info.version || currentVer,
                    currentSha: currentSha,
                    remoteSha: info.sha || currentSha,
                    source: info.source
                });
            }
        });
    }

    function applyUpdateAndReload(latestSha, cb) {
        loadPluginWithMeta({ sha: latestSha || '', version: '' }, true, cb);
    }

    function getMeta() {
        return {
            user: loaderState.user,
            repo: loaderState.repo,
            sha: loaderState.activeSha || readStore(STORAGE_SHA, ''),
            version: loaderState.activeVersion || readStore(STORAGE_VER, ''),
            sourceUrl: loaderState.sourceUrl
        };
    }

    window.VektorLampaLoader = {
        checkForUpdate: checkForUpdate,
        applyUpdateAndReload: applyUpdateAndReload,
        getMeta: getMeta
    };

    resolveSourceConfig();
    fetchFreshManifest(function (meta) {
        loadPluginWithMeta(meta, false);
    });
})();
