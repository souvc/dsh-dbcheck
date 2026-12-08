/**
 * 演示数据：把一份「真实形状」的采集结果喂给同一套规则引擎，
 * 这样第一次打开面板、没有数据库可连时也能看到完整效果。
 * 数字是编的，但字段、量级和真实实例一致；报告里会明确标注「演示数据」。
 */

const GB = 1024 ** 3
const MB = 1024 ** 2

/** 五种协议族的基准演示实例 */
const FAMILY_DEMOS = [
  {
    id: 'demo-mysql',
    name: '演示 · 订单中心（MySQL）',
    type: 'mysql',
    host: '10.20.8.31',
    port: 3306,
    database: 'order_center',
    note: '演示数据：生产库常见的一批问题',
    demo: true,
  },
  {
    id: 'demo-postgres',
    name: '演示 · 分析库（PostgreSQL）',
    type: 'postgres',
    host: '10.20.8.44',
    port: 5432,
    database: 'analytics',
    note: '演示数据：连接、膨胀与安全配置',
    demo: true,
  },
  {
    id: 'demo-sqlite',
    name: '演示 · 本地缓存（SQLite）',
    type: 'sqlite',
    host: 'D:/data/cache.db',
    port: '',
    database: 'cache.db',
    note: '演示数据：单文件库的典型问题',
    demo: true,
  },
  {
    id: 'demo-clickhouse',
    name: '演示 · 行为分析（ClickHouse）',
    type: 'clickhouse',
    host: '10.20.9.12',
    port: 8123,
    database: 'analytics',
    note: '演示数据：副本延迟、part 膨胀与磁盘告警',
    demo: true,
  },
  {
    id: 'demo-redis',
    name: '演示 · 会话缓存（Redis）',
    type: 'redis',
    host: '10.20.9.28',
    port: 6379,
    database: '0',
    note: '演示数据：内存打满、淘汰与未授权风险',
    demo: true,
  },
  {
    id: 'demo-oracle',
    name: '演示 · 核心交易（Oracle 19c）',
    type: 'oracle',
    host: '10.30.1.11',
    port: 1521,
    database: 'ORCL',
    note: '演示数据：表空间将满、未归档、无备份',
    demo: true,
  },
  {
    id: 'demo-oceanbase-oracle',
    name: '演示 · 租户库（OceanBase Oracle）',
    type: 'oceanbase-oracle',
    host: '10.30.2.21',
    port: 2883,
    database: 'ORCL',
    note: '演示数据：连接打满与无效对象',
    demo: true,
  },
  {
    id: 'demo-sqlserver',
    name: '演示 · ERP 库（SQL Server 2019）',
    type: 'sqlserver',
    host: '10.30.3.31',
    port: 1433,
    database: 'master',
    note: '演示数据：PLE 低、索引碎片、备份缺失',
    demo: true,
  },
  {
    id: 'demo-dm',
    name: '演示 · 政务库（达梦 DM8）',
    type: 'dm',
    host: '10.30.4.41',
    port: 5236,
    database: 'DAMENG',
    note: '演示数据：未归档、表空间告警、锁等待',
    demo: true,
  },
  {
    id: 'demo-mongodb',
    name: '演示 · 用户画像（MongoDB 副本集）',
    type: 'mongodb',
    host: '10.30.5.51',
    port: 27017,
    database: 'admin',
    note: '演示数据：未授权、缓存脏页、复制延迟',
    demo: true,
  },
  {
    id: 'demo-db2',
    name: '演示 · 银行核心（Db2 LUW）',
    type: 'db2',
    host: '10.30.6.61',
    port: 50000,
    database: 'SAMPLE',
    note: '演示数据：死锁、日志偏紧、无备份',
    demo: true,
  },
  {
    id: 'demo-halodb',
    name: '演示 · 海量 HaloDB',
    type: 'halodb',
    host: '10.30.7.71',
    port: 5432,
    database: 'halo',
    note: '演示数据：连接空闲与复制槽堆积',
    demo: true,
  },
  {
    id: 'demo-redis-cluster',
    name: '演示 · 缓存集群（Redis Cluster）',
    type: 'redis-cluster',
    host: '10.30.8.81',
    port: 6379,
    database: '0',
    note: '演示数据：集群内存 92%、单节点采集失败',
    demo: true,
  },
]

/**
 * 同协议族内的其他产品演示：复用基准上下文，只改版本、端口和几处有代表性的差异，
 * 这样每个类型都能单独跑一遍，又不用维护十几份完整数据。
 */
