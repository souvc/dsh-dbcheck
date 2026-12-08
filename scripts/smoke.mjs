/**
 * 引擎自检：用演示数据与一个真实的临时 SQLite 文件跑通「采集 → 规则 → 评分 → 报告」。
 * 用法：node scripts/smoke.mjs
 */
import { mkdirSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { DEMO_SOURCES, demoContext } from '../lib/demo.js'
import { gradeOf, runInspection, scoreDimensions, toHtml, toMarkdown } from '../lib/engine.js'
import { collectSqlite } from '../lib/collect/sqlite.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const previewDir = join(root, '.preview')

let failed = 0

/**
 * 断言
 * @param {boolean} condition 条件
 * @param {string} message 说明
 */
function ok(condition, message) {
  if (condition) {
    console.log(`  ✓ ${message}`)
    return
  }

  failed += 1
  console.error(`  ✗ ${message}`)
}

/**
 * 跑一次演示巡检
 * @param {string} key 演示键
 * @returns {object} 结果
 */
function runDemo(key) {
  const source = DEMO_SOURCES.find((item) => item.id === key)

  return runInspection({ type: source.type, ctx: demoContext(key), source })
}

console.log('演示数据 · MySQL')
{
  const result = runDemo('demo-mysql')

  ok(result.dimensions.length === 5, '五个维度齐全')
  ok(result.score > 0 && result.score < 100, `评分在合理区间（${result.score}）`)
  ok(result.findings.length >= 8, `命中足够多的风险项（${result.findings.length}）`)
  ok(result.findings.some((item) => item.severity === 'high'), '存在高危项')
  ok(result.findings.every((item) => item.detail && item.recommendation), '每条风险都有现象与建议')
  ok(result.findings.some((item) => item.title.includes('自增')), '自增接近上限被识别')
  ok(result.findings.some((item) => item.title.includes('空密码')), '空密码账号被识别')
  ok(result.findings.some((item) => item.title.includes('双一')), '双一配置被识别')
  ok(result.metrics.length === 6, '关键指标 6 个')
  ok(result.metrics.some((item) => item.label === '磁盘剩余'), '磁盘剩余指标卡出现')
  ok(result.sections.some((item) => item.key === 'disk'), '磁盘与日志占用章节出现')
  ok(result.sections.length >= 7, '采集章节齐全')

  const markdown = toMarkdown(result)
  const html = toHtml(result)

  ok(markdown.includes('健康评分') && markdown.includes('风险清单'), 'Markdown 报告结构完整')
  ok(markdown.includes('```sql'), 'Markdown 带修复 SQL 代码块')
  ok(html.startsWith('<!doctype html>') && html.includes(result.name), 'HTML 报告是完整文档')
  ok(!html.includes('<script'), 'HTML 报告不含脚本')
}

console.log('演示数据 · PostgreSQL')
{
  const result = runDemo('demo-postgres')

  ok(result.findings.length >= 5, `命中风险项（${result.findings.length}）`)
  ok(result.findings.some((item) => item.title.includes('归档')), '未开归档被识别')
  ok(result.findings.some((item) => item.title.includes('膨胀')), '表膨胀被识别')
  ok(result.metrics.some((item) => item.label === '磁盘剩余'), '磁盘剩余指标卡出现')
  ok(result.sections.some((item) => item.key === 'disk'), '磁盘与 WAL 占用章节出现')
  ok(result.score > 0 && result.score < 100, `评分（${result.score} / ${result.gradeLabel}）`)
}

console.log('演示数据 · SQLite')
{
  const result = runDemo('demo-sqlite')

  ok(result.findings.length >= 3, `命中风险项（${result.findings.length}）`)
  ok(result.findings.some((item) => item.title.includes('索引')), '无索引大表被识别')
  ok(result.sections.length === 2, 'SQLite 采集章节')
}

console.log('演示数据 · ClickHouse')
{
  const result = runDemo('demo-clickhouse')

  ok(result.findings.length >= 8, `命中风险项（${result.findings.length}）`)
  ok(result.findings.some((item) => item.ruleId === 'CH-REPL-01'), '副本延迟被识别')
  ok(result.findings.some((item) => item.ruleId === 'CH-PART-01'), '分区过多被识别')
  ok(result.findings.some((item) => item.ruleId === 'CH-DISK-01'), '磁盘余量被识别')
  ok(result.sections.length === 5, 'ClickHouse 采集章节')
  ok(toMarkdown(result).includes('ClickHouse'), 'Markdown 报告带类型名')
}

console.log('演示数据 · Redis')
{
  const result = runDemo('demo-redis')

  ok(result.findings.length >= 8, `命中风险项（${result.findings.length}）`)
  ok(result.findings.some((item) => item.ruleId === 'RD-MEM-01'), '内存打满被识别')
  ok(result.findings.some((item) => item.ruleId === 'RD-SEC-01'), '未授权暴露被识别')
  ok(result.findings.some((item) => item.ruleId === 'RD-EVICT-01'), '键淘汰被识别')
  ok(result.sections.length === 5, 'Redis 采集章节')
}

console.log('演示数据 · 全部类型')
{
  const types = new Set(DEMO_SOURCES.map((item) => item.type))

  ok(types.size === 23, `覆盖 23 种类型（${types.size}）`)

  for (const source of DEMO_SOURCES) {
    const result = runDemo(source.id)

    ok(result.type === source.type, `${source.type} 演示可跑（${result.score} 分 / ${result.findings.length} 条）`)
    ok(result.findings.length > 0, `${source.type} 有风险项`)
    ok(result.sections.length > 0, `${source.type} 有采集章节`)
    ok(toMarkdown(result).includes(source.name.replace('演示 · ', '')), `${source.type} 报告用演示实例名`)
  }

  const tidb = runDemo('demo-tidb')
  const kingbase = runDemo('demo-kingbase')

  ok(!tidb.findings.some((item) => item.ruleId === 'MYSQL-BUF-01'), 'TiDB 演示跳过 InnoDB 规则')
  ok(!kingbase.findings.some((item) => item.ruleId === 'PG-EOL-01'), 'KingbaseES 演示不套用社区 EOL')
}

console.log('磁盘余量规则')
{
  const base = demoContext('demo-mysql')

  const lowDisk = runInspection({
    type: 'mysql',
    ctx: { ...base, volumes: { ...base.volumes, freePct: 6, freeBytes: 30 * 1024 ** 3 } },
    source: { id: 'low', name: '低磁盘', type: 'mysql' },
  })

  ok(lowDisk.findings.some((item) => item.ruleId === 'MYSQL-DISK-01' && item.severity === 'high'), '磁盘余量 6% 触发高危')

  const remote = runInspection({
    type: 'mysql',
    ctx: { ...base, volumes: { ...base.volumes, statfs: false, freePct: null } },
    source: { id: 'remote', name: '远程库', type: 'mysql' },
  })

  ok(!remote.findings.some((item) => item.ruleId === 'MYSQL-DISK-01'), '远程库未采集到文件系统容量时不误报')

  const bigBinlog = runInspection({
    type: 'mysql',
    ctx: { ...base, binlogBytes: 140 * 1024 ** 3 },
    source: { id: 'bigbinlog', name: 'binlog 膨胀', type: 'mysql' },
  })

  ok(bigBinlog.findings.some((item) => item.ruleId === 'MYSQL-DISK-02'), 'binlog 超过数据量触发容量风险')

  const pgBase = demoContext('demo-postgres')
  const pgLow = runInspection({
    type: 'postgres',
    ctx: { ...pgBase, volumes: { ...pgBase.volumes, freePct: 12 } },
    source: { id: 'pglow', name: '低磁盘', type: 'postgres' },
  })

  ok(pgLow.findings.some((item) => item.ruleId === 'PG-DISK-01' && item.severity === 'medium'), 'PG 磁盘余量 12% 触发中危')
}

console.log('MySQL 协议族产品分支')
{
  const mysql = runDemo('demo-mysql')
  const tidbCtx = { ...demoContext('demo-mysql'), type: 'tidb', product: 'tidb' }
  const tidb = runInspection({ type: 'tidb', ctx: tidbCtx, source: { id: 'tidb', name: 'TiDB 演示', type: 'tidb' } })

  ok(mysql.findings.some((item) => item.ruleId === 'MYSQL-BUF-01'), 'MySQL 会检查 InnoDB 缓冲池')
  ok(!tidb.findings.some((item) => item.ruleId === 'MYSQL-BUF-01'), 'TiDB 跳过 InnoDB 缓冲池规则')
  ok(!tidb.findings.some((item) => item.ruleId === 'MYSQL-BINLOG-01'), 'TiDB 跳过 binlog 规则')
  ok(tidb.findings.some((item) => item.ruleId === 'MYSQL-PK-01'), 'TiDB 仍检查无主键表')
  ok(tidb.type === 'tidb', '结果保留具体类型')
}

console.log('评分模型')
{
  const clean = scoreDimensions([])
  const graded = gradeOf(clean)

  ok(graded.score === 100 && graded.grade === 'healthy', '无问题 = 100 分 / 健康')

  const one = scoreDimensions([{ severity: 'high', dimension: 'security' }])
  const gradedOne = gradeOf(one)

  ok(gradedOne.score < 100 && gradedOne.score > 60, `单条高危不会把总分打到谷底（${gradedOne.score}）`)

  const many = scoreDimensions(Array.from({ length: 6 }, () => ({ severity: 'high', dimension: 'performance' })))
  const gradedMany = gradeOf(many)
  const perf = many.find((item) => item.key === 'performance')

  ok(perf.score < 35, `同维度多条高危把该维度压低（性能 ${perf.score}）`)
  ok(gradedMany.score < 90, `总分随之下降（${gradedMany.score} / ${gradedMany.gradeLabel}）`)
  ok(perf.counts.high === 6, '维度内高危计数正确')
}

console.log('真实 SQLite 采集')
{
  mkdirSync(previewDir, { recursive: true })

  const file = join(previewDir, 'smoke.db')

  rmSync(file, { force: true })

  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(file)

  db.exec(`
    CREATE TABLE event_log (id INTEGER, payload TEXT, created_at TEXT);
    CREATE TABLE counter (id INTEGER PRIMARY KEY, name TEXT);
    INSERT INTO event_log (id, payload, created_at) VALUES (1, 'a', '2026-01-01'), (2, 'b', '2026-01-02');
    INSERT INTO counter (name) VALUES ('x');
  `)
  db.close()

  const ctx = await collectSqlite({ name: 'smoke', file })
  const result = runInspection({ type: 'sqlite', ctx, source: { id: 'smoke', name: 'smoke' } })

  ok(ctx.integrity === 'ok', '完整性检查通过')
  ok(ctx.tableCount === 2, '读到 2 张表')
  ok(result.findings.some((item) => item.ruleId === 'SQLITE-PK-01'), '无主键表被识别')
  ok(result.findings.every((item) => item.ruleId.startsWith('SQLITE-')), '只跑 SQLite 规则')

  rmSync(file, { force: true })
}

if (failed) {
  console.error(`\n${failed} 项自检未通过`)
  process.exit(1)
}

console.log('\n全部自检通过')