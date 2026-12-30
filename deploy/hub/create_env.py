"""Generate local credentials once. A pre-existing environment is never overwritten."""

import os
import secrets
from pathlib import Path

NAMES = (
    "GUOYUAN_AUTH_ADMIN_PASSWORD",
    "GUOYUAN_AUTH_MYSQL_PASSWORD",
    "GUOYUAN_MYSQL_ROOT_PASSWORD",
    "GUOYUAN_MYSQL_PASSWORD",
    "GUOYUAN_CLICKHOUSE_PASSWORD",
    "GUOYUAN_S3_SECRET_KEY",
    "GUOYUAN_OPENMETADATA_DB_PASSWORD",
    "GUOYUAN_SENTINEL_PASSWORD",
)


def create(path):
    values = ["GUOYUAN_AUTH_ADMIN_USERNAME=admin"]
    values.extend(f"{name}={secrets.token_hex(24)}" for name in NAMES)
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w", encoding="ascii") as file:
        file.write("\n".join(values) + "\n")


if __name__ == "__main__":
    env = Path(__file__).resolve().parents[2] / ".env"
    try:
        create(env)
    except FileExistsError:
        raise SystemExit("已存在 .env，文件保持不变。请检查本机的管理员账号及密码配置。") from None
    print(f"本机账号和服务密码已写入 {env}，请勿分享。")