const EXTRA_DEMOS = [
  {
    id: 'demo-mariadb',
    name: '演示 · 运营后台（MariaDB）',
    type: 'mariadb',
    base: 'mysql',
    host: '10.20.8.32',
    port: 3306,
    database: 'ops_portal',
    version: '10.11.6-MariaDB-log',
    note: '演示数据：缓冲池偏小、慢日志未开',
    adjust(ctx) {
      ctx.params.innodb_buffer_pool_size = String(8 * GB)
      ctx.params.slow_query_log = 'ON'
      ctx.params.long_query_time = '2'
      ctx.params.have_ssl = 'ENABLED'
      ctx.label = '演示 · 运营后台（MariaDB）'
    },
  },
  {
    id: 'demo-tidb',
    name: '演示 · 订单归档（TiDB）',
    type: 'tidb',
    base: 'mysql',
    host: '10.20.10.21',
    port: 4000,
    database: 'order_archive',
    version: '5.7.25-TiDB-v7.5.4',
    note: '演示数据：分布式库的长查询与慢日志',
    adjust(ctx) {
      ctx.params.slow_query_log = 'OFF'
      ctx.params.log_bin = 'OFF'
      ctx.sessions[0].time = 7_200
      ctx.label = '演示 · 订单归档（TiDB）'
    },
  },
  {
    id: 'demo-oceanbase',
    name: '演示 · 计费库（OceanBase）',
    type: 'oceanbase',
    base: 'mysql',
    host: '10.20.10.35',
    port: 2881,
    database: 'billing',
    version: '5.7.25-OceanBase_CE-v4.2.4',
    note: '演示数据：连接打满与未授权账号',
    adjust(ctx) {
      ctx.params.max_connections = '300'
      ctx.status.Threads_connected = '286'
      ctx.status.Max_used_connections = '298'
      ctx.label = '演示 · 计费库（OceanBase）'
    },
  },
  {
    id: 'demo-gbase',
    name: '演示 · 报表集市（GBase 8a）',
    type: 'gbase',
    base: 'mysql',
    host: '10.20.10.48',
    port: 5258,
    database: 'report_mart',
    version: '8.6.2.43-R2.2.2-GBase',
    note: '演示数据：大表、无主键与字符集混用',
    adjust(ctx) {
      ctx.params.character_set_server = 'gbk'
      ctx.params.collation_server = 'gbk_chinese_ci'
      ctx.label = '演示 · 报表集市（GBase 8a）'
    },
  },
  {
    id: 'demo-kingbase',
    name: '演示 · 政务审批（KingbaseES）',
    type: 'kingbase',
    base: 'postgres',
    host: '10.20.11.12',
    port: 54321,
    database: 'gov_approval',
    version: 'KingbaseES V008R006C008B0014',
    versionNumber: 120003,
    note: '演示数据：长事务、膨胀与未加密连接',
    adjust(ctx) {
      ctx.params.ssl = 'off'
      ctx.label = '演示 · 政务审批（KingbaseES）'
    },
  },
  {
    id: 'demo-opengauss',
    name: '演示 · 日志平台（openGauss）',
    type: 'opengauss',
    base: 'postgres',
    host: '10.20.11.24',
    port: 5432,
    database: 'log_center',
    version: 'openGauss 5.1.0 (PostgreSQL 9.2.4)',
    versionNumber: 90204,
    note: '演示数据：连接偏高与 autovacuum 滞后',
    adjust(ctx) {
      ctx.params.max_connections = '300'
      ctx.connectionCount = '268'
      ctx.params.autovacuum = 'off'
      ctx.label = '演示 · 日志平台（openGauss）'
    },
  },
  {
    id: 'demo-highgo',
    name: '演示 · 人事系统（HighGo）',
    type: 'highgo',
    base: 'postgres',
    host: '10.20.11.36',
    port: 5866,
    database: 'hr',
    version: 'HighGo Database 6.0.4',
    versionNumber: 110005,
    note: '演示数据：空闲事务与失效索引',
    adjust(ctx) {
      ctx.sessions[0].seconds = 2_400
      ctx.label = '演示 · 人事系统（HighGo）'
    },
  },
  {
    id: 'demo-uxdb',
    name: '演示 · 审计库（UXDB）',
    type: 'uxdb',
    base: 'postgres',
    host: '10.20.11.48',
    port: 5432,
    database: 'audit',
    version: 'UXDB 5.2.6',
    versionNumber: 110000,
    note: '演示数据：临时文件与 WAL 配置',
    adjust(ctx) {
      ctx.tempBytes = 9.6 * GB
      ctx.params.work_mem = String(1 * MB)
      ctx.label = '演示 · 审计库（UXDB）'
    },
  },
  {
    id: 'demo-vastbase',
    name: '演示 · 会员中心（Vastbase）',
    type: 'vastbase',
    base: 'postgres',
    host: '10.20.11.60',
    port: 5432,
    database: 'member',
    version: 'Vastbase G100 V2.2.15 (PostgreSQL 12.2)',
    versionNumber: 120002,
    note: '演示数据：表膨胀与公共 schema 可写',
    adjust(ctx) {
      ctx.publicCreate = true
      ctx.tables[3].deadTuples = 8_600_000
      ctx.label = '演示 · 会员中心（Vastbase）'
    },
  },
  {
    id: 'demo-ivorysql',
    name: '演示 · 兼容测试（IvorySQL）',
    type: 'ivorysql',
    base: 'postgres',
    host: '10.20.11.72',
    port: 5432,
    database: 'compat_test',
    version: 'IvorySQL 3.3 (PostgreSQL 16.3)',
    versionNumber: 160003,
    note: '演示数据：连接空闲与复制槽堆积',
    adjust(ctx) {
      ctx.replication.slots = 6
      ctx.sessions.push({ pid: 28520, user: 'app', state: 'idle', seconds: 5_400, query: 'SELECT 1', waitEventType: 'Client' })
      ctx.label = '演示 · 兼容测试（IvorySQL）'
    },
  },
]

/** 演示实例清单：5 个基准实例 + 10 个同族产品 */
export const DEMO_SOURCES = [
  ...FAMILY_DEMOS,
  ...EXTRA_DEMOS.map(({ id, name, type, host, port, database, note }) => ({
    id,
    name,
    type,
    host,
    port,
    database,
    note,
    demo: true,
  })),
]

/**
 * 演示用 MySQL 上下文
 * @returns {object} 上下文
 */
