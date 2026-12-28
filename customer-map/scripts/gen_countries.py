# -*- coding: utf-8 -*-
"""从开发信项目 customer_map.py 提取国家对照表，生成 assets/countries.js。

只读源文件里的 COUNTRY_ROWS / ALIASES / ZH_OVERRIDE / EN_OVERRIDE 字面量（ast 解析，
不 import 模块，避免带入 config/tzmap 等运行依赖）。生成物零依赖、挂 window.COUNTRIES。
用法：python scripts/gen_countries.py [customer_map.py 路径]
"""
import ast
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(r"D:\workspace-WB\开发信\_portal\customer_map.py")

text = SRC.read_text(encoding="utf-8")
tree = ast.parse(text)
lits = {}
for node in tree.body:
    if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
        name = node.targets[0].id
        if name in ("COUNTRY_ROWS", "ALIASES", "ZH_OVERRIDE", "EN_OVERRIDE"):
            lits[name] = ast.literal_eval(node.value)

rows = lits["COUNTRY_ROWS"]
aliases = lits["ALIASES"]
zh_ov = lits.get("ZH_OVERRIDE", {})
en_ov = lits.get("EN_OVERRIDE", {})

by_code = {}
for code, m49, zh, en in rows:
    by_code[code] = {"code": code, "m49": m49, "zh": zh_ov.get(code, zh), "en": en_ov.get(code, en)}

# 中文名/英文名本身也进别名表（Base 国家字段是中文单选）
for c in by_code.values():
    aliases.setdefault(c["zh"].lower(), c["code"])
    aliases.setdefault(c["en"].lower(), c["code"])
# 线上客户表实际出现、但 ISO 表与开发信别名都没收录的写法
aliases.setdefault("印度尼西亚", "ID")

out = ROOT / "assets" / "countries.js"
out.write_text(
    "/* 国家对照表：ISO 3166-1 alpha-2 ↔ UN M49 ↔ 中英文名。\n"
    " * 由 scripts/gen_countries.py 从开发信项目 _portal/customer_map.py 生成，勿手改。\n"
    " * normalize() 处理脏写法：\"Germany / 德国\"、\"Polska\"、大小写、全角空格。 */\n"
    "(function(){\n"
    "var BY_CODE=" + json.dumps(by_code, ensure_ascii=False) + ";\n"
    "var ALIASES=" + json.dumps(aliases, ensure_ascii=False) + ";\n"
    "var BY_M49={};Object.keys(BY_CODE).forEach(function(k){BY_M49[BY_CODE[k].m49]=k;});\n"
    "var SPLIT=/[\\/|·,;、()\\[\\]{}]+/;\n"
    "function norm(s){return String(s||'').toLowerCase().replace(/[.\\s\\u3000]+/g,' ').trim();}\n"
    "function lookup(s){s=norm(s);if(!s)return null;if(ALIASES[s])return BY_CODE[ALIASES[s]];"
    "if(/^[a-z]{2}$/.test(s)&&BY_CODE[s.toUpperCase()])return BY_CODE[s.toUpperCase()];return null;}\n"
    "function normalize(raw){var hit=lookup(raw);if(hit)return hit;"
    "var parts=String(raw||'').split(SPLIT);for(var i=0;i<parts.length;i++){hit=lookup(parts[i]);if(hit)return hit;}"
    "return null;}\n"
    "window.COUNTRIES={byCode:BY_CODE,byM49:BY_M49,aliases:ALIASES,normalize:normalize};\n"
    "})();\n",
    encoding="utf-8",
)
print("已生成", out, "国家数", len(by_code), "别名数", len(aliases))