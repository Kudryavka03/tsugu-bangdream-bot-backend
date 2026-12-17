# Tsugu 接入 bangdream-predict

`ycx` 保留 Tsugu 的实测档线，预测直连 `127.0.0.1:8000`。[扩展入口](tsugu_app.py) 给上游 FastAPI 增加 `GET /api/predict?server=3&id=332&tier=1000`，与原生 `/predictions/{event_id}`、`/health` 共用同一个模型实例、日程和更新任务。不修改上游源码，不转发 HTTP 请求，也不依赖旧 `predict/server.py` 的网站。

国服当期活动开场满 24 小时后，`ycx`、`ycxall`、对比图和历史列表都按档位优先使用模型预测。模型不支持该档、缺少观测、请求超时、响应无效或实测已超过模型终值时，只有该档回退到原有回归预测。两种预测都不可用时显示「数据不足」，不借用相邻档位的分数。

档线详情和对比图中的细横线标示模型当前预测的结算 PT，和预测虚线终点等高。历史曲线只画到最近一次预测；若实测已超过终值或预测失效，不再画模型参考线。全档总览只绘制实测和未来段，回退时从本档实测尾点连到回归终值。

## 准备模型

在 Tsugu-Backend 根目录执行 `git submodule update --init -- bangdream-predict`，取得本项目锁定的[上游版本](https://github.com/yyf-0404/bangdream-predict)和 `saved_models/conditional-curve.npz`，无需重新训练。用独立的 Python 3.11 虚拟环境安装下列依赖，默认 `.npz` 推理不需要 TensorFlow 或 Keras：

```sh
python -m pip install numpy==1.26.4 scipy==1.11.4 'holidays>=0.95' 'requests>=2.32.0' 'fastapi>=0.136.0' 'uvicorn>=0.46.0' tzdata
```

## Windows 启动

在已激活虚拟环境的 PowerShell 中，从仓库根目录执行。保持工作目录为 `bangdream-predict/` 以读取权重和缓存。`--app-dir ..` 让 Uvicorn 从上一级导入 `predict.tsugu_app`，不要把旧模型目录 `predict/` 本身加到导入路径首位。

```powershell
cd .\bangdream-predict
$env:MKL_NUM_THREADS='1'
$env:OPENBLAS_NUM_THREADS='1'
$env:OMP_NUM_THREADS='1'
python -B -u -X utf8 -m uvicorn predict.tsugu_app:app --app-dir .. --host 127.0.0.1 --port 8000
```

根目录 `.env` 中设置 `TSUGU_PREDICT_URL=http://127.0.0.1:8000` 后重启后端。若启动环境已导出同名变量，以启动环境为准。要切回旧模型，将地址改为 `http://127.0.0.1` 并重启；设为空串会禁用模型。

## Linux / systemd

[服务配置](systemd/) 假定后端服务名为 `tsugu-backend.service`。新模型使用 `tsugu-predict.service`（本机 8000 端口）。如果旧看板已占用该服务名，先将旧单元改名为 `tsugu-predict-legacy.service`，保留原用户、目录和 80 端口，再安装新单元。不要同时启动两个使用同一缓存的新模型进程。

1. 在 `/opt/tsugu-forecast/` 下将上游子模块内容放在 `bangdream-predict/`，虚拟环境建在 `venv/`，并安装上述推理依赖。
2. 建立无登录权限的系统用户 `tsugu-forecast`，预建 `bangdream-predict/datasets/` 和 `bangdream-predict/service/cache_data/` 并仅授予它这两个目录的写权限。
3. 按以下顺序安装，先验证模型，再切换后端（示例活动 ID 需改为当期）。确保后端的 `EnvironmentFile` 没有覆盖 `TSUGU_PREDICT_URL`。

```sh
# 从仓库根目录执行。启动后自动下载并计算，不需要用 HTTP 请求预热。
sudo install -Dm 644 predict/tsugu_app.py /opt/tsugu-forecast/predict/tsugu_app.py
sudo install -m 644 predict/systemd/tsugu-predict.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable tsugu-predict
sudo systemctl restart tsugu-predict
curl -fsS --retry 5 --retry-connrefused http://127.0.0.1:8000/health
# 首批预测完成后，检查当期有观测的档位（示例活动须已开打满 24 小时）。
curl -fsS 'http://127.0.0.1:8000/api/predict?server=3&id=332&tier=1000'

sudo install -Dm 644 predict/systemd/tsugu-backend.service.d/40-forecast.conf /etc/systemd/system/tsugu-backend.service.d/40-forecast.conf
sudo systemctl daemon-reload
sudo systemctl restart tsugu-backend
```

回退时仅移除本次安装的 `40-forecast.conf`，执行 `systemctl daemon-reload` 并重启后端。未设置预测地址时默认请求原来的 80 端口。新模型不可用时，Tsugu 保留实测和自身回归预测，不会混用两个模型的历史。

## 后台预测与缓存

默认 `.npz` 模型由 FastAPI 扩展接管启动，复用上游的一个后台更新线程。服务启动后立即刷新国服日程和进行中活动的全档实测，此后每 **30 分钟** 执行一轮，从每轮开始计时，不额外累加下载和推理耗时。没有查询也会更新。前 24 小时只采集；公示时间和模型开打时间都满 24 小时后，每轮回放历史并执行一次全档实时推理，整批就绪后替换内存缓存。

`/api/predict` 只读取本期、本档的缓存，不触发下载、推理或等待后台任务。缓存从 `asOf` 起有效 **30 分钟**，命中不续期。更新期间仍可读取上批有效结果；启动未就绪、缓存到期、观测超时或缺档时，Tsugu 使用原有回归预测。失败不覆盖有效结果，下一轮自动重试。活动结束、日程变更或进程重启后不复用旧结果。原生 `/predictions/{event_id}` 仍按上游逻辑独立计算，不用于预热。

## 看结果

下例是国服第 332 期 T1000。换期时，手动检查要换成当期 ID；Tsugu 查询会自动传 ID。`/health` 只表示权重加载完成，不代表首批预测已就绪。检查后台结果时直接查看 `/api/predict` 的 `asOf`（本次起报时间）和 `observedUntil`（共同观测锚点）。

```powershell
curl.exe --noproxy "*" "http://127.0.0.1:8000/health"
$m = Invoke-RestMethod 'http://127.0.0.1:8000/predictions/332?server=3&tier=1000'
$m.history | Select-Object -Last 3
$m.latest_slice.prefix_curve | Select-Object -Last 3
$t = Invoke-RestMethod 'http://127.0.0.1:8000/api/predict?server=3&id=332&tier=1000'
$t.prediction
$t.history[-1]
$t.cutoffs[-1]
```

- `history`：本期每次计划起报时预测的**结算 PT**，可以上调或下调。模型按当时已可见的实测回放，补录数据或更换权重后可能变化，不是不可变的实盘发布记录。
- `latest_slice.prefix_curve`：从最新共同观测锚点之后到结算，每半小时的**累计 PT**。终值取 `total_sum_hat`，不是最后一次定时回放，也不是分段增量 `y_hat`。开打满 24 小时且重点档位观测足够后才有预测，活动结束后原生接口可保留历史，但 `latest_slice` 为空。
- Tsugu 对国服配置中的所有活动档位尝试 `/api/predict`，扩展按上游 `is_supported_tier` 校验该期档位。例如当前模型不含 T40000，该档返回 404，由 Tsugu 使用原预测。T10 仍是独立的前十榜单。
- 原生逐档查询本来也是先联合推理再提取一列。模型、观测和起报时间相同时，共享计算不会改变各档结果。缓存期内即使上游有新观测，也保留本次的 `asOf` 和 `observedUntil`，不冒充新预测。单档无预测时仅该档回退。
- `cutoffs` 按查询时刻裁掉已过去的点；`history` 每半小时保留一个结算预测，起报所在时段用该次预测代替计划回放，早先回放标为 `replay: true`。最后一条历史、曲线终点和 `prediction` 的 PT 一致。
- 模型用实际开打时间和整点网格，Tsugu 用日程原值。第 332 期公示时间是北京时间 13:00，模型从 15:00 起算；扩展把模型 23:00:00 的最后一个点对齐到日程 22:59:59，不整体平移曲线或更改分数。日程不一致超过这一秒、观测锚点滞后超过 75 分钟时不提供该预测。

## 离线测试

在开发环境额外安装 `httpx2`（供 FastAPI `TestClient` 使用）。在 `bangdream-predict/` 下执行 `PYTHONPATH=.. python -B -m unittest predict.tsugu_app_test`。PowerShell 先执行 `$env:PYTHONPATH='..'`，再运行同一条 Python 命令。测试不启动下载任务。

## 回看指定时间的整条预测

HTTP 的 `history` 只保存历次终值，不能把它当作累计曲线。需要还原某次起报的全部点时，在模型已下载本期档线后，用上游 [ConditionalPredictor.predict_as_of](../bangdream-predict/service/conditional_predictor.py) 传入活动 ID 和该条 `history.time`（Unix 毫秒）。按 `ranks` 找到目标档、确认 `anchor_mask` 有效后，`pred_cutoff` 对应列就是当时预测的累计分。也可以用上游 `latest_slice` 把该结果转为带时间戳的 `prefix_curve`。这是离线回放，不是一个新的 HTTP 接口。
