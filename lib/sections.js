/**
 * 把采集上下文整理成面板要展示的「关键指标 + 采集明细章节」。
 * 三种数据库各自一段，结构统一为 { metrics, sections }。
 */
import { bytes, duration, num, pct, round, text, truncate } from './util.js'

/**
 * 一行键值
 * @param {string} name 名称
 * @param {unknown} value 值
 * @returns {{name: string, value: string}} 行
 */
function kv(name, value) {
  return { name, value: text(value) }
}

/**
 * 指标状态：数值越高越差
 * @param {number} value 百分比
 * @param {number} warn 警戒线
 * @param {number} bad 危险线
 * @returns {string} ok|warn|bad
 */
function highIsBad(value, warn, bad) {
  if (value >= bad) return 'bad'
  if (value >= warn) return 'warn'

  return 'ok'
}

/** MySQL 采集明细 */
function mysqlSections(ctx) {
  const maxConn = num(ctx.params?.max_connections, 151)
  const usedConn = num(ctx.status?.Max_used_connections)
  const connRatio = pct(usedConn, maxConn)
  const reads = num(ctx.status?.Innodb_buffer_pool_reads)
  const readRequests = num(ctx.status?.Innodb_buffer_pool_read_requests)
  const hitRate = readRequests ? Math.max(0, 100 - pct(reads, readRequests)) : null
  const slow = num(ctx.status?.Slow_queries)
  const uptime = num(ctx.uptimeSec)
  const qps = uptime ? num(ctx.status?.Questions) / uptime : 0

  const metrics = [
    { label: '连接使用率', value: `${round(connRatio)}%`, hint: `${usedConn}/${maxConn}`, ratio: connRatio, status: highIsBad(connRatio, 80, 90) },
    { label: '缓冲池命中率', value: hitRate === null ? '—' : `${round(hitRate, 2)}%`, hint: 'InnoDB', ratio: hitRate, status: hitRate === null ? 'ok' : hitRate >= 99 ? 'ok' : hitRate >= 95 ? 'warn' : 'bad' },
    { label: '慢查询累计', value: num(slow).toLocaleString('en-US'), hint: slow ? 'Slow_queries' : '未开启统计', ratio: null, status: slow > 1000 ? 'warn' : 'ok' },
    {
      label: '业务数据量',
      value: ctx.tableStatsSkipped ? '未采集' : bytes(ctx.dataBytes),
      hint: ctx.tableStatsSkipped ? `${ctx.tableCount ?? 0} 张表（表级检查已跳过）` : `${ctx.tableCount ?? 0} 张表`,
      ratio: null,
      status: 'ok',
    },
    {
      label: '磁盘剩余',
      value: ctx.volumes?.statfs ? `${round(num(ctx.volumes.freePct))}%` : '未采集',
      hint: ctx.volumes?.statfs
        ? `${bytes(ctx.volumes.freeBytes)} / ${bytes(ctx.volumes.totalBytes)}`
        : '远程库需配置本机挂载点',
      ratio: ctx.volumes?.statfs ? num(ctx.volumes.freePct) : null,
      status: !ctx.volumes?.statfs ? 'ok' : num(ctx.volumes.freePct) < 8 ? 'bad' : num(ctx.volumes.freePct) < 15 ? 'warn' : 'ok',
    },
    { label: '活跃会话', value: text(ctx.status?.Threads_running ?? '—'), hint: `当前连接 ${text(ctx.status?.Threads_connected ?? '—')} · QPS ${round(qps, 1)}`, ratio: null, status: num(ctx.status?.Threads_running) > 50 ? 'warn' : 'ok' },
  ]

  const paramNames = [
    'max_connections', 'innodb_buffer_pool_size', 'innodb_flush_log_at_trx_commit', 'sync_binlog',
    'slow_query_log', 'long_query_time', 'log_bin', 'binlog_format', 'character_set_server', 'collation_server',
    'time_zone', 'sql_mode', 'wait_timeout', 'innodb_log_file_size', 'innodb_redo_log_capacity', 'have_ssl',
  ]

  const params = paramNames
    .filter((name) => ctx.params?.[name] !== undefined)
    .map((name) => kv(name, ctx.params[name]))

  if (ctx.params?.innodb_buffer_pool_size) {
    const index = params.findIndex((row) => row.name === 'innodb_buffer_pool_size')

    if (index >= 0) params[index] = kv('innodb_buffer_pool_size', `${bytes(ctx.params.innodb_buffer_pool_size)}（${ctx.params.innodb_buffer_pool_size} B）`)
  }

  const statusRows = [
    kv('Threads_connected', ctx.status?.Threads_connected),
    kv('Threads_running', ctx.status?.Threads_running),
    kv('Max_used_connections', ctx.status?.Max_used_connections),
    kv('Slow_queries', ctx.status?.Slow_queries),
    kv('Created_tmp_tables', ctx.status?.Created_tmp_tables),
    kv('Created_tmp_disk_tables', ctx.status?.Created_tmp_disk_tables),
    kv('Table_locks_waited', ctx.status?.Table_locks_waited),
    kv('Innodb_buffer_pool_reads', ctx.status?.Innodb_buffer_pool_reads),
  ]

  const tableRows = (ctx.tables ?? []).slice(0, 12).map((table) => [
    `${table.schema}.${table.name}`,
    table.engine ?? '—',
    num(table.rows).toLocaleString('en-US'),
    bytes(table.dataBytes),
    bytes(table.indexBytes),
    table.hasPk ? '有' : '无',
  ])

  const slowRows = (ctx.slowQueries ?? []).slice(0, 8).map((item) => [
    truncate(item.sql, 90),
    num(item.calls).toLocaleString('en-US'),
    `${round(item.avgMs)} ms`,
    `${round(item.maxMs)} ms`,
  ])

  const sessionRows = (ctx.sessions ?? []).slice(0, 10).map((item) => [
    text(item.id),
    text(item.user),
    text(item.host),
    text(item.command),
    `${num(item.time)} s`,
    truncate(item.sql || item.state || '—', 70),
  ])

  const sections = [
    {
      key: 'basic',
      title: '基本信息',
      rows: [
        kv('版本', ctx.version),
        kv('版本说明', ctx.versionComment),
        kv('主机', ctx.host),
        kv('端口', ctx.port),
        kv('默认库', ctx.database),
        kv('字符集 / 排序', `${text(ctx.params?.character_set_server)} / ${text(ctx.params?.collation_server)}`),
        kv('时区', ctx.params?.time_zone),
        kv('运行时长', duration(uptime)),
        kv('数据量（data+index）', bytes(ctx.dataBytes)),
        kv('表数量', ctx.tableCount),
      ],
    },
    { key: 'params', title: '关键参数', rows: params },
    { key: 'status', title: '全局状态', rows: statusRows },
    {
      key: 'tables',
      title: '表与容量（按体积 Top 12）',
      table: { columns: ['表', '引擎', '行数', '数据', '索引', '主键'], rows: tableRows },
    },
    {
      key: 'disk',
      title: '磁盘与日志占用',
      rows: [
        kv('数据目录', ctx.volumes?.path || '—'),
        kv('文件系统容量', ctx.volumes?.statfs ? `${bytes(ctx.volumes.totalBytes)} 总量 / ${bytes(ctx.volumes.freeBytes)} 可用` : '未采集（远程库）'),
        kv('磁盘剩余', ctx.volumes?.statfs ? `${round(num(ctx.volumes.freePct))}%` : '—'),
        kv('binlog 占用', bytes(ctx.binlogBytes)),
        kv('库内可见占用合计', bytes(ctx.volumes?.fileBytes)),
      ],
      empty: ctx.volumes?.statfs
        ? '文件系统容量来自本机 statfs：仅当 DSH 与数据库同机，或数据目录已挂载到本机时可读。'
        : '文件系统余量未采集。远程库请在本机挂载数据目录，并在数据源里填「磁盘挂载路径」；下方文件占用来自库内只读查询。',
    },
    {
      key: 'slow',
      title: '慢查询 Top（performance_schema）',
      table: { columns: ['SQL', '调用', '平均', '最大'], rows: slowRows },
      empty: '没有读到 performance_schema 统计（可能未开启或权限不足）。',
    },
    {
      key: 'sessions',
      title: '会话与锁',
      table: { columns: ['ID', '用户', '来源', '状态', '持续', 'SQL'], rows: sessionRows },
      empty: '当前没有会话数据。',
    },
    {
      key: 'users',
      title: '用户与权限',
      table: {
        columns: ['用户', '来源', '认证插件', '有密码', 'SUPER', 'GRANT'],
        rows: (ctx.users ?? []).slice(0, 20).map((user) => [
          user.user, user.host, user.plugin ?? '—', user.hasPassword ? '是' : '否', user.superPriv ? '是' : '否', user.grantPriv ? '是' : '否',
        ]),
      },
      empty: '没有读取 mysql.user 的权限，跳过用户检查。',
    },
    {
      key: 'replication',
      title: '复制状态',
      rows: ctx.replication?.configured
        ? [
          kv('IO 线程', ctx.replication.ioRunning),
          kv('SQL 线程', ctx.replication.sqlRunning),
          kv('延迟（秒）', ctx.replication.delaySec),
          kv('Last_IO_Error', ctx.replication.lastIoError || '—'),
          kv('Last_SQL_Error', ctx.replication.lastSqlError || '—'),
        ]
        : [kv('复制', '未配置（单实例）')],
    },
  ]

  return { metrics, sections }
}

