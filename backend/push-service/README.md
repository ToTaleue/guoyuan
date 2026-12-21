# WebSocket 推送服务

`push-service` 注册到 Nacos，浏览器通过网关的 `/ws/push` 连接。当前可用 `demo` 频道验证登录、订阅和推送。测试频道默认关闭。 [推送协议与 Kafka 接入设计](../../docs/backend/04-WebSocket推送服务.md)

## 本机联调

按后端说明准备历史数据包和管理员凭据，再从仓库根目录启动服务。以下配置用于本机 HTTP 调试。 [后端启动说明](../README.md#启动认证注册发现和行情查询)

```sh
rtk proxy env GUOYUAN_PUSH_DEMO_ENABLED=true GUOYUAN_SECURE_COOKIE=false \
  docker compose up --build -d --wait
```

打开 `http://127.0.0.1:18000`，或启动前端 Vite 后打开 `http://127.0.0.1:5173`。在浏览器控制台执行以下代码，用同源登录获取握手 Cookie。订阅成功时控制台依次输出 `ack` 和 `event`。 [前端启动说明](../../frontend/README.md)

```js
const login = await fetch('/api/auth/login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: prompt('用户名'), password: prompt('密码') }),
})
if (!login.ok) throw new Error(`登录失败（HTTP ${login.status}）`)
const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:'
const socket = new WebSocket(`${scheme}//${location.host}/ws/push`)
socket.addEventListener('open', () => {
  socket.send(JSON.stringify({ type: 'subscribe', request_id: '1', channel: 'demo' }))
})
socket.addEventListener('message', ({ data }) => console.log(JSON.parse(data)))
```

`GUOYUAN_PUSH_ALLOWED_ORIGINS` 接受逗号分隔的浏览器来源，网关和推送服务共享此配置。Compose 默认允许 `http://127.0.0.1:5173` 和 Nginx 前端地址（由 `GUOYUAN_FRONTEND_PORT` 决定，默认 `http://127.0.0.1:18000`）。正式环境使用 HTTPS/WSS 并保留登录 Cookie 的 `Secure` 属性。
