# dsh-dbcheck · 数据库巡检

DeepSeek Harness 插件版数据库巡检：在 DSH 侧栏点开，连上数据库跑一遍**只读**巡检，几十秒拿到健康评分、五维得分、风险清单和可复制的修复 SQL。报告可导出 Markdown / HTML / Word / PDF，模板能自己改，规则能自己维护，也能按计划自动巡检。

围绕「连库 → 采集 → 规则判定 → 评分 → 报告」这条链路设计：问题对象（风险项 / 等级 / 现象 / 优先级 / 修复 SQL）、五维模型、健康分与等级、向导式新建巡检、历史对比都在里面；界面是「200px 左栏导航 + 只放面包屑的顶栏 + 指标卡 / 查询卡 / 表格」的中后台结构，配色按宿主明暗自动切换。

```powershell
dsh plugin add github:souvc/dsh-dbcheck#v0.2.4
```

Compatible with: dsh 0.2.x（Web GUI）。无需编译源码，装完刷新页面即可。

![总览](docs/images/overview.png)

## 功能

- **一次巡检 5 张表就够看**：健康评分环 + 五维得分（性能 26%、可用性 22%、配置 20%、安全 20%、容量 12%）+ 风险分布 + 优先处理 Top5 + 关键指标卡 + 实例信息。
- **23 种数据库、10 套采集器**：MySQL、MariaDB、TiDB、OceanBase MySQL、GBase 8a、PostgreSQL、KingbaseES、openGauss、HighGo、UXDB、Vastbase、IvorySQL、HaloDB、SQLite、ClickHouse、Redis、Redis Cluster、Oracle、OceanBase Oracle、SQL Server、MongoDB、达梦 DM8、IBM Db2。同协议族共用采集与规则，新增类型只改注册表，不动主流程。
- **161 条只读规则**：MySQL 系 38、PostgreSQL 系 29、SQLite 7、ClickHouse 14、Redis 20、Oracle 11、SQL Server 11、MongoDB 10、达梦 11、Db2 10。覆盖连接、慢查询、锁与事务、持久化、复制、主键与引擎、容量与碎片、磁盘余量、账号权限、TLS、版本 EOL、副本延迟、缓存脏页、死锁、归档与备份等。
- **数据库图标全部用内联 SVG**：每种类型一枚「圆角底色 + 数据库圆柱 + 类型缩写」，颜色按产品区分，不依赖外部图片或品牌素材；数据源表格、演示实例、规则库共用同一套图标。
- **问题清单可筛可搜**：五张统计卡（总数 / 高危 / 中危 / 低危 / 建议）点选即筛，查询卡按关键词 / 等级 / 维度过滤，表格一列一字段、按状态页签分页；右侧抽屉看现象、依据、处理建议、参考 SQL，支持 ← → 翻条与一键复制。
- **各列表都能搜**：采集明细按章节 / 指标 / 表名 / 参数值搜，巡检历史按实例名、类型、状态、时间搜，数据源与演示实例按名称、地址、类型搜，定时计划按计划名、数据源、状态搜；匹配数量和空结果都有明确提示。
- **采集明细**：巡检实际读到的参数、状态、表清单、复制状态、表空间、会话、锁等待、备份记录等按章节折叠展示，证据可追溯。
- **四种导出格式**：Markdown（贴工单 / 发企业微信）、HTML（单文件、打印友好、无脚本）、Word（.docx，可继续编辑批注）、PDF（直接归档或发客户）。报告含证据与修复 SQL，但不含密码。
- **五套可交付报告风格**：经典清爽 / 企业交付 / 紧凑报告 / 极简工单 / 公文存档，一键切换整组；统一白底细线排版，封面、签署栏、页码、保密声明都备好，导出的 PDF 可直接发客户。选完还能逐格式改抬头、配色、落款与章节顺序，支持「恢复默认」。
- **历史与对比**：每次巡检留档，总览显示「较上次 +N / −N」；历史列表可回看与删除。
- **看得见进度**：点总览「健康评分」卡右上角的「开始巡检」弹进度层，实时百分比、当前步骤、每步耗时和滚动日志；完成后自动收起，失败则停在错误现场，可「复制日志」或直接重跑。
- **成功失败都留痕**：巡检失败也写进历史（标「失败」），带错误原因与日志，点「看日志」就能回溯；失败记录不生成报告。
- **规则库可维护**：按协议族查看全部规则，表格按「启停 / 编号 / 名称 / 维度 / 等级 / 等级覆盖」逐列展示，每列都有筛选框，长名称省略号截断不撑开；支持逐条启用 / 停用、把等级覆盖成更适合自己环境的口径、一键恢复默认；可切换到同族的具体数据库，查看哪些规则不适用（如 TiDB 会跳过 14 条 InnoDB / binlog 规则），统计按「全部 / 适用 / 停用」分开显示。
- **数据源少填字**：23 种类型各有常用默认值（本机地址、默认端口、默认账号、默认库），切类型时只替换没改过的字段；例如 Oracle 1521/system/ORCL、SQL Server 1433/sa/master、DM8 5236/SYSDBA/DAMENG、MongoDB 27017/admin、Db2 50000/db2admin/SAMPLE。
- **数据源管理**：本地保存连接信息（密码不回传浏览器），支持「测试连接」再保存；内置 23 套演示数据（每种类型一套），不连库也能先看完整效果。
- **定时巡检**：按每天 / 每周 / 固定间隔 / 仅一次四种频率，在后台自动巡检已保存的数据源；结果写入历史并标「定时」，计划页能看下次执行倒计时、最近结果与失败原因，可随时「立即执行」验证配置。
- **两种用法**：侧栏面板点着用；也可以让 agent 直接调工具 `dbcheck_inspect` / `dbcheck_sources` 跑巡检。
- **设置里有关于与更新历史**：左下角「设置」进入，可看项目介绍、支持数量、开源协议与联系方式（二维码），以及随包发布的版本更新记录。

