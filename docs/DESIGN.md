# dsh-dbcheck 设计说明

## 1. 定位

把「连库 → 采集 → 规则判定 → 评分 → 报告」这条链路，做成 DeepSeek Harness 插件：

- **Host 半片**（Node）负责真连库、跑 SQL、算分、存历史、出报告。
- **浏览器半片**（React）负责展示与交互，不接触连接密码。
- **Agent 工具**让对话里也能直接巡检，把结论交给模型。

边界刻意收窄：只读、单次快照、不要 agent 常驻进程、不引入采集代理。

## 2. 架构

```
DSH Web ──► client.js（浏览器半片，__ModuleLoader__ 注册；含内联 SVG 图标）
              │  fetch /dbcheck/api/*
              ▼
           index.js（Host 半片，ctx.webServer.register prefix /dbcheck）
              ├─ lib/store.js      数据源 / 历史 / 规则维护 / 原子写
              ├─ lib/progress.js   采集进度 reporter（AsyncLocalStorage）
              ├─ lib/jobs.js       巡检任务表（进度 / 步骤 / 日志 / 结果）
              ├─ lib/ruleconfig.js 规则目录、启停与等级覆盖
              ├─ lib/collect/*     只读采集（mysql2 / pg / oracledb / mssql / mongodb / dmdb / node:sqlite / fetch / net）
              ├─ lib/collect/registry.js  类型 → 采集器 / 规则 / 演示的唯一注册表
              ├─ lib/types.js      23 种数据库元数据（默认端口、账号、协议族）
              ├─ lib/rules/*       161 条规则（纯函数，读归一化上下文）
              ├─ lib/engine.js     评分、汇总
              ├─ lib/report.js     Markdown / HTML / Word 渲染与模板占位
              ├─ lib/pdf.js        HTML → PDF（本机 Edge / Chrome 无头打印）
              ├─ lib/templateconfig.js 模板读取、保存与恢复默认
              ├─ lib/sections.js   采集明细的章节与关键指标
              └─ lib/demo.js       二十三套演示上下文（每种类型一套）
```

分层原则：采集层只负责把库里的东西变成普通对象（`params` / `status` / `sessions` / `tables` / `users` …），规则层只做判断，展示层只做渲染。任何一层挂掉都不拖垮另外两层——采集按章节 try/catch，规则逐条 try/catch，失败进 `warnings`。

### 类型扩展：注册表驱动

- `lib/types.js`：`ENGINES` 是唯一类型清单（23 项），字段 `key / label / short / family / tone / defaultPort / defaultUser / defaultDatabase / driver / hint / vendor`；导出 `typeMeta / typeDefaults / familyOf / endpointOf`。面板下拉、Host 默认值、驱动提示都读它。
- `lib/collect/registry.js`：`FAMILIES` 按协议族注册 `collect / test / rules / demo`。同族共用采集器与规则——MySQL 系 5 种、PG 系 8 种、SQLite、ClickHouse、Redis 2 种（含 Redis Cluster），以及 Oracle 2 种、SQL Server、MongoDB、DM8、Db2、HaloDB。
- `index.js` 的 `TYPES`、`/api/test`、`/api/run` 全部走 `engineList()` / `testOf()` / `collectOf()`；`engine.js` 的 `rulesOf` 与 `sectionsOf()` 走注册表；`ruleconfig.js` 的规则库按协议族分组，`ruleConfigFor(tidb)` 会映射到 mysql 规则库；规则对象可用 `appliesTo` 声明适用产品，`ruleList(tidb)` 会返回 `applies` 标记与 `applicable / skipped` 统计。
- 新增类型不改主流程：加 `types.js` 一条 → 新协议才写 `collect/xxx.js` → 写规则并在 `FAMILIES` 注册 → 可选补 `demo.js` 与 `sections.js`。测试会覆盖新类型。
- 产品差异用 `rule.appliesTo` + `ctx.product` 表达：同协议族但语义不同的产品（如 TiDB 没有 binlog / InnoDB 缓冲池）会自动跳过对应规则，不需要在采集层写 if。

### ClickHouse 采集

- 走 HTTP 接口（默认 8123），`POST` SQL + `FORMAT JSON`，认证头 `X-ClickHouse-User / X-ClickHouse-Key`，URL 带 `max_execution_time=8`。
- 章节：版本与 uptime、settings、metrics、events、表清单与总量、part 数量、活跃查询、mutation、副本、磁盘；副本表在单机上不存在属正常，静默跳过。
- 超时用 `AbortSignal.timeout(10s)`；HTTP 非 200 取响应首行作为错误。

### 磁盘余量采集（MySQL / PostgreSQL）

