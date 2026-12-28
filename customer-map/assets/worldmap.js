/* 客户看板 · 世界地图（零外链、零依赖）
 *
 * 数据：/assets/world-110m.json（world-atlas TopoJSON，geometry.id 即 UN M49 数字码）
 * 坐标：Mercator，视野取纬度 [-58, 78]，与 960×530 的 viewBox 等比
 *
 * 三条必须处理的数据毛病（110m 原始数据里就有，不改数据、只改画法）：
 * 1. 跨 ±180° 经线：俄罗斯、斐济的多边形环会「跳」到另一侧，直接连起来就是一条
 *    横穿整张地图的长线。→ 先把环上**所有**接缝断点找齐，再按「断点到断点」取段
 *    （splitRing）；每段的两个端点都在同一条经线上，闭合即沿地图边缘收口。
 *    注意：不能边走边切 —— 那样会漏掉「绕回环起点之前」的那半段，它的两个端点
 *    不在同一条经线上，闭合画出的弦会横穿地图（俄罗斯那条弦＝符拉迪沃斯托克→
 *    楚科奇，会盖住堪察加、库页岛，成为一个大三角形）。
 * 2. 纬度出界：南极洲整条环在南纬 60 以下、北极岛屿到 83°N，若把纬度钳到
 *    视野边界，环会被压平成一条横线（那条「横跨南美/非洲/澳洲的线」就是南极洲）。
 *    → 不钳纬度，让出界的部分自然落到 viewBox 外，由 clipPath 裁掉。
 * 3. 没有 M49 码的几何：Somaliland / N. Cyprus / Kosovo 三个几何的 id 是空的，
 *    按 id 过滤会在地图上留洞（索马里西北部 5 个州「没画出来」就是它）。
 *    → 按主权国家并回去（见 NO_CODE_TO_M49），环并入同一国家、同一 path：
 *      颜色、点击、客户数都跟主权国家一致，不会各自变成一个「国家」。
 *
 * 交互：点国家（委托给 app.js 的 data-action）/ 滚轮与按钮缩放 / 拖拽平移
 *
 * 对外 API：
 *   WorldMap.render(host, stats, opts)  stats=[{m49,code,zh,count}]，opts={view,selected,onReady}
 *   WorldMap.zoom(delta) / reset() / view() / status()
 */