/** PostgreSQL 采集明细 */
function postgresSections(ctx) {
  const maxConn = num(ctx.params?.max_connections, 100)
  const current = num(ctx.connectionCount)
  const connRatio = pct(current, maxConn)
  const cacheHit = num(ctx.cacheHitRatio)

  const metrics = [
    { label: '连接使用率', value: `${round(connRatio)}%`, hint: `${current}/${maxConn}`, ratio: connRatio, status: highIsBad(connRatio, 75, 85) },
    { label: '缓存命中率', value: cacheHit ? `${round(cacheHit, 2)}%` : '—', hint: 'blks_hit / (hit+read)', ratio: cacheHit || null, status: cacheHit >= 99 ? 'ok' : cacheHit >= 95 ? 'warn' : cacheHit ? 'bad' : 'ok' },
    { label: '慢查询（pg_stat_statements）', value: (ctx.slowQueries ?? []).length ? `${(ctx.slowQueries ?? []).length}` : '未开启', hint: 'Top SQL', ratio: null, status: (ctx.slowQueries ?? []).length ? 'warn' : 'ok' },
    { label: '业务数据量', value: bytes(ctx.dataBytes), hint: `${ctx.tableCount ?? 0} 张表`, ratio: null, status: 'ok' },
    { label: '临时文件', value: bytes(ctx.tempBytes), hint: 'temp_bytes', ratio: null, status: num(ctx.tempBytes) > 5 * 1024 ** 3 ? 'warn' : 'ok' },
    {
      label: '磁盘剩余',
      value: ctx.volumes?.statfs ? `${round(num(ctx.volumes.freePct))}%` : '未采集',
      hint: ctx.volumes?.statfs
        ? `${bytes(ctx.volumes.freeBytes)} / ${bytes(ctx.volumes.totalBytes)}`
        : '远程库需配置本机挂载点',
      ratio: ctx.volumes?.statfs ? num(ctx.volumes.freePct) : null,
      status: !ctx.volumes?.statfs ? 'ok' : num(ctx.volumes.freePct) < 8 ? 'bad' : num(ctx.volumes.freePct) < 15 ? 'warn' : 'ok',
    },
  ]

  const paramNames = [
    'max_connections', 'shared_buffers', 'work_mem', 'maintenance_work_mem', 'effective_cache_size',
    'archive_mode', 'wal_level', 'fsync', 'synchronous_commit', 'full_page_writes', 'autovacuum',
    'log_min_duration_statement', 'password_encryption', 'ssl', 'checkpoint_timeout', 'max_wal_size',
  ]

  const params = paramNames
    .filter((name) => ctx.params?.[name] !== undefined)
    .map((name) => {
      const raw = ctx.params[name]

      if (['shared_buffers', 'work_mem', 'maintenance_work_mem', 'effective_cache_size', 'max_wal_size'].includes(name)) {
        return kv(name, bytes(num(raw)))
      }

      return kv(name, raw)
    })

  const tableRows = (ctx.tables ?? []).slice(0, 12).map((table) => [
    `${table.schema}.${table.name}`,
    num(table.rows).toLocaleString('en-US'),
    bytes(table.sizeBytes),
    num(table.deadTuples).toLocaleString('en-US'),
    table.hasPk ? '有' : '无',
    table.lastVacuum ? `${table.lastVacuum}${table.lastAutovacuum ? ` / ${table.lastAutovacuum}` : ''}` : '—',
  ])

  const sessionRows = (ctx.sessions ?? []).slice(0, 12).map((session) => [
    text(session.pid),
    text(session.user),
    text(session.state),
    `${round(session.seconds)} s`,
    truncate(session.query || '—', 80),
  ])

  const sections = [
    {
      key: 'basic',
      title: '基本信息',
      rows: [
        kv('版本', ctx.version),
        kv('主机', ctx.host),
        kv('端口', ctx.port),
        kv('默认库', ctx.database),
        kv('运行时长', duration(ctx.uptimeSec)),
        kv('数据量', bytes(ctx.dataBytes)),
        kv('表数量', ctx.tableCount),
        kv('编码', ctx.params?.server_encoding),
        kv('时区', ctx.params?.TimeZone),
      ],
    },
    { key: 'params', title: '关键参数', rows: params },
    {
      key: 'databases',
      title: '库容量 Top',
      table: {
        columns: ['数据库', '大小'],
        rows: (ctx.databases ?? []).slice(0, 10).map((database) => [database.name, bytes(database.bytes)]),
      },
    },
    {
      key: 'tables',
      title: '表与膨胀（按体积 Top 12）',
      table: { columns: ['表', '行数', '大小', '死元组', '主键', '最近 vacuum'], rows: tableRows },
    },
    {
      key: 'disk',
      title: '磁盘与 WAL 占用',
      rows: [
        kv('数据目录', ctx.volumes?.path || '—'),
        kv('文件系统容量', ctx.volumes?.statfs ? `${bytes(ctx.volumes.totalBytes)} 总量 / ${bytes(ctx.volumes.freeBytes)} 可用` : '未采集（远程库）'),
        kv('磁盘剩余', ctx.volumes?.statfs ? `${round(num(ctx.volumes.freePct))}%` : '—'),
        kv('WAL 目录占用', bytes(ctx.walBytes)),
        kv('库内可见占用合计', bytes(ctx.volumes?.fileBytes)),
      ],
      empty: ctx.volumes?.statfs
        ? '文件系统容量来自本机 statfs：仅当 DSH 与数据库同机，或数据目录已挂载到本机时可读。'
        : '文件系统余量未采集。远程库请在本机挂载数据目录，并在数据源里填「磁盘挂载路径」；下方 WAL 占用来自库内只读查询。',
    },
    {
      key: 'sessions',
      title: '会话',
      table: { columns: ['PID', '用户', '状态', '持续', 'SQL'], rows: sessionRows },
      empty: '当前没有会话数据。',
    },
    {
      key: 'indexes',
      title: '未使用索引（Top 10）',
      table: {
        columns: ['索引', '大小', '扫描次数'],
        rows: (ctx.indexes ?? []).filter((index) => num(index.scans) === 0).slice(0, 10).map((index) => [
          `${index.schema}.${index.name}`, bytes(index.sizeBytes), '0',
        ]),
      },
      empty: '没有长期未使用的索引。',
    },
    {
      key: 'replication',
      title: '复制状态',
      rows: ctx.replication?.configured
        ? [
          kv('备库数', (ctx.replication.standbys ?? []).length),
          kv('状态', ctx.replication.standbys?.[0]?.state ?? '—'),
          kv('回放延迟（秒）', ctx.replication.lagSec ?? '—'),
          kv('复制槽', ctx.replication.slots ?? '—'),
        ]
        : [kv('复制', '未配置（单实例）')],
    },
  ]

  return { metrics, sections }
}

