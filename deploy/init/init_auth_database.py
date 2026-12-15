import os

import pymysql


def main():
    password = os.environ['AUTH_MYSQL_PASSWORD']
    with pymysql.connect(host='mysql', user='root', password=os.environ['MYSQL_ROOT_PASSWORD'],
                         autocommit=True) as connection:
        with connection.cursor() as cursor:
            cursor.execute('CREATE DATABASE IF NOT EXISTS guoyuan_auth CHARACTER SET utf8mb4')
            cursor.execute("CREATE USER IF NOT EXISTS 'guoyuan_auth'@'%%' IDENTIFIED BY %s", (password,))
            cursor.execute("ALTER USER 'guoyuan_auth'@'%%' IDENTIFIED BY %s", (password,))
            cursor.execute("""
                CREATE TABLE IF NOT EXISTS guoyuan_auth.user_account (
                    id CHAR(36) CHARACTER SET ascii PRIMARY KEY,
                    username VARCHAR(64) COLLATE utf8mb4_0900_bin NOT NULL UNIQUE,
                    password_hash VARCHAR(255) CHARACTER SET ascii NOT NULL,
                    role VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
                    created_at TIMESTAMP(6) NOT NULL,
                    CHECK (role IN ('USER', 'ADMIN'))
                )
                """)
            cursor.execute("GRANT SELECT, INSERT ON guoyuan_auth.user_account TO 'guoyuan_auth'@'%'")
    print('Auth database and grants ready')


if __name__ == '__main__':
    main()