- 纯 SQL 读不到文件系统 free，采集层分两路：`lib/collect/disk.js` 用 `statfsSync` 读本机挂载点得到真实 total/free/freePct；SQL 只读查询给出库内可见的占用构成（MySQL `SHOW BINARY LOGS`，PG `pg_ls_waldir()`），合成 `ctx.volumes`。
- 路径优先级：数据源的 `diskPath`（用户显式配置的本机挂载点）> 服务端 `datadir` / `data_directory`。远程库两者都读不到时 `statfs: false`，指标卡显示「未采集」，DISK-01 规则跳过，不臆造风险。
- `buildVolumes` 是纯函数，两个采集器共用；`npm test` 覆盖「余量不足触发」「远程库不误报」「binlog/WAL 膨胀」三种判定。

### Redis 采集

- 自写 RESP2 客户端（`node:net` / `node:tls`），命令串行、8s 超时；超时直接断开避免回复串包。
- 只发只读命令：`INFO`、`CONFIG GET`（7 以下不支持多参数时逐个降级读取）、`DBSIZE`、`SLOWLOG LEN/GET`、`CLIENT LIST`、`CLUSTER INFO`。
- `requirepass` 只保留「是否设置」布尔值，原值立即丢弃，绝不出现在接口与报告里。
- Cluster 先 `CLUSTER NODES` 解析主节点，再逐主节点采集 INFO 并在内存中汇总；最多 12 个分片，单节点失败只记 warning。

### Oracle / SQL Server / MongoDB / DM8 / Db2 采集

- **Oracle**：`oracledb` thin 模式，连接串 `host:port/service`；`outFormat=4002` 统一对象行。章节：版本、实例、数据库、参数、SGA/PGA、缓存命中、会话、长查询、锁、表空间、临时表空间、数据文件、redo、无效对象、归档错误、RMAN 备份。缺 `DBA_*` 权限时对应章节记 warning。
- **SQL Server**：`mssql` 连接池，`requestTimeout=10s`；章节：版本、实例、配置、数据库、文件、会话、长查询、锁等待、等待统计、内存计数器、备份、索引碎片、tempdb。查询只读 `sys.*` / `msdb`。
- **MongoDB**：官方驱动；`serverStatus`、`getCmdLineOpts`、`listDatabases`、`dbStats`、`collStats`、`currentOp`、`replSetGetStatus`，单节点或副本集；不覆盖 mongos 分片拓扑。
- **DM8**：`dmdb` 驱动，`outFormat=4002`；表空间按 `DBA_DATA_FILES` 聚合、剩余空间读 `DBA_FREE_SPACE`，避免依赖不同小版本的 `DBA_TABLESPACES` 统计列。
- **Db2**：可选 `ibm_db`，连接串带 `ConnectTimeout=10`；章节：实例、配置、表空间、连接、活动、锁、死锁、缓冲池、大表、无效对象、备份。未安装驱动时抛出一句可操作的提示，不影响其它类型。
- 所有新采集器都通过 `reportStep` / `reportLog` 上报进度，单章节失败只 `warn`，不中断整次巡检。

### 图标

- `client/icons.js` 在构建时内联进 `client.js`，用 `ENGINES` 生成 `DB_ICONS`，不请求外部资源。
- `ICON_META` 保存每个类型的品牌色和两字缩写；SVG 统一为圆角方块 + 数据库圆柱 + 缩写，浅色/深色主题共用。
- 面板的 `typeIcon(type)` 把 SVG 注入 13px 容器；数据源卡片、下拉、演示卡片、定时计划、规则库共用。

## 3. 一次巡检

1. `POST /api/run`：按 `sourceId` 取数据源（或用 `demo` 取演示），创建 job 后立即返回 `202`；采集在后台跑，`withTimeout` 包住整个流程（60s）。
2. `collect(type)`：分章节查询，每章独立容错；SQLite 只读打开失败时回退普通打开再靠 SQL 保证只读。采集器通过 `AsyncLocalStorage` 里的 reporter 自动上报步骤与 warn 日志，函数签名不变。

   MySQL 额外做了慢查询与大数据量保护：连接后 `SET SESSION MAX_EXECUTION_TIME=5000`（MariaDB 回退 `max_statement_time`），客户端再加 8s 看门狗（超时直接断开连接并把后续章节标为跳过）；表级统计先 `COUNT(*)`（不带 `TABLE_TYPE`，5.7 上加这个条件会逐表开统计、5000 张表能跑 14s），超过 400 张（指定库 1500 张）就跳过表清单与容量统计，只记一条可解释的 warning。
3. `evaluate(type, ctx, { rules })`：逐条规则跑，命中产出 finding；单条异常只记 warning。`rules` 来自规则库维护项，可跳过停用规则、覆盖 severity，不传则用默认。
4. `scoreDimensions` → `gradeOf` → `toSummary`：算出维度分、总分、等级、各档计数。
5. `sections` 组装采集明细，`metrics` 取 6 个关键指标。
6. 落库（`runs` 上限：全局 40、单数据源 20），返回完整结果；失败时 `addFailedRun` 记一条 `status: 'failed'` + error + logs。
7. 报告按需生成：`GET /api/report/:id.md|.html|.docx|.pdf`，模板从 `state.json.templates` 实时读取；HTML 单文件无脚本，Word 是 OOXML（自写最小 zip，无第三方库），PDF 调本机 Edge / Chrome 无头打印；失败记录返回 `409`。