/** SQLite 采集明细 */
function sqliteSections(ctx) {
  const total = num(ctx.pageCount)
  const free = num(ctx.freelistCount)

  const metrics = [
    { label: '数据库文件', value: bytes(ctx.fileBytes), hint: text(ctx.file), ratio: null, status: 'ok' },
    { label: '页数', value: num(total).toLocaleString('en-US'), hint: `page_size ${ctx.pageSize ?? '—'}`, ratio: null, status: 'ok' },
    { label: '空闲页占比', value: `${round(pct(free, total))}%`, hint: `${free} 页`, ratio: pct(free, total), status: pct(free, total) > 30 ? 'warn' : 'ok' },
    { label: '日志模式', value: text(ctx.journalMode), hint: 'journal_mode', ratio: null, status: String(ctx.journalMode).toLowerCase() === 'wal' ? 'ok' : 'warn' },
    { label: '完整性', value: text(ctx.integrity), hint: 'integrity_check', ratio: null, status: String(ctx.integrity).toLowerCase() === 'ok' ? 'ok' : 'bad' },
    { label: '表数量', value: text((ctx.tables ?? []).length), hint: `索引 ${ctx.indexCount ?? 0} 个`, ratio: null, status: 'ok' },
  ]

  const tableRows = (ctx.tables ?? []).slice(0, 15).map((table) => [
    table.name,
    num(table.rows).toLocaleString('en-US'),
    text(table.indexCount),
    table.hasPk ? '有' : '无',
  ])

  const sections = [
    {
      key: 'basic',
      title: '基本信息',
      rows: [
        kv('文件', ctx.file),
        kv('大小', bytes(ctx.fileBytes)),
        kv('page_size', ctx.pageSize),
        kv('page_count', ctx.pageCount),
        kv('freelist_count', ctx.freelistCount),
        kv('journal_mode', ctx.journalMode),
        kv('synchronous', ctx.synchronous),
        kv('foreign_keys', ctx.foreignKeys ? 'ON' : 'OFF'),
        kv('编码', ctx.encoding),
        kv('user_version', ctx.userVersion),
        kv('integrity_check', ctx.integrity),
      ],
    },
    {
      key: 'tables',
      title: '表与索引',
      table: { columns: ['表', '行数', '索引数', '主键'], rows: tableRows },
    },
  ]

  return { metrics, sections }
}