function mysqlContext() {
  const tables = [
    { schema: 'order_center', name: 't_order_main', engine: 'InnoDB', rows: 128_400_000, dataBytes: 32 * GB, indexBytes: 9 * GB, freeBytes: 1.2 * GB, charset: 'utf8mb4', hasPk: true, autoIncrement: 3_802_000_000, autoIncPct: 88.5, pkColumn: 'id', pkType: 'int unsigned' },
    { schema: 'order_center', name: 't_order_item', engine: 'InnoDB', rows: 512_000_000, dataBytes: 21 * GB, indexBytes: 7 * GB, freeBytes: 640 * MB, charset: 'utf8mb4', hasPk: true, autoIncrement: 512_000_000, autoIncPct: 11.9, pkColumn: 'id', pkType: 'bigint' },
    { schema: 'order_center', name: 't_order_log', engine: 'InnoDB', rows: 88_000_000, dataBytes: 6.4 * GB, indexBytes: 1.1 * GB, freeBytes: 2.1 * GB, charset: 'utf8mb4', hasPk: false, autoIncrement: 0 },
    { schema: 'crm', name: 't_customer_profile', engine: 'MyISAM', rows: 2_300_000, dataBytes: 3.2 * GB, indexBytes: 420 * MB, freeBytes: 120 * MB, charset: 'latin1', hasPk: false, autoIncrement: 0 },
    { schema: 'crm', name: 't_follow_up', engine: 'InnoDB', rows: 9_800_000, dataBytes: 1.4 * GB, indexBytes: 260 * MB, freeBytes: 90 * MB, charset: 'utf8mb4', hasPk: true, autoIncrement: 9_800_000, autoIncPct: 0.2, pkColumn: 'id', pkType: 'int' },
    { schema: 'pay', name: 't_payment_flow', engine: 'InnoDB', rows: 41_000_000, dataBytes: 780 * MB, indexBytes: 190 * MB, freeBytes: 310 * MB, charset: 'utf8mb4', hasPk: true, autoIncrement: 41_000_000, autoIncPct: 1, pkColumn: 'id', pkType: 'int' },
  ]

  return {
    type: 'mysql',
    label: '演示 · 订单中心（MySQL）',
    host: '10.20.8.31',
    port: 3306,
    database: 'order_center',
    version: '8.0.32',
    versionComment: 'MySQL Community Server - GPL',
    uptimeSec: 1_382_400,
    params: {
      max_connections: '500',
      innodb_buffer_pool_size: String(24 * GB),
      innodb_flush_log_at_trx_commit: '2',
      sync_binlog: '0',
      slow_query_log: 'OFF',
      long_query_time: '10',
      log_bin: 'ON',
      binlog_format: 'ROW',
      character_set_server: 'utf8mb4',
      collation_server: 'utf8mb4_0900_ai_ci',
      time_zone: 'SYSTEM',
      sql_mode: 'STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION',
      wait_timeout: '28800',
      innodb_log_file_size: String(128 * MB),
      have_ssl: 'DISABLED',
      general_log: 'OFF',
      performance_schema: 'OFF',
      table_open_cache: '2000',
      expire_logs_days: '0',
      binlog_expire_logs_seconds: '0',
      tmp_table_size: String(64 * MB),
      max_heap_table_size: String(16 * MB),
    },
    status: {
      Uptime: '1382400',
      Threads_connected: '412',
      Threads_running: '37',
      Max_used_connections: '420',
      Slow_queries: '18732',
      Questions: '260000000',
      Created_tmp_tables: '920000',
      Created_tmp_disk_tables: '410000',
      Table_locks_immediate: '12000',
      Table_locks_waited: '1200',
      Innodb_buffer_pool_reads: '8200000',
      Innodb_buffer_pool_read_requests: '1240000000',
      Open_tables: '1840',
      Opened_tables: '920000',
      Connections: '860000',
      Aborted_clients: '9800',
      Aborted_connects: '420',
    },
    sessions: [
      { id: 84213, user: 'app_rw', host: '10.20.9.12:51234', db: 'order_center', command: 'Query', time: 4210, state: 'Sending data', sql: 'SELECT * FROM t_order_item WHERE order_no = ? AND created_at > ? ORDER BY id DESC' },
      { id: 84214, user: 'app_rw', host: '10.20.9.13:41822', db: 'order_center', command: 'Query', time: 1870, state: 'Sending data', sql: 'SELECT COUNT(*) FROM t_order_main WHERE status = 3 AND created_at >= ?' },
      { id: 84219, user: 'report', host: '10.20.9.40:33210', db: 'crm', command: 'Query', time: 96, state: 'Copying to tmp table', sql: 'SELECT city, COUNT(*) FROM t_customer_profile GROUP BY city ORDER BY 2 DESC' },
      { id: 84225, user: 'app_rw', host: '10.20.9.12:51288', db: 'order_center', command: 'Sleep', time: 120, state: '', sql: '' },
      { id: 84231, user: 'backup', host: '10.20.9.50:60122', db: '', command: 'Binlog Dump', time: 98220, state: 'Master has sent all binlog to slave', sql: '' },
    ],
    longQueries: [
      { id: 84213, time: 4210, sql: 'SELECT * FROM t_order_item WHERE order_no = ?' },
      { id: 84214, time: 1870, sql: 'SELECT COUNT(*) FROM t_order_main WHERE status = 3' },
    ],
    longTransactions: [
      { trxId: '28419932', threadId: 84213, seconds: 240, sql: 'SELECT * FROM t_order_item WHERE order_no = ?' },
    ],
    lockWaits: [
      { waitingId: 84214, blockingId: 84213, waitSec: 8, sql: 'SELECT COUNT(*) FROM t_order_main WHERE status = 3' },
      { waitingId: 84257, blockingId: 84213, waitSec: 4, sql: 'UPDATE t_order_main SET status = 4 WHERE id = ?' },
    ],
    deadlockText: 'LATEST DETECTED DEADLOCK\n------------------------\n2026-11-28 03:14:22 0x7f8a1c0b1700\n*** (1) TRANSACTION:\nTRANSACTION 4219932, ACTIVE 4 sec starting index read\nUPDATE t_order_main SET status = 4 WHERE id = 88421;\n*** (2) TRANSACTION:\nTRANSACTION 4219933, ACTIVE 3 sec starting index read\nUPDATE t_order_item SET status = 4 WHERE order_id = 88421;',
    slowQueries: [
      { sql: 'SELECT * FROM t_order_item WHERE order_no = ? AND created_at > ? ORDER BY id DESC LIMIT ?', calls: 184_200, avgMs: 1820, maxMs: 12_400, totalMs: 335_000_000 },
      { sql: 'SELECT COUNT(*) FROM t_order_main WHERE status = ? AND created_at >= ?', calls: 96_000, avgMs: 1260, maxMs: 9800, totalMs: 121_000_000 },
      { sql: 'SELECT city, COUNT(*) FROM t_customer_profile GROUP BY city ORDER BY ? DESC', calls: 320, avgMs: 8600, maxMs: 21_000, totalMs: 2_750_000 },
    ],
    tables,
    dataBytes: 60.7 * GB,
    binlogBytes: 8.4 * GB,
    volumes: {
      path: '/var/lib/mysql',
      mountPath: '',
      totalBytes: 512 * GB,
      freeBytes: 186 * GB,
      usedBytes: 326 * GB,
      freePct: 36.3,
      statfs: true,
      files: [{ name: '业务数据（data+index）', bytes: 60.7 * GB }, { name: 'binlog', bytes: 8.4 * GB }],
      fileBytes: 69.1 * GB,
    },
    tableCount: 148,
    users: [
      { user: 'root', host: '%', plugin: 'caching_sha2_password', hasPassword: true, superPriv: true, grantPriv: true },
      { user: 'app_rw', host: '10.20.%', plugin: 'caching_sha2_password', hasPassword: true, superPriv: false, grantPriv: false },
      { user: 'report', host: '%', plugin: 'mysql_native_password', hasPassword: false, superPriv: false, grantPriv: false },
      { user: 'backup', host: '10.20.9.50', plugin: 'caching_sha2_password', hasPassword: true, superPriv: true, grantPriv: true },
      { user: 'monitor', host: '10.20.9.60', plugin: 'caching_sha2_password', hasPassword: true, superPriv: false, grantPriv: false },
    ],
    replication: { configured: true, ioRunning: 'Yes', sqlRunning: 'Yes', delaySec: 2, lastIoError: '', lastSqlError: '' },
    warnings: [],
  }
}

/**
 * 演示用 PostgreSQL 上下文
 * @returns {object} 上下文
 */