### 进度与日志

- `lib/progress.js`：用 `AsyncLocalStorage` 把 reporter 传进采集层；`reportStep(label)` 开新步骤并结束上一步，`reportLog(level, message, detail)` 记一条日志。
- `lib/jobs.js`：内存任务表（最多 24 个），记录 `status / percent / steps / logs / error / result`；步骤数驱动百分比（6 + steps×6，上限 92，完成时 100），日志最多 200 条、单条 400 字、detail 1600 字。
- `index.js` 的 `executeJob`：跑 `runOne`，成功 `finishJob`，失败 `failJob` 并落失败历史；`GET /api/jobs/:id` 供面板轮询。
- 前端每 320ms 轮询一次，进度层展示百分比、步骤、耗时与日志；成功 1.4s 后自动收起，失败保留现场并提供重跑入口。

### 定时巡检

- `lib/schedule.js`：计划存 `state.json.schedules`；`computeNextRun` 按 `daily / weekly / interval / once` 算下次时间（本地时区；interval 从上次执行起算，每天/每周从上一个计划时间往后推避免漂移，落后太多则从现在起算）。
- `startScheduler`：启动 3s 后首检，之后每 20s `tickSchedules` 一遍；到点且未在跑的计划触发 `runFn`，最多并发 2 个；`setTimeout / setInterval` 都 `unref`，不阻止进程退出；`ctx.effect` 返回 `stop`，插件卸载时清理。
- 错过的任务：计划时间早于「本次启动 − 20s」视为关闭期间错过，默认只把 `nextRunAt` 推到未来；计划勾了 `catchUp` 才补跑一次。
- `index.js` 的 `runScheduled`：复用 `executeJob`（同一套采集、规则、超时与失败落库），结果附 `trigger: 'schedule'` 与 `scheduleId`；结束后 `markScheduleRun` 回写 `lastStatus / lastScore / lastError / runCount` 并推进 `nextRunAt`；`once` 模式执行后自动停用。
- 「立即执行」`POST /api/schedules/:id/run` 走同一任务流并返回 job 供面板轮询，执行后同样回写计划状态。

## 4. 接口

