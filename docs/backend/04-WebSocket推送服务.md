# WebSocket 推送服务（`push-service`）

**状态**　已接入 Maven、Nacos、Compose 和网关，可用 `demo` 频道联调。Kafka 和正式频道待接入。看板通过 `GET /ws/push` 建立同源 WebSocket 连接。`push-service` 管理连接、订阅和实时投递，上游服务负责生产事件，历史和详情由业务查询接口提供。

第一阶段部署单实例，用内置测试事件贯通登录、握手、订阅和推送。第二阶段按上游契约接入共享 Kafka，优先联调已命名的 `alert.triggered`，行情和资讯在各自生产者就绪后接入。 [实施路线图](../02-实施路线图.md#三条链路共用一套契约)

```mermaid
flowchart LR
    Browser[看板] <-->|/ws/push| Gateway[API 网关]
    Gateway <-->|"lb:ws://push-service"| Push[推送服务]
    Auth[认证服务] -->|JWKS| Gateway
    Auth -->|JWKS| Push
    Fixture[测试事件] --> Push
    Kafka[共享 Kafka] -.->|第二阶段| Push
```

## 服务部署与路由

| 位置 | 首阶段接入 |
| --- | --- |
| Maven | 在 `backend/pom.xml` 注册新模块，沿用父 POM。使用 Spring WebSocket、Spring Security JWT、Actuator 和 Nacos Discovery，构建产物命名为 `push-service.jar`。 |
| 服务配置 | 注册名 `push-service`，本机默认监听 `127.0.0.1:18085`。复用 `NACOS_SERVER_ADDR`、`GUOYUAN_NACOS_DISCOVERY_ENABLED` 和现有 `GUOYUAN_JWT_*` 签发方、受众配置，使用 `GUOYUAN_JWKS_URI` 指向认证服务。 |
| Compose | 加入 `backend` profile，复用 `backend/Dockerfile`，传入 `MODULE=push-service`。容器监听 `0.0.0.0:18085`，只走内网，依赖 Nacos 和认证服务就绪。复用 `/actuator/health` 探针。 |
| 网关与 Vite | 网关精确匹配 `Path=/ws/push`，通过 Nacos 把握手转发到 `lb:ws://push-service`，保留路径、`Cookie` 和 `Origin`。Vite 沿用现有 `/ws` 代理。 |

网关按服务名转发 WebSocket，反向代理需支持 Upgrade，并保留公开入口的 host 和 scheme，供同源校验使用。 [Spring Cloud Gateway WebSocket 路由](https://docs.spring.io/spring-cloud-gateway/reference/5.0/spring-cloud-gateway-server-webflux/global-filters.html#the-websocket-routing-filter)

## 握手与订阅

1. 看板从同源 `POST /api/auth/login` 登录，浏览器保存现有的 `guoyuan_ws` Cookie。Cookie 设置 `HttpOnly`、`SameSite=Strict`、`Path=/ws`，正式部署走 HTTPS/WSS 并保留 `Secure`。本机纯 HTTP 联调可配置 `GUOYUAN_SECURE_COOKIE=false`。 [认证服务实现](../../backend/auth-service/src/main/java/com/guoyuan/market/auth/AuthController.java) · [浏览器握手规范](https://websockets.spec.whatwg.org/#opening-handshake)
2. 网关为 `GET /ws/push` 增加专用认证匹配，在升级前从该 Cookie 提取并验证 JWT，缺失、无效或过期时返回 `401`。网关和推送服务均使用现有 JWKS、issuer、audience 和有效期校验规则，并将握手 `Origin` 与配置的看板来源比对。网关拒绝未获准的来源并返回 `403`，Compose 默认允许来源包含 Vite 的 `http://127.0.0.1:5173` 和 Nginx 的 `http://127.0.0.1:18000`，后者随 `GUOYUAN_FRONTEND_PORT` 配置变化。
3. 以已验证的 `sub` 绑定连接账号。每次订阅检查频道和资源权限，JWT 到期后停止处理消息，空闲连接在下一次巡检时关闭，关闭码为 `4401`。接入正式预警后，预警事件只推给 `owner_id` 与连接账号一致的订阅者。

使用原生 WebSocket 和 JSON 文本帧。客户端发送 `subscribe` / `unsubscribe`，服务端用 `ack` / `error` 回显 `request_id`，重复操作按幂等处理。订阅成功后先发确认，再发该订阅的事件。频道由服务端登记，标的级频道要求合法、可访问的 `asset_id`，预警的接收账号由服务端确定。设置 `GUOYUAN_PUSH_DEMO_ENABLED=true` 可启用 `demo`，每次从未订阅切换到已订阅时发送一条示例事件。 [本机联调](../../backend/push-service/README.md#本机联调)

```jsonl
{"type":"subscribe","request_id":"1","channel":"demo"}
{"type":"ack","request_id":"1","channel":"demo"}
{"type":"event","version":1,"channel":"demo","event_id":"demo-1","occurred_at":"2026-12-15T08:00:00Z","payload":{"message":"hello"}}
```

正式事件沿用上游稳定的 `event_id` 和 UTC 事件时间，`payload` 只包含前端需要的字段。行情沿用 `asset_id`，资讯和预警沿用各自详情查询所需的业务标识，回放事件带回放标记。新事件可通过相同的投递入口接入，频道和权限规则由服务端维护。 [数据血缘与业务标识](../03-确定技术栈.md#数据血缘)

## 连接生命周期

- 每个连接串行发送，使用有上限的发送队列。服务每 15 秒发送 Ping，等待 Pong 最多 15 秒。每个连接最多缓冲 32 个帧，队列溢出时以 `1013` 关闭，断开时释放订阅和发送资源。
- 推送提供在线实时增量。短暂断线后带抖动退避重连，恢复订阅。需要补齐的页面在订阅确认后查询最新快照或历史，查询期间缓冲新事件，再按业务键合并、按 `event_id` 去重。收到 `4401` 时重新获取登录凭据后再连接。
- 通过内网 Actuator `/actuator/metrics` 查看 `push.connections`、`push.subscriptions`、`push.send`、`push.queue.overflow` 和 `push.disconnects`。接入 Kafka 后记录消费延迟、积压和无效事件数。

## Kafka 接入

- 当前 Compose 尚未部署共享 broker。接入时复用交付环境的 `kafka:9092`，启用独立消费组 `push-service`。由部署初始化任务统一建 topic，关闭消费者侧自动建 topic。正式预警由 `alert-service` 写入 `alert.triggered`。联调前确认生产者、键、schema、分区和保留策略，行情和资讯的 topic 名在上游契约确定后补齐。 [共享 Kafka](../03-确定技术栈.md#共享-kafka)
- 关闭自动提交。Kafka 消费入口校验 schema，再将事件转为与测试事件相同的内部投递结构，包含频道、资源或接收账号、事件 ID 和载荷。完成本实例匹配和入队后提交消费位置。无匹配订阅时可提交，慢连接关闭后其余连接照常处理。Kafka offset 记录消费进度，浏览器送达取决于连接状态。提交前重启可能造成重复，前端按 `event_id` 去重。 [Kafka 消费位置与提交](https://kafka.apache.org/43/javadoc/org/apache/kafka/clients/consumer/KafkaConsumer.html#offsets-and-consumer-position)
- 对处理失败区分暂时故障和格式错误。暂时故障重试且保留该分区的待处理位置，格式错误记录 topic、partition、offset 和原因后跳过。同一 Kafka 分区按消费顺序进入投递模块。
- 首版 Compose 保持一个推送实例。本地订阅表只覆盖当前实例，共用消费组的多个实例会分摊 Kafka 分区。扩容前增加跨实例事件分发，并验收落到不同实例的客户端订阅同一频道时均能收到消息。 [Kafka 消费组](https://kafka.apache.org/43/javadoc/org/apache/kafka/clients/consumer/KafkaConsumer.html#consumer-groups)

## 实施与验收

1. 运行 `rtk proxy backend/mvnw -f backend/pom.xml -pl push-service,api-gateway -am verify`，再按后端说明启动 Compose。核对 `/actuator/health`、Nacos 注册和网关 `101` 握手。 [后端启动说明](../../backend/README.md#启动认证注册发现和行情查询)
2. 用同源浏览器页面登录后连接 `/ws/push`，订阅 `demo` 并确认先收到 `ack` 再收到事件。通过无 Cookie、过期 Cookie 和非法 `Origin` 验证握手拒绝。覆盖退订、代理双向心跳、JWT 到期、慢连接关闭和断线重订阅。
3. 接入 `alert.triggered` 后，两个已登录账号分别订阅预警。发送归属其中一个账号的事件，核对只有该账号收到。重投同一 `event_id`、模拟 Kafka 短暂不可用并恢复、断开浏览器后重连，核对消费进度、去重和历史补齐。用受控样本记录从 Kafka 发布到浏览器接收的时延及测试条件，按赛题的 `< 100 ms` 指标验收。 [竞赛指标](../00-规则.md)