(function () {
  var W = 960, H = 530;
  var LAT_TOP = 78, LAT_BOT = -58;
  var SEAM = 180;

  // 底图（Natural Earth 110m）缺少部分小地区/岛国的独立几何（香港、澳门、新加坡、
  // 圣马力诺…），这些地区的客户统计仍在 stats 里，只是画不出来。给它们一个经纬度中心，
  // 用圆点 + 数字标注，保证看板能显示、能点、能选中，缩放平移与大区一致。
  var POINT_AREAS = {
    '344': { lon: 114.17, lat: 22.32 },   // 中国香港
    '446': { lon: 113.54, lat: 22.20 },   // 中国澳门
    '702': { lon: 103.82, lat: 1.35 },    // 新加坡
    '674': { lon: 12.46, lat: 43.94 },    // 圣马力诺
    '581': { lon: 166.64, lat: 19.28 },   // 美国本土外小岛屿（威克岛附近示意）
  };

  var geo = null, loading = null, loadErr = null;
  var cur = null;

  function yM(lat) { return Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)); }
  var Y_TOP = yM(LAT_TOP), Y_BOT = yM(LAT_BOT), Y_SPAN = Y_TOP - Y_BOT;

  function px(lon) { return (lon + 180) / 360 * W; }
  // 不钳纬度：超出 [-58, 78] 的顶点落到 y<0 / y>H，由外层 clipPath 裁掉。
  // 以前钳到边界，会把南极洲压成一条横线、把北极岛屿压平在顶边。
  function py(lat) { return (Y_TOP - yM(lat)) / Y_SPAN * H; }

  // ---------------------------------------------------------------- 解码
  // 一条环按 ±180 切开。
  //
  // 关键是**先把所有接缝断点找齐，再按「断点到断点」取段**，而不是边走边切：
  // 边切会漏掉「环从本身起点之后绕回起点之前」的那半段，那半段的两个端点不在同一条
  // 经线上，闭合时画出的弦会横穿地图（俄罗斯那条弦＝符拉迪沃斯托克→楚科奇，
  // 就是盖住堪察加、库页岛的大三角形）。
  //
  // 断点 i 表示 pts[i] → pts[i+1] 之间跳变。相邻两个断点之间的那段必然整段在同侧，
  // 首尾各自落在 ±180 上，直连闭合正好沿地图边缘收口 —— 这就是经纬网裁剪的正确形状。
  function splitRing(pts) {
    var n = pts.length;
    if (n < 3) return [];
    var cuts = [];
    for (var i = 0; i < n; i++) {
      var a = pts[i], b = pts[(i + 1) % n];
      var d = b[0] - a[0];
      if (d > SEAM || d < -SEAM) {
        var edge = a[0] > 0 ? SEAM : -SEAM;           // a 所在的那一侧
        var dd = d > 0 ? d - 360 : d + 360;           // 真正走的方向（短边）
        var t = Math.abs(dd) < 1e-9 ? 0 : (edge - a[0]) / dd;
        if (t < 0) t = 0; else if (t > 1) t = 1;
        cuts.push({ i: i, edge: edge, lat: a[1] + (b[1] - a[1]) * t });
      }
    }
    if (!cuts.length) return [pts];
    if (cuts.length === 1) return [pts];              // 只碰一次接缝＝闭合环的画法本身有问题，原样返回

    var out = [];
    for (var k = 0; k < cuts.length; k++) {
      var c0 = cuts[k], c1 = cuts[(k + 1) % cuts.length];
      // 起点在 c0 的**对侧**（跨过去之后落脚的那一边），终点在 c1 的这一侧
      var seg = [[-c0.edge, c0.lat]];
      for (var j = c0.i + 1; ; j++) {
        var idx = j % n;
        seg.push(pts[idx]);
        if (idx === c1.i) break;
      }
      seg.push([c1.edge, c1.lat]);
      if (seg.length >= 3) out.push(seg);
    }
    return out;
  }

  function lonBox(r) {
    var min = 1e9, max = -1e9, minLat = 1e9, maxLat = -1e9;
    for (var i = 0; i < r.length; i++) {
      var lon = r[i][0], lat = r[i][1];
      if (lon < min) min = lon;
      if (lon > max) max = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
    return { min: min, max: max, minLat: minLat, maxLat: maxLat };
  }

  // 拆环 → 丢掉整个在视野之外的环 → 把「跨到对面一侧」的碎片挪出画布
  function packRings(polys) {
    var pieces = [];
    (polys || []).forEach(function (rings) {
      (rings || []).forEach(function (r) {
        if (!r || r.length < 3) return;
        var b = lonBox(r);
        if (b.maxLat < LAT_BOT || b.minLat > LAT_TOP) return;   // 南极洲：整块在南纬 58 以下
        splitRing(r).forEach(function (p) {
          if (p.length >= 3) pieces.push(p);
        });
      });
    });
    if (pieces.length < 2) return pieces;

    // 主块 = 框面积最大的那块；它决定这个国家「主要在哪一侧」
    var main = pieces[0], mainArea = -1;
    pieces.forEach(function (p) {
      var b = lonBox(p);
      var area = (b.max - b.min) * (b.maxLat - b.minLat);
      if (area > mainArea) { mainArea = area; main = p; }
    });
    var mb = lonBox(main);
    var mainLon = (mb.min + mb.max) / 2;

    // 与主块不同侧的碎片整体平移 360°：挪出 viewBox 被裁掉，
    // 不会像现在这样贴在阿拉斯加旁边「看起来俄罗斯占了北美」。
    pieces.forEach(function (p) {
      var b = lonBox(p);
      var c = (b.min + b.max) / 2;
      var shift = 0;
      if (mainLon >= 0 && c < -90) shift = 360;
      else if (mainLon < 0 && c > 90) shift = -360;
      if (shift) for (var i = 0; i < p.length; i++) p[i][0] += shift;
    });
    return pieces;
  }

  function decode(topo) {
    var tf = topo.transform, arcs = topo.arcs, out = [];
    var dec = arcs.map(function (a) {
      var x = 0, y = 0;
      return a.map(function (p) {
        x += p[0]; y += p[1];
        return [x * tf.scale[0] + tf.translate[0], y * tf.scale[1] + tf.translate[1]];
      });
    });
    function ring(ids) {
      var pts = [];
      for (var i = 0; i < ids.length; i++) {
        var idx = ids[i];
        var a = idx < 0 ? dec[~idx].slice().reverse() : dec[idx];
        if (pts.length) a = a.slice(1);
        pts = pts.concat(a);
      }
      return pts;
    }
    function polys(g) {
      var list = g.type === 'Polygon' ? [g.arcs] : g.arcs;
      return (list || []).map(function (rings) { return rings.map(ring); });
    }
    var geoms = (topo.objects && topo.objects.countries && topo.objects.countries.geometries) || [];
    // 110m 数据里有 3 个**没有 M49 数字码**的几何：Somaliland / N. Cyprus / Kosovo。
    // 它们不是独立国家，而是所在主权国家的一部分；原先「没有 id 就丢掉」会让这些地方
    // 在地图上留一个洞（用户看到的就是「索马里西北部 5 个州没画出来」）。
    // 这里按它们所属的主权国家并回去（706 索马里 / 196 塞浦路斯 / 688 塞尔维亚），
    // 顺带保证一个国家只有一条 path —— 否则同一国家会被画出两个客户数标签。
    var NO_CODE_TO_M49 = { 'Somaliland': '706', 'N. Cyprus': '196', 'Kosovo': '688' };
    var byId = {};
    geoms.forEach(function (g) {
      var name = (g.properties || {}).name || '';
      var id = g.id ? String(g.id) : NO_CODE_TO_M49[name];
      if (!id) return;
      var rings = packRings(polys(g));
      if (!rings.length) return;
      var rec = byId[id];
      if (rec) { rec.rings = rec.rings.concat(rings); return; }   // 并回主权国家，不新增条目
      rec = byId[id] = { id: id, name: name, rings: rings };
      out.push(rec);
    });
    return out;
  }

  function load() {
    if (geo) return Promise.resolve(geo);
    if (loading) return loading;
    loading = fetch(new URL('assets/world-110m.json', document.baseURI), { cache: 'force-cache' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (topo) { geo = decode(topo); loadErr = null; loading = null; return geo; })
      .catch(function (e) { loadErr = e.message || '地图数据加载失败'; loading = null; throw e; });
    return loading;
  }

  // ---------------------------------------------------------------- 几何
  function ringsPath(rings) {
    var d = '';
    (rings || []).forEach(function (ring) {
      if (!ring || ring.length < 3) return;
      for (var i = 0; i < ring.length; i++) {
        d += (i ? 'L' : 'M') + px(ring[i][0]).toFixed(1) + ' ' + py(ring[i][1]).toFixed(1);
      }
      d += 'Z';
    });
    return d;
  }

  function pathOf(g) { return ringsPath(g.rings); }

  // 主陆（外接框最大的环）的形心 —— 用鞋带公式，比 bbox 中心更贴合国形。
  // 跨接缝的碎片已被 packRings 挪出画布，所以这里取到的就是本土。
  function centroid(g, d) {
    if (d._c) return d._c;
    var best = null, bestArea = -1;
    (g.rings || []).forEach(function (r) {
      if (!r || r.length < 3) return;
      var b = lonBox(r);
      var area = (b.max - b.min) * (b.maxLat - b.minLat);
      if (area > bestArea) { bestArea = area; best = r; }
    });
    if (!best) { d._c = null; return null; }
    var a = 0, cx = 0, cy = 0;
    for (var i = 0; i < best.length; i++) {
      var p = best[i], q = best[(i + 1) % best.length];
      var f = p[0] * q[1] - q[0] * p[1];
      a += f; cx += (p[0] + q[0]) * f; cy += (p[1] + q[1]) * f;
    }
    var pt;
    if (Math.abs(a) < 1e-9) {
      var sx = 0, sy = 0;
      for (var k = 0; k < best.length; k++) { sx += best[k][0]; sy += best[k][1]; }
      pt = [sx / best.length, sy / best.length];
    } else {
      pt = [cx / (3 * a), cy / (3 * a)];
    }
    d._c = [px(pt[0]), py(pt[1])];
    return d._c;
  }

  // ---------------------------------------------------------------- 视图
  // 标签位置对应阈值（缩放倍率）：全景/低倍率时国土被压得很小，标签避让偏移
  // （几十 viewBox 单位）会把数字推到邻国上，位置无法正确对应，故 k < LABEL_MIN_K 隐藏；
  // k >= LABEL_MIN_K 后国土放大，且 relayoutLabels 会按当前倍率重算避让，
  // 标签与国家的对应关系恢复，再显示出来。
  // 只切换 .wm-lab 自身的 display：国家 path、图例以及拖拽/缩放/点选等交互都不受影响。
  var LABEL_MIN_K = 2;

  function syncLabelVisibility(k) {
    if (!cur || !cur.labels) return;
    var show = k >= LABEL_MIN_K;
    if (cur.labelsShown === show) return;      // 只在跨阈值时写 DOM，平移时不反复改样式
    cur.labelsShown = show;
    var labs = cur.labels.querySelectorAll('.wm-lab');
    for (var i = 0; i < labs.length; i++) labs[i].style.display = show ? '' : 'none';
  }

  function applyView() {
    if (!cur || !cur.root) return;
    var v = cur.view;
    cur.root.setAttribute('transform',
      'translate(' + v.tx.toFixed(2) + ',' + v.ty.toFixed(2) + ') scale(' + v.k.toFixed(3) + ')');
    // 小圆点（香港等底图缺失地区）反缩放：半径 /= k，屏幕上保持固定大小、不随放大变胖；
    // 位置仍由 .wm-root 的 scale 带过去，所以依旧贴着对应经纬度。描边走 non-scaling-stroke。
    if (cur.points && cur.pointK !== v.k) {
      cur.pointK = v.k;
      for (var p = 0; p < cur.points.length; p++) {
        var baseR = parseFloat(cur.points[p].getAttribute('data-r')) || 6;
        cur.points[p].setAttribute('r', (baseR / v.k).toFixed(2));
      }
    }
    if (!cur.labels) return;
    // 缩放、重置、拖拽平移、首次渲染都会走到这里：显隐与避让都随倍率实时同步；
    // 隐藏期间 transform 仍照常刷新，倍率恢复后标签立刻落在正确位置。
    syncLabelVisibility(v.k);
    relayoutLabels(v.k);
    if (!cur.labEls || !cur.labOff) return;
    for (var i = 0; i < cur.labEls.length; i++) {
      var L = cur.labSpecs[i], off = cur.labOff[i];
      cur.labEls[i].setAttribute('transform', 'translate(' +
        (L.m.x * v.k + v.tx + off[0]).toFixed(1) + ',' +
        (L.m.y * v.k + v.ty + off[1]).toFixed(1) + ')');
    }
  }

  function zoomAt(factor, cx, cy) {
    if (!cur) return;
    var v = cur.view;
    var k = Math.min(8, Math.max(1, v.k * factor));
    if (Math.abs(k - v.k) < 1e-6) return;
    var tx = cx - (cx - v.tx) * (k / v.k);
    var ty = cy - (cy - v.ty) * (k / v.k);
    if (k === 1) { tx = 0; ty = 0; }
    v.k = k; v.tx = tx; v.ty = ty;
    applyView();
  }

  function zoom(delta) { zoomAt(delta > 0 ? 1.45 : 1 / 1.45, W / 2, H / 2); }

  function reset() {
    if (!cur) return;
    cur.view.k = 1; cur.view.tx = 0; cur.view.ty = 0;
    applyView();
  }

  // ---------------------------------------------------------------- 标签
  var OFFSETS = [
    [0, 0], [0, -19], [0, 19], [24, 0], [-24, 0],
    [24, -19], [-24, -19], [24, 19], [-24, 19],
    [13, -32], [-13, -32], [13, 32], [-13, 32],
    [0, -40], [0, 40], [37, -38], [-37, -38], [37, 38], [-37, 38],
    [48, 0], [-48, 0], [0, -59], [0, 59],
    [60, -19], [-60, -19], [60, 19], [-60, 19], [0, -78], [0, 78]
  ];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // 给一组标签矩形挑互不重叠的偏移。items 的 x/y 只要都用同一坐标系即可
  // （全景坐标、或按 k 放大后的坐标都行，碰撞只看相对距离）。
  // 所有候选都放不下时宁可回到 [0,0] 贴住本国形心，也不把数字甩到邻国上。
  function avoidOverlap(items) {
    var placed = [];
    return items.map(function (it) {
      var chosen = null;
      for (var i = 0; i < OFFSETS.length; i++) {
        var ox = OFFSETS[i][0], oy = OFFSETS[i][1];
        var x = it.x + ox - it.w / 2, y = it.y + oy - it.h / 2;
        var hit = false;
        for (var j = 0; j < placed.length; j++) {
          var p = placed[j];
          if (x < p.x + p.w + 2 && x + it.w + 2 > p.x && y < p.y + p.h + 2 && y + it.h + 2 > p.y) { hit = true; break; }
        }
        if (!hit) { chosen = [ox, oy]; placed.push({ x: x, y: y, w: it.w, h: it.h }); break; }
      }
      if (!chosen) {
        chosen = [0, 0];
        placed.push({ x: it.x - it.w / 2, y: it.y - it.h / 2, w: it.w, h: it.h });
      }
      return chosen;
    });
  }

  function placeLabels(marks) {
    var items = marks.map(function (m) {
      var txt = String(m.count);
      return { m: m, x: m.x, y: m.y, w: 11 + txt.length * 7.2, h: 16 };
    });
    var offs = avoidOverlap(items);
    return items.map(function (it, i) {
      return { m: it.m, w: it.w, h: it.h, ox: offs[i][0], oy: offs[i][1] };
    });
  }

  // 避让偏移必须随倍率重算：全景（k=1）里为了让巴尔干、中欧这些密集小国的数字
  // 不互相压住，标签会被推到几十单位外；放大后形心间距被拉成 k 倍，这些固定偏移
  // 反而把数字推到邻国（塞尔维亚 / 波黑 / 匈牙利 / 斯洛伐克 / 摩尔多瓦 / 阿尔巴尼亚）。
  // 按当前倍率重新跑一次避让：k 大时绝大多数标签取 [0,0]，精确落在自己国家的形心上。
  // 只在 k 变化时重算；平移只改 tx/ty，标签间相对距离不变，沿用缓存的偏移即可。
  function relayoutLabels(k) {
    if (!cur || !cur.labSpecs) return;
    if (cur.layoutK === k) return;
    cur.layoutK = k;
    var items = cur.labSpecs.map(function (L) {
      return { x: L.m.x * k, y: L.m.y * k, w: L.w, h: L.h };
    });
    cur.labOff = avoidOverlap(items);
  }

  // ---------------------------------------------------------------- 渲染
  function render(host, stats, opts) {
    opts = opts || {};
    if (!host) return;
    if (!geo) {
      host.innerHTML = '<div class="wmap-boot">' + (loadErr
        ? '<div class="callout danger">地图底图加载失败：' + esc(loadErr) + '</div>' +
          '<div class="hint">右侧国家排行仍可用，点击国家可查看客户；点「重试」重新加载底图。</div>'
        : '<div class="hint">正在加载世界地图底图…</div>') + '</div>';
      if (!loadErr && !loading) {
        load().then(function () { render(host, stats, opts); if (opts.onReady) opts.onReady(); })
          .catch(function () { render(host, stats, opts); });
      }
      return;
    }

    var byM49 = {};
    (stats || []).forEach(function (s) { if (s.m49) byM49[String(s.m49)] = s; });
    var max = 1;
    (stats || []).forEach(function (s) { if (Number(s.count) > max) max = Number(s.count); });

    var parts = [];
    var marks = [];
    geo.forEach(function (g) {
      var s = byM49[g.id];
      var d = pathOf(g);
      if (!d) return;
      if (s) {
        var newN = Number(s.count) || 0;      // 待开发客户数（蓝色热力只按这个算）
        var fixedN = Number(s.fixed) || 0;    // 已开发固定客户数（橙色斜纹）
        var tip = s.zh + ' · ' + newN + '家' + (fixedN ? ' · 参展 ' + fixedN + '家' : '');
        if (newN > 0) {
          var t = Math.log(newN + 1) / Math.log(max + 1);
          var op = (0.30 + t * 0.60).toFixed(3);
          // 深浅必须走 style：样式表里的 .wm-c{fill:…} 优先级高于表现属性 fill="…"，
          // 写在属性上会被整片灰盖掉，颜色深浅就没了
          parts.push('<path class="wm-c wm-hit' + (opts.selected === s.code ? ' sel' : '') +
            '" d="' + d + '" style="fill:rgba(47,111,237,' + op + ')" data-action="map-pick" data-code="' +
            esc(s.code) + '"><title>' + esc(tip) + '</title></path>');
        } else {
          // 纯固定客户的国家：给一层很淡的橙色底，避免只剩斜纹、不好点也不好认
          parts.push('<path class="wm-c wm-hit" style="fill:rgba(242,140,46,.10)" d="' + d +
            '" data-action="map-pick" data-code="' + esc(s.code) + '"><title>' + esc(tip) + '</title></path>');
        }
        // 固定客户：橙色斜纹覆盖层。混合国家叠在蓝色待开发底色上；纯固定国家就是斜纹 + 淡橙底
        if (fixedN > 0) {
          parts.push('<path class="wm-c wm-fixed wm-hit' + (opts.selected === s.code ? ' sel' : '') +
            '" d="' + d + '" data-action="map-pick" data-code="' + esc(s.code) +
            '"><title>' + esc(tip + ' · 斜纹＝参展客户') + '</title></path>');
        }
        var c = centroid(g, s);
        if (c) {
          marks.push({ x: c[0], y: c[1], count: newN || fixedN, newCount: newN, fixed: fixedN,
                       mixed: newN > 0 && fixedN > 0, code: s.code, zh: s.zh });
        }
      } else {
        parts.push('<path class="wm-c" d="' + d + '"><title>' + esc(g.name) + '</title></path>');
      }
    });

    // 底图没有几何的地区：用经纬度中心画圆点 + 数字（可点选、随缩放平移）
    Object.keys(POINT_AREAS).forEach(function (m49) {
      var s = byM49[m49];
      if (!s) return;
      var newN = Number(s.count) || 0;
      var fixedN = Number(s.fixed) || 0;
      if (!newN && !fixedN) return;
      var pos = POINT_AREAS[m49];
      var x = px(pos.lon), y = py(pos.lat);
      var r = 3 + Math.min(4, Math.sqrt(newN + fixedN));
      var fill = newN > 0 ? 'rgba(47,111,237,.85)' : 'rgba(242,140,46,.9)';
      parts.push('<circle class="wm-c wm-point' + (opts.selected === s.code ? ' sel' : '') +
        '" cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="' + r.toFixed(1) +
        '" data-r="' + r.toFixed(1) + '" vector-effect="non-scaling-stroke"' +
        ' style="fill:' + fill + '" data-action="map-pick" data-code="' + esc(s.code) +
        '"><title>' + esc(s.zh + ' · ' + (newN + fixedN) + '家' +
          '（底图无独立区域，以圆点标注）') + '</title></circle>');
      marks.push({ x: x, y: y, count: newN || fixedN, newCount: newN, fixed: fixedN,
                   mixed: newN > 0 && fixedN > 0, code: s.code, zh: s.zh });
    });

    marks.sort(function (a, b) { return b.count - a.count; });
    var specs = placeLabels(marks);
    // data-mx/my/ox/oy 只记录全景初始布局，运行时位置由 applyView 按当前倍率重算覆盖
    var labs = specs.map(function (L) {
      var m = L.m;
      // 数字优先显示待开发数（蓝色口径）；纯固定客户显示固定数，并用橙色/混合描边区分
      var cls = 'wm-lab' + (opts.selected === m.code ? ' sel' : '') +
        (m.mixed ? ' wm-lab-mixed' : '') + (m.newCount ? '' : ' wm-lab-fixed');
      return '<g class="' + cls + '" data-mx="' + L.m.x.toFixed(1) +
        '" data-my="' + L.m.y.toFixed(1) + '" data-ox="' + L.ox + '" data-oy="' + L.oy +
        '" data-action="map-pick" data-code="' + esc(L.m.code) + '">' +
        '<rect x="' + (-L.w / 2).toFixed(1) + '" y="' + (-L.h / 2).toFixed(1) + '" width="' + L.w.toFixed(1) +
        '" height="' + L.h + '" rx="' + (L.h / 2) + '"></rect>' +
        '<text x="0" y="3.9">' + m.count + '</text>' +
        '<title>' + esc(m.zh + ' · ' + m.count + '家') + '</title></g>';
    }).join('');

    host.innerHTML =
      '<svg class="wm-svg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet" role="img" aria-label="客户分布世界地图">' +
      '<defs><clipPath id="wm-clip" clipPathUnits="userSpaceOnUse">' +
        '<rect x="0" y="0" width="' + W + '" height="' + H + '"/></clipPath>' +
        // 固定客户斜纹：45° 橙色条纹 + 极淡橙底，叠在蓝色待开发底色上
        '<pattern id="wm-fixed-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">' +
        '<rect width="7" height="7" fill="rgba(242,140,46,.16)"></rect>' +
        '<line x1="0" y1="0" x2="0" y2="7" stroke="rgba(242,140,46,.85)" stroke-width="2.2"></line>' +
        '</pattern></defs>' +
      '<rect x="0" y="0" width="' + W + '" height="' + H + '" fill="transparent"/>' +
      // 视野外的东西（北极圈以上、南极、挪出画布的跨接缝碎片）统一在这里裁掉，
      // 缩放平移也不会再露出来
      '<g clip-path="url(#wm-clip)">' +
        '<g class="wm-root">' + parts.join('') + '</g>' +
        '<g class="wm-labels">' + labs + '</g>' +
      '</g>' +
      '</svg>';

    var svg = host.querySelector('svg');
    var labelsEl = svg.querySelector('.wm-labels');
    if (cur && cur.svg && cur.svg !== svg) unbindPan();
    cur = {
      host: host, svg: svg,
      root: svg.querySelector('.wm-root'),
      labels: labelsEl,
      labSpecs: specs,
      labEls: labelsEl ? labelsEl.querySelectorAll('.wm-lab') : [],
      points: svg.querySelectorAll('.wm-point'),
      view: opts.view || { k: 1, tx: 0, ty: 0 }
    };
    fitViewport();
    watchResize(host);
    applyView();
    bindPan(svg);
  }

  // meet 等比适配会在容器上下/左右留空白带。把 viewBox 按容器实际宽高比
  // 动态扩展（扩展区域是同色洋面），地图铺满整个组件且不变形、不裁切。
  function fitViewport() {
    if (!cur || !cur.svg || !cur.host) return;
    var cw = cur.host.clientWidth, ch = cur.host.clientHeight;
    if (!cw || !ch) return;
    var aspect = cw / ch, base = W / H;
    var vw, vh, vx, vy;
    if (aspect > base) { vw = H * aspect; vh = H; vx = (W - vw) / 2; vy = 0; }
    else { vw = W; vh = W / aspect; vx = 0; vy = (H - vh) / 2; }
    cur.svg.setAttribute('viewBox',
      vx.toFixed(2) + ' ' + vy.toFixed(2) + ' ' + vw.toFixed(2) + ' ' + vh.toFixed(2));
  }
  var resizeObs = null;
  function watchResize(host) {
    if (resizeObs || typeof ResizeObserver !== 'function') return;
    resizeObs = new ResizeObserver(function () { fitViewport(); });
    resizeObs.observe(host);
  }

  // ---------------------------------------------------------------- 拖拽 / 缩放
  // 阈值用**屏幕像素**（不是 viewBox 单位）：手抖 1~2px 不能算拖拽，
  // 否则「点国家」会被当成平移，click 被吞掉。
  var DRAG_PX = 6;
  var panHooks = null;

  function unbindPan() {
    if (!panHooks) return;
    window.removeEventListener('mousemove', panHooks.move);
    window.removeEventListener('mouseup', panHooks.up);
    panHooks = null;
  }

  function bindPan(svg) {
    unbindPan();                       // 每次重绘都换新 SVG：旧 window 监听必须摘掉，否则越积越多
    var down = null, moved = false, suppressed = false;

    function toView(evt) {
      // SVG 以 preserveAspectRatio=meet 适配非等比容器时会留边，
      // 不能按整个 bounding box 线性换算；用屏幕 CTM 反映真实 viewBox 变换。
      try {
        var ctm = svg.getScreenCTM();
        if (ctm && ctm.a && ctm.d) {
          var pt = svg.createSVGPoint();
          pt.x = evt.clientX;
          pt.y = evt.clientY;
          var p = pt.matrixTransform(ctm.inverse());
          return { x: p.x, y: p.y, s: 1 / Math.abs(ctm.a) };
        }
      } catch (e) { /* 回退到包围盒换算 */ }
      var r = svg.getBoundingClientRect();
      var s = r.width ? W / r.width : 1;
      return { x: (evt.clientX - r.left) * s, y: (evt.clientY - r.top) * s, s: s };
    }

    svg.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      down = { cx: e.clientX, cy: e.clientY, tx: cur.view.tx, ty: cur.view.ty };
      moved = false;
      svg.classList.add('grabbing');
    });

    var move = function (e) {
      if (!down) return;
      var pdx = e.clientX - down.cx, pdy = e.clientY - down.cy;
      if (!moved && Math.sqrt(pdx * pdx + pdy * pdy) < DRAG_PX) return;   // 还在「抖动」范围，不算拖
      moved = true;
      var p = toView(e);
      cur.view.tx = down.tx + pdx * p.s;
      cur.view.ty = down.ty + pdy * p.s;
      applyView();
      e.preventDefault();
    };

    var up = function (e) {
      if (!down) return;
      var pdx = e.clientX - down.cx, pdy = e.clientY - down.cy;
      var really = moved || Math.sqrt(pdx * pdx + pdy * pdy) >= DRAG_PX;
      down = null; moved = false;
      svg.classList.remove('grabbing');
      if (really) {                    // 只有真拖拽才吞掉紧随其后的 click
        suppressed = true;
        setTimeout(function () { suppressed = false; }, 300);
      }
    };

    panHooks = { move: move, up: up };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);

    svg.addEventListener('click', function (e) {
      if (!suppressed) return;
      e.stopPropagation();
      e.preventDefault();
      suppressed = false;
    }, true);

    svg.addEventListener('wheel', function (e) {
      if (!e.ctrlKey && !e.metaKey) return;   // 只有 Ctrl/⌘ + 滚轮才缩放，别抢页面滚动
      e.preventDefault();
      var p = toView(e);
      zoomAt(e.deltaY < 0 ? 1.2 : 1 / 1.2, p.x, p.y);
    }, { passive: false });
  }

  window.WorldMap = {
    render: render,
    zoom: zoom,
    reset: reset,
    view: function () { return cur ? cur.view : { k: 1, tx: 0, ty: 0 }; },
    status: function () { return { loaded: !!geo, loading: !!loading, error: loadErr }; }
  };
})();