前缀 `/dbcheck`，全部 JSON（报告接口除外）。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/meta` | 版本、数据目录、驱动可用性、类型、演示实例、规则条数 |
| GET | `/api/sources` | 数据源列表（已剥密码，附 `passwordSet` / 最近分数） |
| POST | `/api/sources` | 新增或更新；密码留空表示沿用旧密码 |
| DELETE | `/api/sources?id=` | 删除数据源及其历史、绑定它的定时计划 |
| POST | `/api/test` | 测试连接，支持未保存的临时连接信息 |
| POST | `/api/run` | 起巡检任务：body `{ sourceId }` 或 `{ demo }`，可选 `persist`；立即返回 `202 { job }`，`sync: 1` 时同步返回快照（自检用） |
| GET | `/api/jobs/:id` | 任务快照：`status / percent / step / steps / logs / error / result` |
| GET | `/api/runs?sourceId=` | 历史摘要列表（带 `status` / `error` / `logCount` / `trigger` / `scheduleId`） |
| GET | `/api/runs/:id` | 单次完整结果（失败记录带 `error` 与 `logs`） |
| DELETE | `/api/runs/:id` | 删除一条历史 |
| GET | `/api/report/:id.md` / `.html` / `.docx` / `.pdf` | 下载报告（失败记录 409；PDF 依赖本机浏览器） |
| GET | `/api/rules?type=` | 规则清单：`id / title / dimension / type / defaultSeverity / enabled / severity / customized` + 统计 |
| POST | `/api/rules` | 维护规则：`{ id, enabled?, severity? }`，或 `{ reset: true }` 恢复默认 |
| GET | `/api/templates` | 模板清单：`key / label / desc / body / defaultBody / customized` + 变量说明 |
| GET | `/api/templates/preview?preset=` | 用演示巡检结果渲染指定风格的 HTML 预览，不写历史、不改当前配置 |
| POST | `/api/templates` | 保存模板：`{ format, body }`；或 `{ format, reset: true }` 恢复默认 |
| GET | `/api/schedules` | 定时计划清单：`id / name / sourceId / sourceName / enabled / mode / time / weekdays / intervalMinutes / at / persist / catchUp / nextRunAt / last* / runCount / running` |
| POST | `/api/schedules` | 新增或更新计划：`{ id?, name, sourceId, mode, time?, weekdays?, intervalMinutes?, at?, enabled?, persist?, catchUp?, note? }`，保存时重算 `nextRunAt` |
| DELETE | `/api/schedules?id=` | 删除计划（历史保留） |
| POST | `/api/schedules/:id/run` | 立即按计划执行一次：返回 `202 { job }`，完成后回写计划状态 |

响应头细节：报告下载用 ASCII 回退文件名 + `filename*=UTF-8''`，因为 Node 的 header 只接受 latin1。

## 5. Agent 工具

| 工具 | 参数 | 返回 |
| --- | --- | --- |
| `dbcheck_inspect` | `sourceId` / `sourceName` / `demo` / `connection` / `withReport` | 评分、等级、五维、计数、findings（含 fixSql）、warnings、可选 Markdown 报告 |
| `dbcheck_sources` | 无 | 已配置数据源与演示实例列表 |

工具走 `ctx.inject(['tools'], …)` + `ctx.tools.register`，`output.render` 给一段易读文本，模型可以直接复述结论。

## 6. 评分

- 扣分：`high 20 / medium 10 / low 4 / info 1`。
- 同维度内按严重度排序后乘衰减系数 `[1, .8, .65, .5, .4, .32, .26, .2, .16, .12]`，之后不再衰减——避免「一个维度 10 条小问题」把分数压到 0。
- 维度分 `= max(0, 100 − 扣分)`；总分按权重合成：性能 26%、可用性 22%、配置 20%、安全 20%、容量 12%。
- 等级：`≥90 健康`、`≥78 良好`、`≥62 一般`、`≥45 风险`、其余 `严重`。
- 演示数据校准（23 套，每种类型一套）：MySQL 63 / MariaDB 61 / TiDB 70 / OceanBase MySQL 65 / GBase 8a 70 / PostgreSQL 77 / KingbaseES 77 / openGauss 70 / HighGo 74 / UXDB 77 / Vastbase 76 / IvorySQL 77 / SQLite 95 / ClickHouse 78 / Redis 77 / Redis Cluster 76 / Oracle 79 / OceanBase Oracle 86 / SQL Server 76 / MongoDB 81 / 达梦 DM8 78 / IBM Db2 81 / HaloDB 74——同族产品复用基准上下文，只改版本、端口和几处代表性问题，用来验证「分数有区分度」而不是全绿或全红。

## 7. 数据结构

`result`：

```
id type sourceId name host port database version
startedAt finishedAt durationMs
score grade gradeLabel
counts { high medium low info }
dimensions [{ key label weight score counts }]
findings [{ id ruleId title severity dimension detail evidence recommendation fixSql impact }]
metrics [{ label value hint status }]
sections [{ key title rows }]
warnings [string]  demo boolean  summary string
trigger 'manual' | 'schedule'   scheduleId string | null
```

`state.json`（`~/.dsh/dsh-dbcheck/`，可用 `DSH_DBCHECK_DIR` 覆盖）：

```
{ version, sources: [...], runs: [...], rules: {}, templates: {}, schedules: [...], updatedAt }
```

`rules` 只存被改过的项（`{ [ruleId]: { enabled?: false, severity?: 'low' } }`），为空即全部默认；规则元信息与默认等级由 `lib/ruleconfig.js` 用演示上下文推导，避免手写两份清单。

`templates` 只存自定义过的格式（`{ markdown?, html?, word? }`），没有键就用 `lib/report.js` 里的默认模板；「恢复默认」就是删掉对应键。

`schedules` 每项：`id / name / sourceId / enabled / mode / time / weekdays / intervalMinutes / at / persist / catchUp / note / nextRunAt / lastRunAt / lastRunId / lastStatus / lastScore / lastError / runCount / createdAt / updatedAt`。`nextRunAt` 持久化是为了重启后仍能判断哪些是「关闭期间错过的」。

写入走临时文件 + rename 的原子写，权限 0600；每日首写备份一份，最多 5 份；JSON 解析失败时改名留档并重建，避免插件因为一个坏文件起不来。

## 8. 界面

八个视图，共用一套「左栏 200px + 顶栏 56px」的壳：

- **壳**：左侧白色导航（品牌区 56、菜单行 34、当前项浅蓝底 + 左侧 2px 主色条 + 数量徽标、底部设置与版本），右侧 56px 顶栏只放面包屑「首页 / 当前页」，不放任何业务按钮；内容区浅灰底 `#f0f2f5`，内边距 16 / 24，卡片间距 16。整页不放大标题，操作一律收在卡片里。
- **巡检入口**：总览「健康评分」卡右上角一个「开始巡检」（对当前数据源再跑一次），数据源为空或没有结果时由空状态的「立即巡检 / 跑一遍演示」接手；换数据源在数据源页，行内「巡检」直接开跑。
- **总览**：6 张指标卡（评分、四档风险、耗时）→ 评分环 / 五维条 / 风险分布三栏 → 优先处理 Top5 + 关键指标 6 格 → 实例信息 + 导出。
- **问题清单**：4 张统计卡可点选筛等级 → 查询卡（关键词 / 等级 / 维度）→ 表格（等级、问题、维度、规则号、依据、操作）+ 状态页签（带数量）+ 分页；点行开右侧抽屉。
- **采集明细**：顶部关键词卡（按章节名、指标、表名、参数值搜索）+ 采集提示卡；章节折叠，键值两列 / 表格一列一字段，长值截断 + tooltip。
- **巡检历史**：5 张统计卡（次数 / 最近 / 平均 / 最高 / 失败）+ 关键词查询卡 + 评分趋势折线 + 记录表（时间、实例、类型、评分、等级、高危、操作），支持分页与删除；失败记录标红，定时记录带「定时」标记。
- **定时巡检**：4 张统计卡（计划 / 启用 / 今天已跑 / 下次执行）+ 查询卡 + 页签化计划表（启停、计划、数据源、上次、下次、操作）+ 最近定时记录表；新建/编辑对话框含四种频率、补跑与保留历史开关，底部实时预览下次执行时间。
- **数据源**：4 张统计卡 + 查询卡（关键词 / 类型，主操作「新增数据源」）+ 数据源表格（名称、类型、地址、账号、默认库、上次巡检、评分、操作）+ 驱动状态；演示实例默认展示 10 个，可展开全部。
- **规则库**：4 张统计卡（全部 / 适用 / 已停用 / 自定义）+ 查询卡 + 页签（按协议族）+ 六列表格（启停、编号、名称、维度、等级、等级覆盖），每列都有筛选行；不适用规则置灰。
- **报告模板**：风格套件先预览后切换（五套），下方 Markdown / HTML / Word 页签 + 等宽编辑器 + 变量 chips，底部保存 / 恢复默认。