/** ClickHouse 采集明细 */
function clickhouseSections(ctx) {
  const maxConn = num(ctx.settings?.max_connections, 0)
  const usedConn = num(ctx.metrics?.TCPConnection) + num(ctx.metrics?.HTTPConnection)
  const connRatio = maxConn ? pct(usedConn, maxConn) : null
  const memLimit = num(ctx.settings?.max_server_memory_usage)
  const memUsed = num(ctx.metrics?.MemoryTracking)
  const memRatio = memLimit ? pct(memUsed, memLimit) : null
  const totalQuery = num(ctx.events?.Query)
  const slowQuery = num(ctx.events?.SlowQuery)
  const failedQuery = num(ctx.events?.FailedQuery)
  const slowRatio = totalQuery ? pct(slowQuery, totalQuery) : null
  const failRatio = totalQuery ? pct(failedQuery, totalQuery) : null
  const worstDisk = (ctx.disks ?? [])
    .filter((item) => item.totalBytes > 0)
    .sort((left, right) => (left.freeBytes / left.totalBytes) - (right.freeBytes / right.totalBytes))[0]
  const diskFreeRatio = worstDisk?.totalBytes ? pct(worstDisk.freeBytes, worstDisk.totalBytes) : null

  const metrics = [
    { label: '内存使用率', value: memRatio === null ? '—' : `${round(memRatio)}%`, hint: memLimit ? `${bytes(memUsed)} / ${bytes(memLimit)}` : '未读到上限', ratio: memRatio, status: memRatio === null ? 'ok' : highIsBad(memRatio, 70, 85) },
    { label: '连接使用率', value: connRatio === null ? '—' : `${round(connRatio)}%`, hint: maxConn ? `${usedConn}/${maxConn}` : `${usedConn} 个连接`, ratio: connRatio, status: connRatio === null ? 'ok' : highIsBad(connRatio, 70, 85) },
    { label: '慢查询占比', value: slowRatio === null ? '—' : `${round(slowRatio)}%`, hint: `${slowQuery.toLocaleString('en-US')} 次`, ratio: slowRatio, status: slowRatio === null ? 'ok' : highIsBad(slowRatio, 5, 20) },
    { label: '失败查询占比', value: failRatio === null ? '—' : `${round(failRatio, 2)}%`, hint: `${failedQuery.toLocaleString('en-US')} 次`, ratio: failRatio, status: failRatio === null ? 'ok' : highIsBad(failRatio, 1, 5) },
    { label: '数据量', value: bytes(ctx.dataBytes), hint: `${ctx.tableCount ?? 0} 张表 · ${(ctx.databases ?? []).length} 个库`, ratio: null, status: 'ok' },
    { label: '磁盘剩余', value: diskFreeRatio === null ? '—' : `${round(diskFreeRatio)}%`, hint: worstDisk ? `${bytes(worstDisk.freeBytes)} / ${bytes(worstDisk.totalBytes)}` : '未读到磁盘', ratio: diskFreeRatio, status: diskFreeRatio === null ? 'ok' : diskFreeRatio < 8 ? 'bad' : diskFreeRatio < 15 ? 'warn' : 'ok' },
  ]

  const settings = [
    ['max_connections', '最大连接数'],
    ['max_server_memory_usage', '服务端内存上限'],
    ['max_memory_usage', '单查询内存上限'],
    ['max_concurrent_queries', '最大并发查询'],
    ['max_execution_time', '查询超时（秒）'],
    ['log_queries', '查询日志'],
    ['max_threads', '查询线程数'],
  ]

  const sections = [
    {
      title: '服务概览',
      rows: [
        kv('版本', ctx.version),
        kv('时区', ctx.timezone),
        kv('运行时长', duration(ctx.uptimeSec)),
        kv('业务库', (ctx.databases ?? []).join('、') || '—'),
        kv('表数量', ctx.tableCount),
        kv('数据量', bytes(ctx.dataBytes)),
        kv('活跃查询', (ctx.processes ?? []).length),
        kv('未完成 mutation', (ctx.mutations ?? []).length),
      ],
    },
    {
      title: '关键配置',
      rows: settings.map(([name, label]) => kv(label, ctx.settings?.[name] === undefined ? '—' : `${ctx.settings[name]}（${name}）`)),
    },
    {
      title: '副本与磁盘',
      rows: [
        kv('副本数量', (ctx.replicas ?? []).length),
        kv('只读副本', (ctx.replicas ?? []).filter((item) => item.readonly).length),
        kv('最大延迟（秒）', Math.max(0, ...(ctx.replicas ?? []).map((item) => item.delaySec))),
        kv('磁盘', (ctx.disks ?? []).map((item) => `${item.name} ${bytes(item.freeBytes)} 可用 / ${bytes(item.totalBytes)}`).join('；') || '—'),
      ],
      table: {
        columns: ['库', '表', '只读', '延迟（秒）', '队列'],
        rows: (ctx.replicas ?? []).slice(0, 10).map((item) => [item.database, item.table, item.readonly ? '是' : '否', item.delaySec, item.queueSize]),
      },
    },
    {
      title: '大表',
      table: {
        columns: ['库', '表', '引擎', '行数', '数据量', '分区'],
        rows: (ctx.tables ?? []).slice(0, 10).map((item) => [item.database, item.name, item.engine, num(item.rows).toLocaleString('en-US'), bytes(item.dataBytes), item.activeParts]),
      },
    },
    {
      title: '长查询',
      table: {
        columns: ['用户', '耗时（秒）', '内存', '读取行数', 'SQL'],
        rows: (ctx.processes ?? []).slice(0, 8).map((item) => [item.user, Math.round(item.elapsed), bytes(item.memory), num(item.readRows).toLocaleString('en-US'), truncate(item.query, 90)]),
      },
    },
  ]

  return { metrics, sections }
}

/** Redis 采集明细 */
function redisSections(ctx) {
  const memRatio = ctx.maxMemory ? pct(ctx.usedMemory, ctx.maxMemory) : null
  const connRatio = ctx.maxclients ? pct(ctx.connectedClients, ctx.maxclients) : null
  const hitRate = ctx.hitRate === null || ctx.hitRate === undefined ? null : num(ctx.hitRate)

  const metrics = [
    { label: '内存使用率', value: memRatio === null ? '未限制' : `${round(memRatio)}%`, hint: ctx.maxMemory ? `${bytes(ctx.usedMemory)} / ${bytes(ctx.maxMemory)}` : bytes(ctx.usedMemory), ratio: memRatio, status: memRatio === null ? 'warn' : highIsBad(memRatio, 70, 85) },
    { label: '缓存命中率', value: hitRate === null ? '—' : `${round(hitRate)}%`, hint: `命中 ${num(ctx.keyspaceHits).toLocaleString('en-US')}`, ratio: hitRate, status: hitRate === null ? 'ok' : hitRate >= 90 ? 'ok' : hitRate >= 80 ? 'warn' : 'bad' },
    { label: '连接使用率', value: connRatio === null ? '—' : `${round(connRatio)}%`, hint: `${ctx.connectedClients}/${ctx.maxclients}`, ratio: connRatio, status: connRatio === null ? 'ok' : highIsBad(connRatio, 75, 90) },
    { label: '键总数', value: num(ctx.dbSize).toLocaleString('en-US'), hint: `${Object.keys(ctx.keyspace ?? {}).length} 个库`, ratio: null, status: 'ok' },
    { label: '淘汰键', value: num(ctx.evictedKeys).toLocaleString('en-US'), hint: ctx.maxmemoryPolicy || '无淘汰策略', ratio: null, status: num(ctx.evictedKeys) > 1000 ? 'bad' : num(ctx.evictedKeys) ? 'warn' : 'ok' },
    { label: '命令速率', value: `${num(ctx.opsPerSec).toLocaleString('en-US')}/s`, hint: `运行 ${duration(ctx.uptimeSec)}`, ratio: null, status: 'ok' },
  ]

  const sections = [
    {
      title: '服务概览',
      rows: [
        kv('版本', ctx.version),
        kv('模式', ctx.mode),
        kv('操作系统', ctx.os),
        kv('运行时长', duration(ctx.uptimeSec)),
        kv('监听地址', ctx.bind || '默认'),
        kv('密码', ctx.requirepassSet ? '已设置' : '未设置'),
        kv('持久化', `AOF ${ctx.appendonly ? '开启' : '关闭'} · RDB 规则 ${ctx.saveRules || '无'}`),
        kv('集群', ctx.cluster?.enabled ? `已开启（${ctx.cluster.state || '未知'}）` : '未开启'),
      ],
    },
    {
      title: '内存与持久化',
      rows: [
        kv('已用内存', bytes(ctx.usedMemory)),
        kv('RSS', bytes(ctx.usedMemoryRss)),
        kv('峰值', bytes(ctx.usedMemoryPeak)),
        kv('上限', ctx.maxMemory ? bytes(ctx.maxMemory) : '未设置'),
        kv('淘汰策略', ctx.maxmemoryPolicy),
        kv('碎片率', ctx.memoryRatio),
        kv('RDB 状态', ctx.persistence?.rdbLastStatus || '—'),
        kv('AOF 状态', ctx.persistence?.aofEnabled ? (ctx.persistence.aofLastStatus || '已开启') : '未开启'),
      ],
      table: {
        columns: ['库', '键', '带过期', '平均 TTL（秒）'],
        rows: Object.entries(ctx.keyspace ?? {}).map(([name, item]) => [name, num(item.keys).toLocaleString('en-US'), num(item.expires).toLocaleString('en-US'), item.avgTtl]),
      },
    },
    {
      title: '复制与集群',
      rows: [
        kv('角色', ctx.replication?.role),
        kv('从节点数', ctx.replication?.connectedSlaves),
        kv('主从链路', ctx.replication?.masterLinkStatus || '—'),
        kv('主节点', ctx.replication?.masterHost ? `${ctx.replication.masterHost}:${ctx.replication.masterPort}` : '—'),
        kv('复制偏移', ctx.replication?.offset),
      ],
    },
    {
      title: '慢日志',
      table: {
        columns: ['时间', '耗时（ms）', '命令'],
        rows: (ctx.slowlog ?? []).map((item) => [new Date(item.at).toLocaleString('zh-CN', { hour12: false }), round(num(item.microseconds) / 1000), truncate(item.command, 80)]),
      },
    },
    {
      title: '客户端',
      table: {
        columns: ['地址', '名称', '存活（秒）', '空闲（秒）', '最近命令'],
        rows: (ctx.clients?.list ?? []).slice(0, 10).map((item) => [item.addr, item.name || '—', item.age, item.idle, item.cmd]),
      },
    },
  ]

  if ((ctx.cluster?.nodes ?? []).length) {
    sections.push({
      title: '集群节点',
      rows: [
        kv('集群状态', ctx.cluster.state || '—'),
        kv('槽位', ctx.cluster.slots || '—'),
        kv('主节点数', ctx.cluster.masterCount ?? (ctx.cluster.nodes ?? []).length),
      ],
      table: {
        columns: ['节点', '角色', '内存（MB）', '连接', 'QPS', '键数', '槽位'],
        rows: ctx.cluster.nodes.map((item) => [`${item.host}:${item.port}`, item.role, item.error ? item.error : round(item.memoryMb), item.clients ?? '—', item.ops ?? '—', num(item.keys).toLocaleString('en-US'), item.slots || '—']),
      },
    })
  }

  return { metrics, sections }
}

