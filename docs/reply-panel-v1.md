# Tsugu 聊天回复协议 v1

主端口的聊天查询根据**整条回复**选择格式。客户端可以继续以二进制接收 HTTP 响应，先看状态码和 `Content-Type`，再决定怎样解码。

| 条件 | 处理方式 |
| --- | --- |
| HTTP 200，`application/json`，对象的 `type` 为 `panel`、`version` 为 `1` | 按下面的布局渲染文字和按钮 |
| HTTP 200，`application/octet-stream` | 用原有 MessagePack 解码器处理整包，保留文字、图片、音频、文件的顺序 |
| 其他 JSON 结构或非 200 响应 | 沿用相应接口的解析及鉴权逻辑 |

媒体类型比较时忽略 `;` 后面的字符集参数。只要有一项媒体，整包都保持原格式。仅含文字时，无论是正常查询、待选择的候选项、查无结果还是参数错误，均可收到面板。旧版接入方可带请求头 `X-Tsugu-Reply-Format: msgpack` 沿用旧文字包及错误图。

## 例子

主端口 POST `/searchEvent`，请求体为 `{"displayedServerList":[3,0],"mainServer":3,"text":"99999999","useEasyBG":true,"compress":true}`。找不到活动时，第一行放两个快捷查询，第二行放重新输入按钮。

```json
{
  "type": "panel",
  "version": 1,
  "code": 404,
  "title": "未找到结果",
  "description": "活动不存在",
  "rows": [
    [
      { "label": "当前活动", "command": "查活动 now" },
      { "label": "活动日历", "command": "活动日历" }
    ],
    [
      { "label": "重新输入", "command": "查活动 ", "prefillOnly": true }
    ]
  ],
  "fallback": "错误: 活动不存在"
}
```

## 渲染约定

- `code` 是提示的业务状态。200 表示查询结果或需要选择，400、422 表示输入有误，404 表示未找到，500 表示服务异常。提示本身通过 HTTP 200 返回。客户端按字段渲染即可，无需按状态码重建按钮。
- `title` 和 `description` 是纯文本。保留换行，在 Markdown 或富文本中先按目标平台的规则转义。
- `rows` 固定为二维数组。外层从上到下，内层从左到右。空数组表示只发送正文。不要根据文案推断额外按钮。
- 按钮的 `label` 是显示文字，`command` 是不带机器人前缀的聊天指令，前端按当前会话补一次前缀。仅响应用户主动点击，收到回复时不执行指令。
- 可选的 `prefillOnly: true` 要求只填入输入框，保留末尾空格，等待用户编辑和发送。省略时按平台和会话策略处理，群聊仍可只预填。
- 无法使用按钮、版本未知或按钮发送失败时，显示 `fallback` 纯文本。一次查询只发送一次结果，不重复请求后端。
- 现有 Koishi 前端可将 v1 面板作为 `QQPanel` 传给 `replyWithActions(session, config, [], panel)`。传入的消息列表留空。纯文字可直接显示 `description`。

## 联调样例

| POST 路径 | 请求 JSON | 预期 |
| --- | --- | --- |
| `/searchEventName` | `{"mainServer":3,"displayedServerList":[3,0],"text":"326"}` | 正常文字，`rows: []` |
| `/cutoffSong` | `{"mainServer":3,"eventId":317,"tier":"all"}` | 每首歌一行，首项指令为 `gball 757 317 cn` |
| `/cutoffDetail` | `{"mainServer":3,"eventId":326,"tier":997}` | 推荐最近的可用档线，指令为 `ycx 1000 326 cn` |
| `/searchEvent` | `{"mainServer":3,"displayedServerList":[3,0],"text":"300-330","useEasyBG":true,"compress":true}` | 原 MessagePack 图片包 |

歌榜和档线按钮使用路由返回的 `rankingHint`、`validTiers`。主端口默认请求这些提示。没有对应数据时仍可返回纯文字面板。前端无需再解析提示文字或重复生成档位、选曲按钮。

## 保持原协议的接口

旧版监听端口、非 POST 请求和 HTTP 401 鉴权失败沿用原协议。独立数据接口也保留原来的状态码和响应结构，包括 `/user`、`/station`、`/fuzzySearch`、`/currentEvents`、`/teamBuildDetail`、`/calcResult`、`/searchComposition`、`/cutoffCache/append`、`/cutoffCache/latest`。
