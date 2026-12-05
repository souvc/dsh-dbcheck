/**
 * 采集器注册表：类型 → 「怎么连、怎么采、用什么规则、演示数据是哪个」。
 *
 * 这里只有一张表。新增数据库时：
 *   1. lib/types.js 加一条元数据（label / family / 默认端口）
 *   2. 若 family 已存在，什么都不用改；若要用新协议，写一个 lib/collect/xxx.js
 *   3. lib/rules/xxx.js 写规则，然后在本文件补一条 ADAPTERS
 *   4. lib/demo.js 补演示上下文（可选，但规则库的默认等级依赖它）
 * index.js / engine.js / 面板都不需要再加分支。
 */
import { ENGINES, typeMeta } from '../types.js'
import { collectMysql, testMysql } from './mysql.js'
import { collectPostgres, testPostgres } from './postgres.js'
import { collectSqlite, testSqlite } from './sqlite.js'
import { collectClickhouse, testClickhouse } from './clickhouse.js'
import { collectRedis, collectRedisCluster, testRedis } from './redis.js'
import { collectOracle, testOracle } from './oracle.js'
import { collectSqlserver, testSqlserver } from './sqlserver.js'
import { collectMongodb, testMongodb } from './mongodb.js'
import { collectDm, testDm } from './dm.js'
import { collectDb2, testDb2 } from './db2.js'
import { MYSQL_RULES } from '../rules/mysql.js'
import { POSTGRES_RULES } from '../rules/postgres.js'
import { SQLITE_RULES } from '../rules/sqlite.js'
import { CLICKHOUSE_RULES } from '../rules/clickhouse.js'
import { REDIS_RULES } from '../rules/redis.js'
import { ORACLE_RULES } from '../rules/oracle.js'
import { SQLSERVER_RULES } from '../rules/sqlserver.js'
import { MONGODB_RULES } from '../rules/mongodb.js'
import { DM_RULES } from '../rules/dm.js'
import { DB2_RULES } from '../rules/db2.js'
import { buildSections } from '../sections.js'

/**
 * 按「协议族」注册采集器与规则。
 * family 相同的库共用一套采集代码与一套规则，差异只在 types.js 的默认值与文案里。
 * rule 库也按 family 维护，避免同一套规则在 5 个 MySQL 系类型下重复出现。
 */
export const FAMILIES = {
  mysql: { label: 'MySQL 协议族', tone: 'mysql', demo: 'demo-mysql', collect: collectMysql, test: testMysql, rules: MYSQL_RULES },
  postgres: { label: 'PostgreSQL 协议族', tone: 'pg', demo: 'demo-postgres', collect: collectPostgres, test: testPostgres, rules: POSTGRES_RULES },
  sqlite: { label: 'SQLite', tone: 'lite', demo: 'demo-sqlite', collect: collectSqlite, test: testSqlite, rules: SQLITE_RULES },
  clickhouse: { label: 'ClickHouse', tone: 'ch', demo: 'demo-clickhouse', collect: collectClickhouse, test: testClickhouse, rules: CLICKHOUSE_RULES },
  redis: { label: 'Redis', tone: 'redis', demo: 'demo-redis', collect: collectRedis, test: testRedis, rules: REDIS_RULES },
  oracle: { label: 'Oracle', tone: 'oracle', demo: 'demo-oracle', collect: collectOracle, test: testOracle, rules: ORACLE_RULES },
  sqlserver: { label: 'SQL Server', tone: 'mssql', demo: 'demo-sqlserver', collect: collectSqlserver, test: testSqlserver, rules: SQLSERVER_RULES },
  mongodb: { label: 'MongoDB', tone: 'mongo', demo: 'demo-mongodb', collect: collectMongodb, test: testMongodb, rules: MONGODB_RULES },
  dm: { label: '达梦 DM8', tone: 'dm', demo: 'demo-dm', collect: collectDm, test: testDm, rules: DM_RULES },
  db2: { label: 'IBM Db2', tone: 'db2', demo: 'demo-db2', collect: collectDb2, test: testDb2, rules: DB2_RULES },
}

/** 兼容旧名字 */
export const FAMILY_ADAPTERS = FAMILIES

/**
 * 类型所属协议族
 * @param {string=} type 类型
 * @returns {string} family
 */
export function familyOf(type) {
  return typeMeta(type).family
}

/**
 * 取某类型的适配器
 * @param {string=} type 类型
 * @returns {{collect: Function, test: Function, rules: Array<object>, label: string, demo: string}} 适配器
 */
export function adapterOf(type) {
  return FAMILIES[familyOf(type)] ?? FAMILIES.mysql
}

/**
 * 采集器
 * @param {string=} type 类型
 * @returns {Function} collect(source)
 */
export function collectOf(type) {
  if (type === 'redis-cluster') return collectRedisCluster

  return adapterOf(type).collect
}

/**
 * 连接测试
 * @param {string=} type 类型
 * @returns {Function} test(source)
 */
export function testOf(type) {
  return adapterOf(type).test
}

/**
 * 规则集
 * @param {string=} type 类型
 * @returns {Array<object>} 规则
 */
export function rulesOfType(type) {
  return adapterOf(type).rules
}

/**
 * 演示上下文键
 * @param {string=} type 类型
 * @returns {string} 演示键
 */
export function demoKeyOf(type) {
  return adapterOf(type).demo ?? 'demo-mysql'
}

/**
 * 规则库分组（面板规则页的切换项）
 * @returns {Array<{key: string, label: string, ruleCount: number}>} 分组
 */
export function ruleGroups() {
  return Object.entries(FAMILIES).map(([key, family]) => ({ key, label: family.label, ruleCount: family.rules.length }))
}

/**
 * 采集明细
 * @param {string=} type 类型
 * @param {object} ctx 上下文
 * @returns {{metrics: Array<object>, sections: Array<object>}} 明细
 */
export function sectionsOf(type, ctx) {
  return buildSections(familyOf(type), ctx)
}

/**
 * 类型清单（给面板与 /api/meta 用）
 * @returns {Array<object>} 精简元数据
 */
export function engineList() {
  return ENGINES.map((engine) => ({
    key: engine.key,
    label: engine.label,
    short: engine.short,
    family: engine.family,
    tone: engine.tone,
    defaultPort: engine.defaultPort,
    defaultUser: engine.defaultUser,
    defaultDatabase: engine.defaultDatabase,
    driver: engine.driver,
    hint: engine.hint,
    vendor: engine.vendor,
    ruleCount: (FAMILY_ADAPTERS[engine.family]?.rules ?? []).length,
  }))
}

/**
 * 按协议族分组（面板下拉分组用）
 * @returns {Array<{family: string, label: string, engines: Array<object>}>} 分组
 */
export function engineGroups() {
  const labels = {
    mysql: 'MySQL 协议族',
    postgres: 'PostgreSQL 协议族',
    sqlite: '本地文件',
    clickhouse: '列式分析库',
    redis: '键值缓存',
    oracle: 'Oracle 协议族',
    sqlserver: 'SQL Server',
    mongodb: '文档数据库',
    dm: '国产数据库',
    db2: 'IBM Db2',
  }
  const map = new Map()

  for (const engine of engineList()) {
    if (!map.has(engine.family)) map.set(engine.family, { family: engine.family, label: labels[engine.family] ?? engine.family, engines: [] })
    map.get(engine.family).engines.push(engine)
  }

  return [...map.values()]
}