/** Oracle / OceanBase Oracle 采集明细 */
function oracleSections(ctx) {
  const maxSessions = num(ctx.params?.sessions)
  const totalSessions = num(ctx.sessions?.total)
  const connRatio = maxSessions ? pct(totalSessions, maxSessions) : null
  const tbsTop = (ctx.tablespaces ?? []).reduce((max, item) => Math.max(max, num(item.usedPct)), 0)
  const lastBackupDays = ctx.backups?.lastBackup ? Math.max(0, (Date.now() - new Date(ctx.backups.lastBackup).getTime()) / 86400000) : null

  const metrics = [
    { label: '表空间最高使用率', value: `${round(tbsTop)}%`, hint: `${(ctx.tablespaces ?? []).length} 个表空间`, ratio: tbsTop, status: highIsBad(tbsTop, 85, 95) },
    { label: '会话使用率', value: connRatio === null ? '—' : `${round(connRatio)}%`, hint: `${totalSessions}/${maxSessions || '—'}`, ratio: connRatio, status: connRatio === null ? 'ok' : highIsBad(connRatio, 75, 90) },
    { label: '缓冲区命中率', value: ctx.bufferHitRate === null || ctx.bufferHitRate === undefined ? '—' : `${round(ctx.bufferHitRate, 2)}%`, hint: 'Buffer Cache', ratio: ctx.bufferHitRate, status: ctx.bufferHitRate === null ? 'ok' : num(ctx.bufferHitRate) >= 95 ? 'ok' : num(ctx.bufferHitRate) >= 90 ? 'warn' : 'bad' },
    { label: '活跃会话', value: text(ctx.sessions?.active ?? '—'), hint: `用户会话 ${text(ctx.sessions?.activeUser ?? '—')}`, ratio: null, status: num(ctx.sessions?.active) > 50 ? 'warn' : 'ok' },
    { label: '无效对象', value: num(ctx.invalidCount).toLocaleString('en-US'), hint: 'DBA_OBJECTS', ratio: null, status: num(ctx.invalidCount) > 10 ? 'warn' : num(ctx.invalidCount) ? 'warn' : 'ok' },
    { label: '最近备份', value: lastBackupDays === null ? '无记录' : `${round(lastBackupDays)} 天前`, hint: `30 天内 ${num(ctx.backups?.count)} 次`, ratio: null, status: lastBackupDays === null || lastBackupDays > 7 ? 'bad' : 'ok' },
  ]

  const sections = [
    {
      title: '基本信息',
      rows: [
        kv('版本', ctx.version),
        kv('实例', ctx.instance?.name),
        kv('主机', ctx.instance?.host || ctx.host),
        kv('端口', ctx.port),
        kv('服务名', ctx.database),
        kv('运行时长', duration(ctx.uptimeSec)),
        kv('状态', ctx.instance?.status),
        kv('归档模式', ctx.databaseInfo?.logMode),
        kv('打开模式', ctx.databaseInfo?.openMode),
        kv('数据库角色', ctx.databaseInfo?.role),
      ],
    },
    {
      title: '表空间',
      rows: [
        kv('表空间数', (ctx.tablespaces ?? []).length),
        kv('最高使用率', `${round(tbsTop)}%`),
        kv('临时表空间', (ctx.tempTablespaces ?? []).map((item) => `${item.name} ${round(item.totalMb)}MB`).join('，') || '—'),
      ],
      table: {
        columns: ['表空间', '总容量（MB）', '剩余（MB）', '使用率'],
        rows: (ctx.tablespaces ?? []).slice(0, 12).map((item) => [item.name, round(item.totalMb), round(item.freeMb), `${round(item.usedPct)}%`]),
      },
    },
    {
      title: '会话与等待',
      rows: [
        kv('总会话', ctx.sessions?.total),
        kv('活动会话', ctx.sessions?.active),
        kv('长查询', (ctx.longQueries ?? []).length),
        kv('阻塞会话', (ctx.lockWaits ?? []).length),
      ],
      table: {
        columns: ['SID', '用户', '机器', '持续（秒）', '事件', 'SQL ID'],
        rows: (ctx.sessionList ?? []).slice(0, 12).map((item) => [item.sid, item.user || '—', item.machine || '—', item.seconds, item.event || '—', item.sqlId || '—']),
      },
    },
    {
      title: '内存与重做',
      rows: [
        kv('SGA 大小', ctx.sgaBytes ? bytes(ctx.sgaBytes) : '—'),
        kv('PGA 已分配', ctx.pgaBytes ? bytes(ctx.pgaBytes) : '—'),
        kv('缓冲区命中率', ctx.bufferHitRate === null ? '—' : `${round(ctx.bufferHitRate, 2)}%`),
        kv('在线日志组', (ctx.redoLogs ?? []).length),
        kv('sessions / processes', `${text(ctx.params?.sessions)} / ${text(ctx.params?.processes)}`),
      ],
      table: {
        columns: ['日志组', '成员', '大小（MB）', '状态'],
        rows: (ctx.redoLogs ?? []).map((item) => [item.group, item.members, round(item.sizeMb), item.status]),
      },
    },
    {
      title: '备份与对象',
      rows: [
        kv('最近成功备份', ctx.backups?.lastBackup ? new Date(ctx.backups.lastBackup).toLocaleString('zh-CN', { hour12: false }) : '无记录'),
        kv('30 天备份次数', ctx.backups?.count),
        kv('无效对象', ctx.invalidCount),
        kv('归档错误', (ctx.archive?.errors ?? []).length),
      ],
      table: {
        columns: ['所有者', '对象类型', '无效数量'],
        rows: (ctx.invalidObjects ?? []).slice(0, 10).map((item) => [item.owner, item.type, item.count]),
      },
    },
  ]

  return { metrics, sections }
}