## 界面速览

下面每张图都由预览脚本从真实组件渲染后截图，不是设计稿；点开可看大图。壳固定为左侧 200px 导航 + 只放面包屑的 56px 顶栏，页面一律「指标卡 → 查询卡 → 表格 + 分页」。总览见文首。

### 问题清单

四张等级卡加一张总数卡，点选即筛；查询卡按关键词 / 等级 / 维度过滤，表格分页展示等级、问题、维度、规则号与依据；标题、现象、规则编号、建议都能搜。

![问题清单](docs/images/findings.png)

### 风险详情

点开一条风险，左侧看到现象、依据、建议和修复 SQL，支持 ← → 翻条与一键复制；SQL 只展示不执行。

![风险详情](docs/images/drawer.png)

### 采集明细

巡检实际读到的参数、状态、表清单、复制信息等按章节折叠展示，章节内也能按指标名搜，证据可追溯。

![采集明细](docs/images/facts.png)

### 巡检进度

点「开始巡检」弹出进度层，实时百分比、当前步骤、每步耗时和滚动日志；失败则停在错误现场，可复制日志或直接重跑。

![巡检进度](docs/images/job.png)

### 数据源管理

本地保存连接信息，密码不回传浏览器；内置 23 套演示数据，不连库也能先看完整效果。

![数据源管理](docs/images/sources.png)

### 新增数据源

选类型后自动带出默认端口与账号，先「测试连接」再保存；从库名到 SSL 都在一张表单里。

![新增数据源](docs/images/source-dialog.png)

### 规则库

六列表格，每列一个字段、每列都能筛；长名称省略号截断不撑开，启停与等级覆盖逐条可调。

![规则库](docs/images/rules.png)

### 报告模板

先选风格套件，再按需微调单格式；五套风格一键切换整组，改完下一次导出立即生效。

![报告模板](docs/images/templates.png)

### 报告成品

导出的 HTML / PDF 长这样：白底细线、评分、五维分布、风险清单、证据和修复 SQL 一应俱全，可直接归档或发客户。

