/**
 * SQLite 巡检规则。
 * 上下文来自 lib/collect/sqlite.js：PRAGMA 结果、tables、indexes、integrity。
 */
import { bytes, num, pct, round } from '../util.js'

export const SQLITE_RULES = [
  {
    id: 'SQLITE-INTEGRITY-01',
    dimension: 'availability',
    title: '完整性检查未通过',
    evaluate(ctx) {
      const result = String(ctx.integrity ?? 'ok')

      if (result.toLowerCase() === 'ok') return null

      return {
        severity: 'high',
        detail: 'PRAGMA integrity_check 返回异常，数据库文件可能存在页损坏或索引不一致，继续写入有扩大损坏的风险。',
        evidence: result.slice(0, 300),
        recommendation: '立即冷备份数据库文件，再尝试 VACUUM INTO 导出一份干净副本；确认损坏范围后再决定恢复策略。',
        fixSql: 'PRAGMA integrity_check;\nVACUUM INTO \'recovered.db\';',
      }
    },
  },
  {
    id: 'SQLITE-WAL-01',
    dimension: 'performance',
    title: '未使用 WAL 日志模式',
    evaluate(ctx) {
      const mode = String(ctx.journalMode ?? '').toLowerCase()

      if (!mode || mode === 'wal' || mode === 'memory') return null

      return {
        severity: 'low',
        detail: `journal_mode=${mode}，读写会互相阻塞；WAL 模式下读不阻塞写，写不阻塞读，并发明显更好。`,
        evidence: `journal_mode=${mode}`,
        recommendation: '切换 WAL 并设置合理的 synchronous 与 busy_timeout；注意 WAL 文件需要和主库一起备份。',
        fixSql: 'PRAGMA journal_mode = WAL;\nPRAGMA synchronous = NORMAL;\nPRAGMA busy_timeout = 5000;',
      }
    },
  },
  {
    id: 'SQLITE-FK-01',
    dimension: 'config',
    title: '外键约束未开启',
    evaluate(ctx) {
      if (num(ctx.foreignKeys) === 1) return null

      return {
        severity: 'low',
        detail: 'foreign_keys=0，外键定义形同注释，孤儿数据不会被拦下（SQLite 默认关闭，需要每个连接显式开启）。',
        evidence: 'PRAGMA foreign_keys=0',
        recommendation: '在应用建立连接后执行 PRAGMA foreign_keys=ON，并检查存量数据是否存在孤儿记录。',
        fixSql: 'PRAGMA foreign_keys = ON;',
      }
    },
  },
  {
    id: 'SQLITE-FRAG-01',
    dimension: 'capacity',
    title: '空闲页过多',
    evaluate(ctx) {
      const total = num(ctx.pageCount)
      const free = num(ctx.freelistCount)

      if (!total || !free) return null

      const ratio = pct(free, total)
      const wasted = free * num(ctx.pageSize)

      if (ratio < 15 || wasted < 100 * 1024 ** 2) return null

      return {
        severity: ratio > 30 ? 'medium' : 'low',
        detail: `空闲页 ${free}/${total}（${round(ratio)}%），约 ${bytes(wasted)} 空间未回收，多由大量 DELETE 造成。`,
        evidence: `freelist_count=${free}，page_count=${total}，page_size=${ctx.pageSize}`,
        recommendation: '低峰执行 VACUUM（会短暂锁库）；空间敏感场景可用 VACUUM INTO 生成新文件再切换。',
        fixSql: 'VACUUM;',
      }
    },
  },
  {
    id: 'SQLITE-IDX-01',
    dimension: 'performance',
    title: '大表没有索引',
    evaluate(ctx) {
      const list = (ctx.tables ?? []).filter((table) => num(table.rows) > 10000 && num(table.indexCount) === 0)

      if (!list.length) return null

      const worst = list.sort((left, right) => num(right.rows) - num(left.rows))[0]

      return {
        severity: 'medium',
        detail: `${list.length} 张超过 1 万行的表没有任何索引，按条件查询只能全表扫描。`,
        evidence: list.slice(0, 5).map((table) => `${table.name}（${num(table.rows).toLocaleString('en-US')} 行）`).join('、'),
        recommendation: '按实际 WHERE / ORDER BY 列建索引；注意 SQLite 单查询只用一个索引，联合索引的列顺序要贴合过滤条件。',
        fixSql: `CREATE INDEX idx_${worst.name}_created_at ON "${worst.name}" (created_at);`,
      }
    },
  },
  {
    id: 'SQLITE-PK-01',
    dimension: 'config',
    title: '存在无主键的表',
    evaluate(ctx) {
      const list = (ctx.tables ?? []).filter((table) => table.hasPk === false)

      if (!list.length) return null

      return {
        severity: 'low',
        detail: `${list.length} 张表没有显式主键，只能依赖隐藏 rowid，同步/去重/分页都不稳定。`,
        evidence: list.slice(0, 6).map((table) => table.name).join('、'),
        recommendation: '建表时使用 INTEGER PRIMARY KEY 或业务唯一键；存量表可通过新建表 + 数据迁移补齐。',
        fixSql: `-- 例：重建表时补主键\nCREATE TABLE "${list[0].name}_new" (id INTEGER PRIMARY KEY, ...);`,
      }
    },
  },
  {
    id: 'SQLITE-SYNC-01',
    dimension: 'availability',
    title: 'synchronous 设置为 OFF',
    evaluate(ctx) {
      const value = String(ctx.synchronous ?? '').toLowerCase()

      if (value !== '0' && value !== 'off') return null

      return {
        severity: 'medium',
        detail: 'synchronous=OFF 时 SQLite 不等待落盘就返回，系统崩溃或断电可能造成数据库损坏。',
        evidence: 'PRAGMA synchronous=0',
        recommendation: 'WAL 模式下用 NORMAL 即可兼顾性能与安全，只有可重建的缓存库才考虑 OFF。',
        fixSql: 'PRAGMA synchronous = NORMAL;',
      }
    },
  },
]

export default SQLITE_RULES