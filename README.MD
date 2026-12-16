

# tsugu-bangdream-bot 


*✨ BanG Dream！少女乐团派对 多功能 BOT ✨*



[![npm](https://img.shields.io/npm/v/koishi-plugin-tsugu-bangdream-bot?style=flat-square)](https://www.npmjs.com/package/koishi-plugin-tsugu-bangdream-bot) [![npm](https://img.shields.io/npm/l/koishi-plugin-tsugu-bangdream-bot?style=flat-square)](https://www.npmjs.com/package/koishi-plugin-tsugu-bangdream-bot) [![npm](https://img.shields.io/npm/dt/koishi-plugin-tsugu-bangdream-bot?style=flat-square)](https://www.npmjs.com/package/koishi-plugin-tsugu-bangdream-bot)

*此 Backend 为群 邦烤休闲小屋☆山吹町 Bot 所运行的版本。*



## 🚪 注意

> 本项目 config 文件夹（昵称相关）已移动到仓库 https://github.com/Kudryavka03/tsugu-bangdream-nickname 进行单独更新，以后当本仓库有代码变动时才会同步新的昵称（config）。

> 本项目合并了部分来自 https://github.com/yyf-0404/tsugu-bangdream-bot (Saaya) 的优化或特性。

> 本项目参考了部分来自 https://github.com/StarFreedomX/tsugu-bangdream-bot/tree/starfx-main (闪耀香澄汁) 的功能。

> 早期预测线 2 来源于 https://github.com/byydzh/MYCX_1000 (邦多利国服千线预测姬)。当前国服活动的七档模型预测使用 [predict 服务](predict/SERVER.md)。

> 本项目做了非常多关于可能可以缩短网络IO等待上的优化，旨在为了更快的出图速度。在部分情况下可能会因为Bestdori API接口限流导致无法出图，同时因为较为激进的缓存策略，对硬盘空间有一定需求，且可能会导致部分数据需要在第二次查询才会同步最新。

> 本项目针对群内Bot实际应用中出现的一些痛点进行了改进。如歌曲昵称的补全，平时水群看到都会补。

## 🚪 TO DO

暂时没有

## 🚪 IN PROGRESS

暂时没有


## 🏠 后端部署

> 不再需要Extra后端

> 如果您对本项目满意，别忘了点一个KiraKira DokiDoki的星标哦~

> 需要 `nodejs` 18+ 环境以及 `npm` 等包管理工具

  [![nodejs官网](https://img.shields.io/badge/nodejs官网-18.16.0+-green?style=flat-square)](https://nodejs.org/zh-cn/download/)

```bash
cd tsugu-bangdream-bot-backend
# 拉取昵称配置和组队计算内核
git submodule update --init --recursive
npm install -g ts-node
npm install -g pm2
npm install 
# 此时安装时间可能较长，并且需要可以完善编译 canvas 的环境
# 编译并启动后端
# 对于Windows环境，请使用NodeJS 16 + Python 3.10 执行npm install后再升级到NodeJS 18+ + Python 3.13
npm run build
```
根目录下建议先执行complier.bat再执行run_windows_complied.bat

组队功能使用[独立 Rust 计算服务](team-server/README.md)。在另一个终端执行 `npm run team:server`，或把 `TEAM_SERVER_URL` 指向已部署的计算服务。Tsugu 保管玩家配置、保存方案并绘图，计算端仅接收本次所需的游戏数据。无需复制 DLL。未启用组队计算时可以单独运行 Tsugu。

发送 `开始计算` 按已选活动、卡池和歌曲计算队伍。普通结果的 `击打详情` 显示正常击打的分数、最佳站位和原谱。单曲选择「击打优化」或在组队时加 `--timing`，才会优化按键时机。用 `击打详情 计算ID 2` 查看组曲第二首的谱面及累计连击、分数。计算 ID 有效期为 24 小时，任何持有 ID 的用户均可查看，无需指定区服或绑定账号。详见[开始计算与击打详情](team-server/README.md#开始计算与击打详情)。

发送 `击打计算` 用最新主队查看当前活动歌榜曲的整首谱面。多首时先选歌，也可用 `击打计算 Amore ex` 指定曲名和难度。默认优化击打时机，加 `-n` 或 `--normal` 查看正常击打分数和最佳站位，例如 `微操计算 Amore ex -n`。详细用法见[击打计算](FrontEnd/koishi-plugin-tsugu-bangdream-bot/docs/api.md#击打计算)。`npm run build` 会将子模块中的谱面判定与回放校验逻辑打包进 dist。

### 国服档线预测

在 `predict/` 下准备 Python 3.11 环境与训练数据，执行 `python -X utf8 server.py`。服务默认监听 80 端口，提供[档线看板](http://127.0.0.1/)和只读预测接口。详见[首次部署、端口与 API](predict/SERVER.md)。

TsuguBot 默认连接 `http://127.0.0.1`。分机运行时在后端的 `.env` 设置 `TSUGU_PREDICT_URL` 为服务根地址，留空可禁用。活动开场后即可用 `ycx` 查询实时档线和时速，满 24 小时后开始预测。仅国服当期进行中的 T20、T50、T100、T500、T1000、T1500、T2000 查询模型。实线保留实测数据，虚线从最新实测点接到收官。服务不可用时保留原有查询能力。

## 📖 文章

> 相关文章: https://www.bilibili.com/read/cv24464090 


## 📖 性能监测 / Debug

```bash
npm run cpu
```




## 🐧 QQ 官方机器人
> 点击链接了解机器人详情 [🔗Tsugu](https://qun.qq.com/qunpro/robot/qunshare?robot_uin=3889000770&robot_appid=102076262&biz_type=0)


## 📚 后端 API 文档

[后端 API 文档](FrontEnd/koishi-plugin-tsugu-bangdream-bot/docs/api.md) 包含主端口的接口说明和 [Legacy 兼容端口接入示例](FrontEnd/koishi-plugin-tsugu-bangdream-bot/docs/api.md#legacy-兼容端口)。

### 接入原版 Tsugu Koishi 插件

后端启动时默认在所有 IPv4 网络接口的 `3001` 端口提供兼容 API。同机运行的原版插件可将 `backendUrl` 设为 `http://127.0.0.1:3001`。跨主机时使用后端的可达 IP 或域名。查卡、查卡面、查谱面、查试炼、抽卡、档线等指令沿用原版语法，查询结果以 JSON 文本与 Base64 图片列表返回。

兼容端口也提供本后端的所有扩展 API，路径、参数和鉴权规则与主端口一致。MessagePack 回包转换为原版的 JSON 数组，文本使用 `type: "string"`，图片和语音使用 `type: "base64"`，内容均在 `string` 字段中。原本返回 JSON 的接口保留其结构和状态码。

如果原版插件需要使用本后端的用户数据和车站，在后端设置 `LOCAL_DB=true` 并配置 MongoDB，然后在插件中开启 `RemoteDBSwitch`，将 `RemoteDBUrl` 也设为上述地址。使用 Koishi 本地数据库或原版公共用户服务时，只需修改 `backendUrl`。

可在后端 `.env` 中通过 `TSUGU_LEGACY_HOST` 和 `TSUGU_LEGACY_PORT` 覆盖默认监听地址和端口。兼容端口须与 `BACKEND_PORT` 不同。

兼容端口的访问日志使用 `[legacyTsugu]` 标记，记录请求方法、路径、客户端 IP、HTTP 状态和耗时。客户端提前断开时状态显示为 `aborted`。访问日志省略查询参数和请求正文。

`/searchCharacter` 的 `text` 支持角色 ID、关键词或生日，生日可写作 `10.27`、`1027`、`721`、`7.21`、`7月21日`、`7月21`。纯数字优先查询实际存在的角色 ID，不存在时再查生日；同日多名角色显示列表，只有一名时显示详情。

省略 `text` 或传入空白时，先查询可选参数 `mainServer` 对应时区今天生日的角色，没有匹配则查询日本时间的今天；均无匹配时返回查询用法，并显示距离主服务器今天最近的生日角色，前后相同距离优先未来。未传 `mainServer` 时使用 `displayedServerList` 的首项，再缺省则使用全局默认主服务器。生日结果包含日服作为展示兜底。

`查角色 +`、`查角色 ++`、`查角色 +1` 均查询今天之后下一个生日日期组，减号写法同理查询上一个；`+N`、`-N` 按生日日期组前后移动，同日多人一起显示，跨年循环。`+0`、`-0` 查询今天生日，今天无生日则显示最近生日。2 月 29 日按真实闰年生日计数。

`查卡 10.27` 查询 10 月 27 日生日角色的生日限定卡牌。查卡的生日日期必须包含点，纯数字仍查询卡牌 ID，空参仍查询当前活动卡牌。查角色和查卡的点分日期均支持可选补零，例如 `03.07`、`3.7`、`3.07`、`03.7`。

### 国服活动结榜图

`结榜图 [玩家ID] 排名 PT [自定义签名]` 在群内登记最近一期已收官的国服活动成绩。省略玩家 ID 时使用绑定的国服主 ID。登记期为结榜后 72 小时，重复登记可加 `--force` 覆盖，历史补录可加 `--event 活动ID --force`。`结榜图 [玩家ID] --remove` 移除记录，可加 `--event 活动ID` 指定往期。

`查结榜图` 默认查看本群最近一期，可加 `--event 活动ID` 查询往期，或加 `--group 群号` 查询指定群。同一条指令可以同时指定群和活动，跨平台群号使用 `平台:原群组 ID`。

首次查到玩家资料时，昵称、头像及特训状态、等级、称号、签名和 ID 公开状态会写入该群该期的成绩 JSON。后续出图使用这份快照，仅在资料标为公开时显示玩家 ID。快照缺少 ID 公开状态时，查询会尝试补齐。`结榜图 [玩家ID] --refresh --event 活动ID` 可从国服上游更新该期已登记玩家的资料。

后端将群记录保存在 `data/event-settlements/`，可通过 `EVENT_SETTLEMENT_DATA_DIR` 指定持久化目录。公开部署时，在后端设置 `EVENT_SETTLEMENT_TOKEN`，并在 Koishi 的 `eventSettlementToken` 配置中填入相同的值。自定义群标题使用 Koishi 的 `eventSettlementGroupTitles`，以 `平台:原群组 ID` 为键，填入要显示的完整标题。未配置时显示「群名称（群号）」。

## 📦 数据支持

| 项目 | 传送门 |
| --- | --- |
| 数据支持 | [🔗bestdori](https://bestdori.com/) |
| 车牌数据 | [🔗bandoristation](https://bandoristation.com) |
