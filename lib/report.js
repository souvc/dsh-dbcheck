/**
 * 报告渲染：Markdown / HTML / Word（docx）。
 * 模板用 {{变量}} 占位，默认模板与旧版报告保持一致，用户可在「模板」页里改版式、配色、抬头与落款。
 */
import { DIMENSIONS, elapsed, severityLabel } from './util.js'
import { DEFAULT_PRESET_KEY, LEGACY_PRESET_KEYS, PRESET_MAP, TEMPLATE_PRESETS } from './templates.js'

export { DEFAULT_PRESET_KEY, LEGACY_PRESET_KEYS, PRESET_MAP, TEMPLATE_PRESETS }

/** 报告里最多列出的采集表行数 */
const MAX_TABLE_ROWS = 10

/** 支持导出的格式 */
export const REPORT_FORMATS = [
  { key: 'markdown', label: 'Markdown', ext: 'md', syntax: 'markdown', desc: '纯文本，适合贴工单、发群聊' },
  { key: 'html', label: 'HTML', ext: 'html', syntax: 'html', desc: '单文件网页，PDF 也用它渲染' },
  { key: 'word', label: 'Word', ext: 'docx', syntax: 'markdown', desc: '可继续编辑的 .docx，模板用 Markdown 语法' },
]

/** 模板里可用的变量 */
export const TEMPLATE_VARIABLES = [
  ['title', '报告标题'],
  ['name', '实例名称'],
  ['host', '主机'],
  ['typeLabel', '数据库类型'],
  ['version', '版本'],
  ['time', '巡检时间'],
  ['duration', '耗时'],
  ['score', '健康评分'],
  ['grade', '等级'],
  ['summary', '风险概述'],
  ['counts', '风险分布'],
  ['content', '完整报告正文'],
  ['footer', '免责声明'],
]

const TYPE_LABEL = { mysql: 'MySQL', postgres: 'PostgreSQL', sqlite: 'SQLite' }

const GRADE_COLOR = {
  healthy: '#0f9d76',
  low: '#3d8f52',
  medium: '#b7791f',
  high: '#c05621',
  critical: '#c53030',
}

/** 默认模板取自内置预设，保留导出名供旧代码引用 */
export const DEFAULT_HTML_TEMPLATE = PRESET_MAP[DEFAULT_PRESET_KEY].templates.html
export const DEFAULT_MARKDOWN_TEMPLATE = PRESET_MAP[DEFAULT_PRESET_KEY].templates.markdown

/** 默认模板表 */
export const DEFAULT_TEMPLATES = {
  markdown: DEFAULT_MARKDOWN_TEMPLATE,
  html: DEFAULT_HTML_TEMPLATE,
  word: DEFAULT_MARKDOWN_TEMPLATE,
}

/**
 * HTML 转义
 * @param {unknown} value 值
 * @returns {string} 转义后的文本
 */
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * 填充模板变量
 * @param {string} template 模板
 * @param {Record<string, string>} vars 变量
 * @returns {string} 渲染结果
 */
