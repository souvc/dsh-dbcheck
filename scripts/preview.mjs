/**
 * 生成离线预览页：把面板挂在 jsdom 里渲染，导出成独立 HTML，再用本机 Chrome/Edge 截图。
 * 产物都在 .preview/ 下，不参与打包。
 * 用法：node scripts/preview.mjs [--no-shot]
 */
import { createRequire } from 'node:module'
import { writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, '.preview')

process.env.DSH_DBCHECK_DIR = join(outDir, 'state')

mkdirSync(outDir, { recursive: true })

const requireFrom = createRequire(join(root, 'package.json'))
const React = requireFrom('react')
const { renderToStaticMarkup } = requireFrom('react-dom/server')
const { createRoot } = requireFrom('react-dom/client')
const { JSDOM } = requireFrom('jsdom')

const { DEMO_SOURCES, demoContext } = await import('../lib/demo.js')
const { runInspection } = await import('../lib/engine.js')
const { ruleList, ruleStats } = await import('../lib/ruleconfig.js')
const { ENGINES } = await import('../lib/types.js')
const { reportHtml, PRESET_MAP } = await import('../lib/report.js')

const demo = DEMO_SOURCES[0]
const result = Object.assign(runInspection({ type: 'mysql', ctx: demoContext(demo.id), source: demo }), {
  // 预览页演示的是「已配置数据源 + 最近一次结果」的状态
  sourceId: 'src_demo_order',
  name: '订单中心 · 生产',
  demo: false,
})
const runSummary = {
  id: result.id,
  sourceId: result.sourceId,
  name: result.name,
  type: result.type,
  version: result.version,
  score: result.score,
  grade: result.grade,
  gradeLabel: result.gradeLabel,
  counts: result.counts,
  summary: result.summary,
  finishedAt: result.finishedAt,
  durationMs: result.durationMs,
  demo: true,
}

const meta = {
  version: '0.2.1',
  dataDir: '~/.dsh/dsh-dbcheck',
  stateSize: 40960,
  types: ENGINES.map((engine) => ({ key: engine.key, label: engine.label, defaultPort: engine.defaultPort })),
  typeCount: ENGINES.length,
  drivers: { mysql: true, pg: true, sqlite: true, clickhouse: true, redis: true, oracledb: true, mssql: true, mongodb: true, dmdb: true, ibm_db: false },
  demos: DEMO_SOURCES,
  families: [
    { key: 'mysql', label: 'MySQL 协议族', ruleCount: 36 },
    { key: 'postgres', label: 'PostgreSQL 协议族', ruleCount: 27 },
    { key: 'sqlite', label: 'SQLite', ruleCount: 7 },
    { key: 'clickhouse', label: 'ClickHouse', ruleCount: 14 },
    { key: 'redis', label: 'Redis', ruleCount: 20 },
    { key: 'oracle', label: 'Oracle', ruleCount: 11 },
    { key: 'sqlserver', label: 'SQL Server', ruleCount: 11 },
    { key: 'mongodb', label: 'MongoDB', ruleCount: 10 },
    { key: 'dm', label: '达梦 DM8', ruleCount: 11 },
    { key: 'db2', label: 'IBM Db2', ruleCount: 10 },
  ],
  ruleCounts: [],
  totalRules: 157,
}

const sources = [
  {
    id: 'src_demo_order',
    name: '订单中心 · 生产',
    type: 'mysql',
    host: '10.20.8.31',
    port: 3306,
    user: 'readonly',
    database: 'order_center',
    ssl: false,
    note: '核心交易库，负责人：张工',
    passwordSet: true,
    lastRunAt: Date.now() - 3600_000,
    lastScore: 65,
    lastGrade: '一般',
  },
  {
    id: 'src_demo_analytics',
    name: '分析库 · 只读副本',
    type: 'postgres',
    host: '10.20.8.44',
    port: 5432,
    user: 'bi_reader',
    database: 'analytics',
    ssl: true,
    note: 'BI 报表专用',
    passwordSet: true,
    lastRunAt: Date.now() - 86400_000,
    lastScore: 82,
    lastGrade: '良好',
  },
]

const routes = {
  'GET api/meta': () => meta,
  'GET api/sources': () => ({ sources }),
  'GET api/runs': () => ({ runs: [runSummary] }),
  'POST api/run': () => ({ result }),
  [`GET api/runs/${result.id}`]: () => ({ result }),
  'GET api/rules?type=mysql': () => ({ type: 'mysql', rules: [] }),
}

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
  runScripts: 'outside-only',
})

