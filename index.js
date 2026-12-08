/**
 * @description: Host 半片：注册 /dbcheck/api/* 路由，并把巡检能力挂成 agent 工具 dbcheck_inspect。
 *
 *   GET    /dbcheck/api/meta                    → 版本、数据目录、驱动状态、演示实例、规则数
 *   GET    /dbcheck/api/changelog               → 更新历史（读 CHANGELOG.md，按版本切分）
 *   GET    /dbcheck/api/qr                      → 联系方式二维码图片（PNG）
 *   GET    /dbcheck/api/sources                 → 数据源清单（不含密码）
 *   POST   /dbcheck/api/sources                 → 新增 / 更新数据源
 *   DELETE /dbcheck/api/sources?id=             → 删除数据源及其历史
 *   POST   /dbcheck/api/test                    → 测试连接
 *   POST   /dbcheck/api/run                     → { sourceId } 或 { demo } 跑一次巡检
 *   GET    /dbcheck/api/runs?sourceId=          → 历史摘要
 *   GET    /dbcheck/api/runs/:id                → 一次巡检的完整结果
 *   DELETE /dbcheck/api/runs/:id                → 删除一条历史
 *   GET    /dbcheck/api/report/:id.md|.html|.docx|.pdf → 下载报告
 *   GET    /dbcheck/api/rules?type=             → 规则清单（面板「规则库」用）
 *   GET    /dbcheck/api/templates               → 报告模板清单
 *   GET    /dbcheck/api/templates/preview?preset= → 用演示数据预览指定风格
 *   POST   /dbcheck/api/templates               → 保存 / 恢复默认模板
 *   GET    /dbcheck/api/schedules               → 定时巡检计划
 *   POST   /dbcheck/api/schedules               → 新增 / 更新计划（含启停）
 *   DELETE /dbcheck/api/schedules?id=           → 删除计划
 *   POST   /dbcheck/api/schedules/:id/run       → 立即按计划跑一次
 *
 * 定时巡检由内存 ticker（每 20 秒）驱动，到点后台执行并写入历史（trigger=schedule）；
 * Harness 关闭期间错过的任务默认跳过，计划勾选「补跑」后会在启动后补一次。
 *
 * 只读：所有采集 SQL 均为 SELECT / SHOW / PRAGMA，不会修改目标库。
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { uid } from './lib/util.js'
import { runInspection } from './lib/engine.js'
import { PRESET_MAP, TEMPLATE_VARIABLES, reportDocx, reportHtml, reportMarkdown } from './lib/report.js'
import { htmlToPdf } from './lib/pdf.js'
import { currentPreset, presetList, resetTemplate, saveTemplate, selectPreset, templateFor, templateList } from './lib/templateconfig.js'
import { listSchedules, markScheduleRun, removeSchedule, startScheduler, upsertSchedule } from './lib/schedule.js'
import { DEMO_SOURCES, demoContext } from './lib/demo.js'
import { collectOf, engineList, familyOf, ruleGroups, testOf } from './lib/collect/registry.js'
import { addFailedRun, addRun, dataDir, getRun, getSource, listRuns, listSources, readState, removeRun, removeSource, stateSize, upsertSource } from './lib/store.js'
import { createJob, failJob, finishJob, getJob, pushLog, snapshot, stepJob } from './lib/jobs.js'
import { withProgress } from './lib/progress.js'
import { ruleConfigFor, ruleList, ruleStats, resetRules, setRuleOverride, SEVERITIES } from './lib/ruleconfig.js'

/** 插件包名（路由段与 Client 模块 id 共用） */
export const name = 'dsh-dbcheck'

/** 路由前缀 */
const ROUTE_PREFIX = '/dbcheck'

/** 请求体上限 */
const MAX_BODY = 256 * 1024

/** 单次巡检的时间上限 */
const RUN_TIMEOUT = 60_000

/** 支持的数据库类型：由 lib/types.js + 注册表推导，新增库不用改这里 */
const TYPES = engineList()

/** 包信息 */
let pkg = { version: '0.0.0' }

/** 按插件目录解析依赖，判断驱动是否就绪 */
const requireFromPlugin = createRequire(import.meta.url)

try {
  pkg = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'package.json'), 'utf8'))
} catch {
  // 打包后读不到 package.json 不影响功能
}

/** 更新历史：随包发布 CHANGELOG.md，按 ## 版本标题切成列表 */
let changelog = []

