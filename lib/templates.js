/**
 * 内置报告模板套件：每套含 Markdown / HTML / Word 三种格式。
 * 版式走正式交付口径：白底、细线、克制配色，不用渐变装饰与英文标语。
 * 变量清单见 report.js 的 TEMPLATE_VARIABLES；正文由 report.js 统一生成。
 */

const CLASSIC_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{title}}</title>
<style>
  :root { color-scheme: light; --ink:#1a202c; --muted:#667085; --line:#dfe4ea; --navy:#123a63; }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin:0; background:#f6f7f9; color:var(--ink); font:15px/1.7 "PingFang SC","Microsoft YaHei",system-ui,sans-serif; }
  main { max-width:900px; margin:0 auto; padding:40px 28px 64px; }
  .cover { background:#fff; border:1px solid var(--line); border-radius:10px; padding:26px 30px; display:flex; gap:28px; align-items:center; justify-content:space-between; flex-wrap:wrap; }
  .cover h1 { margin:0 0 6px; font-size:23px; color:var(--navy); }
  .cover .meta { color:var(--muted); font-size:13px; }
  .score { display:flex; align-items:center; gap:14px; }
  .score b { font-size:42px; line-height:1; color:var(--navy); }
  .score span { display:block; font-size:12px; color:var(--muted); }
  .pill { display:inline-block; padding:2px 9px; border:1px solid var(--line); border-radius:4px; font-size:12px; color:var(--ink); background:#fff; }
  h2 { font-size:17px; margin:32px 0 14px; color:var(--navy); border-bottom:1px solid var(--line); padding-bottom:7px; }
  table { width:100%; border-collapse:collapse; background:#fff; border:1px solid var(--line); border-radius:8px; overflow:hidden; }
  th, td { text-align:left; padding:9px 12px; border-bottom:1px solid var(--line); font-size:13.5px; vertical-align:top; }
  thead th { background:#f7f9fb; font-weight:600; color:var(--ink); }
  tr:last-child td, tr:last-child th { border-bottom:0; }
  .num { text-align:right; font-variant-numeric:tabular-nums; }
  .kv th { width:34%; color:var(--muted); font-weight:500; }
  .chapter { margin-bottom:18px; }
  .chapter h3 { font-size:14px; margin:18px 0 8px; color:var(--navy); font-weight:600; }
  .finding { background:#fff; border:1px solid var(--line); border-radius:8px; padding:15px 17px; margin-bottom:11px; }
  .finding header { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
  .finding h3 { margin:0; font-size:14.5px; }
  .badge { font-size:11.5px; font-weight:600; color:var(--c); background:#fff; border:1px solid var(--c); padding:1px 8px; border-radius:4px; }
  .rule { margin-left:auto; font-size:11.5px; color:var(--muted); font-family:ui-monospace,Menlo,monospace; }
  .finding p { margin:8px 0 0; font-size:13.5px; }
  .evidence { color:var(--muted); font-family:ui-monospace,Menlo,monospace; font-size:12px; background:#f8f9fb; border-left:2px solid var(--line); border-radius:0 6px 6px 0; padding:8px 10px; white-space:pre-wrap; }
  .advice strong { color:var(--navy); }
  pre { margin:10px 0 0; background:#f7f8fa; color:#243044; border:1px solid var(--line); border-radius:7px; padding:12px 14px; overflow:auto; }
  code { font:12.5px/1.65 ui-monospace,SFMono-Regular,Menlo,monospace; }
  .note { color:var(--muted); font-size:12.5px; }
  @media print { body { background:#fff; } main { padding:0; max-width:none; } .finding, table, .cover { break-inside:avoid; } }
</style>
</head>
<body>
<main>
{{content}}
</main>
</body>
</html>
`

const CLASSIC_MD = `# 数据库巡检报告 · {{name}}

> 实例：{{host}} · {{typeLabel}} {{version}}
> 巡检时间：{{time}} · 耗时 {{duration}}{{demo}}

{{content}}

---

{{footer}}
`

const ENTERPRISE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{title}}</title>
<style>
  @page { size: A4; margin: 18mm 16mm 18mm; }
  :root { color-scheme: light; --ink:#1f2937; --muted:#6b7686; --line:#d6dde6; --navy:#123a63; --head:#f5f7fa; }
  * { box-sizing:border-box; }
  html { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
  body { margin:0; background:#f2f4f7; color:var(--ink); font:14px/1.75 "PingFang SC","Microsoft YaHei",system-ui,sans-serif; }
  .sheet { max-width:820px; margin:0 auto; background:#fff; border-top:4px solid var(--navy); }
  .mast { display:flex; justify-content:space-between; gap:16px; padding:18px 40px 0; font-size:11px; color:var(--muted); }
  main { padding:0 40px 26px; }
  .cover { display:block; margin:0; padding:74px 0 60px; border:0; border-bottom:1px solid var(--line); border-radius:0; background:#fff; color:var(--ink); text-align:center; break-after:page; page-break-after:always; }
  .cover h1 { margin:0 0 10px; font-size:30px; font-weight:600; letter-spacing:4px; color:var(--navy); }
  .cover .meta { font-size:13px; color:var(--muted); margin-top:5px; }
  .cover .score { margin-top:38px; display:block; }
  .cover .score b { font-size:42px; line-height:1; color:var(--navy); font-weight:600; }
  .cover .score > div { display:inline-block; margin-left:12px; text-align:left; vertical-align:middle; }
  .cover .score span { display:block; font-size:12px; color:var(--muted); }
  .cover .pill { display:inline-block; margin-top:7px; padding:2px 11px; border:1px solid var(--line); border-radius:3px; font-size:12px; color:var(--ink); background:#fff; }
  .cover::after { content:"内部资料 · 请勿外传"; display:block; margin-top:76px; font-size:11px; letter-spacing:2px; color:var(--muted); }
  h2 { font-size:16px; margin:30px 0 13px; padding-bottom:7px; border-bottom:1px solid var(--line); color:var(--navy); font-weight:600; }
  table { width:100%; border-collapse:collapse; background:#fff; border:1px solid var(--line); border-radius:5px; overflow:hidden; }
  th, td { text-align:left; padding:9px 12px; border-bottom:1px solid var(--line); font-size:13px; vertical-align:top; }
  thead th { background:var(--head); color:var(--ink); font-weight:600; }
  tbody tr:nth-child(even) td { background:#fafbfc; }
  tr:last-child td, tr:last-child th { border-bottom:0; }
  .num { text-align:right; font-variant-numeric:tabular-nums; }
  .kv th { width:34%; color:var(--muted); font-weight:500; background:var(--head); }
  .chapter { margin-bottom:16px; }
  .chapter h3 { font-size:13.5px; margin:17px 0 8px; color:var(--navy); font-weight:600; }
  .finding { background:#fff; border:1px solid var(--line); border-radius:5px; padding:14px 16px; margin-bottom:11px; break-inside:avoid; }
  .finding header { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
  .finding h3 { margin:0; font-size:14px; color:var(--ink); }
  .badge { font-size:11px; font-weight:600; color:var(--c); background:#fff; border:1px solid var(--c); padding:1px 8px; border-radius:4px; }
  .rule { margin-left:auto; font-size:11px; color:var(--muted); font-family:ui-monospace,Menlo,monospace; }
  .finding p { margin:7px 0 0; font-size:13px; }
  .evidence { color:#475569; font-family:ui-monospace,Menlo,monospace; font-size:11.5px; background:#f8f9fb; border-left:2px solid var(--line); padding:8px 11px; white-space:pre-wrap; }
  .advice strong { color:var(--navy); }
  pre { margin:10px 0 0; background:#f7f8fa; color:#243044; border:1px solid var(--line); border-radius:5px; padding:12px 14px; overflow:auto; }
  code { font:12px/1.65 ui-monospace,SFMono-Regular,Menlo,monospace; }
  .note { color:var(--muted); font-size:12px; }
  .signoff { margin-top:34px; break-inside:avoid; }
  .signoff th { width:18%; background:var(--head); color:var(--muted); font-weight:500; }
  .signoff td { height:38px; }
  .foot { position:fixed; bottom:0; left:0; right:0; padding:6px 16mm; background:#fff; border-top:1px solid var(--line); text-align:center; font-size:9.5px; color:var(--muted); }
  @media print { body { background:#fff; } .sheet { max-width:none; } }
</style>
</head>
<body>
<div class="sheet">
  <header class="mast"><span>报告编号 DBCHECK-{{time}}</span><span>{{name}} · {{typeLabel}}</span></header>
  <main>
{{content}}
    <section class="signoff">
      <h2>签署确认</h2>
      <table><tbody>
        <tr><th>巡检执行人</th><td></td><th>复核人</th><td></td></tr>
        <tr><th>客户确认</th><td></td><th>确认日期</th><td></td></tr>
      </tbody></table>
    </section>
  </main>
</div>
<div class="foot">{{footer}}</div>
</body>
</html>
`

const ENTERPRISE_MD = `# {{title}}

> 报告编号：DBCHECK-{{time}}
> 巡检对象：{{name}} · {{host}} · {{typeLabel}} {{version}}
> 巡检时间：{{time}} · 耗时 {{duration}}{{demo}}

{{content}}

---

## 签署确认

| 巡检执行人 | 复核人 | 客户确认 | 日期 |
| --- | --- | --- | --- |
|  |  |  |  |

{{footer}}
`

const EXECUTIVE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{title}}</title>
<style>
  @page { size: A4; margin: 16mm 15mm; }
  :root { color-scheme: light; --ink:#1f2937; --muted:#6b7686; --line:#d9e0e8; --navy:#123a63; --head:#f6f8fa; }
  * { box-sizing:border-box; }
  html { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
  body { margin:0 auto; max-width:840px; padding:28px 30px 52px; background:#fff; color:var(--ink); font:13.5px/1.7 "PingFang SC","Microsoft YaHei",system-ui,sans-serif; }
  .cover { display:block; margin:0 0 20px; padding:0 0 18px; border:0; border-bottom:2px solid var(--navy); border-radius:0; background:#fff; color:var(--ink); }
  .cover h1 { margin:0 0 6px; font-size:24px; font-weight:600; color:var(--navy); }
  .cover .meta { font-size:12.5px; color:var(--muted); margin-top:3px; }
  .cover .score { display:flex; align-items:baseline; gap:10px; margin-top:14px; }
  .cover .score b { font-size:32px; line-height:1; color:var(--navy); font-weight:600; }
  .cover .score span { font-size:12px; color:var(--muted); }
  .cover .pill { padding:2px 9px; border:1px solid var(--line); border-radius:3px; font-size:12px; color:var(--ink); background:#fff; }
  h2 { font-size:15px; margin:26px 0 11px; padding-bottom:6px; border-bottom:1px solid var(--line); color:var(--navy); }
  table { width:100%; border-collapse:collapse; border:1px solid var(--line); border-radius:4px; overflow:hidden; }
  th, td { text-align:left; padding:7px 10px; border-bottom:1px solid var(--line); font-size:12.5px; vertical-align:top; }
  thead th { background:var(--head); font-weight:600; color:var(--ink); }
  tr:last-child td, tr:last-child th { border-bottom:0; }
  .num { text-align:right; font-variant-numeric:tabular-nums; }
  .kv th { width:34%; color:var(--muted); font-weight:500; background:var(--head); }
  .chapter { margin-bottom:12px; }
  .chapter h3 { font-size:13px; margin:14px 0 6px; color:var(--navy); }
  .finding { border:1px solid var(--line); border-radius:5px; padding:12px 14px; margin-bottom:9px; break-inside:avoid; }
  .finding header { display:flex; align-items:center; gap:9px; flex-wrap:wrap; }
  .finding h3 { margin:0; font-size:13.5px; }
  .badge { font-size:11px; font-weight:600; color:var(--c); background:#fff; border:1px solid var(--c); padding:1px 7px; border-radius:4px; }
  .rule { margin-left:auto; font-size:11px; color:var(--muted); font-family:ui-monospace,Menlo,monospace; }
  .finding p { margin:6px 0 0; font-size:12.5px; }
  .evidence { color:var(--muted); font-family:ui-monospace,Menlo,monospace; font-size:11px; background:#f8f9fb; border-left:2px solid var(--line); padding:7px 10px; white-space:pre-wrap; }
  .advice strong { color:var(--navy); }
  pre { margin:9px 0 0; background:#f7f8fa; color:#243044; border:1px solid var(--line); border-radius:5px; padding:10px 12px; overflow:auto; }
  code { font:11.5px/1.6 ui-monospace,Menlo,monospace; }
  .note { color:var(--muted); font-size:12px; }
  @media print { body { padding:0; max-width:none; } }
</style>
</head>
<body>
{{content}}
</body>
</html>
`

const EXECUTIVE_MD = `# {{title}}

> 健康评分：{{score}} / 100（{{grade}}）
> 风险分布：{{counts}}
> 结论：{{summary}}
> 巡检对象：{{name}} · {{host}} · {{time}}{{demo}}

{{content}}

---

{{footer}}
`

const MINIMAL_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{title}}</title>
<style>
  @page { size: A4; margin: 16mm 14mm; }
  :root { color-scheme: light; --ink:#1a1a1a; --muted:#666; --line:#ccc; }
  * { box-sizing:border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin:0 auto; max-width:820px; padding:32px 26px 48px; background:#fff; color:var(--ink); font:14px/1.65 "PingFang SC","Microsoft YaHei",system-ui,sans-serif; }
  .cover { border:0; border-bottom:2px solid var(--ink); border-radius:0; padding:0 0 14px; margin:0 0 22px; display:block; background:#fff; color:var(--ink); }
  .cover h1 { font-size:22px; margin:0 0 4px; }
  .cover .meta { font-size:12px; color:var(--muted); }
  .cover .score { margin-top:12px; display:flex; align-items:baseline; gap:10px; }
  .cover .score b { font-size:38px; line-height:1; }
  .cover .score span { font-size:11px; color:var(--muted); }
  .cover .pill { font-size:11px; border:1px solid var(--ink); border-radius:2px; padding:2px 7px; margin-left:6px; }
  h2 { font-size:15px; margin:26px 0 10px; border-bottom:1px solid var(--line); padding-bottom:5px; }
  table { width:100%; border-collapse:collapse; }
  th, td { text-align:left; padding:6px 8px; border:1px solid var(--line); font-size:12.5px; vertical-align:top; }
  thead th { background:#f4f4f4; font-weight:600; }
  .num { text-align:right; font-variant-numeric:tabular-nums; }
  .kv th { width:34%; background:#fafafa; color:var(--muted); font-weight:500; }
  .chapter { margin-bottom:12px; }
  .chapter h3 { font-size:13px; margin:14px 0 6px; }
  .finding { border:1px solid var(--line); border-radius:0; padding:12px 14px; margin-bottom:9px; break-inside:avoid; }
  .finding header { display:flex; align-items:center; gap:9px; flex-wrap:wrap; }
  .finding h3 { font-size:13.5px; margin:0; }
  .badge { font-size:10.5px; font-weight:600; color:var(--c); border:1px solid var(--c); padding:0 6px; border-radius:2px; }
  .rule { margin-left:auto; font-size:10.5px; color:var(--muted); font-family:ui-monospace,Menlo,monospace; }
  .finding p { font-size:12.5px; margin:6px 0 0; }
  .evidence { font-family:ui-monospace,Menlo,monospace; font-size:11px; color:var(--muted); background:#f7f7f7; padding:7px 9px; white-space:pre-wrap; }
  .advice strong { font-weight:700; }
  pre { margin:8px 0 0; background:#f7f7f7; color:#222; border:1px solid var(--line); padding:10px 12px; overflow:auto; }
  code { font:11.5px/1.6 ui-monospace,Menlo,monospace; }
  .note { font-size:11.5px; color:var(--muted); }
  @media print { body { padding:0; max-width:none; } }
</style>
</head>
<body>
{{content}}
</body>
</html>
`

const MINIMAL_MD = `# 数据库巡检 · {{name}}

{{host}} · {{typeLabel}} {{version}} · {{time}}{{demo}}

{{content}}

{{footer}}
`

const ARCHIVE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{title}}</title>
<style>
  @page { size: A4; margin: 20mm 18mm 18mm; }
  :root { color-scheme: light; --ink:#111827; --muted:#5b6472; --line:#b9c1cc; }
  * { box-sizing:border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin:0 auto; max-width:800px; padding:24px 28px 48px; background:#fff; color:var(--ink); font:14px/1.8 "PingFang SC","Microsoft YaHei",system-ui,sans-serif; }
  .cover { display:block; margin:0 0 26px; padding:0 0 20px; border:0; border-bottom:1px solid var(--ink); border-radius:0; background:#fff; color:var(--ink); text-align:center; }
  .cover h1 { margin:0 0 8px; font-size:24px; font-weight:600; letter-spacing:3px; }
  .cover .meta { font-size:12.5px; color:var(--muted); margin-top:4px; }
  .cover .score { margin-top:18px; display:block; }
  .cover .score b { font-size:30px; font-weight:600; }
  .cover .score span { font-size:12px; color:var(--muted); margin-left:8px; }
  .cover .pill { display:inline-block; margin-left:8px; padding:1px 9px; border:1px solid var(--line); font-size:12px; }
  h2 { font-size:15px; margin:26px 0 11px; font-weight:600; }
  table { width:100%; border-collapse:collapse; border:1px solid var(--line); }
  th, td { text-align:left; padding:7px 9px; border:1px solid var(--line); font-size:12.5px; vertical-align:top; }
  thead th { font-weight:600; }
  .num { text-align:right; font-variant-numeric:tabular-nums; }
  .kv th { width:34%; color:var(--muted); font-weight:500; }
  .chapter { margin-bottom:14px; }
  .chapter h3 { font-size:13px; margin:14px 0 6px; font-weight:600; }
  .finding { border:1px solid var(--line); padding:12px 14px; margin-bottom:10px; break-inside:avoid; }
  .finding header { display:flex; align-items:center; gap:9px; flex-wrap:wrap; }
  .finding h3 { margin:0; font-size:13.5px; }
  .badge { font-size:11px; font-weight:600; color:var(--ink); border:1px solid var(--line); padding:1px 7px; }
  .rule { margin-left:auto; font-size:11px; color:var(--muted); font-family:ui-monospace,Menlo,monospace; }
  .finding p { font-size:12.5px; margin:6px 0 0; }
  .evidence { font-family:ui-monospace,Menlo,monospace; font-size:11px; background:#f7f7f7; padding:7px 9px; white-space:pre-wrap; }
  .advice strong { font-weight:700; }
  pre { margin:8px 0 0; background:#f7f7f7; border:1px solid var(--line); padding:10px 12px; overflow:auto; }
  code { font:11.5px/1.6 ui-monospace,Menlo,monospace; }
  .note { font-size:12px; color:var(--muted); }
  @media print { body { padding:0; max-width:none; } }
</style>
</head>
<body>
{{content}}
</body>
</html>
`

const ARCHIVE_MD = `# 数据库巡检报告 · {{name}}

> 巡检对象：{{host}} · {{typeLabel}} {{version}}
> 巡检时间：{{time}} · 耗时 {{duration}}{{demo}}

{{content}}

---

{{footer}}
`

/** 内置预设：key 写进 state.templatePreset，切换时整组生效 */
export const TEMPLATE_PRESETS = [
  {
    key: 'classic',
    label: '经典清爽',
    desc: '日常巡检，轻排版',
    scene: '内部传阅 / 快速查看',
    tone: '#123a63',
    templates: { markdown: CLASSIC_MD, html: CLASSIC_HTML, word: CLASSIC_MD },
  },
  {
    key: 'enterprise',
    label: '企业交付',
    desc: '封面 + 签署栏',
    scene: '正式交付客户 / 存档',
    tone: '#123a63',
    recommended: true,
    templates: { markdown: ENTERPRISE_MD, html: ENTERPRISE_HTML, word: ENTERPRISE_MD },
  },
  {
    key: 'executive',
    label: '紧凑报告',
    desc: '字号紧凑，适合概览',
    scene: '汇报演示 / 领导审阅',
    tone: '#123a63',
    templates: { markdown: EXECUTIVE_MD, html: EXECUTIVE_HTML, word: EXECUTIVE_MD },
  },
  {
    key: 'minimal',
    label: '极简工单',
    desc: '黑白灰紧凑排版',
    scene: '工单附件 / 即时通讯',
    tone: '#4b5563',
    templates: { markdown: MINIMAL_MD, html: MINIMAL_HTML, word: MINIMAL_MD },
  },
  {
    key: 'archive',
    label: '公文存档',
    desc: '黑白细线，便于打印',
    scene: '打印归档 / 等保材料',
    tone: '#374151',
    templates: { markdown: ARCHIVE_MD, html: ARCHIVE_HTML, word: ARCHIVE_MD },
  },
]

/** 预设索引 */
export const PRESET_MAP = Object.fromEntries(TEMPLATE_PRESETS.map((preset) => [preset.key, preset]))

/** 默认预设 */
export const DEFAULT_PRESET_KEY = 'classic'

/** 旧 key 迁移：深色科技 → 公文存档 */
export const LEGACY_PRESET_KEYS = { dark: 'archive' }