globalThis.window = dom.window
globalThis.document = dom.window.document
globalThis.HTMLElement = dom.window.HTMLElement
globalThis.Element = dom.window.Element
globalThis.Node = dom.window.Node
globalThis.getComputedStyle = dom.window.getComputedStyle

dom.window.fetch = async (url, init) => {
  const path = String(url).replace('http://localhost/dbcheck/', '')
  const method = (init?.method ?? 'GET').toUpperCase()
  const handler = routes[`${method} ${path}`]

  if (!handler) return { ok: false, status: 404, json: async () => ({ error: `no route ${method} ${path}` }) }

  return { ok: true, status: 200, json: async () => handler() }
}

let loaded = null

dom.window.__ModuleLoader__ = { load: (module) => { loaded = module } }
dom.window.eval(await readFile(join(root, 'client.js'), 'utf8'))

const client = loaded.factory((id) => (id === 'react' ? React : undefined))
const { Panel, Findings, Facts, Sources, Drawer, RulesView, TemplatesView, ScheduleView, JobDialog, SourceDialog, SettingsView } = client.__components
const CSS = client.__css

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 把一段 HTML 包成独立预览页
 * @param {string} title 标题
 * @param {string} content 内容
 * @param {{full?: boolean, dark?: boolean}} options 选项
 * @returns {string} HTML
 */
function page(title, content, options = {}) {
  const dark = options.dark
    ? `
    .preview-frame {
      --dsw-alias-bg-base: #15171a;
      --dsw-alias-bg-layer-1: #1b1e22;
      --dsw-alias-bg-layer-2: #22262b;
      --dsw-alias-border-l1: #2c3138;
      --dsw-alias-border-l2: #3a4048;
      --dsw-alias-label-primary: #e8eaed;
      --dsw-alias-label-secondary: #a2a8b3;
      --dsw-alias-brand-primary: #2bb3a3;
      --dsw-alias-state-error-primary: #ef6b6b;
      --dsw-alias-state-warn-primary: #e0a53c;
      --dsw-alias-state-success-primary: #45b98a;
      --dsw-alias-state-business-primary: #6aa6f5;
    }`
    : ''

  return `<!doctype html>
<html lang="zh-CN"${options.dark ? ' data-db-dark="1"' : ''}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  html, body { margin: 0; height: 100%; background: #eef1f4; font-family: "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; }
  body { padding: ${options.full ? '0' : '22px'}; box-sizing: border-box; }
  .preview-frame { height: ${options.full ? '100vh' : 'auto'}; border-radius: ${options.full ? '0' : '16px'}; overflow: hidden; box-shadow: ${options.full ? 'none' : '0 30px 80px -50px rgba(15,23,42,.6)'}; border: ${options.full ? '0' : '1px solid #dfe4ea'}; background: var(--dsw-alias-bg-base, #fff); }
  ${dark}
</style>
</head>
<body>
<div class="preview-frame">${content}</div>
</body>
</html>`
}

/**
 * 写预览页
 * @param {string} name 文件名
 * @param {string} title 标题
 * @param {string} content 内容
 * @param {object=} options 选项
 * @returns {string} 路径
 */
function write(name, title, content, options) {
  const file = join(outDir, `${name}.html`)

  writeFileSync(file, page(title, content, options), 'utf8')

  return file
}

/* ---- 1. 完整面板：总览 ---- */

const host = dom.window.document.createElement('div')

host.style.height = '100%'
dom.window.document.body.appendChild(host)

const reactRoot = createRoot(host)

dom.window.localStorage.setItem('dsh-dbcheck:active', 'src_demo_order')
reactRoot.render(React.createElement(Panel))
await wait(500)

const panelHtml = host.innerHTML
const overviewFile = write('overview', '数据库巡检 · 总览', `<div style="height:100%">${panelHtml}</div>`, { full: true })

/* ---- 2. 问题清单 / 数据源 / 详情（静态片段） ---- */

const partial = (inner) => `<div class="db-root" style="height:auto"><style>${CSS}</style><div style="padding:18px 20px;width:100%">${inner}</div></div>`

