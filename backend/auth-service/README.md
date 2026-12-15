# 认证与权限服务

`POST /api/auth/login` 接收 `username` 和 `password`，登录成功返回 `accessToken`、`tokenType`、`expiresIn` 和 `roles`，错误凭据返回 `401`。`GET /api/auth/jwks` 提供公钥供网关验签。

开发环境用 `GUOYUAN_AUTH_USERNAME` 和 `GUOYUAN_AUTH_PASSWORD` 配置一个账号，用 `GUOYUAN_AUTH_ROLE` 指定 `USER` 或 `ADMIN`，令牌默认有效期为 15 分钟。签名密钥在进程启动时生成，重启后客户端需重新登录。通过 [后端启动说明](../README.md#启动认证注册发现和行情查询) 启动全链路。

单独调试时，在当前 shell 导出用户名和密码后，从仓库根目录执行以下命令。服务默认监听 `127.0.0.1:18084`。

```sh
rtk proxy backend/mvnw -f backend/auth-service/pom.xml spring-boot:run
```