function postgresContext() {
  return {
    type: 'postgres',
    label: '演示 · 分析库（PostgreSQL）',
    host: '10.20.8.44',
    port: 5432,
    database: 'analytics',
    version: 'PostgreSQL 15.4',
    versionNumber: 150004,
    uptimeSec: 2_592_000,
    params: {
      max_connections: '200',
      shared_buffers: String(512 * MB),
      work_mem: String(4 * MB),
      maintenance_work_mem: String(64 * MB),
      effective_cache_size: String(4 * GB),
      archive_mode: 'off',
      wal_level: 'replica',
      fsync: 'on',
      synchronous_commit: 'on',
      full_page_writes: 'on',
      autovacuum: 'on',
      log_min_duration_statement: '-1',
      password_encryption: 'scram-sha-256',
      ssl: 'off',
      checkpoint_timeout: '5min',
      max_wal_size: String(1 * GB),
      server_encoding: 'UTF8',
      TimeZone: 'Asia/Shanghai',
    },
    connectionCount: 138,
    sessions: [
      { pid: 28411, user: 'etl', state: 'idle in transaction', seconds: 918, query: 'INSERT INTO fact_order SELECT * FROM stage_order', waitEventType: 'Client' },
      { pid: 28455, user: 'etl', state: 'idle in transaction', seconds: 612, query: 'BEGIN', waitEventType: 'Client' },
      { pid: 28490, user: 'bi', state: 'active', seconds: 246, query: 'SELECT date_trunc(\'day\', created_at), count(*) FROM fact_order GROUP BY 1', waitEventType: 'IO' },
      { pid: 28501, user: 'app', state: 'active', seconds: 3, query: 'SELECT * FROM dim_customer WHERE id = $1', waitEventType: null },
    ],
    waitingLocks: 2,
    databases: [
      { name: 'analytics', bytes: 186 * GB },
      { name: 'postgres', bytes: 8 * MB },
    ],
    dataBytes: 186 * GB,
    walBytes: 2.6 * GB,
    volumes: {
      path: '/var/lib/pgsql/15/data',
      mountPath: '',
      totalBytes: 1 * 1024 * GB,
      freeBytes: 412 * GB,
      usedBytes: 612 * GB,
      freePct: 40.2,
      statfs: true,
      files: [{ name: '业务数据', bytes: 186 * GB }, { name: 'WAL 目录', bytes: 2.6 * GB }],
      fileBytes: 188.6 * GB,
    },
    tableCount: 42,
    tempBytes: 3.2 * GB,
    cacheHitRatio: 98.7,
    diskReads: 420_000,
    databaseAges: [
      { name: 'analytics', age: 620_000_000 },
      { name: 'postgres', age: 410_000_000 },
    ],
    invalidIndexes: [
      { schema: 'stage', name: 'idx_stage_order_tmp', table: 'stage_order' },
    ],
    superusers: ['ops_admin', 'postgres', 'replica'],
    checkpoints: { timed: 240, requested: 96 },
    publicCreate: true,
    tables: [
      { schema: 'public', name: 'fact_order', rows: 320_000_000, sizeBytes: 96 * GB, deadTuples: 18_400_000, liveTuples: 320_000_000, lastVacuum: '12-01 03:10', lastAutovacuum: '12-04 22:41', hasPk: true },
      { schema: 'public', name: 'fact_event', rows: 180_000_000, sizeBytes: 61 * GB, deadTuples: 2_100_000, liveTuples: 180_000_000, lastVacuum: '11-28 02:04', lastAutovacuum: '12-05 01:20', hasPk: true },
      { schema: 'public', name: 'dim_customer', rows: 2_400_000, sizeBytes: 4.2 * GB, deadTuples: 96_000, liveTuples: 2_400_000, lastVacuum: '12-02 01:11', lastAutovacuum: '12-04 20:02', hasPk: true },
      { schema: 'stage', name: 'stage_order', rows: 12_800_000, sizeBytes: 9.1 * GB, deadTuples: 4_900_000, liveTuples: 12_800_000, lastVacuum: '', lastAutovacuum: '', hasPk: false },
      { schema: 'stage', name: 'stage_raw', rows: 6_200_000, sizeBytes: 5.4 * GB, deadTuples: 1_300_000, liveTuples: 6_200_000, lastVacuum: '', lastAutovacuum: '11-30 09:12', hasPk: false },
    ],
    indexes: [
      { schema: 'public', name: 'idx_fact_order_channel_old', table: 'fact_order', scans: 0, sizeBytes: 1.6 * GB },
      { schema: 'public', name: 'idx_fact_event_payload', table: 'fact_event', scans: 0, sizeBytes: 2.8 * GB },
      { schema: 'public', name: 'idx_stage_order_tmp', table: 'stage_order', scans: 0, sizeBytes: 220 * MB },
      { schema: 'public', name: 'idx_dim_customer_name', table: 'dim_customer', scans: 0, sizeBytes: 48 * MB },
      { schema: 'public', name: 'idx_fact_order_created_at', table: 'fact_order', scans: 8_210_000, sizeBytes: 640 * MB },
    ],
    hasStatStatements: false,
    slowQueries: [],
    replication: { configured: true, standbys: [{ clientAddr: '10.20.8.45', state: 'streaming', replayLag: '00:00:00.12' }], lagSec: 0.12, slots: 1 },
    warnings: [],
  }
}

/**
 * 演示用 SQLite 上下文
 * @returns {object} 上下文
 */
function sqliteContext() {
  return {
    type: 'sqlite',
    label: '演示 · 本地缓存（SQLite）',
    file: 'D:/data/cache.db',
    host: 'D:/data/cache.db',
    port: '',
    database: 'cache.db',
    version: 'SQLite 3.45.1',
    fileBytes: 6.8 * GB,
    pageSize: 4096,
    pageCount: 1_780_000,
    freelistCount: 420_000,
    journalMode: 'delete',
    synchronous: 2,
    foreignKeys: 0,
    encoding: 'UTF-8',
    userVersion: 12,
    integrity: 'ok',
    tables: [
      { name: 'session_cache', rows: 18_400_000, indexCount: 0, hasPk: false },
      { name: 'event_buffer', rows: 4_200_000, indexCount: 1, hasPk: true },
      { name: 'local_prefs', rows: 32, indexCount: 0, hasPk: true },
    ],
    tableCount: 3,
    indexCount: 1,
    warnings: [],
  }
}

/**
 * 演示用 ClickHouse 上下文
 * @returns {object} 上下文
 */
