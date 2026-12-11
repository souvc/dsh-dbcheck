/**
 * 数据库巡检 · 浏览器半片
 * 由 scripts/build-client.mjs 生成，请勿手改；改 client/ui.js 或 lib/util.js 后执行 npm run build。
 * 采集与规则跑在 Host（需要数据库连接与 Node 能力），面板只负责展示与交互。
 */
window.__ModuleLoader__.load({
  id: 'dsh-dbcheck',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    /* ================= 共享工具（构建时从 lib/ 内联） ================= */

    /* ---- lib/util.js ---- */
    /**
     * 通用小工具：数值解析、格式化、版本比较、ID 生成。
     * 纯函数，Host 与浏览器共用（构建时会内联进 client.js）。
     */
    
    /** 风险等级 → 权重（计分扣分与排序共用） */
    const SEVERITY_ORDER = { high: 0, medium: 1, low: 2, info: 3 }
    
    /** 风险等级 → 中文 */
    const SEVERITY_LABEL = { high: '高危', medium: '中危', low: '低危', info: '建议' }
    
    /** 维度定义：顺序即面板展示顺序 */
    const DIMENSIONS = [
      { key: 'performance', label: '性能', weight: 0.26 },
      { key: 'availability', label: '可用性', weight: 0.22 },
      { key: 'config', label: '配置', weight: 0.2 },
      { key: 'security', label: '安全', weight: 0.2 },
      { key: 'capacity', label: '容量', weight: 0.12 },
    ]
    
    /** 等级阈值：从高到低匹配 */
    const GRADES = [
      { key: 'healthy', label: '健康', min: 90 },
      { key: 'low', label: '良好', min: 78 },
      { key: 'medium', label: '一般', min: 62 },
      { key: 'high', label: '风险', min: 45 },
      { key: 'critical', label: '严重', min: 0 },
    ]
    
    /**
     * 转数字，容忍 "1,024"、"92%"、"1.5G" 之外的脏值
     * @param {unknown} value 原始值
     * @param {number=} fallback 兜底
     * @returns {number} 数字
     */
    function num(value, fallback = 0) {
      if (typeof value === 'number') return Number.isFinite(value) ? value : fallback
      if (value === null || value === undefined) return fallback
    
      const parsed = Number(String(value).replace(/[,%\s]/g, ''))
    
      return Number.isFinite(parsed) ? parsed : fallback
    }
    
    /**
     * 取百分比，分母为 0 时返回 0
     * @param {number} part 分子
     * @param {number} total 分母
     * @returns {number} 0-100
     */
    function pct(part, total) {
      if (!total) return 0
    
      return (part / total) * 100
    }
    
    /**
     * 保留小数并去掉多余的 .0
     * @param {number} value 数字
     * @param {number=} digits 小数位
     * @returns {string} 文本
     */
    function round(value, digits = 1) {
      const factor = 10 ** digits
    
      return String(Math.round(value * factor) / factor)
    }
    
    /**
     * 字节数转可读容量
     * @param {number} bytes 字节
     * @returns {string} 如 1.2 GB
     */
    function bytes(bytes) {
      const value = num(bytes)
    
      if (!value) return '0 B'
    
      const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
      let index = 0
      let rest = value
    
      while (rest >= 1024 && index < units.length - 1) {
        rest /= 1024
        index += 1
      }
    
      return `${rest >= 100 || index === 0 ? Math.round(rest) : round(rest, 1)} ${units[index]}`
    }
    
    /**
     * 秒数转可读时长
     * @param {number} seconds 秒
     * @returns {string} 如 3 天 4 小时
     */
    function duration(seconds) {
      const value = Math.max(0, Math.round(num(seconds)))
    
      if (value < 60) return `${value} 秒`
      if (value < 3600) return `${Math.floor(value / 60)} 分钟`
      if (value < 86400) return `${Math.floor(value / 3600)} 小时 ${Math.floor((value % 3600) / 60)} 分`
    
      return `${Math.floor(value / 86400)} 天 ${Math.floor((value % 86400) / 3600)} 小时`
    }
    
    /**
     * 毫秒转可读耗时
     * @param {number} ms 毫秒
     * @returns {string} 文本
     */
    function elapsed(ms) {
      const value = Math.max(0, Math.round(num(ms)))
    
      if (value < 1000) return `${value} ms`
      if (value < 60000) return `${round(value / 1000, 2)} s`
    
      return `${Math.floor(value / 60000)} 分 ${Math.round((value % 60000) / 1000)} 秒`
    }
    
    /**
     * 解析版本号前两段，用于版本判断
     * @param {string} version 版本串
     * @returns {{major: number, minor: number, patch: number}} 版本三元组
     */
    function parseVersion(version) {
      const matched = String(version ?? '').match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/)
    
      return {
        major: matched ? num(matched[1]) : 0,
        minor: matched ? num(matched[2]) : 0,
        patch: matched ? num(matched[3]) : 0,
      }
    }
    
    /**
     * 截断长文本
     * @param {string} text 原文
     * @param {number} limit 上限
     * @returns {string} 截断结果
     */
    function truncate(text, limit = 220) {
      const value = String(text ?? '').replace(/\s+/g, ' ').trim()
    
      return value.length > limit ? `${value.slice(0, limit - 1)}…` : value
    }
    
    /**
     * 生成短 ID
     * @param {string=} prefix 前缀
     * @returns {string} ID
     */
    function uid(prefix = '') {
      const random = Math.random().toString(36).slice(2, 8)
    
      return `${prefix}${Date.now().toString(36)}${random}`
    }
    
    /**
     * 按等级排序（高危优先）
     * @param {Array<object>} findings 风险项
     * @returns {Array<object>} 排序后的副本
     */
    function sortFindings(findings) {
      return [...findings].sort((left, right) => {
        const diff = (SEVERITY_ORDER[left.severity] ?? 9) - (SEVERITY_ORDER[right.severity] ?? 9)
    
        return diff || String(left.title).localeCompare(String(right.title), 'zh-CN')
      })
    }
    
    /**
     * 取等级中文
     * @param {string} severity 等级
     * @returns {string} 中文
     */
    function severityLabel(severity) {
      return SEVERITY_LABEL[severity] ?? severity
    }
    
    /**
     * 安全地读对象路径，缺失返回兜底
     * @param {unknown} source 来源
     * @param {string} path 点路径
     * @param {unknown=} fallback 兜底
     * @returns {unknown} 值
     */
    function pick(source, path, fallback = undefined) {
      const parts = path.split('.')
      let current = source
    
      for (const part of parts) {
        if (current === null || current === undefined) return fallback
    
        current = current[part]
      }
    
      return current === undefined ? fallback : current
    }
    
    /**
     * 把任意值转成展示文本
     * @param {unknown} value 值
     * @returns {string} 文本
     */
    function text(value) {
      if (value === null || value === undefined) return '—'
      if (typeof value === 'boolean') return value ? '是' : '否'
      if (typeof value === 'object') return JSON.stringify(value)
    
      return String(value)
    }

    /* ---- lib/types.js ---- */
    /**
     * 数据库类型元数据：面板下拉、默认端口、表单默认值、驱动提示的唯一来源。
     *
     * 新增一种数据库时，只改这里 + lib/collect/registry.js（加一条适配器）+ 一个规则文件 +
     * 可选的采集明细，不需要动 index.js / 面板里的分支判断。
     *
     * family 决定用哪个采集器与连接方式：
     *   mysql      MySQL 协议（mysql2）
     *   postgres   PostgreSQL 协议（pg）
     *   sqlite     本地文件（node:sqlite）
     *   clickhouse HTTP 接口（原生 fetch，无第三方库）
     *   redis      RESP 协议（node:net，无第三方库）
     *   oracle     Oracle 协议（oracledb thin）
     *   sqlserver  SQL Server（mssql）
     *   mongodb    文档数据库（mongodb）
     *   dm         达梦 DM8（dmdb）
     *   db2        IBM Db2（可选 ibm_db）
     */
    
    /** 协议族中文名（面板分组、规则库标题共用） */
    const FAMILY_LABELS = {
      mysql: 'MySQL 协议族',
      postgres: 'PostgreSQL 协议族',
      sqlite: 'SQLite',
      clickhouse: 'ClickHouse',
      redis: 'Redis',
      oracle: 'Oracle',
      sqlserver: 'SQL Server',
      dm: '达梦 DM8',
      mongodb: 'MongoDB',
      db2: 'IBM Db2',
    }
    
    /** 全部支持的数据库类型 */
    const ENGINES = [
      {
        key: 'mysql',
        label: 'MySQL',
        short: 'MySQL',
        family: 'mysql',
        tone: 'mysql',
        defaultPort: 3306,
        defaultUser: 'root',
        defaultDatabase: '',
        driver: 'mysql2',
        hint: '5.6 及以上',
        vendor: 'Oracle',
      },
      {
        key: 'mariadb',
        label: 'MariaDB',
        short: 'MariaDB',
        family: 'mysql',
        tone: 'mysql',
        defaultPort: 3306,
        defaultUser: 'root',
        defaultDatabase: '',
        driver: 'mysql2',
        hint: '10.x 及以上',
        vendor: 'MariaDB Foundation',
      },
      {
        key: 'tidb',
        label: 'TiDB',
        short: 'TiDB',
        family: 'mysql',
        tone: 'mysql',
        defaultPort: 4000,
        defaultUser: 'root',
        defaultDatabase: '',
        driver: 'mysql2',
        hint: 'MySQL 协议，默认端口 4000',
        vendor: 'PingCAP',
      },
      {
        key: 'oceanbase',
        label: 'OceanBase MySQL',
        short: 'OceanBase',
        family: 'mysql',
        tone: 'mysql',
        defaultPort: 2881,
        defaultUser: 'root@test',
        defaultDatabase: '',
        driver: 'mysql2',
        hint: 'MySQL 模式，默认端口 2881',
        vendor: '蚂蚁集团',
      },
      {
        key: 'gbase',
        label: 'GBase 8a',
        short: 'GBase',
        family: 'mysql',
        tone: 'mysql',
        defaultPort: 5258,
        defaultUser: 'gbase',
        defaultDatabase: '',
        driver: 'mysql2',
        hint: 'MySQL 协议，默认端口 5258',
        vendor: '南大通用',
      },
      {
        key: 'postgres',
        label: 'PostgreSQL',
        short: 'PostgreSQL',
        family: 'postgres',
        tone: 'pg',
        defaultPort: 5432,
        defaultUser: 'postgres',
        defaultDatabase: 'postgres',
        driver: 'pg',
        hint: '10 及以上',
        vendor: 'PostgreSQL',
      },
      {
        key: 'kingbase',
        label: 'KingbaseES',
        short: 'KingbaseES',
        family: 'postgres',
        tone: 'pg',
        defaultPort: 54321,
        defaultUser: 'system',
        defaultDatabase: 'test',
        driver: 'pg',
        hint: 'PG 兼容，默认端口 54321',
        vendor: '人大金仓',
      },
      {
        key: 'opengauss',
        label: 'openGauss',
        short: 'openGauss',
        family: 'postgres',
        tone: 'pg',
        defaultPort: 5432,
        defaultUser: 'gaussdb',
        defaultDatabase: 'postgres',
        driver: 'pg',
        hint: 'PG 兼容（openGauss 内核）',
        vendor: '华为 / 海量',
      },
      {
        key: 'highgo',
        label: '瀚高 HighGo',
        short: 'HighGo',
        family: 'postgres',
        tone: 'pg',
        defaultPort: 5866,
        defaultUser: 'highgo',
        defaultDatabase: 'highgo',
        driver: 'pg',
        hint: 'PG 兼容，默认端口 5866',
        vendor: '瀚高基础软件',
      },
      {
        key: 'uxdb',
        label: '优炫 UXDB',
        short: 'UXDB',
        family: 'postgres',
        tone: 'pg',
        defaultPort: 5432,
        defaultUser: 'uxdb',
        defaultDatabase: 'uxdb',
        driver: 'pg',
        hint: 'PG 兼容',
        vendor: '优炫软件',
      },
      {
        key: 'vastbase',
        label: 'Vastbase',
        short: 'Vastbase',
        family: 'postgres',
        tone: 'pg',
        defaultPort: 5432,
        defaultUser: 'vastbase',
        defaultDatabase: 'vastbase',
        driver: 'pg',
        hint: 'PG 兼容',
        vendor: '海量数据',
      },
      {
        key: 'ivorysql',
        label: 'IvorySQL',
        short: 'IvorySQL',
        family: 'postgres',
        tone: 'pg',
        defaultPort: 5432,
        defaultUser: 'postgres',
        defaultDatabase: 'postgres',
        driver: 'pg',
        hint: 'PG 兼容（兼容 Oracle 语法）',
        vendor: '瀚高基础软件',
      },
      {
        key: 'sqlite',
        label: 'SQLite',
        short: 'SQLite',
        family: 'sqlite',
        tone: 'lite',
        defaultPort: '',
        defaultUser: '',
        defaultDatabase: '',
        driver: 'node:sqlite',
        hint: '本地 .db 文件，Node 22.5+',
        vendor: 'SQLite',
      },
      {
        key: 'clickhouse',
        label: 'ClickHouse',
        short: 'ClickHouse',
        family: 'clickhouse',
        tone: 'ch',
        defaultPort: 8123,
        defaultUser: 'default',
        defaultDatabase: 'default',
        driver: 'fetch',
        hint: 'HTTP 接口，默认端口 8123',
        vendor: 'ClickHouse Inc.',
      },
      {
        key: 'redis',
        label: 'Redis',
        short: 'Redis',
        family: 'redis',
        tone: 'redis',
        defaultPort: 6379,
        defaultUser: '',
        defaultDatabase: '0',
        driver: 'net',
        hint: '单节点，RESP 协议，默认端口 6379',
        vendor: 'Redis / Valkey',
      },
      {
        key: 'oracle',
        label: 'Oracle',
        short: 'Oracle',
        family: 'oracle',
        tone: 'oracle',
        defaultPort: 1521,
        defaultUser: 'system',
        defaultDatabase: 'ORCL',
        driver: 'oracledb',
        hint: '11g 及以上，thin 模式免客户端',
        vendor: 'Oracle',
      },
      {
        key: 'oceanbase-oracle',
        label: 'OceanBase Oracle',
        short: 'OB Oracle',
        family: 'oracle',
        tone: 'oracle',
        defaultPort: 2883,
        defaultUser: 'sys@orcl',
        defaultDatabase: 'ORCL',
        driver: 'oracledb',
        hint: 'Oracle 租户，默认端口 2883',
        vendor: '蚂蚁集团',
      },
      {
        key: 'sqlserver',
        label: 'SQL Server',
        short: 'SQL Server',
        family: 'sqlserver',
        tone: 'mssql',
        defaultPort: 1433,
        defaultUser: 'sa',
        defaultDatabase: 'master',
        driver: 'mssql',
        hint: '2012 及以上',
        vendor: 'Microsoft',
      },
      {
        key: 'dm',
        label: '达梦 DM8',
        short: 'DM8',
        family: 'dm',
        tone: 'dm',
        defaultPort: 5236,
        defaultUser: 'SYSDBA',
        defaultDatabase: 'DAMENG',
        driver: 'dmdb',
        hint: 'DM8，默认端口 5236',
        vendor: '达梦数据',
      },
      {
        key: 'mongodb',
        label: 'MongoDB',
        short: 'MongoDB',
        family: 'mongodb',
        tone: 'mongo',
        defaultPort: 27017,
        defaultUser: '',
        defaultDatabase: 'admin',
        driver: 'mongodb',
        hint: '4.4 及以上，副本集/单节点',
        vendor: 'MongoDB',
      },
      {
        key: 'db2',
        label: 'IBM Db2',
        short: 'Db2',
        family: 'db2',
        tone: 'db2',
        defaultPort: 50000,
        defaultUser: 'db2admin',
        defaultDatabase: 'SAMPLE',
        driver: 'ibm_db',
        hint: 'LUW 11.5，需 ibm_db 驱动',
        vendor: 'IBM',
      },
      {
        key: 'halodb',
        label: 'HaloDB（海量）',
        short: 'HaloDB',
        family: 'postgres',
        tone: 'pg',
        defaultPort: 5432,
        defaultUser: 'halo',
        defaultDatabase: 'halo',
        driver: 'pg',
        hint: 'PG 兼容，默认端口 5432',
        vendor: '海量数据',
      },
      {
        key: 'redis-cluster',
        label: 'Redis Cluster',
        short: 'Redis 集群',
        family: 'redis',
        tone: 'redis',
        defaultPort: 6379,
        defaultUser: '',
        defaultDatabase: '0',
        driver: 'net',
        hint: '逐主节点采集，填任一节点即可',
        vendor: 'Redis / Valkey',
      },
    ]
    
    /** 按 key 索引 */
    const BY_KEY = new Map(ENGINES.map((engine) => [engine.key, engine]))
    
    /**
     * 取类型元数据
     * @param {string=} key 类型 key
     * @returns {object} 元数据（未知类型回落到 MySQL）
     */
    function typeMeta(key) {
      return BY_KEY.get(key) ?? BY_KEY.get('mysql')
    }
    
    /**
     * 类型是否存在
     * @param {string} key 类型 key
     * @returns {boolean} 是否存在
     */
    function hasType(key) {
      return BY_KEY.has(key)
    }
    
    /**
     * 类型显示名
     * @param {string=} key 类型 key
     * @returns {string} 显示名
     */
    function typeLabel(key) {
      return typeMeta(key).label
    }
    
    /**
     * 该类型是否属于某个协议族
     * @param {string=} key 类型 key
     * @param {string} family 协议族
     * @returns {boolean} 是否
     */
    function isFamily(key, family) {
      return typeMeta(key).family === family
    }
    
    /**
     * 类型所属协议族
     * @param {string=} key 类型 key
     * @returns {string} family
     */
    function familyOf(key) {
      return typeMeta(key).family
    }
    
    /**
     * 表单默认值
     * @param {string=} key 类型 key
     * @returns {{host: string, port: number|string, user: string, database: string}} 默认值
     */
    function typeDefaults(key) {
      const meta = typeMeta(key)
    
      return {
        host: meta.family === 'sqlite' ? '' : '127.0.0.1',
        port: meta.defaultPort,
        user: meta.defaultUser,
        database: meta.defaultDatabase,
      }
    }
    
    /**
     * 连接描述：主机:端口 / 文件
     * @param {object} source 数据源
     * @returns {string} 描述
     */
    function endpointOf(source) {
      if (typeMeta(source?.type).family === 'sqlite') return source?.file || source?.database || '—'
      if (typeMeta(source?.type).family === 'redis') return `${source?.host || '127.0.0.1'}:${source?.port || 6379}/${source?.database || 0}`
    
      return `${source?.host || '127.0.0.1'}${source?.port ? `:${source.port}` : ''}`
    }

    /* ---- client/icons.js ---- */
    /**
     * 数据库类型 SVG 图标：内联生成，不依赖外部图片或品牌素材。
     * 统一「圆角底色 + 数据库圆柱 + 类型缩写」，颜色按产品区分，面板与报告共用。
     */
    
    /** 每个类型的品牌色与缩写 */
    const ICON_META = {
      mysql: ['#0e7490', 'My'],
      mariadb: ['#7c3aed', 'Ma'],
      tidb: ['#dc2626', 'Ti'],
      oceanbase: ['#2563eb', 'OB'],
      gbase: ['#e11d48', 'GB'],
      postgres: ['#336791', 'PG'],
      kingbase: ['#b45309', 'KB'],
      opengauss: ['#0f766e', 'OG'],
      highgo: ['#be123c', 'HG'],
      uxdb: ['#1d4ed8', 'UX'],
      vastbase: ['#0369a1', 'VB'],
      ivorysql: ['#7c2d12', 'IV'],
      halodb: ['#0f766e', 'HD'],
      sqlite: ['#0f766e', 'SL'],
      clickhouse: ['#d97706', 'CH'],
      redis: ['#dc2626', 'Rd'],
      'redis-cluster': ['#991b1b', 'RC'],
      oracle: ['#c74634', 'Or'],
      'oceanbase-oracle': ['#1e40af', 'OO'],
      sqlserver: ['#b91c1c', 'MS'],
      dm: ['#7c3aed', 'DM'],
      mongodb: ['#16a34a', 'Mg'],
      db2: ['#1e40af', 'DB'],
    }
    
    /**
     * 生成一枚 SVG 图标
     * @param {string} color 底色
     * @param {string} text 缩写
     * @returns {string} SVG 字符串
     */
    function iconSvg(color, text) {
      return `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">`
        + `<rect width="24" height="24" rx="6" fill="${color}"/>`
        + `<rect width="24" height="10" rx="6" fill="#fff" opacity=".08"/>`
        + `<ellipse cx="12" cy="6.2" rx="5.2" ry="2.2" fill="none" stroke="#fff" stroke-width="1.35" opacity=".95"/>`
        + `<path d="M6.8 6.2v4.3c0 1.2 2.33 2.2 5.2 2.2s5.2-1 5.2-2.2V6.2" fill="none" stroke="#fff" stroke-width="1.35" opacity=".95"/>`
        + `<text x="12" y="20.2" text-anchor="middle" font-family="Inter, Segoe UI, sans-serif" font-size="7.4" font-weight="700" fill="#fff">${text}</text>`
        + '</svg>'
    }
    
    /** 类型 → 图标 SVG */
    const DB_ICONS = Object.fromEntries(
      ENGINES.map((engine) => {
        const [color, text] = ICON_META[engine.key] ?? ['#475569', engine.short.slice(0, 2)]
    
        return [engine.key, iconSvg(color, text)]
      }),
    )

/* ================= 常量 ================= */

    const PANEL_ID = 'dbcheck'
    const API_BASE = `${typeof location === 'undefined' ? '' : location.origin}/dbcheck/`
    const ACTIVE_KEY = 'dsh-dbcheck:active'
    const TYPE_LABEL = Object.fromEntries(ENGINES.map((engine) => [engine.key, engine.label]))
    const TYPE_TONE = Object.fromEntries(ENGINES.map((engine) => [engine.key, engine.tone]))
    const TYPE_SHORT = Object.fromEntries(ENGINES.map((engine) => [engine.key, engine.short]))
    const TYPE_BY_KEY = Object.fromEntries(ENGINES.map((engine) => [engine.key, engine]))
    /**
     * 数据库类型图标
     * @param {string} type 类型
     * @returns {object} React 节点
     */
    function typeIcon(type) {
      return h('span', {
        className: 'db-icon',
        title: TYPE_LABEL[type] ?? type,
        dangerouslySetInnerHTML: { __html: DB_ICONS[type] ?? DB_ICONS.mysql },
      })
    }
    const TYPE_GROUPS = ENGINES.reduce((groups, engine) => {
      const found = groups.find((group) => group.family === engine.family)

      if (found) found.engines.push(engine)
      else groups.push({ family: engine.family, label: FAMILY_LABELS[engine.family] ?? engine.family, engines: [engine] })

      return groups
    }, [])
    const FAMILY_TAB = { mysql: 'MySQL', postgres: 'PostgreSQL', sqlite: 'SQLite', clickhouse: 'ClickHouse', redis: 'Redis' }
    const SEV_TONE = { high: 'high', medium: 'medium', low: 'low', info: 'info' }
    const FILTERS = [
      ['all', '全部'],
      ['high', '高危'],
      ['medium', '中危'],
      ['low', '低危'],
      ['info', '建议'],
    ]
    const VIEWS = [
      ['overview', '总览', 'grid'],
      ['findings', '问题清单', 'list'],
      ['facts', '采集明细', 'table'],
      ['history', '巡检历史', 'clock'],
      ['schedule', '定时巡检', 'timer'],
      ['sources', '数据源', 'database'],
      ['rules', '规则库', 'sliders'],
      ['templates', '报告模板', 'copy'],
    ]

    /**
     * 按类型取一份常用默认表单（端口/用户/库来自 lib/types.js）
     * @param {string} type 数据源类型
     * @returns {object} 表单初值
     */
    function sourceDraft(type = 'mysql') {
      const defaults = typeDefaults(type)

      return {
        type,
        name: '',
        password: '',
        file: '',
        ssl: false,
        note: '',
        host: defaults.host,
        port: defaults.port,
        user: defaults.user,
        database: defaults.database,
      }
    }

    /* ================= 工具 ================= */

    /**
     * 调 Host 接口
     * @param {string} path 相对路径
     * @param {RequestInit=} init 参数
     * @returns {Promise<any>} 响应体
     */
    async function api(path, init) {
      const response = await fetch(`${API_BASE}${path}`, {
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        ...init,
      })

      let body = null

      try {
        body = await response.json()
      } catch {
        body = null
      }

      if (!response.ok) throw new Error(body?.error ?? `请求失败（HTTP ${response.status}）`)

      return body
    }

    /**
     * 复制文本
     * @param {string} value 文本
     * @returns {Promise<boolean>} 是否成功
     */
    async function copyText(value) {
      try {
        await navigator.clipboard.writeText(value)
        return true
      } catch {
        // 退化方案：老浏览器 / 非安全上下文
      }

      try {
        const area = document.createElement('textarea')
        area.value = value
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        const done = document.execCommand('copy')
        document.body.removeChild(area)
        return done
      } catch {
        return false
      }
    }

    /**
     * 触发浏览器下载（Electron 里比 window.open / 裸 anchor 更可靠）
     * @param {string} content 内容
     * @param {string} filename 文件名
     * @param {string} type MIME
     */
    function saveBlob(content, filename, type) {
      const url = URL.createObjectURL(new Blob([content], { type }))
      const anchor = document.createElement('a')

      anchor.href = url
      anchor.download = filename
      anchor.style.display = 'none'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 4000)
    }

    /**
     * 时间格式：12-05 14:32
     * @param {number} stamp 时间戳
     * @returns {string} 文本
     */
    function shortTime(stamp) {
      if (!stamp) return '—'

      const date = new Date(stamp)
      const pad = (value) => String(value).padStart(2, '0')

      return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    /**
     * 完整时间：2026-12-05 14:32:10
     * @param {number} stamp 时间戳
     * @returns {string} 文本
     */
    function fullTime(stamp) {
      if (!stamp) return '—'

      const date = new Date(stamp)
      const pad = (value) => String(value).padStart(2, '0')

      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    }

    /**
     * 数字加千分位
     * @param {number} value 数字
     * @returns {string} 文本
     */
    function thousands(value) {
      return Number(value || 0).toLocaleString('en-US')
    }

    /**
     * 维度中文
     * @param {string} key 维度
     * @returns {string} 名称
     */
    function dimLabel(key) {
      const found = DIMENSIONS.find((item) => item.key === key)

      return found ? found.label : key
    }

    /* ================= 定时巡检工具 ================= */

    const SCHEDULE_MODES = [
      ['daily', '每天'],
      ['weekly', '每周'],
      ['interval', '按间隔'],
      ['once', '仅一次'],
    ]
    const WEEKDAYS = [[1, '一'], [2, '二'], [3, '三'], [4, '四'], [5, '五'], [6, '六'], [7, '日']]

    /**
     * 新建计划的默认表单
     * @param {object} source 默认数据源
     * @returns {object} 表单
     */
    function scheduleDraft(source) {
      return {
        name: source ? `${source.name} · 定时巡检` : '',
        sourceId: source?.id ?? '',
        mode: 'daily',
        time: '09:00',
        weekdays: [1, 2, 3, 4, 5],
        intervalMinutes: 60,
        at: '',
        enabled: true,
        persist: true,
        catchUp: false,
        note: '',
      }
    }

    /**
     * 计划的文字描述（不含「下次」）
     * @param {object} schedule 计划
     * @returns {string} 描述
     */
    function describeSchedule(schedule) {
      if (schedule.mode === 'daily') return `每天 ${schedule.time}`
      if (schedule.mode === 'weekly') return `每${(schedule.weekdays ?? []).map((day) => `周${WEEKDAYS.find((item) => item[0] === day)?.[1] ?? day}`).join('、')} ${schedule.time}`

      if (schedule.mode === 'interval') {
        const minutes = Number(schedule.intervalMinutes) || 60

        return minutes % 60 === 0 ? `每 ${minutes / 60} 小时` : `每 ${minutes} 分钟`
      }

      return schedule.at ? `仅一次 · ${fullTime(schedule.at)}` : '仅一次'
    }

    /**
     * 下次时间的友好文案
     * @param {number} stamp 时间戳
     * @returns {string} 文案
     */
    function relativeNext(stamp) {
      if (!stamp) return '—'

      const diff = stamp - Date.now()
      const date = new Date(stamp)
      const today = new Date()
      const sameDay = date.toDateString() === today.toDateString()

      today.setDate(today.getDate() + 1)

      const tomorrow = date.toDateString() === today.toDateString()
      const clock = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`

      if (diff < 60_000) return '即将执行'
      if (diff < 3_600_000) return `${Math.max(1, Math.round(diff / 60_000))} 分钟后`
      if (sameDay) return `今天 ${clock}`
      if (tomorrow) return `明天 ${clock}`
      if (diff < 7 * 86_400_000) return `周${WEEKDAYS.find((item) => item[0] === (date.getDay() || 7))?.[1]} ${clock}`

      return shortTime(stamp)
    }

    /**
     * 表单预览用的下次时间（和 Host 的算法保持一致，仅用于编辑器提示）
     * @param {object} draft 表单
     * @returns {number|null} 时间戳
     */
    function previewNext(draft) {
      const now = Date.now()
      const at = (day, h, m) => {
        const date = new Date(day)

        date.setHours(h, m, 0, 0)

        return date.getTime()
      }

      if (draft.mode === 'once') return draft.at ? new Date(draft.at).getTime() || null : null

      if (draft.mode === 'interval') {
        const minutes = Math.max(5, Number(draft.intervalMinutes) || 60)

        return now + minutes * 60_000
      }

      const [h, m] = String(draft.time || '09:00').split(':').map(Number)

      if (draft.mode === 'weekly') {
        const cursor = new Date(now)

        for (let offset = 0; offset < 8; offset += 1) {
          const stamp = at(cursor, h, m)
          const iso = cursor.getDay() === 0 ? 7 : cursor.getDay()

          if (stamp > now && (draft.weekdays ?? []).includes(iso)) return stamp

          cursor.setDate(cursor.getDate() + 1)
        }

        return null
      }

      const today = at(new Date(now), h, m)

      if (today > now) return today

      const tomorrow = new Date(now)

      tomorrow.setDate(tomorrow.getDate() + 1)

      return at(tomorrow, h, m)
    }

    /**
     * datetime-local 输入框的初值（当前时间 + 1 小时，取整到 5 分钟）
     * @returns {string} 形如 2026-12-05T09:00
     */
    function defaultOnceValue() {
      const date = new Date(Date.now() + 3_600_000)

      date.setMinutes(Math.ceil(date.getMinutes() / 5) * 5, 0, 0)

      const pad = (value) => String(value).padStart(2, '0')

      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    /**
     * 图标（24 网格，描边风格）
     * @param {{name: string, size?: number}} props 参数
     * @returns {object} SVG
     */
    function Icon(props) {
      const paths = {
        grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
        list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
        table: 'M3 5h18v14H3zM3 10h18M9 10v9M15 10v9',
        clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7.5v4.8l3 1.7',
        timer: 'M12 8v4.2l2.8 1.6M9.5 2.5h5M12 5.5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zM4.5 6.8l1.6-1.6M19.5 6.8l-1.6-1.6',
        database: 'M12 3c4.4 0 8 1.6 8 3.5S16.4 10 12 10 4 8.4 4 6.5 7.6 3 12 3zM4 6.5v11C4 19.4 7.6 21 12 21s8-1.6 8-3.5v-11M4 12c0 1.9 3.6 3.5 8 3.5s8-1.6 8-3.5',
        play: 'M8 5.5v13l10.5-6.5z',
        download: 'M12 4v11m0 0l-4-4m4 4l4-4M5 19h14',
        plus: 'M12 5v14M5 12h14',
        x: 'M6 6l12 12M18 6L6 18',
        search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.2-4.2',
        down: 'M6 9l6 6 6-6',
        right: 'M9 6l6 6-6 6',
        left: 'M15 6l-6 6 6 6',
        alert: 'M12 4.2l8.4 15.6H3.6zM12 9.6v4.2M12 17h.01',
        shield: 'M12 3l8 3v5.6c0 4.6-3.4 8-8 9.4-4.6-1.4-8-4.8-8-9.4V6z',
        copy: 'M9 9h10.5v10.5H9zM4.5 15V4.5H15',
        check: 'M4.5 12.5l5 5L20 5.5',
        trash: 'M4 7h16M9.5 7V4h5v3M6.5 7l1 13h9l1-13',
        edit: 'M4 20h4L19.5 8.5l-4-4L4 16z',
        refresh: 'M20 11a8 8 0 1 0-2.3 6.4M20 4.5V11h-6.5',
        external: 'M14 4h6v6M20 4l-8.5 8.5M18 14v6H4V6h6',
        bolt: 'M13 2.5L4.5 14H10l-1 7.5L19.5 10H14z',
        sliders: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5V9M8 14.5V19',
        filter: 'M4 6h16M7 12h10M10 18h4',
        gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
        info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 8h.01',
        book: 'M4 4.5A2.5 2.5 0 0 1 6.5 2H20v18H6.5A2.5 2.5 0 0 0 4 22zM4 19.5A2.5 2.5 0 0 1 6.5 17H20',
        eye: 'M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6zM12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
        dot: 'M12 12h.01',
      }

      const size = props.size ?? 16

      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('path', { d: paths[props.name] ?? paths.dot }),
      )
    }

    /* ================= 通用组件 ================= */

    /**
     * 宿主明暗档探测：读宿主背景 token 的亮度，写到 :root[data-db-dark]，样式表据此换一套 token
     * @param {string} value 颜色值
     * @returns {boolean|null} 是否深色（判不出来给 null）
     */
    function isDarkColor(value) {
      const text = String(value ?? '').trim()

      if (!text || text === 'transparent') return null

      let r
      let g
      let b

      const hex = text.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)

      if (hex) {
        let digits = hex[1]

        if (digits.length === 3) digits = digits.split('').map((char) => char + char).join('')

        r = parseInt(digits.slice(0, 2), 16)
        g = parseInt(digits.slice(2, 4), 16)
        b = parseInt(digits.slice(4, 6), 16)
      } else {
        const rgb = text.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?/)

        if (!rgb) return null
        if (rgb[4] !== undefined && Number(rgb[4]) === 0) return null

        r = Number(rgb[1])
        g = Number(rgb[2])
        b = Number(rgb[3])
      }

      return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.45
    }

    /**
     * 同步宿主明暗档（跟实际渲染出来的背景走，不看 color-scheme）
     */
    function syncTheme() {
      if (typeof document === 'undefined') return

      const root = getComputedStyle(document.documentElement)
      let dark = isDarkColor(root.getPropertyValue('--dsw-alias-bg-base'))

      if (dark === null && document.body) dark = isDarkColor(getComputedStyle(document.body).backgroundColor)
      if (dark === null) dark = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches

      document.documentElement.dataset.dbDark = dark ? '1' : '0'
    }

    /**
     * 页面容器：卡片之间统一 16px 间距
     * @param {{children?: any, className?: string}} props 参数
     * @returns {object} 容器
     */
    function Page(props) {
      return h('div', { className: `db-page ${props.className ?? ''}`.trim() }, props.children)
    }

    /**
     * 卡片：1px 边框 + 2px 圆角，标题条高 48
     * @param {{title?: string, sub?: string, extra?: any, flush?: boolean, className?: string, style?: object, children?: any}} props 参数
     * @returns {object} 卡片
     */
    function Card(props) {
      const hasHead = Boolean(props.title || props.extra)

      return h(
        'section',
        { className: `db-card ${props.className ?? ''}`.trim(), style: props.style },
        hasHead
          ? h(
            'div',
            { className: 'db-card-head' },
            h(
              'div',
              { className: 'db-card-heading' },
              props.title ? h('h3', null, props.title) : null,
              props.sub ? h('span', { className: 'db-card-sub' }, props.sub) : null,
            ),
            props.extra ? h('div', { className: 'db-card-extra' }, props.extra) : null,
          )
          : null,
        h('div', { className: `db-card-body${props.flush ? ' is-flush' : ''}` }, props.children),
      )
    }

    /**
     * 指标卡行
     * @param {{children?: any}} props 参数
     * @returns {object} 栅格
     */
    function Stats(props) {
      return h('div', { className: 'db-stats' }, props.children)
    }

    /**
     * 指标卡：12px 标签 + 26px 数值 + 一句补充
     * @param {{label: string, value: any, foot?: any, icon?: string, tone?: string, valueStyle?: object, onClick?: Function, title?: string}} props 参数
     * @returns {object} 指标卡
     */
    function Stat(props) {
      const inner = [
        h(
          'div',
          { className: 'db-stat-top', key: 'top' },
          h('span', { className: 'db-stat-label', title: typeof props.label === 'string' ? props.label : undefined }, props.label),
          props.icon
            ? h(
              'span',
              {
                className: 'db-stat-icon',
                style: { '--db-chip': props.tone ? `var(--db-hue-${props.tone})` : 'var(--db-brand)' },
              },
              h(Icon, { name: props.icon, size: 15 }),
            )
            : null,
        ),
        h('div', { className: 'db-stat-value', key: 'value', style: props.valueStyle }, props.value),
        props.foot ? h('div', { className: 'db-stat-foot', key: 'foot' }, props.foot) : null,
      ]

      return props.onClick
        ? h('button', { type: 'button', className: 'db-stat is-click', onClick: props.onClick, title: props.title }, inner)
        : h('section', { className: 'db-stat' }, inner)
    }

    /**
     * 查询卡里的字段：标签在左、控件在右
     * @param {{label: string, required?: boolean, className?: string, children?: any}} props 参数
     * @returns {object} 字段
     */
    function Field(props) {
      return h(
        'label',
        { className: `db-field ${props.className ?? ''}`.trim() },
        h('span', { className: 'db-field-label' }, props.label, props.required ? h('em', null, '*') : null),
        props.children,
      )
    }

    /**
     * 查询卡：4 列栅格 + 底部操作条
     * @param {{children?: any, onReset?: Function, hint?: string, actions?: any}} props 参数
     * @returns {object} 查询卡
     */
    function FilterBar(props) {
      return h(
        'div',
        { className: 'db-filters' },
        h('div', { className: 'db-filters-grid' }, props.children),
        h(
          'div',
          { className: 'db-filters-foot' },
          h(
            'div',
            { className: 'db-filters-btns' },
            h('button', { type: 'button', className: 'db-btn', disabled: !props.onReset, onClick: props.onReset }, h(Icon, { name: 'refresh', size: 13 }), '重置'),
            props.actions ?? null,
          ),
          props.hint ? h('span', { className: 'db-filters-hint' }, props.hint) : null,
        ),
      )
    }

    /**
     * 表格工具条：#fafafa 底，左侧主操作、右侧工具
     * @param {{left?: any, right?: any}} props 参数
     * @returns {object} 工具条
     */
    function Toolbar(props) {
      return h(
        'div',
        { className: 'db-toolbar' },
        h('div', { className: 'db-toolbar-left' }, props.left ?? null),
        h('div', { className: 'db-toolbar-right' }, props.right ?? null),
      )
    }

    /**
     * 状态标签条：带数量的下划线页签
     * @param {{value: string, items: Array<object>, onChange: Function}} props 参数
     * @returns {object} 页签
     */
    function StatusTabs(props) {
      const items = props.items ?? []

      return h(
        'div',
        { className: 'db-tabs', role: 'tablist' },
        items.map((item) => {
          const key = String(item.key ?? item.value)
          const on = String(props.value) === key

          return h(
            'button',
            {
              type: 'button',
              key,
              role: 'tab',
              'aria-selected': String(on),
              className: `db-tab${on ? ' is-active' : ''}`,
              onClick: () => props.onChange?.(key),
            },
            h('span', { className: 'db-tab-label' }, item.label),
            item.count === undefined || item.count === null ? null : h('span', { className: 'db-tab-count' }, item.count),
          )
        }),
      )
    }

    /**
     * 表格：bordered + fixed 列宽 + 一列一字段
     * @param {{columns: Array<object>, rows: Array<object>, rowKey?: Function, onRow?: Function, empty?: any, className?: string}} props 参数
     * @returns {object} 表格
     */
    function Table(props) {
      const columns = props.columns ?? []
      const rows = props.rows ?? []
      const minWidth = columns.reduce((sum, column) => sum + (Number(column.width) || 0), 0)

      if (!rows.length) {
        return props.empty ?? h(Empty, {
          icon: props.emptyIcon ?? 'search',
          title: props.emptyTitle ?? '没有数据',
          desc: props.emptyDesc ?? '',
        })
      }

      return h(
        'div',
        { className: `db-table-wrap ${props.className ?? ''}`.trim() },
        h(
          'table',
          { className: 'db-table', style: minWidth ? { minWidth } : undefined },
          h('colgroup', null, columns.map((column, index) => h('col', { key: index, style: column.width ? { width: column.width } : undefined }))),
          h(
            'thead',
            null,
            h('tr', null, columns.map((column, index) => h(
              'th',
              { key: index, className: column.align === 'right' ? 'is-right' : undefined },
              column.title,
            ))),
          ),
          h(
            'tbody',
            null,
            rows.map((row, rowIndex) => h(
              'tr',
              {
                key: props.rowKey ? props.rowKey(row, rowIndex) : (row.id ?? rowIndex),
                className: [props.onRow ? 'is-click' : '', props.rowClass ? props.rowClass(row) : ''].join(' ').trim() || undefined,
                onClick: props.onRow ? () => props.onRow(row) : undefined,
              },
              columns.map((column, cellIndex) => h(
                'td',
                {
                  key: cellIndex,
                  className: [column.align === 'right' ? 'is-right' : '', column.className ?? ''].join(' ').trim() || undefined,
                },
                column.render ? column.render(row, rowIndex) : row[column.key],
              )),
            )),
          ),
        ),
      )
    }

    /**
     * 分页条：共 N 条 + 每页条数 + 页码
     * @param {{page: number, pageSize: number, total: number, onChange: Function, onSize?: Function}} props 参数
     * @returns {object} 分页
     */
    function Pager(props) {
      const total = props.total ?? 0
      const size = props.pageSize ?? 10
      const pages = Math.max(1, Math.ceil(total / size))
      const page = Math.min(Math.max(1, props.page ?? 1), pages)
      const numbers = []

      if (pages <= 7) {
        for (let index = 1; index <= pages; index += 1) numbers.push(index)
      } else {
        const start = Math.max(2, Math.min(page - 1, pages - 4))
        const end = Math.min(pages - 1, Math.max(page + 1, 5))

        numbers.push(1)
        if (start > 2) numbers.push('…')
        for (let index = start; index <= end; index += 1) numbers.push(index)
        if (end < pages - 1) numbers.push('…')
        numbers.push(pages)
      }

      return h(
        'div',
        { className: 'db-pager' },
        h('div', { className: 'db-pager-info' }, '共 ', h('b', null, total), ' 条'),
        h(
          'div',
          { className: 'db-pager-right' },
          props.onSize
            ? h(
              'label',
              { className: 'db-pager-size' },
              '每页',
              h(
                'select',
                { value: size, onChange: (event) => props.onSize(Number(event.target.value)) },
                [10, 20, 50].map((value) => h('option', { key: value, value }, value)),
              ),
              '条',
            )
            : h('span', { className: 'db-pager-size' }, `每页 ${size} 条`),
          h(
            'div',
            { className: 'db-pager-pages' },
            h(
              'button',
              { type: 'button', className: 'db-pager-num', disabled: page <= 1, onClick: () => props.onChange(page - 1), 'aria-label': '上一页' },
              h(Icon, { name: 'left', size: 12 }),
            ),
            numbers.map((number, index) => (number === '…'
              ? h('span', { key: `gap-${index}`, className: 'db-pager-num is-gap' }, '···')
              : h(
                'button',
                { key: number, type: 'button', className: `db-pager-num${number === page ? ' is-active' : ''}`, onClick: () => props.onChange(number) },
                number,
              ))),
            h(
              'button',
              { type: 'button', className: 'db-pager-num', disabled: page >= pages, onClick: () => props.onChange(page + 1), 'aria-label': '下一页' },
              h(Icon, { name: 'right', size: 12 }),
            ),
          ),
        ),
      )
    }

    /**
     * 状态文字：圆点 + 中性文字
     * @param {{tone?: string, children?: any}} props 参数
     * @returns {object} 状态
     */
    function Status(props) {
      return h('span', { className: 'db-status' }, h('i', { className: `db-status-dot db-dot-${props.tone ?? 'ok'}` }), props.children)
    }

    /**
     * 小标签
     * @param {{tone?: string, title?: string, children?: any}} props 参数
     * @returns {object} 标签
     */
    function Pill(props) {
      return h('span', { className: `db-pill db-tone-${props.tone ?? 'info'}`, title: props.title }, props.children)
    }

    /**
     * 等级/风险徽标（浅底 + 同色字）
     * @param {{tone: string, children?: any}} props 参数
     * @returns {object} 徽标
     */
    function Tag(props) {
      return h('span', { className: `db-tag db-tone-${props.tone ?? 'info'}` }, props.children)
    }

    /**
     * 健康评分环（纯色描边，不用渐变）
     * @param {{score: number, grade: string, label: string}} props 参数
     * @returns {object} 组件
     */
    function ScoreRing(props) {
      const [value, setValue] = useState(0)
      const radius = 54
      const circumference = 2 * Math.PI * radius

      useEffect(() => {
        const timer = setTimeout(() => setValue(props.score), 80)

        return () => clearTimeout(timer)
      }, [props.score])

      const offset = circumference * (1 - Math.max(0, Math.min(100, value)) / 100)

      return h(
        'div',
        { className: `db-ring db-grade-${props.grade}` },
        h(
          'div',
          { className: 'db-ring-dial' },
          h(
            'svg',
            { width: 136, height: 136, viewBox: '0 0 136 136' },
            h('circle', { cx: 68, cy: 68, r: radius, fill: 'none', stroke: 'var(--db-split)', strokeWidth: 8 }),
            h('circle', {
              cx: 68,
              cy: 68,
              r: radius,
              fill: 'none',
              stroke: 'var(--db-grade)',
              strokeWidth: 8,
              strokeDasharray: `${circumference} ${circumference}`,
              strokeDashoffset: offset,
              transform: 'rotate(-90 68 68)',
              style: { transition: 'stroke-dashoffset 900ms cubic-bezier(.22,.61,.36,1)' },
            }),
          ),
          h(
            'div',
            { className: 'db-ring-center' },
            h('b', null, props.score),
            h('span', null, '/ 100'),
          ),
        ),
        h('div', { className: 'db-ring-foot' }, h('em', null, props.label)),
      )
    }

    /**
     * 空状态
     * @param {{icon?: string, title: string, desc: string, children?: any}} props 参数
     * @returns {object} 组件
     */
    function Empty(props) {
      return h(
        'div',
        { className: 'db-empty' },
        h('div', { className: 'db-empty-icon' }, h(Icon, { name: props.icon ?? 'database', size: 20 })),
        h('h3', null, props.title),
        props.desc ? h('p', null, props.desc) : null,
        props.children ? h('div', { className: 'db-empty-actions' }, props.children) : null,
      )
    }

    /**
     * 搜索框
     * @param {{value: string, placeholder: string, onChange: Function, className?: string}} props 参数
     * @returns {object} 组件
     */
    function SearchBox(props) {
      return h(
        'div',
        { className: `db-search ${props.className ?? ''}`.trim() },
        h(Icon, { name: 'search', size: 14 }),
        h('input', {
          value: props.value,
          placeholder: props.placeholder,
          onChange: (event) => props.onChange(event.target.value),
        }),
      )
    }

    /**
     * 键值块：两列网格
     * @param {{rows: Array<object>}} props 参数
     * @returns {object} 表格
     */
    function Kv(props) {
      return h(
        'div',
        { className: 'db-kv' },
        props.rows.map((row) => h(
          'div',
          { className: 'db-kv-row', key: row.name },
          h('span', { title: row.name }, row.name),
          h('b', { title: row.value }, row.value),
        )),
      )
    }

    /* ================= 总览 ================= */

    /**
     * 总览页
     * @param {{result: object, runs: Array<object>, onOpenFinding: Function, onNav: Function, onExport: Function, onCopy: Function}} props 参数
     * @returns {object} 组件
     */
    function Overview(props) {
      const result = props.result
      const previous = props.runs.find((run) => run.id !== result.id && run.sourceId === result.sourceId)
      const delta = previous ? result.score - previous.score : null
      const top = result.findings.slice(0, 5)
      const severityStats = ['high', 'medium', 'low', 'info']

      return h(
        Page,
        null,
        h(
          Stats,
          null,
          h(Stat, {
            key: 'score',
            label: '健康评分',
            icon: 'shield',
            tone: 'blue',
            value: result.score,
            foot: [
              h(Tag, { key: 'grade', tone: result.grade }, result.gradeLabel),
              delta === null
                ? h('span', { key: 'delta', className: 'db-muted' }, '首次巡检')
                : h('span', { key: 'delta', className: delta >= 0 ? 'db-up' : 'db-down' }, delta >= 0 ? `较上次 +${delta}` : `较上次 ${delta}`),
            ],
          }),
          severityStats.map((severity) => h(Stat, {
            key: severity,
            label: `${severityLabel(severity)}项`,
            icon: severity === 'high' ? 'alert' : severity === 'medium' ? 'bolt' : severity === 'low' ? 'info' : 'book',
            tone: severity === 'high' ? 'rose' : severity === 'medium' ? 'amber' : severity === 'low' ? 'blue' : 'indigo',
            value: result.counts[severity] ?? 0,
            foot: `共 ${result.findings.length} 项风险`,
            onClick: () => props.onNav('findings', { severity }),
            title: `查看${severityLabel(severity)}清单`,
          })),
          h(Stat, {
            key: 'duration',
            label: '巡检耗时',
            icon: 'timer',
            tone: 'violet',
            value: elapsed(result.durationMs),
            foot: shortTime(result.finishedAt),
          }),
        ),
        h(
          'div',
          { className: 'db-grid-hero' },
          h(
            Card,
            { title: '健康评分', sub: '按五维加权合成', className: 'db-score-card' },
            h(
              'div',
              { className: 'db-score-name', title: result.name },
              result.name,
              result.demo ? h('span', { className: 'db-demo-note' }, '演示') : null,
            ),
            h(ScoreRing, { score: result.score, grade: result.grade, label: result.gradeLabel }),
            h(
              'div',
              { className: 'db-score-meta' },
              h('span', null, TYPE_LABEL[result.type] ?? result.type, ' ', result.version || ''),
              h('span', null, fullTime(result.finishedAt)),
            ),
          ),
          h(
            Card,
            { title: '维度得分', sub: '条越长越健康', className: 'db-dim-card' },
            h(
              'div',
              { className: 'db-dims' },
              result.dimensions.map((dimension) => h(
                'div',
                { className: 'db-dim', key: dimension.key },
                h('span', { className: 'db-dim-name' }, dimension.label),
                h(
                  'div',
                  { className: 'db-dim-bar' },
                  h('i', {
                    className: `db-tone-${dimension.score >= 70 ? 'low' : dimension.score >= 55 ? 'medium' : 'high'}`,
                    style: { width: `${Math.max(3, dimension.score)}%` },
                  }),
                ),
                h('b', { className: 'db-dim-score' }, dimension.score),
                h(
                  'span',
                  { className: 'db-dim-counts' },
                  dimension.counts.high ? h('em', { className: 'db-c-high' }, `危 ${dimension.counts.high}`) : null,
                  dimension.counts.medium ? h('em', { className: 'db-c-medium' }, `中 ${dimension.counts.medium}`) : null,
                ),
              )),
            ),
            h(
              'div',
              { className: 'db-weight-note' },
              result.dimensions.map((dimension) => h('span', { key: dimension.key }, `${dimension.label} ${Math.round(dimension.weight * 100)}%`)),
            ),
          ),
          h(
            Card,
            { title: '风险分布', sub: `共 ${result.findings.length} 项`, className: 'db-risk-card' },
            h(
              'div',
              { className: 'db-risk-bar' },
              severityStats.map((severity) => {
                const count = result.counts[severity] ?? 0

                if (!count) return null

                return h('i', {
                  key: severity,
                  className: `db-tone-${severity}`,
                  style: { flex: count },
                  title: `${severityLabel(severity)} ${count}`,
                })
              }),
            ),
            h(
              'div',
              { className: 'db-risk-tiles' },
              severityStats.map((severity) => h(
                'button',
                {
                  type: 'button',
                  key: severity,
                  className: 'db-risk-tile',
                  onClick: () => props.onNav('findings', { severity }),
                },
                h('i', { className: `db-tone-${severity}` }),
                h('b', null, result.counts[severity] ?? 0),
                h('span', null, severityLabel(severity)),
              )),
            ),
            h(
              'p',
              { className: 'db-risk-summary' },
              result.counts.high
                ? `有 ${result.counts.high} 项高危需要尽快处理，建议从「${result.findings[0].title}」开始。`
                : result.findings.length
                  ? '没有高危项，按清单逐步优化即可。'
                  : '本次巡检没有发现风险项。',
            ),
          ),
        ),
        h(
          'div',
          { className: 'db-grid-2' },
          h(
            Card,
            {
              title: '优先处理',
              extra: h('button', { type: 'button', className: 'db-link', onClick: () => props.onNav('findings', { severity: 'all' }) }, `全部 ${result.findings.length} 项 `, h(Icon, { name: 'right', size: 12 })),
            },
            top.length
              ? h(
                'div',
                { className: 'db-top-list' },
                top.map((finding) => h(
                  'button',
                  { type: 'button', className: 'db-top-row', key: finding.id, onClick: () => props.onOpenFinding(finding) },
                  h('i', { className: `db-sev-dot db-tone-${SEV_TONE[finding.severity]}` }),
                  h(
                    'span',
                    { className: 'db-top-main' },
                    h('b', null, finding.title),
                    h('em', null, finding.detail),
                  ),
                  h('span', { className: 'db-top-dim' }, dimLabel(finding.dimension)),
                )),
              )
              : h('p', { className: 'db-muted db-pad' }, '没有风险项，保持现状。'),
          ),
          h(
            Card,
            { title: '关键指标', sub: '采集自当前实例' },
            h(
              'div',
              { className: 'db-metrics' },
              result.metrics.map((metric) => h(
                'div',
                { className: 'db-metric', key: metric.label },
                h('span', { className: 'db-metric-label' }, metric.label),
                h('b', null, metric.value),
                h('em', null, metric.hint),
                h('i', { className: `db-dot db-tone-${metric.status === 'bad' ? 'high' : metric.status === 'warn' ? 'medium' : 'ok'}` }),
              )),
            ),
            h(
              'div',
              { className: 'db-metric-foot' },
              h('span', null, h('i', { className: 'db-dot db-tone-ok' }), '正常'),
              h('span', null, h('i', { className: 'db-dot db-tone-medium' }), '关注'),
              h('span', null, h('i', { className: 'db-dot db-tone-high' }), '异常'),
            ),
          ),
        ),
        h(
          'div',
          { className: 'db-grid-2' },
          h(
            Card,
            { title: '实例信息', extra: h('span', { className: 'db-card-sub' }, result.host || '本地文件') },
            h(Kv, {
              rows: [
                { name: '数据库', value: `${TYPE_LABEL[result.type] ?? result.type} ${result.version || ''}`.trim() },
                { name: '地址', value: `${result.host || '—'}${result.port ? `:${result.port}` : ''}` },
                { name: '默认库', value: result.database || '—' },
                { name: '巡检时间', value: fullTime(result.finishedAt) },
                { name: '巡检耗时', value: elapsed(result.durationMs) },
                { name: '风险项', value: `${result.findings.length} 项` },
              ],
            }),
          ),
          h(
            Card,
            { title: '把结果带走', sub: '报告含证据与修复 SQL' },
            h(
              'div',
              { className: 'db-export-actions' },
              h('button', { type: 'button', className: 'db-btn db-btn-primary', onClick: () => props.onExport('pdf') }, h(Icon, { name: 'download', size: 13 }), 'PDF 报告'),
              h('button', { type: 'button', className: 'db-btn', onClick: () => props.onExport('docx') }, h(Icon, { name: 'download', size: 13 }), 'Word'),
              h('button', { type: 'button', className: 'db-btn', onClick: () => props.onExport('md') }, h(Icon, { name: 'download', size: 13 }), 'Markdown'),
              h('button', { type: 'button', className: 'db-btn', onClick: () => props.onExport('html') }, h(Icon, { name: 'external', size: 13 }), 'HTML 报告'),
              h('button', { type: 'button', className: 'db-btn', onClick: () => props.onExport('copy') }, h(Icon, { name: 'copy', size: 13 }), '复制结论'),
            ),
            h('p', { className: 'db-tip' }, '导出后可以直接贴进工单或发给负责人；修复 SQL 只作参考，插件不执行任何写操作。'),
            result.warnings.length
              ? h('p', { className: 'db-warn-inline' }, `本次采集有 ${result.warnings.length} 条提示（权限或版本限制），可在「采集明细」查看。`)
              : null,
          ),
        ),
      )
    }

    /* ================= 问题清单 ================= */

    /**
     * 问题清单
     * @param {{findings: Array<object>, filters: object, onFilter: Function, onOpen: Function}} props 参数
     * @returns {object} 组件
     */
    function Findings(props) {
      const [page, setPage] = useState(1)
      const [size, setSize] = useState(10)
      const counts = useMemo(() => {
        const base = { all: props.findings.length, high: 0, medium: 0, low: 0, info: 0 }

        for (const finding of props.findings) base[finding.severity] = (base[finding.severity] ?? 0) + 1

        return base
      }, [props.findings])

      const keyword = props.filters.q.trim().toLowerCase()
      const list = props.findings
        .filter((finding) => {
          if (props.filters.severity !== 'all' && finding.severity !== props.filters.severity) return false
          if (props.filters.dim !== 'all' && finding.dimension !== props.filters.dim) return false

          if (!keyword) return true

          return [finding.title, finding.detail, finding.evidence, finding.ruleId, finding.recommendation]
            .join(' ')
            .toLowerCase()
            .includes(keyword)
        })
        .sort((left, right) => (SEVERITY_ORDER[left.severity] ?? 9) - (SEVERITY_ORDER[right.severity] ?? 9))

      useEffect(() => {
        setPage(1)
      }, [props.filters.severity, props.filters.dim, props.filters.q])

      const paged = list.slice((page - 1) * size, page * size)
      const filtered = props.filters.severity !== 'all' || props.filters.dim !== 'all' || Boolean(props.filters.q.trim())

      return h(
        Page,
        null,
        h(
          Stats,
          null,
          h(Stat, { key: 'all', label: '风险总数', icon: 'list', tone: 'blue', value: counts.all, foot: '本次巡检产出', onClick: () => props.onFilter({ severity: 'all' }) }),
          h(Stat, { key: 'high', label: '高危', icon: 'alert', tone: 'rose', value: counts.high, foot: '建议 24 小时内处理', onClick: () => props.onFilter({ severity: 'high' }) }),
          h(Stat, { key: 'medium', label: '中危', icon: 'bolt', tone: 'amber', value: counts.medium, foot: '排进本周计划', onClick: () => props.onFilter({ severity: 'medium' }) }),
          h(Stat, { key: 'low', label: '低危', icon: 'info', tone: 'blue', value: counts.low, foot: '有空再优化', onClick: () => props.onFilter({ severity: 'low' }) }),
          h(Stat, { key: 'info', label: '建议', icon: 'book', tone: 'indigo', value: counts.info, foot: '不扣分，可参考', onClick: () => props.onFilter({ severity: 'info' }) }),
        ),
        h(
          FilterBar,
          {
            onReset: filtered ? () => props.onFilter({ severity: 'all', dim: 'all', q: '' }) : null,
            hint: filtered ? `已筛选 · 命中 ${list.length} 项` : `共 ${props.findings.length} 项 · 点任意一行查看证据与修复 SQL`,
          },
          h(
            Field,
            { label: '关键词', className: 'db-field-wide' },
            h(SearchBox, { value: props.filters.q, placeholder: '标题 / 现象 / 规则编号', onChange: (value) => props.onFilter({ q: value }) }),
          ),
          h(
            Field,
            { label: '风险等级' },
            h(
              'select',
              { value: props.filters.severity, onChange: (event) => props.onFilter({ severity: event.target.value }) },
              FILTERS.map(([key, label]) => h('option', { key, value: key }, label)),
            ),
          ),
          h(
            Field,
            { label: '所属维度' },
            h(
              'select',
              { value: props.filters.dim, onChange: (event) => props.onFilter({ dim: event.target.value }) },
              h('option', { value: 'all' }, '全部维度'),
              DIMENSIONS.map((dimension) => h('option', { key: dimension.key, value: dimension.key }, dimension.label)),
            ),
          ),
        ),
        h(
          Card,
          { flush: true },
          h(
            Toolbar,
            {
              left: h(StatusTabs, {
                value: props.filters.severity,
                onChange: (value) => props.onFilter({ severity: value }),
                items: FILTERS.map(([key, label]) => ({ key, label, count: counts[key] ?? 0 })),
              }),
              right: h('span', { className: 'db-toolbar-count' }, `共 ${list.length} 项`),
            },
          ),
          h(Table, {
            className: 'db-findings-table',
            rows: paged,
            rowKey: (finding) => finding.id,
            onRow: (finding) => props.onOpen(finding),
            emptyTitle: '没有匹配的风险项',
            emptyDesc: '换个筛选条件，或清空关键词再试。',
            emptyIcon: 'check',
            columns: [
              {
                title: '等级',
                width: 84,
                render: (finding) => h(Tag, { tone: SEV_TONE[finding.severity] }, severityLabel(finding.severity)),
              },
              {
                title: '问题',
                render: (finding) => h(
                  'div',
                  { className: 'db-cell-stack' },
                  h('b', { className: 'db-cell-title', title: finding.title }, finding.title),
                  h('span', { className: 'db-cell-sub' }, finding.detail),
                ),
              },
              { title: '维度', width: 84, render: (finding) => h('span', { className: 'db-muted' }, dimLabel(finding.dimension)) },
              { title: '规则编号', width: 150, render: (finding) => h('code', { className: 'db-code' }, finding.ruleId) },
              {
                title: '依据',
                width: 240,
                render: (finding) => h('span', { className: 'db-cell-sub', title: finding.evidence || '' }, finding.evidence ? finding.evidence.split('\n')[0] : '—'),
              },
              {
                title: '操作',
                width: 76,
                align: 'right',
                render: (finding) => h('button', {
                  type: 'button',
                  className: 'db-link',
                  onClick: (event) => {
                    event.stopPropagation()
                    props.onOpen(finding)
                  },
                }, '详情'),
              },
            ],
          }),
          h(Pager, { page, pageSize: size, total: list.length, onChange: setPage, onSize: setSize }),
        ),
      )
    }

    /**
     * 风险详情抽屉
     * @param {{finding: object, index: number, total: number, onClose: Function, onStep: Function, onCopy: Function}} props 参数
     * @returns {object} 组件
     */
    function Drawer(props) {
      const finding = props.finding

      useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') props.onClose()
          if (event.key === 'ArrowRight') props.onStep(1)
          if (event.key === 'ArrowLeft') props.onStep(-1)
        }

        window.addEventListener('keydown', onKey)

        return () => window.removeEventListener('keydown', onKey)
      }, [props])

      if (!finding) return null

      return h(
        'div',
        { className: 'db-drawer-mask', onClick: props.onClose },
        h(
          'aside',
          { className: 'db-drawer', onClick: (event) => event.stopPropagation() },
          h(
            'header',
            { className: 'db-drawer-head' },
            h(
              'div',
              null,
              h('div', { className: 'db-drawer-tags' }, h(Tag, { tone: SEV_TONE[finding.severity] }, severityLabel(finding.severity)), h('span', null, dimLabel(finding.dimension))),
              h('h3', null, finding.title),
              h('code', null, finding.ruleId),
            ),
            h('button', { type: 'button', className: 'db-icon-btn', onClick: props.onClose, title: '关闭（Esc）' }, h(Icon, { name: 'x', size: 16 })),
          ),
          h(
            'div',
            { className: 'db-drawer-body' },
            h('section', null, h('h4', null, '现象'), h('p', null, finding.detail)),
            finding.evidence
              ? h('section', null, h('h4', null, '依据'), h('pre', { className: 'db-evidence' }, finding.evidence))
              : null,
            finding.recommendation
              ? h('section', null, h('h4', null, '处理建议'), h('p', null, finding.recommendation))
              : null,
            finding.fixSql
              ? h(
                'section',
                null,
                h(
                  'div',
                  { className: 'db-code-head' },
                  h('h4', null, '参考 SQL（只读巡检不会执行）'),
                  h('button', { type: 'button', className: 'db-btn db-btn-xs', onClick: () => props.onCopy(finding.fixSql) }, h(Icon, { name: 'copy', size: 12 }), '复制'),
                ),
                h('pre', { className: 'db-sql' }, finding.fixSql),
              )
              : null,
          ),
          h(
            'footer',
            { className: 'db-drawer-foot' },
            h('span', null, `${props.index + 1} / ${props.total}`),
            h(
              'div',
              null,
              h('button', { type: 'button', className: 'db-btn db-btn-xs', onClick: () => props.onStep(-1), disabled: props.index === 0 }, h(Icon, { name: 'left', size: 12 }), '上一条'),
              h('button', { type: 'button', className: 'db-btn db-btn-xs', onClick: () => props.onStep(1), disabled: props.index >= props.total - 1 }, '下一条', h(Icon, { name: 'right', size: 12 })),
            ),
          ),
        ),
      )
    }

    /* ================= 采集明细 ================= */

    /**
     * 采集明细
     * @param {{result: object, expanded: object, onToggle: Function}} props 参数
     * @returns {object} 组件
     */
    function Facts(props) {
      const [keyword, setKeyword] = useState('')
      const needle = keyword.trim().toLowerCase()
      const sections = props.result.sections
        .map((section) => {
          if (!needle) return section

          const titleHit = String(section.title ?? '').toLowerCase().includes(needle)
          const rows = section.rows?.filter((row) => `${row.name ?? ''} ${row.value ?? ''}`.toLowerCase().includes(needle))
          const tableRows = section.table?.rows?.filter((row) => row.join(' ').toLowerCase().includes(needle))

          if (!titleHit && !rows?.length && !tableRows?.length) return null

          return {
            ...section,
            rows: titleHit ? section.rows : rows,
            table: section.table ? { ...section.table, rows: titleHit ? section.table.rows : tableRows } : section.table,
          }
        })
        .filter(Boolean)

      return h(
        Page,
        null,
        h(
          FilterBar,
          {
            hint: needle ? `匹配 ${sections.length} / ${props.result.sections.length} 个章节` : `共 ${props.result.sections.length} 个章节 · 数据取自本次巡检快照`,
          },
          h(
            Field,
            { label: '关键词', className: 'db-field-wide' },
            h(SearchBox, { value: keyword, placeholder: '搜章节、指标、表名、参数值', onChange: setKeyword }),
          ),
        ),
        props.result.warnings.length
          ? h(
            Card,
            { title: '采集提示', sub: `${props.result.warnings.length} 条`, className: 'db-warn-card' },
            h('ul', null, props.result.warnings.map((warning, index) => h('li', { key: index }, warning))),
          )
          : null,
        sections.length
          ? sections.map((section) => {
            const open = props.expanded[section.key] !== false

            return h(
              'section',
              { className: 'db-card db-chapter', key: section.key },
              h(
                'button',
                { type: 'button', className: 'db-chapter-head', onClick: () => props.onToggle(section.key) },
                h(Icon, { name: open ? 'down' : 'right', size: 14 }),
                h('h3', null, section.title),
                h(
                  'span',
                  { className: 'db-muted' },
                  section.rows?.length ? `${section.rows.length} 项` : `${section.table?.rows?.length ?? 0} 行`,
                ),
              ),
              open
                ? section.rows?.length
                  ? h('div', { className: 'db-chapter-body' }, h(Kv, { rows: section.rows }))
                  : section.table?.rows?.length
                    ? h(
                      'div',
                      { className: 'db-chapter-body is-flush' },
                      h(
                        'div',
                        { className: 'db-table-wrap' },
                        h(
                          'table',
                          { className: 'db-table' },
                          h('thead', null, h('tr', null, section.table.columns.map((column) => h('th', { key: column }, column)))),
                          h(
                            'tbody',
                            null,
                            section.table.rows.map((row, rowIndex) => h(
                              'tr',
                              { key: rowIndex },
                              row.map((cell, cellIndex) => h('td', { key: cellIndex, title: String(cell ?? '') }, cell ?? '—')),
                            )),
                          ),
                        ),
                      ),
                    )
                    : h('p', { className: 'db-muted db-chapter-body' }, section.empty ?? '没有采集到数据。')
                : null,
            )
          })
          : h(Empty, { icon: 'search', title: '没有匹配的采集项', desc: '换个指标名、表名或参数值再试，清空关键词可看全部章节。' }),
      )
    }

    /* ================= 历史 ================= */

    /**
     * 评分趋势（折线 + 面积 + 虚线网格）
     * @param {{runs: Array<object>}} props 参数
     * @returns {object} 组件
     */
    function Trend(props) {
      const list = [...props.runs].sort((left, right) => left.finishedAt - right.finishedAt).slice(-14)

      if (list.length < 2) {
        return h('div', { className: 'db-trend-empty' }, '再跑一次巡检，就能看到评分变化趋势。')
      }

      const width = 720
      const height = 158
      const padX = 28
      const padY = 20
      const step = (width - padX * 2) / (list.length - 1)
      const points = list.map((run, index) => {
        const x = padX + index * step
        const y = padY + (height - padY * 2) * (1 - run.score / 100)

        return { x, y, run }
      })
      const line = points.map((point) => `${point.x},${point.y}`).join(' ')
      const area = `${padX},${height - padY} ${line} ${width - padX},${height - padY}`
      const tone = (score) => (score >= 90 ? 'ok' : score >= 78 ? 'low' : score >= 62 ? 'medium' : 'high')

      return h(
        'div',
        { className: 'db-trend' },
        h(
          'svg',
          { viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': '评分趋势' },
          [0, 50, 100].map((value) => h('line', {
            key: value,
            x1: padX,
            x2: width - padX,
            y1: padY + (height - padY * 2) * (1 - value / 100),
            y2: padY + (height - padY * 2) * (1 - value / 100),
            stroke: 'var(--db-line)',
            strokeDasharray: '3 5',
            vectorEffect: 'non-scaling-stroke',
          })),
          h('polygon', { points: area, fill: 'var(--db-brand-50)' }),
          h('polyline', { points: line, fill: 'none', stroke: 'var(--db-brand)', strokeWidth: 1.8, vectorEffect: 'non-scaling-stroke' }),
          points.map((point) => h('circle', {
            key: point.run.id,
            cx: point.x,
            cy: point.y,
            r: 3.2,
            className: `db-tone-${tone(point.run.score)}`,
            vectorEffect: 'non-scaling-stroke',
          })),
        ),
        h(
          'div',
          { className: 'db-trend-foot' },
          h('span', null, shortTime(list[0].finishedAt)),
          h('span', null, `最低 ${Math.min(...list.map((run) => run.score))} · 最高 ${Math.max(...list.map((run) => run.score))} · 最近 ${list[list.length - 1].score}`),
          h('span', null, shortTime(list[list.length - 1].finishedAt)),
        ),
      )
    }

    /**
     * 历史列表
     * @param {{runs: Array<object>, trendRuns: Array<object>, onOpen: Function, onDelete: Function}} props 参数
     * @returns {object} 组件
     */
    function History(props) {
      const [keyword, setKeyword] = useState('')
      const [page, setPage] = useState(1)
      const [size, setSize] = useState(10)
      const trendRuns = props.trendRuns ?? props.runs
      const needle = keyword.trim().toLowerCase()
      const list = props.runs.filter((run) => {
        if (!needle) return true

        return [
          run.name,
          run.type,
          TYPE_LABEL[run.type] ?? '',
          run.version,
          run.error,
          run.gradeLabel,
          run.status,
          run.trigger === 'schedule' ? '定时' : '',
          shortTime(run.finishedAt),
          fullTime(run.finishedAt),
        ]
          .join(' ')
          .toLowerCase()
          .includes(needle)
      })
      const success = props.runs.filter((run) => run.status !== 'failed')
      const scores = success.map((run) => run.score)
      const average = scores.length ? Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length) : '—'
      const best = scores.length ? Math.max(...scores) : '—'
      const latest = success[0]
      const paged = list.slice((page - 1) * size, page * size)

      useEffect(() => {
        setPage(1)
      }, [keyword])

      if (!props.runs.length) {
        return h(Empty, { icon: 'clock', title: '还没有巡检记录', desc: '对任意数据源跑一次巡检，记录会保存在本机，方便对比。' })
      }

      return h(
        Page,
        null,
        h(
          Stats,
          null,
          h(Stat, { key: 'total', label: '巡检次数', icon: 'clock', tone: 'blue', value: props.runs.length, foot: `定时 ${props.runs.filter((run) => run.trigger === 'schedule').length} 次` }),
          h(Stat, { key: 'latest', label: '最近评分', icon: 'shield', tone: 'violet', value: latest ? latest.score : '—', foot: latest ? `${latest.gradeLabel} · ${shortTime(latest.finishedAt)}` : '暂无成功记录' }),
          h(Stat, { key: 'avg', label: '平均评分', icon: 'grid', tone: 'sky', value: average, foot: `基于 ${scores.length} 次成功巡检` }),
          h(Stat, { key: 'best', label: '最高评分', icon: 'check', tone: 'green', value: best, foot: scores.length ? `最低 ${Math.min(...scores)}` : '暂无' }),
          h(Stat, { key: 'failed', label: '失败次数', icon: 'alert', tone: 'rose', value: props.runs.filter((run) => run.status === 'failed').length, foot: '失败记录可看日志' }),
        ),
        h(
          FilterBar,
          {
            onReset: needle ? () => setKeyword('') : null,
            hint: needle ? `匹配 ${list.length} / ${props.runs.length} 次` : `共 ${props.runs.length} 次记录 · 默认新到旧`,
          },
          h(
            Field,
            { label: '关键词', className: 'db-field-wide' },
            h(SearchBox, { value: keyword, placeholder: '搜实例名、类型、状态、时间', onChange: setKeyword }),
          ),
        ),
        h(
          Card,
          { title: '评分趋势', sub: `最近 ${Math.min(trendRuns.length, 14)} 次` },
          h(Trend, { runs: trendRuns }),
        ),
        h(
          Card,
          { flush: true },
          h(
            Toolbar,
            {
              left: h('span', { className: 'db-toolbar-title' }, '巡检记录'),
              right: h('span', { className: 'db-toolbar-count' }, `共 ${list.length} 条`),
            },
          ),
          h(Table, {
            className: 'db-history-table',
            rows: paged,
            rowKey: (run) => run.id,
            onRow: (run) => props.onOpen(run),
            emptyTitle: '没有匹配的巡检记录',
            emptyDesc: '换个实例名、类型或日期再试。',
            columns: [
              { title: '巡检时间', width: 152, render: (run) => h('span', { className: 'db-num' }, fullTime(run.finishedAt)) },
              {
                title: '实例',
                render: (run) => h(
                  'div',
                  { className: 'db-cell-stack' },
                  h('b', { className: 'db-cell-title' }, run.name, run.demo ? h('em', { className: 'db-demo-chip' }, '演示') : null, run.trigger === 'schedule' ? h('em', { className: 'db-demo-chip db-chip-schedule' }, '定时') : null),
                  h('span', { className: 'db-cell-sub' }, run.status === 'failed' ? (run.error || '巡检失败') : `${elapsed(run.durationMs)} · ${run.summary || ''}`),
                ),
              },
              { title: '类型', width: 96, render: (run) => h('span', { className: 'db-muted' }, TYPE_LABEL[run.type] ?? run.type) },
              { title: '评分', width: 72, align: 'right', render: (run) => (run.status === 'failed' ? h('span', { className: 'db-muted' }, '—') : h('b', { className: 'db-num-strong' }, run.score)) },
              { title: '等级', width: 88, render: (run) => h(Tag, { tone: run.status === 'failed' ? 'high' : run.grade }, run.status === 'failed' ? '失败' : run.gradeLabel) },
              { title: '高危', width: 68, align: 'right', render: (run) => h('span', { className: 'db-num' }, run.counts?.high ?? 0) },
              {
                title: '操作',
                width: 120,
                align: 'right',
                render: (run) => h(
                  'span',
                  { className: 'db-actions' },
                  h('button', { type: 'button', className: 'db-link', onClick: (event) => { event.stopPropagation(); props.onOpen(run) } }, run.status === 'failed' ? '看日志' : '查看'),
                  h('span', { className: 'db-sep' }),
                  h('button', { type: 'button', className: 'db-link is-danger', onClick: (event) => { event.stopPropagation(); props.onDelete(run) } }, '删除'),
                ),
              },
            ],
          }),
          h(Pager, { page, pageSize: size, total: list.length, onChange: setPage, onSize: setSize }),
        ),
      )
    }

    /* ================= 数据源 ================= */

    /**
     * 数据源页
     * @param {object} props 参数
     * @returns {object} 组件
     */
    function Sources(props) {
      const [keyword, setKeyword] = useState('')
      const [typeFilter, setTypeFilter] = useState('all')
      const [page, setPage] = useState(1)
      const [size, setSize] = useState(10)
      const [showAllDemos, setShowAllDemos] = useState(false)
      const needle = keyword.trim().toLowerCase()
      const match = (item) => {
        if (typeFilter !== 'all' && item.type !== typeFilter) return false
        if (!needle) return true

        return [
          item.name,
          item.type,
          TYPE_LABEL[item.type] ?? '',
          item.host,
          item.port,
          item.user,
          item.database,
          item.note,
          item.demo ? '演示' : '',
          item.host ? endpointOf(item) : '',
        ]
          .join(' ')
          .toLowerCase()
          .includes(needle)
      }
      const filteredSources = props.sources.filter(match)
      const filteredDemos = props.demos.filter(match)
      const visibleDemos = showAllDemos ? filteredDemos : filteredDemos.slice(0, 10)
      const noResult = Boolean(needle || typeFilter !== 'all') && !filteredSources.length && !filteredDemos.length
      const driverCount = Object.values(props.drivers ?? {}).filter(Boolean).length
      const driverTotal = Object.keys(props.drivers ?? {}).length
      const scored = props.sources.filter((source) => source.lastScore !== null && source.lastScore !== undefined)
      const average = scored.length ? Math.round(scored.reduce((sum, source) => sum + source.lastScore, 0) / scored.length) : '—'
      const paged = filteredSources.slice((page - 1) * size, page * size)

      useEffect(() => {
        setPage(1)
      }, [keyword, typeFilter])

      return h(
        Page,
        null,
        h(
          Stats,
          null,
          h(Stat, { key: 'sources', label: '已配置数据源', icon: 'database', tone: 'blue', value: props.sources.length, foot: '连接信息只保存在本机' }),
          h(Stat, { key: 'demo', label: '演示实例', icon: 'bolt', tone: 'violet', value: props.demos.length, foot: '不写历史，随便跑' }),
          h(Stat, { key: 'drivers', label: '可用驱动', icon: 'check', tone: 'green', value: `${driverCount}/${driverTotal || '—'}`, foot: '缺失时在插件目录 npm install' }),
          h(Stat, { key: 'avg', label: '平均评分', icon: 'shield', tone: 'sky', value: average, foot: `${scored.length} 个库跑过巡检` }),
        ),
        h(
          FilterBar,
          {
            onReset: needle || typeFilter !== 'all' ? () => { setKeyword(''); setTypeFilter('all') } : null,
            hint: needle || typeFilter !== 'all' ? `已筛选 · 命中 ${filteredSources.length} 个数据源` : '密码保存在 Host，不会回传给浏览器',
            actions: h('button', { type: 'button', className: 'db-btn db-btn-primary', onClick: () => props.onAdd() }, h(Icon, { name: 'plus', size: 13 }), '新增数据源'),
          },
          h(
            Field,
            { label: '关键词' },
            h(SearchBox, { value: keyword, placeholder: '搜名称、地址、类型', onChange: setKeyword }),
          ),
          h(
            Field,
            { label: '数据库类型' },
            h(
              'select',
              { value: typeFilter, onChange: (event) => setTypeFilter(event.target.value) },
              h('option', { value: 'all' }, '全部类型'),
              ENGINES.map((engine) => h('option', { key: engine.key, value: engine.key }, engine.label)),
            ),
          ),
        ),
        h(
          Card,
          { flush: true },
          h(
            Toolbar,
            {
              left: h('span', { className: 'db-toolbar-title' }, '数据源列表'),
              right: h('span', { className: 'db-toolbar-count' }, `共 ${filteredSources.length} 个`),
            },
          ),
          noResult
            ? h(Empty, { icon: 'search', title: '没有匹配的数据源', desc: '换个名称、地址或数据库类型再试，清空条件可看全部。' })
            : props.sources.length
              ? h(Table, {
                rows: paged,
                rowKey: (source) => source.id,
                emptyTitle: '没有匹配的数据源',
                emptyDesc: '清空筛选条件再试。',
                columns: [
                  {
                    title: '名称',
                    render: (source) => h('div', { className: 'db-cell-stack' }, h('b', { className: 'db-cell-title' }, source.name), h('span', { className: 'db-cell-sub' }, source.note || '未填写备注')),
                  },
                  {
                    title: '类型',
                    width: 108,
                    render: (source) => h('span', { className: `db-type db-type-${TYPE_TONE[source.type] ?? 'mysql'}` }, typeIcon(source.type), TYPE_SHORT[source.type] ?? TYPE_LABEL[source.type] ?? source.type),
                  },
                  { title: '地址', width: 190, render: (source) => h('span', { className: 'db-num' }, endpointOf(source)) },
                  { title: '账号', width: 120, render: (source) => h('span', { className: 'db-muted' }, source.type === 'sqlite' ? '—' : (source.user || '—')) },
                  { title: '默认库', width: 130, render: (source) => h('span', { className: 'db-muted', title: source.database || '' }, source.database || '—') },
                  { title: '上次巡检', width: 124, render: (source) => h('span', { className: 'db-muted' }, source.lastRunAt ? shortTime(source.lastRunAt) : '未巡检') },
                  {
                    title: '评分',
                    width: 100,
                    align: 'right',
                    render: (source) => (source.lastScore === null || source.lastScore === undefined
                      ? h('span', { className: 'db-muted' }, '—')
                      : h(Tag, { tone: source.lastGrade ?? 'info' }, `${source.lastScore} 分`)),
                  },
                  {
                    title: '操作',
                    width: 190,
                    align: 'right',
                    render: (source) => h(
                      'span',
                      { className: 'db-actions' },
                      h('button', { type: 'button', className: 'db-link', onClick: () => props.onRun(source.id) }, '巡检'),
                      h('span', { className: 'db-sep' }),
                      h('button', { type: 'button', className: 'db-link', onClick: () => props.onTest(source), disabled: props.testing === source.id }, props.testing === source.id ? '测试中' : '测试'),
                      h('span', { className: 'db-sep' }),
                      h('button', { type: 'button', className: 'db-link', onClick: () => props.onEdit(source) }, '编辑'),
                      h('span', { className: 'db-sep' }),
                      h('button', { type: 'button', className: 'db-link is-danger', onClick: () => props.onDelete(source) }, '删除'),
                    ),
                  },
                ],
              })
              : h(Empty, {
                icon: 'database',
                title: '还没有数据源',
                desc: '添加一个数据库连接（MySQL / PostgreSQL / SQLite / ClickHouse / Redis 等 23 种），巡检时只会执行只读查询。',
                children: h('button', { type: 'button', className: 'db-btn db-btn-primary', onClick: () => props.onAdd() }, h(Icon, { name: 'plus', size: 13 }), '新增数据源'),
              }),
          h(Pager, { page, pageSize: size, total: filteredSources.length, onChange: setPage, onSize: setSize }),
        ),
        props.testing || Object.keys(props.testResults ?? {}).length
          ? h(
            Card,
            { title: '连接测试结果', sub: '只保留最近一次' },
            h('div', { className: 'db-test-list' }, Object.entries(props.testResults ?? {}).map(([id, item]) => h(
              'div',
              { className: `db-test-result ${item.ok ? 'is-ok' : 'is-bad'}`, key: id },
              h(Icon, { name: item.ok ? 'check' : 'alert', size: 13 }),
              h('b', null, props.sources.find((source) => source.id === id)?.name ?? id),
              h('span', null, item.message),
            ))),
          )
          : null,
        h(
          Card,
          { title: '演示实例', sub: '不想连真库时先看效果，演示数据不写入历史' },
          filteredDemos.length
            ? h(
              'div',
              { className: 'db-demo-grid' },
              visibleDemos.map((demo) => h(
                'button',
                { type: 'button', className: 'db-demo', key: demo.id, onClick: () => props.onRun(demo.id) },
                h('span', { className: `db-type db-type-${TYPE_TONE[demo.type] ?? 'mysql'}` }, typeIcon(demo.type), TYPE_SHORT[demo.type] ?? TYPE_LABEL[demo.type] ?? demo.type),
                h('b', null, demo.name.replace(/（[^）]*）/g, '')),
                h('em', null, `${demo.host}${demo.port ? `:${demo.port}` : ''}`),
                h('span', { className: 'db-demo-go' }, '跑一遍 ', h(Icon, { name: 'play', size: 11 })),
              )),
            )
            : h('p', { className: 'db-search-empty' }, noResult ? '演示实例中没有匹配项。' : '没有可用的演示实例。'),
          filteredDemos.length > 10
            ? h(
              'div',
              { className: 'db-demo-more' },
              h(
                'button',
                { type: 'button', className: 'db-link', onClick: () => setShowAllDemos(!showAllDemos) },
                showAllDemos ? '收起演示实例' : `展开全部 ${filteredDemos.length} 个演示实例`,
              ),
            )
            : null,
          h(
            'div',
            { className: 'db-driver-strip' },
            h('span', null, '驱动状态'),
            h('i', { className: props.drivers.mysql ? 'is-ok' : 'is-bad' }, 'mysql2'),
            h('i', { className: props.drivers.pg ? 'is-ok' : 'is-bad' }, 'pg'),
            h('i', { className: props.drivers.sqlite ? 'is-ok' : 'is-bad' }, 'node:sqlite'),
            h('i', { className: props.drivers.clickhouse ? 'is-ok' : 'is-bad' }, 'clickhouse · fetch'),
            h('i', { className: props.drivers.redis ? 'is-ok' : 'is-bad' }, 'redis · net'),
            h('i', { className: props.drivers.oracledb ? 'is-ok' : 'is-bad' }, 'oracledb'),
            h('i', { className: props.drivers.mssql ? 'is-ok' : 'is-bad' }, 'mssql'),
            h('i', { className: props.drivers.mongodb ? 'is-ok' : 'is-bad' }, 'mongodb'),
            h('i', { className: props.drivers.dmdb ? 'is-ok' : 'is-bad' }, 'dmdb'),
            h('i', { className: props.drivers.ibm_db ? 'is-ok' : 'is-bad' }, 'ibm_db'),
            h('em', null, '缺失时在该插件目录执行 npm install 后重启 Harness'),
          ),
        ),
      )
    }

    /* ================= 弹窗 ================= */

    /**
     * 数据源表单
     * @param {object} props 参数
     * @returns {object} 组件
     */
    function SourceDialog(props) {
      const [draft, setDraft] = useState(props.draft)
      const [result, setResult] = useState(null)

      const update = (patch) => setDraft((current) => ({ ...current, ...patch }))

      /**
       * 切换类型时把「还没改过」的字段换成新类型的常用默认值
       * @param {string} type 数据源类型
       */
      const switchType = (type) => {
        setResult(null)
        setDraft((current) => {
          if (current.type === type) return current

          const previous = typeDefaults(current.type)
          const next = typeDefaults(type)
          const patch = { type }

          for (const key of ['host', 'port', 'user', 'database']) {
            const value = current[key]
            const untouched = value === '' || value === undefined || value === null || String(value) === String(previous[key] ?? '')

            patch[key] = untouched ? (next[key] ?? '') : value
          }

          return { ...current, ...patch }
        })
      }

      useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') props.onClose()
        }

        window.addEventListener('keydown', onKey)

        return () => window.removeEventListener('keydown', onKey)
      }, [props])

      const isSqlite = draft.type === 'sqlite'
      const meta = TYPE_BY_KEY[draft.type] ?? TYPE_BY_KEY.mysql
      const isRedis = draft.type === 'redis'
      const isClickhouse = draft.type === 'clickhouse'

      return h(
        'div',
        { className: 'db-mask', onClick: props.onClose },
        h(
          'div',
          { className: 'db-dialog', role: 'dialog', 'aria-modal': 'true', onClick: (event) => event.stopPropagation() },
          h(
            'header',
            { className: 'db-dialog-head' },
            h(
              'div',
              { className: 'db-report-title' },
              h('h3', null, props.editing ? '编辑数据源' : '新增数据源'),
              h('span', null, '连接信息保存在本机，密码不回传浏览器'),
            ),
            h('button', { type: 'button', className: 'db-icon-btn', onClick: props.onClose, title: '关闭', 'aria-label': '关闭' }, h(Icon, { name: 'x', size: 16 })),
          ),
          h(
            'div',
            { className: 'db-dialog-body' },
            h(
              'label',
              { className: 'db-field' },
              h('span', { className: 'db-field-label' }, '数据库类型', typeIcon(draft.type)),
              h(
                'select',
                { value: draft.type, onChange: (event) => switchType(event.target.value) },
                TYPE_GROUPS.map((group) => h(
                  'optgroup',
                  { key: group.family, label: group.label },
                  group.engines.map((engine) => h('option', { key: engine.key, value: engine.key }, engine.label)),
                )),
              ),
            ),
            h('p', { className: 'db-tip db-tip-inline' }, h(Icon, { name: 'bolt', size: 12 }), isSqlite
              ? `${meta.hint} · 填上数据库文件路径即可巡检`
              : `${meta.hint} · 驱动 ${meta.driver}${meta.vendor ? ` · ${meta.vendor}` : ''} · 已按常用配置预填，按需改密码和库名`),
            h(
              'label',
              { className: 'db-field' },
              h('span', { className: 'db-field-label' }, '名称'),
              h('input', { value: draft.name, placeholder: '例如：订单中心 · 生产', onChange: (event) => update({ name: event.target.value }) }),
            ),
            isSqlite
              ? h(
                'label',
                { className: 'db-field' },
                h('span', { className: 'db-field-label' }, '数据库文件'),
                h('input', { value: draft.file, placeholder: 'D:/data/app.db', onChange: (event) => update({ file: event.target.value }) }),
              )
              : h(
                'div',
                { className: 'db-row' },
                h(
                  'label',
                  { className: 'db-field db-field-grow' },
                  h('span', { className: 'db-field-label' }, '主机'),
                  h('input', { value: draft.host, placeholder: '127.0.0.1', onChange: (event) => update({ host: event.target.value }) }),
                ),
                h(
                  'label',
                  { className: 'db-field db-field-port' },
                  h('span', { className: 'db-field-label' }, '端口'),
                  h('input', { value: draft.port, placeholder: String(meta.defaultPort || 3306), onChange: (event) => update({ port: event.target.value }) }),
                ),
              ),
            isSqlite
              ? null
              : h(
                'div',
                { className: 'db-row' },
                h(
                  'label',
                  { className: 'db-field db-field-grow' },
                  h('span', { className: 'db-field-label' }, '账号'),
                  h('input', { value: draft.user, placeholder: 'readonly_user', autoComplete: 'off', onChange: (event) => update({ user: event.target.value }) }),
                ),
                h(
                  'label',
                  { className: 'db-field db-field-grow' },
                  h('span', { className: 'db-field-label' }, '密码'),
                  h('input', {
                    type: 'password',
                    value: draft.password,
                    placeholder: props.editing ? '留空表示不修改' : '只读账号密码',
                    autoComplete: 'new-password',
                    onChange: (event) => update({ password: event.target.value }),
                  }),
                ),
              ),
            isSqlite
              ? null
              : h(
                'div',
                { className: 'db-row' },
                h(
                  'label',
                  { className: 'db-field db-field-grow' },
                  h('span', { className: 'db-field-label' }, isRedis ? '库号' : '默认库'),
                  h('input', {
                    value: draft.database,
                    placeholder: isRedis ? '0' : isClickhouse ? 'default' : '建议填写，例如 order_center',
                    onChange: (event) => update({ database: event.target.value }),
                  }),
                ),
                h(
                  'label',
                  { className: 'db-check' },
                  h('input', { type: 'checkbox', checked: Boolean(draft.ssl), onChange: (event) => update({ ssl: event.target.checked }) }),
                  h('span', null, '使用 SSL'),
                ),
              ),
            isSqlite
              ? null
              : h('p', { className: 'db-tip' }, isRedis
                ? 'Redis 只读采集 INFO / CONFIG GET / SLOWLOG 等只读命令；库号 0-15，Cluster 模式请填任一节点地址。'
                : isClickhouse
                  ? '走 HTTP 接口（默认 8123），默认库填 default 或业务库名；账号需要有 system 表的只读权限。'
                  : '留空会扫描实例下所有业务库；表很多时（>400 张）插件会跳过表级检查以免拖慢巡检，建议填上要重点看的库。'),
            ['mysql', 'postgres'].includes(familyOf(draft.type))
              ? h(
                'label',
                { className: 'db-field' },
                h('span', { className: 'db-field-label' }, '磁盘挂载路径（可选）'),
                h('input', {
                  value: draft.diskPath ?? '',
                  placeholder: '同机时自动读取；远程库填本机挂载点，例如 D:/dbdata',
                  onChange: (event) => update({ diskPath: event.target.value }),
                }),
              )
              : null,
            ['mysql', 'postgres'].includes(familyOf(draft.type))
              ? h('p', { className: 'db-tip' }, '磁盘剩余百分比需要 DSH 与数据库同机、或数据目录已挂载到本机才可读；不填只采集 binlog / WAL 占用。')
              : null,
            h(
              'label',
              { className: 'db-field' },
              h('span', { className: 'db-field-label' }, '备注'),
              h('input', { value: draft.note, placeholder: '用途、负责人，方便以后认出来', onChange: (event) => update({ note: event.target.value }) }),
            ),
            result
              ? h('div', { className: `db-test-result ${result.ok ? 'is-ok' : 'is-bad'}` }, result.ok ? `${result.message} · ${result.version ?? ''} · ${result.latencyMs} ms` : `连接失败：${result.message}`)
              : null,
            h('p', { className: 'db-tip' }, '建议使用只读账号：巡检只会执行 SELECT / SHOW / PRAGMA，不会修改数据。'),
          ),
          h(
            'footer',
            { className: 'db-dialog-foot' },
            h('button', {
              type: 'button',
              className: 'db-btn',
              onClick: async () => {
                setResult(null)

                try {
                  const response = await api('api/test', { method: 'POST', body: JSON.stringify(draft) })
                  setResult(response)
                } catch (error) {
                  setResult({ ok: false, message: error.message })
                }
              },
            }, '测试连接'),
            h('span', { className: 'db-spacer' }),
            h('button', { type: 'button', className: 'db-btn', onClick: props.onClose }, '取消'),
            h('button', { type: 'button', className: 'db-btn db-btn-primary', onClick: () => props.onSave(draft) }, '保存'),
          ),
        ),
      )
    }

    /**
     * 规则库（可维护：启停 / 等级覆盖 / 恢复默认）
     * @param {object} props 参数
     * @returns {object} 组件
     */
    function RulesView(props) {
      const [keyword, setKeyword] = useState('')
      const [filters, setFilters] = useState({ enabled: '', id: '', title: '', dimension: '', severity: '', override: '' })
      const setFilter = (key, value) => setFilters((current) => ({ ...current, [key]: value }))
      const hasFilter = Boolean(keyword.trim()) || Object.values(filters).some(Boolean)
      const clearFilters = () => {
        setKeyword('')
        setFilters({ enabled: '', id: '', title: '', dimension: '', severity: '', override: '' })
      }
      const stats = props.stats ?? { total: 0, enabled: 0, customized: 0 }
      const list = props.rules.filter((rule) => {
        const needle = keyword.trim().toLowerCase()

        if (needle && !`${rule.id} ${rule.title} ${rule.dimensionLabel ?? ''}`.toLowerCase().includes(needle)) return false

        const effective = rule.severity ?? rule.defaultSeverity ?? 'medium'
        const dim = rule.dimensionLabel ?? dimLabel(rule.dimension) ?? ''

        if (filters.enabled === 'on' && !rule.enabled) return false
        if (filters.enabled === 'off' && rule.enabled) return false
        if (filters.id && !String(rule.id).toLowerCase().includes(filters.id.trim().toLowerCase())) return false
        if (filters.title && !String(rule.title).toLowerCase().includes(filters.title.trim().toLowerCase())) return false
        if (filters.dimension && !String(dim).toLowerCase().includes(filters.dimension.trim().toLowerCase())) return false
        if (filters.severity && filters.severity !== effective) return false
        if (filters.override === 'set' && !rule.severity) return false
        if (filters.override === 'default' && rule.severity) return false

        return true
      })

      const tabs = (props.families?.length ? props.families : Object.entries(FAMILY_TAB).map(([key, label]) => ({ key, label })))
        .map((family) => ({ key: family.key, label: FAMILY_TAB[family.key] ?? family.label }))
      const engines = TYPE_GROUPS.find((group) => group.family === props.type)?.engines ?? []
      const familyLabel = FAMILY_LABELS[props.type] ?? TYPE_LABEL[props.type] ?? props.type
      const productLabel = TYPE_LABEL[props.product] ?? familyLabel
      const skipped = stats.skipped ?? 0
      const desc = props.product && props.product !== props.type
        ? `${productLabel} 使用 ${familyLabel} 规则库，共 ${stats.total} 条；其中 ${skipped} 条是同族专有规则，巡检时自动跳过，实际执行 ${stats.applicable ?? stats.total} 条。启停与等级同族共用。`
        : `${familyLabel} 共 ${stats.total} 条只读检测规则；同协议族的数据库共用一套规则。停用后不再产出该项，等级可覆盖为更适合你环境的口径。`

      return h(
        Page,
        null,
        h(
          Stats,
          null,
          h(Stat, { key: 'total', label: '全部规则', icon: 'sliders', tone: 'blue', value: stats.total, foot: familyLabel }),
          h(Stat, { key: 'applicable', label: '适用规则', icon: 'check', tone: 'green', value: stats.applicable ?? stats.total, foot: '当前数据库实际执行' }),
          h(Stat, { key: 'disabled', label: '已停用', icon: 'x', tone: 'amber', value: stats.disabled ?? Math.max(0, stats.total - stats.enabled), foot: '停用后不参与评分' }),
          h(Stat, { key: 'custom', label: '自定义', icon: 'edit', tone: 'violet', value: stats.customized, foot: '改过启停或等级' }),
        ),
        h(
          FilterBar,
          {
            onReset: hasFilter ? clearFilters : null,
            hint: desc,
            actions: h(
              'button',
              { type: 'button', className: 'db-btn', disabled: !stats.customized || props.saving, onClick: props.onReset },
              h(Icon, { name: 'refresh', size: 13 }),
              '恢复默认',
            ),
          },
          h(
            Field,
            { label: '关键词' },
            h(SearchBox, { value: keyword, placeholder: '编号 / 名称 / 维度', onChange: setKeyword }),
          ),
          h(
            Field,
            { label: '适用库' },
            engines.length > 1
              ? h(
                'select',
                { value: props.product ?? props.type, disabled: props.loading, onChange: (event) => props.onProduct(event.target.value) },
                engines.map((engine) => h('option', { key: engine.key, value: engine.key }, engine.label)),
              )
              : h('select', { value: props.product ?? props.type, disabled: true }, h('option', { value: props.product ?? props.type }, productLabel)),
          ),
        ),
        h(
          Card,
          { flush: true },
          h(
            Toolbar,
            { left: h(StatusTabs, {
              value: props.type,
              onChange: (value) => props.onType(value),
              items: tabs.map((tab) => ({ key: tab.key, label: tab.label })),
            }) },
          ),
          props.loading
            ? h('div', { className: 'db-booting' }, h('span', { className: 'db-spin' }), '正在读取规则…')
            : list.length
              ? h(
                'div',
                { className: 'db-table-wrap' },
                h(
                  'table',
                  { className: 'db-rule-table' },
                  h(
                    'colgroup',
                    null,
                    h('col', { className: 'c-switch' }),
                    h('col', { className: 'c-id' }),
                    h('col', { className: 'c-name' }),
                    h('col', { className: 'c-dim' }),
                    h('col', { className: 'c-sev' }),
                    h('col', { className: 'c-override' }),
                  ),
                  h(
                    'thead',
                    null,
                    h(
                      'tr',
                      null,
                      h('th', null, '启停'),
                      h('th', null, '规则编号'),
                      h('th', null, '规则名称'),
                      h('th', null, '维度'),
                      h('th', null, '等级'),
                      h('th', null, '等级覆盖'),
                    ),
                    h(
                      'tr',
                      null,
                      h(
                        'th',
                        null,
                        h(
                          'select',
                          { className: 'db-rule-filter', value: filters.enabled, onChange: (event) => setFilter('enabled', event.target.value) },
                          h('option', { value: '' }, '全部'),
                          h('option', { value: 'on' }, '启用'),
                          h('option', { value: 'off' }, '停用'),
                        ),
                      ),
                      h('th', null, h('input', { className: 'db-rule-filter', value: filters.id, placeholder: '编号', onChange: (event) => setFilter('id', event.target.value) })),
                      h('th', null, h('input', { className: 'db-rule-filter', value: filters.title, placeholder: '名称', onChange: (event) => setFilter('title', event.target.value) })),
                      h('th', null, h('input', { className: 'db-rule-filter', value: filters.dimension, placeholder: '维度', onChange: (event) => setFilter('dimension', event.target.value) })),
                      h(
                        'th',
                        null,
                        h(
                          'select',
                          { className: 'db-rule-filter', value: filters.severity, onChange: (event) => setFilter('severity', event.target.value) },
                          h('option', { value: '' }, '全部'),
                          h('option', { value: 'high' }, '高危'),
                          h('option', { value: 'medium' }, '中危'),
                          h('option', { value: 'low' }, '低危'),
                          h('option', { value: 'info' }, '建议'),
                        ),
                      ),
                      h(
                        'th',
                        null,
                        h(
                          'select',
                          { className: 'db-rule-filter', value: filters.override, onChange: (event) => setFilter('override', event.target.value) },
                          h('option', { value: '' }, '全部'),
                          h('option', { value: 'default' }, '默认'),
                          h('option', { value: 'set' }, '已覆盖'),
                        ),
                      ),
                    ),
                  ),
                  h(
                    'tbody',
                    null,
                    list.map((rule) => {
                      const effective = rule.severity ?? rule.defaultSeverity ?? 'medium'
                      const inactive = rule.applies === false

                      return h(
                        'tr',
                        { className: `db-rule-row ${rule.enabled ? '' : 'is-off'} ${inactive ? 'is-skip' : ''}`, key: rule.id },
                        h(
                          'td',
                          null,
                          h(
                            'button',
                            {
                              type: 'button',
                              role: 'switch',
                              'aria-checked': String(rule.enabled),
                              title: inactive ? '该规则不适用于当前数据库' : rule.enabled ? '停用这条规则' : '启用这条规则',
                              disabled: inactive,
                              className: `db-switch ${rule.enabled ? 'is-on' : ''}`,
                              onClick: () => props.onToggle(rule, !rule.enabled),
                            },
                            h('i', null),
                          ),
                        ),
                        h('td', null, h('code', { className: 'db-code' }, rule.id)),
                        h(
                          'td',
                          null,
                          h('b', { className: 'db-rule-name' }, rule.title),
                          rule.customized || inactive
                            ? h(
                              'span',
                              { className: 'db-rule-flags' },
                              rule.customized ? h('em', null, '已自定义') : null,
                              inactive ? h('em', { className: 'db-rule-skip' }, '不适用') : null,
                            )
                            : null,
                        ),
                        h('td', null, rule.dimensionLabel ?? dimLabel(rule.dimension)),
                        h('td', null, h(Tag, { tone: SEV_TONE[effective] ?? 'info' }, severityLabel(effective))),
                        h(
                          'td',
                          null,
                          h(
                            'label',
                            { className: 'db-select' },
                            h('select', {
                              value: rule.severity ?? '',
                              disabled: props.saving || inactive,
                              onChange: (event) => props.onSeverity(rule, event.target.value || null),
                            },
                              h('option', { value: '' }, `默认（${severityLabel(rule.defaultSeverity ?? 'medium')}）`),
                              h('option', { value: 'high' }, '高危'),
                              h('option', { value: 'medium' }, '中危'),
                              h('option', { value: 'low' }, '低危'),
                              h('option', { value: 'info' }, '建议'),
                            ),
                            h(Icon, { name: 'down', size: 12 }),
                          ),
                        ),
                      )
                    }),
                  ),
                ),
              )
              : h(Empty, { icon: 'sliders', title: '没有匹配的规则', desc: '换个关键词，或切换到别的数据库类型。' }),
        ),
        h('p', { className: 'db-tip' }, '规则维护保存在本机 state.json，随数据源一起备份；巡检时停用的规则会被跳过，不参与评分。'),
      )
    }

    /**
     * 报告模板管理
     * @param {{templates: Array<object>, variables: Array<Array<string>>, presets: Array<object>, preset: string, format: string, loading: boolean, saving: boolean, onFormat: Function, onPreset: Function, onPreview: Function, onSave: Function, onReset: Function}} props 参数
     * @returns {object} 组件
     */
    function TemplatesView(props) {
      const active = props.templates.find((item) => item.key === props.format) ?? props.templates[0]
      const [draft, setDraft] = useState(active?.body ?? '')
      const areaRef = useRef(null)

      useEffect(() => {
        setDraft(active?.body ?? '')
      }, [active?.key, active?.body])

      if (props.loading && !props.templates.length) {
        return h('div', { className: 'db-booting' }, h('span', { className: 'db-spin' }), '正在读取模板…')
      }

      if (!active) {
        return h(Empty, { icon: 'copy', title: '没有可用的模板', desc: '模板接口没有返回内容，试试刷新面板。' })
      }

      const dirty = draft !== active.body

      const insert = (name) => {
        const token = `{{${name}}}`
        const area = areaRef.current
        const start = area?.selectionStart ?? draft.length
        const end = area?.selectionEnd ?? draft.length
        const next = `${draft.slice(0, start)}${token}${draft.slice(end)}`

        setDraft(next)
        window.requestAnimationFrame(() => {
          area?.focus()
          area?.setSelectionRange(start + token.length, start + token.length)
        })
      }

      return h(
        Page,
        null,
        h(
          FilterBar,
          {
            hint: '先用演示报告预览整套风格，满意后再切换；PDF 用 HTML 模板，Word 用 Markdown 语法。',
            actions: active.customized ? h(Tag, { tone: 'medium' }, '已自定义') : null,
          },
          h(
            Field,
            { label: '模板风格', className: 'db-field-full' },
            h(
              'div',
              { className: 'db-tpl-presets' },
              (props.presets ?? []).map((item) => h(
                'div',
                {
                  key: item.key,
                  className: `db-tpl-preset ${item.key === props.preset ? 'is-active' : ''}`,
                },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'db-tpl-preset-select',
                    title: item.scene,
                    onClick: () => props.onPreset(item.key),
                  },
                  h('b', null, item.label),
                  h('span', null, item.desc),
                ),
                item.recommended ? h('em', null, '推荐') : null,
                h(
                  'div',
                  { className: 'db-tpl-preset-actions' },
                  item.active ? h('small', null, '使用中') : h('span', null, item.scene),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'db-tpl-preset-preview',
                      title: `用演示数据预览${item.label}`,
                      'aria-label': `预览${item.label}`,
                      onClick: () => props.onPreview(item),
                    },
                    h(Icon, { name: 'eye', size: 12 }),
                    '预览',
                  ),
                ),
              )),
            ),
          ),
        ),
        h(
          Card,
          { flush: true },
          h(
            Toolbar,
            {
              left: h(
                'div',
                { className: 'db-tpl-tabs' },
                props.templates.map((item) => h(
                  'button',
                  {
                    type: 'button',
                    key: item.key,
                    className: `db-tpl-tab${item.key === props.format ? ' is-active' : ''}`,
                    onClick: () => props.onFormat(item.key),
                  },
                  item.label,
                )),
              ),
              right: h('span', { className: 'db-toolbar-count' }, active.customized ? '当前格式已自定义' : '当前格式为默认版式'),
            },
          ),
          h(
            'div',
            { className: 'db-tpl-editor' },
            h('textarea', {
              ref: areaRef,
              className: 'db-tpl-area',
              value: draft,
              spellCheck: false,
              onChange: (event) => setDraft(event.target.value),
              placeholder: '在这里写模板，{{content}} 是报告正文',
            }),
            h(
              'aside',
              { className: 'db-tpl-vars' },
              h('b', null, '可用变量'),
              h('p', null, '点一下就插入到光标处。'),
              h(
                'div',
                { className: 'db-tpl-chips' },
                props.variables.map(([name, label]) => h(
                  'button',
                  { type: 'button', key: name, title: label, onClick: () => insert(name) },
                  `{{${name}}}`,
                )),
              ),
              h('p', { className: 'db-tpl-note' }, active.key === 'html'
                ? 'HTML 模板必须保留 {{content}}，否则报告正文不会出现。'
                : 'Markdown 模板支持 # 标题、- 列表、| 表格 |、``` 代码块；Word 会按这些标记排版。'),
            ),
          ),
          h(
            Toolbar,
            {
              left: h('span', { className: 'db-toolbar-count' }, dirty ? '有未保存的修改' : '模板保存在本机 state.json，随数据源一起备份'),
              right: [
                h(
                  'button',
                  { key: 'reset', type: 'button', className: 'db-btn', disabled: !active.customized || props.saving, onClick: () => props.onReset(active.key) },
                  h(Icon, { name: 'refresh', size: 13 }),
                  '恢复默认',
                ),
                h(
                  'button',
                  { key: 'save', type: 'button', className: 'db-btn db-btn-primary', disabled: !dirty || props.saving, onClick: () => props.onSave(active.key, draft) },
                  props.saving ? h('span', { className: 'db-spin' }) : h(Icon, { name: 'check', size: 13 }),
                  props.saving ? '保存中' : '保存模板',
                ),
              ],
            },
          ),
        ),
      )
    }

    /**
     * 模板风格预览：使用演示数据渲染真实 HTML / PDF 版式，确认后再切换。
     * @param {{preview: object, active: boolean, saving: boolean, onClose: Function, onRetry: Function, onUse: Function}} props 参数
     * @returns {object} 组件
     */
    function TemplatePreviewDialog(props) {
      const closeRef = useRef(null)
      const preview = props.preview

      useEffect(() => {
        const previous = document.activeElement
        const onKey = (event) => {
          if (event.key === 'Escape') props.onClose()
        }

        closeRef.current?.focus()
        window.addEventListener('keydown', onKey)

        return () => {
          window.removeEventListener('keydown', onKey)
          if (previous?.isConnected) previous.focus()
        }
      }, [props.onClose])

      return h(
        'div',
        { className: 'db-mask' },
        h(
          'div',
          { className: 'db-dialog db-dialog-report db-dialog-template-preview', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'db-template-preview-title' },
          h(
            'header',
            { className: 'db-dialog-head' },
            h(
              'div',
              { className: 'db-report-title' },
              h('h3', { id: 'db-template-preview-title' }, `模板预览 · ${preview.label}`),
              h('span', null, `${preview.scene || '交付报告'} · 演示数据 · HTML / PDF 实际版式`),
            ),
            h('button', { ref: closeRef, type: 'button', className: 'db-icon-btn', title: '关闭', 'aria-label': '关闭模板预览', onClick: props.onClose }, h(Icon, { name: 'x', size: 16 })),
          ),
          h(
            'div',
            { className: 'db-template-preview-body' },
            preview.loading
              ? h('div', { className: 'db-booting' }, h('span', { className: 'db-spin' }), '正在生成演示报告…')
              : preview.error
                ? h(
                  'div',
                  { className: 'db-template-preview-error', role: 'alert' },
                  h(Icon, { name: 'alert', size: 22 }),
                  h('b', null, '预览生成失败'),
                  h('p', null, preview.error),
                  h('button', { type: 'button', className: 'db-btn', onClick: props.onRetry }, h(Icon, { name: 'refresh', size: 13 }), '重新预览'),
                )
                : h('iframe', {
                  className: 'db-report-frame',
                  title: `${preview.label}模板预览`,
                  sandbox: '',
                  srcDoc: preview.html,
                }),
          ),
          h(
            'footer',
            { className: 'db-dialog-foot' },
            h('span', { className: 'db-tip' }, '预览不会修改当前模板，也不会写入巡检历史。'),
            h('span', { className: 'db-spacer' }),
            h('button', { type: 'button', className: 'db-btn', onClick: props.onClose }, '再看看'),
            h(
              'button',
              {
                type: 'button',
                className: 'db-btn db-btn-primary',
                disabled: props.active || props.saving || preview.loading || Boolean(preview.error),
                onClick: props.onUse,
              },
              props.saving ? h('span', { className: 'db-spin' }) : h(Icon, { name: 'check', size: 13 }),
              props.active ? '当前使用中' : props.saving ? '正在切换' : '使用这套模板',
            ),
          ),
        ),
      )
    }

    /**
     * 巡检进度 / 日志弹窗
     * @param {{job: object, onClose: Function, onRetry?: Function, onCopy: Function}} props 参数
     * @returns {object} 组件
     */
    function JobDialog(props) {
      const job = props.job ?? {}
      const running = job.status === 'running'
      const failed = job.status === 'failed'
      const logs = job.logs ?? []
      const steps = job.steps ?? []
      const logsRef = useRef(null)
      const [, setTick] = useState(0)

      useEffect(() => {
        if (!running) return undefined

        const timer = window.setInterval(() => setTick((value) => value + 1), 500)

        return () => window.clearInterval(timer)
      }, [running])

      useEffect(() => {
        const node = logsRef.current

        if (node) node.scrollTop = node.scrollHeight
      }, [logs.length])

      const startedAt = job.startedAt ?? Date.now()
      const seconds = Math.max(0, ((job.finishedAt ?? Date.now()) - startedAt) / 1000)
      const percent = Math.max(0, Math.min(100, job.percent ?? (running ? 6 : 100)))
      const title = running ? '正在巡检' : failed ? '巡检失败' : '巡检完成'
      const subtitle = running
        ? (job.message || job.step || '正在准备巡检…')
        : failed
          ? (job.error || '采集过程中断了，日志里有详细信息')
          : `健康评分 ${job.result?.score ?? '—'} 分（${job.result?.gradeLabel ?? '—'}）`

      return h(
        'div',
        { className: 'db-mask' },
        h(
          'div',
          { className: `db-dialog db-dialog-job ${running ? 'is-running' : ''}`, role: 'dialog', 'aria-live': 'polite' },
          h(
            'header',
            { className: 'db-job-head' },
            h(
              'span',
              { className: `db-job-mark ${running ? 'is-running' : failed ? 'is-bad' : 'is-ok'}` },
              running ? h('span', { className: 'db-spin' }) : h(Icon, { name: failed ? 'alert' : 'check', size: 16 }),
            ),
            h('div', { className: 'db-job-title' }, h('h3', null, title), h('p', null, subtitle)),
            h('button', { type: 'button', className: 'db-icon-btn', title: running ? '隐藏（后台继续跑）' : '关闭', onClick: props.onClose }, h(Icon, { name: 'x', size: 16 })),
          ),
          h(
            'div',
            { className: 'db-job-bar' },
            h('i', { className: failed ? 'is-bad' : '', style: { width: `${percent}%` } }),
          ),
          h(
            'div',
            { className: 'db-job-meta' },
            h('span', null, `${Math.round(percent)}%`),
            h('span', null, `已用 ${seconds.toFixed(1)}s`),
            h('span', null, running ? `当前：${job.step || '准备中'}` : `${steps.length} 个步骤`),
            h('span', null, `${logs.length} 条日志`),
          ),
          steps.length
            ? h(
              'ol',
              { className: 'db-job-steps' },
              steps.map((step, index) => h(
                'li',
                { key: `${step.label}-${index}`, className: `is-${step.status}` },
                h('span', { className: 'db-step-dot' }, step.status === 'done'
                  ? h(Icon, { name: 'check', size: 11 })
                  : step.status === 'failed'
                    ? h(Icon, { name: 'x', size: 11 })
                    : h('i', null)),
                h('b', null, step.label),
                h('em', null, step.ms ? `${(step.ms / 1000).toFixed(1)}s` : ''),
              )),
            )
            : null,
          h(
            'div',
            { className: 'db-job-logs', ref: logsRef },
            logs.length
              ? logs.map((line, index) => h(
                'div',
                { key: index, className: `db-log db-log-${line.level ?? 'info'}` },
                h('time', null, shortTime(line.at)),
                h('span', null, line.message),
                line.detail ? h('em', null, line.detail) : null,
              ))
              : h('p', { className: 'db-job-empty' }, running ? '日志会随采集过程滚动出现…' : '这次巡检没有日志。'),
          ),
          h(
            'footer',
            { className: 'db-dialog-foot' },
            h('button', {
              type: 'button',
              className: 'db-btn',
              onClick: () => props.onCopy(
                [
                  `${title} · ${subtitle}`,
                  ...steps.map((step) => `[${step.status}] ${step.label}`),
                  ...logs.map((line) => `${fullTime(line.at)} ${line.level} ${line.message}${line.detail ? ` — ${line.detail}` : ''}`),
                ].join('\n'),
              ),
            }, h(Icon, { name: 'copy', size: 13 }), '复制日志'),
            h('span', { className: 'db-spacer' }),
            failed && props.onRetry
              ? h('button', { type: 'button', className: 'db-btn db-btn-primary', onClick: props.onRetry }, h(Icon, { name: 'refresh', size: 13 }), '重新巡检')
              : null,
            h('button', { type: 'button', className: running ? 'db-btn' : 'db-btn db-btn-primary', onClick: props.onClose }, running ? '后台运行' : '关闭'),
          ),
        ),
      )
    }

    /**
     * HTML 报告预览（面板内打开，避免被宿主拦截 window.open）
     * @param {{report: {html: string, title: string}, onClose: Function, onDownload: Function}} props 参数
     * @returns {object} 组件
     */
    function ReportDialog(props) {
      const [downloaded, setDownloaded] = useState(false)

      useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') props.onClose()
        }

        window.addEventListener('keydown', onKey)

        return () => window.removeEventListener('keydown', onKey)
      }, [props])

      return h(
        'div',
        { className: 'db-mask' },
        h(
          'div',
          { className: 'db-dialog db-dialog-report' },
          h(
            'header',
            { className: 'db-dialog-head' },
            h('div', { className: 'db-report-title' }, h('h3', null, 'HTML 巡检报告'), h('span', null, props.report.title)),
            h(
              'div',
              { className: 'db-report-actions' },
              h('button', {
                type: 'button',
                className: 'db-btn db-btn-sm',
                onClick: () => {
                  props.onDownload()
                  setDownloaded(true)
                },
              }, h(Icon, { name: downloaded ? 'check' : 'download', size: 13 }), downloaded ? '已下载' : '下载 HTML'),
              h('button', { type: 'button', className: 'db-icon-btn', title: '关闭', onClick: props.onClose }, h(Icon, { name: 'x', size: 16 })),
            ),
          ),
          h('iframe', {
            className: 'db-report-frame',
            title: '巡检报告预览',
            sandbox: '',
            srcDoc: props.report.html,
          }),
        ),
      )
    }

    /* ================= 定时巡检 ================= */

    /**
     * 定时巡检页
     * @param {object} props 参数
     * @returns {object} 组件
     */
    function ScheduleView(props) {
      const [keyword, setKeyword] = useState('')
      const [statusFilter, setStatusFilter] = useState('all')
      const [page, setPage] = useState(1)
      const [size, setSize] = useState(10)
      const needle = keyword.trim().toLowerCase()
      const all = props.schedules ?? []
      const match = (schedule) => !needle || [
        schedule.name,
        schedule.sourceName,
        schedule.sourceType,
        TYPE_LABEL[schedule.sourceType] ?? '',
        describeSchedule(schedule),
        schedule.lastError,
        schedule.lastStatus === 'failed' ? '失败' : '',
        schedule.enabled ? '启用' : '暂停',
      ]
        .join(' ')
        .toLowerCase()
        .includes(needle)
      const searched = all.filter(match)
      const list = searched.filter((schedule) => {
        if (statusFilter === 'on') return schedule.enabled
        if (statusFilter === 'off') return !schedule.enabled

        return true
      })
      const enabled = all.filter((item) => item.enabled)
      const upcoming = enabled.filter((item) => item.nextRunAt).sort((left, right) => left.nextRunAt - right.nextRunAt)[0]
      const startOfToday = new Date()

      startOfToday.setHours(0, 0, 0, 0)

      const scheduledRuns = (props.runs ?? [])
        .filter((run) => run.trigger === 'schedule' || run.scheduleId)
      const todayCount = scheduledRuns.filter((run) => (run.finishedAt ?? 0) >= startOfToday.getTime()).length
      const visibleRuns = scheduledRuns
        .filter((run) => !needle || [run.name, run.type, TYPE_LABEL[run.type] ?? '', run.status === 'failed' ? '失败' : '完成', fullTime(run.finishedAt)]
          .join(' ')
          .toLowerCase()
          .includes(needle))
        .slice(0, 8)
      const paged = list.slice((page - 1) * size, page * size)
      const filtered = Boolean(needle) || statusFilter !== 'all'

      useEffect(() => {
        setPage(1)
      }, [keyword, statusFilter])

      return h(
        Page,
        null,
        h(
          Stats,
          null,
          h(Stat, { key: 'all', label: '全部计划', icon: 'timer', tone: 'blue', value: all.length, foot: '存在本机 state.json' }),
          h(Stat, { key: 'on', label: '已启用', icon: 'check', tone: 'green', value: enabled.length, foot: '到点自动跑' }),
          h(Stat, { key: 'today', label: '今天已跑', icon: 'clock', tone: 'violet', value: todayCount, foot: '含失败记录' }),
          h(Stat, { key: 'next', label: '下次执行', icon: 'bolt', tone: 'amber', value: upcoming ? relativeNext(upcoming.nextRunAt) : '—', foot: upcoming ? upcoming.name : '没有待执行的计划' }),
        ),
        h(
          FilterBar,
          {
            onReset: filtered ? () => { setKeyword(''); setStatusFilter('all') } : null,
            hint: filtered ? `已筛选 · 命中 ${list.length} 个计划` : '只在 Harness 运行时触发；关闭期间错过的默认跳过',
            actions: h(
              'button',
              { type: 'button', className: 'db-btn db-btn-primary', disabled: !props.sources.length, onClick: props.onAdd },
              h(Icon, { name: 'plus', size: 13 }),
              '新建计划',
            ),
          },
          h(
            Field,
            { label: '关键词' },
            h(SearchBox, { value: keyword, placeholder: '搜计划名、数据源、状态', onChange: setKeyword }),
          ),
          h(
            Field,
            { label: '启用状态' },
            h(
              'select',
              { value: statusFilter, onChange: (event) => setStatusFilter(event.target.value) },
              h('option', { value: 'all' }, '全部状态'),
              h('option', { value: 'on' }, '已启用'),
              h('option', { value: 'off' }, '已暂停'),
            ),
          ),
        ),
        h(
          Card,
          { flush: true },
          h(
            Toolbar,
            {
              left: h(StatusTabs, {
                value: statusFilter,
                onChange: setStatusFilter,
                items: [
                  { key: 'all', label: '全部', count: all.length },
                  { key: 'on', label: '已启用', count: enabled.length },
                  { key: 'off', label: '已暂停', count: all.length - enabled.length },
                ],
              }),
              right: h('span', { className: 'db-toolbar-count' }, `共 ${list.length} 个计划`),
            },
          ),
          list.length
            ? h(Table, {
              rows: paged,
              rowKey: (schedule) => schedule.id,
              rowClass: (schedule) => `db-sched-row${schedule.enabled ? '' : ' is-off'}`,
              columns: [
                {
                  title: '启停',
                  width: 52,
                  render: (schedule) => h(
                    'button',
                    {
                      type: 'button',
                      role: 'switch',
                      'aria-checked': String(schedule.enabled),
                      title: schedule.enabled ? '暂停这个计划' : '启用这个计划',
                      className: `db-switch ${schedule.enabled ? 'is-on' : ''}`,
                      disabled: schedule.running,
                      onClick: () => props.onToggle(schedule, !schedule.enabled),
                    },
                    h('i', null),
                  ),
                },
                {
                  title: '计划',
                  render: (schedule) => {
                    const sourceGone = !props.sources.some((source) => source.id === schedule.sourceId)
                    const failed = schedule.lastStatus === 'failed'

                    return h(
                      'div',
                      { className: 'db-cell-stack' },
                      h(
                        'span',
                        { className: 'db-cell-title' },
                        schedule.name,
                        schedule.running ? h('em', { className: 'db-sched-live' }, '巡检中') : null,
                      ),
                      h(
                        'span',
                        { className: 'db-cell-sub' },
                        describeSchedule(schedule),
                        schedule.persist ? '' : ' · 不保留历史',
                        sourceGone ? h('em', { className: 'db-c-high' }, ' · 数据源已删除') : null,
                      ),
                      failed && schedule.lastError ? h('span', { className: 'db-sched-error', title: schedule.lastError }, schedule.lastError) : null,
                    )
                  },
                },
                {
                  title: '数据源',
                  width: 232,
                  render: (schedule) => h(
                    'span',
                    { className: 'db-cell-inline' },
                    h('span', { className: `db-type db-type-${TYPE_TONE[schedule.sourceType] ?? 'mysql'}` }, typeIcon(schedule.sourceType), TYPE_SHORT[schedule.sourceType] ?? schedule.sourceType),
                    h('span', { className: 'db-ellipsis', title: schedule.sourceName || '' }, schedule.sourceName || '—'),
                  ),
                },
                {
                  title: '上次执行',
                  width: 168,
                  render: (schedule) => h(
                    'span',
                    { className: 'db-cell-sub' },
                    schedule.lastRunAt
                      ? `${shortTime(schedule.lastRunAt)} · ${schedule.lastStatus === 'failed' ? '失败' : `${schedule.lastScore ?? '—'} 分`}`
                      : '尚未运行',
                  ),
                },
                {
                  title: '下次执行',
                  width: 128,
                  render: (schedule) => (schedule.enabled
                    ? h('span', { className: `db-sched-next ${schedule.running ? 'is-running' : ''}` }, schedule.running ? '执行中' : relativeNext(schedule.nextRunAt))
                    : h(Tag, { tone: 'info' }, schedule.mode === 'once' && schedule.runCount ? '已执行' : '已暂停')),
                },
                {
                  title: '操作',
                  width: 196,
                  align: 'right',
                  render: (schedule) => {
                    const sourceGone = !props.sources.some((source) => source.id === schedule.sourceId)

                    return h(
                      'span',
                      { className: 'db-actions' },
                      h('button', { type: 'button', className: 'db-link', disabled: schedule.running || sourceGone, onClick: () => props.onRunNow(schedule) }, '立即执行'),
                      h('span', { className: 'db-sep' }),
                      h('button', { type: 'button', className: 'db-link', onClick: () => props.onEdit(schedule) }, '编辑'),
                      h('span', { className: 'db-sep' }),
                      h('button', { type: 'button', className: 'db-link is-danger', onClick: () => props.onDelete(schedule) }, '删除'),
                    )
                  },
                },
              ],
            })
            : all.length
              ? h(Empty, { icon: 'search', title: '没有匹配的定时计划', desc: '换个计划名、数据源或状态再试，清空条件可看全部计划。' })
              : !props.sources.length
                ? h(Empty, {
                  icon: 'timer',
                  title: '先添加一个数据源',
                  desc: '定时巡检需要一个已保存的数据源；演示实例不会用于计划任务。',
                  children: h('button', { type: 'button', className: 'db-btn db-btn-primary', onClick: props.onGoSources }, h(Icon, { name: 'plus', size: 13 }), '去添加数据源'),
                })
                : h(Empty, {
                  icon: 'timer',
                  title: '还没有定时计划',
                  desc: '例如：每天早上 9 点巡检生产库，或每 30 分钟巡检一次核心业务库。',
                  children: h('button', { type: 'button', className: 'db-btn db-btn-primary', onClick: props.onAdd }, h(Icon, { name: 'plus', size: 13 }), '新建计划'),
                }),
          all.length ? h(Pager, { page, pageSize: size, total: list.length, onChange: setPage, onSize: setSize }) : null,
        ),
        h(
          Card,
          { title: '最近定时巡检记录', sub: visibleRuns.length ? `显示最近 ${visibleRuns.length} 条` : '暂无', flush: true, className: 'db-sched-history' },
          visibleRuns.length
            ? h(
              'div',
              { className: 'db-table-wrap' },
              h(
                'table',
                { className: 'db-table' },
                h('colgroup', null, [
                  h('col', { key: 'time', style: { width: 160 } }),
                  h('col', { key: 'name' }),
                  h('col', { key: 'score', style: { width: 72 } }),
                  h('col', { key: 'high', style: { width: 64 } }),
                  h('col', { key: 'status', style: { width: 88 } }),
                  h('col', { key: 'op', style: { width: 84 } }),
                ]),
                h('thead', null, h('tr', null, h('th', null, '时间'), h('th', null, '数据源'), h('th', { className: 'is-right' }, '评分'), h('th', { className: 'is-right' }, '高危'), h('th', null, '状态'), h('th', { className: 'is-right' }, '操作'))),
                h(
                  'tbody',
                  null,
                  visibleRuns.map((run) => h(
                    'tr',
                    { key: run.id },
                    h('td', { className: 'db-num' }, fullTime(run.finishedAt)),
                    h('td', null, run.name),
                    h('td', { className: 'is-right db-num' }, run.status === 'failed' ? '—' : run.score),
                    h('td', { className: 'is-right db-num' }, run.counts?.high ?? 0),
                    h('td', null, h(Tag, { tone: run.status === 'failed' ? 'high' : run.grade }, run.status === 'failed' ? '失败' : (run.gradeLabel || '完成'))),
                    h('td', { className: 'is-right' }, h('button', { type: 'button', className: 'db-link', onClick: () => props.onOpenRun(run) }, run.status === 'failed' ? '看日志' : '查看')),
                  )),
                ),
              ),
            )
            : h('p', { className: 'db-tip db-card-body' }, needle ? '没有匹配的定时巡检记录。' : '定时任务跑过后，记录会出现在这里和「巡检历史」里，带「定时」标记。'),
        ),
        h('p', { className: 'db-tip' }, '计划保存在本机 state.json；调度器每 20 秒检查一次，最多同时跑 2 个计划。删除数据源会一并删除绑定它的计划。'),
      )
    }

    /**
     * 计划表单
     * @param {object} props 参数
     * @returns {object} 组件
     */
    function ScheduleDialog(props) {
      const [draft, setDraft] = useState(() => ({ ...scheduleDraft(props.sources[0]), ...props.draft }))
      const update = (patch) => setDraft((current) => ({ ...current, ...patch }))

      useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') props.onClose()
        }

        window.addEventListener('keydown', onKey)

        return () => window.removeEventListener('keydown', onKey)
      }, [props])

      const next = previewNext(draft)

      return h(
        'div',
        { className: 'db-mask', onClick: props.onClose },
        h(
          'div',
          { className: 'db-dialog', role: 'dialog', 'aria-modal': 'true', onClick: (event) => event.stopPropagation() },
          h(
            'header',
            { className: 'db-dialog-head' },
            h('div', { className: 'db-report-title' }, h('h3', null, props.editing ? '编辑定时计划' : '新建定时计划'), h('span', null, '计划到点后在后台执行，结果可写入巡检历史')),
            h('button', { type: 'button', className: 'db-icon-btn', onClick: props.onClose, title: '关闭' }, h(Icon, { name: 'x', size: 16 })),
          ),
          h(
            'div',
            { className: 'db-dialog-body' },
            h(
              'label',
              { className: 'db-field' },
              h('span', { className: 'db-field-label' }, '任务名称'),
              h('input', { value: draft.name, placeholder: '例如：订单中心每日巡检', onChange: (event) => update({ name: event.target.value }) }),
            ),
            h(
              'label',
              { className: 'db-field' },
              h('span', { className: 'db-field-label' }, '巡检数据源'),
              h(
                'select',
                {
                  value: draft.sourceId,
                  onChange: (event) => {
                    const previous = props.sources.find((item) => item.id === draft.sourceId)
                    const source = props.sources.find((item) => item.id === event.target.value)
                    // 名称还是「自动生成」的旧值时，跟着数据源换
                    const autoNamed = !draft.name.trim() || draft.name === scheduleDraft(previous).name

                    update({ sourceId: event.target.value, name: autoNamed ? scheduleDraft(source).name : draft.name })
                  },
                },
                props.sources.map((source) => h('option', { key: source.id, value: source.id }, `${source.name}（${TYPE_LABEL[source.type] ?? source.type}）`)),
              ),
            ),
            h(
              'div',
              { className: 'db-field' },
              h('span', { className: 'db-field-label' }, '频率'),
              h(
                'div',
                { className: 'db-seg db-seg-block' },
                SCHEDULE_MODES.map(([key, label]) => h(
                  'button',
                  { type: 'button', key, className: draft.mode === key ? 'is-active' : '', onClick: () => update({ mode: key }) },
                  label,
                )),
              ),
            ),
            draft.mode === 'daily'
              ? h(
                'label',
                { className: 'db-field' },
                h('span', { className: 'db-field-label' }, '执行时间'),
                h('input', { type: 'time', value: draft.time, onChange: (event) => update({ time: event.target.value }) }),
              )
              : null,
            draft.mode === 'weekly'
              ? h(
                'div',
                { className: 'db-row' },
                h(
                  'div',
                  { className: 'db-field db-field-grow' },
                  h('span', { className: 'db-field-label' }, '星期'),
                  h(
                    'div',
                    { className: 'db-weekdays' },
                    WEEKDAYS.map(([day, label]) => {
                      const on = (draft.weekdays ?? []).includes(day)

                      return h(
                        'button',
                        {
                          type: 'button',
                          key: day,
                          className: on ? 'is-on' : '',
                          onClick: () => update({
                            weekdays: on ? draft.weekdays.filter((item) => item !== day) : [...draft.weekdays, day].sort(),
                          }),
                        },
                        label,
                      )
                    }),
                  ),
                ),
                h(
                  'label',
                  { className: 'db-field db-field-port' },
                  h('span', { className: 'db-field-label' }, '执行时间'),
                  h('input', { type: 'time', value: draft.time, onChange: (event) => update({ time: event.target.value }) }),
                ),
              )
              : null,
            draft.mode === 'interval'
              ? h(
                'label',
                { className: 'db-field' },
                h('span', { className: 'db-field-label' }, '间隔（分钟，最少 5）'),
                h('input', { type: 'number', min: 5, step: 5, value: draft.intervalMinutes, onChange: (event) => update({ intervalMinutes: Number(event.target.value) }) }),
              )
              : null,
            draft.mode === 'once'
              ? h(
                'label',
                { className: 'db-field' },
                h('span', { className: 'db-field-label' }, '执行时间'),
                h('input', { type: 'datetime-local', value: draft.at || defaultOnceValue(), onChange: (event) => update({ at: event.target.value }) }),
              )
              : null,
            draft.mode === 'once' ? null : h(
              'label',
              { className: 'db-check' },
              h('input', { type: 'checkbox', checked: Boolean(draft.catchUp), onChange: (event) => update({ catchUp: event.target.checked }) }),
              h('span', null, 'Harness 关闭期间错过的，启动后补跑一次'),
            ),
            h(
              'label',
              { className: 'db-check' },
              h('input', { type: 'checkbox', checked: Boolean(draft.persist), onChange: (event) => update({ persist: event.target.checked }) }),
              h('span', null, '结果写入巡检历史（关闭则只更新计划的最近状态）'),
            ),
            h(
              'label',
              { className: 'db-field' },
              h('span', { className: 'db-field-label' }, '备注'),
              h('input', { value: draft.note ?? '', placeholder: '可选，例如：工作日凌晨低峰期', onChange: (event) => update({ note: event.target.value }) }),
            ),
            h('div', { className: 'db-tip-inline' }, h(Icon, { name: 'timer', size: 13 }), next ? `下次执行：${fullTime(next)}（${relativeNext(next)}）` : '请选择执行时间'),
            h('p', { className: 'db-tip' }, '计划到点后在后台执行，耗时与手动巡检相同（通常几十秒）；可以随时在这里「立即执行」验证配置。'),
          ),
          h(
            'footer',
            { className: 'db-dialog-foot' },
            h('span', { className: 'db-spacer' }),
            h('button', { type: 'button', className: 'db-btn', onClick: props.onClose }, '取消'),
            h('button', { type: 'button', className: 'db-btn db-btn-primary', disabled: props.saving, onClick: () => props.onSave(draft) }, props.saving ? '保存中…' : '保存'),
          ),
        ),
      )
    }

    /* ================= 设置 ================= */

    /**
     * 更新历史时间线
     * @param {{versions: Array<object>, loading: boolean}} props 参数
     * @returns {object} 组件
     */
    function ChangelogTimeline(props) {
      if (props.loading) {
        return h('div', { className: 'db-booting' }, h('span', { className: 'db-spin' }), '正在读取更新历史…')
      }

      if (!props.versions.length) {
        return h(Empty, { icon: 'book', title: '还没有更新记录', desc: '插件包里没带上 CHANGELOG.md，可从 GitHub 仓库查看版本历史。' })
      }

      return h(
        'div',
        { className: 'db-change-list' },
        props.versions.map((version, index) => h(
          'section',
          { className: 'db-change-item', key: version.version },
          h(
            'header',
            { className: 'db-change-head' },
            h('span', { className: 'db-change-ver' }, version.version),
            version.date ? h('span', { className: 'db-change-date' }, version.date) : null,
            index === 0 ? h(Tag, { tone: 'ok' }, '当前版本') : null,
          ),
          h(
            'div',
            { className: 'db-change-body' },
            version.body.split('\n').filter((line) => line.trim()).map((line, lineIndex) => {
              const text = line.replace(/^[-*]\s*/, '').replace(/\*\*/g, '')

              return h('p', { key: lineIndex, className: /^[-*]\s/.test(line) ? 'db-change-line is-bullet' : 'db-change-line' }, text)
            }),
          ),
        )),
      )
    }

    /**
     * 设置：左侧纵向页签 + 右侧单列卡片
     * @param {{meta: object, changelog: object, tab: string, onTab: Function, onLoadChangelog: Function}} props 参数
     * @returns {object} 组件
     */
    function SettingsView(props) {
      const meta = props.meta ?? {}
      const tab = props.tab ?? 'about'
      const stats = [
        ['支持数据库', `${meta.typeCount ?? 23} 种`],
        ['内置规则', `${meta.totalRules ?? 161} 条`],
        ['规则库', `${meta.families?.length ?? 10} 套`],
        ['报告风格', '5 套'],
      ]

      const tabs = h(
        'nav',
        { className: 'db-settings-nav' },
        h(
          'button',
          { type: 'button', className: `db-settings-tab ${tab === 'about' ? 'is-active' : ''}`, onClick: () => props.onTab('about') },
          h(Icon, { name: 'info', size: 14 }),
          '关于我们',
        ),
        h(
          'button',
          { type: 'button', className: `db-settings-tab ${tab === 'changelog' ? 'is-active' : ''}`, onClick: () => { props.onTab('changelog'); if (tab !== 'changelog') props.onLoadChangelog() } },
          h(Icon, { name: 'book', size: 14 }),
          '更新历史',
        ),
        h('span', { className: 'db-settings-ver' }, `v${meta.version ?? '0.1.0'} · MIT`),
      )

      const hero = h(
        'section',
        { className: 'db-about-hero' },
        h('div', { className: 'db-about-logo' }, h(Icon, { name: 'database', size: 28 })),
        h(
          'div',
          null,
          h('h2', null, 'dsh-dbcheck · 数据库巡检'),
          h('p', null, 'DeepSeek Harness 插件版数据库巡检。连上数据库跑一遍只读巡检，几十秒拿到健康评分、风险清单和可复制的修复 SQL，报告可导出交付。'),
          h('div', { className: 'db-about-ver' }, `版本 v${meta.version ?? '0.1.0'}`, h(Tag, { tone: 'info' }, 'MIT 协议')),
        ),
      )

      const statRow = h(
        'section',
        { className: 'db-about-stats' },
        stats.map(([label, value]) => h('div', { className: 'db-about-stat', key: label }, h('b', null, value), h('span', null, label))),
      )

      const intro = h(
        'section',
        { className: 'db-about-block' },
        h('h3', null, '它能做什么'),
        h('p', null, `只读巡检 ${meta.typeCount ?? 23} 种数据库，${meta.totalRules ?? 161} 条规则覆盖连接、慢查询、锁、复制、容量、磁盘余量、权限与备份；健康评分 + 五维得分 + 风险清单 + 修复 SQL。四种导出、五套交付模板，规则可维护、支持定时巡检。`),
      )

      const repo = h(
        'section',
        { className: 'db-about-block' },
        h('h3', null, '开源与仓库'),
        h('p', { className: 'db-about-link' }, 'GitHub：souvc/dsh-dbcheck · 开源协议 MIT'),
        h('p', { className: 'db-about-note' }, '围绕「连库 → 采集 → 规则判定 → 评分 → 报告」设计，界面跟随宿主主题明暗。'),
      )

      const contact = h(
        'section',
        { className: 'db-about-contact' },
        h(
          'div',
          null,
          h('h3', null, '联系我们'),
          h('p', null, '有需求、想法，或者用的时候碰到问题，都欢迎直接找我。'),
        ),
        h('img', { className: 'db-about-qr', src: `${API_BASE}api/qr`, alt: '微信二维码' }),
      )

      const about = h('div', { className: 'db-about' }, hero, statRow, intro, repo, contact)

      return h(
        'div',
        { className: 'db-settings' },
        tabs,
        h(
          'div',
          { className: 'db-settings-panel' },
          tab === 'about' ? about : h(ChangelogTimeline, { versions: props.changelog?.versions ?? [], loading: props.changelog?.loading ?? false }),
        ),
      )
    }

    /* ================= 主面板 ================= */

    function Panel() {
      useEffect(() => {
        syncTheme()

        const timer = window.setInterval(syncTheme, 2000)

        return () => window.clearInterval(timer)
      }, [])

      const [meta, setMeta] = useState(null)
      const [sources, setSources] = useState([])
      const [runs, setRuns] = useState([])
      const [activeId, setActiveId] = useState('')
      const [result, setResult] = useState(null)
      const [view, setView] = useState('overview')
      const [booting, setBooting] = useState(true)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [toast, setToast] = useState(null)
      const [filters, setFilters] = useState({ severity: 'all', dim: 'all', q: '' })
      const [detail, setDetail] = useState(null)
      const [dialog, setDialog] = useState(null)
      const [editing, setEditing] = useState(null)
      const [job, setJob] = useState(null)
      const jobHidden = useRef(false)
      const [report, setReport] = useState(null)
      const [logRun, setLogRun] = useState(null)
      const [ruleState, setRuleState] = useState({ type: 'mysql', product: 'mysql', rules: [], stats: null, loading: false, saving: false })
      const [templateState, setTemplateState] = useState({ format: 'markdown', templates: [], variables: [], presets: [], preset: 'classic', loading: false, saving: false })
      const [templatePreview, setTemplatePreview] = useState(null)
      const templatePreviewRequest = useRef(0)
      const [scheduleState, setScheduleState] = useState({ schedules: [], loading: false, saving: false })
      const [changelog, setChangelog] = useState({ versions: [], loading: false })
      const [settingsTab, setSettingsTab] = useState('about')
      const [scheduleEditing, setScheduleEditing] = useState(null)
      const [scheduleDialog, setScheduleDialog] = useState(false)
      const [, setClock] = useState(Date.now())
      const [menu, setMenu] = useState(null)
      const [testing, setTesting] = useState('')
      const [testResults, setTestResults] = useState({})
      const [expanded, setExpanded] = useState({})
      const showToast = useCallback((message, tone = 'ok') => {
        setToast({ message, tone })
        window.setTimeout(() => setToast((current) => (current && current.message === message ? null : current)), 3200)
      }, [])

      /**
       * 刷新数据源与历史摘要
       */
      const refresh = useCallback(async () => {
        const [sourceBody, runBody] = await Promise.all([api('api/sources'), api('api/runs')])

        setSources(sourceBody.sources)
        setRuns(runBody.runs)
      }, [])

      /**
       * 读取某个库的规则清单
       * @param {string} type 规则库（协议族）
       * @param {string=} product 具体数据库类型，用来判断规则是否适用
       */
      const loadRules = useCallback(async (type, product = type) => {
        setRuleState((current) => ({ ...current, type, product, loading: true }))

        try {
          const body = await api(`api/rules?type=${product}`)

          setRuleState({ type, product, rules: body.rules, stats: body.stats, loading: false, saving: false })
        } catch (cause) {
          setRuleState((current) => ({ ...current, loading: false, saving: false }))
          showToast(cause.message, 'bad')
        }
      }, [showToast])

      /**
       * 改一条规则（启停 / 等级）
       * @param {object} rule 规则
       * @param {object} patch 修改
       */
      const patchRule = useCallback(async (rule, patch) => {
        setRuleState((current) => ({ ...current, saving: true }))

        try {
          await api('api/rules', { method: 'POST', body: JSON.stringify({ id: rule.id, type: ruleState.product ?? ruleState.type, ...patch }) })
          await loadRules(ruleState.type, ruleState.product)
          showToast(patch.enabled === false ? `${rule.id} 已停用` : '规则已更新', 'ok')
        } catch (cause) {
          setRuleState((current) => ({ ...current, saving: false }))
          showToast(cause.message, 'bad')
        }
      }, [loadRules, ruleState.type, ruleState.product, showToast])

      /**
       * 恢复全部规则默认
       */
      const resetRuleConfig = useCallback(async () => {
        if (!window.confirm('把所有规则的启停与等级恢复成默认？')) return

        setRuleState((current) => ({ ...current, saving: true }))

        try {
          await api('api/rules', { method: 'POST', body: JSON.stringify({ reset: true }) })
          await loadRules(ruleState.type, ruleState.product)
          showToast('规则已恢复默认', 'ok')
        } catch (cause) {
          setRuleState((current) => ({ ...current, saving: false }))
          showToast(cause.message, 'bad')
        }
      }, [loadRules, ruleState.type, ruleState.product, showToast])

      /**
       * 读取报告模板
       * @param {string=} format 选中的格式
       */
      const loadTemplates = useCallback(async (format) => {
        setTemplateState((current) => ({ ...current, format: format ?? current.format, loading: true }))

        try {
          const body = await api('api/templates')

          setTemplateState((current) => ({
            ...current,
            templates: body.templates,
            variables: body.variables,
            presets: body.presets ?? current.presets,
            preset: body.preset ?? current.preset,
            loading: false,
            saving: false,
          }))
        } catch (cause) {
          setTemplateState((current) => ({ ...current, loading: false, saving: false }))
          showToast(cause.message, 'bad')
        }
      }, [showToast])

      /**
       * 关闭模板预览，并让尚未返回的预览请求失去提交资格。
       */
      const closeTemplatePreview = useCallback(() => {
        templatePreviewRequest.current += 1
        setTemplatePreview(null)
      }, [])

      /**
       * 用演示数据预览指定风格，不修改当前模板配置。
       * @param {object} preset 模板风格
       */
      const previewTemplatePreset = useCallback(async (preset) => {
        const requestId = ++templatePreviewRequest.current

        setTemplatePreview({ preset: preset.key, label: preset.label, scene: preset.scene, html: '', loading: true, error: '' })

        try {
          const body = await api(`api/templates/preview?preset=${encodeURIComponent(preset.key)}`)

          if (!body?.html) throw new Error('预览接口没有返回报告内容')
          if (requestId !== templatePreviewRequest.current) return

          setTemplatePreview((current) => current?.preset === preset.key
            ? { ...current, html: body.html, loading: false, error: '' }
            : current)
        } catch (cause) {
          if (requestId !== templatePreviewRequest.current) return

          setTemplatePreview((current) => current?.preset === preset.key
            ? { ...current, loading: false, error: cause.message }
            : current)
        }
      }, [])

      /**
       * 保存模板
       * @param {string} format 格式
       * @param {string} body 模板内容
       */
      const saveTemplateBody = useCallback(async (format, body) => {
        setTemplateState((current) => ({ ...current, saving: true }))

        try {
          await api('api/templates', { method: 'POST', body: JSON.stringify({ format, body }) })
          await loadTemplates()
          showToast('模板已保存，下次导出立即生效', 'ok')
        } catch (cause) {
          setTemplateState((current) => ({ ...current, saving: false }))
          showToast(cause.message, 'bad')
        }
      }, [loadTemplates, showToast])

      /**
       * 恢复默认模板
       * @param {string} format 格式
       */
      const resetTemplateBody = useCallback(async (format) => {
        if (!window.confirm('把当前格式恢复成默认模板？自定义内容会被覆盖。')) return

        setTemplateState((current) => ({ ...current, saving: true }))

        try {
          await api('api/templates', { method: 'POST', body: JSON.stringify({ format, reset: true }) })
          await loadTemplates()
          showToast('已恢复默认模板', 'ok')
        } catch (cause) {
          setTemplateState((current) => ({ ...current, saving: false }))
          showToast(cause.message, 'bad')
        }
      }, [loadTemplates, showToast])

      /**
       * 切换整套模板风格
       * @param {string} preset 预设 key
       */
      const selectPresetBody = useCallback(async (preset) => {
        if (!window.confirm('切换整套模板风格？当前单格式自定义会被清除。')) return

        setTemplateState((current) => ({ ...current, saving: true }))

        try {
          await api('api/templates', { method: 'POST', body: JSON.stringify({ preset }) })
          await loadTemplates()
          closeTemplatePreview()
          showToast('已切换模板风格，下次导出立即生效', 'ok')
        } catch (cause) {
          setTemplateState((current) => ({ ...current, saving: false }))
          showToast(cause.message, 'bad')
        }
      }, [loadTemplates, closeTemplatePreview, showToast])

      /**
       * 读取定时计划
       * @param {boolean=} silent 静默刷新（不显示加载态）
       */
      const loadSchedules = useCallback(async (silent) => {
        if (!silent) setScheduleState((current) => ({ ...current, loading: true }))

        try {
          const body = await api('api/schedules')

          setScheduleState((current) => ({ ...current, schedules: body.schedules ?? [], loading: false }))
        } catch (cause) {
          setScheduleState((current) => ({ ...current, loading: false }))
          showToast(cause.message, 'bad')
        }
      }, [showToast])

      /**
       * 读取更新历史
       */
      const loadChangelog = useCallback(async () => {
        setChangelog((current) => ({ ...current, loading: true }))

        try {
          const body = await api('api/changelog')

          setChangelog({ versions: body.versions ?? [], loading: false })
        } catch (cause) {
          setChangelog((current) => ({ ...current, loading: false }))
          showToast(cause.message, 'bad')
        }
      }, [showToast])

      /**
       * 新建 / 编辑计划
       * @param {object} draft 表单
       */
      const saveSchedule = useCallback(async (draft) => {
        setScheduleState((current) => ({ ...current, saving: true }))

        try {
          await api('api/schedules', {
            method: 'POST',
            body: JSON.stringify({ ...draft, at: draft.mode === 'once' && draft.at ? new Date(draft.at).getTime() : undefined }),
          })

          setScheduleDialog(false)
          setScheduleEditing(null)
          await loadSchedules(true)
          showToast(scheduleEditing ? '计划已更新' : '定时计划已创建，到点会自动巡检', 'ok')
        } catch (cause) {
          showToast(cause.message, 'bad')
        } finally {
          setScheduleState((current) => ({ ...current, saving: false }))
        }
      }, [loadSchedules, scheduleEditing, showToast])

      /**
       * 启停计划
       * @param {object} schedule 计划
       * @param {boolean} enabled 是否启用
       */
      const toggleSchedule = useCallback(async (schedule, enabled) => {
        try {
          await api('api/schedules', { method: 'POST', body: JSON.stringify({ ...schedule, enabled }) })
          await loadSchedules(true)
          showToast(enabled ? '计划已启用' : '计划已暂停', 'ok')
        } catch (cause) {
          showToast(cause.message, 'bad')
        }
      }, [loadSchedules, showToast])

      /**
       * 删除计划
       * @param {object} schedule 计划
       */
      const deleteSchedule = useCallback(async (schedule) => {
        if (!window.confirm(`删除定时计划「${schedule.name}」？已产生的历史记录会保留。`)) return

        try {
          await api(`api/schedules?id=${encodeURIComponent(schedule.id)}`, { method: 'DELETE' })
          await loadSchedules(true)
          showToast('计划已删除', 'ok')
        } catch (cause) {
          showToast(cause.message, 'bad')
        }
      }, [loadSchedules, showToast])

      /**
       * 立即按计划执行一次（复用进度弹窗）
       * @param {object} schedule 计划
       */
      const runScheduleNow = useCallback(async (schedule) => {
        setBusy(true)
        setError('')
        jobHidden.current = false

        try {
          const created = await api(`api/schedules/${encodeURIComponent(schedule.id)}/run`, { method: 'POST' })
          let current = created.job ?? null

          setJob(current)

          const deadline = Date.now() + 90_000

          while (current && current.status === 'running' && Date.now() < deadline) {
            await new Promise((resolve) => window.setTimeout(resolve, 320))

            const polled = await api(`api/jobs/${encodeURIComponent(current.id)}`)

            current = polled.job ?? current
            if (!jobHidden.current) setJob(current)
          }

          await loadSchedules(true)
          await refresh()

          if (current?.status === 'done' && current.result) {
            setResult(current.result)
            setActiveId(schedule.sourceId)
            showToast(`定时计划已执行：${current.result.score} 分（${current.result.gradeLabel}）`, current.result.grade === 'healthy' ? 'ok' : 'warn')
          } else {
            showToast(current?.error ?? '执行失败', 'bad')
          }
        } catch (cause) {
          showToast(cause.message, 'bad')
        } finally {
          setBusy(false)
        }
      }, [loadSchedules, refresh, showToast])

      /**
       * 跑一次巡检
       * @param {string=} targetId 数据源或演示 ID
       * @param {boolean=} silent 是否静默（自动演示）
       */
      const run = useCallback(async (targetId, silent) => {
        const id = targetId || activeId

        if (!id) {
          setView('sources')
          return
        }

        const isDemo = Boolean(meta?.demos?.some((demo) => demo.id === id))

        setBusy(true)
        setError('')
        jobHidden.current = false

        try {
          const created = await api('api/run', {
            method: 'POST',
            body: JSON.stringify(isDemo ? { demo: id, persist: false } : { sourceId: id }),
          })
          let current = created.job ?? null

          setJob(current)

          const deadline = Date.now() + 90_000

          while (current && current.status === 'running' && Date.now() < deadline) {
            await new Promise((resolve) => window.setTimeout(resolve, 320))

            const polled = await api(`api/jobs/${encodeURIComponent(current.id)}`)

            current = polled.job ?? current
            if (!jobHidden.current) setJob(current)
          }

          if (current?.status === 'done' && current.result) {
            const done = current.result

            setResult(done)
            setActiveId(id)
            setView('overview')
            setDetail(null)
            setExpanded({ basic: true, params: true })

            try {
              window.localStorage.setItem(ACTIVE_KEY, id)
            } catch {
              // 隐私模式下写不了 localStorage，不影响功能
            }

            await refresh()

            if (!jobHidden.current) {
              setJob({ ...current, percent: 100 })
              window.setTimeout(() => setJob((value) => (value && value.id === current.id ? null : value)), 1400)
            }

            if (!silent) showToast(`巡检完成：${done.score} 分（${done.gradeLabel}）`, done.grade === 'healthy' ? 'ok' : 'warn')
          } else {
            const message = current?.error ?? (current?.status === 'running' ? '巡检超时（90s），请查看日志' : '巡检未完成')

            setError(message)
            showToast(message, 'bad')
            await refresh()
          }
        } catch (cause) {
          setError(cause.message)
          showToast(cause.message, 'bad')
          setJob((current) => (current && current.status === 'running'
            ? { ...current, status: 'failed', error: cause.message, finishedAt: Date.now() }
            : current))
        } finally {
          setBusy(false)
        }
      }, [activeId, meta, refresh, showToast])

      useEffect(() => {
        let alive = true

        ;(async () => {
          try {
            const [metaBody, sourceBody, runBody] = await Promise.all([api('api/meta'), api('api/sources'), api('api/runs')])

            if (!alive) return

            setMeta(metaBody)
            setSources(sourceBody.sources)
            setRuns(runBody.runs)

            let saved = ''

            try {
              saved = window.localStorage.getItem(ACTIVE_KEY) ?? ''
            } catch {
              saved = ''
            }

            const validIds = [...sourceBody.sources.map((source) => source.id), ...metaBody.demos.map((demo) => demo.id)]
            const picked = validIds.includes(saved) ? saved : (sourceBody.sources[0]?.id ?? '')
            const latest = runBody.runs.find((item) => item.sourceId === picked)

            if (picked) setActiveId(picked)

            if (latest) {
              const body = await api(`api/runs/${latest.id}`)

              if (alive) {
                setResult(body.result)
                setExpanded({ basic: true, params: true })
              }
            } else if (!sourceBody.sources.length) {
              const demoId = picked.startsWith('demo-') ? picked : 'demo-mysql'
              const body = await api('api/run', { method: 'POST', body: JSON.stringify({ demo: demoId, persist: false, sync: true }) })
              const first = body.result ?? body.job?.result

              if (alive && first) {
                setResult(first)
                setActiveId(first.sourceId ?? demoId)
                setExpanded({ basic: true, params: true })
              }
            }
          } catch (cause) {
            if (alive) setError(cause.message)
          } finally {
            if (alive) setBooting(false)
          }
        })()

        return () => {
          alive = false
        }
      }, [])

      // 定时页：倒计时每 30 秒刷新；有计划正在执行时 3 秒刷新一次状态
      const scheduleRunning = scheduleState.schedules.some((item) => item.running)

      useEffect(() => {
        if (view !== 'schedule') return undefined

        const timer = window.setInterval(() => {
          setClock(Date.now())
          loadSchedules(true)
        }, scheduleRunning ? 3000 : 30_000)

        return () => window.clearInterval(timer)
      }, [view, scheduleRunning, loadSchedules])

      /**
       * 切换数据源：优先展示它最近一次结果
       * @param {string} id ID
       */
      const choose = useCallback(async (id) => {
        setActiveId(id)
        setMenu(null)
        setDetail(null)

        try {
          window.localStorage.setItem(ACTIVE_KEY, id)
        } catch {
          // ignore
        }

        if (meta?.demos?.some((demo) => demo.id === id)) {
          run(id, true)
          return
        }

        const latest = runs.find((item) => item.sourceId === id)

        if (!latest) {
          setResult(null)
          setView('overview')
          return
        }

        setBusy(true)

        try {
          const body = await api(`api/runs/${latest.id}`)

          setResult(body.result)
          setView('overview')
          setExpanded({ basic: true, params: true })
        } catch (cause) {
          showToast(cause.message, 'bad')
        } finally {
          setBusy(false)
        }
      }, [meta, runs, run, showToast])

      const activeSource = useMemo(() => {
        if (!activeId) return null

        return sources.find((source) => source.id === activeId)
          ?? meta?.demos?.find((demo) => demo.id === activeId)
          ?? null
      }, [activeId, sources, meta])

      const scopedRuns = useMemo(() => runs.filter((runItem) => !activeId || runItem.sourceId === activeId), [runs, activeId])
      const allRuns = runs

      /**
       * 导出
       * @param {'md'|'html'|'docx'|'pdf'|'copy'} kind 类型
       */
      const exportAs = useCallback(async (kind) => {
        if (!result) return

        setMenu(null)

        const stamp = new Date(result.finishedAt || Date.now())
        const date = `${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, '0')}${String(stamp.getDate()).padStart(2, '0')}`
        const base = `巡检报告-${String(result.name || '数据库').replace(/[\\/:*?"<>|]/g, '_')}-${date}`

        if (kind === 'html' || kind === 'md' || kind === 'docx' || kind === 'pdf') {
          if (kind === 'pdf') showToast('正在生成 PDF，稍等…', 'ok')

          try {
            const response = await fetch(`${API_BASE}api/report/${result.id}.${kind}`, { credentials: 'same-origin' })

            if (!response.ok) {
              const detail = await response.json().catch(() => null)

              throw new Error(detail?.error ?? `HTTP ${response.status}`)
            }

            if (kind === 'html') {
              // 宿主会拦截 window.open 弹窗，改成面板内 iframe 预览 + 下载
              setReport({ html: await response.text(), filename: `${base}.html`, title: `${result.name} · ${fullTime(result.finishedAt)}` })
            } else if (kind === 'md') {
              saveBlob(await response.text(), `${base}.md`, 'text/markdown;charset=utf-8')
              showToast('Markdown 报告已下载', 'ok')
            } else if (kind === 'docx') {
              saveBlob(await response.blob(), `${base}.docx`, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
              showToast('Word 报告已下载', 'ok')
            } else {
              saveBlob(await response.blob(), `${base}.pdf`, 'application/pdf')
              showToast('PDF 报告已下载', 'ok')
            }
          } catch (cause) {
            showToast(`报告获取失败：${cause.message}`, 'bad')
          }

          return
        }

        const lines = [
          `【${result.name}】数据库巡检`,
          `健康评分：${result.score}/100（${result.gradeLabel}）`,
          `风险分布：高危 ${result.counts.high} · 中危 ${result.counts.medium} · 低危 ${result.counts.low} · 建议 ${result.counts.info}`,
          '',
          ...result.findings.slice(0, 5).map((finding, index) => `${index + 1}. [${severityLabel(finding.severity)}] ${finding.title} —— ${finding.recommendation || finding.detail}`),
        ]
        const done = await copyText(lines.join('\n'))

        showToast(done ? '结论已复制' : '复制失败，请手动选择', done ? 'ok' : 'bad')
      }, [result, showToast])

      /**
       * 打开风险详情
       * @param {object} finding 风险
       */
      const openFinding = useCallback((finding) => setDetail(finding), [])

      /**
       * 保存数据源
       * @param {object} draft 表单
       */
      const saveSource = useCallback(async (draft) => {
        try {
          await api('api/sources', { method: 'POST', body: JSON.stringify(draft) })

          setDialog(null)
          setEditing(null)
          await refresh()
          showToast('数据源已保存', 'ok')
        } catch (cause) {
          showToast(cause.message, 'bad')
        }
      }, [refresh, showToast])

      /**
       * 删除数据源
       * @param {object} source 数据源
       */
      const deleteSource = useCallback(async (source) => {
        if (!window.confirm(`删除「${source.name}」及其巡检历史、绑定它的定时计划？`)) return

        try {
          await api(`api/sources?id=${encodeURIComponent(source.id)}`, { method: 'DELETE' })
          await refresh()

          if (activeId === source.id) {
            setActiveId('')
            setResult(null)
          }

          showToast('已删除', 'ok')
        } catch (cause) {
          showToast(cause.message, 'bad')
        }
      }, [activeId, refresh, showToast])

      /**
       * 测试连接
       * @param {object} source 数据源
       */
      const testSource = useCallback(async (source) => {
        setTesting(source.id)

        try {
          const body = await api('api/test', { method: 'POST', body: JSON.stringify({ id: source.id }) })

          setTestResults((current) => ({ ...current, [source.id]: { ok: body.ok, message: `${body.message} · ${body.latencyMs} ms` } }))
        } catch (cause) {
          setTestResults((current) => ({ ...current, [source.id]: { ok: false, message: cause.message } }))
        } finally {
          setTesting('')
        }
      }, [])

      /**
       * 打开规则库
       */
      const openRules = useCallback(() => {
        const type = result?.type ?? activeSource?.type ?? 'mysql'

        setView('rules')
        loadRules(familyOf(type), type)
      }, [result, activeSource, loadRules])

      /**
       * 打开历史记录（失败记录直接看日志）
       * @param {object} runItem 摘要
       */
      const openRun = useCallback(async (runItem) => {
        setBusy(true)

        try {
          const body = await api(`api/runs/${runItem.id}`)

          if (runItem.status === 'failed' || body.result.status === 'failed') {
            const failed = body.result

            setLogRun({
              id: failed.id,
              sourceId: failed.sourceId,
              status: 'failed',
              error: failed.error,
              logs: failed.logs ?? [],
              steps: failed.steps ?? [],
              percent: 100,
              startedAt: failed.startedAt,
              finishedAt: failed.finishedAt,
            })
            return
          }

          setResult(body.result)
          setActiveId(runItem.sourceId)
          setView('overview')
          setExpanded({ basic: true, params: true })
        } catch (cause) {
          showToast(cause.message, 'bad')
        } finally {
          setBusy(false)
        }
      }, [showToast])

      /**
       * 删除历史
       * @param {object} runItem 摘要
       */
      const deleteRun = useCallback(async (runItem) => {
        if (!window.confirm('删除这条巡检记录？')) return

        try {
          await api(`api/runs/${runItem.id}`, { method: 'DELETE' })
          await refresh()

          if (result?.id === runItem.id) setResult(null)

          showToast('已删除', 'ok')
        } catch (cause) {
          showToast(cause.message, 'bad')
        }
      }, [refresh, result, showToast])

      const findings = result?.findings ?? []
      const detailIndex = detail ? findings.findIndex((item) => item.id === detail.id) : -1

      /**
       * 详情上下条
       * @param {number} step 步长
       */
      const stepDetail = (step) => {
        const next = findings[detailIndex + step]

        if (next) setDetail(next)
      }

      const countsForRail = {
        overview: null,
        findings: findings.length,
        facts: result?.sections?.length ?? null,
        history: allRuns.length,
        schedule: scheduleState.schedules.length,
        sources: sources.length,
        rules: ruleState.stats?.total ?? meta?.ruleStats?.total ?? meta?.totalRules ?? null,
      }
      const viewLabel = (VIEWS.find(([key]) => key === view) ?? [null, '总览'])[1]
      const railItem = (key, label, icon) => h(
        'button',
        {
          type: 'button',
          key,
          className: `db-nav-item db-rail-item ${view === key ? 'is-active' : ''}`,
          title: label,
          onClick: () => {
            setView(key)
            if (key === 'rules' && !ruleState.rules.length) loadRules(ruleState.type, ruleState.product)
            if (key === 'templates' && !templateState.templates.length) loadTemplates(templateState.format)
            if (key === 'schedule') loadSchedules(true)
          },
        },
        h('span', { className: 'db-nav-icon' }, h(Icon, { name: icon, size: 15 })),
        h('span', { className: 'db-nav-label' }, label),
        countsForRail[key] !== null ? h('i', { className: 'db-nav-badge' }, countsForRail[key]) : null,
      )

      return h(
        'div',
        { className: 'db-root' },
        h('style', null, CSS),

        h(
          'aside',
          { className: 'db-rail' },
          h(
            'div',
            { className: 'db-brand' },
            h('span', { className: 'db-brand-mark' }, h(Icon, { name: 'shield', size: 16 })),
            h(
              'div',
              { className: 'db-brand-text' },
              h('b', null, '数据库巡检'),
              h('span', null, meta ? `${meta.totalRules} 条规则 · 只读` : '只读巡检'),
            ),
          ),
          h('nav', { className: 'db-nav' }, VIEWS.map(([key, label, icon]) => railItem(key, label, icon))),
          h(
            'div',
            { className: 'db-rail-foot' },
            h(
              'button',
              {
                type: 'button',
                className: `db-nav-item db-rail-setting ${view === 'settings' ? 'is-active' : ''}`,
                title: '设置：关于我们 / 更新历史',
                onClick: () => {
                  setView('settings')
                  if (settingsTab === 'changelog' && !changelog.versions.length) loadChangelog()
                },
              },
              h('span', { className: 'db-nav-icon' }, h(Icon, { name: 'gear', size: 14 })),
              h('span', { className: 'db-nav-label' }, '设置'),
            ),
            h('span', { className: 'db-rail-ver' }, `v${meta?.version ?? '0.1.0'} · MIT`),
          ),
        ),

        h(
          'div',
          { className: 'db-main' },
          h(
            'header',
            { className: 'db-topbar' },
            h(
              'nav',
              { className: 'db-crumb', 'aria-label': '面包屑' },
              h('button', { type: 'button', className: 'db-crumb-link', onClick: () => setView('overview') }, '首页'),
              h('i', { className: 'db-crumb-sep' }, '/'),
              h('span', { className: 'db-crumb-current' }, viewLabel),
            ),
            h(
              'div',
              { className: 'db-topbar-actions' },
              h(
                'div',
                { className: 'db-picker' },
                h(
                  'button',
                  { type: 'button', className: 'db-picker-btn', onClick: () => setMenu(menu === 'source' ? null : 'source') },
                  activeSource
                    ? h('span', { className: `db-type db-type-${TYPE_TONE[activeSource.type] ?? 'mysql'}` }, typeIcon(activeSource.type), TYPE_LABEL[activeSource.type] ?? activeSource.type)
                    : h('span', { className: 'db-type db-type-none' }, '未选择'),
                  h('span', { className: 'db-picker-name' }, activeSource ? activeSource.name : '选择数据源'),
                  h(Icon, { name: 'down', size: 12 }),
                ),
                menu === 'source'
                  ? h(
                    'div',
                    { className: 'db-menu db-menu-source' },
                    sources.length ? h('div', { className: 'db-menu-label' }, '已配置') : null,
                    sources.map((source) => h(
                      'button',
                      {
                        type: 'button',
                        key: source.id,
                        className: source.id === activeId ? 'is-on' : '',
                        onClick: () => choose(source.id),
                      },
                      h('span', { className: `db-type db-type-${TYPE_TONE[source.type] ?? 'mysql'}` }, typeIcon(source.type), TYPE_LABEL[source.type] ?? source.type),
                      h('b', null, source.name),
                      h('em', null, source.type === 'sqlite' ? source.database || source.file : `${source.host}${source.port ? `:${source.port}` : ''}`),
                    )),
                    h('div', { className: 'db-menu-label' }, '演示实例'),
                    (meta?.demos ?? []).map((demo) => h(
                      'button',
                      { type: 'button', key: demo.id, onClick: () => choose(demo.id) },
                      h('span', { className: `db-type db-type-${TYPE_TONE[demo.type] ?? 'mysql'}` }, typeIcon(demo.type), TYPE_LABEL[demo.type] ?? demo.type),
                      h('b', null, demo.name),
                    )),
                    h('button', { type: 'button', className: 'db-menu-foot', onClick: () => { setMenu(null); setView('sources') } }, h(Icon, { name: 'sliders', size: 13 }), '管理数据源'),
                  )
                  : null,
              ),
              h('span', { className: 'db-vdiv' }),
              h(
                'button',
                {
                  type: 'button',
                  className: 'db-btn db-btn-primary',
                  onClick: () => {
                    if (busy && job) {
                      setJob({ ...job })
                      return
                    }

                    run()
                  },
                  disabled: !activeId || (busy && !job),
                },
                busy ? h('span', { className: 'db-spin' }) : h(Icon, { name: 'play', size: 13 }),
                busy ? '巡检中' : '开始巡检',
              ),
            ),
          ),

          h(
            'div',
            { className: 'db-body' },
            booting
              ? h('div', { className: 'db-booting' }, h('span', { className: 'db-spin db-spin-lg' }), '正在读取巡检数据…')
              : error && !result
                ? h(
                  Page,
                  null,
                  h(
                    Card,
                    null,
                    h(Empty, {
                      icon: 'alert',
                      title: '面板没能连上巡检服务',
                      desc: `${error}。确认插件已经启用，然后重试。`,
                      children: h('button', { type: 'button', className: 'db-btn db-btn-primary', onClick: () => window.location.reload() }, '重新加载'),
                    }),
                  ),
                )
                : view === 'overview'
                  ? result
                    ? h(Overview, {
                      result,
                      runs: allRuns,
                      onOpenFinding: openFinding,
                      onNav: (next, patch) => {
                        setView(next)
                        if (patch) setFilters((current) => ({ ...current, ...patch }))
                      },
                      onExport: exportAs,
                      onCopy: async (value) => showToast((await copyText(value)) ? '已复制' : '复制失败', 'ok'),
                    })
                    : h(
                      Page,
                      null,
                      h(
                        Card,
                        null,
                        h(Empty, {
                          icon: 'shield',
                          title: activeSource ? '这个数据源还没有巡检记录' : '先选一个数据源',
                          desc: activeSource
                            ? '跑一次只读巡检，几十秒就能拿到健康评分、风险清单和修复建议。'
                            : '添加数据库连接，或先用演示实例看看效果。',
                          children: [
                            activeSource
                              ? h('button', { key: 'run', type: 'button', className: 'db-btn db-btn-primary', onClick: () => run(), disabled: busy }, h(Icon, { name: 'play', size: 13 }), '立即巡检')
                              : null,
                            h('button', { key: 'sources', type: 'button', className: 'db-btn', onClick: () => setView('sources') }, h(Icon, { name: 'plus', size: 13 }), '管理数据源'),
                            h('button', { key: 'demo', type: 'button', className: 'db-btn', onClick: () => run('demo-mysql', true) }, '跑一遍演示'),
                          ],
                        }),
                      ),
                    )
                  : view === 'findings'
                    ? result
                      ? h(Findings, { findings, filters, onFilter: (patch) => setFilters((current) => ({ ...current, ...patch })), onOpen: openFinding })
                      : h(Page, null, h(Card, null, h(Empty, { icon: 'list', title: '还没有可看的问题清单', desc: '先跑一次巡检。' })))
                    : view === 'facts'
                      ? result
                        ? h(Facts, {
                          result,
                          expanded,
                          onToggle: (key) => setExpanded((current) => ({ ...current, [key]: current[key] === false })),
                        })
                        : h(Page, null, h(Card, null, h(Empty, { icon: 'table', title: '还没有采集明细', desc: '先跑一次巡检。' })))
                      : view === 'history'
                        ? h(History, { runs: allRuns, trendRuns: scopedRuns.length ? scopedRuns : allRuns, onOpen: openRun, onDelete: deleteRun })
                        : view === 'rules'
                          ? h(RulesView, {
                            type: ruleState.type,
                            product: ruleState.product,
                            families: meta?.families,
                            rules: ruleState.rules,
                            stats: ruleState.stats,
                            loading: ruleState.loading,
                            saving: ruleState.saving,
                            onType: loadRules,
                            onProduct: (product) => loadRules(ruleState.type, product),
                            onToggle: (rule, enabled) => patchRule(rule, { enabled }),
                            onSeverity: (rule, severity) => patchRule(rule, { severity }),
                            onReset: resetRuleConfig,
                          })
                          : view === 'templates'
                            ? h(TemplatesView, {
                              templates: templateState.templates,
                              variables: templateState.variables,
                              presets: templateState.presets,
                              preset: templateState.preset,
                              format: templateState.format,
                              loading: templateState.loading,
                              saving: templateState.saving,
                              onFormat: (format) => setTemplateState((current) => ({ ...current, format })),
                              onPreset: selectPresetBody,
                              onPreview: previewTemplatePreset,
                              onSave: saveTemplateBody,
                              onReset: resetTemplateBody,
                            })
                            : view === 'schedule'
                              ? h(ScheduleView, {
                                schedules: scheduleState.schedules,
                                sources,
                                runs: allRuns,
                                onAdd: () => {
                                  setScheduleEditing(null)
                                  setScheduleDialog(true)
                                },
                                onEdit: (schedule) => {
                                  setScheduleEditing(schedule)
                                  setScheduleDialog(true)
                                },
                                onGoSources: () => setView('sources'),
                                onToggle: toggleSchedule,
                                onRunNow: runScheduleNow,
                                onDelete: deleteSchedule,
                                onOpenRun: openRun,
                              })
                              : view === 'settings'
                                ? h(SettingsView, {
                                  meta,
                                  changelog,
                                  tab: settingsTab,
                                  onTab: setSettingsTab,
                                  onLoadChangelog: loadChangelog,
                                })
                                : h(Sources, {
                                  sources,
                                  demos: meta?.demos ?? [],
                                  drivers: meta?.drivers ?? {},
                                  onAdd: () => {
                                    setEditing(null)
                                    setDialog('source')
                                  },
                                  onEdit: (source) => {
                                    setEditing(source)
                                    setDialog('source')
                                  },
                                  onRun: (id) => run(id),
                                  onTest: testSource,
                                  onDelete: deleteSource,
                                  testing,
                                  testResults,
                                }),
          ),
        ),

        detail
          ? h(Drawer, {
            finding: detail,
            index: Math.max(0, detailIndex),
            total: findings.length,
            onClose: () => setDetail(null),
            onStep: stepDetail,
            onCopy: async (value) => showToast((await copyText(value)) ? 'SQL 已复制' : '复制失败', 'ok'),
          })
          : null,

        dialog === 'source'
          ? h(SourceDialog, {
            draft: editing ? { ...editing, password: '' } : sourceDraft('mysql'),
            editing: Boolean(editing),
            onClose: () => {
              setDialog(null)
              setEditing(null)
            },
            onSave: saveSource,
          })
          : null,

        scheduleDialog
          ? h(ScheduleDialog, {
            draft: scheduleEditing ? { ...scheduleEditing, at: scheduleEditing.at ? new Date(scheduleEditing.at - new Date(scheduleEditing.at).getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : '' } : {},
            editing: Boolean(scheduleEditing),
            sources,
            saving: scheduleState.saving,
            onClose: () => {
              setScheduleDialog(false)
              setScheduleEditing(null)
            },
            onSave: saveSchedule,
          })
          : null,

        job
          ? h(JobDialog, {
            job,
            onClose: () => {
              jobHidden.current = true
              setJob(null)
            },
            onRetry: job.status === 'failed' ? () => { setJob(null); run(job.sourceId || activeId) } : null,
            onCopy: async (value) => showToast((await copyText(value)) ? '日志已复制' : '复制失败', 'ok'),
          })
          : null,

        logRun
          ? h(JobDialog, {
            job: logRun,
            onClose: () => setLogRun(null),
            onRetry: logRun.sourceId ? () => { setLogRun(null); run(logRun.sourceId) } : null,
            onCopy: async (value) => showToast((await copyText(value)) ? '日志已复制' : '复制失败', 'ok'),
          })
          : null,

        templatePreview
          ? h(TemplatePreviewDialog, {
            preview: templatePreview,
            active: templateState.preset === templatePreview.preset,
            saving: templateState.saving,
            onClose: closeTemplatePreview,
            onRetry: () => previewTemplatePreset({ ...templatePreview, key: templatePreview.preset }),
            onUse: () => selectPresetBody(templatePreview.preset),
          })
          : null,

        report
          ? h(ReportDialog, {
            report,
            onClose: () => setReport(null),
            onDownload: () => saveBlob(report.html, report.filename, 'text/html;charset=utf-8'),
          })
          : null,

        toast
          ? h('div', { className: `db-toast db-toast-${toast.tone}` }, toast.tone === 'bad' ? h(Icon, { name: 'alert', size: 14 }) : h(Icon, { name: 'check', size: 14 }), toast.message)
          : null,

        menu ? h('div', { className: 'db-menu-mask', onClick: () => setMenu(null) }) : null,
      )
    }

    /**
     * 侧边栏入口
     * @returns {object} 图标
     */
    function SidebarIcon() {
      return h(Icon, { name: 'database', size: 18 })
    }

    const CSS = `
:where(.db-root) {
  --db-brand: #1890ff;
  --db-brand-hover: #40a9ff;
  --db-brand-active: #096dd9;
  --db-brand-600: #0f7ad8;
  --db-brand-50: #e6f7ff;
  --db-brand-100: #bae7ff;
  --db-page: #f0f2f5;
  --db-surface: #ffffff;
  --db-subtle: #fafafa;
  --db-hover: #f5f5f5;
  --db-hover-row: #e6f7ff;
  --db-line: #e8e8e8;
  --db-line-strong: #d9d9d9;
  --db-split: #f0f0f0;
  --db-text: rgba(0, 0, 0, .85);
  --db-text-2: rgba(0, 0, 0, .65);
  --db-text-3: rgba(0, 0, 0, .45);
  --db-text-4: rgba(0, 0, 0, .25);
  --db-danger: #ff4d4f;
  --db-danger-bg: #fff1f0;
  --db-warn: #faad14;
  --db-warn-bg: #fffbe6;
  --db-success: #52c41a;
  --db-success-bg: #f6ffed;
  --db-radius: 2px;
  --db-hue-blue: #1890ff;
  --db-hue-rose: #ff4d4f;
  --db-hue-amber: #faad14;
  --db-hue-green: #52c41a;
  --db-hue-violet: #722ed1;
  --db-hue-indigo: #2f54eb;
  --db-hue-sky: #13c2c2;
  --db-tone-high: #ff4d4f;
  --db-tone-high-bg: #fff1f0;
  --db-tone-medium: #d48806;
  --db-tone-medium-bg: #fffbe6;
  --db-tone-low: #0f7ad8;
  --db-tone-low-bg: #e6f7ff;
  --db-tone-info: rgba(0, 0, 0, .65);
  --db-tone-info-bg: #fafafa;
  --db-tone-ok: #389e0d;
  --db-tone-ok-bg: #f6ffed;
  --db-shadow-float: 0 6px 16px rgba(0, 0, 0, .08), 0 3px 6px -4px rgba(0, 0, 0, .12);
  position: relative;
  display: flex;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--db-page);
  color: var(--db-text);
  font-size: 13px;
  line-height: 1.5715;
  font-family: inherit;
  text-align: left;
  -webkit-font-smoothing: antialiased;
}
:where(.db-root) *,
:where(.db-root) *::before,
:where(.db-root) *::after { box-sizing: border-box; }
:root[data-db-dark="1"] :where(.db-root) {
  --db-page: #15171c;
  --db-surface: #1d2027;
  --db-subtle: #22262e;
  --db-hover: #262a33;
  --db-hover-row: #1b2f42;
  --db-line: #2f343e;
  --db-line-strong: #3c424e;
  --db-split: #272b34;
  --db-text: rgba(255, 255, 255, .88);
  --db-text-2: rgba(255, 255, 255, .65);
  --db-text-3: rgba(255, 255, 255, .45);
  --db-text-4: rgba(255, 255, 255, .25);
  --db-brand: #3c9eff;
  --db-brand-hover: #63b2ff;
  --db-brand-active: #1890ff;
  --db-brand-600: #3c9eff;
  --db-brand-50: #18293a;
  --db-brand-100: #1f3a52;
  --db-danger: #ff6b6c;
  --db-danger-bg: #32201f;
  --db-warn: #e2b04a;
  --db-warn-bg: #2e2818;
  --db-success: #6fce4a;
  --db-success-bg: #1f2d1a;
  --db-tone-high: #ff7a7b;
  --db-tone-high-bg: #33211f;
  --db-tone-medium: #e5b757;
  --db-tone-medium-bg: #302918;
  --db-tone-low: #5cb0ff;
  --db-tone-low-bg: #18293a;
  --db-tone-info: rgba(255, 255, 255, .65);
  --db-tone-info-bg: #24272f;
  --db-tone-ok: #7ed957;
  --db-tone-ok-bg: #1f2d1a;
  --db-shadow-float: 0 8px 24px rgba(0, 0, 0, .5);
}

/* ---------- 骨架：左栏 200 + 顶栏 56 ---------- */
.db-rail {
  width: 200px;
  flex: none;
  display: flex;
  flex-direction: column;
  background: var(--db-surface);
  border-right: 1px solid var(--db-line);
}
.db-brand {
  height: 56px;
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 16px;
  border-bottom: 1px solid var(--db-split);
}
.db-brand-mark {
  width: 28px;
  height: 28px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: var(--db-radius);
  background: var(--db-brand);
  color: #fff;
}
.db-brand-text { min-width: 0; display: flex; flex-direction: column; }
.db-brand-text b { font-size: 14px; font-weight: 600; letter-spacing: .2px; color: var(--db-text); }
.db-brand-text span { font-size: 11px; color: var(--db-text-3); line-height: 1.4; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.db-nav { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 8px 0; display: flex; flex-direction: column; gap: 2px; }
.db-nav::-webkit-scrollbar { width: 6px; }
.db-nav::-webkit-scrollbar-thumb { background: var(--db-line-strong); border-radius: 3px; }
.db-nav-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 34px;
  padding: 0 16px 0 24px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--db-text-2);
  font-size: 13px;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: background .15s ease, color .15s ease;
}
.db-nav-item:hover { background: var(--db-hover); color: var(--db-text); }
.db-nav-item.is-active { background: var(--db-brand-50); color: var(--db-brand-active); font-weight: 500; }
.db-nav-item.is-active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--db-brand);
}
.db-nav-icon { display: inline-flex; flex: none; opacity: .9; }
.db-nav-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-nav-badge {
  flex: none;
  min-width: 20px;
  height: 18px;
  padding: 0 6px;
  border-radius: 9px;
  background: var(--db-page);
  color: var(--db-text-3);
  font-size: 11px;
  font-style: normal;
  line-height: 18px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.db-nav-item.is-active .db-nav-badge { background: #fff; color: var(--db-brand-active); }
:root[data-db-dark="1"] .db-nav-item.is-active .db-nav-badge { background: var(--db-surface); }
.db-rail-foot {
  flex: none;
  border-top: 1px solid var(--db-split);
  padding: 6px 0 10px;
  display: flex;
  flex-direction: column;
}
.db-rail-setting { padding-left: 24px; }
.db-rail-ver { padding: 2px 24px 0; font-size: 11px; color: var(--db-text-4); font-variant-numeric: tabular-nums; }

.db-main { flex: 1 1 auto; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
.db-topbar {
  height: 56px;
  flex: none;
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 0 24px;
  background: var(--db-surface);
  border-bottom: 1px solid var(--db-line);
  box-shadow: 0 1px 2px rgba(0, 0, 0, .03);
  z-index: 5;
}
.db-crumb { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 13px; }
.db-crumb-link {
  border: 0;
  padding: 0;
  background: none;
  color: var(--db-text-3);
  font: inherit;
  cursor: pointer;
}
.db-crumb-link:hover { color: var(--db-brand); }
.db-crumb-sep { color: var(--db-text-4); font-style: normal; }
.db-crumb-current { color: var(--db-text); font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.db-topbar-actions { margin-left: auto; display: flex; align-items: center; gap: 12px; }
.db-vdiv { width: 1px; height: 18px; background: var(--db-line); }
.db-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 16px 24px 24px; }
.db-body::-webkit-scrollbar { width: 8px; height: 8px; }
.db-body::-webkit-scrollbar-thumb { background: var(--db-line-strong); border-radius: 4px; }
.db-body::-webkit-scrollbar-track { background: transparent; }
.db-page { display: flex; flex-direction: column; gap: 16px; min-width: 0; width: 100%; }
.db-booting { display: flex; align-items: center; justify-content: center; gap: 10px; min-height: 220px; color: var(--db-text-3); font-size: 13px; }

/* ---------- 指标卡 ---------- */
.db-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(184px, 1fr)); gap: 16px; }
.db-stat {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-height: 92px;
  padding: 14px 16px 12px;
  background: var(--db-surface);
  border: 1px solid var(--db-line);
  border-radius: var(--db-radius);
  text-align: left;
  font-family: inherit;
  color: inherit;
  transition: border-color .15s ease;
}
.db-stat.is-click { cursor: pointer; }
.db-stat.is-click:hover { border-color: var(--db-brand); }
.db-stat.is-click:focus-visible { outline: 2px solid var(--db-brand-100); outline-offset: 1px; }
.db-stat-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.db-stat-label { font-size: 12px; color: var(--db-text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.db-stat-icon {
  width: 26px;
  height: 26px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: var(--db-radius);
  color: var(--db-chip);
  background: color-mix(in srgb, var(--db-chip) 13%, transparent);
}
.db-stat-value {
  font-size: 26px;
  font-weight: 600;
  line-height: 1.2;
  color: var(--db-text);
  font-variant-numeric: tabular-nums;
  letter-spacing: -.4px;
}
.db-stat-foot { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--db-text-3); min-height: 20px; flex-wrap: wrap; }

/* ---------- 卡片 ---------- */
.db-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: var(--db-surface);
  border: 1px solid var(--db-line);
  border-radius: var(--db-radius);
}
.db-card-head {
  min-height: 48px;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 16px;
  border-bottom: 1px solid var(--db-split);
}
.db-card-heading { display: flex; align-items: baseline; gap: 8px; min-width: 0; flex: 1 1 auto; }
.db-card-heading h3 { margin: 0; font-size: 14px; font-weight: 500; color: var(--db-text); white-space: nowrap; }
.db-card-sub { font-size: 12px; color: var(--db-text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.db-card-extra { flex: none; display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--db-text-3); }
.db-card-body { padding: 16px; min-width: 0; }
.db-card-body.is-flush { padding: 0; }

.db-grid-hero { display: grid; grid-template-columns: minmax(248px, .8fr) minmax(320px, 1.1fr) minmax(300px, 1fr); gap: 16px; align-items: stretch; }
.db-grid-2 { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px; align-items: stretch; }

/* ---------- 查询卡 ---------- */
.db-filters { background: var(--db-surface); border: 1px solid var(--db-line); border-radius: var(--db-radius); padding: 10px 16px 0; }
.db-filters-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px 24px; }
.db-filters .db-field { flex-direction: row; align-items: center; gap: 8px; min-width: 0; }
.db-filters .db-field-label { flex: none; width: 74px; text-align: right; font-size: 13px; color: var(--db-text-2); white-space: nowrap; }
.db-filters .db-field > input,
.db-filters .db-field > select,
.db-filters .db-field > .db-search { flex: 1 1 auto; min-width: 0; }
.db-filters .db-field > .db-tpl-presets { flex: 1 1 auto; min-width: 0; width: 100%; }
.db-filters .db-field-wide { grid-column: span 2; }
.db-filters .db-field-full { grid-column: 1 / -1; flex-direction: column; align-items: stretch; gap: 6px; }
.db-filters .db-field-full .db-field-label { width: auto; text-align: left; }
.db-filters-foot {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 10px -16px 0;
  padding: 8px 16px;
  border-top: 1px solid var(--db-split);
}
.db-filters-btns { display: flex; align-items: center; gap: 8px; flex: none; }
.db-filters-hint { font-size: 12px; color: var(--db-text-3); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.db-field-label { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--db-text-2); }
.db-field-label em { color: var(--db-danger); font-style: normal; }
.db-field-grow { flex: 1 1 auto; min-width: 0; }
.db-field-port { flex: 0 0 108px; }
.db-row { display: flex; gap: 12px; align-items: flex-end; }
.db-search {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--db-line-strong);
  border-radius: var(--db-radius);
  background: var(--db-surface);
  color: var(--db-text-3);
  transition: border-color .15s ease;
}
.db-search:focus-within { border-color: var(--db-brand); }
.db-search input { flex: 1 1 auto; min-width: 0; height: 100%; border: 0; outline: 0; background: transparent; color: var(--db-text); font: inherit; font-size: 13px; }
.db-search input::placeholder { color: var(--db-text-4); }

/* ---------- 表单控件 ---------- */
.db-root input[type="text"],
.db-root input[type="password"],
.db-root input[type="number"],
.db-root input[type="time"],
.db-root input[type="datetime-local"],
.db-root input:not([type]),
.db-root select,
.db-root textarea {
  width: 100%;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--db-line-strong);
  border-radius: var(--db-radius);
  background: var(--db-surface);
  color: var(--db-text);
  font: inherit;
  font-size: 13px;
  outline: 0;
  transition: border-color .15s ease;
}
.db-root select { padding-right: 26px; appearance: none; background-image: linear-gradient(45deg, transparent 50%, var(--db-text-3) 50%), linear-gradient(135deg, var(--db-text-3) 50%, transparent 50%); background-position: calc(100% - 14px) 14px, calc(100% - 9px) 14px; background-size: 5px 5px, 5px 5px; background-repeat: no-repeat; }
.db-root input:focus, .db-root select:focus, .db-root textarea:focus { border-color: var(--db-brand); }
.db-root input::placeholder, .db-root textarea::placeholder { color: var(--db-text-4); }
.db-root input:disabled, .db-root select:disabled, .db-root textarea:disabled { background: var(--db-subtle); color: var(--db-text-4); cursor: not-allowed; }
.db-check { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; color: var(--db-text-2); cursor: pointer; padding-top: 4px; }
.db-check input { width: 14px; height: 14px; accent-color: var(--db-brand); }
.db-tip { margin: 0; font-size: 12px; line-height: 1.7; color: var(--db-text-3); }
.db-tip-inline { display: flex; align-items: flex-start; gap: 6px; }
.db-warn-inline { margin: 8px 0 0; padding: 8px 12px; border-radius: var(--db-radius); background: var(--db-warn-bg); color: var(--db-tone-medium); font-size: 12px; }
.db-muted { color: var(--db-text-3); }
.db-pad { padding: 4px 0; }
.db-up { color: var(--db-success); font-size: 12px; }
.db-down { color: var(--db-danger); font-size: 12px; }
.db-num { font-variant-numeric: tabular-nums; color: var(--db-text-2); }
.db-num-strong { font-variant-numeric: tabular-nums; font-weight: 600; }
.db-code { display: inline-block; max-width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; color: var(--db-text-2); background: var(--db-subtle); border: 1px solid var(--db-split); border-radius: var(--db-radius); padding: 1px 6px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: middle; }
.db-sep { width: 1px; height: 12px; background: var(--db-line); display: inline-block; }
.db-spacer { flex: 1 1 auto; }
.db-ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.db-actions { display: inline-flex; align-items: center; gap: 8px; justify-content: flex-end; }
.db-cell-stack { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.db-cell-title { display: flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 500; color: var(--db-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-cell-sub { display: block; min-width: 0; font-size: 12px; color: var(--db-text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-cell-inline { display: inline-flex; align-items: center; gap: 6px; min-width: 0; max-width: 100%; }
.db-cell-inline .db-type { flex: none; }
.db-cell-inline .db-ellipsis { max-width: 132px; }

/* ---------- 按钮 ---------- */
.db-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--db-line-strong);
  border-radius: var(--db-radius);
  background: var(--db-surface);
  color: var(--db-text);
  font: inherit;
  font-size: 13px;
  white-space: nowrap;
  cursor: pointer;
  transition: color .15s ease, border-color .15s ease, background .15s ease;
}
.db-btn:hover { color: var(--db-brand); border-color: var(--db-brand); }
.db-btn:disabled { color: var(--db-text-4); border-color: var(--db-line); background: var(--db-subtle); cursor: not-allowed; }
.db-btn-primary { background: var(--db-brand); border-color: var(--db-brand); color: #fff; }
.db-btn-primary:hover { background: var(--db-brand-hover); border-color: var(--db-brand-hover); color: #fff; }
.db-btn-primary:active { background: var(--db-brand-active); border-color: var(--db-brand-active); }
.db-btn-primary:disabled { background: var(--db-brand-100); border-color: var(--db-brand-100); color: #fff; opacity: .7; }
.db-btn-sm { height: 28px; padding: 0 10px; font-size: 12px; }
.db-btn-xs { height: 26px; padding: 0 8px; font-size: 12px; }
.db-btn-ghost { border-color: transparent; background: transparent; }
.db-icon-btn {
  width: 30px;
  height: 30px;
  flex: none;
  display: inline-grid;
  place-items: center;
  border: 1px solid transparent;
  border-radius: var(--db-radius);
  background: transparent;
  color: var(--db-text-3);
  cursor: pointer;
}
.db-icon-btn:hover { background: var(--db-hover); color: var(--db-text); }
.db-link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--db-brand);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.db-link:hover { color: var(--db-brand-hover); }
.db-link:disabled { color: var(--db-text-4); cursor: not-allowed; }
.db-link.is-danger { color: var(--db-danger); }
.db-link.is-danger:hover { color: #ff7875; }

/* ---------- 工具条 / 页签 ---------- */
.db-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 44px;
  padding: 0 16px;
  background: var(--db-subtle);
  border-bottom: 1px solid var(--db-split);
}
.db-toolbar-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 auto; }
.db-toolbar-right { display: flex; align-items: center; gap: 8px; flex: none; }
.db-toolbar-title { font-size: 13px; font-weight: 500; color: var(--db-text); }
.db-toolbar-count { font-size: 12px; color: var(--db-text-3); white-space: nowrap; }
.db-tabs { display: flex; align-items: stretch; gap: 24px; height: 43px; overflow-x: auto; scrollbar-width: none; }
.db-tabs::-webkit-scrollbar { display: none; }
.db-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--db-text-2);
  font: inherit;
  font-size: 13px;
  white-space: nowrap;
  cursor: pointer;
}
.db-tab:hover { color: var(--db-brand); }
.db-tab.is-active { color: var(--db-brand); font-weight: 500; }
.db-tab.is-active::after { content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 2px; background: var(--db-brand); }
.db-tab-count {
  min-width: 18px;
  height: 17px;
  padding: 0 5px;
  border-radius: 9px;
  background: var(--db-page);
  color: var(--db-text-3);
  font-size: 11px;
  line-height: 17px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.db-tab.is-active .db-tab-count { background: var(--db-brand-50); color: var(--db-brand-active); }

/* ---------- 表格 ---------- */
.db-table-wrap { width: 100%; overflow-x: auto; }
.db-table-wrap::-webkit-scrollbar { height: 8px; }
.db-table-wrap::-webkit-scrollbar-thumb { background: var(--db-line-strong); border-radius: 4px; }
.db-table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 13px; }
.db-table th {
  height: 39px;
  padding: 0 12px;
  background: var(--db-subtle);
  border-bottom: 1px solid var(--db-line);
  color: var(--db-text-2);
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  white-space: nowrap;
}
.db-table td {
  height: 44px;
  padding: 7px 12px;
  border-bottom: 1px solid var(--db-split);
  color: var(--db-text);
  vertical-align: middle;
  overflow: hidden;
}
.db-table th + th, .db-table td + td { border-left: 1px solid var(--db-split); }
.db-table th:first-child, .db-table td:first-child { padding-left: 16px; }
.db-table th:last-child, .db-table td:last-child { padding-right: 16px; }
.db-table tbody tr:last-child td { border-bottom: 0; }
.db-table tbody tr:hover td { background: var(--db-hover-row); }
.db-table tr.is-click { cursor: pointer; }
.db-table .is-right { text-align: right; }

/* ---------- 分页 ---------- */
.db-pager {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 44px;
  padding: 6px 16px;
  border-top: 1px solid var(--db-split);
}
.db-pager-info { font-size: 12px; color: var(--db-text-3); }
.db-pager-info b { color: var(--db-text-2); font-weight: 500; font-variant-numeric: tabular-nums; }
.db-pager-right { margin-left: auto; display: flex; align-items: center; gap: 12px; }
.db-pager-size { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--db-text-3); }
.db-pager-size select { width: auto; height: 26px; padding: 0 22px 0 8px; font-size: 12px; background-position: calc(100% - 12px) 11px, calc(100% - 7px) 11px; }
.db-pager-pages { display: flex; align-items: center; gap: 4px; }
.db-pager-num {
  min-width: 26px;
  height: 26px;
  padding: 0 6px;
  display: inline-grid;
  place-items: center;
  border: 1px solid var(--db-line);
  border-radius: var(--db-radius);
  background: var(--db-surface);
  color: var(--db-text-2);
  font: inherit;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}
.db-pager-num:hover { border-color: var(--db-brand); color: var(--db-brand); }
.db-pager-num.is-active { background: var(--db-brand); border-color: var(--db-brand); color: #fff; }
.db-pager-num:disabled { color: var(--db-text-4); border-color: var(--db-line); cursor: not-allowed; }
.db-pager-num.is-gap { border-color: transparent; background: none; color: var(--db-text-4); cursor: default; }

/* ---------- 标签 / 状态 ---------- */
.db-tag {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 7px;
  border-radius: var(--db-radius);
  background: var(--db-tone-info-bg);
  color: var(--db-tone-info);
  font-size: 12px;
  line-height: 1;
  white-space: nowrap;
}
.db-pill { display: inline-flex; align-items: center; gap: 4px; height: 20px; padding: 0 6px; border-radius: var(--db-radius); background: var(--db-tone-info-bg); color: var(--db-tone-info); font-size: 11px; }
.db-tone-high { --tone: var(--db-tone-high); --tone-bg: var(--db-tone-high-bg); --tone-solid: #ff4d4f; color: var(--tone); }
.db-tone-medium { --tone: var(--db-tone-medium); --tone-bg: var(--db-tone-medium-bg); --tone-solid: #faad14; color: var(--tone); }
.db-tone-low { --tone: var(--db-tone-low); --tone-bg: var(--db-tone-low-bg); --tone-solid: #1890ff; color: var(--tone); }
.db-tone-info { --tone: var(--db-tone-info); --tone-bg: var(--db-tone-info-bg); --tone-solid: #bfbfbf; color: var(--tone); }
.db-tone-ok, .db-tone-healthy { --tone: var(--db-tone-ok); --tone-bg: var(--db-tone-ok-bg); --tone-solid: #52c41a; color: var(--tone); }
.db-tone-critical { --tone: var(--db-tone-high); --tone-bg: var(--db-tone-high-bg); --tone-solid: #ff4d4f; color: var(--tone); }
.db-tone-custom { --tone: var(--db-brand-600); --tone-bg: var(--db-brand-50); --tone-solid: var(--db-brand); color: var(--tone); }
.db-tag.db-tone-high, .db-tag.db-tone-medium, .db-tag.db-tone-low, .db-tag.db-tone-info,
.db-tag.db-tone-ok, .db-tag.db-tone-healthy, .db-tag.db-tone-critical, .db-tag.db-tone-custom { background: var(--tone-bg); color: var(--tone); }
.db-pill.db-tone-high, .db-pill.db-tone-medium, .db-pill.db-tone-low, .db-pill.db-tone-info,
.db-pill.db-tone-ok, .db-pill.db-tone-healthy, .db-pill.db-tone-critical { background: var(--tone-bg); color: var(--tone); }
.db-status { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--db-text-2); }
.db-status-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--db-text-4); flex: none; }
.db-dot-ok { background: #52c41a; }
.db-dot-warn { background: #faad14; }
.db-dot-bad { background: #ff4d4f; }
.db-dot { width: 6px; height: 6px; border-radius: 50%; display: inline-block; background: var(--tone-solid, var(--db-text-4)); }
.db-sev-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--tone-solid, var(--db-text-4)); }
.db-demo-chip { display: inline-flex; align-items: center; height: 18px; padding: 0 5px; border-radius: var(--db-radius); background: var(--db-page); color: var(--db-text-3); font-size: 11px; font-style: normal; }
.db-chip-schedule { background: var(--db-warn-bg); color: var(--db-tone-medium); }

/* ---------- 评分环 / 维度 / 风险 ---------- */
.db-score-card .db-card-body { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 20px 16px 16px; }
.db-score-name { max-width: 100%; font-size: 13px; color: var(--db-text-2); display: flex; align-items: center; gap: 6px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-demo-note { font-size: 11px; color: var(--db-tone-medium); background: var(--db-warn-bg); padding: 0 5px; border-radius: var(--db-radius); }
.db-ring { display: flex; flex-direction: column; align-items: center; gap: 8px; --db-grade: var(--db-brand); }
.db-grade-healthy { --db-grade: #52c41a; }
.db-grade-low { --db-grade: #1890ff; }
.db-grade-medium { --db-grade: #faad14; }
.db-grade-high, .db-grade-critical { --db-grade: #ff4d4f; }
.db-ring-dial { position: relative; width: 136px; height: 136px; }
.db-ring-dial svg { display: block; }
.db-ring-center { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; }
.db-ring-center b { font-size: 36px; font-weight: 500; line-height: 1; color: var(--db-text); font-variant-numeric: tabular-nums; letter-spacing: -1px; }
.db-ring-center span { font-size: 12px; color: var(--db-text-3); }
.db-ring-foot em { font-style: normal; font-size: 12px; color: var(--db-text-2); padding: 1px 8px; border-radius: var(--db-radius); background: var(--db-page); }
.db-score-meta { display: flex; flex-direction: column; align-items: center; gap: 2px; font-size: 12px; color: var(--db-text-3); text-align: center; }

.db-dims { display: flex; flex-direction: column; gap: 12px; }
.db-dim { display: grid; grid-template-columns: 44px minmax(0, 1fr) 34px 82px; align-items: center; gap: 10px; }
.db-dim-name { font-size: 12px; color: var(--db-text-2); }
.db-dim-bar { height: 6px; border-radius: 3px; background: var(--db-page); overflow: hidden; }
.db-dim-bar i { display: block; height: 100%; border-radius: 3px; background: var(--tone-solid, var(--db-brand)); transition: width .6s ease; }
.db-dim-score { font-size: 12px; color: var(--db-text); text-align: right; font-variant-numeric: tabular-nums; }
.db-dim-counts { display: inline-flex; gap: 6px; justify-content: flex-end; font-size: 10.5px; white-space: nowrap; min-width: 0; }
.db-dim-counts em { font-style: normal; }
.db-c-high { color: var(--db-tone-high); }
.db-c-medium { color: var(--db-tone-medium); }
.db-weight-note { display: flex; flex-wrap: wrap; gap: 4px 12px; margin-top: 14px; padding-top: 12px; border-top: 1px dashed var(--db-line); font-size: 11px; color: var(--db-text-4); }

.db-risk-bar { display: flex; height: 8px; border-radius: 4px; overflow: hidden; background: var(--db-page); }
.db-risk-bar i { background: var(--tone-solid, var(--db-brand)); }
.db-risk-tiles { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-top: 14px; }
.db-risk-tile {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 8px 10px;
  border: 1px solid var(--db-line);
  border-radius: var(--db-radius);
  background: var(--db-surface);
  font: inherit;
  cursor: pointer;
  transition: border-color .15s ease;
}
.db-risk-tile:hover { border-color: var(--db-brand); }
.db-risk-tile i { width: 6px; height: 6px; border-radius: 50%; background: var(--tone-solid, var(--db-text-4)); }
.db-risk-tile b { font-size: 18px; font-weight: 600; line-height: 1.2; color: var(--db-text); font-variant-numeric: tabular-nums; }
.db-risk-tile span { font-size: 11px; color: var(--db-text-3); }
.db-risk-summary { margin: 14px 0 0; padding-top: 12px; border-top: 1px dashed var(--db-line); font-size: 12px; line-height: 1.7; color: var(--db-text-2); }

.db-top-list { display: flex; flex-direction: column; }
.db-top-row {
  display: grid;
  grid-template-columns: 8px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px 0;
  border: 0;
  border-bottom: 1px solid var(--db-split);
  background: none;
  text-align: left;
  font: inherit;
  cursor: pointer;
}
.db-top-row:last-child { border-bottom: 0; }
.db-top-row:hover .db-top-main b { color: var(--db-brand); }
.db-top-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.db-top-main b { font-size: 13px; font-weight: 500; color: var(--db-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-top-main em { font-size: 12px; font-style: normal; color: var(--db-text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-top-dim { font-size: 11px; color: var(--db-text-3); background: var(--db-page); padding: 1px 6px; border-radius: var(--db-radius); white-space: nowrap; }

.db-metrics { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px 16px; }
.db-metric { position: relative; display: flex; flex-direction: column; gap: 1px; min-width: 0; padding: 8px 10px; background: var(--db-subtle); border: 1px solid var(--db-split); border-radius: var(--db-radius); }
.db-metric-label { font-size: 11px; color: var(--db-text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.db-metric b { font-size: 15px; font-weight: 600; color: var(--db-text); font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-metric em { font-size: 11px; font-style: normal; color: var(--db-text-4); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-metric > i { position: absolute; top: 8px; right: 8px; width: 6px; height: 6px; border-radius: 50%; background: var(--tone-solid, var(--db-text-4)); }
.db-metric-foot { display: flex; align-items: center; gap: 16px; margin-top: 14px; padding-top: 12px; border-top: 1px dashed var(--db-line); font-size: 11px; color: var(--db-text-3); }
.db-metric-foot span { display: inline-flex; align-items: center; gap: 5px; }

.db-kv { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 24px; }
.db-kv-row { display: grid; grid-template-columns: 168px minmax(0, 1fr); align-items: baseline; gap: 8px; min-width: 0; }
.db-kv-row > span { font-size: 12px; color: var(--db-text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-kv-row > b { font-size: 13px; font-weight: 400; color: var(--db-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-export-actions { display: flex; flex-wrap: wrap; gap: 8px; }

/* ---------- 采集明细 ---------- */
.db-warn-card .db-card-body ul { margin: 0; padding-left: 18px; color: var(--db-text-2); font-size: 12px; line-height: 1.9; }
.db-chapter { overflow: hidden; }
.db-chapter-head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 44px;
  padding: 0 16px;
  border: 0;
  background: none;
  color: var(--db-text-3);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.db-chapter-head:hover { background: var(--db-subtle); }
.db-chapter-head h3 { margin: 0; flex: 1 1 auto; font-size: 13px; font-weight: 500; color: var(--db-text); }
.db-chapter-head .db-muted { font-size: 12px; }
.db-chapter-body { padding: 12px 16px 16px; border-top: 1px solid var(--db-split); }
.db-chapter-body.is-flush { padding: 0; border-top: 1px solid var(--db-split); }

/* ---------- 趋势 ---------- */
.db-trend { display: flex; flex-direction: column; gap: 8px; }
.db-trend svg { display: block; width: 100%; height: 158px; }
.db-trend circle { fill: var(--tone-solid, var(--db-brand)); stroke: var(--db-surface); stroke-width: 1; }
.db-trend-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11px; color: var(--db-text-4); }
.db-trend-empty { display: grid; place-items: center; min-height: 120px; color: var(--db-text-3); font-size: 12px; background: var(--db-subtle); border-radius: var(--db-radius); }

/* ---------- 空状态 ---------- */
.db-empty { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 48px 24px; text-align: center; }
.db-empty-icon { width: 48px; height: 48px; display: grid; place-items: center; border: 1px dashed var(--db-line-strong); border-radius: var(--db-radius); color: var(--db-text-4); }
.db-empty h3 { margin: 4px 0 0; font-size: 14px; font-weight: 500; color: var(--db-text-2); }
.db-empty p { margin: 0; max-width: 420px; font-size: 12px; line-height: 1.7; color: var(--db-text-3); }
.db-empty-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 8px; }

/* ---------- 数据源类型徽标 ---------- */
.db-type {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px 0 4px;
  border: 1px solid var(--db-line);
  border-radius: var(--db-radius);
  background: var(--db-subtle);
  color: var(--db-text-2);
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
  max-width: 100%;
}
.db-type-none { padding: 0 8px; color: var(--db-text-4); }
.db-icon { display: inline-flex; width: 16px; height: 16px; flex: none; }
.db-icon svg { width: 16px; height: 16px; display: block; border-radius: 3px; }

/* ---------- 数据源页 ---------- */
.db-demo-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(232px, 1fr)); gap: 12px; }
.db-demo {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 12px;
  border: 1px solid var(--db-line);
  border-radius: var(--db-radius);
  background: var(--db-surface);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color .15s ease, background .15s ease;
}
.db-demo:hover { border-color: var(--db-brand); background: var(--db-brand-50); }
.db-demo b { font-size: 13px; font-weight: 500; color: var(--db-text); }
.db-demo em { font-size: 11px; font-style: normal; color: var(--db-text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.db-demo-go { display: inline-flex; align-items: center; gap: 3px; margin-top: 2px; font-size: 11px; color: var(--db-brand); }
.db-demo-more { display: flex; justify-content: center; margin-top: 12px; }
.db-test-list { display: flex; flex-direction: column; gap: 8px; }
.db-test-result { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: var(--db-radius); font-size: 12px; border: 1px solid transparent; }
.db-test-result.is-ok { background: var(--db-success-bg); color: var(--db-tone-ok); border-color: color-mix(in srgb, var(--db-success) 30%, transparent); }
.db-test-result.is-bad { background: var(--db-danger-bg); color: var(--db-tone-high); border-color: color-mix(in srgb, var(--db-danger) 30%, transparent); }
.db-test-result b { font-weight: 500; }
.db-test-result span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-driver-strip { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; margin-top: 16px; padding-top: 12px; border-top: 1px dashed var(--db-line); font-size: 11px; color: var(--db-text-3); }
.db-driver-strip i { display: inline-flex; align-items: center; gap: 4px; font-style: normal; }
.db-driver-strip i::before { content: ''; width: 5px; height: 5px; border-radius: 50%; background: var(--db-text-4); }
.db-driver-strip i.is-ok::before { background: #52c41a; }
.db-driver-strip i.is-bad::before { background: #ff4d4f; }
.db-driver-strip em { flex-basis: 100%; font-style: normal; color: var(--db-text-4); }
.db-search-empty { margin: 0; font-size: 12px; color: var(--db-text-3); }

/* ---------- 定时巡检 ---------- */
.db-sched-row.is-off .db-cell-title { color: var(--db-text-3); }
.db-sched-live { display: inline-flex; align-items: center; height: 18px; padding: 0 5px; border-radius: var(--db-radius); background: var(--db-brand-50); color: var(--db-brand-active); font-size: 11px; font-style: normal; }
.db-sched-error { font-size: 11px; color: var(--db-tone-high); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-sched-next { font-size: 12px; color: var(--db-text-2); }
.db-sched-next.is-running { color: var(--db-brand); }
.db-switch {
  position: relative;
  width: 32px;
  height: 18px;
  flex: none;
  padding: 0;
  border: 0;
  border-radius: 9px;
  background: var(--db-line-strong);
  cursor: pointer;
  transition: background .15s ease;
}
.db-switch i { position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: #fff; transition: transform .15s ease; box-shadow: 0 1px 2px rgba(0, 0, 0, .2); }
.db-switch.is-on { background: var(--db-brand); }
.db-switch.is-on i { transform: translateX(14px); }
.db-switch:disabled { opacity: .45; cursor: not-allowed; }

/* ---------- 弹窗 ---------- */
.db-mask {
  position: absolute;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, .45);
  animation: db-fade .18s ease;
}
.db-dialog {
  width: min(560px, 100%);
  max-height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--db-surface);
  border-radius: var(--db-radius);
  box-shadow: var(--db-shadow-float);
  overflow: hidden;
  animation: db-rise .2s ease;
}
.db-dialog-head { display: flex; align-items: flex-start; gap: 12px; padding: 16px 20px 12px; border-bottom: 1px solid var(--db-split); }
.db-dialog-head h3 { margin: 0; font-size: 15px; font-weight: 500; color: var(--db-text); }
.db-report-title { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.db-report-title span { font-size: 12px; color: var(--db-text-3); }
.db-dialog-body { padding: 16px 20px; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; }
.db-dialog-foot { display: flex; align-items: center; gap: 8px; padding: 12px 20px; border-top: 1px solid var(--db-split); background: var(--db-subtle); }
.db-seg { display: inline-flex; border: 1px solid var(--db-line-strong); border-radius: var(--db-radius); overflow: hidden; }
.db-seg button { height: 30px; padding: 0 14px; border: 0; border-left: 1px solid var(--db-line-strong); background: var(--db-surface); color: var(--db-text-2); font: inherit; font-size: 12px; cursor: pointer; }
.db-seg button:first-child { border-left: 0; }
.db-seg button:hover { color: var(--db-brand); }
.db-seg button.is-active { background: var(--db-brand); color: #fff; }
.db-seg-block { display: flex; width: 100%; }
.db-seg-block button { flex: 1 1 0; }
.db-weekdays { display: flex; gap: 6px; }
.db-weekdays button {
  width: 34px;
  height: 30px;
  border: 1px solid var(--db-line-strong);
  border-radius: var(--db-radius);
  background: var(--db-surface);
  color: var(--db-text-2);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.db-weekdays button.is-on { background: var(--db-brand); border-color: var(--db-brand); color: #fff; }
.db-select { position: relative; display: inline-flex; align-items: center; width: 100%; }
.db-select select { height: 28px; padding-right: 24px; font-size: 12px; }
.db-select svg { position: absolute; right: 8px; pointer-events: none; color: var(--db-text-3); }

/* ---------- 进度 / 日志 ---------- */
.db-dialog-job { width: min(640px, 100%); }
.db-job-head { display: flex; align-items: flex-start; gap: 12px; padding: 16px 20px 12px; }
.db-job-mark { width: 32px; height: 32px; flex: none; display: grid; place-items: center; border-radius: 50%; background: var(--db-page); color: var(--db-text-2); }
.db-job-mark.is-ok { background: var(--db-success-bg); color: var(--db-tone-ok); }
.db-job-mark.is-bad { background: var(--db-danger-bg); color: var(--db-tone-high); }
.db-job-title { flex: 1 1 auto; min-width: 0; }
.db-job-title h3 { margin: 0; font-size: 15px; font-weight: 500; }
.db-job-title p { margin: 2px 0 0; font-size: 12px; color: var(--db-text-3); }
.db-job-bar { height: 4px; margin: 0 20px; border-radius: 2px; background: var(--db-page); overflow: hidden; }
.db-job-bar i { display: block; height: 100%; background: var(--db-brand); transition: width .4s ease; }
.db-job-bar i.is-bad { background: var(--db-danger); }
.db-job-meta { display: flex; flex-wrap: wrap; gap: 4px 16px; padding: 8px 20px 10px; font-size: 11px; color: var(--db-text-3); font-variant-numeric: tabular-nums; }
.db-job-steps { display: flex; flex-wrap: wrap; gap: 6px 14px; margin: 0; padding: 0 20px 10px; list-style: none; font-size: 12px; }
.db-job-steps li { display: inline-flex; align-items: center; gap: 6px; color: var(--db-text-2); }
.db-job-steps li em { font-style: normal; color: var(--db-text-4); font-variant-numeric: tabular-nums; }
.db-step-dot { width: 16px; height: 16px; display: grid; place-items: center; border-radius: 50%; background: var(--db-page); color: var(--db-text-3); }
.db-job-steps li.is-done .db-step-dot { background: var(--db-success-bg); color: var(--db-tone-ok); }
.db-job-steps li.is-failed .db-step-dot { background: var(--db-danger-bg); color: var(--db-tone-high); }
.db-job-steps li.is-running .db-step-dot i { width: 6px; height: 6px; border-radius: 50%; background: var(--db-brand); animation: db-pulse 1s ease infinite; }
.db-job-logs { height: 200px; margin: 0 20px; padding: 8px 10px; overflow-y: auto; border: 1px solid var(--db-split); border-radius: var(--db-radius); background: var(--db-subtle); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; line-height: 1.8; }
.db-log { display: flex; gap: 8px; align-items: baseline; color: var(--db-text-2); }
.db-log time { flex: none; color: var(--db-text-4); }
.db-log span { min-width: 0; word-break: break-word; }
.db-log em { font-style: normal; color: var(--db-text-4); }
.db-log-error span { color: var(--db-tone-high); }
.db-log-warn span { color: var(--db-tone-medium); }
.db-job-empty { margin: 0; color: var(--db-text-4); }
.db-dialog-job .db-dialog-foot { margin-top: 12px; }
.db-dialog-report { width: min(1040px, 100%); height: min(88%, 100%); }
.db-report-actions { display: flex; align-items: center; gap: 8px; flex: none; }
.db-report-frame { flex: 1 1 auto; width: 100%; min-height: 320px; border: 0; background: #fff; }
.db-dialog-template-preview { height: min(92%, 100%); }
.db-template-preview-body { flex: 1 1 auto; min-height: 0; display: flex; padding: 0; }
.db-template-preview-body .db-report-frame { min-height: 0; }
.db-template-preview-error { flex: 1 1 auto; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 32px; color: var(--db-text-2); text-align: center; }
.db-template-preview-error svg { color: var(--db-tone-high); }
.db-template-preview-error p { margin: 0; font-size: 12px; color: var(--db-text-3); max-width: 420px; }

/* ---------- 风险详情抽屉 ---------- */
.db-drawer-mask { position: absolute; inset: 0; z-index: 55; display: flex; justify-content: flex-end; background: rgba(0, 0, 0, .35); animation: db-fade .18s ease; }
.db-drawer {
  width: min(520px, 100%);
  display: flex;
  flex-direction: column;
  background: var(--db-surface);
  box-shadow: -4px 0 16px rgba(0, 0, 0, .1);
  animation: db-slide .22s ease;
}
.db-drawer-head { display: flex; align-items: flex-start; gap: 12px; padding: 16px 20px; border-bottom: 1px solid var(--db-split); }
.db-drawer-head > div:first-child { flex: 1 1 auto; min-width: 0; }
.db-drawer-tags { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--db-text-3); }
.db-drawer-head h3 { margin: 6px 0 4px; font-size: 15px; font-weight: 500; line-height: 1.5; }
.db-drawer-head code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; color: var(--db-text-4); }
.db-drawer-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 4px 20px 16px; display: flex; flex-direction: column; gap: 14px; }
.db-drawer-body section { display: flex; flex-direction: column; gap: 6px; }
.db-drawer-body h4 { margin: 0; font-size: 12px; font-weight: 500; color: var(--db-text-2); }
.db-drawer-body p { margin: 0; font-size: 13px; line-height: 1.8; color: var(--db-text); }
.db-evidence, .db-sql {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--db-split);
  border-radius: var(--db-radius);
  background: var(--db-subtle);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.8;
  color: var(--db-text-2);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 240px;
  overflow: auto;
}
.db-code-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.db-drawer-foot { display: flex; align-items: center; gap: 8px; padding: 10px 20px; border-top: 1px solid var(--db-split); background: var(--db-subtle); font-size: 12px; color: var(--db-text-3); }
.db-drawer-foot > div { margin-left: auto; display: flex; gap: 8px; }

/* ---------- 规则库 ---------- */
.db-rule-table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 13px; }
.db-rule-table col.c-switch { width: 86px; }
.db-rule-table col.c-id { width: 152px; }
.db-rule-table col.c-dim { width: 84px; }
.db-rule-table col.c-sev { width: 84px; }
.db-rule-table col.c-override { width: 168px; }
.db-rule-table th { height: 36px; padding: 0 12px; background: var(--db-subtle); border-bottom: 1px solid var(--db-line); color: var(--db-text-2); font-size: 12px; font-weight: 500; text-align: left; white-space: nowrap; }
.db-rule-table th + th, .db-rule-table td + td { border-left: 1px solid var(--db-split); }
.db-rule-table tbody tr:first-child td { border-top: 0; }
.db-rule-table td { height: 44px; padding: 6px 12px; border-bottom: 1px solid var(--db-split); vertical-align: middle; }
.db-rule-table tbody tr:hover td { background: var(--db-hover-row); }
.db-rule-table .db-rule-name { font-size: 13px; font-weight: 400; color: var(--db-text); }
.db-rule-row.is-off .db-rule-name { color: var(--db-text-3); }
.db-rule-row.is-skip { opacity: .55; }
.db-rule-flags { display: inline-flex; gap: 6px; margin-left: 8px; vertical-align: 1px; }
.db-rule-flags em { font-style: normal; font-size: 11px; padding: 0 4px; border-radius: var(--db-radius); background: var(--db-warn-bg); color: var(--db-tone-medium); }
.db-rule-flags .db-rule-skip { background: var(--db-page); color: var(--db-text-3); }
.db-rule-filter { width: 100%; height: 26px; padding: 0 6px; font-size: 11px; }

/* ---------- 模板 ---------- */
.db-tpl-presets { display: grid; grid-template-columns: repeat(auto-fit, minmax(196px, 1fr)); gap: 10px; }
.db-tpl-preset {
  position: relative;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--db-line);
  border-radius: var(--db-radius);
  background: var(--db-surface);
  transition: border-color .15s ease;
}
.db-tpl-preset:hover { border-color: var(--db-brand); }
.db-tpl-preset.is-active { border-color: var(--db-brand); background: var(--db-brand-50); }
.db-tpl-preset > em { position: absolute; top: -1px; right: 10px; padding: 0 6px; height: 18px; line-height: 18px; border-radius: 0 0 var(--db-radius) var(--db-radius); background: var(--db-brand); color: #fff; font-size: 10px; font-style: normal; }
.db-tpl-preset-select { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; padding: 10px 12px 6px; border: 0; background: none; font: inherit; text-align: left; cursor: pointer; }
.db-tpl-preset-dot { width: 8px; height: 8px; border-radius: 2px; }
.db-tpl-preset-select b { font-size: 13px; font-weight: 500; color: var(--db-text); }
.db-tpl-preset-select span { font-size: 11px; color: var(--db-text-3); }
.db-tpl-preset-actions { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 0 12px 8px; }
.db-tpl-preset-actions small { font-size: 11px; color: var(--db-brand-active); }
.db-tpl-preset-actions > span { font-size: 10px; color: var(--db-text-4); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-tpl-preset-preview { display: inline-flex; align-items: center; gap: 3px; padding: 0; border: 0; background: none; color: var(--db-brand); font: inherit; font-size: 11px; cursor: pointer; }
.db-tpl-tabs { display: flex; gap: 24px; height: 43px; }
.db-tpl-tab { position: relative; padding: 0; border: 0; background: none; color: var(--db-text-2); font: inherit; font-size: 13px; cursor: pointer; }
.db-tpl-tab.is-active { color: var(--db-brand); font-weight: 500; }
.db-tpl-tab.is-active::after { content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 2px; background: var(--db-brand); }
.db-tpl-editor { display: grid; grid-template-columns: minmax(0, 1fr) 260px; min-height: 320px; }
.db-tpl-area { height: 100%; min-height: 320px; padding: 12px 14px; border: 0; border-right: 1px solid var(--db-split); border-radius: 0; background: var(--db-surface); color: var(--db-text); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.8; resize: vertical; outline: 0; }
.db-tpl-vars { padding: 12px 14px; background: var(--db-subtle); display: flex; flex-direction: column; gap: 6px; overflow-y: auto; max-height: 520px; }
.db-tpl-vars b { font-size: 12px; font-weight: 500; color: var(--db-text-2); }
.db-tpl-vars p { margin: 0; font-size: 11px; line-height: 1.7; color: var(--db-text-4); }
.db-tpl-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.db-tpl-chips button { padding: 2px 6px; border: 1px solid var(--db-line); border-radius: var(--db-radius); background: var(--db-surface); color: var(--db-text-2); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; cursor: pointer; }
.db-tpl-chips button:hover { border-color: var(--db-brand); color: var(--db-brand); }
.db-tpl-note { margin-top: 6px !important; }

/* ---------- 设置 ---------- */
.db-settings { display: grid; grid-template-columns: 168px minmax(0, 1fr); gap: 16px; align-items: start; }
.db-settings-nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 0;
  background: var(--db-surface);
  border: 1px solid var(--db-line);
  border-radius: var(--db-radius);
}
.db-settings-tab {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  padding: 0 16px;
  border: 0;
  background: none;
  color: var(--db-text-2);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.db-settings-tab:hover { background: var(--db-hover); color: var(--db-text); }
.db-settings-tab.is-active { background: var(--db-brand-50); color: var(--db-brand-active); font-weight: 500; }
.db-settings-ver { margin-top: 8px; padding: 8px 16px 0; border-top: 1px solid var(--db-split); font-size: 11px; color: var(--db-text-4); }
.db-settings-panel { min-width: 0; }
.db-about { display: flex; flex-direction: column; gap: 16px; }
.db-about-hero { display: flex; gap: 16px; align-items: flex-start; padding: 20px; background: var(--db-surface); border: 1px solid var(--db-line); border-radius: var(--db-radius); }
.db-about-logo { width: 52px; height: 52px; flex: none; display: grid; place-items: center; border-radius: var(--db-radius); background: var(--db-brand-50); color: var(--db-brand); }
.db-about-hero h2 { margin: 0 0 6px; font-size: 16px; font-weight: 600; color: var(--db-text); }
.db-about-hero p { margin: 0; font-size: 12px; line-height: 1.8; color: var(--db-text-2); }
.db-about-ver { display: flex; align-items: center; gap: 8px; margin-top: 8px; font-size: 12px; color: var(--db-text-3); font-variant-numeric: tabular-nums; }
.db-about-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.db-about-stat { display: flex; flex-direction: column; gap: 2px; padding: 12px 16px; background: var(--db-surface); border: 1px solid var(--db-line); border-radius: var(--db-radius); }
.db-about-stat b { font-size: 18px; font-weight: 600; color: var(--db-text); font-variant-numeric: tabular-nums; }
.db-about-stat span { font-size: 11px; color: var(--db-text-3); }
.db-about-block { padding: 16px 20px; background: var(--db-surface); border: 1px solid var(--db-line); border-radius: var(--db-radius); }
.db-about-block h3 { margin: 0 0 6px; font-size: 13px; font-weight: 500; color: var(--db-text); }
.db-about-block p { margin: 0; font-size: 12px; line-height: 1.8; color: var(--db-text-2); }
.db-about-block .db-about-link { color: var(--db-brand); }
.db-about-block .db-about-note { color: var(--db-text-3); margin-top: 4px; }
.db-about-contact { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 16px 20px; background: var(--db-surface); border: 1px solid var(--db-line); border-radius: var(--db-radius); }
.db-about-contact h3 { margin: 0 0 6px; font-size: 13px; font-weight: 500; }
.db-about-contact p { margin: 0; font-size: 12px; color: var(--db-text-2); max-width: 420px; line-height: 1.8; }
.db-about-qr { width: 96px; height: 96px; flex: none; padding: 4px; border: 1px solid var(--db-line); border-radius: var(--db-radius); background: #fff; object-fit: contain; }
.db-change-list { display: flex; flex-direction: column; gap: 12px; }
.db-change-item { background: var(--db-surface); border: 1px solid var(--db-line); border-radius: var(--db-radius); overflow: hidden; }
.db-change-head { display: flex; align-items: center; gap: 10px; padding: 12px 16px; border-bottom: 1px solid var(--db-split); background: var(--db-subtle); }
.db-change-ver { font-size: 13px; font-weight: 600; color: var(--db-text); font-variant-numeric: tabular-nums; }
.db-change-date { font-size: 11px; color: var(--db-text-4); }
.db-change-body { padding: 12px 16px; display: flex; flex-direction: column; gap: 4px; }
.db-change-line { margin: 0; font-size: 12px; line-height: 1.8; color: var(--db-text-2); }
.db-change-line.is-bullet { position: relative; padding-left: 12px; }
.db-change-line.is-bullet::before { content: ''; position: absolute; left: 2px; top: .8em; width: 4px; height: 4px; border-radius: 50%; background: var(--db-text-4); }

/* ---------- 菜单 / 提示 ---------- */
.db-picker { position: relative; display: flex; align-items: center; min-width: 0; }
.db-picker-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  max-width: 300px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--db-radius);
  background: transparent;
  color: var(--db-text);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.db-picker-btn:hover { background: var(--db-hover); border-color: var(--db-line); }
.db-picker-name { font-size: 13px; max-width: 170px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-picker-btn svg { color: var(--db-text-3); flex: none; }
.db-menu {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 40;
  min-width: 260px;
  max-height: 380px;
  overflow-y: auto;
  padding: 4px;
  background: var(--db-surface);
  border: 1px solid var(--db-line);
  border-radius: var(--db-radius);
  box-shadow: var(--db-shadow-float);
}
.db-menu-source { width: 320px; }
.db-menu-label { padding: 8px 10px 4px; font-size: 11px; color: var(--db-text-4); }
.db-menu button {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 4px 8px;
  width: 100%;
  padding: 7px 10px;
  border: 0;
  border-radius: var(--db-radius);
  background: none;
  color: var(--db-text);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.db-menu button:hover, .db-menu button.is-on { background: var(--db-brand-50); }
.db-menu button .db-type { grid-row: span 2; }
.db-menu button b { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-menu button em { font-style: normal; font-size: 11px; color: var(--db-text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-menu .db-menu-foot { display: flex; align-items: center; gap: 6px; margin-top: 4px; padding-top: 8px; border-top: 1px solid var(--db-split); border-radius: 0 0 var(--db-radius) var(--db-radius); color: var(--db-brand); font-size: 12px; }
.db-menu-mask { position: absolute; inset: 0; z-index: 30; }
.db-toast {
  position: absolute;
  left: 50%;
  bottom: 24px;
  z-index: 80;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: 70%;
  padding: 8px 14px;
  border: 1px solid var(--db-line);
  border-radius: var(--db-radius);
  background: var(--db-surface);
  box-shadow: var(--db-shadow-float);
  font-size: 12px;
  color: var(--db-text);
  animation: db-rise .2s ease;
}
.db-toast-ok svg { color: var(--db-tone-ok); }
.db-toast-bad svg { color: var(--db-tone-high); }

/* ---------- 动效 / 滚动条 ---------- */
.db-spin {
  width: 14px;
  height: 14px;
  flex: none;
  border: 2px solid color-mix(in srgb, var(--db-brand) 25%, transparent);
  border-top-color: var(--db-brand);
  border-radius: 50%;
  animation: db-spin .8s linear infinite;
}
.db-spin-lg { width: 20px; height: 20px; border-width: 2.5px; }
@keyframes db-spin { to { transform: rotate(360deg); } }
@keyframes db-fade { from { opacity: 0; } }
@keyframes db-rise { from { opacity: 0; transform: translateY(6px); } }
@keyframes db-slide { from { transform: translateX(24px); opacity: .6; } }
@keyframes db-pulse { 50% { opacity: .25; } }

/* ---------- 窄屏 ---------- */
@media (max-width: 1280px) {
  .db-grid-hero { grid-template-columns: minmax(240px, .9fr) minmax(0, 1.1fr); }
  .db-risk-card { grid-column: span 2; }
  .db-filters-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .db-filters .db-field-wide { grid-column: span 2; }
  .db-filters .db-field-full { grid-column: 1 / -1; }
}
@media (max-width: 1024px) {
  .db-grid-2 { grid-template-columns: minmax(0, 1fr); }
  .db-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .db-about-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .db-settings { grid-template-columns: minmax(0, 1fr); }
  .db-settings-nav { flex-direction: row; flex-wrap: wrap; padding: 6px; }
  .db-settings-ver { display: none; }
  .db-tpl-editor { grid-template-columns: minmax(0, 1fr); }
  .db-tpl-area { border-right: 0; border-bottom: 1px solid var(--db-split); }
  .db-picker-host { display: none; }
}
@media (max-width: 860px) {
  .db-rail { width: 64px; }
  .db-brand { padding: 0; justify-content: center; }
  .db-brand-text { display: none; }
  .db-nav-item { padding: 0; justify-content: center; }
  .db-nav-label, .db-nav-badge, .db-rail-ver { display: none; }
  .db-body { padding: 12px; }
  .db-topbar { padding: 0 12px; }
  .db-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .db-grid-hero { grid-template-columns: minmax(0, 1fr); }
  .db-risk-card { grid-column: auto; }
  .db-filters-grid { grid-template-columns: minmax(0, 1fr); }
  .db-filters .db-field-wide { grid-column: auto; }
  .db-filters .db-field-label { width: 56px; }
  .db-metrics { grid-template-columns: minmax(0, 1fr); }
  .db-about-stats { grid-template-columns: minmax(0, 1fr); }
  .db-kv { grid-template-columns: minmax(0, 1fr); }
  .db-risk-tiles { grid-template-columns: repeat(2, 1fr); }
  .db-picker-name { max-width: 96px; }
  .db-about-contact { flex-direction: column; align-items: flex-start; }
}
@media (prefers-reduced-motion: reduce) {
  :where(.db-root) * { animation-duration: .001ms !important; transition-duration: .001ms !important; }
}
`

    return {
      inject: ['slots', 'layout'],
      /** 仅自检用：渲染脚本直接渲染这些组件 */
      __components: { Panel, Overview, Findings, Drawer, Facts, History, Sources, SourceDialog, RulesView, TemplatesView, TemplatePreviewDialog, ScheduleView, ScheduleDialog, JobDialog, ReportDialog, SettingsView, ChangelogTimeline, ScoreRing, SidebarIcon },
      /** 仅预览脚本用：单文件 HTML 里需要同一份样式 */
      __css: CSS,
      apply(ctx) {
        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: PANEL_ID }, Panel),
        )

        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: PANEL_ID, order: 6, label: () => '数据库巡检' },
            SidebarIcon,
          ),
        )
      },
    }
  },
})
