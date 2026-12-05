/**
 * 报告模板配置：内置多套风格预设，state.templatePreset 记录当前套件，
 * state.templates 只存用户改过的单格式覆盖。
 */
import { readState, writeState } from './store.js'
import { DEFAULT_PRESET_KEY, LEGACY_PRESET_KEYS, PRESET_MAP, REPORT_FORMATS, TEMPLATE_PRESETS } from './report.js'

/** 允许保存的格式 */
const ALLOWED = new Set(REPORT_FORMATS.map((format) => format.key))

/**
 * 读取自定义模板表
 * @returns {Record<string, string>} 模板
 */
function customTemplates() {
  const templates = readState().templates

  return templates && typeof templates === 'object' ? templates : {}
}

/**
 * 当前生效的预设 key
 * @returns {string} 预设 key
 */
export function currentPreset() {
  const key = readState().templatePreset
  const mapped = LEGACY_PRESET_KEYS[key] ?? key

  return PRESET_MAP[mapped] ? mapped : DEFAULT_PRESET_KEY
}

/**
 * 预设清单（不含模板正文，给 UI 展示）
 * @returns {Array<object>} 清单
 */
export function presetList() {
  return TEMPLATE_PRESETS.map(({ key, label, desc, scene, tone, recommended }) => ({
    key, label, desc, scene, tone, recommended: Boolean(recommended), active: key === currentPreset(),
  }))
}

/**
 * 某个格式当前生效的模板
 * @param {string} format 格式
 * @returns {string} 模板
 */
export function templateFor(format) {
  const custom = customTemplates()[format]

  if (typeof custom === 'string' && custom.trim()) return custom

  return PRESET_MAP[currentPreset()].templates[format] ?? ''
}

/**
 * 模板清单（含默认值与是否自定义）
 * @returns {Array<object>} 清单
 */
export function templateList() {
  const custom = customTemplates()
  const preset = PRESET_MAP[currentPreset()]

  return REPORT_FORMATS.map((format) => ({
    ...format,
    body: templateFor(format.key),
    defaultBody: preset.templates[format.key] ?? '',
    customized: typeof custom[format.key] === 'string' && Boolean(custom[format.key].trim()),
  }))
}

/**
 * 切换整套预设（清掉单格式覆盖，保证整组风格一致）
 * @param {string} key 预设 key
 * @returns {object} 切换结果
 */
export function selectPreset(key) {
  const next = LEGACY_PRESET_KEYS[key] ?? key

  if (!PRESET_MAP[next]) throw new Error('不支持的模板风格')

  const state = readState()

  state.templatePreset = next
  state.templates = {}
  writeState(state)

  return { preset: next, templates: templateList(), presets: presetList() }
}

/**
 * 保存单格式模板
 * @param {string} format 格式
 * @param {string} body 模板内容
 * @returns {object} 保存后的模板
 */
export function saveTemplate(format, body) {
  if (!ALLOWED.has(format)) throw new Error('不支持的模板格式')
  if (typeof body !== 'string' || !body.trim()) throw new Error('模板内容不能为空')
  if (!/\{\{\s*content\s*\}\}/.test(body)) throw new Error('模板必须保留 {{content}} 占位，否则报告正文不会出现')
  if (body.length > 200_000) throw new Error('模板太长（上限 200KB）')

  const state = readState()

  state.templates = { ...customTemplates(), [format]: body }
  writeState(state)

  return templateList().find((item) => item.key === format)
}

/**
 * 恢复当前预设的单格式模板
 * @param {string} format 格式
 * @returns {object} 恢复后的模板
 */
export function resetTemplate(format) {
  if (!ALLOWED.has(format)) throw new Error('不支持的模板格式')

  const state = readState()
  const templates = { ...customTemplates() }

  delete templates[format]
  state.templates = templates
  writeState(state)

  return templateList().find((item) => item.key === format)
}
