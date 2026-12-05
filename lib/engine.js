/**
 * 巡检引擎：规则评估 → 维度打分 → 结论 → 报告。
 * 纯函数，输入是采集层给出的上下文，输出可 JSON 序列化的巡检结果。
 */
import { DIMENSIONS, GRADES, SEVERITY_LABEL, SEVERITY_ORDER, bytes, duration, elapsed, round, severityLabel, sortFindings, uid } from './util.js'
import { rulesOfType, sectionsOf } from './collect/registry.js'
import { typeLabel } from './types.js'

/** 各等级初始扣分 */
const PENALTY = { high: 20, medium: 10, low: 4, info: 1 }

/** 同一维度多条问题的衰减系数，避免一个维度被几条小问题直接打穿 */
const DECAY = [1, 0.8, 0.65, 0.5, 0.4, 0.32, 0.26, 0.2, 0.16, 0.12]

/** 报告里最多列出的采集表行数 */
const MAX_TABLE_ROWS = 10

/**
 * 按数据库类型取规则集
 * @param {string} type 数据库类型
 * @returns {Array<object>} 规则
 */
export function rulesOf(type) {
  return rulesOfType(type)
}

/**
 * 执行规则
 * @param {string} type 数据库类型
 * @param {object} ctx 采集上下文
 * @param {{rules?: Record<string, {enabled?: boolean, severity?: string}>}=} options 规则维护项
 * @returns {Array<object>} 风险项
 */
export function evaluate(type, ctx, options = {}) {
  const findings = []
  const config = options.rules ?? {}

  for (const rule of rulesOf(type)) {
    // 规则可以声明只适用于哪些产品（例如 InnoDB 参数在 TiDB 上没有意义）
    if (rule.appliesTo && ctx.product && !rule.appliesTo.includes(ctx.product)) continue

    const override = config[rule.id]

    // 规则库停用的规则直接跳过
    if (override?.enabled === false) continue

    let hit = null

    try {
      hit = rule.evaluate(ctx)
    } catch (error) {
      // 单条规则出错不影响整份巡检
      hit = null
    }

    if (!hit) continue

    findings.push({
      id: `${rule.id}#${findings.length + 1}`,
      ruleId: rule.id,
      dimension: rule.dimension,
      title: hit.title ?? rule.title,
      severity: override?.severity ?? hit.severity ?? 'info',
      detail: hit.detail ?? '',
      evidence: hit.evidence ?? '',
      recommendation: hit.recommendation ?? '',
      fixSql: hit.fixSql ?? '',
    })
  }

  return sortFindings(findings)
}

/**
 * 计算维度得分
 * @param {Array<object>} findings 风险项
 * @returns {Array<object>} 维度得分
 */
export function scoreDimensions(findings) {
  return DIMENSIONS.map((dimension) => {
    const own = findings.filter((finding) => finding.dimension === dimension.key)
    const penalties = own
      .map((finding) => PENALTY[finding.severity] ?? 1)
      .sort((left, right) => right - left)
      .map((value, index) => value * (DECAY[index] ?? 0.1))

    const deduction = penalties.reduce((sum, value) => sum + value, 0)
    const score = Math.max(0, Math.min(100, Math.round(100 - deduction)))

    return {
      key: dimension.key,
      label: dimension.label,
      weight: dimension.weight,
      score,
      counts: {
        high: own.filter((item) => item.severity === 'high').length,
        medium: own.filter((item) => item.severity === 'medium').length,
        low: own.filter((item) => item.severity === 'low').length,
        info: own.filter((item) => item.severity === 'info').length,
      },
    }
  })
}

/**
 * 总分与等级
 * @param {Array<object>} dimensions 维度得分
 * @returns {{score: number, grade: string, gradeLabel: string}} 结论
 */
export function gradeOf(dimensions) {
  const score = Math.round(dimensions.reduce((sum, item) => sum + item.score * item.weight, 0))
  const grade = GRADES.find((item) => score >= item.min) ?? GRADES[GRADES.length - 1]

  return { score, grade: grade.key, gradeLabel: grade.label }
}

/**
 * 一句话结论
 * @param {object} result 巡检结果
 * @returns {string} 结论
 */
export function toSummary(result) {
  const counts = result.counts ?? {}
  const parts = []

  if (counts.high) parts.push(`${counts.high} 项高危`)
  if (counts.medium) parts.push(`${counts.medium} 项中危`)
  if (counts.low) parts.push(`${counts.low} 项低危`)
  if (counts.info) parts.push(`${counts.info} 项建议`)

  const head = `${result.name ?? '数据库'} 健康评分 ${result.score} 分（${result.gradeLabel}）`

  if (!result.findings?.length) return `${head}，未发现风险项。`

  const worst = result.findings[0]

  return `${head}，${parts.join('、')}；优先处理「${worst.title}」。`
}

