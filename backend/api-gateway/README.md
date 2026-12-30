# API 网关

Spring Cloud Gateway 是看板的统一入口。`POST /api/auth/login`、`POST /api/auth/demo`、`POST /api/auth/accounts`、`GET /api/auth/login-options` 和 `GET /api/auth/jwks` 转发到 `lb://auth-service`，`/api/data/**` 转发到 `lb://data-service`。网关从 Nacos 取得服务实例，使用认证服务的 JWKS 校验令牌签名，并检查签发方、受众与有效期。

通过 [后端启动说明](../README.md#启动认证注册发现和行情查询) 启动。前端使用同源 `/api` 路径访问，行情请求使用 `Authorization: Bearer <accessToken>`。

## Sentinel 限流

Compose 启动 Sentinel Dashboard（默认 `http://127.0.0.1:18885`，账号为 `GUOYUAN_SENTINEL_USERNAME`（默认 `sentinel`），密码来自 `.env` 的 `GUOYUAN_SENTINEL_PASSWORD`）。网关自动上报路由指标。默认按网关实例、路由统计 QPS，超过额度返回 HTTP `429`。

| 路由 | QPS | 配置变量 |
| --- | ---: | --- |
| `auth-login`（密码登录和只读体验共享） | 5 | `GUOYUAN_LOGIN_QPS` |
| `auth-service` | 20 | `GUOYUAN_AUTH_QPS` |
| `data-service` | 100 | `GUOYUAN_DATA_QPS` |

控制台可动态修改网关流控规则，重启网关恢复配置中的默认值。熔断规则后续依据服务性能数据配置。