/** SQL Server 采集明细 */
function sqlserverSections(ctx) {
  const totalDbMb = (ctx.databases ?? []).reduce((sum, item) => sum + num(item.dataMb) + num(item.logMb), 0)
  const topFrag = (ctx.fragmentation ?? []).reduce((max, item) => Math.max(max, num(item.fragPct)), 0)
  const userDbs = (ctx.databases ?? []).filter((item) => !['master', 'model', 'msdb', 'tempdb'].includes(item.name))
  const missingBackup = userDbs.filter((item) => {
    const last = ctx.backups?.[item.name]

    return !last || Date.now() - new Date(last).getTime() > 7 * 86400000
  }).length

  const metrics = [
    { label: 'PLE', value: ctx.memory?.pageLifeExpectancy === null ? '—' : `${round(ctx.memory?.pageLifeExpectancy)} s`, hint: '建议 > 300s', ratio: null, status: num(ctx.memory?.pageLifeExpectancy) >= 300 ? 'ok' : num(ctx.memory?.pageLifeExpectancy) >= 120 ? 'warn' : 'bad' },
    { label: '缓冲池命中率', value: ctx.memory?.bufferHitRate === null ? '—' : `${round(ctx.memory?.bufferHitRate, 2)}%`, hint: 'Buffer cache', ratio: ctx.memory?.bufferHitRate, status: num(ctx.memory?.bufferHitRate) >= 99 ? 'ok' : num(ctx.memory?.bufferHitRate) >= 95 ? 'warn' : 'bad' },
    { label: '用户会话', value: num(ctx.sessions?.total).toLocaleString('en-US'), hint: `运行中 ${num(ctx.sessions?.running)}`, ratio: null, status: num(ctx.sessions?.total) >= 500 ? 'warn' : 'ok' },
    { label: '数据总量', value: bytes(totalDbMb * 1024 * 1024), hint: `${(ctx.databases ?? []).length} 个数据库`, ratio: null, status: 'ok' },
    { label: '最高碎片率', value: `${round(topFrag)}%`, hint: 'Top 20 索引', ratio: topFrag, status: highIsBad(topFrag, 30, 50) },
    { label: '待备份库', value: missingBackup, hint: '近 7 天无备份', ratio: null, status: missingBackup ? 'bad' : 'ok' },
  ]

  const sections = [
    {
      title: '基本信息',
      rows: [
        kv('版本', ctx.productVersion || ctx.version),
        kv('版本说明', truncate(ctx.version, 160)),
        kv('实例', ctx.serverName),
        kv('主机', ctx.host),
        kv('端口', ctx.port),
        kv('默认库', ctx.database),
        kv('版本类型', ctx.edition),
        kv('运行时长', duration(ctx.uptimeSec)),
        kv('CPU / 内存', `${num(ctx.cpuCount)} 核 / ${round(ctx.physicalMemoryGb)} GB`),
      ],
    },
    {
      title: '数据库',
      table: {
        columns: ['数据库', '状态', '恢复模式', '数据（MB）', '日志（MB）', 'AUTO_CLOSE'],
        rows: (ctx.databases ?? []).slice(0, 15).map((item) => [item.name, item.state, item.recovery, round(item.dataMb), round(item.logMb), item.autoClose ? '开' : '关']),
      },
    },
    {
      title: '会话与等待',
      rows: [
        kv('总会话', ctx.sessions?.total),
        kv('运行中', ctx.sessions?.running),
        kv('休眠', ctx.sessions?.sleeping),
        kv('锁等待', (ctx.lockWaits ?? []).length),
        kv('长查询', (ctx.longQueries ?? []).length),
      ],
      table: {
        columns: ['等待类型', '等待任务', '累计等待（秒）', '最长（毫秒）'],
        rows: (ctx.waits ?? []).slice(0, 10).map((item) => [item.type, item.tasks, round(num(item.waitMs) / 1000), item.maxMs]),
      },
    },
    {
      title: '长查询',
      table: {
        columns: ['Session', '状态', '持续（秒）', '等待类型', 'SQL'],
        rows: (ctx.longQueries ?? []).slice(0, 8).map((item) => [item.sessionId, item.status, round(item.seconds), item.waitType || '—', truncate(item.sql, 80)]),
      },
    },
    {
      title: '内存与配置',
      rows: [
        kv('max server memory', `${num(ctx.config?.['max server memory (MB)'])} MB`),
        kv('max degree of parallelism', ctx.config?.['max degree of parallelism']),
        kv('backup compression', ctx.config?.['backup compression default']),
        kv('tempdb', `${round(ctx.tempdbMb)} MB`),
        kv('Page Life Expectancy', ctx.memory?.pageLifeExpectancy),
      ],
    },
    {
      title: '备份与索引',
      rows: [
        kv('近 7 天待备份库', missingBackup),
        kv('高碎片索引', (ctx.fragmentation ?? []).length),
      ],
      table: {
        columns: ['表', '索引', '碎片率', '页数'],
        rows: (ctx.fragmentation ?? []).slice(0, 10).map((item) => [item.table, item.index, `${round(item.fragPct)}%`, item.pages]),
      },
    },
  ]

  return { metrics, sections }
}

