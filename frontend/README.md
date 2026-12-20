# 前端

React + Vite 看板。通过 API 网关查询数据和订阅实时推送，展示行情、特征、市场状态、预警和数据血缘。

首个联调页面为「历史行情与事件」，同时推进页面交互与 `data-service` 查询接口。图表、经济日历、原件回查和 OpenMetadata 跳转对应的数据字段见 [首版与前端一起联调](../docs/backend/01-数据服务.md#首版与前端一起联调)。

## 本地开发

在仓库根目录执行以下命令。使用 Node.js 22.22+ 或 24+。pnpm 版本在 `package.json` 中固定。

```sh
rtk proxy pnpm --dir frontend install --frozen-lockfile
rtk proxy pnpm --dir frontend dev
```

打开 `http://127.0.0.1:5173/`，使用已初始化的账号登录后，默认进入「历史行情与事件」。导航栏可切换到「数据目录」和「数据血缘」。构建命令为 `rtk proxy pnpm --dir frontend build`，构建前会运行 TypeScript 检查。

开发服务器将同源 `/api` 和 `/ws` 请求转发到网关。通过 [后端启动说明](../backend/README.md#启动认证注册发现和行情查询) 启用认证与行情 API。默认网关为 `http://127.0.0.1:18080`，Adminer 为 `http://127.0.0.1:18090`。使用其他网关地址时，在 `frontend/.env.local` 中设置 `GUOYUAN_GATEWAY_URL`。数据血缘页默认使用 `http://127.0.0.1:8585`，可通过 `VITE_OPENMETADATA_URL` 设置 OpenMetadata 的公开地址。
