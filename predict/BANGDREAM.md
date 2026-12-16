# Tsugu 接入 bangdream-predict

`ycx` 继续用 Tsugu 自己的实测档线。在本机，Tsugu 请求 `127.0.0.1:18080` 的 [Caddy 配置](Caddyfile.bangdream)，由它读取 `127.0.0.1:8000` 的模型预测和同一份活动日程。旧 `predict/server.py` 的网站和接口不变，不是新模型的数据源。两个新端口都只监听回环地址。

档线详情和对比图中的细横线标示模型当前预测的结算 PT，和预测虚线终点等高。历史曲线只画到最近一次预测；若实测已超过终值或预测失效，不再画参考线。

## 准备模型

在 Tsugu-Backend 根目录执行 `git submodule update --init -- bangdream-predict`，取得本项目锁定的[上游版本](https://github.com/yyf-0404/bangdream-predict)和 `saved_models/conditional-curve.npz`，无需重新训练。使用标准版 Caddy 2（已验证 2.11.9）和独立的 Python 3.11 虚拟环境。默认 `.npz` 推理只需安装下列依赖，不需要训练用的 TensorFlow 或 Keras：

```sh
python -m pip install numpy==1.26.4 scipy==1.11.4 'holidays>=0.95' 'requests>=2.32.0' 'fastapi>=0.136.0' 'uvicorn>=0.46.0' tzdata
```

## Windows 启动

从仓库根目录打开两个 PowerShell 窗口。把示例中的 Python 和 Caddy 路径替换成本机路径，已启动的服务不必重复运行。

**1. 模型**：工作目录必须是上游目录，模型在这里保存日程、实测和回放缓存。

```powershell
cd .\bangdream-predict
$env:MKL_NUM_THREADS='1'
$env:OPENBLAS_NUM_THREADS='1'
$env:OMP_NUM_THREADS='1'
..\cache\tsugu-forecast-local\py\Scripts\python.exe -B -u -X utf8 -m uvicorn service.app:app --host 127.0.0.1 --port 8000
```

**2. 网关**：留在仓库根目录，配置会读取相对路径 `bangdream-predict/datasets/raw/events_all.json`。

```powershell
.\cache\tsugu-forecast-local\caddy\caddy.exe run --config .\predict\Caddyfile.bangdream
```

**3. Tsugu**：根目录 `.env` 中设置 `TSUGU_PREDICT_URL=http://127.0.0.1:18080` 后重启后端。若启动环境已导出同名变量，以启动环境为准。要切回旧模型，将地址改为 `http://127.0.0.1` 并重启；设为空串会禁用模型。两个独立服务均可用 Ctrl+C 停止。

## Linux / systemd

[服务配置](systemd/) 假定后端服务名为 `tsugu-backend.service`，模型和网关共用 `/opt/tsugu-forecast` 目录。不要启动第二份模型进程写入同一缓存。

1. 将上游子模块内容放在 `bangdream-predict/`，Caddy 可执行文件放到 `bin/caddy`，网关配置放在 `predict/Caddyfile.bangdream`，虚拟环境建在 `venv/`。以上路径均相对于 `/opt/tsugu-forecast`。
2. 建立无登录权限的系统用户 `tsugu-forecast`，预建 `bangdream-predict/datasets/` 和 `bangdream-predict/service/cache_data/` 并仅授予它这两个目录的写权限。网关使用动态用户，需要读取日程文件。
3. 按以下顺序安装，先验证网关，再切换后端（示例活动 ID 需改为当期）。确保后端的 `EnvironmentFile` 没有覆盖 `TSUGU_PREDICT_URL`。

```sh
# 从仓库根目录执行。首次下载、重建回放时，先直连 8000 预热。
sudo install -m 644 predict/systemd/*.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now tsugu-bangdream-predict tsugu-forecast-gateway
curl -fsS --retry 5 --retry-connrefused http://127.0.0.1:8000/health
curl -fsS 'http://127.0.0.1:8000/predictions/332?server=3&tier=1000' -o /dev/null
curl -fsS 'http://127.0.0.1:18080/api/predict?server=3&id=332&tier=1000'

sudo install -Dm 644 predict/systemd/tsugu-backend.service.d/40-forecast.conf /etc/systemd/system/tsugu-backend.service.d/40-forecast.conf
sudo systemctl daemon-reload
sudo systemctl restart tsugu-backend
```

回退时仅移除本次安装的 `40-forecast.conf`，执行 `systemctl daemon-reload` 并重启后端。未设置预测地址时默认请求原来的 80 端口。新模型不可用时，Tsugu 保留实测和自身回归预测，不会混用两个模型的历史。

## 看结果

下例是国服第 332 期 T1000。换期时，手动检查要换成当期 ID；Tsugu 查询会自动传 ID。`/health` 只表示权重加载完成。首次下载、重建历史期间，可能超过 Tsugu 的 1.2 秒超时；可以先直接查一次模型接口预热。无可用模型时，Tsugu 仍可查询实测和原有回归预测。

```powershell
curl.exe --noproxy "*" "http://127.0.0.1:8000/health"
$m = Invoke-RestMethod 'http://127.0.0.1:8000/predictions/332?server=3&tier=1000'
$m.history | Select-Object -Last 3
$m.latest_slice.prefix_curve | Select-Object -Last 3
$t = Invoke-RestMethod 'http://127.0.0.1:18080/api/predict?server=3&id=332&tier=1000'
$t.prediction
$t.history[-1]
$t.cutoffs[-1]
```

- `history`：本期每次计划起报时预测的**结算 PT**，可以上调或下调。模型按当时已可见的实测回放，补录数据或更换权重后可能变化，不是不可变的实盘发布记录。
- `latest_slice.prefix_curve`：从最新共同观测锚点之后到结算，每半小时的**累计 PT**。终值取 `total_sum_hat`，不是最后一次定时回放，也不是分段增量 `y_hat`。开打满 24 小时且重点档位观测足够后才有预测，活动结束后原生接口可保留历史，但 `latest_slice` 为空。
- 网关只适配 Tsugu 已使用的国服当期 T20、T50、T100、T500、T1000、T1500、T2000。`cutoffs` 仅返回未来点；`history` 每半小时保留一个结算预测，当前时段用实时起报代替计划回放，早先回放标为 `replay: true`。最后一条历史、曲线终点和 `prediction` 的 PT 一致。没有虚构 `low/high` 区间，也没有替换旧网站的看板。
- 模型用实际开打时间和整点网格，Tsugu 用日程原值。第 332 期公示时间是北京时间 13:00，模型从 15:00 起算；网关把模型 23:00:00 的最后一个点对齐到日程 22:59:59，不整体平移曲线或更改分数。日程不一致超过这一秒、观测锚点滞后超过 75 分钟时不提供该预测。

## 回看指定时间的整条预测

HTTP 的 `history` 只保存历次终值，不能把它当作累计曲线。需要还原某次起报的全部点时，在模型已下载本期档线后，用上游 [ConditionalPredictor.predict_as_of](../bangdream-predict/service/conditional_predictor.py) 传入活动 ID 和该条 `history.time`（Unix 毫秒）。按 `ranks` 找到目标档、确认 `anchor_mask` 有效后，`pred_cutoff` 对应列就是当时预测的累计分。也可以用上游 `latest_slice` 把该结果转为带时间戳的 `prefix_curve`。这是离线回放，不是一个新的 HTTP 接口。
