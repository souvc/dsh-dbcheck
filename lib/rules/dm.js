/**
 * 达梦 DM8 巡检规则。
 * 上下文来自 lib/collect/dm.js：tablespaces、sessions、longQueries、lockWaits、invalidObjects、backups 等。
 */
import { num, pct, round } from '../util.js'

/**
 * 取参数
 * @param {object} ctx 上下文
 * @param {string} name 名称
 * @returns {number} 值
 */
function param(ctx, name) {
  return num(ctx.params?.[name])
}

export const DM_RULES = [
  {
    id: 'DM-TBS-01',
    dimension: 'capacity',
    title: '表空间使用率过高',
    evaluate(ctx) {
      const risky = (ctx.tablespaces ?? []).filter((item) => num(item.usedPct) >= 85).sort((a, b) => num(b.usedPct) - num(a.usedPct))

      if (!risky.length) return null

      const top = risky[0]

      return {
        severity: num(top.usedPct) >= 95 ? 'high' : 'medium',
        detail: `${risky.length} 个表空间使用率超过 85%，最高 ${top.name} 已用 ${round(top.usedPct)}%（${round(top.totalMb)} MB）。`,
        evidence: risky.slice(0, 5).map((item) => `${item.name}=${round(item.usedPct)}%`).join('，'),
        recommendation: '确认数据文件是否自动扩展；按增长趋势扩容，避免 SYSTEM/TEMP 表空间写满。',
        fixSql: "SELECT TABLESPACE_NAME, TOTAL_SIZE, USED_SIZE FROM DBA_TABLESPACES ORDER BY USED_SIZE DESC;",
      }
    },
  },
  {
    id: 'DM-SESS-01',
    dimension: 'availability',
    title: '会话数接近上限',
    evaluate(ctx) {
      const max = num(ctx.sessions?.max) || param(ctx, 'max_sessions')
      const current = num(ctx.sessions?.total)

      if (!max || !current) return null

      const ratio = pct(current, max)

      if (ratio < 75) return null

      return {
        severity: ratio >= 90 ? 'high' : 'medium',
        detail: `当前会话 ${current}/${max}（${round(ratio)}%），接近 MAX_SESSIONS 上限后新连接会被拒绝。`,
        evidence: `V$SESSIONS 总数=${current}，MAX_SESSIONS=${max}`,
        recommendation: '检查应用连接池与空闲会话，必要时调整 MAX_SESSIONS 并同步评估内存占用。',
        fixSql: 'SELECT USER_NAME, STATE, COUNT(*) FROM V$SESSIONS GROUP BY USER_NAME, STATE ORDER BY 3 DESC;',
      }
    },
  },
  {
    id: 'DM-LONG-01',
    dimension: 'performance',
    title: '存在长查询',
    evaluate(ctx) {
      const list = (ctx.longQueries ?? []).filter((item) => num(item.seconds) >= 300)

      if (!list.length) return null

      return {
        severity: num(list[0].seconds) >= 1800 ? 'high' : 'medium',
        detail: `${list.length} 个活动会话持续超过 5 分钟，最长 ${round(num(list[0].seconds) / 60)} 分钟（SESS_ID ${list[0].sessionId}，用户 ${list[0].user ?? '-'}）。`,
        evidence: list.slice(0, 5).map((item) => `SESS ${item.sessionId} ${round(num(item.seconds))}s ${item.ip ?? ''}`).join('；'),
        recommendation: '查看会话正在执行的 SQL 与执行计划，确认是否缺索引或统计信息过期；非必要长事务拆批提交。',
      }
    },
  },
  {
    id: 'DM-LOCK-01',
    dimension: 'performance',
    title: '存在锁等待',
    evaluate(ctx) {
      const waits = ctx.lockWaits ?? []

      if (!waits.length) return null

      const max = Math.max(...waits.map((item) => num(item.waitMs)))

      return {
        severity: waits.length >= 5 || max >= 30000 ? 'high' : 'medium',
        detail: `${waits.length} 个事务在等待锁，最长已等待 ${round(max / 1000)} 秒。`,
        evidence: waits.slice(0, 5).map((item) => `waiter ${item.waiter} ← blocker ${item.blocker} ${round(num(item.waitMs) / 1000)}s`).join('；'),
        recommendation: '定位 blocker 会话并确认业务可否提交；避免长事务与大批量更新在同一对象上并发。',
        fixSql: 'SELECT * FROM V$TRXWAIT ORDER BY WAIT_TIME DESC;',
      }
    },
  },
  {
    id: 'DM-INVALID-01',
    dimension: 'availability',
    title: '存在无效对象',
    evaluate(ctx) {
      const count = num(ctx.invalidCount)

      if (count <= 0) return null

      return {
        severity: count >= 10 ? 'medium' : 'low',
        detail: `${count} 个业务对象处于 INVALID 状态，调用时会直接报错。`,
        evidence: (ctx.invalidObjects ?? []).slice(0, 5).map((item) => `${item.owner}.${item.type}=${item.count}`).join('，'),
        recommendation: '确认是否升级/DDL 后未重新编译；对无效对象执行重新编译并检查依赖。',
        fixSql: "SELECT OWNER, OBJECT_NAME, OBJECT_TYPE FROM DBA_OBJECTS WHERE STATUS='INVALID';",
      }
    },
  },
  {
    id: 'DM-ARCH-01',
    dimension: 'availability',
    title: '未开启归档模式',
    evaluate(ctx) {
      const mode = String(ctx.databaseInfo?.archMode ?? ctx.archive?.mode ?? '').toUpperCase()

      if (['Y', 'YES', '1', 'ARCHIVELOG', 'OPEN'].includes(mode)) return null

      return {
        severity: 'high',
        detail: '数据库未开启归档，只能做冷备；介质损坏时无法恢复到最近一次全备之后的时点。',
        evidence: `ARCH_MODE=${mode || '未知'}`,
        recommendation: '配置归档目录并开启归档，随后建立定期全备 + 归档备份策略。',
      }
    },
  },
  {
    id: 'DM-BACKUP-01',
    dimension: 'availability',
    title: '近期没有成功备份',
    evaluate(ctx) {
      const list = ctx.backups ?? []
      const last = list.length ? new Date(list[0].time).getTime() : 0
      const days = last ? (Date.now() - last) / 86400000 : null

      if (days !== null && days <= 7) return null

      return {
        severity: days === null || days > 30 ? 'high' : 'medium',
        detail: days === null ? '没有查到备份记录。' : `最近一次备份在 ${round(days)} 天前，超过 7 天。`,
        evidence: list.slice(0, 3).map((item) => `${item.name} ${item.time}`).join('；') || 'V$BACKUPSET 无记录',
        recommendation: '检查备份作业与备份目录空间，至少每周全备、每日增量，并定期验证可恢复性。',
      }
    },
  },
  {
    id: 'DM-BUF-01',
    dimension: 'performance',
    title: '缓冲池偏小',
    evaluate(ctx) {
      const total = num(ctx.bufferTotalMb)

      if (!total || total >= 1024) return null

      return {
        severity: total < 256 ? 'medium' : 'low',
        detail: `缓冲池合计 ${round(total)} MB，对生产库偏小；缓存不足会把读压力推到磁盘。`,
        evidence: (ctx.bufferPools ?? []).map((item) => `${item.name}=${round(item.sizeMb)}MB`).join('，'),
        recommendation: '结合物理内存与命中率评估 BUFFER 参数，调整后需重启实例。',
      }
    },
  },
  {
    id: 'DM-PWD-01',
    dimension: 'security',
    title: '口令策略过弱',
    evaluate(ctx) {
      const policy = param(ctx, 'pwd_policy')

      if (policy >= 2) return null

      return {
        severity: 'medium',
        detail: `PWD_POLICY=${policy}，未启用足够的口令复杂度/失败锁定策略，弱口令风险较高。`,
        evidence: `V$PARAMETER.PWD_POLICY=${policy}`,
        recommendation: '将 PWD_POLICY 设置为 2 或更高（启用复杂度与锁定），并检查业务账号是否使用弱口令。',
      }
    },
  },
  {
    id: 'DM-PROC-01',
    dimension: 'config',
    title: 'MAX_SESSIONS 偏小',
    evaluate(ctx) {
      const max = param(ctx, 'max_sessions')

      if (!max || max >= 300) return null

      return {
        severity: max < 150 ? 'medium' : 'low',
        detail: `MAX_SESSIONS=${max}，对连接池较多的生产环境偏小。`,
        evidence: `V$PARAMETER.MAX_SESSIONS=${max}`,
        recommendation: '按应用连接池上限评估后上调，修改需重启实例。',
      }
    },
  },
  {
    id: 'DM-USER-01',
    dimension: 'security',
    title: '存在被锁定的业务用户',
    evaluate(ctx) {
      const locked = (ctx.users ?? []).filter((item) => String(item.status ?? '').toUpperCase().includes('LOCK'))

      if (!locked.length) return null

      return {
        severity: 'low',
        detail: `${locked.length} 个用户处于锁定状态（${locked.slice(0, 5).map((item) => item.name).join('、')}），可能是密码错误次数超限或人为锁定。`,
        evidence: locked.slice(0, 6).map((item) => `${item.name}=${item.status}`).join('，'),
        recommendation: '确认是否为预期锁定；业务账号被锁会影响登录，排查是否有应用使用旧密码重试。',
      }
    },
  },
]