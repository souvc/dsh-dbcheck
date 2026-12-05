/**
 * MongoDB 采集器：官方 mongodb 驱动。
 * 只读命令：serverStatus / hello / replSetGetStatus / listDatabases / dbStats / currentOp。
 */
import { createRequire } from 'node:module'
import { reportLog, reportStep } from '../progress.js'
import { typeMeta } from '../types.js'

const require = createRequire(import.meta.url)

/**
 * 加载驱动
 * @returns {object} mongodb
 */
function driver() {
  try {
    return require('mongodb')
  } catch {
    throw new Error('缺少 mongodb 驱动：在插件目录执行 npm install mongodb 后重启 Harness')
  }
}

/**
 * 连接 URI
 * @param {object} source 数据源
 * @param {string} database 库名
 * @returns {string} URI
 */
function uriOf(source, database) {
  const meta = typeMeta(source.type)
  const host = source.host || '127.0.0.1'
  const port = Number(source.port) || meta.defaultPort || 27017
  const auth = source.user
    ? `${encodeURIComponent(source.user)}:${encodeURIComponent(source.password ?? '')}@`
    : ''
  const params = new URLSearchParams({
    authSource: database || 'admin',
    directConnection: 'true',
    serverSelectionTimeoutMS: '8000',
    connectTimeoutMS: '8000',
  })

  return `mongodb://${auth}${host}:${port}/${database || 'admin'}?${params}`
}

/**
 * 转数字
 * @param {unknown} value 值
 * @param {number=} fallback 默认
 * @returns {number} 数字
 */
function num(value, fallback = 0) {
  const parsed = Number(value)

  return Number.isFinite(parsed) ? parsed : fallback
}

/**
 * 采集 MongoDB
 * @param {object} source 数据源
 * @returns {Promise<object>} 上下文
 */