function clickhouseContext() {
  return {
    type: 'clickhouse',
    label: '演示 · 行为分析（ClickHouse）',
    host: '10.20.9.12',
    port: 8123,
    database: 'analytics',
    version: 'ClickHouse 24.8.4',
    timezone: 'Asia/Shanghai',
    uptimeSec: 2_640_000,
    settings: {
      max_connections: '100',
      max_server_memory_usage: String(56 * GB),
      max_memory_usage: String(40 * GB),
      max_concurrent_queries: '40',
      log_queries: '1',
      max_execution_time: '0',
      max_threads: '16',
    },
    metrics: {
      TCPConnection: '62',
      HTTPConnection: '24',
      Query: '7',
      Merge: '4',
      PartMutation: '2',
      ReplicatedFetch: '3',
      MemoryTracking: String(46 * GB),
    },
    events: {
      Query: 8_600_000,
      SelectQuery: 7_900_000,
      InsertQuery: 690_000,
      FailedQuery: 96_000,
      SlowQuery: 780_000,
      SelectedBytes: 640 * GB,
      InsertedRows: 1_920_000_000,
      Merge: 4_100_000,
    },
    tables: [
      { database: 'analytics', name: 'events_raw', engine: 'ReplicatedMergeTree', rows: 220_000_000, dataBytes: 1.9 * 1024 ** 4 / 4, parts: 486, activeParts: 420 },
      { database: 'analytics', name: 'session_daily', engine: 'ReplicatedReplacingMergeTree', rows: 84_000_000, dataBytes: 420 * GB, parts: 96, activeParts: 88 },
      { database: 'analytics', name: 'user_tag', engine: 'ReplacingMergeTree', rows: 12_000_000, dataBytes: 18 * GB, parts: 42, activeParts: 40 },
    ],
    tableCount: 37,
    dataBytes: 512 * GB,
    databases: ['analytics', 'dwd', 'ads'],
    partHeavy: [
      { database: 'analytics', table: 'events_raw', parts: 420 },
      { database: 'analytics', table: 'session_daily', parts: 96 },
    ],
    processes: [
      { queryId: 'q-8f3a91', user: 'bi_reader', elapsed: 186.4, memory: 12 * GB, readRows: 1_860_000_000, query: 'SELECT user_id, count() FROM analytics.events_raw GROUP BY user_id ORDER BY 2 DESC LIMIT 100' },
      { queryId: 'q-2c80ee', user: 'etl', elapsed: 42.1, memory: 3.2 * GB, readRows: 220_000_000, query: 'INSERT INTO analytics.session_daily SELECT ... FROM analytics.events_raw' },
    ],
    mutations: [
      { database: 'analytics', table: 'events_raw', mutationId: 'mutation_1842', command: 'DELETE WHERE dt < \'2025-01-01\'', createTime: '2026-12-04T22:10:00', partsToDo: 28 },
      { database: 'analytics', table: 'user_tag', mutationId: 'mutation_1843', command: 'UPDATE tag = \'v2\' WHERE tag = \'v1\'', createTime: '2026-12-05T01:20:00', partsToDo: 6 },
    ],
    replicas: [
      { database: 'analytics', table: 'events_raw', readonly: false, delaySec: 420, queueSize: 1_860 },
      { database: 'analytics', table: 'session_daily', readonly: false, delaySec: 3, queueSize: 12 },
    ],
    disks: [
      { name: 'default', path: '/var/lib/clickhouse/', freeBytes: 238 * GB, totalBytes: 3.6 * 1024 ** 4 },
    ],
    warnings: ['演示数据：副本延迟与磁盘余量为模拟值'],
  }
}

/**
 * 演示用 Redis 上下文
 * @returns {object} 上下文
 */
function redisContext() {
  return {
    type: 'redis',
    label: '演示 · 会话缓存（Redis）',
    host: '10.20.9.28',
    port: 6379,
    database: '0',
    version: 'Redis 7.2.4',
    mode: 'standalone',
    os: 'Linux 5.15.0 x86_64',
    uptimeSec: 1_284_000,
    tcpPort: 6379,
    config: { maxmemory: '8gb', 'maxmemory-policy': 'allkeys-lru', appendonly: 'no', save: '', timeout: '0', maxclients: '10000', bind: '0.0.0.0', 'protected-mode': 'no', appendfsync: 'everysec', 'tcp-keepalive': '300' },
    requirepassSet: false,
    bind: '0.0.0.0',
    protectedMode: false,
    appendonly: false,
    saveRules: '',
    maxmemoryPolicy: 'allkeys-lru',
    maxclients: 10000,
    usedMemory: 7.4 * GB,
    usedMemoryRss: 13.3 * GB,
    usedMemoryPeak: 7.6 * GB,
    maxMemory: 8 * GB,
    memoryRatio: 1.8,
    connectedClients: 8600,
    blockedClients: 4,
    rejectedConnections: 120,
    totalConnections: 84_000_000,
    totalCommands: 9_600_000_000,
    opsPerSec: 42_000,
    expiredKeys: 18_400_000,
    evictedKeys: 42_000,
    keyspaceHits: 1_200_000,
    keyspaceMisses: 900_000,
    hitRate: 57.1,
    dbSize: 6_800_000,
    keyspace: {
      db0: { keys: 6_800_000, expires: 6_200_000, avgTtl: 1_800_000 },
    },
    slowlogLen: 320,
    slowlog: [
      { id: 4210, at: 1_765_000_000_000, microseconds: 268_000, command: 'KEYS session:*' },
      { id: 4209, at: 1_764_999_000_000, microseconds: 142_000, command: 'HGETALL cart:88123' },
    ],
    clients: {
      connected: 8600,
      blocked: 4,
      max: 10000,
      list: [
        { id: '8812', addr: '10.20.8.31:51244', name: 'order-svc', age: 8_642, idle: 0, cmd: 'get' },
        { id: '8813', addr: '10.20.8.32:41208', name: '', age: 42, idle: 42, cmd: 'client' },
      ],
    },
    persistence: {
      rdbLastStatus: 'ok',
      rdbLastSaveAt: 1_764_999_400_000,
      rdbChanges: 18_400_000,
      rdbInProgress: false,
      aofEnabled: false,
      aofLastStatus: '',
      aofRewriteInProgress: false,
    },
    replication: {
      role: 'master',
      connectedSlaves: 1,
      masterLinkStatus: '',
      masterLastIoSecondsAgo: 0,
      masterHost: '',
      masterPort: 0,
      offset: 8_420_000_000,
    },
    cluster: { enabled: false, state: '', slots: '' },
    warnings: ['演示数据：内存、淘汰与连接数为模拟值'],
  }
}

