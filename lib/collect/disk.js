/**
 * 磁盘余量：本机 statfs 读真值，SQL 只给库内可见的文件占用。
 * 远程库的 datadir 在本机不存在，读不到就留空，不臆造 total/free。
 */
import { statfsSync } from 'node:fs'
import { num, pct } from '../util.js'

/**
 * 读本机文件系统容量。路径不存在、无权限或不支持时返回 null。
 * @param {string} path 本机路径
 * @returns {{path: string, totalBytes: number, freeBytes: number, usedBytes: number, freePct: number}|null} 容量
 */
export function readVolume(path) {
  if (!path || typeof path !== 'string') return null

  try {
    const stat = statfsSync(path)
    const totalBytes = num(stat.blocks) * num(stat.bsize)
    const freeBytes = num(stat.bavail) * num(stat.bsize)

    if (!totalBytes) return null

    return {
      path,
      totalBytes,
      freeBytes,
      usedBytes: totalBytes - freeBytes,
      freePct: pct(freeBytes, totalBytes),
    }
  } catch {
    return null
  }
}

/**
 * 拼出统一的 volumes 上下文：statfs 真值优先，文件占用永远保留。
 * @param {{path?: string, mountPath?: string, files?: Array<{name: string, bytes: number}>}} options 参数
 * @returns {object} volumes
 */
export function buildVolumes({ path = '', mountPath = '', files = [] }) {
  // mountPath 是用户显式配的本机挂载点，优先级高于服务端 datadir
  const volume = readVolume(mountPath || path)
  const cleanFiles = files.filter((item) => num(item.bytes) > 0)

  return {
    path: path || mountPath,
    mountPath: mountPath || '',
    totalBytes: volume?.totalBytes ?? 0,
    freeBytes: volume?.freeBytes ?? 0,
    usedBytes: volume?.usedBytes ?? 0,
    freePct: volume ? volume.freePct : null,
    statfs: Boolean(volume),
    files: cleanFiles,
    fileBytes: cleanFiles.reduce((sum, item) => sum + num(item.bytes), 0),
  }
}