const findingsHtml = renderToStaticMarkup(React.createElement(Findings, {
  findings: result.findings,
  filters: { severity: 'all', dim: 'all', q: '' },
  onFilter: () => {},
  onOpen: () => {},
}))

const findingsFile = write('findings', '数据库巡检 · 问题清单', partial(findingsHtml))

const sourcesHtml = renderToStaticMarkup(React.createElement(Sources, {
  sources,
  demos: DEMO_SOURCES,
  drivers: { mysql: true, pg: true, sqlite: true },
  onAdd: () => {},
  onEdit: () => {},
  onRun: () => {},
  onTest: () => {},
  onDelete: () => {},
  testing: '',
  testResults: {},
}))

const sourcesFile = write('sources', '数据库巡检 · 数据源', partial(sourcesHtml))

const drawerHtml = renderToStaticMarkup(React.createElement(Drawer, {
  finding: result.findings[0],
  index: 0,
  total: result.findings.length,
  onClose: () => {},
  onStep: () => {},
  onCopy: () => {},
}))

const drawerFile = write('drawer', '数据库巡检 · 风险详情', `<div class="db-root" style="height:100vh"><style>${CSS}</style>${drawerHtml}</div>`, { full: true })
const darkFile = write('overview-dark', '数据库巡检 · 总览（深色）', `<div style="height:100%">${panelHtml}</div>`, { full: true, dark: true })

const rulesHtml = renderToStaticMarkup(React.createElement(RulesView, {
  type: 'mysql',
  product: 'tidb',
  families: meta.families,
  rules: ruleList('tidb'),
  stats: ruleStats('tidb'),
  onType: () => {},
  onProduct: () => {},
  onToggle: () => {},
  onSeverity: () => {},
  onReset: () => {},
}))

const rulesFile = write('rules', '数据库巡检 · 规则库', partial(rulesHtml))

const factsHtml = renderToStaticMarkup(React.createElement(Facts, {
  result,
  expanded: Object.fromEntries(result.sections.map((section) => [section.key, true])),
  onToggle: () => {},
}))

const factsFile = write('facts', '数据库巡检 · 采集明细', partial(factsHtml))

const scheduleHtml = renderToStaticMarkup(React.createElement(ScheduleView, {
  schedules: [
    { id: 'sch_1', name: '订单中心 · 每日巡检', sourceId: 'src_demo_order', sourceName: '订单中心 · 生产', sourceType: 'mysql', enabled: true, mode: 'daily', time: '09:00', weekdays: [1], intervalMinutes: 60, persist: true, catchUp: true, nextRunAt: Date.now() + 3_600_000, lastRunAt: Date.now() - 86_400_000, lastStatus: 'success', lastScore: 63, lastError: null, runCount: 12, running: false },
    { id: 'sch_2', name: '核心库 · 工作日巡检', sourceId: 'src_demo_pg', sourceName: '用户中心 · 生产', sourceType: 'postgres', enabled: true, mode: 'weekly', time: '02:00', weekdays: [1, 2, 3, 4, 5], intervalMinutes: 60, persist: true, catchUp: false, nextRunAt: Date.now() + 86_400_000, lastRunAt: Date.now() - 3_600_000, lastStatus: 'failed', lastScore: null, lastError: '巡检超时（超过 60 秒），请检查网络与数据库负载', runCount: 24, running: false },
    { id: 'sch_3', name: '报表库 · 每 2 小时', sourceId: 'src_demo_lite', sourceName: '本地报表库', sourceType: 'sqlite', enabled: false, mode: 'interval', time: '09:00', weekdays: [1], intervalMinutes: 120, persist: true, catchUp: false, nextRunAt: null, lastRunAt: null, lastStatus: null, lastScore: null, lastError: null, runCount: 0, running: false },
  ],
  sources: [
    { id: 'src_demo_order', name: '订单中心 · 生产', type: 'mysql' },
    { id: 'src_demo_pg', name: '用户中心 · 生产', type: 'postgres' },
    { id: 'src_demo_lite', name: '本地报表库', type: 'sqlite' },
  ],
  runs: [
    { id: 'r1', name: '订单中心 · 生产', status: 'success', score: 63, grade: 'risk', gradeLabel: '有风险', counts: { high: 4 }, finishedAt: Date.now() - 86_400_000, trigger: 'schedule' },
    { id: 'r2', name: '用户中心 · 生产', status: 'failed', score: null, grade: '', gradeLabel: '', counts: {}, finishedAt: Date.now() - 3_600_000, trigger: 'schedule' },
  ],
  onAdd: () => {}, onEdit: () => {}, onGoSources: () => {}, onToggle: () => {}, onRunNow: () => {}, onDelete: () => {}, onOpenRun: () => {},
}))

