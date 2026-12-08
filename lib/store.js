/**
 * 本机状态：数据源清单 + 巡检历史。
 * 落在 ~/.dsh/dsh-dbcheck/state.json（可用 DSH_DBCHECK_DIR 覆盖），
 * 写入走「临时文件 + rename」，每天首次写入前留一份备份，最多保留 5 份。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { hasType } from './types.js'

/** 数据目录 */
const DATA_DIR = process.env.DSH_DBCHECK_DIR || path.join(homedir(), '.dsh', 'dsh-dbcheck')

/** 状态文件 */
const STATE_FILE = path.join(DATA_DIR, 'state.json')

/** 单文件最多保留的巡检记录 */
const MAX_RUNS = 40

/** 备份保留份数 */
const MAX_BACKUPS = 5

/** 内存缓存 */
let cache = null

/**
 * 数据目录
 * @returns {string} 目录
 */
export function dataDir() {
  return DATA_DIR
}

/**
 * 确保目录存在
 * @param {string} dir 目录
 */
function ensureDir(dir) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
}

/**
 * 空状态
 * @returns {object} 状态
 */
function emptyState() {
  return { version: 1, sources: [], runs: [], rules: {}, templates: {}, schedules: [] }
}

/**
 * 每天首次写入前留一份备份
 */
function backupDaily() {
  if (!existsSync(STATE_FILE)) return

  const backupDir = path.join(DATA_DIR, 'backups')
  const target = path.join(backupDir, `state-${new Date().toISOString().slice(0, 10)}.json`)

  if (existsSync(target)) return

  try {
    ensureDir(backupDir)
    copyFileSync(STATE_FILE, target)

    const files = readdirSync(backupDir)
      .filter((name) => /^state-\d{4}-\d{2}-\d{2}\.json$/.test(name))
      .sort()

    while (files.length > MAX_BACKUPS) {
      const old = files.shift()

      try {
        unlinkSync(path.join(backupDir, old))
      } catch {
        // 忽略清理失败
      }
    }
  } catch {
    // 备份失败不影响主流程
  }
}

/**
 * 读状态
 * @returns {object} 状态
 */
export function readState() {
  if (cache) return cache

  ensureDir(DATA_DIR)

  if (!existsSync(STATE_FILE)) {
    cache = emptyState()

    return cache
  }

  try {
    const parsed = JSON.parse(readFileSync(STATE_FILE, 'utf8'))

    cache = {
      version: 1,
      sources: Array.isArray(parsed.sources) ? parsed.sources : [],
      runs: Array.isArray(parsed.runs) ? parsed.runs : [],
      rules: parsed.rules && typeof parsed.rules === 'object' ? parsed.rules : {},
      templates: parsed.templates && typeof parsed.templates === 'object' ? parsed.templates : {},
      schedules: Array.isArray(parsed.schedules) ? parsed.schedules : [],
    }
  } catch {
    // 文件损坏：留证后重建，不直接丢数据
    try {
      renameSync(STATE_FILE, `${STATE_FILE}.corrupt-${Date.now()}`)
    } catch {
      // 忽略
    }

    cache = emptyState()
  }

  return cache
}

/**
 * 写状态（原子替换）
 * @param {object} state 状态
 * @returns {object} 状态
 */
export function writeState(state) {
  ensureDir(DATA_DIR)
  backupDaily()

  const temp = `${STATE_FILE}.tmp`

  writeFileSync(temp, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 })
  renameSync(temp, STATE_FILE)
  cache = state

  return state
}

/**
 * 去掉密码，给浏览器看的版本
 * @param {object} source 数据源
 * @param {Array<object>} runs 历史
 * @returns {object} 脱敏数据源
 */
export function publicSource(source, runs = []) {
  const last = runs.find((run) => run.sourceId === source.id)
  const { password, ...rest } = source

  return {
    ...rest,
    passwordSet: Boolean(password),
    lastRunAt: last?.finishedAt ?? null,
    lastStatus: last?.status ?? null,
    lastScore: last?.score ?? null,
    lastGrade: last?.gradeLabel ?? null,
  }
}

/**
 * 数据源列表（脱敏）
 * @returns {Array<object>} 列表
 */
export function listSources() {
  const state = readState()

  return state.sources.map((source) => publicSource(source, state.runs))
}

/**
 * 按 ID 取数据源（含密码，仅 Host 内部使用）
 * @param {string} id ID
 * @returns {object|undefined} 数据源
 */
export function getSource(id) {
  return readState().sources.find((source) => source.id === id)
}

/**
 * 新增或更新数据源
 * @param {object} input 输入
 * @param {string} id 生成 ID 的函数
 * @returns {object} 脱敏数据源
 */
export function upsertSource(input, id) {
  const state = readState()
  const existing = input.id ? state.sources.find((source) => source.id === input.id) : null
  const next = {
    id: existing?.id ?? id,
    name: String(input.name ?? '').trim() || `${input.host ?? input.file ?? '未命名'} · ${input.type ?? 'mysql'}`,
    type: hasType(input.type) ? input.type : 'mysql',
    host: String(input.host ?? '').trim(),
    port: input.port === '' || input.port === undefined || input.port === null ? '' : Number(input.port),
    user: String(input.user ?? '').trim(),
    database: String(input.database ?? '').trim(),
    file: String(input.file ?? '').trim(),
    diskPath: String(input.diskPath ?? '').trim(),
    ssl: Boolean(input.ssl),
    note: String(input.note ?? '').trim(),
    createdAt: existing?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
  }

  // 密码留空表示「沿用旧密码」，避免编辑时把密码抹掉
  if (typeof input.password === 'string' && input.password.length > 0) next.password = input.password
  else if (existing?.password) next.password = existing.password

  if (existing) state.sources = state.sources.map((source) => (source.id === next.id ? next : source))
  else state.sources.unshift(next)

  writeState(state)

  return publicSource(next, state.runs)
}

