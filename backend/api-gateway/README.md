# API 网关

Spring Cloud Gateway 是看板的统一入口。`POST /api/auth/login`、`POST /api/auth/demo`、`POST /api/auth/accounts`、`GET /api/auth/login-options` 和 `GET /api/auth/jwks` 转发到 `lb://auth-service`，`/api/data/**` 转发到 `lb://data-service`。网关从 Nacos 取得服务实例，使用认证服务的 JWKS 校验令牌签名，并检查签发方、受众与有效期。

通过 [后端启动说明](../README.md#启动认证注册发现和行情查询) 启动。前端使用同源 `/api` 路径访问，行情请求使用 `Authorization: Bearer <accessToken>`。

数据资产、质量、源文件、血缘、回放链路状态与 `/api/monitoring/**` 仅允许 `ADMIN` 访问。回放启动和重置允许所有已认证用户。Prometheus 查询通过 `/api/monitoring/prometheus/**` 转发至 `/api/v1/**`，网关剥离认证与 Cookie 请求头。

## Sentinel 限流

网关内嵌 Sentinel，启动时加载限流规则。请求指标可通过工作台运行监控查询。默认按网关实例、路由统计 QPS，超过额度返回 HTTP `429`。

| 路由 | QPS | 配置变量 |
| --- | ---: | --- |
| `auth-login`（密码登录和体验登录共享） | 5 | `GUOYUAN_LOGIN_QPS` |
| `auth-service` | 20 | `GUOYUAN_AUTH_QPS` |
| `data-service` | 100 | `GUOYUAN_DATA_QPS` |

修改环境变量并重新创建网关容器可调整流控阈值。开发环境可通过 `GUOYUAN_SENTINEL_DASHBOARD` 接入自行部署的控制台。
