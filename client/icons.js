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
export const DB_ICONS = Object.fromEntries(
  ENGINES.map((engine) => {
    const [color, text] = ICON_META[engine.key] ?? ['#475569', engine.short.slice(0, 2)]

    return [engine.key, iconSvg(color, text)]
  }),
)