const scheduleFile = write('schedule', '数据库巡检 · 定时巡检', partial(scheduleHtml))

const templatesHtml = renderToStaticMarkup(React.createElement(TemplatesView, {
  format: 'markdown',
  templates: [
    { key: 'markdown', label: 'Markdown', desc: '纯文本，适合贴工单、发群聊', body: '# 数据库巡检报告 · {{name}}\n\n> {{host}} · {{typeLabel}} {{version}}\n\n{{content}}\n\n---\n\n{{footer}}', defaultBody: '', customized: false },
    { key: 'html', label: 'HTML', desc: '单文件网页，PDF 也用它渲染', body: '<!doctype html>…{{content}}…', defaultBody: '', customized: true },
    { key: 'word', label: 'Word', desc: '可继续编辑的 .docx', body: '# {{name}}\n\n{{content}}', defaultBody: '', customized: false },
  ],
  variables: [
    ['title', '报告标题'], ['name', '实例名称'], ['host', '主机'], ['typeLabel', '数据库类型'],
    ['version', '版本'], ['time', '巡检时间'], ['duration', '耗时'], ['score', '健康评分'],
    ['grade', '等级'], ['summary', '风险概述'], ['counts', '风险分布'], ['content', '完整报告正文'], ['footer', '免责声明'],
  ],
  preset: 'enterprise',
  presets: [
    { key: 'classic', label: '经典清爽', desc: '日常巡检', scene: '内部传阅', tone: '#123a63', recommended: false, active: false },
    { key: 'enterprise', label: '企业交付', desc: '封面签署', scene: '客户交付', tone: '#0b2545', recommended: true, active: true },
    { key: 'executive', label: '紧凑报告', desc: '字号紧凑', scene: '领导审阅', tone: '#123a63', recommended: false, active: false },
    { key: 'minimal', label: '极简工单', desc: '黑白灰', scene: '工单附件', tone: '#334155', recommended: false, active: false },
    { key: 'archive', label: '公文存档', desc: '打印归档', scene: '等保材料', tone: '#374151', recommended: false, active: false },
  ],
  onPreset: () => {},
  onFormat: () => {},
  onSave: () => {},
  onReset: () => {},
}))

const templatesFile = write('templates', '数据库巡检 · 报告模板', partial(templatesHtml))

const settingsHtml = renderToStaticMarkup(React.createElement(SettingsView, {
  meta,
  changelog: { versions: [], loading: false },
  tab: 'about',
  onTab: () => {},
  onLoadChangelog: () => {},
})).replace(/src="[^"]*api\/qr"/g, `src="file:///${join(root, 'docs', 'images', 'wechat-qr.png').replace(/\\/g, '/')}"`)

const settingsFile = write('settings', '数据库巡检 · 设置', partial(settingsHtml))

const changelogHtml = renderToStaticMarkup(React.createElement(SettingsView, {
  meta,
  changelog: {
    versions: [
      { version: 'v0.2.1', date: '', body: '优化部分文字描述，读起来更顺。' },
      { version: 'v0.2.0', date: '', body: '新增「设置」入口，点左下角齿轮就能用。\n- 新增「关于我们」：一眼看清项目是什么、支持多少数据库和规则、开源协议，以及联系二维码，有问题扫码直接找作者。\n- 新增「更新历史」：以后每个版本改了什么，都能在插件里直接翻看，不用跑去 GitHub。\n- 安装地址改为 #v0.2.0，升级只需再装一次新版本号，不用先卸载。' },
      { version: 'v0.1.0', date: '', body: '首个可安装版本。\n- 23 种数据库、10 套采集器、157 条只读规则\n- 健康评分、五维模型、风险清单与修复 SQL\n- 四种导出：Markdown / HTML / Word / PDF\n- 五套可交付报告风格\n- 规则库六列表格、逐列筛选；报告模板一键切换整套\n- 数据源管理、历史对比、定时巡检\n- 支持从 GitHub 仓库直接安装，无需编译源码' },
    ],
    loading: false,
  },
  tab: 'changelog',
  onTab: () => {},
  onLoadChangelog: () => {},
}))

