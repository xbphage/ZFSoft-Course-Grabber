<h1 align="center">ZFSoft Course Grabber</h1>
<h3 align="center">正方教务系统（ZFSoft）通用自动选课 / 抢课工具</h3>

<p align="center">
  <em>面向高校正方教学综合信息服务平台（<code>*/jwglxt</code>）的自动化抢课工具：Playwright 浏览器会话采集 + 纯 HTTP 高频轮询 + 本地可视化控制台。</em>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-16+-339933?logo=nodedotjs&logoColor=white" alt="node">
  <img src="https://img.shields.io/badge/Playwright-blue?logo=playwright&logoColor=white" alt="playwright">
  <img src="https://img.shields.io/badge/ZFSoft-jwglxt-0ea5e9" alt="zfsoft">
  <img src="https://img.shields.io/badge/license-MIT-green" alt="license">
</p>

<p align="center">
  <a href="#简介">简介</a> ·
  <a href="#核心功能">核心功能</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#正方教务系统配置参考">配置参考</a> ·
  <a href="#配置参数说明">配置参数</a> ·
  <a href="#冲突自动重选规则">冲突重选</a> ·
  <a href="#安全与隐私">安全与隐私</a> ·
  <a href="#项目结构与测试">项目结构</a> ·
  <a href="#更新日志">更新日志</a> ·
  <a href="#上游仓库与致谢">上游仓库</a> ·
  <a href="#免责声明">免责声明</a>
</p>

---

## 简介