/** DM8 采集明细 */
function dmSections(ctx) {
  const topTbs = (ctx.tablespaces ?? []).reduce((max, item) => Math.max(max, num(item.usedPct)), 0)
  const maxSessions = num(ctx.sessions?.max) || num(ctx.params?.max_sessions)
  const connRatio = maxSessions ? pct(num(ctx.sessions?.total), maxSessions) : null
  const topBuffer = (ctx.bufferPools ?? []).reduce((max, item) => Math.max(max, num(item.sizeMb)), 0)

  const metrics = [
    { label: '表空间最高使用率', value: `${round(topTbs)}%`, hint: `${(ctx.tablespaces ?? []).length} 个表空间`, ratio: topTbs, status: highIsBad(topTbs, 85, 95) },
    { label: '会话使用率', value: connRatio === null ? '—' : `${round(connRatio)}%`, hint: `${num(ctx.sessions?.total)}/${maxSessions || '—'}`, ratio: connRatio, status: connRatio === null ? 'ok' : highIsBad(connRatio, 75, 90) },
    { label: '活跃会话', value: text(ctx.sessions?.active ?? '—'), hint: 'V$SESSIONS', ratio: null, status: num(ctx.sessions?.active) > 50 ? 'warn' : 'ok' },
    { label: '缓冲池', value: `${round(ctx.bufferTotalMb)} MB`, hint: `${(ctx.bufferPools ?? []).length} 个`, ratio: null, status: num(ctx.bufferTotalMb) >= 1024 ? 'ok' : 'warn' },
    { label: '无效对象', value: num(ctx.invalidCount).toLocaleString('en-US'), hint: 'DBA_OBJECTS', ratio: null, status: num(ctx.invalidCount) ? 'warn' : 'ok' },
    { label: '归档模式', value: ctx.databaseInfo?.archMode || ctx.archive?.mode || '—', hint: ctx.archive?.dir || '', ratio: null, status: String(ctx.databaseInfo?.archMode ?? '').toUpperCase() === 'Y' ? 'ok' : 'bad' },
  ]

  const sections = [
    {
      title: '基本信息',
      rows: [
        kv('版本', ctx.version),
        kv('实例', ctx.instance),
        kv('主机', ctx.hostName || ctx.host),
        kv('端口', ctx.port),
        kv('数据库', ctx.database),
        kv('运行时长', duration(ctx.uptimeSec)),
        kv('状态', ctx.status),
        kv('模式', ctx.mode),
        kv('归档', `${ctx.databaseInfo?.archMode || '—'} ${ctx.archive?.dir || ''}`),
      ],
    },
    {
      title: '表空间',
      table: {
        columns: ['表空间', '状态', '总容量（MB）', '最大容量（MB）', '使用率'],
        rows: (ctx.tablespaces ?? []).slice(0, 12).map((item) => [item.name, item.status, round(item.totalMb), round(item.maxMb), `${round(item.usedPct)}%`]),
      },
    },
    {
      title: '会话与锁',
      rows: [
        kv('总会话', ctx.sessions?.total),
        kv('活动会话', ctx.sessions?.active),
        kv('长查询', (ctx.longQueries ?? []).length),
        kv('锁等待', (ctx.lockWaits ?? []).length),
      ],
      table: {
        columns: ['用户', '状态', '会话数'],
        rows: (ctx.sessionDetail ?? []).slice(0, 12).map((item) => [item.user, item.state, item.count]),
      },
    },
    {
      title: '内存与参数',
      rows: [
        kv('缓冲池合计', `${round(ctx.bufferTotalMb)} MB`),
        kv('MAX_SESSIONS', ctx.params?.max_sessions),
        kv('MEMORY_TARGET', ctx.params?.memory_target),
        kv('PWD_POLICY', ctx.params?.pwd_policy),
        kv('UNDO_RETENTION', ctx.params?.undo_retention),
      ],
    },
    {
      title: '对象与备份',
      rows: [
        kv('无效对象', ctx.invalidCount),
        kv('用户数', (ctx.users ?? []).length),
        kv('备份记录', (ctx.backups ?? []).length),
        kv('最近备份', ctx.backups?.[0]?.time ?? '无记录'),
      ],
      table: {
        columns: ['所有者', '对象类型', '数量'],
        rows: (ctx.invalidObjects ?? []).slice(0, 10).map((item) => [item.owner, item.type, item.count]),
      },
    },
  ]

  return { metrics, sections }
}

/** MongoDB 采集明细 */
function mongodbSections(ctx) {
  const connRatio = ctx.connections?.available
    ? pct(num(ctx.connections.current), num(ctx.connections.current) + num(ctx.connections.available))
    : null
  const topDbMb = (ctx.dbStats ?? []).reduce((max, item) => Math.max(max, num(item.dataSizeMb)), 0)

  const metrics = [
    { label: '连接使用率', value: connRatio === null ? '—' : `${round(connRatio)}%`, hint: `${num(ctx.connections?.current)}/${num(ctx.connections?.current) + num(ctx.connections?.available)}`, ratio: connRatio, status: connRatio === null ? 'ok' : highIsBad(connRatio, 75, 90) },
    { label: 'WiredTiger 缓存', value: ctx.wiredTiger?.cacheUsedPct === null ? '—' : `${round(ctx.wiredTiger?.cacheUsedPct)}%`, hint: `${round(ctx.wiredTiger?.cacheUsedMb)} / ${round(ctx.wiredTiger?.cacheMaxMb)} MB`, ratio: ctx.wiredTiger?.cacheUsedPct, status: highIsBad(num(ctx.wiredTiger?.cacheUsedPct), 85, 95) },
    { label: '脏页占比', value: ctx.wiredTiger?.cacheDirtyPct === null ? '—' : `${round(ctx.wiredTiger?.cacheDirtyPct)}%`, hint: '建议 < 20%', ratio: ctx.wiredTiger?.cacheDirtyPct, status: highIsBad(num(ctx.wiredTiger?.cacheDirtyPct), 20, 30) },
    { label: '副本集延迟', value: ctx.repl?.configured ? `${round(ctx.repl?.lagSec)} s` : '单节点', hint: ctx.repl?.primary || '未配置副本集', ratio: null, status: ctx.repl?.configured ? (num(ctx.repl?.lagSec) > 300 ? 'bad' : num(ctx.repl?.lagSec) > 60 ? 'warn' : 'ok') : 'ok' },
    { label: '最大库数据量', value: bytes(topDbMb * 1024 * 1024), hint: `${(ctx.databases ?? []).length} 个库`, ratio: null, status: 'ok' },
    { label: '认证', value: ctx.security?.authorization === 'disabled' ? '未开启' : '已开启', hint: `JS ${ctx.security?.javascriptEnabled ? '开启' : '关闭'}`, ratio: null, status: ctx.security?.authorization === 'disabled' ? 'bad' : 'ok' },
  ]

  const sections = [
    {
      title: '基本信息',
      rows: [
        kv('版本', ctx.version),
        kv('主机', ctx.hostName || ctx.host),
        kv('端口', ctx.port),
        kv('默认库', ctx.database),
        kv('进程', ctx.process),
        kv('运行时长', duration(ctx.uptimeSec)),
        kv('认证', ctx.security?.authorization),
        kv('TLS', ctx.security?.tlsMode || '未配置'),
      ],
    },
    {
      title: '副本集',
      rows: [
        kv('是否副本集', ctx.repl?.configured ? `是（${ctx.repl?.set ?? ''}）` : '否'),
        kv('Primary', ctx.repl?.primary || '—'),
        kv('异常成员', ctx.repl?.down ?? 0),
        kv('最大延迟', ctx.repl?.configured ? `${ctx.repl?.lagSec} s` : '—'),
      ],
      table: {
        columns: ['成员', '状态', '健康', '延迟（秒）'],
        rows: (ctx.repl?.members ?? []).map((item) => [item.name, item.state, item.health, item.lagSec ?? '—']),
      },
    },
    {
      title: '连接与内存',
      rows: [
        kv('当前连接', ctx.connections?.current),
        kv('可用连接', ctx.connections?.available),
        kv('累计创建', ctx.connections?.totalCreated),
        kv('常驻内存', `${round(ctx.memory?.residentMb)} MB`),
        kv('缓存上限', `${round(ctx.wiredTiger?.cacheMaxMb)} MB`),
        kv('脏页', `${round(ctx.wiredTiger?.cacheDirtyMb)} MB`),
      ],
    },
    {
      title: '数据库与集合',
      table: {
        columns: ['数据库', '集合', '文档', '数据（MB）', '索引（MB）'],
        rows: (ctx.dbStats ?? []).map((item) => [item.name, item.collections, num(item.objects).toLocaleString('en-US'), round(item.dataSizeMb), round(item.indexSizeMb)]),
      },
    },
    {
      title: '慢操作',
      table: {
        columns: ['操作', '命名空间', '持续（秒）', '客户端'],
        rows: (ctx.currentOps ?? []).slice(0, 10).map((item) => [item.op, item.ns || '—', item.secs, item.client || '—']),
      },
    },
  ]

  return { metrics, sections }
}

