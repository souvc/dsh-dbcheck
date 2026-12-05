/**
 * IBM Db2 采集器（可选驱动）。
 * 需要手动安装 ibm_db 及 IBM Data Server CLI Driver；未安装时给出明确提示，不影响其它数据库类型。
 */
import { createRequire } from 'node:module'
import { reportLog, reportStep } from '../progress.js'
import { typeMeta } from '../types.js'

const require = createRequire(import.meta.url)

/**
 * 加载驱动
 * @returns {object} ibmdb
 */
function driver() {
  try {
    return require('ibm_db')
  } catch {
    throw new Error('未安装 Db2 驱动：在插件目录执行 npm install ibm_db，并安装 IBM Data Server CLI Driver 后重启 Harness')
  }
}

/**
 * 连接串
 * @param {object} source 数据源
 * @returns {string} 连接串
 */
function connStr(source) {
  const meta = typeMeta(source.type)
  const host = source.host || '127.0.0.1'
  const port = Number(source.port) || meta.defaultPort || 50000
  const database = source.database || meta.defaultDatabase || 'SAMPLE'

  return `DATABASE=${database};HOSTNAME=${host};PORT=${port};PROTOCOL=TCPIP;UID=${source.user || 'db2admin'};PWD=${source.password ?? ''};ConnectTimeout=10;`
}

/**
 * Promise 化 open
 * @param {object} ibmdb 驱动
 * @param {string} str 连接串
 * @returns {Promise<object>} 连接
 */
function open(ibmdb, str) {
  return new Promise((resolve, reject) => {
    ibmdb.open(str, (error, connection) => {
      if (error) reject(error)
      else resolve(connection)
    })
  })
}

/**
 * Promise 化 query
 * @param {object} conn 连接
 * @param {string} sql SQL
 * @returns {Promise<Array<object>>} 行
 */
function queryRaw(conn, sql) {
  return new Promise((resolve, reject) => {
    conn.query(sql, (error, rows) => {
      if (error) reject(error)
      else resolve(rows ?? [])
    })
  })
}

/**
 * 执行查询，失败记 warning
 * @param {object} conn 连接
 * @param {string} sql SQL
 * @param {string} label 章节
 * @param {(message: string) => void} warn 提示
 * @returns {Promise<Array<object>|null>} 行
 */
async function query(conn, sql, label, warn) {
  reportStep(label)

  try {
    const rows = await queryRaw(conn, sql)

    return rows.map((row) => Object.fromEntries(
      Object.entries(row).map(([key, value]) => [key.toLowerCase(), value]),
    ))
  } catch (error) {
    warn(`${label}：${String(error.message ?? error).split('\n')[0].slice(0, 180)}`)
    return null
  }
}

/**
 * 数字
 * @param {unknown} value 值
 * @param {number=} fallback 默认
 * @returns {number} 数字
 */
function num(value, fallback = 0) {
  const parsed = Number(value)

  return Number.isFinite(parsed) ? parsed : fallback
}

/**
 * 采集 Db2
 * @param {object} source 数据源
 * @returns {Promise<object>} 上下文
 */
