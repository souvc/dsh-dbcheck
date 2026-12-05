/**
 * Redis 采集器：自己实现 RESP2 客户端（node:net / node:tls），不引第三方驱动。
 * 只发只读命令：INFO / CONFIG GET / DBSIZE / SLOWLOG LEN / SLOWLOG GET / CLIENT LIST / CLUSTER INFO。
 *
 * 单节点（含主从、哨兵指向的主节点）；Redis Cluster 的多分片需要逐节点采集，当前按单节点处理。
 */
import net from 'node:net'
import tls from 'node:tls'
import { reportLog, reportStep } from '../progress.js'
import { typeMeta } from '../types.js'

/** 命令超时 */
const COMMAND_TIMEOUT = 8000

/**
 * 解析一条 RESP 回复
 * @param {Buffer} buffer 缓冲区
 * @param {number} offset 起点
 * @returns {{value: any, offset: number}|null} 解析结果；数据不完整返回 null
 */
function parseReply(buffer, offset = 0) {
  if (offset >= buffer.length) return null

  const type = String.fromCharCode(buffer[offset])
  const lineEnd = buffer.indexOf('\r\n', offset + 1)

  if (lineEnd < 0) return null

  const line = buffer.toString('utf8', offset + 1, lineEnd)
  const next = lineEnd + 2

  if (type === '+') return { value: line, offset: next }
  if (type === '-') return { value: new Error(line), offset: next }
  if (type === ':') return { value: Number(line), offset: next }

  if (type === '$') {
    const length = Number(line)

    if (length < 0) return { value: null, offset: next }
    if (buffer.length < next + length + 2) return null

    return { value: buffer.toString('utf8', next, next + length), offset: next + length + 2 }
  }

  if (type === '*') {
    const count = Number(line)

    if (count < 0) return { value: null, offset: next }

    const items = []
    let cursor = next

    for (let index = 0; index < count; index += 1) {
      const parsed = parseReply(buffer, cursor)

      if (!parsed) return null

      items.push(parsed.value)
      cursor = parsed.offset
    }

    return { value: items, offset: cursor }
  }

  // 未知类型：跳过这一行，避免死循环
  return { value: line, offset: next }
}

/**
 * 编码命令为 RESP 数组
 * @param {Array<string|number>} args 参数
 * @returns {string} 报文
 */
function encode(args) {
  return `*${args.length}\r\n${args.map((arg) => {
    const text = String(arg)

    return `$${Buffer.byteLength(text)}\r\n${text}\r\n`
  }).join('')}`
}

/** 极简 Redis 客户端 */
export class RedisClient {
  /**
   * @param {object} source 数据源
   */
  constructor(source) {
    this.source = source
    this.buffer = Buffer.alloc(0)
    this.pending = null
    this.queue = []
    this.closed = false
    this.error = null
  }

  /**
   * 建立连接
   * @returns {Promise<void>} 完成
   */
  connect() {
    const meta = typeMeta(this.source.type)
    const host = this.source.host || '127.0.0.1'
    const port = Number(this.source.port) || meta.defaultPort || 6379

    return new Promise((resolve, reject) => {
      const socket = this.source.ssl
        ? tls.connect({ host, port, servername: host, rejectUnauthorized: false })
        : net.connect({ host, port })
      const timer = setTimeout(() => {
        socket.destroy()
        reject(new Error(`连接 Redis 超时（${host}:${port}）`))
      }, COMMAND_TIMEOUT)

      this.socket = socket
      socket.setNoDelay(true)
      socket.once('connect', () => {
        clearTimeout(timer)
        resolve()
      })
      socket.once('error', (error) => {
        clearTimeout(timer)
        this.error = error
        reject(error)
      })
      socket.on('data', (chunk) => this.onData(chunk))
      socket.on('close', () => {
        this.closed = true
      })
    })
  }