视觉实现：

- 本地一套 `--db-*` token：主色 `#1890ff`、页面底 `#f0f2f5`、卡片白底 + `#e8e8e8` 细线、圆角 2px、卡片无阴影（只有浮层用阴影）；浅蓝 `#e6f7ff` 只用于选中与 hover 行。
- 深色跟随宿主实际背景亮度（读 `--dsw-alias-bg-base`，失败再读 body 背景）写到 `:root[data-db-dark]`，整组 token 换一套，不依赖 `prefers-color-scheme`。
- 表格统一 `table-layout: fixed` + 列宽 colgroup，表头 39 / 行 44，一列只放一个字段，长文本省略 + tooltip；列表页不再用卡片网格。
- 状态与风险统一「浅底 + 同色字」徽标；进度条、圆点、风险分布条才用实色。
- 响应式三档：1280 收成两列、1024 单列、860 收窄侧栏为图标栏；`prefers-reduced-motion` 下关闭动效。
- 无第三方 UI 库，图标是 24 网格描边 path，体积可控（client.js 约 250KB）。

## 9. 规则清单

### MySQL（38）

| ID | 维度 | 规则 |
| --- | --- | --- |
| MYSQL-CONN-01 | 性能 | 连接数使用率偏高 |
| MYSQL-CONN-02 | 可用性 | 当前连接占用过高 |
| MYSQL-SLOWLOG-01 | 性能 | 慢查询日志未开启 |
| MYSQL-SLOWLOG-02 | 性能 | 慢查询阈值过于宽松 |
| MYSQL-SLOW-01 | 性能 | 存在高耗时 SQL |
| MYSQL-LOCK-01 | 性能 | 表锁等待比例过高 |
| MYSQL-LOCK-02 | 性能 | 存在行锁等待 |
| MYSQL-TRX-01 | 可用性 | 存在长事务 |
| MYSQL-DEADLOCK-01 | 可用性 | 最近发生过死锁 |
| MYSQL-BINLOG-01 | 可用性 | binlog 未开启 |
| MYSQL-DUR-01 | 可用性 | 持久化配置不是「双一」 |
| MYSQL-BUF-01 | 性能 | InnoDB 缓冲池偏小 |
| MYSQL-TMP-01 | 性能 | 临时表大量落盘 |
| MYSQL-PK-01 | 配置 | 存在无主键的表 |
| MYSQL-ENGINE-01 | 配置 | 存在非 InnoDB 表 |
| MYSQL-CHARSET-01 | 配置 | 字符集不是 utf8mb4 |
| MYSQL-FRAG-01 | 容量 | 表空间碎片较多 |
| MYSQL-BIGTABLE-01 | 容量 | 存在超大表 |
| MYSQL-AUTOINC-01 | 容量 | 自增主键接近上限 |
| MYSQL-USER-01 | 安全 | 存在空密码账号 |
| MYSQL-USER-02 | 安全 | root 允许任意主机登录 |
| MYSQL-USER-03 | 安全 | 高权限账号过多 |
| MYSQL-AUTH-01 | 安全 | 未启用密码强度插件 |
| MYSQL-SSL-01 | 安全 | 未启用 SSL 传输加密 |
| MYSQL-LOG-01 | 性能 | 通用日志开启 |
| MYSQL-EOL-01 | 可用性 | 数据库版本已停止维护 |
| MYSQL-MAXCONN-01 | 配置 | max_connections 配置不合理 |
| MYSQL-WAIT-01 | 配置 | 空闲连接超时时间过长 |
| MYSQL-IBPLOG-01 | 配置 | InnoDB 日志空间偏小 |
| MYSQL-QCACHE-01 | 性能 | 查询缓存仍开启 |
| MYSQL-RPL-01 | 可用性 | 主从复制状态异常 |
| MYSQL-BINLOG-02 | 容量 | binlog 过期时间未设置 |
| MYSQL-DISK-01 | 容量 | 数据目录磁盘空间不足（statfs） |
| MYSQL-DISK-02 | 容量 | binlog 占用超过数据量 |
| MYSQL-CONN-03 | 可用性 | 异常中止连接比例偏高 |
| MYSQL-CACHE-01 | 性能 | 表缓存接近上限 |
| MYSQL-PERF-01 | 性能 | performance_schema 未开启 |
| MYSQL-TMP-02 | 配置 | 临时表内存上限不一致 |

