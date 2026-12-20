# Tsugu 组队计算服务

Tsugu 使用 MongoDB 保存配置和方案，从自身的 Bestdori 缓存取活动详情、卡牌、角色、技能、区域道具、歌曲及原始谱面，然后通过 HTTP 调用本服务。Rust 进程使用新内核的原生计算入口。构建产物仅需一个可执行文件，运行时无需 Node.js、MongoDB、WASM 运行环境或整站数据镜像。

## 启动

同机部署时，在 Tsugu 项目根目录运行以下命令。源码构建需要 Rust stable、Cargo 及系统链接器。已拿到对应平台二进制的用户可直接运行 `./tsugu-team-server`。

```sh
git submodule update --init --recursive
npm run team:server
# 也可以直接构建
npm run team:prepare
cargo build --locked --release --manifest-path team-server/Cargo.toml
./team-server/target/release/tsugu-team-server
```

在另一个终端启动 Tsugu。先按根目录 `.env.example` 配置 MongoDB，再执行 `npm run build` 和 `npm run start2`。两个进程可单独更新、重启。计算服务停机时，原组队接口会返回文字提示。

Linux 发布包解压后可直接运行，也可通过 systemd 常驻。以下命令从解压目录执行。跨机器时，启动前将服务端环境变量写入 `/etc/tsugu-team-server.env`，文件仅需 root 可读。

```sh
sudo install -m 755 tsugu-team-server /usr/local/bin/tsugu-team-server
sudo install -m 644 tsugu-team-server.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now tsugu-team-server
curl http://127.0.0.1:3100/health
```

| 进程 | 环境变量 | 默认值和用途 |
| --- | --- | --- |
| Rust | `TEAM_SERVER_BIND` | `127.0.0.1:3100`，填写 IP 和端口 |
| Rust | `TEAM_SERVER_CONCURRENCY` | `1`，并发任务数。满载时立即返回 HTTP 429 |
| 两端 | `TEAM_SERVER_TOKEN` | 同机默认留空。监听非回环地址时必须设置，Tsugu 使用相同的 Bearer 令牌 |
| Tsugu | `TEAM_SERVER_URL` | `http://127.0.0.1:3100`，不带 `/v1` |
| Tsugu | `TEAM_SERVER_TIMEOUT_MS` | `600000`，远程请求最长等待时间。低于前端请求的计算预算时取较小值 |
| Tsugu | `MONGODB_URI`、`MONGODB_DATABASE_NAME` | 沿用玩家配置和组队方案所在的 MongoDB，默认库名为 `tsugu-bangdream-bot` |

Rust 读取进程环境变量。Tsugu 读取自己的 `.env`。跨机器部署建议让服务只监听内网 IP，跨不可信网络请在前面配置 HTTPS。若使用反向代理，请允许最长的计算等待时间和最大 32 MiB 的请求体。服务不需要接收玩家真实 ID，Tsugu 发送匿名编号 0 和当次计算用到的配置。

```sh
# 示例，计算机上运行。先在两端设置相同的 TEAM_SERVER_TOKEN
TEAM_SERVER_BIND=0.0.0.0:3100 ./tsugu-team-server
# Tsugu 的 .env 示例
TEAM_SERVER_URL=http://10.0.0.12:3100
```

## 内核源码与架构

本目录的 Cargo 依赖指向 Git 子模块 `bangdream-optimize-portTsugu`。从主仓库执行 `git submodule update --init --recursive` 即可取得对应版本的内核和昵称配置。更新主仓库后可再次运行该命令同步版本。

子模块已包含 ARM64 优化。`kernel.patch` 仅供单独维护原始内核提交 `7b8452f6b1276771b5b70d58df5fc06020c2b5c7` 的用户参考，无需对已初始化的子模块重复应用。

内核提交 `63bbc7c` 修复了合法卡池可能找不到组曲初始队伍的问题。每首歌首次扫描全卡池评分排序时，同步选出一支与前面曲目互不重卡的队伍。若后面还有 k 队，每个角色最多能再用 k 张卡。选走一张卡会让剩余可用名额少于 5k 时，就跳过该卡。每曲的 128 支候选中会保留这支队伍，其他候选仍独立生成，最后统一比较三队组合。后续搜索和 NEON 路径保持不变。

`npm run team:server` 启动前会自动检查内核。直接使用 Cargo 时可在主仓库运行 `npm run team:prepare`。当前子模块已包含修复，重复执行不会修改文件。仍使用 `c422e38` 的工作区可以通过该命令应用 `medley-seed.patch`，也支持从旧版轮流分队或二次贪心补丁升级。

