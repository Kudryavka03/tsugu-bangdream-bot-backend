# API

此 API 由 Yamamoto-2 在将 Tsugu 迁移至 Koishi 时建立，用于前后端分离。当前后端提供主端口和原版 Tsugu 兼容端口，两者使用本文所列路径。

## 接入地址

| 监听 | 环境变量 | 默认值 | 查询回复 |
|:--|:--|:--|:--|
| 主端口 | `BACKEND_PORT` | `30000`，`.env.example` 使用 `3000` | 通常为 MessagePack，部分接口直接返回 JSON |
| Legacy 兼容端口 | `TSUGU_LEGACY_HOST`、`TSUGU_LEGACY_PORT` | `0.0.0.0:3001` | JSON，图片和语音以 Base64 编码 |

POST 请求使用 JSON 请求体及 `Content-Type: application/json`。活动文章接口需要 `ARTICLE=true`。用户数据与车站接口需要 `LOCAL_DB=true` 和可用的 MongoDB，关闭时返回 HTTP `404` 与 `{"status":"fail","data":"错误: 服务器未启用数据库"}`。

## Legacy 兼容端口

同机运行的原版 Koishi 插件可将 `backendUrl` 设为 `http://127.0.0.1:3001`。如果还要使用本后端的用户数据和车站，可开启插件的 `RemoteDBSwitch`，并将 `RemoteDBUrl` 指向同一地址。远程客户端使用实际部署地址。`TSUGU_LEGACY_PORT` 必须在 `1` 至 `65535` 之间，且与 `BACKEND_PORT` 不同。

