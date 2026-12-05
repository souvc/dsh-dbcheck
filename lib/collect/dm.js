/**
 * 达梦 DM8 采集器：dmdb 驱动（与 oracledb API 接近）。
 * 只发 SELECT，查询 V$ / DBA_ 视图。
 */
import { createRequire } from 'node:module'
import { reportLog, reportStep } from '../progress.js'
import { typeMeta } from '../types.js'

const require = createRequire(import.meta.url)

const QUERY_TIMEOUT = 10000

/**
 * 加载驱动
 * @returns {object} dmdb
 */
function driver() {
  try {
    return require('dmdb')
  } catch {
    throw new Error('缺少 dmdb 驱动：在插件目录执行 npm install dmdb 后重启 Harness')
  }
}

/**
 * 连接参数
 * @param {object} source 数据源
 * @returns {object} 参数
 */
function options(source) {
  const meta = typeMeta(source.type)

  return {
    user: source.user || meta.defaultUser || 'SYSDBA',
    password: source.password ?? '',
    connectString: `${source.host || '127.0.0.1'}:${Number(source.port) || meta.defaultPort || 5236}`,
  }
}

/**
 * 执行查询
 * @param {object} conn 连接
 * @param {string} sql SQL
 * @param {string} label 章节
 * @param {(message: string) => void} warn 提示
 * @returns {Promise<Array<object>|null>} 行
 */