### PostgreSQL（29）

| ID | 维度 | 规则 |
| --- | --- | --- |
| PG-CONN-01 | 可用性 | 连接数使用率偏高 |
| PG-CONN-02 | 配置 | max_connections 配置不合理 |
| PG-MEM-01 | 性能 | shared_buffers 偏小 |
| PG-MEM-02 | 性能 | work_mem 偏小导致落盘 |
| PG-ARCH-01 | 可用性 | 未开启 WAL 归档 |
| PG-DUR-01 | 可用性 | 持久化被关闭 |
| PG-IDLE-01 | 性能 | 存在长事务或空闲事务 |
| PG-LONG-01 | 性能 | 存在长时间运行的查询 |
| PG-LOCK-01 | 性能 | 存在锁等待 |
| PG-AUTOVAC-01 | 配置 | autovacuum 被关闭 |
| PG-BLOAT-01 | 容量 | 表膨胀（死元组比例高） |
| PG-IDX-01 | 性能 | 存在长期未使用的索引 |
| PG-PK-01 | 配置 | 存在无主键的表 |
| PG-OBS-01 | 性能 | 未启用 pg_stat_statements |
| PG-LOG-01 | 性能 | 未记录慢查询日志 |
| PG-EOL-01 | 可用性 | 数据库版本已停止维护 |
| PG-SSL-01 | 安全 | 连接未启用 SSL |
| PG-AUTH-01 | 安全 | 口令仍使用 MD5 加密 |
| PG-RPL-01 | 可用性 | 流复制状态异常 |
| PG-WAL-01 | 可用性 | wal_level 过低 |
| PG-DBSIZE-01 | 容量 | 单库容量过大 |
| PG-DISK-01 | 容量 | 数据目录磁盘空间不足（statfs） |
| PG-DISK-02 | 容量 | WAL 目录占用过大 |
| PG-XID-01 | 可用性 | 事务 ID 年龄过高（回卷风险） |
| PG-CACHE-01 | 性能 | 缓存命中率偏低 |
| PG-CKPT-01 | 性能 | 检查点过多由请求触发 |
| PG-IDX-02 | 性能 | 存在无效索引 |
| PG-AUTH-02 | 安全 | 超级用户过多 |
| PG-PRIV-01 | 安全 | public schema 权限过宽 |

### SQLite（7）

| ID | 维度 | 规则 |
| --- | --- | --- |
| SQLITE-INTEGRITY-01 | 可用性 | 完整性检查未通过 |
| SQLITE-WAL-01 | 性能 | 未使用 WAL 日志模式 |
| SQLITE-FK-01 | 配置 | 外键约束未开启 |
| SQLITE-FRAG-01 | 容量 | 空闲页过多 |
| SQLITE-IDX-01 | 性能 | 大表没有索引 |
| SQLITE-PK-01 | 配置 | 存在无主键的表 |
| SQLITE-SYNC-01 | 可用性 | synchronous 设置为 OFF |

### ClickHouse（14）

