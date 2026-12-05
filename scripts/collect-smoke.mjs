/**
 * 新引擎采集自检：用本地假服务模拟 ClickHouse HTTP 与 Redis RESP 协议，
 * 验证采集器的请求格式、解析与降级路径（不依赖真实数据库）。
 * 用法：node scripts/collect-smoke.mjs
 */
import http from 'node:http'
import net from 'node:net'

let failed = 0

/**
 * 断言
 * @param {boolean} condition 条件
 * @param {string} label 说明
 */
function ok(condition, label) {
  if (condition) {
    console.log(`  ✓ ${label}`)
  } else {
    failed += 1
    console.log(`  ✗ ${label}`)
  }
}

/* ---------------- ClickHouse（HTTP） ---------------- */

const chRows = {
  version: [{ version: '24.8.4.13', timezone: 'Asia/Shanghai', uptime: 86_400 }],
  settings: [
    { name: 'max_connections', value: '100' },
    { name: 'max_server_memory_usage', value: String(16 * 1024 ** 3) },
    { name: 'max_memory_usage', value: String(10 * 1024 ** 3) },
    { name: 'log_queries', value: '1' },
    { name: 'max_execution_time', value: '0' },
  ],
  metrics: [
    { metric: 'TCPConnection', value: '90' },
    { metric: 'HTTPConnection', value: '5' },
    { metric: 'MemoryTracking', value: String(15 * 1024 ** 3) },
  ],
  events: [
    { event: 'Query', value: 1000 },
    { event: 'SlowQuery', value: 80 },
    { event: 'FailedQuery', value: 30 },
  ],
  tables: [
    { database: 'analytics', name: 'events', engine: 'MergeTree', total_rows: 12_000_000, total_bytes: 1024 ** 3, parts: 40, active_parts: 35 },
  ],
  totals: [{ tables: 12, bytes: 4 * 1024 ** 3 }],
  parts: [{ database: 'analytics', table: 'events', parts: 350 }],
  processes: [{ query_id: 'q1', user: 'bi', elapsed: 120, memory_usage: 1024 ** 2, read_rows: 900, query: 'SELECT 1' }],
  mutations: [{ database: 'analytics', table: 'events', mutation_id: 'm1', command: 'DELETE', create_time: '2026-12-05', parts_to_do: 4 }],
  replicas: [{ database: 'analytics', table: 'events', is_readonly: 0, absolute_delay: 400, queue_size: 20 }],
  disks: [{ name: 'default', path: '/var/lib/clickhouse/', free_space: 5 * 1024 ** 3, total_space: 100 * 1024 ** 3 }],
}

const seenSql = []

const chServer = http.createServer((req, res) => {
  const chunks = []

  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    const sql = Buffer.concat(chunks).toString('utf8')

    seenSql.push(sql)

    const pick = sql.includes('version()')
      ? 'version'
      : sql.includes('system.settings')
        ? 'settings'
        : sql.includes('system.metrics')
          ? 'metrics'
          : sql.includes('system.events')
            ? 'events'
            : sql.includes('count() AS tables')
              ? 'totals'
              : sql.includes('system.tables')
                ? 'tables'
                : sql.includes('system.parts')
                  ? 'parts'
                  : sql.includes('system.processes')
                    ? 'processes'
                    : sql.includes('system.mutations')
                      ? 'mutations'
                      : sql.includes('system.replicas')
                        ? 'replicas'
                        : sql.includes('system.disks')
                          ? 'disks'
                          : null

    if (!pick) {
      res.writeHead(500)
      res.end('Code: 62. DB::Exception: Syntax error')
      return
    }

    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: chRows[pick] }))
  })
})

await new Promise((resolve) => chServer.listen(18123, '127.0.0.1', resolve))

console.log('ClickHouse 采集')

const { collectClickhouse, testClickhouse } = await import('../lib/collect/clickhouse.js')

const chSource = { name: 'ch-smoke', type: 'clickhouse', host: '127.0.0.1', port: 18123, user: 'default', database: 'analytics' }
const chTest = await testClickhouse(chSource)

ok(chTest.ok && chTest.version === 'ClickHouse 24.8.4.13', `测试连接：${chTest.message}`)

const chCtx = await collectClickhouse(chSource)

ok(chCtx.version === 'ClickHouse 24.8.4.13', '读到版本')
ok(chCtx.tableCount === 12, `表数量 ${chCtx.tableCount}`)
ok(chCtx.tables[0]?.rows === 12_000_000, '表行数解析')
ok(chCtx.settings.max_connections === '100', '配置项解析')
ok(chCtx.metrics.TCPConnection === '90', '指标解析')
ok(chCtx.replicas[0]?.delaySec === 400, '副本延迟解析')
ok(chCtx.disks[0]?.freeBytes === 5 * 1024 ** 3, '磁盘容量解析')
ok(seenSql.every((sql) => sql.includes('FORMAT JSON')), '每条查询都追加 FORMAT JSON')

chServer.close()

/* ---------------- Redis（RESP） ---------------- */

