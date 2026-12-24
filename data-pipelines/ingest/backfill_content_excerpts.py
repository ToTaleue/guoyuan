"""Fill list excerpts for published content without changing its detail or search revision."""

from contextlib import closing

from import_content import ROOT, load_json, mysql_connection, object_store, save_excerpt


def main():
    store = object_store()
    with closing(store), closing(mysql_connection()) as connection, connection.cursor() as cursor:
        cursor.execute("SELECT GET_LOCK('guoyuan-content-import',0)")
        if cursor.fetchone()[0] != 1:
            raise RuntimeError('Another content import is running')
        cursor.execute((ROOT / 'deploy/init/mysql/003_content_preview.sql').read_text().strip().rstrip(';'))
        last = processed = 0
        while True:
            cursor.execute('''SELECT i.content_id,i.detail_revision,i.detail_object_key
                FROM dwd_content_item i LEFT JOIN content_source_excerpt e
                ON e.content_id=i.content_id AND e.detail_revision=i.detail_revision
                WHERE i.content_id>%s AND i.summary IS NULL AND e.content_id IS NULL
                AND i.source_coverage IN ('text','text_and_image') ORDER BY i.content_id LIMIT 100''', (last,))
            rows = cursor.fetchall()
            if not rows:
                break
            for content_id, revision, key in rows:
                save_excerpt(cursor, content_id, revision, load_json(store, key)['sections'])
                last = content_id
                processed += 1
            connection.commit()
    print(f'Processed {processed} existing content records')


if __name__ == '__main__':
    main()
