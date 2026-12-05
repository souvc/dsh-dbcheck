/**
 * 数据库类型元数据：面板下拉、默认端口、表单默认值、驱动提示的唯一来源。
 *
 * 新增一种数据库时，只改这里 + lib/collect/registry.js（加一条适配器）+ 一个规则文件 +
 * 可选的采集明细，不需要动 index.js / 面板里的分支判断。
 *
 * family 决定用哪个采集器与连接方式：
 *   mysql      MySQL 协议（mysql2）
 *   postgres   PostgreSQL 协议（pg）
 *   sqlite     本地文件（node:sqlite）
 *   clickhouse HTTP 接口（原生 fetch，无第三方库）
 *   redis      RESP 协议（node:net，无第三方库）
 *   oracle     Oracle 协议（oracledb thin）
 *   sqlserver  SQL Server（mssql）
 *   mongodb    文档数据库（mongodb）
 *   dm         达梦 DM8（dmdb）
 *   db2        IBM Db2（可选 ibm_db）
 */

/** 协议族中文名（面板分组、规则库标题共用） */
export const FAMILY_LABELS = {
  mysql: 'MySQL 协议族',
  postgres: 'PostgreSQL 协议族',
  sqlite: 'SQLite',
  clickhouse: 'ClickHouse',
  redis: 'Redis',
  oracle: 'Oracle',
  sqlserver: 'SQL Server',
  dm: '达梦 DM8',
  mongodb: 'MongoDB',
  db2: 'IBM Db2',
}

