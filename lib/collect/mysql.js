/**
 * MySQL / MariaDB 采集器：只发 SELECT 与 SHOW，不改任何数据。
 * 每个章节独立容错——没有权限或版本不支持时记一条 warning，不影响其它章节。
 */
import { createRequire } from 'node:module'
import { reportLog, reportStep } from '../progress.js'
import { typeMeta } from '../types.js'
import { buildVolumes } from './disk.js'

const require = createRequire(import.meta.url)

/** 系统库，统计业务表时排除 */
const SYSTEM_SCHEMAS = ['mysql', 'information_schema', 'performance_schema', 'sys']

/** 服务端单条查询上限（毫秒），由 MAX_EXECUTION_TIME / max_statement_time 生效 */
const SERVER_QUERY_MS = 5000

/** 客户端看门狗：服务端没能掐断时，超过这个时间就断开连接，避免整次巡检卡死 */
const CLIENT_QUERY_MS = 8000

/** 采集总预算：超过后跳过最重的表清单与容量统计，先把已有结果算出来 */
const SECTION_BUDGET_MS = 35_000

/**
 * 加载驱动（插件目录下自带 mysql2；缺失时给出可操作的提示）
 * @returns {object} mysql2/promise
 */
function driver() {
  try {
    return require('mysql2/promise')
  } catch {
    throw new Error('缺少 mysql2 驱动：在插件目录执行 npm install mysql2 后重启 Harness')
  }
}

/**
 * 连接参数
 * @param {object} source 数据源
 * @returns {object} mysql2 连接配置
 */
function options(source) {
  const meta = typeMeta(source.type)

  return {
    host: source.host || '127.0.0.1',
    port: Number(source.port) || meta.defaultPort || 3306,
    user: source.user || meta.defaultUser || 'root',
    password: source.password ?? '',
    database: source.database || undefined,
    connectTimeout: Number(source.connectTimeout) || 8000,
    supportBigNumbers: true,
    bigNumberStrings: false,
    dateStrings: true,
    multipleStatements: false,
    charset: 'utf8mb4',
    ...(source.ssl ? { ssl: { rejectUnauthorized: false } } : {}),
  }
}

/**
 * 执行一条查询，失败返回 null（并把原因记进 warnings）
 * 双保险：服务端 5s 掐断（不废连接），客户端 8s 看门狗（废连接但保证巡检能结束）。
 * @param {object} conn 连接
 * @param {string} sql SQL
 * @param {(message: string) => void} warn 记录提示
 * @param {string} label 章节名
 * @param {Array=} params 参数
 * @returns {Promise<Array<object>|null>} 行
 */
