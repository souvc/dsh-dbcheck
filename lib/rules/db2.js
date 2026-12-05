/**
 * IBM Db2 巡检规则。
 * 上下文来自 lib/collect/db2.js：tablespaces、sessions、activities、lockWaits、bufferPools 等。
 */
import { num, pct, round } from '../util.js'

export const DB2_RULES = [
  {
    id: 'DB2-TBS-01',
    dimension: 'capacity',
    title: '表空间使用率过高',
    evaluate(ctx) {
      const risky = (ctx.tablespaces ?? []).filter((item) => num(item.usedPct) >= 85).sort((a, b) => num(b.usedPct) - num(a.usedPct))

      if (!risky.length) return null

      return {
        severity: num(risky[0].usedPct) >= 95 ? 'high' : 'medium',
        detail: `${risky.length} 个表空间使用率超过 85%，最高 ${risky[0].name} 为 ${round(risky[0].usedPct)}%。`,
        evidence: risky.slice(0, 5).map((item) => `${item.name}=${round(item.usedPct)}%`).join('，'),
        recommendation: '开启表空间自动扩容或增加容器，并确认文件系统剩余空间。',
        fixSql: 'SELECT TBSP_NAME, TBSP_UTILIZATION_PERCENT FROM SYSIBMADM.TBSP_UTILIZATION ORDER BY 2 DESC;',
      }
    },
  },
  {
    id: 'DB2-CONN-01',
    dimension: 'availability',
    title: '连接数接近上限',
    evaluate(ctx) {
      const max = num(ctx.sessions?.max)
      const current = num(ctx.sessions?.total)

      if (!max || !current) return null

      const ratio = pct(current, max)

      if (ratio < 75) return null

      return {
        severity: ratio >= 90 ? 'high' : 'medium',
        detail: `当前连接 ${current}/${max}（${round(ratio)}%），接近 max_connections 后新连接会失败。`,
        evidence: `MON_GET_CONNECTION 计数=${current}，max_connections=${max}`,
        recommendation: '检查应用连接池与连接泄漏，必要时评估上调 max_connections 的内存代价。',
      }
    },
  },
  {
    id: 'DB2-LONG-01',
    dimension: 'performance',
    title: '存在长事务',
    evaluate(ctx) {
      const list = (ctx.longQueries ?? []).filter((item) => num(item.seconds) >= 300)

      if (!list.length) return null

      return {
        severity: num(list[0].seconds) >= 1800 ? 'high' : 'medium',
        detail: `${list.length} 个活动事务累计 CPU 超过 5 分钟，最长 ${round(num(list[0].seconds) / 60)} 分钟。`,
        evidence: list.slice(0, 5).map((item) => `${item.sessionId} ${item.user ?? ''} ${item.seconds}s`).join('；'),
        recommendation: '查看活动 SQL 与执行计划，确认是否缺索引；长事务及时提交，避免撑大日志。',
      }
    },
  },
  {
    id: 'DB2-LOCK-01',
    dimension: 'performance',
    title: '存在锁等待',
    evaluate(ctx) {
      const waits = ctx.lockWaits ?? []

      if (!waits.length) return null

      return {
        severity: waits.length >= 5 ? 'high' : 'medium',
        detail: `${waits.length} 类锁处于等待状态，业务可能出现挂起或超时。`,
        evidence: waits.slice(0, 5).map((item) => `${item.type}/${item.mode}=${item.count}`).join('，'),
        recommendation: '定位持锁事务并确认可否提交；检查 locktimeout 是否设置为无限等待。',
        fixSql: 'SELECT * FROM TABLE(MON_GET_LOCKS(NULL, -1)) WHERE LOCK_STATUS LIKE \'%WAIT%\';',
      }
    },
  },
  {
    id: 'DB2-DEADLOCK-01',
    dimension: 'performance',
    title: '近期发生死锁',
    evaluate(ctx) {
      const count = (ctx.deadlocks ?? []).length

      if (!count) return null

      return {
        severity: count >= 3 ? 'high' : 'medium',
        detail: `监控视图返回 ${count} 条死锁记录；死锁会导致其中一个事务被强制回滚。`,
        evidence: `MON_GET_DEADLOCK 记录数=${count}`,
        recommendation: '统一多表访问顺序、缩短事务、检查缺失索引导致的锁范围扩大。',
      }
    },
  },
  {
    id: 'DB2-BACKUP-01',
    dimension: 'availability',
    title: '近期没有成功备份',
    evaluate(ctx) {
      const list = (ctx.backups ?? []).filter((item) => String(item.status ?? '').toUpperCase().startsWith('A'))
      const last = list.length ? new Date(list[0].time).getTime() : 0
      const days = last ? (Date.now() - last) / 86400000 : null

      if (days !== null && days <= 7) return null

      return {
        severity: days === null || days > 30 ? 'high' : 'medium',
        detail: days === null ? '没有查到成功备份记录。' : `最近一次成功备份在 ${round(days)} 天前。`,
        evidence: list.slice(0, 3).map((item) => `${item.time} ${item.status}`).join('；') || 'DB_HISTORY 无成功记录',
        recommendation: '检查备份脚本、归档日志与存储空间；至少每周全备并验证恢复。',
      }
    },
  },
  {
    id: 'DB2-BP-01',
    dimension: 'performance',
    title: '缓冲池命中率偏低',
    evaluate(ctx) {
      const rate = ctx.bufferHit

      if (rate === null || rate === undefined || num(rate) >= 90) return null

      return {
        severity: num(rate) < 80 ? 'high' : 'low',
        detail: `最低缓冲池命中率 ${round(rate)}%，低于 90%，大量读请求落到磁盘。`,
        evidence: (ctx.bufferPools ?? []).map((item) => `${item.name}=${round(item.totalHit)}%`).join('，'),
        recommendation: '评估缓冲池大小与工作集，优先扩容热点表所在缓冲池；同时排查大表扫描。',
      }
    },
  },
  {
    id: 'DB2-INVALID-01',
    dimension: 'availability',
    title: '存在无效对象',
    evaluate(ctx) {
      const count = num(ctx.invalidCount)

      if (!count) return null

      return {
        severity: count >= 10 ? 'medium' : 'low',
        detail: `${count} 个对象无效，依赖它的存储过程/视图可能执行失败。`,
        evidence: (ctx.invalidObjects ?? []).slice(0, 5).map((item) => `${item.owner}.${item.type}=${item.count}`).join('，'),
        recommendation: '重新绑定/编译无效对象，检查依赖对象是否被删除或权限变更。',
      }
    },
  },
  {
    id: 'DB2-LOG-01',
    dimension: 'config',
    title: '日志配置偏紧',
    evaluate(ctx) {
      const primary = num(ctx.config?.logprimary)
      const second = num(ctx.config?.logsecond)

      if (!primary && !second) return null

      if (primary >= 10 && second >= 20) return null

      return {
        severity: primary < 5 || second < 10 ? 'medium' : 'low',
        detail: `主日志 ${primary} 个、辅助日志 ${second} 个，遇到大事务容易报日志满（SQL0964C）。`,
        evidence: `logprimary=${primary}，logsecond=${second}，logfilsiz=${num(ctx.config?.logfilsiz)}`,
        recommendation: '结合峰值事务量增加日志文件数与单文件大小，并确保归档正常释放。',
      }
    },
  },
  {
    id: 'DB2-LOCKTIMEOUT-01',
    dimension: 'config',
    title: 'locktimeout 设置为无限等待',
    evaluate(ctx) {
      const timeout = num(ctx.config?.locktimeout, NaN)

      if (!Number.isFinite(timeout) || timeout !== -1) return null

      return {
        severity: 'medium',
        detail: 'locktimeout=-1 表示无限等待锁，一旦出现阻塞，应用会一直挂起而不是快速失败。',
        evidence: `SYSIBMADM.DBCFG.locktimeout=${timeout}`,
        recommendation: '设置为 30~120 秒，让应用在锁冲突时尽快收到 SQL0911N 并重试。',
      }
    },
  },
]