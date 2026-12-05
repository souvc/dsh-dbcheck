/**
 * SQL Server 采集器：mssql（tedious）纯 JS 驱动。
 * 只发 SELECT，查询 sys.* / msdb 视图；单条失败只记 warning。
 */
import { createRequire } from 'node:module'
import { reportLog, reportStep } from '../progress.js'
import { typeMeta } from '../types.js'

const require = createRequire(import.meta.url)

/** 单条查询上限 */
const QUERY_TIMEOUT = 10000

/**
 * 加载驱动
 * @returns {object} mssql
 */
function driver() {
  try {
    return require('mssql')
  } catch {
    throw new Error('缺少 mssql 驱动：在插件目录执行 npm install mssql 后重启 Harness')
  }
}

/**
 * 连接配置
 * @param {object} source 数据源
 * @returns {object} mssql 配置
 */
function options(source) {
  const meta = typeMeta(source.type)

  return {
    server: source.host || '127.0.0.1',
    port: Number(source.port) || meta.defaultPort || 1433,
    user: source.user || meta.defaultUser || 'sa',
    password: source.password ?? '',
    database: source.database || meta.defaultDatabase || 'master',
    connectionTimeout: 10000,
    requestTimeout: QUERY_TIMEOUT,
    options: {
      encrypt: Boolean(source.ssl),
      trustServerCertificate: true,
      enableArithAbort: true,
    },
    pool: { max: 2, min: 0, idleTimeoutMillis: 5000 },
  }
}

/**
 * 执行查询
 * @param {object} pool 连接池
 * @param {string} text SQL
 * @param {string} label 章节
 * @param {(message: string) => void} warn 提示
 * @returns {Promise<Array<object>|null>} 行
 */
async function query(pool, text, label, warn) {
  reportStep(label)

  try {
    const result = await pool.request().query(text)

    return result.recordset ?? []
  } catch (error) {
    warn(`${label}：${String(error.message ?? error).split('\n')[0].slice(0, 180)}`)
    return null
  }
}

/**
 * 转数字
 * @param {unknown} value 值
 * @param {number=} fallback 默认
 * @returns {number} 数字
 */
function num(value, fallback = 0) {
  const parsed = Number(value)

  return Number.isFinite(parsed) ? parsed : fallback
}

/**
 * 采集 SQL Server
 * @param {object} source 数据源
 * @returns {Promise<object>} 上下文
 */