/** Oracle 演示上下文 */
function oracleContext(type = 'oracle') {
  const isOb = type === 'oceanbase-oracle'
  const tablespaces = isOb
    ? [
      { name: 'USERS', totalMb: 20480, freeMb: 1400, usedPct: 93.2 },
      { name: 'SYSTEM', totalMb: 4096, freeMb: 820, usedPct: 80 },
      { name: 'OB_TMP', totalMb: 2048, freeMb: 1200, usedPct: 41.4 },
    ]
    : [
      { name: 'USERS', totalMb: 102400, freeMb: 3200, usedPct: 96.9 },
      { name: 'SYSTEM', totalMb: 8192, freeMb: 900, usedPct: 89 },
      { name: 'SYSAUX', totalMb: 16384, freeMb: 2600, usedPct: 84.1 },
      { name: 'UNDOTBS1', totalMb: 20480, freeMb: 9800, usedPct: 52.1 },
    ]

  return {
    type,
    product: type,
    label: isOb ? '演示 · 租户库（OceanBase Oracle）' : '演示 · 核心交易（Oracle 19c）',
    host: isOb ? '10.30.2.21' : '10.30.1.11',
    port: isOb ? 2883 : 1521,
    database: 'ORCL',
    version: isOb ? 'OceanBase 4.2.1.5 (Oracle mode)' : 'Oracle Database 19c Enterprise Edition Release 19.0.0.0.0',
    banner: isOb ? 'OceanBase 4.2.1.5' : 'Oracle Database 19c Enterprise Edition',
    instance: { name: isOb ? 'oborcl' : 'orcl19c', host: isOb ? 'ob-node01' : 'db-core-01', status: 'OPEN', startupTime: new Date(Date.now() - 42 * 86400000).toISOString() },
    databaseInfo: {
      name: 'ORCL',
      dbid: '1849203311',
      logMode: isOb ? 'ARCHIVELOG' : 'NOARCHIVELOG',
      openMode: 'READ WRITE',
      role: 'PRIMARY',
      flashback: 'NO',
    },
    uptimeSec: 42 * 86400,
    params: { sessions: '300', processes: '300', sga_target: isOb ? '4294967296' : '0', sga_max_size: '8589934592', pga_aggregate_target: '2147483648', memory_target: '0', db_cache_size: '4294967296' },
    sgaBytes: 8 * GB,
    pgaBytes: 2 * GB,
    sga: { 'Maximum SGA Size': 8 * GB },
    bufferHitRate: isOb ? 97.2 : 86.4,
    tablespaces,
    tempTablespaces: [{ name: isOb ? 'OB_TMP' : 'TEMP', totalMb: 2048 }],
    dataFiles: tablespaces.map((item, index) => ({ file: `/u01/oradata/ORCL/${item.name.toLowerCase()}0${index + 1}.dbf`, tablespace: item.name, sizeMb: item.totalMb, autoExtensible: 'NO', maxMb: item.totalMb, status: 'AVAILABLE' })),
    redoLogs: isOb
      ? [{ group: 1, members: 2, sizeMb: 1024, status: 'CURRENT' }, { group: 2, members: 2, sizeMb: 1024, status: 'ACTIVE' }, { group: 3, members: 2, sizeMb: 1024, status: 'INACTIVE' }]
      : [{ group: 1, members: 1, sizeMb: 50, status: 'CURRENT' }, { group: 2, members: 1, sizeMb: 50, status: 'ACTIVE' }],
    sessions: { total: isOb ? 292 : 246, active: isOb ? 38 : 26, activeUser: isOb ? 22 : 18 },
    sessionList: [
      { sid: 412, serial: 8821, user: 'APP_RW', machine: 'app-node01', program: 'JDBC Thin Client', seconds: 1840, sqlId: '9x2k1p8v3q', blocking: 0, event: 'db file sequential read', waitClass: 'User I/O' },
      { sid: 418, serial: 2190, user: 'REPORT', machine: 'bi-node02', program: 'sqlplus', seconds: 960, sqlId: '4m8z0a1c7d', blocking: 0, event: 'direct path read', waitClass: 'User I/O' },
      { sid: 436, serial: 7710, user: 'APP_RW', machine: 'app-node02', program: 'JDBC Thin Client', seconds: 920, sqlId: '1a7b3c9d2e', blocking: 412, event: 'enq: TX - row lock contention', waitClass: 'Application' },
    ],
    longQueries: [
      { sid: 412, user: 'APP_RW', machine: 'app-node01', seconds: 1840, sqlId: '9x2k1p8v3q', event: 'db file sequential read' },
      { sid: 418, user: 'REPORT', machine: 'bi-node02', seconds: 960, sqlId: '4m8z0a1c7d', event: 'direct path read' },
    ],
    lockWaits: [{ blockingSid: 412, count: 4 }, { blockingSid: 429, count: 1 }],
    invalidObjects: [{ owner: 'APP', type: 'PROCEDURE', count: isOb ? 2 : 8 }, { owner: 'APP', type: 'VIEW', count: isOb ? 1 : 6 }],
    invalidCount: isOb ? 3 : 14,
    archive: { logMode: isOb ? 'ARCHIVELOG' : 'NOARCHIVELOG', errors: [] },
    backups: isOb
      ? { lastBackup: new Date(Date.now() - 2 * 86400000).toISOString(), count: 7 }
      : { lastBackup: '', count: 0 },
    collectMs: 1840,
    warnings: ['演示数据：容量、会话与备份为模拟值'],
  }
}

/** SQL Server 演示上下文 */
function sqlserverContext() {
  return {
    type: 'sqlserver',
    product: 'sqlserver',
    label: '演示 · ERP 库（SQL Server 2019）',
    host: '10.30.3.31',
    port: 1433,
    database: 'master',
    version: 'Microsoft SQL Server 2019 (RTM-CU22) (KB5047708) - 15.0.4326.1 (X64)\nEnterprise Edition (64-bit) on Windows Server 2019 Datacenter',
    productVersion: '15.0.4326.1',
    edition: 'Enterprise Edition',
    uptimeSec: 18 * 86400,
    serverName: 'SQL-ERP-01',
    cpuCount: 32,
    physicalMemoryGb: 256,
    config: { 'max server memory (MB)': 2147483647, 'min server memory (MB)': 0, 'max degree of parallelism': 0, 'cost threshold for parallelism': 5, 'backup compression default': 0, 'max worker threads': 0 },
    databases: [
      { name: 'ERP_PROD', state: 'ONLINE', recovery: 'SIMPLE', logReuseWait: 'NOTHING', autoClose: false, autoShrink: true, pageVerify: 'CHECKSUM', compatibility: 120, dataMb: 184320, logMb: 20480 },
      { name: 'ERP_ARCHIVE', state: 'ONLINE', recovery: 'SIMPLE', logReuseWait: 'NOTHING', autoClose: true, autoShrink: true, pageVerify: 'TORN_PAGE_DETECTION', compatibility: 110, dataMb: 92160, logMb: 8192 },
      { name: 'REPORT', state: 'ONLINE', recovery: 'FULL', logReuseWait: 'LOG_BACKUP', autoClose: false, autoShrink: false, pageVerify: 'CHECKSUM', compatibility: 150, dataMb: 40960, logMb: 10240 },
      { name: 'master', state: 'ONLINE', recovery: 'SIMPLE', logReuseWait: 'NOTHING', autoClose: false, autoShrink: false, pageVerify: 'CHECKSUM', compatibility: 150, dataMb: 8, logMb: 2 },
    ],
    files: [],
    sessions: { total: 428, running: 46, sleeping: 382 },
    longQueries: [
      { sessionId: 118, status: 'suspended', seconds: 1240, cpu: 88000, waitType: 'PAGEIOLATCH_SH', blocking: 0, sql: 'SELECT * FROM dbo.t_sales_order WHERE order_date >= @p0 ORDER BY id DESC' },
      { sessionId: 214, status: 'running', seconds: 380, cpu: 210000, waitType: 'CXPACKET', blocking: 0, sql: 'UPDATE dbo.t_inventory SET qty = qty - @p0 WHERE sku = @p1' },
    ],
    lockWaits: [
      { sessionId: 214, resourceType: 'KEY', resource: 'lock_partition_id=720575940', mode: 'X' },
      { sessionId: 220, resourceType: 'KEY', resource: 'lock_partition_id=720575940', mode: 'X' },
      { sessionId: 231, resourceType: 'PAGE', resource: '1:4821', mode: 'IX' },
    ],
    waits: [
      { type: 'PAGEIOLATCH_SH', tasks: 1820, waitMs: 982000, maxMs: 4200 },
      { type: 'CXPACKET', tasks: 920, waitMs: 410000, maxMs: 1800 },
      { type: 'LCK_M_X', tasks: 42, waitMs: 92000, maxMs: 31000 },
    ],
    memory: { pageLifeExpectancy: 96, bufferHitRate: 92.4 },
    backups: {
      ERP_PROD: new Date(Date.now() - 9 * 86400000).toISOString(),
      REPORT: new Date(Date.now() - 1 * 86400000).toISOString(),
    },
    fragmentation: [
      { table: 't_sales_order', index: 'IX_sales_order_date', fragPct: 68.2, pages: 184000 },
      { table: 't_inventory', index: 'PK_t_inventory', fragPct: 42.7, pages: 92000 },
      { table: 't_customer', index: 'IX_customer_region', fragPct: 34.1, pages: 21000 },
    ],
    tempdbMb: 61440,
    collectMs: 2210,
    warnings: ['演示数据：等待与碎片为模拟值'],
  }
}

