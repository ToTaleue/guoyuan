import os

import pymysql


def main():
    password = os.environ['OPENMETADATA_DB_PASSWORD']
    with pymysql.connect(host='mysql', user='root', password=os.environ['MYSQL_ROOT_PASSWORD'],
                         autocommit=True) as connection:
        with connection.cursor() as cursor:
            cursor.execute('CREATE DATABASE IF NOT EXISTS openmetadata_db CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
            cursor.execute("CREATE USER IF NOT EXISTS 'openmetadata_user'@'%%' IDENTIFIED BY %s", (password,))
            cursor.execute("GRANT ALL PRIVILEGES ON openmetadata_db.* TO 'openmetadata_user'@'%'")
    print('OpenMetadata database and grants ready')


if __name__ == '__main__':
    main()
