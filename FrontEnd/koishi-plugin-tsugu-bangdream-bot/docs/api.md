# API

此 API 体系是由 Yamamoto-2 在将 Tsugu 搬迁至 Koishi 框架中时，为了进行前后端的分离而构建的一套 API 体系。整套 API 分为三个部分，分别为查询用 API 、用户数据 API 和车站 API 。

## 请求结构

对于请求中的 `mainServer` 型字段，在 **[查询 API](#查询-api)** 中，该字段为 [Server](#server-服务器) 列举中的值，而在 **[用户数据 API](#用户数据-api)** 中，该字段为 [ServerId](#serverid-服务器-id) 列举中的值。

### Server 服务器

| 名称 | 支持的值 | 说明 |
|:----:|:-------:|:-----|
| JP | `0`, `jp` | 日服 |
| EN | `1`, `en` | 国际服 |
| TW | `2`, `tw` | 台服 |
| CN | `3`, `cn` | 国服 |
| KR | `4`, `kr` | 韩服 (已停服) |

### ServerId 服务器 ID

| 名称 | 支持的值 | 说明 |
|:----:|:-------:|:-----|
| JP | `0` | 日服 |
| EN | `1` | 国际服 |
| TW | `2` | 台服 |
| CN | `3` | 国服 |
| KR | `4` | 韩服 (已停服) |


对于请求中的 `fuzzySearchResult` (模糊搜索过滤器) 型字段与 `text` 字段，在 **[查询 API](#查询-api)** 中，该字段用于在查询时进行过滤。

`fuzzySearchResult` 字段的格式为 `{ [key: string]: (string | number)[]; }`, 其中 `key` 代表需要过滤的键， `(string | number)[]` 为需要过滤的值。如果值为`string`类型`Array`，需要全部小写。

`key`中，`_all`, `_relationStr` 与 `_number`为特殊键，其中`_all`中的值代表从所有键过滤。`_relationStr`中包括表示数值关系的值，比如`>100`,`1-99`，`_number`中为常用的数字类型值(目前只有卡牌加成数值) (因为指令在只有数字的时候，会直接查询数字对应的的ID的内容，所以数字值需要特殊考虑)。

目前有接口可以将 `text` 转换为 `fuzzySearchResult` **[模糊搜索过滤器](#模糊搜索过滤器)**

例: 在查卡时(`/searchCardg`) `{ characterId: [ 10 ], _number: [ 100 ] }` 表示查询角色Id为10(Tsugu)，技能加成为100%的卡

例子: 在查曲时(`/searchSong`)  `fuzzySearchResult` 为 `{ _all: [ 'bird' ] }` 表示查询任何位置包括bird关键词的曲。

## 响应结构

除 **用户数据 API** 与 **车站 API** 以外的 API 都有一个统一的响应结构，为一个对象列表。对于用户数据 API 和车站 API ，其有单独的响应结构。

### 响应对象

此统一响应结构为一个列表，其中的元素为如下的对象。

| 字段名 | 数据类型 | 可能的值 | 说明 |
|:------:|:-------:|:-------:|:-----|
| `type` | string | `string` / `base64` | 表示 `string` 字段的值的内容类型。 |
| `string` | string | - | 当 `type` 值为 `string` 时，为 API 返回的响应文本；当 `type` 值为 `base64` 时，为 API 返回的图片的 Base64 字符串。 |

## 查询 API

进行信息和数据查询的 API ，当查询到具体信息后，后端将会返回多张图片；若查询出错，后端将会返回文本信息，表示后端出现的错误信息。

### 国服活动结榜图

`POST /eventSettlement` 登记、移除本群的国服 PT 结榜成绩，或刷新玩家资料快照。`POST /eventSettlement/query` 查询本群或其他群组的成绩图。两者都使用 JSON 请求体和 MessagePack 回复。若后端配置了 `EVENT_SETTLEMENT_TOKEN`，请求需携带 `Authorization: Bearer <token>`。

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

### 查询团队 festival 活动舞台数据

查询指定服务器的团队 festival 活动舞台数据，仅当指定活动为团队 festival 活动时可以获取到数据。

终结点: `POST /eventStage`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `mainServer` | [Server](#server-服务器) | - | 用户所在的服务器。 |
| `eventId` | number? | `null` | 指定的活动 ID ，不指定则为当前活动。 |
| `meta` | boolean? | `false` | 是否携带歌曲分数信息。 |
| `compress` | boolean? | `false` | 是否在后端压缩图像，压缩图像可以加快传输速度，但是会降低图片清晰度。|

#### 响应结构

一个 [Response](#响应对象) 列表。

### 模拟抽卡

模拟指定卡池的抽卡结果。

终结点: `POST /gachaSimulate`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `mainServer` | [Server](#server-服务器) | - | 抽卡模拟使用的服务器，同一卡池在不同服务器的表现可能不同。 |
| `times` | number? | `10` | 模拟抽卡的次数。 |
|`compress`| boolean? | `false` | 是否在后端压缩图像，压缩图像可以加快传输速度，但是会降低图片清晰度。 |
| `gachaId` | number? | `null` | 若传入则模拟指定卡池的抽卡结果，不传入则默认为指定服务器的最新卡池。|

#### 响应结构

一个 [Response](#响应对象) 列表。

### 获取卡面图片

获取指定 ID 卡牌的卡面图片。

终结点: `POST /getCardIllustration`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `shareRoomNumberdId` | number | - | 要获取卡面的卡牌 ID 。 |

#### 响应结构

一个 [Response](#响应对象) 列表。

### 查询历史预测线

查询与指定活动相关的指定档位的历史预测线。

终结点: `POST /cutoffListOfRecentEvent`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `mainServer` | [Server](#server-服务器) | - | 要查询的指定服务器。 |
| `tier` | number | - | 要查询的档位排名。若传入不存在的档位会出现错误。 |
| `eventId` | number? | `null` | 若传入则查询指定活动，不传入则默认为指定服务器的最新活动。 |
| `compress` | boolean? | `false` | 是否在后端压缩图像，压缩图像可以加快传输速度，但是会降低图片清晰度。 |

#### 响应结构

一个 [Response](#响应对象) 列表。

### 绘制房间列表图片

传入获取到的房间列表信息，获取绘制后的图片，或当没有房间时返回的信息。

终结点: `POST /roomList`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `roomList` | [Room](#room-房间信息)[] | - | 获取到的房间信息列表。 |
| `compress` | boolean? | `false` | 是否在后端压缩图像，压缩图像可以加快传输速度，但是会降低图片清晰度。 |

#### 响应结构

一个 [Response](#响应对象) 列表。

### 查询卡牌信息

查询指定卡牌的信息，或查询符合条件的卡牌列表。不传查询条件时，查询用户主服务器最新活动期间的卡池卡牌和活动奖励卡牌。多张卡牌合并为列表，只有一张时返回卡牌详情。显式查询单个卡牌 ID 时仍返回卡牌详情。

查卡、查活动、查曲的默认活动均按主服务器实际开始时间确定；活动空档期返回上一期，不会提前选中尚未开始的活动。

终结点: `POST /searchCard`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `displayedServerList` | [Server](#server-服务器)[] | - | 默认服务器列表，将会按顺序查询第一个有效的服务器。 |
| `mainServer` | [Server](#server-服务器)? | 首个显示服务器 | 用户主服务器，用于确定最新活动。 |
| `text` | string? | `""` | 将要查询的查询文本；为空且未提供过滤器时查询最新活动卡牌，多结果列表、单结果详情。 |
| `fuzzySearchResult` | FuzzySearchResult | - | 将要查询的查询模糊搜索过滤器。 |
| `useEasyBG` | boolean | - | 是否使用简易背景。 `false` 即为不使用简易背景，此时后端图片生成耗时可能会大幅增加。 |
| `compress` | boolean? | `false` | 是否在后端压缩图像，压缩图像可以加快传输速度，但是会降低图片清晰度。 |

#### 响应结构

一个 [Response](#响应对象) 列表。

### 查询角色信息

查询符合条件的角色信息。

终结点: `POST /searchCharacter`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `displayedServerList` | [Server](#server-服务器)[] | - | 默认服务器列表，将会按顺序查询第一个有效的服务器。 |
| `text` | string | - | 将要查询的查询参数。 |
| `fuzzySearchResult` | FuzzySearchResult | - | 将要查询的查询模糊搜索过滤器。 |
| `compress` | boolean? | `false` | 是否在后端压缩图像，压缩图像可以加快传输速度，但是会降低图片清晰度。 |

#### 响应结构

一个 [Response](#响应对象) 列表。

### 查询活动信息

查询指定活动的信息，或查询符合条件的活动列表。不传查询条件时，返回用户主服务器最新活动详情。比较条件中可用 `now`、`n`、`现在` 代表主服务器当前活动 ID，例如 `>now`、`<n`、`=现在`；单独的 `>`、`<`、`=` 也以当前活动为基准。

占位符可以与其他关键词组合。例如用户主服务器为国服、当前活动 ID 为 325 时，`查活动 >now 蝶` 等同于 `查活动 >325 蝶`，查询活动 ID 大于 325 的 Morfonica 加成活动。

单独传入 `+N` / `-N` 时，查询主服务器当前活动 ID 加上 / 减去 N 后的活动详情，例如 `+1` / `-1`；`+0` / `-0` 返回当前活动。N 为非负整数，符号与数字之间可以加空格。未带符号的数字仍表示具体活动 ID。正偏移的目标活动不存在时，返回日服最新已开始的活动，并优先显示日服详情；负偏移或显式活动 ID 的目标不存在时，仍返回活动不存在。

快捷词 `next` / `down` / `d` / `下` / `后` 等价于 `+1`，`prev` / `up` / `p` / `上` / `前` 等价于 `-1`；`latest` / `l` / `最新` 返回主服务器当前活动。`next` 同样适用正偏移的回退规则，`n` 仍表示当前活动。

无参数、单独的 `now` / `n` / `现在`、比较条件及日期查询均按结果数量显示：多结果返回活动列表，单结果返回对应活动详情。显式查询单个活动 ID 时仍返回活动详情。

同时支持 `<=`、`>=`；列表名称和奖励表情优先使用主服务器数据。

终结点: `POST /searchEvent`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `displayedServerList` | [Server](#server-服务器)[] | - | 默认服务器列表，将会按顺序查询第一个有效的服务器。 |
| `mainServer` | [Server](#server-服务器)? | 首个显示服务器 | 用户主服务器，用于确定当前活动及列表的活动名称。 |
| `text` | string? | `""` | 将要查询的查询参数；为空且未提供过滤器时返回最新活动详情。 |
| `fuzzySearchResult` | FuzzySearchResult | - | 将要查询的查询模糊搜索过滤器。 |
| `useEasyBG` | boolean | - | 是否使用简易背景。 `false` 即为不使用简易背景，此时后端图片生成耗时可能会大幅增加。 |
| `compress` | boolean? | `false` | 是否在后端压缩图像，压缩图像可以加快传输速度，但是会降低图片清晰度。 |

#### 响应结构

一个 [Response](#响应对象) 列表。

### 查询卡池信息

查询指定卡池的信息。

终结点: `POST /searchGacha`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `displayedServerList` | [Server](#server-服务器)[] | - | 默认服务器列表，将会按顺序查询第一个有效的服务器。 |
| `gachaId` | number | - | 查询的卡池 ID 。 |
| `useEasyBG` | boolean | - | 是否使用简易背景。 `false` 即为不使用简易背景，此时后端图片生成耗时可能会大幅增加。 |
| `compress` | boolean? | `false` | 是否在后端压缩图像，压缩图像可以加快传输速度，但是会降低图片清晰度。 |

#### 响应结构

一个 [Response](#响应对象) 列表。

### 查询玩家状态

查询指定服务器的指定玩家的状态图片。仅能查询到已公开的信息。

终结点: `POST /searchPlayer`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `playerId` | number | - | 查询的用户 ID 。 |
| `mainServer` | [Server](#server-服务器) | - | 用户所在的服务器。 |
| `useEasyBG` | boolean | - | 是否使用简易背景。 `false` 即为不使用简易背景，此时后端图片生成耗时可能会大幅增加。 |
| `compress` | boolean? | `false` | 是否在后端压缩图像，压缩图像可以加快传输速度，但是会降低图片清晰度。 |

#### 响应结构

一个 [Response](#响应对象) 列表。

### 查询歌曲信息

查询指定歌曲的信息，或查询符合条件的歌曲列表。不传查询条件时，查询用户主服务器最新活动的歌榜歌曲；没有歌榜歌曲时，查询该服相关歌曲。多首歌曲返回列表，只有一首时返回歌曲详情。显式查询单个歌曲 ID 时仍返回歌曲详情。

物量条件支持整数加法，可直接将成绩中的 PERFECT、GREAT、GOOD、BAD、MISS 数量相加，数量为 0 的项可以省略。例如 PERFECT 1018、GREAT 81、GOOD 20、BAD 0、MISS 101 时，`查曲 note1018+81+20+101` 与 `查曲 note1220` 等价。`note` 条件还可与乐队、等级等其他筛选条件组合使用。

前端提供仅按物量查询的 `物量查曲` 指令，无需添加 `note` 前缀。例如 `物量查曲 1220` 和 `物量查曲 1018 + 81 + 20 + 101` 都以 `text: "note1220"` 调用此接口，同时传递用户的 `mainServer`、`displayedServerList` 和压缩设置。该指令只接受非负整数与 `+`，不接受歌曲名称、乐队、等级等其他条件；各项及总数须为安全整数（不超过 `9007199254740991`）。

终结点: `POST /searchSong`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `displayedServerList` | [Server](#server-服务器)[] | - | 默认服务器列表，将会按顺序查询第一个有效的服务器。 |
| `mainServer` | [Server](#server-服务器)? | 首个显示服务器 | 用户主服务器，用于确定最新活动和该服歌曲。 |
| `text` | string? | `""` | 将要查询的查询参数；为空且未提供过滤器时查询最新活动相关歌曲，多结果列表、单结果详情。 |
| `fuzzySearchResult` | FuzzySearchResult | - | 将要查询的查询模糊搜索过滤器。 |
| `compress` | boolean? | `false` | 是否在后端压缩图像，压缩图像可以加快传输速度，但是会降低图片清晰度。 |

#### 响应结构

一个 [Response](#响应对象) 列表。

### 获取歌曲谱面

获取指定歌曲的谱面图片。

终结点: `POST /songChart`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `displayedServerList` | [Server](#server-服务器)[] | - | 默认服务器列表，将会按顺序查询第一个有效的服务器。 |
| `songId` | number | - | 指定的歌曲 ID 。 |
| `difficultyId` | number? | `3` | 指定谱面难度 ID 。 |
| `compress` | boolean? | `false` | 是否在后端压缩图像，压缩图像可以加快传输速度，但是会降低图片清晰度。 |
| `mirror` | boolean? | `false` | 是否生成镜像谱面。为 `true` 时响应将附带提示文本「当前谱面为镜像谱面」。 |

#### 响应结构

一个 [Response](#响应对象) 列表。当生成镜像谱面时，会在谱面图片前包含提示文本「当前谱面为镜像谱面」。

### 查询歌曲分数表

查询歌曲分数排行表。

终结点: `POST /songMeta`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `displayedServerList` | [Server](#server-服务器)[] | - | 默认服务器列表，将会按顺序查询第一个有效的服务器。 |
| `mainServer` | [Server](#server-服务器) | - | 要查询的主服务器。 |
| `compress` | boolean? | `false` | 是否在后端压缩图像，压缩图像可以加快传输速度，但是会降低图片清晰度。 |

#### 响应结构

一个 [Response](#响应对象) 列表。

### 查询指定档位预测线

查询指定活动的指定档位的预测线。

终结点: `POST /cutoffDetail`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `mainServer` | [Server](#server-服务器) | - | 要查询的指定服务器。 |
| `tier` | number | - | 要查询的档位排名。若传入不存在的档位会出现错误。 |
| `eventId` | number? | `null` | 若传入则查询指定活动，不传入则默认为指定服务器的最新活动。 |
| `compress` | boolean? | `false` | 是否在后端压缩图像，压缩图像可以加快传输速度，但是会降低图片清晰度。 |

#### 响应结构

一个 [Response](#响应对象) 列表。

### 查询全档位预测线

查询指定活动的全档位预测线。

终结点: `POST /cutoffAll`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `mainServer` | [Server](#server-服务器) | - | 要查询的指定服务器。 |
| `eventId` | number? | `null` | 若传入则查询指定活动，不传入则默认为指定服务器的最新活动。 |
| `compress` | boolean? | `false` | 是否在后端压缩图像，压缩图像可以加快传输速度，但是会降低图片清晰度。 |

#### 响应结构

一个 [Response](#响应对象) 列表。

### 查询歌榜档线

`tier` 传入 `"all"` 时，返回该歌曲从 T1 到 T2000 的常用档位分数、预测及相对 T1 的占比。活动有多首可单独查询的歌曲时，需提供 `songId`；省略时返回曲目列表与查询示例。

终结点 `POST /cutoffSong`

| 字段名 | 数据类型 | 说明 |
|:------:|:-------:|:-----|
| `mainServer` | [Server](#server-服务器) | 要查询的服务器。 |
| `tier` | number 或 `"all"` | 指定档位或查询歌榜总览。 |
| `eventId` | number? | 指定活动 ID。省略时查找所选服务器最近一期符合条件的歌榜活动。 |
| `songId` | number? | 指定歌曲 ID。 |
| `compress` | boolean? | 是否在后端压缩图片，默认 `false`。 |

响应为 [Response](#响应对象) 列表。

## 用户数据 API

进行用户数据获取和用户绑定的 API 。所有的 API 都有一个统一的 `/user` 终结点前缀。

单个用户通过 `platform` 和 `userId` 字段进行联合指定。其中由于历史原因，QQ 平台的 `platform` 最好指定为 `red` ，否则对于之前绑定过的用户可能无法被指定到。**`onebot` 以及 `chronocat` 平台都将被后端处理为 `red` 。**

### 获取用户数据

获取指定用户的数据。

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
| `shareRoomNumber` | boolean | 是否转发该用户的房间号。 `false` 则会忽视来自该用户的房间号。 |
| `defaultMirrorChart` | boolean? | 是否默认生成镜像谱面。默认为 `false`。 |
| `userPlayerList` | [tsuguUserServerInList](#tsuguuserserverinlist-服务器绑定数据)[] | 该用户绑定的服务器数据列表 |

##### tsuguUserServerInList 服务器绑定数据

| 字段名 | 数据类型 | 说明 |
|:------:|:-------:|:-----|
| `playerId` | number | 玩家ID 。 |
| `server` | Server | 玩家ID 对应的服务器 |

##### BindingStatus 绑定状态

| 名称 | 值 | 说明 |
|:----:|:--:|:-----|
| None | `0` | 未绑定 |
| Verifying | `1` | 正在验证 |
| Success | `2` | 绑定成功 |

### 修改用户数据

修改指定用户的数据。

尽管接收一个 [PartialTsuguUser](#partialtsuguuser-修改用户数据) 作为参数，实际上只能够通过该 API 修改 `mainServer` , `displayedServerList` , `shareRoomNumber` 和 `defaultMirrorChart` 字段数据。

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
| `userId` | string? | 用户 ID 。 |
| `platform` | string? | 用户所在平台。 |
| `mainServer` | [Server](#serverid-服务器-id)? | 用户的主服务器模式。 |
| `displayedServerList` | [Server](#serverid-服务器-id)[]? | 用户的默认服务器列表。 |
| `shareRoomNumber` | boolean? | 是否转发该用户的房间号。 `false` 则会忽视来自该用户的房间号。 |
| `defaultMirrorChart` | boolean? | 是否默认生成镜像谱面。 |
| `userPlayerList` | [tsuguUserServerInList](#tsuguuserserverinlist-服务器绑定数据)[]? | 该用户绑定的服务器数据列表。长度必定等于全部服务器数，列表中每一项代表着对应服务器上的绑定数据，下标与 [Server](#serverid-服务器-id) 对应。 |

#### 响应结构

| 字段名 | 数据类型 | 可能的值 | 说明 |
|:------:|:-------:|:-------:|:-----|
| `status` | string | `success` / `failed` | 后端是否成功处理请求。 |
| `data` | string? | - | 后端响应结果。 |

### 请求绑定用户

向后端发送绑定用户的请求。

终结点: `POST /user/bindPlayerRequest`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `platform` | string | - | 用户的平台名称。 |
| `userId` | string | - | 用户的 ID 。 |
| `mainServer` | [Server](#serverid-服务器-id) | - | 要绑定的服务器。 |
| `bindType` | boolean | - | `true` 为绑定玩家， `false` 为进行解绑。 |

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

向后端发送验证绑定用户的请求。

终结点: `POST /user/bindPlayerVerification`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:-----:|:-----|
| `platform` | string | - | 用户的平台名称。 |
| `userId` | string | - | 用户的 ID 。 |
| `mainServer` | [Server](#serverid-服务器-id) | - | 要绑定的服务器。 |
| `playerId` | number | - | 要进行操作的玩家 ID 。 |
| `bindType` | boolean | - | `true` 为绑定玩家， `false` 为进行解绑。 |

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
| `time` | number | - | 房间上传的时间。 |
| `bandoriStationToken` | string? | - | 使用的车站令牌，不传入则使用 Tsugu 的令牌。 |
| `forwardToBandoriStation` | boolean? | `true` | 传入 `false` 时仅保存 Tsugu 房间记录。 |

#### 响应结构

| 字段名 | 数据类型 | 可能的值 | 说明 |
|:------:|:-------:|:-------:|:-----|
| `status` | string | `success` / `failed` | 后端是否成功处理请求。 |
| `data` | string | - | 后端响应结果。若 `status` 为 `success` 则该字段为成功信息，为 `failed` 则为错误原因。 |

### 查询最近房间数据

查询车站里最近的房间数据列表。

终结点: `GET /station/queryAllRoom`

可传入查询参数 `includeBandoriStation=false`，仅返回 Tsugu 房间记录。默认包含后端已启用的 BandoriStation 来源。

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
| `userId` | number | 上传房间号的用户 ID 。 |
| `time` | number | 房间号上传时的时间戳。 |
| `player` | [Player](#player-玩家信息) | 上传用户的默认玩家信息。 |
| `avatarUrl` | string? | 上传房间号的用户头像。 |
| `userName` | string? | 上传房间号的用户名称。 |

##### Player 玩家信息

| 字段名 | 数据类型 | 说明 |
|:------:|:-------:|:-----|
| `id` | number | 玩家 ID 。 |
| `mainServer` | [Server](#serverid-服务器-id) | 服务器 ID 。 |

### 模糊搜索过滤器

向车站上传房间信息。

终结点: `POST /fuzzySearch`

#### 请求结构

| 字段名 | 数据类型 | 默认值 | 说明 |
|:------:|:-------:|:------:|:----|
| `text` | string | - | 将要查询的查询参数。 |

#### 响应结构

| 字段名 | 数据类型 | 可能的值 | 说明 |
|:------:|:-------:|:-------:|:-----|
| `status` | string | `success` / `failed` | 后端是否成功处理请求。 |
| `data` | string | - | 后端响应结果。若 `status` 为 `success` 则该字段为成功信息，为 `failed` 则为错误原因。 |