async function query(conn, sql, warn, label, params) {
  reportStep(label)

  if (conn.__dbcheckBroken) {
    warn(`${label}：前一条查询超时后连接已断开，跳过`)
    return null
  }

  let timer

  try {
    const [rows] = await Promise.race([
      params ? conn.query(sql, params) : conn.query(sql),
      new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          reject(Object.assign(new Error(`查询超过 ${CLIENT_QUERY_MS / 1000}s 未返回`), { code: 'DBCHECK_QUERY_TIMEOUT' }))
        }, CLIENT_QUERY_MS)
      }),
    ])

    return rows
  } catch (error) {
    if (error?.code === 'DBCHECK_QUERY_TIMEOUT') {
      // 服务端没掐住就主动断开，避免 mysql2 一直等；后续章节会被跳过
      conn.__dbcheckBroken = true

      try {
        conn.destroy()
      } catch {
        // 连接已经废了
      }
    }

    const code = error?.code ? `${error.code} ` : ''
    warn(`${label}：${code}${error?.message ?? error}`.trim())

    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 把 SHOW GLOBAL VARIABLES / STATUS 的结果拍平成对象
 * @param {Array<object>} rows 行
 * @param {string} keyField 键名
 * @param {string} valueField 值名
 * @returns {Record<string, string>} 映射
 */
function flatten(rows, keyField, valueField) {
  const map = {}

  for (const row of rows ?? []) {
    map[String(row[keyField])] = row[valueField] === null || row[valueField] === undefined ? '' : String(row[valueField])
  }

  return map
}

/**
 * 计算自增使用率（只对 int / bigint 有意义）
 * @param {object} table 表
 * @param {Array<object>} columns 自增列信息
 * @returns {{autoIncPct?: number, pkColumn?: string, pkType?: string}} 附加信息
 */
function autoIncrementInfo(table, columns) {
  const column = columns.find((item) => item.table_schema === table.schema && item.table_name === table.name)

  if (!column) return {}

  const type = String(column.column_type ?? '').toLowerCase()
  const current = Number(table.autoIncrement) || 0
  const unsigned = type.includes('unsigned')
  let max = 0

  if (type.startsWith('bigint')) max = unsigned ? 18446744073709551615 : 9223372036854775807
  else if (type.startsWith('int')) max = unsigned ? 4294967295 : 2147483647
  else if (type.startsWith('mediumint')) max = unsigned ? 16777215 : 8388607
  else if (type.startsWith('smallint')) max = unsigned ? 65535 : 32767

  if (!max || !current) return { pkColumn: column.column_name, pkType: column.column_type }

  return { pkColumn: column.column_name, pkType: column.column_type, autoIncPct: (current / max) * 100 }
}

/**
 * 采集 MySQL
 * @param {object} source 数据源
 * @returns {Promise<object>} 上下文
 */
export async function collectMysql(source) {
  const mysql = driver()
  const warnings = []
  const warn = (message) => {
    if (warnings.length < 20) warnings.push(message)
    reportLog('warn', message)
  }
  const startedAt = Date.now()
  const conn = await mysql.createConnection(options(source))

  // 让服务端自己掐断慢查询（MySQL 5.7.8+ / 8.x），超时按普通错误返回，连接还能继续用
  try {
    await conn.query(`SET SESSION MAX_EXECUTION_TIME=${SERVER_QUERY_MS}`)
  } catch {
    try {
      await conn.query(`SET SESSION max_statement_time=${SERVER_QUERY_MS / 1000}`)
    } catch {
      // MariaDB 老版本 / 权限不足：退化成客户端看门狗
    }
  }

  const overBudget = () => Date.now() - startedAt > SECTION_BUDGET_MS

  try {
    const variableRows = await query(conn, 'SHOW GLOBAL VARIABLES', warn, '读取全局参数')
    const statusRows = await query(conn, 'SHOW GLOBAL STATUS', warn, '读取全局状态')
    const params = flatten(variableRows, 'Variable_name', 'Value')
    const status = flatten(statusRows, 'Variable_name', 'Value')

    const serverRows = await query(
      conn,
      'SELECT VERSION() AS version, @@version_comment AS comment, @@hostname AS host, @@port AS port, DATABASE() AS db',
      warn,
      '读取版本信息',
    )
    const server = serverRows?.[0] ?? {}

    const processRows = await query(conn, 'SHOW FULL PROCESSLIST', warn, '读取会话列表')
    const sessions = (processRows ?? []).slice(0, 80).map((row) => ({
      id: row.Id,
      user: row.User,
      host: row.Host,
      db: row.db,
      command: row.Command,
      time: row.Time,
      state: row.State,
      sql: row.Info ? String(row.Info).slice(0, 400) : '',
    }))
    const longQueries = sessions.filter((row) => Number(row.time) > 60 && !['Sleep', 'Binlog Dump', 'Daemon'].includes(row.command))

    const innodbRows = await query(conn, 'SHOW ENGINE INNODB STATUS', warn, '读取 InnoDB 状态')
    const deadlockText = String(innodbRows?.[0]?.Status ?? '')

    const transactionRows = await query(
      conn,
      `SELECT trx_id, trx_mysql_thread_id, trx_started, trx_query,
              TIMESTAMPDIFF(SECOND, trx_started, NOW()) AS seconds
       FROM information_schema.INNODB_TRX
       WHERE TIMESTAMPDIFF(SECOND, trx_started, NOW()) > 60
       ORDER BY trx_started
       LIMIT 10`,
      warn,
      '读取长事务',
    )

    let lockRows = await query(
      conn,
      `SELECT w.requesting_thread AS waiting_id, w.blocking_thread AS blocking_id,
              w.waiting_pid, w.blocking_pid, r.trx_query AS query_text,
              TIMESTAMPDIFF(SECOND, r.trx_started, NOW()) AS wait_sec
       FROM performance_schema.data_lock_waits w
       LEFT JOIN information_schema.INNODB_TRX r ON r.trx_id = w.requesting_engine_transaction_id
       LIMIT 20`,
      () => {},
      '读取行锁等待',
    )

    if (!lockRows) {
      lockRows = await query(
        conn,
        `SELECT requesting_trx_id AS waiting_id, blocking_trx_id AS blocking_id,
                TIMESTAMPDIFF(SECOND, r.trx_started, NOW()) AS wait_sec, r.trx_query AS query_text
         FROM information_schema.INNODB_LOCK_WAITS w
         LEFT JOIN information_schema.INNODB_TRX r ON r.trx_id = w.requesting_trx_id
         LIMIT 20`,
        warn,
        '读取行锁等待（5.7 兼容）',
      )
    }

    const lockWaits = (lockRows ?? []).map((row) => ({
      waitingId: row.waiting_id,
      blockingId: row.blocking_id,
      waitSec: Number(row.wait_sec) || 0,
      sql: row.query_text ? String(row.query_text).slice(0, 200) : '',
    }))

    const slowRows = await query(
      conn,
      `SELECT DIGEST_TEXT AS sql, COUNT_STAR AS calls,
              AVG_TIMER_WAIT / 1000000000 AS avg_ms, MAX_TIMER_WAIT / 1000000000 AS max_ms,
              SUM_TIMER_WAIT / 1000000000 AS total_ms
       FROM performance_schema.events_statements_summary_by_digest
       WHERE DIGEST_TEXT IS NOT NULL AND SCHEMA_NAME IS NOT NULL
         AND SCHEMA_NAME NOT IN ('mysql','information_schema','performance_schema','sys')
       ORDER BY SUM_TIMER_WAIT DESC
       LIMIT 8`,
      () => {},
      '读取慢查询统计',
    )

    // 表级统计是最贵的一段：information_schema.TABLES 取 DATA_LENGTH 会逐表开统计，
    // 5000 张表的实例能跑 20s+。先花 0.2s 数一下数量，太多就跳过并说明原因。
    const scopeSql = source.database
      ? 'TABLE_SCHEMA = ?'
      : "TABLE_SCHEMA NOT IN ('mysql','information_schema','performance_schema','sys')"
    const scopeParams = source.database ? [source.database] : []

    // 注意：MySQL 5.7 上给 information_schema.TABLES 加 TABLE_TYPE 过滤会逐表开统计，
// 5000 张表能跑 14s+；计数只用 schema 条件，200ms 内返回。
    const countRows = await query(
      conn,
      `SELECT COUNT(*) AS table_count FROM information_schema.TABLES WHERE ${scopeSql}`,
      warn,
      '统计数据表数量',
      scopeParams,
    )
    const scopeTableCount = Number(countRows?.[0]?.table_count) || 0
    const tooManyTables = scopeTableCount > (source.database ? 1500 : 400)

    if (tooManyTables) {
      warn(`表级检查已跳过：当前范围有 ${scopeTableCount} 张表，逐表读取统计会拖慢巡检；在数据源里填写「默认库」可只检查该库`)
    }

    const tableRows = tooManyTables || overBudget()
      ? null
      : await query(
        conn,
        `SELECT t.TABLE_SCHEMA AS schema_name, t.TABLE_NAME AS table_name, t.ENGINE AS engine,
                t.TABLE_ROWS AS row_count, t.DATA_LENGTH AS data_bytes, t.INDEX_LENGTH AS index_bytes,
                t.DATA_FREE AS free_bytes, t.TABLE_COLLATION AS collation, t.AUTO_INCREMENT AS auto_increment
         FROM information_schema.TABLES t
         WHERE t.TABLE_TYPE = 'BASE TABLE' AND ${scopeSql}
         LIMIT 60`,
        warn,
        '读取表清单',
        scopeParams,
      )

    const pkRows = !tableRows?.length || overBudget()
      ? null
      : await query(
        conn,
        `SELECT DISTINCT TABLE_SCHEMA AS schema_name, TABLE_NAME AS table_name
         FROM information_schema.STATISTICS
         WHERE INDEX_NAME = 'PRIMARY' AND ${scopeSql}
         LIMIT 3000`,
        warn,
        '读取主键信息',
        scopeParams,
      )

    const pkKeys = new Set((pkRows ?? []).map((row) => `${row.schema_name}.${row.table_name}`))
    const pkKnown = Boolean(pkRows)

    const autoRows = tooManyTables || overBudget()
      ? null
      : await query(
        conn,
        `SELECT c.TABLE_SCHEMA AS table_schema, c.TABLE_NAME AS table_name, c.COLUMN_NAME AS column_name,
                c.COLUMN_TYPE AS column_type
         FROM information_schema.COLUMNS c
         WHERE c.EXTRA LIKE '%auto_increment%'
           AND ${scopeSql.replace(/TABLE_SCHEMA/g, 'c.TABLE_SCHEMA')}
         LIMIT 200`,
        () => {},
        '读取自增列',
        scopeParams,
      )

    const sizeRows = tooManyTables || overBudget()
      ? null
      : await query(
        conn,
        `SELECT COUNT(*) AS table_count, COALESCE(SUM(DATA_LENGTH + INDEX_LENGTH), 0) AS data_bytes
         FROM information_schema.TABLES
         WHERE ${scopeSql}`,
        warn,
        '统计数据量',
        scopeParams,
      )

    // binlog 是 MySQL 系最常见的磁盘膨胀源；REPLICATION CLIENT 权限不足时只记 warn
    const binlogRows = await query(
      conn,
      'SHOW BINARY LOGS',
      (message) => reportLog('info', message),
      '读取 binlog 文件',
    )
    const binlogBytes = (binlogRows ?? []).reduce((sum, item) => sum + (Number(item.File_size) || 0), 0)

    const tables = (tableRows ?? []).map((row) => {
      const table = {
        schema: row.schema_name,
        name: row.table_name,
        engine: row.engine,
        rows: Number(row.row_count) || 0,
        dataBytes: Number(row.data_bytes) || 0,
        indexBytes: Number(row.index_bytes) || 0,
        freeBytes: Number(row.free_bytes) || 0,
        charset: String(row.collation ?? '').split('_')[0] || '',
        autoIncrement: Number(row.auto_increment) || 0,
        // 主键清单没读到时不臆造「无主键」，避免误报
        hasPk: pkKnown ? pkKeys.has(`${row.schema_name}.${row.table_name}`) : true,
      }

      return { ...table, ...autoIncrementInfo(table, autoRows ?? []) }
    }).sort((left, right) => (right.dataBytes + right.indexBytes) - (left.dataBytes + left.indexBytes))

    const userRows = await query(
      conn,
      `SELECT User AS user, Host AS host, plugin AS plugin, authentication_string AS auth,
              Super_priv AS super_priv, Grant_priv AS grant_priv
       FROM mysql.user`,
      () => {},
      '读取账号清单',
    )

    const users = (userRows ?? []).map((row) => ({
      user: row.user,
      host: row.host,
      plugin: row.plugin,
      hasPassword: String(row.plugin) === 'auth_socket' ? true : Boolean(row.auth && String(row.auth).length),
      superPriv: String(row.super_priv).toUpperCase() === 'Y',
      grantPriv: String(row.grant_priv).toUpperCase() === 'Y',
    }))

    let replicationRows = await query(conn, 'SHOW REPLICA STATUS', () => {}, '读取复制状态')

    if (!replicationRows) replicationRows = await query(conn, 'SHOW SLAVE STATUS', () => {}, '读取复制状态')

    const replica = replicationRows?.[0]
    const validatePlugin = await query(
      conn,
      "SHOW GLOBAL VARIABLES LIKE 'validate_password%'",
      () => {},
      '读取密码策略',
    )

    for (const row of validatePlugin ?? []) {
      params[String(row.Variable_name).toLowerCase()] = String(row.Value)
    }

    const dataBytes = Number(sizeRows?.[0]?.data_bytes) || 0
    const tableCount = Number(sizeRows?.[0]?.table_count) || scopeTableCount
    const uptimeSec = Number(status.Uptime) || 0

    const volumes = buildVolumes({
      path: String(params.datadir ?? ''),
      mountPath: String(source.diskPath ?? ''),
      files: [
        { name: '业务数据（data+index）', bytes: dataBytes },
        { name: 'binlog', bytes: binlogBytes },
      ],
    })

    return {
      type: source.type ?? 'mysql',
      product: source.type ?? 'mysql',
      label: source.name,
      host: server.host || source.host,
      port: Number(server.port) || Number(source.port) || typeMeta(source.type).defaultPort || 3306,
      database: server.db || source.database || '',
      version: server.version ?? '',
      versionComment: server.comment ?? '',
      uptimeSec,
      params,
      status,
      sessions,
      longQueries,
      longTransactions: (transactionRows ?? []).map((row) => ({
        trxId: row.trx_id,
        threadId: row.trx_mysql_thread_id,
        seconds: Number(row.seconds) || 0,
        sql: row.trx_query ? String(row.trx_query).slice(0, 300) : '',
      })),
      lockWaits,
      deadlockText,
      slowQueries: (slowRows ?? []).map((row) => ({
        sql: String(row.sql ?? '').replace(/\s+/g, ' ').slice(0, 500),
        calls: Number(row.calls) || 0,
        avgMs: Number(row.avg_ms) || 0,
        maxMs: Number(row.max_ms) || 0,
        totalMs: Number(row.total_ms) || 0,
      })),
      tables,
      dataBytes,
      binlogBytes,
      volumes,
      tableCount,
      tableStatsSkipped: tooManyTables,
      users,
      replication: replica
        ? {
          configured: true,
          ioRunning: replica.Replica_IO_Running ?? replica.Slave_IO_Running,
          sqlRunning: replica.Replica_SQL_Running ?? replica.Slave_SQL_Running,
          delaySec: replica.Seconds_Behind_Source ?? replica.Seconds_Behind_Master,
          lastIoError: replica.Last_IO_Error ?? '',
          lastSqlError: replica.Last_SQL_Error ?? '',
        }
        : { configured: false },
      collectMs: Date.now() - startedAt,
      warnings,
    }
  } finally {
    await conn.end().catch(() => null)
  }
}

/**
 * 测试连接
 * @param {object} source 数据源
 * @returns {Promise<{ok: boolean, version?: string, latencyMs: number, message: string}>} 结果
 */
export async function testMysql(source) {
  const mysql = driver()
  const startedAt = Date.now()
  const conn = await mysql.createConnection(options(source))

  try {
    const [rows] = await conn.query('SELECT VERSION() AS version')

    return { ok: true, version: rows?.[0]?.version, latencyMs: Date.now() - startedAt, message: '连接成功' }
  } finally {
    await conn.end().catch(() => null)
  }
}

export default { collectMysql, testMysql }