/** 全部支持的数据库类型 */
export const ENGINES = [
  {
    key: 'mysql',
    label: 'MySQL',
    short: 'MySQL',
    family: 'mysql',
    tone: 'mysql',
    defaultPort: 3306,
    defaultUser: 'root',
    defaultDatabase: '',
    driver: 'mysql2',
    hint: '5.6 及以上',
    vendor: 'Oracle',
  },
  {
    key: 'mariadb',
    label: 'MariaDB',
    short: 'MariaDB',
    family: 'mysql',
    tone: 'mysql',
    defaultPort: 3306,
    defaultUser: 'root',
    defaultDatabase: '',
    driver: 'mysql2',
    hint: '10.x 及以上',
    vendor: 'MariaDB Foundation',
  },
  {
    key: 'tidb',
    label: 'TiDB',
    short: 'TiDB',
    family: 'mysql',
    tone: 'mysql',
    defaultPort: 4000,
    defaultUser: 'root',
    defaultDatabase: '',
    driver: 'mysql2',
    hint: 'MySQL 协议，默认端口 4000',
    vendor: 'PingCAP',
  },
  {
    key: 'oceanbase',
    label: 'OceanBase MySQL',
    short: 'OceanBase',
    family: 'mysql',
    tone: 'mysql',
    defaultPort: 2881,
    defaultUser: 'root@test',
    defaultDatabase: '',
    driver: 'mysql2',
    hint: 'MySQL 模式，默认端口 2881',
    vendor: '蚂蚁集团',
  },
  {
    key: 'gbase',
    label: 'GBase 8a',
    short: 'GBase',
    family: 'mysql',
    tone: 'mysql',
    defaultPort: 5258,
    defaultUser: 'gbase',
    defaultDatabase: '',
    driver: 'mysql2',
    hint: 'MySQL 协议，默认端口 5258',
    vendor: '南大通用',
  },
  {
    key: 'postgres',
    label: 'PostgreSQL',
    short: 'PostgreSQL',
    family: 'postgres',
    tone: 'pg',
    defaultPort: 5432,
    defaultUser: 'postgres',
    defaultDatabase: 'postgres',
    driver: 'pg',
    hint: '10 及以上',
    vendor: 'PostgreSQL',
  },
  {
    key: 'kingbase',
    label: 'KingbaseES',
    short: 'KingbaseES',
    family: 'postgres',
    tone: 'pg',
    defaultPort: 54321,
    defaultUser: 'system',
    defaultDatabase: 'test',
    driver: 'pg',
    hint: 'PG 兼容，默认端口 54321',
    vendor: '人大金仓',
  },
  {
    key: 'opengauss',
    label: 'openGauss',
    short: 'openGauss',
    family: 'postgres',
    tone: 'pg',
    defaultPort: 5432,
    defaultUser: 'gaussdb',
    defaultDatabase: 'postgres',
    driver: 'pg',
    hint: 'PG 兼容（openGauss 内核）',
    vendor: '华为 / 海量',
  },
  {
    key: 'highgo',
    label: '瀚高 HighGo',
    short: 'HighGo',
    family: 'postgres',
    tone: 'pg',
    defaultPort: 5866,
    defaultUser: 'highgo',
    defaultDatabase: 'highgo',
    driver: 'pg',
    hint: 'PG 兼容，默认端口 5866',
    vendor: '瀚高基础软件',
  },
  {
    key: 'uxdb',
    label: '优炫 UXDB',
    short: 'UXDB',
    family: 'postgres',
    tone: 'pg',
    defaultPort: 5432,
    defaultUser: 'uxdb',
    defaultDatabase: 'uxdb',
    driver: 'pg',
    hint: 'PG 兼容',
    vendor: '优炫软件',
  },
  {
    key: 'vastbase',
    label: 'Vastbase',
    short: 'Vastbase',
    family: 'postgres',
    tone: 'pg',
    defaultPort: 5432,
    defaultUser: 'vastbase',
    defaultDatabase: 'vastbase',
    driver: 'pg',
    hint: 'PG 兼容',
    vendor: '海量数据',
  },
  {
    key: 'ivorysql',
    label: 'IvorySQL',
    short: 'IvorySQL',
    family: 'postgres',
    tone: 'pg',
    defaultPort: 5432,
    defaultUser: 'postgres',
    defaultDatabase: 'postgres',
    driver: 'pg',
    hint: 'PG 兼容（兼容 Oracle 语法）',
    vendor: '瀚高基础软件',
  },
  {
    key: 'sqlite',
    label: 'SQLite',
    short: 'SQLite',
    family: 'sqlite',
    tone: 'lite',
    defaultPort: '',
    defaultUser: '',
    defaultDatabase: '',
    driver: 'node:sqlite',
    hint: '本地 .db 文件，Node 22.5+',
    vendor: 'SQLite',
  },
  {
    key: 'clickhouse',
    label: 'ClickHouse',
    short: 'ClickHouse',
    family: 'clickhouse',
    tone: 'ch',
    defaultPort: 8123,
    defaultUser: 'default',
    defaultDatabase: 'default',
    driver: 'fetch',
    hint: 'HTTP 接口，默认端口 8123',
    vendor: 'ClickHouse Inc.',
  },
  {
    key: 'redis',
    label: 'Redis',
    short: 'Redis',
    family: 'redis',
    tone: 'redis',
    defaultPort: 6379,
    defaultUser: '',
    defaultDatabase: '0',
    driver: 'net',
    hint: '单节点，RESP 协议，默认端口 6379',
    vendor: 'Redis / Valkey',
  },
  {
    key: 'oracle',
    label: 'Oracle',
    short: 'Oracle',
    family: 'oracle',
    tone: 'oracle',
    defaultPort: 1521,
    defaultUser: 'system',
    defaultDatabase: 'ORCL',
    driver: 'oracledb',
    hint: '11g 及以上，thin 模式免客户端',
    vendor: 'Oracle',
  },
  {
    key: 'oceanbase-oracle',
    label: 'OceanBase Oracle',
    short: 'OB Oracle',
    family: 'oracle',
    tone: 'oracle',
    defaultPort: 2883,
    defaultUser: 'sys@orcl',
    defaultDatabase: 'ORCL',
    driver: 'oracledb',
    hint: 'Oracle 租户，默认端口 2883',
    vendor: '蚂蚁集团',
  },
  {
    key: 'sqlserver',
    label: 'SQL Server',
    short: 'SQL Server',
    family: 'sqlserver',
    tone: 'mssql',
    defaultPort: 1433,
    defaultUser: 'sa',
    defaultDatabase: 'master',
    driver: 'mssql',
    hint: '2012 及以上',
    vendor: 'Microsoft',
  },
  {
    key: 'dm',
    label: '达梦 DM8',
    short: 'DM8',
    family: 'dm',
    tone: 'dm',
    defaultPort: 5236,
    defaultUser: 'SYSDBA',
    defaultDatabase: 'DAMENG',
    driver: 'dmdb',
    hint: 'DM8，默认端口 5236',
    vendor: '达梦数据',
  },
  {
    key: 'mongodb',
    label: 'MongoDB',
    short: 'MongoDB',
    family: 'mongodb',
    tone: 'mongo',
    defaultPort: 27017,
    defaultUser: '',
    defaultDatabase: 'admin',
    driver: 'mongodb',
    hint: '4.4 及以上，副本集/单节点',
    vendor: 'MongoDB',
  },
  {
    key: 'db2',
    label: 'IBM Db2',
    short: 'Db2',
    family: 'db2',
    tone: 'db2',
    defaultPort: 50000,
    defaultUser: 'db2admin',
    defaultDatabase: 'SAMPLE',
    driver: 'ibm_db',
    hint: 'LUW 11.5，需 ibm_db 驱动',
    vendor: 'IBM',
  },
  {
    key: 'halodb',
    label: 'HaloDB（海量）',
    short: 'HaloDB',
    family: 'postgres',
    tone: 'pg',
    defaultPort: 5432,
    defaultUser: 'halo',
    defaultDatabase: 'halo',
    driver: 'pg',
    hint: 'PG 兼容，默认端口 5432',
    vendor: '海量数据',
  },
  {
    key: 'redis-cluster',
    label: 'Redis Cluster',
    short: 'Redis 集群',
    family: 'redis',
    tone: 'redis',
    defaultPort: 6379,
    defaultUser: '',
    defaultDatabase: '0',
    driver: 'net',
    hint: '逐主节点采集，填任一节点即可',
    vendor: 'Redis / Valkey',
  },
]

