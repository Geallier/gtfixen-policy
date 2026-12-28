# 客户分布看板 · 多维表格插件

仿照 `D:\workspace-WB\开发信` 项目 `_portal` 客户看板（世界地图 + 国家聚合 + 覆盖率 + 明细）开发的
飞书多维表格**自定义插件**，用于展示同一 Base 内两张客户档案表的客户分布：

- `客户档案-官网`（tblc7K1IF6Mi1N9t）
- `客户档案-参展`（tblovJP5vrxEVAO1）

## 功能（按用户要求只保留「世界分布」模块）

- 世界地图热力（复用开发信项目 `worldmap.js` + Natural Earth 110m 底图，零外链）；
  悬停查看国家客户数，点击国家高亮选中，Ctrl/⌘+滚轮缩放（放大后显示数字标签）、拖拽平移。
- 全部 / 官网 / 参展 三个口径切换，地图按当前口径重新聚合。
- 未填写 / 未识别国家的记录数在工具栏单独列出，不静默丢弃。

## 数据路径与隐私

1. **在多维表格内（生产路径）**：通过官方 `@lark-base-open/js-sdk`（已本地 vendor，无 CDN）
   桥接实时读取两表，聚合全部在浏览器内完成。**不需要也不使用个人授权码**。
2. **本地开发预览**：`python scripts/fetch_snapshot.py` 用多维表格「个人授权码」(pt-)
   直连 `base-api.feishu.cn` 拉全量记录，生成 `data/live_cache.json` 后刷新页面。
   授权码读取顺序：`--token` > 环境变量 `FEISHU_PT` > 上级目录 `授权码.txt`。
3. 其余环境显示安装引导，不展示任何数据。

**发布物只含代码与地图资产，不含任何客户数据与凭据**：`data/` 已 gitignore，
授权码永不写入仓库。国家字段脏写法（Indonesia/印度尼西亚/Deutschland 等）由
`assets/countries.js` 归一为 ISO alpha-2 + UN M49，与底图几何对齐。

## 安装（在多维表格中添加自定义插件）

1. 打开包含上述两表的多维表格；
2. 右上方 `插件`（或 `… → 插件 / 扩展脚本`）打开插件面板；
3. `自定义插件` → 粘贴插件页面 URL → 添加；
4. 打开插件即实时出图。表名需与上面完全一致（按表名定位，不依赖 table id）。

## 目录

```
index.html / app.js / style.css   插件页面
assets/worldmap.js                世界地图组件（源自开发信 _portal，口径文案已改为客户分布）
assets/world-110m.json            Natural Earth 110m TopoJSON 底图
assets/countries.js               国家对照表（scripts/gen_countries.py 生成，勿手改）
vendor/js-sdk/                    @lark-base-open/js-sdk 1.0.2（本地化，无外链）
scripts/gen_countries.py          从开发信 customer_map.py 提取国家对照表
scripts/fetch_snapshot.py         开发期取数与核对（授权码仅本机使用）
data/                             本地预览缓存（gitignore，不发布）
```

## 开发核对口径

- 记录数、各维度计数以线上表为准（`fetch_snapshot.py` 输出即核对基准）。
- 地图按 UN M49 对齐；底图无独立几何的小地区（港、澳、新加坡等）以圆点标注。