/**
 * 删除数据源（同时清掉它的历史）
 * @param {string} id ID
 * @returns {boolean} 是否删除
 */
export function removeSource(id) {
  const state = readState()
  const before = state.sources.length

  state.sources = state.sources.filter((source) => source.id !== id)
  state.runs = state.runs.filter((run) => run.sourceId !== id)
  // 绑定在这个数据源上的定时任务一并清掉，避免留下必然失败的计划
  state.schedules = state.schedules.filter((schedule) => schedule.sourceId !== id)
  writeState(state)

  return state.sources.length < before
}

/**
 * 历史记录裁剪：全局上限 + 单数据源上限
 * @param {object} state 状态
 */
function trimRuns(state) {
  const perSource = new Map()

  state.runs = state.runs.filter((run) => {
    const count = perSource.get(run.sourceId) ?? 0

    perSource.set(run.sourceId, count + 1)

    return count < 20
  }).slice(0, MAX_RUNS)
}

/**
 * 日志裁剪
 * @param {Array<object>=} logs 日志
 * @returns {Array<object>} 裁剪后的日志
 */
function trimLogs(logs) {
  return (logs ?? []).slice(-80).map((line) => ({
    at: line.at,
    level: line.level,
    message: String(line.message ?? '').slice(0, 400),
    ...(line.detail ? { detail: String(line.detail).slice(0, 1200) } : {}),
  }))
}

/**
 * 记录一次巡检结果
 * @param {object} result 结果
 * @returns {object} 结果
 */
export function addRun(result) {
  const state = readState()
  const trimmed = {
    ...result,
    status: 'success',
    logs: trimLogs(result.logs),
    // 采集明细里的行已经截断过，这里再保险一次：单条 SQL 不超过 2KB
    findings: result.findings.map((finding) => ({
      ...finding,
      fixSql: String(finding.fixSql ?? '').slice(0, 2000),
      evidence: String(finding.evidence ?? '').slice(0, 1200),
    })),
  }

  state.runs = [trimmed, ...state.runs.filter((run) => run.id !== trimmed.id)]
  trimRuns(state)
  writeState(state)

  return trimmed
}

/**
 * 记录一次失败的巡检（保留现场，便于排查）
 * @param {{id: string, sourceId?: string, name?: string, type?: string, startedAt: number, finishedAt: number, error: string, logs?: Array<object>, demo?: boolean, trigger?: string, scheduleId?: string}} record 失败记录
 * @returns {object} 记录
 */
export function addFailedRun(record) {
  const state = readState()
  const entry = {
    id: record.id,
    status: 'failed',
    sourceId: record.sourceId ?? '',
    trigger: record.trigger ?? 'manual',
    scheduleId: record.scheduleId ?? null,
    name: record.name ?? '数据库',
    type: record.type ?? 'mysql',
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
    durationMs: record.finishedAt - record.startedAt,
    error: String(record.error ?? '巡检失败').slice(0, 600),
    logs: trimLogs(record.logs),
    demo: Boolean(record.demo),
    score: null,
    grade: '',
    gradeLabel: '',
    counts: { high: 0, medium: 0, low: 0, info: 0 },
    findings: [],
    dimensions: [],
    metrics: [],
    sections: [],
    warnings: [],
    summary: `巡检失败：${String(record.error ?? '').slice(0, 200)}`,
  }

  state.runs = [entry, ...state.runs.filter((run) => run.id !== entry.id)]
  trimRuns(state)
  writeState(state)

  return entry
}

/**
 * 历史列表（只返回摘要）
 * @param {string=} sourceId 数据源
 * @returns {Array<object>} 摘要
 */
export function listRuns(sourceId) {
  return readState().runs
    .filter((run) => !sourceId || run.sourceId === sourceId)
    .map((run) => ({
      id: run.id,
      sourceId: run.sourceId,
      name: run.name,
      type: run.type,
      version: run.version,
      status: run.status ?? 'success',
      trigger: run.trigger ?? 'manual',
      scheduleId: run.scheduleId ?? null,
      error: run.error ?? null,
      score: run.score,
      grade: run.grade,
      gradeLabel: run.gradeLabel,
      counts: run.counts,
      summary: run.summary,
      finishedAt: run.finishedAt,
      durationMs: run.durationMs,
      demo: run.demo,
      logCount: run.logs?.length ?? 0,
    }))
}

/**
 * 取一条完整结果
 * @param {string} id ID
 * @returns {object|undefined} 结果
 */
export function getRun(id) {
  return readState().runs.find((run) => run.id === id)
}

/**
 * 删除一条历史
 * @param {string} id ID
 * @returns {boolean} 是否删除
 */
export function removeRun(id) {
  const state = readState()
  const before = state.runs.length

  state.runs = state.runs.filter((run) => run.id !== id)
  writeState(state)

  return state.runs.length < before
}

/**
 * 最近一次巡检（同一数据源）
 * @param {string} sourceId 数据源
 * @returns {object|undefined} 结果
 */
export function latestRun(sourceId) {
  return readState().runs.find((run) => run.sourceId === sourceId)
}

/**
 * 状态文件大小，供设置页显示
 * @returns {number} 字节
 */
export function stateSize() {
  try {
    return statSync(STATE_FILE).size
  } catch {
    return 0
  }
}