/**
 * 跑一次完整巡检
 * @param {{type: string, ctx: object, source?: object, startedAt?: number, warnings?: string[]}} input 输入
 * @returns {object} 巡检结果
 */
export function runInspection(input) {
  const startedAt = input.startedAt ?? Date.now()
  const ctx = input.ctx ?? {}
  const onStep = input.onStep ?? (() => {})

  onStep('按规则判定风险')
  const findings = evaluate(input.type, ctx, { rules: input.rules })

  onStep('计算维度与总分')
  const dimensions = scoreDimensions(findings)
  const graded = gradeOf(dimensions)

  onStep('整理采集明细')
  const built = sectionsOf(input.type, ctx)
  const counts = {
    high: findings.filter((item) => item.severity === 'high').length,
    medium: findings.filter((item) => item.severity === 'medium').length,
    low: findings.filter((item) => item.severity === 'low').length,
    info: findings.filter((item) => item.severity === 'info').length,
  }

  const result = {
    id: uid('run_'),
    type: input.type,
    sourceId: input.source?.id ?? 'demo',
    name: input.source?.name ?? ctx.label ?? '演示实例',
    host: input.source?.host ?? ctx.host ?? '',
    port: input.source?.port ?? ctx.port ?? '',
    database: input.source?.database ?? ctx.database ?? '',
    version: ctx.version ?? '',
    startedAt,
    finishedAt: Date.now(),
    durationMs: Date.now() - startedAt,
    score: graded.score,
    grade: graded.grade,
    gradeLabel: graded.gradeLabel,
    counts,
    dimensions,
    findings,
    metrics: built.metrics,
    sections: built.sections,
    warnings: [...(input.warnings ?? []), ...(ctx.warnings ?? [])],
    demo: Boolean(input.source?.demo),
  }

  result.summary = toSummary(result)

  return result
}

/**
 * Markdown 报告
 * @param {object} result 巡检结果
 * @returns {string} Markdown
 */
export function toMarkdown(result) {
  const lines = []
  const typeName = typeLabel(result.type)
  const time = new Date(result.finishedAt)

  lines.push(`# 数据库巡检报告 · ${result.name}`)
  lines.push('')
  lines.push(`> 实例：${result.host || '—'}${result.port ? `:${result.port}` : ''} · ${typeName} ${result.version || ''}`.trim())
  lines.push(`> 巡检时间：${time.toLocaleString('zh-CN', { hour12: false })} · 耗时 ${elapsed(result.durationMs)}`)
  if (result.demo) lines.push('> 数据来源：演示实例（非真实数据库）')
  lines.push('')

  lines.push('## 一、结论')
  lines.push('')
  lines.push(`- **健康评分：${result.score} / 100（${result.gradeLabel}）**`)
  lines.push(`- 风险分布：高危 ${result.counts.high} · 中危 ${result.counts.medium} · 低危 ${result.counts.low} · 建议 ${result.counts.info}`)
  lines.push(`- ${result.summary}`)
  lines.push('')

  lines.push('## 二、维度评分')
  lines.push('')
  lines.push('| 维度 | 得分 | 高危 | 中危 | 低危 | 建议 |')
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: |')

  for (const dimension of result.dimensions) {
    lines.push(`| ${dimension.label} | ${dimension.score} | ${dimension.counts.high} | ${dimension.counts.medium} | ${dimension.counts.low} | ${dimension.counts.info} |`)
  }

  lines.push('')

  lines.push('## 三、风险清单')
  lines.push('')

  if (!result.findings.length) {
    lines.push('本次巡检未发现风险项。')
    lines.push('')
  }

  result.findings.forEach((finding, index) => {
    const dimension = DIMENSIONS.find((item) => item.key === finding.dimension)

    lines.push(`### ${index + 1}. [${severityLabel(finding.severity)}] ${finding.title}`)
    lines.push('')
    lines.push(`- 规则：${finding.ruleId} · 维度：${dimension?.label ?? finding.dimension}`)
    lines.push(`- 现象：${finding.detail}`)

    if (finding.evidence) lines.push(`- 依据：${finding.evidence}`)
    if (finding.recommendation) lines.push(`- 建议：${finding.recommendation}`)

    if (finding.fixSql) {
      lines.push('')
      lines.push('```sql')
      lines.push(finding.fixSql)
      lines.push('```')
    }

    lines.push('')
  })

  lines.push('## 四、采集明细')
  lines.push('')

  for (const section of result.sections) {
    lines.push(`### ${section.title}`)
    lines.push('')

    if (section.rows?.length) {
      lines.push('| 项 | 值 |')
      lines.push('| --- | --- |')

      for (const row of section.rows) {
        lines.push(`| ${row.name} | ${String(row.value ?? '—').replace(/\|/g, '\\|')} |`)
      }

      lines.push('')
    }

    if (section.table?.rows?.length) {
      const table = section.table

      lines.push(`| ${table.columns.join(' | ')} |`)
      lines.push(`| ${table.columns.map(() => '---').join(' | ')} |`)

      for (const row of table.rows.slice(0, MAX_TABLE_ROWS)) {
        lines.push(`| ${row.map((cell) => String(cell ?? '—').replace(/\|/g, '\\|')).join(' | ')} |`)
      }

      lines.push('')
    }
  }

  if (result.warnings.length) {
    lines.push('## 五、采集提示')
    lines.push('')

    for (const warning of result.warnings) {
      lines.push(`- ${warning}`)
    }

    lines.push('')
  }

  lines.push('---')
  lines.push('')
  lines.push('本报告由 dsh-dbcheck 只读巡检生成：所有 SQL 均为查询语句，修复 SQL 仅作参考，不会自动执行。')
  lines.push('')

  return lines.join('\n')
}