export async function collectDb2(source) {
  const ibmdb = driver()
  const startedAt = Date.now()
  const warnings = []
  const warn = (message) => {
    warnings.push(message)
    reportLog('warn', message)
  }

  reportStep('连接数据库')
  const conn = await open(ibmdb, connStr(source))

  try {
    const infoRows = await query(conn, `SELECT SERVICE_LEVEL, INST_NAME, HOST_NAME FROM TABLE(sysproc.env_get_inst_info())`, '读取实例信息', warn)
    const dbRows = await query(conn, `SELECT DB_NAME, DB_STATUS, ALIAS FROM TABLE(sysproc.env_get_inst_info())`, '读取数据库信息', warn)
    const cfgRows = await query(conn, `SELECT NAME, VALUE, VALUE_FLAGS FROM SYSIBMADM.DBCFG WHERE NAME IN (
      'max_connections','maxlocks','locktimeout','logprimary','logsecond','logfilsiz','numdb','sheapthres_shr'
    )`, '读取数据库配置', warn)
    const tbsRows = await query(conn, `SELECT TBSP_NAME, TBSP_TYPE, TBSP_TOTAL_SIZE_KB, TBSP_USED_SIZE_KB,
      TBSP_UTILIZATION_PERCENT FROM SYSIBMADM.TBSP_UTILIZATION`, '读取表空间', warn)
    const sessionRows = await query(conn, `SELECT COUNT(*) total,
      SUM(CASE WHEN ACTIVITY_STATE = 'EXECUTING' THEN 1 ELSE 0 END) active
      FROM TABLE(MON_GET_CONNECTION(NULL, NULL, -2))`, '读取连接统计', warn)
    const activityRows = await query(conn, `SELECT APPLICATION_HANDLE, SESSION_AUTH_ID,
      ACTIVITY_STATE, TOTAL_CPU_TIME, TOTAL_WAIT_TIME, UOW_START_TIME
      FROM TABLE(MON_GET_ACTIVITY(NULL, -1))`, '读取活动会话', warn)
    const lockRows = await query(conn, `SELECT LOCK_OBJECT_TYPE, LOCK_MODE, LOCK_STATUS, COUNT(*) cnt
      FROM TABLE(MON_GET_LOCKS(NULL, -1)) GROUP BY LOCK_OBJECT_TYPE, LOCK_MODE, LOCK_STATUS`, '读取锁等待', warn)
    const deadlockRows = await query(conn, `SELECT * FROM TABLE(MON_GET_DEADLOCK(NULL, -1))`, '读取死锁', warn)
    const bpRows = await query(conn, `SELECT BP_NAME, TOTAL_HIT_RATIO_PERCENT, DATA_HIT_RATIO_PERCENT,
      INDEX_HIT_RATIO_PERCENT FROM SYSIBMADM.BP_HITRATIO`, '读取缓冲池命中率', warn)
    const tableRows = await query(conn, `SELECT TABSCHEMA, TABNAME, DATA_OBJECT_P_SIZE, INDEX_OBJECT_P_SIZE
      FROM SYSIBMADM.TOP_TABLES ORDER BY DATA_OBJECT_P_SIZE DESC FETCH FIRST 20 ROWS ONLY`, '读取大表', warn)
    const invalidRows = await query(conn, `SELECT OWNER, OBJECT_TYPE, COUNT(*) cnt FROM SYSCAT.INVALIDOBJECTS
      GROUP BY OWNER, OBJECT_TYPE`, '读取无效对象', warn)
    const backupRows = await query(conn, `SELECT START_TIME, OPERATION, OBJECT_TYPE, STATUS
      FROM SYSIBMADM.DB_HISTORY WHERE OPERATION = 'B' ORDER BY START_TIME DESC FETCH FIRST 10 ROWS ONLY`, '读取备份记录', warn)

    const info = infoRows?.[0] ?? {}
    const db = dbRows?.[0] ?? {}
    const config = Object.fromEntries((cfgRows ?? []).map((row) => [row.name, num(row.value)]))
    const tablespaces = (tbsRows ?? []).map((row) => {
      const totalMb = num(row.tbsp_total_size_kb) / 1024
      const usedMb = num(row.tbsp_used_size_kb) / 1024

      return {
        name: row.tbsp_name,
        type: row.tbsp_type,
        totalMb,
        usedMb,
        freeMb: Math.max(0, totalMb - usedMb),
        usedPct: totalMb ? (usedMb * 100) / totalMb : num(row.tbsp_utilization_percent),
      }
    })
    const activities = (activityRows ?? []).map((row) => ({
      appHandle: row.application_handle,
      user: row.session_auth_id,
      state: row.activity_state,
      cpuMs: num(row.total_cpu_time),
      waitMs: num(row.total_wait_time),
      uowStart: row.uow_start_time,
    }))
    const lockWaits = (lockRows ?? []).filter((row) => String(row.lock_status ?? '').toUpperCase().includes('WAIT'))
    const bp = (bpRows ?? []).map((row) => ({
      name: row.bp_name,
      totalHit: num(row.total_hit_ratio_percent),
      dataHit: num(row.data_hit_ratio_percent),
      indexHit: num(row.index_hit_ratio_percent),
    }))

    return {
      type: source.type ?? 'db2',
      product: source.type ?? 'db2',
      label: source.name,
      host: source.host,
      port: Number(source.port) || typeMeta(source.type).defaultPort || 50000,
      database: source.database || db.db_name || '',
      version: info.service_level ?? '',
      instance: info.inst_name ?? '',
      hostName: info.host_name ?? '',
      status: db.db_status ?? '',
      config,
      tablespaces,
      sessions: {
        total: num(sessionRows?.[0]?.total),
        active: num(sessionRows?.[0]?.active),
        max: num(config.max_connections),
      },
      activities,
      longQueries: activities.filter((item) => item.cpuMs >= 300000).map((item) => ({
        sessionId: item.appHandle,
        user: item.user,
        state: item.state,
        seconds: Math.round(item.cpuMs / 1000),
      })),
      lockWaits,
      locks: (lockRows ?? []).map((row) => ({ type: row.lock_object_type, mode: row.lock_mode, status: row.lock_status, count: num(row.cnt) })),
      deadlocks: deadlockRows ?? [],
      bufferPools: bp,
      bufferHit: bp.length ? Math.min(...bp.map((item) => item.totalHit)) : null,
      topTables: (tableRows ?? []).map((row) => ({
        schema: row.tabschema,
        name: row.tabname,
        dataMb: num(row.data_object_p_size),
        indexMb: num(row.index_object_p_size),
      })),
      invalidObjects: (invalidRows ?? []).map((row) => ({ owner: row.owner, type: row.object_type, count: num(row.cnt) })),
      invalidCount: (invalidRows ?? []).reduce((sum, row) => sum + num(row.cnt), 0),
      backups: (backupRows ?? []).map((row) => ({
        time: row.start_time instanceof Date ? row.start_time.toISOString() : row.start_time,
        operation: row.operation,
        status: row.status,
      })),
      collectMs: Date.now() - startedAt,
      warnings,
    }
  } finally {
    await new Promise((resolve) => conn.close(() => resolve()))
  }
}

/**
 * 测试连接
 * @param {object} source 数据源
 * @returns {Promise<{ok: boolean, version?: string, latencyMs: number, message: string}>} 结果
 */
export async function testDb2(source) {
  const ibmdb = driver()
  const startedAt = Date.now()
  const conn = await open(ibmdb, connStr(source))

  try {
    const rows = await queryRaw(conn, 'SELECT SERVICE_LEVEL FROM TABLE(sysproc.env_get_inst_info())')

    return { ok: true, version: rows?.[0]?.SERVICE_LEVEL, latencyMs: Date.now() - startedAt, message: '连接成功' }
  } finally {
    await new Promise((resolve) => conn.close(() => resolve()))
  }
}

export default { collectDb2, testDb2 }