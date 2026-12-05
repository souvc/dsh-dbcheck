/**
 * MongoDB 巡检规则。
 * 上下文来自 lib/collect/mongodb.js：security、connections、wiredTiger、repl、collections、currentOps。
 */
import { num, pct, round } from '../util.js'

export const MONGODB_RULES = [
  {
    id: 'MONGO-AUTH-01',
    dimension: 'security',
    title: '未开启认证授权',
    evaluate(ctx) {
      if (String(ctx.security?.authorization ?? '').toLowerCase() !== 'disabled') return null

      return {
        severity: 'high',
        detail: 'MongoDB 未开启 security.authorization，任何能连到端口的客户端都可以读写全部数据。',
        evidence: `getCmdLineOpts.security.authorization=${ctx.security?.authorization ?? 'disabled'}`,
        recommendation: '开启 authorization 并创建最小权限业务账号；先在从节点/测试环境验证账号，再滚动重启。',
      }
    },
  },
  {
    id: 'MONGO-CONN-01',
    dimension: 'availability',
    title: '连接数接近上限',
    evaluate(ctx) {
      const current = num(ctx.connections?.current)
      const available = num(ctx.connections?.available)

      if (!current) return null

      const ratio = pct(current, current + available)

      if (ratio < 75) return null

      return {
        severity: ratio >= 90 ? 'high' : 'medium',
        detail: `当前连接 ${current}，剩余可用 ${available}（占用 ${round(ratio)}%）。连接耗尽后新请求会直接失败。`,
        evidence: `serverStatus.connections：current=${current} available=${available}`,
        recommendation: '检查应用连接池上限与泄漏；确认 maxIncomingConnections 与文件描述符限制是否合理。',
      }
    },
  },
  {
    id: 'MONGO-CACHE-01',
    dimension: 'performance',
    title: 'WiredTiger 缓存压力大',
    evaluate(ctx) {
      const dirty = ctx.wiredTiger?.cacheDirtyPct
      const used = ctx.wiredTiger?.cacheUsedPct

      if ((dirty === null || dirty === undefined) && (used === null || used === undefined)) return null

      if (num(dirty) < 20 && num(used) < 95) return null

      return {
        severity: num(dirty) >= 30 || num(used) >= 98 ? 'high' : 'medium',
        detail: `WiredTiger 缓存已用 ${round(used)}%，脏页占比 ${round(dirty)}%。脏页过高会触发应用线程参与刷盘，写入延迟明显上升。`,
        evidence: `cacheUsed=${round(ctx.wiredTiger?.cacheUsedMb)}MB / ${round(ctx.wiredTiger?.cacheMaxMb)}MB，dirty=${round(ctx.wiredTiger?.cacheDirtyMb)}MB`,
        recommendation: '确认 working set 是否超过内存；检查是否有大范围扫描/批量写入，必要时扩容内存或拆分实例。',
      }
    },
  },
  {
    id: 'MONGO-REPL-01',
    dimension: 'availability',
    title: '副本集成员不健康',
    evaluate(ctx) {
      if (!ctx.repl?.configured || !num(ctx.repl?.down)) return null

      return {
        severity: 'high',
        detail: `副本集 ${ctx.repl.set ?? ''} 有 ${ctx.repl.down} 个成员 health=0，当前 primary=${ctx.repl.primary || '无'}。`,
        evidence: (ctx.repl.members ?? []).map((item) => `${item.name}=${item.state}/health ${item.health}`).join('，'),
        recommendation: '检查故障节点进程、网络与磁盘；确认副本集仍有多数派可选举，避免误操作导致无法选主。',
        fixSql: 'rs.status()',
      }
    },
  },
  {
    id: 'MONGO-REPL-02',
    dimension: 'availability',
    title: '从节点复制延迟过高',
    evaluate(ctx) {
      if (!ctx.repl?.configured) return null

      const lag = num(ctx.repl?.lagSec)

      if (lag < 60) return null

      return {
        severity: lag >= 300 ? 'high' : 'medium',
        detail: `副本集最大复制延迟 ${round(lag / 60)} 分钟，从节点读到的数据可能明显落后。`,
        evidence: (ctx.repl.members ?? []).map((item) => `${item.name}=${item.lagSec ?? '-'}s`).join('，'),
        recommendation: '检查从节点 IO/CPU、oplog 大小与网络；延迟持续增大时先摘除读流量。',
        fixSql: 'rs.printSecondaryReplicationInfo()',
      }
    },
  },
  {
    id: 'MONGO-LONG-01',
    dimension: 'performance',
    title: '存在长时间运行的操作',
    evaluate(ctx) {
      const ops = (ctx.currentOps ?? []).filter((item) => num(item.secs) >= 60)

      if (!ops.length) return null

      const top = ops[0]

      return {
        severity: num(top.secs) >= 600 ? 'high' : 'medium',
        detail: `${ops.length} 个操作运行超过 60 秒，最长 ${round(num(top.secs) / 60)} 分钟（${top.op} ${top.ns ?? ''}）。`,
        evidence: ops.slice(0, 5).map((item) => `${item.op} ${item.ns ?? ''} ${item.secs}s`).join('；'),
        recommendation: '结合 currentOp 与慢查询日志确认是否缺索引/全表扫描；必要时在业务低峰 killOp。',
        fixSql: 'db.currentOp({ active: true, secs_running: { $gte: 60 } })',
      }
    },
  },
  {
    id: 'MONGO-JS-01',
    dimension: 'security',
    title: '服务端 JavaScript 未禁用',
    evaluate(ctx) {
      if (ctx.security?.javascriptEnabled !== true) return null

      return {
        severity: 'low',
        detail: 'security.javascriptEnabled 仍开启，$where、mapReduce 等服务器端 JS 可被用于消耗 CPU 或绕过部分查询限制。',
        evidence: `javascriptEnabled=${ctx.security?.javascriptEnabled}`,
        recommendation: '业务不依赖服务器端 JS 时，在配置中设置 security.javascriptEnabled: false。',
      }
    },
  },
  {
    id: 'MONGO-INDEX-01',
    dimension: 'performance',
    title: '索引体积超过数据体积',
    evaluate(ctx) {
      const risky = (ctx.collections ?? []).filter((item) => num(item.count) > 10000 && num(item.indexSizeMb) > Math.max(64, num(item.sizeMb) * 1.2))

      if (!risky.length) return null

      const top = risky.sort((a, b) => num(b.indexSizeMb) - num(a.indexSizeMb))[0]

      return {
        severity: 'low',
        detail: `${risky.length} 个集合索引体积超过数据体积 1.2 倍，最大 ${top.db}.${top.name}：数据 ${round(top.sizeMb)} MB / 索引 ${round(top.indexSizeMb)} MB。`,
        evidence: risky.slice(0, 5).map((item) => `${item.db}.${item.name}=${round(item.indexSizeMb)}MB`).join('，'),
        recommendation: '用 $indexStats 找出长期未使用的索引并评估删除，降低写入放大与内存占用。',
      }
    },
  },
  {
    id: 'MONGO-INDEX-02',
    dimension: 'performance',
    title: '大集合没有索引',
    evaluate(ctx) {
      const risky = (ctx.collections ?? []).filter((item) => num(item.count) > 1000 && num(item.indexes) <= 1)

      if (!risky.length) return null

      return {
        severity: 'medium',
        detail: `${risky.length} 个集合超过 1000 条文档但只有默认 _id 索引，按业务字段查询会走全集合扫描。`,
        evidence: risky.slice(0, 5).map((item) => `${item.db}.${item.name}=${item.count} 文档/${item.indexes} 索引`).join('，'),
        recommendation: '按实际查询条件建立复合索引，注意 ESR 原则（等值→排序→范围）。',
      }
    },
  },
  {
    id: 'MONGO-TLS-01',
    dimension: 'security',
    title: '未启用 TLS',
    evaluate(ctx) {
      if (String(ctx.security?.tlsMode ?? '').toLowerCase() === 'requiretls') return null

      return {
        severity: 'low',
        detail: '连接未强制 TLS，跨网络访问时账号口令与数据可能被嗅探。',
        evidence: `net.tls.mode=${ctx.security?.tlsMode || '未配置'}`,
        recommendation: '在 MongoDB 配置 TLS 证书并设置 net.tls.mode: requireTLS，客户端同步开启 tls。',
      }
    },
  },
]