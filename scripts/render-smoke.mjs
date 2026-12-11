/**
 * 渲染自检：用真实 React 在 jsdom 里把面板挂起来，检查结构、导航与抽屉交互。
 * 依赖 devDependencies 里的 react / react-dom / jsdom。
 * 用法：node scripts/render-smoke.mjs
 */
import { createRequire } from 'node:module'
import { mkdtempSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

process.env.DSH_DBCHECK_DIR = mkdtempSync(join(tmpdir(), 'dsh-dbcheck-render-'))

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const requireFrom = createRequire(join(root, 'package.json'))

const React = requireFrom('react')
const { renderToStaticMarkup } = requireFrom('react-dom/server')
const { createRoot } = requireFrom('react-dom/client')
const { JSDOM } = requireFrom('jsdom')

const { DEMO_SOURCES, demoContext } = await import('../lib/demo.js')
const { runInspection } = await import('../lib/engine.js')
const { ENGINES } = await import('../lib/types.js')

const demoSource = DEMO_SOURCES[0]
const demoResult = runInspection({ type: 'mysql', ctx: demoContext(demoSource.id), source: demoSource })
const demoRunSummary = {
  id: demoResult.id,
  sourceId: demoResult.sourceId,
  name: demoResult.name,
  type: demoResult.type,
  version: demoResult.version,
  score: demoResult.score,
  grade: demoResult.grade,
  gradeLabel: demoResult.gradeLabel,
  counts: demoResult.counts,
  summary: demoResult.summary,
  finishedAt: demoResult.finishedAt,
  durationMs: demoResult.durationMs,
  demo: true,
}

const meta = {
  version: '0.2.1',
  dataDir: '/tmp/dbcheck',
  stateSize: 0,
  types: ENGINES.map((engine) => ({ key: engine.key, label: engine.label, defaultPort: engine.defaultPort })),
  typeCount: ENGINES.length,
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
  familyOf: {},
  drivers: { mysql: true, pg: true, sqlite: true, oracledb: true, mssql: true, mongodb: true, dmdb: true, ibm_db: false },
  demos: DEMO_SOURCES,
  ruleCounts: [],
  totalRules: 157,
}

const ruleSample = {
  id: 'MYSQL-DUR-01',
  title: '慢查询占比偏高',
  dimension: 'performance',
  dimensionLabel: '性能',
  type: 'mysql',
  typeLabel: 'MySQL',
  defaultSeverity: 'high',
  appliesTo: null,
  applies: true,
  enabled: true,
  severity: null,
  customized: false,
}

let rulePosts = 0
let jobPolls = 0
const templatePosts = []
let failNextPreview = false
let deferNextPreview = false
let resolveTemplatePreview = null

const jobSteps = [
  { label: '连接数据库', status: 'done', ms: 180 },
  { label: '读取版本与基础参数', status: 'running' },
]

const routes = {
  'GET api/meta': () => meta,
  'GET api/sources': () => ({ sources: [{ id: demoResult.sourceId, name: '订单中心 · 生产', type: 'mysql', host: '10.0.0.8', port: 3306, user: 'ro', database: 'order_center', passwordSet: true, ssl: false, lastRunAt: demoResult.finishedAt, lastStatus: 'success', lastScore: demoResult.score, lastGrade: demoResult.gradeLabel }] }),
  'GET api/runs': () => ({ runs: [demoRunSummary, { ...demoRunSummary, id: 'run_sched_1', trigger: 'schedule', scheduleId: 'sch_1', finishedAt: demoResult.finishedAt - 86_400_000 }] }),
  'POST api/run': (payload) => (payload?.includes('"sync":true')
    ? { result: demoResult, status: 'done', percent: 100, steps: [], logs: [] }
    : { job: { id: 'job1', status: 'running', percent: 30, step: '读取版本与基础参数', steps: jobSteps, logs: [{ at: Date.now(), level: 'info', message: '连接数据库' }], startedAt: Date.now() } }),
  'GET api/jobs/job1': () => {
    jobPolls += 1

    return jobPolls < 2
      ? { job: { id: 'job1', status: 'running', percent: 55, step: '读取版本与基础参数', steps: jobSteps, logs: [{ at: Date.now(), level: 'info', message: '读取版本与基础参数' }], startedAt: Date.now() } }
      : { job: { id: 'job1', status: 'done', percent: 100, steps: jobSteps.map((step) => ({ ...step, status: 'done', ms: 200 })), logs: [{ at: Date.now(), level: 'success', message: '巡检完成' }], startedAt: Date.now() - 900, finishedAt: Date.now(), result: demoResult } }
  },
  [`GET api/runs/${demoResult.id}`]: () => ({ result: demoResult }),
  'GET api/rules?type=mysql': () => ({
    type: 'mysql',
    rules: [ruleSample],
    stats: { total: 70, applicable: 70, skipped: 0, enabled: 59, disabled: 11, customized: 0 },
    severities: ['high', 'medium', 'low', 'info'],
  }),
  'GET api/templates': () => ({
    templates: [
      { key: 'markdown', label: 'Markdown', desc: '纯文本', body: '# {{name}}\n\n{{content}}', defaultBody: '# {{name}}', customized: false },
      { key: 'html', label: 'HTML', desc: '网页', body: '<html><body>{{content}}</body></html>', defaultBody: '<html></html>', customized: false },
      { key: 'word', label: 'Word', desc: 'docx', body: '# {{name}}', defaultBody: '# {{name}}', customized: false },
    ],
    variables: [['content', '正文'], ['name', '实例名称']],
    presets: [
      { key: 'classic', label: '经典清爽', desc: '日常巡检', scene: '内部', tone: '#4f46e5', recommended: false, active: true },
      { key: 'enterprise', label: '企业交付', desc: '封面签署', scene: '客户', tone: '#0b2545', recommended: true, active: false },
      { key: 'executive', label: '紧凑报告', desc: '字号紧凑', scene: '汇报', tone: '#123a63', recommended: false, active: false },
      { key: 'minimal', label: '极简工单', desc: '黑白灰', scene: '工单', tone: '#334155', recommended: false, active: false },
      { key: 'archive', label: '公文存档', desc: '打印归档', scene: '存档', tone: '#374151', recommended: false, active: false },
    ],
    preset: 'classic',
  }),
  'GET api/templates/preview?preset=enterprise': () => {
    if (failNextPreview) {
      failNextPreview = false
      throw new Error('模拟预览失败')
    }

    const body = { preset: 'enterprise', label: '企业交付', html: '<!doctype html><html><body><h1>企业交付演示报告</h1></body></html>' }

    if (deferNextPreview) {
      deferNextPreview = false
      return new Promise((resolve) => { resolveTemplatePreview = () => resolve(body) })
    }

    return body
  },
  'POST api/templates': (payload) => {
    templatePosts.push(payload)
    return { ok: true, template: { key: 'markdown', customized: true } }
  },
  'GET api/schedules': () => ({
    schedules: [
      { id: 'sch_1', name: '订单中心每日巡检', sourceId: demoResult.sourceId, sourceName: '订单中心 · 生产', sourceType: 'mysql', enabled: true, mode: 'daily', time: '09:00', weekdays: [1], intervalMinutes: 60, persist: true, catchUp: false, nextRunAt: Date.now() + 3_600_000, lastRunAt: Date.now() - 86_400_000, lastStatus: 'success', lastScore: 63, lastError: null, runCount: 12, running: false },
      { id: 'sch_2', name: '每周一巡检', sourceId: 'src_x', sourceName: '报表库', sourceType: 'postgres', enabled: false, mode: 'weekly', time: '02:00', weekdays: [1], intervalMinutes: 60, persist: true, catchUp: true, nextRunAt: null, lastRunAt: Date.now() - 7 * 86_400_000, lastStatus: 'failed', lastScore: null, lastError: '连接超时', runCount: 3, running: false },
    ],
  }),
  'POST api/schedules': () => ({ schedule: { id: 'sch_2', enabled: true, nextRunAt: Date.now() + 3_600_000 } }),
  'POST api/rules': () => {
    rulePosts += 1
    return { ok: true, rule: ruleSample, stats: { total: 70, enabled: 58, customized: 1 } }
  },
  [`GET api/report/${demoResult.id}.html`]: () => '<!doctype html><html><body><h1>数据库巡检报告</h1></body></html>',
  'GET api/changelog': () => ({
    versions: [
      { version: 'v0.2.1', date: '', body: '优化部分文字描述，读起来更顺。' },
      { version: 'v0.2.0', date: '', body: '新增「设置」入口，点左下角齿轮就能用。\n- 新增「关于我们」与「更新历史」' },
      { version: 'v0.1.0', date: '', body: '首个可安装版本。\n- 23 种数据库、157 条只读规则\n- 四种导出与五套交付模板' },
    ],
  }),
  'GET api/qr': () => '<binary>',
}

/* ---- jsdom ---- */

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
dom.window.confirm = () => true

dom.window.fetch = async (url, init) => {
  const path = String(url).replace('http://localhost/dbcheck/', '')
  const method = (init?.method ?? 'GET').toUpperCase()
  const handler = routes[`${method} ${path}`]

  if (!handler) {
    return { ok: false, status: 404, json: async () => ({ error: `no route ${method} ${path}` }), text: async () => '' }
  }

  const body = handler(init?.body)

  return {
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  }
}

let loaded = null

dom.window.__ModuleLoader__ = { load: (module) => { loaded = module } }
dom.window.localStorage.setItem('dsh-dbcheck:active', 'demo-mysql')
dom.window.eval(await readFile(join(root, 'client.js'), 'utf8'))

if (!loaded) throw new Error('client.js 没有通过 __ModuleLoader__ 注册模块')
if (loaded.id !== 'dsh-dbcheck') throw new Error('模块 id 不对')

const client = loaded.factory((id) => (id === 'react' ? React : undefined))
const { Panel, ScoreRing, SidebarIcon, Findings, JobDialog, RulesView, ReportDialog } = client.__components

let failed = 0

/**
 * 断言
 * @param {boolean} condition 条件
 * @param {string} message 说明
 */
function check(condition, message) {
  if (condition) {
    console.log(`  ✓ ${message}`)
    return
  }

  failed += 1
  console.error(`  ✗ ${message}`)
}

/**
 * 等待
 * @param {number} ms 毫秒
 * @returns {Promise<void>} 完成
 */
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 找按钮
 * @param {object} container 容器
 * @param {string} text 文案
 * @returns {object|undefined} 按钮
 */
function button(container, text) {
  return [...container.querySelectorAll('button')].find((node) => node.textContent.includes(text))
}

/**
 * 点击
 * @param {object} node 节点
 * @returns {Promise<void>} 完成
 */
async function click(node) {
  node.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
  await wait(60)
}

/**
 * 输入文本（触发 React onChange）
 * @param {object} node input 节点
 * @param {string} value 文本
 * @returns {Promise<void>} 完成
 */
async function type(node, value) {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
  const propKey = Object.keys(node).find((key) => key.startsWith('__reactProps'))
  const fire = () => {
    setter.call(node, value)

    // jsdom 的合成 input 事件不一定能触发 React 19 的 onChange，这里优先直接调用组件处理器，
    // 再补发原生事件，保证自检覆盖「输入 → 过滤」这条链路。
    if (typeof node[propKey]?.onChange === 'function') node[propKey].onChange({ target: node, currentTarget: node })
    else node.dispatchEvent(new dom.window.InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }))
  }

  if (React.act) await React.act(async () => { fire(); await wait(0) })
  else fire()
  await wait(120)
}

