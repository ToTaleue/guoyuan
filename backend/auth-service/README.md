# 认证与权限服务

| 接口 | 行为 |
| --- | --- |
| `POST /api/auth/login` | 接收 `username` 和 `password`，成功返回 `accessToken`、`tokenType`、`expiresIn` 和 `roles`。错误凭据返回 `401`。 |
| `GET /api/auth/login-options` | 返回 `demoLoginEnabled`，供登录页决定是否显示只读体验入口。 |
| `POST /api/auth/demo` | 无需请求体，成功时返回与密码登录相同的会话结构。体验令牌使用 `demo-viewer` 主体、`USER` 角色及空权限列表。入口关闭时返回 `403`。 |
| `POST /api/auth/accounts` | 要求 `Authorization: Bearer <accessToken>`，且令牌含 `account:manage`。接收 `username` 和 `password`，以 `USER` 角色创建账号并返回 `201`。普通用户调用返回 `403`，重复用户名返回 `409`。 |
| `GET /api/auth/jwks` | 提供公钥供网关验签。 |

用户名区分大小写，长度为 1 至 64 个字符。密码长度为 15 至 256 个字符，数据库保存密码哈希。账号 JWT 的 `sub` 是稳定的账号 ID，`permissions` 是有效权限列表。令牌默认有效期为 15 分钟。签名密钥在进程启动时生成，重启后客户端需重新登录。

## 启动

首次启动在仓库根目录的本地 `.env` 或当前 shell 中设置 `GUOYUAN_AUTH_ADMIN_USERNAME` 和 `GUOYUAN_AUTH_ADMIN_PASSWORD`，用于在 MySQL 中初始化首个管理员。管理员和普通账号都会随 MySQL 数据卷保留。升级原先的单账号部署时，使用新变量初始化管理员，并按需通过开通接口重建原演示账号。通过[后端启动说明](../README.md#启动认证注册发现和行情查询)启动全链路。

认证服务默认关闭体验登录。交付 Compose 默认开启，设置 `GUOYUAN_DEMO_LOGIN_ENABLED=false` 后重新创建认证服务即可关闭入口，无需重建镜像。会话接口和登录选项均返回 `Cache-Control: no-store`。

单独调试时，先启动 Compose 的数据库初始化服务，再在当前 shell 导出管理员变量后运行 Maven。认证服务默认监听 `127.0.0.1:18084`。在本机运行认证服务时也需要导出 `.env` 中的 `GUOYUAN_AUTH_MYSQL_PASSWORD`。

```sh
rtk proxy docker compose up --build auth-db-init
rtk proxy backend/mvnw -f backend/auth-service/pom.xml spring-boot:run
```