try {
  const text = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'CHANGELOG.md'), 'utf8')

  changelog = text.split(/^## /m).slice(1).map((block) => {
    const lines = block.trim().split('\n')
    const heading = lines.shift().trim()
    const matched = heading.match(/^(v?\d+\.\d+\.\d+)\s*(.*)$/)

    return {
      version: matched ? matched[1] : heading,
      date: matched ? matched[2] : '',
      body: lines.join('\n').trim(),
    }
  })
} catch {
  // 缺 CHANGELOG 时返回空列表，前端显示兜底文案
}

/** 联系方式二维码：随包发布，供「关于我们」页展示 */
let qrImage = null

try {
  qrImage = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'docs', 'images', 'wechat-qr.png'))
} catch {
  // 打包后缺图片时前端隐藏二维码，不影响其它功能
}

/**
 * 写 JSON 响应
 * @param {import('node:http').ServerResponse} res 响应
 * @param {number} status 状态码
 * @param {unknown} body 响应体
 */
function sendJson(res, status, body) {
  const payload = JSON.stringify(body)

  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

/**
 * 旧版鉴权钩子（DSH < 0.2.2-rc.2）
 * @param {import('@deepseek-ai/cordis').Context} ctx Cordis 上下文
 * @returns {((req: import('node:http').IncomingMessage) => number|undefined)|null} 鉴权函数
 */
function legacyRejection(ctx) {
  const connection = ctx.get('connection')
  const rejection = connection?.requestRejection

  if (typeof rejection !== 'function') return null

  return (req) => rejection.call(connection, { headers: req.headers })
}

/**
 * 读 JSON 请求体
 * @param {import('node:http').IncomingMessage} req 请求
 * @returns {Promise<object>} 解析结果
 */
async function readJson(req) {
  const chunks = []
  let size = 0

  for await (const chunk of req) {
    size += chunk.length

    if (size > MAX_BODY) throw new Error('请求体过大')

    chunks.push(chunk)
  }

  if (!chunks.length) return {}

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Error('请求体不是合法 JSON')
  }
}

/**
 * 驱动可用性（不抛错）
 * @returns {Record<string, boolean>} 状态；clickhouse / redis 走内置 fetch 与 net，恒为可用
 */
function drivers() {
  const probe = (id) => {
    try {
      requireFromPlugin.resolve(id)

      return true
    } catch {
      return false
    }
  }

  const nodeMajor = Number(process.versions.node.split('.')[0])
  const canLoad = (id) => {
    try {
      requireFromPlugin(id)

      return true
    } catch {
      return false
    }
  }

  return {
    mysql: probe('mysql2'),
    pg: probe('pg'),
    sqlite: nodeMajor > 22 || (nodeMajor === 22 && Number(process.versions.node.split('.')[1]) >= 5),
    clickhouse: typeof fetch === 'function',
    redis: true,
    oracledb: probe('oracledb'),
    mssql: probe('mssql'),
    mongodb: probe('mongodb'),
    dmdb: probe('dmdb'),
    ibm_db: canLoad('ibm_db'),
  }
}

/**
 * 给一次运行套超时
 * @param {Promise<object>} task 任务
 * @param {number} ms 超时
 * @returns {Promise<object>} 结果
 */
function withTimeout(task, ms) {
  return Promise.race([
    task,
    new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error(`巡检超时（超过 ${Math.round(ms / 1000)} 秒），请检查网络与数据库负载`)), ms)

      timer.unref?.()
    }),
  ])
}

/**
 * 把数据源补齐成连接参数（编辑时密码可留空，沿用旧值）
 * @param {object} body 请求体
 * @returns {object} 数据源
 */
function resolveSource(body) {
  if (body.id) {
    const stored = getSource(body.id)

    if (!stored) throw new Error('数据源不存在')

    return {
      ...stored,
      ...Object.fromEntries(Object.entries(body).filter(([, value]) => value !== '' && value !== undefined && value !== null)),
      password: body.password || stored.password,
    }
  }

  return body
}

/**
 * 采集 + 评估 + 落库
 * @param {object} source 数据源
 * @param {boolean=} persist 是否写入历史（演示实例默认不写）
 * @param {object=} job 进度任务（面板巡检时传入；工具调用不需要）
 * @param {object=} extra 附加到结果上的标记（trigger / scheduleId）
 * @returns {Promise<object>} 巡检结果
 */
