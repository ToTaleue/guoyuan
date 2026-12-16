# API 网关

Spring Cloud Gateway 是看板的统一入口。`POST /api/auth/login`、`POST /api/auth/accounts` 和 `GET /api/auth/jwks` 转发到 `lb://auth-service`，`/api/data/**` 转发到 `lb://data-service`。网关从 Nacos 取得服务实例，使用认证服务的 JWKS 校验令牌签名，并检查签发方、受众与有效期。

通过 [后端启动说明](../README.md#启动认证注册发现和行情查询) 启动。前端使用同源 `/api` 路径访问，行情请求使用 `Authorization: Bearer <accessToken>`。