export async function collectSqlserver(source) {
  const sql = driver()
  const startedAt = Date.now()
  const warnings = []
  const warn = (message) => {
    warnings.push(message)
    reportLog('warn', message)
  }

  reportStep('连接数据库')
  const pool = await new sql.ConnectionPool(options(source)).connect()

  try {
    const versionRows = await query(pool, `SELECT @@VERSION AS version,
      CAST(SERVERPROPERTY('ProductVersion') AS varchar(50)) product_version,
      CAST(SERVERPROPERTY('Edition') AS varchar(100)) edition`, '读取版本信息', warn)
    const osRows = await query(pool, `SELECT CAST(SERVERPROPERTY('ServerName') AS varchar(200)) server_name,
      cpu_count, physical_memory_kb / 1024 / 1024 physical_memory_gb, sqlserver_start_time
      FROM sys.dm_os_sys_info`, '读取实例信息', warn)
    const configRows = await query(pool, `SELECT name, value_in_use FROM sys.configurations
      WHERE name IN ('max server memory (MB)','min server memory (MB)','max degree of parallelism',
      'cost threshold for parallelism','backup compression default','max worker threads')`, '读取实例配置', warn)
    const databaseRows = await query(pool, `SELECT name, state_desc, recovery_model_desc, log_reuse_wait_desc,
      is_auto_close_on, is_auto_shrink_on, page_verify_option_desc, compatibility_level
      FROM sys.databases`, '读取数据库清单', warn)
    const fileRows = await query(pool, `SELECT DB_NAME(database_id) db_name, name, type_desc,
      CAST(size * 8.0 / 1024 AS decimal(18,2)) size_mb, physical_name, growth, is_percent_growth
      FROM sys.master_files`, '读取数据文件', warn)
    const sessionRows = await query(pool, `SELECT COUNT(*) total,
      SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) running,
      SUM(CASE WHEN status = 'sleeping' THEN 1 ELSE 0 END) sleeping
      FROM sys.dm_exec_sessions WHERE is_user_process = 1`, '读取会话统计', warn)
    const longRows = await query(pool, `SELECT TOP 20 r.session_id, r.status,
      r.total_elapsed_time / 1000 elapsed_sec, r.cpu_time, r.wait_type, r.blocking_session_id,
      SUBSTRING(t.text, 1, 500) sql_text
      FROM sys.dm_exec_requests r CROSS APPLY sys.dm_exec_sql_text(r.sql_handle) t
      WHERE r.session_id <> @@SPID AND r.total_elapsed_time > 60000
      ORDER BY r.total_elapsed_time DESC`, '读取长查询', warn)
    const lockRows = await query(pool, `SELECT TOP 30 request_session_id, resource_type,
      resource_description, request_mode, request_status
      FROM sys.dm_tran_locks WHERE request_status = 'WAIT'`, '读取锁等待', warn)
    const waitRows = await query(pool, `SELECT TOP 10 wait_type, waiting_tasks_count, wait_time_ms,
      max_wait_time_ms FROM sys.dm_os_wait_stats
      WHERE wait_type NOT LIKE 'SLEEP%' AND wait_type NOT LIKE 'BROKER%' AND waiting_tasks_count > 0
      ORDER BY wait_time_ms DESC`, '读取等待统计', warn)
    const memoryRows = await query(pool, `SELECT counter_name, cntr_value
      FROM sys.dm_os_performance_counters
      WHERE counter_name IN ('Page life expectancy','Buffer cache hit ratio','Buffer cache hit ratio base')`, '读取内存指标', warn)
    const backupRows = await query(pool, `SELECT database_name, MAX(backup_finish_date) last_backup
      FROM msdb.dbo.backupset GROUP BY database_name`, '读取备份记录', warn)
    const fragRows = await query(pool, `SELECT TOP 20 OBJECT_NAME(ips.object_id) table_name, i.name index_name,
      CAST(ips.avg_fragmentation_in_percent AS decimal(5,2)) frag_pct, ips.page_count
      FROM sys.dm_db_index_physical_stats(DB_ID(), NULL, NULL, NULL, 'LIMITED') ips
      JOIN sys.indexes i ON i.object_id = ips.object_id AND i.index_id = ips.index_id
      WHERE ips.avg_fragmentation_in_percent > 20 AND ips.page_count > 1000
      ORDER BY ips.avg_fragmentation_in_percent DESC`, '读取索引碎片', warn)
    const tempRows = await query(pool, `SELECT CAST(SUM(size) * 8.0 / 1024 AS decimal(18,2)) size_mb
      FROM tempdb.sys.database_files`, '读取 tempdb 大小', warn)

    const os = osRows?.[0] ?? {}
    const config = Object.fromEntries((configRows ?? []).map((row) => [row.name, num(row.value_in_use)]))
    const memory = Object.fromEntries((memoryRows ?? []).map((row) => [row.counter_name, num(row.cntr_value)]))
    const hitBase = memory['Buffer cache hit ratio base']
    const bufferHit = hitBase ? (memory['Buffer cache hit ratio'] * 100) / hitBase : null
    const files = (fileRows ?? []).map((row) => ({
      database: row.db_name,
      name: row.name,
      type: row.type_desc,
      sizeMb: num(row.size_mb),
      physicalName: row.physical_name,
      growth: num(row.growth),
      percentGrowth: Boolean(row.is_percent_growth),
    }))
    const databases = (databaseRows ?? []).map((row) => {
      const own = files.filter((file) => file.database === row.name)
      const dataMb = own.filter((file) => file.type === 'ROWS').reduce((sum, file) => sum + file.sizeMb, 0)
      const logMb = own.filter((file) => file.type === 'LOG').reduce((sum, file) => sum + file.sizeMb, 0)

      return {
        name: row.name,
        state: row.state_desc,
        recovery: row.recovery_model_desc,
        logReuseWait: row.log_reuse_wait_desc,
        autoClose: Boolean(row.is_auto_close_on),
        autoShrink: Boolean(row.is_auto_shrink_on),
        pageVerify: row.page_verify_option_desc,
        compatibility: num(row.compatibility_level),
        dataMb,
        logMb,
      }
    })
    const backups = Object.fromEntries((backupRows ?? []).map((row) => [row.database_name, row.last_backup]))
    const startedAtDb = os.sqlserver_start_time instanceof Date ? os.sqlserver_start_time.getTime() : 0

    return {
      type: source.type ?? 'sqlserver',
      product: source.type ?? 'sqlserver',
      label: source.name,
      host: source.host,
      port: Number(source.port) || typeMeta(source.type).defaultPort || 1433,
      database: source.database || 'master',
      version: versionRows?.[0]?.version ?? '',
      productVersion: versionRows?.[0]?.product_version ?? '',
      edition: versionRows?.[0]?.edition ?? '',
      uptimeSec: startedAtDb ? Math.max(0, Math.round((Date.now() - startedAtDb) / 1000)) : 0,
      serverName: os.server_name ?? '',
      cpuCount: num(os.cpu_count),
      physicalMemoryGb: num(os.physical_memory_gb),
      config,
      databases,
      files,
      sessions: {
        total: num(sessionRows?.[0]?.total),
        running: num(sessionRows?.[0]?.running),
        sleeping: num(sessionRows?.[0]?.sleeping),
      },
      longQueries: (longRows ?? []).map((row) => ({
        sessionId: num(row.session_id),
        status: row.status,
        seconds: num(row.elapsed_sec),
        cpu: num(row.cpu_time),
        waitType: row.wait_type,
        blocking: num(row.blocking_session_id),
        sql: row.sql_text,
      })),
      lockWaits: (lockRows ?? []).map((row) => ({
        sessionId: num(row.request_session_id),
        resourceType: row.resource_type,
        resource: row.resource_description,
        mode: row.request_mode,
      })),
      waits: (waitRows ?? []).map((row) => ({
        type: row.wait_type,
        tasks: num(row.waiting_tasks_count),
        waitMs: num(row.wait_time_ms),
        maxMs: num(row.max_wait_time_ms),
      })),
      memory: {
        pageLifeExpectancy: memory['Page life expectancy'] ?? null,
        bufferHitRate: bufferHit,
      },
      backups,
      fragmentation: (fragRows ?? []).map((row) => ({
        table: row.table_name,
        index: row.index_name,
        fragPct: num(row.frag_pct),
        pages: num(row.page_count),
      })),
      tempdbMb: num(tempRows?.[0]?.size_mb),
      collectMs: Date.now() - startedAt,
      warnings,
    }
  } finally {
    await pool.close().catch(() => null)
  }
}

/**
 * 测试连接
 * @param {object} source 数据源
 * @returns {Promise<{ok: boolean, version?: string, latencyMs: number, message: string}>} 结果
 */
export async function testSqlserver(source) {
  const sql = driver()
  const startedAt = Date.now()
  const pool = await new sql.ConnectionPool(options(source)).connect()

  try {
    const result = await pool.request().query("SELECT CAST(SERVERPROPERTY('ProductVersion') AS varchar(50)) version")

    return { ok: true, version: result.recordset?.[0]?.version, latencyMs: Date.now() - startedAt, message: '连接成功' }
  } finally {
    await pool.close().catch(() => null)
  }
}

export default { collectSqlserver, testSqlserver }