内核的 `crates/web-wasm` 同时导出 Rust 原生库和浏览器绑定。服务只链接原生库。Rust 会在构建时读取内核的 `apps/web/package.json` 和 `var/game-data` 中的修正表，需保留完整的内核目录。服务使用 `/v1/{mode}/from-data` 路由，区别于该仓库自带的网页后端。

可在目标机直接用 Cargo 构建。交叉编译 Linux 静态版本可使用以下命令，需安装相应目标和链接器。

```sh
rustup target add aarch64-unknown-linux-musl x86_64-unknown-linux-musl
npm run team:prepare
cargo build --release --locked --manifest-path team-server/Cargo.toml --target aarch64-unknown-linux-musl
cargo build --release --locked --manifest-path team-server/Cargo.toml --target x86_64-unknown-linux-musl
```

服务按运行机器检测 x86 AVX2 或 AArch64 NEON，保留标量回退。ARM 优化覆盖组曲精确搜索、宽掩码、随机分桶、PT 遍历和部分判分。部分候选剪枝仍使用通用实现。部署可移植二进制时无需全局开启 `target-cpu=native` 或强制 AVX2。

## 验证

```sh
curl http://127.0.0.1:3100/health
npm run team:smoke
# 在空闲测试实例上验证组曲无解超时、返回完整三队和释放计算槽
npm run team:smoke -- --deadline
# 可选，额外验证 15 卡三曲微操求解，可能耗时数分钟
npm run team:smoke -- --timing
```

健康检查返回 `arch`、`simd` 和空闲任务数 `available`。实算的 `solver` 字段显示该任务所用的求解器。自检脚本需要 Node 18+、运行中的服务和内核自带的基准样本，读取当前终端的 `TEAM_SERVER_URL` 与 `TEAM_SERVER_TOKEN`。它校验单曲分数 1,951,151、三曲 15 张卡子集分数 6,054,673、PT 最大化与指定队伍的平均 PT 一致性，以及自动和标量求解的逐曲结果。

## 原组队接口

`POST /calcResult` 保留图文列表，`/teamBuildDetail` 管理配置，`/searchComposition` 回查已保存方案。挑战、对邦各选一首，组曲选三首。每队需要五名不同角色，组曲的三队不能重复用同一张卡。

```json
{
  "playerId": 123456,
  "mainServer": 3,
  "eventId": 287,
  "useEasyBG": true,
  "compress": true,
  "save": true,
  "description": "国服组曲",
  "solverPreference": "auto",
  "hitTiming": false
}
```

