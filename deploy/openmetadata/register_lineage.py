from base64 import b64encode
import json
import os
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pymysql

from import_history import BUCKET, DATABASE, DIMENSIONS, PACKAGE, clickhouse, read_manifest

API = 'http://openmetadata-server:8585/api/v1'
STORAGE_SERVICE = 'guoyuan_seaweedfs'
DISPLAY_NAMES = {
    'dwd_asset_daily': '日行情 ODS 原件',
    'dwd_indicator_value': '指标观测 ODS 原件',
    'dwd_calendar_release': '经济日历 ODS 原件',
}
COLUMN_TYPES = {
    'UInt64': 'BIGINT', 'UInt32': 'INT', 'Date32': 'DATE', 'DateTime64': 'DATETIME',
    'String': 'STRING', 'FixedString': 'STRING', 'Decimal': 'DECIMAL', 'Tuple': 'TUPLE',
    'bigint': 'BIGINT', 'char': 'CHAR', 'varchar': 'VARCHAR', 'date': 'DATE',
    'int': 'INT', 'text': 'TEXT', 'datetime': 'DATETIME', 'json': 'JSON',
}


def request(method, path, payload=None, token=None):
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = f'Bearer {token}'
    data = json.dumps(payload).encode() if payload is not None else None
    try:
        with urlopen(Request(f'{API}/{path}', data, headers, method=method), timeout=60) as response:
            body = response.read()
    except HTTPError as error:
        detail = error.read().decode(errors='replace') if token else error.reason
        raise RuntimeError(f'{method} {path} returned HTTP {error.code}: {detail}') from error
    return json.loads(body) if body else None


def authenticate():
    token = os.environ.get('OPENMETADATA_TOKEN')
    if token:
        return token
    password = b64encode(os.environ['OPENMETADATA_ADMIN_PASSWORD'].encode()).decode()
    session = request('POST', 'users/login', {
        'email': os.environ['OPENMETADATA_ADMIN_EMAIL'], 'password': password,
    })
    return session['accessToken']


def ready_manifests(cursor, manifest):
    package_id = manifest['package_id']
    cursor.execute('SELECT status FROM ingest_package WHERE package_id = %s', (package_id,))
    if cursor.fetchone() != ('ready',):
        raise ValueError(f'Package {package_id} is not ready')
    keys = {}
    for dataset in manifest['datasets']:
        table, batch_id = dataset['dataset'], dataset['batch_id']
        cursor.execute('SELECT status, manifest_key FROM ingest_batch '
                       'WHERE package_id = %s AND batch_id = %s AND dataset = %s',
                       (package_id, batch_id, table))
        batch = cursor.fetchone()
        if not batch or batch[0] != 'ready':
            raise ValueError(f'{table} batch {batch_id} is not ready')
        expected = {table: dataset['facts']['rows'], dataset['dictionary']['table']: dataset['dictionary']['rows'],
                    'source_file': len(dataset['sources'])}
        cursor.execute("SELECT target_table, row_count FROM ingest_result WHERE batch_id = %s AND status = 'ready'",
                       (batch_id,))
        actual = dict(cursor.fetchall())
        mismatches = [target for target, rows in expected.items() if actual.get(target) != rows]
        if mismatches:
            raise ValueError(f'{table} batch {batch_id} has unchecked targets: {", ".join(mismatches)}')
        keys[table] = batch[1]
    return keys


def column(name, native):
    base = native
    while base.startswith(('Nullable(', 'LowCardinality(')):
        base = base.split('(', 1)[1][:-1]
    base = base.split('(', 1)[0].split()[0]
    result = {'name': name, 'dataType': COLUMN_TYPES.get(base, 'UNKNOWN'), 'dataTypeDisplay': native}
    if base in ('char', 'varchar'):
        result['dataLength'] = int(native.split('(', 1)[1].split(')', 1)[0])
    return result


def table_columns(cursor, facts, dictionary):
    tables = clickhouse('SELECT name, type FROM system.columns '
                        f"WHERE database = '{DATABASE}' AND table = '{facts}' ORDER BY position FORMAT JSONEachRow")
    cursor.execute('SELECT COLUMN_NAME, COLUMN_TYPE FROM information_schema.COLUMNS '
                   'WHERE TABLE_SCHEMA = %s AND TABLE_NAME = %s ORDER BY ORDINAL_POSITION', (DATABASE, dictionary))
    fact_columns = [column(item['name'], item['type']) for item in map(json.loads, tables.splitlines())]
    dictionary_columns = [column(name, native) for name, native in cursor.fetchall()]
    if not fact_columns or not dictionary_columns:
        raise ValueError(f'Missing warehouse schema for {facts} or {dictionary}')
    return fact_columns, dictionary_columns


