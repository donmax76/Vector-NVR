import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  Copy,
  CornerUpLeft,
  Download,
  Globe,
  HardDrive,
  KeyRound,
  Menu,
  Play,
  RefreshCw,
  Search,
  Shield,
  Sliders,
  Tv,
} from 'lucide-react';
import type { Camera, NetworkInterfaceInfo } from '../types/nvr';

interface LampaTvPluginViewProps {
  cameras: Camera[];
  interfaces: NetworkInterfaceInfo[];
  onNotify: (msg: string) => void;
}

interface HikvisionTestItem {
  id: string;
  trackId: string;
  channelNumber: number;
  startTime: string;
  endTime: string;
  durationSec: number;
  sizeBytes: number;
  recordType: 'continuous' | 'motion' | 'alarm';
}

function buildLampaSimulatorSrcDoc(originUrl: string): string {
  const safeOrigin = /^https?:\/\/[^\s"'<>]+$/i.test(originUrl) ? originUrl : 'http://127.0.0.1:3000';
  const cleanOrigin = safeOrigin.replace(/\/+$/, '');
  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Lampa TV Simulator</title>
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0; width: 100%; height: 100%;
    background: #080B10; color: #E2E8F0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 13px; overflow: hidden; user-select: none;
  }
  .lampa-shell { display: flex; width: 100%; height: 100%; }
  .menu {
    width: 176px; flex-shrink: 0; background: #0B1018;
    border-right: 1px solid #1F2A3C; padding: 14px 10px;
    display: flex; flex-direction: column; gap: 6px;
  }
  .menu-brand {
    font-size: 15px; font-weight: 700; color: #fff;
    padding: 4px 10px 12px; border-bottom: 1px solid #1F2A3C; margin-bottom: 6px;
  }
  .menu__list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
  .menu__item {
    display: flex; align-items: center; gap: 10px; padding: 9px 10px;
    border-radius: 6px; color: #94A3B8; cursor: pointer; font-weight: 500;
  }
  .menu__item.focus, .menu__item:hover { background: #FFFFFF; color: #080B10; }
  .menu__ico { width: 20px; height: 20px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
  .menu__ico svg { width: 18px; height: 18px; }
  .lampa-main-col { flex: 1; min-width: 0; height: 100%; display: flex; flex-direction: column; }
  .lampa-head {
    height: 44px; flex-shrink: 0; background: #0B1018; border-bottom: 1px solid #1F2A3C;
    padding: 0 16px; display: flex; align-items: center; justify-content: space-between;
  }
  .lampa-head-title { font-size: 13px; font-weight: 600; color: #94A3B8; }
  .head__actions { display: flex; align-items: center; gap: 8px; }
  .head__action {
    width: 32px; height: 32px; border-radius: 6px; display: flex; align-items: center; justify-content: center;
    background: #151C28; border: 1px solid #263449; color: #E2E8F0; cursor: pointer;
  }
  .head__action.focus, .head__action:hover { background: #FFFFFF; color: #080B10; }
  .head__action svg { width: 17px; height: 17px; }
  .lampa-main { flex: 1; min-width: 0; overflow-y: auto; position: relative; background: #080B10; }
  .lampa-modal-backdrop {
    position: fixed; inset: 0; background: rgba(4, 7, 12, 0.82);
    display: flex; align-items: center; justify-content: center; z-index: 60; padding: 16px;
  }
  .lampa-modal-box {
    width: 100%; max-width: 540px; max-height: 86vh; overflow-y: auto;
    background: #0F141D; border: 1px solid #263449; border-radius: 10px; padding: 16px 18px;
  }
  .lampa-modal-head {
    display: flex; align-items: center; justify-content: space-between;
    padding-bottom: 10px; margin-bottom: 12px; border-bottom: 1px solid #1F2A3C;
    font-size: 15px; font-weight: 700; color: #fff;
  }
  .lampa-modal-close {
    background: #151C28; border: 1px solid #263449; color: #CBD5E1;
    border-radius: 5px; padding: 4px 10px; cursor: pointer; font-size: 12px;
  }
  .lampa-input-field {
    width: 100%; padding: 10px 12px; border-radius: 6px;
    background: #080B10; border: 1px solid #3B82F6; color: #fff;
    font-size: 14px; outline: none; margin-bottom: 12px;
  }
  .lampa-noty {
    position: fixed; bottom: 14px; right: 16px; z-index: 90;
    background: #151C28; border: 1px solid #2563EB; color: #fff;
    padding: 8px 14px; border-radius: 6px; font-size: 12px; max-width: 360px;
    opacity: 0; transform: translateY(8px); transition: opacity 0.16s, transform 0.16s;
    pointer-events: none;
  }
  .lampa-noty.show { opacity: 1; transform: translateY(0); }
  .lampa-player-overlay {
    position: fixed; inset: 0; z-index: 80; background: #04060A;
    display: flex; flex-direction: column;
  }
  .lampa-player-bar {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 10px 16px; background: #0F141D; border-bottom: 1px solid #1F2A3C;
  }
  .lampa-player-body {
    flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center;
    padding: 16px; gap: 12px; text-align: center;
  }
  .lampa-player-video { width: 100%; max-height: 70vh; background: #000; border-radius: 6px; }
  .lampa-player-url {
    font-family: monospace; font-size: 11px; color: #94A3B8; background: #0F141D;
    border: 1px solid #1F2A3C; padding: 8px 12px; border-radius: 6px; word-break: break-all; max-width: 90%;
  }
  .lampa-loader {
    position: fixed; top: 12px; right: 16px; z-index: 50;
    background: #151C28; border: 1px solid #1F2A3C; color: #CBD5E1;
    padding: 5px 10px; border-radius: 5px; font-size: 11px; display: none;
  }
</style>
</head>
<body>
<div class="lampa-shell">
  <aside class="menu">
    <div class="menu-brand">Lampa TV</div>
    <ul class="menu__list">
      <li class="menu__item" data-static="1"><div class="menu__text">Главная</div></li>
      <li class="menu__item" data-static="1"><div class="menu__text">Фильмы</div></li>
      <li class="menu__item" data-static="1"><div class="menu__text">Сериалы</div></li>
    </ul>
  </aside>
  <div class="lampa-main-col">
    <div class="lampa-head">
      <div class="lampa-head-title">Lampa TV · Автообновляемый загрузчик lampa.js</div>
      <div class="head__actions"></div>
    </div>
    <main class="lampa-main" id="lampa-content"></main>
  </div>
</div>
<div class="lampa-loader" id="lampa-loader">Загрузка...</div>
<div class="lampa-noty" id="lampa-noty"></div>

<script>
(function () {
  // Minimal jQuery-compatible wrapper sufficient for real Lampa TV plugins
  function MiniQ(sel) {
    if (sel instanceof MiniQ) return sel;
    this.els = [];
    if (!sel) return this;
    if (typeof sel === 'string') {
      var trimmed = sel.trim();
      if (trimmed.charAt(0) === '<') {
        var tmp = document.createElement('div');
        tmp.innerHTML = trimmed;
        for (var i = 0; i < tmp.childNodes.length; i++) {
          if (tmp.childNodes[i].nodeType === 1) this.els.push(tmp.childNodes[i]);
        }
      } else {
        var found = document.querySelectorAll(trimmed);
        for (var j = 0; j < found.length; j++) this.els.push(found[j]);
      }
    } else if (sel.nodeType === 1) {
      this.els.push(sel);
    } else if (Array.isArray(sel)) {
      this.els = sel.slice();
    }
    this.length = this.els.length;
    for (var k = 0; k < this.els.length; k++) this[k] = this.els[k];
  }
  MiniQ.prototype.append = function (child) {
    var items = (child instanceof MiniQ) ? child.els : (typeof child === 'string' ? (new MiniQ(child)).els : (child && child.nodeType ? [child] : []));
    if (this.els[0]) {
      for (var i = 0; i < items.length; i++) this.els[0].appendChild(items[i]);
    }
    return this;
  };
  MiniQ.prototype.empty = function () {
    for (var i = 0; i < this.els.length; i++) this.els[i].innerHTML = '';
    return this;
  };
  MiniQ.prototype.remove = function () {
    for (var i = 0; i < this.els.length; i++) {
      if (this.els[i].parentNode) this.els[i].parentNode.removeChild(this.els[i]);
    }
    return this;
  };
  MiniQ.prototype.find = function (sel) {
    var out = [];
    for (var i = 0; i < this.els.length; i++) {
      var list = this.els[i].querySelectorAll(sel);
      for (var j = 0; j < list.length; j++) out.push(list[j]);
    }
    return new MiniQ(out);
  };
  MiniQ.prototype.eq = function (idx) {
    return new MiniQ(this.els[idx] || null);
  };
  MiniQ.prototype.on = function (evt, fn) {
    for (var i = 0; i < this.els.length; i++) {
      (function (el) {
        el.addEventListener(evt, fn);
        if (evt === 'hover:enter') {
          el.addEventListener('click', function (e) {
            e.stopPropagation();
            fn.call(el, e);
          });
        }
        if (evt === 'hover:long') {
          el.addEventListener('contextmenu', function (e) {
            e.preventDefault();
            e.stopPropagation();
            fn.call(el, e);
          });
        }
      })(this.els[i]);
    }
    return this;
  };
  MiniQ.prototype.attr = function (name, val) {
    if (val === undefined) return this.els[0] ? this.els[0].getAttribute(name) : null;
    for (var i = 0; i < this.els.length; i++) this.els[i].setAttribute(name, val);
    return this;
  };
  MiniQ.prototype.text = function (val) {
    if (val === undefined) return this.els[0] ? this.els[0].textContent : '';
    for (var i = 0; i < this.els.length; i++) this.els[i].textContent = String(val);
    return this;
  };
  MiniQ.prototype.show = function () {
    for (var i = 0; i < this.els.length; i++) this.els[i].style.display = '';
    return this;
  };
  MiniQ.prototype.hide = function () {
    for (var i = 0; i < this.els.length; i++) this.els[i].style.display = 'none';
    return this;
  };
  MiniQ.prototype.siblings = function (sel) {
    var out = [];
    if (this.els[0] && this.els[0].parentNode) {
      var kids = this.els[0].parentNode.children;
      for (var i = 0; i < kids.length; i++) {
        if (kids[i] !== this.els[0] && (!sel || kids[i].matches(sel))) out.push(kids[i]);
      }
    }
    return new MiniQ(out);
  };
  window.$ = function (sel) { return new MiniQ(sel); };

  // Lampa Runtime Simulator Harness
  var components = {};
  var stack = [];
  var listeners = {};
  var focusables = [];
  var focusIndex = -1;
  var activeController = null;
  var modalEl = null;
  var playerEl = null;
  var notyTimer = null;

  function setFocusByIndex(idx) {
    if (!focusables.length) return;
    if (idx < 0) idx = 0;
    if (idx >= focusables.length) idx = focusables.length - 1;
    for (var i = 0; i < focusables.length; i++) focusables[i].classList.remove('focus');
    focusIndex = idx;
    var el = focusables[focusIndex];
    if (el) {
      el.classList.add('focus');
      try { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) {}
      el.dispatchEvent(new CustomEvent('hover:focus', { detail: {} }));
    }
  }

  function refreshCollection(rootEl) {
    var container = modalEl || rootEl || document.getElementById('lampa-content');
    var list = container ? container.querySelectorAll('.selector') : [];
    focusables = [];
    for (var i = 0; i < list.length; i++) focusables.push(list[i]);
    if (focusables.length > 0) setFocusByIndex(0);
    else focusIndex = -1;
  }

  function renderTopActivity() {
    var host = document.getElementById('lampa-content');
    host.innerHTML = '';
    var top = stack[stack.length - 1];
    if (!top) return;
    var rendered = top.instance.render();
    var node = (rendered instanceof MiniQ) ? rendered.els[0] : rendered;
    if (node) host.appendChild(node);
    refreshCollection(host);
    if (top.instance.start) top.instance.start();
  }

  window.Lampa = {
    Storage: {
      get: function (k, def) {
        try {
          var v = window.localStorage.getItem('lampa_sim_' + k);
          return v === null ? def : v;
        } catch (e) { return def; }
      },
      set: function (k, v) {
        try { window.localStorage.setItem('lampa_sim_' + k, String(v)); } catch (e) {}
      }
    },
    Noty: {
      show: function (msg) {
        var el = document.getElementById('lampa-noty');
        el.textContent = String(msg || '');
        el.classList.add('show');
        if (notyTimer) clearTimeout(notyTimer);
        notyTimer = setTimeout(function () { el.classList.remove('show'); }, 3200);
      }
    },
    Listener: {
      follow: function (name, cb) {
        if (!listeners[name]) listeners[name] = [];
        listeners[name].push(cb);
      }
    },
    Component: {
      add: function (name, ctor) { components[name] = ctor; }
    },
    SettingsApi: {
      addComponent: function () {},
      addParam: function () {}
    },
    Scroll: function () {
      var box = $('<div class="lampa-scroll"></div>');
      this.append = function (el) { box.append(el); };
      this.render = function () { return box; };
      this.update = function () {};
      this.minus = function () {};
      this.reset = function () {
        if (box.els && box.els[0]) box.els[0].scrollTop = 0;
      };
      this.destroy = function () { box.remove(); };
    },
    Controller: {
      add: function (name, handlers) { activeController = handlers; },
      toggle: function (name) {
        if (name === 'menu') {
          var mEl = document.querySelector('.menu');
          refreshCollection(mEl);
          return;
        }
        if (activeController && activeController.toggle) activeController.toggle();
      },
      collectionSet: function (root) {
        var el = (root instanceof MiniQ) ? root.els[0] : root;
        refreshCollection(el);
      },
      collectionFocus: function (target) {
        if (target && focusables.indexOf(target) >= 0) setFocusByIndex(focusables.indexOf(target));
        else if (focusables.length > 0 && focusIndex < 0) setFocusByIndex(0);
      }
    },
    Navigator: {
      canmove: function (dir) {
        if (!focusables.length) return false;
        if (dir === 'left' || dir === 'up') return focusIndex > 0;
        return focusIndex < focusables.length - 1;
      },
      move: function (dir) {
        if (!focusables.length) return;
        if (dir === 'right' || dir === 'down') setFocusByIndex(focusIndex + 1);
        else setFocusByIndex(focusIndex - 1);
      }
    },
    Activity: {
      push: function (obj) {
        var Ctor = components[obj.component];
        if (!Ctor) return;
        var prev = stack[stack.length - 1];
        if (prev && prev.instance.pause) prev.instance.pause();
        var inst = new Ctor(obj);
        var entry = { object: obj, instance: inst };
        inst.activity = {
          loader: function (on) {
            document.getElementById('lampa-loader').style.display = on ? 'block' : 'none';
          },
          toggle: function () {
            renderTopActivity();
          }
        };
        stack.push(entry);
        inst.create();
      },
      backward: function () {
        if (stack.length <= 1) return;
        var popped = stack.pop();
        if (popped && popped.instance.destroy) popped.instance.destroy();
        renderTopActivity();
      }
    },
    Modal: {
      open: function (opts) {
        window.Lampa.Modal.close();
        var backdrop = document.createElement('div');
        backdrop.className = 'lampa-modal-backdrop';
        var box = document.createElement('div');
        box.className = 'lampa-modal-box';
        var head = document.createElement('div');
        head.className = 'lampa-modal-head';
        var titleSpan = document.createElement('span');
        titleSpan.textContent = opts.title || '';
        var closeBtn = document.createElement('button');
        closeBtn.className = 'lampa-modal-close';
        closeBtn.textContent = 'Назад (Esc)';
        closeBtn.onclick = function () {
          if (opts.onBack) opts.onBack();
          else window.Lampa.Modal.close();
        };
        head.appendChild(titleSpan);
        head.appendChild(closeBtn);
        box.appendChild(head);
        var contentNode = (opts.html instanceof MiniQ) ? opts.html.els[0] : opts.html;
        if (contentNode) box.appendChild(contentNode);
        backdrop.appendChild(box);
        document.body.appendChild(backdrop);
        modalEl = backdrop;
        modalEl._onBack = opts.onBack;
        refreshCollection(box);
      },
      close: function () {
        if (modalEl && modalEl.parentNode) modalEl.parentNode.removeChild(modalEl);
        modalEl = null;
        refreshCollection(document.getElementById('lampa-content'));
      }
    },
    Input: {
      edit: function (opts, onSubmit) {
        var box = document.createElement('div');
        var input = document.createElement('input');
        input.className = 'lampa-input-field';
        input.value = opts.value || '';
        var row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;';
        var btnCancel = document.createElement('button');
        btnCancel.className = 'lampa-modal-close';
        btnCancel.textContent = 'Отмена';
        btnCancel.onclick = function () { window.Lampa.Modal.close(); };
        var btnOk = document.createElement('button');
        btnOk.className = 'lampa-modal-close';
        btnOk.style.cssText = 'background:#2563EB;border-color:#3B82F6;color:#fff;';
        btnOk.textContent = 'Применить';
        btnOk.onclick = function () {
          var v = input.value;
          window.Lampa.Modal.close();
          if (onSubmit) onSubmit(v);
        };
        input.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') btnOk.click();
          if (e.key === 'Escape') btnCancel.click();
        });
        row.appendChild(btnCancel);
        row.appendChild(btnOk);
        box.appendChild(input);
        box.appendChild(row);
        window.Lampa.Modal.open({ title: opts.title || 'Ввод значения', html: box });
        setTimeout(function () { input.focus(); input.select(); }, 30);
      }
    },
    Player: {
      play: function (data) {
        if (playerEl && playerEl.parentNode) playerEl.parentNode.removeChild(playerEl);
        var ov = document.createElement('div');
        ov.className = 'lampa-player-overlay';
        var bar = document.createElement('div');
        bar.className = 'lampa-player-bar';
        var title = document.createElement('div');
        title.style.cssText = 'font-weight:700;color:#fff;';
        title.textContent = 'Lampa Player · ' + (data.title || 'Поток');
        var right = document.createElement('div');
        right.style.cssText = 'display:flex;gap:8px;align-items:center;';
        var closeBtn = document.createElement('button');
        closeBtn.className = 'lampa-modal-close';
        closeBtn.textContent = 'Закрыть плеер';
        closeBtn.onclick = function () {
          if (playerEl && playerEl.parentNode) playerEl.parentNode.removeChild(playerEl);
          playerEl = null;
        };

        var body = document.createElement('div');
        body.className = 'lampa-player-body';
        var urlBox = document.createElement('div');
        urlBox.className = 'lampa-player-url';
        urlBox.textContent = data.url || '';

        if (data.quality) {
          Object.keys(data.quality).forEach(function (qLabel) {
            var qBtn = document.createElement('button');
            qBtn.className = 'lampa-modal-close';
            qBtn.textContent = qLabel;
            qBtn.onclick = function () { urlBox.textContent = data.quality[qLabel]; };
            right.appendChild(qBtn);
          });
        }
        right.appendChild(closeBtn);
        bar.appendChild(title);
        bar.appendChild(right);

        if (data.url && data.url.indexOf('.m3u8') >= 0) {
          var vid = document.createElement('video');
          vid.className = 'lampa-player-video';
          vid.controls = true;
          vid.autoplay = true;
          vid.muted = true;
          vid.src = data.url;
          body.appendChild(vid);
        }
        var hint = document.createElement('div');
        hint.style.cssText = 'font-size:12px;color:#94A3B8;max-width:560px;';
        hint.textContent = data.url && data.url.indexOf('rtsp://') === 0
          ? 'На Android TV этот RTSP-поток передаётся во внешний плеер Lampa (ExoPlayer / VLC).'
          : 'На Smart TV (Tizen/WebOS/Android TV) Lampa воспроизводит этот HLS-поток (.m3u8) во встроенном плеере.';
        body.appendChild(hint);
        body.appendChild(urlBox);

        ov.appendChild(bar);
        ov.appendChild(body);
        document.body.appendChild(ov);
        playerEl = ov;
      },
      playlist: function () {}
    }
  };

  function handleRemoteAction(action) {
    if (playerEl) {
      if (action === 'back') {
        playerEl.parentNode.removeChild(playerEl);
        playerEl = null;
      }
      return;
    }
    if (action === 'back') {
      if (modalEl) {
        if (modalEl._onBack) modalEl._onBack();
        else window.Lampa.Modal.close();
      } else {
        window.Lampa.Activity.backward();
      }
      return;
    }
    if (action === 'menu') {
      window.Lampa.Controller.toggle('menu');
      return;
    }
    if (action === 'enter') {
      var cur = focusables[focusIndex];
      if (cur) cur.dispatchEvent(new CustomEvent('hover:enter'));
      return;
    }
    if (action === 'long') {
      var curL = focusables[focusIndex];
      if (curL) curL.dispatchEvent(new CustomEvent('hover:long'));
      return;
    }
    if (action === 'left' || action === 'right' || action === 'up' || action === 'down') {
      window.Lampa.Navigator.move(action);
    }
  }

  window.addEventListener('message', function (e) {
    if (e.data && e.data.type === 'vektor-remote') {
      handleRemoteAction(e.data.action);
    }
  });

  window.addEventListener('keydown', function (e) {
    if (document.activeElement && document.activeElement.tagName === 'INPUT') return;
    if (e.key === 'ArrowRight') { e.preventDefault(); handleRemoteAction('right'); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); handleRemoteAction('left'); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); handleRemoteAction('down'); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); handleRemoteAction('up'); }
    else if (e.key === 'Enter') { e.preventDefault(); handleRemoteAction('enter'); }
    else if (e.key === 'Escape' || e.key === 'Backspace') { e.preventDefault(); handleRemoteAction('back'); }
  });

  window.appready = true;
})();
</script>
<script src=${JSON.stringify(`${cleanOrigin}/lampa.js?bridge=${encodeURIComponent(cleanOrigin)}`)}></script>
<script>
  (function waitForVektor(tries) {
    if (window.VektorLampa && typeof window.VektorLampa.open === 'function') {
      window.VektorLampa.open();
      return;
    }
    if (tries > 0) setTimeout(function () { waitForVektor(tries - 1); }, 150);
  })(40);
</script>
</body>
</html>`;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} ГБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

function formatLocalTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  return d.toLocaleTimeString('ru-RU', { hour12: false });
}

export const LampaTvPluginView: React.FC<LampaTvPluginViewProps> = ({
  cameras,
  interfaces,
  onNotify,
}) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [simKey, setSimKey] = useState(1);

  const lanHosts = useMemo(() => {
    const out: Array<{ label: string; host: string }> = [];
    const port = typeof window !== 'undefined' && window.location.port ? window.location.port : '3000';
    for (const iface of interfaces) {
      if (!iface.address || iface.address.startsWith('127.')) continue;
      out.push({
        label: `${iface.name} (${iface.type}) · ${iface.address}`,
        host: `http://${iface.address}:${port}`,
      });
    }
    if (typeof window !== 'undefined') {
      const origin = window.location.origin;
      if (!out.some((item) => item.host === origin)) {
        out.push({ label: `Текущий адрес · ${origin}`, host: origin });
      }
    }
    return out;
  }, [interfaces]);

  const [selectedOrigin, setSelectedOrigin] = useState<string>(
    lanHosts[0]?.host || (typeof window !== 'undefined' ? window.location.origin : 'http://192.168.1.10:3000')
  );
  const [ghUser, setGhUser] = useState<string>(() => {
    try { return window.localStorage.getItem('vektor_gh_user') || 'donmax76'; } catch { return 'donmax76'; }
  });
  const [ghRepo, setGhRepo] = useState<string>(() => {
    try { return window.localStorage.getItem('vektor_gh_repo') || 'Vector-NVR'; } catch { return 'Vector-NVR'; }
  });
  const [copiedKey, setCopiedKey] = useState<'pages' | 'cdn' | 'local' | null>(null);

  const handleGhUserChange = (val: string) => {
    const clean = val.replace(/[^a-zA-Z0-9_-]/g, '');
    setGhUser(clean);
    try { window.localStorage.setItem('vektor_gh_user', clean); } catch {}
  };

  const handleGhRepoChange = (val: string) => {
    const clean = val.replace(/[^a-zA-Z0-9_.-]/g, '');
    setGhRepo(clean);
    try { window.localStorage.setItem('vektor_gh_repo', clean); } catch {}
  };

  // Hikvision ISAPI Archive tester state
  const [testCameraId, setTestCameraId] = useState<string>(cameras[0]?.id || '__manual__');
  const [testIp, setTestIp] = useState('192.168.1.64');
  const [testHttpPort, setTestHttpPort] = useState('80');
  const [testChannel, setTestChannel] = useState('1');
  const [testUser, setTestUser] = useState('admin');
  const [testPass, setTestPass] = useState('');
  const [testDate, setTestDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [testingArchive, setTestingArchive] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    items: HikvisionTestItem[];
    error?: string;
    trackIdUsed?: string;
  } | null>(null);

  // Remote access & HLS processing config for Lampa TV clients
  const [remoteEnabled, setRemoteEnabled] = useState(false);
  const [remoteRequireLan, setRemoteRequireLan] = useState(false);
  const [remotePublicUrl, setRemotePublicUrl] = useState('');
  const [remoteHasKey, setRemoteHasKey] = useState(false);
  const [remoteEnvKeyActive, setRemoteEnvKeyActive] = useState(false);
  const [remoteNewKey, setRemoteNewKey] = useState('');
  const [defaultProcessing, setDefaultProcessing] = useState<'hd169' | 'original'>('hd169');
  const [savingRemote, setSavingRemote] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/lampa/remote-config')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data?.ok || !data.config) return;
        setRemoteEnabled(Boolean(data.config.enabled));
        setRemoteRequireLan(Boolean(data.config.requireKeyOnLan));
        setRemotePublicUrl(String(data.config.publicUrl || ''));
        setRemoteHasKey(Boolean(data.config.hasKey));
        setRemoteEnvKeyActive(Boolean(data.config.envKeyActive));
        setDefaultProcessing(data.config.defaultProcessing === 'original' ? 'original' : 'hd169');
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const handleGenerateRemoteKey = () => {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = new Uint8Array(10);
    window.crypto.getRandomValues(bytes);
    let out = '';
    for (let i = 0; i < bytes.length; i++) {
      out += alphabet[bytes[i] % alphabet.length];
    }
    setRemoteNewKey(out);
    setRemoteEnabled(true);
  };

  const handleSaveRemoteConfig = async (clearKey = false) => {
    setSavingRemote(true);
    try {
      const payload: Record<string, unknown> = {
        enabled: remoteEnabled,
        requireKeyOnLan: remoteRequireLan,
        publicUrl: remotePublicUrl.trim(),
        defaultProcessing,
      };
      if (clearKey) {
        payload.clearKey = true;
      } else if (remoteNewKey.trim()) {
        payload.accessKey = remoteNewKey.trim();
      }
      const res = await fetch('/api/lampa/remote-config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        onNotify(data.error || 'Не удалось сохранить настройки удалённого доступа');
        return;
      }
      setRemoteEnabled(Boolean(data.config.enabled));
      setRemoteRequireLan(Boolean(data.config.requireKeyOnLan));
      setRemotePublicUrl(String(data.config.publicUrl || ''));
      setRemoteHasKey(Boolean(data.config.hasKey));
      setRemoteEnvKeyActive(Boolean(data.config.envKeyActive));
      setDefaultProcessing(data.config.defaultProcessing === 'original' ? 'original' : 'hd169');
      if (clearKey || remoteNewKey.trim()) {
        setRemoteNewKey('');
      }
      onNotify(clearKey ? 'Ключ удалённого доступа удалён' : 'Настройки ТВ-шлюза и удалённого доступа сохранены');
    } catch (err) {
      onNotify(`Ошибка сохранения: ${String(err)}`);
    } finally {
      setSavingRemote(false);
    }
  };

  const displayGhUser = ghUser.trim() || 'donmax76';
  const displayGhRepo = ghRepo.trim() || 'Vector-NVR';
  const githubPagesUrl = `https://${displayGhUser}.github.io/${displayGhRepo}/lampa.js`;
  const jsdelivrUrl = `https://cdn.jsdelivr.net/gh/${displayGhUser}/${displayGhRepo}@main/lampa.js`;
  const localLoaderUrl = `${selectedOrigin}/lampa.js`;
  const isCloudPreviewHost = /\.run\.app$/i.test(selectedOrigin);

  const simOrigin = typeof window !== 'undefined' ? window.location.origin : selectedOrigin;
  const simulatorDoc = useMemo(() => buildLampaSimulatorSrcDoc(simOrigin), [simOrigin]);

  const copyText = (key: 'pages' | 'cdn' | 'local', text: string, label: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    onNotify(`${label} скопирована в буфер обмена`);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
  };

  const sendRemote = (action: 'up' | 'down' | 'left' | 'right' | 'enter' | 'back' | 'menu' | 'long') => {
    const targetOrigin = typeof window !== 'undefined' ? window.location.origin : '*';
    iframeRef.current?.contentWindow?.postMessage({ type: 'vektor-remote', action }, targetOrigin);
  };

  const handleTestHikvisionArchive = async (e: React.FormEvent) => {
    e.preventDefault();
    setTestingArchive(true);
    setTestResult(null);
    try {
      const body =
        testCameraId && testCameraId !== '__manual__'
          ? {
              cameraId: testCameraId,
              date: testDate,
              tzOffsetMinutes: new Date().getTimezoneOffset(),
            }
          : {
              ip: testIp.trim(),
              httpPort: Number(testHttpPort) || 80,
              channelNumber: Number(testChannel) || 1,
              username: testUser.trim() || 'admin',
              password: testPass,
              date: testDate,
              tzOffsetMinutes: new Date().getTimezoneOffset(),
            };

      const res = await fetch('/api/lampa/hikvision/recordings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      setTestResult({
        ok: Boolean(data.ok),
        items: Array.isArray(data.items) ? data.items : [],
        error: data.error,
        trackIdUsed: data.trackIdUsed,
      });
    } catch (err) {
      setTestResult({ ok: false, items: [], error: String(err) });
    } finally {
      setTestingArchive(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Install URL & Downloads */}
      <section className="bg-[#0F141D] border border-[#1F2A3C] rounded-lg p-5 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-[#1F2A3C]">
          <div>
            <div className="flex items-center gap-2">
              <Tv className="w-4 h-4 text-[#60A5FA]" />
              <h2 className="text-base font-semibold text-white">Плагин Vektor CCTV для Lampa TV</h2>
            </div>
            <p className="text-xs text-[#8B9BB4] mt-1 max-w-2xl leading-relaxed">
              Просмотр живых камер, мультиэкран, сканирование сети и воспроизведение записей напрямую с жёсткого диска
              регистратора Hikvision (DVR/NVR). Плагин не ведёт запись на телевизор и поддерживает Android TV, Samsung Tizen,
              LG WebOS и браузер.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href="/lampa.js?download=1"
              download="lampa.js"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-md transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Скачать lampa.js
            </a>
            <a
              href="/vektor_lampa.js?download=1"
              download="vektor_lampa.js"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-[#151C28] hover:bg-[#1F2A3C] border border-[#263449] text-[#CBD5E1] rounded-md transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-[#8B9BB4]" />
              Скачать vektor_lampa.js
            </a>
          </div>
        </div>

        {/* Permanent Auto-Updating URLs (GitHub Pages + jsDelivr) */}
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-[#8B9BB4] mb-1">Ваш логин GitHub (для постоянной короткой ссылки)</label>
              <input
                type="text"
                value={ghUser}
                onChange={(e) => handleGhUserChange(e.target.value)}
                placeholder="например raufhasanov"
                className="w-full px-3 py-2 text-xs font-mono bg-[#080B10] border border-[#1F2A3C] rounded-md text-white focus:outline-none focus:border-[#2563EB]"
              />
            </div>
            <div>
              <label className="block text-xs text-[#8B9BB4] mb-1">Имя публичного репозитория GitHub</label>
              <input
                type="text"
                value={ghRepo}
                onChange={(e) => handleGhRepoChange(e.target.value)}
                placeholder="vektor-nvr"
                className="w-full px-3 py-2 text-xs font-mono bg-[#080B10] border border-[#1F2A3C] rounded-md text-white focus:outline-none focus:border-[#2563EB]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs text-[#8B9BB4] mb-1.5">
                Короткая постоянная ссылка (GitHub Pages · автообновление)
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={githubPagesUrl}
                  className="flex-1 px-3 py-2 text-xs font-mono bg-[#080B10] border border-[#2563EB]/60 rounded-md text-white focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => copyText('pages', githubPagesUrl, 'Ссылка GitHub Pages')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-md whitespace-nowrap"
                >
                  {copiedKey === 'pages' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  Копировать
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs text-[#8B9BB4] mb-1.5">
                Резервная ссылка CDN (jsDelivr · автосброс кэша)
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={jsdelivrUrl}
                  className="flex-1 px-3 py-2 text-xs font-mono bg-[#080B10] border border-[#1F2A3C] rounded-md text-[#E2E8F0] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => copyText('cdn', jsdelivrUrl, 'Ссылка jsDelivr CDN')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-[#151C28] hover:bg-[#1F2A3C] border border-[#263449] text-white rounded-md whitespace-nowrap"
                >
                  {copiedKey === 'cdn' ? <Check className="w-3.5 h-3.5 text-[#4ADE80]" /> : <Copy className="w-3.5 h-3.5" />}
                  Копировать
                </button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 pt-3 border-t border-[#1F2A3C]">
            <div>
              <label className="block text-xs text-[#8B9BB4] mb-1.5">Адрес этого ПК (локальный шлюз / тест)</label>
              <select
                value={selectedOrigin}
                onChange={(e) => setSelectedOrigin(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono bg-[#080B10] border border-[#1F2A3C] rounded-md text-white focus:outline-none focus:border-[#2563EB]"
              >
                {lanHosts.map((h) => (
                  <option key={h.host} value={h.host}>
                    {h.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="lg:col-span-2">
              <label className="block text-xs text-[#8B9BB4] mb-1.5">
                Локальная ссылка в домашней сети (когда Vektor NVR запущен на вашем ПК)
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={localLoaderUrl}
                  className="flex-1 px-3 py-2 text-xs font-mono bg-[#080B10] border border-[#1F2A3C] rounded-md text-[#E2E8F0] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => copyText('local', localLoaderUrl, 'Локальная ссылка /lampa.js')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-[#151C28] hover:bg-[#1F2A3C] border border-[#263449] text-white rounded-md whitespace-nowrap"
                >
                  {copiedKey === 'local' ? <Check className="w-3.5 h-3.5 text-[#4ADE80]" /> : <Copy className="w-3.5 h-3.5" />}
                  Копировать
                </button>
              </div>
              {isCloudPreviewHost && (
                <p className="text-[11px] text-[#F59E0B] mt-1.5">
                  Облачный адрес предпросмотра недоступен с телевизора. Для Lampa TV используйте ссылки jsDelivr CDN или GitHub Pages выше (либо локальный IP вашего Windows ПК).
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Plain 3-step Setup Strip */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-3 border-t border-[#1F2A3C] text-xs">
          <div>
            <div className="font-semibold text-white">01. Включить GitHub Pages (1 раз)</div>
            <p className="text-[#8B9BB4] mt-1 leading-relaxed">
              Сделайте репозиторий Public и откройте «Settings → Pages → Source: GitHub Actions». После push workflow
              сам выложит плагин и сбросит кэш jsDelivr.
            </p>
          </div>
          <div>
            <div className="font-semibold text-white">02. Прописать ссылку в Lampa TV</div>
            <p className="text-[#8B9BB4] mt-1 leading-relaxed">
              Вставьте короткую ссылку <span className="font-mono text-[#CBD5E1]">.../lampa.js</span> в «Настройки →
              Расширения → Добавить плагин» и перезапустите Lampa.
            </p>
          </div>
          <div>
            <div className="font-semibold text-white">03. Автообновления без переустановки</div>
            <p className="text-[#8B9BB4] mt-1 leading-relaxed">
              Загрузчик сам проверяет свежий коммит и подменяет версию на лету — также в настройках плагина на ТВ есть
              кнопка «Проверить обновление».
            </p>
          </div>
        </div>
      </section>

      {/* Direct TV-only Hikvision / EZVIZ Cloud (NO PC REQUIRED) */}
      <section className="bg-[#0F141D] border border-[#2563EB]/50 rounded-lg p-5 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#1F2A3C]">
          <div>
            <div className="flex items-center gap-2">
              <Globe className="w-4 h-4 text-[#60A5FA]" />
              <h2 className="text-sm font-semibold text-white">
                Облако Hikvision / EZVIZ — прямо на телевизоре (БЕЗ ПК)
              </h2>
            </div>
            <p className="text-xs text-[#94A3B8] mt-1 max-w-3xl leading-relaxed">
              Если вы смотрите камеры из другой сети и <strong className="text-white">не хотите держать компьютер включённым</strong>,
              все настройки облака теперь находятся прямо в начале раздела{' '}
              <span className="font-mono text-[#CBD5E1]">Lampa → Настройки → Vektor CCTV</span>, в кнопке{' '}
              <span className="font-mono text-[#CBD5E1]">«Облако Hikvision»</span> на главном экране и в меню настроек плагина.
            </p>
          </div>
          <span className="text-xs font-medium text-[#60A5FA]">v2.6.1 · Без ПК</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="bg-[#080B10] border border-[#1F2A3C] rounded-md p-3">
            <div className="font-semibold text-white">1. Сервер с экрана DVR и QR-код</div>
            <p className="text-[#94A3B8] mt-1 leading-relaxed">
              Ваш DVR подключён к{' '}
              <span className="font-mono text-[#CBD5E1]">litedev.sgp.hik-connect.com</span> — это регион{' '}
              <strong className="text-[#E2E8F0]">Сингапур (isgpopen)</strong>, он выбран по умолчанию.
              Текст QR-кода <strong className="text-[#E2E8F0]">«Add device via Hik-Connect»</strong> можно вставить
              в кнопку <strong className="text-[#E2E8F0]">«Вставить из QR-кода / сервера»</strong>.
            </p>
          </div>
          <div className="bg-[#080B10] border border-[#1F2A3C] rounded-md p-3">
            <div className="font-semibold text-white">2. Почему одного QR-кода мало на ТВ</div>
            <p className="text-[#94A3B8] mt-1 leading-relaxed">
              Приложение в телефоне подключается по закрытому P2P-протоколу Hik-Connect, который браузер Smart TV
              не поддерживает. Для ТВ нужен либо{' '}
              <strong className="text-[#E2E8F0]">AppKey + AppSecret</strong> (или{' '}
              <strong className="text-[#E2E8F0]">Access Token</strong>) из{' '}
              <span className="font-mono text-[#CBD5E1]">open.ezvizlife.com</span> для аккаунта{' '}
              <strong className="text-[#E2E8F0]">Bound</strong>, либо DDNS с пробросом порта на роутере.
            </p>
          </div>
          <div className="bg-[#080B10] border border-[#1F2A3C] rounded-md p-3">
            <div className="font-semibold text-white">3. Шифрование потока выключено</div>
            <p className="text-[#94A3B8] mt-1 leading-relaxed">
              Если на экране <span className="font-mono text-[#CBD5E1]">Platform Access</span> снята галочка{' '}
              <strong className="text-[#E2E8F0]">Stream Encryption</strong>, поле{' '}
              <strong className="text-[#E2E8F0]">Verification Code</strong> можно оставить пустым.
            </p>
          </div>
        </div>
      </section>

      {/* Remote Access (Outside LAN) & HD 16:9 Gateway Video Processing (OPTIONAL PC GATEWAY) */}
      <section className="bg-[#0F141D] border border-[#1F2A3C] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#1F2A3C]">
          <div>
            <div className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-[#4ADE80]" />
              <h2 className="text-sm font-semibold text-white">
                Опционально: ПК-шлюз Vektor NVR (качество HD 16:9 и удалённый доступ)
              </h2>
            </div>
            <p className="text-xs text-[#8B9BB4] mt-1 max-w-3xl leading-relaxed">
              Этот раздел <strong className="text-[#E2E8F0]">необязателен</strong> — плагин работает и без ПК. Используйте его только если хотите
              обрабатывать видеопоток Hikvision на своём компьютере перед отправкой на LG TV и защитить шлюз паролем.
            </p>
          </div>
          <div className="text-xs font-medium">
            {remoteHasKey ? (
              <span className="text-[#4ADE80]">Защита ключом активна</span>
            ) : (
              <span className="text-[#F59E0B]">Пароль удалённого шлюза не задан</span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* HLS Video Processing Mode */}
          <div className="bg-[#080B10] border border-[#1F2A3C] rounded-md p-4 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-white">
              <Sliders className="w-3.5 h-3.5 text-[#60A5FA]" />
              Обработка видеопотока на шлюзе (по умолчанию для ТВ)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setDefaultProcessing('hd169')}
                className={`text-left p-3 rounded-md border text-xs transition-colors ${
                  defaultProcessing === 'hd169'
                    ? 'bg-[#1E3A8A]/40 border-[#3B82F6] text-white'
                    : 'bg-[#0F141D] border-[#1F2A3C] text-[#94A3B8] hover:border-[#263449]'
                }`}
              >
                <div className="font-semibold text-white">Чёткий HD 16:9 (деинтерлейс)</div>
                <div className="text-[11px] text-[#94A3B8] mt-1 leading-snug">
                  Убирает гребёнку yadif, исправляет 960×1080 в честные 1920×1080 16:9 и добавляет резкость.
                </div>
              </button>
              <button
                type="button"
                onClick={() => setDefaultProcessing('original')}
                className={`text-left p-3 rounded-md border text-xs transition-colors ${
                  defaultProcessing === 'original'
                    ? 'bg-[#1E3A8A]/40 border-[#3B82F6] text-white'
                    : 'bg-[#0F141D] border-[#1F2A3C] text-[#94A3B8] hover:border-[#263449]'
                }`}
              >
                <div className="font-semibold text-white">Оригинал (без нагрузки на ПК)</div>
                <div className="text-[11px] text-[#94A3B8] mt-1 leading-snug">
                  Прямая передача H.264 с DVR без перекодировки с флагом пропорций 16:9.
                </div>
              </button>
            </div>
            <p className="text-[11px] text-[#64748B] leading-relaxed">
              Переключать «Чёткий HD 16:9 / Оригинал» также можно прямо с пульта телевизора в настройках плагина.
            </p>
          </div>

          {/* Remote Access Protection */}
          <div className="bg-[#080B10] border border-[#1F2A3C] rounded-md p-4 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-white">
              <KeyRound className="w-3.5 h-3.5 text-[#4ADE80]" />
              Пароль / ключ удалённого доступа к Vektor NVR
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs">
              <label className="inline-flex items-center gap-2 text-[#E2E8F0] cursor-pointer">
                <input
                  type="checkbox"
                  checked={remoteEnabled}
                  onChange={(e) => setRemoteEnabled(e.target.checked)}
                  className="rounded border-[#263449] bg-[#0F141D] accent-[#2563EB]"
                />
                Включить защиту удалённого входа
              </label>
              <label className="inline-flex items-center gap-2 text-[#94A3B8] cursor-pointer">
                <input
                  type="checkbox"
                  checked={remoteRequireLan}
                  onChange={(e) => setRemoteRequireLan(e.target.checked)}
                  className="rounded border-[#263449] bg-[#0F141D] accent-[#2563EB]"
                />
                Требовать ключ и в локальной сети
              </label>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={remoteNewKey}
                onChange={(e) => setRemoteNewKey(e.target.value)}
                disabled={remoteEnvKeyActive}
                placeholder={
                  remoteEnvKeyActive
                    ? 'Задан через переменную окружения VEKTOR_LAMPA_ACCESS_KEY'
                    : remoteHasKey
                    ? 'Новый ключ (оставьте пустым, чтобы не менять)'
                    : 'Введите пароль (4–64 символа) или нажмите «Сгенерировать»'
                }
                className="flex-1 px-3 py-2 text-xs font-mono bg-[#0F141D] border border-[#1F2A3C] rounded-md text-white focus:outline-none focus:border-[#2563EB] disabled:opacity-60"
              />
              {!remoteEnvKeyActive && (
                <button
                  type="button"
                  onClick={handleGenerateRemoteKey}
                  className="px-2.5 py-2 text-xs font-medium bg-[#151C28] hover:bg-[#1F2A3C] border border-[#263449] text-[#CBD5E1] rounded-md whitespace-nowrap"
                >
                  Сгенерировать
                </button>
              )}
            </div>

            <div>
              <label className="block text-[11px] text-[#8B9BB4] mb-1">
                Внешний HTTPS-адрес шлюза (опционально, например Cloudflare Tunnel или ваш домен)
              </label>
              <div className="flex items-center gap-2">
                <Globe className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                <input
                  type="text"
                  value={remotePublicUrl}
                  onChange={(e) => setRemotePublicUrl(e.target.value)}
                  placeholder="https://my-home-nvr.trycloudflare.com"
                  className="flex-1 px-3 py-1.5 text-xs font-mono bg-[#0F141D] border border-[#1F2A3C] rounded-md text-white focus:outline-none focus:border-[#2563EB]"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="text-[11px] text-[#64748B]">
                Без белого IP: запустите на ПК{' '}
                <span className="font-mono text-[#CBD5E1]">cloudflared tunnel --url http://localhost:3000</span> и
                введите адрес + этот ключ в плагине Lampa на удалённом ТВ.
              </div>
              <div className="flex items-center gap-2">
                {remoteHasKey && !remoteEnvKeyActive && (
                  <button
                    type="button"
                    disabled={savingRemote}
                    onClick={() => handleSaveRemoteConfig(true)}
                    className="px-2.5 py-1.5 text-xs font-medium bg-[#2A1215] hover:bg-[#3F1A1E] border border-[#7F1D1D] text-[#FCA5A5] rounded-md whitespace-nowrap"
                  >
                    Сбросить ключ
                  </button>
                )}
                <button
                  type="button"
                  disabled={savingRemote}
                  onClick={() => handleSaveRemoteConfig(false)}
                  className="px-3.5 py-1.5 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded-md whitespace-nowrap"
                >
                  {savingRemote ? 'Сохранение...' : 'Сохранить'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Interactive 16:9 Live Lampa TV Simulator */}
      <section className="bg-[#0F141D] border border-[#1F2A3C] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#1F2A3C]">
          <div>
            <h2 className="text-sm font-semibold text-white">Интерактивный предпросмотр в Lampa TV (16:9)</h2>
            <p className="text-xs text-[#8B9BB4] mt-0.5">
              Загружает реальный загрузчик lampa.js → vektor_lampa.js — можно проверить сетку камер, мультиэкран, архив Hikvision, сканер и настройки
              мышью или кнопками пульта
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => sendRemote('left')}
              title="Пульт: Влево"
              className="p-2 bg-[#151C28] hover:bg-[#1F2A3C] border border-[#263449] rounded text-[#CBD5E1]"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => sendRemote('up')}
              title="Пульт: Вверх"
              className="p-2 bg-[#151C28] hover:bg-[#1F2A3C] border border-[#263449] rounded text-[#CBD5E1]"
            >
              <ArrowUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => sendRemote('down')}
              title="Пульт: Вниз"
              className="p-2 bg-[#151C28] hover:bg-[#1F2A3C] border border-[#263449] rounded text-[#CBD5E1]"
            >
              <ArrowDown className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => sendRemote('right')}
              title="Пульт: Вправо"
              className="p-2 bg-[#151C28] hover:bg-[#1F2A3C] border border-[#263449] rounded text-[#CBD5E1]"
            >
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => sendRemote('enter')}
              className="px-3 py-1.5 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded"
            >
              OK
            </button>
            <button
              type="button"
              onClick={() => sendRemote('long')}
              title="Долгое нажатие OK (меню камеры)"
              className="px-2.5 py-1.5 text-xs font-medium bg-[#151C28] hover:bg-[#1F2A3C] border border-[#263449] text-[#CBD5E1] rounded"
            >
              Опции
            </button>
            <button
              type="button"
              onClick={() => sendRemote('back')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-[#151C28] hover:bg-[#1F2A3C] border border-[#263449] text-[#CBD5E1] rounded"
            >
              <CornerUpLeft className="w-3.5 h-3.5" />
              Назад
            </button>
            <button
              type="button"
              onClick={() => sendRemote('menu')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-[#151C28] hover:bg-[#1F2A3C] border border-[#263449] text-[#CBD5E1] rounded"
            >
              <Menu className="w-3.5 h-3.5" />
              Меню
            </button>
            <button
              type="button"
              onClick={() => setSimKey((k) => k + 1)}
              title="Перезагрузить плагин"
              className="p-2 bg-[#151C28] hover:bg-[#1F2A3C] border border-[#263449] rounded text-[#CBD5E1]"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="w-full aspect-video bg-[#04060A] border border-[#1F2A3C] rounded-md overflow-hidden">
          <iframe
            key={simKey}
            ref={iframeRef}
            title="Lampa TV Vektor CCTV Simulator"
            srcDoc={simulatorDoc}
            sandbox="allow-scripts allow-same-origin allow-forms"
            className="w-full h-full border-0"
          />
        </div>
      </section>

      {/* Hikvision DVR/NVR ISAPI Archive Quick Check */}
      <section className="bg-[#0F141D] border border-[#1F2A3C] rounded-lg p-5 space-y-4">
        <div className="flex items-center gap-2 pb-3 border-b border-[#1F2A3C]">
          <HardDrive className="w-4 h-4 text-[#60A5FA]" />
          <h2 className="text-sm font-semibold text-white">Проверка архива на регистраторе Hikvision (ISAPI)</h2>
        </div>

        <form onSubmit={handleTestHikvisionArchive} className="grid grid-cols-1 md:grid-cols-6 gap-3 items-end">
          <div className="md:col-span-2">
            <label className="block text-xs text-[#8B9BB4] mb-1">Источник устройства</label>
            <select
              value={testCameraId}
              onChange={(e) => setTestCameraId(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-[#080B10] border border-[#1F2A3C] rounded-md text-white focus:outline-none focus:border-[#2563EB]"
            >
              {cameras.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.ip} · CH {c.channelNumber || 1})
                </option>
              ))}
              <option value="__manual__">Указать IP регистратора вручную</option>
            </select>
          </div>

          {testCameraId === '__manual__' && (
            <>
              <div>
                <label className="block text-xs text-[#8B9BB4] mb-1">IP Hikvision DVR</label>
                <input
                  type="text"
                  value={testIp}
                  onChange={(e) => setTestIp(e.target.value)}
                  placeholder="192.168.1.64"
                  className="w-full px-3 py-2 text-xs font-mono bg-[#080B10] border border-[#1F2A3C] rounded-md text-white focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#8B9BB4] mb-1">HTTP / Канал</label>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="number"
                    value={testHttpPort}
                    onChange={(e) => setTestHttpPort(e.target.value)}
                    placeholder="80"
                    className="w-full px-2 py-2 text-xs font-mono bg-[#080B10] border border-[#1F2A3C] rounded-md text-white focus:outline-none"
                  />
                  <input
                    type="number"
                    min={1}
                    max={64}
                    value={testChannel}
                    onChange={(e) => setTestChannel(e.target.value)}
                    placeholder="1"
                    className="w-full px-2 py-2 text-xs font-mono bg-[#080B10] border border-[#1F2A3C] rounded-md text-white focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs text-[#8B9BB4] mb-1">Логин / Пароль</label>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    value={testUser}
                    onChange={(e) => setTestUser(e.target.value)}
                    placeholder="admin"
                    className="w-full px-2 py-2 text-xs bg-[#080B10] border border-[#1F2A3C] rounded-md text-white focus:outline-none"
                  />
                  <input
                    type="password"
                    value={testPass}
                    onChange={(e) => setTestPass(e.target.value)}
                    placeholder="••••"
                    className="w-full px-2 py-2 text-xs bg-[#080B10] border border-[#1F2A3C] rounded-md text-white focus:outline-none"
                  />
                </div>
              </div>
            </>
          )}

          <div>
            <label className="block text-xs text-[#8B9BB4] mb-1">Дата записей</label>
            <input
              type="date"
              value={testDate}
              onChange={(e) => setTestDate(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono bg-[#080B10] border border-[#1F2A3C] rounded-md text-white focus:outline-none focus:border-[#2563EB]"
            />
          </div>

          <div>
            <button
              type="submit"
              disabled={testingArchive}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded-md whitespace-nowrap"
            >
              <Search className="w-3.5 h-3.5" />
              {testingArchive ? 'Запрос...' : 'Проверить записи'}
            </button>
          </div>
        </form>

        {testResult && (
          <div className="pt-3 border-t border-[#1F2A3C] space-y-2">
            {!testResult.ok ? (
              <div className="text-xs text-[#F87171]">
                Ошибка запроса к Hikvision ISAPI: {testResult.error || 'нет ответа'}
              </div>
            ) : testResult.items.length === 0 ? (
              <div className="text-xs text-[#94A3B8]">
                Соединение с Hikvision успешно (трек {testResult.trackIdUsed}), но за {testDate} записей на диске не найдено.
              </div>
            ) : (
              <div className="space-y-1.5">
                <div className="text-xs text-[#4ADE80] font-medium">
                  Найдено отрезков на диске Hikvision: {testResult.items.length} (трек {testResult.trackIdUsed})
                </div>
                <div className="max-h-48 overflow-y-auto divide-y divide-[#1F2A3C] border border-[#1F2A3C] rounded-md bg-[#080B10]">
                  {testResult.items.slice(0, 20).map((item) => (
                    <div key={item.id} className="px-3 py-2 flex items-center justify-between text-xs">
                      <span className="font-mono tabular-nums text-white">
                        {formatLocalTime(item.startTime)} — {formatLocalTime(item.endTime)}
                      </span>
                      <span className="text-[#8B9BB4] font-mono tabular-nums">
                        {item.recordType === 'motion' ? 'Движение' : item.recordType === 'alarm' ? 'Тревога' : 'Постоянная'} ·{' '}
                        {Math.round(item.durationSec / 60)} мин · {formatBytes(item.sizeBytes)}
                      </span>
                      <Play className="w-3.5 h-3.5 text-[#60A5FA]" />
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