  /**
   * 收数据并推进解析
   * @param {Buffer} chunk 数据
   */
  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk])
    this.flush()
  }

  /** 尝试解析队列里的回复 */
  flush() {
    while (this.queue.length) {
      const parsed = parseReply(this.buffer, 0)

      if (!parsed) return

      this.buffer = this.buffer.subarray(parsed.offset)

      const waiter = this.queue.shift()

      if (parsed.value instanceof Error) waiter.reject(parsed.value)
      else waiter.resolve(parsed.value)
    }
  }

  /**
   * 发一条命令
   * @param {...(string|number)} args 参数
   * @returns {Promise<any>} 回复
   */
  command(...args) {
    if (this.closed) return Promise.reject(this.error ?? new Error('Redis 连接已关闭'))

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.queue.findIndex((item) => item.reject === reject)

        if (index >= 0) this.queue.splice(index, 1)

        // 超时后队列与回复已经对不上，直接断开避免串包
        this.close()
        reject(new Error(`Redis 命令超时：${args[0]}`))
      }, COMMAND_TIMEOUT)

      this.queue.push({
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      this.socket.write(encode(args))
      this.flush()
    })
  }

  /** 关闭连接 */
  close() {
    try {
      this.socket?.destroy()
    } catch {
      // ignore
    }
  }
}

/**
 * INFO 文本转两段落结构
 * @param {string} text INFO 输出
 * @returns {{sections: Record<string, Record<string, string>>, flat: Record<string, string>}} 解析结果
 */
function parseInfo(text) {
  const sections = {}
  const flat = {}
  let current = 'default'

  sections[current] = {}

  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim()

    if (!line) continue

    if (line.startsWith('#')) {
      current = line.replace(/^#+\s*/, '').trim()
      sections[current] = {}
      continue
    }

    const index = line.indexOf(':')

    if (index < 0) continue

    const key = line.slice(0, index)
    const value = line.slice(index + 1)

    flat[key] = value
    sections[current] = sections[current] ?? {}
    sections[current][key] = value
  }

  return { sections, flat }
}

/**
 * 安全转数字
 * @param {unknown} value 值
 * @returns {number} 数字
 */