async function query(conn, sql, label, warn) {
  reportStep(label)

  try {
    const result = await conn.execute(sql, [], { outFormat: 4002 })
    const rows = result.rows ?? []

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
 * 采集 DM8
 * @param {object} source 数据源
 * @returns {Promise<object>} 上下文
 */
export async function collectDm(source) {
  const dmdb = driver()
  const startedAt = Date.now()
  const warnings = []
  const warn = (message) => {
    warnings.push(message)
    reportLog('warn', message)
  }

  reportStep('连接数据库')
  const conn = await dmdb.getConnection(options(source))

  try {
    const instanceRows = await query(conn, 'SELECT INSTANCE_NAME, HOST_NAME, SVR_VERSION, DB_VERSION, START_TIME, STATUS$, MODE$ FROM V$INSTANCE', '读取实例信息', warn)
    const databaseRows = await query(conn, 'SELECT NAME, CREATE_TIME, ARCH_MODE, STATUS$, ROLE$, MAX_SIZE, TOTAL_SIZE FROM V$DATABASE', '读取数据库信息', warn)
    const sessionRows = await query(conn, "SELECT COUNT(*) total, SUM(CASE WHEN STATE = 'ACTIVE' THEN 1 ELSE 0 END) active FROM V$SESSIONS", '读取会话统计', warn)
    const sessionDetail = await query(conn, 'SELECT USER_NAME, STATE, COUNT(*) cnt FROM V$SESSIONS GROUP BY USER_NAME, STATE ORDER BY cnt DESC', '读取会话明细', warn)
    const longRows = await query(conn, 'SELECT SESS_ID, USER_NAME, STATE, CLNT_IP, DATEDIFF(SS, CREATE_TIME, SYSDATE) duration_sec FROM V$SESSIONS WHERE STATE = \'ACTIVE\' AND DATEDIFF(SS, CREATE_TIME, SYSDATE) >= 60 ORDER BY duration_sec DESC', '读取长查询', warn)
    const tablespaceRows = await query(conn, `SELECT t.TABLESPACE_NAME, t.STATUS,
      d.BYTES, d.MAXBYTES, d.AUTOEXTENSIBLE
      FROM DBA_TABLESPACES t LEFT JOIN DBA_DATA_FILES d ON t.TABLESPACE_NAME = d.TABLESPACE_NAME
      ORDER BY t.TABLESPACE_NAME`, '读取表空间', warn)
    const freeRows = await query(conn, `SELECT TABLESPACE_NAME, SUM(BYTES) FREE_BYTES
      FROM DBA_FREE_SPACE GROUP BY TABLESPACE_NAME`, '读取表空间剩余空间', warn)
    const tempRows = await query(conn, 'SELECT TABLESPACE_NAME, ROUND(SUM(BYTES) / 1024 / 1024, 2) total_mb FROM DBA_TEMP_FILES GROUP BY TABLESPACE_NAME', '读取临时表空间', warn)
    const paramRows = await query(conn, `SELECT NAME, VALUE FROM V$PARAMETER WHERE NAME IN (
      'MAX_SESSIONS','MEMORY_TARGET','MEMORY_POOL','BUFFER','BUFFER_POOLS','SORT_BUF_SIZE',
      'UNDO_RETENTION','ARCH_DIR','ARCH_MODE','PWD_POLICY','ENABLE_MONITOR'
    )`, '读取全局参数', warn)
    const bufferRows = await query(conn, 'SELECT NAME, SUM(N_PAGES * PAGE_SIZE) / 1024 / 1024 size_mb FROM V$BUFFERPOOL GROUP BY NAME', '读取缓冲池', warn)
    const invalidRows = await query(conn, "SELECT OWNER, OBJECT_TYPE, COUNT(*) cnt FROM DBA_OBJECTS WHERE STATUS = 'INVALID' AND OWNER NOT IN ('SYS','SYSTEM') GROUP BY OWNER, OBJECT_TYPE", '读取无效对象', warn)
    const userRows = await query(conn, 'SELECT USERNAME, ACCOUNT_STATUS, CREATED FROM DBA_USERS', '读取用户', warn)
    const lockRows = await query(conn, `SELECT tw.ID waiter_id, tw.WAIT_FOR_ID blocker_id, tw.WAIT_TIME wait_ms, tw.LOCK lock_type
      FROM V$TRXWAIT tw ORDER BY tw.WAIT_TIME DESC`, '读取锁等待', warn)
    const backupRows = await query(conn, 'SELECT BACKUP_NAME, LEVEL, BACKUP_TIME, DEVICE_TYPE FROM V$BACKUPSET ORDER BY BACKUP_TIME DESC LIMIT 20', '读取备份记录', warn)
    const archiveRows = await query(conn, 'SELECT NAME, VALUE FROM V$PARAMETER WHERE NAME IN (\'ARCH_MODE\',\'ARCH_DIR\')', '读取归档配置', warn)

    const params = Object.fromEntries((paramRows ?? []).map((row) => [String(row.name).toLowerCase(), row.value]))
    const instance = instanceRows?.[0] ?? {}
    const database = databaseRows?.[0] ?? {}
    const startedAtDb = instance.start_time instanceof Date ? instance.start_time.getTime() : 0
    const sessionInfo = sessionRows?.[0] ?? {}
    const maxSessions = num(params.max_sessions)
    const freeMap = Object.fromEntries((freeRows ?? []).map((row) => [row.tablespace_name, num(row.free_bytes)]))
    const tbsMap = new Map()

    for (const row of tablespaceRows ?? []) {
      const name = row.tablespace_name
      const item = tbsMap.get(name) ?? { name, status: row.status, totalMb: 0, maxMb: 0, freeMb: freeMap[name] ?? 0 }

      item.totalMb += num(row.bytes) / 1024 / 1024
      item.maxMb += String(row.autoextensible ?? '').toUpperCase() === 'YES'
        ? Math.max(num(row.maxbytes), num(row.bytes)) / 1024 / 1024
        : num(row.bytes) / 1024 / 1024
      tbsMap.set(name, item)
    }

    const tablespaces = [...tbsMap.values()].map((item) => {
      const free = Math.min(item.totalMb, item.freeMb / 1024 / 1024)
      const usedPct = item.totalMb ? ((item.totalMb - free) * 100) / item.totalMb : 0

      return { ...item, usedPct }
    })
    const invalidObjects = (invalidRows ?? []).map((row) => ({ owner: row.owner, type: row.object_type, count: num(row.cnt) }))
    const backups = (backupRows ?? []).map((row) => ({
      name: row.backup_name,
      level: row.level,
      time: row.backup_time instanceof Date ? row.backup_time.toISOString() : row.backup_time,
      device: row.device_type,
    }))

    return {
      type: source.type ?? 'dm',
      product: source.type ?? 'dm',
      label: source.name,
      host: source.host,
      port: Number(source.port) || typeMeta(source.type).defaultPort || 5236,
      database: source.database || database.name || '',
      version: instance.svr_version ?? instance.db_version ?? '',
      instance: instance.instance_name ?? '',
      hostName: instance.host_name ?? '',
      status: instance.status ?? '',
      mode: instance.mode ?? '',
      uptimeSec: startedAtDb ? Math.max(0, Math.round((Date.now() - startedAtDb) / 1000)) : 0,
      databaseInfo: {
        name: database.name ?? '',
        archMode: database.arch_mode ?? params.arch_mode ?? '',
        role: database.role ?? '',
        totalSizeMb: num(database.total_size) / 1024 / 1024,
      },
      params,
      sessions: { total: num(sessionInfo.total), active: num(sessionInfo.active), max: maxSessions },
      sessionDetail: (sessionDetail ?? []).map((row) => ({ user: row.user_name, state: row.state, count: num(row.cnt) })),
      longQueries: (longRows ?? []).map((row) => ({ sessionId: num(row.sess_id), user: row.user_name, state: row.state, ip: row.clnt_ip, seconds: num(row.duration_sec) })),
      tablespaces,
      tempTablespaces: (tempRows ?? []).map((row) => ({ name: row.tablespace_name, totalMb: num(row.total_mb) })),
      bufferPools: (bufferRows ?? []).map((row) => ({ name: row.name, sizeMb: num(row.size_mb) })),
      bufferTotalMb: (bufferRows ?? []).reduce((sum, row) => sum + num(row.size_mb), 0),
      invalidObjects,
      invalidCount: invalidObjects.reduce((sum, item) => sum + item.count, 0),
      users: (userRows ?? []).map((row) => ({ name: row.username, status: row.account_status })),
      lockWaits: (lockRows ?? []).map((row) => ({ waiter: num(row.waiter_id), blocker: num(row.blocker_id), waitMs: num(row.wait_ms), type: row.lock_type })),
      backups,
      archive: { mode: params.arch_mode ?? '', dir: params.arch_dir ?? '' },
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
export async function testDm(source) {
  const dmdb = driver()
  const startedAt = Date.now()
  const conn = await dmdb.getConnection(options(source))

  try {
    const result = await conn.execute('SELECT SVR_VERSION FROM V$INSTANCE', [], { outFormat: 4002 })
    const row = result.rows?.[0] ?? {}
    const version = row.SVR_VERSION ?? Object.values(row)[0] ?? ''

    return { ok: true, version, latencyMs: Date.now() - startedAt, message: '连接成功' }
  } finally {
    await conn.close().catch(() => null)
  }
}

export default { collectDm, testDm }