**ZFSoft Course Grabber** 是一款适配通用**正方教务系统**（[`https://jwxt.example.edu.cn/jwglxt`](https://jwxt.example.edu.cn/jwglxt)）的独立选课抢课工具，兼容绝大多数部署正方教务（`jwglxt`）的高校选课系统。

> 本项目基于上游开源项目 [**ThisIsLittleSky/grabber**](https://github.com/ThisIsLittleSky/grabber)（[MIT License](LICENSE)）二次开发与功能增强。

系统采用 **“虚拟浏览器过登录并抓取上下文模板 + 纯 HTTP 接口定时抢课”** 架构：无需长期开启页面 UI，支持从开选前自动刷新蹲守到开选后多类别课程自动匹配、自动提交、异常防卡死重试及保守冲突重选，并提供零第三方依赖的**本地可视化配置页面**与 **Windows 一键启动**支持。

---

## 核心功能

| 能力 | 说明 |
|---|---|
| **可视化 Web 控制台** | 双击 `一键启动.bat` 打开本地配置/监控控制台（`127.0.0.1:17888`，拆分为 `/monitor` 监控页与 `/config` 配置页），支持策略一键切换、目标顺位微调与实时日志 |
| **在线实时查余量** | 复用已保存的 `state.json` 会话按可调间隔（默认 `8s`，支持 `15s`/`25s`/关闭）高密度方格刷新全校空余，自动红字提示与已选课时间冲突，支持 `+目标`、人工选并锁与详情反向同步给抢课进程 |
| **满员每轮盯盘与唤醒** | 因满员或无可用班冷却的目标每轮仍探测 `JxbWithKch` 详情，确认 `yxzrs < jxbrl` 立即跳过冷却报名；跳过已确认满员的无意义提交，硬冷却错峰防并发 |
| **上限停轮报与失败回滚** | 遇教务门次上限立即停止盲目轮报；开启自动换选时先做时间冲突预检并退可退低优课，若换选提交失败**立即自动把退掉的原课报回课表** |
| **课表 Excel/ZIP 导入** | 可在可视化页面直接上传学校下发的 `.xlsx` 选课总表或 `.zip` 附件压缩包，按星期、节次、网课、微专业与限制对象筛选勾选，一键生成课程号和 `@星期-节次` |
| **开选前自动蹲守** | 未进入选课阶段时每 5 秒自动刷新检测，掉线自动重登；检测到开选瞬间立即响铃 / Webhook 通知并自动采集参数模板开抢 |
| **多类别并发扫描** | `kklxdm` 支持数组（如同时扫通识选修 `10`、辅修/微专业 `04`、主修 `01`），按页签独立保存 `xkkz_id`，并自动翻页拉全列表 |
| **微专业与精准/模糊匹配** | 支持课程号 `kch`、32 位教学班 `jxb`、大小写无关关键词 `kw` 及可选年级 `njdm_id` 过滤；支持 `@星期-起节-止节` 筛选平行班（如 `100101@2-7-8`），按配置顺序优先抢高顺位目标，详情请求自动透传 `fxbj` / `cxbj` |
| **抗拥堵防卡死与自动恢复** | 单次接口请求默认 10 秒超时限制，接口 502/超时跳过重连；登录采集阶段遇到 500/502/503/504 或空白卡死超过 10 秒自动刷新重载，避免进程僵死错过选课窗口 |
| **浏览器自动回退** | 优先使用 Playwright Chromium，缺失时自动回退调用本机已安装的 Google Chrome 或 Microsoft Edge，也可配合便携版 `runtime\node.exe` 免装运行 |
| **配置热重载与实时状态** | 抢课运行中修改并保存 `config.json`（或控制台点「保存配置」），目标课程、优先级、实跑/干跑、`autoReplaceQuota`、轮询间隔与通知会在下一轮无缝生效、无需重登；日志下方「目前状态」实时展示已选课程、轮询规则与命中课程余量 |
| **可控冲突保护与上限** | 默认关闭自动退选（`autoDropConflict: false`）以防误退；开启后仅自动退选**非目标且可退的通识选修课（`kklxdm=10` 且 `rwlx=2`）**。另支持 `maxSelect` 选满自动停机 |

---

## 快速开始

### 方式一：可视化控制台一键启动（推荐）

1. 如果你使用的是**标准源码包**，请先确认已安装 [Node.js](https://nodejs.org/)（>= 16）；如果使用的是**免安装便携包**（目录内自带 `runtime\node.exe` 与 `node_modules`），无需安装任何环境。
2. 双击运行根目录的 **`一键启动.bat`**（或在终端执行 `npm run ui` / `node ui.js`）。
3. 浏览器会自动打开可视化配置页面：
   - 将示例教务地址改为你所在学校的真实正方教务地址（例如 `https://jwxt.example.edu.cn/jwglxt`）、学号/密码（选填，留空则登录时手动输入）。
   - 填写目标课程（`kch` / `kw` / `jxb` 至少填一项），勾选对应选课类别 `kklxdm`。
   - 首次建议先选 **「干跑试探（仅监控不提交）」**，点击 **「保存并启动抢课」**；确认命中准确后再切回 **「实跑自动抢课」**。

### 方式二：纯命令行运行

```powershell
npm install                                # 标准源码包首次安装依赖（便携版跳过）
Copy-Item config.example.json config.json  # 首次生成配置并按需编辑
node grab.js                               # 启动登录采集与抢课循环
node grab.js --config my.json              # 可选：指定自定义配置文件（也可用环境变量 GRAB_CONFIG）
```

> 首次登录若遇到验证码，需在弹出的浏览器窗口中手动输入并登录；采集完成后会话会写入 `state.json` 和 `templates.json`，下次运行可直接跳过登录复用。

---

## 正方教务系统配置参考

不同高校部署的正方教学综合信息服务平台路径基本一致，首次使用前只需替换 `base` 为你所在学校的教务地址：

- **教务系统地址 (`base`)**：`https://jwxt.example.edu.cn/jwglxt`（登录自己学校教务系统后复制浏览器地址栏中的协议 + 域名 + `/jwglxt` 部分，末尾不带 `/`）
- **选课入口 (`indexPath` / `gnmkdm`)**：默认 `/xsxk/zzxkyzb_cxZzxkYzbIndex.html` / `N253512`（绝大多数正方教务通用；少数学校若功能号不同，可在浏览器进入选课页从 URL 参数中查看并填入）
- **常用选课类别代码 (`kklxdm`)**：
  - `10`：通识选修课（含学院在线课程/网络课等通识选修）
  - `04`：辅修 / 微专业课程（具体代码以学校页面页签参数为准）
  - `01`：主修课程
  - `05`：体育分项 ｜ `06`：板块课 ｜ `07`：英语分项 ｜ `08`：重修课程
- **年级过滤 (`targets.njdm_id`)**：跨年级选修、在线课程及面向全校学生的公共选修建议**留空**，避免被课程条目自带的年级标签误过滤。

---

## 配置参数说明

配置文件为根目录 `config.json`（可通过可视化界面自动生成与维护）：

| 键 | 默认值 | 说明 |
|---|---|---|
| `base` | `https://jwxt.example.edu.cn/jwglxt` | 教务系统根路径（首次使用务必替换为学校实际地址，末尾勿带 `/`） |
| `indexPath` / `gnmkdm` | `/xsxk/zzxkyzb_cxZzxkYzbIndex.html` / `N253512` | 自主选课入口路径与功能模块号 |
| `targets.kch` | `""` | 课程号（精确匹配，逗号或换行分隔多个；支持 `@星期-起节-止节` 如 `100101@2-7-8`） |
| `targets.jxb` | `""` | 32 位十六进制教学班 ID（忽略大小写） |
| `targets.kw` | `""` | 关键词（课程名或教学班名包含即可，忽略大小写；同样支持 `@星期-起节-止节` 或 `@教师/地点`） |
| `targets.njdm_id` | `""` | 年级过滤（可选，留空=不过滤） |
| `targets.priorityMode` | `"kch_first"` | `"kch_first"`=课程号优先于关键词；`"kw_first"`=关键词优先于课程号（支持无课程代码跨页签优先抢） |
| `kklxdm` | `["10"]` | 选课类别，支持单字符串 `"10"` 或多类别数组 `["10","04","01"]` |
| `maxSelect` | `0` | 最多成功抢几门后自动停止；`0` 表示**不限制数量** |
| `autoDropConflict` | `false` | 遇到时间冲突时是否自动退选已选可退通识选修；默认关闭，开启也会跳过已保护的目标课程 |
| `autoReplaceQuota` | `false` | 达到选课门次上限时是否先停轮报并在高顺位确认有空余且无冲突阻断时退低顺位通识课换选；若新课失败会自动报回原课 |
| `lockedCourses` | `[]` | 人工选课并锁定的课程清单；锁定课程禁止人工/自动退选与再次选课，仅支持手动解除锁定 |
| `dryRun` | `true` | `true`=只查询匹配不提交；`false`=命中即自动提交 |
| `intervalSec` | `2.5` | 抢课轮询间隔（秒），建议不低于 `1.5` |
| `waitOpenIntervalSec` | `5` | 未开选时蹲守刷新间隔（秒，最低 `3`） |
| `waitOpenTimeoutMin` | `120` | 开选前最长蹲守分钟数，`0` 表示不限 |
| `requestTimeoutSec` | `10` | 单次接口请求超时（秒，防止官网卡死阻塞循环） |
| `loginTimeoutMin` | `5` | 等待人工登录/输验证码的最长分钟数 |
| `headless` | `false` | 无头模式开关（本地登录请保持 `false`，服务器部署再改 `true`） |
| `login` | `{username, password}` | 选填自动填充账号密码；有验证码时仍需手动输入 |
| `notify.webhook` / `notify.beep` | `""` / `true` | ServerChan/PushPlus 推送 URL 与控制台响铃开关 |

---

## 冲突自动重选规则

提交选课返回“冲突”时，脚本按 `autoDropConflict` 开关决定处理方式：

1. **默认关闭（`autoDropConflict: false`）**：直接跳过该冲突教学班并进入冷却，**不会对已选课程执行任何退选操作**（适合同一课程有多个平行班时自动尝试其他不冲突班次）。
2. **手动开启（`autoDropConflict: true`）**：拉取当前已选课程列表（`ChoosedDisplay`），解析上课星期、节次与单双周次，找到重叠课程后：
   - 仅当重叠课程同时满足 **`kklxdm === "10"` 且 `rwlx === "2"`**（可退选修课），并且**不属于本次已抢成功或目标列表中的课程**时，才自动发起退选并立即重试提交目标课程；
   - 与必修课、不可退课程或目标课程冲突，或无法定位冲突源时，**只输出告警与通知，绝不执行退课**。

---

## 安全与隐私

- **绝不绕过验证码**：遇到登录验证码时停下等待人工输入，不做验证码破解或风控绕过。
- **敏感文件切勿外传**：
  - `config.json`：含教务账号、明文密码及 Webhook 地址；
  - `state.json`：含已登录会话 Cookie（持有即等于已登录）；
  - `templates.json`：含个人学籍与选课参数上下文；
  - `grab.log` / `grab.debug.jsonl`：含学号、选课运行记录及脱敏后的接口诊断快照；
- 仓库 `.gitignore` 已默认忽略以上敏感文件（含 `*.log`、`*.jsonl`）、`node_modules/` 与 `runtime/`；如需分享给他人，切勿直接打包原目录里的个人敏感文件。

---

## 项目结构与测试

```text
ZFSoft-Course-Grabber/
├── AGENTS.md               # AI 协作开发与更新日志提醒规范
├── 一键启动.bat            # Windows 一键启动脚本（自动优先调用 runtime\node.exe）
├── ui.js                   # 本地可视化配置与进程管理服务（仅监听 127.0.0.1，分监控页/配置页）
├── public/                 # 分离式前端页面：monitor.html（监控页）、config.html（配置页）及公共样式脚本
├── grab.js                 # 抢课主程序（登录采集、蹲守刷新、HTTP 轮询与提交流水线）
├── config.example.json     # 通用配置模板（默认示例地址 https://jwxt.example.edu.cn/jwglxt）
├── lib/
│   ├── catalog_import.js   # 零依赖解析 .xlsx 选课表与 .zip 附件压缩包
│   ├── live_query.js       # 复用会话在线查询全校实时课程、剩余名额、时间冲突标示与空余直选
│   ├── vacancy_probe.js    # 冷却原因分类、每轮空位探测唤醒与错峰抖动
│   ├── runtime_status.js   # 汇总已选课程、轮询规则、人数、上限状态与锁定态供实时面板展示
│   ├── config_io.js        # 配置合并、规范化、参数校验及快捷加目标/调顺位
│   ├── match.js            # 目标解析与模糊匹配（kch / jxb / kw / njdm_id）
│   ├── schedule.js         # 上课时间/单双周解析与重叠判定
│   ├── conflict.js         # 冲突定位、上限换选冲突预检、安全退选与失败自动回滚
│   ├── params.js           # 正方参数序列化与多页签模板拼装
│   ├── notify.js           # 日志落盘、Webhook 推送与提示音
│   └── self_test.js        # 纯逻辑单元测试
└── docs/
    ├── 开发者维护手册.md      # 架构边界、核心状态机、HTTP API / IPC 契约与维护规范
    ├── 接口分析.md          # 正方选课接口逆向说明
    └── 开发计划2.md         # 独立工具设计与移植方案
```

运行单元测试：

```powershell
npm test
```

更多细节与排查方法可查阅 [使用说明.md](使用说明.md)、[docs/开发者维护手册.md](docs/开发者维护手册.md) 与 [docs/接口分析.md](docs/接口分析.md)。

---

## 更新日志

> 按时间倒序记录每次功能迭代、逻辑修正与界面调整（完整历史与 Git 提交保持一致）。

### 2026-12-23 · 配置页新增未保存修改提醒与离开拦截
- **未保存配置提醒**（`public/config.html`）：
  - 修改配置项后自动将「保存配置」按钮高亮为「保存配置 *（未保存）」，并在未保存状态下关闭或跳转离开页面时触发浏览器确认提示，防止漏点保存导致配置丢失。

### `4db7fda` · 2026-12-23 · 修复多标签页/手动打开教务页面时程序未识别并卡在等待恢复的问题
- **多标签页自动切换与上下文级抓包**（`grab.js`）：
  - 将 `attachCapture` 由单页 `page.on('request')` 升级为 `page.context().on('request')`，确保跨标签页的选课请求模板也能正常捕获；
  - 在 `waitForLoginAndCapture` 循环中，若当前页面尚未进入选课主页，自动扫描 `page.context().pages()` 中已打开教务域名/登录页/选课主页的有效标签页并切换监听，避免因手动新建标签页或跳转导致一直卡在 `[等待恢复]`。

### 2026-12-23 · 选课类别默认全选与干跑试探启动二次确认
- **选课类别默认全选**（`lib/config_io.js`、`config.example.json`、`public/config.html`）：
  - 将默认 `kklxdm` 由单选 `'10'` 调整为全选 `['10', '04', '01', '05', '06', '07', '08']`。
- **干跑试探警告与启动二次确认**（`public/config.html`、`public/monitor.html`）：
  - 在配置页点击「保存并启动抢课」及监控页点击「启动抢课」时，若当前处于干跑试探（`dryRun`）模式，将弹出警告提示并要求用户二次确认后才启动，防止误以为已开启实跑抢课。

### 2026-12-23 · 新增本地一键打包脚本与 GitHub Actions 自动测试/便携版构建
- **本地一键便携版打包**（`scripts/build-portable.ps1`、`package.json`）：
  - 新增 `scripts/build-portable.ps1` 并在 `package.json` 注册 `npm run build:portable`，按白名单收集核心代码、`node_modules`、`runtime/node.exe`、`一键启动.bat` 等生成 `grabber-portable-win64.zip`，自动排除 `config.json`、`state.json`、`templates.json`、`*.log` 等敏感与临时文件。
- **GitHub Actions CI 与自动发布**（`.github/workflows/ci-portable.yml`）：
  - 在 `push`（`main`/`master` 及 `v*` 标签）、`pull_request` 或手动触发时，自动在 `windows-latest` 环境执行 `npm ci`、全量 `.js` 语法检查（`node --check`）与 `npm test`（252 项），全部通过后打包便携版并上传为 Workflow Artifact；推送 `v*` 标签时自动创建 GitHub Release 并附带 `grabber-portable-win64.zip`。

### 2026-12-14 · 项目目录迁移至 `ZFSoft-Course-Grabber`
- **目录结构说明同步**（`README.md`）：
  - 将 `## 项目结构与测试` 中的根目录名称由 `grabber-main/` 更新为 `ZFSoft-Course-Grabber/`，对齐迁移后的项目目录名，并补全上条文档提交 hash（`1496589`）。

### `1496589` · 2026-12-14 · 新增开发者维护手册并将按需同步要求写入 AGENTS 规范
- **工程维护文档与 AI 协作规则完善**（`docs/开发者维护手册.md`、`AGENTS.md`、`README.md`）：
  - 新增 [`docs/开发者维护手册.md`](docs/开发者维护手册.md)，梳理双进程架构、17 个核心文件/模块职责与导出接口、选课流水线与 `do_jxb_id` 铁律、冷却与空位盯盘、门次上限停轮报与回滚、人工锁课保护、`ui.js` 全量 HTTP API 与 IPC 协议及发布自检清单；
  - 在 [`AGENTS.md`](AGENTS.md) 新增第 2 条强规则「开发者维护手册同步更新（按需强制）」，明确后续改动架构/接口/状态机/配置项时需同步维护该手册，并将维护手册入口接入 [`README.md`](README.md)。

### `03d2004` · 2026-12-14 · 修复 grab.js 启动崩溃与监控页「上移/置顶」变灰卡住问题
- **修复 `grab.js` 启动崩溃（`TypeError: Cannot read properties of undefined (reading 'isPlaceholderBase')`）**（`grab.js`）：
  - 将 `var configIo = require('./lib/config_io');` 提前至 `loadConfig()` 调用之前，消除模块化顺序导致的启动崩溃。
- **修复「符合条件的课程」中 `↑上移` / `⏫置顶` 变灰卡住与顺位不刷新**（`public/monitor.html`、`lib/runtime_status.js`、`ui.js`、`grab.js`）：
  - `public/monitor.html` 的 `promoteRule` 与 `addOpenToTargets` 改用 `finally` 确保按钮状态总是复位解锁，并在 `renderRuntimeStatus` 签名 `sig` 中纳入规则顺序、顺位 `prio`、状态与实时人数字段避免跳过重绘；
  - `lib/runtime_status.js` 新增 `reapplyConfigToSnapshot`，并在 `ui.js` 修改配置、策略、加目标、调顺位或锁/解锁课程时即时重算并刷新展示快照，在 `grab.js` 热重载时同步重排 `lastHits`；
  - `lib/self_test.js` 补充 `grab.js` 初始化回归与 `reapplyConfigToSnapshot` 单测，扩展至 **252 项** 全通过。

### `2aa67f9` · 2026-12-14 · 文档补充上游开源仓库归属并移除赞赏模块
- **文档与仓库清理**（`README.md`、移除 `docs/paycode.jpg`）：
  - 在 `README.md` 简介及新增的 `## 上游仓库与致谢` 章节中明确标注上游开源仓库 [`https://github.com/ThisIsLittleSky/grabber`](https://github.com/ThisIsLittleSky/grabber)（原作者 `ThisIsLittleSky`，MIT License）；
  - 删除 `README.md` 中的 `## 赞赏` 章节并移除仓库内 `docs/paycode.jpg` 赞赏码图片。

### `644d6b6` · 2026-12-14 · v0.1.0 重建通用正方教务系统仓库（ZFSoft Course Grabber）
- **通用化去学校特定绑定与安全防误用**（`README.md`、`config.example.json`、`lib/config_io.js`、`grab.js`、`ui.js`、`public/config.html`、`lib/self_test.js`、`lib/live_query.js`、`.gitignore`）：
  - 移除特定高校名称、专属域名与个人测试示例数据，项目全面定位为通用正方教务系统（ZFSoft `jwglxt`）抢课工具；
  - 将默认示例地址统一改为 `https://jwxt.example.edu.cn/jwglxt`，并在 `lib/config_io.js` 新增 `isPlaceholderBase`，在 `grab.js` 启动与 `ui.js` `POST /api/start` 拦截未修改示例地址的启动操作，在配置页显示醒目提示横幅；
  - 更新 `.gitignore` 忽略 `*.zip`、`config.json`、`state.json`、`templates.json`、`*.log`、`*.jsonl`，并彻底重建干净 Git 仓库。
- **核心能力一览**（当前完整基线功能）：
  - **可视化 Web 控制台**（`ui.js`、`public/monitor.html`、`public/config.html`、`public/styles.css`、`public/shared.js`）：拆分 `/monitor` 监控页与 `/config` 配置页；支持多类别（`kklxdm`）扫描、配置变更自动热重载、监控页一键切换策略开关、`↑上移`/`⏫置顶`、`+目标`、高密度方格实时查余量（默认 `8s` / `15s` / `25s` / `关闭`）及 `live_snapshot` 详情反向同步。
  - **课表导入与精准匹配**（`lib/catalog_import.js`、`lib/match.js`、`lib/params.js`）：零依赖解析学校下发的 `.xlsx` / `.zip` 选课总表；支持 `kch` / `jxb` / `kw`、`priorityMode`（`kch_first` / `kw_first`）及 `@星期-节次` / `@教师` 平行班过滤。
  - **蹲守、盯盘唤醒、冲突重选与安全兜底**（`grab.js`、`lib/vacancy_probe.js`、`lib/conflict.js`、`lib/schedule.js`、`lib/runtime_status.js`、`lib/notify.js`）：开选前自动刷新与掉线自动重登；软冷却每轮 `JxbWithKch` 空位唤醒与硬冷却错峰抖动；门次上限自动停轮报、`planQuotaSwap` 冲突预检与 `rollbackDroppedCourse` 换选失败自动报回原课；`lockedCourses` 人工锁定与退选三次确认 + 口令防误操作；`lib/self_test.js` 通过 **245 项** 单元测试。

---

## 上游仓库与致谢

- **上游项目**：[`ThisIsLittleSky/grabber`](https://github.com/ThisIsLittleSky/grabber)（原作者：[ThisIsLittleSky](https://github.com/ThisIsLittleSky)）
- **开源协议**：沿用上游 [MIT License](LICENSE)
- **说明**：核心选课请求流水线、正方参数序列化、课程时间冲突判定及接口逆向文档源自上游仓库；本仓库在其基础上扩展了双页 Web 控制台、本地 `.xlsx`/`.zip` 课表导入、全校实况查余量与冲突标注、满员每轮盯盘唤醒、门次上限停轮报与换选自动回滚、人工锁课保护及配置热重载等功能。

## 免责声明

本项目基于 [MIT License](LICENSE) 开源，**仅供学习与技术研究使用**：

- 使用自动化脚本可能违反所在学校的选课系统使用规范，请自行评估并承担使用风险；
- 因配置不当（如误开实跑、误选或退选冲突课程）造成的一切后果由使用者自行承担；
- 本工具不保证抢课必然成功，一切选课结果以教务系统官方记录为准。
