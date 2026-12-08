/**
 * Host 路由自检：用假的 Cordis 上下文起一个真的 HTTP 服务，跑通面板依赖的接口与工具。
 * 状态目录指向 .preview/state，不会碰 ~/.dsh。
 * 用法：node scripts/route-smoke.mjs
 */
import { createServer } from 'node:http'
import { mkdirSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const previewDir = join(root, '.preview')

process.env.DSH_DBCHECK_DIR = join(previewDir, 'state')

rmSync(process.env.DSH_DBCHECK_DIR, { recursive: true, force: true })
mkdirSync(previewDir, { recursive: true })

const { apply } = await import('../index.js')

const routes = []
const tools = []

const ctx = {
  get: () => undefined,
  effect: (factory) => {
    factory()
  },
  webServer: {
    register: (options) => {
      routes.push(options)

      return () => {}
    },
  },
  logger: { warn: () => {} },
  inject: (deps, callback) => {
    if (deps.includes('tools')) callback({ tools: { register: (tool) => tools.push(tool) } })
  },
}

apply(ctx)

let failed = 0

/**
 * 断言
 * @param {boolean} condition 条件
 * @param {string} message 说明
 */
function ok(condition, message) {
  if (condition) {
    console.log(`  ✓ ${message}`)
    return
  }

  failed += 1
  console.error(`  ✗ ${message}`)
}

const server = createServer((req, res) => {
  const route = routes.find((item) => item.path === '/dbcheck')

  route.handler(req, res)
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

const base = `http://127.0.0.1:${server.address().port}/dbcheck`

/**
 * 发请求
 * @param {string} path 路径
 * @param {RequestInit=} init 参数
 * @returns {Promise<{status: number, body: any, text: string}>} 响应
 */
async function call(path, init) {
  const response = await fetch(`${base}${path}`, {
    headers: { 'content-type': 'application/json' },
    ...init,
  })
  const text = await response.text()
  let body = null

  try {
    body = JSON.parse(text)
  } catch {
    body = null
  }

  return { status: response.status, body, text }
}

console.log('基础接口')
{
  const meta = await call('/api/meta')

  ok(meta.status === 200, 'GET /api/meta 200')
  ok(meta.body.types.length >= 23, `支持 ${meta.body.types.length} 种数据库类型`)
  ok(meta.body.totalRules >= 100, `规则总数 ${meta.body.totalRules}`)
  ok(meta.body.demos.length === 23, `${meta.body.demos.length} 个演示实例`)
  ok(new Set(meta.body.demos.map((item) => item.type)).size === 23, '演示覆盖全部 23 种类型')
  ok(meta.body.drivers.mysql && meta.body.drivers.pg, 'MySQL / PostgreSQL 驱动就绪')
  ok(meta.body.families.length === 10, `${meta.body.families.length} 个规则库分组`)

  const changelog = await call('/api/changelog')

  ok(changelog.status === 200, 'GET /api/changelog 200')
  ok(changelog.body.versions.length >= 1, `更新历史 ${changelog.body.versions.length} 个版本`)
  ok(changelog.body.versions[0].version === 'v0.2.3', '最新版本 v0.2.3')
  ok(changelog.body.versions[0].body.includes('-'), '版本正文保留列表')

  const rules = await call('/api/rules?type=mysql')

  ok(rules.body.rules.length >= 30, `MySQL 规则 ${rules.body.rules.length} 条`)
  ok(Boolean(rules.body.rules[0].dimension), '规则带维度')

  const tidbRules = await call('/api/rules?type=tidb')

  ok(tidbRules.body.stats.total === 38 && tidbRules.body.stats.applicable === 24, 'TiDB 复用 MySQL 规则库（38 条，适用 24 条）')
  ok(tidbRules.body.stats.skipped === 14, 'TiDB 跳过 14 条 MySQL 专有规则')
  ok(tidbRules.body.rules.some((rule) => rule.id === 'MYSQL-BUF-01' && rule.applies === false), '不适用规则带标记')
  ok(tidbRules.body.rules.some((rule) => rule.id === 'MYSQL-PK-01' && rule.applies === true), '通用规则仍适用')

  const missing = await call('/api/nope')

  ok(missing.status === 404, '未知接口 404')
}

/**
 * 起一次巡检并轮询任务到结束
 * @param {object} payload 请求体
 * @param {number=} timeoutMs 超时
 * @returns {Promise<object>} 任务快照
 */
async function runAndWait(payload, timeoutMs = 20_000) {
  const created = await call('/api/run', { method: 'POST', body: JSON.stringify(payload) })

  if (created.status !== 202) return { created, job: null }

  const deadline = Date.now() + timeoutMs
  let job = created.body.job

  while (Date.now() < deadline) {
    const polled = await call(`/api/jobs/${job.id}`)

    job = polled.body?.job ?? job

    if (job.status !== 'running') return { created, job }

    await new Promise((resolve) => setTimeout(resolve, 40))
  }

  return { created, job }
}

let runId = ''

console.log('演示巡检（异步任务 + 进度）')
{
  const { created, job } = await runAndWait({ demo: 'demo-mysql', persist: true })

  ok(created.status === 202 && created.body.job.id, 'POST /api/run 返回任务 202')
  ok(job.status === 'done', '任务轮询到完成')
  ok(job.percent === 100, '进度到 100%')
  ok(job.steps.length >= 5, `记录 ${job.steps.length} 个步骤`)
  ok(job.steps.every((step) => step.status === 'done'), '所有步骤都已完成')
  ok(job.logs.length >= 5, `日志 ${job.logs.length} 条`)
  ok(job.logs.some((line) => line.level === 'success'), '日志有成功记录')
  ok(job.result.score > 0, `健康评分 ${job.result.score}`)
  ok(job.result.findings.length > 5, `风险项 ${job.result.findings.length} 条`)
  ok(job.result.logs.length > 0, '巡检结果带日志')

  runId = job.result.id

  const report = await call(`/api/report/${runId}.md`)

  ok(report.status === 200 && report.text.includes('# 数据库巡检报告'), 'Markdown 报告可下载')

  const html = await call(`/api/report/${runId}.html`)

  ok(html.status === 200 && html.text.includes('<!doctype html>'), 'HTML 报告可打开')

  const docx = await call(`/api/report/${runId}.docx`)

  ok(docx.status === 200 && docx.text.slice(0, 2) === 'PK', 'Word 报告可下载')

  try {
    const { findBrowser } = await import('../lib/pdf.js')

    findBrowser()

    const pdf = await call(`/api/report/${runId}.pdf`)

    ok(pdf.status === 200 && pdf.text.slice(0, 4) === '%PDF', 'PDF 报告可下载')
  } catch {
    console.log('  - 跳过 PDF（本机没有 Chrome / Edge）')
  }

  const list = await call('/api/runs')

  ok(list.body.runs.length === 1, '历史列表有 1 条')
  ok(list.body.runs[0].score === job.result.score, '历史摘要带评分')
  ok(list.body.runs[0].status === 'success', '历史摘要带成功状态')
  ok(list.body.runs[0].logCount > 0, '历史摘要带日志条数')

  const one = await call(`/api/runs/${runId}`)

  ok(one.body.result.id === runId, '按 ID 取完整结果')
}

console.log('新引擎演示巡检')
{
  for (const demo of ['demo-clickhouse', 'demo-redis']) {
    const { job } = await runAndWait({ demo, persist: true })

    ok(job.status === 'done', `${demo} 跑通`)
    ok(job.result.metrics.length >= 5, `${demo} 指标 ${job.result.metrics.length} 个`)
    ok(job.result.sections.length >= 4, `${demo} 采集章节 ${job.result.sections.length} 个`)
    ok(job.result.findings.length >= 8, `${demo} 命中 ${job.result.findings.length} 条风险`)

    const html = await call(`/api/report/${job.result.id}.html`)

    ok(html.status === 200 && html.text.includes('<!doctype html>'), `${demo} HTML 报告可打开`)
  }
}

console.log('数据源管理')
{
  const file = join(previewDir, 'route-smoke.db')
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(file)

  db.exec('DROP TABLE IF EXISTS t_log; CREATE TABLE t_log (id INTEGER, msg TEXT); INSERT INTO t_log (msg) VALUES (\'a\');')
  db.close()

  const created = await call('/api/sources', {
    method: 'POST',
    body: JSON.stringify({ name: '本地测试库', type: 'sqlite', file }),
  })

  ok(created.status === 200 && created.body.source.id, '新增 SQLite 数据源')

  const sourceId = created.body.source.id

  const sources = await call('/api/sources')

  ok(sources.body.sources.length === 1, '数据源列表 1 条')
  ok(!('password' in sources.body.sources[0]), '列表不返回密码')

  const test = await call('/api/test', { method: 'POST', body: JSON.stringify({ id: sourceId }) })

  ok(test.status === 200 && test.body.ok, '测试连接成功')

  const run = await runAndWait({ sourceId })

  ok(run.job.status === 'done' && run.job.result.type === 'sqlite', '巡检 SQLite 文件成功')
  ok(run.job.result.findings.some((item) => item.ruleId === 'SQLITE-PK-01'), '命中 SQLite 规则')
  ok(run.job.steps.some((step) => step.label.includes('完整性检查')), '进度里有 SQLite 采集步骤')

  const bad = await call('/api/run', { method: 'POST', body: JSON.stringify({ sourceId: 'nope' }) })

  ok(bad.status === 400 && bad.body.error, '不存在的数据源返回错误')

  // 失败路径：文件不存在 → 采集抛错 → 任务失败 + 历史留一条失败记录
  const broken = await call('/api/sources', {
    method: 'POST',
    body: JSON.stringify({ name: '不存在的库', type: 'sqlite', file: join(previewDir, 'missing.db') }),
  })
  const brokenId = broken.body.source.id
  const failed = await runAndWait({ sourceId: brokenId })

  ok(failed.job.status === 'failed', '采集失败时任务状态为 failed')
  ok(Boolean(failed.job.error), '失败任务带错误信息')
  ok(failed.job.logs.some((line) => line.level === 'error'), '失败任务带错误日志')
  ok(failed.job.steps.some((step) => step.status === 'failed'), '失败任务保留步骤现场')

  const failedRuns = await call('/api/runs')
  const failedRun = failedRuns.body.runs.find((item) => item.sourceId === brokenId)

  ok(Boolean(failedRun) && failedRun.status === 'failed', '失败的巡检写进历史')
  ok(failedRun?.logCount > 0, '失败历史带日志')

  const failedReport = await call(`/api/report/${failedRun.id}.md`)

  ok(failedReport.status === 409, '失败记录不出报告')

  const removedBroken = await call(`/api/sources?id=${brokenId}`, { method: 'DELETE' })

  ok(removedBroken.status === 200, '清理失败数据源')

  const removed = await call(`/api/sources?id=${sourceId}`, { method: 'DELETE' })

  ok(removed.status === 200, '删除数据源')

  const after = await call('/api/runs')

  ok(after.body.runs.every((item) => item.sourceId !== sourceId), '删除数据源同时清历史')

  rmSync(file, { force: true })
}

console.log('规则库维护')
{
  const before = await call('/api/rules?type=mysql')

  ok(before.body.rules.length === 38, `MySQL 规则 ${before.body.rules.length} 条`)
  ok(before.body.stats.total === 38, `MySQL 规则共 ${before.body.stats.total} 条`)
  ok(before.body.rules.every((rule) => rule.enabled), '默认全部启用')
  ok(before.body.rules.some((rule) => rule.defaultSeverity === 'high'), '规则带默认等级')

  const pgRules = await call('/api/rules?type=postgres')

  ok(pgRules.body.stats.total === 29, `切换类型统计随之变化（PostgreSQL ${pgRules.body.stats.total} 条）`)

  const chRules = await call('/api/rules?type=clickhouse')

  ok(chRules.body.stats.total === 14, `ClickHouse 规则库 ${chRules.body.stats.total} 条`)

  const tidbRules = await call('/api/rules?type=tidb')

  ok(tidbRules.body.stats.total === 38, `TiDB 归入 MySQL 规则库（${tidbRules.body.stats.total} 条）`)

  const off = await call('/api/rules', { method: 'POST', body: JSON.stringify({ id: 'MYSQL-DUR-01', enabled: false }) })

  ok(off.body.rule.enabled === false && off.body.rule.customized, '可以停用一条规则')

  const afterOff = await runAndWait({ demo: 'demo-mysql', persist: false })

  ok(!afterOff.job.result.findings.some((finding) => finding.ruleId === 'MYSQL-DUR-01'), '停用后不再产出该规则')

  const sev = await call('/api/rules', { method: 'POST', body: JSON.stringify({ id: 'MYSQL-USER-01', severity: 'low' }) })

  ok(sev.body.rule.severity === 'low', '可以覆盖规则等级')

  const afterSev = await runAndWait({ demo: 'demo-mysql', persist: false })
  const overridden = afterSev.job.result.findings.find((finding) => finding.ruleId === 'MYSQL-USER-01')

  ok(overridden?.severity === 'low', '覆盖后的等级进入巡检结果')

  const reset = await call('/api/rules', { method: 'POST', body: JSON.stringify({ reset: true }) })

  ok(reset.body.stats.customized === 0, '一键恢复默认')

  const afterReset = await runAndWait({ demo: 'demo-mysql', persist: false })

  ok(afterReset.job.result.findings.some((finding) => finding.ruleId === 'MYSQL-DUR-01'), '恢复后规则重新生效')
}

console.log('报告模板')
{
  const list = await call('/api/templates')

  ok(list.status === 200 && list.body.templates.length === 3, 'Markdown / HTML / Word 三套模板')
  ok(list.body.templates.some((item) => item.key === 'html' && item.body.includes('{{content}}')), '默认 HTML 模板带正文占位')
  ok(list.body.presets?.length === 5, '内置五套交付风格')
  ok(list.body.preset === 'classic', '默认经典风格')

  const preview = await call('/api/templates/preview?preset=enterprise')

  ok(preview.status === 200 && preview.body.preset === 'enterprise', '可以按风格生成模板预览')
  ok(preview.body.html.includes('签署确认') && preview.body.html.includes('演示数据'), '预览使用真实模板和演示巡检数据')

  const afterPreview = await call('/api/templates')

  ok(afterPreview.body.preset === 'classic', '生成预览不会切换当前模板')

  const saved = await call('/api/templates', {
    method: 'POST',
    body: JSON.stringify({ format: 'markdown', body: '# {{name}}\n\nCUSTOM-TPL\n\n{{content}}' }),
  })

  ok(saved.body.template.customized, '自定义模板已保存')

  const report = await call(`/api/report/${runId}.md`)

  ok(report.text.includes('CUSTOM-TPL'), '自定义模板进入导出结果')

  const reset = await call('/api/templates', { method: 'POST', body: JSON.stringify({ format: 'markdown', reset: true }) })

  ok(reset.body.template.customized === false, '恢复默认模板')

  const after = await call(`/api/report/${runId}.md`)

  ok(!after.text.includes('CUSTOM-TPL'), '恢复后回到内置版式')

  const switched = await call('/api/templates', { method: 'POST', body: JSON.stringify({ preset: 'enterprise' }) })

  ok(switched.body.preset === 'enterprise', '一键切换整组风格')
  ok(switched.body.templates.find((item) => item.key === 'html').body.includes('签署确认'), '企业版模板带签署栏')

  const entReport = await call(`/api/report/${runId}.html`)

  ok(entReport.text.includes('签署确认'), '切换后导出用新风格')

  await call('/api/templates', { method: 'POST', body: JSON.stringify({ preset: 'classic' }) })
}

console.log('定时巡检')
{
  const { computeNextRun, tickSchedules, clearRunning } = await import('../lib/schedule.js')
  const file = join(previewDir, 'schedule-smoke.db')
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(file)

  db.exec('CREATE TABLE IF NOT EXISTS t_s (id INTEGER, msg TEXT);')
  db.close()

  const source = await call('/api/sources', { method: 'POST', body: JSON.stringify({ name: '定时测试库', type: 'sqlite', file }) })
  const target = source.body.source.id
  const created = await call('/api/schedules', {
    method: 'POST',
    body: JSON.stringify({ name: '每天早上巡检', sourceId: target, mode: 'daily', time: '09:00', weekdays: [1, 3, 5], intervalMinutes: 30 }),
  })
  const schedule = created.body.schedule

  ok(created.status === 200 && schedule.id, '新增每日计划')
  ok(schedule.nextRunAt > Date.now() && new Date(schedule.nextRunAt).getHours() === 9 && new Date(schedule.nextRunAt).getMinutes() === 0, '下次时间落在下一个 09:00')
  ok(schedule.sourceName === '定时测试库' && schedule.sourceType === 'sqlite', '计划带数据源名称')

  const list = await call('/api/schedules')

  ok(list.body.schedules.length === 1, '计划列表 1 条')

  const weekly = computeNextRun({ mode: 'weekly', time: '09:00', weekdays: [new Date().getDay() === 0 ? 7 : new Date().getDay()] }, Date.now())
  const weeklyDate = new Date(weekly)

  ok(weekly > Date.now() && [1, 2, 3, 4, 5, 6, 7].includes(weeklyDate.getDay() === 0 ? 7 : weeklyDate.getDay()), '每周模式算出下一个选中星期')
  ok(computeNextRun({ mode: 'once', at: Date.now() - 1000 }) === null, '仅一次已过期返回空')

  const interval = computeNextRun({ mode: 'interval', intervalMinutes: 30, lastRunAt: Date.now() - 10 * 60_000 }, Date.now())

  ok(interval - Date.now() > 19 * 60_000 && interval - Date.now() < 21 * 60_000, '间隔模式从上次执行起算')

  const paused = await call('/api/schedules', { method: 'POST', body: JSON.stringify({ ...schedule, enabled: false }) })

  ok(paused.body.schedule.enabled === false && paused.body.schedule.nextRunAt === null, '暂停后不再有下次时间')

  const resumed = await call('/api/schedules', { method: 'POST', body: JSON.stringify({ ...schedule, enabled: true }) })

  ok(resumed.body.schedule.nextRunAt > Date.now(), '重新启用后恢复下次时间')

  const badInterval = await call('/api/schedules', { method: 'POST', body: JSON.stringify({ name: 'x', sourceId: target, mode: 'interval', intervalMinutes: 1 }) })

  ok(badInterval.status === 400 && /至少 5/.test(badInterval.body.error), '间隔小于 5 分钟被拒绝')

  const noSource = await call('/api/schedules', { method: 'POST', body: JSON.stringify({ name: 'x', sourceId: 'nope', mode: 'daily', time: '09:00' }) })

  ok(noSource.status === 400, '数据源不存在被拒绝')

  // 立即执行：走任务流，完成后计划状态回写
  const nowCreated = await call(`/api/schedules/${encodeURIComponent(schedule.id)}/run`, { method: 'POST' })
  let nowJob = nowCreated.body.job

  for (let i = 0; i < 400 && nowJob?.status === 'running'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 40))
    nowJob = (await call(`/api/jobs/${nowJob.id}`)).body.job
  }

  const now = { created: nowCreated, job: nowJob }

  ok(now.created.status === 202 && now.job.status === 'done', '立即执行计划并完成')
  ok(now.job.result.trigger === 'schedule' && now.job.result.scheduleId === schedule.id, '结果标记为定时触发')

  const after = await call('/api/schedules')
  const updated = after.body.schedules.find((item) => item.id === schedule.id)

  ok(updated.lastStatus === 'success' && updated.runCount === 1 && typeof updated.lastScore === 'number', '计划回写最近状态与次数')
  ok(updated.nextRunAt > Date.now(), '执行后下次时间仍在未来')

  const scheduledRuns = (await call(`/api/runs?sourceId=${encodeURIComponent(target)}`)).body.runs

  ok(scheduledRuns.some((item) => item.trigger === 'schedule'), '历史摘要带定时标记')

  // 调度器：到期计划会被触发，并跳过未开补跑的错过任务
  const { readState, writeState } = await import('../lib/store.js')
  const state = readState()

  state.schedules = state.schedules.map((item) => (item.id === schedule.id ? { ...item, nextRunAt: Date.now() - 1000, catchUp: true } : item))
  writeState(state)
  clearRunning()

  const fired = []
  const triggered = await tickSchedules(async (item) => { fired.push(item.id) }, { startedAt: Date.now() - 60_000 })

  await new Promise((resolve) => setTimeout(resolve, 50))

  ok(triggered.includes(schedule.id) && fired.includes(schedule.id), '到期计划被调度器触发')

  const missed = readState().schedules.map((item) => (item.id === schedule.id ? { ...item, catchUp: false, nextRunAt: Date.now() - 120_000 } : item))

  writeState({ ...readState(), schedules: missed })
  clearRunning()

  // 启动时间设为 60 秒前：计划时间早于「启动 - 20 秒」，属于关闭期间错过的任务
  const skipped = await tickSchedules(async () => { fired.push('should-not-run') }, { startedAt: Date.now() - 60_000 })

  ok(skipped.length === 0 && !fired.includes('should-not-run'), '未开补跑的错过任务只推进时间不执行')
  ok(readState().schedules.find((item) => item.id === schedule.id).nextRunAt > Date.now(), '错过后下次时间已推进')

  const removed = await call(`/api/schedules?id=${encodeURIComponent(schedule.id)}`, { method: 'DELETE' })

  ok(removed.status === 200 && (await call('/api/schedules')).body.schedules.length === 0, '删除计划')

  await call(`/api/sources?id=${encodeURIComponent(target)}`, { method: 'DELETE' })
}

console.log('agent 工具')
{
  ok(tools.length === 2, '注册了两个工具')
  ok(tools.some((tool) => tool.name === 'dbcheck_inspect'), 'dbcheck_inspect 就绪')

  const inspect = tools.find((tool) => tool.name === 'dbcheck_inspect')
  const value = await inspect.execute({ demo: 'demo-postgres' })

  ok(value.score > 0 && value.report.includes('巡检报告'), '工具返回评分与报告')
  ok(value.findings.length > 0, '工具返回风险清单')

  const sourcesTool = tools.find((tool) => tool.name === 'dbcheck_sources')
  const list = await sourcesTool.execute({})

  ok(Array.isArray(list.sources), 'dbcheck_sources 返回数组')
}

server.close()

if (failed) {
  console.error(`\n${failed} 项接口自检未通过`)
  process.exit(1)
}

console.log('\n接口自检全部通过')