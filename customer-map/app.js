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
    tableIds: {},        // key -> tableId（dashboard.saveConfig 的 dataConditions 需要）
    filter: 'all',
    selected: null,      // 国家 code（仅地图高亮）
    fetchedAt: null,
    note: '',
    loading: false
  };

  // 仪表盘插件宿主（仅在飞书仪表盘 iframe 内存在）
  var dashApi = null;
  var dashState = null;  // Create | Config | View | FullScreen
  var dashBound = false;
  var dashPersisted = null; // null=探测中；true=已落库(getConfig 成功)；false=首次未保存
  var dashCfgErr = '';
  var sessionSaved = false; // 本会话内已点过保存，不再显示首次保存条
  var isCreateUrl = /[?&#]isCreate=1\b/.test(window.location.href) ||
    (/isCreate=1/.test(document.referrer || ''));
  var reloadTimer = null;
  var statePollTimer = null;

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
      dashApi = mod.dashboard || null;
      try { dashState = dashApi ? dashApi.state : null; } catch (e) { dashState = null; }
      bindDashboardEvents();
      probeDashboardConfig();
      startStatePolling();
      return withTimeout(bitable.base.getTableMetaList(), 8000).then(function (metas) {
        state.tableIds = {};
        (metas || []).forEach(function (m) {
          TABLE_DEFS.forEach(function (d) { if (m.name === d.name) state.tableIds[d.key] = m.id; });
        });
        var tables = [];
        var chain = Promise.resolve();
        TABLE_DEFS.forEach(function (def) {
          chain = chain.then(function () {
            var meta = null;
            (metas || []).forEach(function (m) { if (m.name === def.name) meta = m; });
            if (!meta) {
              tables.push({ key: def.key, name: def.name, id: null, total: 0, records: [], missing: true });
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
                      tables.push({ key: def.key, name: def.name, id: meta.id, total: recs.length, records: recs });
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
    if (state.loading) return Promise.resolve();
    state.loading = true;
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
      state.loading = false;
      setProgress('');
      var rb1 = $('btn-refresh'); if (rb1) rb1.disabled = false;
      renderAll();
    });
  }

  // ------------------------------------------------------------ 仪表盘宿主生命周期
  function refreshDashState() {
    if (!dashApi) return;
    try {
      var s = dashApi.state;
      if (s && s !== dashState) {
        dashState = s;
        if (!$('main').hidden) renderAll(); else syncDashboardChrome();
      }
    } catch (e) { /* ignore */ }
  }
  function startStatePolling() {
    // SDK 没有状态变更事件，宿主启动时可能先报 Create 再切到 View/Config，轮询纠正。
    if (statePollTimer || !dashApi) return;
    var ticks = 0;
    statePollTimer = setInterval(function () {
      ticks++;
      refreshDashState();
      if (dashState !== 'Create' || dashPersisted === true || ticks >= 15) {
        clearInterval(statePollTimer);
        statePollTimer = null;
      }
    }, 1000);
  }
  function probeDashboardConfig() {
    if (!dashApi || typeof dashApi.getConfig !== 'function') { dashPersisted = null; return; }
    // 创建态 getConfig 会抛错（未落库）；配置/展示态可读到已保存配置。
    Promise.resolve(dashApi.getConfig()).then(function () {
      dashPersisted = true;
      dashCfgErr = 'ok';
      if (!$('main').hidden) renderAll(); else syncDashboardChrome();
    }).catch(function (err) {
      dashPersisted = false;
      dashCfgErr = (err && (err.message || err.errMsg || err.code) || String(err)).slice(0, 60);
      if (!$('main').hidden) renderAll(); else syncDashboardChrome();
    });
  }
  function needFirstSave() {
    if (!dashApi || sessionSaved || dashPersisted === true) return false;
    if (dashState !== 'Create') return false;
    // 新增弹窗/内联创建 URL 带 isCreate=1，直接显示；
    // 已落库块刷新后通常无此标记，即使宿主短暂报 Create 也不显示。
    if (isCreateUrl) return true;
    // 无 URL 标记时，仅当 getConfig 明确失败（确认读不到已存配置）才显示。
    return dashPersisted === false;
  }
  function pickTableId() {
    var ids = state.tableIds || {};
    return ids.web || ids.cz ||
      (state.tables.filter(function (t) { return t.id; })[0] || {}).id || null;
  }
  function scheduleReload() {
    if (reloadTimer) clearTimeout(reloadTimer);
    reloadTimer = setTimeout(function () { if (dashState === 'View') loadData(); }, 600);
  }
  function bindDashboardEvents() {
    if (dashBound || !dashApi) return;
    dashBound = true;
    // 官方要求整个生命周期持有数据/配置变更监听
    try {
      if (typeof dashApi.onDataChange === 'function') {
        dashApi.onDataChange(function () { refreshDashState(); scheduleReload(); });
      }
    } catch (e) { /* 非仪表盘点位忽略 */ }
    try {
      if (typeof dashApi.onConfigChange === 'function') {
        dashApi.onConfigChange(function () { refreshDashState(); probeDashboardConfig(); });
      }
    } catch (e) { /* ignore */ }
  }
  function syncDashboardChrome() {
    var bar = $('dash-savebar');
    if (!bar) return;
    if (needFirstSave()) {
      bar.hidden = false;
      document.body.classList.add('dash-editing');
      var btn = $('dash-save-btn');
      var msg = $('dash-save-msg');
      var id = pickTableId();
      if (btn) {
        btn.disabled = !id || state.mode !== 'live';
        btn.textContent = state.mode === 'live' ? '添加到仪表盘' : '数据加载中…';
      }
      if (msg && !bar.classList.contains('error')) {
        msg.textContent = id
          ? '确认预览无误后，点右侧按钮把本插件保存到仪表盘。'
          : '未找到「客户档案-官网 / 参展」表，请确认当前多维表格后重试。';
      }
    } else {
      bar.hidden = true;
      document.body.classList.remove('dash-editing');
    }
    // 渲染完成后通知宿主（自动化截图、加载态消失等场景依赖），各状态均调用
    if (dashApi) {
      try { Promise.resolve(dashApi.setRendered()).catch(function () {}); } catch (e) { /* ignore */ }
    }
  }
  function saveToDashboard() {
    if (!dashApi) return;
    var bar = $('dash-savebar');
    var msg = $('dash-save-msg');
    var btn = $('dash-save-btn');
    var tableId = pickTableId();
    if (!tableId) {
      if (bar) bar.classList.add('error');
      if (msg) msg.textContent = '未找到客户档案数据表，无法保存数据源配置。';
      return;
    }
    if (bar) bar.classList.remove('error');
    var oldText = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    // dataConditions 仅用于满足仪表盘数据源/副本映射；实际聚合由插件直接读两表完成。
    var config = {
      dataConditions: [{ tableId: tableId, series: 'COUNTA' }],
      customConfig: { version: 1, sourceTables: TABLE_DEFS.map(function (d) { return d.name; }) }
    };
    Promise.resolve(dashApi.saveConfig(config)).then(function (ok) {
      if (ok === false) throw new Error('saveConfig 返回 false');
      if (btn) btn.textContent = '已添加';
      if (msg) msg.textContent = '已保存，插件即将加入仪表盘。';
      dashPersisted = true;
      sessionSaved = true;
      // 宿主通常会自动关闭创建弹窗；内联创建时手动收起保存条。
      setTimeout(function () {
        if (bar) bar.hidden = true;
        document.body.classList.remove('dash-editing');
      }, 1500);
    }).catch(function (e) {
      if (btn) { btn.disabled = false; btn.textContent = oldText || '添加到仪表盘'; }
      if (bar) bar.classList.add('error');
      if (msg) {
        var detail = (e && (e.message || e.errMsg)) || String(e);
        msg.textContent = '保存失败：' + detail + '（可截图反馈）';
      }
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
      syncDashboardChrome();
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
    if (dashApi) parts.push('DBG state=' + dashState + ' createUrl=' + (isCreateUrl ? 1 : 0) + ' p=' + dashPersisted + (dashCfgErr ? ' e=' + esc(dashCfgErr) : ''));
    $('data-time').innerHTML = parts.join(' · ');
    syncDashboardChrome();
  }

  function renderGuide() {
    var g = $('guide');
    g.hidden = false;
    g.innerHTML =
      '<h2>在多维表格中打开本插件，即可实时查看客户世界分布</h2>' +
      '<div class="hint">当前页面不在多维表格环境内，也没有本地预览数据，因此不展示任何客户数据。</div>' +
      '<ol>' +
      '<li>打开包含「客户档案-官网」「客户档案-参展」的多维表格，进入目标仪表盘；</li>' +
      '<li>点 <code>+ 添加组件</code> → 插件区 <code>更多</code> → 左下角 <code>添加自定义插件</code>；</li>' +
      '<li>粘贴本页面地址并点 <code>确定</code>，在预览窗右下角点 <code>添加到仪表盘</code> 完成保存；</li>' +
      '<li>插件通过官方 SDK 实时读取两张客户档案表并在浏览器内聚合，无需填写授权码。</li>' +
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
    } else if (action === 'dash-save') {
      saveToDashboard();
    }
  });

  loadData();
})();