/**
 * 通用小工具：数值解析、格式化、版本比较、ID 生成。
 * 纯函数，Host 与浏览器共用（构建时会内联进 client.js）。
 */

/** 风险等级 → 权重（计分扣分与排序共用） */
export const SEVERITY_ORDER = { high: 0, medium: 1, low: 2, info: 3 }

/** 风险等级 → 中文 */
export const SEVERITY_LABEL = { high: '高危', medium: '中危', low: '低危', info: '建议' }

/** 维度定义：顺序即面板展示顺序 */
export const DIMENSIONS = [
  { key: 'performance', label: '性能', weight: 0.26 },
  { key: 'availability', label: '可用性', weight: 0.22 },
  { key: 'config', label: '配置', weight: 0.2 },
  { key: 'security', label: '安全', weight: 0.2 },
  { key: 'capacity', label: '容量', weight: 0.12 },
]

/** 等级阈值：从高到低匹配 */
export const GRADES = [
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
export function num(value, fallback = 0) {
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
export function pct(part, total) {
  if (!total) return 0

  return (part / total) * 100
}

/**
 * 保留小数并去掉多余的 .0
 * @param {number} value 数字
 * @param {number=} digits 小数位
 * @returns {string} 文本
 */
export function round(value, digits = 1) {
  const factor = 10 ** digits

  return String(Math.round(value * factor) / factor)
}

/**
 * 字节数转可读容量
 * @param {number} bytes 字节
 * @returns {string} 如 1.2 GB
 */
export function bytes(bytes) {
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
export function duration(seconds) {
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
export function elapsed(ms) {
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
export function parseVersion(version) {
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
export function truncate(text, limit = 220) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()

  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value
}

/**
 * 生成短 ID
 * @param {string=} prefix 前缀
 * @returns {string} ID
 */
export function uid(prefix = '') {
  const random = Math.random().toString(36).slice(2, 8)

  return `${prefix}${Date.now().toString(36)}${random}`
}

/**
 * 按等级排序（高危优先）
 * @param {Array<object>} findings 风险项
 * @returns {Array<object>} 排序后的副本
 */
export function sortFindings(findings) {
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
export function severityLabel(severity) {
  return SEVERITY_LABEL[severity] ?? severity
}

/**
 * 安全地读对象路径，缺失返回兜底
 * @param {unknown} source 来源
 * @param {string} path 点路径
 * @param {unknown=} fallback 兜底
 * @returns {unknown} 值
 */
export function pick(source, path, fallback = undefined) {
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
export function text(value) {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value === 'object') return JSON.stringify(value)

  return String(value)
}