/**
 * ClickHouse 采集器：走 HTTP 接口（默认 8123），只发 SELECT。
 * 不引第三方驱动：Node 自带 fetch，认证用 X-ClickHouse-User / X-ClickHouse-Key 头。
 *
 * 支持单机与集群节点；副本延迟、mutation 队列、磁盘余量都从 system 表读。
 */
import { reportLog, reportStep } from '../progress.js'
import { typeMeta } from '../types.js'

/** 单条查询的客户端超时 */
const QUERY_TIMEOUT = 10_000

/** 系统库，统计业务表时排除 */
const SYSTEM_DATABASES = ['system', 'INFORMATION_SCHEMA', 'information_schema', 'INFORMATION_SCHEMA']

/**
 * 拼 HTTP 地址
 * @param {object} source 数据源
 * @returns {string} 地址
 */
function endpoint(source) {
  const meta = typeMeta(source.type)
  const host = source.host || '127.0.0.1'
  const port = Number(source.port) || meta.defaultPort || 8123
  const protocol = source.ssl ? 'https' : 'http'

  return `${protocol}://${host}:${port}/`
}

/**
 * 执行一条查询（自动追加 FORMAT JSON）
 * @param {object} source 数据源
 * @param {string} sql SQL
 * @param {number=} timeout 超时
 * @returns {Promise<Array<object>>} 行
 */
async function query(source, sql, timeout = QUERY_TIMEOUT) {
  const url = new URL(endpoint(source))
  const database = source.database || typeMeta(source.type).defaultDatabase || 'default'

  url.searchParams.set('database', database)
  url.searchParams.set('default_format', 'JSON')
  url.searchParams.set('max_execution_time', '8')

  const headers = {
    'content-type': 'text/plain; charset=utf-8',
    'x-clickhouse-user': source.user || typeMeta(source.type).defaultUser || 'default',
  }

  if (source.password) headers['x-clickhouse-key'] = source.password

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: `${sql.trim().replace(/;$/, '')}\nFORMAT JSON`,
    signal: AbortSignal.timeout(timeout),
  }).catch((error) => {
    const reason = error?.name === 'TimeoutError' ? `查询超过 ${Math.round(timeout / 1000)} 秒` : (error?.cause?.code ?? error?.message ?? '网络错误')

    throw new Error(`无法连接 ClickHouse ${url.host}：${reason}`)
  })
  const text = await response.text()

  if (!response.ok) {
    const reason = text.split('\n')[0]?.slice(0, 300) || `HTTP ${response.status}`

    throw new Error(reason)
  }

  try {
    return JSON.parse(text).data ?? []
  } catch {
    throw new Error(`ClickHouse 返回的不是 JSON：${text.slice(0, 200)}`)
  }
}

/**
 * 数字转换（ClickHouse 的 64 位整数在 JSON 里可能是字符串）
 * @param {unknown} value 值
 * @returns {number} 数字
 */
