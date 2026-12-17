# Tsugu 国服活动档线服务

服务同时提供七档看板、TsuguBot 预测接口和半小时定时更新。使用 Python 3.11，在 `predict/` 内运行。使用已训练的压缩包时保留其中的 `outputs/`、`data/`、`web/` 及同级文件。

```sh
python -m pip install -r requirements.txt
python -X utf8 server.py
```

默认监听 `0.0.0.0:80`。本机打开 [档线看板](http://127.0.0.1/)，也可以 [直接选 T1500](http://127.0.0.1/?tier=1500)。保持进程运行即可。使用终端运行时可按 Ctrl+C 停止。只供本机访问时可指定 `--host 127.0.0.1`。端口被占用或没有低端口权限时可用 `--port 8080` 并相应调整后端地址。部署也可设置 `PREDICT_HOST`、`PREDICT_PORT`。服务只提供 HTTP，未配置域名、TLS、端口转发或系统开机启动。

若从干净的 Git 仓库开始，先按 [训练文档](README.md#更新数据与训练) 生成本地训练数据和模型，再启动。只查看新鲜的本地快照时可用 `python server.py --offline`，此模式不启动采集任务。服务端只公开白名单中的前端文件、当期活动卡面和只读数据接口。请勿把整个项目目录作为静态文件根目录。

## 运行周期

- 北京时间每小时的 00 分和 30 分更新，启动时若本半小时已有有效快照就复用，否则立即更新。整点任务需等待采集、推理和校验完成，期间网页与 API 仍能读取上一份有效结果。失败后 5 分钟内重试。
- 任务调用 [feed.py](FEED.md) 自动采集三源实测，结榜后按需重训。原始采集保留其他档位作为模型特征，服务仅公开 T20、T50、T100、T500、T1000、T1500 和 T2000。请单实例运行，避免再用其他计划任务同时写相同目录。
- 预测只面向进行中的国服活动。开场后前 24 小时只采集实测数据，之后按整点或半点发布。无可用档线、预测超过 75 分钟或活动到达结束时间时不返回旧预测。缺档单独列入 `unavailable`。目前只有国服训练数据，其他区服请求返回 404。
- 发布时校验区服、活动、档位、预测批次与结算时刻，同一批次合并为 `outputs/service/<server>/<id>.json` 后原子替换。看板每 30 秒检查发布版本；七档数据一次载入，切换不触发新的预测。
- 服务自动更新活动和基础资料。国服排期未齐时参考日服活动次序与天数，国服时间公布后自动校正。临时排期显示“排期暂估”，状态接口中的 `event.scheduleEstimated` 为 true，不把暂估结榜数据用于训练。
- 活动图采用当期首张特效卡的特训卡面。优先使用本地缓存，缺失时按 Bestdori 资源名请求，取不到时使用渐变背景。

## TsuguBot 配置

同机使用默认地址，无需额外配置。分机时在 Tsugu 后端 `.env` 设置 `TSUGU_PREDICT_URL`，值为预测服务根地址，例如 `http://predict:80`。设为空字符串禁用。部署修改后的 TypeScript 后端时，从项目根目录执行 `npm run build` 后使用原方式启动或重启后端。预测服务是独立进程。

`ycx`、`ycxall`、对比图及历史列表中的活动逐项判断。开场即可查询实时分数线、时速和实测曲线。满 24 小时后才计算并展示预测线、线性外推和模型预测。国服当期活动的所有档位都会尝试请求预测，前提是请求区服与实际区服一致。本文的旧看板服务只提供七档；[bangdream-predict 扩展](BANGDREAM.md) 则按上游该期支持的档位返回。超时 1.2 秒、缺档、无数据或返回键不匹配时，该档保留实测并回退到原有回归预测。已结榜、未开场、歌榜及月榜不取此模型。后端根据自己的最新实测点实时裁剪虚线，跳过已经覆盖的时间段和低于当前 PT 的点，时间轴对比图采用相同偏移。

## 只读接口

所有时间戳单位均为 Unix 毫秒，PT 是累计值。活动 ID 可用 `id`、`event`、`eventId` 中的一个，重复参数返回 400。

| GET 路径 | 内容 |
|---|---|
| [`/api/health`](http://127.0.0.1/api/health) | 任务状态、当前活动、下次更新时间、最近成功发布的时间 |
| [`/api/current?server=3`](http://127.0.0.1/api/current?server=3) | 先读取 `event.id` 和 `status`，无活动时 `event` 为 null |
| `/api/board?server=3&id=332` | 七档、实测末点、终值、经验区间、时速、未来曲线和历次预测。网页实测数据按 5 分钟抽稀 |
| `/api/predict?server=3&id=332&tier=1000` | TsuguBot 单档预测，不混入实测 |
| `/api/tracker/data?server=3&event=332&tier=1000` | 同一单档预测的兼容路径 |

示例活动 332 只在该期有效。可用下面的 Python 示例自动查询当期。

```python
import requests
root = "http://127.0.0.1"
state = requests.get(root+"/api/current", params={"server":3}, timeout=3).json()
if state["status"] == "ready":
    args = {"server":3, "id":state["event"]["id"], "tier":1000}
    result = requests.get(root+"/api/predict", params=args, timeout=3).json()
    if result["result"]:
        print(result["prediction"], result["cutoffs"][-1])
```

单档成功响应包含 `result`、`server`、`id`、`eventId`、`tier`、`startAt`、`endAt`、`asOf`、`observedUntil`、`prediction`、`low`、`high`、`cutoffs` 与 `history`。

- `cutoffs` 是推算的未来累计 PT 路径，每个点形如 `{"time":1797406200000,"ep":650000}`。步长 30 分钟，最后一段可以更短以精确对齐结榜。末点 EP 等于 `prediction`。
- `history` 是“预测终值变化”。每个点的 `time` 表示作出预测的时间，`ep` 是该次预测曲线最右端的结榜 PT。取相邻点的 `ep` 之差即可得到此次上调或下调幅度。最后一个点与本次 `prediction` 一致。
- 从活动开始划分 30 分钟时段，优先保留每段最后一次实盘发布，时间保留到实际发布毫秒。缺失时从开场满 24 小时起，用当前模型和截至该时点的实测输入重算，标记 `replay: true`。回放只用于展示，不回写实盘账本，也不作为训练真值。
- [T500 终值变化](http://127.0.0.1/?tier=500&view=history) 横轴覆盖 0–100% 活动进度，选择“已进行”可放大已发生时段。尚无有效预测或未来的时点不填数。TsuguBot 单档与对比图用绿色等独立颜色绘制这条线，全档总览保留各档实测与未来曲线。
- 失败响应为 `{"result":false,"error":"错误码"}`。参数不合法返回 400，错服、非当期或无此档返回 404，尚无新鲜预测返回 503。

## 验证

在此目录执行 `python -B -m unittest discover`。在完整 Tsugu 仓库中，服务在线且当期有有效预测时，从根目录执行 `node predict/check-bot.cjs 1000`，可用真实 HTTP、实测归档和 Chart.js 生成联调图。该脚本依赖仓库的 Node 模块。
