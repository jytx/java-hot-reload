# java-hot-reload

ZTools 插件：把「改一个 Java 文件 → 热更新到内网多台服务器的多个节点」收进一个窗口，选完文件点一次按钮。

主干做法为：**本地编译 → 上传 `.class` → 远端 `sc -d` 取 `classLoaderHash` → Arthas `retransform` 批处理替换**。不在服务器端做 `mc` 编译，本机也不装 Arthas。本地编译默认走 **javac 精确编译**（只编译要热更新的那个 `.java`，实测 2.5 秒），也可切回 **mvn 编译整个模块**。

## 功能

- **一键热更新**：选一个 `.java` 文件（拖拽 / 点击选择 / 粘贴路径回车 / 进入插件时自动识别剪贴板或恢复上次文件），自动识别所属项目、模块与类全名，探测各目标服务器上的匹配进程；点击「一键热更新」完成本地编译、产物上传（主类与内部类 `X$*.class` 成组替换）、逐节点串行 `retransform`；失败即停，其余节点标为未执行，并提供「重试未完成节点」
- **节点详情**：目标节点行的命令行是截断的（启动参数动辄上千字），点节点行打开详情弹窗，把这个节点的原始信息完整摊开 —— 服务器、PID、属主、启动时间、telnet 端口、匹配用的进程特征、完整命令行原文，以及**该机上其它没被选中的 java 进程**（进程特征写窄了时靠它看出漏了谁）；详情只读，改特征回「项目」页调整
- **灰度与安全拦截**：节点支持按服务器或单个 PID 勾选，提供「仅首个节点」快捷灰度；执行前拦截缺少 `arthas-boot.jar` / 未装 Arthas、非 `root` 且非进程属主、编译 JDK 版本高于目标 JVM（`class` 主版本号校验）等情况
- **生产环境保护**：所选节点含生产环境服务器时，编译并上传后先弹确认框，展示「服务器当前运行版本（`jad`）」与「本地本次编译结果（独立 JVM 运行 `HrDecompile`）」的行级源码差异（两边走同一个 Arthas 反编译器，格式差异抵消；当前版本一致的服务器自动合并展示）
- **服务器管理**：维护 SSH 连接（密码 / 私钥两种认证，表单内「测试连接」）与远端热更新路径（`java`、`arthas-boot.jar`、Arthas 版本、上传目录），区分测试 / 生产环境，按「主机:端口 + 用户名」防重；卡片提供只读「探测」（含 60 秒缓存与「重新探测」），未装 Arthas 时可一键跳到 Arthas 页并预选该服务器
- **切换执行身份**：服务器可配「开始时发送文本」（如 `su - appuser`），把每条远端命令切到另一个用户身份下执行 —— SSH 登录用户是 `root`、但目标 JVM 是用别的用户启动时必需（非 root 不能 attach 别人启动的 JVM）；切换后该用户的家目录与环境变量（`$HOME`、`PATH` 等）都会跟着变，目录属主与 attach 权限按切换后的用户判定
- **编译方式（精确编译 / mvn）**：默认用 `javac` 精确编译要热更新的那一个 `.java` —— `mvn compile` 是模块级的，几千个源文件的模块即便只做增量也要 30 秒以上（实测 link-base 模块 2275 个源文件，增量 35 秒），而 `javac` 只要 2.5 秒；产物与 `mvn` 编出来的字节码一致（内部类一并产出）。模块的依赖 classpath 由 `mvn dependency:build-classpath` 一次性生成并缓存（按 pom 的修改时间失效），之后编译不再碰 `mvn`。`javac` 编译不了时自动回退 `mvn` 编译整个模块，日志里会说明；项目里也可手动固定成 `mvn` 方式
- **项目管理**：维护本地工程根目录、`mvn` 路径、`JAVA_HOME`、`mvn` 参数、编译方式及「模块目录 → 进程特征正则 → 部署服务器」绑定；支持「扫描模块」（自动发现根目录下最深两层含 `src/main/java` 的子目录）与逐行「测试匹配」（实跑探测验证正则，未命中时列出该机全部 Java 进程）
- **Arthas 下载与推送安装**：拉取官方版本列表（原生下拉，外观与「镜像」完全一致；下拉末项可切到手动输入版本号），按 `aliyun → Maven Central → GitHub Releases` 顺序本机下载完整 zip 包（支持 HTTP 代理与 zip 完整性校验）并维护本地包库；一键推送安装到所选服务器的 `~/.arthas/lib/<版本>/arthas`，校验核心三个 jar，`bootJarPath` 不存在时自动补齐、已存在不覆盖（服务器配置里可开启「一并更新 boot jar」，用新包里的 boot jar 替换旧文件，替换前自动备份）；推送结束若发现 boot jar 与库不是同一个大版本，会明确提示热更新仍会失败；推送目标含生产服务器时先弹确认框
- **热更新台账**：每次执行自动记录时间、项目 / 模块 / 类、替换的 class 文件、各节点 PID / Hash / 结果与耗时；默认「仅看未发布」筛选，支持标记已发布（保留原位且防双击误标）、单条或勾选批量复制、删除二次确认

