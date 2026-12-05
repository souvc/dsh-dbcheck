/**
 * 生成浏览器半片 client.js：把 lib/util.js（格式化与维度定义）内联进 client/ui.js。
 * 不做打包器，只做「去 ESM 语法 + 拼接」，保证面板里用的数值格式与报告一致。
 *
 * 用法：node scripts/build-client.mjs [--check]
 *   --check 只对比，不写盘；不一致时退出码 1（自检用）
 */
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const checkOnly = process.argv.includes('--check')

/** 按顺序内联的共享模块 */
const SHARED_FILES = ['lib/util.js', 'lib/types.js', 'client/icons.js']

/**
 * 去掉 ESM 语法：import 整行删掉，export 关键字去掉
 * @param {string} code 源码
 * @returns {string} 可直接放在函数体里的脚本
 */
function stripModuleSyntax(code) {
  return code
    .replace(/^import\s+[^;\n]+from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^import\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^export\s+(?=(?:async\s+)?function|const|let|var|class)/gm, '')
    .replace(/^export\s*\{[^}]*\}\s*;?\s*$/gm, '')
}

const shared = []

for (const file of SHARED_FILES) {
  const code = stripModuleSyntax(await readFile(join(root, file), 'utf8')).trim()

  shared.push(`    /* ---- ${file} ---- */\n${code.replace(/^/gm, '    ')}`)
}

const ui = (await readFile(join(root, 'client/ui.js'), 'utf8')).trimEnd()

const output = `/**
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

${shared.join('\n\n')}

${ui}
  },
})
`

const target = join(root, 'client.js')
const current = await readFile(target, 'utf8').catch(() => '')

if (checkOnly) {
  if (current !== output) {
    console.error('client.js 与源文件不一致，请执行 npm run build')
    process.exit(1)
  }

  console.log('client.js 已是最新')
} else {
  await writeFile(target, output, 'utf8')
  console.log(`client.js 已生成：${output.length} 字节 / ${output.split('\n').length} 行`)
}