/**
 * ClickHouse 巡检规则。
 * 上下文来自 lib/collect/clickhouse.js：settings / metrics / events / tables / partHeavy /
 * processes / mutations / replicas / disks。
 */
import { bytes, num, pct, round } from '../util.js'

/**
 * 读设置项
 * @param {object} ctx 上下文
 * @param {string} name 名称
 * @returns {number} 数值
 */
function setting(ctx, name) {
  return num(ctx.settings?.[name])
}

/**
 * 读指标
 * @param {object} ctx 上下文
 * @param {string} name 名称
 * @returns {number} 数值
 */
function metric(ctx, name) {
  return num(ctx.metrics?.[name])
}

/**
 * 读事件计数
 * @param {object} ctx 上下文
 * @param {string} name 名称
 * @returns {number} 数值
 */
function event(ctx, name) {
  return num(ctx.events?.[name])
}

export const CLICKHOUSE_RULES = [
  {
    id: 'CH-CONN-01',
    dimension: 'availability',
    title: '连接数接近上限',
    evaluate(ctx) {
      const max = setting(ctx, 'max_connections')
      const current = metric(ctx, 'TCPConnection') + metric(ctx, 'HTTPConnection')

      if (!max || !current) return null

      const ratio = pct(current, max)

      if (ratio < 70) return null

      return {
        severity: ratio >= 85 ? 'high' : 'medium',
        detail: `当前连接 ${current}/${max}（${round(ratio)}%）。ClickHouse 的连接是线程级资源，打满后新查询会直接报 TOO_MANY_SIMULTANEOUS_QUERIES 或连接被拒。`,
        evidence: `max_connections=${max}，TCPConnection+HTTPConnection=${current}`,
        recommendation: '检查客户端连接池是否复用、是否有短连接风暴；写入侧优先用 native 协议批量写，不要在每次查询新建连接。',
        fixSql: 'SELECT metric, value FROM system.metrics WHERE metric IN (\'TCPConnection\',\'HTTPConnection\');',
      }
    },
  },
  {
    id: 'CH-MEM-01',
    dimension: 'availability',
    title: '服务端内存使用率偏高',
    evaluate(ctx) {
      const limit = setting(ctx, 'max_server_memory_usage')
      const used = metric(ctx, 'MemoryTracking')

      // 0 表示按物理内存自动推算，这里不强行判断
      if (!limit || !used) return null

      const ratio = pct(used, limit)

      if (ratio < 70) return null

      return {
        severity: ratio >= 85 ? 'high' : 'medium',
        detail: `内存跟踪 ${bytes(used)} / 上限 ${bytes(limit)}（${round(ratio)}%）。超过上限时 ClickHouse 会主动杀掉占用最大的查询，表现为查询随机报 MEMORY_LIMIT_EXCEEDED。`,
        evidence: `system.metrics.MemoryTracking=${used}，max_server_memory_usage=${limit}`,
        recommendation: '定位大内存查询（GROUP BY / JOIN 无上限），给用户级配额 max_memory_usage 设合理值，并考虑把大聚合改成预聚合表。',
        fixSql: 'SELECT query_id, user, formatReadableSize(memory_usage) AS mem, elapsed, query FROM system.processes ORDER BY memory_usage DESC LIMIT 10;',
      }
    },
  },
  {
    id: 'CH-MEM-02',
    dimension: 'config',
    title: '单查询内存上限过大或未限制',
    evaluate(ctx) {
      const perQuery = setting(ctx, 'max_memory_usage')
      const server = setting(ctx, 'max_server_memory_usage')

      if (!perQuery) return null

      if (!server) {
        return {
          severity: 'low',
          detail: `max_memory_usage=${bytes(perQuery)}，但 max_server_memory_usage 未显式设置，多查询并发时容易整体打满。`,
          evidence: `max_memory_usage=${perQuery}，max_server_memory_usage=0/未设置`,
          recommendation: '显式设置 max_server_memory_usage（通常为物理内存的 80%），并按用户配置 max_memory_usage 配额。',
        }
      }

      const ratio = pct(perQuery, server)

      if (ratio < 60) return null

      return {
        severity: 'medium',
        detail: `单查询上限 ${bytes(perQuery)} 占服务端上限的 ${round(ratio)}%，两三个并发大查询就可能触发服务端级内存保护。`,
        evidence: `max_memory_usage=${perQuery}，max_server_memory_usage=${server}`,
        recommendation: '把单查询上限压到服务端上限的 30%~50%，再按业务用户分别授权。',
        fixSql: "SELECT name, value FROM system.settings WHERE name = 'max_memory_usage';",
      }
    },
  },
  {
    id: 'CH-SLOW-01',
    dimension: 'performance',
    title: '慢查询占比偏高',
    evaluate(ctx) {
      const total = event(ctx, 'Query')
      const slow = event(ctx, 'SlowQuery')

      if (!total || !slow) return null

      const ratio = pct(slow, total)

      if (ratio < 5) return null

      return {
        severity: ratio >= 20 ? 'high' : ratio >= 10 ? 'medium' : 'low',
        detail: `累计慢查询 ${slow} 次，占总查询 ${round(ratio)}%。ClickHouse 的慢查询阈值由 log_queries_min_query_duration_ms 控制，慢查询往往意味着全表扫描或分区裁剪失效。`,
        evidence: `system.events：Query=${total}，SlowQuery=${slow}`,
        recommendation: '打开 query_log 按 read_rows / read_bytes 排序，确认是否命中分区键与主键；宽表扫描优先加 PREWHERE 或物化视图。',
        fixSql: 'SELECT query_duration_ms, read_rows, formatReadableSize(read_bytes) AS read, query FROM system.query_log WHERE type = \'QueryFinish\' ORDER BY query_duration_ms DESC LIMIT 10;',
      }
    },
  },
  {
    id: 'CH-FAIL-01',
    dimension: 'availability',
    title: '失败查询比例偏高',
    evaluate(ctx) {
      const total = event(ctx, 'Query')
      const failed = event(ctx, 'FailedQuery')

      if (!total || !failed) return null

      const ratio = pct(failed, total)

      if (ratio < 1) return null

      return {
        severity: ratio >= 5 ? 'high' : 'medium',
        detail: `失败查询 ${failed} 次，占 ${round(ratio)}%。常见原因是内存超限、超时被杀、表不存在或权限不足。`,
        evidence: `system.events：Query=${total}，FailedQuery=${failed}`,
        recommendation: '从 system.query_log 里按 exception_code 聚合，先解决数量最多的那类错误。',
        fixSql: "SELECT exception_code, any(exception) AS sample, count() AS cnt FROM system.query_log WHERE type = 'ExceptionWhileProcessing' GROUP BY exception_code ORDER BY cnt DESC LIMIT 10;",
      }
    },
  },
  {
    id: 'CH-REPL-01',
    dimension: 'availability',
    title: '副本延迟或只读',
    evaluate(ctx) {
      const replicas = ctx.replicas ?? []
      const readonly = replicas.filter((item) => item.readonly)
      const delayed = replicas.filter((item) => item.delaySec > 300)

      if (!readonly.length && !delayed.length) return null

      return {
        severity: readonly.length ? 'high' : 'medium',
        detail: readonly.length
          ? `${readonly.length} 个副本处于只读状态（如 ${readonly.slice(0, 3).map((item) => `${item.database}.${item.table}`).join('、')}），写入会失败。`
          : `${delayed.length} 个副本延迟超过 5 分钟，最大 ${Math.max(...delayed.map((item) => item.delaySec))} 秒。`,
        evidence: readonly.length
          ? `system.replicas is_readonly=1：${readonly.length} 个`
          : `system.replicas absolute_delay：${delayed.map((item) => `${item.database}.${item.table}=${item.delaySec}s`).join('，')}`,
        recommendation: '先看 ZooKeeper / Keeper 会话是否正常、副本所在磁盘是否写满；只读副本需要 SYSTEM RESTART REPLICA 恢复。',
        fixSql: 'SELECT database, table, is_readonly, absolute_delay, queue_size, last_exception FROM system.replicas WHERE is_readonly = 1 OR absolute_delay > 300;',
      }
    },
  },
  {
    id: 'CH-REPL-02',
    dimension: 'performance',
    title: '副本复制队列积压',
    evaluate(ctx) {
      const backlog = (ctx.replicas ?? []).filter((item) => item.queueSize > 1000)

      if (!backlog.length) return null

      const worst = backlog.sort((left, right) => right.queueSize - left.queueSize)[0]

      return {
        severity: worst.queueSize > 10_000 ? 'high' : 'medium',
        detail: `${backlog.length} 个副本复制队列超过 1000，最大 ${worst.database}.${worst.table} 积压 ${worst.queueSize} 条。队列越长，故障切换后需要回放的时间越久。`,
        evidence: `system.replicas queue_size=${worst.queueSize}`,
        recommendation: '检查副本节点磁盘 IO 与网络带宽，必要时降低写入批次频率或扩容副本节点。',
        fixSql: 'SELECT database, table, queue_size, inserts_in_queue, merges_in_queue FROM system.replicas ORDER BY queue_size DESC LIMIT 10;',
      }
    },
  },
  {
    id: 'CH-MUT-01',
    dimension: 'availability',
    title: 'ALTER / mutation 任务积压',
    evaluate(ctx) {
      const mutations = ctx.mutations ?? []

      if (!mutations.length) return null

      const totalParts = mutations.reduce((sum, item) => sum + item.partsToDo, 0)

      return {
        severity: mutations.length >= 5 || totalParts >= 50 ? 'high' : 'medium',
        detail: `有 ${mutations.length} 个未完成的 mutation，待处理分区合计 ${totalParts} 个。mutation 会重写整个分区，大表上堆积会持续吃满磁盘 IO。`,
        evidence: mutations.slice(0, 3).map((item) => `${item.database}.${item.table} parts_to_do=${item.partsToDo}`).join('；'),
        recommendation: '避免高频 ALTER UPDATE/DELETE，改用 ReplacingMergeTree 或按分区重建；确认卡住的 mutation 可用 KILL MUTATION 终止。',
        fixSql: 'SELECT database, table, mutation_id, command, parts_to_do, latest_fail_reason FROM system.mutations WHERE is_done = 0;',
      }
    },
  },
  {
    id: 'CH-PART-01',
    dimension: 'performance',
    title: '单表分区（part）数量过多',
    evaluate(ctx) {
      const heavy = (ctx.partHeavy ?? []).filter((item) => item.parts > 300)

      if (!heavy.length) return null

      const worst = heavy[0]

      return {
        severity: worst.parts > 1000 ? 'high' : 'medium',
        detail: `${heavy.length} 张表的活跃 part 超过 300，最多的是 ${worst.database}.${worst.table}（${worst.parts} 个）。part 过多会拖慢查询启动与合并，也容易触发 Too many parts 写入拒绝。`,
        evidence: `system.parts 按表聚合：${worst.database}.${worst.table}=${worst.parts}`,
        recommendation: '检查分区键粒度是否过细（按小时/按用户分区很常见），并用 OPTIMIZE TABLE ... FINAL 收敛历史分区。',
        fixSql: 'SELECT database, table, count() AS parts FROM system.parts WHERE active GROUP BY 1,2 ORDER BY parts DESC LIMIT 10;',
      }
    },
  },
  {
    id: 'CH-DISK-01',
    dimension: 'capacity',
    title: '磁盘剩余空间不足',
    evaluate(ctx) {
      const disks = (ctx.disks ?? []).filter((item) => item.totalBytes > 0)
      const low = disks
        .map((item) => ({ ...item, freeRatio: pct(item.freeBytes, item.totalBytes) }))
        .filter((item) => item.freeRatio < 15)

      if (!low.length) return null

      const worst = low.sort((left, right) => left.freeRatio - right.freeRatio)[0]

      return {
        severity: worst.freeRatio < 8 ? 'high' : 'medium',
        detail: `磁盘 ${worst.name}（${worst.path}）剩余 ${bytes(worst.freeBytes)} / ${bytes(worst.totalBytes)}，仅 ${round(worst.freeRatio)}%。ClickHouse 在磁盘写满时会直接拒绝写入并可能损坏 part。`,
        evidence: `system.disks free_space=${worst.freeBytes}，total_space=${worst.totalBytes}`,
        recommendation: '优先清理过期分区（按 TTL 或 DROP PARTITION），其次扩容或挂新磁盘做多路径存储。',
        fixSql: 'SELECT name, path, formatReadableSize(free_space) AS free, formatReadableSize(total_space) AS total FROM system.disks;',
      }
    },
  },
  {
    id: 'CH-LONG-01',
    dimension: 'performance',
    title: '存在长时间运行的查询',
    evaluate(ctx) {
      const long = (ctx.processes ?? []).filter((item) => item.elapsed > 60)

      if (!long.length) return null

      const worst = long.sort((left, right) => right.elapsed - left.elapsed)[0]

      return {
        severity: worst.elapsed > 600 ? 'high' : 'medium',
        detail: `当前有 ${long.length} 个查询运行超过 60 秒，最长 ${Math.round(worst.elapsed)} 秒，已读 ${worst.readRows} 行。长查询会持续占用内存与 IO，并拖慢合并。`,
        evidence: `system.processes：query_id=${worst.queryId}，user=${worst.user}，elapsed=${Math.round(worst.elapsed)}s`,
        recommendation: '确认是否是全表扫描或大 JOIN；给交互式查询设置 max_execution_time，批处理放到低峰并限制并发。',
        fixSql: 'SELECT query_id, user, elapsed, formatReadableSize(memory_usage) AS mem, query FROM system.processes ORDER BY elapsed DESC;',
      }
    },
  },
  {
    id: 'CH-CONFIG-01',
    dimension: 'config',
    title: '查询日志未开启',
    evaluate(ctx) {
      const logQueries = setting(ctx, 'log_queries')

      if (logQueries !== 0) return null

      // 没读到设置时（0 也可能是缺失）用 query_log 是否存在兜底判断
      if (!ctx.settings || Object.keys(ctx.settings).length === 0) return null

      return {
        severity: 'medium',
        detail: 'log_queries=0，查询不会写入 system.query_log，出现慢查询或失败时无法回溯。',
        evidence: 'system.settings：log_queries=0',
        recommendation: '打开 log_queries，并给 query_log 配置 TTL，避免日志表无限增长。',
        fixSql: '-- 在 users.xml / config.d 中设置\n<log_queries>1</log_queries>\n<query_log><ttl>30 days</ttl></query_log>',
      }
    },
  },
  {
    id: 'CH-CONFIG-02',
    dimension: 'config',
    title: '查询没有超时保护',
    evaluate(ctx) {
      const hasSettings = Object.keys(ctx.settings ?? {}).length > 0
      const maxExecution = setting(ctx, 'max_execution_time')

      if (!hasSettings || maxExecution !== 0) return null

      return {
        severity: 'low',
        detail: 'max_execution_time=0，单条查询可以无限跑下去，一条写错的 SQL 就能长期占住资源。',
        evidence: 'system.settings：max_execution_time=0',
        recommendation: '给默认用户设置 60~300 秒上限，确有长任务时用 SETTINGS max_execution_time=0 单独放开。',
        fixSql: "SELECT name, value FROM system.settings WHERE name = 'max_execution_time';",
      }
    },
  },
  {
    id: 'CH-CAP-01',
    dimension: 'capacity',
    title: '存在超大表',
    evaluate(ctx) {
      const tables = (ctx.tables ?? []).filter((item) => item.rows > 100_000_000)

      if (!tables.length) return null

      const worst = tables.sort((left, right) => right.rows - left.rows)[0]

      return {
        severity: 'low',
        detail: `${tables.length} 张表行数超过 1 亿，最大 ${worst.database}.${worst.table}（${worst.rows} 行，${bytes(worst.dataBytes)}）。`,
        evidence: `system.tables total_rows=${worst.rows}`,
        recommendation: '确认分区键与 TTL 是否生效；大表上的 COUNT / DISTINCT 应改走物化视图。',
        fixSql: 'SELECT database, table, formatReadableQuantity(total_rows) AS rows, formatReadableSize(total_bytes) AS size FROM system.tables ORDER BY total_bytes DESC LIMIT 10;',
      }
    },
  },
]

export default CLICKHOUSE_RULES