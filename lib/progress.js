/**
 * 巡检进度上下文：用 AsyncLocalStorage 把「当前任务」传到采集层，
 * 采集器只需要在每次查询前调用 reportStep(label)，不用改函数签名。
 */
import { AsyncLocalStorage } from 'node:async_hooks'

const storage = new AsyncLocalStorage()

/**
 * 在某个进度上报器下执行
 * @param {{step?: Function, log?: Function}} reporter 上报器
 * @param {Function} fn 任务
 * @returns {Promise<any>} 任务返回值
 */
export function withProgress(reporter, fn) {
  return storage.run(reporter ?? {}, fn)
}

/**
 * 上报一个步骤（同一标签重复上报会被任务层忽略）
 * @param {string} label 步骤名
 */
export function reportStep(label) {
  const reporter = storage.getStore()

  if (reporter?.step) reporter.step(label)
}

/**
 * 上报一条日志
 * @param {'info'|'warn'|'error'|'success'} level 级别
 * @param {string} message 内容
 * @param {string=} detail 细节
 */
export function reportLog(level, message, detail) {
  const reporter = storage.getStore()

  if (reporter?.log) reporter.log(level, message, detail)
}