/**
 * Oracle / OceanBase Oracle 模式巡检规则。
 * 上下文来自 lib/collect/oracle.js：tablespaces、sessions、longQueries、lockWaits、invalidObjects、backups 等。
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

export const ORACLE_RULES = [
  {
    id: 'ORA-TBS-01',
    dimension: 'capacity',
    title: '表空间使用率过高',
    evaluate(ctx) {
      const risky = (ctx.tablespaces ?? []).filter((item) => num(item.usedPct) >= 85).sort((a, b) => num(b.usedPct) - num(a.usedPct))

      if (!risky.length) return null

      const top = risky[0]
      const severe = num(top.usedPct) >= 95

      return {
        severity: severe ? 'high' : 'medium',
        detail: `${risky.length} 个表空间使用率超过 85%，最高 ${top.name} 已用 ${round(top.usedPct)}%（${round(top.totalMb)} MB）。表空间写满后业务会直接报 ORA-01653/01654。`,
        evidence: risky.slice(0, 5).map((item) => `${item.name}=${round(item.usedPct)}%`).join('，'),
        recommendation: '先确认是否开启了数据文件自动扩展；临时应急加数据文件，长期按增长趋势做容量规划，避免把所有数据放在 SYSTEM/SYSAUX。',
        fixSql: `-- 查看使用率
SELECT df.tablespace_name, ROUND(df.total_mb,2) total_mb, ROUND(NVL(fs.free_mb,0),2) free_mb
FROM (SELECT tablespace_name, SUM(bytes)/1024/1024 total_mb FROM dba_data_files GROUP BY tablespace_name) df
LEFT JOIN (SELECT tablespace_name, SUM(bytes)/1024/1024 free_mb FROM dba_free_space GROUP BY tablespace_name) fs
ON df.tablespace_name = fs.tablespace_name ORDER BY 2 DESC;`,
      }
    },
  },
  {
    id: 'ORA-SESS-01',
    dimension: 'availability',
    title: '会话数接近 sessions 上限',
    evaluate(ctx) {
      const max = param(ctx, 'sessions')
      const current = num(ctx.sessions?.total)

      if (!max || !current) return null

      const ratio = pct(current, max)

      if (ratio < 75) return null

      return {
        severity: ratio >= 90 ? 'high' : 'medium',
        detail: `当前会话 ${current}/${max}（${round(ratio)}%）。达到 sessions 上限后新连接会报 ORA-00018，应用侧表现为连接池全面失败。`,
        evidence: `v$session 总数=${current}，sessions=${max}`,
        recommendation: '排查连接池泄漏与未关闭的连接，确认应用是否设置了最大连接数；必要时同步调大 sessions 与 processes（sessions≈processes×1.1+5）。',
        fixSql: 'SELECT username, status, COUNT(*) FROM v$session GROUP BY username, status ORDER BY 3 DESC;',
      }
    },
  },
  {
    id: 'ORA-LONG-01',
    dimension: 'performance',
    title: '存在长事务/长查询',
    evaluate(ctx) {
      const list = (ctx.longQueries ?? []).filter((item) => num(item.seconds) >= 300)

      if (!list.length) return null

      const top = list[0]

      return {
        severity: num(top.seconds) >= 1800 ? 'high' : 'medium',
        detail: `${list.length} 个用户会话持续执行超过 5 分钟，最长 ${round(num(top.seconds) / 60)} 分钟（SID ${top.sid}，用户 ${top.user ?? '-'}，事件 ${top.event ?? '-'}）。长事务会长期持有 UNDO，并放大锁等待。`,
        evidence: list.slice(0, 5).map((item) => `SID ${item.sid} ${round(num(item.seconds) / 60)}min ${item.event ?? ''}`).join('；'),
        recommendation: '结合 sql_id 看执行计划，确认是否缺索引或统计信息过期；非业务必须的长事务应拆批提交。',
        fixSql: 'SELECT sid, serial#, username, last_call_et, sql_id, event FROM v$session WHERE status=\'ACTIVE\' AND type=\'USER\' AND last_call_et>300 ORDER BY last_call_et DESC;',
      }
    },
  },
  {
    id: 'ORA-LOCK-01',
    dimension: 'performance',
    title: '存在阻塞会话',
    evaluate(ctx) {
      const waits = (ctx.lockWaits ?? []).filter((item) => num(item.count) > 0)

      if (!waits.length) return null

      const total = waits.reduce((sum, item) => sum + num(item.count), 0)

      return {
        severity: total >= 10 ? 'high' : 'medium',
        detail: `${waits.length} 个会话正在阻塞其他会话，共 ${total} 个等待者；被阻塞的会话会一直挂到 blocker 提交或回滚。`,
        evidence: waits.slice(0, 5).map((item) => `blocker SID ${item.blockingSid} → ${item.count} 个等待者`).join('；'),
        recommendation: '定位 blocker 的业务来源，确认是否可以提交/回滚；避免在业务高峰做大批量更新。',
        fixSql: 'SELECT blocking_session, COUNT(*) FROM v$session WHERE blocking_session IS NOT NULL GROUP BY blocking_session;',
      }
    },
  },
  {
    id: 'ORA-INVALID-01',
    dimension: 'availability',
    title: '存在无效数据库对象',
    evaluate(ctx) {
      const count = num(ctx.invalidCount)

      if (count <= 0) return null

      return {
        severity: count >= 10 ? 'medium' : 'low',
        detail: `${count} 个对象处于 INVALID 状态，涉及 ${(ctx.invalidObjects ?? []).length} 个所有者/类型组合；被调用的无效存储过程会直接报 ORA-04063。`,
        evidence: (ctx.invalidObjects ?? []).slice(0, 5).map((item) => `${item.owner}.${item.type}=${item.count}`).join('，'),
        recommendation: '确认是否为升级/DDL 后未重新编译；对无效对象执行 ALTER ... COMPILE，仍失败则查看编译错误。',
        fixSql: "SELECT owner, object_name, object_type FROM dba_objects WHERE status='INVALID' ORDER BY owner, object_type;",
      }
    },
  },
  {
    id: 'ORA-ARCH-01',
    dimension: 'availability',
    title: '数据库未开启归档模式',
    appliesTo: ['oracle'],
    evaluate(ctx) {
      if (String(ctx.databaseInfo?.logMode ?? '').toUpperCase() !== 'NOARCHIVELOG') return null

      return {
        severity: 'high',
        detail: '数据库运行在 NOARCHIVELOG 模式，只能做冷备；一旦数据文件损坏，最近一次全备之后的变更全部丢失。',
        evidence: `v$database.log_mode=${ctx.databaseInfo?.logMode}`,
        recommendation: '在维护窗口切到 ARCHIVELOG，并配置归档空间与定期备份；切换前确认归档目录容量。',
        fixSql: 'SHUTDOWN IMMEDIATE; STARTUP MOUNT; ALTER DATABASE ARCHIVELOG; ALTER DATABASE OPEN;',
      }
    },
  },
  {
    id: 'ORA-BACKUP-01',
    dimension: 'availability',
    title: '近期没有成功备份',
    appliesTo: ['oracle'],
    evaluate(ctx) {
      const last = ctx.backups?.lastBackup ? new Date(ctx.backups.lastBackup).getTime() : 0
      const days = last ? (Date.now() - last) / 86400000 : null

      if (days !== null && days <= 7) return null

      return {
        severity: days === null || days > 30 ? 'high' : 'medium',
        detail: days === null
          ? '近 30 天没有查到成功的 RMAN 备份记录。'
          : `最近一次成功备份在 ${round(days)} 天前，超过 7 天。`,
        evidence: `v$rman_backup_job_details：last_backup=${ctx.backups?.lastBackup || '无'}，30 天内成功次数=${num(ctx.backups?.count)}`,
        recommendation: '检查 RMAN 备份脚本、备份介质空间与失败日志；至少保证每周一次全备 + 每日归档备份。',
      }
    },
  },
  {
    id: 'ORA-REDO-01',
    dimension: 'availability',
    title: '在线重做日志组偏少',
    appliesTo: ['oracle'],
    evaluate(ctx) {
      const groups = ctx.redoLogs ?? []

      if (!groups.length) return null

      const sizeMb = Math.min(...groups.map((item) => num(item.sizeMb) || Infinity))

      if (groups.length >= 3 && sizeMb >= 100) return null

      return {
        severity: groups.length < 2 || sizeMb < 50 ? 'high' : 'low',
        detail: `在线重做日志 ${groups.length} 组，单组最小 ${Number.isFinite(sizeMb) ? round(sizeMb) : 0} MB。组数或单组容量偏小容易频繁切换，触发 checkpoint 压力与“log file switch”等待。`,
        evidence: groups.map((item) => `group ${item.group}=${round(item.sizeMb)}MB/${item.status}`).join('，'),
        recommendation: '至少保持 3 组、每组能容纳高峰期 15~20 分钟的 redo 量；新增组后再删除旧组，避免同一组内成员同时故障。',
      }
    },
  },
  {
    id: 'ORA-HIT-01',
    dimension: 'performance',
    title: '缓冲区命中率偏低',
    evaluate(ctx) {
      const rate = ctx.bufferHitRate

      if (rate === null || rate === undefined || num(rate) >= 90) return null

      return {
        severity: num(rate) < 80 ? 'high' : 'low',
        detail: `Buffer Cache 命中率 ${round(rate)}%，低于 90%；大量逻辑读穿透到物理读，会显著拉高响应时间。`,
        evidence: `v$sysstat：db block gets + consistent gets vs physical reads，命中率=${round(rate)}%`,
        recommendation: '确认 SGA 是否偏小、是否存在全表扫描大户；不要盲目调大 db_cache_size，先定位高物理读 SQL。',
        fixSql: 'SELECT sql_id, executions, disk_reads, buffer_gets FROM v$sql ORDER BY disk_reads DESC FETCH FIRST 10 ROWS ONLY;',
      }
    },
  },
  {
    id: 'ORA-SGA-01',
    dimension: 'config',
    title: 'SGA 未设置自动管理',
    evaluate(ctx) {
      const target = num(ctx.sgaBytes)

      if (target > 0) return null

      return {
        severity: 'low',
        detail: '没有读到 SGA 目标值（sga_target / memory_target 均为 0），实例使用手动内存管理，扩容与回收都不够灵活。',
        evidence: `sga_target=${param(ctx, 'sga_target')}，memory_target=${param(ctx, 'memory_target')}`,
        recommendation: '评估物理内存后启用 ASMM（设置 sga_target）或 AMM（设置 memory_target），并留出 OS 与 PGA 空间。',
      }
    },
  },
  {
    id: 'ORA-PROC-01',
    dimension: 'config',
    title: 'processes 参数偏小',
    evaluate(ctx) {
      const processes = param(ctx, 'processes')

      if (!processes || processes >= 300) return null

      return {
        severity: processes < 150 ? 'medium' : 'low',
        detail: `processes=${processes}，对承载连接池的生产库偏小；后台进程、并行执行与 Job 都会占用 process 配额。`,
        evidence: `v$parameter.processes=${processes}`,
        recommendation: '按应用连接池上限 × 实例数 + 后台进程余量评估，通常不低于 500；修改需重启实例。',
      }
    },
  },
]