function num(value) {
  const parsed = Number(value)

  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * 解析 Redis 容量配置（CONFIG GET 正常返回字节数，配置文件里可能是 16gb 这类写法）
 * @param {unknown} value 值
 * @returns {number} 字节数
 */
function parseSize(value) {
  const text = String(value ?? '').trim().toLowerCase()

  if (!text) return 0

  const match = /^(\d+(?:\.\d+)?)\s*([kmgt]?)(?:i?b)?$/.exec(text)

  if (!match) return 0

  const units = { '': 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3, t: 1024 ** 4 }

  return Math.round(Number(match[1]) * (units[match[2]] ?? 1))
}

/**
 * 采集 Redis
 * @param {object} source 数据源
 * @returns {Promise<object>} 上下文
 */
export async function collectRedis(source) {
  const warnings = []
  const client = new RedisClient(source)
  const note = (message) => {
    warnings.push(message)
    reportLog('warn', message)
  }

  try {
    reportStep('连接数据库')

    await client.connect()

    if (source.password) {
      try {
        if (source.user) await client.command('AUTH', source.user, source.password)
        else await client.command('AUTH', source.password)
      } catch (error) {
        note(`AUTH 失败：${error.message}`)
      }
    }

    const database = Number(source.database)

    if (Number.isInteger(database) && database > 0) {
      try {
        await client.command('SELECT', database)
      } catch (error) {
        note(`SELECT ${database} 失败：${error.message}`)
      }
    }

    reportStep('读取 INFO')

    const info = parseInfo(await client.command('INFO'))
    const flat = info.flat
    const version = `Redis ${flat.redis_version ?? ''}`.trim()
    const mode = flat.redis_mode ?? 'standalone'

    reportLog('info', `${version}，模式 ${mode}`)

    reportStep('读取运行配置')

    const config = {}

    try {
      const names = ['maxmemory', 'maxmemory-policy', 'appendonly', 'save', 'timeout', 'maxclients', 'bind', 'protected-mode', 'requirepass', 'appendfsync', 'tcp-keepalive']
      let reply = []

      try {
        // Redis 7 才支持一次 GET 多个参数
        reply = await client.command('CONFIG', 'GET', ...names)
      } catch {
        for (const name of names) {
          try {
            const single = await client.command('CONFIG', 'GET', name)

            reply.push(...(single ?? []))
          } catch {
            // 单参数也读不到就跳过，例如 ACL 限制
          }
        }
      }

      for (let index = 0; index + 1 < (reply?.length ?? 0); index += 2) config[reply[index]] = reply[index + 1]
    } catch (error) {
      note(`读取配置：${error.message}（账号可能没有 CONFIG 权限）`)
    }

    // 密码只用于判断是否设置，绝不回传
    const requirepassSet = Boolean(config.requirepass)

    delete config.requirepass

    reportStep('读取键空间')

    let dbSize = 0

    try {
      dbSize = num(await client.command('DBSIZE'))
    } catch (error) {
      note(`读取 DBSIZE：${error.message}`)
    }

    const keyspace = {}

    for (const [key, value] of Object.entries(flat)) {
      if (!/^db\d+$/.test(key)) continue

      const parts = String(value).split(',').reduce((out, item) => {
        const [name, raw] = item.split('=')

        if (name) out[name] = num(raw)

        return out
      }, {})

      keyspace[key] = { keys: parts.keys ?? 0, expires: parts.expires ?? 0, avgTtl: parts.avg_ttl ?? 0 }
    }

    reportStep('读取慢日志')

    let slowlogLen = 0
    let slowlog = []

    try {
      slowlogLen = num(await client.command('SLOWLOG', 'LEN'))
    } catch (error) {
      note(`读取慢日志：${error.message}`)
    }

    try {
      const reply = await client.command('SLOWLOG', 'GET', 5)

      slowlog = (reply ?? []).map((entry) => ({
        id: entry?.[0],
        at: num(entry?.[1]) * 1000,
        microseconds: num(entry?.[2]),
        command: String((entry?.[3] ?? []).join(' ')).slice(0, 200),
      }))
    } catch {
      // 没有权限就只保留条数
    }

    reportStep('读取客户端')

    let clients = { connected: num(flat.connected_clients), blocked: num(flat.blocked_clients), max: num(config.maxclients), list: [] }

    try {
      const list = String(await client.command('CLIENT', 'LIST') ?? '')

      clients.list = list.split('\n').filter(Boolean).slice(0, 20).map((line) => {
        const fields = {}

        for (const part of line.trim().split(' ')) {
          const index = part.indexOf('=')

          if (index > 0) fields[part.slice(0, index)] = part.slice(index + 1)
        }

        return { id: fields.id, addr: fields.addr, name: fields.name, age: num(fields.age), idle: num(fields.idle), cmd: fields.cmd }
      })
    } catch (error) {
      note(`读取客户端列表：${error.message}`)
    }

    reportStep('读取集群状态')

    let cluster = { enabled: flat.cluster_enabled === '1', state: '', slots: '' }

    if (cluster.enabled) {
      try {
        const text = String(await client.command('CLUSTER', 'INFO') ?? '')

        for (const line of text.split('\n')) {
          const [key, value] = line.trim().split(':')

          if (key === 'cluster_state') cluster.state = value
          if (key === 'cluster_slots_assigned') cluster.slots = value
        }
      } catch (error) {
        note(`读取 CLUSTER INFO：${error.message}`)
      }
    }

    const hits = num(flat.keyspace_hits)
    const misses = num(flat.keyspace_misses)
    const hitRate = hits + misses > 0 ? (hits / (hits + misses)) * 100 : null
    const usedMemory = num(flat.used_memory)
    const maxMemory = parseSize(flat.maxmemory ?? config.maxmemory)
    const memoryRatio = num(flat.mem_fragmentation_ratio)

    reportLog('info', `采集完成：${dbSize} 个键，内存 ${(usedMemory / 1024 ** 2).toFixed(1)} MB`)

    return {
      type: 'redis',
      label: source.name,
      host: source.host,
      port: source.port,
      database: source.database || '0',
      version,
      mode,
      os: flat.os,
      uptimeSec: num(flat.uptime_in_seconds),
      tcpPort: num(flat.tcp_port),
      config,
      requirepassSet,
      bind: String(config.bind ?? ''),
      protectedMode: config['protected-mode'] === 'yes',
      appendonly: config.appendonly === 'yes',
      saveRules: String(config.save ?? ''),
      maxmemoryPolicy: config['maxmemory-policy'] ?? '',
      maxclients: num(config.maxclients),
      usedMemory,
      usedMemoryRss: num(flat.used_memory_rss),
      usedMemoryPeak: num(flat.used_memory_peak),
      maxMemory,
      memoryRatio,
      connectedClients: num(flat.connected_clients),
      blockedClients: num(flat.blocked_clients),
      rejectedConnections: num(flat.rejected_connections),
      totalConnections: num(flat.total_connections_received),
      totalCommands: num(flat.total_commands_processed),
      opsPerSec: num(flat.instantaneous_ops_per_sec),
      expiredKeys: num(flat.expired_keys),
      evictedKeys: num(flat.evicted_keys),
      keyspaceHits: hits,
      keyspaceMisses: misses,
      hitRate,
      dbSize,
      keyspace,
      slowlogLen,
      slowlog,
      clients,
      persistence: {
        rdbLastStatus: flat.rdb_last_bgsave_status ?? '',
        rdbLastSaveAt: num(flat.rdb_last_save_time) * 1000,
        rdbChanges: num(flat.rdb_changes_since_last_save),
        rdbInProgress: flat.rdb_bgsave_in_progress === '1',
        aofEnabled: config.appendonly === 'yes',
        aofLastStatus: flat.aof_last_write_status ?? '',
        aofRewriteInProgress: flat.aof_rewrite_in_progress === '1',
      },
      replication: {
        role: flat.role ?? 'master',
        connectedSlaves: num(flat.connected_slaves),
        masterLinkStatus: flat.master_link_status ?? '',
        masterLastIoSecondsAgo: num(flat.master_last_io_seconds_ago),
        masterHost: flat.master_host ?? '',
        masterPort: num(flat.master_port),
        offset: num(flat.master_repl_offset ?? flat.slave_repl_offset),
      },
      cluster,
      warnings,
    }
  } finally {
    client.close()
  }
}

/**
 * 采集 Redis Cluster：先从种子节点拿 CLUSTER NODES，再逐主节点采集 INFO。
 * @param {object} source 数据源（任一节点即可）
 * @returns {Promise<object>} 上下文
 */
export async function collectRedisCluster(source) {
  const warnings = []
  const clients = []
  const note = (message) => {
    warnings.push(message)
    reportLog('warn', message)
  }
  const seed = new RedisClient(source)

  clients.push(seed)

  try {
    reportStep('连接种子节点')

    await seed.connect()

    if (source.password) {
      if (source.user) await seed.command('AUTH', source.user, source.password)
      else await seed.command('AUTH', source.password)
    }

    reportStep('读取集群拓扑')

    const text = String(await seed.command('CLUSTER', 'NODES') ?? '')
    const masters = []

    for (const line of text.split('\n')) {
      if (!line.trim()) continue

      const fields = line.trim().split(' ')
      const flags = fields[2] ?? ''
      const addr = String(fields[1] ?? '').split('@')[0]
      const [host, port] = addr.split(':')

      if (!flags.includes('master') || flags.includes('fail') || !host || !port) continue
      if (masters.some((item) => item.host === host && item.port === Number(port))) continue
      masters.push({ id: fields[0], host, port: Number(port), slots: fields.slice(8).join(' ') })
    }

    if (!masters.length) {
      note('CLUSTER NODES 未解析到主节点，回退为单节点采集')

      const single = await collectRedis(source)

      return { ...single, type: 'redis-cluster', cluster: { ...single.cluster, enabled: true, nodes: [] } }
    }

    reportLog('info', `发现 ${masters.length} 个主节点`)

    const nodes = []
    let usedMemory = 0
    let usedMemoryRss = 0
    let maxMemory = 0
    let connectedClients = 0
    let blockedClients = 0
    let opsPerSec = 0
    let totalCommands = 0
    let dbSize = 0
    let keys = 0
    let expires = 0
    let evictedKeys = 0
    let expiredKeys = 0
    let hits = 0
    let misses = 0
    let version = ''
    let uptimeSec = 0
    let clusterState = ''
    let slotsAssigned = ''
    let config = {}
    let persistence = null

    for (const master of masters.slice(0, 12)) {
      const client = new RedisClient({ ...source, host: master.host, port: master.port })

      clients.push(client)

      try {
        reportStep(`采集节点 ${master.host}:${master.port}`)

        await client.connect()

        if (source.password) {
          if (source.user) await client.command('AUTH', source.user, source.password)
          else await client.command('AUTH', source.password)
        }

        const info = parseInfo(await client.command('INFO'))
        const flat = info.flat
        const nodeDbSize = num(await client.command('DBSIZE').catch(() => 0))
        let nodeConfig = {}

        try {
          const names = ['maxmemory', 'maxmemory-policy', 'appendonly', 'save']
          const reply = await client.command('CONFIG', 'GET', ...names)

          for (let index = 0; index + 1 < (reply?.length ?? 0); index += 2) nodeConfig[reply[index]] = reply[index + 1]
        } catch (error) {
          note(`${master.host}:${master.port} 读取配置：${error.message}`)
        }

        const nodeMemory = num(flat.used_memory)
        const nodeMax = parseSize(flat.maxmemory ?? nodeConfig.maxmemory)

        usedMemory += nodeMemory
        usedMemoryRss += num(flat.used_memory_rss)
        maxMemory += nodeMax
        connectedClients += num(flat.connected_clients)
        blockedClients += num(flat.blocked_clients)
        opsPerSec += num(flat.instantaneous_ops_per_sec)
        totalCommands += num(flat.total_commands_processed)
        dbSize += nodeDbSize
        evictedKeys += num(flat.evicted_keys)
        expiredKeys += num(flat.expired_keys)
        hits += num(flat.keyspace_hits)
        misses += num(flat.keyspace_misses)
        version ||= `Redis ${flat.redis_version ?? ''}`.trim()
        uptimeSec = Math.max(uptimeSec, num(flat.uptime_in_seconds))

        const nodeKeys = (flat.db0 ?? '').split(',').reduce((out, item) => {
          const [name, raw] = item.split('=')

          if (name) out[name] = num(raw)

          return out
        }, {})

        keys += nodeKeys.keys ?? 0
        expires += nodeKeys.expires ?? 0
        config = { ...config, ...nodeConfig }
        persistence ||= {
          rdbLastStatus: flat.rdb_last_bgsave_status ?? '',
          rdbLastSaveAt: num(flat.rdb_last_save_time) * 1000,
          rdbChanges: 0,
          rdbInProgress: flat.rdb_bgsave_in_progress === '1',
          aofEnabled: nodeConfig.appendonly === 'yes',
          aofLastStatus: flat.aof_last_write_status ?? '',
          aofRewriteInProgress: flat.aof_rewrite_in_progress === '1',
        }

        nodes.push({
          host: master.host,
          port: master.port,
          role: flat.role ?? 'master',
          version: flat.redis_version ?? '',
          memoryMb: nodeMemory / 1024 ** 2,
          maxMemoryMb: nodeMax / 1024 ** 2,
          clients: num(flat.connected_clients),
          ops: num(flat.instantaneous_ops_per_sec),
          keys: nodeDbSize,
          uptimeSec: num(flat.uptime_in_seconds),
          slots: master.slots,
        })
      } catch (error) {
        note(`${master.host}:${master.port} 采集失败：${error.message}`)
        nodes.push({ host: master.host, port: master.port, role: 'master', error: error.message })
      }
    }

    try {
      const infoText = String(await seed.command('CLUSTER', 'INFO') ?? '')

      for (const line of infoText.split('\n')) {
        const [key, value] = line.trim().split(':')

        if (key === 'cluster_state') clusterState = value
        if (key === 'cluster_slots_assigned') slotsAssigned = value
      }
    } catch (error) {
      note(`读取 CLUSTER INFO：${error.message}`)
    }

    const ratio = maxMemory ? (usedMemory * 100) / maxMemory : null
    const hitRate = hits + misses > 0 ? (hits / (hits + misses)) * 100 : null

    return {
      type: 'redis-cluster',
      label: source.name,
      host: source.host,
      port: source.port,
      database: '0',
      version,
      mode: 'cluster',
      os: nodes[0]?.host ?? '',
      uptimeSec,
      tcpPort: num(nodes[0]?.port),
      config,
      requirepassSet: Boolean(source.password),
      bind: String(config.bind ?? ''),
      protectedMode: config['protected-mode'] === 'yes',
      appendonly: config.appendonly === 'yes',
      saveRules: String(config.save ?? ''),
      maxmemoryPolicy: config['maxmemory-policy'] ?? '',
      maxclients: num(config.maxclients),
      usedMemory,
      usedMemoryRss,
      usedMemoryPeak: usedMemory,
      maxMemory,
      memoryRatio: ratio,
      connectedClients,
      blockedClients,
      rejectedConnections: 0,
      totalConnections: connectedClients,
      totalCommands,
      opsPerSec,
      expiredKeys,
      evictedKeys,
      keyspaceHits: hits,
      keyspaceMisses: misses,
      hitRate,
      dbSize,
      keyspace: { db0: { keys, expires, avgTtl: 0 } },
      slowlogLen: 0,
      slowlog: [],
      clients: { connected: connectedClients, blocked: blockedClients, max: num(config.maxclients), list: [] },
      persistence,
      replication: { role: 'cluster', connectedSlaves: 0, masterLinkStatus: '', masterHost: '', masterPort: 0, offset: 0 },
      cluster: { enabled: true, state: clusterState, slots: slotsAssigned, nodes, masterCount: masters.length },
      warnings,
    }
  } finally {
    for (const client of clients) client.close()
  }
}

/**
 * 测试 Redis 连接
 * @param {object} source 数据源
 * @returns {Promise<{ok: boolean, message: string, version?: string, latencyMs?: number}>} 结果
 */
export async function testRedis(source) {
  const startedAt = Date.now()
  const client = new RedisClient(source)

  try {
    await client.connect()

    if (source.password) {
      if (source.user) await client.command('AUTH', source.user, source.password)
      else await client.command('AUTH', source.password)
    }

    const database = Number(source.database)

    if (Number.isInteger(database) && database > 0) await client.command('SELECT', database)

    const pong = await client.command('PING')
    const info = parseInfo(await client.command('INFO', 'server'))

    return {
      ok: pong === 'PONG',
      version: `Redis ${info.flat.redis_version ?? ''}`.trim(),
      latencyMs: Date.now() - startedAt,
      message: pong === 'PONG' ? '连接成功' : `PING 返回 ${pong}`,
    }
  } catch (error) {
    return { ok: false, message: error.message, latencyMs: Date.now() - startedAt }
  } finally {
    client.close()
  }
}