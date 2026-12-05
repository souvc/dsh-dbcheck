/**
 * SQL Server 巡检规则。
 * 上下文来自 lib/collect/sqlserver.js：databases、sessions、longQueries、fragmentation、backups 等。
 */
import { num, pct, round } from '../util.js'

/**
 * 取配置项（MB）
 * @param {object} ctx 上下文
 * @param {string} name 名称
 * @returns {number} 值
 */
function config(ctx, name) {
  return num(ctx.config?.[name])
}

export const SQLSERVER_RULES = [
  {
    id: 'MSSQL-CONN-01',
    dimension: 'availability',
    title: '用户会话数偏多',
    evaluate(ctx) {
      const total = num(ctx.sessions?.total)

      if (total < 300) return null

      return {
        severity: total >= 800 ? 'high' : 'medium',
        detail: `当前有 ${total} 个用户会话（运行中 ${num(ctx.sessions?.running)}，休眠 ${num(ctx.sessions?.sleeping)}）。SQL Server 默认不限制用户连接，但连接越多锁与内存竞争越明显。`,
        evidence: `sys.dm_exec_sessions：total=${total}`,
        recommendation: '确认应用连接池上限与泄漏情况；休眠会话长期不回收时检查连接池配置与网络中断。',
        fixSql: 'SELECT login_name, status, COUNT(*) FROM sys.dm_exec_sessions WHERE is_user_process=1 GROUP BY login_name, status;',
      }
    },
  },
  {
    id: 'MSSQL-LONG-01',
    dimension: 'performance',
    title: '存在长查询',
    evaluate(ctx) {
      const list = (ctx.longQueries ?? []).filter((item) => num(item.seconds) >= 120)

      if (!list.length) return null

      const top = list[0]

      return {
        severity: num(top.seconds) >= 900 ? 'high' : 'medium',
        detail: `${list.length} 个请求执行超过 2 分钟，最长 ${round(num(top.seconds) / 60)} 分钟（session ${top.sessionId}，等待 ${top.waitType ?? '-'}）。`,
        evidence: list.slice(0, 3).map((item) => `session ${item.sessionId} ${round(num(item.seconds))}s ${item.status}`).join('；'),
        recommendation: '查看执行计划与等待类型；阻塞型等待先处理 blocker，CPU/IO 型等待看是否有缺索引或参数嗅探。',
        fixSql: 'SELECT session_id, status, total_elapsed_time/1000 sec, wait_type, blocking_session_id FROM sys.dm_exec_requests WHERE session_id<>@@SPID ORDER BY total_elapsed_time DESC;',
      }
    },
  },
  {
    id: 'MSSQL-FRAG-01',
    dimension: 'performance',
    title: '索引碎片率偏高',
    evaluate(ctx) {
      const list = (ctx.fragmentation ?? []).filter((item) => num(item.fragPct) >= 30)

      if (!list.length) return null

      const top = list[0]

      return {
        severity: num(top.fragPct) >= 50 ? 'medium' : 'low',
        detail: `${list.length} 个索引碎片率超过 30%，最高 ${top.table}.${top.index} 为 ${round(top.fragPct)}%（${top.pages} 页）。碎片会放大扫描 IO。`,
        evidence: list.slice(0, 5).map((item) => `${item.table}.${item.index}=${round(item.fragPct)}%`).join('，'),
        recommendation: '碎片 10%~30% 用 REORGANIZE，>30% 用 REBUILD（在线重建需企业版）；避开业务高峰并更新统计信息。',
        fixSql: "SELECT OBJECT_NAME(object_id), index_id, avg_fragmentation_in_percent FROM sys.dm_db_index_physical_stats(DB_ID(), NULL, NULL, NULL, 'LIMITED') WHERE avg_fragmentation_in_percent > 30;",
      }
    },
  },
  {
    id: 'MSSQL-AUTOCLOSE-01',
    dimension: 'config',
    title: '数据库开启了 AUTO_CLOSE / AUTO_SHRINK',
    evaluate(ctx) {
      const risky = (ctx.databases ?? []).filter((item) => item.autoClose || item.autoShrink)

      if (!risky.length) return null

      return {
        severity: 'medium',
        detail: `${risky.length} 个数据库开启了 AUTO_CLOSE 或 AUTO_SHRINK。前者会让空闲连接反复关闭/打开数据库，后者会造成文件碎片并阻塞业务写入。`,
        evidence: risky.slice(0, 5).map((item) => `${item.name}: autoClose=${item.autoClose} autoShrink=${item.autoShrink}`).join('，'),
        recommendation: '对业务库关闭这两个选项，文件增长改为固定 MB 预分配。',
        fixSql: 'ALTER DATABASE [库名] SET AUTO_CLOSE OFF WITH NO_WAIT; ALTER DATABASE [库名] SET AUTO_SHRINK OFF WITH NO_WAIT;',
      }
    },
  },
  {
    id: 'MSSQL-BACKUP-01',
    dimension: 'availability',
    title: '数据库近期没有备份',
    evaluate(ctx) {
      const userDatabases = (ctx.databases ?? []).filter((item) => !['master', 'model', 'msdb', 'tempdb'].includes(item.name))
      const missing = userDatabases.filter((item) => {
        const last = ctx.backups?.[item.name]

        if (!last) return true

        return Date.now() - new Date(last).getTime() > 7 * 86400000
      })

      if (!missing.length) return null

      return {
        severity: missing.length >= 2 ? 'high' : 'medium',
        detail: `${missing.length} 个用户库近 7 天没有成功备份：${missing.slice(0, 5).map((item) => item.name).join('、')}。`,
        evidence: userDatabases.slice(0, 6).map((item) => `${item.name}=${ctx.backups?.[item.name] ?? '无记录'}`).join('；'),
        recommendation: '检查 SQL Agent 备份作业与目标介质空间；至少每日差异 + 每周全备，并定期做恢复演练。',
        fixSql: "SELECT database_name, MAX(backup_finish_date) FROM msdb.dbo.backupset GROUP BY database_name;",
      }
    },
  },
  {
    id: 'MSSQL-MEM-01',
    dimension: 'config',
    title: 'max server memory 未限制',
    evaluate(ctx) {
      const max = config(ctx, 'max server memory (MB)')
      const physical = num(ctx.physicalMemoryGb) * 1024

      if (!max || max > 2147483000) {
        return {
          severity: physical >= 16 * 1024 ? 'medium' : 'low',
          detail: 'max server memory 仍是默认的无限值，SQL Server 会尽可能占用内存，可能挤压操作系统与其他服务。',
          evidence: `max server memory (MB)=${max || '未设置'}，物理内存=${round(ctx.physicalMemoryGb)} GB`,
          recommendation: '给 OS 预留 4~8 GB 或 10%，其余分配给 SQL Server；修改后观察 PLE 与 Page Life Expectancy。',
        }
      }

      if (physical && max > physical * 0.95) {
        return {
          severity: 'low',
          detail: `max server memory=${max} MB 已接近物理内存 ${round(ctx.physicalMemoryGb)} GB，OS 可能被换页。`,
          evidence: `max=${max}MB physical=${round(physical)}MB`,
          recommendation: '留出至少 10% 给操作系统。',
        }
      }

      return null
    },
  },
  {
    id: 'MSSQL-PLE-01',
    dimension: 'performance',
    title: 'Page Life Expectancy 偏低',
    evaluate(ctx) {
      const ple = ctx.memory?.pageLifeExpectancy

      if (ple === null || ple === undefined || num(ple) >= 300) return null

      return {
        severity: num(ple) < 120 ? 'high' : 'medium',
        detail: `Page Life Expectancy 只有 ${round(ple)} 秒（建议 >300 秒），缓冲池页面被频繁换出，可能存在内存压力或大扫描。`,
        evidence: `sys.dm_os_performance_counters：PLE=${ple}`,
        recommendation: '确认 max server memory 合理、是否存在全表扫描或缺失索引；必要时扩容内存。',
      }
    },
  },
  {
    id: 'MSSQL-WAIT-01',
    dimension: 'performance',
    title: '等待统计集中在单一类型',
    evaluate(ctx) {
      const waits = (ctx.waits ?? []).filter((item) => num(item.waitMs) > 0).sort((a, b) => num(b.waitMs) - num(a.waitMs))
      const total = waits.reduce((sum, item) => sum + num(item.waitMs), 0)
      const top = waits[0]

      if (!top || total < 60000) return null

      const ratio = pct(num(top.waitMs), total)

      if (ratio < 40) return null

      return {
        severity: ratio >= 60 ? 'medium' : 'low',
        detail: `等待时间最集中在 ${top.type}，占 Top10 等待的 ${round(ratio)}%（${round(num(top.waitMs) / 1000)} 秒）。`,
        evidence: waits.slice(0, 5).map((item) => `${item.type}=${round(num(item.waitMs) / 1000)}s`).join('，'),
        recommendation: '按等待类型定位：PAGEIOLATCH→IO/内存，LCK→阻塞，CXPACKET→并行度，WRITELOG→日志盘。',
      }
    },
  },
  {
    id: 'MSSQL-TEMP-01',
    dimension: 'capacity',
    title: 'tempdb 体积偏大',
    evaluate(ctx) {
      const size = num(ctx.tempdbMb)

      if (size < 51200) return null

      return {
        severity: size >= 102400 ? 'medium' : 'low',
        detail: `tempdb 已占用 ${round(size / 1024)} GB；持续膨胀通常意味着有大排序、临时表或版本存储堆积。`,
        evidence: `tempdb 数据文件合计=${round(size)} MB`,
        recommendation: '检查 tempdb 等待与版本存储；按 CPU 核数预创建等大小数据文件，并开启增长上限。',
      }
    },
  },
  {
    id: 'MSSQL-RECOVERY-01',
    dimension: 'availability',
    title: '用户库使用 SIMPLE 恢复模式',
    evaluate(ctx) {
      const simple = (ctx.databases ?? []).filter((item) => item.recovery === 'SIMPLE' && !['master', 'model', 'msdb', 'tempdb'].includes(item.name))

      if (!simple.length) return null

      return {
        severity: 'low',
        detail: `${simple.length} 个用户库使用 SIMPLE 恢复模式（${simple.slice(0, 4).map((item) => item.name).join('、')}），无法做日志备份，只能恢复到最近一次完整/差异备份。`,
        evidence: simple.slice(0, 6).map((item) => `${item.name}=SIMPLE`).join('，'),
        recommendation: '对需要低 RPO 的业务库切到 FULL，并建立日志备份作业；切之前先做一次完整备份。',
      }
    },
  },
  {
    id: 'MSSQL-DB-01',
    dimension: 'config',
    title: '数据库兼容级别过低',
    evaluate(ctx) {
      const old = (ctx.databases ?? []).filter((item) => num(item.compatibility) > 0 && num(item.compatibility) < 120)

      if (!old.length) return null

      return {
        severity: 'low',
        detail: `${old.length} 个数据库兼容级别低于 120（SQL Server 2014），无法使用较新的优化器能力，升级时也容易踩坑。`,
        evidence: old.slice(0, 5).map((item) => `${item.name}=${item.compatibility}`).join('，'),
        recommendation: '在测试环境先提升兼容级别并回归关键 SQL，再在生产执行。',
      }
    },
  },
]