const changelogFile = write('changelog', '数据库巡检 · 更新历史', partial(changelogHtml))

const reportFile = join(outDir, 'report.html')
writeFileSync(reportFile, reportHtml(result, PRESET_MAP.executive.templates.html), 'utf8')

const jobHtml = renderToStaticMarkup(React.createElement(JobDialog, {
  job: {
    status: 'running',
    percent: 48,
    step: '读取慢查询统计',
    startedAt: Date.now() - 6400,
    steps: [
      { label: '连接数据库', status: 'done', ms: 180 },
      { label: '读取版本与基础参数', status: 'done', ms: 320 },
      { label: '检查连接与线程', status: 'done', ms: 260 },
      { label: '读取慢查询统计', status: 'running' },
    ],
    logs: [
      { at: Date.now() - 6100, level: 'info', message: '连接数据库', detail: '10.20.8.31:3306' },
      { at: Date.now() - 5800, level: 'success', message: '已连接 MySQL 8.0.34' },
      { at: Date.now() - 5400, level: 'info', message: '读取版本与基础参数' },
      { at: Date.now() - 5000, level: 'warn', message: '慢查询日志未开启', detail: 'slow_query_log = OFF' },
      { at: Date.now() - 4600, level: 'info', message: '检查连接与线程' },
      { at: Date.now() - 1200, level: 'info', message: '读取慢查询统计' },
    ],
  },
  onClose: () => {},
  onCopy: () => {},
}))

const jobFile = write('job', '数据库巡检 · 巡检进度', `<div class="db-root" style="height:100vh"><style>${CSS}</style>${jobHtml}</div>`, { full: true })

const dialogHtml = renderToStaticMarkup(React.createElement(SourceDialog, {
  draft: { type: 'mysql', name: '', host: '127.0.0.1', port: 3306, user: 'root', password: '', database: '', file: '', ssl: false, note: '' },
  editing: false,
  onClose: () => {},
  onSave: () => {},
}))

const dialogFile = write('source-dialog', '数据库巡检 · 新增数据源', `<div class="db-root" style="height:100vh"><style>${CSS}</style>${dialogHtml}</div>`, { full: true })

reactRoot.unmount()

const files = [overviewFile, findingsFile, sourcesFile, drawerFile, darkFile, rulesFile, factsFile, scheduleFile, templatesFile, reportFile, jobFile, dialogFile, settingsFile, changelogFile]

console.log(`预览页已生成：\n${files.map((file) => `  ${file}`).join('\n')}`)

/* ---- 3. 截图（有 Chrome / Edge 才做） ---- */

if (process.argv.includes('--no-shot')) process.exit(0)

const browsers = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
]

const browser = browsers.find((item) => existsSync(item))

if (!browser) {
  console.log('没有找到 Chrome / Edge，跳过截图')
  process.exit(0)
}

const shots = [
  [overviewFile, 'overview.png', '1440,1000'],
  [findingsFile, 'findings.png', '1440,1200'],
  [sourcesFile, 'sources.png', '1440,1000'],
  [drawerFile, 'drawer.png', '1280,1000'],
  [darkFile, 'overview-dark.png', '1440,1000'],
  [rulesFile, 'rules.png', '1440,1100'],
  [factsFile, 'facts.png', '1440,1100'],
  [scheduleFile, 'schedule.png', '1440,1100'],
  [templatesFile, 'templates.png', '1440,1100'],
  [reportFile, 'report.png', '1440,1200'],
  [jobFile, 'job.png', '1440,1000'],
  [dialogFile, 'source-dialog.png', '1440,1000'],
  [settingsFile, 'settings.png', '1440,1100'],
  [changelogFile, 'changelog.png', '1440,1000'],
]

for (const [file, name, size] of shots) {
  const target = join(outDir, name)

  try {
    execFileSync(browser, [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-prefers-reduced-motion',
      '--virtual-time-budget=1200',
      '--no-first-run',
      '--no-default-browser-check',
      `--user-data-dir=${join(outDir, 'chrome-profile')}`,
      `--window-size=${size}`,
      `--screenshot=${target}`,
      `file:///${file.replace(/\\/g, '/')}`,
    ], { stdio: 'ignore', timeout: 60_000 })
    console.log(`  截图 ${name}`)
  } catch (error) {
    console.log(`  截图失败 ${name}：${error.message}`)
  }
}