![报告成品](docs/images/report.png)

### 定时巡检

按每天 / 每周 / 固定间隔 / 仅一次四种频率自动跑，计划页能看到下次执行倒计时与最近一次结果。

![定时巡检](docs/images/schedule.png)

### 深色主题

按宿主实际背景亮度切换整套明暗 token（不依赖系统偏好），深色下仍保持对比度，也不额外引入图标资源。

![深色主题](docs/images/overview-dark.png)

### 设置 · 关于我们

左下角「设置」进入。项目介绍、支持数量、开源协议、仓库信息与联系二维码都在这一页。

![设置-关于我们](docs/images/settings.png)

### 设置 · 更新历史

版本记录随包发布（读 `CHANGELOG.md`），按版本倒序展示，最新版标「当前版本」。

![设置-更新历史](docs/images/changelog.png)

## 安装

`client.js` 和 `index.js` 都是**随包带好的成品**，不用 clone 源码、不用本地编译、不用装构建工具。数据库驱动在 `package.json` 里声明，由安装流程自动拉取。

### 方式一：直接给 GitHub 地址（最简单）

不用下载源码、不用 clone，`dsh plugin add` 会把仓库当 pnpm 依赖装进当前 profile：

```powershell
# 锁版本（推荐）
dsh plugin add github:souvc/dsh-dbcheck#v0.2.4

# 或跟随 main 最新提交
dsh plugin add github:souvc/dsh-dbcheck#main
```

不带 `#` 的写法（`github:souvc/dsh-dbcheck`）等价于 `#main`：pnpm 拉的是**默认分支的最新提交**，不是「最新的 tag」，然后把那个 commit 钉进 `pnpm-lock.yaml`。想稳定复现就写 tag，想尝鲜就不写或写 `#main`；只有再次执行 `add` 才会重新解析到更新的提交。

也可以在 DSH 的「设置 → 插件 → 添加插件」里填同样的地址。装完刷新页面（`Ctrl+R`），侧栏出现「数据库巡检」入口（数据库图标）。没出现就执行一次 `plugin_manager list_bundles`，确认能看到 `dsh-dbcheck`。

> 暂未发布到 npm；发布后可以直接 `dsh plugin add dsh-dbcheck`。

### 方式二：让 Agent 直接装 GitHub 地址

在 Harness 对话框里执行，同样不用 clone：

```
plugin_manager install_bundle target="https://github.com/souvc/dsh-dbcheck"
```

### 方式三：克隆后从本地目录安装

改代码时推荐这种方式——仓库目录本身就是插件目录，改完 `client.js` 刷新页面即可，不用重新安装：

```powershell
git clone https://github.com/souvc/dsh-dbcheck.git
# 在 DSH 里让 Agent 执行：
plugin_manager install_bundle target="你克隆下来的目录/dsh-dbcheck"
```

> 想先验证再装：`npm install && npm test`，全绿再安装。

### 升级

再 `add` 一次新 tag 即可，**不用先卸载**（原地替换，profile 里的依赖规格会一起改掉）：

```powershell
dsh plugin add github:souvc/dsh-dbcheck#v0.2.4
```