console.log('静态渲染')
check(renderToStaticMarkup(React.createElement(SidebarIcon)).includes('<svg'), '侧边栏图标出 svg')
check(renderToStaticMarkup(React.createElement(ScoreRing, { score: 65, grade: 'medium', label: '一般' })).includes('65'), '评分环显示分数')
check(
  renderToStaticMarkup(React.createElement(Findings, {
    findings: demoResult.findings,
    filters: { severity: 'all', dim: 'all', q: '' },
    onFilter: () => {},
    onOpen: () => {},
  })).includes('db-table'),
  '问题清单能静态渲染',
)
check(
  renderToStaticMarkup(React.createElement(JobDialog, {
    job: {
      status: 'failed',
      percent: 100,
      error: '连接被拒绝',
      startedAt: Date.now() - 1200,
      finishedAt: Date.now(),
      steps: [{ label: '连接数据库', status: 'failed', ms: 12 }],
      logs: [{ at: Date.now(), level: 'error', message: '连接被拒绝', detail: 'ECONNREFUSED' }],
    },
    onClose: () => {},
    onCopy: () => {},
  })).includes('巡检失败'),
  '失败日志弹窗能渲染错误与日志',
)
check(
  renderToStaticMarkup(React.createElement(RulesView, {
    type: 'mysql',
    product: 'mysql',
    rules: [ruleSample],
    stats: { total: 70, applicable: 70, skipped: 0, enabled: 59, disabled: 11, customized: 0 },
    onType: () => {},
    onProduct: () => {},
    onToggle: () => {},
    onSeverity: () => {},
    onReset: () => {},
  })).includes('db-switch'),
  '规则库能渲染启停开关',
)
check(
  renderToStaticMarkup(React.createElement(RulesView, {
    type: 'mysql',
    product: 'tidb',
    rules: [{ ...ruleSample, id: 'MYSQL-BUF-01', applies: false }],
    stats: { total: 36, applicable: 22, skipped: 14, enabled: 22, disabled: 0, customized: 0 },
    onType: () => {},
    onProduct: () => {},
    onToggle: () => {},
    onSeverity: () => {},
    onReset: () => {},
  })).includes('不适用'),
  '不适用规则带标记',
)
check(
  renderToStaticMarkup(React.createElement(ReportDialog, {
    report: { html: '<html><body><h1>报告</h1></body></html>', title: '订单中心' },
    onClose: () => {},
    onDownload: () => {},
  })).includes('db-report-frame'),
  'HTML 报告用面板内 iframe 预览',
)

