/**
 * 规则库：规则元信息 + 本机维护项（启用 / 停用、等级覆盖）。
 * 规则本身写在 lib/rules/*.js，这里只维护「跑哪些、按什么等级报」，
 * 维护项落在 state.json 的 rules 字段里，随数据源一起备份。
 */
import { DIMENSIONS } from './util.js'
import { familyOf, FAMILIES } from './collect/registry.js'
import { demoContext } from './demo.js'
import { readState, writeState } from './store.js'

/** 规则库分组：同一协议族共用一套规则，避免在 23 个类型下重复维护 */
const SETS = Object.entries(FAMILIES).map(([family, item]) => ({
  type: family,
  label: item.label,
  rules: item.rules,
  demo: item.demo,
}))

/** 可选等级 */
export const SEVERITIES = ['high', 'medium', 'low', 'info']

/**
 * 把类型或规则库 key 归一成规则库 key
 * @param {string=} type 类型（如 tidb）或规则库（如 mysql）
 * @returns {string} 规则库 key
 */
function libraryOf(type) {
  if (SETS.some((set) => set.type === type)) return type

  return familyOf(type)
}

/** 规则目录缓存（含演示上下文下的默认等级） */
let catalogCache = null

/**
 * 全部规则元信息：id / 标题 / 维度 / 所属库 / 默认等级
 * 默认等级用演示上下文跑一遍得到，让用户知道这条规则通常报什么级别。
 * @returns {Array<object>} 规则目录
 */
export function ruleCatalog() {
  if (catalogCache) return catalogCache

  const list = []

  for (const set of SETS) {
    let ctx = null

    try {
      ctx = demoContext(set.demo)
    } catch {
      ctx = null
    }

    for (const rule of set.rules) {
      let defaultSeverity = null

      if (ctx) {
        try {
          const hit = rule.evaluate(ctx)

          defaultSeverity = hit?.severity ?? null
        } catch {
          defaultSeverity = null
        }
      }

      list.push({
        id: rule.id,
        title: rule.title,
        dimension: rule.dimension,
        dimensionLabel: DIMENSIONS.find((item) => item.key === rule.dimension)?.label ?? rule.dimension,
        type: set.type,
        typeLabel: set.label,
        appliesTo: Array.isArray(rule.appliesTo) ? rule.appliesTo : null,
        defaultSeverity,
      })
    }
  }

  catalogCache = list

  return list
}

/**
 * 当前维护项
 * @returns {Record<string, {enabled?: boolean, severity?: string}>} 覆盖项
 */
export function ruleOverrides() {
  const rules = readState().rules

  return rules && typeof rules === 'object' ? rules : {}
}

/**
 * 合并后的规则清单
 * @param {string=} type 只看某个库
 * @returns {Array<object>} 规则
 */
export function ruleList(type) {
  const overrides = ruleOverrides()
  const key = type ? libraryOf(type) : null
  const product = type && !SETS.some((set) => set.type === type) ? type : null

  return ruleCatalog()
    .filter((rule) => !key || rule.type === key)
    .map((rule) => {
      const override = overrides[rule.id] ?? {}

      return {
        ...rule,
        enabled: override.enabled !== false,
        severity: SEVERITIES.includes(override.severity) ? override.severity : null,
        customized: override.enabled === false || SEVERITIES.includes(override.severity),
        applies: !product || !rule.appliesTo || rule.appliesTo.includes(product),
      }
    })
}

/**
 * 给引擎用的配置：只包含被改过的规则
 * @param {string} type 类型
 * @returns {Record<string, {enabled?: boolean, severity?: string}>} 配置
 */
export function ruleConfigFor(type) {
  const overrides = ruleOverrides()
  const key = libraryOf(type)
  const config = {}

  for (const rule of ruleCatalog()) {
    if (rule.type !== key) continue

    const override = overrides[rule.id]

    if (override) config[rule.id] = override
  }

  return config
}

/**
 * 更新一条规则的维护项
 * @param {string} id 规则 ID
 * @param {{enabled?: boolean, severity?: string|null}} patch 修改
 * @returns {object} 更新后的规则
 */
export function setRuleOverride(id, patch) {
  const rule = ruleCatalog().find((item) => item.id === id)

  if (!rule) throw new Error('规则不存在')

  const state = readState()
  const overrides = { ...(state.rules ?? {}) }
  const next = { ...(overrides[id] ?? {}) }

  if (patch.enabled !== undefined) {
    if (patch.enabled) delete next.enabled
    else next.enabled = false
  }

  if (patch.severity !== undefined) {
    if (!patch.severity || !SEVERITIES.includes(patch.severity)) delete next.severity
    else next.severity = patch.severity
  }

  if (next.enabled === undefined && next.severity === undefined) delete overrides[id]
  else overrides[id] = next

  state.rules = overrides
  writeState(state)

  return ruleList(rule.type).find((item) => item.id === id)
}

/**
 * 恢复默认（清空所有维护项）
 * @returns {{ok: boolean}} 结果
 */
export function resetRules() {
  const state = readState()

  state.rules = {}
  writeState(state)

  return { ok: true }
}

/**
 * 规则库统计
 * @returns {{total: number, enabled: number, customized: number}} 统计
 */
export function ruleStats(type) {
  const list = ruleList(type)
  const applicable = list.filter((rule) => rule.applies)

  return {
    total: list.length,
    applicable: applicable.length,
    skipped: list.length - applicable.length,
    enabled: applicable.filter((rule) => rule.enabled).length,
    disabled: list.filter((rule) => !rule.enabled).length,
    customized: list.filter((rule) => rule.customized).length,
  }
}