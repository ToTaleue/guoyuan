# 后端

Spring Boot 多模块项目。网关对接前端，各服务负责认证、查询、规则执行和推送。

- [API 网关](api-gateway/README.md)
- [认证与权限服务](auth-service/README.md)
- [数据服务](data-service/README.md)
- [特征服务](feature-service/README.md)
- [预警服务](alert-service/README.md)
- [WebSocket 推送服务](push-service/README.md)

## 启动认证、注册发现和行情查询

在仓库根目录准备历史数据包后，把 `GUOYUAN_AUTH_ADMIN_USERNAME` 和 `GUOYUAN_AUTH_ADMIN_PASSWORD` 加入本地 `.env`，或在当前 shell 导出这两个变量。首次启动用这组凭据在 MySQL 中初始化管理员。管理员登录后可通过 `POST /api/auth/accounts` 为其他人开通普通账号。

```sh
rtk proxy docker compose -f docker-compose.warehouse.yml up --build -d --wait
```

前端由 Nginx 提供，监听 `127.0.0.1:18000`。网关监听 `127.0.0.1:18080`，Nacos 控制台监听 `127.0.0.1:18880`，Adminer 监听 `127.0.0.1:18090`。认证和行情服务在 Compose 内网注册到 Nacos，由网关按服务名转发。服务配置从 `application.yml` 和环境变量读取。

通过网关向 `POST /api/auth/login` 发送包含 `username` 和 `password` 的 JSON。用响应中的 `accessToken` 设置 `Authorization: Bearer <accessToken>`，即可请求 `GET /api/data/assets` 和 `GET /api/data/assets/1/daily`。前端 Vite 开发服务器默认把 `/api` 转发到该网关。

## Swagger UI

Compose 启动后，打开默认网关地址 `http://127.0.0.1:18080/swagger-ui.html`。顶部可切换认证服务和数据服务，OpenAPI JSON 地址分别为 `/v3/api-docs/auth` 和 `/v3/api-docs/data`。

在认证服务的 `POST /api/auth/login` 获取 `accessToken`。切换到数据服务，点击 **Authorize** 并粘贴令牌，即可从页面调用查询接口。

## 本机构建与测试

使用 JDK 25。在仓库根目录运行以下命令。

```sh
rtk proxy backend/mvnw -f backend/pom.xml verify
```

测试使用内存数据库和本地 HTTP 样本，可独立于 Compose 运行。JaCoCo 按模块生成行覆盖率报告。

- [数据服务覆盖率](data-service/target/site/jacoco/index.html)
- [API 网关覆盖率](api-gateway/target/site/jacoco/index.html)

仅启动历史数据仓库时运行 `docker compose -f docker-compose.warehouse.yml up --build -d --wait adminer`，联合演示 OpenMetadata 时启用 `lineage` profile。
