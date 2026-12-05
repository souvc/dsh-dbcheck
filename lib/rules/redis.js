/**
 * Redis 巡检规则。
 * 上下文来自 lib/collect/redis.js：config / usedMemory / maxMemory / keyspaceHits /
 * evictedKeys / connectivity / persistence / replication / cluster / slowlog。
 */
import { bytes, num, pct, round } from '../util.js'

/**
 * 是否显式配了密码
 * @param {object} ctx 上下文
 * @returns {boolean} 是否
 */
function hasPassword(ctx) {
  return Boolean(ctx.requirepassSet)
}

export const REDIS_RULES = [
  {
    id: 'RD-MEM-01',
    dimension: 'availability',
    title: '内存使用率接近上限',
    evaluate(ctx) {
      const max = num(ctx.maxMemory)
      const used = num(ctx.usedMemory)

      if (!max || !used) return null

      const ratio = pct(used, max)

      if (ratio < 70) return null

      return {
        severity: ratio >= 85 ? 'high' : 'medium',
        detail: `已用内存 ${bytes(used)} / maxmemory ${bytes(max)}（${round(ratio)}%）。达到上限后按淘汰策略删键，或直接对写入返回 OOM。`,
        evidence: `INFO memory：used_memory=${used}，CONFIG maxmemory=${max}，策略 ${ctx.maxmemoryPolicy || '—'}`,
        recommendation: '先确认是业务增长还是键未设过期；缓存场景用 allkeys-lru，会话场景用 volatile-ttl，并预留 20% 余量。',
        fixSql: 'redis-cli --bigkeys\nredis-cli info memory | grep used_memory_human',
      }
    },
  },
  {
    id: 'RD-MEM-02',
    dimension: 'config',
    title: '未设置 maxmemory 上限',
    evaluate(ctx) {
      if (num(ctx.maxMemory) > 0) return null

      return {
        severity: 'medium',
        detail: `maxmemory=0，内存不设上限，Redis 会一直申请直到被系统 OOM Killer 杀掉，表现为进程突然消失。`,
        evidence: `used_memory=${bytes(ctx.usedMemory)}，maxmemory=0`,
        recommendation: '按实例规格设置 maxmemory（建议为物理内存的 70%~75%），并明确淘汰策略。',
        fixSql: 'CONFIG SET maxmemory 4gb\nCONFIG SET maxmemory-policy allkeys-lru',
      }
    },
  },
  {
    id: 'RD-MEM-03',
    dimension: 'performance',
    title: '内存碎片率偏高',
    evaluate(ctx) {
      const ratio = num(ctx.memoryRatio)

      if (!ratio || ratio < 1.5) return null

      return {
        severity: ratio >= 2 ? 'medium' : 'low',
        detail: `mem_fragmentation_ratio=${ratio}，RSS 占用 ${bytes(ctx.usedMemoryRss)} 明显大于实际数据 ${bytes(ctx.usedMemory)}，大量反复增删键会导致碎片累积。`,
        evidence: `INFO memory：used_memory_rss=${ctx.usedMemoryRss}，used_memory=${ctx.usedMemory}`,
        recommendation: '开启 activedefrag，或在低峰做一次主从切换让新主节点重建内存。',
        fixSql: 'CONFIG SET activedefrag yes\nINFO memory | grep mem_fragmentation_ratio',
      }
    },
  },
  {
    id: 'RD-EVICT-01',
    dimension: 'performance',
    title: '已发生键淘汰',
    evaluate(ctx) {
      const evicted = num(ctx.evictedKeys)

      if (!evicted) return null

      return {
        severity: evicted > 1000 ? 'high' : 'medium',
        detail: `累计淘汰 ${evicted} 个键（策略 ${ctx.maxmemoryPolicy || '—'}）。被淘汰的键可能是业务仍在读的数据，表现为缓存穿透、命中率骤降。`,
        evidence: `INFO stats：evicted_keys=${evicted}`,
        recommendation: '区分「可丢缓存」与「不可丢数据」：缓存类设过期时间 + allkeys-lru；不可丢的数据不应放在有淘汰策略的实例里。',
        fixSql: 'INFO stats | grep evicted_keys\nCONFIG GET maxmemory-policy',
      }
    },
  },
  {
    id: 'RD-HIT-01',
    dimension: 'performance',
    title: '缓存命中率偏低',
    evaluate(ctx) {
      const hits = num(ctx.keyspaceHits)
      const misses = num(ctx.keyspaceMisses)

      if (hits + misses < 1000) return null

      const ratio = num(ctx.hitRate)

      if (ratio >= 80) return null

      return {
        severity: ratio < 60 ? 'medium' : 'low',
        detail: `命中率 ${round(ratio)}%（命中 ${hits} / 未命中 ${misses}）。低命中率意味着大量请求穿透到数据库。`,
        evidence: `INFO stats：keyspace_hits=${hits}，keyspace_misses=${misses}`,
        recommendation: '排查是否有大量一次性 key、过期时间过于集中，或键名拼装错误导致永远查不到。',
        fixSql: 'INFO stats | grep keyspace_\n-- 观察实时命中\nredis-cli --stat',
      }
    },
  },
  {
    id: 'RD-CONN-01',
    dimension: 'availability',
    title: '连接数接近 maxclients',
    evaluate(ctx) {
      const max = num(ctx.maxclients)
      const current = num(ctx.connectedClients)

      if (!max || !current) return null

      const ratio = pct(current, max)

      if (ratio < 75) return null

      return {
        severity: ratio >= 90 ? 'high' : 'medium',
        detail: `当前连接 ${current}/${max}（${round(ratio)}%）。达到 maxclients 后新连接会收到 ERR max number of clients reached。`,
        evidence: `INFO clients：connected_clients=${current}，CONFIG maxclients=${max}`,
        recommendation: '检查客户端是否复用连接池、是否有连接泄漏（CLIENT LIST 里 idle 很大的连接）；必要时调大 maxclients 并同步调高文件句柄上限。',
        fixSql: 'CLIENT LIST\nCONFIG SET maxclients 20000',
      }
    },
  },
  {
    id: 'RD-CONN-02',
    dimension: 'availability',
    title: '存在被拒绝的连接',
    evaluate(ctx) {
      const rejected = num(ctx.rejectedConnections)

      if (!rejected) return null

      return {
        severity: 'medium',
        detail: `累计拒绝连接 ${rejected} 次，通常是超过 maxclients 或协议错误。`,
        evidence: `INFO stats：rejected_connections=${rejected}`,
        recommendation: '结合 CLIENT LIST 与客户端日志定位来源，优先修连接池上限而不是无限调大服务端。',
      }
    },
  },
  {
    id: 'RD-BLOCK-01',
    dimension: 'performance',
    title: '存在阻塞的客户端',
    evaluate(ctx) {
      const blocked = num(ctx.blockedClients)

      if (!blocked) return null

      return {
        severity: blocked > 10 ? 'high' : 'low',
        detail: `${blocked} 个客户端处于阻塞状态（BLPOP / BRPOP / WAIT 等）。Redis 单线程处理命令，阻塞命令占着连接但并不空闲。`,
        evidence: `INFO clients：blocked_clients=${blocked}`,
        recommendation: '确认阻塞命令是否设置了合理超时，避免无限期 BLPOP 堆积。',
        fixSql: 'CLIENT LIST | grep -E "cmd=(blpop|brpop|wait)"',
      }
    },
  },
  {
    id: 'RD-PERSIST-01',
    dimension: 'availability',
    title: 'RDB 持久化失败',
    evaluate(ctx) {
      const status = ctx.persistence?.rdbLastStatus

      if (!status || status === 'ok') return null

      return {
        severity: 'high',
        detail: `最近一次 RDB 落盘状态为 ${status}。持续失败意味着重启会丢大量数据，常见原因是磁盘满、目录无写权限或 fork 失败。`,
        evidence: `INFO persistence：rdb_last_bgsave_status=${status}，rdb_changes_since_last_save=${ctx.persistence?.rdbChanges ?? 0}`,
        recommendation: '检查 dir 目录权限与磁盘余量、vm.overcommit_memory 是否为 1；修好后手动 BGSAVE 验证。',
        fixSql: 'CONFIG GET dir\nBGSAVE\nINFO persistence | grep rdb_last',
      }
    },
  },
  {
    id: 'RD-PERSIST-02',
    dimension: 'config',
    title: '未开启任何持久化',
    evaluate(ctx) {
      const aof = Boolean(ctx.persistence?.aofEnabled)
      const save = String(ctx.saveRules ?? '').trim()

      if (aof || (save && save !== '""')) return null

      return {
        severity: 'medium',
        detail: 'appendonly=no 且 save 为空，Redis 只存在内存里，进程重启或主节点故障会丢掉全部数据。',
        evidence: `CONFIG：appendonly=no，save=${save || '(空)'}`,
        recommendation: '缓存可以接受丢失，但要显式确认；有业务数据时至少开 AOF everysec，并按需保留 RDB 快照。',
        fixSql: 'CONFIG SET appendonly yes\nCONFIG SET appendfsync everysec',
      }
    },
  },
  {
    id: 'RD-PERSIST-03',
    dimension: 'config',
    title: 'AOF 写入状态异常',
    evaluate(ctx) {
      const status = ctx.persistence?.aofLastStatus

      if (!ctx.persistence?.aofEnabled || !status || status === 'ok') return null

      return {
        severity: 'high',
        detail: `AOF 最近写入状态为 ${status}，写入可能已失败，恢复时会丢最后一段数据。`,
        evidence: `INFO persistence：aof_last_write_status=${status}`,
        recommendation: '检查磁盘空间与文件系统只读挂载，恢复后确认 aof_rewrite_in_progress 已结束。',
      }
    },
  },
  {
    id: 'RD-SEC-01',
    dimension: 'security',
    title: '实例对外暴露且无密码',
    evaluate(ctx) {
      if (hasPassword(ctx)) return null

      const bind = String(ctx.bind ?? '')
      const exposed = bind.includes('0.0.0.0') || bind.includes('::') || !bind || ctx.protectedMode === false

      if (!exposed) return null

      return {
        severity: bind.includes('0.0.0.0') && ctx.protectedMode === false ? 'high' : 'medium',
        detail: `未设置 requirepass，且监听 ${bind || '全部地址'}${ctx.protectedMode === false ? '、protected-mode 已关闭' : ''}。Redis 未授权访问是最常见的入侵入口，可直接写计划任务或清库。`,
        evidence: `CONFIG：bind=${bind || '(默认)'}，protected-mode=${ctx.protectedMode ? 'yes' : 'no'}，requirepass 未设置`,
        recommendation: '设置强密码、bind 内网地址、开启 protected-mode，并在安全组只放行应用服务器；Redis 6+ 建议用 ACL 分账号。',
        fixSql: 'CONFIG SET requirepass "强密码"\nCONFIG SET protected-mode yes\n# redis.conf\nbind 10.0.0.10\nrequirepass 强密码',
      }
    },
  },
  {
    id: 'RD-SEC-02',
    dimension: 'security',
    title: '未设置访问密码',
    evaluate(ctx) {
      if (hasPassword(ctx)) return null

      // 已由对外暴露那条覆盖，这里只处理内网无密码
      const bind = String(ctx.bind ?? '')
      const exposed = bind.includes('0.0.0.0') || bind.includes('::') || !bind || ctx.protectedMode === false

      if (exposed) return null

      return {
        severity: 'low',
        detail: `监听 ${bind}（内网）但未设置密码，同网段任何主机都能直接读写。`,
        evidence: `CONFIG bind=${bind}，requirepass 未设置`,
        recommendation: '内网也建议开启密码或 ACL，至少给运维与业务分配不同账号。',
      }
    },
  },
  {
    id: 'RD-SEC-03',
    dimension: 'config',
    title: '空闲连接不会超时释放',
    evaluate(ctx) {
      const timeout = num(ctx.config?.timeout)

      if (timeout !== 0) return null

      return {
        severity: 'low',
        detail: 'timeout=0，空闲客户端连接永不超时，连接泄漏时会一直累积到 maxclients。',
        evidence: 'CONFIG timeout=0',
        recommendation: '设置 300 秒左右的空闲超时，让客户端连接池自己重连。',
        fixSql: 'CONFIG SET timeout 300',
      }
    },
  },
  {
    id: 'RD-REPL-01',
    dimension: 'availability',
    title: '主从复制断开',
    evaluate(ctx) {
      const replication = ctx.replication ?? {}

      if (replication.role !== 'slave' && replication.role !== 'replica') return null
      if (!replication.masterLinkStatus || replication.masterLinkStatus === 'up') return null

      return {
        severity: 'high',
        detail: `当前节点是从节点，master_link_status=${replication.masterLinkStatus}，主节点 ${replication.masterHost}:${replication.masterPort} 的增量数据没有同步过来。`,
        evidence: `INFO replication：role=${replication.role}，master_link_status=${replication.masterLinkStatus}`,
        recommendation: '检查主节点是否存活、网络与认证（masterauth）是否正确；恢复后确认 offset 追平。',
        fixSql: 'INFO replication\n-- 必要时重建复制\nREPLICAOF <master-host> <master-port>',
      }
    },
  },
  {
    id: 'RD-REPL-02',
    dimension: 'availability',
    title: '从节点复制延迟',
    evaluate(ctx) {
      const replication = ctx.replication ?? {}

      if (replication.role !== 'slave' && replication.role !== 'replica') return null

      const lag = num(replication.masterLastIoSecondsAgo)

      if (lag < 30) return null

      return {
        severity: lag > 300 ? 'high' : 'medium',
        detail: `从节点已 ${lag} 秒没有从主节点收到数据（master_last_io_seconds_ago=${lag}）。读到旧数据的风险随延迟线性上升。`,
        evidence: `INFO replication：master_last_io_seconds_ago=${lag}`,
        recommendation: '查看主节点是否在做大 key 删除 / 全量同步，网络是否有抖动；从节点配置 replica-serve-stale-data no 可避免读到过期数据。',
      }
    },
  },
  {
    id: 'RD-REPL-03',
    dimension: 'availability',
    title: '主节点没有从节点',
    evaluate(ctx) {
      const replication = ctx.replication ?? {}

      if (replication.role !== 'master') return null
      if (num(replication.connectedSlaves) > 0) return null

      return {
        severity: 'low',
        detail: '当前是主节点但没有任何从节点，主节点故障时无法切换，只能等重启或丢数据。',
        evidence: `INFO replication：role=master，connected_slaves=0`,
        recommendation: '至少挂一个从节点 + 哨兵，或使用 Redis Cluster / 云托管高可用版。',
      }
    },
  },
  {
    id: 'RD-CLUSTER-01',
    dimension: 'availability',
    title: '集群状态异常',
    evaluate(ctx) {
      if (!ctx.cluster?.enabled) return null

      const state = String(ctx.cluster.state ?? '')
      const failed = (ctx.cluster.nodes ?? []).filter((node) => node.error)

      if (state === 'ok' && !failed.length) return null

      const detail = state === 'ok'
        ? `cluster_state=ok，但 ${failed.length} 个主节点采集失败：${failed.map((node) => `${node.host}:${node.port}（${node.error}）`).join('、')}。这些分片的槽位仍可能对外服务，但当前巡检看不到真实负载。`
        : `cluster_enabled=1，但 cluster_state=${state || '未知'}，部分槽位可能不可用，客户端会收到 CLUSTERDOWN。`

      return {
        severity: state === 'ok' ? (failed.length > 1 ? 'high' : 'medium') : 'high',
        detail,
        evidence: `CLUSTER INFO：cluster_state=${state}，已分配槽位 ${ctx.cluster.slots ?? '—'}；节点失败 ${failed.length} 个`,
        recommendation: '用 CLUSTER NODES 查看失联节点，确认是否槽位未完全分配、节点宕机或网络不通。',
        fixSql: 'CLUSTER INFO\nCLUSTER NODES',
      }
    },
  },
  {
    id: 'RD-SLOW-01',
    dimension: 'performance',
    title: '慢日志偏多',
    evaluate(ctx) {
      const slow = num(ctx.slowlogLen)
      const worst = (ctx.slowlog ?? []).sort((left, right) => right.microseconds - left.microseconds)[0]

      if (slow < 50 && !(worst && worst.microseconds > 100_000)) return null

      return {
        severity: slow > 500 || (worst && worst.microseconds > 500_000) ? 'medium' : 'low',
        detail: worst
          ? `慢日志累计 ${slow} 条，最慢一条 ${round(worst.microseconds / 1000)} ms：${worst.command || '—'}`
          : `慢日志累计 ${slow} 条，建议抽样确认是否存在 O(N) 命令。`,
        evidence: worst ? `SLOWLOG GET：${worst.microseconds}us，命令 ${worst.command}` : `SLOWLOG LEN=${slow}`,
        recommendation: '避免 KEYS / HGETALL 大 hash / SMEMBERS 大集合；批量操作用 SCAN 分批，命令耗时要和慢日志阈值对齐。',
        fixSql: 'SLOWLOG GET 10\nCONFIG SET slowlog-log-slower-than 10000',
      }
    },
  },
  {
    id: 'RD-CAP-01',
    dimension: 'capacity',
    title: '单库键数量过大',
    evaluate(ctx) {
      const dbs = Object.entries(ctx.keyspace ?? {}).filter(([, item]) => num(item.keys) > 5_000_000)

      if (!dbs.length) return null

      const [name, item] = dbs.sort((left, right) => num(right[1].keys) - num(left[1].keys))[0]

      return {
        severity: 'low',
        detail: `${name} 有 ${item.keys} 个键。单实例键过多会拉长全量遍历、持久化与主从同步时间。`,
        evidence: `INFO keyspace：${name} keys=${item.keys}，expires=${item.expires}`,
        recommendation: '确认是否可以按业务拆实例或分库；大批量过期键建议打散过期时间，避免集中删除造成卡顿。',
      }
    },
  },
]

export default REDIS_RULES