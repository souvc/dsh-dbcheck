/**
 * SQLite 采集器：只读打开数据库文件，跑 PRAGMA 与 sqlite_master 查询。
 * 依赖 Node 内置 node:sqlite（Node 22.5+），不引第三方驱动。
 */
import { statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { reportLog, reportStep } from '../progress.js'

const require = createRequire(import.meta.url)

/**
 * 加载 node:sqlite（不同 Node 版本可能带实验标记）
 * @returns {object} node:sqlite 模块
 */
function driver() {
  try {
    return require('node:sqlite')
  } catch {
    throw new Error('当前运行时没有 node:sqlite（需要 Node 22.5+），暂时无法巡检 SQLite 文件')
  }
}

/**
 * 查询单行
 * @param {object} db 数据库
 * @param {string} sql SQL
 * @returns {object|undefined} 行
 */
function get(db, sql) {
  try {
    return db.prepare(sql).get()
  } catch {
    return undefined
  }
}

/**
 * 给表名加引号
 * @param {string} name 表名
 * @returns {string} 安全标识符
 */
function quote(name) {
  return `"${String(name).replace(/"/g, '""')}"`
}

/**
 * 采集 SQLite
 * @param {object} source 数据源（file 为数据库文件绝对路径）
 * @returns {Promise<object>} 上下文
 */
export async function collectSqlite(source) {
  const { DatabaseSync } = driver()
  const warnings = []
  const startedAt = Date.now()
  const file = source.file

  if (!file) throw new Error('SQLite 数据源需要填写数据库文件路径')

  const stat = statSync(file)
  reportStep('检查数据库文件')
  let db

  try {
    db = new DatabaseSync(file, { readOnly: true })
  } catch (error) {
    warnings.push(`只读打开失败（${error.message}），改为普通方式打开`)
    reportLog('warn', '只读打开失败，已回退普通打开', error.message)
    db = new DatabaseSync(file)
  }

  try {
    reportStep('完整性检查')
    const integrity = String(get(db, 'PRAGMA quick_check')?.quick_check ?? 'ok')
    reportStep('读取页与日志配置')
    const journal = get(db, 'PRAGMA journal_mode')
    const pageSize = Number(get(db, 'PRAGMA page_size')?.page_size) || 0
    const pageCount = Number(get(db, 'PRAGMA page_count')?.page_count) || 0
    const freelist = Number(get(db, 'PRAGMA freelist_count')?.freelist_count) || 0
    const foreignKeys = Number(get(db, 'PRAGMA foreign_keys')?.foreign_keys) || 0
    const synchronous = get(db, 'PRAGMA synchronous')?.synchronous
    const encoding = get(db, 'PRAGMA encoding')?.encoding
    const userVersion = Number(get(db, 'PRAGMA user_version')?.user_version) || 0

    reportStep('统计表与行数')
    const tableRows = db
      .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()

    const tables = []

    for (const row of tableRows) {
      let rows = 0

      try {
        rows = Number(get(db, `SELECT COUNT(*) AS c FROM ${quote(row.name)}`)?.c) || 0
      } catch {
        // 视图或损坏表，忽略
      }

      let indexCount = 0

      try {
        indexCount = Number(db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'index' AND tbl_name = ?").get(row.name)?.c) || 0
      } catch {
        indexCount = 0
      }

      let hasPk = false

      try {
        const columns = db.prepare(`PRAGMA table_info(${quote(row.name)})`).all()

        hasPk = columns.some((column) => Number(column.pk) > 0)
      } catch {
        hasPk = /PRIMARY\s+KEY/i.test(String(row.sql ?? ''))
      }

      tables.push({ name: row.name, rows, indexCount, hasPk })
    }

    reportStep('统计索引')
    const indexCount = Number(get(db, "SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'")?.c) || 0

    return {
      type: 'sqlite',
      label: source.name,
      file,
      host: file,
      port: '',
      database: file.split(/[\\/]/).pop(),
      version: `SQLite ${get(db, 'SELECT sqlite_version() AS v')?.v ?? ''}`.trim(),
      fileBytes: stat.size,
      pageSize,
      pageCount,
      freelistCount: freelist,
      journalMode: journal?.journal_mode,
      synchronous,
      foreignKeys,
      encoding,
      userVersion,
      integrity,
      tables,
      tableCount: tables.length,
      indexCount,
      collectMs: Date.now() - startedAt,
      warnings,
    }
  } finally {
    try {
      db.close()
    } catch {
      // 忽略关闭异常
    }
  }
}

/**
 * 测试连接（打开文件并读一次 schema）
 * @param {object} source 数据源
 * @returns {Promise<{ok: boolean, version?: string, latencyMs: number, message: string}>} 结果
 */
export async function testSqlite(source) {
  const { DatabaseSync } = driver()
  const startedAt = Date.now()

  if (!source.file) throw new Error('SQLite 数据源需要填写数据库文件路径')

  const db = new DatabaseSync(source.file, { readOnly: true })

  try {
    const version = db.prepare('SELECT sqlite_version() AS v').get()?.v

    return { ok: true, version: `SQLite ${version}`, latencyMs: Date.now() - startedAt, message: '连接成功' }
  } finally {
    try {
      db.close()
    } catch {
      // ignore
    }
  }
}

export default { collectSqlite, testSqlite }