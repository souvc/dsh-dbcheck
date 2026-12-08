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

    /* ================= 小组件 ================= */

    /**
     * 等级/风险徽标
     * @param {{tone: string, children?: any}} props 参数
     * @returns {object} 徽标
     */
    function Tag(props) {
      return h('span', { className: `db-tag db-tone-${props.tone ?? 'info'}` }, props.children)
    }

    /**
     * 健康评分环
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
          h(
            'defs',
            null,
            h(
              'linearGradient',
              { id: 'db-ring-grad', x1: '12', y1: '10', x2: '124', y2: '126', gradientUnits: 'userSpaceOnUse' },
              h('stop', { offset: '0%', stopColor: 'var(--db-accent)' }),
              h('stop', { offset: '100%', stopColor: 'var(--db-accent-2)' }),
            ),
          ),
          h('circle', { cx: 68, cy: 68, r: radius, fill: 'none', stroke: 'var(--db-track)', strokeWidth: 10 }),
          h('circle', {
            cx: 68,
            cy: 68,
            r: radius,
            fill: 'none',
            stroke: 'url(#db-ring-grad)',
            strokeWidth: 10,
            strokeLinecap: 'round',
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
        h('div', { className: 'db-empty-icon' }, h(Icon, { name: props.icon ?? 'database', size: 26 })),
        h('h3', null, props.title),
        h('p', null, props.desc),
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
        'label',
        { className: `db-search ${props.className ?? ''}` },
        h(Icon, { name: 'search', size: 14 }),
        h('input', {
          value: props.value,
          placeholder: props.placeholder,
          onChange: (event) => props.onChange(event.target.value),
        }),
      )
    }

    /**
     * 键值行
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
          h('span', null, row.name),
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

      return h(
        'div',
        { className: 'db-overview' },
        h(
          'div',
          { className: 'db-hero' },
          h(
            'section',
            { className: 'db-card db-score-card' },
            h(
              'div',
              { className: 'db-score-head' },
              h('div', null, h('span', { className: 'db-eyebrow' }, '健康评分'), h('div', { className: 'db-score-name', title: result.name }, result.name)),
              h(Tag, { tone: result.grade }, result.gradeLabel),
            ),
            h(ScoreRing, { score: result.score, grade: result.grade, label: result.gradeLabel }),
            h(
              'div',
              { className: 'db-score-meta' },
              h('span', null, TYPE_LABEL[result.type] ?? result.type, ' ', result.version || ''),
              h('span', null, shortTime(result.finishedAt), ' · 耗时 ', elapsed(result.durationMs)),
              delta === null
                ? h('span', { className: 'db-muted' }, '首次巡检，暂无对比')
                : h('span', { className: delta >= 0 ? 'db-up' : 'db-down' }, delta >= 0 ? `较上次 +${delta}` : `较上次 ${delta}`),
            ),
            result.demo ? h('div', { className: 'db-demo-note' }, '演示数据，非真实实例') : null,
          ),
          h(
            'section',
            { className: 'db-card db-dim-card' },
            h('div', { className: 'db-card-head' }, h('h3', null, '维度得分'), h('span', { className: 'db-muted' }, '按权重合成总分')),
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
                    className: `db-tone-${dimension.score >= 85 ? 'ok' : dimension.score >= 70 ? 'medium' : 'high'}`,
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
            'section',
            { className: 'db-card db-risk-card' },
            h('div', { className: 'db-card-head' }, h('h3', null, '风险分布'), h('span', { className: 'db-muted' }, `共 ${result.findings.length} 项`)),
            h(
              'div',
              { className: 'db-risk-bar' },
              ['high', 'medium', 'low', 'info'].map((severity) => {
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
              ['high', 'medium', 'low', 'info'].map((severity) => h(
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
            'section',
            { className: 'db-card' },
            h(
              'div',
              { className: 'db-card-head' },
              h('h3', null, '优先处理'),
              h('button', { type: 'button', className: 'db-link', onClick: () => props.onNav('findings', { severity: 'all' }) }, '全部 ', result.findings.length, ' 项 ', h(Icon, { name: 'right', size: 13 })),
            ),
            top.length
              ? h(
                'div',
                { className: 'db-top-list' },
                top.map((finding) => h(
                  'button',
                  { type: 'button', className: 'db-top-row', key: finding.id, onClick: () => props.onOpenFinding(finding) },
                  h('i', { className: `db-tone-${SEV_TONE[finding.severity]}` }),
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
            'section',
            { className: 'db-card db-metric-card' },
            h('div', { className: 'db-card-head' }, h('h3', null, '关键指标'), h('span', { className: 'db-muted' }, '采集自当前实例')),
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
              h('em', null, '指标值取自巡检时的实时采样'),
            ),
          ),
        ),
        h(
          'div',
          { className: 'db-grid-2' },
          h(
            'section',
            { className: 'db-card' },
            h('div', { className: 'db-card-head' }, h('h3', null, '实例信息'), h('span', { className: 'db-muted' }, result.host || '本地文件')),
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
            'section',
            { className: 'db-card db-export-card' },
            h('div', { className: 'db-card-head' }, h('h3', null, '把结果带走'), h('span', { className: 'db-muted' }, '报告含证据与修复 SQL')),
            h('p', { className: 'db-card-desc' }, '导出后可以直接贴进工单或发给负责人；修复 SQL 只作参考，插件不会执行任何写操作。'),
            h(
              'div',
              { className: 'db-export-actions' },
              h('button', { type: 'button', className: 'db-btn', onClick: () => props.onExport('md') }, h(Icon, { name: 'download', size: 14 }), 'Markdown'),
              h('button', { type: 'button', className: 'db-btn', onClick: () => props.onExport('docx') }, h(Icon, { name: 'download', size: 14 }), 'Word'),
              h('button', { type: 'button', className: 'db-btn', onClick: () => props.onExport('pdf') }, h(Icon, { name: 'download', size: 14 }), 'PDF'),
              h('button', { type: 'button', className: 'db-btn', onClick: () => props.onExport('html') }, h(Icon, { name: 'external', size: 14 }), 'HTML 报告'),
              h('button', { type: 'button', className: 'db-btn', onClick: () => props.onExport('copy') }, h(Icon, { name: 'copy', size: 14 }), '复制结论'),
            ),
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
      const counts = useMemo(() => {
        const base = { all: props.findings.length, high: 0, medium: 0, low: 0, info: 0 }

        for (const finding of props.findings) base[finding.severity] = (base[finding.severity] ?? 0) + 1

        return base
      }, [props.findings])

      const keyword = props.filters.q.trim().toLowerCase()
      const list = props.findings.filter((finding) => {
        if (props.filters.severity !== 'all' && finding.severity !== props.filters.severity) return false
        if (props.filters.dim !== 'all' && finding.dimension !== props.filters.dim) return false

        if (!keyword) return true

        return [finding.title, finding.detail, finding.evidence, finding.ruleId, finding.recommendation]
          .join(' ')
          .toLowerCase()
          .includes(keyword)
      })

      return h(
        'div',
        { className: 'db-findings' },
        h(
          'div',
          { className: 'db-toolbar' },
          h(
            'div',
            { className: 'db-seg' },
            FILTERS.map(([key, label]) => h(
              'button',
              {
                type: 'button',
                key,
                className: props.filters.severity === key ? 'is-active' : '',
                onClick: () => props.onFilter({ severity: key }),
              },
              label,
              h('i', null, counts[key] ?? 0),
            )),
          ),
          h(
            'div',
            { className: 'db-search' },
            h(Icon, { name: 'search', size: 14 }),
            h('input', {
              value: props.filters.q,
              placeholder: '搜标题、现象、规则编号',
              onChange: (event) => props.onFilter({ q: event.target.value }),
            }),
          ),
        ),
        h(
          'div',
          { className: 'db-chips' },
          h('button', { type: 'button', className: props.filters.dim === 'all' ? 'is-on' : '', onClick: () => props.onFilter({ dim: 'all' }) }, '全部维度'),
          DIMENSIONS.map((dimension) => h(
            'button',
            {
              type: 'button',
              key: dimension.key,
              className: props.filters.dim === dimension.key ? 'is-on' : '',
              onClick: () => props.onFilter({ dim: dimension.key }),
            },
            dimension.label,
          )),
        ),
        list.length
          ? h(
            'div',
            { className: 'db-issue-list' },
            list.map((finding) => h(
              'button',
              { type: 'button', key: finding.id, className: 'db-issue', onClick: () => props.onOpen(finding) },
              h(
                'span',
                { className: 'db-issue-side' },
                h(Tag, { tone: SEV_TONE[finding.severity] }, severityLabel(finding.severity)),
              ),
              h(
                'span',
                { className: 'db-issue-main' },
                h('b', null, finding.title),
                h('em', null, finding.detail),
                finding.evidence ? h('code', null, finding.evidence.split('\n')[0]) : null,
              ),
              h(
                'span',
                { className: 'db-issue-meta' },
                h('i', null, dimLabel(finding.dimension)),
                h('small', null, finding.ruleId),
              ),
              h(Icon, { name: 'right', size: 15 }),
            )),
          )
          : h(Empty, { icon: 'check', title: '没有匹配的风险项', desc: '换个筛选条件，或清空搜索关键词再试。' }),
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
        'div',
        { className: 'db-facts' },
        h(
          'div',
          { className: 'db-search-row' },
          h(SearchBox, { value: keyword, placeholder: '搜章节、指标、表名、参数值', onChange: setKeyword }),
          h('span', { className: 'db-muted' }, needle ? `匹配 ${sections.length} / ${props.result.sections.length} 个章节` : `共 ${props.result.sections.length} 个章节`),
        ),
        props.result.warnings.length
          ? h(
            'section',
            { className: 'db-card db-warn-card' },
            h('div', { className: 'db-card-head' }, h('h3', null, h(Icon, { name: 'alert', size: 15 }), ' 采集提示'), h('span', { className: 'db-muted' }, `${props.result.warnings.length} 条`)),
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
                h('h3', null, section.title),
                h(
                  'span',
                  { className: 'db-muted' },
                  section.rows?.length ? `${section.rows.length} 项` : `${section.table?.rows?.length ?? 0} 行`,
                ),
                h(Icon, { name: open ? 'down' : 'right', size: 14 }),
              ),
              open
                ? section.rows?.length
                  ? h(Kv, { rows: section.rows })
                  : section.table?.rows?.length
                    ? h(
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
                    )
                    : h('p', { className: 'db-muted db-pad' }, section.empty ?? '没有采集到数据。')
                : null,
            )
          })
          : h(Empty, { icon: 'search', title: '没有匹配的采集项', desc: '换个指标名、表名或参数值再试，清空关键词可看全部章节。' }),
      )
    }

    /* ================= 历史 ================= */

    /**
     * 评分趋势
     * @param {{runs: Array<object>}} props 参数
     * @returns {object} 组件
     */
    function Trend(props) {
      const list = [...props.runs].sort((left, right) => left.finishedAt - right.finishedAt).slice(-14)

      if (list.length < 2) {
        return h('div', { className: 'db-trend-empty' }, '再跑一次巡检，就能看到评分变化趋势。')
      }

      const width = 640
      const height = 140
      const padX = 26
      const padY = 18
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
            stroke: 'var(--db-border)',
            strokeDasharray: '3 5',
            vectorEffect: 'non-scaling-stroke',
          })),
          h('polygon', { points: area, fill: 'var(--db-accent-soft)' }),
          h('polyline', { points: line, fill: 'none', stroke: 'var(--db-accent)', strokeWidth: 1.8, vectorEffect: 'non-scaling-stroke' }),
          points.map((point) => h('circle', {
            key: point.run.id,
            cx: point.x,
            cy: point.y,
            r: 3.4,
            className: `db-tone-${tone(point.run.score)}`,
            vectorEffect: 'non-scaling-stroke',
          })),
        ),
        h(
          'div',
          { className: 'db-trend-foot' },
          h('span', null, shortTime(list[0].finishedAt)),
          h('span', null, `最低 ${Math.min(...list.map((run) => run.score))} · 最高 ${Math.max(...list.map((run) => run.score))}`),
          h('span', null, shortTime(list[list.length - 1].finishedAt)),
        ),
      )
    }

    /**
     * 历史列表
     * @param {{runs: Array<object>, onOpen: Function, onDelete: Function}} props 参数
     * @returns {object} 组件
     */
    function History(props) {
      const [keyword, setKeyword] = useState('')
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

      if (!props.runs.length) {
        return h(Empty, { icon: 'clock', title: '还没有巡检记录', desc: '对任意数据源跑一次巡检，记录会保存在本机，方便对比。' })
      }

      return h(
        'div',
        { className: 'db-history' },
        h(
          'div',
          { className: 'db-search-row' },
          h(SearchBox, { value: keyword, placeholder: '搜实例名、类型、状态、时间', onChange: setKeyword }),
          h('span', { className: 'db-muted' }, needle ? `匹配 ${list.length} / ${props.runs.length} 次` : `共 ${props.runs.length} 次记录`),
        ),
        h(
          'section',
          { className: 'db-card' },
          h('div', { className: 'db-card-head' }, h('h3', null, '评分趋势'), h('span', { className: 'db-muted' }, `最近 ${Math.min(trendRuns.length, 14)} 次`)),
          h(Trend, { runs: trendRuns }),
        ),
        list.length
          ? h(
            'div',
            { className: 'db-run-list' },
            list.map((run) => {
              const failed = run.status === 'failed'

              return h(
                'div',
                { className: `db-run ${failed ? 'is-failed' : ''}`, key: run.id },
                failed
                  ? h('div', { className: 'db-run-score db-run-failed' }, h(Icon, { name: 'alert', size: 16 }))
                  : h('div', { className: 'db-run-score db-grade-' + run.grade }, run.score),
                h(
                  'div',
                  { className: 'db-run-main' },
                  h('b', null, run.name, run.demo ? h('em', { className: 'db-demo-chip' }, '演示') : null, run.trigger === 'schedule' ? h('em', { className: 'db-demo-chip db-chip-schedule' }, '定时') : null),
                  h('span', null, failed
                    ? `${TYPE_LABEL[run.type] ?? run.type} · ${shortTime(run.finishedAt)} · ${run.error || '巡检失败'}`
                    : `${TYPE_LABEL[run.type] ?? run.type} ${run.version || ''} · ${shortTime(run.finishedAt)} · ${elapsed(run.durationMs)}`),
                ),
                h(
                  'div',
                  { className: 'db-run-counts' },
                  failed
                    ? h('em', { className: 'db-run-logcount' }, `${run.logCount ?? 0} 条日志`)
                    : [
                      h('em', { key: 'h', className: 'db-c-high' }, run.counts?.high ?? 0, ' 高危'),
                      h('em', { key: 'm', className: 'db-c-medium' }, run.counts?.medium ?? 0, ' 中危'),
                      h('em', { key: 'l', className: 'db-c-low' }, run.counts?.low ?? 0, ' 低危'),
                    ],
                ),
                h(Tag, { tone: failed ? 'high' : run.grade }, failed ? '失败' : run.gradeLabel),
                h(
                  'div',
                  { className: 'db-run-actions' },
                  h('button', { type: 'button', className: 'db-btn db-btn-xs', onClick: () => props.onOpen(run) }, failed ? '看日志' : '查看'),
                  h('button', { type: 'button', className: 'db-icon-btn db-icon-btn-sm', title: '删除这条记录', onClick: () => props.onDelete(run) }, h(Icon, { name: 'trash', size: 13 })),
                ),
              )
            }),
          )
          : h(Empty, { icon: 'search', title: '没有匹配的巡检记录', desc: '换个实例名、类型或日期再试，清空关键词可看全部记录。' }),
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
      const needle = keyword.trim().toLowerCase()
      const match = (item) => !needle || [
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
      const filteredSources = props.sources.filter(match)
      const filteredDemos = props.demos.filter(match)
      const noResult = Boolean(needle) && !filteredSources.length && !filteredDemos.length

      return h(
        'div',
        { className: 'db-sources' },
        h(
          'div',
          { className: 'db-source-head' },
          h('div', null, h('h3', null, '已配置数据源'), h('p', null, '连接信息只保存在本机，密码不会回传给浏览器。')),
          h(
            'div',
            { className: 'db-head-actions' },
            h(SearchBox, { value: keyword, placeholder: '搜名称、地址、类型', onChange: setKeyword, className: 'db-search-sm' }),
            h('button', { type: 'button', className: 'db-btn db-btn-primary', onClick: () => props.onAdd() }, h(Icon, { name: 'plus', size: 14 }), '新增数据源'),
          ),
        ),
        noResult
          ? h(Empty, { icon: 'search', title: '没有匹配的数据源', desc: '换个名称、地址或数据库类型再试，清空关键词可看全部。' })
          : h(
            'div',
            { className: 'db-sources-body' },
            props.sources.length
              ? filteredSources.length
                ? h(
                  'div',
                  { className: 'db-source-grid' },
                  filteredSources.map((source) => h(
                    'div',
                    { className: 'db-source', key: source.id },
                    h(
                      'div',
                      { className: 'db-source-top' },
                      h('span', { className: `db-type db-type-${TYPE_TONE[source.type] ?? 'mysql'}` }, typeIcon(source.type), TYPE_LABEL[source.type] ?? source.type),
                      h('b', null, source.name),
                      source.lastScore !== null && source.lastScore !== undefined
                        ? h(Tag, { tone: 'custom' }, `${source.lastScore} 分 · ${source.lastGrade ?? ''}`)
                        : null,
                    ),
                    h('div', { className: 'db-source-host' }, endpointOf(source)),
                    h(
                      'div',
                      { className: 'db-source-meta' },
                      source.type === 'sqlite' ? null : h('span', null, '账号 ', source.user || '—'),
                      source.type === 'sqlite' ? null : h('span', null, '库 ', source.database || '—'),
                      h('span', null, source.ssl ? 'SSL' : '直连'),
                      h('span', null, source.lastRunAt ? `上次 ${shortTime(source.lastRunAt)}` : '未巡检'),
                    ),
                    source.note ? h('p', { className: 'db-source-note' }, source.note) : null,
                    h(
                      'div',
                      { className: 'db-source-actions' },
                      h('button', { type: 'button', className: 'db-btn db-btn-primary db-btn-sm', onClick: () => props.onRun(source.id) }, h(Icon, { name: 'play', size: 12 }), '巡检'),
                      h('button', { type: 'button', className: 'db-btn db-btn-sm', onClick: () => props.onEdit(source) }, h(Icon, { name: 'edit', size: 12 }), '编辑'),
                      h('button', { type: 'button', className: 'db-btn db-btn-sm', onClick: () => props.onTest(source), disabled: props.testing === source.id }, props.testing === source.id ? '测试中…' : '测试'),
                      h('button', { type: 'button', className: 'db-icon-btn db-icon-btn-sm', title: '删除', onClick: () => props.onDelete(source) }, h(Icon, { name: 'trash', size: 13 })),
                    ),
                    props.testResults[source.id]
                      ? h('div', { className: `db-test-result ${props.testResults[source.id].ok ? 'is-ok' : 'is-bad'}` }, props.testResults[source.id].message)
                      : null,
                  )),
                )
                : h('p', { className: 'db-search-empty' }, '已配置数据源中没有匹配项。')
              : needle
                ? null
                : h(Empty, {
                  icon: 'database',
                  title: '还没有数据源',
                  desc: '添加一个数据库连接（MySQL / PostgreSQL / SQLite / ClickHouse / Redis 等 23 种），巡检时只会执行只读查询。',
                  children: h('button', { type: 'button', className: 'db-btn db-btn-primary', onClick: () => props.onAdd() }, h(Icon, { name: 'plus', size: 14 }), '新增数据源'),
                }),
            h(
              'div',
              { className: 'db-source-head db-source-head-sub' },
              h('div', null, h('h3', null, '演示实例'), h('p', null, '不想连真库时，先看看完整效果；演示数据不会写入历史。')),
              needle ? h('span', { className: 'db-muted' }, `匹配 ${filteredDemos.length} / ${props.demos.length} 个`) : null,
            ),
            filteredDemos.length
              ? h(
                'div',
                { className: 'db-demo-grid' },
                filteredDemos.map((demo) => h(
                  'button',
                  { type: 'button', className: 'db-demo', key: demo.id, onClick: () => props.onRun(demo.id) },
                  h('span', { className: `db-type db-type-${TYPE_TONE[demo.type] ?? 'mysql'}` }, typeIcon(demo.type), TYPE_LABEL[demo.type] ?? demo.type),
                  h('b', null, demo.name.replace('演示 · ', '')),
                  h('em', null, `${demo.host}${demo.port ? `:${demo.port}` : ''}`),
                  h('span', { className: 'db-demo-go' }, '跑一遍 ', h(Icon, { name: 'play', size: 11 })),
                )),
              )
              : h('p', { className: 'db-search-empty' }, '演示实例中没有匹配项。'),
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
          { className: 'db-dialog', onClick: (event) => event.stopPropagation() },
          h(
            'header',
            { className: 'db-dialog-head' },
            h('h3', null, props.editing ? '编辑数据源' : '新增数据源'),
            h('button', { type: 'button', className: 'db-icon-btn', onClick: props.onClose }, h(Icon, { name: 'x', size: 16 })),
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
              h('span', null, '名称'),
              h('input', { value: draft.name, placeholder: '例如：订单中心 · 生产', onChange: (event) => update({ name: event.target.value }) }),
            ),
            isSqlite
              ? h(
                'label',
                { className: 'db-field' },
                h('span', null, '数据库文件'),
                h('input', { value: draft.file, placeholder: 'D:/data/app.db', onChange: (event) => update({ file: event.target.value }) }),
              )
              : h(
                'div',
                { className: 'db-row' },
                h(
                  'label',
                  { className: 'db-field db-field-grow' },
                  h('span', null, '主机'),
                  h('input', { value: draft.host, placeholder: '127.0.0.1', onChange: (event) => update({ host: event.target.value }) }),
                ),
                h(
                  'label',
                  { className: 'db-field db-field-port' },
                  h('span', null, '端口'),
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
                  h('span', null, '账号'),
                  h('input', { value: draft.user, placeholder: 'readonly_user', autoComplete: 'off', onChange: (event) => update({ user: event.target.value }) }),
                ),
                h(
                  'label',
                  { className: 'db-field db-field-grow' },
                  h('span', null, '密码'),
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
                  h('span', null, isRedis ? '库号' : '默认库'),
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
                h('span', null, '磁盘挂载路径（可选）'),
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
              h('span', null, '备注'),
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
        'div',
        { className: 'db-rules-page' },
        h(
          'div',
          { className: 'db-rules-head' },
          h('div', null, h('h3', null, '规则库'), h('p', null, desc)),
          h(
            'button',
            {
              type: 'button',
              className: 'db-btn',
              disabled: !stats.customized || props.saving,
              onClick: props.onReset,
            },
            h(Icon, { name: 'refresh', size: 13 }),
            '恢复默认',
          ),
        ),
        h(
          'div',
          { className: 'db-rule-stats' },
          h('div', { className: 'db-rule-stat' }, h('b', null, stats.total), h('span', null, '全部规则')),
          h('div', { className: 'db-rule-stat' }, h('b', null, stats.applicable ?? stats.total), h('span', null, '适用规则')),
          h('div', { className: 'db-rule-stat' }, h('b', null, stats.disabled ?? Math.max(0, stats.total - stats.enabled)), h('span', null, '已停用')),
          h('div', { className: `db-rule-stat ${stats.customized ? 'is-custom' : ''}` }, h('b', null, stats.customized), h('span', null, '自定义')),
        ),
        h(
          'div',
          { className: 'db-rules-toolbar' },
          h(
            'div',
            { className: 'db-seg' },
            tabs.map((tab) => h(
              'button',
              { type: 'button', key: tab.key, className: props.type === tab.key ? 'is-active' : '', onClick: () => props.onType(tab.key) },
              tab.label,
            )),
          ),
          engines.length > 1
            ? h(
              'label',
              { className: 'db-select db-rule-product' },
              h('span', null, '适用库'),
              h('select', {
                value: props.product ?? props.type,
                disabled: props.loading,
                onChange: (event) => props.onProduct(event.target.value),
              }, engines.map((engine) => h('option', { key: engine.key, value: engine.key }, engine.label))),
              h(Icon, { name: 'down', size: 12 }),
            )
            : null,
          h(
            'label',
            { className: 'db-search db-search-sm' },
            h(Icon, { name: 'search', size: 13 }),
            h('input', { value: keyword, placeholder: '搜编号 / 名称 / 维度', onChange: (event) => setKeyword(event.target.value) }),
          ),
          hasFilter
            ? h(
              'button',
              { type: 'button', className: 'db-btn db-btn-ghost db-btn-sm', onClick: clearFilters },
              '清空筛选',
            )
            : null,
        ),
        props.loading
          ? h('div', { className: 'db-booting' }, h('span', { className: 'db-spin' }), '正在读取规则…')
          : list.length
            ? h(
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
                  const skipped = rule.applies === false

                  return h(
                    'tr',
                    { className: `db-rule-row ${rule.enabled ? '' : 'is-off'} ${skipped ? 'is-skip' : ''}`, key: rule.id },
                    h(
                      'td',
                      null,
                      h(
                        'button',
                        {
                          type: 'button',
                          role: 'switch',
                          'aria-checked': String(rule.enabled),
                          title: skipped ? '该规则不适用于当前数据库' : rule.enabled ? '停用这条规则' : '启用这条规则',
                          disabled: skipped,
                          className: `db-switch ${rule.enabled ? 'is-on' : ''}`,
                          onClick: () => props.onToggle(rule, !rule.enabled),
                        },
                        h('i', null),
                      ),
                    ),
                    h('td', null, h('code', null, rule.id)),
                    h(
                      'td',
                      null,
                      h('b', { className: 'db-rule-name' }, rule.title),
                      rule.customized || skipped
                        ? h(
                          'span',
                          { className: 'db-rule-flags' },
                          rule.customized ? h('em', null, '已自定义') : null,
                          skipped ? h('em', { className: 'db-rule-skip' }, '不适用') : null,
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
                          disabled: props.saving || skipped,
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
            )
            : h(Empty, { icon: 'sliders', title: '没有匹配的规则', desc: '换个关键词，或切换到别的数据库类型。' }),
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
        'div',
        { className: 'db-tpl-page' },
        h(
          'div',
          { className: 'db-rules-head' },
          h('div', null, h('h3', null, '报告模板'), h('p', null, '先用演示报告预览整套风格，满意后再切换；也可按需改抬头、配色、落款。PDF 用 HTML 模板，Word 用 Markdown 语法。')),
          active.customized ? h(Tag, { tone: 'medium' }, '已自定义') : null,
        ),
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
              h('i', { className: 'db-tpl-preset-dot', style: { background: item.tone } }),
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
        h(
          'div',
          { className: 'db-tpl-tabs' },
          props.templates.map((item) => h(
            'button',
            {
              type: 'button',
              key: item.key,
              className: `db-tpl-tab ${item.key === props.format ? 'is-active' : ''}`,
              onClick: () => props.onFormat(item.key),
            },
            h('b', null, item.label),
            h('span', null, item.desc),
            item.customized ? h('em', null, '自定义') : null,
          )),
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
          'div',
          { className: 'db-tpl-foot' },
          h('span', { className: 'db-tip' }, dirty ? '有未保存的修改' : '模板保存在本机 state.json，随数据源一起备份。'),
          h('span', { className: 'db-spacer' }),
          h(
            'button',
            { type: 'button', className: 'db-btn', disabled: !active.customized || props.saving, onClick: () => props.onReset(active.key) },
            h(Icon, { name: 'refresh', size: 13 }),
            '恢复默认',
          ),
          h(
            'button',
            { type: 'button', className: 'db-btn db-btn-primary', disabled: !dirty || props.saving, onClick: () => props.onSave(active.key, draft) },
            props.saving ? h('span', { className: 'db-spin' }) : h(Icon, { name: 'check', size: 13 }),
            props.saving ? '保存中' : '保存模板',
          ),
        ),
        h('p', { className: 'db-tip' }, '导出时实时读取当前模板；改坏了点「恢复默认」即可回到内置版式。'),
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
          { className: 'db-dialog db-dialog-template-preview', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'db-template-preview-title' },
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
      const list = all.filter(match)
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

      return h(
        'div',
        { className: 'db-sched-page' },
        h(
          'div',
          { className: 'db-rules-head' },
          h('div', null, h('h3', null, '定时巡检'), h('p', null, '按计划在后台自动巡检，结果写入历史并标记为「定时」。只要 Harness 在运行就会按时触发；关闭期间错过的任务默认跳过。')),
          h(
            'div',
            { className: 'db-head-actions' },
            h(SearchBox, { value: keyword, placeholder: '搜计划名、数据源、状态', onChange: setKeyword, className: 'db-search-sm' }),
            h(
              'button',
              { type: 'button', className: 'db-btn db-btn-primary', disabled: !props.sources.length, onClick: props.onAdd },
              h(Icon, { name: 'plus', size: 14 }),
              '新建计划',
            ),
          ),
        ),
        h(
          'div',
          { className: 'db-rule-stats' },
          h('div', { className: 'db-rule-stat' }, h('b', null, all.length), h('span', null, '全部计划')),
          h('div', { className: 'db-rule-stat' }, h('b', null, enabled.length), h('span', null, '已启用')),
          h('div', { className: 'db-rule-stat' }, h('b', null, todayCount), h('span', null, '今天已跑')),
          h('div', { className: `db-rule-stat ${upcoming ? 'is-custom' : ''}` }, h('b', { className: 'db-sched-next' }, upcoming ? relativeNext(upcoming.nextRunAt) : '—'), h('span', null, upcoming ? `下次 · ${upcoming.name}` : '没有待执行的计划')),
        ),
        list.length
          ? h(
            'div',
            { className: 'db-rule-list' },
              list.map((schedule) => {
                const sourceGone = !props.sources.some((source) => source.id === schedule.sourceId)
                const failed = schedule.lastStatus === 'failed'

                return h(
                  'div',
                  { className: `db-rule-row db-sched-row ${schedule.enabled ? '' : 'is-off'}`, key: schedule.id },
                  h(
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
                  h(
                    'div',
                    { className: 'db-rule-text db-sched-text' },
                    h('div', null, h('b', null, schedule.name), h('code', null, describeSchedule(schedule)), schedule.running ? h('em', { className: 'db-sched-live' }, '巡检中') : null),
                    h(
                      'span',
                      { className: 'db-sched-meta' },
                      h('i', { className: `db-type db-type-${TYPE_TONE[schedule.sourceType] ?? 'mysql'}` }, typeIcon(schedule.sourceType), TYPE_LABEL[schedule.sourceType] ?? schedule.sourceType),
                      sourceGone ? h('em', { className: 'db-c-high' }, '数据源已删除') : h('span', null, schedule.sourceName),
                      schedule.persist ? null : h('em', null, '不保留历史'),
                      h(
                        'em',
                        null,
                        schedule.lastRunAt
                          ? `上次 ${shortTime(schedule.lastRunAt)} · ${failed ? '失败' : `${schedule.lastScore ?? '—'} 分`}`
                          : '尚未运行',
                      ),
                    ),
                    failed && schedule.lastError ? h('p', { className: 'db-sched-error', title: schedule.lastError }, schedule.lastError) : null,
                  ),
                  schedule.enabled
                    ? h('span', { className: `db-sched-next-cell ${schedule.running ? 'is-running' : ''}` }, schedule.running ? '执行中' : relativeNext(schedule.nextRunAt))
                    : h(Tag, { tone: 'info' }, schedule.mode === 'once' && schedule.runCount ? '已执行' : '已暂停'),
                  h(
                    'div',
                    { className: 'db-sched-actions' },
                    h('button', { type: 'button', className: 'db-btn db-btn-sm', disabled: schedule.running || sourceGone, onClick: () => props.onRunNow(schedule) }, h(Icon, { name: 'play', size: 12 }), '立即执行'),
                    h('button', { type: 'button', className: 'db-btn db-btn-sm', onClick: () => props.onEdit(schedule) }, h(Icon, { name: 'edit', size: 12 }), '编辑'),
                    h('button', { type: 'button', className: 'db-icon-btn db-icon-btn-sm', title: '删除计划', onClick: () => props.onDelete(schedule) }, h(Icon, { name: 'trash', size: 13 })),
                  ),
                )
              }),
            )
            : all.length
              ? h(Empty, { icon: 'search', title: '没有匹配的定时计划', desc: '换个计划名、数据源或状态再试，清空关键词可看全部计划。' })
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
        h(
          'section',
          { className: 'db-card db-sched-history' },
          h('div', { className: 'db-card-head' }, h('h3', null, '最近定时巡检记录'), h('span', { className: 'db-muted' }, needle ? `匹配 ${visibleRuns.length} 条` : visibleRuns.length ? `显示最近 ${visibleRuns.length} 条` : '暂无')),
          visibleRuns.length
            ? h(
              'div',
              { className: 'db-table-wrap' },
              h(
                'table',
                { className: 'db-table' },
                h('thead', null, h('tr', null, h('th', null, '时间'), h('th', null, '数据源'), h('th', null, '评分'), h('th', null, '高危'), h('th', null, '状态'), h('th', null, ''))),
                h(
                  'tbody',
                  null,
                  visibleRuns.map((run) => h(
                    'tr',
                    { key: run.id },
                    h('td', null, fullTime(run.finishedAt)),
                    h('td', null, run.name),
                    h('td', null, run.status === 'failed' ? '—' : run.score),
                    h('td', null, run.counts?.high ?? 0),
                    h('td', null, h(Tag, { tone: run.status === 'failed' ? 'high' : run.grade }, run.status === 'failed' ? '失败' : (run.gradeLabel || '完成'))),
                    h('td', null, h('button', { type: 'button', className: 'db-btn db-btn-xs', onClick: () => props.onOpenRun(run) }, run.status === 'failed' ? '看日志' : '查看')),
                  )),
                ),
              ),
            )
            : h('p', { className: 'db-tip' }, needle ? '没有匹配的定时巡检记录。' : '定时任务跑过后，记录会出现在这里和「巡检历史」里，带「定时」标记。'),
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
          { className: 'db-dialog', onClick: (event) => event.stopPropagation() },
          h(
            'header',
            { className: 'db-dialog-head' },
            h('h3', null, props.editing ? '编辑定时计划' : '新建定时计划'),
            h('button', { type: 'button', className: 'db-icon-btn', onClick: props.onClose }, h(Icon, { name: 'x', size: 16 })),
          ),
          h(
            'div',
            { className: 'db-dialog-body' },
            h(
              'div',
              { className: 'db-row' },
              h(
                'label',
                { className: 'db-field db-field-grow' },
                h('span', null, '任务名称'),
                h('input', { value: draft.name, placeholder: '例如：订单中心每日巡检', onChange: (event) => update({ name: event.target.value }) }),
              ),
            ),
            h(
              'label',
              { className: 'db-field' },
              h('span', null, '巡检数据源'),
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
              h('span', null, '频率'),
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
                h('span', null, '执行时间'),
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
                  h('span', null, '星期'),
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
                  h('span', null, '执行时间'),
                  h('input', { type: 'time', value: draft.time, onChange: (event) => update({ time: event.target.value }) }),
                ),
              )
              : null,
            draft.mode === 'interval'
              ? h(
                'label',
                { className: 'db-field' },
                h('span', null, '间隔（分钟，最少 5）'),
                h('input', { type: 'number', min: 5, step: 5, value: draft.intervalMinutes, onChange: (event) => update({ intervalMinutes: Number(event.target.value) }) }),
              )
              : null,
            draft.mode === 'once'
              ? h(
                'label',
                { className: 'db-field' },
                h('span', null, '执行时间'),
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
              h('span', null, '备注'),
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

    /**
     * 更新历史时间线
     * @param {{versions: Array<object>, loading: boolean}} props 参数
     * @returns {object} 组件
     */
    function ChangelogTimeline(props) {
      if (props.loading) {
        return h('div', { className: 'db-empty' }, h('span', { className: 'db-spin' }), '正在读取更新历史…')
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
     * 关于我们 + 更新历史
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
        'div',
        { className: 'db-tpl-tabs db-settings-tabs' },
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
      )

      const hero = h(
        'section',
        { className: 'db-about-hero' },
        h('div', { className: 'db-about-logo' }, h(Icon, { name: 'database', size: 32 })),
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
        h('p', null, '只读巡检 23 种数据库，161 条规则覆盖连接、慢查询、锁、复制、容量、磁盘余量、权限与备份；健康评分 + 五维得分 + 风险清单 + 修复 SQL。四种导出、五套交付模板，规则可维护、支持定时巡检。'),
      )

      const repo = h(
        'section',
        { className: 'db-about-block' },
        h('h3', null, '开源与仓库'),
        h('p', { className: 'db-about-link' }, 'GitHub：souvc/dsh-dbcheck · 开源协议 MIT'),
        h('p', { className: 'db-about-note' }, '围绕「连库 → 采集 → 规则判定 → 评分 → 报告」设计，界面跟随 DSH 宿主主题。'),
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
        tab === 'about' ? about : h(ChangelogTimeline, { versions: props.changelog?.versions ?? [], loading: props.changelog?.loading ?? false }),
      )
    }

    /* ================= 主面板 ================= */

    function Panel() {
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

      return h(
        'div',
        { className: 'db-root' },
        h('style', null, CSS),

        h(
          'header',
          { className: 'db-head' },
          h(
            'div',
            { className: 'db-brand' },
            h('div', { className: 'db-logo' }, h(Icon, { name: 'shield', size: 17 })),
            h(
              'div',
              { className: 'db-brand-text' },
              h('b', null, '数据库巡检'),
              h('span', null, meta ? `${meta.totalRules} 条规则 · 只读` : '只读巡检'),
            ),
          ),
          h('span', { className: 'db-head-sep' }),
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
              h('span', { className: 'db-picker-host' }, activeSource ? (activeSource.type === 'sqlite' ? activeSource.database || activeSource.file : `${activeSource.host}${activeSource.port ? `:${activeSource.port}` : ''}`) : ''),
              h(Icon, { name: 'down', size: 13 }),
            ),
            menu === 'source'
              ? h(
                'div',
                { className: 'db-menu db-menu-source' },
                sources.length
                  ? h('div', { className: 'db-menu-label' }, '已配置')
                  : null,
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
                  {
                    type: 'button',
                    key: demo.id,
                    onClick: () => choose(demo.id),
                  },
                  h('span', { className: `db-type db-type-${TYPE_TONE[demo.type] ?? 'mysql'}` }, typeIcon(demo.type), TYPE_LABEL[demo.type] ?? demo.type),
                  h('b', null, demo.name),
                )),
                h('button', { type: 'button', className: 'db-menu-foot', onClick: () => { setMenu(null); setView('sources') } }, h(Icon, { name: 'sliders', size: 13 }), '管理数据源'),
              )
              : null,
          ),
          h('span', { className: 'db-spacer' }),
          h('button', { type: 'button', className: 'db-btn db-btn-ghost', onClick: openRules, title: '规则库' }, h(Icon, { name: 'sliders', size: 14 }), h('span', { className: 'db-hide-sm' }, '规则')),
          h(
            'div',
            { className: 'db-export-pop' },
            h(
              'button',
              { type: 'button', className: 'db-btn', disabled: !result, onClick: () => setMenu(menu === 'export' ? null : 'export') },
              h(Icon, { name: 'download', size: 14 }),
              h('span', { className: 'db-hide-sm' }, '导出'),
              h(Icon, { name: 'down', size: 11 }),
            ),
            menu === 'export' && result
              ? h(
                'div',
                { className: 'db-menu db-menu-export' },
                h('button', { type: 'button', onClick: () => exportAs('md') }, h(Icon, { name: 'download', size: 13 }), '下载 Markdown 报告'),
                h('button', { type: 'button', onClick: () => exportAs('docx') }, h(Icon, { name: 'download', size: 13 }), '下载 Word 报告'),
                h('button', { type: 'button', onClick: () => exportAs('pdf') }, h(Icon, { name: 'download', size: 13 }), '下载 PDF 报告'),
                h('button', { type: 'button', onClick: () => exportAs('html') }, h(Icon, { name: 'external', size: 13 }), '打开 HTML 报告'),
                h('button', { type: 'button', onClick: () => exportAs('copy') }, h(Icon, { name: 'copy', size: 13 }), '复制结论摘要'),
              )
              : null,
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'db-btn db-btn-primary db-run-btn',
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

        h(
          'div',
          { className: 'db-body' },
          h(
            'nav',
            { className: 'db-rail' },
            VIEWS.map(([key, label, icon]) => h(
              'button',
              {
                type: 'button',
                key,
                className: `db-rail-item ${view === key ? 'is-active' : ''}`,
                onClick: () => {
                  setView(key)
                  if (key === 'rules' && !ruleState.rules.length) loadRules(ruleState.type, ruleState.product)
                  if (key === 'templates' && !templateState.templates.length) loadTemplates(templateState.format)
                  if (key === 'schedule') loadSchedules(true)
                },
              },
              h(Icon, { name: icon, size: 15 }),
              h('span', null, label),
              countsForRail[key] !== null ? h('i', null, countsForRail[key]) : null,
            )),
            h(
              'div',
              { className: 'db-rail-foot' },
              h(
                'button',
                {
                  type: 'button',
                  className: `db-rail-setting ${view === 'settings' ? 'is-active' : ''}`,
                  title: '设置：关于我们 / 更新历史',
                  onClick: () => {
                    setView('settings')
                    if (settingsTab === 'changelog' && !changelog.versions.length) loadChangelog()
                  },
                },
                h(Icon, { name: 'gear', size: 14 }),
                h('span', null, '设置'),
              ),
              h('span', { className: 'db-rail-ver' }, `v${meta?.version ?? '0.1.0'} · 只读`),
            ),
          ),
          h(
            'main',
            { className: 'db-main' },
            booting
              ? h('div', { className: 'db-booting' }, h('span', { className: 'db-spin db-spin-lg' }), '正在读取巡检数据…')
              : error && !result
                ? h(Empty, {
                  icon: 'alert',
                  title: '面板没能连上巡检服务',
                  desc: `${error}。确认插件已经启用，然后重试。`,
                  children: h('button', { type: 'button', className: 'db-btn db-btn-primary', onClick: () => window.location.reload() }, '重新加载'),
                })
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
                    : h(Empty, {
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
                    })
                  : view === 'findings'
                    ? result
                      ? h(Findings, { findings, filters, onFilter: (patch) => setFilters((current) => ({ ...current, ...patch })), onOpen: openFinding })
                      : h(Empty, { icon: 'list', title: '还没有可看的问题清单', desc: '先跑一次巡检。' })
                    : view === 'facts'
                      ? result
                        ? h(Facts, {
                          result,
                          expanded,
                          onToggle: (key) => setExpanded((current) => ({ ...current, [key]: current[key] === false })),
                        })
                        : h(Empty, { icon: 'table', title: '还没有采集明细', desc: '先跑一次巡检。' })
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

    /* ================= 样式 ================= */

    const CSS = `
.db-root {
  --db-bg: var(--dsw-alias-bg-base, #ffffff);
  --db-surface: var(--dsw-alias-bg-layer-1, #ffffff);
  --db-surface2: var(--dsw-alias-bg-layer-2, #f6f7f9);
  --db-surface3: color-mix(in srgb, var(--dsw-alias-bg-layer-2, #f6f7f9) 62%, transparent);
  --db-border: var(--dsw-alias-border-l1, #e6e8ec);
  --db-border2: var(--dsw-alias-border-l2, #d5d9e0);
  --db-text: var(--dsw-alias-label-primary, #17181b);
  --db-text2: var(--dsw-alias-label-secondary, #62666e);
  --db-text3: color-mix(in srgb, var(--db-text2) 58%, transparent);
  --db-accent: color-mix(in oklab, var(--dsw-alias-brand-primary, #0f766e) 64%, #12a3a0);
  --db-accent-2: color-mix(in oklab, var(--dsw-alias-brand-primary, #0f766e) 40%, #57d3c0);
  --db-accent-soft: color-mix(in srgb, var(--db-accent) 10%, transparent);
  --db-track: color-mix(in srgb, var(--db-border2) 55%, transparent);
  --db-high: var(--dsw-alias-state-error-primary, #cf3f3f);
  --db-medium: var(--dsw-alias-state-warn-primary, #bd7b16);
  --db-low: var(--dsw-alias-state-business-primary, #2f6fd0);
  --db-ok: var(--dsw-alias-state-success-primary, #24936a);
  --db-info: color-mix(in srgb, var(--db-text2) 80%, transparent);
  --db-r: 14px;
  --db-shadow: 0 1px 2px rgba(15, 23, 42, .04), 0 10px 28px -18px rgba(15, 23, 42, .35);
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--db-bg);
  color: var(--db-text);
  font: 13px/1.55 "PingFang SC", "Microsoft YaHei", system-ui, -apple-system, sans-serif;
  -webkit-font-smoothing: antialiased;
}
.db-root *, .db-root *::before, .db-root *::after { box-sizing: border-box; }
.db-root :where(button) { font: inherit; color: inherit; border: 0; background: none; cursor: pointer; }
.db-root :where(button:disabled) { cursor: not-allowed; opacity: .5; }
.db-root :where(input) { font: inherit; color: inherit; }
.db-root h3, .db-root h4, .db-root p { margin: 0; }
.db-root b, .db-root em, .db-root i, .db-root span { font-style: normal; }
.db-root code, .db-root pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }

/* 头部 */
.db-head { display: flex; align-items: center; gap: 10px; height: 56px; padding: 0 16px; border-bottom: 1px solid var(--db-border); background: color-mix(in srgb, var(--db-surface) 92%, transparent); flex: none; }
.db-brand { display: flex; align-items: center; gap: 9px; min-width: 0; }
.db-logo { width: 30px; height: 30px; border-radius: 9px; display: grid; place-items: center; color: #fff; background: linear-gradient(145deg, var(--db-accent), color-mix(in oklab, var(--db-accent) 55%, #0b3b4a)); box-shadow: 0 4px 12px -6px var(--db-accent); }
.db-brand-text { display: flex; flex-direction: column; line-height: 1.25; }
.db-brand-text b { font-size: 13.5px; letter-spacing: .2px; }
.db-brand-text span { font-size: 11px; color: var(--db-text3); }
.db-head-sep { width: 1px; height: 20px; background: var(--db-border); margin: 0 2px; flex: none; }
.db-picker { position: relative; min-width: 0; }
.db-picker-btn { display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 10px; border: 1px solid var(--db-border); border-radius: 9px; background: var(--db-surface); max-width: 340px; transition: border-color .15s, box-shadow .15s; }
.db-picker-btn:hover { border-color: var(--db-border2); box-shadow: 0 1px 0 rgba(0,0,0,.02); }
.db-picker-name { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 180px; }
.db-picker-host { font-size: 11px; color: var(--db-text3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 130px; }
.db-spacer { flex: 1; }
.db-hide-sm { display: inline; }

/* 类型徽标 */
.db-type { flex: none; display: inline-flex; align-items: center; gap: 4px; height: 20px; padding: 0 7px 0 4px; border-radius: 6px; font-size: 10.5px; font-weight: 700; letter-spacing: .2px; border: 1px solid transparent; max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-icon { display: inline-flex; width: 13px; height: 13px; flex: none; }
.db-icon svg { width: 13px; height: 13px; display: block; }
.db-field-label { display: inline-flex; align-items: center; gap: 6px; }
.db-type-mysql { color: #b26a00; background: color-mix(in srgb, #f0a30a 13%, transparent); border-color: color-mix(in srgb, #f0a30a 28%, transparent); }
.db-type-pg { color: #2a62b6; background: color-mix(in srgb, #3b82f6 13%, transparent); border-color: color-mix(in srgb, #3b82f6 26%, transparent); }
.db-type-lite { color: #6b53c4; background: color-mix(in srgb, #7c6cf0 13%, transparent); border-color: color-mix(in srgb, #7c6cf0 26%, transparent); }
.db-type-ch { color: #0b7a65; background: color-mix(in srgb, #10a37f 13%, transparent); border-color: color-mix(in srgb, #10a37f 28%, transparent); }
.db-type-redis { color: #b02a2a; background: color-mix(in srgb, #e04a4a 12%, transparent); border-color: color-mix(in srgb, #e04a4a 26%, transparent); }
.db-type-oracle { color: #a83a2b; background: color-mix(in srgb, #c74634 12%, transparent); border-color: color-mix(in srgb, #c74634 26%, transparent); }
.db-type-mssql { color: #a51f1f; background: color-mix(in srgb, #b91c1c 11%, transparent); border-color: color-mix(in srgb, #b91c1c 25%, transparent); }
.db-type-dm { color: #6d28d9; background: color-mix(in srgb, #7c3aed 12%, transparent); border-color: color-mix(in srgb, #7c3aed 26%, transparent); }
.db-type-mongo { color: #15803d; background: color-mix(in srgb, #16a34a 12%, transparent); border-color: color-mix(in srgb, #16a34a 26%, transparent); }
.db-type-db2 { color: #1e40af; background: color-mix(in srgb, #1e40af 11%, transparent); border-color: color-mix(in srgb, #1e40af 24%, transparent); }
.db-type-none { color: var(--db-text3); background: var(--db-surface2); border-color: var(--db-border); }

/* 按钮 */
.db-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 30px; padding: 0 11px; border-radius: 8px; border: 1px solid var(--db-border); background: var(--db-surface); color: var(--db-text); font-size: 12.5px; white-space: nowrap; transition: background .14s, border-color .14s, transform .14s; }
.db-btn:hover:not(:disabled) { background: var(--db-surface2); border-color: var(--db-border2); }
.db-btn:active:not(:disabled) { transform: translateY(.5px); }
.db-btn-primary { background: var(--db-accent); border-color: transparent; color: #fff; font-weight: 600; box-shadow: 0 4px 12px -8px var(--db-accent); }
.db-btn-primary:hover:not(:disabled) { background: color-mix(in oklab, var(--db-accent) 88%, #000); }
.db-btn-ghost { border-color: transparent; background: transparent; }
.db-btn-ghost:hover:not(:disabled) { background: var(--db-surface2); border-color: transparent; }
.db-btn-sm { height: 27px; padding: 0 9px; font-size: 12px; }
.db-btn-xs { height: 24px; padding: 0 8px; font-size: 11.5px; border-radius: 7px; }
.db-run-btn { height: 32px; padding: 0 14px; }
.db-icon-btn { display: inline-grid; place-items: center; width: 28px; height: 28px; border-radius: 7px; color: var(--db-text2); transition: background .14s, color .14s; }
.db-icon-btn:hover { background: var(--db-surface2); color: var(--db-text); }
.db-icon-btn-sm { width: 24px; height: 24px; }

/* 身体 */
.db-body { flex: 1; display: flex; min-height: 0; }
.db-rail { width: 158px; flex: none; display: flex; flex-direction: column; gap: 3px; padding: 14px 10px; border-right: 1px solid var(--db-border); background: color-mix(in srgb, var(--db-surface2) 45%, transparent); }
.db-rail-item { display: flex; align-items: center; gap: 9px; height: 34px; padding: 0 9px; border-radius: 8px; color: var(--db-text2); font-size: 12.5px; text-align: left; transition: background .14s, color .14s; position: relative; }
.db-rail-item span { flex: 1; }
.db-rail-item i { font-size: 11px; color: var(--db-text3); background: var(--db-surface2); border-radius: 999px; padding: 0 6px; line-height: 16px; }
.db-rail-item:hover { background: var(--db-surface2); color: var(--db-text); }
.db-rail-item.is-active { background: var(--db-accent-soft); color: var(--db-accent); font-weight: 600; }
.db-rail-item.is-active i { color: var(--db-accent); background: color-mix(in srgb, var(--db-accent) 12%, transparent); }
.db-rail-item.is-active::before { content: ''; position: absolute; left: -10px; top: 8px; bottom: 8px; width: 2.5px; border-radius: 2px; background: var(--db-accent); }
.db-rail-foot { margin-top: auto; padding: 10px 2px 2px; display: flex; flex-direction: column; gap: 6px; border-top: 1px solid var(--db-border); }
.db-rail-setting { display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 8px; border-radius: 8px; color: var(--db-text2); font-size: 12.5px; text-align: left; transition: background .14s, color .14s; }
.db-rail-setting span { flex: 1; }
.db-rail-setting:hover { background: var(--db-surface2); color: var(--db-text); }
.db-rail-setting.is-active { background: var(--db-accent-soft); color: var(--db-accent); font-weight: 600; }
.db-rail-ver { padding: 0 8px; font-size: 10px; color: var(--db-text3); letter-spacing: .01em; }
.db-main { flex: 1; min-width: 0; overflow-y: auto; padding: 18px 20px 30px; scrollbar-gutter: stable; }
.db-main::-webkit-scrollbar { width: 8px; }
.db-main::-webkit-scrollbar-thumb { background: color-mix(in srgb, var(--db-border2) 70%, transparent); border-radius: 4px; }

/* 卡片 */
.db-card { background: var(--db-surface); border: 1px solid var(--db-border); border-radius: var(--db-r); padding: 15px 16px; box-shadow: var(--db-shadow); min-width: 0; }
.db-card-head { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.db-card-head h3 { font-size: 12.5px; font-weight: 600; letter-spacing: .2px; display: flex; align-items: center; gap: 5px; }
.db-card-head .db-muted { margin-left: auto; }
.db-card-desc { color: var(--db-text2); font-size: 12px; line-height: 1.7; }
.db-muted { color: var(--db-text3); font-size: 11.5px; }
.db-pad { padding: 10px 2px; }
.db-link { font-size: 11.5px; color: var(--db-accent); display: inline-flex; align-items: center; gap: 2px; margin-left: auto; }
.db-link:hover { text-decoration: underline; }

/* 总览 */
.db-overview { display: flex; flex-direction: column; gap: 14px; }
.db-hero { display: grid; grid-template-columns: minmax(230px, 1.05fr) minmax(300px, 1.4fr) minmax(210px, .95fr); gap: 14px; }
.db-dim-card, .db-risk-card { display: flex; flex-direction: column; }
.db-dim-card .db-weight-note, .db-risk-card .db-risk-summary { margin-top: auto; }
.db-score-card { display: flex; flex-direction: column; align-items: center; gap: 10px; position: relative; overflow: hidden; }
.db-score-card::after { content: ''; position: absolute; inset: -40% -55% auto auto; width: 220px; height: 220px; border-radius: 50%; background: radial-gradient(circle, var(--db-accent-soft), transparent 68%); pointer-events: none; }
.db-score-head { width: 100%; display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.db-eyebrow { font-size: 10.5px; letter-spacing: .12em; color: var(--db-text3); text-transform: uppercase; }
.db-score-name { font-size: 12.5px; font-weight: 600; margin-top: 2px; max-width: 170px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-ring { display: flex; flex-direction: column; align-items: center; gap: 2px; }
.db-ring-dial { position: relative; display: grid; place-items: center; }
.db-ring-center { position: absolute; display: flex; flex-direction: column; align-items: center; line-height: 1; }
.db-ring-center b { font-size: 38px; font-weight: 700; letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
.db-ring-center span { font-size: 10.5px; color: var(--db-text3); margin-top: 3px; }
.db-ring-foot { position: static; }
.db-ring-foot em { font-size: 11px; font-weight: 700; padding: 2px 9px; border-radius: 999px; background: var(--db-surface2); color: var(--db-text2); }
.db-score-meta { display: flex; flex-direction: column; align-items: center; gap: 2px; font-size: 11px; color: var(--db-text3); text-align: center; }
.db-up { color: var(--db-ok); }
.db-down { color: var(--db-high); }
.db-demo-note { font-size: 10px; color: var(--db-medium); background: color-mix(in srgb, var(--db-medium) 10%, transparent); border-radius: 5px; padding: 1px 7px; }

.db-dims { display: flex; flex-direction: column; gap: 9px; }
.db-dim { display: grid; grid-template-columns: 40px 1fr 30px auto; align-items: center; gap: 8px; }
.db-dim-name { font-size: 11.5px; color: var(--db-text2); white-space: nowrap; }
.db-dim-bar { height: 6px; border-radius: 99px; background: var(--db-surface2); overflow: hidden; }
.db-dim-bar i { display: block; height: 100%; border-radius: inherit; transition: width 800ms cubic-bezier(.22,.61,.36,1); }
.db-dim-score { text-align: right; font-size: 12px; font-variant-numeric: tabular-nums; }
.db-dim-counts { display: flex; gap: 5px; min-width: 66px; justify-content: flex-end; }
.db-dim-counts em, .db-run-counts em { font-size: 10px; padding: 0 5px; border-radius: 4px; line-height: 15px; }
.db-c-high { color: var(--db-high); background: color-mix(in srgb, var(--db-high) 10%, transparent); }
.db-c-medium { color: var(--db-medium); background: color-mix(in srgb, var(--db-medium) 12%, transparent); }
.db-c-low { color: var(--db-low); background: color-mix(in srgb, var(--db-low) 10%, transparent); }
.db-weight-note { display: flex; flex-wrap: wrap; gap: 4px 10px; margin-top: 12px; padding-top: 10px; border-top: 1px dashed var(--db-border); font-size: 10px; color: var(--db-text3); }

.db-risk-bar { display: flex; height: 8px; border-radius: 99px; overflow: hidden; background: var(--db-surface2); margin-bottom: 12px; }
.db-risk-bar i { display: block; height: 100%; }
.db-risk-tiles { display: grid; grid-template-columns: repeat(2, 1fr); gap: 7px; }
.db-risk-tile { display: flex; align-items: center; gap: 6px; padding: 7px 9px; border-radius: 9px; border: 1px solid var(--db-border); background: var(--db-surface); text-align: left; transition: border-color .14s, background .14s; }
.db-risk-tile:hover { border-color: var(--db-border2); background: var(--db-surface2); }
.db-risk-tile i { width: 7px; height: 7px; border-radius: 50%; flex: none; }
.db-risk-tile b { font-size: 15px; font-variant-numeric: tabular-nums; }
.db-risk-tile span { font-size: 10.5px; color: var(--db-text3); }
.db-risk-summary { margin-top: 11px; font-size: 11.5px; color: var(--db-text2); line-height: 1.6; }

.db-grid-2 { display: grid; grid-template-columns: 1.35fr 1fr; gap: 14px; }
.db-top-list { display: flex; flex-direction: column; gap: 2px; }
.db-top-row { display: grid; grid-template-columns: 6px 1fr auto; align-items: center; gap: 10px; padding: 9px 6px; border-radius: 8px; text-align: left; border-bottom: 1px solid transparent; }
.db-top-row:hover { background: var(--db-surface2); }
.db-top-row i { width: 6px; height: 6px; border-radius: 50%; }
.db-top-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.db-top-main b { font-size: 12px; font-weight: 600; }
.db-top-main em { font-size: 11px; color: var(--db-text3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-top-dim { font-size: 10.5px; color: var(--db-text3); border: 1px solid var(--db-border); border-radius: 5px; padding: 0 6px; }

.db-metrics { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
.db-metric-foot { margin-top: auto; padding-top: 10px; display: flex; align-items: center; gap: 12px; border-top: 1px dashed var(--db-border); font-size: 10px; color: var(--db-text3); }
.db-metric-foot span { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.db-metric-foot .db-dot { position: static; margin: 0; }
.db-metric-foot em { margin-left: auto; font-style: normal; color: var(--db-text3); }
.db-metric-card { display: flex; flex-direction: column; }
.db-metric { position: relative; padding: 9px 10px; border-radius: 9px; background: var(--db-surface2); display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.db-metric-label { font-size: 10.5px; color: var(--db-text3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.db-metric b { font-size: 16px; font-weight: 650; font-variant-numeric: tabular-nums; letter-spacing: -.01em; }
.db-metric em { font-size: 10px; color: var(--db-text3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.db-dot { position: absolute; top: 9px; right: 9px; width: 5px; height: 5px; border-radius: 50%; }

.db-kv { display: flex; flex-direction: column; }
.db-kv-row { display: grid; grid-template-columns: 120px 1fr; gap: 10px; padding: 6px 0; border-bottom: 1px dashed var(--db-border); font-size: 12px; }
.db-kv-row:last-child { border-bottom: 0; }
.db-kv-row span { color: var(--db-text3); }
.db-kv-row b { font-weight: 500; overflow-wrap: anywhere; }
.db-export-card { display: flex; flex-direction: column; }
.db-export-actions { display: flex; flex-wrap: wrap; gap: 7px; margin-top: auto; padding-top: 12px; }
.db-warn-inline { margin-top: 8px; font-size: 11px; color: var(--db-medium); }

/* 徽标 */
.db-tag { display: inline-flex; align-items: center; height: 19px; padding: 0 7px; border-radius: 5px; font-size: 10.5px; font-weight: 700; white-space: nowrap; border: 1px solid transparent; }
.db-tone-high { color: var(--db-high); background: color-mix(in srgb, var(--db-high) 11%, transparent); border-color: color-mix(in srgb, var(--db-high) 24%, transparent); }
.db-tone-medium { color: var(--db-medium); background: color-mix(in srgb, var(--db-medium) 12%, transparent); border-color: color-mix(in srgb, var(--db-medium) 24%, transparent); }
.db-tone-low { color: var(--db-low); background: color-mix(in srgb, var(--db-low) 10%, transparent); border-color: color-mix(in srgb, var(--db-low) 22%, transparent); }
.db-tone-info { color: var(--db-text2); background: var(--db-surface2); border-color: var(--db-border); }
.db-tone-ok { color: var(--db-ok); background: color-mix(in srgb, var(--db-ok) 11%, transparent); border-color: color-mix(in srgb, var(--db-ok) 22%, transparent); }
.db-tone-custom { color: var(--db-accent); background: var(--db-accent-soft); border-color: color-mix(in srgb, var(--db-accent) 22%, transparent); }
.db-tone-high.db-dot, .db-dot.db-tone-high { background: var(--db-high); border: 0; }
.db-dot.db-tone-medium { background: var(--db-medium); border: 0; }
.db-dot.db-tone-ok { background: var(--db-ok); border: 0; }
.db-risk-bar .db-tone-high, .db-top-row .db-tone-high, .db-risk-tile .db-tone-high { background: var(--db-high); border: 0; color: transparent; }
.db-risk-bar .db-tone-medium, .db-top-row .db-tone-medium, .db-risk-tile .db-tone-medium { background: var(--db-medium); border: 0; color: transparent; }
.db-risk-bar .db-tone-low, .db-top-row .db-tone-low, .db-risk-tile .db-tone-low { background: var(--db-low); border: 0; color: transparent; }
.db-risk-bar .db-tone-info, .db-top-row .db-tone-info, .db-risk-tile .db-tone-info { background: var(--db-text3); border: 0; color: transparent; }
.db-dim-bar .db-tone-ok { background: var(--db-ok); }
.db-dim-bar .db-tone-medium { background: var(--db-medium); }
.db-dim-bar .db-tone-high { background: var(--db-high); }
.db-grade-healthy .db-ring-foot em { color: var(--db-ok); background: color-mix(in srgb, var(--db-ok) 12%, transparent); }
.db-grade-low .db-ring-foot em { color: var(--db-low); background: color-mix(in srgb, var(--db-low) 12%, transparent); }
.db-grade-medium .db-ring-foot em { color: var(--db-medium); background: color-mix(in srgb, var(--db-medium) 12%, transparent); }
.db-grade-high .db-ring-foot em, .db-grade-critical .db-ring-foot em { color: var(--db-high); background: color-mix(in srgb, var(--db-high) 12%, transparent); }

/* 工具条 */
.db-toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; }
.db-seg { display: inline-flex; padding: 2px; gap: 2px; background: var(--db-surface2); border-radius: 9px; }
.db-seg button { display: inline-flex; align-items: center; gap: 5px; height: 27px; padding: 0 9px; border-radius: 7px; font-size: 12px; color: var(--db-text2); }
.db-seg button i { font-size: 10px; color: var(--db-text3); }
.db-seg button:hover { color: var(--db-text); }
.db-seg button.is-active { background: var(--db-surface); color: var(--db-text); font-weight: 600; box-shadow: 0 1px 2px rgba(15,23,42,.08); }
.db-seg-block { display: flex; margin-bottom: 14px; }
.db-seg-block button { flex: 1; justify-content: center; height: 30px; }
.db-search { display: flex; align-items: center; gap: 6px; height: 30px; padding: 0 9px; border: 1px solid var(--db-border); border-radius: 8px; background: var(--db-surface); color: var(--db-text3); flex: 1; min-width: 150px; max-width: 260px; }
.db-search:focus-within { border-color: var(--db-accent); box-shadow: 0 0 0 3px var(--db-accent-soft); }
.db-search input { flex: 1; min-width: 0; border: 0; outline: 0; background: none; font-size: 12px; }
.db-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
.db-chips button { height: 24px; padding: 0 9px; border-radius: 999px; border: 1px solid var(--db-border); font-size: 11.5px; color: var(--db-text2); background: var(--db-surface); }
.db-chips button:hover { border-color: var(--db-border2); }
.db-chips button.is-on { background: var(--db-accent-soft); border-color: color-mix(in srgb, var(--db-accent) 30%, transparent); color: var(--db-accent); font-weight: 600; }

/* 问题清单 */
.db-issue-list { display: flex; flex-direction: column; gap: 8px; }
.db-issue { display: grid; grid-template-columns: 52px 1fr auto 16px; align-items: center; gap: 12px; padding: 12px 14px; border: 1px solid var(--db-border); border-radius: 12px; background: var(--db-surface); text-align: left; transition: border-color .14s, transform .14s, box-shadow .14s; }
.db-issue:hover { border-color: color-mix(in srgb, var(--db-accent) 34%, var(--db-border)); box-shadow: 0 6px 20px -16px var(--db-accent); transform: translateY(-1px); }
.db-issue-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.db-issue-main b { font-size: 12.8px; font-weight: 600; }
.db-issue-main em { font-size: 11.5px; color: var(--db-text2); line-height: 1.55; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.db-issue-main code { font-size: 10.5px; color: var(--db-text3); background: var(--db-surface2); border-radius: 4px; padding: 1px 5px; max-width: max-content; max-height: 18px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.db-issue-meta { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; }
.db-issue-meta i { font-size: 10.5px; color: var(--db-text2); background: var(--db-surface2); border-radius: 4px; padding: 0 6px; }
.db-issue-meta small { font-size: 9.5px; color: var(--db-text3); }
.db-issue > svg { color: var(--db-text3); }

/* 明细 */
.db-facts { display: flex; flex-direction: column; gap: 10px; }
.db-chapter { padding: 0; overflow: hidden; }
.db-chapter-head { display: flex; align-items: center; gap: 9px; width: 100%; padding: 13px 16px; text-align: left; }
.db-chapter-head:hover { background: var(--db-surface2); }
.db-chapter-head h3 { font-size: 12.5px; font-weight: 600; }
.db-chapter-head .db-muted { margin-left: auto; }
.db-chapter > .db-kv, .db-chapter > .db-table-wrap, .db-chapter > .db-pad { padding: 2px 16px 14px; }
.db-table-wrap { overflow-x: auto; }
.db-table { width: 100%; border-collapse: collapse; font-size: 11.5px; }
.db-table th { text-align: left; font-weight: 600; color: var(--db-text3); padding: 6px 8px; border-bottom: 1px solid var(--db-border); white-space: nowrap; background: var(--db-surface2); }
.db-table td { padding: 6px 8px; border-bottom: 1px dashed var(--db-border); max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-table tr:last-child td { border-bottom: 0; }
.db-warn-card { border-color: color-mix(in srgb, var(--db-medium) 30%, var(--db-border)); }
.db-warn-card ul { margin: 0; padding-left: 18px; font-size: 11.5px; color: var(--db-text2); display: flex; flex-direction: column; gap: 4px; }

/* 历史 */
.db-history { display: flex; flex-direction: column; gap: 14px; }
.db-trend { display: flex; flex-direction: column; gap: 6px; }
.db-trend svg { width: 100%; height: 132px; display: block; }
.db-trend circle.db-tone-high { fill: var(--db-high); }
.db-trend circle.db-tone-medium { fill: var(--db-medium); }
.db-trend circle.db-tone-low { fill: var(--db-low); }
.db-trend circle.db-tone-ok { fill: var(--db-ok); }
.db-trend-foot { display: flex; justify-content: space-between; font-size: 10.5px; color: var(--db-text3); }
.db-trend-empty { padding: 26px 0; text-align: center; font-size: 12px; color: var(--db-text3); }
.db-run-list { display: flex; flex-direction: column; gap: 7px; }
.db-run { display: grid; grid-template-columns: 46px 1fr auto auto auto; align-items: center; gap: 12px; padding: 9px 12px; border: 1px solid var(--db-border); border-radius: 11px; background: var(--db-surface); }
.db-run:hover { border-color: var(--db-border2); }
.db-run-score { font-size: 17px; font-weight: 700; font-variant-numeric: tabular-nums; text-align: center; }
.db-grade-healthy .db-run-score, .db-run-score.db-grade-healthy { color: var(--db-ok); }
.db-run-score.db-grade-low { color: var(--db-low); }
.db-run-score.db-grade-medium { color: var(--db-medium); }
.db-run-score.db-grade-high, .db-run-score.db-grade-critical { color: var(--db-high); }
.db-run-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.db-run-main b { font-size: 12.5px; display: flex; align-items: center; gap: 6px; }
.db-run-main span { font-size: 10.5px; color: var(--db-text3); }
.db-run-counts { display: flex; gap: 5px; }
.db-run-actions { display: flex; align-items: center; gap: 4px; }
.db-demo-chip { font-size: 9.5px; color: var(--db-medium); border: 1px solid color-mix(in srgb, var(--db-medium) 30%, transparent); border-radius: 4px; padding: 0 4px; }

/* 数据源 */
.db-sources { display: flex; flex-direction: column; gap: 14px; }
.db-source-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.db-source-head h3 { font-size: 14px; font-weight: 650; }
.db-source-head p { margin-top: 3px; font-size: 11.5px; color: var(--db-text3); }
.db-source-head-sub { margin-top: 6px; }
.db-sources-body { display: flex; flex-direction: column; gap: 14px; }
.db-head-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.db-head-actions .db-search-sm { margin-left: 0; }
.db-search-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.db-search-row .db-search { max-width: 320px; }
.db-search-row .db-muted { margin-left: auto; }
.db-search-empty { padding: 18px 12px; border: 1px dashed var(--db-border); border-radius: 10px; color: var(--db-text3); font-size: 12px; text-align: center; }
.db-source-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 10px; }
.db-source { display: flex; flex-direction: column; gap: 6px; padding: 13px 14px; border: 1px solid var(--db-border); border-radius: 12px; background: var(--db-surface); }
.db-source:hover { border-color: var(--db-border2); }
.db-source-top { display: flex; align-items: center; gap: 7px; }
.db-source-top b { font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-source-top .db-tag { margin-left: auto; }
.db-source-host { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 11.5px; color: var(--db-text2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-source-meta { display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: 10.5px; color: var(--db-text3); }
.db-source-note { font-size: 11px; color: var(--db-text3); }
.db-source-actions { display: flex; align-items: center; gap: 5px; margin-top: 4px; }
.db-test-result { font-size: 11px; border-radius: 7px; padding: 6px 9px; margin-top: 4px; }
.db-test-result.is-ok { color: var(--db-ok); background: color-mix(in srgb, var(--db-ok) 9%, transparent); }
.db-test-result.is-bad { color: var(--db-high); background: color-mix(in srgb, var(--db-high) 9%, transparent); }
.db-demo-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 9px; }
.db-demo { display: flex; flex-direction: column; align-items: flex-start; gap: 3px; padding: 12px; border: 1px dashed var(--db-border2); border-radius: 11px; background: color-mix(in srgb, var(--db-surface2) 40%, transparent); text-align: left; transition: border-color .14s, background .14s; }
.db-demo:hover { border-color: var(--db-accent); background: var(--db-accent-soft); }
.db-demo b { font-size: 12.5px; }
.db-demo em { font-size: 10.5px; color: var(--db-text3); font-family: ui-monospace, Menlo, monospace; }
.db-demo-go { margin-top: 4px; font-size: 11px; color: var(--db-accent); display: inline-flex; align-items: center; gap: 3px; }
.db-driver-strip { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 11px; color: var(--db-text3); border-top: 1px dashed var(--db-border); padding-top: 10px; }
.db-driver-strip i { font-size: 10.5px; padding: 0 6px; border-radius: 4px; background: var(--db-surface2); }
.db-driver-strip i.is-ok { color: var(--db-ok); }
.db-driver-strip i.is-bad { color: var(--db-high); }
.db-driver-strip em { font-size: 10.5px; }

/* 空状态 / 骨架 */
.db-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 56px 24px; text-align: center; }
.db-empty-icon { width: 52px; height: 52px; border-radius: 15px; display: grid; place-items: center; color: var(--db-accent); background: var(--db-accent-soft); border: 1px solid color-mix(in srgb, var(--db-accent) 18%, transparent); }
.db-empty h3 { font-size: 14px; font-weight: 650; margin-top: 4px; }
.db-empty p { font-size: 12px; color: var(--db-text3); max-width: 380px; line-height: 1.7; }
.db-empty-actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; margin-top: 6px; }
.db-booting { display: flex; align-items: center; justify-content: center; gap: 9px; height: 220px; font-size: 12px; color: var(--db-text3); }
.db-spin { width: 13px; height: 13px; border-radius: 50%; border: 2px solid color-mix(in srgb, currentColor 25%, transparent); border-top-color: currentColor; animation: db-spin .7s linear infinite; display: inline-block; }
.db-spin-lg { width: 18px; height: 18px; }
@keyframes db-spin { to { transform: rotate(360deg); } }

/* 抽屉 */
.db-drawer-mask { position: absolute; inset: 0; z-index: 40; background: rgba(9, 14, 24, .28); display: flex; justify-content: flex-end; animation: db-fade .16s ease-out; }
.db-drawer { width: min(486px, 94vw); height: 100%; background: var(--db-surface); border-left: 1px solid var(--db-border); display: flex; flex-direction: column; box-shadow: -24px 0 60px -40px rgba(0,0,0,.5); animation: db-slide .2s ease-out; }
.db-drawer-head { display: flex; align-items: flex-start; gap: 10px; padding: 16px 16px 12px; border-bottom: 1px solid var(--db-border); }
.db-drawer-head > div { min-width: 0; }
.db-drawer-tags { display: flex; align-items: center; gap: 7px; font-size: 11px; color: var(--db-text3); margin-bottom: 5px; }
.db-drawer-head h3 { font-size: 15px; font-weight: 650; line-height: 1.45; }
.db-drawer-head code { display: inline-block; margin-top: 5px; font-size: 10px; color: var(--db-text3); background: var(--db-surface2); padding: 1px 6px; border-radius: 4px; }
.db-drawer-head .db-icon-btn { margin-left: auto; }
.db-drawer-body { flex: 1; overflow-y: auto; padding: 14px 16px 22px; display: flex; flex-direction: column; gap: 16px; }
.db-drawer-body h4 { font-size: 11px; letter-spacing: .04em; color: var(--db-text3); margin-bottom: 6px; }
.db-drawer-body p { font-size: 12.5px; line-height: 1.8; color: var(--db-text); }
.db-evidence { margin: 0; padding: 9px 11px; border-radius: 8px; background: var(--db-surface2); color: var(--db-text2); font-size: 11px; line-height: 1.7; white-space: pre-wrap; overflow-wrap: anywhere; }
.db-code-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
.db-code-head h4 { margin: 0; }
.db-sql { margin: 0; padding: 12px; border-radius: 9px; background: color-mix(in srgb, var(--db-text) 94%, #000); color: color-mix(in srgb, var(--db-bg) 88%, #9fe9df); font-size: 11px; line-height: 1.75; white-space: pre-wrap; overflow-wrap: anywhere; }
.db-drawer-foot { display: flex; align-items: center; justify-content: space-between; padding: 10px 14px; border-top: 1px solid var(--db-border); font-size: 11px; color: var(--db-text3); }
.db-drawer-foot > div { display: flex; gap: 6px; }

/* 弹窗 */
.db-mask { position: absolute; inset: 0; z-index: 50; background: rgba(9, 14, 24, .34); display: grid; place-items: center; padding: 22px; animation: db-fade .16s ease-out; }
.db-dialog { width: min(540px, 96vw); max-height: 92vh; background: var(--db-surface); border: 1px solid var(--db-border); border-radius: 16px; display: flex; flex-direction: column; box-shadow: 0 40px 90px -50px rgba(0,0,0,.6); animation: db-pop .18s ease-out; }
.db-dialog-wide { width: min(680px, 96vw); }
.db-dialog-head { display: flex; align-items: center; justify-content: space-between; padding: 15px 18px 12px; border-bottom: 1px solid var(--db-border); }
.db-dialog-head h3 { font-size: 14px; font-weight: 650; }
.db-dialog-body { padding: 16px 18px; overflow-y: auto; }
.db-dialog-foot { display: flex; align-items: center; gap: 8px; padding: 12px 18px 15px; border-top: 1px solid var(--db-border); }
.db-field { display: flex; flex-direction: column; gap: 5px; margin-bottom: 11px; }
.db-field > span { font-size: 11px; color: var(--db-text3); }
.db-field input { height: 32px; padding: 0 10px; border: 1px solid var(--db-border); border-radius: 8px; background: var(--db-surface); outline: 0; font-size: 12.5px; }
.db-field input:focus { border-color: var(--db-accent); box-shadow: 0 0 0 3px var(--db-accent-soft); }
.db-row { display: flex; gap: 10px; }
.db-field-grow { flex: 1; min-width: 0; }
.db-field-port { width: 106px; flex: none; }
.db-check { display: inline-flex; align-items: center; gap: 7px; font-size: 12px; color: var(--db-text2); padding-bottom: 12px; }
.db-check input { width: 14px; height: 14px; accent-color: var(--db-accent); }
.db-tip { font-size: 10.5px; color: var(--db-text3); line-height: 1.6; margin-top: 6px; }
.db-rule-body { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; align-content: start; }
.db-rule-group h4 { display: flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 650; color: var(--db-text2); margin-bottom: 6px; }
.db-rule-group h4 em { font-size: 10px; color: var(--db-text3); font-weight: 400; }
.db-rule { display: flex; gap: 7px; align-items: baseline; padding: 5px 0; border-bottom: 1px dashed var(--db-border); font-size: 11.5px; }
.db-rule code { font-size: 9.5px; color: var(--db-text3); flex: none; }
.db-rule span { color: var(--db-text2); }

/* 规则库页面 */
.db-rules-page { display: flex; flex-direction: column; gap: 12px; }
.db-rules-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; flex-wrap: wrap; }
.db-rules-head h3 { font-size: 15px; font-weight: 650; }
.db-rules-head p { margin-top: 3px; font-size: 11.5px; color: var(--db-text3); line-height: 1.6; }
.db-rule-stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
.db-rule-stat { display: flex; flex-direction: column; gap: 2px; padding: 10px 12px; border: 1px solid var(--db-border); border-radius: 11px; background: var(--db-surface); }
.db-rule-stat b { font-size: 17px; font-variant-numeric: tabular-nums; }
.db-rule-stat span { font-size: 10.5px; color: var(--db-text3); }
.db-rule-stat.is-custom { border-color: color-mix(in srgb, var(--db-accent) 45%, var(--db-border)); background: color-mix(in srgb, var(--db-accent) 5%, var(--db-surface)); }
.db-rules-toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.db-rules-toolbar .db-seg { flex-wrap: wrap; }
.db-search-sm { max-width: 240px; margin-left: auto; }
.db-rule-table { width: 100%; border-collapse: collapse; table-layout: fixed; border: 1px solid var(--db-border); border-radius: 11px; background: var(--db-surface); overflow: hidden; }
.db-rule-table col.c-switch { width: 46px; }
.db-rule-table col.c-id { width: 132px; }
.db-rule-table col.c-dim { width: 84px; }
.db-rule-table col.c-sev { width: 76px; }
.db-rule-table col.c-override { width: 124px; }
.db-rule-table th, .db-rule-table td { padding: 8px 10px; border-bottom: 1px solid var(--db-border); text-align: left; font-size: 11.5px; vertical-align: middle; }
.db-rule-table thead th { background: var(--db-surface3); color: var(--db-text3); font-size: 10.5px; font-weight: 600; }
.db-rule-table thead tr + tr th { padding: 0 6px 7px; }
.db-rule-table tbody tr:last-child td { border-bottom: 0; }
.db-rule-table tbody tr:hover { background: var(--db-surface3); }
.db-rule-table tr.is-off { opacity: .58; }
.db-rule-table tr.is-skip { opacity: .5; }
.db-rule-table code { font-size: 10px; color: var(--db-text3); }
.db-rule-name { display: block; font-size: 12.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.db-rule-flags { display: block; margin-top: 2px; font-size: 10px; color: var(--db-text3); }
.db-rule-flags em + em { margin-left: 6px; }
.db-rule-flags em { font-style: normal; color: var(--db-accent); }
.db-rule-filter { width: 100%; height: 24px; padding: 0 6px; border: 1px solid var(--db-border); border-radius: 6px; background: var(--db-surface); color: var(--db-text2); font-size: 10.5px; outline: 0; }
.db-rule-filter:focus { border-color: var(--db-accent); }
select.db-rule-filter { padding-right: 2px; cursor: pointer; }
.db-rule-product > span { margin-right: 5px; font-size: 10.5px; color: var(--db-text3); }
.db-rule-skip { padding: 1px 5px; border: 1px dashed var(--db-border2); border-radius: 5px; font-style: normal; font-size: 9.5px; color: var(--db-text3); }
.db-switch { flex: none; width: 34px; height: 19px; padding: 2px; border-radius: 999px; background: color-mix(in srgb, var(--db-text3) 45%, transparent); transition: background .16s; }
.db-switch i { display: block; width: 15px; height: 15px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.28); transition: transform .16s; }
.db-switch.is-on { background: var(--db-accent); }
.db-switch.is-on i { transform: translateX(15px); }
.db-select { position: relative; display: inline-flex; align-items: center; flex: none; }
.db-select select { appearance: none; height: 26px; padding: 0 22px 0 9px; border: 1px solid var(--db-border); border-radius: 7px; background: var(--db-surface); font-size: 11px; color: var(--db-text2); cursor: pointer; }
.db-select svg { position: absolute; right: 6px; pointer-events: none; color: var(--db-text3); }
.db-select select:disabled { opacity: .5; cursor: default; }
.db-tip-inline { display: flex; align-items: center; gap: 5px; margin: -6px 0 12px; padding: 7px 9px; border-radius: 8px; background: var(--db-accent-soft); color: color-mix(in srgb, var(--db-accent) 72%, var(--db-text2)); }
.db-field select { height: 32px; padding: 0 10px; border: 1px solid var(--db-border); border-radius: 8px; background: var(--db-surface); outline: 0; font-size: 12.5px; color: var(--db-text); }
.db-field select:focus { border-color: var(--db-accent); box-shadow: 0 0 0 3px var(--db-accent-soft); }
.db-field input[type=time], .db-field input[type=datetime-local], .db-field input[type=number] { font-variant-numeric: tabular-nums; }

/* 定时巡检 */
.db-sched-page { display: flex; flex-direction: column; gap: 14px; }
.db-sched-page .db-rule-stat b { font-size: 15px; }
.db-sched-page .db-rule-stat b.db-sched-next { font-size: 14px; color: var(--db-accent); }
.db-sched-row { align-items: flex-start !important; padding: 11px 12px !important; }
.db-sched-row .db-switch { margin-top: 3px; }
.db-sched-text { flex: 1; min-width: 0; }
.db-sched-text > div { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; }
.db-sched-text code { font-size: 10.5px; color: var(--db-accent); background: var(--db-accent-soft); border-radius: 5px; padding: 1px 6px; }
.db-sched-text code::before { content: '⏱'; margin-right: 4px; font-size: 10px; }
.db-sched-live { font-size: 10px; color: var(--db-accent); }
.db-sched-live::before { content: ''; display: inline-block; width: 6px; height: 6px; margin-right: 5px; border-radius: 50%; background: var(--db-accent); animation: db-pulse 1s infinite; }
.db-sched-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-top: 3px; font-size: 11px; color: var(--db-text3); }
.db-sched-meta em { font-style: normal; }
.db-sched-meta em::before { content: '·'; margin-right: 6px; color: var(--db-text3); }
.db-sched-meta .db-type { font-size: 10px; padding: 0 5px; }
.db-sched-error { margin: 4px 0 0; font-size: 11px; color: var(--db-high); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.db-sched-next-cell { flex: none; width: 92px; text-align: right; font-size: 12px; font-variant-numeric: tabular-nums; color: var(--db-text2); }
.db-sched-next-cell.is-running { color: var(--db-accent); }
.db-sched-actions { display: flex; align-items: center; gap: 6px; flex: none; }
.db-sched-history .db-table td:last-child { text-align: right; }
.db-weekdays { display: flex; gap: 4px; flex-wrap: wrap; }
.db-weekdays button { width: 34px; height: 30px; border-radius: 8px; border: 1px solid var(--db-border); background: var(--db-surface); font-size: 12px; color: var(--db-text2); }
.db-weekdays button:hover { border-color: var(--db-border2); }
.db-weekdays button.is-on { background: var(--db-accent-soft); border-color: color-mix(in srgb, var(--db-accent) 35%, transparent); color: var(--db-accent); font-weight: 600; }
.db-chip-schedule { color: var(--db-accent); border-color: color-mix(in srgb, var(--db-accent) 30%, transparent); margin-left: 4px; }
@keyframes db-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .25; } }
@media (max-width: 760px) {
  .db-sched-row { flex-wrap: wrap; }
  .db-sched-next-cell { width: auto; text-align: left; margin-left: 46px; }
  .db-sched-actions { margin-left: 46px; }
}

/* 报告模板 */
.db-tpl-page { display: flex; flex-direction: column; gap: 12px; }
.db-tpl-presets { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 8px; }
.db-tpl-preset { position: relative; display: flex; flex-direction: column; min-width: 0; border: 1px solid var(--db-border); border-radius: 11px; background: var(--db-surface); overflow: hidden; transition: border-color .14s, background .14s; }
.db-tpl-preset:hover { border-color: var(--db-border2); }
.db-tpl-preset.is-active { border-color: color-mix(in srgb, var(--db-accent) 55%, var(--db-border)); background: color-mix(in srgb, var(--db-accent) 6%, var(--db-surface)); }
.db-tpl-preset-select { display: grid; grid-template-columns: 10px minmax(0, 1fr); align-items: center; gap: 2px 8px; width: 100%; flex: 1; padding: 10px 12px 6px; text-align: left; }
.db-tpl-preset-dot { width: 10px; height: 10px; border-radius: 50%; grid-row: span 2; }
.db-tpl-preset-select > b { font-size: 12px; font-weight: 650; }
.db-tpl-preset-select > span { font-size: 10px; color: var(--db-text3); }
.db-tpl-preset > em { position: absolute; top: 6px; right: 8px; font-style: normal; font-size: 9px; color: var(--db-accent); pointer-events: none; }
.db-tpl-preset-actions { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-height: 27px; padding: 0 8px 7px 30px; }
.db-tpl-preset-actions > span, .db-tpl-preset-actions > small { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 9px; color: var(--db-text3); }
.db-tpl-preset-actions > small { color: var(--db-accent); }
.db-tpl-preset-preview { display: inline-flex; align-items: center; justify-content: center; gap: 4px; flex: none; padding: 3px 7px; border-radius: 6px; color: var(--db-accent); font-size: 10px; }
.db-tpl-preset-preview:hover { background: var(--db-accent-soft); }
.db-tpl-preset-select:focus-visible, .db-tpl-preset-preview:focus-visible { outline: 2px solid var(--db-accent); outline-offset: -2px; }
.db-tpl-tabs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
.db-tpl-tab { display: flex; flex-direction: column; gap: 2px; padding: 10px 12px; border: 1px solid var(--db-border); border-radius: 11px; background: var(--db-surface); text-align: left; }
.db-tpl-tab:hover { border-color: var(--db-border2); }
.db-tpl-tab.is-active { border-color: color-mix(in srgb, var(--db-accent) 55%, var(--db-border)); background: color-mix(in srgb, var(--db-accent) 6%, var(--db-surface)); }
.db-tpl-tab b { font-size: 12.5px; font-weight: 650; }
.db-tpl-tab span { font-size: 10.5px; color: var(--db-text3); }
.db-tpl-tab em { align-self: flex-start; margin-top: 2px; font-style: normal; font-size: 10px; color: var(--db-accent); }
/* 设置：关于 / 更新历史 */
.db-settings { display: flex; flex-direction: column; gap: 14px; max-width: 820px; }
.db-settings-tabs { display: flex; gap: 8px; }
.db-settings-tab { display: inline-flex; align-items: center; gap: 6px; padding: 7px 14px; border: 1px solid var(--db-border); border-radius: 9px; background: var(--db-surface); font-size: 12.5px; color: var(--db-text2); }
.db-settings-tab:hover { border-color: var(--db-border2); color: var(--db-text); }
.db-settings-tab.is-active { border-color: color-mix(in srgb, var(--db-accent) 55%, var(--db-border)); background: color-mix(in srgb, var(--db-accent) 7%, var(--db-surface)); color: var(--db-accent); font-weight: 600; }
.db-about { display: flex; flex-direction: column; gap: 14px; }
.db-about-hero { display: flex; gap: 16px; align-items: flex-start; padding: 20px; border: 1px solid var(--db-border); border-radius: var(--db-r); background: var(--db-surface); }
.db-about-logo { flex: none; width: 56px; height: 56px; border-radius: 14px; display: grid; place-items: center; color: var(--db-accent); background: var(--db-accent-soft); border: 1px solid color-mix(in srgb, var(--db-accent) 18%, transparent); }
.db-about-hero h2 { font-size: 17px; font-weight: 680; margin-bottom: 6px; }
.db-about-hero p { font-size: 12.5px; color: var(--db-text2); line-height: 1.75; }
.db-about-ver { display: flex; align-items: center; gap: 8px; margin-top: 10px; font-size: 11px; color: var(--db-text3); }
.db-about-stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }
.db-about-stat { display: flex; flex-direction: column; gap: 3px; padding: 14px 16px; border: 1px solid var(--db-border); border-radius: 11px; background: var(--db-surface); }
.db-about-stat b { font-size: 18px; font-weight: 700; color: var(--db-accent); font-variant-numeric: tabular-nums; }
.db-about-stat span { font-size: 11px; color: var(--db-text3); }
.db-about-block { padding: 16px 18px; border: 1px solid var(--db-border); border-radius: 11px; background: var(--db-surface); }
.db-about-block h3 { font-size: 13px; font-weight: 650; margin-bottom: 8px; }
.db-about-block p { font-size: 12.5px; color: var(--db-text2); line-height: 1.75; }
.db-about-link { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px !important; color: var(--db-accent) !important; }
.db-about-note { margin-top: 6px; font-size: 11px !important; color: var(--db-text3) !important; }
.db-about-contact { display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 18px 20px; border: 1px solid var(--db-border); border-radius: var(--db-r); background: var(--db-surface); }
.db-about-contact h3 { font-size: 13px; font-weight: 650; margin-bottom: 6px; }
.db-about-contact p { font-size: 12.5px; color: var(--db-text2); line-height: 1.7; max-width: 460px; }
.db-about-qr { flex: none; width: 128px; height: 128px; border-radius: 10px; border: 1px solid var(--db-border); object-fit: contain; background: #fff; }
.db-change-list { display: flex; flex-direction: column; gap: 12px; }
.db-change-item { border: 1px solid var(--db-border); border-radius: var(--db-r); background: var(--db-surface); overflow: hidden; }
.db-change-head { display: flex; align-items: center; gap: 9px; padding: 12px 16px; border-bottom: 1px solid var(--db-border); background: color-mix(in srgb, var(--db-surface2) 60%, transparent); }
.db-change-ver { font-size: 13.5px; font-weight: 700; font-variant-numeric: tabular-nums; }
.db-change-date { font-size: 11px; color: var(--db-text3); }
.db-change-body { padding: 12px 16px 14px; display: flex; flex-direction: column; gap: 5px; }
.db-change-line { font-size: 12.5px; color: var(--db-text2); line-height: 1.7; }
.db-change-line.is-bullet { position: relative; padding-left: 14px; }
.db-change-line.is-bullet::before { content: ''; position: absolute; left: 3px; top: 9px; width: 4px; height: 4px; border-radius: 50%; background: color-mix(in srgb, var(--db-accent) 70%, transparent); }
.db-tpl-editor { display: grid; grid-template-columns: minmax(0, 1fr) 230px; gap: 12px; align-items: stretch; }
.db-tpl-area { width: 100%; min-height: 420px; padding: 14px 16px; border: 1px solid var(--db-border); border-radius: 11px; background: var(--db-surface); color: var(--db-text); font: 12px/1.75 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; resize: vertical; }
.db-tpl-area:focus { outline: none; border-color: color-mix(in srgb, var(--db-accent) 55%, var(--db-border)); }
.db-tpl-vars { display: flex; flex-direction: column; gap: 8px; padding: 12px; border: 1px solid var(--db-border); border-radius: 11px; background: var(--db-surface2); }
.db-tpl-vars > b { font-size: 11.5px; font-weight: 650; }
.db-tpl-vars > p { font-size: 10.5px; color: var(--db-text3); line-height: 1.6; }
.db-tpl-chips { display: flex; flex-wrap: wrap; gap: 5px; }
.db-tpl-chips button { padding: 3px 7px; border: 1px solid var(--db-border); border-radius: 6px; background: var(--db-surface); color: var(--db-text2); font: 10px/1.5 ui-monospace, Menlo, monospace; }
.db-tpl-chips button:hover { border-color: var(--db-accent); color: var(--db-accent); }
.db-tpl-note { margin-top: auto; padding-top: 8px; border-top: 1px dashed var(--db-border); }
.db-tpl-foot { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

/* HTML 报告预览 */
.db-dialog-report, .db-dialog-template-preview { width: min(1080px, 96vw); height: min(88vh, 920px); max-height: 92vh; }
.db-report-title { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.db-report-title span { font-size: 10.5px; color: var(--db-text3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-report-actions { display: flex; align-items: center; gap: 8px; }
.db-template-preview-body { display: flex; flex: 1; min-height: 0; background: var(--db-surface2); }
.db-template-preview-body > .db-booting { flex: 1; }
.db-template-preview-error { display: flex; flex: 1; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 24px; text-align: center; color: var(--db-high); }
.db-template-preview-error b { font-size: 14px; }
.db-template-preview-error p { max-width: 520px; color: var(--db-text2); font-size: 12px; }
.db-template-preview-error .db-btn { margin-top: 6px; }
.db-report-frame { flex: 1; width: 100%; min-height: 0; border: 0; background: #fff; }

/* 巡检进度 / 日志 */
.db-dialog-job { width: min(620px, 96vw); max-height: 88vh; }
.db-job-head { display: flex; align-items: center; gap: 11px; padding: 15px 18px 12px; }
.db-job-mark { flex: none; width: 32px; height: 32px; display: grid; place-items: center; border-radius: 10px; }
.db-job-mark.is-running { background: var(--db-accent-soft); color: var(--db-accent); }
.db-job-mark.is-ok { background: color-mix(in srgb, var(--db-ok) 13%, transparent); color: var(--db-ok); }
.db-job-mark.is-bad { background: color-mix(in srgb, var(--db-high) 13%, transparent); color: var(--db-high); }
.db-job-title { flex: 1; min-width: 0; }
.db-job-title h3 { font-size: 14px; font-weight: 650; }
.db-job-title p { margin-top: 2px; font-size: 11px; color: var(--db-text3); line-height: 1.5; }
.db-job-bar { height: 7px; margin: 0 18px; border-radius: 999px; background: var(--db-track); overflow: hidden; }
.db-job-bar i { display: block; height: 100%; border-radius: 999px; background: linear-gradient(90deg, var(--db-accent), var(--db-accent-2)); transition: width .32s ease; }
.db-job-bar i.is-bad { background: var(--db-high); }
.db-job-meta { display: flex; gap: 14px; padding: 8px 18px 0; font-size: 10.5px; color: var(--db-text3); font-variant-numeric: tabular-nums; }
.db-job-steps { list-style: none; margin: 10px 18px 0; padding: 0; display: flex; flex-direction: column; gap: 2px; max-height: 150px; overflow: auto; }
.db-job-steps li { display: flex; align-items: center; gap: 8px; padding: 3px 0; font-size: 11.5px; color: var(--db-text2); }
.db-job-steps li b { flex: 1; font-weight: 500; min-width: 0; }
.db-job-steps li em { font-style: normal; font-size: 10px; color: var(--db-text3); font-variant-numeric: tabular-nums; }
.db-step-dot { flex: none; width: 16px; height: 16px; display: grid; place-items: center; border-radius: 50%; background: var(--db-surface2); color: var(--db-text3); }
.db-job-steps li.is-done .db-step-dot { background: color-mix(in srgb, var(--db-ok) 14%, transparent); color: var(--db-ok); }
.db-job-steps li.is-failed .db-step-dot { background: color-mix(in srgb, var(--db-high) 14%, transparent); color: var(--db-high); }
.db-job-steps li.is-running { color: var(--db-text); }
.db-job-steps li.is-running .db-step-dot i { width: 7px; height: 7px; border-radius: 50%; background: var(--db-accent); animation: db-pulse 1s ease-in-out infinite; }
@keyframes db-pulse { 50% { opacity: .25; transform: scale(.8); } }
.db-job-logs { display: flex; flex-direction: column; gap: 3px; height: 168px; margin: 12px 18px 0; padding: 9px 11px; overflow: auto; border: 1px solid var(--db-border); border-radius: 10px; background: var(--db-surface2); }
.db-log { display: flex; gap: 8px; font-size: 10.5px; line-height: 1.5; color: var(--db-text2); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.db-log time { flex: none; color: var(--db-text3); }
.db-log em { font-style: normal; color: var(--db-text3); }
.db-log-warn { color: var(--db-medium); }
.db-log-error { color: var(--db-high); }
.db-log-success { color: var(--db-ok); }
.db-job-empty { font-size: 10.5px; color: var(--db-text3); }
.db-run.is-failed { border-color: color-mix(in srgb, var(--db-high) 32%, var(--db-border)); background: color-mix(in srgb, var(--db-high) 4%, var(--db-surface)); }
.db-run-score.db-run-failed { display: grid; place-items: center; color: var(--db-high); }
.db-run-logcount { font-style: normal; font-size: 10.5px; color: var(--db-text3); }

/* 菜单 */
.db-menu { position: absolute; z-index: 30; top: calc(100% + 6px); left: 0; min-width: 240px; max-height: 380px; overflow-y: auto; padding: 5px; background: var(--db-surface); border: 1px solid var(--db-border); border-radius: 11px; box-shadow: 0 24px 50px -30px rgba(0,0,0,.5); animation: db-pop .14s ease-out; }
.db-menu-source { width: 320px; }
.db-menu-label { padding: 6px 8px 4px; font-size: 10px; color: var(--db-text3); letter-spacing: .04em; }
.db-menu button { display: flex; align-items: center; gap: 8px; width: 100%; padding: 7px 8px; border-radius: 7px; text-align: left; }
.db-menu button:hover, .db-menu button.is-on { background: var(--db-surface2); }
.db-menu button b { font-size: 12px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-menu button em { margin-left: auto; font-size: 10px; color: var(--db-text3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 120px; }
.db-menu-foot { border-top: 1px solid var(--db-border); border-radius: 0 0 7px 7px !important; color: var(--db-text2); font-size: 11.5px; }
.db-menu-export { left: auto; right: 0; width: 200px; }
.db-export-pop { position: relative; }
.db-menu-mask { position: absolute; inset: 0; z-index: 20; }

/* 提示 */
.db-toast { position: absolute; left: 50%; bottom: 22px; transform: translateX(-50%); z-index: 60; display: flex; align-items: center; gap: 7px; padding: 8px 13px; border-radius: 9px; font-size: 12px; background: var(--db-surface); border: 1px solid var(--db-border); box-shadow: 0 18px 40px -24px rgba(0,0,0,.55); animation: db-pop .18s ease-out; max-width: min(560px, 92vw); }
.db-toast-ok { color: var(--db-ok); }
.db-toast-warn { color: var(--db-medium); }
.db-toast-bad { color: var(--db-high); }

@keyframes db-fade { from { opacity: 0; } }
@keyframes db-slide { from { transform: translateX(18px); opacity: .6; } }
@keyframes db-pop { from { transform: translateY(4px) scale(.985); opacity: 0; } }

/* 响应式 */
@media (max-width: 1180px) {
  .db-hero { grid-template-columns: minmax(220px, 1fr) minmax(260px, 1.2fr); }
  .db-risk-card { grid-column: 1 / -1; }
  .db-risk-tiles { grid-template-columns: repeat(4, 1fr); }
  .db-grid-2 { grid-template-columns: 1fr; }
}
@media (max-width: 900px) {
  .db-rail { width: 54px; padding: 12px 8px; }
  .db-rail-item span, .db-rail-item i { display: none; }
  .db-rail-item { justify-content: center; padding: 0; }
  .db-rail-setting { justify-content: center; padding: 0; }
  .db-rail-setting span, .db-rail-ver { display: none; }
  .db-rail-foot { padding: 10px 2px 2px; }
  .db-about-stats { grid-template-columns: repeat(2, 1fr); }
  .db-about-hero { flex-direction: column; }
  .db-about-contact { flex-direction: column; align-items: flex-start; }
  .db-hero { grid-template-columns: 1fr; }
  .db-metrics { grid-template-columns: repeat(2, 1fr); }
  .db-hide-sm { display: none; }
  .db-picker-host { display: none; }
  .db-rule-body { grid-template-columns: 1fr; }
  .db-tpl-editor { grid-template-columns: 1fr; }
  .db-tpl-area { min-height: 320px; }
}
@media (max-width: 640px) {
  .db-head { height: auto; padding: 8px 10px; flex-wrap: wrap; }
  .db-brand-text span, .db-head-sep { display: none; }
  .db-main { padding: 12px; }
  .db-rule-stats { grid-template-columns: repeat(2, 1fr); }
  .db-tpl-tabs { grid-template-columns: 1fr; }
  .db-search-sm { max-width: none; width: 100%; margin-left: 0; }
  .db-head-actions { width: 100%; justify-content: stretch; }
  .db-head-actions .db-btn { width: 100%; justify-content: center; }
  .db-search-row .db-search { max-width: none; width: 100%; }
  .db-search-row .db-muted { margin-left: 0; }
  .db-rule-row { flex-wrap: wrap; }
  .db-job-logs { height: 130px; }
  .db-issue { grid-template-columns: 48px 1fr; }
  .db-issue-meta, .db-issue > svg { display: none; }
  .db-run { grid-template-columns: 40px 1fr auto; }
  .db-run-counts, .db-run > .db-tag { display: none; }
  .db-dialog-template-preview .db-dialog-foot { flex-wrap: wrap; }
  .db-dialog-template-preview .db-dialog-foot > .db-tip { width: 100%; }
}
@media (prefers-reduced-motion: reduce) {
  .db-root * { animation-duration: .001ms !important; transition-duration: .001ms !important; }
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
