# -*- coding: utf-8 -*-
"""开发期取数与核对：用多维表格「个人授权码」(pt-) 直连 base-api.feishu.cn，
拉取两张客户档案表全量记录，生成本地预览缓存 data/live_cache.json（已 gitignore，不发布）。

授权码读取顺序：--token 参数 > 环境变量 FEISHU_PT > 上级目录 授权码.txt。
授权码只用于本机取数，绝不写入任何会发布的文件。

用法：python scripts/fetch_snapshot.py [--app-token XXX] [--token pt-xxx]
"""
import argparse
import json
import sys
import time
import urllib.parse
import urllib.request
from collections import Counter
from datetime import datetime, timezone, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
API = "https://base-api.feishu.cn/open-apis/bitable/v1"
DEFAULT_APP = "K0KbbmOIrasYwhsDB0nc2Mq7nnc"
TABLES = [("web", "客户档案-官网", "tblc7K1IF6Mi1N9t"),
          ("cz", "客户档案-参展", "tblovJP5vrxEVAO1")]
# 页面统一记录模型所需字段（两表字段名一致）
WANT = ["公司名称", "国家/地区", "客户状态", "来源渠道", "行业大类", "客户等级",
        "市场区域", "邮箱状态", "邮箱", "电话", "官网", "来源展会"]
KEYS = ["company", "country", "status", "channel", "industry", "grade",
        "region", "emailStatus", "email", "phone", "website", "expo"]


def cell_text(v):
    """把 Base API 单元格值压成纯文本（文本段数组 / 单选对象 / 公式等）。"""
    if v is None:
        return ""
    if isinstance(v, str):
        return v.strip()
    if isinstance(v, (int, float, bool)):
        return str(v)
    if isinstance(v, dict):
        for k in ("text", "name", "value"):
            if k in v:
                return cell_text(v[k])
        return ""
    if isinstance(v, list):
        return "".join(cell_text(x) for x in v).strip()
    return ""


def get(url, token):
    req = urllib.request.Request(url, headers={"Authorization": "Bearer " + token})
    with urllib.request.urlopen(req, timeout=60) as r:
        body = json.load(r)
    if body.get("code") != 0:
        raise SystemExit("API 错误 %s: %s" % (body.get("code"), body.get("msg")))
    return body["data"]


def fetch_table(app, table_id, token):
    items, page_token = [], ""
    while True:
        url = "%s/apps/%s/tables/%s/records?page_size=500" % (API, app, table_id)
        if page_token:
            url += "&page_token=" + urllib.parse.quote(page_token)
        data = get(url, token)
        items.extend(data.get("items") or [])
        if not data.get("has_more"):
            break
        page_token = data.get("page_token") or ""
        if not page_token:
            break
        time.sleep(0.2)
    return items


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--app-token", default=DEFAULT_APP)
    ap.add_argument("--token", default=None)
    args = ap.parse_args()
    token = args.token
    if not token:
        import os
        token = os.environ.get("FEISHU_PT", "")
    if not token:
        f = ROOT.parent / "授权码.txt"
        if f.exists():
            token = f.read_text(encoding="utf-8").strip().splitlines()[0].strip()
    if not token:
        raise SystemExit("缺少授权码：--token / 环境变量 FEISHU_PT / 上级目录 授权码.txt")

    out = {"generated_at": datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds"),
           "app_token": args.app_token, "mode": "preview", "tables": []}
    for key, name, tid in TABLES:
        raw = fetch_table(args.app_token, tid, token)
        recs = []
        for it in raw:
            f = it.get("fields") or {}
            rec = {k: cell_text(f.get(want)) for k, want in zip(KEYS, WANT)}
            rec["id"] = it.get("record_id") or it.get("id") or ""
            recs.append(rec)
        out["tables"].append({"key": key, "name": name, "table_id": tid,
                              "total": len(recs), "records": recs})
        print("== %s (%s)：%d 条" % (name, tid, len(recs)))
        for dim in ("country", "status", "channel", "grade", "industry", "region", "emailStatus"):
            c = Counter(r[dim] or "（空）" for r in recs)
            top = ", ".join("%s=%d" % kv for kv in c.most_common(12))
            print("  %s: %s%s" % (dim, top, " …" if len(c) > 12 else ""))
        for dim in ("email", "phone", "website"):
            print("  有%s: %d" % (dim, sum(1 for r in recs if r[dim])))

    dst = ROOT / "data" / "live_cache.json"
    dst.parent.mkdir(exist_ok=True)
    dst.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    print("已写入本地预览缓存:", dst)


if __name__ == "__main__":
    main()