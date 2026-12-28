/* 客户分布看板 · 多维表格插件（只要「世界分布」模块）
 * 数据路径：
 *  1) 在多维表格内（自定义插件 iframe）：走官方 @lark-base-open/js-sdk 桥接实时读取
 *     「客户档案-官网」「客户档案-参展」两表（本地 vendor，无外链、无需授权码）。
 *  2) 本地开发预览：读取 data/live_cache.json（scripts/fetch_snapshot.py 生成，不发布）。
 *  3) 其余环境：显示安装引导。
 * 聚合全部在浏览器内完成；世界地图组件复用开发信项目 _portal/web/worldmap.js。
 */
(function () {
  'use strict';

  var TABLE_DEFS = [
    { key: 'web', name: '客户档案-官网' },
    { key: 'cz', name: '客户档案-参展' }
  ];
  // 统一记录模型：模型键 → Base 字段名（两表字段名一致；地图只需要国家，其余留作核对）
  var WANT = [
    ['company', '公司名称'], ['country', '国家/地区'], ['status', '客户状态'],
    ['channel', '来源渠道'], ['industry', '行业大类'], ['grade', '客户等级'],
    ['region', '市场区域'], ['emailStatus', '邮箱状态'], ['email', '邮箱'],
    ['phone', '电话'], ['website', '官网'], ['expo', '来源展会']
  ];

  var state = {
    mode: 'boot',        // boot | live | preview | guide
    tables: [],          // [{key,name,total,records}]
    filter: 'all',
    selected: null,      // 国家 code（仅地图高亮）
    fetchedAt: null,
    note: ''
  };

  // ------------------------------------------------------------ 工具
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmt(n) { return Number(n || 0).toLocaleString('zh-CN'); }
  function withTimeout(p, ms) {
    return new Promise(function (res, rej) {
      var t = setTimeout(function () { rej(new Error('timeout')); }, ms);
      p.then(function (v) { clearTimeout(t); res(v); }, function (e) { clearTimeout(t); rej(e); });
    });
  }
  function cellText(v) {
    if (v == null) return '';
    if (typeof v === 'string') return v.trim();
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (Array.isArray(v)) return v.map(cellText).join('').trim();
    if (typeof v === 'object') {
      if ('text' in v) return cellText(v.text);
      if ('name' in v) return cellText(v.name);
      if ('value' in v) return cellText(v.value);
      if ('link' in v) return cellText(v.link);
    }
    return '';
  }
  function setProgress(msg) {
    var el = $('progress') || $('data-time');
    if (!el) return;
    if (msg) { el.textContent = msg; }
  }

  // ------------------------------------------------------------ 数据加载
  function loadSDKLive() {
    if (window.parent === window) return Promise.reject(new Error('not-in-frame'));
    return import('./vendor/js-sdk/dist/index.mjs').then(function (mod) {
      var bitable = mod.bitable;
      return withTimeout(bitable.base.getTableMetaList(), 8000).then(function (metas) {
        var tables = [];
        var chain = Promise.resolve();
        TABLE_DEFS.forEach(function (def) {
          chain = chain.then(function () {
            var meta = null;
            (metas || []).forEach(function (m) { if (m.name === def.name) meta = m; });
            if (!meta) {
              tables.push({ key: def.key, name: def.name, total: 0, records: [], missing: true });
              return;
            }
            return bitable.base.getTableById(meta.id).then(function (table) {
              return table.getFieldMetaList().then(function (fields) {
                var byName = {};
                fields.forEach(function (f) { byName[f.name] = f.id; });
                var recs = [], token = undefined, total = 0;
                function page() {
                  return table.getRecordsByPage({ pageSize: 200, pageToken: token, stringValue: true })
                    .then(function (resp) {
                      total = resp.total || total;
                      (resp.records || []).forEach(function (r) {
                        var rec = { id: r.recordId };
                        WANT.forEach(function (w) { rec[w[0]] = cellText((r.fields || {})[byName[w[1]]]); });
                        recs.push(rec);
                      });
                      setProgress('正在读取「' + def.name + '」… ' + fmt(recs.length) + ' / ' + fmt(total));
                      if (resp.hasMore && resp.pageToken != null && resp.pageToken !== token) {
                        token = resp.pageToken;
                        return page();
                      }
                      tables.push({ key: def.key, name: def.name, total: recs.length, records: recs });
                    });
                }
                return page();
              });
            });
          });
        });
        return chain.then(function () { return tables; });
      });
    });
  }

  function loadPreview() {
    return fetch(new URL('data/live_cache.json', document.baseURI), { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (cache) {
        state.fetchedAt = cache.generated_at || null;
        return cache.tables;
      });
  }

  function loadData() {
    setProgress('正在连接多维表格…');
    var rb0 = $('btn-refresh'); if (rb0) rb0.disabled = true;
    return loadSDKLive().then(function (tables) {
      state.mode = 'live';
      state.tables = tables;
      state.fetchedAt = new Date().toISOString();
      var missing = tables.filter(function (t) { return t.missing; }).map(function (t) { return t.name; });
      state.note = missing.length ? '当前多维表格中未找到数据表：' + missing.join('、') : '';
    }).catch(function () {
      setProgress('未检测到多维表格环境，尝试本地预览数据…');
      return loadPreview().then(function (tables) {
        state.mode = 'preview';
        state.tables = tables;
        state.note = '';
      }).catch(function () {
        state.mode = 'guide';
        state.tables = [];
        state.note = '';
      });
    }).then(function () {
      setProgress('');
      var rb1 = $('btn-refresh'); if (rb1) rb1.disabled = false;
      renderAll();
    });
  }

  // ------------------------------------------------------------ 聚合
  function activeTables() {
    if (state.filter === 'all') return state.tables;
    return state.tables.filter(function (t) { return t.key === state.filter; });
  }
  function aggregate() {
    var byCode = {}, unknown = {}, empty = 0, total = 0;
    activeTables().forEach(function (t) {
      (t.records || []).forEach(function (r) {
        total++;
        var raw = r.country;
        if (!raw) { empty++; return; }
        var c = window.COUNTRIES.normalize(raw);
        if (c) {
          if (!byCode[c.code]) byCode[c.code] = { code: c.code, m49: c.m49, zh: c.zh, count: 0 };
          byCode[c.code].count++;
        } else {
          unknown[raw] = (unknown[raw] || 0) + 1;
        }
      });
    });
    var stats = Object.keys(byCode).map(function (k) { return byCode[k]; })
      .sort(function (a, b) { return b.count - a.count; });
    return { stats: stats, unknown: unknown, empty: empty, total: total };
  }

  // ------------------------------------------------------------ 渲染
  function renderAll() {
    document.querySelectorAll('#filter-tabs .tab').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-filter') === state.filter);
    });

    var badge = $('mode-badge');
    if (badge) {
      badge.className = 'badge';
      if (state.mode === 'live') { badge.classList.add('live'); badge.textContent = '实时数据 · 多维表格'; }
      else if (state.mode === 'preview') { badge.classList.add('preview'); badge.textContent = '本地预览数据'; }
      else { badge.textContent = '未连接数据'; }
    }

    if (state.mode === 'guide' || state.mode === 'boot') {
      $('main').hidden = true;
      renderGuide();
      $('data-time').textContent = '';
      return;
    }
    $('guide').hidden = true;
    $('main').hidden = false;

    var agg = aggregate();
    var view = window.WorldMap.view();
    window.WorldMap.render($('wmap'), agg.stats.map(function (s) {
      return { m49: s.m49, code: s.code, zh: s.zh, count: s.count, fixed: 0 };
    }), { view: view, selected: state.selected });

    var parts = ['共 ' + fmt(agg.total) + ' 个客户 · ' + agg.stats.length + ' 个国家/地区'];
    var un = Object.keys(agg.unknown);
    if (agg.empty) parts.push('未填写国家 ' + fmt(agg.empty) + ' 条');
    un.forEach(function (k) { parts.push('未识别「' + esc(k) + '」' + agg.unknown[k] + ' 条'); });
    if (state.fetchedAt) {
      parts.push('数据时间 ' + new Date(state.fetchedAt).toLocaleString('zh-CN', { hour12: false }));
    }
    if (state.note) parts.push(state.note);
    $('data-time').innerHTML = parts.join(' · ');
  }

  function renderGuide() {
    var g = $('guide');
    g.hidden = false;
    g.innerHTML =
      '<h2>在多维表格中打开本插件，即可实时查看客户世界分布</h2>' +
      '<div class="hint">当前页面不在多维表格环境内，也没有本地预览数据，因此不展示任何客户数据。</div>' +
      '<ol>' +
      '<li>打开包含「客户档案-官网」「客户档案-参展」的多维表格；</li>' +
      '<li>点击右上方 <code>插件</code>（或 <code>… → 插件 / 扩展脚本</code>）打开插件面板；</li>' +
      '<li>选择 <code>自定义插件</code>，粘贴本页面 URL 并添加；</li>' +
      '<li>插件会通过官方 SDK 实时读取两张客户档案表并在本地聚合展示，无需填写授权码。</li>' +
      '</ol>' +
      '<div class="hint">本地开发预览：运行 <code>python scripts/fetch_snapshot.py</code> 生成 data/live_cache.json 后刷新本页。</div>';
  }

  // ------------------------------------------------------------ 事件
  document.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-action]') : null;
    if (!el) return;
    var action = el.getAttribute('data-action');
    if (action === 'tab') {
      state.filter = el.getAttribute('data-filter');
      state.selected = null;
      renderAll();
    } else if (action === 'map-pick') {
      var code = el.getAttribute('data-code');
      state.selected = state.selected === code ? null : code;
      renderAll();
    } else if (action === 'zoom-in') {
      window.WorldMap.zoom(1);
    } else if (action === 'zoom-out') {
      window.WorldMap.zoom(-1);
    } else if (action === 'zoom-reset') {
      window.WorldMap.reset();
    } else if (action === 'refresh') {
      loadData();
    }
  });

  loadData();
})();