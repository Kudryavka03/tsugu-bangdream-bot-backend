# Tsugu 组队计算服务

Tsugu 使用 MongoDB 保存配置和方案，从自身的 Bestdori 缓存取活动详情、卡牌、角色、技能、区域道具、歌曲及原始谱面，然后通过 HTTP 调用本服务。Rust 进程使用新内核的原生计算入口。构建产物仅需一个可执行文件，运行时无需 Node.js、MongoDB、WASM 运行环境或整站数据镜像。

## 启动

同机部署时，在 Tsugu 项目根目录运行以下命令。源码构建需要 Rust stable、Cargo 及系统链接器。已拿到对应平台二进制的用户可直接运行 `./tsugu-team-server`。

```sh
git submodule update --init --recursive
npm run team:server
# 也可以直接构建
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
| Tsugu | `TEAM_SERVER_TIMEOUT_MS` | `600000`，单次远程请求超时。客户端超时后，已经开始的原生任务仍占用计算槽，直到结束 |
| Tsugu | `MONGODB_URI`、`MONGODB_DATABASE_NAME` | 沿用玩家配置和组队方案所在的 MongoDB，默认库名为 `tsugu-bangdream-bot` |

Rust 读取进程环境变量。Tsugu 读取自己的 `.env`。跨机器部署建议让服务只监听内网 IP，跨不可信网络请在前面配置 HTTPS。若使用反向代理，请允许最长的计算等待时间和最大 16 MiB 的请求体。服务不需要接收玩家真实 ID，Tsugu 发送匿名编号 0 和当次计算用到的配置。

```sh
# 示例，计算机上运行。先在两端设置相同的 TEAM_SERVER_TOKEN
TEAM_SERVER_BIND=0.0.0.0:3100 ./tsugu-team-server
# Tsugu 的 .env 示例
TEAM_SERVER_URL=http://10.0.0.12:3100
```

## 内核源码与架构

本目录的 Cargo 依赖指向 Git 子模块 `bangdream-optimize-portTsugu`。从主仓库执行 `git submodule update --init --recursive` 即可取得对应版本的内核和昵称配置。更新主仓库后可再次运行该命令同步版本。

子模块已包含 ARM64 优化。`kernel.patch` 仅供单独维护原始内核提交 `7b8452f6b1276771b5b70d58df5fc06020c2b5c7` 的用户参考，无需对已初始化的子模块重复应用。

内核的 `crates/web-wasm` 同时导出 Rust 原生库和浏览器绑定。服务只链接原生库。Rust 会在构建时读取内核的 `apps/web/package.json` 和 `var/game-data` 中的修正表，需保留完整的内核目录。服务使用 `/v1/{mode}/from-data` 路由，区别于该仓库自带的网页后端。

可在目标机直接用 Cargo 构建。交叉编译 Linux 静态版本可使用以下命令，需安装相应目标和链接器。

```sh
rustup target add aarch64-unknown-linux-musl x86_64-unknown-linux-musl
cargo build --release --locked --manifest-path team-server/Cargo.toml --target aarch64-unknown-linux-musl
cargo build --release --locked --manifest-path team-server/Cargo.toml --target x86_64-unknown-linux-musl
```

服务按运行机器检测 x86 AVX2 或 AArch64 NEON，保留标量回退。ARM 优化覆盖组曲精确搜索、宽掩码、随机分桶、PT 遍历和部分判分。部分候选剪枝仍使用通用实现。部署可移植二进制时无需全局开启 `target-cpu=native` 或强制 AVX2。

## 验证

```sh
curl http://127.0.0.1:3100/health
npm run team:smoke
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
- 组曲 `auto` 会依候选数选用精确或近似算法。`strictExact` 选择精确搜索，`fastApproximate` 选择近似搜索。击打优化 `hitTiming` 默认关闭，开启时会额外联合搜索击打时机，大卡池可能需要数分钟。
- 图片分别展示推荐站位、队长、技能触发顺序和最高分概率。击打优化下的概率表示各顺序分别优化时的权重。结果可能受近似搜索或连锁排队影响时会提示。

## 扩展 JSON 接口

下表的路径均在 **Tsugu 端口** 接收 POST。通用字段为 `playerId`、`mainServer`、可选的 `eventId` 和临时 `songs`。临时选曲不改玩家档案。省略时沿用原组队选曲逻辑。返回 `{ "status": "ok", "data": ... }`，不绘图或保存方案。失败返回 HTTP 4xx/5xx。调用者无需上传游戏主表或谱面。

| 路径 | 用途 | 参数 |
| --- | --- | --- |
| `/calcResult/maximize` | 最高分与完整站位、技能顺序、命中时机和耗时 | 顶层可传 `solverPreference`、`hitTiming` |
| `/calcResult/pt-maximize` | 平均活动 PT 最大化 | `request.liveVariant` 默认组曲用 `medley`，其余用 `solo`。可传 `minimumPersonalStat` |
| `/calcResult/pt-evaluate` | 指定队伍的 PT 和分数分布 | `request.teams`、`request.items`，可传 `scoreMode`。每队第三张必须是队长 |
| `/calcResult/score-range` | 在所选谱面中寻找达成目标 PT 的 Auto 方案 | `request.currentPt`、`targetTotalPt`，可传 `maxResults`、`autoBaseMultiplier`。最多提交 16 张谱面 |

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

- PT 和控分也支持 `live_try`、`mission_live`、`festival` 活动，这三类需显式传入曲目。任务活动需提供 `request.missionSupportPtBonus`，等于支援队综合力除以 3000 后向下取整。
- 挑战消耗 CP 用 `challenge_cp`。对邦模式用 `versus` 并传 `request.versus.teamRank`（0–4）。PT 最大化还可用 `festival` 搭配 `request.festival` 中的 `teamRank` 和 `won`，或 `cooperative` 搭配 `request.cooperative.teammates` 中的 `expectedStat`、`leaderScoreUp`、`leaderSkillDuration`。这些对局假设由调用者指定。
- 指定队伍时，`request.teams` 每项包含 `cardIds` 和 `captainCardId`，`request.items` 沿用上次结果的 `band`、`attribute`、`magazine`。控分在传入的已实装谱面里生成内核专用模板，过滤时序风险。无符合条件的方案时返回空数组，原 `/controlScore` 保持独立。

计算端只接受 `GET /health` 及 `POST /v1/{mode}/from-data`，其中 `mode` 为上述四个路径的末段。HTTP 400 表示请求格式错误，422 为内核校验失败，429 为忙碌，401 为令牌错误。
