/**
 * Oracle / OceanBase Oracle 模式采集器。
 * 只发 SELECT，全部走数据字典与 v$ 视图；缺权限的章节记 warning，不影响其它章节。
 * 使用 node-oracledb 的 thin 模式，不需要安装 Oracle Instant Client。
 */
import { createRequire } from 'node:module'
import { reportLog, reportStep } from '../progress.js'
import { typeMeta } from '../types.js'

const require = createRequire(import.meta.url)

/** 单条查询上限（毫秒） */
const QUERY_TIMEOUT = 8000

/**
 * 加载驱动
 * @returns {object} oracledb
 */
function driver() {
  try {
    return require('oracledb')
  } catch {
    throw new Error('缺少 oracledb 驱动：在插件目录执行 npm install oracledb 后重启 Harness')
  }
}

/**
 * 连接串：host:port/service
 * @param {object} source 数据源
 * @returns {string} connectString
 */
function connectString(source) {
  const meta = typeMeta(source.type)
  const host = source.host || '127.0.0.1'
  const port = Number(source.port) || meta.defaultPort || 1521
  const service = source.database || meta.defaultDatabase || 'ORCL'

  return `${host}:${port}/${service}`
}

/**
 * 执行查询，失败返回 null
 * @param {object} conn 连接
 * @param {string} sql SQL
 * @param {string} label 章节
 * @param {(message: string) => void} warn 记录提示
 * @param {number=} timeout 超时
 * @returns {Promise<Array<object>|null>} 行（键统一小写）
 */