## 技术栈与架构

- 渲染进程：Vue 3 + TypeScript + Vite 5；行级 diff 使用 [diff](https://www.npmjs.com/package/diff)
- preload（CommonJS）：[ssh2](https://www.npmjs.com/package/ssh2) 纯 JS 模式（构建时递归平铺拷贝硬依赖闭包至 `dist/node_modules`，不携带原生编译依赖）；下载与代理隧道用 Node 原生 `https` 实现（兼容宿主 Node 16，不使用 `fetch`）
- 分层：`public/host/`（SSH 通道、本地编译、Arthas 远端命令与解析、下载与推送安装、热更新编排）→ `src/core/`（路径识别、进程匹配、版本换算、差异分组、校验、持久化等纯函数）→ `src/services/hot-client.ts`（preload 调用与事件订阅封装）→ `src/composables/`（跨页状态与热更新状态机）→ `src/components/`（五个页签 UI 与公共组件）
- 事件桥：preload 通过 `document` 上的 `CustomEvent`（`hr:log` / `hr:node` / `hr:download`）向渲染层推送实时日志与进度
- 持久化：服务器配置、项目配置、台账与上次文件路径以 `hr:servers`、`hr:projects`、`hr:ledger`、`hr:last` 四个键存入 `ztools.dbStorage`
- 开发环境假宿主：浏览器直开开发服务器且无 `window.services` 时，动态加载 `src/dev/` 内存假宿主用于开发与无头 Chrome 界面走查；生产构建剔除假宿主代码（`scripts/build.sh` 自动核验）

## 目录结构

```text
java-hot-reload/
├── public/                       # 原样入 dist（plugin.json / preload.js / logo.png / package.json）
│   └── host/                     # preload 侧 CommonJS 模块
│       ├── ssh/                  # connection / exec-channel / exec / upload / ssh-config /
│       │                         #   shell-quote / dir-trust / known-hosts
│       ├── build/                # local-build.js（跑编译进程）、javac-build.js（精确编译）、classpath-cache.js（依赖 classpath 缓存）
│       ├── arthas/               # arthas-remote / node-runner / remote-deploy / remote-script /
│       │                         #   parse / probe-parse / class-files / attach-guard /
│       │                         #   resources/HrDecompile.{java,class}
│       ├── arthas-download/      # versions / download / packages / install / install-commands /
│       │                         #   net/{http-client,proxy}.js
│       ├── arthas-download.js    # Arthas 下载与推送安装入口
│       ├── pipeline.js           # prepare / execute / cancelRun 编排
│       ├── event-bridge.js       # 派发 hr:log / hr:node / hr:download 事件
│       ├── local-files.js        # 文件存在性校验、模块扫描、插件数据目录
│       └── desktop.js            # 剪贴板读取、系统文件管理器打开目录
├── src/
│   ├── types/                    # config / probe / run / host / utools / electron 类型契约
│   ├── core/                     # 纯函数：java-path / java-version / process-match / diff-view /
│   │                             #   arthas-versions / ledger-format / validation / storage
│   ├── services/                 # hot-client.ts（渲染层与 preload 的唯一边界）
│   ├── composables/              # useConfig / useNav / useProbe / useToast / useHotRun* 及 hot/ 子模块
│   ├── components/               # 五个页签（hot / ledger / servers / project / arthas）与 common/
│   ├── dev/                      # 开发环境假宿主（不进入生产产物）
│   └── styles/main.css           # 全局样式
├── test/                         # vitest 单测（core / host / services / composables / components / dev）、
│                                 #   fixtures/arthas/（Arthas 真实输出样本）、ui/（界面走查场景）
├── scripts/                      # dev.sh / dev-server.sh / test.sh / build.sh / check.sh /
│                                 #   ui-check.sh / check-hot-layout.sh 及 lib/
└── dist/                         # 构建产物 = 完整插件应用目录（不入库；含 ssh2 纯 JS 运行时依赖）
```

## 安装

仓库不含构建产物，需要自行构建（环境：Node.js 16+，建议与构建脚本一致使用 nvm 管理的 Node 22+ 与 pnpm）：

```bash
cd java-hot-reload
pnpm install
./scripts/build.sh      # 产物输出到 dist/，即完整插件应用目录
```

`./scripts/build.sh` 会依次完成：`vue-tsc` 类型检查 → `vite build` → 剔除 `dist/plugin.json` 的 `development` 字段 → 核对入口文件 → 递归平铺拷贝 `ssh2` 纯 JS 依赖到 `dist/node_modules` → 自检产物（确认无密钥/原生二进制残留、依赖可逐个加载、未混入 `src/dev/` 假宿主代码）。

在 ZTools 开发者模式中加载 `dist/` 目录即可使用。
触发指令：`hot` / `热更新` / `热更` / `arthas`。

> 服务器密码与私钥口令以明文保存在 ZTools 本地数据库，请勿在共用设备使用。

## 使用

### 首次配置

1. **添加服务器（「服务器」页）**：点击右上角「＋ 新增服务器」，填写 SSH 连接信息（建议使用 `root` 或目标 Java 进程的属主账号）、认证方式（密码或私钥）、环境标记（`测试` 或 `生产`）、远端 `java` 路径、`arthas-boot.jar` 路径、使用版本（留空自动选取 `~/.arthas/lib` 下与 boot 同大版本的最高版本）以及上传目录（默认 `/tmp/hotdeploy`）。可先点「测试连接」验证，保存后在卡片上点「探测」确认 Java 与 Arthas 状态。
2. **安装 Arthas（「Arthas」页，按需）**：若服务器探测显示未装 Arthas，可点卡片上的「安装」直接跳转并预选该服务器。在「下载」区选择或填写与服务器 `arthas-boot.jar` 同大版本（3.x 或 4.x）的版本号，按需启用 HTTP 代理（默认 `http://127.0.0.1:7890`）点击「下载」保存到 `~/.ztools/java-hot-reload/arthas/`；在「本地包库」选中该包后，勾选目标服务器点击「推送并安装」。
3. **添加项目与模块绑定（「项目」页）**：点击右上角「＋ 新增项目」，填写项目名称、本机工程根目录、本地 `mvn` 路径、编译用 `JAVA_HOME`（须不高于目标服务器 JVM 版本）与 `mvn` 参数（默认 `-o -Dcheckstyle.skip=true -q`）。点击「扫描模块」自动发现含 `src/main/java` 的模块目录，勾选部署服务器，并对每行点「测试匹配」确认进程特征正则能准确命中目标 Java 进程。

### 日常热更新

1. **选文件（「热更新」页 ①）**：拖入 `.java` 文件、点「点击选择文件」、或在输入框粘贴绝对路径后回车；进入插件时若剪贴板为已存在的 `.java` 路径（如 IDEA 的 Copy Path）会自动填入，否则恢复上次选择的文件。
2. **核对目标节点（②）**：插件按最长前缀匹配项目、解析模块目录与类全名，并自动探测该模块绑定的全部服务器；可按服务器或单个 PID 勾选目标，需要灰度验证时可点「仅首个节点」，验证通过后再点「全选」执行其余节点。
3. **一键热更新（③）**：点击「一键热更新」后自动执行 `编译 → 上传 → 解析 Hash → 热替换`，底部日志区实时滚动输出。
   - **执行中中止**：主按钮变为「中止」（带防双击守卫，避免双击启动瞬间误触中止）。
   - **失败即停与重试**：节点串行替换，任一节点失败即停、剩余节点标为「未执行」；修复问题后可点「重试未完成节点」，自动只勾选失败与未执行的节点重新跑一遍流程。

### 生产环境确认框与差异预览

当勾选的节点中包含标记为「生产环境」的服务器时：

- 点击「一键热更新」后先完成本地编译与产物上传，再对每台生产服务器的第一个选中节点拉取差异，随后弹出「确认热更新到生产环境」弹窗；
- 弹窗内以行级 diff 展示变更块及上下各 3 行上下文，并汇总 `+新增 / −删除` 行数；当前运行版本一致的多台生产服务器会合并展示；
- 若某台服务器取差异失败，弹窗会明确列出失败原因但不阻断流程，由人工判断是否继续；点击「确认执行」才真正开始 `retransform`，点「取消」或按 `Esc` 放弃本次替换。测试环境不经过此确认。

### 台账

- 每次进入执行并结束（含失败）都会自动记入「台账」页，包含时间、项目 / 模块 / 类全名、class 列表、各服务器 PID 与结果、总耗时；
- 默认勾选「仅看未发布」，便于追踪尚未随正式发布上线的热更改动；点击「标记已发布」后记录暂留原位（防列表上移引发连点误标）；
- 支持单条「复制」、勾选多条后点顶部「复制选中」，以及带二次确认的「删除」。

## 开发 / 调试

全部脚本在 `java-hot-reload/` 下运行，日志统一写入 `logs/`：

```bash
./scripts/dev.sh                         # 前台启动开发服务器 127.0.0.1:3103（ZTools 开发者模式加载插件目录）
./scripts/dev-server.sh start|stop|status # 后台启停开发服务器（PID 写入 logs/dev.pid，供自动化使用）
./scripts/test.sh                        # 运行全量单元测试（vitest，日志 logs/test.log）
./scripts/build.sh                       # 类型检查 + Vite 构建 + ssh2 依赖平铺 + 产物自检（产物 dist/）
./scripts/check.sh tests <测试文件…>     # 只跑指定测试文件（如 test/core/validation.test.ts）
./scripts/check.sh types <路径片段…>     # 类型检查全工程，仅对命中路径片段的错误判失败
./scripts/check.sh scenario <场景名>     # 等同 ui-check.sh（支持短名 smoke 或全名 hot/hot-prod）
./scripts/ui-check.sh <场景名>           # 无头 Chrome 界面走查，截图输出到 logs/ui-check/<场景名>/
./scripts/check-hot-layout.sh <default|fail|prod> # 800×660 热更新页日志区可见与滚底布局回归检查
```

## 已知限制

1. **热更新本身的局限**：受 JVM `retransform` 机制限制，不能增删方法或字段，只能替换已被目标 JVM 加载的类，且应用重启后热更失效（需通过台账的「未发布」筛选跟进正式发版）。
2. **确认前已连接节点**：含生产环境节点时，为获取差异预览会在弹确认框之前连接各生产服务器的首个选中节点执行 `sc -d` 与 `jad`（向目标 JVM 加载 Arthas agent）；即使随后点击「取消」，该次 attach 已经发生。
3. **凭据明文存储**：服务器密码与私钥口令以明文保存在 ZTools 本地数据库（`ztools.dbStorage`），请勿在共用设备使用。
4. **失败的 `retransform` 条目不自动清理**：`retransform` 失败时 Arthas 内部仍可能保留对应转换条目（`retransform -l` 可见），本期不做自动清理，属于已知行为。
5. **主机密钥采用首次信任（TOFU）**：首次连接服务器时将主机公钥 SHA-256 指纹写入 `~/.ztools/java-hot-reload/known-hosts.json`，后续指纹变化即拒绝连接；服务器重装或更换主机密钥后需手动删除该文件中对应的 `host:port` 条目，界面内未提供「信任新指纹」按钮。
6. **远端上传目录可信性要求**：上传根目录（`remoteWorkDir`）须为真实目录（非符号链接）、属主为登录用户或 `root`、且不允许其他用户写入（或带有 sticky 位，如 `/tmp`）；路径中不能包含单引号、反斜杠或换行。目录不存在时插件会用 `mkdir -p -m 700` 建出来（只属主可写，避免受远端 `umask` 影响而变成 group 可写、进而被自己的校验拒掉）；目录已存在时不会改动它的权限。
7. **中止生效时机**：编译阶段点击「中止」会立即终止编译进程（`javac` 或 `mvn`）；上传与取差异阶段无法中途打断，在当前步骤结束后中止且不进入替换；节点替换阶段为当前节点做完即停。
8. **残留内部类的启发式识别**：比主 class 修改时间早超过 2 秒的 `X$*.class` 会被视为上次编译的残留产物并忽略（日志给出警告）；若单次编译中主类与内部类落盘时间差超过 2 秒可能误忽略。
9. **远端系统与版本依赖**：远端命令面向 Linux 环境（依赖 `bash`、`ps`、`timeout`、GNU `stat -c`）；探测进程清单用的是 `ps -ww -eo pid,user,lstart,args`（GNU procps 的自定义列，procps-ng 3.x 与 4.x 都认；BusyBox 的 `ps` 不支持 `-o` 自定义列）；Arthas 推送安装优先使用 `unzip`，缺失时回退 `jar xf`；Arthas 3.x 的 `arthas-boot.jar` 只认 3.x 的库版本。
10. **生产产物动态页签 chunk 待真实宿主验证**：五个页签根组件通过 `defineAsyncComponent` 按需动态导入（`dist/assets/*Panel-*.js`），加载失败时显示错误提示而非白屏；该行为尚未在真实 ZTools 宿主与真实服务器上完成端到端实测。
11. **精确编译只编译选中的那个类**：同模块其它已改动的文件不会一并编译 —— 热更新的语义本来就是「只替换我改的那个类」，但若改动涉及方法签名等结构性变化，仍需先整体发布。另需注意：`javac` 用模块的 `target/classes` 里的旧产物作为同模块其它类的来源，若那些类刚被改过，`javac` 编出来的是基于旧字节码的（此时应改用 `mvn` 方式编译整个模块）。
12. **「一并更新 boot jar」会动到共用文件**：`bootJarPath` 指向的 boot jar 通常被同一台机器上的多个节点共用，替换它会影响所有节点下次启动用的版本（不影响已经跑着的进程）。该开关默认关闭；开启后推送会用新包里的 `arthas-boot.jar` 替换它，原文件先备份成 `<路径>.bak-<时间戳>`，两个文件内容完全相同时不替换也不备份。库与 boot jar 必须同一个大版本（3.x 的 boot 只认 3.x 的库），大版本对不上时热更新仍会失败 —— 推送结束会在页面上明确提示这一点。

## 设计文档

- 方案与已确认的决策：`../discuss/java-hot-reload-方案.md`
- 接口契约、目录归属、已实测的事实与验证命令：`../discuss/java-hot-reload-实施约定.md`
- 界面基准：`../discuss/java-hot-reload-UI布局图.html`
- Arthas 真实输出样本：`../discuss/java-hot-reload-samples/`（同步到 `test/fixtures/arthas/`）