export function renderTemplate(template, vars) {
  return String(template ?? '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key) => vars[key] ?? '')
}

/**
 * 报告公共信息
 * @param {object} result 巡检结果
 * @returns {object} 信息
 */
function reportMeta(result) {
  const typeLabel = TYPE_LABEL[result.type] ?? result.type
  const time = new Date(result.finishedAt).toLocaleString('zh-CN', { hour12: false })
  const accent = GRADE_COLOR[result.grade] ?? '#4a5568'
  const counts = `高危 ${result.counts.high} · 中危 ${result.counts.medium} · 低危 ${result.counts.low} · 建议 ${result.counts.info}`
  const host = `${result.host || '—'}${result.port ? `:${result.port}` : ''}`

  return {
    title: `数据库巡检报告 · ${result.name}`,
    name: result.name,
    host,
    typeLabel,
    version: result.version || '',
    time,
    duration: elapsed(result.durationMs),
    score: String(result.score),
    grade: result.gradeLabel,
    summary: result.summary,
    counts,
    accent,
    demo: result.demo ? ' · 演示数据' : '',
    footer: `本报告由 dsh-dbcheck 只读巡检生成：所有 SQL 均为查询语句，修复 SQL 仅作参考，不会自动执行。生成于 ${time}。`,
  }
}

/**
 * 生成 HTML 正文（不含模板）
 * @param {object} result 巡检结果
 * @param {object} meta 报告信息
 * @returns {string} HTML
 */
function htmlContent(result, meta) {
  const severityColor = { high: '#c53030', medium: '#b7791f', low: '#2b6cb0', info: '#4a5568' }
  const findings = result.findings.map((finding, index) => `
    <article class="finding">
      <header>
        <span class="badge" style="--c:${severityColor[finding.severity] ?? '#4a5568'}">${severityLabel(finding.severity)}</span>
        <h3>${index + 1}. ${escapeHtml(finding.title)}</h3>
        <span class="rule">${escapeHtml(finding.ruleId)}</span>
      </header>
      <p>${escapeHtml(finding.detail)}</p>
      ${finding.evidence ? `<p class="evidence">${escapeHtml(finding.evidence)}</p>` : ''}
      ${finding.recommendation ? `<p class="advice"><strong>建议：</strong>${escapeHtml(finding.recommendation)}</p>` : ''}
      ${finding.fixSql ? `<pre><code>${escapeHtml(finding.fixSql)}</code></pre>` : ''}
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
      <h3>${escapeHtml(section.title)}</h3>
      ${section.rows?.length ? `<table class="kv">${section.rows.map((row) => `<tr><th>${escapeHtml(row.name)}</th><td>${escapeHtml(row.value)}</td></tr>`).join('')}</table>` : ''}
      ${section.table?.rows?.length ? `<table class="grid"><thead><tr>${section.table.columns.map((column) => `<th>${escapeHtml(column)}</th>`).join('')}</tr></thead><tbody>${section.table.rows.slice(0, MAX_TABLE_ROWS).map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>` : ''}
    </section>
  `).join('')

  return `
  <div class="cover">
    <div>
      <h1>数据库巡检报告</h1>
      <div class="meta">${escapeHtml(result.name)} · ${escapeHtml(meta.host)} · ${meta.typeLabel} ${escapeHtml(result.version)}</div>
      <div class="meta">巡检时间 ${meta.time} · 耗时 ${meta.duration}${result.demo ? ' · 演示数据' : ''}</div>
    </div>
    <div class="score">
      <b>${result.score}</b>
      <div><span>健康评分 / 100</span><span class="pill">${escapeHtml(result.gradeLabel)}</span></div>
    </div>
  </div>

  <h2>风险分布</h2>
  <p>${escapeHtml(result.summary)}</p>
  <table>
    <thead><tr><th>维度</th><th class="num">得分</th><th class="num">高危</th><th class="num">中危</th><th class="num">低危</th><th class="num">建议</th></tr></thead>
    <tbody>${dimensions}</tbody>
  </table>

  <h2>风险清单</h2>
  ${findings || '<p class="note">本次巡检未发现风险项。</p>'}

  <h2>采集明细</h2>
  ${sections || '<p class="note">没有采集到明细数据。</p>'}

  ${result.warnings.length ? `<h2>采集提示</h2><ul class="note">${result.warnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join('')}</ul>` : ''}

  <p class="note">${escapeHtml(meta.footer)}</p>`
}

/**
 * 生成 Markdown 正文（不含模板）
 * @param {object} result 巡检结果
 * @returns {string} Markdown
 */
function markdownContent(result) {
  const lines = []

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
    lines.push(...result.warnings.map((warning) => `- ${warning}`))
    lines.push('')
  }

  return lines.join('\n')
}

/**
 * HTML 报告
 * @param {object} result 巡检结果
 * @param {string=} template 模板
 * @returns {string} HTML
 */
export function reportHtml(result, template) {
  const meta = reportMeta(result)
  const content = htmlContent(result, meta)
  const safe = Object.fromEntries(
    Object.entries(meta).map(([key, value]) => [key, key === 'accent' ? value : escapeHtml(value)]),
  )

  return renderTemplate(template || DEFAULT_HTML_TEMPLATE, { ...safe, content })
}

/**
 * Markdown 报告
 * @param {object} result 巡检结果
 * @param {string=} template 模板
 * @returns {string} Markdown
 */
export function reportMarkdown(result, template) {
  const meta = reportMeta(result)
  const content = markdownContent(result)

  return `${renderTemplate(template || DEFAULT_MARKDOWN_TEMPLATE, {
    ...meta,
    content,
  }).trim()}\n`
}

/* ================= Word（docx） ================= */

/**
 * 转义 XML
 * @param {string} text 文本
 * @returns {string} XML 安全文本
 */
function escapeXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * 生成一个文本 run
 * @param {string} text 文本
 * @param {object=} options 样式
 * @returns {string} XML
 */
function runXml(text, options = {}) {
  const props = []

  if (options.bold) props.push('<w:b/>')
  if (options.italic) props.push('<w:i/>')
  if (options.color) props.push(`<w:color w:val="${options.color}"/>`)
  if (options.code) props.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="微软雅黑"/><w:shd w:fill="F1F5F9"/>')

  return `<w:r><w:rPr>${props.join('')}</w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`
}

/**
 * 解析行内 markdown（粗体、行内代码、斜体、链接）
 * @param {string} text 文本
 * @returns {string} XML runs
 */
function inlineXml(text) {
  const runs = []
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g
  let last = 0
  let match = pattern.exec(text)

  while (match) {
    if (match.index > last) runs.push(runXml(text.slice(last, match.index)))

    const token = match[0]

    if (token.startsWith('**')) {
      runs.push(runXml(token.slice(2, -2), { bold: true }))
    } else if (token.startsWith('`')) {
      runs.push(runXml(token.slice(1, -1), { code: true }))
    } else if (token.startsWith('*')) {
      runs.push(runXml(token.slice(1, -1), { italic: true }))
    } else {
      const link = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
      runs.push(runXml(link ? `${link[1]}（${link[2]}）` : token))
    }

    last = match.index + token.length
    match = pattern.exec(text)
  }

  if (last < text.length) runs.push(runXml(text.slice(last)))

  return runs.join('') || '<w:r><w:t xml:space="preserve"></w:t></w:r>'
}

/**
 * 段落 XML
 * @param {string} text 文本
 * @param {object=} options 样式
 * @returns {string} XML
 */
function paragraphXml(text, options = {}) {
  const style = options.style ? `<w:pStyle w:val="${options.style}"/>` : ''
  const indent = options.indent ? `<w:ind w:left="${options.indent}"/>` : ''
  const spacing = options.style === 'Code'
    ? '<w:spacing w:before="0" w:after="0" w:line="260" w:lineRule="auto"/>'
    : ''

  return `<w:p><w:pPr>${style}${indent}${spacing}</w:pPr>${options.raw ? options.raw : inlineXml(text)}</w:p>`
}

/**
 * 表格 XML
 * @param {Array<Array<string>>} rows 行
 * @returns {string} XML
 */
function tableXml(rows) {
  const columns = Math.max(...rows.map((row) => row.length))
  const width = Math.floor(9000 / Math.max(columns, 1))
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="E4E7EC"/>`)
    .join('')
  const grid = Array.from({ length: columns }, () => `<w:gridCol w:w="${width}"/>`).join('')

  const body = rows.map((row, index) => `<w:tr>${row.map((cell) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${paragraphXml(cell, index === 0 ? { raw: inlineXml(cell) } : {})}</w:tc>`).join('')}</w:tr>`).join('')

  return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${borders}</w:tblBorders><w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${body}</w:tbl>`
}

/**
 * Markdown 转 Word 正文
 * @param {string} markdown Markdown
 * @returns {string} document.xml 的 body 内容
 */
function markdownToBodyXml(markdown) {
  const lines = String(markdown).split(/\r?\n/)
  const parts = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index]

    if (!line.trim()) {
      index += 1
      continue
    }

    if (line.startsWith('```')) {
      const code = []

      index += 1

      while (index < lines.length && !lines[index].startsWith('```')) {
        code.push(lines[index])
        index += 1
      }

      index += 1

      for (const line of code.length ? code : [' ']) {
        parts.push(paragraphXml(line || ' ', { style: 'Code', raw: runXml(line || ' ', { code: true }) }))
      }

      continue
    }

    const heading = line.match(/^(#{1,3})\s+(.*)$/)

    if (heading) {
      const level = heading[1].length

      parts.push(paragraphXml(heading[2], { style: `Heading${level}` }))
      index += 1
      continue
    }

    if (/^\|.*\|$/.test(line)) {
      const rows = []

      while (index < lines.length && /^\|.*\|$/.test(lines[index])) {
        const cells = lines[index].split('|').slice(1, -1).map((cell) => cell.trim())

        if (!/^:?-{2,}:?$/.test(cells[0] ?? '')) rows.push(cells)

        index += 1
      }

      if (rows.length) parts.push(tableXml(rows))
      continue
    }

    if (/^[-*]\s+/.test(line)) {
      parts.push(paragraphXml(`• ${line.replace(/^[-*]\s+/, '')}`, { indent: 360 }))
      index += 1
      continue
    }

    if (/^\d+\.\s+/.test(line)) {
      parts.push(paragraphXml(line, { indent: 360 }))
      index += 1
      continue
    }

    if (line.startsWith('>')) {
      parts.push(paragraphXml(line.replace(/^>\s?/, ''), { style: 'Quote' }))
      index += 1
      continue
    }

    if (/^-{3,}$/.test(line.trim())) {
      parts.push(paragraphXml('', { style: 'Rule' }))
      index += 1
      continue
    }

    parts.push(paragraphXml(line))
    index += 1
  }

  return parts.join('')
}

/** Word 样式 */
const WORD_STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="微软雅黑"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="120" w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:before="360" w:after="160"/></w:pPr><w:rPr><w:b/><w:color w:val="0B2545"/><w:sz w:val="34"/><w:szCs w:val="34"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:before="300" w:after="120"/></w:pPr><w:rPr><w:b/><w:color w:val="0F766E"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:before="240" w:after="100"/></w:pPr><w:rPr><w:b/><w:color w:val="1A202C"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="360"/><w:spacing w:after="80"/></w:pPr><w:rPr><w:i/><w:color w:val="5A6472"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F8FAFC"/><w:spacing w:before="0" w:after="0"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="微软雅黑"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Rule"><w:name w:val="Rule"/><w:basedOn w:val="Normal"/><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="E4E7EC"/></w:pBdr><w:spacing w:before="200" w:after="200"/></w:pPr></w:style>
</w:styles>`

const WORD_DOCUMENT = (body) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body>
</w:document>`

const WORD_CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`

const WORD_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`

/* ---- 最小 ZIP（store，不压缩） ---- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)

  for (let index = 0; index < 256; index += 1) {
    let value = index

    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }

    table[index] = value >>> 0
  }

  return table
})()

/**
 * CRC32
 * @param {Buffer} buffer 数据
 * @returns {number} 校验值
 */
function crc32(buffer) {
  let value = 0xffffffff

  for (const byte of buffer) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8)

  return (value ^ 0xffffffff) >>> 0
}

/**
 * 打包 zip（store）
 * @param {Array<{name: string, data: Buffer}>} files 文件
 * @returns {Buffer} zip
 */
function zipStore(files) {
  const locals = []
  const centrals = []
  let offset = 0

  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8')
    const data = file.data
    const crc = crc32(data)
    const local = Buffer.alloc(30 + name.length)

    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    name.copy(local, 30)

    locals.push(local, data)

    const central = Buffer.alloc(46 + name.length)

    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    name.copy(central, 46)

    centrals.push(central)
    offset += local.length + data.length
  }

  const centralSize = centrals.reduce((sum, buffer) => sum + buffer.length, 0)
  const end = Buffer.alloc(22)

  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)

  return Buffer.concat([...locals, ...centrals, end])
}

/**
 * Word 报告（.docx）
 * @param {object} result 巡检结果
 * @param {string=} template Markdown 模板
 * @returns {Buffer} docx
 */
export function reportDocx(result, template) {
  const markdown = reportMarkdown(result, template)
  const document = WORD_DOCUMENT(markdownToBodyXml(markdown))

  return zipStore([
    { name: '[Content_Types].xml', data: Buffer.from(WORD_CONTENT_TYPES, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(WORD_RELS, 'utf8') },
    { name: 'word/document.xml', data: Buffer.from(document, 'utf8') },
    { name: 'word/styles.xml', data: Buffer.from(WORD_STYLES, 'utf8') },
  ])
}