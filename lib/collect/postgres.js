/**
 * PostgreSQL 采集器：只读查询（pg_settings / pg_stat_* / pg_class）。
 * 权限不足时会跳过对应章节并记录 warning。
 */
import { createRequire } from 'node:module'
import { reportLog, reportStep } from '../progress.js'
import { typeMeta } from '../types.js'
import { buildVolumes } from './disk.js'

const require = createRequire(import.meta.url)

/**
 * 加载驱动
 * @returns {object} pg
 */
function driver() {
  try {
    return require('pg')
  } catch {
    throw new Error('缺少 pg 驱动：在插件目录执行 npm install pg 后重启 Harness')
  }
}

/**
 * 连接参数
 * @param {object} source 数据源
 * @returns {object} pg 配置
 */
function options(source) {
  const meta = typeMeta(source.type)

  return {
    host: source.host || '127.0.0.1',
    port: Number(source.port) || meta.defaultPort || 5432,
    user: source.user || meta.defaultUser || 'postgres',
    password: source.password ?? '',
    database: source.database || meta.defaultDatabase || 'postgres',
    connectionTimeoutMillis: Number(source.connectTimeout) || 8000,
    statement_timeout: 20000,
    query_timeout: 20000,
    application_name: 'dsh-dbcheck',
    ...(source.ssl ? { ssl: { rejectUnauthorized: false } } : {}),
  }
}

/**
 * 按 pg_settings.unit 把容量类配置换算成字节
 * @param {string} setting 原始值
 * @param {string|null} unit 单位
 * @returns {number|string} 字节数或原值
 */
function withUnit(setting, unit) {
  const value = Number(setting)

  if (!unit || !Number.isFinite(value)) return setting

  const scale = { '8kB': 8 * 1024, kB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 }[unit]

  return scale ? value * scale : setting
}

/**
 * 采集 PostgreSQL
 * @param {object} source 数据源
 * @returns {Promise<object>} 上下文
 */