console.log('挂载面板')

const container = dom.window.document.createElement('div')

dom.window.document.body.appendChild(container)

const reactRoot = createRoot(container)

reactRoot.render(React.createElement(Panel))
await wait(300)

const html = container.innerHTML

check(html.includes('db-root'), '根节点已渲染')
check(html.includes('数据库巡检'), '标题正确')
check(container.querySelectorAll('.db-rail-item').length === 8, '侧栏 8 个入口')
check(Boolean(container.querySelector('.db-ring-center b')), '总览显示评分环')
check(container.querySelector('.db-ring-center b')?.textContent === String(demoResult.score), `评分与结果一致（${demoResult.score}）`)
check(container.querySelectorAll('.db-dim').length === 5, '五个维度条')
check(container.querySelectorAll('.db-metric').length === 6, '六个关键指标')
check(container.textContent.includes('磁盘剩余'), '关键指标含磁盘剩余')
check(container.querySelectorAll('.db-risk-tile').length === 4, '风险分布四档')

console.log('切换视图')

await click(button(container, '问题清单'))
check(container.querySelectorAll('.db-findings-table tbody tr').length === 10, '问题清单首屏 10 条')
check(container.textContent.includes(`共 ${demoResult.findings.length} 项`), `问题清单显示总数 ${demoResult.findings.length}`)