async function runOne(source, persist = true, job = null, extra = null) {
  const startedAt = Date.now()
  const type = source.demo ? (DEMO_SOURCES.find((item) => item.id === source.id)?.type ?? 'mysql') : source.type
  const step = (label) => {
    if (job) stepJob(job, label)
  }
  const log = (level, message, detail) => {
    if (job) pushLog(job, level, message, detail)
  }

  step('连接数据库')

  if (source.demo) {
    log('info', '使用内置演示数据，不会连接真实数据库')
  } else {
    log('info', `连接 ${type} ${source.host || source.file || ''}${source.port ? `:${source.port}` : ''}`, source.database ? `默认库 ${source.database}` : '')
  }

  let ctx

  try {
    ctx = await withProgress(
      { step, log },
      async () => {
        if (source.demo) return demoContext(source.id)

        return collectOf(type)(source)
      },
    )
  } catch (error) {
    log('error', '连接或采集失败', error?.message ?? String(error))
    throw error
  }

  log('info', `采集完成，版本 ${ctx.version || '未知'}`, `${(ctx.tables ?? []).length} 张表`)

  const result = runInspection({
    type,
    ctx,
    source,
    startedAt,
    rules: ruleConfigFor(type),
    onStep: (label) => {
      step(label)
      log('info', label)
    },
  })

  step('写入历史')

  result.logs = job ? job.logs.slice(-80) : []

  if (extra) Object.assign(result, extra)

  const saved = persist ? addRun(result) : result

  log('success', '巡检记录已保存', persist ? '可在「巡检历史」里回看' : '演示结果不写入历史')

  return saved
}

/**
 * 后台执行一次巡检并维护任务状态
 * @param {object} job 任务
 * @param {object} source 数据源
 * @param {boolean} persist 是否写历史
 * @param {object=} extra 附加标记（trigger / scheduleId）
 * @returns {Promise<void>} 完成
 */
async function executeJob(job, source, persist, extra = null) {
  try {
    const result = await withTimeout(runOne(source, persist, job, extra), RUN_TIMEOUT)

    finishJob(job, result)
  } catch (error) {
    failJob(job, error)

    if (persist && source.id) {
      try {
        addFailedRun({
          id: job.id,
          sourceId: source.id,
          name: source.name,
          type: source.type,
          startedAt: job.startedAt,
          finishedAt: Date.now(),
          error: job.error,
          logs: job.logs,
          demo: Boolean(source.demo),
          trigger: extra?.trigger,
          scheduleId: extra?.scheduleId,
        })
      } catch {
        // 落库失败不应覆盖原始错误
      }
    }
  }
}

/**
 * 按定时计划在后台跑一次（不弹进度框，结果写历史并回写计划状态）
 * @param {object} schedule 计划
 * @returns {Promise<void>} 完成
 */
async function runScheduled(schedule) {
  const source = getSource(schedule.sourceId)
  const extra = { trigger: 'schedule', scheduleId: schedule.id }
  const begin = Date.now()

  if (!source) {
    markScheduleRun(schedule.id, { status: 'failed', error: '数据源不存在，可能已被删除' })
    return
  }

  const job = createJob({ sourceId: source.id, name: source.name, type: source.type, demo: false })

  pushLog(job, 'info', `由定时计划「${schedule.name}」触发`)

  await executeJob(job, source, schedule.persist !== false, extra)

  const failed = job.status === 'failed'
  const outcome = {
    status: failed ? 'failed' : 'success',
    runId: job.result?.id ?? (failed ? job.id : null),
    score: failed ? null : job.result?.score ?? null,
    error: failed ? job.error : undefined,
  }

  markScheduleRun(schedule.id, outcome)
  ctx_logger?.(`[dbcheck] 定时巡检「${schedule.name}」${failed ? '失败' : `完成 ${outcome.score} 分`}，耗时 ${Date.now() - begin} ms`)
}

/** 宿主日志（apply 时注入） */
let ctx_logger = null

/**
 * 处理一次 API 请求
 * @param {import('@deepseek-ai/cordis').Context} ctx Cordis 上下文
 * @param {import('node:http').IncomingMessage} req 请求
 * @param {import('node:http').ServerResponse} res 响应
 * @param {URL} url 解析后的地址
 * @param {string} rest 前缀后的路径
 */