export async function collectMongodb(source) {
  const { MongoClient } = driver()
  const startedAt = Date.now()
  const warnings = []
  const warn = (message) => {
    warnings.push(message)
    reportLog('warn', message)
  }
  const database = source.database || 'admin'

  reportStep('连接数据库')
  const client = new MongoClient(uriOf(source, database), { serverSelectionTimeoutMS: 8000 })
  await client.connect()

  try {
    const admin = client.db('admin')

    reportStep('读取服务器状态')
    const status = await admin.command({ serverStatus: 1 })
    reportStep('读取副本集状态')
    let repl = null

    try {
      repl = await admin.command({ replSetGetStatus: 1 })
    } catch (error) {
      warn(`读取副本集状态：${String(error.message ?? error).slice(0, 160)}`)
    }

    reportStep('读取启动参数')
    let cmdline = null

    try {
      cmdline = await admin.command({ getCmdLineOpts: 1 })
    } catch (error) {
      warn(`读取启动参数：${String(error.message ?? error).slice(0, 160)}`)
    }

    reportStep('读取数据库清单')
    let databases = []

    try {
      const list = await admin.command({ listDatabases: 1, nameOnly: false })

      databases = (list.databases ?? []).map((item) => ({
        name: item.name,
        sizeMb: num(item.sizeOnDisk) / 1024 / 1024,
        empty: Boolean(item.empty),
      }))
    } catch (error) {
      warn(`读取数据库清单：${String(error.message ?? error).slice(0, 160)}`)
    }

    reportStep('读取当前操作')
    let ops = []

    try {
      const current = await admin.command({ currentOp: 1, active: true, secs_running: { $gte: 1 } })

      ops = (current.inprog ?? []).map((item) => ({
        opid: item.opid,
        op: item.op,
        ns: item.ns,
        secs: num(item.secs_running),
        client: item.client,
        desc: item.desc,
        command: item.command ? Object.keys(item.command).slice(0, 5).join(',') : '',
      }))
    } catch (error) {
      warn(`读取当前操作：${String(error.message ?? error).slice(0, 160)}`)
    }

    reportStep('读取库统计')
    const dbStats = []
    const collections = []

    for (const item of databases.filter((entry) => !['admin', 'config', 'local'].includes(entry.name)).slice(0, 10)) {
      try {
        const stats = await client.db(item.name).stats()

        dbStats.push({
          name: item.name,
          collections: num(stats.collections),
          objects: num(stats.objects),
          dataSizeMb: num(stats.dataSize) / 1024 / 1024,
          storageSizeMb: num(stats.storageSize) / 1024 / 1024,
          indexes: num(stats.indexes),
          indexSizeMb: num(stats.indexSize) / 1024 / 1024,
        })

        if (collections.length < 60) {
          const names = await client.db(item.name).listCollections({}, { nameOnly: true }).toArray()

          for (const collection of names.slice(0, 60 - collections.length)) {
            try {
              const collStats = await client.db(item.name).command({ collStats: collection.name })

              collections.push({
                db: item.name,
                name: collection.name,
                count: num(collStats.count),
                sizeMb: num(collStats.size) / 1024 / 1024,
                storageSizeMb: num(collStats.storageSize) / 1024 / 1024,
                indexes: num(collStats.nindexes),
                indexSizeMb: num(collStats.totalIndexSize) / 1024 / 1024,
                capped: Boolean(collStats.capped),
              })
            } catch {
              // 单个集合没权限就跳过
            }
          }
        }
      } catch (error) {
        warn(`读取 ${item.name} 统计：${String(error.message ?? error).slice(0, 160)}`)
      }
    }

    const security = cmdline?.parsed?.security ?? {}
    const wiredTiger = status.wiredTiger?.cache ?? {}
    const cacheUsed = num(wiredTiger['bytes currently in the cache'])
    const cacheMax = num(wiredTiger['maximum bytes configured'])
    const cacheDirty = num(wiredTiger['tracked dirty bytes in the cache'])
    const connections = status.connections ?? {}
    const replMembers = (repl?.members ?? []).map((member) => ({
      name: member.name,
      state: member.stateStr ?? member.state,
      health: num(member.health, 1),
      lagSec: member.optimeDate ? Math.max(0, Math.round((Date.now() - new Date(member.optimeDate).getTime()) / 1000)) : null,
    }))

    return {
      type: source.type ?? 'mongodb',
      product: source.type ?? 'mongodb',
      label: source.name,
      host: source.host,
      port: Number(source.port) || typeMeta(source.type).defaultPort || 27017,
      database,
      version: status.version ?? '',
      uptimeSec: num(status.uptime),
      hostName: status.host ?? '',
      process: status.process ?? '',
      security: {
        authorization: security.authorization ?? 'disabled',
        javascriptEnabled: security.javascriptEnabled !== false,
        authenticationMechanisms: cmdline?.parsed?.setParameter?.authenticationMechanisms ?? '',
        tlsMode: cmdline?.parsed?.net?.tls?.mode ?? '',
      },
      connections: {
        current: num(connections.current),
        available: num(connections.available),
        totalCreated: num(connections.totalCreated),
        active: num(status.globalLock?.activeClients?.total),
      },
      opcounters: status.opcounters ?? {},
      memory: {
        residentMb: num(status.mem?.resident),
        virtualMb: num(status.mem?.virtual),
        mappedMb: num(status.mem?.mapped),
      },
      globalLock: {
        currentQueue: num(status.globalLock?.currentQueue?.total),
        activeClients: num(status.globalLock?.activeClients?.total),
      },
      wiredTiger: {
        cacheUsedMb: cacheUsed / 1024 / 1024,
        cacheMaxMb: cacheMax / 1024 / 1024,
        cacheDirtyMb: cacheDirty / 1024 / 1024,
        cacheDirtyPct: cacheUsed ? (cacheDirty * 100) / cacheUsed : null,
        cacheUsedPct: cacheMax ? (cacheUsed * 100) / cacheMax : null,
      },
      repl: repl
        ? {
          set: repl.set,
          myState: repl.myState,
          members: replMembers,
          primary: replMembers.find((member) => member.state === 'PRIMARY')?.name ?? '',
          down: replMembers.filter((member) => member.health === 0).length,
          lagSec: Math.max(0, ...replMembers.map((member) => member.lagSec ?? 0)),
        }
        : { configured: false },
      databases,
      dbStats,
      collections,
      currentOps: ops,
      collectMs: Date.now() - startedAt,
      warnings,
    }
  } finally {
    await client.close().catch(() => null)
  }
}

/**
 * 测试连接
 * @param {object} source 数据源
 * @returns {Promise<{ok: boolean, version?: string, latencyMs: number, message: string}>} 结果
 */
export async function testMongodb(source) {
  const { MongoClient } = driver()
  const startedAt = Date.now()
  const client = new MongoClient(uriOf(source, source.database || 'admin'), { serverSelectionTimeoutMS: 8000 })

  try {
    await client.connect()
    const result = await client.db('admin').command({ buildInfo: 1 })

    return { ok: true, version: result.version, latencyMs: Date.now() - startedAt, message: '连接成功' }
  } finally {
    await client.close().catch(() => null)
  }
}

export default { collectMongodb, testMongodb }