const firstIssue = container.querySelector('.db-findings-table tbody tr')

await click(firstIssue)
check(Boolean(container.querySelector('.db-drawer')), '点开风险详情抽屉')
check(container.querySelector('.db-drawer')?.textContent.includes(demoResult.findings[0].ruleId), '抽屉显示规则编号')

await click(container.querySelector('.db-drawer .db-icon-btn'))
check(!container.querySelector('.db-drawer'), '抽屉能关闭')

await click(button(container, '采集明细'))
check(container.querySelectorAll('.db-chapter').length === demoResult.sections.length, `采集明细 ${demoResult.sections.length} 章`)

const factSearch = container.querySelector('input[placeholder="搜章节、指标、表名、参数值"]')

check(Boolean(factSearch), '采集明细有搜索框')
await type(factSearch, '版本')
check(container.querySelectorAll('.db-chapter').length > 0 && container.querySelectorAll('.db-chapter').length < demoResult.sections.length, '采集明细搜索能按章节/字段过滤')

await click(button(container, '巡检历史'))
check(container.querySelectorAll('.db-history-table tbody tr').length === 2, '历史列表渲染 2 条')
check(Boolean(container.querySelector('.db-chip-schedule')), '定时巡检记录带「定时」标记')

await click(button(container, '数据源'))
check(container.querySelectorAll('.db-demo').length === Math.min(10, DEMO_SOURCES.length), `${DEMO_SOURCES.length} 个演示实例（首屏折叠）`)
check(Boolean(button(container, '新增数据源')), '有新增数据源入口')