async function route(ctx, req, res, url, rest) {
  const method = (req.method ?? 'GET').toUpperCase()

  if (rest === '/api/meta') {
    const counts = ruleGroups().map((group) => ({ key: group.key, rules: group.ruleCount }))
    const ruleTotal = ruleGroups().reduce((sum, group) => sum + group.ruleCount, 0)

    sendJson(res, 200, {
      version: pkg.version,
      dataDir: dataDir(),
      stateSize: stateSize(),
      types: TYPES,
      typeCount: TYPES.length,
      families: ruleGroups(),
      familyOf: Object.fromEntries(TYPES.map((type) => [type.key, familyOf(type.key)])),
      drivers: drivers(),
      demos: DEMO_SOURCES,
      ruleCounts: counts,
      ruleStats: ruleStats(),
      totalRules: ruleTotal,
    })
    return
  }

  if (rest === '/api/changelog') {
    sendJson(res, 200, { versions: changelog })
    return
  }

  if (rest === '/api/qr') {
    if (!qrImage) {
      sendJson(res, 404, { error: '二维码图片不存在' })
      return
    }

    res.writeHead(200, {
      'content-type': 'image/png',
      'content-length': qrImage.length,
      'cache-control': 'public, max-age=86400',
    })
    res.end(qrImage)
    return
  }

  if (rest === '/api/rules') {
    if (method === 'GET') {
      const type = url.searchParams.get('type') ?? undefined

      sendJson(res, 200, {
        rules: ruleList(type ?? undefined),
        stats: ruleStats(type ?? undefined),
        severities: SEVERITIES,
      })
      return
    }

    if (method === 'POST') {
      const body = await readJson(req)

      if (body.reset) {
        resetRules()
        sendJson(res, 200, { ok: true, rules: ruleList(body.type ?? undefined), stats: ruleStats(body.type ?? undefined) })
        return
      }

      if (!body.id) throw new Error('缺少规则 ID')

      const rule = setRuleOverride(body.id, { enabled: body.enabled, severity: body.severity })

      sendJson(res, 200, { rule, stats: ruleStats(body.type ?? undefined) })
      return
    }

    sendJson(res, 405, { error: '只支持 GET / POST' })
    return
  }

  if (rest === '/api/sources') {
    if (method === 'GET') {
      sendJson(res, 200, { sources: listSources() })
      return
    }

    if (method === 'POST') {
      const body = await readJson(req)
      const saved = upsertSource(body, uid('src_'))

      sendJson(res, 200, { source: saved })
      return
    }

    if (method === 'DELETE') {
      const id = url.searchParams.get('id') ?? ''
      const removed = removeSource(id)

      sendJson(res, removed ? 200 : 404, removed ? { ok: true } : { error: '数据源不存在' })
      return
    }

    sendJson(res, 405, { error: '只支持 GET / POST / DELETE' })
    return
  }

  if (rest === '/api/test') {
    if (method !== 'POST') {
      sendJson(res, 405, { error: '只支持 POST' })
      return
    }

    const body = await readJson(req)
    const source = resolveSource(body)
    const type = source.type ?? 'mysql'
    const result = await withTimeout(testOf(type)(source), 20_000)

    sendJson(res, 200, result)
    return
  }

  if (rest === '/api/run') {
    if (method !== 'POST') {
      sendJson(res, 405, { error: '只支持 POST' })
      return
    }

    const body = await readJson(req)
    let source

    if (body.demo) {
      source = DEMO_SOURCES.find((item) => item.id === body.demo)

      if (!source) throw new Error('没有这个演示实例')
      source = { ...source, demo: true }
    } else {
      if (!body.sourceId) throw new Error('缺少 sourceId')
      source = getSource(body.sourceId)

      if (!source) throw new Error('数据源不存在，可能已被删除')
    }

    const persist = body.persist === undefined ? !body.demo : Boolean(body.persist)
    const job = createJob({
      sourceId: source.id,
      name: source.name,
      type: source.demo ? (DEMO_SOURCES.find((item) => item.id === source.id)?.type ?? 'mysql') : source.type,
      demo: Boolean(source.demo),
    })
    const task = executeJob(job, source, persist)

    // sync=1：脚本/自检用，等巡检跑完直接拿结果
    if (body.sync) {
      await withTimeout(task, RUN_TIMEOUT)
      sendJson(res, job.status === 'failed' ? 500 : 200, snapshot(job))
      return
    }

    // 后台跑，界面轮询 /api/jobs/:id 看进度与日志
    task.catch(() => {})

    sendJson(res, 202, { job: snapshot(job, { withResult: false }) })
    return
  }

  if (rest.startsWith('/api/jobs/')) {
    const id = decodeURIComponent(rest.slice('/api/jobs/'.length))
    const job = getJob(id)

    if (!job) {
      sendJson(res, 404, { error: '任务不存在或已过期（重启 Harness 后任务会清空）' })
      return
    }

    sendJson(res, 200, { job: snapshot(job) })
    return
  }

  if (rest === '/api/runs' && method === 'GET') {
    sendJson(res, 200, { runs: listRuns(url.searchParams.get('sourceId') ?? undefined) })
    return
  }

  if (rest.startsWith('/api/runs/')) {
    const id = decodeURIComponent(rest.slice('/api/runs/'.length))

    if (method === 'GET') {
      const run = getRun(id)

      sendJson(res, run ? 200 : 404, run ? { result: run } : { error: '记录不存在' })
      return
    }

    if (method === 'DELETE') {
      const removed = removeRun(id)

      sendJson(res, removed ? 200 : 404, removed ? { ok: true } : { error: '记录不存在' })
      return
    }
  }

  if (rest.startsWith('/api/report/')) {
    const fileName = rest.slice('/api/report/'.length)
    const match = fileName.match(/^(.+)\.(md|html|docx|pdf)$/)

    if (!match) {
      sendJson(res, 404, { error: '报告地址不正确' })
      return
    }

    const run = getRun(decodeURIComponent(match[1]))

    if (!run) {
      sendJson(res, 404, { error: '巡检记录不存在' })
      return
    }

    if (run.status === 'failed') {
      sendJson(res, 409, { error: '这次巡检失败了，没有可导出的报告；可以在历史里查看失败日志' })
      return
    }

    const format = match[2]
    const date = new Date(run.finishedAt).toISOString().slice(0, 10)
    const safeName = `dbcheck-${String(run.name).replace(/[\\/:*?"<>|\s]+/g, '_')}-${date}`
    const asciiName = `dbcheck-report-${date}.${format}`

    if (format === 'html') {
      const html = reportHtml(run, templateFor('html'))

      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-length': Buffer.byteLength(html),
        'cache-control': 'no-store',
      })
      res.end(html)
      return
    }

    if (format === 'docx') {
      const buffer = reportDocx(run, templateFor('word'))

      res.writeHead(200, {
        'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'content-disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(`${safeName}.docx`)}`,
        'content-length': buffer.length,
        'cache-control': 'no-store',
      })
      res.end(buffer)
      return
    }

    if (format === 'pdf') {
      const buffer = await htmlToPdf(reportHtml(run, templateFor('html')))

      res.writeHead(200, {
        'content-type': 'application/pdf',
        'content-disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(`${safeName}.pdf`)}`,
        'content-length': buffer.length,
        'cache-control': 'no-store',
      })
      res.end(buffer)
      return
    }

    const markdown = reportMarkdown(run, templateFor('markdown'))

    res.writeHead(200, {
      'content-type': 'text/markdown; charset=utf-8',
      'content-disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(`${safeName}.md`)}`,
      'content-length': Buffer.byteLength(markdown),
      'cache-control': 'no-store',
    })
    res.end(markdown)
    return
  }

  if (rest === '/api/templates/preview') {
    if (req.method !== 'GET') {
      sendJson(res, 405, { error: '只支持 GET' })
      return
    }

    const key = url.searchParams.get('preset') || currentPreset()
    const preset = PRESET_MAP[key]

    if (!preset) throw new Error('不支持的模板风格')

    const source = DEMO_SOURCES[0]
    const result = runInspection({ type: source.type, ctx: demoContext(source.id), source })

    sendJson(res, 200, {
      preset: key,
      label: preset.label,
      html: reportHtml(result, preset.templates.html),
    })
    return
  }

  if (rest === '/api/templates') {
    if (req.method === 'GET') {
      sendJson(res, 200, {
        templates: templateList(),
        variables: TEMPLATE_VARIABLES,
        presets: presetList(),
        preset: currentPreset(),
      })
      return
    }

    if (req.method === 'POST') {
      const body = await readJson(req)

      if (body.preset) {
        const result = selectPreset(body.preset)

        sendJson(res, 200, { ok: true, ...result })
        return
      }

      if (!body.format) throw new Error('缺少模板格式')

      const template = body.reset ? resetTemplate(body.format) : saveTemplate(body.format, body.body)

      sendJson(res, 200, { ok: true, template, presets: presetList(), preset: currentPreset() })
      return
    }

    sendJson(res, 405, { error: '只支持 GET / POST' })
    return
  }

  if (rest === '/api/schedules') {
    if (method === 'GET') {
      sendJson(res, 200, { schedules: listSchedules() })
      return
    }

    if (method === 'POST') {
      const body = await readJson(req)
      const schedule = upsertSchedule(body)

      sendJson(res, 200, { schedule: listSchedules().find((item) => item.id === schedule.id) ?? schedule })
      return
    }

    if (method === 'DELETE') {
      const id = url.searchParams.get('id') ?? ''
      const removed = removeSchedule(id)

      sendJson(res, removed ? 200 : 404, removed ? { ok: true } : { error: '计划不存在' })
      return
    }

    sendJson(res, 405, { error: '只支持 GET / POST / DELETE' })
    return
  }

  if (rest.startsWith('/api/schedules/') && rest.endsWith('/run')) {
    if (method !== 'POST') {
      sendJson(res, 405, { error: '只支持 POST' })
      return
    }

    const id = decodeURIComponent(rest.slice('/api/schedules/'.length, -'/run'.length))
    const schedule = listSchedules().find((item) => item.id === id)

    if (!schedule) {
      sendJson(res, 404, { error: '计划不存在' })
      return
    }

    const source = getSource(schedule.sourceId)

    if (!source) {
      sendJson(res, 400, { error: '这个计划绑定的数据源已不存在，请编辑计划或重新选择数据源' })
      return
    }

    // 「立即执行」走和手动巡检一样的任务流，界面可以看进度；不改变计划的下次时间
    const job = createJob({ sourceId: source.id, name: source.name, type: source.type, demo: false })

    pushLog(job, 'info', `手动触发计划「${schedule.name}」`)
    executeJob(job, source, schedule.persist !== false, { trigger: 'schedule', scheduleId: schedule.id })
      .then(() => {
        markScheduleRun(id, {
          status: job.status === 'failed' ? 'failed' : 'success',
          runId: job.result?.id ?? job.id,
          score: job.result?.score ?? null,
          error: job.status === 'failed' ? job.error : undefined,
        })
      })
      .catch(() => {})

    sendJson(res, 202, { job: snapshot(job, { withResult: false }) })
    return
  }

  sendJson(res, 404, { error: '接口不存在' })
}