/** DM8 演示上下文 */
function dmContext() {
  return {
    type: 'dm',
    product: 'dm',
    label: '演示 · 政务库（达梦 DM8）',
    host: '10.30.4.41',
    port: 5236,
    database: 'DAMENG',
    version: 'DM8 8.1.3.140',
    instance: 'DMSERVER',
    hostName: 'dm-node01',
    status: 'OPEN',
    mode: 'NORMAL',
    uptimeSec: 26 * 86400,
    databaseInfo: { name: 'DAMENG', archMode: 'N', role: 'PRIMARY', totalSizeMb: 204800 },
    params: { max_sessions: '300', memory_target: '8G', memory_pool: '4G', buffer: '2048', pwd_policy: '0', undo_retention: '900', arch_mode: 'N', arch_dir: '' },
    sessions: { total: 281, active: 37, max: 300 },
    sessionDetail: [
      { user: 'SYSDBA', state: 'ACTIVE', count: 2 },
      { user: 'GOV_APP', state: 'ACTIVE', count: 28 },
      { user: 'GOV_APP', state: 'IDLE', count: 236 },
      { user: 'REPORT', state: 'IDLE', count: 15 },
    ],
    longQueries: [
      { sessionId: 88421, user: 'GOV_APP', state: 'ACTIVE', ip: '10.30.4.51', seconds: 1460 },
      { sessionId: 88433, user: 'REPORT', state: 'ACTIVE', ip: '10.30.4.52', seconds: 620 },
    ],
    tablespaces: [
      { name: 'MAIN', status: 'ONLINE', totalMb: 102400, maxMb: 204800, usedPct: 91.6 },
      { name: 'TEMP', status: 'ONLINE', totalMb: 16384, maxMb: 32768, usedPct: 42.2 },
      { name: 'SYSTEM', status: 'ONLINE', totalMb: 8192, maxMb: 8192, usedPct: 88.4 },
    ],
    tempTablespaces: [{ name: 'TEMP', totalMb: 16384 }],
    bufferPools: [{ name: 'KEEP', sizeMb: 256 }, { name: 'DEFAULT', sizeMb: 768 }],
    bufferTotalMb: 1024,
    invalidObjects: [{ owner: 'GOV_APP', type: 'PROCEDURE', count: 5 }, { owner: 'GOV_APP', type: 'VIEW', count: 2 }],
    invalidCount: 7,
    users: [
      { name: 'SYSDBA', status: 'OPEN' },
      { name: 'GOV_APP', status: 'OPEN' },
      { name: 'OLD_BATCH', status: 'LOCKED' },
    ],
    lockWaits: [
      { waiter: 88433, blocker: 88421, waitMs: 42000, type: 'TRX' },
      { waiter: 88451, blocker: 88421, waitMs: 18000, type: 'TRX' },
    ],
    backups: [],
    archive: { mode: 'N', dir: '' },
    collectMs: 1680,
    warnings: ['演示数据：归档、备份与锁等待为模拟值'],
  }
}

/** MongoDB 演示上下文 */
function mongodbContext() {
  const collections = [
    { db: 'profile', name: 'user_tag', count: 128_000_000, sizeMb: 18432, storageSizeMb: 21504, indexes: 1, indexSizeMb: 60416, capped: false },
    { db: 'profile', name: 'user_profile', count: 42_000_000, sizeMb: 32768, storageSizeMb: 35840, indexes: 5, indexSizeMb: 12288, capped: false },
    { db: 'behavior', name: 'event_log', count: 860_000_000, sizeMb: 102400, storageSizeMb: 112640, indexes: 3, indexSizeMb: 40960, capped: false },
  ]

  return {
    type: 'mongodb',
    product: 'mongodb',
    label: '演示 · 用户画像（MongoDB 副本集）',
    host: '10.30.5.51',
    port: 27017,
    database: 'admin',
    version: '6.0.14',
    uptimeSec: 62 * 86400,
    hostName: 'mongo-node01',
    process: 'mongod',
    security: { authorization: 'disabled', javascriptEnabled: true, authenticationMechanisms: '', tlsMode: '' },
    connections: { current: 860, available: 90, totalCreated: 182000, active: 42 },
    opcounters: { insert: 18200000, query: 920000000, update: 4200000, delete: 180000, getmore: 21000000, command: 88000000 },
    memory: { residentMb: 65536, virtualMb: 131072, mappedMb: 0 },
    globalLock: { currentQueue: 12, activeClients: 42 },
    wiredTiger: { cacheUsedMb: 61440, cacheMaxMb: 65536, cacheDirtyMb: 17408, cacheDirtyPct: 28.3, cacheUsedPct: 93.8 },
    repl: {
      set: 'rs_profile',
      myState: 1,
      primary: 'mongo-node01:27017',
      down: 1,
      lagSec: 428,
      members: [
        { name: 'mongo-node01:27017', state: 'PRIMARY', health: 1, lagSec: 0 },
        { name: 'mongo-node02:27017', state: 'SECONDARY', health: 1, lagSec: 428 },
        { name: 'mongo-node03:27017', state: '(not reachable/healthy)', health: 0, lagSec: null },
      ],
    },
    databases: [
      { name: 'profile', sizeMb: 54272, empty: false },
      { name: 'behavior', sizeMb: 143360, empty: false },
      { name: 'admin', sizeMb: 1, empty: false },
    ],
    dbStats: [
      { name: 'profile', collections: 2, objects: 170_000_000, dataSizeMb: 51200, storageSizeMb: 57344, indexes: 6, indexSizeMb: 72704 },
      { name: 'behavior', collections: 1, objects: 860_000_000, dataSizeMb: 102400, storageSizeMb: 112640, indexes: 3, indexSizeMb: 40960 },
    ],
    collections,
    currentOps: [
      { opid: 9921, op: 'query', ns: 'behavior.event_log', secs: 840, client: '10.30.5.61:51244', desc: 'conn', command: 'find' },
      { opid: 9932, op: 'update', ns: 'profile.user_profile', secs: 128, client: '10.30.5.62:41822', desc: 'conn', command: 'update' },
    ],
    collectMs: 2120,
    warnings: ['演示数据：认证、缓存与复制延迟为模拟值'],
  }
}

