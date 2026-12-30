# 前端

React + Vite 看板。通过 API 网关查询数据和订阅实时推送，展示行情、特征、市场状态、预警和数据血缘。

工作台默认使用白色侧栏，蓝色突出当前栏目和图表，金色标示收藏与数据状态。左侧导航可折叠，侧栏底部的账户菜单可切换深浅主题。行情指标、经济日历、指标观测、数据目录和血缘入口均使用现有历史数据。图表、经济日历、来源定位和 OpenMetadata 跳转对应的数据字段见 [首版与前端一起联调](../docs/backend/01-数据服务.md#首版与前端一起联调)。

## Compose 部署

从仓库根目录执行 `docker compose up --build -d --wait`，打开 `http://127.0.0.1/`。镜像构建时执行 pnpm 安装和正式构建，Nginx 监听 80 端口提供静态页面，并将同源 `/api`、`/ws`、`/swagger-ui.html`、`/v3/api-docs` 转发到 API 网关，将 `/grafana/` 和 `/openmetadata/` 分别转发到 Grafana 与 OpenMetadata。宿主机端口和绑定地址可通过 `GUOYUAN_FRONTEND_PORT`（默认 `80`）与 `GUOYUAN_FRONTEND_BIND`（默认 `0.0.0.0`）调整；Grafana 与 OpenMetadata 路径可通过 `GUOYUAN_GRAFANA_URL`（默认 `/grafana`）和 `GUOYUAN_OPENMETADATA_URL`（默认 `/openmetadata`）覆盖。

## 本地开发

在仓库根目录执行以下命令。使用 Node.js 22.22+ 或 24+。pnpm 版本在 `package.json` 中固定。

```sh
rtk proxy pnpm --dir frontend install --frozen-lockfile
rtk proxy pnpm --dir frontend dev
```

打开 `http://127.0.0.1:5173/`，使用已初始化的账号登录后，默认进入「主页」。在「行情指标」中可以收藏资产、切换资产与日期、按日期查看经济日历及查询指标观测。在「数据目录」中查看已就绪批次与日历质量，或打开「数据血缘」。本地调试「特征分析」时，使用已接通特征服务的网关，并在 `frontend/.env.local` 设置 `VITE_FEATURES_ENABLED=true`。构建命令为 `rtk proxy pnpm --dir frontend build`，构建前会运行 TypeScript 检查。

登录后从侧栏打开「资讯」（`/content`）。右上角可切换分栏阅读、紧凑表格和资讯卡片，三种布局共用筛选、搜索和详情。关键词搜索需启动 [资讯索引](../backend/data-service/README.md#资讯查询)。

开发服务器将同源 `/api` 和 `/ws` 请求转发到网关。通过 [后端启动说明](../backend/README.md#启动认证注册发现和行情查询) 启用认证与行情 API。默认网关为 `http://127.0.0.1:18080`，Adminer 为 `http://127.0.0.1:18090`。使用其他网关地址时，在 `frontend/.env.local` 中设置 `GUOYUAN_GATEWAY_URL`。数据血缘页默认指向同源 `/openmetadata`，本地 Vite 直连独立实例时可通过 `VITE_OPENMETADATA_URL` 设置公开地址。
