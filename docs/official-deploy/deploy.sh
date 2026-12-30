#!/bin/sh
set -eu

# 离线镜像配置
TAG="${TAG:-shanghaitech}"
IMAGE_ARCHIVE="${IMAGE_ARCHIVE:-./images/gy-ai-flow-images-${TAG}.tar.gz}"

ALL_SERVICES="
gy-ai-flow-nacos
gy-ai-flow-mysql
gy-ai-flow-redis
gy-ai-flow-nginx
gy-ai-flow-gateway
gy-ai-flow-auth
gy-ai-flow-modules-mcp
gy-ai-flow-modules-system
gy-ai-flow-modules-gen
gy-ai-flow-modules-job
gy-ai-flow-modules-file
gy-ai-flow-visual-monitor
"

usage() {
	echo "Usage: sh deploy.sh [load|check|port|base|modules|extra|all|status|stop|rm]"
	echo "  load [archive]  导入离线镜像包（默认: ${IMAGE_ARCHIVE}）"
	echo "  check           检查全部镜像及挂载目录是否就绪"
	echo "  port            放行防火墙端口"
	echo "  base            启动基础服务（mysql、redis、nacos）"
	echo "  modules         启动核心业务模块（nginx、gateway、auth、system、mcp、file）"
	echo "  extra           启动扩展模块（gen、job、visual-monitor）"
	echo "  all             启动全部 12 个服务（base -> 等待 nacos -> modules + extra）"
	echo "  status          查看容器运行状态"
	echo "  stop            停止所有容器"
	echo "  rm              删除所有已停止容器"
	exit 1
}

# 检查镜像和挂载路径
check() {
	missing=0
	echo "==> 检查镜像 (tag: ${TAG})"
	for svc in $ALL_SERVICES; do
		img="${svc}:${TAG}"
		if docker image inspect "$img" >/dev/null 2>&1; then
			echo "  [OK] ${img}"
		else
			echo "  [MISSING] ${img}"
			missing=1
		fi
	done

	echo "==> 检查挂载路径"
	for p in \
		./nacos/conf/application.properties \
		./mysql/data \
		./redis/conf/redis.conf \
		./nginx/html/dist \
		./gy-ai-flow/uploadPath; do
		if [ -e "$p" ]; then
			echo "  [OK] ${p}"
		else
			echo "  [MISSING] ${p}"
			missing=1
		fi
	done

	# 自动确保日志/配置目录存在
	mkdir -p ./nacos/logs ./mysql/logs ./mysql/conf ./redis/data

	if [ "$missing" -ne 0 ]; then
		echo "检查未通过：请先执行 sh deploy.sh load 或补齐缺失目录。"
		exit 1
	fi
	echo "检查通过。"
}

# 导入离线镜像包
load() {
	archive="${1:-$IMAGE_ARCHIVE}"
	if [ ! -f "$archive" ]; then
		echo "错误：未找到离线镜像包: $archive"
		exit 1
	fi
	echo "==> 正在导入离线镜像包: $archive"
	docker load -i "$archive"
	echo "==> 导入完成，当前 ${TAG} 镜像列表："
	docker images --filter "reference=gy-ai-flow-*:${TAG}" --format "table {{.Repository}}\t{{.Tag}}\t{{.Size}}\t{{.ID}}"
}

# 开启所需端口
port() {
	firewall-cmd --add-port=80/tcp --permanent
	firewall-cmd --add-port=8080/tcp --permanent
	firewall-cmd --add-port=8840/tcp --permanent
	firewall-cmd --add-port=8848/tcp --permanent
	firewall-cmd --add-port=9848/tcp --permanent
	firewall-cmd --add-port=9849/tcp --permanent
	firewall-cmd --add-port=6379/tcp --permanent
	firewall-cmd --add-port=3306/tcp --permanent
	firewall-cmd --add-port=9100/tcp --permanent
	firewall-cmd --add-port=9200/tcp --permanent
	firewall-cmd --add-port=9201/tcp --permanent
	firewall-cmd --add-port=9202/tcp --permanent
	firewall-cmd --add-port=9203/tcp --permanent
	firewall-cmd --add-port=9210/tcp --permanent
	firewall-cmd --add-port=9300/tcp --permanent
	firewall-cmd --reload
}

# 启动基础环境（必须）
base() {
	mkdir -p ./nacos/logs ./mysql/logs ./mysql/conf ./redis/data
	docker compose up -d --no-build --pull never gy-ai-flow-mysql gy-ai-flow-redis gy-ai-flow-nacos
}

# 启动核心程序模块（与原 deploy.sh 一致）
modules() {
	docker compose up -d --no-build --pull never gy-ai-flow-nginx gy-ai-flow-gateway gy-ai-flow-auth gy-ai-flow-modules-system gy-ai-flow-modules-mcp gy-ai-flow-modules-file
}

# 启动扩展模块（gen、job、visual-monitor）
extra() {
	docker compose up -d --no-build --pull never gy-ai-flow-modules-gen gy-ai-flow-modules-job gy-ai-flow-visual-monitor
}

# 一键启动全部 12 个服务
all() {
	check
	base
	echo "==> 等待 Nacos 端口 8848 就绪..."
	i=0
	while [ "$i" -lt 60 ]; do
		if command -v curl >/dev/null 2>&1; then
			if curl -sf http://127.0.0.1:8848/nacos/actuator/health >/dev/null 2>&1; then
				echo "Nacos 已就绪。"
				break
			fi
		fi
		i=$((i + 1))
		sleep 2
	done
	if [ "$i" -ge 60 ]; then
		echo "警告：等待 Nacos 超时，继续启动业务模块（如启动失败可稍后重新执行 sh deploy.sh modules）。"
	fi
	modules
	extra
	status
}

# 查看状态
status() {
	docker compose ps
}

# 关闭所有环境/模块
stop() {
	docker compose stop
}

# 删除所有环境/模块
rm_containers() {
	docker compose rm
}

cmd="${1:-}"
shift || true

case "$cmd" in
"load")
	load "$@"
	;;
"check")
	check
	;;
"port")
	port
	;;
"base")
	base
	;;
"modules")
	modules
	;;
"extra")
	extra
	;;
"all")
	all
	;;
"status")
	status
	;;
"stop")
	stop
	;;
"rm")
	rm_containers
	;;
*)
	usage
	;;
esac