/** Db2 演示上下文 */
function db2Context() {
  return {
    type: 'db2',
    product: 'db2',
    label: '演示 · 银行核心（Db2 LUW）',
    host: '10.30.6.61',
    port: 50000,
    database: 'SAMPLE',
    version: 'DB2 v11.5.9.0',
    instance: 'db2inst1',
    hostName: 'db2-core-01',
    status: 'ACTIVE',
    config: { max_connections: 200, maxlocks: 100, locktimeout: -1, logprimary: 5, logsecond: 10, logfilsiz: 4096, numdb: 4, sheapthres_shr: 32000 },
    tablespaces: [
      { name: 'USERSPACE1', type: 'DMS', totalMb: 204800, usedMb: 190464, freeMb: 14336, usedPct: 93 },
      { name: 'SYSCATSPACE', type: 'DMS', totalMb: 8192, usedMb: 5120, freeMb: 3072, usedPct: 62.5 },
      { name: 'TEMPSPACE1', type: 'SMS', totalMb: 32768, usedMb: 18432, freeMb: 14336, usedPct: 56.2 },
    ],
    sessions: { total: 182, active: 24, max: 200 },
    activities: Array.from({ length: 24 }, (_, index) => ({ appHandle: 42000 + index, user: index % 3 ? 'APP' : 'BATCH', state: index < 4 ? 'EXECUTING' : 'IDLE', cpuMs: index < 2 ? 620000 : 12000, waitMs: index < 6 ? 42000 : 0, uowStart: new Date(Date.now() - 3600000).toISOString() })),
    longQueries: [
      { sessionId: 42001, user: 'BATCH', state: 'EXECUTING', seconds: 1240 },
      { sessionId: 42002, user: 'APP', state: 'EXECUTING', seconds: 620 },
    ],
    lockWaits: [
      { type: 'ROW', mode: 'X', status: 'WAITING', count: 6 },
      { type: 'TABLE', mode: 'IX', status: 'WAITING', count: 2 },
    ],
    locks: [
      { type: 'ROW', mode: 'X', status: 'WAITING', count: 6 },
      { type: 'ROW', mode: 'X', status: 'GRANTED', count: 18200 },
      { type: 'TABLE', mode: 'IX', status: 'WAITING', count: 2 },
    ],
    deadlocks: [{ id: 1 }, { id: 2 }],
    bufferPools: [
      { name: 'IBMDEFAULTBP', totalHit: 87.4, dataHit: 84.2, indexHit: 92.1 },
      { name: 'BP_REPORT', totalHit: 93.2, dataHit: 91.8, indexHit: 95.4 },
    ],
    bufferHit: 87.4,
    topTables: [
      { schema: 'APP', name: 'T_ACCOUNT_FLOW', dataMb: 92160, indexMb: 20480 },
      { schema: 'APP', name: 'T_LOAN_CONTRACT', dataMb: 40960, indexMb: 8192 },
    ],
    invalidObjects: [{ owner: 'APP', type: 'PROCEDURE', count: 4 }],
    invalidCount: 4,
    backups: [],
    collectMs: 2460,
    warnings: ['演示数据：死锁、备份与命中率为模拟值'],
  }
}

/** Redis Cluster 演示上下文 */
function redisClusterContext() {
  const ctx = redisContext()

  Object.assign(ctx, {
    type: 'redis-cluster',
    label: '演示 · 缓存集群（Redis Cluster）',
    host: '10.30.8.81',
    port: 6379,
    mode: 'cluster',
    usedMemory: 92 * GB,
    maxMemory: 100 * GB,
    memoryRatio: 92,
    connectedClients: 1840,
    dbSize: 42_000_000,
    keyspace: { db0: { keys: 42_000_000, expires: 38_000_000, avgTtl: 86400000 } },
    cluster: {
      enabled: true,
      state: 'ok',
      slots: '16384',
      masterCount: 4,
      nodes: [
        { host: '10.30.8.81', port: 6379, role: 'master', version: '7.2.4', memoryMb: 24576, maxMemoryMb: 25600, clients: 460, ops: 18200, keys: 10_500_000, uptimeSec: 42 * 86400, slots: '0-4095' },
        { host: '10.30.8.82', port: 6379, role: 'master', version: '7.2.4', memoryMb: 23552, maxMemoryMb: 25600, clients: 458, ops: 17800, keys: 10_200_000, uptimeSec: 42 * 86400, slots: '4096-8191' },
        { host: '10.30.8.83', port: 6379, role: 'master', version: '7.2.4', memoryMb: 24064, maxMemoryMb: 25600, clients: 462, ops: 18100, keys: 10_600_000, uptimeSec: 42 * 86400, slots: '8192-12287' },
        { host: '10.30.8.84', port: 6379, role: 'master', error: '连接超时', keys: 0, slots: '12288-16383' },
      ],
    },
    warnings: ['演示数据：集群容量、节点与失败信息为模拟值'],
  })

  return ctx
}

/**
 * 取演示上下文
 * @param {string} key demo-* 演示键
 * @returns {object} 上下文
 */
export function demoContext(key) {
  const extra = EXTRA_DEMOS.find((item) => item.id === key)

  if (extra) {
    const ctx = extra.base === 'postgres' ? postgresContext() : mysqlContext()

    Object.assign(ctx, {
      type: extra.type,
      product: extra.type,
      label: extra.name,
      host: extra.host,
      port: extra.port,
      database: extra.database,
      version: extra.version,
      versionNumber: extra.versionNumber ?? ctx.versionNumber,
    })
    extra.adjust?.(ctx)

    return ctx
  }

  if (key === 'demo-postgres') return postgresContext()
  if (key === 'demo-sqlite') return sqliteContext()
  if (key === 'demo-clickhouse') return clickhouseContext()
  if (key === 'demo-redis') return redisContext()
  if (key === 'demo-oracle') return oracleContext('oracle')
  if (key === 'demo-oceanbase-oracle') return oracleContext('oceanbase-oracle')
  if (key === 'demo-sqlserver') return sqlserverContext()
  if (key === 'demo-dm') return dmContext()
  if (key === 'demo-mongodb') return mongodbContext()
  if (key === 'demo-db2') return db2Context()
  if (key === 'demo-redis-cluster') return redisClusterContext()
  if (key === 'demo-halodb') {
    const ctx = postgresContext()

    ctx.type = 'halodb'
    ctx.product = 'halodb'
    ctx.label = '演示 · 海量 HaloDB'
    ctx.host = '10.30.7.71'
    ctx.port = 5432
    ctx.database = 'halo'
    ctx.version = 'HaloDB 2.0 (PostgreSQL 14.5)'
    ctx.connectionCount = 182
    ctx.replication.slots = 5

    return ctx
  }

  return mysqlContext()
}

/**
 * 取演示数据源
 * @param {string} key 演示键
 * @returns {object|undefined} 数据源
 */
export function demoSource(key) {
  return DEMO_SOURCES.find((item) => item.id === key)
}