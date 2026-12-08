/**
 * PostgreSQL 巡检规则。
 * 上下文来自 lib/collect/postgres.js：params（pg_settings）、sessions（pg_stat_activity）、
 * tables（pg_stat_user_tables + 尺寸）、indexes、replication、databases。
 */
import { bytes, num, pct, round, truncate, parseVersion } from '../util.js'

/**
 * 取配置项
 * @param {object} ctx 上下文
 * @param {string} name 名称
 * @returns {string|undefined} 值
 */
function param(ctx, name) {
  return ctx.params?.[name]
}

/** 开关类配置是否关闭 */
function isOff(value) {
  return ['off', 'false', '0', 'no'].includes(String(value ?? '').toLowerCase())
}

/**
 * 解析 PG 版本号（如 160004 → 16.4）
 * @param {object} ctx 上下文
 * @returns {{major: number, minor: number}} 版本
 */
function version(ctx) {
  const raw = num(ctx.versionNumber)
  const parsed = parseVersion(ctx.version)

  if (raw > 10000) return { major: Math.floor(raw / 10000), minor: raw % 10000 }
  if (parsed.major >= 10) return { major: parsed.major, minor: parsed.minor }

  return parsed
}

export const POSTGRES_RULES = [
  {
    id: 'PG-CONN-01',
    dimension: 'availability',
    title: '连接数使用率偏高',
    evaluate(ctx) {
      const max = num(param(ctx, 'max_connections'), 100)
      const current = num(ctx.connectionCount)

      if (!max || !current) return null

      const ratio = pct(current, max)

      if (ratio < 75) return null

      return {
        severity: ratio >= 85 ? 'high' : 'medium',
        detail: `当前连接 ${current}/${max}（${round(ratio)}%），剩余 ${Math.max(0, max - current)} 个；PG 每个连接是一个独立进程，接近上限时新连接会被直接拒绝。`,
        evidence: `max_connections=${max}，pg_stat_activity 计数=${current}`,
        recommendation: '优先排查连接池泄漏与空闲连接；长期方案是接入 PgBouncer 做连接复用，而不是一味调大 max_connections。',
        fixSql: '-- 谁占着连接\nSELECT usename, state, COUNT(*) FROM pg_stat_activity GROUP BY 1,2 ORDER BY 3 DESC;',
      }
    },
  },
  {
    id: 'PG-CONN-02',
    dimension: 'config',
    title: 'max_connections 配置不合理',
    evaluate(ctx) {
      const max = num(param(ctx, 'max_connections'))

      if (!max) return null

      if (max > 1000) {
        return {
          severity: 'low',
          detail: `max_connections=${max} 偏大，每个连接独立进程，连接数越高上下文切换与内存开销越明显。`,
          evidence: `max_connections=${max}`,
          recommendation: '配合连接池把上限压到 200~500，其余交给 PgBouncer。',
        }
      }

      if (max < 100) {
        return {
          severity: 'low',
          detail: `max_connections=${max} 偏小，多实例应用容易出现连接排队。`,
          evidence: `max_connections=${max}`,
          recommendation: '结合应用实例数与池大小重新计算，预留 10%~20% 给运维连接。',
        }
      }

      return null
    },
  },
  {
    id: 'PG-MEM-01',
    dimension: 'performance',
    title: 'shared_buffers 偏小',
    evaluate(ctx) {
      const buffers = num(param(ctx, 'shared_buffers'))
      const dataBytes = num(ctx.dataBytes)

      if (!buffers) return null

      if (buffers >= 1024 ** 3) return null
      if (buffers >= 256 * 1024 ** 2 && (!dataBytes || buffers / dataBytes >= 0.1)) return null

      return {
        severity: buffers < 128 * 1024 ** 2 ? 'high' : 'medium',
        detail: `shared_buffers=${bytes(buffers)}，业务数据约 ${bytes(dataBytes || 0)}；缓存太小会把压力推给 OS 缓存与磁盘。`,
        evidence: `shared_buffers=${buffers}，data=${dataBytes}`,
        recommendation: '一般设为物理内存的 25%（不超过 8~16GB），配合 effective_cache_size 告诉优化器 OS 缓存规模。',
        fixSql: '-- postgresql.conf\n-- shared_buffers = 4GB\n-- effective_cache_size = 12GB',
      }
    },
  },
  {
    id: 'PG-MEM-02',
    dimension: 'performance',
    title: 'work_mem 偏小导致落盘',
    evaluate(ctx) {
      const workMem = num(param(ctx, 'work_mem'))
      const tempBytes = num(ctx.tempBytes)

      if (!workMem) return null
      if (workMem >= 16 * 1024 ** 2) return null
      if (!tempBytes || tempBytes < 512 * 1024 ** 2) return null

      return {
        severity: 'medium',
        detail: `work_mem=${bytes(workMem)}，而累计临时文件已写入 ${bytes(tempBytes)}，排序与哈希连接在反复落盘。`,
        evidence: `work_mem=${workMem}，pg_stat_database.temp_bytes=${tempBytes}`,
        recommendation: 'work_mem 是“每个排序节点”的上限，不要全局开太大；可对特定报表会话 SET work_mem。',
        fixSql: 'SET work_mem = \'64MB\'; -- 会话级\n-- 或 ALTER ROLE report_user SET work_mem = \'128MB\';',
      }
    },
  },
  {
    id: 'PG-ARCH-01',
    dimension: 'availability',
    title: '未开启 WAL 归档',
    evaluate(ctx) {
      const mode = String(param(ctx, 'archive_mode') ?? '').toLowerCase()

      if (!mode || mode === 'on' || mode === 'always') return null

      return {
        severity: 'high',
        detail: 'archive_mode 关闭，WAL 归档不可用，数据库无法恢复到任意时间点（PITR），误删只能回到最近一次全量备份。',
        evidence: `archive_mode=${mode || 'off'}`,
        recommendation: '开启归档并配置 archive_command / archive_library，定期验证恢复流程；归档目录要独立磁盘并设置保留策略。',
        fixSql: "-- postgresql.conf\n-- wal_level = replica\n-- archive_mode = on\n-- archive_command = 'test ! -f /data/wal_archive/%f && cp %p /data/wal_archive/%f'\n-- 重启后生效",
      }
    },
  },
  {
    id: 'PG-DUR-01',
    dimension: 'availability',
    title: '持久化被关闭',
    evaluate(ctx) {
      const fsync = String(param(ctx, 'fsync') ?? 'on').toLowerCase()
      const commit = String(param(ctx, 'synchronous_commit') ?? 'on').toLowerCase()
      const fullPage = String(param(ctx, 'full_page_writes') ?? 'on').toLowerCase()

      if (fsync !== 'off' && commit !== 'off' && fullPage !== 'off') return null

      return {
        severity: 'high',
        detail: `检测到 ${[
          fsync === 'off' ? 'fsync=off' : '',
          commit === 'off' ? 'synchronous_commit=off' : '',
          fullPage === 'off' ? 'full_page_writes=off' : '',
        ].filter(Boolean).join('、')}，机器断电或崩溃时可能丢数据甚至损坏数据文件。`,
        evidence: `fsync=${fsync}，synchronous_commit=${commit}，full_page_writes=${fullPage}`,
        recommendation: '生产库恢复默认值；如果为了导入数据临时关闭，完成后必须改回并做一次 checkpoint。',
        fixSql: 'ALTER SYSTEM SET fsync = on;\nALTER SYSTEM SET synchronous_commit = on;\nALTER SYSTEM SET full_page_writes = on;\nSELECT pg_reload_conf();',
      }
    },
  },
  {
    id: 'PG-IDLE-01',
    dimension: 'performance',
    title: '存在长事务或空闲事务',
    evaluate(ctx) {
      const list = (ctx.sessions ?? []).filter((session) => session.state === 'idle in transaction' && num(session.seconds) > 300)

      if (!list.length) return null

      const worst = Math.max(...list.map((session) => num(session.seconds)))

      return {
        severity: worst > 1800 ? 'high' : 'medium',
        detail: `${list.length} 个会话处于 idle in transaction 且超过 5 分钟（最长 ${round(worst)} 秒），会阻止 vacuum 回收死元组，表会持续膨胀。`,
        evidence: list.slice(0, 3).map((session) => `PID ${session.pid}：${round(session.seconds)} 秒，${truncate(session.query || '—', 70)}`).join('\n'),
        recommendation: '应用侧检查事务边界（不要在事务里做 RPC/HTTP 调用）；设置 idle_in_transaction_session_timeout 兜底。',
        fixSql: 'ALTER SYSTEM SET idle_in_transaction_session_timeout = \'300s\';\nSELECT pg_reload_conf();',
      }
    },
  },
  {
    id: 'PG-LONG-01',
    dimension: 'performance',
    title: '存在长时间运行的查询',
    evaluate(ctx) {
      const list = (ctx.sessions ?? []).filter((session) => session.state === 'active' && num(session.seconds) > 60)

      if (!list.length) return null

      const worst = Math.max(...list.map((session) => num(session.seconds)))

      return {
        severity: worst > 600 ? 'high' : 'medium',
        detail: `${list.length} 条查询已运行超过 60 秒，最长 ${round(worst)} 秒，可能正在占用大量 CPU/IO 并阻塞其他会话。`,
        evidence: list.slice(0, 3).map((session) => `PID ${session.pid}：${round(session.seconds)} 秒，${truncate(session.query, 80)}`).join('\n'),
        recommendation: '确认查询是否可以杀掉（pg_cancel_backend），并用 EXPLAIN (ANALYZE, BUFFERS) 找慢点；大报表考虑只读从库。',
        fixSql: '-- 先取消（温和）\nSELECT pg_cancel_backend(<pid>);\n-- 再不行才 terminate\nSELECT pg_terminate_backend(<pid>);',
      }
    },
  },
  {
    id: 'PG-LOCK-01',
    dimension: 'performance',
    title: '存在锁等待',
    evaluate(ctx) {
      const waiting = num(ctx.waitingLocks)

      if (!waiting) return null

      return {
        severity: waiting > 5 ? 'high' : 'medium',
        detail: `当前有 ${waiting} 个会话在等锁，通常是长事务、DDL 或未提交的更新造成的。`,
        evidence: `pg_locks granted=false 计数=${waiting}`,
        recommendation: '先找出阻塞链的根会话，确认业务归属后再处理；DDL 要加 lock_timeout 避免把整条链路拖死。',
        fixSql: "SELECT pid, wait_event_type, wait_event, state, now() - query_start AS dur, query\nFROM pg_stat_activity\nWHERE wait_event_type = 'Lock'\nORDER BY dur DESC;",
      }
    },
  },
  {
    id: 'PG-AUTOVAC-01',
    dimension: 'config',
    title: 'autovacuum 被关闭',
    evaluate(ctx) {
      if (!isOff(param(ctx, 'autovacuum'))) return null

      return {
        severity: 'high',
        detail: 'autovacuum 关闭后死元组不会自动回收，表和索引会持续膨胀，最终触发事务 ID 回卷风险。',
        evidence: `autovacuum=${param(ctx, 'autovacuum')}`,
        recommendation: '立即开启；如担心业务影响，可调低 autovacuum_vacuum_cost_limit 或对单表设置 autovacuum 参数，而不是整体关闭。',
        fixSql: 'ALTER SYSTEM SET autovacuum = on;\nSELECT pg_reload_conf();',
      }
    },
  },
  {
    id: 'PG-BLOAT-01',
    dimension: 'capacity',
    title: '表膨胀（死元组比例高）',
    evaluate(ctx) {
      const list = (ctx.tables ?? [])
        .filter((table) => {
          const dead = num(table.deadTuples)
          const live = num(table.liveTuples)
          return dead > 10000 && pct(dead, live + dead) > 20
        })
        .sort((left, right) => num(right.deadTuples) - num(left.deadTuples))

      if (!list.length) return null

      const worst = list[0]
      const ratio = pct(num(worst.deadTuples), num(worst.liveTuples) + num(worst.deadTuples))

      return {
        severity: ratio > 40 ? 'high' : 'medium',
        detail: `${list.length} 张表死元组比例超过 20%，最严重的 ${worst.schema}.${worst.name} 达 ${round(ratio)}%（死 ${num(worst.deadTuples).toLocaleString('en-US')} / 活 ${num(worst.liveTuples).toLocaleString('en-US')}）。`,
        evidence: list.slice(0, 5).map((table) => `${table.schema}.${table.name}：死元组 ${num(table.deadTuples)}`).join('、'),
        recommendation: '确认 autovacuum 能跟上（长事务会阻塞回收），对大表手工 VACUUM (VERBOSE, ANALYZE)；必要时调低该表的 vacuum 阈值。',
        fixSql: `VACUUM (VERBOSE, ANALYZE) "${worst.schema}"."${worst.name}";`,
      }
    },
  },
  {
    id: 'PG-IDX-01',
    dimension: 'performance',
    title: '存在长期未使用的索引',
    evaluate(ctx) {
      const list = (ctx.indexes ?? [])
        .filter((index) => num(index.scans) === 0 && num(index.sizeBytes) > 10 * 1024 ** 2)
        .sort((left, right) => num(right.sizeBytes) - num(left.sizeBytes))

      if (list.length < 3) return null

      const total = list.reduce((sum, index) => sum + num(index.sizeBytes), 0)

      return {
        severity: 'low',
        detail: `${list.length} 个索引从未被使用（合计 ${bytes(total)}），只会增加写入成本与缓存占用。`,
        evidence: list.slice(0, 5).map((index) => `${index.schema}.${index.name}（${bytes(index.sizeBytes)}，scans=0）`).join('、'),
        recommendation: '结合统计重置时间与业务周期确认后，用 DROP INDEX CONCURRENTLY 清理；不确定的先保留观察一个业务周期。',
        fixSql: `DROP INDEX CONCURRENTLY IF EXISTS "${list[0].schema}"."${list[0].name}";`,
      }
    },
  },
  {
    id: 'PG-PK-01',
    dimension: 'config',
    title: '存在无主键的表',
    evaluate(ctx) {
      const list = (ctx.tables ?? []).filter((table) => table.hasPk === false)

      if (!list.length) return null

      return {
        severity: 'low',
        detail: `${list.length} 张业务表没有主键，逻辑复制、去重和行级更新都会变得不可靠。`,
        evidence: list.slice(0, 6).map((table) => `${table.schema}.${table.name}`).join('、'),
        recommendation: '补一个稳定的唯一键作为主键（可以是 UUID 或业务主键）；大表加主键会触发全表校验，安排在低峰。',
        fixSql: `ALTER TABLE "${list[0].schema}"."${list[0].name}" ADD CONSTRAINT ${list[0].name}_pkey PRIMARY KEY (id);`,
      }
    },
  },
  {
    id: 'PG-OBS-01',
    dimension: 'performance',
    title: '未启用 pg_stat_statements',
    evaluate(ctx) {
      if (ctx.hasStatStatements) return null
      if (ctx.slowQueries?.length) return null

      return {
        severity: 'low',
        detail: 'pg_stat_statements 扩展未安装，SQL 级别的耗时与调用次数无法统计，只能靠日志或 pg_stat_activity 抓现场。',
        evidence: 'pg_stat_statements 不在 pg_available_extensions / shared_preload_libraries',
        recommendation: '在 shared_preload_libraries 中加入 pg_stat_statements 并重启，然后 CREATE EXTENSION；这是排查性能问题的第一手数据。',
        fixSql: "ALTER SYSTEM SET shared_preload_libraries = 'pg_stat_statements';\n-- 重启后\nCREATE EXTENSION IF NOT EXISTS pg_stat_statements;",
      }
    },
  },
  {
    id: 'PG-LOG-01',
    dimension: 'performance',
    title: '未记录慢查询日志',
    evaluate(ctx) {
      const value = num(param(ctx, 'log_min_duration_statement'), -1)

      if (value >= 0) return null

      return {
        severity: 'low',
        detail: 'log_min_duration_statement=-1，超过阈值的语句不会写日志，事后排查没有现场。',
        evidence: 'log_min_duration_statement=-1',
        recommendation: '设为 1000ms 起步，日志量大的库配合 log_min_duration_sample 采样。',
        fixSql: 'ALTER SYSTEM SET log_min_duration_statement = \'1s\';\nSELECT pg_reload_conf();',
      }
    },
  },
  {
    id: 'PG-EOL-01',
    dimension: 'availability',
    title: '数据库版本已停止维护',
    evaluate(ctx) {
      const info = version(ctx)

      if (!info.major) return null

      if (info.major <= 13) {
        return {
          severity: 'high',
          detail: `PostgreSQL ${ctx.version} 已过社区维护期，不再发布安全补丁。`,
          evidence: `version=${ctx.version}`,
          recommendation: '用 pg_upgrade / 逻辑复制升级到 16 或 17，升级前跑 pg_dump 与回归测试。',
          fixSql: '-- 升级前检查\npg_dumpall -U postgres > backup.sql\n-- 查看扩展兼容性\nSELECT * FROM pg_available_extensions;',
        }
      }

      if (info.major === 14) {
        return {
          severity: 'low',
          detail: `PostgreSQL ${ctx.version} 已进入维护末期，建议规划升级到 16/17。`,
          evidence: `version=${ctx.version}`,
          recommendation: '小版本保持最新（安全补丁），大版本升级按业务窗口排期。',
        }
      }

      return null
    },
  },
  {
    id: 'PG-SSL-01',
    dimension: 'security',
    title: '连接未启用 SSL',
    evaluate(ctx) {
      const ssl = String(param(ctx, 'ssl') ?? '').toLowerCase()

      if (ssl === 'on' || ssl === 'true') return null
      if (!ssl) return null

      return {
        severity: 'medium',
        detail: 'PostgreSQL 未开启 SSL，跨机房或公网访问时账号密码与结果集明文传输。',
        evidence: `ssl=${ssl}`,
        recommendation: '配置 server.crt / server.key 并开启 ssl=on，客户端使用 sslmode=verify-full。',
        fixSql: '-- postgresql.conf\n-- ssl = on\n-- ssl_cert_file = \'server.crt\'\n-- ssl_key_file = \'server.key\'',
      }
    },
  },
  {
    id: 'PG-AUTH-01',
    dimension: 'security',
    title: '口令仍使用 MD5 加密',
    evaluate(ctx) {
      const value = String(param(ctx, 'password_encryption') ?? '').toLowerCase()

      if (value !== 'md5') return null

      return {
        severity: 'medium',
        detail: 'password_encryption=md5，口令哈希强度不足；新版本默认应为 scram-sha-256。',
        evidence: `password_encryption=${value}`,
        recommendation: '改成 scram-sha-256，然后让用户重新设置一次密码完成迁移；同时更新 pg_hba.conf 的认证方式。',
        fixSql: "ALTER SYSTEM SET password_encryption = 'scram-sha-256';\nSELECT pg_reload_conf();\n-- 用户下次改密后即生效",
      }
    },
  },
  {
    id: 'PG-RPL-01',
    dimension: 'availability',
    title: '流复制状态异常',
    evaluate(ctx) {
      const replication = ctx.replication

      if (!replication || !replication.configured) return null

      const standby = replication.standbys?.[0]
      const lag = replication.lagSec

      if (standby && standby.state === 'streaming' && num(lag) < 60) return null

      return {
        severity: !standby || num(lag) > 300 ? 'high' : 'medium',
        detail: !standby
          ? '配置了复制槽但没有活跃的备库连接，备库可能已断开或未启动。'
          : `备库 ${standby.clientAddr ?? ''} 状态 ${standby.state ?? '—'}，回放延迟 ${round(lag)} 秒。`,
        evidence: standby ? `state=${standby.state}，replay_lag=${standby.replayLag ?? '—'}` : 'pg_stat_replication 为空',
        recommendation: '检查备库日志与网络；延迟高时排查大事务、单线程回放与 WAL 归档 backlog。',
        fixSql: 'SELECT client_addr, state, sent_lsn, replay_lsn, replay_lag FROM pg_stat_replication;',
      }
    },
  },
  {
    id: 'PG-WAL-01',
    dimension: 'availability',
    title: 'wal_level 过低',
    evaluate(ctx) {
      const level = String(param(ctx, 'wal_level') ?? '').toLowerCase()

      if (!level || level === 'logical' || level === 'replica') return null

      return {
        severity: 'high',
        detail: `wal_level=${level} 只记录崩溃恢复所需信息，无法做流复制与 PITR。`,
        evidence: `wal_level=${level}`,
        recommendation: '改为 replica（需要逻辑复制则用 logical），修改后需重启。',
        fixSql: 'ALTER SYSTEM SET wal_level = replica;\n-- 重启后生效',
      }
    },
  },
  {
    id: 'PG-DBSIZE-01',
    dimension: 'capacity',
    title: '单库容量过大',
    evaluate(ctx) {
      const list = (ctx.databases ?? []).filter((database) => num(database.bytes) > 500 * 1024 ** 3)

      if (!list.length) return null

      const worst = list.sort((left, right) => num(right.bytes) - num(left.bytes))[0]

      return {
        severity: 'low',
        detail: `${worst.name} 已达 ${bytes(worst.bytes)}，备份窗口、恢复时间与 VACUUM 成本都会随之上升。`,
        evidence: list.slice(0, 5).map((database) => `${database.name} ${bytes(database.bytes)}`).join('、'),
        recommendation: '按时间分区 + 冷热分离，历史数据归档到独立库或对象存储；备份改用增量/物理备份。',
        fixSql: 'SELECT datname, pg_size_pretty(pg_database_size(datname)) FROM pg_database ORDER BY pg_database_size(datname) DESC;',
      }
    },
  },
  {
    id: 'PG-DISK-01',
    dimension: 'capacity',
    title: '数据目录磁盘空间不足',
    evaluate(ctx) {
      const volume = ctx.volumes

      // 远程库读不到文件系统容量时不臆造风险
      if (!volume?.statfs || !(volume.totalBytes > 0)) return null

      const freePct = num(volume.freePct)

      if (freePct >= 15) return null

      return {
        severity: freePct < 8 ? 'high' : 'medium',
        detail: `数据目录 ${volume.path} 仅剩 ${bytes(volume.freeBytes)} / ${bytes(volume.totalBytes)}（${round(freePct)}%）。磁盘写满后 PostgreSQL 会进入只读，且无法写 WAL。`,
        evidence: `statfs ${volume.path}：free=${volume.freeBytes} B，total=${volume.totalBytes} B；库内可见占用 ${bytes(volume.fileBytes)}（WAL ${bytes(ctx.walBytes)}）`,
        recommendation: '先清理过期 WAL 与归档、无用复制槽，再评估大表归档或扩容；清理前确认基础备份可恢复。',
        fixSql: `-- 看 WAL 目录占用
SELECT sum(size) AS wal_bytes FROM pg_ls_waldir();
-- 确认复制槽无延迟后再删除无用槽
-- SELECT pg_drop_replication_slot('slot_name');`,
      }
    },
  },
  {
    id: 'PG-DISK-02',
    dimension: 'capacity',
    title: 'WAL 目录占用过大',
    evaluate(ctx) {
      const wal = num(ctx.walBytes)
      const data = num(ctx.dataBytes)

      if (!wal || !data || wal < data * 0.3) return null

      return {
        severity: wal >= data ? 'medium' : 'low',
        detail: `WAL 目录累计 ${bytes(wal)}，已达业务数据量 ${bytes(data)} 的 ${round(pct(wal, data))}%。常见于归档失败、复制槽积压或 checkpoint 长时间未触发。`,
        evidence: `pg_ls_waldir 合计 ${wal} B；pg_database_size 合计 ${data} B；archive_mode=${param(ctx, 'archive_mode') ?? '—'}`,
        recommendation: '检查 archive_command 是否成功、是否存在延迟的复制槽；确认备份后按保留策略清理归档目录。不要直接删除 pg_wal 下的文件。',
        fixSql: 'SELECT sum(size) AS wal_bytes, count(*) AS files FROM pg_ls_waldir();\nSELECT slot_name, active, restart_lsn FROM pg_replication_slots;',
      }
    },
  },
{
    id: 'PG-XID-01',
    dimension: 'availability',
    title: '事务 ID 年龄过高（回卷风险）',
    evaluate(ctx) {
      const list = (ctx.databaseAges ?? []).filter((database) => num(database.age) > 500_000_000)

      if (!list.length) return null

      const worst = list.sort((left, right) => num(right.age) - num(left.age))[0]
      const age = num(worst.age)

      return {
        severity: age > 1_500_000_000 ? 'high' : 'medium',
        detail: `数据库 ${worst.name} 的事务 ID 年龄已达 ${(age / 1e8).toFixed(1)} 亿（上限约 20 亿）。接近上限时 PostgreSQL 会强制停库做 VACUUM FREEZE，${age > 1_500_000_000 ? '当前已经进入危险区' : '需要在窗口期提前处理'}。`,
        evidence: list.slice(0, 5).map((database) => `${database.name}：${(num(database.age) / 1e8).toFixed(1)} 亿`).join('、'),
        recommendation: '查 pg_stat_activity 里最老的 xmin 与长事务，先清掉阻碍 vacuum 的会话，再对老库执行 VACUUM (FREEZE, VERBOSE)；必要时调大 autovacuum 频率。',
        fixSql: `-- 谁挡住了 vacuum\nSELECT pid, state, age(backend_xmin) AS xmin_age, query\nFROM pg_stat_activity\nWHERE backend_xmin IS NOT NULL\nORDER BY xmin_age DESC;\n-- 对最老的库执行\nVACUUM (FREEZE, VERBOSE);`,
      }
    },
  },
  {
    id: 'PG-CACHE-01',
    dimension: 'performance',
    title: '缓存命中率偏低',
    evaluate(ctx) {
      const ratio = num(ctx.cacheHitRatio)
      const diskReads = num(ctx.diskReads)

      if (!ratio || ratio >= 95) return null
      // 读得太少时比率没有统计意义，避免新库/小库误报
      if (diskReads < 10000) return null

      return {
        severity: ratio < 90 ? 'high' : 'medium',
        detail: `缓存命中率 ${round(ratio, 2)}%（建议 99% 以上），累计从磁盘读取 ${diskReads.toLocaleString('en-US')} 个数据块，热数据没有留在 shared_buffers 里。`,
        evidence: `pg_stat_database：blks_read=${diskReads}，cache_hit=${round(ratio, 2)}%`,
        recommendation: '先看是不是大表全表扫描或批量导入把缓存冲掉；shared_buffers 一般设为物理内存的 25%，再配合 effective_cache_size 让优化器正确估算。',
        fixSql: `-- 看谁在读盘最多\nSELECT datname, blks_read, blks_hit,\n       ROUND(100 * blks_hit::numeric / NULLIF(blks_hit + blks_read, 0), 2) AS hit_pct\nFROM pg_stat_database\nORDER BY blks_read DESC;\n-- postgresql.conf\n-- shared_buffers = 4GB\n-- effective_cache_size = 12GB`,
      }
    },
  },
  {
    id: 'PG-CKPT-01',
    dimension: 'performance',
    title: '检查点过多由请求触发',
    evaluate(ctx) {
      const checkpoints = ctx.checkpoints

      if (!checkpoints) return null

      const timed = num(checkpoints.timed)
      const requested = num(checkpoints.requested)

      if (requested < 10 || requested <= timed * 0.5) return null

      return {
        severity: requested > timed ? 'medium' : 'low',
        detail: `请求检查点 ${requested} 次、定时检查点 ${timed} 次。请求检查点占比过高说明 WAL 增长超过 max_wal_size，检查点被频繁“催”出来，表现为周期性 IO 抖动。`,
        evidence: `checkpoints_req=${requested}，checkpoints_timed=${timed}`,
        recommendation: '适当调大 max_wal_size（如 4~8GB）、checkpoint_completion_target 调到 0.9，并排查大事务/批量写入造成的 WAL 突增。',
        fixSql: `ALTER SYSTEM SET max_wal_size = '4GB';
ALTER SYSTEM SET checkpoint_completion_target = 0.9;
SELECT pg_reload_conf();`,
      }
    },
  },
  {
    id: 'PG-IDX-02',
    dimension: 'performance',
    title: '存在无效索引',
    evaluate(ctx) {
      const list = ctx.invalidIndexes ?? []

      if (!list.length) return null

      return {
        severity: 'medium',
        detail: `${list.length} 个索引处于 invalid 状态（通常是 CREATE INDEX CONCURRENTLY 失败或中断留下的），优化器不会使用它们，但写入仍要维护索引页。`,
        evidence: list.slice(0, 6).map((index) => `${index.schema}.${index.name}（${index.table}）`).join('、'),
        recommendation: '确认后 DROP INDEX CONCURRENTLY 再重建；重建前先排查失败原因（唯一冲突、锁等待、磁盘空间）。',
        fixSql: `DROP INDEX CONCURRENTLY IF EXISTS "${list[0].schema}"."${list[0].name}";\nCREATE INDEX CONCURRENTLY "${list[0].name}" ON "${list[0].schema}"."${list[0].table}" (...);`,
      }
    },
  },
  {
    id: 'PG-AUTH-02',
    dimension: 'security',
    title: '超级用户过多',
    evaluate(ctx) {
      const list = ctx.superusers ?? []

      if (list.length <= 2) return null

      return {
        severity: list.length > 5 ? 'high' : 'medium',
        detail: `${list.length} 个角色拥有 SUPERUSER 权限。超级用户可以绕过所有权限检查、读取任意数据、执行任意系统函数，账号一旦泄露影响没有边界。`,
        evidence: list.slice(0, 8).join('、'),
        recommendation: '只保留 1~2 个运维专用超级用户，业务与只读账号按最小权限授权；需要建库/建角色时用带 CREATEDB/CREATEROLE 的专用账号。',
        fixSql: list.slice(0, 3).map((name) => `ALTER ROLE "${name}" NOSUPERUSER;`).join('\n'),
      }
    },
  },
  {
    id: 'PG-PRIV-01',
    dimension: 'security',
    title: 'public schema 权限过宽',
    evaluate(ctx) {
      if (!ctx.publicCreate) return null

      return {
        severity: 'medium',
        detail: 'public schema 允许所有角色（PUBLIC）创建对象，任意能连库的账号都可以在这里建表、建函数，容易造成对象混乱甚至权限提升。',
        evidence: 'pg_namespace.public 的 ACL 中 grantee=PUBLIC 拥有 CREATE',
        recommendation: '撤销 PUBLIC 的 CREATE 权限，只给业务 schema 的 owner 授权；PostgreSQL 15 起默认已经这样处理。',
        fixSql: 'REVOKE CREATE ON SCHEMA public FROM PUBLIC;\n-- 按需授权给具体角色\nGRANT USAGE ON SCHEMA public TO app_rw;',
      }
    },
  },
]

/**
 * 只在社区 PostgreSQL 与跟随社区版本节奏的 IvorySQL 上判断生命周期。
 * KingbaseES / openGauss / HighGo / UXDB / Vastbase 的版本号是厂商自己的，
 * 直接按社区 EOL 判断会误报。
 */
for (const rule of POSTGRES_RULES) {
  if (rule.id === 'PG-EOL-01') rule.appliesTo = ['postgres', 'ivorysql']
}

export default POSTGRES_RULES