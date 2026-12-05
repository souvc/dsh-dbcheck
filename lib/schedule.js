/**
 * 定时巡检：计划保存在 state.json，内存里一个 ticker 到点触发。
 *
 * 计划（schedule）字段：
 *   id / name / sourceId / enabled
 *   mode: daily | weekly | interval | once
 *   time: 'HH:MM'（daily / weekly）   weekdays: [1..7]（weekly，1=周一）
 *   intervalMinutes（interval，≥5）   at: 时间戳（once）
 *   persist: 是否写历史   catchUp: Harness 关闭期间错过的，启动后补跑一次
 *   nextRunAt / lastRunAt / lastRunId / lastStatus / lastScore / lastError / runCount
 */
import { getSource, readState, writeState } from './store.js'
import { uid } from './util.js'

/** 调度频率 */
export const SCHEDULE_MODES = [
  { key: 'daily', label: '每天' },
  { key: 'weekly', label: '每周' },
  { key: 'interval', label: '按间隔' },
  { key: 'once', label: '仅一次' },
]

/** 周几（ISO：1=周一 … 7=周日） */
export const WEEKDAYS = [
  [1, '一'], [2, '二'], [3, '三'], [4, '四'], [5, '五'], [6, '六'], [7, '日'],
]

/** 调度检查周期 */
export const TICK_MS = 20_000

/** 间隔模式的最小分钟数 */
export const MIN_INTERVAL = 5

/** 同时最多跑几个定时任务 */
const MAX_CONCURRENT = 2

/** 正在执行的计划 ID */
const running = new Set()

/**
 * 计划是否正在执行
 * @param {string} id 计划 ID
 * @returns {boolean} 是否
 */
export function isScheduleRunning(id) {
  return running.has(id)
}

/**
 * 解析 HH:MM
 * @param {unknown} value 值
 * @returns {{h: number, m: number}|null} 结果
 */
function parseTime(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? '').trim())

  if (!match) return null

  const h = Number(match[1])
  const m = Number(match[2])

  if (h > 23 || m > 59) return null

  return { h, m }
}

/**
 * 某天某个时刻的时间戳（本地时间）
 * @param {Date} day 日期
 * @param {number} h 时
 * @param {number} m 分
 * @returns {number} 时间戳
 */
function at(day, h, m) {
  const date = new Date(day)

  date.setHours(h, m, 0, 0)

  return date.getTime()
}

/**
 * ISO 星期（1=周一 … 7=周日）
 * @param {Date} date 日期
 * @returns {number} 星期
 */
function isoWeekday(date) {
  return date.getDay() === 0 ? 7 : date.getDay()
}

/**
 * 计算下一次执行时间
 * @param {object} schedule 计划
 * @param {number=} from 起点（默认现在）
 * @returns {number|null} 时间戳；once 已过期返回 null
 */
export function computeNextRun(schedule, from = Date.now()) {
  if (schedule.mode === 'once') {
    return Number(schedule.at) > from ? Number(schedule.at) : null
  }

  if (schedule.mode === 'interval') {
    const minutes = Math.max(MIN_INTERVAL, Number(schedule.intervalMinutes) || 60)
    const base = Number(schedule.lastRunAt ?? schedule.updatedAt) || from
    const candidate = base + minutes * 60_000

    return candidate > from ? candidate : from + minutes * 60_000
  }

  const parsed = parseTime(schedule.time)

  if (!parsed) return null

  if (schedule.mode === 'weekly') {
    const days = Array.isArray(schedule.weekdays) ? schedule.weekdays.map(Number).filter((day) => day >= 1 && day <= 7) : []

    if (!days.length) return null

    const cursor = new Date(from)

    for (let offset = 0; offset < 8; offset += 1) {
      const stamp = at(cursor, parsed.h, parsed.m)

      if (stamp > from && days.includes(isoWeekday(cursor))) return stamp

      cursor.setDate(cursor.getDate() + 1)
    }

    return null
  }

  const today = at(new Date(from), parsed.h, parsed.m)

  if (today > from) return today

  const tomorrow = new Date(from)

  tomorrow.setDate(tomorrow.getDate() + 1)

  return at(tomorrow, parsed.h, parsed.m)
}