def put(token, path, payload):
    return request('PUT', path, payload, token)


def create_catalog(token):
    put(token, 'services/storageServices', {'name': STORAGE_SERVICE, 'serviceType': 'S3', 'displayName': 'Guoyuan SeaweedFS'})
    bucket = put(token, 'containers', {'name': BUCKET, 'service': STORAGE_SERVICE, 'fullPath': f's3://{BUCKET}'})
    schemas = {}
    for engine, service_type in [('clickhouse', 'Clickhouse'), ('mysql', 'Mysql')]:
        service = f'guoyuan_{engine}'
        put(token, 'services/databaseServices', {'name': service, 'serviceType': service_type})
        database = put(token, 'databases', {'name': 'default', 'service': service})
        schema = put(token, 'databaseSchemas', {'name': DATABASE, 'database': database['fullyQualifiedName']})
        schemas[engine] = schema['fullyQualifiedName']
    return bucket, schemas


def add_edge(token, upstream, downstream, description):
    put(token, 'lineage', {'edge': {
        'fromEntity': upstream, 'toEntity': downstream,
        'lineageDetails': {'description': description, 'source': 'Manual'},
    }})
    return upstream['id'], downstream['id']


def register_dataset(token, cursor, dataset, manifest_key, bucket, schemas):
    facts = dataset['dataset']
    dictionary = dataset['dictionary']['table']
    fact_columns, dictionary_columns = table_columns(cursor, facts, dictionary)
    source_list = '\n'.join(f"- `{source['object_key']}`" for source in dataset['sources'])
    archive = f's3://{BUCKET}/{manifest_key}'
    source = put(token, 'containers', {
        'name': facts.removeprefix('dwd_'), 'displayName': DISPLAY_NAMES[facts], 'service': STORAGE_SERVICE,
        'parent': {'id': bucket['id'], 'type': 'container'}, 'numberOfObjects': len(dataset['sources']),
        'description': f"批次 `{dataset['batch_id']}`\n\n批次清单 `{archive}`\n\nODS 原件对象键\n\n{source_list}",
    })
    dimension = put(token, 'tables', {
        'name': dictionary, 'databaseSchema': schemas['mysql'], 'columns': dictionary_columns,
    })
    fact = put(token, 'tables', {
        'name': facts, 'databaseSchema': schemas['clickhouse'], 'columns': fact_columns,
    })
    ods_ref = {'id': source['id'], 'type': 'container'}
    dim_ref = {'id': dimension['id'], 'type': 'table'}
    fact_ref = {'id': fact['id'], 'type': 'table'}
    _, code, id_column, _ = DIMENSIONS[facts]
    expected = {
        add_edge(token, ods_ref, fact_ref, f"Python 清洗生成 `{dataset['facts']['path']}`，再由历史导入任务写入 ClickHouse。"),
        add_edge(token, ods_ref, dim_ref, f"Python 清洗生成 `{dataset['dictionary']['path']}`，再由历史导入任务写入 MySQL。"),
        add_edge(token, dim_ref, fact_ref, f'历史导入任务通过字典将 `{code}` 映射为 `{id_column}`。'),
    }
    graph = request('GET', f"lineage/table/{fact['id']}?upstreamDepth=2&downstreamDepth=0", token=token)
    actual = {(edge['fromEntity'], edge['toEntity']) for edge in graph['upstreamEdges']}
    if not expected.issubset(actual):
        raise ValueError(f'{facts} is missing lineage edges: {expected - actual}')
    print(f"{fact['fullyQualifiedName']}: 3 lineage edges verified, batch {dataset['batch_id']}")


def main():
    manifest = read_manifest(PACKAGE)
    with pymysql.connect(host='mysql', user='guoyuan', password=os.environ['MYSQL_PASSWORD'],
                         database=DATABASE, charset='utf8mb4') as connection:
        with connection.cursor() as cursor:
            keys = ready_manifests(cursor, manifest)
            token = authenticate()
            bucket, schemas = create_catalog(token)
            for dataset in manifest['datasets']:
                register_dataset(token, cursor, dataset, keys[dataset['dataset']], bucket, schemas)


if __name__ == '__main__':
    main()
