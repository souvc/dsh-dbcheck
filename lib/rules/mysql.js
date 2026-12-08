/**
 * MySQL 巡检规则。
 * 每条规则读归一化上下文（params / status / sessions / tables / users…），
 * 命中时返回 { severity, detail, evidence, recommendation, fixSql }，不命中返回 null。
 * 只读巡检：fixSql 仅作为建议展示，插件不会自动执行。
 */
import { bytes, num, pct, round, truncate, parseVersion } from '../util.js'

/** 系统库，统计表规模时排除 */
const SYSTEM_SCHEMAS = ['mysql', 'information_schema', 'performance_schema', 'sys']

/**
 * 取全局参数
 * @param {object} ctx 上下文
 * @param {string} name 参数名
 * @returns {string|undefined} 值
 */
function param(ctx, name) {
  return ctx.params?.[name]
}

/**
 * 取全局状态
 * @param {object} ctx 上下文
 * @param {string} name 状态名
 * @returns {string|undefined} 值
 */
function status(ctx, name) {
  return ctx.status?.[name]
}

/** 业务表（排除系统库） */
function bizTables(ctx) {
  return (ctx.tables ?? []).filter((table) => !SYSTEM_SCHEMAS.includes(table.schema))
}

/** 版本号 */
function version(ctx) {
  return parseVersion(ctx.version)
}