/**
 * 校验并整理一份计划输入
 * @param {object} input 输入
 * @param {object=} existing 旧计划（编辑时）
 * @returns {object} 计划
 */
export function normalizeSchedule(input, existing) {
  const name = String(input.name ?? '').trim()

  if (!name) throw new Error('请填写任务名称')

  const sourceId = String(input.sourceId ?? '').trim()

  if (!sourceId) throw new Error('请选择要巡检的数据源')
  if (!getSource(sourceId)) throw new Error('数据源不存在，可能已被删除')

  const mode = SCHEDULE_MODES.some((item) => item.key === input.mode) ? input.mode : 'daily'
  const next = {
    id: existing?.id ?? uid('sch_'),
    name,
    sourceId,
    enabled: input.enabled === undefined ? true : Boolean(input.enabled),
    mode,
    time: '09:00',
    weekdays: [1],
    intervalMinutes: 60,
    at: null,
    persist: input.persist === undefined ? true : Boolean(input.persist),
    catchUp: Boolean(input.catchUp),
    note: String(input.note ?? '').trim().slice(0, 200),
    createdAt: existing?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
    nextRunAt: null,
    lastRunAt: existing?.lastRunAt ?? null,
    lastRunId: existing?.lastRunId ?? null,
    lastStatus: existing?.lastStatus ?? null,
    lastScore: existing?.lastScore ?? null,
    lastError: existing?.lastError ?? null,
    runCount: existing?.runCount ?? 0,
  }

  if (mode === 'daily' || mode === 'weekly') {
    if (!parseTime(input.time)) throw new Error('执行时间格式应为 HH:MM')

    next.time = String(input.time).trim()
  }

  if (mode === 'weekly') {
    const days = Array.isArray(input.weekdays) ? [...new Set(input.weekdays.map(Number).filter((day) => day >= 1 && day <= 7))] : []

    if (!days.length) throw new Error('每周模式至少选一天')

    next.weekdays = days.sort()
  }

  if (mode === 'interval') {
    const minutes = Number(input.intervalMinutes)

    if (!Number.isFinite(minutes) || minutes < MIN_INTERVAL) throw new Error(`间隔至少 ${MIN_INTERVAL} 分钟`)

    next.intervalMinutes = Math.min(minutes, 7 * 24 * 60)
  }

  if (mode === 'once') {
    const stamp = Number(input.at)

    if (!Number.isFinite(stamp) || stamp <= Date.now()) throw new Error('执行时间需要晚于现在')

    next.at = stamp
  }

  next.nextRunAt = next.enabled ? computeNextRun(next) : null

  return next
}

/**
 * 计划清单（带数据源名称与下次时间）
 * @returns {Array<object>} 列表
 */
export function listSchedules() {
  return readState().schedules.map((schedule) => {
    const source = getSource(schedule.sourceId)

    return {
      ...schedule,
      running: running.has(schedule.id),
      sourceName: source?.name ?? '（数据源已删除）',
      sourceType: source?.type ?? 'mysql',
    }
  })
}

/**
 * 按 ID 取计划
 * @param {string} id ID
 * @returns {object|undefined} 计划
 */
export function getSchedule(id) {
  return readState().schedules.find((schedule) => schedule.id === id)
}

/**
 * 新增或更新计划
 * @param {object} input 输入
 * @returns {object} 计划
 */
export function upsertSchedule(input) {
  const state = readState()
  const existing = input.id ? state.schedules.find((schedule) => schedule.id === input.id) : null

  if (input.id && !existing) throw new Error('计划不存在')

  const next = normalizeSchedule(input, existing)

  state.schedules = existing
    ? state.schedules.map((schedule) => (schedule.id === next.id ? next : schedule))
    : [next, ...state.schedules]
  writeState(state)

  return next
}

