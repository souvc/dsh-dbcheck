/**
 * 巡检任务（job）：把一次巡检拆成可观察的步骤流。
 * 任务只存在内存里（重启即清空），完成后结果仍走历史落库；
 * 这样界面可以边跑边看进度和日志，失败也能拿到完整现场。
 */
import { uid } from './util.js'

/** 内存里最多同时保留的任务数 */
const MAX_JOBS = 24

/** 单条日志最长字符 */
const MAX_LOG = 400

/** 细节最长字符 */
const MAX_DETAIL = 1600

/** 每个任务最多保留的日志条数 */
const MAX_LOGS = 200

/** 任务表 */
const jobs = new Map()

/**
 * 截断
 * @param {unknown} value 值
 * @param {number} max 上限
 * @returns {string} 结果
 */
function clip(value, max) {
  const text = String(value ?? '')

  return text.length > max ? `${text.slice(0, max)}…` : text
}

/**
 * 清理过老的任务：保留最近的 MAX_JOBS 条，正在跑的不删
 */
function prune() {
  if (jobs.size <= MAX_JOBS) return

  const finished = [...jobs.values()]
    .filter((job) => job.status !== 'running')
    .sort((left, right) => left.startedAt - right.startedAt)

  while (jobs.size > MAX_JOBS && finished.length) {
    jobs.delete(finished.shift().id)
  }
}

/**
 * 新建任务
 * @param {{sourceId?: string, name?: string, type?: string, demo?: boolean}} meta 元信息
 * @returns {object} 任务
 */
export function createJob(meta) {
  const now = Date.now()
  const job = {
    id: uid('job_'),
    sourceId: meta.sourceId ?? '',
    name: meta.name ?? '数据库',
    type: meta.type ?? 'mysql',
    demo: Boolean(meta.demo),
    status: 'running',
    startedAt: now,
    finishedAt: null,
    percent: 4,
    step: '准备巡检',
    steps: [{ label: '准备巡检', status: 'running', at: now, ms: 0 }],
    logs: [],
    result: null,
    error: null,
    lastStep: '准备巡检',
  }

  jobs.set(job.id, job)
  prune()
  pushLog(job, 'info', `开始巡检「${job.name}」`)

  return job
}

/**
 * 取任务
 * @param {string} id 任务 ID
 * @returns {object|undefined} 任务
 */
export function getJob(id) {
  return jobs.get(id)
}

/**
 * 记一条日志
 * @param {object} job 任务
 * @param {'info'|'warn'|'error'|'success'} level 级别
 * @param {string} message 内容
 * @param {string=} detail 细节
 */
export function pushLog(job, level, message, detail) {
  job.logs.push({
    at: Date.now(),
    level,
    message: clip(message, MAX_LOG),
    ...(detail ? { detail: clip(detail, MAX_DETAIL) } : {}),
  })

  if (job.logs.length > MAX_LOGS) job.logs.splice(0, job.logs.length - MAX_LOGS)
}

/**
 * 推进一个步骤：结束上一步，开始新一步
 * @param {object} job 任务
 * @param {string} label 步骤名
 */
export function stepJob(job, label) {
  if (!job || !label || job.status !== 'running' || job.lastStep === label) return

  const current = job.steps[job.steps.length - 1]

  if (current && current.status === 'running') {
    current.status = 'done'
    current.ms = Date.now() - current.at
  }

  job.steps.push({ label, status: 'running', at: Date.now(), ms: 0 })
  job.lastStep = label
  job.step = label
  job.percent = Math.min(92, 6 + job.steps.length * 6)
  pushLog(job, 'info', label)
}

/**
 * 结束当前步骤（不再进入下一步）
 * @param {object} job 任务
 */
export function endStep(job) {
  const current = job?.steps?.[job.steps.length - 1]

  if (current && current.status === 'running') {
    current.status = 'done'
    current.ms = Date.now() - current.at
  }
}

/**
 * 成功收尾
 * @param {object} job 任务
 * @param {object} result 巡检结果
 */
export function finishJob(job, result) {
  endStep(job)
  job.status = 'done'
  job.finishedAt = Date.now()
  job.percent = 100
  job.step = '巡检完成'
  job.result = result
  pushLog(job, 'success', `巡检完成：${result.score} 分（${result.gradeLabel}），${result.findings.length} 项风险，耗时 ${Math.max(1, Math.round((job.finishedAt - job.startedAt) / 1000))} 秒`)

  if (result.warnings?.length) pushLog(job, 'warn', `采集过程有 ${result.warnings.length} 条提示，可在采集明细与日志里查看`)
}

/**
 * 失败收尾
 * @param {object} job 任务
 * @param {Error|string} error 错误
 */
export function failJob(job, error) {
  const current = job?.steps?.[job.steps.length - 1]

  if (current && current.status === 'running') {
    current.status = 'failed'
    current.ms = Date.now() - current.at
  }

  const message = String(error?.message ?? error ?? '未知错误')

  job.status = 'failed'
  job.finishedAt = Date.now()
  job.step = '巡检失败'
  job.error = message
  pushLog(job, 'error', '巡检失败', message)

  const code = error?.code ?? error?.cause?.code

  if (code) pushLog(job, 'error', `错误码：${code}`)
  if (error?.stack) pushLog(job, 'error', '调用栈', String(error.stack).split('\n').slice(0, 6).join('\n'))
}

/**
 * 给浏览器的任务快照：不带内部字段，日志按需裁剪
 * @param {object} job 任务
 * @param {{withResult?: boolean, logLimit?: number}} options 选项
 * @returns {object} 快照
 */
export function snapshot(job, options = {}) {
  const logLimit = options.logLimit ?? 120
  const logs = job.logs.slice(-logLimit)

  return {
    id: job.id,
    sourceId: job.sourceId,
    name: job.name,
    type: job.type,
    demo: job.demo,
    status: job.status,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    elapsedMs: (job.finishedAt ?? Date.now()) - job.startedAt,
    percent: job.percent,
    step: job.step,
    steps: job.steps.map((step) => ({ label: step.label, status: step.status, ms: step.ms })),
    logs,
    logCount: job.logs.length,
    error: job.error,
    result: options.withResult === false ? undefined : job.result,
  }
}

/** 便于自检：清空任务表 */
export function clearJobs() {
  jobs.clear()
}