/** 按 key 索引 */
const BY_KEY = new Map(ENGINES.map((engine) => [engine.key, engine]))

/**
 * 取类型元数据
 * @param {string=} key 类型 key
 * @returns {object} 元数据（未知类型回落到 MySQL）
 */
export function typeMeta(key) {
  return BY_KEY.get(key) ?? BY_KEY.get('mysql')
}

/**
 * 类型是否存在
 * @param {string} key 类型 key
 * @returns {boolean} 是否存在
 */
export function hasType(key) {
  return BY_KEY.has(key)
}

/**
 * 类型显示名
 * @param {string=} key 类型 key
 * @returns {string} 显示名
 */
export function typeLabel(key) {
  return typeMeta(key).label
}

/**
 * 该类型是否属于某个协议族
 * @param {string=} key 类型 key
 * @param {string} family 协议族
 * @returns {boolean} 是否
 */
export function isFamily(key, family) {
  return typeMeta(key).family === family
}

/**
 * 类型所属协议族
 * @param {string=} key 类型 key
 * @returns {string} family
 */
export function familyOf(key) {
  return typeMeta(key).family
}

/**
 * 表单默认值
 * @param {string=} key 类型 key
 * @returns {{host: string, port: number|string, user: string, database: string}} 默认值
 */
export function typeDefaults(key) {
  const meta = typeMeta(key)

  return {
    host: meta.family === 'sqlite' ? '' : '127.0.0.1',
    port: meta.defaultPort,
    user: meta.defaultUser,
    database: meta.defaultDatabase,
  }
}

/**
 * 连接描述：主机:端口 / 文件
 * @param {object} source 数据源
 * @returns {string} 描述
 */
export function endpointOf(source) {
  if (typeMeta(source?.type).family === 'sqlite') return source?.file || source?.database || '—'
  if (typeMeta(source?.type).family === 'redis') return `${source?.host || '127.0.0.1'}:${source?.port || 6379}/${source?.database || 0}`

  return `${source?.host || '127.0.0.1'}${source?.port ? `:${source.port}` : ''}`
}