/**
 * 注册 HTTP 路由
 * @param {import('@deepseek-ai/cordis').Context} ctx Cordis 上下文
 */
function registerRoutes(ctx) {
  const rejectLegacy = legacyRejection(ctx)

  const handler = async (req, res) => {
    try {
      const rejection = rejectLegacy?.(req)

      if (rejection) {
        sendJson(res, rejection, { error: '未授权' })
        return
      }

      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const rest = url.pathname.slice(ROUTE_PREFIX.length)

      await route(ctx, req, res, url, rest)
    } catch (error) {
      if (res.headersSent) {
        res.end()
        return
      }

      ctx.logger?.warn?.(`[dbcheck] 路由异常：${error?.message ?? error}`)
      sendJson(res, 400, { error: String(error?.message ?? error) })
    }
  }

  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler, auth: 'required' }),
    'dsh-dbcheck: /dbcheck routes',
  )
}

/**
 * 记录一次巡检的工具返回值
 * @param {object} result 巡检结果
 * @param {boolean} withMarkdown 是否带完整报告
 * @returns {object} 返回值
 */
function toolPayload(result, withMarkdown = true) {
  return {
    summary: result.summary,
    score: result.score,
    grade: result.gradeLabel,
    counts: result.counts,
    dimensions: result.dimensions.map((dimension) => ({ label: dimension.label, score: dimension.score })),
    findings: result.findings.map((finding) => ({
      title: finding.title,
      severity: finding.severity,
      dimension: finding.dimension,
      detail: finding.detail,
      recommendation: finding.recommendation,
      fixSql: finding.fixSql,
    })),
    warnings: result.warnings,
    report: withMarkdown ? reportMarkdown(result) : undefined,
  }
}