- 服务器编号 `0/1/2/3/4` 依次对应日、国际、台、国、韩服。未传 `eventId` 时优先采用已选活动，再取本服当前活动。
- 旧档案缺少等级、特训或剧情状态时，默认满级、特训、已读两段剧情。插画状态独立保留。重新导入主乐队可取得实际等级和特训，剧情用三围追加值扣除突破和特训后匹配，无法确定时沿用双开默认。手动参数详见[组队接口](../FrontEnd/koishi-plugin-tsugu-bangdream-bot/docs/api.md#组队计算)。
- 角色加成沿用数据库的 `characterBouns` 小数倍率。道具在发送时将旧 ID 61、62、71 分别转换为 59、72、68，重复记录取较高等级。活动偏科加成优先使用实际详情，缺失时补本地和内核修正表。
- 组曲 `auto` 会依候选数选用精确或近似算法。`strictExact` 选择精确搜索，`fastApproximate` 选择近似搜索。`hitTiming` 默认关闭，开启后会刷新状态并联合优化站位和击打时机。
- 图片分别展示推荐站位、队长、技能触发顺序和最高分概率。击打优化下的概率表示各顺序分别优化时的权重。结果可能受近似搜索或连锁排队影响时会提示。

## 开始计算与击打详情

组曲选队使用整个卡池。每页 60 张只影响预览。三队共需 15 张不同的卡，每队需要 5 个不同角色。Rust 接口仍限制每次请求体最多 16 MiB。

`/calcResult/team` 的 `budgetSeconds` 可设置为 20 至 300 的整数，默认 180。Koishi 的「组队与组曲」面板提供默认秒数和用户可选上限。单曲和组曲从首次提交求解开始计时，选队和可选的击打优化共用预算。获取游戏数据、保存方案、绘图和消息发送另计。Tsugu 通过 `timeLimitMs` 传入剩余计算时间，为收尾和传输预留最多 1 秒。第二阶段剩余时间可以短于 20 秒。Rust 的限时任务在独立子进程中执行，单次上限为 299000 毫秒，未指定时组曲默认 179000 毫秒，到期终止并回收子进程后才释放计算槽。运行环境应允许服务启动自身的可执行文件。

- 普通组曲选队先记录一组可用的初始队伍，每完成一套道具的搜索，若总分提高就更新记录。到期返回已完成的最佳三队，设置 `timedOut: true`、`timeoutStage: "selection"` 和 `metrics.medley.solverQuality: "approximate"`。即使指定完整模式，此时也未确认全局最优。没有完整队伍时返回 HTTP 504。
- 若仅击打优化超时，`/calcResult/team` 返回普通选队结果并设置 `timedOut: true` 和 `timeoutStage: "timing"`。两类回退均按正常击打保存，详情不再启动优化。直接对 Rust 发起的全池联合击打搜索没有普通选队结果，超时返回 HTTP 504。

新版机器人调用 `POST /calcResult/context` 读取指定活动、已选活动或本服当前活动的类型。打开菜单不会创建或覆盖玩家配置。挑战、对邦和组曲可选最高分或 PT 最大化，试炼、任务和 5v5 只提供 PT 组队。

`POST /calcResult/team` 使用玩家配置的卡池、加成、道具与选曲。临时 `songs` 仅用于当次计算。`text` 为真时返回文字排版需要的 `result`，否则返回图片列表 `items`。两者均包含 `eventId`、`songCount`。

### PT 最大化

`开始计算 pt` 传 `mode: "pt-maximize"`，走 Rust 的 `/v1/pt-maximize/from-data`。`request` 省略的演出设置按内核 Web 端的默认值补齐：组曲用 `medley`，对邦用 `versus` 第 1 名，5v5 用 `festival` 队内第 1 名且获胜，挑战、任务、试炼用 `cooperative`。单曲可改用 `solo`，挑战还可用 `challenge_cp`。无歌榜的活动缺少预设时默认 306 EX。

任务 LIVE 的自由和协力演出必须显式提供活动支援乐队综合力，例如 `开始计算 pt 336 支援282999`。Tsugu 接受顶层 `supportBand`（0–10000000 的整数），换算为 `request.missionSupportPtBonus = floor(supportBand / 3000)` 后发给内核。兼容仅提供已换算加成的请求，两个参数同时传入时必须一致。省略两者会提示填写，不自动假设 +100 PT。

协力默认 `minimumPersonalStat: 290000`（设 `0` 取消门槛）。`request.cooperative.teammates` **必填**，统一填写时传一个对象，例如 `{ "expectedStat": 290000, "leaderScoreUp": 1.3, "leaderSkillDuration": 7 }`；分别填写时传四个对象组成的数组。两个 PT 最大化接口都不再代填队友。`request.cooperative.leaderSelection.mode` 支持 `max_stat`（默认）、`random` 和 `specified`，指定时 `playerIndex` 为 0（自己）或 1–4（队友）。

此模式不接受 `solverPreference`、击打优化或上传方案，不覆盖最近的计算 ID。文字结果在内核输出上补充 `rewards`。图中每档收益按原始 PT 分数比乘倍率后取整，组曲使用三曲联合分布。限时工作进程只返回完整 PT 结果，超时返回 504，不回退到最高分方案。

### 最高分（默认）

`mode` 省略或为 `maximize` 时，`hitTiming` 开启击打优化，`fps` 选择优化偏移显示单位（60 或 120，默认 120）。成功后返回 `calculationId` 和 `hitTiming`，可查看本次击打详情。

- `solverPreference` 只决定如何组队。组曲三队各用五张卡，三队之间不能重复卡牌，共用一套区域道具。
- 普通方案在结果和详情中标明「本次为正常击打出分，不包含击打优化。」详情直接读取原始分数、最佳站位、队长、技能发动顺序和概率，按原谱显示技能覆盖，不做击打优化，也不读取旧的优化缓存。
- 单曲选择「击打优化」或组队使用 `--timing` 时，在同一请求中先组队，再向 Rust 的 `/v1/maximize/from-data` 传入 `options.hitTiming=true` 和 `timingTeams: { teams, items }`。
- `teams` 按曲位传入每队从左到右的五个卡牌 ID，第三位为原队长。每队固定五张卡和共用道具，使用与实时主队相同的 120 种站位搜索，允许调整队长。先取击打优化最高分，再按所有并列最高分路径的总权重选站位，仍并列时按卡牌 ID 确定展示顺序。常规与击打优化的推荐站位可能不同。旧版可选 `skillOrders` 只做合法性检查。返回的 `timingSelectedTeams` 表示这套队伍的击打优化结果，`placementRevision` 标识站位算法版本。
- 三首依次以 0、第一首可见键数、前两首可见键数之和作为起始连击。每首 `score` 已按继承后的连击判分。入场分为此前曲目得分之和，累计分加上本曲得分，最后一首的累计分与 `totalScore` 相等。

`POST /calcResult/detail` 可只传 `calculationId` 查看该次公开结果，无需玩家 ID 或区服，也不会向查看者返回原账号、昵称或绑定信息。接口鉴权与其他组队接口相同。省略 ID 仅可按绑定玩家和区服读取本人最近的结果，可选 `eventId`。显式 ID 失效时不会回退。组曲省略 `slot` 时先返回三首 `choices`，指定 1 至 3 查看对应谱面。返回的 `hitTiming` 指明原计算是否开启击打优化。只对已开启优化的旧版记录迁移回放，普通记录保持原分数。即使三次选择同一首歌，也按曲位访问各自的队伍、连击和逐键回放。

MongoDB 的 `teamCalculationRuns` 以每次计算的独立 ID 保存选中卡牌的培养数据、加成、谱面、道具和求解结果，24 小时后过期。上传公开方案不会公开计算 ID。

## 击打计算

先绑定玩家，发送 `击打计算` 查看当前歌榜曲的完整谱面。有多首时先选择曲目。可用 `击打计算 Amore ex` 临时选曲和指定难度，或加 `--text` 获取文字版。普通组队的配置和选曲不变。旧偏移编辑接口暂时关闭。

默认启用击打优化。发送 `微操计算 -n` 或 `击打计算 Amore ex --normal` 时，插件向 `/calcResult/micro` 传入 `normal: true`。此时 Rust 请求附带 `normalMainDeck: true` 和 `options.hitTiming: false`，返回 `solver: "normalMainDeck"`。内核在实时五张卡和已装备道具的基础上使用普通判分模型比较站位和技能顺序。结果保留谱面、正常分和站位概率，不生成逐键偏移，不读取或写入优化回放。选曲会保留该参数，已保存的计算 ID 仍按原模式查看。

Koishi 验证绑定。启用远端绑定时，使用同一用户库的 Tsugu 后端会复核绑定信息。每次选曲确认后，后端按「玩家状态」的方式刷新数据，使用同一次响应中的站位、队长、卡牌三围、技能等级和区域道具。若状态不完整、未公开或只能取得旧缓存，停止本次计算。图文结果不附带昵称、账号编号或自定义队名。

Tsugu 调用 Rust 的 `/v1/maximize/from-data` 时附上 `mainDeck.cardIds`，按从左到右排列，中央为队长。`mainDeck.memberStats` 按卡牌 ID 提供演出、技巧和形象三项整数，已计入培养、潜能和角色任务。计算服务在此基础上叠加道具与活动加成，启用击打优化时返回 `solver: "fixedMainDeck"`。组曲按曲序累计连击，使用同一支队伍分别计算三张练习谱。普通组曲配队仍需 15 张不同的卡。

击打计算保留五张卡和已装备道具。内核逐曲比较包括更换队长在内的 120 种站位，先取最高分，再选达到该分数的路径占比最高的站位。仍并列时按卡牌 ID 确定展示顺序。`mainDeck.cardIds` 保留原顺序，`songs[].originalPlacement` 给出原站位自身的最高分和路径计数。图中的卡牌和技能位按 `teamOrder.recommendedTeamCardIds` 排列，第三张为推荐队长。「最高分概率」先显示路径计数，再用括号标出百分比，例如 `66/1024（6.45%）`。仅当推荐站位提高最高分或同分下的概率时，第一块白框左下角才会出现红底白字的站位建议。

基线分 `songs[].baselineScore` 使用与 `-n` 相同的 `STANDARD` 普通击打模型，结果标记为 `baselineRevision: "standard-v1"`。每曲沿用微操所选的五张卡、培养数据、区域道具和入场连击，独立选择普通击打的最佳站位、队长和技能顺序。提升为本曲微操得分减去基线分。若谱面含技能双押，微操结果只说明基线分按「双押时先按技能键」计算，实际击打看逐键偏移。正常击打结果会标明对应的技能序号，提示先按技能键，再按另一键。微操的最高分概率仍为各技能顺序分别优化后达到最高分的路径数占比。

Tsugu 结合原始谱面绘制七轨全谱。默认或加 `-120` 按每秒 120 帧标注，`-60` 按每秒 60 帧显示，可出现半帧。两个选项使用同一份 120 FPS 回放。正值延后，负值提前，`p`、`g` 分别指 Perfect 和 Great。为避免切换曲位时重复求解，MongoDB 的 `teamTimingPlans` 集合按服务器和玩家缓存最近一组回放 24 小时，首次写入时创建 TTL 索引。只有计算输入与内核回放版本均匹配才会复用。详见[击打计算接口](../FrontEnd/koishi-plugin-tsugu-bangdream-bot/docs/api.md#击打计算)。

## 扩展 JSON 接口

下表的路径均在 **Tsugu 端口** 接收 POST。通用字段为 `playerId`、`mainServer`、可选的 `eventId` 和临时 `songs`。临时选曲不改玩家档案。省略时沿用原组队选曲逻辑。返回 `{ "status": "ok", "data": ... }`，默认不绘图，不上传公开方案。失败返回 HTTP 4xx/5xx。调用者无需上传游戏主表或谱面。

| 路径 | 用途 | 参数 |
| --- | --- | --- |
| `/calcResult/maximize` | 最高分与完整站位、技能顺序、命中时机和耗时 | 顶层可传 `solverPreference`、`hitTiming` |
| `/calcResult/pt-maximize` | 平均活动 PT 最大化 | API 直接调用时 `request.liveVariant` 默认组曲用 `medley`，其余用 `solo`。插件会按活动指定演出模式。可传 `minimumPersonalStat` |
| `/calcResult/pt-evaluate` | 指定队伍的 PT 和分数分布 | `request.teams`、`request.items`，可传 `scoreMode`。每队第三张必须是队长 |
| `/calcResult/score-range` | 在当前服全部已发布常驻谱面（或显式传入的临时 `songs`）中寻找达成目标 PT 的 Auto 方案 | `request.currentPt`、`targetTotalPt`，可传 `maxResults`、`autoBaseMultiplier`（`0.5` 或 `0.75`）、`budgetSeconds` |

`pt-maximize`、`pt-evaluate` 和 `score-range` 支持顶层 `image: true`，此时返回 `data.items` 图文列表，支持 `useEasyBG`、`compress`。评估图保留指定站位，控分图最多展示前三个方案，无解时返回文字提示。最高分结果图使用 `/calcResult/team`。

例如在国服挑战活动中，用歌曲 1 的 Expert 谱面计算平均 PT。请换成已导入卡池的玩家编号。

```json
{
  "playerId": 123456,
  "mainServer": 3,
  "eventId": 329,
  "songs": [{ "songId": 1, "difficulty": 3 }],
  "request": { "liveVariant": "solo" }
}
```

- PT 和控分也支持 `live_try`、`mission_live`、`festival` 活动。任务活动同样需要 `supportBand` 或 `request.missionSupportPtBonus`。
- 挑战消耗 CP 用 `challenge_cp`。对邦模式用 `versus` 并传 `request.versus.teamRank`（0–4）。PT 最大化还可用 `festival` 搭配 `request.festival` 中的 `teamRank` 和 `won`，或 `cooperative` 搭配 `request.cooperative.teammates` 中的 `expectedStat`、`leaderScoreUp`、`leaderSkillDuration`。这些对局假设由调用者指定。
- 指定队伍时，`request.teams` 每项包含 `cardIds` 和 `captainCardId`，`request.items` 沿用上次结果的 `band`、`attribute`、`magazine`。控分默认由 Tsugu 本地同步并缓存全服常驻谱面的模板，经 `/v1/score-range/chart-meta` 批量编译后传入；也可显式传入最多 16 张临时 `songs` 并生成模板，均过滤时序风险。无符合条件的方案时返回空数组，原 `/controlScore` 保持独立。

计算端只接受 `GET /health`、`POST /v1/score-range/chart-meta` 及 `POST /v1/{mode}/from-data`，其中 `mode` 为上述四个路径的末段。HTTP 400 表示请求格式错误，422 为内核校验失败，429 为忙碌，401 为令牌错误。