export const MYSQL_RULES = [
  {
    id: 'MYSQL-CONN-01',
    dimension: 'performance',
    title: '连接数使用率偏高',
    evaluate(ctx) {
      const max = num(param(ctx, 'max_connections'), 151)
      const used = num(status(ctx, 'Max_used_connections'))

      if (!max || !used) return null

      const ratio = pct(used, max)

      if (ratio < 80) return null

      return {
        severity: ratio >= 90 ? 'high' : 'medium',
        detail: `历史最大连接数 ${used}/${max}，使用率 ${round(ratio)}%，${ratio >= 90 ? '已经贴近上限，高峰期很容易出现 Too many connections' : '建议提前预留余量'}。`,
        evidence: `Max_used_connections=${used}，max_connections=${max}`,
        recommendation: ratio >= 90
          ? '先确认是否存在连接泄漏（应用未归还连接、连接池配置过大），再按业务峰值上调 max_connections；同时关注内存，每连接约占用 256KB~1MB。'
          : '结合业务峰值评估后适度上调 max_connections，并把连接池上限压到数据库上限的 70% 以内。',
        fixSql: `-- 评估后按需调整（重启失效，建议同时写入 my.cnf）\nSET GLOBAL max_connections = ${Math.min(Math.max(max, Math.ceil(max * 1.5)), 5000)};`,
      }
    },
  },
  {
    id: 'MYSQL-CONN-02',
    dimension: 'availability',
    title: '当前连接占用过高',
    evaluate(ctx) {
      const max = num(param(ctx, 'max_connections'), 151)
      const connected = num(status(ctx, 'Threads_connected'))

      if (!max || !connected) return null

      const ratio = pct(connected, max)

      if (ratio < 70) return null

      return {
        severity: ratio >= 85 ? 'high' : 'medium',
        detail: `当前连接 ${connected}/${max}，占用 ${round(ratio)}%，剩余可用连接仅 ${Math.max(0, max - connected)} 个。`,
        evidence: `Threads_connected=${connected}，Threads_running=${status(ctx, 'Threads_running') ?? '—'}`,
        recommendation: '排查是否有空闲连接堆积（Sleep 会话过多）、应用连接池是否过大，必要时临时上调上限并清理长时间空闲会话。',
        fixSql: '-- 看谁占着连接（按用户/主机聚合）\nSELECT user, host, command, COUNT(*) AS cnt\nFROM information_schema.PROCESSLIST\nGROUP BY user, host, command\nORDER BY cnt DESC;',
      }
    },
  },
  {
    id: 'MYSQL-SLOWLOG-01',
    dimension: 'performance',
    title: '慢查询日志未开启',
    evaluate(ctx) {
      const value = String(param(ctx, 'slow_query_log') ?? '').toUpperCase()

      if (value !== 'OFF' && value !== '0') return null

      return {
        severity: 'medium',
        detail: '慢查询日志处于关闭状态，线上出现慢 SQL 时没有任何现场记录，性能问题只能靠猜。',
        evidence: 'slow_query_log=OFF',
        recommendation: '开启慢查询日志，阈值先设 1 秒，稳定后按业务调整；日志量大的实例建议只记录到表并定期清理。',
        fixSql: "SET GLOBAL slow_query_log = 'ON';\nSET GLOBAL long_query_time = 1;\nSET GLOBAL log_queries_not_using_indexes = 'OFF';",
      }
    },
  },
  {
    id: 'MYSQL-SLOWLOG-02',
    dimension: 'performance',
    title: '慢查询阈值过于宽松',
    evaluate(ctx) {
      const value = num(param(ctx, 'long_query_time'), 10)

      if (value <= 2) return null

      return {
        severity: value > 5 ? 'medium' : 'low',
        detail: `long_query_time = ${value} 秒，只有超过 ${value} 秒的语句才会被记录，大量 1~${value} 秒的可优化 SQL 会被漏掉。`,
        evidence: `long_query_time=${value}`,
        recommendation: '先把阈值降到 1 秒，结合 pt-query-digest 或 performance_schema 找出 Top SQL 后再逐条优化。',
        fixSql: 'SET GLOBAL long_query_time = 1;',
      }
    },
  },
  {
    id: 'MYSQL-SLOW-01',
    dimension: 'performance',
    title: '存在高耗时 SQL',
    evaluate(ctx) {
      const list = ctx.slowQueries ?? []

      if (!list.length) return null

      const worst = list[0]
      const avg = num(worst.avgMs)

      if (avg < 500) return null

      const totalMs = list.reduce((sum, item) => sum + num(item.totalMs), 0)

      return {
        severity: avg >= 3000 ? 'high' : 'medium',
        detail: `performance_schema 里最重的 SQL 平均耗时 ${round(avg)} ms（执行 ${num(worst.calls)} 次，累计 ${round(totalMs / 1000, 1)} 秒），是最值得先动手的一条。`,
        evidence: truncate(worst.sql, 260),
        recommendation: '拿 SQL 跑一次 EXPLAIN，确认是否走索引、是否回表过多、是否有隐式转换；必要时拆分查询或加联合索引。',
        fixSql: `-- 查看执行计划\nEXPLAIN ${truncate(worst.sql, 400)}`,
      }
    },
  },
  {
    id: 'MYSQL-LOCK-01',
    dimension: 'performance',
    title: '表锁等待比例过高',
    evaluate(ctx) {
      const immediate = num(status(ctx, 'Table_locks_immediate'))
      const waited = num(status(ctx, 'Table_locks_waited'))
      const total = immediate + waited

      if (!total || !waited) return null

      const ratio = pct(waited, total)

      if (ratio <= 5) return null

      return {
        severity: ratio > 15 ? 'high' : 'medium',
        detail: `表锁等待 ${waited} 次，占锁请求的 ${round(ratio, 2)}%，通常来自 MyISAM 表或 DDL 阻塞。`,
        evidence: `Table_locks_immediate=${immediate}，Table_locks_waited=${waited}`,
        recommendation: '把 MyISAM 表迁移到 InnoDB，DDL 放到低峰执行并使用 online DDL；长事务要及时提交。',
        fixSql: '-- 谁在等表锁\nSHOW OPEN TABLES WHERE In_use > 0;\nSELECT * FROM information_schema.INNODB_TRX ORDER BY trx_started;',
      }
    },
  },
  {
    id: 'MYSQL-LOCK-02',
    dimension: 'performance',
    title: '存在行锁等待',
    evaluate(ctx) {
      const waits = ctx.lockWaits ?? []

      if (!waits.length) return null

      const maxWait = Math.max(...waits.map((item) => num(item.waitSec)))

      return {
        severity: maxWait >= 10 ? 'high' : 'medium',
        detail: `检测到 ${waits.length} 条 InnoDB 行锁等待，最长已等 ${round(maxWait)} 秒，阻塞方通常是未提交的长事务。`,
        evidence: waits.slice(0, 3).map((item) => `#${item.waitingId} ← #${item.blockingId}（${truncate(item.sql, 80)}）`).join('\n'),
        recommendation: '先定位阻塞事务的业务来源，确认能否回滚或提交；高频冲突的业务建议缩短事务、按固定顺序更新同一条记录。',
        fixSql: `-- 阻塞链路\nSELECT r.trx_id AS waiting_trx, r.trx_mysql_thread_id AS waiting_thread,\n       b.trx_id AS blocking_trx, b.trx_mysql_thread_id AS blocking_thread\nFROM information_schema.INNODB_TRX r\nJOIN performance_schema.data_lock_waits w ON w.requesting_engine_transaction_id = r.trx_id\nJOIN information_schema.INNODB_TRX b ON b.trx_id = w.blocking_engine_transaction_id;\n-- 确认后终止阻塞会话：KILL ${num(waits[0].blockingId)};`,
      }
    },
  },
  {
    id: 'MYSQL-TRX-01',
    dimension: 'availability',
    title: '存在长事务',
    evaluate(ctx) {
      const list = ctx.longTransactions ?? []

      if (!list.length) return null

      const worst = Math.max(...list.map((item) => num(item.seconds)))

      return {
        severity: worst > 600 ? 'high' : 'medium',
        detail: `发现 ${list.length} 个运行超过 60 秒的事务，最长 ${round(worst)} 秒（TRX_ID=${list[0].trxId ?? '—'}），会长期持锁并阻碍 purge。`,
        evidence: list.slice(0, 3).map((item) => `TRX ${item.trxId ?? '—'}：${round(item.seconds)} 秒，${truncate(item.sql || '空闲未提交', 70)}`).join('\n'),
        recommendation: '查应用侧是否有忘记 commit 的会话、大批量更新是否拆分；长事务期间的 DDL 会被阻塞。',
        fixSql: '-- 长事务明细\nSELECT trx_id, trx_mysql_thread_id, trx_started,\n       TIMESTAMPDIFF(SECOND, trx_started, NOW()) AS sec, trx_query\nFROM information_schema.INNODB_TRX\nORDER BY trx_started;',
      }
    },
  },
  {
    id: 'MYSQL-DEADLOCK-01',
    dimension: 'availability',
    title: '最近发生过死锁',
    evaluate(ctx) {
      const text = String(ctx.deadlockText ?? '')

      if (!text.toUpperCase().includes('LATEST DETECTED DEADLOCK')) return null

      const matched = text.match(/(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/)

      return {
        severity: 'high',
        detail: `InnoDB 记录了最近一次死锁${matched ? `（${matched[1]}）` : ''}，被回滚的事务对业务表现为“莫名失败”。`,
        evidence: 'SHOW ENGINE INNODB STATUS → LATEST DETECTED DEADLOCK',
        recommendation: '按死锁日志里的两条 SQL 调整加锁顺序或缩小事务范围；必要时降低隔离级别到 RC，并给条件列补索引减少锁范围。',
        fixSql: '-- 查看最近一次死锁详情\nSHOW ENGINE INNODB STATUS\\G\n-- 8.0 可用：\nSELECT * FROM performance_schema.data_lock_waits;',
      }
    },
  },
  {
    id: 'MYSQL-BINLOG-01',
    dimension: 'availability',
    title: 'binlog 未开启',
    evaluate(ctx) {
      const value = String(param(ctx, 'log_bin') ?? '').toUpperCase()

      if (value !== 'OFF' && value !== '0') return null

      return {
        severity: 'high',
        detail: 'binlog 关闭，无法做时间点恢复（PITR），也无法搭建从库或接入 CDC；误删数据只能靠全量备份。',
        evidence: 'log_bin=OFF',
        recommendation: '在 my.cnf 中开启 log_bin 并设置唯一 server_id，重启后确认新 binlog 正常滚动；同时检查 expire_logs_days 防止磁盘打满。',
        fixSql: '-- my.cnf 示例（需重启）\n-- log_bin = /var/lib/mysql/mysql-bin\n-- server_id = 1\n-- binlog_format = ROW\n-- expire_logs_days = 7',
      }
    },
  },
  {
    id: 'MYSQL-DUR-01',
    dimension: 'availability',
    title: '持久化配置不是“双一”',
    evaluate(ctx) {
      const flush = num(param(ctx, 'innodb_flush_log_at_trx_commit'), 1)
      const sync = num(param(ctx, 'sync_binlog'), 1)
      const binlogOff = String(param(ctx, 'log_bin') ?? '').toUpperCase() === 'OFF'

      if (flush === 1 && (sync === 1 || binlogOff)) return null

      const parts = []

      if (flush !== 1) parts.push(`innodb_flush_log_at_trx_commit=${flush}`)
      if (sync !== 1 && !binlogOff) parts.push(`sync_binlog=${sync}`)

      return {
        severity: flush === 2 || sync === 0 ? 'high' : 'medium',
        detail: `${parts.join('，')}：崩溃或断电时可能丢失最近 1 秒甚至更多已提交事务，金融类业务不可接受。`,
        evidence: parts.join('；'),
        recommendation: '核心库统一设置 innodb_flush_log_at_trx_commit=1、sync_binlog=1；如果为压测临时调过，务必改回。',
        fixSql: 'SET GLOBAL innodb_flush_log_at_trx_commit = 1;\nSET GLOBAL sync_binlog = 1;',
      }
    },
  },
  {
    id: 'MYSQL-BUF-01',
    dimension: 'performance',
    title: 'InnoDB 缓冲池偏小',
    evaluate(ctx) {
      const pool = num(param(ctx, 'innodb_buffer_pool_size'))
      const dataBytes = num(ctx.dataBytes)

      if (!pool) return null

      const ratio = dataBytes ? pct(pool, dataBytes) : 100

      if (pool >= 1024 ** 3 && ratio >= 50) return null
      if (pool >= 512 * 1024 ** 2 && ratio >= 80) return null

      return {
        severity: ratio < 30 && dataBytes > 1024 ** 3 ? 'high' : 'medium',
        detail: `缓冲池 ${bytes(pool)}，业务数据约 ${bytes(dataBytes)}，覆盖率 ${round(ratio)}%，热数据放不进内存会持续读盘。`,
        evidence: `innodb_buffer_pool_size=${pool}，data+index=${dataBytes}`,
        recommendation: '在物理内存允许的前提下，把缓冲池调到“热数据大小”，一般建议为内存的 50%~70%；调整后观察命中率与磁盘 IO。',
        fixSql: `-- 示例：按 4GB 内存的 60% 估算，实际以服务器规格为准\nSET GLOBAL innodb_buffer_pool_size = ${Math.max(512 * 1024 ** 2, Math.ceil((dataBytes || 1024 ** 3) * 0.6))};`,
      }
    },
  },
  {
    id: 'MYSQL-TMP-01',
    dimension: 'performance',
    title: '临时表大量落盘',
    evaluate(ctx) {
      const disk = num(status(ctx, 'Created_tmp_disk_tables'))
      const total = num(status(ctx, 'Created_tmp_tables'))

      if (!total || total < 100) return null

      const ratio = pct(disk, total)

      if (ratio <= 25) return null

      return {
        severity: ratio > 50 ? 'high' : 'medium',
        detail: `临时表落盘比例 ${round(ratio)}%（${disk}/${total}），常见原因是排序/分组字段没索引、返回大字段或 tmp_table_size 太小。`,
        evidence: `Created_tmp_disk_tables=${disk}，Created_tmp_tables=${total}`,
        recommendation: '先优化 ORDER BY / GROUP BY 的索引与结果集大小，再评估 tmp_table_size 与 max_heap_table_size。',
        fixSql: 'SET GLOBAL tmp_table_size = 134217728;\nSET GLOBAL max_heap_table_size = 134217728;',
      }
    },
  },
  {
    id: 'MYSQL-PK-01',
    dimension: 'config',
    title: '存在无主键的表',
    evaluate(ctx) {
      const list = bizTables(ctx).filter((table) => table.hasPk === false)

      if (!list.length) return null

      return {
        severity: 'low',
        detail: `${list.length} 张业务表没有主键，InnoDB 会退化为隐藏 rowid，主从复制、在线 DDL 和基于行的恢复都会变慢。`,
        evidence: list.slice(0, 6).map((table) => `${table.schema}.${table.name}（${table.rows ?? 0} 行）`).join('、'),
        recommendation: '给无主键表补一个自增或业务唯一键作为主键，注意大表加主键要选低峰并评估锁表时间。',
        fixSql: '-- 先确认候选列唯一性\nSELECT COUNT(*) AS total, COUNT(DISTINCT id) AS uniq FROM your_table;',
      }
    },
  },
  {
    id: 'MYSQL-ENGINE-01',
    dimension: 'config',
    title: '存在非 InnoDB 表',
    evaluate(ctx) {
      const list = bizTables(ctx).filter((table) => table.engine && !/innodb/i.test(table.engine))

      if (!list.length) return null

      return {
        severity: 'medium',
        detail: `${list.length} 张表仍在使用 ${[...new Set(list.map((table) => table.engine))].join('/')} 引擎，没有事务、行锁和崩溃恢复能力。`,
        evidence: list.slice(0, 6).map((table) => `${table.schema}.${table.name}(${table.engine})`).join('、'),
        recommendation: '按业务影响排序迁移到 InnoDB：ALTER TABLE ... ENGINE=InnoDB，大表用 gh-ost / pt-online-schema-change。',
        fixSql: `ALTER TABLE \`${list[0].schema}\`.\`${list[0].name}\` ENGINE=InnoDB;`,
      }
    },
  },
  {
    id: 'MYSQL-CHARSET-01',
    dimension: 'config',
    title: '字符集不是 utf8mb4',
    evaluate(ctx) {
      const serverCharset = String(param(ctx, 'character_set_server') ?? '')
      const bad = bizTables(ctx).filter((table) => table.charset && !/utf8mb4/i.test(table.charset))

      if (!serverCharset || /^utf8mb4$/i.test(serverCharset)) {
        if (!bad.length) return null
      }

      return {
        severity: 'low',
        detail: `${/^utf8mb4$/i.test(serverCharset) ? '' : `服务端默认字符集 ${serverCharset}；`}${bad.length} 张业务表不是 utf8mb4，存 emoji 或生僻字会报错或被截断。`,
        evidence: bad.length ? bad.slice(0, 5).map((table) => `${table.schema}.${table.name}(${table.charset})`).join('、') : `character_set_server=${serverCharset}`,
        recommendation: '新库统一 utf8mb4 / utf8mb4_0900_ai_ci；存量表在低峰用 ALTER TABLE ... CONVERT TO CHARACTER SET utf8mb4 逐步转换。',
        fixSql: '-- my.cnf\n-- character-set-server = utf8mb4\n-- collation-server = utf8mb4_0900_ai_ci',
      }
    },
  },
  {
    id: 'MYSQL-FRAG-01',
    dimension: 'capacity',
    title: '表空间碎片较多',
    evaluate(ctx) {
      const list = bizTables(ctx)
        .filter((table) => num(table.freeBytes) > 256 * 1024 ** 2 && pct(num(table.freeBytes), num(table.dataBytes) + num(table.freeBytes)) > 30)
        .sort((left, right) => num(right.freeBytes) - num(left.freeBytes))

      if (!list.length) return null

      const total = list.reduce((sum, table) => sum + num(table.freeBytes), 0)

      return {
        severity: 'low',
        detail: `${list.length} 张表碎片合计约 ${bytes(total)} 空间可回收，典型原因是大量 DELETE 后未重建表。`,
        evidence: list.slice(0, 5).map((table) => `${table.schema}.${table.name} 空闲 ${bytes(table.freeBytes)}`).join('、'),
        recommendation: '用 OPTIMIZE TABLE 或 pt-online-schema-change 重建，安排在低峰；重建期间注意磁盘余量与主从延迟。',
        fixSql: `OPTIMIZE TABLE \`${list[0].schema}\`.\`${list[0].name}\`;`,
      }
    },
  },
  {
    id: 'MYSQL-BIGTABLE-01',
    dimension: 'capacity',
    title: '存在超大表',
    evaluate(ctx) {
      const list = bizTables(ctx)
        .filter((table) => num(table.dataBytes) + num(table.indexBytes) > 50 * 1024 ** 3 || num(table.rows) > 100_000_000)
        .sort((left, right) => num(right.dataBytes) - num(left.dataBytes))

      if (!list.length) return null

      const worst = list[0]

      return {
        severity: 'medium',
        detail: `最大表 ${worst.schema}.${worst.name} 约 ${bytes(num(worst.dataBytes) + num(worst.indexBytes))}、${num(worst.rows).toLocaleString('en-US')} 行；大表上的 DDL、备份和统计都会变慢。`,
        evidence: list.slice(0, 5).map((table) => `${table.schema}.${table.name} ${bytes(num(table.dataBytes) + num(table.indexBytes))}`).join('、'),
        recommendation: '按时间或业务维度做分区/归档，历史数据下沉到冷库；DDL 用 online schema change 工具。',
        fixSql: '-- 看表的索引与分区情况\nSHOW CREATE TABLE `' + worst.schema + '`.`' + worst.name + '`;',
      }
    },
  },
  {
    id: 'MYSQL-AUTOINC-01',
    dimension: 'capacity',
    title: '自增主键接近上限',
    evaluate(ctx) {
      const list = bizTables(ctx).filter((table) => num(table.autoIncPct) >= 80)

      if (!list.length) return null

      const worst = list.sort((left, right) => num(right.autoIncPct) - num(left.autoIncPct))[0]

      return {
        severity: num(worst.autoIncPct) >= 95 ? 'high' : 'medium',
        detail: `${worst.schema}.${worst.name} 的自增列已用掉 ${round(worst.autoIncPct)}%，接近 int 上限后写入会直接失败。`,
        evidence: `${worst.schema}.${worst.name}：auto_increment=${worst.autoIncrement ?? '—'}，列类型 ${worst.pkType ?? '—'}`,
        recommendation: '把自增主键改为 BIGINT UNSIGNED；大表改类型需要 online DDL，提前排期。',
        fixSql: `ALTER TABLE \`${worst.schema}\`.\`${worst.name}\` MODIFY \`${worst.pkColumn ?? 'id'}\` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT;`,
      }
    },
  },
  {
    id: 'MYSQL-USER-01',
    dimension: 'security',
    title: '存在空密码账号',
    evaluate(ctx) {
      const list = (ctx.users ?? []).filter((user) => user.hasPassword === false)

      if (!list.length) return null

      return {
        severity: 'high',
        detail: `${list.length} 个账号没有设置密码，任何能连到端口的人都可以直接登录。`,
        evidence: list.slice(0, 5).map((user) => `${user.user}@${user.host}`).join('、'),
        recommendation: '立即设置强密码；没有业务用途的账号直接删除。',
        fixSql: list.slice(0, 3).map((user) => `ALTER USER '${user.user}'@'${user.host}' IDENTIFIED BY '<强密码>';`).join('\n'),
      }
    },
  },
  {
    id: 'MYSQL-USER-02',
    dimension: 'security',
    title: 'root 允许任意主机登录',
    evaluate(ctx) {
      const list = (ctx.users ?? []).filter((user) => user.user === 'root' && (user.host === '%' || user.host === '0.0.0.0'))

      if (!list.length) return null

      return {
        severity: 'high',
        detail: "root@'%' 允许从任意主机以超级权限登录，一旦密码泄露等于整库失守。",
        evidence: list.map((user) => `${user.user}@${user.host}`).join('、'),
        recommendation: "限制 root 只能本机登录，业务使用最小权限账号；对外只暴露应用账号，并通过防火墙限制来源 IP。",
        fixSql: "CREATE USER 'app_rw'@'10.%' IDENTIFIED BY '<强密码>';\nGRANT SELECT, INSERT, UPDATE, DELETE ON app_db.* TO 'app_rw'@'10.%';\nDROP USER 'root'@'%';",
      }
    },
  },
  {
    id: 'MYSQL-USER-03',
    dimension: 'security',
    title: '高权限账号过多',
    evaluate(ctx) {
      const list = (ctx.users ?? []).filter((user) => user.superPriv || user.grantPriv)

      if (list.length <= 2) return null

      return {
        severity: list.length > 5 ? 'high' : 'medium',
        detail: `${list.length} 个账号拥有 SUPER 或 GRANT OPTION 权限，日常业务账号不应具备这类能力。`,
        evidence: list.slice(0, 6).map((user) => `${user.user}@${user.host}`).join('、'),
        recommendation: '按最小权限重建业务账号；运维账号单独管理并开启审计。',
        fixSql: "REVOKE SUPER, GRANT OPTION ON *.* FROM 'some_user'@'%';",
      }
    },
  },
  {
    id: 'MYSQL-AUTH-01',
    dimension: 'security',
    title: '未启用密码强度插件',
    evaluate(ctx) {
      const plugin = String(param(ctx, 'validate_password.plugin') ?? param(ctx, 'validate_password_policy') ?? '')

      if (plugin) return null

      const versionInfo = version(ctx)

      // 8.0 默认安装 validate_password 组件，但可能未启用；5.7 需要手工装插件
      return {
        severity: 'low',
        detail: '没有检测到 validate_password 密码强度策略，弱口令不会被拦下。',
        evidence: versionInfo.major >= 8 ? 'validate_password 组件未启用' : 'validate_password 插件未安装',
        recommendation: '安装并启用 validate_password，策略至少 MEDIUM；配合定期改密与登录失败锁定。',
        fixSql: versionInfo.major >= 8
          ? "INSTALL COMPONENT 'file://component_validate_password';\nSET GLOBAL validate_password.policy = 'MEDIUM';"
          : "INSTALL PLUGIN validate_password SONAME 'validate_password.so';\nSET GLOBAL validate_password_policy = 'MEDIUM';",
      }
    },
  },
  {
    id: 'MYSQL-SSL-01',
    dimension: 'security',
    title: '未启用 SSL 传输加密',
    evaluate(ctx) {
      const value = String(param(ctx, 'have_ssl') ?? '').toUpperCase()

      if (value === 'YES') return null
      if (!value) return null

      return {
        severity: 'low',
        detail: '数据库连接未启用 TLS，账号密码与查询结果在网络上明文传输，跨机房或云上访问风险明显。',
        evidence: `have_ssl=${value}`,
        recommendation: '生成证书并在 my.cnf 配置 ssl_ca/ssl_cert/ssl_key，应用侧强制 sslMode=REQUIRED。',
        fixSql: '-- my.cnf\n-- ssl_ca = /etc/mysql/certs/ca.pem\n-- ssl_cert = /etc/mysql/certs/server-cert.pem\n-- ssl_key = /etc/mysql/certs/server-key.pem',
      }
    },
  },
  {
    id: 'MYSQL-LOG-01',
    dimension: 'performance',
    title: '通用日志开启',
    evaluate(ctx) {
      const value = String(param(ctx, 'general_log') ?? '').toUpperCase()

      if (value !== 'ON' && value !== '1') return null

      return {
        severity: 'medium',
        detail: 'general_log 处于开启状态，每条语句都会写一次日志，高并发下会明显拖慢并快速吃掉磁盘。',
        evidence: 'general_log=ON',
        recommendation: '排查问题后关闭；需要长期审计请用审计插件并按策略落盘。',
        fixSql: 'SET GLOBAL general_log = OFF;',
      }
    },
  },
  {
    id: 'MYSQL-EOL-01',
    dimension: 'availability',
    title: '数据库版本已停止维护',
    evaluate(ctx) {
      const info = version(ctx)

      if (!info.major) return null
      if (info.major === 5) {
        return {
          severity: 'high',
          detail: `MySQL ${ctx.version} 已停止官方维护，不再有安全补丁，遇到 CVE 只能自行评估风险。`,
          evidence: `version=${ctx.version}`,
          recommendation: '制定升级路径：5.6/5.7 → 8.0（先做兼容性检查：保留字、GROUP BY、字符集、驱动版本）。',
          fixSql: '-- 升级前检查不兼容项\nmysqlcheck -u root -p --all-databases --check-upgrade;\n-- 8.0 可使用 mysqlsh 的 upgrade checker\n-- mysqlsh -- util check-for-server-upgrade root@localhost',
        }
      }

      if (info.major === 8 && info.minor === 0 && info.patch < 20) {
        return {
          severity: 'low',
          detail: `MySQL ${ctx.version} 版本较旧，8.0.20 之前的若干已知问题与性能改进都还没有。`,
          evidence: `version=${ctx.version}`,
          recommendation: '小版本升级风险低，建议排期升级到 8.0 最新小版本，升级前做备份与回归。',
        }
      }

      return null
    },
  },
  {
    id: 'MYSQL-MAXCONN-01',
    dimension: 'config',
    title: 'max_connections 配置不合理',
    evaluate(ctx) {
      const max = num(param(ctx, 'max_connections'))

      if (!max) return null

      if (max > 5000) {
        return {
          severity: 'low',
          detail: `max_connections=${max} 偏大，每个连接都会占用线程栈与缓冲内存，突发连接可能把内存打满。`,
          evidence: `max_connections=${max}`,
          recommendation: '把上限压到实际峰值 1.5 倍左右，超出的部分交给连接池排队，而不是让数据库硬扛。',
        }
      }

      if (max < 100) {
        return {
          severity: 'low',
          detail: `max_connections=${max} 偏小，应用多实例部署时容易撞上限。`,
          evidence: `max_connections=${max}`,
          recommendation: '结合应用实例数与连接池大小重新计算：实例数 × 池上限 + 预留。',
        }
      }

      return null
    },
  },
  {
    id: 'MYSQL-WAIT-01',
    dimension: 'config',
    title: '空闲连接超时时间过长',
    evaluate(ctx) {
      const wait = num(param(ctx, 'wait_timeout'))

      if (!wait || wait <= 3600) return null

      return {
        severity: 'low',
        detail: `wait_timeout=${wait} 秒（约 ${round(wait / 3600)} 小时），异常客户端断网后连接会长期占着不释放。`,
        evidence: `wait_timeout=${wait}`,
        recommendation: '应用侧保持连接池心跳的同时，把 wait_timeout 收敛到 600~1800 秒。',
        fixSql: 'SET GLOBAL wait_timeout = 1800;\nSET GLOBAL interactive_timeout = 1800;',
      }
    },
  },
  {
    id: 'MYSQL-IBPLOG-01',
    dimension: 'config',
    title: 'InnoDB 日志空间偏小',
    evaluate(ctx) {
      const info = version(ctx)
      const redoCapacity = num(param(ctx, 'innodb_redo_log_capacity'))
      const logFileSize = num(param(ctx, 'innodb_log_file_size'))

      if (info.major >= 8 && info.minor >= 0 && info.patch >= 30) {
        if (!redoCapacity || redoCapacity >= 1024 ** 3) return null

        return {
          severity: 'low',
          detail: `innodb_redo_log_capacity=${bytes(redoCapacity)} 偏小，写入突增时会频繁触发 checkpoint，表现为周期性抖动。`,
          evidence: `innodb_redo_log_capacity=${redoCapacity}`,
          recommendation: '在磁盘余量允许时把 redo 容量调到 1~2GB，观察 checkpoint 与写入延迟。',
          fixSql: 'SET GLOBAL innodb_redo_log_capacity = 2147483648;',
        }
      }

      if (!logFileSize || logFileSize >= 256 * 1024 ** 2) return null

      return {
        severity: 'low',
        detail: `innodb_log_file_size=${bytes(logFileSize)} 偏小，大事务或批量写入时 checkpoint 频繁。`,
        evidence: `innodb_log_file_size=${logFileSize}`,
        recommendation: '5.7/8.0.30 之前调整该参数需要重启；建议 512MB~1GB，并评估崩溃恢复时间。',
      }
    },
  },
  {
    id: 'MYSQL-QCACHE-01',
    dimension: 'performance',
    title: '查询缓存仍开启',
    evaluate(ctx) {
      const info = version(ctx)

      if (info.major >= 8) return null

      const type = String(param(ctx, 'query_cache_type') ?? '').toUpperCase()
      const size = num(param(ctx, 'query_cache_size'))

      if (type !== 'ON' && !(size > 0)) return null

      return {
        severity: 'medium',
        detail: `query_cache_type=${type || '—'}、query_cache_size=${bytes(size)}：查询缓存在写多的库上是全局锁竞争源，MySQL 8.0 已移除。`,
        evidence: `query_cache_type=${type}，query_cache_size=${size}`,
        recommendation: '关闭查询缓存，把缓存交给应用层或 Redis。',
        fixSql: 'SET GLOBAL query_cache_size = 0;\nSET GLOBAL query_cache_type = 0;',
      }
    },
  },
  {
    id: 'MYSQL-RPL-01',
    dimension: 'availability',
    title: '主从复制状态异常',
    evaluate(ctx) {
      const replication = ctx.replication

      if (!replication || !replication.configured) return null

      const broken = replication.ioRunning !== 'Yes' || replication.sqlRunning !== 'Yes'
      const delay = num(replication.delaySec)

      if (!broken && delay < 30) return null

      return {
        severity: broken || delay > 300 ? 'high' : 'medium',
        detail: broken
          ? `复制线程未全部运行（IO=${replication.ioRunning ?? '—'}，SQL=${replication.sqlRunning ?? '—'}），从库已停止同步。`
          : `从库延迟 ${round(delay)} 秒，读请求打到从库可能读到旧数据。`,
        evidence: `IO=${replication.ioRunning ?? '—'}，SQL=${replication.sqlRunning ?? '—'}，Seconds_Behind=${replication.delaySec ?? '—'}`,
        recommendation: broken ? '登录从库看 Last_IO_Error / Last_SQL_Error，先恢复复制再评估数据一致性。' : '排查大事务与单线程回放瓶颈，考虑并行复制或拆分大事务。',
        fixSql: 'SHOW SLAVE STATUS\\G\n-- 8.0.22+\nSHOW REPLICA STATUS\\G',
      }
    },
  },
{
    id: 'MYSQL-BINLOG-02',
    dimension: 'capacity',
    title: 'binlog 过期时间未设置',
    evaluate(ctx) {
      const logBin = String(param(ctx, 'log_bin') ?? '').toUpperCase()

      if (logBin !== 'ON' && logBin !== '1') return null

      const seconds = num(param(ctx, 'binlog_expire_logs_seconds'))
      const days = seconds > 0 ? seconds / 86400 : num(param(ctx, 'expire_logs_days'))
      const versionInfo = version(ctx)

      if (days > 0) return null

      return {
        severity: 'medium',
        detail: 'binlog 已开启但过期时间为 0：binlog 永远不会自动清理，写入量大的库会在几周内把磁盘写满，进而导致数据库停止写入。',
        evidence: `log_bin=${logBin}，expire_logs_days=${param(ctx, 'expire_logs_days') ?? '—'}，binlog_expire_logs_seconds=${param(ctx, 'binlog_expire_logs_seconds') ?? '—'}`,
        recommendation: '按备份策略保留 7~14 天；保留窗口要覆盖“发现误删 → 找回备份”的时间。设置后确认磁盘余量与 binlog 增长速度。',
        fixSql: versionInfo.major >= 8
          ? 'SET GLOBAL binlog_expire_logs_seconds = 604800;  -- 7 天'
          : 'SET GLOBAL expire_logs_days = 7;',
      }
    },
  },
  {
    id: 'MYSQL-DISK-01',
    dimension: 'capacity',
    title: '数据目录磁盘空间不足',
    evaluate(ctx) {
      const volume = ctx.volumes

      // 远程库拿不到文件系统容量，不臆造风险；只在 statfs 读到真值时判定
      if (!volume?.statfs || !(volume.totalBytes > 0)) return null

      const freePct = num(volume.freePct)

      if (freePct >= 15) return null

      return {
        severity: freePct < 8 ? 'high' : 'medium',
        detail: `数据目录 ${volume.path} 仅剩 ${bytes(volume.freeBytes)} / ${bytes(volume.totalBytes)}（${round(freePct)}%）。磁盘写满后 MySQL 会停止写入并可能损坏表。`,
        evidence: `statfs ${volume.path}：free=${volume.freeBytes} B，total=${volume.totalBytes} B；库内可见占用 ${bytes(volume.fileBytes)}（binlog ${bytes(ctx.binlogBytes)}）`,
        recommendation: '先按 binlog 保留策略清理过期日志（SET GLOBAL binlog_expire_logs_seconds），再评估大表归档或扩容；清理前确认备份可恢复。',
        fixSql: `-- 先看 binlog 占用
SHOW BINARY LOGS;
-- 确认备份完成后清理 7 天前 binlog
-- PURGE BINARY LOGS BEFORE DATE_SUB(NOW(), INTERVAL 7 DAY);`,
      }
    },
  },
  {
    id: 'MYSQL-DISK-02',
    dimension: 'capacity',
    title: 'binlog 占用超过数据量',
    evaluate(ctx) {
      const binlog = num(ctx.binlogBytes)
      const data = num(ctx.dataBytes)

      if (!binlog || !data || binlog < data * 0.5) return null

      return {
        severity: binlog >= data * 2 ? 'medium' : 'low',
        detail: `binlog 累计 ${bytes(binlog)}，已达业务数据量 ${bytes(data)} 的 ${round(pct(binlog, data))}%。日志没有按天清理时会持续吃满磁盘。`,
        evidence: `SHOW BINARY LOGS 合计 ${binlog} B；information_schema.TABLES 合计 ${data} B${ctx.volumes?.statfs ? `；磁盘剩余 ${round(num(ctx.volumes.freePct))}%` : '；磁盘余量未采集'}`,
        recommendation: '核对备份窗口后设置 binlog 保留 7~14 天，并确认清理任务真的在跑；保留窗口必须覆盖备份恢复所需的最早时间点。',
        fixSql: 'SET GLOBAL binlog_expire_logs_seconds = 604800;  -- 7 天，8.0+\n-- 5.7: SET GLOBAL expire_logs_days = 7;',
      }
    },
  },
  {
    id: 'MYSQL-CONN-03',
    dimension: 'availability',
    title: '异常中止连接比例偏高',
    evaluate(ctx) {
      const clients = num(status(ctx, 'Aborted_clients'))
      const connects = num(status(ctx, 'Aborted_connects'))
      const aborted = clients + connects
      const total = num(status(ctx, 'Connections'))

      if (aborted < 100) return null

      const ratio = pct(aborted, total)

      // 累计值在长周期实例上天然会很大，按比例过滤掉正常的连接抖动
      if (total >= 10000 && ratio < 1) return null

      return {
        severity: ratio >= 5 ? 'high' : 'medium',
        detail: `累计异常中止连接 ${aborted.toLocaleString('en-US')} 次（Aborted_clients=${clients.toLocaleString('en-US')}，Aborted_connects=${connects.toLocaleString('en-US')}），占连接总数 ${round(ratio, 2)}%。这类连接不会正常关闭，容易在连接池里留下“僵尸连接”。`,
        evidence: `Connections=${total}，Aborted_clients=${clients}，Aborted_connects=${connects}`,
        recommendation: 'Aborted_clients 偏多通常是应用未调用 close、网络中断或 wait_timeout 太短；Aborted_connects 偏多要查认证失败、连接超时与 max_connections 打满。',
        fixSql: `SHOW GLOBAL STATUS LIKE 'Aborted%';
SHOW GLOBAL VARIABLES LIKE '%timeout%';
-- 连接池建议开启 testOnBorrow / 心跳，避免空闲连接被服务端掐断`,
      }
    },
  },
  {
    id: 'MYSQL-CACHE-01',
    dimension: 'performance',
    title: '表缓存接近上限',
    evaluate(ctx) {
      const open = num(status(ctx, 'Open_tables'))
      const cache = num(param(ctx, 'table_open_cache'))

      if (!open || !cache) return null

      const ratio = pct(open, cache)

      if (ratio < 80) return null

      return {
        severity: ratio >= 95 ? 'medium' : 'low',
        detail: `当前打开表 ${open.toLocaleString('en-US')} / table_open_cache ${cache.toLocaleString('en-US')}（${round(ratio)}%），缓存已经被占满，继续打开新表会频繁关闭/重开文件句柄。`,
        evidence: `Open_tables=${open}，table_open_cache=${cache}，Opened_tables=${status(ctx, 'Opened_tables') ?? '—'}，表数量=${ctx.tableCount ?? '—'}`,
        recommendation: '按“表数量 × 2”评估 table_open_cache，实例表很多时优先调到 4000 以上；同时确认是不是有大量分区表或短连接在反复打开表。',
        fixSql: `SET GLOBAL table_open_cache = ${Math.min(Math.max(cache * 2, 4000), 200000)};`,
      }
    },
  },
  {
    id: 'MYSQL-PERF-01',
    dimension: 'performance',
    title: 'performance_schema 未开启',
    evaluate(ctx) {
      const value = String(param(ctx, 'performance_schema') ?? '').toUpperCase()

      if (value !== 'OFF' && value !== '0') return null

      return {
        severity: 'low',
        detail: 'performance_schema 处于关闭状态，SQL 摘要、锁等待、阶段耗时都采集不到，慢查询只能靠日志逐条翻。',
        evidence: 'performance_schema=OFF',
        recommendation: '在 my.cnf 中开启 performance_schema（需要重启）；内存紧张时至少保留 statements_digest 与 events_waits 两类 consumer。',
        fixSql: `-- my.cnf
-- performance_schema = ON
-- performance-schema-instrument = 'statement/%=ON'`,
      }
    },
  },
  {
    id: 'MYSQL-TMP-02',
    dimension: 'config',
    title: '临时表内存上限不一致',
    evaluate(ctx) {
      const tmp = num(param(ctx, 'tmp_table_size'))
      const heap = num(param(ctx, 'max_heap_table_size'))

      if (!tmp || !heap || tmp === heap) return null

      const ratio = Math.max(tmp, heap) / Math.min(tmp, heap)

      if (ratio < 1.5) return null

      const effective = Math.min(tmp, heap)

      return {
        severity: 'low',
        detail: `tmp_table_size=${bytes(tmp)}、max_heap_table_size=${bytes(heap)} 不一致，内存临时表的实际上限取两者较小值 ${bytes(effective)}，多出来的配置不会生效。`,
        evidence: `tmp_table_size=${tmp}，max_heap_table_size=${heap}，实际生效=${effective}`,
        recommendation: '把两个参数设成同一个值（常见 64MB~256MB），再观察 Created_tmp_disk_tables 是否下降。',
        fixSql: `SET GLOBAL tmp_table_size = 134217728;
SET GLOBAL max_heap_table_size = 134217728;`,
      }
    },
  },
]

/**
 * 只在 MySQL / MariaDB 上成立的规则。
 * TiDB / OceanBase / GBase 虽是 MySQL 协议，但没有 InnoDB 缓冲池、binlog、query cache
 * 这些概念，直接跑会误报，所以在引擎里按 ctx.product 跳过。
 */
const MYSQL_ONLY = new Set([
  'MYSQL-BINLOG-01',
  'MYSQL-BINLOG-02',
  'MYSQL-DUR-01',
  'MYSQL-BUF-01',
  'MYSQL-TMP-01',
  'MYSQL-TMP-02',
  'MYSQL-ENGINE-01',
  'MYSQL-AUTH-01',
  'MYSQL-EOL-01',
  'MYSQL-IBPLOG-01',
  'MYSQL-QCACHE-01',
  'MYSQL-RPL-01',
  'MYSQL-CACHE-01',
  'MYSQL-PERF-01',
])

for (const rule of MYSQL_RULES) {
  if (MYSQL_ONLY.has(rule.id)) rule.appliesTo = ['mysql', 'mariadb']
}

export default MYSQL_RULES