export async function collectPostgres(source) {
  const { Client } = driver()
  const warnings = []
  const startedAt = Date.now()
  const client = new Client(options(source))
  const warn = (message) => {
    if (warnings.length < 20) warnings.push(message)
    reportLog('warn', message)
  }

  /**
   * 查询（失败返回 null 并记一条提示）
   * @param {string} sql SQL
   * @param {string} label 章节
   * @returns {Promise<Array<object>|null>} 行
   */
  const query = async (sql, label) => {
    reportStep(label)

    try {
      const result = await client.query(sql)

      return result.rows
    } catch (error) {
      warn(`${label}：${error?.code ?? ''} ${error?.message ?? error}`.trim())

      return null
    }
  }

  await client.connect()

  try {
    const versionRows = await query(
      `SELECT version() AS version,
              current_setting('server_version_num')::int AS version_num,
              current_database() AS database,
              current_setting('TimeZone') AS time_zone`,
      '读取版本信息',
    )
    const server = versionRows?.[0] ?? {}

    const settingRows = await query('SELECT name, setting, unit FROM pg_settings', '读取配置参数')
    const params = {}

    for (const row of settingRows ?? []) {
      params[row.name] = withUnit(row.setting, row.unit)
    }

    const connRows = await query(
      `SELECT COUNT(*)::int AS current, current_setting('max_connections')::int AS max
       FROM pg_stat_activity`,
      '读取连接数',
    )

    const sessionRows = await query(
      `SELECT pid, usename AS user_name, state, client_addr,
              COALESCE(EXTRACT(EPOCH FROM (now() - query_start)), 0)::int AS seconds,
              COALESCE(query, '') AS query, wait_event_type
       FROM pg_stat_activity
       WHERE pid <> pg_backend_pid()
       ORDER BY query_start NULLS LAST
       LIMIT 60`,
      '读取会话',
    )

    const lockRows = await query('SELECT COUNT(*)::int AS waiting FROM pg_locks WHERE NOT granted', '读取锁等待')

    const databaseRows = await query(
      `SELECT datname AS name, pg_database_size(datname) AS bytes
       FROM pg_database
       WHERE NOT datistemplate
       ORDER BY pg_database_size(datname) DESC
       LIMIT 10`,
      '读取库容量',
    )

    const statRows = await query(
      `SELECT COALESCE(SUM(temp_bytes), 0) AS temp_bytes,
              COALESCE(SUM(blks_read), 0) AS disk_reads,
              ROUND(100 * SUM(blks_hit) / NULLIF(SUM(blks_hit + blks_read), 0), 2) AS cache_hit
       FROM pg_stat_database
       WHERE datname = current_database()`,
      '读取库统计',
    )

    const tableRows = await query(
      `SELECT n.nspname AS schema_name, c.relname AS table_name,
              c.reltuples::bigint AS rows,
              pg_total_relation_size(c.oid) AS size_bytes,
              COALESCE(s.n_dead_tup, 0)::bigint AS dead_tuples,
              COALESCE(s.n_live_tup, 0)::bigint AS live_tuples,
              to_char(s.last_vacuum, 'MM-DD HH24:MI') AS last_vacuum,
              to_char(s.last_autovacuum, 'MM-DD HH24:MI') AS last_autovacuum,
              EXISTS (
                SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary
              ) AS has_pk
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
       WHERE c.relkind = 'r'
         AND n.nspname NOT IN ('pg_catalog', 'information_schema')
         AND n.nspname NOT LIKE 'pg_toast%'
       ORDER BY pg_total_relation_size(c.oid) DESC
       LIMIT 40`,
      '读取表清单',
    )

    const indexRows = await query(
      `SELECT n.nspname AS schema_name, ic.relname AS index_name, tc.relname AS table_name,
              s.idx_scan AS scans, pg_relation_size(s.indexrelid) AS size_bytes
       FROM pg_stat_user_indexes s
       JOIN pg_index i ON i.indexrelid = s.indexrelid
       JOIN pg_class ic ON ic.oid = s.indexrelid
       JOIN pg_class tc ON tc.oid = s.relid
       JOIN pg_namespace n ON n.oid = ic.relnamespace
       WHERE NOT i.indisunique
       ORDER BY pg_relation_size(s.indexrelid) DESC
       LIMIT 60`,
      '读取索引统计',
    )

    const replicationRows = await query(
      'SELECT client_addr, state, replay_lag::text AS replay_lag FROM pg_stat_replication',
      '读取复制状态',
    )

    const slotRows = await query('SELECT COUNT(*)::int AS slots FROM pg_replication_slots', '读取复制槽')
    const extensionRows = await query(
      "SELECT COUNT(*)::int AS installed FROM pg_extension WHERE extname = 'pg_stat_statements'",
      '读取扩展',
    )

    const hasStatStatements = Number(extensionRows?.[0]?.installed) > 0

    const ageRows = await query(
      `SELECT datname AS name, age(datfrozenxid) AS age
       FROM pg_database
       WHERE NOT datistemplate
       ORDER BY age DESC
       LIMIT 5`,
      '读取事务 ID 年龄',
    )

    const invalidRows = await query(
      `SELECT n.nspname AS schema_name, ic.relname AS index_name, tc.relname AS table_name
       FROM pg_index i
       JOIN pg_class ic ON ic.oid = i.indexrelid
       JOIN pg_class tc ON tc.oid = i.indrelid
       JOIN pg_namespace n ON n.oid = ic.relnamespace
       WHERE NOT i.indisvalid
       LIMIT 20`,
      '读取无效索引',
    )

    const superRows = await query(
      'SELECT rolname FROM pg_roles WHERE rolsuper ORDER BY rolname',
      '读取超级用户',
    )

    const checkpointSql = Number(server.version_num) >= 170000
      ? 'SELECT num_timed AS checkpoints_timed, num_requested AS checkpoints_req FROM pg_stat_checkpointer'
      : 'SELECT checkpoints_timed, checkpoints_req FROM pg_stat_bgwriter'
    const checkpointRows = await query(checkpointSql, '读取检查点统计')

    const publicRows = await query(
      `SELECT EXISTS (
         SELECT 1
         FROM pg_namespace n, aclexplode(n.nspacl) a
         WHERE n.nspname = 'public' AND a.grantee = 0 AND a.privilege_type = 'CREATE'
       ) AS public_create`,
      '读取 public schema 权限',
    )

    let slowQueries = []

    if (hasStatStatements) {
      const slowRows = await query(
        `SELECT query, calls, mean_exec_time AS avg_ms, max_exec_time AS max_ms, total_exec_time AS total_ms
         FROM pg_stat_statements
         WHERE query NOT LIKE '%pg_stat_statements%'
         ORDER BY total_exec_time DESC
         LIMIT 8`,
        '读取慢查询统计',
      )

      slowQueries = (slowRows ?? []).map((row) => ({
        sql: String(row.query ?? '').replace(/\s+/g, ' ').slice(0, 500),
        calls: Number(row.calls) || 0,
        avgMs: Number(row.avg_ms) || 0,
        maxMs: Number(row.max_ms) || 0,
        totalMs: Number(row.total_ms) || 0,
      }))
    }

    const uptimeRows = await query(
      'SELECT EXTRACT(EPOCH FROM (now() - pg_postmaster_start_time()))::int AS uptime',
      '读取运行时长',
    )

    // WAL 目录体积：PG 10+ 可读；权限不足或老版本时只记提示，不影响其余章节
    const walRows = await query(
      `SELECT size FROM pg_ls_waldir()`,
      '读取 WAL 目录',
    )
    const walBytes = (walRows ?? []).reduce((sum, item) => sum + (Number(item.size) || 0), 0)

    // data_directory 是服务端路径，仅当 DSH 与库同机（或挂载到本机）时 statfs 才有值
    const dataDirRows = await query('SHOW data_directory', '读取数据目录')

    const databases = (databaseRows ?? []).map((row) => ({ name: row.name, bytes: Number(row.bytes) || 0 }))
    const dataBytes = databases.find((item) => item.name === (server.database ?? source.database))?.bytes
      ?? Number(databaseRows?.[0]?.bytes)
      ?? 0

    const standbys = replicationRows ?? []

    const volumes = buildVolumes({
      path: String(dataDirRows?.[0]?.data_directory ?? ''),
      mountPath: String(source.diskPath ?? ''),
      files: [
        { name: '业务数据', bytes: dataBytes },
        { name: 'WAL 目录', bytes: walBytes },
      ],
    })

    return {
      type: source.type ?? 'postgres',
      product: source.type ?? 'postgres',
      label: source.name,
      host: source.host,
      port: Number(source.port) || typeMeta(source.type).defaultPort || 5432,
      database: server.database ?? source.database ?? '',
      version: String(server.version ?? '').split(' on ')[0],
      versionNumber: Number(server.version_num) || 0,
      uptimeSec: Number(uptimeRows?.[0]?.uptime) || 0,
      params,
      connectionCount: Number(connRows?.[0]?.current) || 0,
      sessions: (sessionRows ?? []).map((row) => ({
        pid: row.pid,
        user: row.user_name,
        state: row.state,
        clientAddr: row.client_addr,
        seconds: Number(row.seconds) || 0,
        query: String(row.query ?? '').slice(0, 400),
        waitEventType: row.wait_event_type,
      })),
      waitingLocks: Number(lockRows?.[0]?.waiting) || 0,
      databases,
      dataBytes,
      walBytes,
      volumes,
      tableCount: (tableRows ?? []).length,
      tempBytes: Number(statRows?.[0]?.temp_bytes) || 0,
      diskReads: Number(statRows?.[0]?.disk_reads) || 0,
      cacheHitRatio: Number(statRows?.[0]?.cache_hit) || 0,
      databaseAges: (ageRows ?? []).map((row) => ({ name: row.name, age: Number(row.age) || 0 })),
      invalidIndexes: (invalidRows ?? []).map((row) => ({
        schema: row.schema_name,
        name: row.index_name,
        table: row.table_name,
      })),
      superusers: (superRows ?? []).map((row) => row.rolname),
      checkpoints: checkpointRows?.[0]
        ? { timed: Number(checkpointRows[0].checkpoints_timed) || 0, requested: Number(checkpointRows[0].checkpoints_req) || 0 }
        : null,
      publicCreate: Boolean(publicRows?.[0]?.public_create),
      tables: (tableRows ?? []).map((row) => ({
        schema: row.schema_name,
        name: row.table_name,
        rows: Number(row.rows) || 0,
        sizeBytes: Number(row.size_bytes) || 0,
        deadTuples: Number(row.dead_tuples) || 0,
        liveTuples: Number(row.live_tuples) || 0,
        lastVacuum: row.last_vacuum ?? '',
        lastAutovacuum: row.last_autovacuum ?? '',
        hasPk: Boolean(row.has_pk),
      })),
      indexes: (indexRows ?? []).map((row) => ({
        schema: row.schema_name,
        name: row.index_name,
        table: row.table_name,
        scans: Number(row.scans) || 0,
        sizeBytes: Number(row.size_bytes) || 0,
      })),
      hasStatStatements,
      slowQueries,
      replication: standbys.length || Number(slotRows?.[0]?.slots) > 0
        ? {
          configured: true,
          standbys: standbys.map((row) => ({ clientAddr: row.client_addr, state: row.state, replayLag: row.replay_lag })),
          lagSec: parseLag(standbys[0]?.replay_lag),
          slots: Number(slotRows?.[0]?.slots) || 0,
        }
        : { configured: false },
      collectMs: Date.now() - startedAt,
      warnings,
    }
  } finally {
    await client.end().catch(() => null)
  }
}

/**
 * 把 "00:00:01.234" 形式的 replay_lag 转成秒
 * @param {string|undefined} lag 延迟文本
 * @returns {number} 秒
 */
function parseLag(lag) {
  if (!lag) return 0

  const matched = String(lag).match(/(?:(\d+) days? )?(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/)

  if (!matched) return 0

  return (Number(matched[1]) || 0) * 86400 + Number(matched[2]) * 3600 + Number(matched[3]) * 60 + Number(matched[4])
}

/**
 * 测试连接
 * @param {object} source 数据源
 * @returns {Promise<{ok: boolean, version?: string, latencyMs: number, message: string}>} 结果
 */
export async function testPostgres(source) {
  const { Client } = driver()
  const startedAt = Date.now()
  const client = new Client(options(source))

  await client.connect()

  try {
    const result = await client.query('SELECT version() AS version')

    return { ok: true, version: String(result.rows?.[0]?.version ?? '').split(' on ')[0], latencyMs: Date.now() - startedAt, message: '连接成功' }
  } finally {
    await client.end().catch(() => null)
  }
}

export default { collectPostgres, testPostgres }