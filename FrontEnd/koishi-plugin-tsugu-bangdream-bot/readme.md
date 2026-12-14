


<h1 align="center">Tsugu BangDream Bot</h1>

<div align="center">

*✨ BanG Dream！少女乐团派对 多功能 BOT ✨*


[![](https://img.shields.io/npm/dt/koishi-plugin-tsugu-bangdream-bot?style=flat-square)](https://www.npmjs.com/package/koishi-plugin-tsugu-bangdream-bot)
[![](https://img.shields.io/npm/v/koishi-plugin-tsugu-bangdream-bot?logo=npm&style=flat-square)](https://www.npmjs.org/package/node-telegram-bot-api)
[![](https://img.shields.io/badge/📦%20data-bestdori-blue)](https://bestdori.com/) 
[![](https://img.shields.io/badge/📦%20data-bandoristation-yellowgreen)](https://bandoristation.com/) 
[![](https://img.shields.io/badge/💬%20chat-QQ%20Group-blue)](https://qm.qq.com/q/pMXaWVefzG)
[![](https://img.shields.io/badge/🤖%20bot-QQ%20Bot-pink)](https://qun.qq.com/qunpro/robot/qunshare?robot_uin=3889000770&robot_appid=102076262&biz_type=0)
</div>

---

<h2 align="center"> 🧩 前端插件 </h2>


### **[Koishi](https://koishi.chat/zh-CN/)**
> Koishi 是一个跨平台、可扩展、高性能的聊天机器人框架

本仓库根目录部分为 Koishi 前端插件, 插件基于 Koishi 内置指令系统开发, 原生支持跨平台使用.  
插件可以在 Koishi [插件市场](https://koishi.chat/zh-CN/market/)中安装.  

#### 实时档线与盯线

请同时更新 Tsugu 后端和插件。在 Koishi 配置中把 `backendUrl` 指向更新后的后端。插件启动后，在运行 Koishi 的机器打开 [本机管理首页](http://127.0.0.1:32224/)。`cutoffDashboardPort` 可修改端口，填 0 关闭首页。首页只监听本机回环地址。

1. 在首页填写 HHWX 的 Supabase 登录会话 `Access Token`，点击「保存并应用」。只填 JWT 可使用到显示的到期时间。`hhwx-chat` 聊天令牌和公开项目密钥不能代替登录凭据。
2. 如需自动或手动续期，同时填写同一会话的 `Refresh Token`。开启自动刷新后，插件会在有效期剩余约两分钟时续期。也可单独填写续期凭据，保存后点击「手动刷新 Token」。两项都留空会保留当前会话，填写任一项会替换整组凭据。
3. 「自动跟随国服当前活动」按活动起止时间切换频道。关闭后可以手选活动 ID，非当期活动仅供查看。心跳默认 20 秒，可设为 1 至 25 秒。首页分别显示频道订阅、心跳回应、快照和广播的时间。
4. 若需写入远程或反代后的档线缓存，请在后端设置 `CUTOFF_WRITE_TOKEN`，在 Koishi 的 `cutoffWriteToken` 填相同的自定义口令，建议使用 HTTPS。直连本机后端时可都留空。此口令和 HHWX 会话相互独立。

续期后插件会保存新的一对凭据。建议使用单独登录的会话，避免与浏览器同时轮换同一凭据。插件将凭据和设置保存在 Koishi 工作目录下的 `data/tsugu-cutoff/session.json`，该文件未加密，请限制访问权限。首页不返回原文。「清除凭据」只清除插件本地保存的登录凭据。不要把凭据发到聊天中。

| 指令 | 用法 |
| --- | --- |
| `盯线 1000 380w` | 主服务器当期 T1000 严格超过 3,800,000 pt 时提醒一次。也可写成 `3800k` 或 `3800000` |
| `监听档线 T1000 380w 国服` | 指定服务器，另一个别名是「档线监听」 |
| `取消盯线 1000 国服` | 取消在此会话设置的对应提醒 |
| `预热档线 1000` | 订阅档线缓存，别名包括「订阅档线」「缓存档线」「档线缓存」「添加预热」「添加订阅」 |
| `档线缓存状态` | 查看预热订阅列表和 ID |

同一用户、会话、服务器和档位重复设置会覆盖警告值。已超过阈值会立即提醒，群内会提及设置者。国服优先使用实时广播，无新数据或其他服务器每 300 秒查询一次后端。每 30 分钟同步活动日程，休活期间不能建立提醒。

盯线规则与车牌监听一样使用 Koishi 数据库，表名为 `cutoff_watch_rule`。请使用持久化的数据库驱动。插件启动时会清理过期规则，立即补查仍在进行的活动，按原机器人和会话发送提醒。发送成功、用户取消或活动结束时删除规则，发送失败则保留并重试。实时分数只在内存中缓存。

#### 好友私聊与群聊提醒

「监听车牌」和「盯线」都支持好友私聊。好友逐人收到纯文本，不会被 @。同一群聊内，同一车牌或同一档位更新命中多人时，机器人只发一条消息并 @ 所有命中的成员。个别会话发送失败不扣除该会话的提醒次数，也不影响其他会话。

群聊与私聊不能同时接收同一类提醒。系统通过平台和用户 ID 识别同一用户，车牌和盯线分别检查。

- 车牌可以在私聊中发送 `监听车牌 猪车`、`查看车牌监听`、`取消监听`、`继续监听`。群聊与好友私聊之间切换时，先发送 `取消监听`，再在目标会话发送 `继续监听` 或重新设置。两群之间仍可用 `转移监听`。
- 盯线切换前，请先在原会话取消仍有效的各个档位，例如 `取消盯线 1000 国服`，再在目标会话发送 `盯线 1000 380w 国服`。

#### HTTP Keep-Alive 连接池

在 Tsugu 插件配置的「HTTP Keep-Alive 连接池」中，可以调整 Tsugu 后端和远程数据库的连接复用。默认启用，每个后端地址最多 32 条并发连接、8 条空闲连接，空闲连接最多保留 50 秒。同时默认启用 `httpKeepWarm`（常驻热连接），在插件就绪后自动预热并在空闲期定期发送轻量 `HEAD /currentEvents` 保活请求，防止中转隧道或空闲超时断连；如不需要可在配置中单独关闭。

自建后端通过 `TSUGU_HTTP_KEEP_ALIVE_TIMEOUT_MS` 配置服务端空闲超时，默认 60000 毫秒。前端空闲保留时间应低于后端和中间代理的空闲超时。

#### BandoriStation 直连

在 Koishi 的 Tsugu 插件配置中打开「BandoriStation 直连」。在密钥字段 `bandoriStationWebSocketToken` 填写 BandoriStation 账号的登录访问 Token 即可上传车牌，留空时仅接收车牌。访问 Token 的获取方式见 [BandoriStation 登录接口](https://github.com/maborosh/BandoriStation/wiki/Server%E6%8E%A5%E5%8F%A3#%E7%99%BB%E9%99%86%E8%B4%A6%E5%8F%B7)。

「有车吗」会显示最近 150 秒内的车牌。车站的实时推送会匹配现有的「监听车牌」规则。监听去重时间可按房间号和描述分别调整，默认值为 0 秒和 60 秒。

直连尚未收到车牌列表或断线时，`ycm`（「有车吗」）会通过 BandoriStation 的 HTTP API 查询车牌。WebSocket 恢复送达车牌数据后，`ycm` 自动切回实时缓存。HTTP 查询失败时，仍会显示缓存中尚未过期的车牌和可用的 Tsugu 房间记录。

启用远程数据库时，请同时更新 Tsugu 后端，使房间记录继续写入远程数据库，并由前端负责车站上传。若此前使用 SmsForwardWeixin 把车站推送转发到同一个 Koishi 实例，切换后可停用这一路车站转发。

---

> 得益于前后端分离的设计, 除了官方的 Koishi 插件外, 社区还提供了其余主流平台的插件支持


### **[NoneBot](https://nonebot.dev/)** 
> NoneBot2 是一个现代、跨平台、可扩展的 Python 聊天机器人框架

[nonebot-plugin-tsugu-bangdream-bot](https://github.com/WindowsSov8forUs/nonebot-plugin-tsugu-bangdream-bot) 是由 WindowsSov8 维护的 NoneBot2 前端插件, 旨在于 NoneBot 上还原 koishi-plugin-tsugu-bangdream-bot 的行为.  
基于 [tsugu-api-python](https://github.com/WindowsSov8forUs/tsugu-api-python) 实现后端的连接, 基于 [NoneBot-Plugin-Alconna](https://github.com/nonebot/plugin-alconna) 和 [nonebot-plugin-userinfo](https://github.com/noneplugin/nonebot-plugin-userinfo) 实现跨平台支持.  
插件可以在 NoneBot [插件商店](https://nonebot.dev/store/plugins)中通过以下命令安装.  

```bash
nb plugin install nonebot-plugin-tsugu-bangdream-bot
```

---

### **[Entari](https://arclet.top/tutorial/entari/)**

> Entari 是 Arclet Project 下一个基于 Satori 协议的即时通信框架

[entari-plugin-tsugu](https://github.com/kumoSleeping/entari-plugin-tsugu) 是由 kumoSleeping 维护的 Entari 前端插件, 由 Python 编写,直接集成了 [tsugu-b3](https://github.com/kumoSleeping/tsugu-b3), 基于 [tsugu-api-python](https://github.com/WindowsSov8forUs/tsugu-api-python) 实现后端的连接, 基于 [Alconna](https://arclet.top/tutorial/alconna/v1.html) 的命令匹配系统.  
本插件同时为 `QQ官方机器人` 提供支持, 为适配平台限制与其造成的用户需求, 行为上与主分支版本[稍有差异](https://github.com/kumoSleeping/tsugu-b3/blob/main/README.md#-feat).  
插件可以通过 Python 包管理器安装
```bash
pip install entari-plugin-tsugu
```

---

<h2 align="center">🛠️ 后端部署</h2>

通常情况下, 如果您是分布式部署用户, Tsugu 后端**不是必须部署**的, 当您默认部署好前端插件时, 将会先使用**公共API**.  
即使选择自建后端, 但我们仍然**建议您使用在User服务部分使用公共API**, 这样可以让用户体验到任何`Tsugu`客户端一次绑定, 多处使用的便利性.  

Tsugu 后端位于本仓库的 `backend` 目录下.

```bash
git clone git@github.com:Yamamoto-2/tsugu-bangdream-bot.git
cd tsugu-bangdream-bot
cd backend
```
后端部署需要 [NodeJS](https://img.shields.io/badge/nodejs官网-18.16.0+-green?style=flat-square) 18+ 环境以及 `npm` 等包管理工具

> Tsugu 后端服务独立启动前需要进行 npm install 安装依赖项, 其中值得注意的是, 在安装过程中, **请保证您的终端可以正常拉取 Github Release 的资源**, 否则会导致 pre-build 的包无法安装, 此时npm 会选择**第二种方案: 编译安装**

>如果您选择让 npm 自动进行编译安装, 在部分环境下 skia-canvas 的编译耗时可能特别特别长, 如果您系统没有 **rust 与基础的 C/C++ 编译环境**, 也会直接安装失败.

安装依赖
```bash
npm install --verbose
```

启动后端
```bash

npm start
```
> 部署完成后会默认开在 3000 端口, 根据选择的前端插件的配置方式, 将后端地址指向您自部署的后端地址即可.

使用 PM2 进行管理
```bash
npm install -g pm2
pm2 start ecosystem.config.js
```

---

<h2 align="center">📚 文档</h2>

### 组队计算与组曲

已内置 [koishi-plugin-bangdream-teambuilder 0.0.3](https://www.npmjs.com/package/koishi-plugin-bangdream-teambuilder) 的十条指令。升级时请停用独立旧插件，避免同名命令执行两次。若要继续使用旧插件，可将本插件的 `teamBuilderEnabled` 设为 `false`。

用 `组队帮助` 查看步骤。除帮助和查询已上传的方案外，组队指令使用自己的绑定账号。默认选主服务器上的默认玩家，默认玩家在其他服时用本服第一个绑定。可加 `--server jp` 或 `-i 2` 临时切换到日服或「玩家状态列表」第 2 个账号，不影响默认设置。

#### 绑定玩家

发送 `绑定玩家` 或在未绑定时查询 `玩家状态`，即可选择游戏账号所在的服务器。国服、日服、国际服中，主服务器单独放在下排，其余两服放在上排。未设置主服务器或主服务器不在这三服时，国服放在下排。

也可以直接发送 `绑定玩家 cn`、`绑定玩家 jp` 或 `绑定玩家 en`。例如主服务器为国服时，发送 `绑定玩家 jp` 就能绑定日服账号，无需切换主服务器。

1. 等待机器人发来验证码。绑定指令后无需附上玩家 ID。
2. 在游戏中把个人签名或当前乐队编队名称改成验证码并保存。
3. 回到同一对话，只发送数字玩家 ID。验证通过后可用 `玩家状态列表` 查看绑定信息。

如果个人签名和编队名称都与验证码不匹配，点击「重新绑定」即可为刚才选择的服务器获取新验证码。

#### 选择计算模式

发送 `开始计算` 查看三个选项。也可以直接使用下表的指令，模式只对本次计算生效。

| 按钮 | 指令 | 作用 |
| --- | --- | --- |
| 自动模式 | `开始计算 auto` | 按组曲候选数量自动选择搜索方式。 |
| 快速模式 | `开始计算 fast` | 使用近似搜索，可能漏掉更高分的组合。卡池较小时不一定更快。 |
| 完整模式 | `开始计算 full` | 精确搜索，大卡池可能耗时较长。 |

例如 `开始计算 full 287`、`开始计算 fast -i 2 --text`。对邦和挑战的单曲最高分使用相同算法。旧版 `--solver auto/fast/exact` 继续有效。直接使用 `--text`、`--songs`、`--timing` 或 `-s` 且未指定模式时沿用自动模式。

#### QQ 快捷按钮

组队配置和计算成功后只返回原结果。`查卡`、`查曲`、`查活动`、`查角色` 不附加按钮。以下提示采用纯文字键盘，群内的组队计算和玩家绑定按钮仅限原请求者使用。

| 场景 | 快捷操作 |
| --- | --- |
| `绑定玩家`、`玩家状态`、`组队计算` 或 `开始计算` 提示选服 | 按游戏账号所在服务器选择绑定按钮。结榜图仅支持国服，单独提供「绑定国服账号」。 |
| 组队活动未设置、编号不存在或活动类型不支持 | 点击「设置组队计算的活动ID」，修改示例 `组队计算 332` 并发送。 |
| `开始计算` 或 `开始计算 287 -i 2` | 选择自动、快速或完整模式，保留指定的活动、服务器和绑定序号。 |
| `查表情 15` 同时匹配表情和活动 | 保留表情与语音，提供 `查活动表情 15` 和 `查活动卡牌 15`，后者查询活动卡池及奖励卡牌。 |
| `ycx`、`mycx`、`ycxsong`、`lsycx`、`mlsycx` 输入无效档位 | 显示最接近的支持档位，距离相同时选数字较小的档位。点击后按原服务器及查询条件重查。 |
| `gball 317` 查不到单曲歌榜 | 保留后端提示，点击「第 317 期歌榜」发送 `gball -e 317`。成功查到单曲或已指定 `-s` 时保持原查询。 |
| `gball -e 317` 或 `gb 100 -e 317` 匹配多首歌 | 按曲目顺序每行显示一个按钮，点击后补齐歌曲、活动、服务器及档位。选错歌曲时可重选，组曲可改查整组。 |
| `mycx`、`mycx 2026.9 cn` 或 `gb` 未填写档位 | 可以直接选择全部档位或前十。月榜暂缺数据时，可按提示改查全部档位或本月。 |
| `查组队 287 2`、`查组队 --plan 2` | 有多个方案时切换上一方案或下一方案。 |
| `控分` 有多页替代加成倍率 | 保留筛选条件和服务器，切换上一页或下一页。 |

群聊点击后在输入框填好指令，确认发送即可。私聊支持直接发送，设置活动 ID 时会先填入示例供编辑。需要机器人具备 [QQ 自定义按钮权限](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/trans/msg-btn.html)。发送失败会给出文字提示。`qqButtons` 默认 `all`，改成 `team` 只显示组队相关按钮，或用 `off` 关闭按钮。

档线建议和按活动查卡需要配套 Tsugu 后端。支持按钮的 QQ 查询可通过 `suggestTier: true` 获取可用档位，或通过 `suggestActions: true` 获取选曲、整组歌榜及月榜缺数据的提示。旧客户端和 legacy 端口沿用原有回复。

#### 配置卡池和选曲

| 群聊指令 | 操作 |
| --- | --- |
| `组队计算 287` | 选择活动并查看配置。省略 ID 则看已选活动，再缺省时用当前活动。卡池超过 60 张时用 `组队计算 -p 2` 翻页，计算使用整个卡池。 |
| `导入配置` | 将公开主乐队的卡牌、培养、角色加成及可见道具合并到卡池。换队再导入可累计卡牌。组曲需要三队，每队五名不同角色，同一张卡只能使用一次。 |
| `添加卡牌 2164 2165 2168` | 按 ID 添加或更新。默认技能 5、突破 4。也可用 `添加卡牌 -s 1 -b 0 蓝 ppp 4x 5x <2171` 批量筛选。 |
| `添加卡牌 2164 -l 45 --training 0 --illust 0 --episodes 10` | 指定等级、特训、插画和两段剧情。1 表示开启，0 表示关闭，`10` 表示只读第一段。等级 0 表示满级。 |
| `删除卡牌 2164 2165` | 按 ID 或筛选条件移除。`删除卡牌 all` 会清空卡池，保留选曲、道具和角色加成。 |
| `一键升级`、`重置等级` | 将区域道具与角色加成设为满级或清零，卡牌培养不变。 |
| `选择歌曲 801 ex` | 对邦、挑战直接输入歌曲 ID 或曲名和难度，例如 `选择歌曲 Amore ex`。保留旧写法 `选择歌曲 1 801 ex`。 |
| `选择歌曲 1 232 ex` | 组曲需要指定曲位。`13` 同时改第一、三首，`123` 和 `all` 修改全部。难度可填 EZ、NM、HD、EX、SP。`重置歌曲` 恢复歌榜曲。 |
| `开始计算 auto` | 返回最高分图片，包含推荐站位、技能触发顺序和概率。加 `--text` 获取文字版，加 `--timing` 开启击打优化，文字版会显示技能生效秒数。 |
| `开始计算 auto -e 287 -s 国服方案` | 权限等级 5 可保存图片方案及备注，其他用户仍可计算。临时选曲和文字版不保存。 |
| `查组队 287 2` | 查看活动 287 第 2 个已上传方案，默认第 1 个。 |

#### PT 配队与控分

以下指令默认使用已选曲目。临时计算可加 `--songs 20ex` 或 `--songs 232ex,86sp,669hd`，不会改动已保存选曲。`开始计算 --songs 20ex` 也可直接取得文字结果。任务、试炼及 5v5 活动需要同时指定活动 ID 和临时曲目。任务活动请加 `--support 282000` 指定实际支援队综合力。

- `组队PT 329 --songs 1ex` 按平均基础 PT 推荐队伍，默认自由演出，组曲自动使用三队。返回的 `--cards` 和 `--items` 可以复制给「队伍PT」。
- `队伍PT 329 --songs 1ex --cards 1,5,9,13,17 --items 1/cool/performance` 计算指定队伍，第 3 张为队长。组曲按顺序填三组，每组五张，用竖线分隔。自由演出与组曲可加 `--auto`。卡牌和道具须已拥有。
- 特殊演出可用 `--mode CP` 或 `--mode 对邦 --rank 1`。推荐队伍还支持 `--mode 5v5 --rank 2 --outcome 胜` 和 `--mode 协力 --mates 300000/130/7`。名次为 1–5。协力参数依次为队友综合力、队长加分百分比、技能秒数，四人不同时用竖线分隔四组参数。
- `组队控分 99575 100000 -e 329 --songs 20ex,128ex` 用所选卡池和谱面寻找补齐 425 PT 的 Auto 打法。也可写 `组队控分 425`。最多指定 16 张谱面，返回最多三种方案。原来的 `控分` 保留原有用法。

#### 组队服务配置

将 `backendUrl` 指向配置了 MongoDB 和独立 Rust 计算服务的 Tsugu 后端。旧设置 `calcBackendUrl` 可选，只覆盖 `/calcResult` 系列请求，需指向共享玩家库的 Tsugu 后端，不能直接填写 Rust 的 3100 端口。默认 `teamBuilderTimeoutMs` 为 660000 毫秒。启用 `RemoteDBSwitch` 时按远端绑定选择账号，读取失败会中止操作。

公开部署时建议在 Tsugu 设置 `TEAM_BUILDER_TOKEN`，在 Koishi 设置相同的 `teamBuilderToken`，并使用 HTTPS。仅设置 Koishi 权限不能阻止直接访问后端 API。Rust 服务的 `TEAM_SERVER_TOKEN` 只给 Tsugu 后端使用。

### 国服活动结榜图

以下指令仅限群聊使用。默认选择最近一期已收官的国服活动，各群独立保存成绩。普通登记在活动结束后 72 小时内开放。

- `结榜图 1006089441 1 1000000` 登记第 1 名和 1,000,000 PT。
- `结榜图 1 1000000` 使用通过「玩家默认ID」选定的国服主 ID 登记。自定义签名以纯数字开头时，可加 `--main` 明确使用主 ID。
- `结榜图 1006089441 100 500000 毎日が Holiday` 同时登记自定义签名，签名最多 120 个字符。
- `结榜图 1006089441 100 500000 --force` 覆盖该玩家在默认活动的成绩，仍须在登记期限内。
- `结榜图 1006089441 100 500000 --event 329 --force` 指定已收官的活动，可补录过期成绩。
- `结榜图 --refresh --event 329` 强制刷新本群指定期的玩家资料快照，可在 `--refresh` 前填写玩家 ID。省略时使用国服主 ID。
- `结榜图 1006089441 --remove` 移除该玩家在默认活动的成绩。可省略玩家 ID 使用国服主 ID，也可加 `--event 329` 移除往期记录。
- `查结榜图` 查看本群成绩图。可加 `--event 329` 查看往期，或加 `--group 123456789` 查看指定群组。跨平台可填写 `--group onebot:123456789`。两个选项可以组合使用。

公开部署后端时，在后端设置 `EVENT_SETTLEMENT_TOKEN`，并在 Koishi 插件的 `eventSettlementToken` 配置中填写相同的值。

在 Koishi 插件配置 `eventSettlementGroupTitles` 中，可按 `平台:原始群组ID` 设置完整群标题。未配置时显示「群名称（群号）」，取不到群名时显示「本群（群号）」。成绩按实际群组保存。

```yaml
eventSettlementGroupTitles:
  'qq:虚拟群组ID': '邦多利冲榜交流群（123456789）'
```

PT 榜按群和活动保存玩家资料快照，包括头像及特训状态、昵称、称号、游戏签名和玩家 ID 公开状态。查询优先使用快照，缺少快照或 ID 公开状态时会尝试补齐。玩家 ID 仅在资料标为公开时显示。登记时填写的自定义签名优先显示。

### 角色生日查询

`查角色` 不带参数时会查询主服务器当天生日的角色；主服务器当天没有时会查询日服。两边都没有角色生日时，会提示查询方式并显示当前日期前后最近的生日角色，距离相同时优先显示未来生日。

可用 `查角色 +`、`查角色 ++` 或 `查角色 +N` 查询后续生日日期组，也可用 `查角色 -`、`查角色 --` 或 `查角色 -N` 查询之前的生日日期组。同一生日日期有多名角色时会一起显示。`+0` 和 `-0` 查询今天生日；今天无人生日时返回最近的生日日期组。这里的偏移按生日日期组计算，不按日历天数计算。

生日可使用 `10.27`、`1027`、`721`、`7.21`、`7月21日` 或 `7月21` 等格式查询角色。查卡生日查询必须带点，例如 `查卡 10.27`、`查卡 03.07`、`查卡 3.7`、`查卡 3.07`、`查卡 03.7`，只返回当天生日角色的生日限定卡牌；纯数字仍按卡牌 ID 查询。不带参数的 `查卡` 仍查询主服务器最新已开始活动期间的卡池卡牌和活动奖励卡牌。

2 月 29 日生日只会在闰年对应日期出现。

### 卡牌与歌曲查询

- `查卡 5x绿萝` 等同于 `查卡 5x 绿 萝`，查询 Roselia 的绿属性五星卡牌。连写的条件使用查卡词典分词，整段昵称可以用双引号保留。
- `查曲 latest` 查询主服务器最新发布的曲目，`查曲 latest jp` 查询日服最新发布的曲目。
- `songdiff paspal lv25` 用查曲的筛选条件比较两个服的已发布曲目。默认范围从 ID 1 开始，上限为两服最新发布曲目 ID 中的较小者。比较国服时，默认跳过国服已排期但尚未上线的曲目。`songdiff all` 比较全部当前可用曲目。`-s` 指定源服，默认日服。`-d` 指定目标服，默认主服，主服为日服时默认国服。图中 `+` 表示目标服独有，`−` 表示源服独有。也可使用 `songsdiff`、`songdiffs`、`songsdiffs` 或 `musicdiff`。
- `ycxsong 10 789`、`ycxmusic 10 789` 或 `gb 10 789` 按开赛时间查找主服务器最近一期包含歌曲 789 的单曲歌榜活动。`gb 10 767 320 cn` 查询国服 320 号活动中歌曲 767 的 T10。可用 `gb 10 cn -e 320` 只指定活动，旧写法 `gb 10 320 cn -s 767` 仍可使用。
- `gb all`、`ycxsong all`、`gball`、`ycxsongall` 和 `ycxmusicall` 查询最近一期歌榜的实测档线与相对 T1 的占比。遇到多首歌曲时按提示选择一首。`gball 757 317 cn` 查询国服 317 号活动歌曲 757 的歌榜总览，`gball cn -e 317` 只指定活动。

### 前十活动分数变动

`查散点图 t10` 默认统计主服务器当前活动整个时段内第十名玩家可观测的分数变动。可以改用玩家 ID，或用 `查散点图 t3 300 日服` 指定活动和服务器。每个点取相邻两条记录的中间时刻，纵轴是这两条记录之间的分数增加量。可用 `-d 2` 查看活动第 2 天，或用 `-c 50` 查看最近 50 次变动。别名为 `散点图`、`分数图`、`查分数图`。

`查散点图 t10 15:00-17:00` 只绘制当天所选时段的散点，统计也使用这一时段内绘出的点。

`前十车速` 查询当前活动的即时车速。`前十车速 329 国服 11.20T15:00-17:00` 查询指定时段的前十车速，并列出该区间的总增分和每小时车速。`查岗` 查询总表时也可使用 `开始-结束`。

时间按所查询服务器的时区解释。也可继续用 `--from`、`--to`，只限制一端时只填对应选项。

- 只填时刻可用 `15`、`15:30`、`15：30` 或 `1530`。默认取服务器当天，另一端带日期时沿用另一端的日期。
- 日期支持 `2026-11-20`、`2026/11/20`、`2026.11.20` 和简写 `11/20`、`11.20`。省略年份时取服务器当年。只填日期时，`--from` 从当天零点起算，`--to` 统计到当天结束。
- 日期和时刻之间可用 `T`，也可用空格并把整段加引号。例如 `11.20T15:00-17:00` 和 `"11.20 15:00-17:00"`。跨天区间请分别写出两端日期。

---

- [后端 API](https://github.com/Yamamoto-2/tsugu-bangdream-bot/blob/master/docs/api.md)
- ...

---