await click(button(container, '新增数据源'))
check(container.textContent.includes('磁盘挂载路径'), 'MySQL 数据源表单有磁盘挂载路径字段')
await click(button(container, '取消'))
check(!container.querySelector('.db-dialog'), '关闭数据源表单')

const sourceSearch = container.querySelector('input[placeholder="搜名称、地址、类型"]')

check(Boolean(sourceSearch), '数据源页有搜索框')
await type(sourceSearch, 'MongoDB')
check(container.querySelectorAll('.db-demo').length === 1 && container.querySelector('.db-demo')?.textContent.includes('MongoDB'), '数据源搜索能过滤演示实例')

await click(button(container, '巡检历史'))
const historySearch = container.querySelector('input[placeholder="搜实例名、类型、状态、时间"]')

check(Boolean(historySearch), '巡检历史有搜索框')
await type(historySearch, '定时')
check(container.querySelectorAll('.db-history-table tbody tr').length === 1, '历史搜索能按关键词过滤记录')

await click(button(container, '定时巡检'))
const scheduleSearch = container.querySelector('input[placeholder="搜计划名、数据源、状态"]')

check(Boolean(scheduleSearch), '定时巡检有搜索框')
await type(scheduleSearch, '每周一')
check(container.querySelectorAll('.db-sched-row').length === 1, '定时计划搜索能过滤计划')

console.log('规则库维护')

await click(button(container, '规则库'))
await wait(120)
check(container.querySelectorAll('.db-rule-row').length === 1, '规则列表渲染')
check(Boolean(container.querySelector('.db-switch.is-on')), '规则默认启用')
check(container.querySelectorAll('.db-rule-filter').length === 6, '规则表六列各有筛选框')
check(Boolean(container.querySelector('.db-rule-table thead tr + tr')), '筛选行在表头下方')

await type(container.querySelector('input[placeholder="编号"]'), 'NOT-EXIST')
check(container.querySelectorAll('.db-rule-row').length === 0, '列筛选按编号过滤规则')
await click(button(container, '重置'))
check(container.querySelectorAll('.db-rule-row').length === 1, '清空筛选后恢复全部规则')

await click(container.querySelector('.db-switch'))
await wait(120)
check(rulePosts === 1, '点开关会提交维护项')
check(container.textContent.includes('规则已更新') || container.textContent.includes('已停用'), '维护后有提示')

console.log('报告模板')

await click(button(container, '报告模板'))
await wait(120)
check(Boolean(container.querySelector('.db-tpl-area')), '模板编辑器渲染')
check(container.querySelectorAll('.db-tpl-tab').length === 3, '三套模板可切换')
check(container.querySelectorAll('.db-tpl-preset').length === 5, '五套内置风格可选')
check(container.querySelectorAll('.db-tpl-preset.is-active').length === 1, '当前风格带高亮')
check(container.querySelectorAll('.db-tpl-preset-preview').length === 5, '每套风格都有独立预览入口')

await click(container.querySelector('button[aria-label="预览企业交付"]'))
check(Boolean(container.querySelector('.db-dialog-template-preview')), '点击预览打开模板预览弹窗')
check(container.querySelector('.db-dialog-template-preview iframe')?.getAttribute('srcdoc').includes('企业交付演示报告'), '预览展示对应风格的演示报告')
check(container.querySelectorAll('.db-tpl-preset.is-active').length === 1 && !container.querySelector('.db-tpl-preset.is-active').textContent.includes('企业交付'), '只预览不会切换当前风格')

await click(button(container, '使用这套模板'))
await wait(120)
check(templatePosts.some((payload) => payload?.includes('"preset":"enterprise"')), '预览弹窗可以提交使用这套模板')
check(!container.querySelector('.db-dialog-template-preview'), '使用模板后关闭预览弹窗')

failNextPreview = true
await click(container.querySelector('button[aria-label="预览企业交付"]'))
check(container.querySelector('.db-template-preview-error')?.textContent.includes('模拟预览失败'), '预览失败在弹窗内显示可恢复错误')
await click(button(container, '重新预览'))
await wait(120)
check(Boolean(container.querySelector('.db-dialog-template-preview iframe')), '预览失败后可以重试成功')
await click(container.querySelector('button[aria-label="关闭模板预览"]'))
check(!container.querySelector('.db-dialog-template-preview'), '可以关闭模板预览')