async function query(conn, sql, label, warn, timeout = QUERY_TIMEOUT) {
  reportStep(label)

  let timer

  try {
    const result = await Promise.race([
      conn.execute(sql, {}, { callTimeout: timeout, outFormat: 4002 }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('查询超时')), timeout + 1000)
      }),
    ])

    return (result.rows ?? []).map((row) => Object.fromEntries(
      Object.entries(row).map(([key, value]) => [key.toLowerCase(), value]),
    ))
  } catch (error) {
    warn(`${label}：${String(error.message ?? error).split('\n')[0].slice(0, 180)}`)
    return null
  } finally {
    clearTimeout(timer)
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
 * 采集 Oracle
 * @param {object} source 数据源
 * @returns {Promise<object>} 上下文
 */
export async function collectOracle(source) {
  const oracledb = driver()
  const startedAt = Date.now()
  const warnings = []
  const warn = (message) => {
    warnings.push(message)
    reportLog('warn', message)
  }

  reportStep('连接数据库')
  const conn = await oracledb.getConnection({
    user: source.user || typeMeta(source.type).defaultUser || 'system',
    password: source.password ?? '',
    connectString: connectString(source),
  })

  try {
    const versionRows = await query(conn, 'SELECT banner FROM v$version WHERE ROWNUM = 1', '读取版本信息', warn)
    const instanceRows = await query(conn, 'SELECT instance_name, host_name, version, startup_time, status FROM v$instance', '读取实例信息', warn)
    const databaseRows = await query(conn, 'SELECT name, dbid, log_mode, open_mode, database_role, flashback_on FROM v$database', '读取数据库信息', warn)
    const paramRows = await query(conn, `SELECT name, value FROM v$parameter WHERE name IN (
      'sessions','processes','sga_target','sga_max_size','pga_aggregate_target','memory_target',
      'db_cache_size','shared_pool_size','undo_retention','db_block_size','archive_lag_target'
    )`, '读取全局参数', warn)
    const sgaRows = await query(conn, 'SELECT name, bytes FROM v$sgainfo', '读取 SGA 信息', warn)
    const pgaRows = await query(conn, "SELECT name, value FROM v$pgastat WHERE name = 'total PGA allocated'", '读取 PGA 信息', warn)
    const sysstatRows = await query(conn, `SELECT name, value FROM v$sysstat WHERE name IN (
      'db block gets','consistent gets','physical reads','session logical reads'
    )`, '读取缓存命中率', warn)
    const sessionRows = await query(conn, `SELECT COUNT(*) total,
      SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) active,
      SUM(CASE WHEN status = 'ACTIVE' AND type = 'USER' THEN 1 ELSE 0 END) active_user
      FROM v$session`, '读取会话统计', warn)
    const sessionList = await query(conn, `SELECT sid, serial# serial_no, username, status, machine, program,
      last_call_et, sql_id, blocking_session, event, wait_class
      FROM v$session WHERE type = 'USER' AND status = 'ACTIVE'`, '读取会话列表', warn)
    const longQueries = await query(conn, `SELECT sid, serial# serial_no, username, machine, last_call_et, sql_id, event
      FROM v$session WHERE type = 'USER' AND status = 'ACTIVE' AND last_call_et >= 60
      ORDER BY last_call_et DESC`, '读取长查询', warn)
    const lockRows = await query(conn, `SELECT blocking_session, COUNT(*) cnt
      FROM v$session WHERE blocking_session IS NOT NULL GROUP BY blocking_session`, '读取锁等待', warn)
    const tablespaceRows = await query(conn, `SELECT df.tablespace_name,
      ROUND(df.total_mb, 2) total_mb,
      ROUND(NVL(fs.free_mb, 0), 2) free_mb,
      ROUND((df.total_mb - NVL(fs.free_mb, 0)) * 100 / GREATEST(df.total_mb, 1), 2) used_pct
      FROM (SELECT tablespace_name, SUM(bytes) / 1024 / 1024 total_mb FROM dba_data_files GROUP BY tablespace_name) df
      LEFT JOIN (SELECT tablespace_name, SUM(bytes) / 1024 / 1024 free_mb FROM dba_free_space GROUP BY tablespace_name) fs
      ON df.tablespace_name = fs.tablespace_name ORDER BY used_pct DESC`, '读取表空间', warn)
    const tempRows = await query(conn, `SELECT tablespace_name, ROUND(SUM(bytes) / 1024 / 1024, 2) total_mb
      FROM dba_temp_files GROUP BY tablespace_name`, '读取临时表空间', warn)
    const dataFileRows = await query(conn, `SELECT file_name, tablespace_name, ROUND(bytes / 1024 / 1024, 2) size_mb,
      autoextensible, ROUND(maxbytes / 1024 / 1024, 2) max_mb, status FROM dba_data_files`, '读取数据文件', warn)
    const redoRows = await query(conn, 'SELECT group# group_no, members, ROUND(bytes / 1024 / 1024, 2) size_mb, status FROM v$log', '读取重做日志', warn)
    const invalidRows = await query(conn, `SELECT owner, object_type, COUNT(*) cnt FROM dba_objects
      WHERE status = 'INVALID' GROUP BY owner, object_type ORDER BY cnt DESC`, '读取无效对象', warn)
    const archiveRows = await query(conn, `SELECT dest_name, status, error FROM v$archive_dest
      WHERE error IS NOT NULL AND error <> ' '`, '读取归档目标', warn)
    const backupRows = await query(conn, `SELECT MAX(start_time) last_backup, COUNT(*) backups
      FROM v$rman_backup_job_details WHERE status = 'COMPLETED' AND start_time > SYSDATE - 30`, '读取备份记录', warn)

    const params = Object.fromEntries((paramRows ?? []).map((row) => [row.name, row.value]))
    const instance = instanceRows?.[0] ?? {}
    const database = databaseRows?.[0] ?? {}
    const startedAtDb = instance.startup_time instanceof Date ? instance.startup_time.getTime() : 0
    const uptimeSec = startedAtDb ? Math.max(0, Math.round((Date.now() - startedAtDb) / 1000)) : 0

    const buffer = Object.fromEntries((sysstatRows ?? []).map((row) => [row.name, num(row.value)]))
    const logical = buffer['db block gets'] + buffer['consistent gets']
    const physical = buffer['physical reads']
    const bufferHitRate = logical ? Math.max(0, 100 - (physical * 100) / logical) : null

    const sga = Object.fromEntries((sgaRows ?? []).map((row) => [row.name, num(row.bytes)]))
    const sgaBytes = sga['Maximum SGA Size'] || num(params.sga_target) || num(params.sga_max_size)
    const pgaBytes = num(pgaRows?.[0]?.value) || num(params.pga_aggregate_target)
    const tablespaces = (tablespaceRows ?? []).map((row) => ({
      name: row.tablespace_name,
      totalMb: num(row.total_mb),
      freeMb: num(row.free_mb),
      usedPct: num(row.used_pct),
    }))
    const invalidObjects = (invalidRows ?? []).map((row) => ({
      owner: row.owner,
      type: row.object_type,
      count: num(row.cnt),
    }))
    const sessionInfo = sessionRows?.[0] ?? {}

    return {
      type: source.type ?? 'oracle',
      product: source.type ?? 'oracle',
      label: source.name,
      host: source.host,
      port: Number(source.port) || typeMeta(source.type).defaultPort || 1521,
      database: source.database || database.name || '',
      version: versionRows?.[0]?.banner ?? instance.version ?? '',
      banner: versionRows?.[0]?.banner ?? '',
      instance: {
        name: instance.instance_name ?? '',
        host: instance.host_name ?? '',
        status: instance.status ?? '',
        startupTime: instance.startup_time instanceof Date ? instance.startup_time.toISOString() : '',
      },
      databaseInfo: {
        name: database.name ?? '',
        dbid: database.dbid ?? '',
        logMode: database.log_mode ?? '',
        openMode: database.open_mode ?? '',
        role: database.database_role ?? '',
        flashback: database.flashback_on ?? '',
      },
      uptimeSec,
      params,
      sgaBytes,
      pgaBytes,
      sga,
      bufferHitRate,
      tablespaces,
      tempTablespaces: (tempRows ?? []).map((row) => ({ name: row.tablespace_name, totalMb: num(row.total_mb) })),
      dataFiles: (dataFileRows ?? []).map((row) => ({
        file: row.file_name,
        tablespace: row.tablespace_name,
        sizeMb: num(row.size_mb),
        autoExtensible: row.autoextensible,
        maxMb: num(row.max_mb),
        status: row.status,
      })),
      redoLogs: (redoRows ?? []).map((row) => ({
        group: num(row.group),
        members: num(row.members),
        sizeMb: num(row.size_mb),
        status: row.status,
      })),
      sessions: {
        total: num(sessionInfo.total),
        active: num(sessionInfo.active),
        activeUser: num(sessionInfo.active_user),
      },
      sessionList: (sessionList ?? []).map((row) => ({
        sid: num(row.sid),
        serial: num(row.serial_no),
        user: row.username,
        machine: row.machine,
        program: row.program,
        seconds: num(row.last_call_et),
        sqlId: row.sql_id,
        blocking: num(row.blocking_session),
        event: row.event,
        waitClass: row.wait_class,
      })),
      longQueries: (longQueries ?? []).map((row) => ({
        sid: num(row.sid),
        user: row.username,
        machine: row.machine,
        seconds: num(row.last_call_et),
        sqlId: row.sql_id,
        event: row.event,
      })),
      lockWaits: (lockRows ?? []).map((row) => ({ blockingSid: num(row.blocking_session), count: num(row.cnt) })),
      invalidObjects,
      invalidCount: invalidObjects.reduce((sum, item) => sum + item.count, 0),
      archive: {
        logMode: database.log_mode ?? '',
        errors: (archiveRows ?? []).map((row) => ({ dest: row.dest_name, status: row.status, error: row.error })),
      },
      backups: {
        lastBackup: backupRows?.[0]?.last_backup instanceof Date ? backupRows[0].last_backup.toISOString() : '',
        count: num(backupRows?.[0]?.backups),
      },
      collectMs: Date.now() - startedAt,
      warnings,
    }
  } finally {
    await conn.close().catch(() => null)
  }
}

/**
 * 测试连接
 * @param {object} source 数据源
 * @returns {Promise<{ok: boolean, version?: string, latencyMs: number, message: string}>} 结果
 */
export async function testOracle(source) {
  const oracledb = driver()
  const startedAt = Date.now()
  const conn = await oracledb.getConnection({
    user: source.user || typeMeta(source.type).defaultUser || 'system',
    password: source.password ?? '',
    connectString: connectString(source),
  })

  try {
    const result = await conn.execute('SELECT banner FROM v$version WHERE ROWNUM = 1', {}, { outFormat: 4002 })
    const banner = result.rows?.[0]?.BANNER ?? ''

    return { ok: true, version: String(banner).split('\n')[0], latencyMs: Date.now() - startedAt, message: '连接成功' }
  } finally {
    await conn.close().catch(() => null)
  }
}

export default { collectOracle, testOracle }