/**
 * HTML 报告（单文件，可直接分享或打印）
 * @param {object} result 巡检结果
 * @returns {string} HTML
 */
export function toHtml(result) {
  const typeName = typeLabel(result.type)
  const time = new Date(result.finishedAt).toLocaleString('zh-CN', { hour12: false })
  const gradeColor = {
    healthy: '#0f9d76',
    low: '#3d8f52',
    medium: '#b7791f',
    high: '#c05621',
    critical: '#c53030',
  }[result.grade] ?? '#4a5568'

  const escape = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

  const severityColor = { high: '#c53030', medium: '#b7791f', low: '#2b6cb0', info: '#4a5568' }

  const findings = result.findings.map((finding, index) => `
    <article class="finding">
      <header>
        <span class="badge" style="--c:${severityColor[finding.severity] ?? '#4a5568'}">${severityLabel(finding.severity)}</span>
        <h3>${index + 1}. ${escape(finding.title)}</h3>
        <span class="rule">${escape(finding.ruleId)}</span>
      </header>
      <p>${escape(finding.detail)}</p>
      ${finding.evidence ? `<p class="evidence">${escape(finding.evidence)}</p>` : ''}
      ${finding.recommendation ? `<p class="advice"><strong>建议：</strong>${escape(finding.recommendation)}</p>` : ''}
      ${finding.fixSql ? `<pre><code>${escape(finding.fixSql)}</code></pre>` : ''}
    </article>
  `).join('')

  const dimensions = result.dimensions.map((dimension) => `
    <tr>
      <td>${dimension.label}</td>
      <td class="num"><strong>${dimension.score}</strong></td>
      <td class="num">${dimension.counts.high}</td>
      <td class="num">${dimension.counts.medium}</td>
      <td class="num">${dimension.counts.low}</td>
      <td class="num">${dimension.counts.info}</td>
    </tr>
  `).join('')

  const sections = result.sections.map((section) => `
    <section class="chapter">
      <h3>${escape(section.title)}</h3>
      ${section.rows?.length ? `<table class="kv">${section.rows.map((row) => `<tr><th>${escape(row.name)}</th><td>${escape(row.value)}</td></tr>`).join('')}</table>` : ''}
      ${section.table?.rows?.length ? `<table class="grid"><thead><tr>${section.table.columns.map((column) => `<th>${escape(column)}</th>`).join('')}</tr></thead><tbody>${section.table.rows.slice(0, MAX_TABLE_ROWS).map((row) => `<tr>${row.map((cell) => `<td>${escape(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>` : ''}
    </section>
  `).join('')

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>数据库巡检报告 · ${escape(result.name)}</title>
<style>
  :root { color-scheme: light; --ink:#1a202c; --muted:#5a6472; --line:#e4e7ec; --bg:#f6f7f9; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font:15px/1.7 "PingFang SC","Microsoft YaHei",system-ui,sans-serif; }
  main { max-width: 900px; margin: 0 auto; padding: 40px 28px 64px; }
  .cover { background:#fff; border:1px solid var(--line); border-radius:16px; padding:28px 30px; display:flex; gap:28px; align-items:center; justify-content:space-between; flex-wrap:wrap; }
  .cover h1 { margin:0 0 6px; font-size:24px; letter-spacing:.2px; }
  .cover .meta { color:var(--muted); font-size:13px; }
  .score { display:flex; align-items:center; gap:14px; }
  .score b { font-size:46px; line-height:1; color:${gradeColor}; }
  .score span { display:block; font-size:12px; color:var(--muted); }
  .pill { display:inline-block; padding:3px 10px; border-radius:999px; font-size:12px; font-weight:600; color:${gradeColor}; background:color-mix(in srgb, ${gradeColor} 12%, #fff); }
  h2 { font-size:17px; margin:34px 0 14px; }
  table { width:100%; border-collapse:collapse; background:#fff; border:1px solid var(--line); border-radius:12px; overflow:hidden; }
  th, td { text-align:left; padding:9px 12px; border-bottom:1px solid var(--line); font-size:13.5px; vertical-align:top; }
  thead th { background:#f9fafb; font-weight:600; color:var(--muted); }
  tr:last-child td, tr:last-child th { border-bottom:0; }
  .num { text-align:right; font-variant-numeric: tabular-nums; }
  .kv th { width: 34%; color:var(--muted); font-weight:500; }
  .chapter { margin-bottom: 18px; }
  .chapter h3 { font-size:14px; margin:18px 0 8px; color:var(--muted); font-weight:600; }
  .finding { background:#fff; border:1px solid var(--line); border-radius:12px; padding:16px 18px; margin-bottom:12px; }
  .finding header { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
  .finding h3 { margin:0; font-size:15px; }
  .badge { font-size:11.5px; font-weight:700; color:var(--c); background:color-mix(in srgb, var(--c) 10%, #fff); border:1px solid color-mix(in srgb, var(--c) 28%, #fff); padding:1px 8px; border-radius:999px; }
  .rule { margin-left:auto; font-size:11.5px; color:var(--muted); font-family:ui-monospace,Menlo,monospace; }
  .finding p { margin:8px 0 0; font-size:13.5px; }
  .evidence { color:var(--muted); font-family:ui-monospace,Menlo,monospace; font-size:12px; background:#f9fafb; border-radius:8px; padding:8px 10px; white-space:pre-wrap; }
  .advice strong { color:var(--ink); }
  pre { margin:10px 0 0; background:#0f172a; color:#e2e8f0; border-radius:10px; padding:12px 14px; overflow:auto; }
  code { font:12.5px/1.65 ui-monospace,SFMono-Regular,Menlo,monospace; }
  .note { color:var(--muted); font-size:12.5px; }
  @media print {
    body { background:#fff; }
    main { padding:0; max-width:none; }
    .finding, table, .cover { break-inside: avoid; }
  }
</style>
</head>
<body>
<main>
  <div class="cover">
    <div>
      <h1>数据库巡检报告</h1>
      <div class="meta">${escape(result.name)} · ${escape(result.host)}${result.port ? `:${result.port}` : ''} · ${typeName} ${escape(result.version)}</div>
      <div class="meta">巡检时间 ${time} · 耗时 ${elapsed(result.durationMs)}${result.demo ? ' · 演示数据' : ''}</div>
    </div>
    <div class="score">
      <b>${result.score}</b>
      <div><span>健康评分 / 100</span><span class="pill">${escape(result.gradeLabel)}</span></div>
    </div>
  </div>

  <h2>风险分布</h2>
  <p>${escape(result.summary)}</p>
  <table>
    <thead><tr><th>维度</th><th class="num">得分</th><th class="num">高危</th><th class="num">中危</th><th class="num">低危</th><th class="num">建议</th></tr></thead>
    <tbody>${dimensions}</tbody>
  </table>

  <h2>风险清单</h2>
  ${findings || '<p class="note">本次巡检未发现风险项。</p>'}

  <h2>采集明细</h2>
  ${sections || '<p class="note">没有采集到明细数据。</p>'}

  ${result.warnings.length ? `<h2>采集提示</h2><ul class="note">${result.warnings.map((warning) => `<li>${escape(warning)}</li>`).join('')}</ul>` : ''}

  <p class="note">本报告由 dsh-dbcheck 只读巡检生成：所有 SQL 均为查询语句，修复 SQL 仅作参考，不会自动执行。生成于 ${time}。</p>
</main>
</body>
</html>`
}

/** 便于自检与调试：导出扣分表 */
export const SEVERITY_PENALTY = PENALTY

/** 便于 UI 复用 */
export { SEVERITY_LABEL, SEVERITY_ORDER, bytes, duration }