/** Db2 采集明细 */
function db2Sections(ctx) {
  const topTbs = (ctx.tablespaces ?? []).reduce((max, item) => Math.max(max, num(item.usedPct)), 0)
  const maxConn = num(ctx.sessions?.max)
  const connRatio = maxConn ? pct(num(ctx.sessions?.total), maxConn) : null
  const lastBackup = ctx.backups?.[0]?.time ? new Date(ctx.backups[0].time) : null

  const metrics = [
    { label: '表空间最高使用率', value: `${round(topTbs)}%`, hint: `${(ctx.tablespaces ?? []).length} 个表空间`, ratio: topTbs, status: highIsBad(topTbs, 85, 95) },
    { label: '连接使用率', value: connRatio === null ? '—' : `${round(connRatio)}%`, hint: `${num(ctx.sessions?.total)}/${maxConn || '—'}`, ratio: connRatio, status: connRatio === null ? 'ok' : highIsBad(connRatio, 75, 90) },
    { label: '缓冲池命中率', value: ctx.bufferHit === null ? '—' : `${round(ctx.bufferHit)}%`, hint: '最低缓冲池', ratio: ctx.bufferHit, status: num(ctx.bufferHit) >= 95 ? 'ok' : num(ctx.bufferHit) >= 90 ? 'warn' : 'bad' },
    { label: '活动事务', value: (ctx.activities ?? []).length, hint: `锁等待 ${(ctx.lockWaits ?? []).length}`, ratio: null, status: (ctx.lockWaits ?? []).length ? 'warn' : 'ok' },
    { label: '无效对象', value: num(ctx.invalidCount), hint: 'SYSCAT.INVALIDOBJECTS', ratio: null, status: num(ctx.invalidCount) ? 'warn' : 'ok' },
    { label: '最近备份', value: lastBackup ? lastBackup.toLocaleDateString('zh-CN') : '无记录', hint: `记录 ${(ctx.backups ?? []).length} 条`, ratio: null, status: lastBackup ? 'ok' : 'bad' },
  ]

  const sections = [
    {
      title: '基本信息',
      rows: [
        kv('版本', ctx.version),
        kv('实例', ctx.instance),
        kv('主机', ctx.hostName || ctx.host),
        kv('端口', ctx.port),
        kv('数据库', ctx.database),
        kv('状态', ctx.status),
        kv('max_connections', ctx.config?.max_connections),
        kv('locktimeout', ctx.config?.locktimeout),
      ],
    },
    {
      title: '表空间',
      table: {
        columns: ['表空间', '类型', '总容量（MB）', '已用（MB）', '使用率'],
        rows: (ctx.tablespaces ?? []).slice(0, 12).map((item) => [item.name, item.type, round(item.totalMb), round(item.usedMb), `${round(item.usedPct)}%`]),
      },
    },
    {
      title: '连接与锁',
      rows: [
        kv('连接数', ctx.sessions?.total),
        kv('活动事务', (ctx.activities ?? []).length),
        kv('锁等待', (ctx.lockWaits ?? []).length),
        kv('死锁记录', (ctx.deadlocks ?? []).length),
      ],
      table: {
        columns: ['锁类型', '模式', '状态', '数量'],
        rows: (ctx.locks ?? []).slice(0, 10).map((item) => [item.type, item.mode, item.status, item.count]),
      },
    },
    {
      title: '缓冲池与大表',
      table: {
        columns: ['缓冲池', '总命中率', '数据命中率', '索引命中率'],
        rows: (ctx.bufferPools ?? []).map((item) => [item.name, `${round(item.totalHit)}%`, `${round(item.dataHit)}%`, `${round(item.indexHit)}%`]),
      },
    },
    {
      title: '备份与对象',
      rows: [
        kv('备份记录', (ctx.backups ?? []).length),
        kv('无效对象', ctx.invalidCount),
        kv('日志配置', `primary=${text(ctx.config?.logprimary)} / second=${text(ctx.config?.logsecond)}`),
      ],
      table: {
        columns: ['时间', '操作', '状态'],
        rows: (ctx.backups ?? []).slice(0, 8).map((item) => [item.time, item.operation, item.status]),
      },
    },
  ]

  return { metrics, sections }
}

/**
 * 按类型生成指标与章节
 * @param {string} type 数据库类型
 * @param {object} ctx 采集上下文
 * @returns {{metrics: Array<object>, sections: Array<object>}} 展示数据
 */
export function buildSections(type, ctx) {
  if (type === 'clickhouse') return clickhouseSections(ctx)
  if (type === 'redis') return redisSections(ctx)
  if (type === 'postgres') return postgresSections(ctx)
  if (type === 'sqlite') return sqliteSections(ctx)
  if (type === 'oracle') return oracleSections(ctx)
  if (type === 'sqlserver') return sqlserverSections(ctx)
  if (type === 'dm') return dmSections(ctx)
  if (type === 'mongodb') return mongodbSections(ctx)
  if (type === 'db2') return db2Sections(ctx)

  return mysqlSections(ctx)
}