/**
 * 注册 agent 工具：模型可以直接在会话里跑巡检
 * @param {import('@deepseek-ai/cordis').Context} ctx Cordis 上下文
 */
function registerTool(ctx) {
  ctx.tools.register({
    name: 'dbcheck_inspect',
    description:
      '对数据库跑一次只读巡检：采集元数据、配置、性能、会话、锁、表容量与安全配置，按内置规则给出健康评分、风险清单（含证据与参考 SQL）。支持 MySQL 系（MySQL/MariaDB/TiDB/OceanBase/GBase）、PostgreSQL 系（PostgreSQL/KingbaseES/openGauss/HighGo/UXDB/Vastbase/IvorySQL）、SQLite、ClickHouse、Redis。当用户问「数据库有没有问题」「帮我巡检一下」「这个库为什么慢」时使用。',
    parameters: {
      type: 'object',
      properties: {
        sourceId: { type: 'string', description: '已保存数据源 ID（可先用 dbcheck_sources 查）' },
        sourceName: { type: 'string', description: '按名称模糊匹配已保存数据源' },
        demo: { type: 'string', enum: DEMO_SOURCES.map((item) => item.id), description: '跑演示实例，不需要真实数据库' },
        connection: {
          type: 'object',
          description: '一次性连接（不落盘，适合临时排查）',
          properties: {
            type: { type: 'string', enum: TYPES.map((item) => item.key) },
            host: { type: 'string' },
            port: { type: 'number' },
            user: { type: 'string' },
            password: { type: 'string' },
            database: { type: 'string' },
            file: { type: 'string', description: 'SQLite 文件绝对路径' },
            ssl: { type: 'boolean' },
          },
          additionalProperties: false,
        },
        withReport: { type: 'boolean', description: '是否返回完整 Markdown 报告（默认 true）' },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          summary: { type: 'string' },
          score: { type: 'number' },
          grade: { type: 'string' },
          counts: { type: 'object', additionalProperties: true },
          report: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value?.report ?? value?.summary ?? '巡检失败' }],
    },
    async execute(args) {
      let source

      if (args?.demo) {
        const demo = DEMO_SOURCES.find((item) => item.id === args.demo)

        if (!demo) throw new Error('没有这个演示实例')
        source = { ...demo, demo: true }
      } else if (args?.sourceId) {
        source = getSource(args.sourceId)

        if (!source) throw new Error('数据源不存在')
      } else if (args?.sourceName) {
        const state = readState()
        const keyword = String(args.sourceName)

        source = state.sources.find((item) => item.name.includes(keyword))
          ?? state.sources.find((item) => String(item.host).includes(keyword))

        if (!source) throw new Error(`没有找到名称包含「${keyword}」的数据源`)
      } else if (args?.connection) {
        source = { ...args.connection, name: args.connection.name ?? `${args.connection.type ?? 'mysql'} 临时巡检` }
      } else {
        throw new Error('请提供 demo、sourceId、sourceName 或 connection 之一')
      }

      const result = await withTimeout(runOne(source, !source.demo), RUN_TIMEOUT)

      return toolPayload(result, args?.withReport !== false)
    },
  })

  ctx.tools.register({
    name: 'dbcheck_sources',
    description: '列出现已保存的数据库巡检数据源（不含密码），以及每个数据源最近一次巡检的评分。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'object', additionalProperties: true, properties: { sources: { type: 'array', items: { type: 'object', additionalProperties: true } } } },
      render: (_args, value) => [{
        type: 'text',
        text: value?.sources?.length
          ? value.sources.map((item) => `- ${item.name}（${item.type} ${item.host}${item.port ? `:${item.port}` : ''}）最近评分 ${item.lastScore ?? '未巡检'}`).join('\n')
          : '还没有配置数据源，可以在面板「数据源」里添加。',
      }],
    },
    async execute() {
      return { sources: listSources() }
    },
  })
}

/**
 * 插件入口
 * @param {import('@deepseek-ai/cordis').Context} ctx Cordis 上下文
 */
export function apply(ctx) {
  ctx_logger = (message) => ctx.logger?.info?.(message)
  registerRoutes(ctx)

  ctx.inject(['tools'], (scope) => registerTool(scope))

  // 定时巡检：插件卸载时停掉 ticker
  ctx.effect(
    () => {
      const scheduler = startScheduler(
        (schedule) => runScheduled(schedule),
        (message) => ctx.logger?.warn?.(`[dbcheck] 定时调度异常：${message}`),
      )

      return () => scheduler.stop()
    },
    'dsh-dbcheck: schedule ticker',
  )
}

/** 依赖 Web 承载服务 */
export const inject = ['webServer']