const infoText = [
  '# Server',
  'redis_version:7.2.4',
  'redis_mode:standalone',
  'os:Linux',
  'uptime_in_seconds:3600',
  'tcp_port:16379',
  '',
  '# Clients',
  'connected_clients:90',
  'blocked_clients:2',
  '',
  '# Memory',
  'used_memory:9663676416',
  'used_memory_rss:11811160064',
  'used_memory_peak:9663676416',
  'mem_fragmentation_ratio:1.22',
  '',
  '# Persistence',
  'rdb_last_bgsave_status:ok',
  'aof_last_write_status:ok',
  'rdb_changes_since_last_save:100',
  '',
  '# Stats',
  'total_connections_received:1000',
  'total_commands_processed:2000',
  'instantaneous_ops_per_sec:50',
  'rejected_connections:0',
  'expired_keys:10',
  'evicted_keys:0',
  'keyspace_hits:9000',
  'keyspace_misses:1000',
  '',
  '# Replication',
  'role:master',
  'connected_slaves:1',
  'master_repl_offset:12345',
  '',
  '# Keyspace',
  'db0:keys=1000,expires=800,avg_ttl=3600000',
].join('\r\n')

const configValues = {
  maxmemory: '16gb',
  'maxmemory-policy': 'allkeys-lru',
  appendonly: 'yes',
  save: '3600 1',
  timeout: '300',
  maxclients: '10000',
  bind: '10.0.0.5',
  'protected-mode': 'yes',
  requirepass: 'secret',
  appendfsync: 'everysec',
  'tcp-keepalive': '300',
}

/**
 * 编码 RESP 回复
 * @param {unknown} value 值
 * @returns {string} 报文
 */
function resp(value) {
  if (value instanceof Error) return `-${value.message}\r\n`
  if (typeof value === 'number') return `:${value}\r\n`
  if (value === null) return '$-1\r\n'
  if (Array.isArray(value)) return `*${value.length}\r\n${value.map(resp).join('')}`
  if (typeof value === 'string') return `$${Buffer.byteLength(value)}\r\n${value}\r\n`

  return `+${String(value)}\r\n`
}

const redisServer = net.createServer((socket) => {
  let buffer = Buffer.alloc(0)

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk])

    // 简化解析：只处理 *N $len 形式
    while (true) {
      const text = buffer.toString('utf8')
      const match = /^\*(\d+)\r\n/.exec(text)

      if (!match) return

      let cursor = match[0].length
      const args = []
      let complete = true

      for (let index = 0; index < Number(match[1]); index += 1) {
        const head = /^\$(\d+)\r\n/.exec(text.slice(cursor))

        if (!head) {
          complete = false
          break
        }

        const length = Number(head[1])
        const start = cursor + head[0].length

        if (Buffer.byteLength(text.slice(start)) < length + 2) {
          complete = false
          break
        }

        args.push(text.slice(start, start + length))
        cursor = start + length + 2
      }

      if (!complete) return

      buffer = buffer.subarray(cursor)

      const name = String(args[0] ?? '').toUpperCase()

      if (name === 'PING') socket.write('+PONG\r\n')
      else if (name === 'AUTH') socket.write('+OK\r\n')
      else if (name === 'SELECT') socket.write('+OK\r\n')
      else if (name === 'INFO') socket.write(resp(infoText))
      else if (name === 'DBSIZE') socket.write(':1000\r\n')
      else if (name === 'SLOWLOG' && String(args[1]).toUpperCase() === 'LEN') socket.write(':3\r\n')
      else if (name === 'SLOWLOG') socket.write(resp([[1, 1_700_000_000, 20_000, ['KEYS', '*']]]))
      else if (name === 'CLIENT') socket.write(resp('id=1 addr=10.0.0.2:5000 name=app age=10 idle=0 cmd=get\n'))
      else if (name === 'CLUSTER') socket.write(resp('cluster_state:ok\r\ncluster_slots_assigned:16384\r\n'))
      else if (name === 'CONFIG') {
        // 模拟 Redis 6：多参数 GET 直接报错，逼采集器走逐个读取
        if (args.length > 3) {
          socket.write(resp(new Error('ERR wrong number of arguments for \'config|get\' command')))
        } else {
          const key = String(args[2] ?? '').toLowerCase()

          socket.write(resp(key in configValues ? [key, configValues[key]] : []))
        }
      } else socket.write(resp(new Error(`ERR unknown command '${name}'`)))
    }
  })
})

await new Promise((resolve) => redisServer.listen(16379, '127.0.0.1', resolve))

console.log('Redis 采集')

const { collectRedis, testRedis } = await import('../lib/collect/redis.js')

const redisSource = { name: 'redis-smoke', type: 'redis', host: '127.0.0.1', port: 16379, password: 'secret', database: '0' }
const redisTest = await testRedis(redisSource)

ok(redisTest.ok && redisTest.version === 'Redis 7.2.4', `测试连接：${redisTest.message}`)

const redisCtx = await collectRedis(redisSource)

ok(redisCtx.usedMemory === 9663676416, 'INFO 内存解析')
ok(redisCtx.dbSize === 1000, 'DBSIZE 解析')
ok(redisCtx.keyspace.db0?.keys === 1000, 'keyspace 解析')
ok(redisCtx.maxMemory === 16 * 1024 ** 3, 'CONFIG 多参数降级后读到 maxmemory')
ok(redisCtx.config.requirepass === undefined && redisCtx.requirepassSet, '密码只保留「是否设置」')
ok(redisCtx.slowlogLen === 3 && redisCtx.slowlog[0]?.microseconds === 20_000, '慢日志解析')
ok(redisCtx.replication.role === 'master', '复制信息解析')

redisServer.close()

if (failed) {
  console.error(`\n${failed} 项采集自检未通过`)
  process.exit(1)
}

console.log('\n新引擎采集自检全部通过')