每个版本的改动见 [CHANGELOG.md](CHANGELOG.md) 与 [Tags](https://github.com/souvc/dsh-dbcheck/tags)。装完刷新页面（`Ctrl+R`），不用重启 DSH；想退回旧版就再 `add` 一次旧 tag。

### 卸载

```powershell
dsh plugin remove dsh-dbcheck
# 或在 DSH 里让 Agent 执行：
plugin_manager remove_bundle target="dsh-dbcheck"
```

### 依赖说明

- 已随插件安装：`mysql2`、`pg`、`oracledb`、`mssql`、`mongodb`、`dmdb`。
- SQLite 走 Node 内置 `node:sqlite`；ClickHouse 走原生 `fetch`；Redis / Redis Cluster 走 `node:net` 自写 RESP，零第三方依赖。
- Db2 走可选驱动 `ibm_db`，还需要 IBM Data Server CLI Driver；没装时类型仍会出现在列表里，但测试连接会明确提示缺驱动，不影响其它数据库。
- Word 导出不依赖第三方库；PDF 调用本机 Edge / Chrome 无头打印（找不到时请安装其一，或设置 `DSH_DBCHECK_CHROME` 指向浏览器可执行文件）。

如果 `node_modules` 被清空，在插件目录执行一次 `npm install` 再重启 Harness。

## 使用

1. 首次打开会自动跑一遍演示实例（订单中心 MySQL），先看清空状态、评分、清单长什么样。演示结果**不写入历史**。
2. 切到「数据源」→「新增数据源」，选类型、填地址端口账号库名，先「测试连接」，通过后保存。表单已按常用配置预填，通常只需要改密码和库名。
3. 回到总览，点「健康评分」卡右上角的「开始巡检」（也可以在数据源列表里点该行的「巡检」），进度层会显示百分比、当前步骤与日志；跑完自动收起并刷新评分，失败则留在弹层里看错误与日志。
4. 「导出」里选 Markdown / Word / PDF / HTML：HTML 会在面板内直接预览（不依赖浏览器弹窗），确认后可下载单文件；Word 是真正的 `.docx`，PDF 由本机 Edge / Chrome 无头打印。
5. 需要发给别人时，「复制结论」会给一段纯文本摘要。
6. 想换报告版式，左侧「报告模板」里先挑一套交付风格（客户交付推荐「企业交付」，打印归档用「公文存档」），再改抬头、配色、落款或章节顺序；风格一键切换整组，单格式改坏了点「恢复默认」。
7. 规则口径不合适时，左侧「规则库」里用列筛选快速定位（编号、名称、维度、等级、启停都能筛），停用或改等级，保存后立即生效；想回到出厂口径点「恢复默认」。
8. 要让它自己跑：左侧「定时巡检」→「新建计划」，选数据源与频率（每天 / 每周 / 每几分钟 / 仅一次），保存后到点自动巡检；可先点「立即执行」验证一遍。
9. 左下角「设置」里有「关于我们」与「更新历史」：前者看项目介绍、支持数量与联系二维码，后者看随包发布的版本记录。

### 定时巡检

- 四种频率：每天 HH:MM、每周指定星期、按间隔（≥5 分钟）、仅一次。表单会实时预览「下次执行」时间。
- 执行方式：调度器每 20 秒检查一次，到点在后台跑巡检（和手动巡检同一套采集与规则），最多同时跑 2 个计划；结果默认写入历史并标「定时」，也可以关掉「结果写入历史」只更新计划的最近状态。
- 关闭期间错过的任务默认**跳过**并把下次时间推到未来；勾选「启动后补跑一次」后，错过的那次会在 Harness 启动后补做。
- 计划页展示每个计划的启停开关、频率、最近一次结果（评分或失败原因）、下次执行倒计时；「立即执行」会弹出和手动巡检一样的进度层。
- 计划保存在 `state.json` 的 `schedules` 字段；删除数据源会一并删除绑定它的计划，历史记录保留。

### 报告模板

左侧「报告模板」分两层：**先预览并选择风格套件，再按需微调单格式**。每套风格都可先用演示巡检数据查看真实 HTML / PDF 版式，确认后再切换；预览不会修改当前配置，切换后下一次导出立即生效。

| 风格 | 适合场景 | 版式要点 |
| --- | --- | --- |
| 经典清爽（默认） | 日常巡检、内部传阅 | 白底卡片、细线表格、藏青标题 |
| 企业交付（推荐） | 正式发客户、归档 | 白底封面独占一页、报告编号、签署栏、每页页脚 |
| 紧凑报告 | 汇报演示、领导审阅 | 字号更紧凑，适合一页纸概览 |
| 极简工单 | 工单附件、即时通讯 | 黑白灰、细线表格、无装饰 |
| 公文存档 | 打印归档、等保材料 | 黑白细线、居中标题，打印不费墨 |

- 切换套件会整组替换 Markdown / HTML / Word，并清掉之前的单格式自定义；「恢复默认」只清当前格式的自定义，回到**当前套件**的内置版式。
- 可用变量：`{{title}}`、`{{name}}`、`{{host}}`、`{{typeLabel}}`、`{{version}}`、`{{time}}`、`{{duration}}`、`{{score}}`、`{{grade}}`、`{{summary}}`、`{{counts}}`、`{{content}}`、`{{footer}}`、`{{accent}}`。
- `{{content}}` 是统一正文（结论、维度、风险清单、采集明细），模板必须保留它；HTML 模板里的变量会自动转义，实例名带特殊字符也不会破坏页面。
- HTML 模板是完整网页并带 A4 打印规则，PDF 直接复用；Word 模板用 Markdown 语法书写，导出时转成 `.docx` 的标题、列表、表格与代码块。
- 当前套件保存在 `state.json` 的 `templatePreset`，单格式覆盖保存在 `templates`；都只影响本机，随数据目录一起备份。

### 只读边界

- 巡检 SQL 只有 `SELECT` / `SHOW` / `PRAGMA`，不建表、不写数据、不改参数。
- 每条建议附带的 `fixSql` 仅作展示和复制，插件**不会执行**，改配置由你决定。
- 连接密码只落在本机数据目录（`~/.dsh/dsh-dbcheck/state.json`，文件权限 0600），接口返回给浏览器前会剥掉密码字段。
- 数据目录可用环境变量 `DSH_DBCHECK_DIR` 覆盖；每日首次写入会留一份备份，最多保留 5 份。

## 支持范围

| 类型 | 版本 | 采集方式 |
| --- | --- | --- |
| MySQL / MariaDB / TiDB / OceanBase MySQL / GBase 8a | MySQL 5.7+（各产品对应版本） | `mysql2`，分章节查询，单章节失败不影响其余章节 |
| PostgreSQL / KingbaseES / openGauss / HighGo / UXDB / Vastbase / IvorySQL / HaloDB | PG 10+（各产品对应版本） | `pg`，`pg_settings` 单位自动换算成字节 |
| SQLite | 3.x | Node 内置 `node:sqlite`，只读打开，失败回退普通打开 |
| ClickHouse | 21.x+ | 原生 `fetch` 走 HTTP 接口（默认 8123），只发 SELECT；副本、mutation、part、磁盘均读 `system.*` |
| Redis / Valkey | 5.0+ | 自写 RESP 客户端（`node:net`），只发 INFO / CONFIG GET / DBSIZE / SLOWLOG / CLIENT LIST / CLUSTER INFO |
| Redis Cluster | 5.0+ | 先 `CLUSTER NODES` 找主节点，再逐主节点采集 INFO，最多 12 个分片；填任一节点即可 |
| Oracle | 11g+ | `oracledb` thin 模式，免 Instant Client；查 `v$instance` / `v$database` / `dba_tablespace` / `v$session` / `v$rman_backup_job_details` 等 |
| OceanBase Oracle | 4.x | 复用 Oracle 采集器，连接串 `host:port/service`；部分 Oracle 专有章节（归档/备份）自动跳过 |
| SQL Server | 2012+ | `mssql`（tedious 纯 JS）；查 `sys.dm_exec_sessions` / `sys.master_files` / `sys.dm_exec_requests` / `msdb.dbo.backupset` 等 |
| MongoDB | 4.4+ | 官方 `mongodb` 驱动；`serverStatus` / `hello` / `replSetGetStatus` / `listDatabases` / `currentOp`，单节点或副本集 |
| 达梦 DM8 | DM8 | `dmdb` 驱动；查 `V$INSTANCE` / `V$SESSIONS` / `DBA_TABLESPACES` / `V$BUFFERPOOL` / `DBA_OBJECTS` 等 |
| IBM Db2 | LUW 11.5 | 可选 `ibm_db` + IBM Data Server CLI Driver；查 `MON_GET_*` / `SYSIBMADM.*` / `SYSCAT.INVALIDOBJECTS` |

> 同协议族的库共用采集器与规则：MySQL 系 5 种、PostgreSQL 系 8 种、SQLite、ClickHouse、Redis 2 种，加上 Oracle 系 2 种、SQL Server、MongoDB、DM8、Db2，共 23 种、10 套规则库。

## 图标

数据库图标在 `client/icons.js` 内联生成，构建时注入 `client.js`，不请求网络、不依赖外部图标资源。每个类型对应一组品牌色 + 两字缩写，统一画成「圆角方块 + 数据库圆柱 + 缩写」，在浅色/深色主题下都能保持对比度。新增类型时在 `ICON_META` 补一行颜色与缩写即可。

## 评分口径

- 单条风险扣分：高危 20、中危 10、低危 4、建议 1，同一维度内按 [1, .8, .65, .5, .4, .32, .26, .2, .16, .12] 衰减，避免同一类问题堆叠把分数打死。
- 维度分 = 100 − 该维度扣分；总分 = 五维加权（26/22/20/20/12）。
- 等级：≥90 健康、≥78 良好、≥62 一般、≥45 风险、其余严重。

## 加一种数据库

只动注册表，不改主流程：

1. `lib/types.js`：在 `ENGINES` 里加一条元数据（`key / label / family / tone / defaultPort / defaultUser / defaultDatabase / driver / hint`）。协议族已有就到此为止，采集器与规则自动复用。
2. 新协议才需要写采集器：`lib/collect/xxx.js`，导出 `collectXxx(source)` 与 `testXxx(source)`，内部用 `reportStep` / `reportLog` 汇报进度，每个章节独立 try/catch。
3. `lib/rules/xxx.js`：写规则数组（形状同下文），在 `lib/collect/registry.js` 的 `FAMILIES` 里注册 `collect / test / rules / demo`。
4. 在 `client/icons.js` 的 `ICON_META` 补品牌色与缩写。
5. 可选：`lib/demo.js` 加一份演示上下文，规则库的默认等级就有据可依；`lib/sections.js` 加采集明细章节。
6. `npm test` 通过后重启 Harness，数据源类型、规则库、报告、agent 工具都会自动带上新类型。

## 加一条规则

规则是纯函数，写在 `lib/rules/*.js` 对应协议族的数组里，加完不用注册——规则库清单、评分、报告都会自动带上。

```js
{
  id: 'MYSQL-BUF-02',            // 唯一，前缀标明库
  dimension: 'performance',       // performance | availability | config | security | capacity
  title: 'InnoDB 缓冲池命中率偏低',
  evaluate(ctx) {
    const reads = num(status(ctx, 'Innodb_buffer_pool_reads'))
    const requests = num(status(ctx, 'Innodb_buffer_pool_read_requests'))

    if (!requests) return null

    const hit = 100 - (reads / requests) * 100

    if (hit >= 99) return null

    return {
      severity: hit < 95 ? 'high' : 'medium',
      detail: `缓冲池命中率 ${hit.toFixed(2)}%，磁盘读占比偏高。`,
      evidence: `read_requests=${requests}，reads=${reads}`,
      recommendation: '把 innodb_buffer_pool_size 调到物理内存的 60%~75%，再看命中率是否回到 99% 以上。',
      fixSql: '-- my.cnf: innodb_buffer_pool_size = 8G',
    }
  },
},
```

`evaluate` 返回 `null` 表示没命中；返回对象时 `severity` 决定扣分，`evidence` 会进报告证据，`fixSql` 只展示不执行。只想对同族某些产品生效时，加 `appliesTo: ['mysql', 'mariadb']`，其它产品会自动跳过并在规则库标「不适用」。

## 常用命令

```bash
npm run build       # 由 client/ui.js + client/icons.js 生成 client.js 浏览器半片
npm test            # 构建校验 + 引擎 smoke + 采集 smoke（假 ClickHouse/Redis 服务）+ 路由 smoke
npm run render      # jsdom 挂载面板做渲染自检
npm run preview     # 生成 .preview/*.html 并用 Chrome 截图
```

## 目录

```
index.js              Host 半片：/dbcheck 路由 + 2 个 agent 工具
client/ui.js          面板源码（React，无第三方 UI 库）
client/icons.js       23 种数据库的内联 SVG 图标
client.js             构建产物，DSH 加载的浏览器半片
locale/en.json        插件列表 / 详情页显示的名称与描述（英文）
locale/zh.json        同上（中文）
lib/types.js          23 种数据库元数据：默认端口 / 账号 / 协议族
lib/collect/registry.js  类型 → 采集器 / 规则 / 演示的唯一注册表
lib/collect/*.js      10 套协议的只读采集（mysql / postgres / sqlite / clickhouse / redis / oracle / sqlserver / mongodb / dm / db2）
lib/rules/*.js        161 条规则
lib/sections.js       各库采集明细章节
lib/engine.js         评分、维度、报告（Markdown / HTML）
lib/store.js          本机数据目录与原子写
lib/schedule.js       定时计划：存储、下次时间计算、调度 ticker
lib/demo.js           二十三套演示数据
scripts/              build / smoke / collect-smoke / route-smoke / render-smoke / preview
docs/DESIGN.md        架构、接口、规则清单
```

## 已知限制

- 真实连接路径做了协议级自检与本地 MySQL 5.7、SQLite 实测；MySQL 系 / PG 系的国产分支、Oracle、SQL Server、MongoDB、DM8、Db2 按官方驱动与数据字典实现，首次接生产库建议先「测试连接」。
- Db2 需要手动安装 `ibm_db` 和 IBM Data Server CLI Driver；未安装时面板会显示驱动不可用，类型仍保留但不影响其它库。
- YashanDB、GBase 8s 未接入：前者没有 Node 驱动，后者是 Informix 内核、Node 侧无纯 JS 驱动。列表里的 `GBase 8a` 是 MySQL 协议的 8a，不是 8s。
- 大实例保护：默认库留空且表数超过 400（或指定库超过 1500 张）时，插件会跳过表级检查（超大表、碎片、无主键等），并在日志与报告 warnings 里说明；填上「默认库」即可只检查该库。
- 每条查询有服务端上限与 8~10s 客户端看门狗，避免一条慢 SQL 把整次巡检拖死；被跳过的章节会在日志里标 warn。ClickHouse 用 `max_execution_time=8`，Redis 单命令 8s。
- SQLite 依赖宿主 Node 的 `node:sqlite`（Node 22+ 默认可用，会打印实验特性警告，属正常）。
- Oracle thin 模式不支持 Oracle 原生网络加密与校验和；需要更高安全级别时改用 thick 模式并安装 Instant Client。
- MongoDB 采集单节点或副本集，不覆盖分片集群的 mongos 拓扑；Redis Cluster 最多采集 12 个主节点，超出部分在 warning 里说明。
- MySQL 系里有 14 条 InnoDB / binlog / query cache 专项规则只对 MySQL、MariaDB 生效，TiDB、OceanBase、GBase 会自动跳过（`rule.appliesTo` + `ctx.product`），避免误报。
- 巡检是短查询巡检，不做长期采集与指标趋势；趋势只按历史记录做分数对比。
- MySQL / PostgreSQL 的磁盘剩余百分比来自本机 `statfs`：仅当 DSH 与数据库同机、或数据目录已挂载到本机时可读；数据源里可填「磁盘挂载路径」指向挂载点。远程库读不到文件系统容量时，指标卡显示「未采集」，不误报，但仍会采集 binlog / WAL 目录体积做容量判断。

## 许可

MIT

## 联系

有需求、想法，或者用的时候碰到问题，都欢迎直接找我：

<img src="docs/images/wechat-qr.png" alt="微信二维码" width="240">