function num(value) {
  const parsed = Number(value)

  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * 对象数组转 map
 * @param {Array<object>} rows 行
 * @param {string} keyKey 键字段
 * @param {string} valueKey 值字段
 * @returns {Record<string, string>} map
 */
function toMap(rows, keyKey, valueKey) {
  const out = {}

  for (const row of rows ?? []) out[row[keyKey]] = row[valueKey]

  return out
}

/**
 * 采集 ClickHouse
 * @param {object} source 数据源
 * @returns {Promise<object>} 上下文
 */
export async function collectClickhouse(source) {
  const warnings = []
  const databases = new Set()
  const note = (message) => {
    warnings.push(message)
    reportLog('warn', message)
  }

  reportStep('读取版本与运行时长')

  const versionRow = await query(source, 'SELECT version() AS version, timezone() AS timezone, uptime() AS uptime')
  const version = `ClickHouse ${versionRow[0]?.version ?? ''}`.trim()
  const timezone = versionRow[0]?.timezone ?? ''
  const uptimeSec = num(versionRow[0]?.uptime)

  reportLog('info', `ClickHouse ${versionRow[0]?.version ?? '未知'}，时区 ${timezone || '—'}`)

  reportStep('读取全局设置')

  let settings = {}
  let metrics = {}
  let events = {}

  try {
    settings = toMap(await query(source, "SELECT name, value FROM system.settings WHERE name IN ('max_server_memory_usage','max_memory_usage','max_connections','max_concurrent_queries','log_queries','max_execution_time','max_threads')"), 'name', 'value')
  } catch (error) {
    note(`读取全局设置：${error.message}`)
  }

  reportStep('读取运行指标')

  try {
    metrics = toMap(await query(source, "SELECT metric, value FROM system.metrics WHERE metric IN ('TCPConnection','HTTPConnection','Query','Merge','PartMutation','ReplicatedFetch','ReplicatedSend','MemoryTracking')"), 'metric', 'value')
  } catch (error) {
    note(`读取运行指标：${error.message}`)
  }

  try {
    events = toMap(await query(source, "SELECT event, value FROM system.events WHERE event IN ('Query','SelectQuery','InsertQuery','FailedQuery','SlowQuery','SelectedBytes','InsertedRows','Merge','MutationFailed')"), 'event', 'value')
  } catch (error) {
    note(`读取事件计数：${error.message}`)
  }

  reportStep('读取表清单')

  let tables = []
  let tableCount = 0
  let dataBytes = 0

  try {
    const rows = await query(source, `SELECT database, name, engine, total_rows, total_bytes, parts, active_parts
      FROM system.tables
      WHERE database NOT IN ('system', 'INFORMATION_SCHEMA', 'information_schema')
      ORDER BY total_bytes DESC
      LIMIT 200`)

    tables = rows.map((row) => {
      databases.add(row.database)

      return {
        database: row.database,
        name: row.name,
        engine: row.engine,
        rows: num(row.total_rows),
        dataBytes: num(row.total_bytes),
        parts: num(row.parts),
        activeParts: num(row.active_parts),
      }
    })

    const totals = await query(source, `SELECT count() AS tables, sum(total_bytes) AS bytes
      FROM system.tables WHERE database NOT IN ('system', 'INFORMATION_SCHEMA', 'information_schema')`)

    tableCount = num(totals[0]?.tables)
    dataBytes = num(totals[0]?.bytes)
  } catch (error) {
    note(`读取表清单：${error.message}`)
  }

  reportStep('读取分区数量')

  let partHeavy = []

  try {
    const rows = await query(source, `SELECT database, table, count() AS parts
      FROM system.parts WHERE active
      GROUP BY database, table ORDER BY parts DESC LIMIT 20`)

    partHeavy = rows.map((row) => ({ database: row.database, table: row.table, parts: num(row.parts) }))
  } catch (error) {
    note(`读取分区数量：${error.message}`)
  }

  reportStep('读取活跃查询')

  let processes = []

  try {
    const rows = await query(source, `SELECT query_id, user, elapsed, memory_usage, read_rows, query
      FROM system.processes ORDER BY elapsed DESC LIMIT 20`)

    processes = rows.map((row) => ({
      queryId: row.query_id,
      user: row.user,
      elapsed: num(row.elapsed),
      memory: num(row.memory_usage),
      readRows: num(row.read_rows),
      query: String(row.query ?? '').replace(/\s+/g, ' ').slice(0, 300),
    }))
  } catch (error) {
    note(`读取活跃查询：${error.message}`)
  }

  reportStep('读取 mutation 队列')

  let mutations = []

  try {
    const rows = await query(source, `SELECT database, table, mutation_id, command, create_time, parts_to_do
      FROM system.mutations WHERE is_done = 0 ORDER BY create_time LIMIT 50`)

    mutations = rows.map((row) => ({
      database: row.database,
      table: row.table,
      mutationId: row.mutation_id,
      command: String(row.command ?? '').slice(0, 200),
      createTime: row.create_time,
      partsToDo: num(row.parts_to_do),
    }))
  } catch (error) {
    note(`读取 mutation 队列：${error.message}`)
  }

  reportStep('读取副本状态')

  let replicas = []

  try {
    const rows = await query(source, `SELECT database, table, is_readonly, absolute_delay, queue_size
      FROM system.replicas ORDER BY absolute_delay DESC LIMIT 50`)

    replicas = rows.map((row) => ({
      database: row.database,
      table: row.table,
      readonly: num(row.is_readonly) === 1,
      delaySec: num(row.absolute_delay),
      queueSize: num(row.queue_size),
    }))
  } catch (error) {
    // 单机没有副本表是正常情况
  }

  reportStep('读取磁盘容量')

  let disks = []

  try {
    const rows = await query(source, 'SELECT name, path, free_space, total_space FROM system.disks')

    disks = rows.map((row) => ({
      name: row.name,
      path: row.path,
      freeBytes: num(row.free_space),
      totalBytes: num(row.total_space),
    }))
  } catch (error) {
    note(`读取磁盘容量：${error.message}`)
  }

  reportLog('info', `采集完成：${tableCount} 张表，${databases.size} 个业务库`)

  return {
    type: 'clickhouse',
    label: source.name,
    host: source.host,
    port: source.port,
    database: source.database,
    version,
    timezone,
    uptimeSec,
    settings,
    metrics,
    events,
    tables,
    tableCount,
    dataBytes,
    databases: [...databases],
    partHeavy,
    processes,
    mutations,
    replicas,
    disks,
    warnings,
  }
}

/**
 * 测试 ClickHouse 连接
 * @param {object} source 数据源
 * @returns {Promise<{ok: boolean, message: string, version?: string, latencyMs?: number}>} 结果
 */
export async function testClickhouse(source) {
  const startedAt = Date.now()

  try {
    const rows = await query(source, 'SELECT version() AS version', 6000)

    return { ok: true, version: `ClickHouse ${rows[0]?.version ?? ''}`.trim(), latencyMs: Date.now() - startedAt, message: '连接成功' }
  } catch (error) {
    return { ok: false, message: error.message, latencyMs: Date.now() - startedAt }
  }
}