| ID | 维度 | 规则 |
| --- | --- | --- |
| CH-CONN-01 | 可用性 | 连接数接近上限 |
| CH-MEM-01 | 可用性 | 服务端内存使用率偏高 |
| CH-MEM-02 | 配置 | 单查询内存上限过大或未限制 |
| CH-SLOW-01 | 性能 | 慢查询占比偏高 |
| CH-FAIL-01 | 可用性 | 失败查询比例偏高 |
| CH-REPL-01 | 可用性 | 副本延迟或只读 |
| CH-REPL-02 | 性能 | 副本复制队列积压 |
| CH-MUT-01 | 可用性 | ALTER / mutation 任务积压 |
| CH-PART-01 | 性能 | 单表分区（part）数量过多 |
| CH-DISK-01 | 容量 | 磁盘剩余空间不足 |
| CH-LONG-01 | 性能 | 存在长时间运行的查询 |
| CH-CONFIG-01 | 配置 | 查询日志未开启 |
| CH-CONFIG-02 | 配置 | 查询没有超时保护 |
| CH-CAP-01 | 容量 | 存在超大表 |

### Redis（20）

| ID | 维度 | 规则 |
| --- | --- | --- |
| RD-MEM-01 | 可用性 | 内存使用率接近上限 |
| RD-MEM-02 | 配置 | 未设置 maxmemory 上限 |
| RD-MEM-03 | 性能 | 内存碎片率偏高 |
| RD-EVICT-01 | 性能 | 已发生键淘汰 |
| RD-HIT-01 | 性能 | 缓存命中率偏低 |
| RD-CONN-01 | 可用性 | 连接数接近 maxclients |
| RD-CONN-02 | 可用性 | 存在被拒绝的连接 |
| RD-BLOCK-01 | 性能 | 存在阻塞的客户端 |
| RD-PERSIST-01 | 可用性 | RDB 持久化失败 |
| RD-PERSIST-02 | 配置 | 未开启任何持久化 |
| RD-PERSIST-03 | 配置 | AOF 写入状态异常 |
| RD-SEC-01 | 安全 | 实例对外暴露且无密码 |
| RD-SEC-02 | 安全 | 未设置访问密码 |
| RD-SEC-03 | 配置 | 空闲连接不会超时释放 |
| RD-REPL-01 | 可用性 | 主从复制断开 |
| RD-REPL-02 | 可用性 | 从节点复制延迟 |
| RD-REPL-03 | 可用性 | 主节点没有从节点 |
| RD-CLUSTER-01 | 可用性 | 集群状态异常 |
| RD-SLOW-01 | 性能 | 慢日志偏多 |
| RD-CAP-01 | 容量 | 单库键数量过大 |

### Oracle（11）

| ID | 维度 | 规则 |
| --- | --- | --- |
| ORA-TBS-01 | 容量 | 表空间使用率过高 |
| ORA-SESS-01 | 可用性 | 会话数接近 sessions 上限 |
| ORA-LONG-01 | 性能 | 存在长事务/长查询 |
| ORA-LOCK-01 | 性能 | 存在阻塞会话 |
| ORA-INVALID-01 | 可用性 | 存在无效数据库对象 |
| ORA-ARCH-01 | 可用性 | 数据库未开启归档模式 |
| ORA-BACKUP-01 | 可用性 | 近期没有成功备份 |
| ORA-REDO-01 | 可用性 | 在线重做日志组偏少 |
| ORA-HIT-01 | 性能 | 缓冲区命中率偏低 |
| ORA-SGA-01 | 配置 | SGA 未设置自动管理 |
| ORA-PROC-01 | 配置 | processes 参数偏小 |

### SQL Server（11）

| ID | 维度 | 规则 |
| --- | --- | --- |
| MSSQL-CONN-01 | 可用性 | 用户会话数偏多 |
| MSSQL-LONG-01 | 性能 | 存在长查询 |
| MSSQL-FRAG-01 | 性能 | 索引碎片率偏高 |
| MSSQL-AUTOCLOSE-01 | 配置 | 开启了 AUTO_CLOSE / AUTO_SHRINK |
| MSSQL-BACKUP-01 | 可用性 | 数据库近期没有备份 |
| MSSQL-MEM-01 | 配置 | max server memory 未限制 |
| MSSQL-PLE-01 | 性能 | Page Life Expectancy 偏低 |
| MSSQL-WAIT-01 | 性能 | 等待统计集中在单一类型 |
| MSSQL-TEMP-01 | 容量 | tempdb 体积偏大 |
| MSSQL-RECOVERY-01 | 可用性 | 用户库使用 SIMPLE 恢复模式 |
| MSSQL-DB-01 | 配置 | 数据库兼容级别过低 |

### MongoDB（10）

| ID | 维度 | 规则 |
| --- | --- | --- |
| MONGO-AUTH-01 | 安全 | 未开启认证授权 |
| MONGO-CONN-01 | 可用性 | 连接数接近上限 |
| MONGO-CACHE-01 | 性能 | WiredTiger 缓存压力大 |
| MONGO-REPL-01 | 可用性 | 副本集成员不健康 |
| MONGO-REPL-02 | 可用性 | 从节点复制延迟过高 |
| MONGO-LONG-01 | 性能 | 存在长时间运行的操作 |
| MONGO-JS-01 | 安全 | 服务端 JavaScript 未禁用 |
| MONGO-INDEX-01 | 性能 | 索引体积超过数据体积 |
| MONGO-INDEX-02 | 性能 | 大集合没有索引 |
| MONGO-TLS-01 | 安全 | 未启用 TLS |