deferNextPreview = true
await click(container.querySelector('button[aria-label="预览企业交付"]'))
check(container.querySelector('.db-dialog-template-preview')?.textContent.includes('正在生成演示报告'), '预览生成中有加载反馈')
await click(container.querySelector('button[aria-label="关闭模板预览"]'))
resolveTemplatePreview?.()
await wait(120)
check(!container.querySelector('.db-dialog-template-preview'), '关闭后迟到的预览结果不会重新打开弹窗')

console.log('定时巡检')

await click(button(container, '定时巡检'))
await wait(120)
check(container.querySelectorAll('.db-sched-row').length === 2, '计划列表渲染 2 条')
check(container.textContent.includes('每天 09:00') && container.textContent.includes('每周一 02:00'), '频率描述可读')
check(container.textContent.includes('63 分') && container.textContent.includes('连接超时'), '显示最近结果与失败原因')
check(Boolean(container.querySelector('.db-switch.is-on')) && Boolean(container.querySelector('.db-switch:not(.is-on)')), '启停状态分别展示')
check(container.querySelectorAll('.db-sched-history tbody tr').length === 1, '有定时巡检记录表')

await click(container.querySelector('.db-sched-row .db-switch'))
await wait(120)
check(container.textContent.includes('计划已暂停') || container.textContent.includes('计划已启用'), '切换启停有提示')

await click(button(container, '新建计划'))
check(Boolean(container.querySelector('.db-dialog')) && container.textContent.includes('任务名称'), '弹出计划表单')
check(container.textContent.includes('下次执行：'), '表单预览下次执行时间')

await click([...container.querySelectorAll('.db-dialog .db-seg button')].find((item) => item.textContent.includes('每周')))
check(container.querySelectorAll('.db-weekdays button').length === 7, '每周模式可选星期')

await click(button(container, '取消'))
check(!container.querySelector('.db-dialog'), '关闭表单')

console.log('设置：关于 / 更新历史')

await click(container.querySelector('.db-rail-setting'))
await wait(120)
check(Boolean(container.querySelector('.db-settings')), '左下角设置按钮能打开设置页')
check(container.querySelectorAll('.db-settings-tab').length === 2, '设置页两个子页')
check(container.textContent.includes('关于我们'), '关于我们页有内容')
check(container.querySelectorAll('.db-about-stat').length === 4, '关于页四项数据')
check(Boolean(container.querySelector('.db-about-qr')), '关于页有联系二维码')

await click([...container.querySelectorAll('.db-settings-tab')].find((item) => item.textContent.includes('更新历史')))
await wait(120)
check(container.querySelectorAll('.db-change-item').length >= 1, '更新历史渲染版本卡片')
check(container.textContent.includes('v0.2.1'), '更新历史显示版本号')

await click(container.querySelectorAll('.db-rail-item')[0])
check(Boolean(container.querySelector('.db-score-card')), '回到总览')

console.log('巡检进度与日志')

await click(button(container, '开始巡检'))
check(Boolean(container.querySelector('.db-dialog-job')), '点巡检弹出进度层')
check(Boolean(container.querySelector('.db-job-bar i')), '有进度条')
check(container.querySelectorAll('.db-job-steps li').length > 0, '有步骤列表')
check(container.querySelector('.db-dialog-job')?.textContent.includes('正在巡检'), '显示巡检中状态')
check(container.querySelector('.db-dialog-job')?.textContent.includes('连接数据库'), '日志已展示')

await wait(2600)
check(!container.querySelector('.db-dialog-job'), '完成后进度层自动收起')
check(container.textContent.includes('巡检完成'), '完成有成功提示')

console.log('HTML 报告预览')

await click(button(container, 'HTML 报告'))
await wait(200)
check(Boolean(container.querySelector('.db-report-frame')), '点 HTML 报告在面板内打开预览')

await click(container.querySelector('.db-report-actions .db-icon-btn'))
check(!container.querySelector('.db-report-frame'), '报告预览能关闭')

reactRoot.unmount()
container.remove()

if (failed) {
  console.error(`\n${failed} 项渲染自检未通过`)
  process.exit(1)
}

console.log('\n渲染自检全部通过')