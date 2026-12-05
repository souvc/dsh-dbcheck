/**
 * HTML → PDF：调用本机 Edge / Chrome 的无头打印。
 * 不依赖任何 npm 包；找不到浏览器时给出可操作的提示。
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/** 候选浏览器（按优先级） */
function candidates() {
  const list = []
  const env = process.env.DSH_DBCHECK_CHROME

  if (env) list.push(env)

  if (process.platform === 'win32') {
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files'
    const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
    const localAppData = process.env.LOCALAPPDATA || ''

    list.push(
      path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    )

    if (localAppData) list.push(path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'))
  } else if (process.platform === 'darwin') {
    list.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    )
  } else {
    list.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge')
  }

  return list
}

/** 已探测到的浏览器路径 */
let cachedBrowser

/**
 * 找可用的 Chromium 内核浏览器
 * @returns {string} 路径
 */
export function findBrowser() {
  if (cachedBrowser && existsSync(cachedBrowser)) return cachedBrowser

  for (const candidate of candidates()) {
    if (candidate && existsSync(candidate)) {
      cachedBrowser = candidate
      return candidate
    }
  }

  throw new Error('没有找到 Chrome / Edge，无法生成 PDF。可以先导出 HTML，再用浏览器「打印 → 另存为 PDF」；或设置环境变量 DSH_DBCHECK_CHROME 指向浏览器可执行文件。')
}

/**
 * 执行无头打印
 * @param {string} browser 浏览器
 * @param {string[]} args 参数
 * @param {number} timeout 超时毫秒
 * @returns {Promise<{code: number, stderr: string}>} 结果
 */
function run(browser, args, timeout) {
  return new Promise((resolve, reject) => {
    const child = spawn(browser, args, { windowsHide: true })
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill()
      reject(new Error('生成 PDF 超时（浏览器 30 秒没有返回）'))
    }, timeout)

    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)

      if (stderr.length > 4000) stderr = stderr.slice(-4000)
    })

    child.on('error', (cause) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(cause)
    })

    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, stderr })
    })
  })
}

/**
 * HTML 转 PDF
 * @param {string} html 完整 HTML
 * @returns {Promise<Buffer>} PDF
 */
export async function htmlToPdf(html) {
  const browser = findBrowser()
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-dbcheck-pdf-'))

  try {
    const htmlPath = path.join(dir, 'report.html')
    const pdfPath = path.join(dir, 'report.pdf')
    const profile = path.join(dir, 'profile')
    const url = pathToFileURL(htmlPath).href

    await writeFile(htmlPath, html, 'utf8')

    const baseArgs = [
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--no-pdf-header-footer',
      `--user-data-dir=${profile}`,
      '--virtual-time-budget=3000',
      `--print-to-pdf=${pdfPath}`,
      url,
    ]

    let result = await run(browser, ['--headless=new', ...baseArgs], 30_000)

    // 老版本只认 --headless
    if (result.code !== 0 || !existsSync(pdfPath)) {
      result = await run(browser, ['--headless', ...baseArgs], 30_000)
    }

    if (!existsSync(pdfPath)) {
      const detail = result.stderr.trim().split(/\r?\n/).slice(-3).join(' ')

      throw new Error(`浏览器没有生成 PDF${detail ? `：${detail}` : ''}`)
    }

    return await readFile(pdfPath)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}