### 达梦 DM8（11）

| ID | 维度 | 规则 |
| --- | --- | --- |
| DM-TBS-01 | 容量 | 表空间使用率过高 |
| DM-SESS-01 | 可用性 | 会话数接近上限 |
| DM-LONG-01 | 性能 | 存在长查询 |
| DM-LOCK-01 | 性能 | 存在锁等待 |
| DM-INVALID-01 | 可用性 | 存在无效对象 |
| DM-ARCH-01 | 可用性 | 未开启归档模式 |
| DM-BACKUP-01 | 可用性 | 近期没有成功备份 |
| DM-BUF-01 | 性能 | 缓冲池偏小 |
| DM-PWD-01 | 安全 | 口令策略过弱 |
| DM-PROC-01 | 配置 | MAX_SESSIONS 偏小 |
| DM-USER-01 | 安全 | 存在被锁定的业务用户 |

### IBM Db2（10）

| ID | 维度 | 规则 |
| --- | --- | --- |
| DB2-TBS-01 | 容量 | 表空间使用率过高 |
| DB2-CONN-01 | 可用性 | 连接数接近上限 |
| DB2-LONG-01 | 性能 | 存在长事务 |
| DB2-LOCK-01 | 性能 | 存在锁等待 |
| DB2-DEADLOCK-01 | 性能 | 近期发生死锁 |
| DB2-BACKUP-01 | 可用性 | 近期没有成功备份 |
| DB2-BP-01 | 性能 | 缓冲池命中率偏低 |
| DB2-INVALID-01 | 可用性 | 存在无效对象 |
| DB2-LOG-01 | 配置 | 日志配置偏紧 |
| DB2-LOCKTIMEOUT-01 | 配置 | locktimeout 设置为无限等待 |

## 10. 扩展

- **加一条规则**：在对应 `lib/rules/*.js` 里追加 `{ id, dimension, title, evaluate(ctx) }`，命中返回 `{ severity, detail, evidence, recommendation, fixSql }`；不需要改引擎和 UI。规则 id 前缀按库区分，编号保持「前缀-主题-序号」。
- **改报告模板**：优先在面板「报告模板」里改；要改内置默认值，编辑 `lib/report.js` 的 `DEFAULT_TEMPLATES`。模板占位 `{{content}}` 是正文，其余变量见 `TEMPLATE_VARIABLES`。
- **换 PDF 渲染器**：`lib/pdf.js` 只依赖本机 Chromium；如果部署环境没有浏览器，可换 `DSH_DBCHECK_CHROME` 指定路径，或替换 `htmlToPdf()`。
- **加一种库**：在 `lib/types.js` 的 `ENGINES` 加元数据；协议族已存在则无需写采集器；新协议写 `lib/collect/xxx.js` 并在 `lib/collect/registry.js` 的 `FAMILIES` 注册（含规则与演示键）；规则写 `lib/rules/xxx.js`；采集明细在 `lib/sections.js` 加一个分支。主流程（index / engine / 面板）不需要改。
- **加一个视图**：`client/ui.js` 里加组件 + `VIEWS` 常量，`Panel` 的 `view` 状态机接入，侧栏入口自动出现。
- 改完 UI 必须 `npm run build` 重新生成 `client.js`（构建脚本会把 `lib/util.js`、`lib/types.js` 与 `client/icons.js` 内联进浏览器半片，保证前后端口径一致）。

## 11. 自检

| 脚本 | 覆盖 |
| --- | --- |
| `smoke.mjs` | 引擎评分、等级、报告结构、二十三套演示数据、真实 SQLite 采集 |
| `collect-smoke.mjs` | 假 HTTP 服务验 ClickHouse 采集与 `FORMAT JSON`；假 RESP 服务验 Redis 采集、CONFIG 多参数降级与密码脱敏 |
| `route-smoke.mjs` | 假 Cordis ctx + 真 HTTP：meta / 异步任务与进度 / 失败落库 / 规则启停与等级覆盖 / 报告（MD / HTML / Word / PDF）/ 模板保存与恢复 / 定时计划 CRUD、校验、立即执行、调度触发与错过跳过 / 历史 / 数据源 CRUD / 工具 |
| `render-smoke.mjs` | jsdom 挂载 Panel：导航、抽屉、章节、历史「定时」标记、规则库开关、模板编辑器、定时计划列表与表单、失败日志弹层 |
| `build-client.mjs --check` | 构建产物与源码是否同步 |
| `preview.mjs` | 生成静态预览页 + Chrome 截图（用于视觉回归） |