/**
 * 删除计划
 * @param {string} id ID
 * @returns {boolean} 是否删除
 */
export function removeSchedule(id) {
  const state = readState()
  const before = state.schedules.length

  state.schedules = state.schedules.filter((schedule) => schedule.id !== id)
  writeState(state)

  return state.schedules.length < before
}

/**
 * 记录一次执行结果并推进下次时间
 * @param {string} id 计划 ID
 * @param {{status: 'success'|'failed', runId?: string, score?: number, error?: string}} outcome 结果
 * @returns {object|undefined} 更新后的计划
 */
export function markScheduleRun(id, outcome) {
  const state = readState()
  const schedule = state.schedules.find((item) => item.id === id)

  if (!schedule) return undefined

  const now = Date.now()

  schedule.lastRunAt = now
  schedule.lastRunId = outcome.runId ?? null
  schedule.lastStatus = outcome.status
  schedule.lastScore = outcome.score ?? null
  schedule.lastError = outcome.status === 'failed' ? String(outcome.error ?? '巡检失败').slice(0, 300) : null
  schedule.runCount = (schedule.runCount ?? 0) + 1

  if (schedule.mode === 'once') {
    schedule.enabled = false
    schedule.nextRunAt = null
  } else {
    // 从上一次计划时间往后推，避免长期漂移；若已落后太多则从现在起算
    let next = computeNextRun(schedule, schedule.nextRunAt ?? now)

    if (next === null || next <= now) next = computeNextRun(schedule, now)
    schedule.nextRunAt = next
  }

  writeState(state)

  return schedule
}

/**
 * 不执行，只把下次时间推到未来（错过的任务不补跑时用）
 * @param {object} schedule 计划
 * @returns {object} 计划
 */
function skipMissed(schedule) {
  if (schedule.mode === 'once') {
    schedule.enabled = false
    schedule.nextRunAt = null

    return schedule
  }

  schedule.nextRunAt = computeNextRun(schedule, Date.now())

  return schedule
}

/**
 * 检查一遍到期计划并触发
 * @param {(schedule: object) => Promise<void>} runFn 执行函数
 * @param {{now?: number, startedAt?: number}} options 选项
 * @returns {Promise<Array<string>>} 本次触发的计划 ID
 */
export async function tickSchedules(runFn, options = {}) {
  const now = options.now ?? Date.now()
  const startedAt = options.startedAt ?? now
  const state = readState()
  const triggered = []
  let changed = false

  for (const schedule of state.schedules) {
    if (!schedule.enabled || !schedule.nextRunAt || schedule.nextRunAt > now) continue

    // 计划时间早于本次启动：属于关闭期间错过的任务，按「补跑」开关决定
    if (schedule.nextRunAt < startedAt - TICK_MS && !schedule.catchUp) {
      skipMissed(schedule)
      changed = true
      continue
    }

    if (running.has(schedule.id) || triggered.length + running.size >= MAX_CONCURRENT) continue

    running.add(schedule.id)
    triggered.push(schedule.id)

    runFn(schedule)
      .catch(() => {})
      .finally(() => {
        running.delete(schedule.id)
      })
  }

  if (changed) writeState(state)

  return triggered
}

/**
 * 启动调度器
 * @param {(schedule: object) => Promise<void>} runFn 执行函数
 * @param {(message: string) => void} onError 错误回调
 * @returns {{stop: Function, tick: Function}} 控制器
 */
export function startScheduler(runFn, onError) {
  const startedAt = Date.now()
  const tick = () => tickSchedules(runFn, { startedAt }).catch((error) => onError?.(String(error?.message ?? error)))

  // 启动后稍等一会儿再检查，让宿主先把路由和工具注册完
  const boot = setTimeout(tick, 3000)
  const timer = setInterval(tick, TICK_MS)

  boot.unref?.()
  timer.unref?.()

  return {
    tick,
    stop: () => {
      clearTimeout(boot)
      clearInterval(timer)
    },
  }
}

/**
 * 便于自检：清空运行标记
 */
export function clearRunning() {
  running.clear()
}