兼容端口提供下文全部接口，包括活动前十、月榜、实时档线和结榜图。接口自身的配置和鉴权要求仍然适用。Legacy 将 MessagePack 回复转换成[原版 JSON 列表](#响应对象)，保留已有的 JSON、回复顺序和路由产生的 HTTP 状态。查询提示通常是 HTTP `200` 的 `type: "string"` 条目。参数校验失败通常是 HTTP `400` 的 JSON 对象 `{"status":"failed","data":"参数错误","error":[...]}`。未找到路由时返回 HTTP `404` 与纯文本 `404 Not Found`。

### 原版请求字段兼容

兼容端口会对原版查询、用户、车站和活动文章路由的 POST 请求执行下列转换。扩展接口按各自表格接收字段，例如 `/topRateDetail` 的 `mainServer` 仍须是 JSON 数字。

| 路径或字段 | Legacy 支持的写法 |
|:--|:--|
| `mainServer`、`server`、`displayedServerList` 的各元素 | 可用数字 ID，也可用 `jp`、`en`、`tw`、`cn`、`kr` 或 `日服`、`国际服`、`台服`、`国服`、`韩服`。字符串会去除首尾空白，英文大小写均可。 |
| `eventId`、`gachaId` | `null` 按省略处理。 |
| `/getCardIllustration` | 整数 `cardId` 转换为字符串。 |
| `/songChart` | 整数 `songId` 转换为字符串。省略 `difficultyId` 时可传 `difficultyText`，例如 `"EX"`。 |
| `/roomList` | 房间内的 `player.id` 和 `player.mainServer` 可作为 `player.playerId` 和 `player.server` 的旧字段名。 |
| `/user/bindPlayerVerification` | `mainServer` 可作为 `server` 的旧字段名。省略 `bindingAction` 时，`bindType: true` 转为 `"bind"`，`false` 转为 `"unbind"`。 |

### Legacy 请求示例

下例使用原版字段查询谱面，响应是 JSON 图片列表。

```http
POST http://127.0.0.1:3001/songChart
Content-Type: application/json

{"displayedServerList":["cn","jp"],"songId":1,"difficultyText":"EX"}
```

下例查询前十车速总表。对于 `type: "base64"` 的条目，可用 `Buffer.from(item.string, 'base64')` 还原图片。

```http
POST http://127.0.0.1:3001/topRateDetail
Content-Type: application/json

{"mainServer":3,"mode":1}
```

## 活动日程与实时档线

以下三个接口在两个端口均返回 JSON。服务器编号使用整数，时间为 Unix 毫秒时间戳。

- `GET /currentEvents` 或 `POST /currentEvents` 无需参数，并发送 `Cache-Control: no-store`。成功时 `data` 为五个 `{ server, current, next }` 对象组成的数组。`current` 和 `next` 各为 `{ eventId, startAt, endAt }` 或 `null`。按 `startAt <= 当前时间 < endAt` 判断当期，下一期按开始时间选择。主数据尚未就绪返回 HTTP `503`。
- `POST /cutoffCache/latest` 接收 `{ "mainServer": 3, "eventId": 331, "tier": 1000 }`。成功时 `data` 为 `{ time, pt }` 或 `null`，不需要写入令牌。活动须在所选服务器有有效排期，且档位须为该服支持的档位。
- `POST /cutoffCache/append` 接收 `{ "mainServer": 3, "eventId": 331, "tier": 1000, "pt": 3800001, "time": 1797080400024 }`。请替换成正在举办的活动和实际采样值。后端配置 `CUTOFF_WRITE_TOKEN` 时，发送 `Authorization: Bearer <自定义写入口令>`。未配置时只允许直连本机回环接口。

写入要求 `startAt <= time <= 当前时间 < endAt`，`pt` 为正整数。无令牌时仅接受直连本机回环地址、本机 `Host` 及无代理转发头的请求。后端核对本地缓存与进程内最新采样后，按以下规则处理：

- 时间更新时，国服当期允许 PT 持平或增长，其他服要求 PT 增长。写入成功返回 `{"status":"success","data":{"appended":true}}`。
- 与末点的时间、PT 均相同，返回 `appended: false`，不重复写入，也不给缓存续期。
- 时间倒退、同时间不同分、PT 下降或非国服新采样同分，返回 HTTP `409`。活动、档位、时间或分数参数错误返回 HTTP `400`，写入未授权返回 HTTP `401`。

追加的点只保存在后端内存中，重启清空。

国服当期活动按档位启用临时缓存，不要求先订阅预热。首次成功追加或缓存过期后再次追加时，后端先保存推送，再后台拉取该档位的历史。按 Unix 分钟合并，同一分钟只留一个点，推送优先于上游，同分钟的新推送更新该点。活动结束或切换到下一期后不再使用该临时缓存。

国服当期档线查询（包括 `ycx` 和 `/cutoffCache/latest`）按以下顺序读取，命中即返回：

1. 临时缓存：最新采样距现在不足 3 分钟。
2. 手动预热缓存：已订阅该档位，且距上次成功刷新不足 5 分钟。
3. 上游数据源：前两层均不存在、已过期或不可用时才请求。

普通查询不会给任一层缓存续期。手动预热任务每 5 分钟直接向上游刷新，不会把临时推送写回预热缓存。

### 档线缓存预热

以下 POST 接口按端口返回[图文回复](#响应结构)，常规结果为单条文本。

| 路径 | JSON 字段与行为 |
|:--|:--|
| `/cutoffCache/add` | 必填 `mainServer` 和 `tier`。`tier` 接收整数或 `"T1000"` 一类字符串。可选 `eventId`。省略或传 `null` 时优先选择进行中活动，空档期选择最近的下一期。仅可添加进行中或未开场的活动，成功文本包含预热 ID。 |
| `/cutoffCache/del` | 必填字符串 `id`，传添加接口返回的预热 ID，例如 `"S3E331T1000D300"`。 |
| `/cutoffCache/status` | 无需字段，返回预热档线及缓存更新时间。 |
| `/cutoffCache/refresh` | 无需鉴权。可选 `eventId`（正整数），强制刷新后端国服档线、前十、歌榜（及未指定活动时的近期月榜）缓存，并清理临时与预热内存缓存；存在 15 秒手动冷却。 |

## 请求结构

`mainServer`、`server` 和 `displayedServerList` 使用 [ServerId](#serverid-服务器-id) 中的 JSON 数字。Legacy 对部分路径还接收[原版字段写法](#原版请求字段兼容)。

### Server 服务器

| 名称 | ID | 说明 |
|:----:|:-------:|:-----|
| JP | `0` | 日服 |
| EN | `1` | 国际服 |
| TW | `2` | 台服 |
| CN | `3` | 国服 |
| KR | `4` | 韩服（已停服） |

### ServerId 服务器 ID

`ServerId` 与上表的 [Server](#server-服务器) 使用相同编号。


对于请求中的 `fuzzySearchResult` (模糊搜索过滤器) 型字段与 `text` 字段，在 **[查询 API](#查询-api)** 中，该字段用于在查询时进行过滤。

`fuzzySearchResult` 字段的格式为 `{ [key: string]: (string | number)[]; }`, 其中 `key` 代表需要过滤的键， `(string | number)[]` 为需要过滤的值。如果值为`string`类型`Array`，需要全部小写。

`key`中，`_all`, `_relationStr` 与 `_number`为特殊键，其中`_all`中的值代表从所有键过滤。`_relationStr`中包括表示数值关系的值，比如`>100`,`1-99`，`_number`中为常用的数字类型值(目前只有卡牌加成数值) (因为指令在只有数字的时候，会直接查询数字对应的的ID的内容，所以数字值需要特殊考虑)。

目前有接口可以将 `text` 转换为 `fuzzySearchResult` **[模糊搜索过滤器](#模糊搜索过滤器)**

例如 `/searchCard` 的 `fuzzySearchResult` 可传 `{"characterId":[10],"_number":[100]}`，查询角色 ID 为 10（Tsugu）且技能加成为 100% 的卡。

例子: 在查曲时(`/searchSong`)  `fuzzySearchResult` 为 `{ _all: [ 'bird' ] }` 表示查询任何位置包括bird关键词的曲。

### Fever 技能参数

`/searchEvent`、`/searchSong`、`/songMeta` 可传 `feverSkill`，默认 `{"scoreUp":100,"duration":7}`。`scoreUp` 为非负百分比数值，`duration` 为秒数，支持 `3`、`3.5`、`4`、`4.5`、`5`、`5.5`、`5.6`、`5.7`、`6`、`6.2`、`6.4`、`6.5`、`6.8`、`7`、`7.2`、`7.5`、`8`。

## 响应结构

图文和语音查询返回有序对象列表。主端口通常以 `application/octet-stream` 传送 MessagePack，可用 `msgpackr.unpack` 解码。解码后按 `type` 处理各项。

| `type` | 其余字段 | 内容 |
|:--|:--|:--|
| `text` | `text` | 文本提示 |
| `image` | `mime`、`data` | `image/png`、`image/jpeg` 或 `image/gif`，`data` 为原始图片字节 |
| `audio` | `mime`、`data` | 活动奖励语音与表情角色语音或歌曲试听的 `mime` 为 `audio/mpeg`，`data` 为原始音频字节 |
| `file` | `mime`、`filename`、`data` | 歌曲文件下载的 `mime` 为 `audio/mpeg`，`filename` 为建议文件名（如 `531 - Ave Mujica.mp3`），`data` 为原始文件字节 |

主端口会尝试把能识别的查询错误、参数错误或内部错误绘为 HTTP `200` 的 MessagePack 图片。错误图与结果图使用同一结构。绘图失败时保留原回复。用户数据、车站、模糊搜索、活动日程、实时档线读写和组队工具各有单独的 JSON 或状态码约定，详见对应接口。`compress` 的默认值由对应接口决定，请在需要固定图片格式时显式传入布尔值。

### 响应对象

兼容端口的图文和语音回复均为 `application/json` 列表。明确标注为 JSON 列表的接口在主端口也使用此结构。

| 字段名 | 数据类型 | 可能的值 | 说明 |
|:------:|:-------:|:-------:|:-----|
| `type` | string | `string` / `base64` | 表示 `string` 字段的值的内容类型。 |
| `string` | string | - | `type` 为 `string` 时是文本。`type` 为 `base64` 时是图片或音频的 Base64 字符串，列表项不带 MIME。 |

## 查询 API

以下接口按[响应结构](#响应结构)返回图文或语音，个别接口的 JSON 数据结构在各自小节列出。

### 国服活动结榜图

`POST /eventSettlement` 登记、移除本群的国服 PT 结榜成绩，或刷新玩家资料快照。`POST /eventSettlement/query` 查询本群或其他群组的成绩图。若后端配置了 `EVENT_SETTLEMENT_TOKEN`，两个端口均须携带 `Authorization: Bearer <token>`，鉴权失败返回 HTTP `401` 和文本条目。主端口的条目以 MessagePack 编码，兼容端口以 JSON 编码。

| 字段 | 类型 | 说明 |
|:--|:--|:--|
| `groupId` | string | 两个接口均须传入。Koishi 使用 `平台:群组ID`，没有群组 ID 时使用 `平台:频道ID`。 |
| `targetGroupId` | string? | 查询接口可指定其他群组，使用 `平台:群组ID`。省略时查询 `groupId`，指定群组须有该期记录。 |
| `groupTitle` | string? | 查询图片上显示的完整群标题，最多 210 个字符。省略时按查询目标生成标题。 |
| `eventId` | number? | 指定已收官的活动，默认最近一期已收官的国服活动。登记时指定活动须同时传入 `force: true`。 |
| `playerId` | string | 登记、移除或刷新时必填的十进制玩家 ID。Koishi 会将省略的命令参数解析为绑定的国服主 ID。 |
| `ranking` | number | 登记时必填的正整数排名。 |
| `pt` | number | 登记时必填的非负整数 PT。 |
| `signature` | string? | 登记时可填写的自定义签名，最多 120 个字符。 |
| `force` | boolean? | 覆盖同一玩家的成绩。与 `eventId` 同时使用时，可以补录超过 72 小时的已收官活动。 |
| `remove` | boolean? | 设为 `true` 后按玩家 ID 移除成绩，可指定活动，移除不限时。 |
| `refresh` | boolean? | 设为 `true` 后从上游刷新对应玩家的资料快照，可指定已收官的活动。仅刷新已登记记录的资料。 |
| `compress` | boolean? | 查询时可启用图片压缩。 |

### 活动日历

`POST /eventCalendar` 返回月历图片。各字段均可选。

| 字段 | 类型与说明 |
|:--|:--|
| `mainServer`、`displayedServerList` | 可传单个服务器 ID 及服务器 ID 数组。优先使用 `mainServer`，其次使用数组第一项，最后使用默认主服。 |
| `year`、`month` | `year` 为 `2015`–`2100`。`month` 可用 `1`–`12`、`"2026-12"`、`"202612"`、`"本月"` 或 `"+1"` 等写法。省略时按所选服务器的当前月份查询。 |
| `eventId`、`eventQuery` | 可用整数活动 ID、活动编号文本或名称关键词定位活动的开场月份。同时传时 `eventId` 优先。按活动查询时省略 `year` 和 `month`。 |
| `useEasyBG`、`compress` | 布尔值，默认均为 `true`。 |

### 活动奖励语音

`POST /searchEventVoice` 必填数字 `mainServer`。可选 `text`（活动 ID、日期或日期范围、名称关键词、当期或上下期）或 `fuzzySearchResult`，两者同时有值时为参数冲突。未提供查询条件时按服务器活动排期选择。单个活动返回去重后的奖励语音。匹配多个活动时返回文本候选，最多列 15 个。

主端口按 `audio` 条目返回 `audio/mpeg` 字节。Legacy 把音频放在 `type: "base64"` 条目中，可按 MP3 解码。若活动尚未在请求服务器开场，语音资源可回退到日服。

### 查询表情

`POST /searchStamp` 查询游戏内表情原图、表情分类列表；若单个表情带有角色语音，会一并返回语音。

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `text` | string | - | 必填。支持表情 ID（如 `574`、`#10034`）、表情资源名（可省略 `stamp_` 前缀，如 `bilibili35`、`031010`、`001S01`）、角色/乐队/分组或语音/动图筛选（如 `香澄`、`MyGO`、`祥子`、`有语音`、`动态`、`静态`），也可在末尾或开头附带服务器名，或使用括号写法如 `bilibili35（国服）`。1–999 的纯数字优先按表情 ID 查询（若同时存在同编号活动会附加 `查活动表情 <ID>` 提示；若仅存在活动则自动返回活动奖励表情）。 |
| `mainServer` | [Server](#server-服务器)? | `3` | 可选，主服务器编号。 |
| `displayedServerList` | [Server](#server-服务器)\[\]? | `[3, 0]` | 可选，默认显示服务器列表。 |
| `server` | [Server](#server-服务器)? | - | 可选，显式指定查询的服务器；若与 `text` 中的服务器冲突则返回错误。 |
| `compress` | boolean? | `true` | 可选，表情列表图及错误页是否压缩（JPEG/PNG）；单个静态表情返回原始 PNG，动态表情返回转换后的 GIF。 |

主端口成功时返回 MessagePack 列表：单个表情时首项为表情图片（静态为 `image/png`，动态表情自动转为 `image/gif`），若该表情存在角色语音则追加 `audio`（`audio/mpeg`）；编号同时对应活动时还会包含 `text` 提示。匹配多个表情时返回按角色/分组排列的表情列表图（含语音的表情右上角带有喇叭标志，动态表情左上角带有 `GIF` 标志）。Legacy 兼容端口将各项转换为 `type: "string"` 或 `type: "base64"` 的 JSON 列表。

### 查询活动表情

`POST /searchEventStamp` 查询指定活动的全部奖励表情原图；若活动包含语音表情，会额外附带至多一条语音（首条可用语音）。

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `text` | string? | `""` | 可选。活动 ID（如 `310`）、`now` / `+1` / `-1` 等相对排期，或留空按服务器当前/下一期排期查询；可在末尾或开头附带服务器名，或使用括号写法。 |
| `mainServer` | [Server](#server-服务器)? | `3` | 可选，主服务器编号。 |
| `displayedServerList` | [Server](#server-服务器)\[\]? | `[3, 0]` | 可选，默认显示服务器列表。 |
| `server` | [Server](#server-服务器)? | - | 可选，显式指定查询的服务器；若与 `text` 中的服务器冲突则返回错误。 |
| `compress` | boolean? | `true` | 可选，供错误页渲染参考；奖励静态表情返回原始 PNG，动态表情返回 GIF。 |

主端口成功时返回 MessagePack 列表：包含该活动全部奖励表情图片（`image`，静态 `image/png`、动态 `image/gif`），若存在语音表情则末尾追加一条 `audio`（`audio/mpeg`）。Legacy 兼容端口将各项转换为 `type: "base64"` 的 JSON 列表。

### 基础信息纯文本查询（`查曲名` / `查活动名` / `查卡名` / `查角色名`）

以下四个 POST 接口复用对应图形查询的关键词解析与主服/显示服优先级：单结果返回精简后的基础文本信息（不附带图片、谱面物量或昵称/模糊搜索别名），多结果时直接调用项目内对应列表视图渲染并返回列表图片。

| 路径 | 对应指令 | 说明 |
|:--|:--|:--|
| `POST /searchSongName` | `查曲名` | 单曲返回曲名、乐队、类型、各难度等级（不含物量）、时长、BPM、作词/作曲/编曲与发布时间；多结果返回歌曲列表图。 |
| `POST /searchEventName` | `查活动名` | 单个活动返回活动名、类型、时间、加成属性、加成角色与奖励卡牌；支持 `now`/`+1`/`-1` 与日期范围；多结果返回活动列表图。 |
| `POST /searchCardName` | `查卡名` | 单张卡牌返回卡名、角色/乐队、稀有度、属性、类型、技能、满级综合力与发布时间；支持 `M.D` 生日查询与 `花前`；多结果返回卡牌列表图。 |
| `POST /searchCharacterName` | `查角色名` | 单个角色返回角色名、乐队、声优、位置、生日/星座、身高、学校与应援色（不包含游戏昵称与模糊搜索关键字）；多结果返回角色列表图。 |

请求体字段：`text`（string?）、`fuzzySearchResult`（FuzzySearchResult?，与 `text` 互斥）、`displayedServerList`（Server\[\]?）、`mainServer`（Server?）、`compress`（boolean?，默认 `true`）、`useEasyBG`（boolean?，仅 `/searchCardName`，默认 `true`）。单结果返回单个 `text` 条目，多结果返回 `image` 列表图。

### 歌曲音频与文件下载（`下载歌曲` / `听歌`）

`POST /songAudio` 根据歌曲 ID 或关键词/昵称获取歌曲完整 MP3 音频，支持以语音或文件两种模式返回。

| 字段名 | 数据类型 | 默认值 | 说明 |
|:--|:--:|:--:|:--|
| `text` | string? | `""` | 歌曲 ID、曲名、昵称/模糊搜索条件或 `latest [server]`；留空按主服当前活动相关歌曲解析。 |
| `fuzzySearchResult` | FuzzySearchResult? | - | 与 `text` 互斥。 |
| `displayedServerList` | [Server](#server-服务器)\[\]? | `[3, 0]` | 服务器优先级列表。 |
| `mainServer` | [Server](#server-服务器)? | `3` | 主服务器。 |
| `mode` | `"audio" \| "file"`? | `"audio"` | `"audio"`（`听歌` / `听歌曲`）返回 `type: "audio"` 语音；`"file"`（`下载歌曲`）返回 `type: "file"` MP3 文件及 `filename`。 |
| `compress` | boolean? | `true` | 多结果列表图压缩开关。 |

若匹配到多首歌曲，返回 `[...歌曲列表图, 提示文本]`（先图后文），提示使用精准歌曲 ID 查询。Legacy 兼容端口将 `audio` 与 `file` 转换为 `type: "base64"` 条目。

### 查询团队 festival 活动舞台数据

查询指定服务器的团队 festival 活动舞台数据，仅当指定活动为团队 festival 活动时可以获取到数据。

终结点: `POST /eventStage`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `mainServer` | [Server](#server-服务器) | - | 用户所在的服务器。 |
| `eventId` | number? | 按活动排期 | 指定活动 ID。省略时按 `date` 或当前时间选择活动。 |
| `date` | number? | 当前日期 | Unix 毫秒时间戳。传入时按后端当地日期筛选当天场次。 |
| `index` | number? | `1` | 兼容旧请求的场次字段。当前版本使用日期筛选场次，Legacy 显示整期时需省略此字段。 |
| `meta` | boolean? | `false` | 是否携带歌曲分数信息。 |
| `compress` | boolean? | `true` | 是否压缩图片。 |

Legacy 请求同时省略 `index` 和 `date` 时返回整期试炼。主端口未指定 `date` 时优先显示正在进行的试炼，否则按当天筛选。

#### 响应结构

按端口返回[图文回复](#响应结构)。

### 模拟抽卡

模拟指定卡池的抽卡结果。

终结点: `POST /gachaSimulate`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `mainServer` | [Server](#server-服务器) | - | 抽卡模拟使用的服务器，同一卡池在不同服务器的表现可能不同。 |
| `times` | number? | `10` | 模拟抽卡次数，最多 `10000`。 |
| `compress` | boolean? | `true` | 是否压缩图片。 |
| `gachaId` | number? | 当前开放卡池 | 指定卡池 ID。省略时选择该服正在开放的首个非生日卡池。 |

#### 响应结构

按端口返回[图文回复](#响应结构)。

### 获取卡面图片

获取卡面图片。可用「花前」或「花后」指定特训前后。关键词匹配多张卡牌时返回候选列表。

终结点: `POST /getCardIllustration`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `cardId` | string | - | 卡牌 ID 字符串或搜索关键词。Legacy 也接收整数 ID。 |

#### 响应结构

按端口返回[图文回复](#响应结构)。

### 查询历史预测线

查询与指定活动相关的指定档位的历史预测线。

终结点: `POST /cutoffListOfRecentEvent`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `mainServer` | [Server](#server-服务器) | - | 要查询的指定服务器。 |
| `tier` | number | - | 要查询的档位排名。若传入不存在的档位会出现错误。 |
| `eventId` | number? | 按活动排期 | 指定活动 ID。省略或传 `0` 时按所选服务器的活动排期查询。 |
| `compress` | boolean? | `true` | 是否压缩图片。 |

#### 响应结构

按端口返回[图文回复](#响应结构)。

### 绘制房间列表图片

传入获取到的房间列表信息，获取绘制后的图片，或当没有房间时返回的信息。

终结点: `POST /roomList`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `roomList` | [Room](#room-房间信息)[] | - | 获取到的房间信息列表。 |
| `compress` | boolean? | `true` | 是否压缩图片。 |

#### 响应结构

按端口返回[图文回复](#响应结构)。

### 查询卡牌信息

查询指定卡牌的信息，或查询符合条件的卡牌列表。不传查询条件时，查询用户主服务器最新活动期间的卡池卡牌和活动奖励卡牌。多张卡牌合并为列表，只有一张时返回卡牌详情。显式查询单个卡牌 ID 时仍返回卡牌详情。

`text` 支持 `"10.27"` 一类的月日，查询当天生日角色的生日限定卡牌。纯数字仍按卡牌 ID 查询。筛选词中可加「花前」查看特训前卡面。

查卡和查曲的默认活动是主服务器最近已开场的一期，活动空档期仍使用这一期。

终结点: `POST /searchCard`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `displayedServerList` | [Server](#server-服务器)[] | - | 默认服务器列表，将会按顺序查询第一个有效的服务器。 |
| `mainServer` | [Server](#server-服务器)? | 首个显示服务器 | 用户主服务器，用于确定最新活动。 |
| `text` | string? | `""` | 查询文本。为空且未提供过滤器时查询最近已开场活动的卡牌。 |
| `fuzzySearchResult` | FuzzySearchResult | - | 将要查询的查询模糊搜索过滤器。 |
| `useEasyBG` | boolean | - | 是否使用简易背景。 `false` 即为不使用简易背景，此时后端图片生成耗时可能会大幅增加。 |
| `compress` | boolean? | `true` | 是否压缩图片。 |

#### 响应结构

按端口返回[图文回复](#响应结构)。

### 查询角色信息

按角色 ID、关键词或生日查询。生日可写作 `"10.27"`、`"1027"` 或 `"7月21日"`。纯数字优先匹配实际存在的角色 ID。`"+"` 和 `"-"` 分别查询下一个和上一个生日，也可用 `"+2"`、`"-2"` 等偏移量。

终结点: `POST /searchCharacter`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `displayedServerList` | [Server](#server-服务器)[] | - | 默认服务器列表，将会按顺序查询第一个有效的服务器。 |
| `mainServer` | [Server](#server-服务器)? | 首个显示服务器或默认主服 | 确定生日查询使用的服务器时区。 |
| `text` | string? | 空 | 查询文本。两种查询条件都省略时先查主服今天，再查日服今天，均无生日时显示最近的生日。 |
| `fuzzySearchResult` | FuzzySearchResult? | - | 模糊搜索过滤器。与非空 `text` 互斥。 |
| `compress` | boolean? | `true` | 是否压缩图片。 |

#### 响应结构

按端口返回[图文回复](#响应结构)。

### 查询活动信息

查询指定活动的信息，或查询符合条件的活动列表。不传查询条件时，返回主服务器进行中的活动，空档期按排期查询下一期。比较条件中可用 `now`、`n`、`现在` 代表最近已开场的活动 ID，例如 `>now`、`<n`、`=现在`。单独的 `>`、`<`、`=` 也以该活动为基准。

占位符可以与其他关键词组合。例如用户主服务器为国服、当前活动 ID 为 325 时，`查活动 >now 蝶` 等同于 `查活动 >325 蝶`，查询活动 ID 大于 325 的 Morfonica 加成活动。

`+N`、`-N` 按主服务器的活动排期前后移动，`N` 为非负整数。进行中以当期为基准，空档期以默认查询的下一期为基准。`+0`、`-0` 查询最近已开场的活动。未带符号的数字表示具体活动 ID。国服未公布后续排期时，可参考日服排期。正偏移没有可用结果时，尝试返回日服最新已开场活动。

快捷词 `next`、`down`、`d`、`下`、`后` 等价于 `+1`。`prev`、`up`、`p`、`上`、`前` 等价于 `-1`。`latest`、`l`、`最新` 查询主服最近已开场的活动。命中实际活动名称的关键词仍可用于找活动。

传活动 ID 或单独传 `now`、`n`、`现在` 时返回一项活动详情。比较条件及日期范围匹配多项时返回活动列表，匹配单项时返回详情。日期可写作 `"2026.12.01"` 或 `"2026.12.01-2026.12.31"`。

比较条件也支持 `<=` 和 `>=`。列表中的活动名称和奖励表情优先使用主服务器数据。

终结点: `POST /searchEvent`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `displayedServerList` | [Server](#server-服务器)[] | - | 默认服务器列表，将会按顺序查询第一个有效的服务器。 |
| `mainServer` | [Server](#server-服务器)? | 首个显示服务器 | 用户主服务器，用于确定当前活动及列表的活动名称。 |
| `text` | string? | `""` | 查询文本。为空且未提供过滤器时按所选服务器的活动排期查询。 |
| `fuzzySearchResult` | FuzzySearchResult | - | 将要查询的查询模糊搜索过滤器。 |
| `feverSkill` | object? | `{"scoreUp":100,"duration":7}` | [Fever 技能参数](#fever-技能参数)。 |
| `useEasyBG` | boolean | - | 是否使用简易背景。 `false` 即为不使用简易背景，此时后端图片生成耗时可能会大幅增加。 |
| `compress` | boolean? | `true` | 是否压缩图片。 |

#### 响应结构

按端口返回[图文回复](#响应结构)。

### 查询卡池信息

查询指定卡池的信息。

终结点: `POST /searchGacha`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `displayedServerList` | [Server](#server-服务器)[] | - | 默认服务器列表，将会按顺序查询第一个有效的服务器。 |
| `gachaId` | number | - | 查询的卡池 ID 。 |
| `useEasyBG` | boolean | - | 是否使用简易背景。 `false` 即为不使用简易背景，此时后端图片生成耗时可能会大幅增加。 |
| `compress` | boolean? | `true` | 是否压缩图片。 |

#### 响应结构

按端口返回[图文回复](#响应结构)。

### 查询玩家状态

查询指定服务器的指定玩家的状态图片。仅能查询到已公开的信息。

终结点: `POST /searchPlayer`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `playerId` | number 或 string | - | 游戏内玩家 ID。也可传 `"t1"` 至 `"t10"` 或 `"tier1"` 至 `"tier10"`，按该服最近已开场活动的最新完整前十榜单选人。 |
| `mainServer` | [Server](#server-服务器) | - | 用户所在的服务器。 |
| `useEasyBG` | boolean | - | 是否使用简易背景。 `false` 即为不使用简易背景，此时后端图片生成耗时可能会大幅增加。 |
| `compress` | boolean? | `true` | 是否压缩图片。 |

#### 响应结构

按端口返回[图文回复](#响应结构)。

### 查询歌曲信息

查询指定歌曲的信息，或查询符合条件的歌曲列表。不传查询条件时，查询主服务器最近已开场活动的歌榜歌曲。没有歌榜歌曲时，查询该服相关歌曲。多首歌曲返回列表，只有一首时返回歌曲详情。显式查询单个歌曲 ID 时仍返回歌曲详情。

`text: "latest"` 查询主服务器最新发布的歌曲。也可以直接在 `latest` 后加服务器别名，例如 `"latest jp"`。

等级前缀不区分大小写，`lv28`、`Lv.28`、`Lv 28`、`Lv. 28` 等价。物量可写成 `note560` 或 `note 560`。同时指定等级、难度和物量时，须由同一张谱面满足这些条件；单独输入 `28` 仍查歌曲 ID。

物量条件支持整数加法，可直接将成绩中的 PERFECT、GREAT、GOOD、BAD、MISS 数量相加，数量为 0 的项可以省略。例如 PERFECT 1018、GREAT 81、GOOD 20、BAD 0、MISS 101 时，`查曲 note1018+81+20+101` 与 `查曲 note1220` 等价。`note` 条件还可与乐队、等级等其他筛选条件组合使用。

前端提供仅按物量查询的 `物量查曲` 指令，无需添加 `note` 前缀。例如 `物量查曲 1220` 和 `物量查曲 1018 + 81 + 20 + 101` 都以 `text: "note1220"` 调用此接口，同时传递用户的 `mainServer`、`displayedServerList` 和压缩设置。该指令只接受非负整数与 `+`，各项及总数须为安全整数（不超过 `9007199254740991`）。

终结点: `POST /searchSong`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `displayedServerList` | [Server](#server-服务器)[] | - | 默认服务器列表，将会按顺序查询第一个有效的服务器。 |
| `mainServer` | [Server](#server-服务器)? | 首个显示服务器 | 用户主服务器，用于确定最新活动和该服歌曲。 |
| `text` | string? | `""` | 查询文本。为空且未提供过滤器时查询最近已开场活动的相关歌曲。 |
| `fuzzySearchResult` | FuzzySearchResult | - | 将要查询的查询模糊搜索过滤器。 |
| `feverSkill` | object? | `{"scoreUp":100,"duration":7}` | [Fever 技能参数](#fever-技能参数)。 |
| `compress` | boolean? | `true` | 是否压缩图片。 |

#### 响应结构

按端口返回[图文回复](#响应结构)。

### 获取歌曲谱面

获取指定歌曲的谱面图片。

终结点: `POST /songChart`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `displayedServerList` | [Server](#server-服务器)[] | - | 默认服务器列表，将会按顺序查询第一个有效的服务器。 |
| `songId` | string | - | 歌曲 ID 字符串或搜索关键词。关键词匹配多首歌时返回候选列表。Legacy 也接收整数 ID。 |
| `difficultyId` | number? | `3` | 指定谱面难度 ID 。 |
| `compress` | boolean? | - | 用于候选列表的图片压缩。谱面本身使用预览服务的编码。 |
| `mirror` | boolean? | `false` | 是否生成镜像谱面。为 `true` 时响应将附带提示文本「当前谱面为镜像谱面」。 |

#### 响应结构

按端口返回[图文回复](#响应结构)。当生成镜像谱面时，会在谱面图片前包含提示文本「当前谱面为镜像谱面」。

### 随机歌曲

`POST /songRandom` 必填 `mainServer`，可选 `text`（筛选关键词）和布尔值 `compress`。省略 `text` 时从曲库抽取。接口也接收可选的 `fuzzySearchResult` 和 `useEasyBG`，目前筛选只使用 `text`，并固定使用简易背景。同时提供 `text` 和 `fuzzySearchResult` 会触发参数冲突。

### 服务器曲库差异

`POST /songDiff` 比较哪些歌曲仅在其中一个服务器可用。所有字段均可选。

| 字段 | 类型与说明 |
|:--|:--|
| `mainServer` | 服务器编号，用于确定默认对比目标。 |
| `sourceServer`、`destinationServer` | 服务器名或别名字符串。来源默认日服，目标默认主服。主服为日服时，目标默认国服。 |
| `text` | 歌曲 ID、筛选关键词或 `"all"`。默认仅比较双方最新已发布歌曲 ID 中较小者以内的曲目。`"all"` 扩展到全部编号。 |
| `compress` | 是否压缩图片。 |

### 查询歌曲分数表

默认返回 `mainServer` 的有 Fever 和无 Fever 两份榜单。在 `searchCondition` 中加入 `无Fever` 或 `无 Fever` 可单独查询无 Fever 榜，也可配合名次使用，如 `无Fever #50-100`。只指定名次时默认查询有 Fever 榜。

用 `#100` 查单个名次，用 `#50-#100` 或 `#50-100` 查包含首尾的名次区间。原始出分相同的谱面并列（如第 1、2、2、4 名）。

终结点: `POST /songMeta`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `displayedServerList` | [Server](#server-服务器)[] | - | 必填的显示服务器列表。分数表使用 `mainServer` 查询。 |
| `mainServer` | [Server](#server-服务器) | - | 要查询的主服务器。 |
| `searchCondition` | string? | 空 | 可组合榜单、名次、乐队、等级、难度等筛选词，如 `无 Fever #50-#100 ag lv26 ex 效率`。筛选保留所选榜单的全服出分名次，「效率」仅改变显示顺序。 |
| `feverSkill` | object? | `{"scoreUp":100,"duration":7}` | [Fever 技能参数](#fever-技能参数)仅影响有 Fever 榜。无 Fever 榜固定使用 +100% 7 秒。 |
| `compress` | boolean? | `true` | 是否压缩图片。 |

#### 响应结构

按端口返回[图文回复](#响应结构)。

### 查询指定档位预测线

查询指定活动的指定档位预测线。`tier: 10` 返回活动 PT 前十图，此模式忽略 `compare`。

终结点: `POST /cutoffDetail`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `mainServer` | [Server](#server-服务器) | - | 要查询的指定服务器。 |
| `tier` | number | - | 要查询的档位排名。若传入不存在的档位会出现错误。 |
| `eventId` | number? | 按活动排期 | 指定活动 ID。省略或传 `0` 时按所选服务器的活动排期查询。 |
| `compare` | string? | - | 对比档线，如 `"305"` 或 `"305t1000 308"`。只给活动 ID 时沿用 `tier`，总计最多 5 条含原档。 |
| `compress` | boolean? | `true` | 是否压缩图片。 |
| `memorial` | boolean? | `false` | 仅用于 `tier: 10`。生成前十纪念图，曲线只保留榜单前十，省略底部提示和玩家平均分，使用无损 PNG。 |
| `latestPlayerData` | boolean? | `false` | 仅用于本期活动的 `tier: 10`。通过玩家资料 API 查询最新资料。HHWX 每 10 秒最多查询两次，触发限流时改向 Bestdori 查询。活动间隔期间，本期指最近一期已收官的活动。 |

#### 响应结构

按端口返回[图文回复](#响应结构)。

### 查询全档位预测线

查询指定活动的全档位预测线。

终结点: `POST /cutoffAll`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `mainServer` | [Server](#server-服务器) | - | 要查询的指定服务器。 |
| `eventId` | number? | 按活动排期 | 指定活动 ID。省略或传 `0` 时按所选服务器的活动排期查询。 |
| `compress` | boolean? | `true` | 是否压缩图片。 |

#### 响应结构

按端口返回[图文回复](#响应结构)。

### 查询歌榜档线

`tier` 传入 `"all"` 时，返回该歌曲从 T1 到 T2000 的常用档位分数、预测及相对 T1 的占比。活动有多首可单独查询的歌曲时，需提供 `songId`。省略时返回曲目列表与查询示例。组曲按整组统计，请省略 `songId`。

终结点 `POST /cutoffSong`

| 字段名 | 数据类型 | 说明 |
|:------:|:-------:|:-----|
| `mainServer` | [Server](#server-服务器) | 要查询的服务器。 |
| `tier` | number 或 `"all"` | 指定档位或查询歌榜总览。 |
| `eventId` | number? | 指定活动 ID。省略时查找所选服务器最近一期符合条件的歌榜活动。 |
| `songId` | number? | 指定歌曲 ID。 |
| `compress` | boolean? | 是否在后端压缩图片，默认 `false`。 |

按端口返回[图文回复](#响应结构)。

`POST /songTop10` 使用同样的 `mainServer`、`eventId`、`songId`、`compress` 参数，固定查询 `tier: 10`。

### 活动前十查询

使用 `POST /topRateDetail`，请求头为 `Content-Type: application/json`。主端口由 `BACKEND_PORT` 配置（`.env.example` 使用 `3000`，未配置时为 `30000`），兼容端口由 `TSUGU_LEGACY_PORT` 配置（默认 `3001`）。两个端口使用相同的请求参数。

| 查询 | `mode` | 选人方式 |
|:--|:--|:--|
| [分速表](#分速表) | `5` | 整个前十榜单 |
| [前十车速](#前十车速) | `1` | 整个前十榜单，对应单独发送「查岗」或使用「前十车速」命令 |
| [单人查岗](#单人查岗) | `0`（默认） | `playerId` 或 `tier` |
| [单人分数变动与散点图](#单人分数变动与散点图) | `2`、`4` | `playerId` 或 `tier` |
| [单人查睡眠](#单人查睡眠) | `3` | `playerId` 或 `tier`，对应活动 Bot 命令「查停摆」/「查睡眠」 |

#### 通用参数

| 字段 | 类型 | 说明 |
|:--|:--|:--|
| `mainServer` | 整数，必填 | `0` 日服、`1` 国际服、`2` 台服、`3` 国服、`4` 韩服（已停服）。使用 JSON 数字。选定活动在该服没有排期时，模式 `0` 至 `4` 可能改查其他有排期的服务器。 |
| `mode` | 整数，可选 | 按上表选择查询，省略时为 `0`。 |
| `eventId` | 正整数，可选 | 指定活动 ID。省略或传 `0` 时使用下方各模式的默认活动。 |
| `compress` | 布尔值，可选 | 默认 `true`，通常输出 JPEG。传 `false` 时输出 PNG。主端口在图片项的 `mime` 字段中标注格式。 |
| `from`、`to` | 非负整数，可选 | Unix 毫秒时间戳，用于分速表、前十车速和散点图。两个字段均可独立省略，同时提供时须 `from < to`。 |
| `playerId` | 正整数，单人查询按需填写 | 游戏内玩家 UID。除散点图外，查询对象须在所选活动的最新前十榜单中，已结束活动使用最后一份榜单。 |
| `tier` | `1`–`10` 的整数，单人查询按需填写 | 取同一榜单中对应排名的玩家。单人查询提供 `playerId` 或 `tier` 之一，同时提供时两者须匹配同一名玩家。 |

**默认活动**

- 分速表、带起止参数的前十车速和散点图选择该服最近一次已开场的活动，即使该活动已结束。
- 即时前十车速、单人查岗、分数变动和查睡眠从开场前 24 小时起将活动纳入候选，直到活动结束。没有候选时使用最近结束的活动。

#### 分速表

`mode: 5` 按分钟显示时段末前十玩家的 PT 变化。`0` 表示分数未变，`---` 表示缺少记录，括号内的变化值跨越了采样缺口。

同时提供 `from` 和 `to` 时最多查 1 小时。只传 `from` 时从该时间向后查最多 1 小时，只传 `to` 时向前查最多 1 小时。省略两者时查截至当前时间或活动结束时的最近 1 小时。后端会按活动及当前时间裁剪区间。

以下查询国服活动 329 在 2026 年 11 月 21 日 15:00 至 16:00（UTC+8）的分速表。

```json
{"mainServer": 3, "mode": 5, "eventId": 329, "from": 1795244400000, "to": 1795248000000}
```

#### 前十车速

`mode: 1` 单独查询前十车速。省略 `playerId` 和 `tier` 即可。

- 省略 `from`、`to` 时，以最新榜单记录为终点，计算最近一小时内的增分、速度排名、变动次数和次均 PT 等。
- 提供任一时间边界时，统计指定时段。采样区间包含 `from`，在显式传入的 `to` 之前截止。省略的一端使用活动开始或结束时间。至少需要两个榜单采样时刻。结果采用时段末的前十排名，每小时 PT 根据首末采样的实际间隔折算。

```json
{"mainServer": 3, "mode": 1}
```

以下查询国服活动 329 在同日 15:00 至 17:00（UTC+8）的前十车速。

```json
{"mainServer": 3, "mode": 1, "eventId": 329, "from": 1795244400000, "to": 1795251600000}
```

#### 单人查岗

`mode: 0` 返回单名玩家的分数变动明细和统计。默认统计最近 1、3、12、24 小时。指定 `day` 后统计该活动日。此模式保留旧版特殊值 `playerId: 0`、`1`、`3`、`4` 和 `tier: 0`。查单人时请使用实际玩家 UID 或第 `1` 至 `10` 名的排名。

| 字段 | 类型 | 说明 |
|:--|:--|:--|
| `count` | 正整数，可选 | 明细最多显示多少次分数变动，默认 `20`，上限 `400`。 |
| `day` | 正整数，可选 | 活动第几天。第 1 天从开场到服务器时间次日 04:00，此后每天以 04:00 为界。 |
| `limit` | 字符串或对象，可选 | 按单次 PT 变动筛选。字符串支持 `">5000"`、`">=5000"`、`"<8000"`、`"<=8000"`、`"5000-8000"`，区间两端均包含。对象可传 `min`、`max`，以及决定是否包含对应边界的布尔字段 `minInclusive`、`maxInclusive`，默认不包含。 |

```json
{"mainServer": 3, "mode": 0, "eventId": 329, "tier": 10, "count": 20, "day": 2, "limit": ">=5000"}
```

#### 单人查睡眠

`mode: 3` 返回单名玩家整场活动所有符合条件的停摆/睡眠起止时间、持续时间、合计睡眠时间、平均每天睡眠时间以及积分曲线。停摆根据榜单采样中分数持续不变的时段推断，停摆阈值默认 `25` 分钟，可通过 `sleepMinutes` 自定义（整数，单位分钟，范围 `1`–`10080`）。至少需要三个有效榜单采样时刻。请求中只需选人和填写所需的通用参数及可选的 `sleepMinutes`。

```json
{"mainServer": 3, "mode": 3, "eventId": 329, "tier": 10, "sleepMinutes": 30}
```

#### 单人分数变动与散点图

| `mode` | 字段与结果 |
|:--|:--|
| `2` | 查变动。以 `playerId` 或 `tier` 选人，返回最近最多 100 段分数变动的区间、次数、总分、均分和积分曲线。 |
| `4` | 查分数散点图。`playerId` 可选在该活动有过前十记录的玩家，`tier` 按最新榜单排名取人。同时传入时以 `tier` 为准。支持 `count`、`day`、`limit`、`from`、`to` 筛选，省略筛选时使用整个活动时段。`count` 为正整数，省略时无条数限制。散点表示相邻采样间的分数变化，时间取两次采样的中点。 |

#### 响应与解码

**主端口**

HTTP `200` 的响应体是 `application/octet-stream`。用 MessagePack 解码后得到一个数组，图片的 `data` 为二进制字节。

| `type` | 其余字段 | 内容 |
|:--|:--|:--|
| `image` | `mime`、`data` | 查询成功时返回一张结果图。识别出的请求或查询错误也可能返回一张错误提示图。两种图片使用相同的响应结构。 |
| `text` | `text` | 文本提示，例如错误提示图渲染失败时保留的查询提示。 |

参数校验失败或后端异常也会尝试返回 HTTP `200` 的错误提示图。若绘制失败，则保留原始 HTTP 状态码和下述 JSON 错误结构。

**兼容端口**

HTTP `200` 返回 `application/json` 的 [Response](#响应对象) 列表。结果图使用 `{ "type": "base64", "string": "<Base64 图片>" }`，查询提示使用 `{ "type": "string", "string": "<文本>" }`。参数校验失败直接返回 HTTP `400` JSON（`status: "failed"`、`data: "参数错误"`、`error` 校验明细），后端异常直接返回 HTTP `500` JSON（`status: "failed"`、`data: "内部错误"`）。

**Node.js 示例**

在仓库根目录运行以下代码，可解码并保存主端口返回的前十车速图片。按部署配置填写端口。

```js
const { writeFile } = require('node:fs/promises')
const { unpack } = require('msgpackr')

async function main() {
  const port = process.env.BACKEND_PORT || 30000
  const response = await fetch(`http://127.0.0.1:${port}/topRateDetail`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mainServer: 3, mode: 1 }),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status} ${await response.text()}`)

  for (const item of unpack(Buffer.from(await response.arrayBuffer()))) {
    if (item.type === 'text') console.log(item.text)
    if (item.type === 'image') {
      const extension = item.mime === 'image/png' ? 'png' : 'jpg'
      await writeFile(`top-rate.${extension}`, item.data)
    }
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
```

## 月榜 API

### 查询月榜目录

`POST /searchMonthlyRanking` 必填 `displayedServerList`（服务器编号数组）和 `useEasyBG`（布尔值）。从 `text` 与 `fuzzySearchResult` 中提供一个查询条件，冲突或缺少条件时产生 `422` 参数错误。`text` 支持月榜 ID、月份（如 `"2026.09"`）、`"当前月榜"`、ID 或日期区间和关键词。`compress` 可选。

### 月榜档线和前十

以下接口均为 POST，必填数字 `mainServer`（`0` 至 `3`），可选布尔值 `compress`。表中支持 `monthlyRankingId` 的接口可使用月榜 ID 或月份，例如 `"2026.09"`、`"2609"`、`"202609"`。省略时按当前月榜查询。前十明细依赖上游榜单采样，数据未就绪时会返回提示。

| 路径 | 补充字段与结果 |
|:--|:--|
| `/monthlyRankingCutoffDetail` | 可选 `monthlyRankingId`，必填整数 `tier`。返回指定档位数据，`tier: 10` 查询前十。 |
| `/monthlyRankingCutoffListOfRecent` | 可选 `monthlyRankingId`，必填整数 `tier`。返回近期同档位档线对比。 |
| `/monthlyRankingCutoffAll` | 可选 `monthlyRankingId`。返回各常用档位。 |
| `/monthlyRankingTop10` | 可选 `monthlyRankingId`。返回前十名，`compress` 默认 `false`。 |
| `/monthlyRankingTopRateDetail` | 可选 `monthlyRankingId`。以 `playerId` 或 `tier`（`1`–`10`）选人。可选 `day`（月榜第几天）和 `limit`（字符串比较式，如 `">=5000"`，或低值在前的闭区间，如 `"5000-8000"`）。未指定 `day` 时以 `count` 限制明细条数，默认 `20`。 |
| `/monthlyRankingTopRateRanking` | 可选 `length`（分钟，默认 `60`）、`date`（结束时刻，Unix 毫秒，默认当前时间）、`compareTier`（`1`–`10`）或 `compareUid`。返回时段车速排名。 |
| `/monthlyRankingTopTenMinuteSpeed` | 可选 `time`（分钟，默认 `60`）、`date`（结束时刻，Unix 毫秒，默认当前时间）、`allPlayer`（默认 `false`，开启后纳入时段内曾进入前十的玩家）。返回分速表，`compress` 默认 `false`。 |
| `/monthlyRankingTopSleepStat` | 可选 `monthlyRankingId`。以 `playerId` 或 `tier`（`1`–`10`）选人，`time` 为休息判定阈值（分钟，默认 `25`）。返回休息时段、统计和积分曲线。 |
| `/monthlyRankingTopRunningStatus` | 可选 `monthlyRankingId`。以 `playerId` 或 `tier`（`1`–`10`）选人，`time` 为区分活跃时段的间隔阈值（分钟，默认 `25`）。返回活跃时段、统计和积分曲线。 |

传入 `date` 时，时间点须落在该服某一期月榜内。省略 `date` 时，两个速度接口需要有进行中的月榜。常用档位为 `1`、`10`、`20`、`30`、`40`、`50`、`100`、`200`、`300`、`500`、`1000`、`2000`、`3000`、`4000`。

## 计算与组队 API

### 活动计算

以下接口均为 POST，必填数字 `mainServer`。可选 `useEasyBG` 和 `compress`，默认均为 `true`。按端口返回[图文回复](#响应结构)。

| 路径 | 补充字段与结果 |
|:--|:--|
| `/calcLoseFire` | 传 `song1`（歌曲 ID 或关键词字符串）或 `song1Id`（整数）。可选 `song2` 或 `song2Id`，默认用歌曲 `325` 的 EX 谱面对比。`diff1`、`diff2` 可用难度编号或别名，其他曲目省略难度时使用其最高 Meta 难度。返回亏火对比图。 |
| `/calcFireBonus` | 可选 `eventId`（默认按当前活动排期）。`totalDraws`（`1`–`1000`）、`fireBonus`（`0`–`100`）、`grandPrizes`（`0`–`100`）一并提供或一并省略。默认 festival 为 `230/10/1`，其他活动 `180/10/1`。两类奖品数量之和须不超过总抽数，三个参数分别加一后的乘积须不超过 `500000`。返回活动抽奖计算图。 |
| `/controlScore` | 必填 `targetPt`（`0`–`2000000000`）。可选 `eventId`（默认按当前活动排期）、`bonusRate`（`0`–`425`，默认 `0`）、`supportBand`（`0`–`10000000`，默认 `282000`）、`cpClear`（默认 `false`）、`isWin` 和 `easyMode`（默认 `true`）、`alternativePage`（`1`–`10000`，默认 `1`）、`alternativePageSize`（`1`–`6`，默认 `6`）。返回目标 PT 的控分方案。 |

### 组队计算

以下接口使用 MongoDB 保存组队配置和计算结果。在两个端口，常规回复均为[原版 JSON 图文列表](#响应对象)。表中路由均为 POST，必填 `mainServer` 和 `useEasyBG`，可选 `compress`。除 `/searchComposition` 外均须提供整数 `playerId`。后端设置 `TEAM_BUILDER_TOKEN` 后，以下所有组队路由（含结构化 JSON）需发送 `Authorization: Bearer <token>`，对应 Koishi 配置 `teamBuilderToken`。未设置时兼容旧调用。

| 路径 | 补充字段与操作 |
|:--|:--|
| `/searchComposition` | 查询已上传的组曲、挑战或对邦方案。`eventId` 默认按该服当前活动排期，`id` 为从 `1` 开始的方案序号，默认 `1`。 |
| `/calcResult` | 按可选 `eventId` 计算最高分方案，省略时优先用玩家已选择的活动，其次按当前活动排期。`save` 默认 `false`，可附 `description` 保存说明。可选 `hitTiming`（默认关闭）、`solverPreference`（组曲可选 `auto`、`strictExact`、`fastApproximate`）。 |
| `/teamBuildDetail` | 查看配置。可传 `eventId` 切换组曲、挑战、对邦、任务、试炼或 5v5 活动。`page` 从 1 开始，每页预览 60 张卡，计算使用全部卡牌。 |
| `/teamBuildDetail/importPlayerData` | 从公开玩家资料导入主乐队卡牌的等级、特训、插画、技能与突破，推算剧情、潜能和角色任务，并读取可访问的区域道具。 |
| `/teamBuildDetail/updateSong` | `songId` 与 `songName` 二选一，曲名或昵称须唯一匹配。必填 `difficulty`（0–4）。对邦、挑战可省略曲位。组曲必须指定 `slot`（0–2）或旧参数 `id`，省略时保留原选曲。`id` 使用位掩码 1、2、4，可组合，0 兼容首曲，-1 等同于 7（全部曲目）。 |
| `/teamBuildDetail/resetSong` | 将已选活动的曲目恢复为默认设置。 |
| `/teamBuildDetail/levelUp` | 将区域道具和角色加成设为满级配置。 |
| `/teamBuildDetail/levelReset` | 将区域道具等级和角色加成清零。 |
| `/teamBuildDetail/addCard` | 必填 `text`（卡牌 ID 或关键词）、整数 `skill_level`（1–5）和 `break_rank`（0–4）。可选 `level`（0 为满级）、`training`、`illustTrainingStatus` 和 `episodes`（两个布尔值）。 |
| `/teamBuildDetail/delCard` | 必填 `text`（卡牌 ID 或关键词）。`all` 或旧参数 `>0` 清空卡池，保留选曲、道具和角色加成。 |

如需结构化 JSON，可使用 `POST /calcResult/maximize`、`/calcResult/pt-maximize`、`/calcResult/pt-evaluate` 或 `/calcResult/score-range`。它们只要求 `playerId`、`mainServer` 及对应模式参数，默认不绘图、不上传方案。前三个接口可传 `songs` 指定临时曲目；`/calcResult/score-range` 省略 `songs` 时自动搜索当前服全部已发布常驻谱面（也可显式传 `songs` 限定范围，支持 `request.autoBaseMultiplier` 与 `budgetSeconds`）。后面三个接口加 `image: true` 时改为返回 `data.items` 图文列表，可指定 `useEasyBG` 和 `compress`。控分图最多展示前三个方案，无解时返回文字提示。未传 `image` 时仍返回内核原始结果。参数和示例见[计算服务说明](../../../team-server/README.md)。

#### 计算菜单、组队结果和击打详情

`开始计算` 先展示计算目标。组曲点「分数最大化」后，`开始计算 score` 再展示搜索方式；「返回上一步」回到目标菜单。这两层菜单只读 `/calcResult/context`。对邦和挑战点「分数最大化」直接使用 `auto`。选定搜索方式或补齐 PT 参数后才提交 `/calcResult/team`，`score` 只是前端菜单指令，不是接口的 `mode` 值。向导只允许原发起人在原会话中使用，不艾特用户。目标与搜索菜单中的 `-k` 是插件自动附加的校验标记，不传给后端。任务 LIVE 支援卡预填 `支援 290000`，用户确认发送后才使用实际填写的数值。

以下三个接口使用 POST，可选 `eventId`，成功返回 `{ "status": "ok", "data": ... }`。按计算 ID 查看详情无需指定账号或区服。其他请求必填 `playerId`、`mainServer`，启用 `RemoteDBSwitch` 时，Koishi 会一并发送 `binding: { platform, userId }`。使用本地用户数据库时由插件验证绑定。

| 路径 | 请求与响应 |
|:--|:--|
| `/calcResult/context` | 按指定活动、已选活动、当前活动的顺序查找，返回 `eventId` 和 `eventType`（`challenge`、`versus`、`medley`、`mission_live`、`live_try` 或 `festival`）。只读，不更新选曲。后三类仅支持 PT 组队。 |
| `/calcResult/team` | 使用已配置的卡池、道具和歌曲。支持 `hitTiming`、`solverPreference`、`fps`（60 或 120）、`useEasyBG`、`compress`。临时选曲可传 `songs` 数组，每项包含 `songId` 和 `difficulty`。单曲传一首，组曲传三首。结果图放在 `items` 中，`text: true` 时改为返回 `result`。插件不再上传公开方案。旧客户端的 `save` 与 `description` 字段仍由后端兼容。 |
| `/calcResult/detail` | 按 `calculationId` 查看本次谱面，可选 `slot`（1–3）、`mirror`、`text`、`useEasyBG`、`compress`。省略 ID 时取同服同账号最近一次结果，可用 `eventId` 限定活动。组曲未传曲位时返回 `choices`，每项包含 `songId`、`name`、`difficulty`、`slot`。再次请求时请带回实际 `calculationId`、所选曲位和显示参数。选定曲位后返回 `slot` 和 `items`。 |

`/team` 的 `mode` 默认 `maximize`。传 `mode: "pt-maximize"` 按平均活动 PT 选队，`request` 可覆盖演出设置，例 `{"liveVariant":"cooperative","minimumPersonalStat":0,"cooperative":{"teammates":{"expectedStat":290000,"leaderScoreUp":1.3,"leaderSkillDuration":7}}}`。两个 PT 最大化入口的协力模式都必须传入 `request.cooperative.teammates`，四人相同时传单个对象，各不相同时传四个对象的数组。活动类型和曲目由服务器确定。返回 `mode`、`eventId`、`songCount` 和 `items`；`text: true` 时改为 `result`（内核输出及 `rewards` 消耗收益表）。不接受 `solverPreference`、`hitTiming: true` 或 `save: true`，不生成计算 ID，超过 `budgetSeconds` 返回 HTTP 504。

最高分模式的 `/team` 和 `/detail` 都返回 `calculationId`（T 加 12 位十六进制字符）、`eventId`、`songCount`、`fps` 和布尔值 `hitTiming`。记录有效期为 24 小时，持有 ID 即可公开查看详情。插件请求时保留组队接口鉴权，不传 `playerId`、`mainServer` 或 `binding`。显式指定的 ID 不存在或已过期时返回错误。详情始终沿用原计算模式。`hitTiming: false` 时展示正常击打的得分、最佳站位和谱面，不计算按键偏移。只有 `hitTiming: true` 的详情才会回放击打优化，即在分数最大化基础上微调后的按键时机。

组曲的三队卡牌不能重复，共用道具，后续曲目继承前面曲目的连击数，总分为三曲得分之和。相同的谱面也按 `slot` 区分。`solverPreference` 的 `auto`、`fastApproximate`、`strictExact` 只用于组队。开启 `hitTiming` 后，后端先按分数最大化选队，再在该阵容和道具的基础上微调按键时机。`solver: "timingSelectedTeams"` 表示沿用选定的阵容，不同组队模式使用相同的击打优化算法。组队是否采用近似搜索见 `metrics.medley.solverQuality`。

`POST /calcResult/team` 接受可选的 `budgetSeconds`，为 20 至 300 的整数，省略时为 180。Koishi 根据面板设置及当次 `-d` 或 `--duration` 参数传值。单曲和组曲均从首次求解开始计时，分数最大化选队与后续的按键时机微调共用一次预算。若有完整方案，超时仍返回 HTTP 200，`/team` 和 `/detail` 的 `data` 含 `timedOut: true`、`timeoutStage` 和 `hitTiming: false`。文字模式的 `result` 同样含超时标记。`selection` 表示组曲选队超时，保留当前最佳完整三队，尚未确认全局最优。`timing` 表示按键时机微调超时，保留分数最大化阶段的正常击打结果。没有完整方案时返回 HTTP 504，不生成计算 ID。

任务 LIVE（`mission_live`）的 `/calcResult/team` PT 模式、`/calcResult/pt-maximize`、`/calcResult/pt-evaluate`、`/calcResult/score-range` 需要顶层 `supportBand`（活动支援乐队综合力，整数 0–10000000）或旧字段 `request.missionSupportPtBonus`（已换算的 PT）。例如 `"supportBand": 282999` 折合 +94 PT。二者同时提供时必须一致。结果图仅在传入原值时显示支援乐队综合力，不从 PT 倒推。其他活动忽略支援信息。

#### 击打计算

`POST /calcResult/micro` 沿用组队接口的鉴权和服务器配置。必填 `playerId`、`mainServer`，使用 `useEasyBG`、`compress` 控制图片样式与压缩。调用前须确认玩家已绑定到当前账号。计算前自动刷新状态，获取最新站位、属性和装备。刷新失败时返回错误，不使用旧快照。无需导入卡池，本次临时选曲不会更新组队档案或上传方案。

启用 `RemoteDBSwitch` 时，Koishi 同样会把查询远端用户绑定所用的 `binding: { platform, userId }` 发送给击打计算接口。启用 `LOCAL_DB` 的计算后端会复核对应账号和服务器的绑定。使用 Koishi 本地数据库时由插件验证绑定，不传 `binding`。

实时击打优化固定当前主队的五张卡和道具，在分数最大化的基础上微调按键时机，逐曲搜索站位与队长。先最大化分数，再最大化达到该分数的概率。同分同概率时按统一规则选定展示顺序。「最高分概率」先显示路径数，再用括号标出百分比。仅当实时主队的推荐站位提高分数或在同分时提高概率，才另行提示调整建议。

在 `/calcResult/maximize` 的 `data` 中，`solver` 为 `fixedMainDeck` 时，`mainDeck.cardIds` 记录原站位。`songs[i].teamOrder.recommendedTeamCardIds` 按从左到右给出该曲推荐站位，第三张为 `songs[i].captainCardId`。按推荐站位解读 `teamOrder.skillOrderCardIds`，第六次固定由队长发动。最高分概率取 `teamOrder.maxScorePathCount / teamOrder.totalPathCount`，例如 `66/1024（6.45%）`。旧版响应缺少原站位时仅展示计算结果，不推断是否需要调整。

| 字段 | 作用 |
|:--|:--|
| `eventId` | 可选活动编号。默认本服当前歌榜活动，本期无歌榜时匹配最近已开始的歌榜活动。 |
| `songId`、`songName` | 可选歌曲 ID 或曲名，至多传一个，省略则使用歌榜曲。 |
| `difficulty` | 可选整数 0–4，依次为 EZ、NM、HD、EX、SP。省略时按无 Fever 效率选难度，资料不全优先 EX，其次取最高可用难度。 |
| `slot` | 可选组曲曲位 1–3。按活动顺序累计前序连击，展示对应曲位的谱面。新曲默认仅本次替换第一首。 |
| `normal` | 可选布尔值，默认在分数最大化的基础上微调按键时机。仅在用户指定 `-n` 或 `--normal` 时，插件发送 `normal: true`，按正常击打计算最新主队的得分和最佳站位，不优化按键时机。此字段与歌曲难度 NORMAL 无关，不用于 `/calcResult/detail`。 |
| `mirror` | 可选布尔值，默认 `false`。传入 `true` 时，图片和文字版均按镜像显示轨道和左右滑动方向。得分、站位和偏移不变。`/calcResult/detail` 使用相同语义。选曲后请再次传入。 |
| `fps`、`text` | 在分数最大化基础上微调按键时机时，按 120 帧/秒计算。`fps` 仅控制偏移显示单位，120（默认）或 60，分别对应 `-120` 和 `-60`。正常击打不显示偏移，帧率参数不影响得分。两种模式均可传入 `text: true` 获取文字回复。 |

例如在国服用指定活动和歌曲计算 EX 谱面。

```json
{
  "mainServer": 3,
  "playerId": 123456,
  "useEasyBG": true,
  "eventId": 332,
  "songName": "Amore",
  "difficulty": 3
}
```

成功返回 `{ "status": "ok", "data": ... }`。计算完成时 `data.items` 是原版 JSON 图文列表。需要选曲时返回 `data.eventId` 和 `data.choices`，每个候选包含 `songId`、`name`、`difficulty`，组曲另带 `slot`。确认后沿用玩家、服务器、计算模式和显示参数，带上实际活动编号和所选项的 `songId`、`difficulty` 及可选的 `slot` 重发请求，省略原查询的 `songName`。例如 `微操计算 --normal` 选曲后仍需传入 `normal: true`。

## 活动文章 API

两个端口均在 `ARTICLE=true` 时提供以下 POST 接口。按[响应结构](#响应结构)返回文章组件的图片或文字。绘图抛出异常时，文章接口可能直接返回含错误文本的 JSON 列表。

| 路径 | 请求字段与结果 |
|:--|:--|
| `/eventPreview/eventPreviewTitle` | 整数 `eventId`。预告标题图。 |
| `/eventPreview/eventPreviewDetail` | 整数 `eventId`。活动详情。 |
| `/eventPreview/eventPreviewRules` | 整数 `eventId`。活动规则。 |
| `/eventPreview/eventPreviewCards` | 整数 `eventId`，可选布尔值 `illustration`（默认 `false`）。活动卡牌或卡面。 |
| `/eventPreview/eventPreviewSongs` | 整数 `eventId`。活动歌曲。 |
| `/eventPreview/eventPreviewGacha` | 整数 `eventId`。活动卡池。 |
| `/eventReport/eventReportTitle` | 整数 `eventId`。结报标题图。 |
| `/eventReport/eventReportCutoffDetail` | `server`、整数 `eventId` 和 `tier`。指定档位结报。 |
| `/eventReport/eventReportCutoffListOfEvent` | `server` 和整数 `eventId`。近期活动档线。 |
| `/eventReport/eventReportPlayerNumber` | `server` 和整数 `eventId`。活动参与人数。 |

## 用户数据 API

进行用户数据获取和用户绑定的 API 。所有的 API 都有一个统一的 `/user` 终结点前缀。

通过 `platform` 和 `userId` 标识用户。MongoDB 用户键把 `onebot` 和 `chronocat` 映射为 `red`。验证码缓存使用请求中的原始 `platform`，申请和验证时请使用相同的 `platform`、`userId`。

### 获取用户数据

获取指定用户的数据。用户首次访问时创建默认记录。

终结点: `POST /user/getUserData`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `platform` | string | - | 用户的平台名称。 |
| `userId` | string | - | 用户的 ID 。 |

#### 响应结构

| 字段名 | 数据类型 | 可能的值 | 说明 |
|:------:|:-------:|:-------:|:-----|
| `status` | string | `success` / `failed` | 后端是否成功处理请求。 |
| `data` | string / [tsuguUser](#tsuguuser-用户数据) | - | 后端响应结果。若 `status` 为 `success` 则该字段为相应的数据对象，为 `failed` 则为错误原因。 |

##### tsuguUser 用户数据

| 字段名 | 数据类型 | 说明 |
|:------:|:-------:|:-----|
| `_id` | string? | 可能存在。若用户已存在，此字段为用户的唯一标识符。 |
| `userId` | string | 用户 ID 。 |
| `platform` | string | 用户所在平台。 |
| `mainServer` | [Server](#serverid-服务器-id) | 用户的主服务器模式。 |
| `displayedServerList` | [Server](#serverid-服务器-id)[] | 用户的默认服务器列表。 |
| `shareRoomNumber` | boolean | 客户端是否转发该用户的房间号。 |
| `defaultMirrorChart` | boolean? | 是否默认生成镜像谱面。默认为 `false`。 |
| `userPlayerIndex` | number | 默认玩家在绑定列表中的下标，从 `0` 开始。 |
| `userPlayerList` | [tsuguUserServerInList](#tsuguuserserverinlist-服务器绑定数据)[] | 实际已绑定的玩家列表。新用户为空数组。 |

##### tsuguUserServerInList 服务器绑定数据

| 字段名 | 数据类型 | 说明 |
|:------:|:-------:|:-----|
| `playerId` | number | 玩家ID 。 |
| `server` | Server | 玩家ID 对应的服务器 |

### 修改用户数据

修改指定用户的数据。

`update` 用于设置用户偏好和默认玩家。服务器编号和列表中的元素均使用 JSON 数字。添加或移除绑定请调用[验证绑定用户](#验证绑定用户)。

终结点: `POST /user/changeUserData`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `platform` | string | - | 用户的平台名称。 |
| `userId` | string | - | 用户的 ID 。 |
| `update` | [PartialTsuguUser](#partialtsuguuser-修改用户数据) | - | 一个数据结构，用以传入想要修改的用户数据字段以及对应的值。 |

##### PartialTsuguUser 修改用户数据

| 字段名 | 数据类型 | 说明 |
|:------:|:-------:|:-----|
| `userId` | string? | 记录中的用户 ID 字段。用户键仍由外层参数指定。 |
| `platform` | string? | 记录中的平台字段。用户键仍由外层参数指定。 |
| `mainServer` | [Server](#serverid-服务器-id)? | 用户的主服务器模式。 |
| `displayedServerList` | [Server](#serverid-服务器-id)[]? | 用户的默认服务器列表。 |
| `shareRoomNumber` | boolean? | 客户端是否转发该用户的房间号。 |
| `defaultMirrorChart` | boolean? | 是否默认生成镜像谱面。 |
| `userPlayerIndex` | number? | 在当前 `userPlayerList` 中设置默认玩家。必须是有效的零基整数下标。 |

#### 响应结构

| 字段名 | 数据类型 | 可能的值 | 说明 |
|:------:|:-------:|:-------:|:-----|
| `status` | string | `success` / `failed` | 后端是否成功处理请求。 |
| `data` | string? | - | 后端响应结果。 |

### 请求绑定用户

为绑定或解绑申请五位验证码。返回后请将验证码原样填入游戏内玩家签名或主卡组名，再调用验证接口。

终结点: `POST /user/bindPlayerRequest`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `platform` | string | - | 用户的平台名称。 |
| `userId` | string | - | 用户的 ID 。 |

#### 响应结构

| 字段名 | 数据类型 | 可能的值 | 说明 |
|:------:|:-------:|:-------:|:-----|
| `status` | string | `success` / `failed` | 后端是否成功处理请求。 |
| `data` | string / [VerifyCode](#verifycode-验证码) | - | 后端响应结果。若 `status` 为 `success` 则该字段为相应的数据对象 [VerifyCode](#verifycode-验证码) ，为 `failed` 则为错误原因 `string` 。 |

##### VerifyCode 验证码

| 字段名 | 数据类型 | 说明 |
|:------:|:-------:|:----|
| `verifyCode` | number | 一个五位的数字，用于进行验证。 |

### 验证绑定用户

检查游戏内验证码，并执行绑定或解绑。

终结点: `POST /user/bindPlayerVerification`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `platform` | string | - | 用户的平台名称。 |
| `userId` | string | - | 用户的 ID 。 |
| `server` | [Server](#serverid-服务器-id) | - | 玩家所在服务器。 |
| `playerId` | number | - | 要进行操作的玩家 ID 。 |
| `bindingAction` | string | - | `"bind"` 绑定，`"unbind"` 解绑。 |

Legacy 也支持旧字段 `mainServer`、`bindType`，见[原版请求字段兼容](#原版请求字段兼容)。未申请验证码返回 HTTP `409`。玩家不存在、验证码不匹配或绑定状态冲突时返回 HTTP `422`。

#### 响应结构

| 字段名 | 数据类型 | 可能的值 | 说明 |
|:------:|:-------:|:-------:|:-----|
| `status` | string | `success` / `failed` | 后端是否成功处理请求。 |
| `data` | string | - | 后端响应结果。若 `status` 为 `success` 则该字段为成功信息，为 `failed` 则为错误原因。 |

## 车站 API

后端对车站进行转接的 API 。所有的 API 都有一个统一的 `/station` 终结点前缀。

### 上传房间

向车站上传房间信息。

终结点: `POST /station/submitRoomNumber`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:------:|:----|
| `number` | number / string | - | 上传的房间号。使用字符串可保留前导零。 |
| `rawMessage` | string | - | 房间号的备注信息，用于对房间进行说明。 |
| `platform` | string | - | 用户所在平台。 |
| `userId` | string | - | 用户的 ID 。 |
| `userName` | string | - | 用户的名称。 |
| `time` | number | - | Unix 毫秒时间戳。 |
| `avatarUrl` | string? | - | 提交者的头像 URL。 |
| `bandoriStationToken` | string? | - | 使用的车站令牌，不传入则使用 Tsugu 的令牌。 |
| `forwardToBandoriStation` | boolean? | `true` | 启用 `USE_BANDORISTATION=true` 且来源为 QQ 时控制是否转发。设为 `false` 时仅保存 Tsugu 房间记录。 |

#### 响应结构

| 字段名 | 数据类型 | 可能的值 | 说明 |
|:------:|:-------:|:-------:|:-----|
| `status` | string | `success` / `failed` | 后端是否成功处理请求。 |
| `data` | string | - | 后端响应结果。若 `status` 为 `success` 则该字段为成功信息，为 `failed` 则为错误原因。 |

### 查询最近房间数据

返回最近 150 秒内的房间，按房间号保留最新一条并按时间倒序。

终结点: `GET /station/queryAllRoom`

查询参数 `includeBandoriStation` 可传 `true` 或 `false`，默认 `true`。启用 `USE_BANDORISTATION=true` 时默认合并 BandoriStation 来源，传 `false` 仅返回 Tsugu 房间记录。

#### 响应结构

| 字段名 | 数据类型 | 可能的值 | 说明 |
|:------:|:-------:|:-------:|:-----|
| `status` | string | `success` / `failed` | 后端是否成功处理请求。 |
| `data` | string / [Room](#room-房间信息)[] | - | 后端响应结果。若 `status` 为 `success` 则该字段为相应的数据对象 [Room](#room-房间信息)[] ，为 `failed` 则为错误原因 `string` 。 |

##### Room 房间信息

对于 [`/roomList`](#绘制房间列表图片) API ，其需要一个专门的房间信息对象列表。

同时，该对象也是 [`/station/queryAllRoom`](#查询最近房间数据) API 响应成功时的响应数据对象。

| 字段名 | 数据类型 | 说明 |
|:------:|:-------:|:-----|
| `number` | number / string | 房间号。 |
| `rawMessage` | string | 上传房间时的附加注释信息。 |
| `source` | string | 上传房间号的来源。 |
| `userId` | string 或 number | 上传房间号的用户 ID。Tsugu 房间使用字符串，上游来源可能使用数字。 |
| `time` | number | 房间号上传时的 Unix 毫秒时间戳。 |
| `player` | [Player](#player-玩家信息)? | 有可用绑定资料时返回默认玩家。 |
| `avatarUrl` | string? | 上传房间号的用户头像。 |
| `userName` | string? | 上传房间号的用户名称。 |

##### Player 玩家信息

| 字段名 | 数据类型 | 说明 |
|:------:|:-------:|:-----|
| `playerId` | number | 玩家 ID。 |
| `server` | [Server](#serverid-服务器-id) | 服务器 ID。 |

## 模糊搜索过滤器

把查询文本转换为 `fuzzySearchResult` 对象。两个端口均返回 JSON 对象。

终结点: `POST /fuzzySearch`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:------:|:----|
| `text` | string | - | 将要查询的查询参数。 |

#### 响应结构

| 字段名 | 数据类型 | 可能的值 | 说明 |
|:------:|:-------:|:-------:|:-----|
| `status` | string | `success` / `failed` | 后端是否成功处理请求。 |
| `data` | FuzzySearchResult 或 string | - | 成功时为过滤器对象，失败时为错误原因。 |
