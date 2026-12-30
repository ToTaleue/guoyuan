from base64 import b64encode
import json
import os
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pymysql
import pyarrow as pa
import pyarrow.parquet as parquet

from import_history import BUCKET, DATABASE, DIMENSIONS, PACKAGE, clickhouse, product_key, read_manifest

BASE_PATH = os.environ.get('BASE_PATH', '/openmetadata').rstrip('/')
API = f'http://openmetadata-server:8585{BASE_PATH}/api/v1'
STORAGE_SERVICE = 'guoyuan_seaweedfs'
DISPLAY_NAMES = {
    'dwd_asset_daily': '日行情 ODS 原件',
    'dwd_indicator_value': '指标观测 ODS 原件',
    'dwd_calendar_release': '经济日历 ODS 原件',
}
COLUMN_TYPES = {
    'UInt64': 'BIGINT', 'UInt32': 'INT', 'Date32': 'DATE', 'DateTime64': 'DATETIME',
    'Float64': 'DOUBLE', 'UInt8': 'TINYINT', 'Int8': 'TINYINT', 'Bool': 'BOOLEAN', 'Array': 'ARRAY',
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
        raise RuntimeError(f'{method} {path} returned HTTP {error.code}') from None
    return json.loads(body) if body else None


def authenticate():
    token = os.environ.get('OPENMETADATA_TOKEN')
    if token:
        return token
    configured_password = os.environ.get('OPENMETADATA_ADMIN_PASSWORD')
    if not configured_password:
        raise SystemExit('Set GUOYUAN_OPENMETADATA_ADMIN_PASSWORD or GUOYUAN_OPENMETADATA_TOKEN after securing the OpenMetadata administrator.')
    password = b64encode(configured_password.encode()).decode()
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
        cursor.execute('SELECT status, manifest_key, UNIX_TIMESTAMP(created_at) * 1000, '
                       'UNIX_TIMESTAMP(ready_at) * 1000 FROM ingest_batch '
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
        keys[table] = (batch[1], int(batch[2]), int(batch[3]))
    return keys


def column(name, native):
    base = native
    while base.startswith(('Nullable(', 'LowCardinality(')):
        base = base.split('(', 1)[1][:-1]
    base = base.split('(', 1)[0].split()[0]
    result = {'name': name, 'dataType': COLUMN_TYPES.get(base, 'UNKNOWN'), 'dataTypeDisplay': native}
    if base == 'Array':
        element = native[native.index('Array(') + len('Array('):-1]
        result['arrayDataType'] = column(name, element)['dataType']
    if base in ('char', 'varchar'):
        result['dataLength'] = int(native.split('(', 1)[1].split(')', 1)[0])
    return result


def clickhouse_columns(table):
    response = clickhouse('SELECT name, type FROM system.columns '
                          f"WHERE database = '{DATABASE}' AND table = '{table}' ORDER BY position FORMAT JSONEachRow")
    return [column(item['name'], item['type']) for item in map(json.loads, response.splitlines())]


def mysql_columns(cursor, table, database=DATABASE):
    cursor.execute('SELECT COLUMN_NAME, COLUMN_TYPE FROM information_schema.COLUMNS '
                   'WHERE TABLE_SCHEMA = %s AND TABLE_NAME = %s ORDER BY ORDINAL_POSITION', (database, table))
    return [column(name, native) for name, native in cursor.fetchall()]


def table_columns(cursor, facts, dictionary):
    facts_columns = clickhouse_columns(facts)
    dictionary_columns = mysql_columns(cursor, dictionary)
    if not facts_columns or not dictionary_columns:
        raise ValueError(f'Missing warehouse schema for {facts} or {dictionary}')
    return facts_columns, dictionary_columns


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


def reference(entity, entity_type):
    return {'id': entity['id'], 'type': entity_type}


def add_edge(token, upstream, downstream, description, pipeline=None, columns=None):
    details = {'description': description, 'source': 'PipelineLineage' if pipeline else 'Manual'}
    if pipeline:
        details['pipeline'] = reference(pipeline, 'pipeline')
    if columns:
        details['columnsLineage'] = columns
    put(token, 'lineage', {'edge': {
        'fromEntity': upstream, 'toEntity': downstream, 'lineageDetails': details,
    }})
    return upstream['id'], downstream['id']


def product_columns(dataset):
    schema = parquet.read_schema(PACKAGE / dataset['facts']['path'])
    def native(field):
        kind = field.type
        if pa.types.is_date(kind):
            return 'Date32'
        if pa.types.is_timestamp(kind):
            return 'DateTime64'
        if pa.types.is_decimal(kind):
            return f'Decimal({kind.precision}, {kind.scale})'
        if pa.types.is_integer(kind):
            return 'UInt64' if kind.bit_width == 64 else 'UInt32'
        return 'String'
    return [column(field.name, native(field)) for field in schema]


def register_product(token, dataset, artifact, format_name, columns, bucket):
    key = product_key(dataset, artifact)
    return put(token, 'containers', {
        'name': f"{dataset['dataset']}_{format_name}",
        'displayName': artifact['path'].rsplit('/', 1)[-1],
        'service': STORAGE_SERVICE, 'parent': reference(bucket, 'container'),
        'fullPath': f's3://{BUCKET}/{key}', 'fileFormats': [format_name],
        'numberOfObjects': 1, 'size': artifact['bytes'], 'dataModel': {'columns': columns},
        'description': f"批次 `{dataset['batch_id']}` · SHA-256 `{artifact['sha256']}` · {artifact['rows']} 行",
    })


def field_mapping(upstream, downstream, mapping):
    return [{'fromColumns': [f"{upstream['fullyQualifiedName']}.{source}"],
             'toColumn': f"{downstream['fullyQualifiedName']}.{target}", 'function': function}
            for source, target, function in mapping]


def register_pipelines(token, dataset, batch):
    name = dataset['dataset']
    service = 'guoyuan_history'
    clean = put(token, 'pipelines', {
        'name': f'clean_{name}', 'service': service, 'displayName': f"{DISPLAY_NAMES[name]} · Python 清洗",
        'description': f"历史清洗打包 `data-pipelines/ingest/package_history.py` · 批次 `{dataset['batch_id']}` · {dataset['facts']['rows']} 条明细",
    })
    ingest = put(token, 'pipelines', {
        'name': f'import_{name}', 'service': service, 'displayName': f"{DISPLAY_NAMES[name]} · 历史导入",
        'description': f"`deploy/init/import_history.py` · 批次 `{dataset['batch_id']}` · 清单 `{batch[0]}` · {dataset['facts']['rows']} 条明细",
    })
    _, started, finished = batch
    status_path = f"pipelines/{ingest['fullyQualifiedName']}/status"
    put(token, status_path, {
        'executionId': dataset['batch_id'], 'timestamp': started, 'endTime': finished,
        'executionStatus': 'Successful', 'taskStatus': [],
        'metrics': {'totalRowsProcessed': dataset['facts']['rows']},
    })
    runs = request('GET', f'{status_path}?startTs={started - 1}&endTs={finished + 1}', token=token)
    if not any(run.get('executionId') == dataset['batch_id'] and run.get('executionStatus') == 'Successful'
               for run in runs['data']):
        raise ValueError(f'Import execution status missing for {name}')
    return clean, ingest


def register_dataset(token, cursor, dataset, batch, bucket, schemas):
    manifest_key = batch[0]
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
    ods_ref = reference(source, 'container')
    dim_ref = reference(dimension, 'table')
    fact_ref = reference(fact, 'table')
    _, code, id_column, fields = DIMENSIONS[facts]
    clean, ingest = register_pipelines(token, dataset, batch)
    normalized_columns = product_columns(dataset)
    dict_columns = [item for item in dictionary_columns if item['name'] in (code, *fields)]
    normalized = register_product(token, dataset, dataset['facts'], 'parquet', normalized_columns, bucket)
    dict_product = register_product(token, dataset, dataset['dictionary'], 'csv', dict_columns, bucket)
    normalized_ref = reference(normalized, 'container')
    dict_product_ref = reference(dict_product, 'container')
    fact_names = {item['name'] for item in fact_columns}
    normalized_names = {item['name'] for item in normalized_columns}
    mappings = [(name, name, '解析结构化数值明细' if name.endswith('_detail') else '导入')
                for name in sorted(fact_names & normalized_names)]
    mappings.append((code, id_column, '按字典业务代码查找 ID'))
    if facts == 'dwd_calendar_release':
        mappings.append(('raw_name', 'fallback_name', '未匹配字典时保留原始名称'))
    dictionary_mappings = [(item['name'], item['name'], '导入字典') for item in dict_columns]
    expected = {
        add_edge(token, ods_ref, normalized_ref, 'Python 清洗生成明细 Parquet。', clean),
        add_edge(token, ods_ref, dict_product_ref, 'Python 清洗生成字典 CSV。', clean),
        add_edge(token, normalized_ref, fact_ref, '历史导入任务写入明细。', ingest,
                 field_mapping(normalized, fact, mappings)),
        add_edge(token, dict_product_ref, dim_ref, '历史导入任务写入字典。', ingest,
                 field_mapping(dict_product, dimension, dictionary_mappings)),
        add_edge(token, dim_ref, fact_ref, f'历史导入任务通过字典将 `{code}` 映射为 `{id_column}`。', ingest,
                 field_mapping(dimension, fact, [(id_column, id_column, '字典 ID 查找')])),
    }
    graph = request('GET', f"lineage/table/{fact['id']}?upstreamDepth=3&downstreamDepth=0", token=token)
    actual = {(edge['fromEntity'], edge['toEntity']) for edge in graph['upstreamEdges']}
    if not expected.issubset(actual):
        raise ValueError(f'{facts} is missing lineage edges: {expected - actual}')
    # Replace the original summary edges with the verified intermediate path.
    for downstream in (fact_ref, dim_ref):
        if (ods_ref['id'], downstream['id']) in actual:
            request('DELETE', f"lineage/container/{ods_ref['id']}/table/{downstream['id']}", token=token)
    graph = request('GET', f"lineage/table/{fact['id']}?upstreamDepth=3&downstreamDepth=0", token=token)
    actual = {(edge['fromEntity'], edge['toEntity']): edge for edge in graph['upstreamEdges']}
    if not expected.issubset(actual):
        raise ValueError(f'{facts} is missing expanded lineage edges')
    for edge_key in [(normalized_ref['id'], fact_ref['id']), (dict_product_ref['id'], dim_ref['id']), (dim_ref['id'], fact_ref['id'])]:
        if not actual[edge_key].get('lineageDetails', {}).get('columnsLineage'):
            raise ValueError(f'{facts} has missing column lineage')
    print(f"{fact['fullyQualifiedName']}: {len(expected)} lineage edges and field mappings verified, batch {dataset['batch_id']}")
    return normalized, fact, dimension


def register_features(token, datasets, bucket, schemas):
    result = Path('/result/id').read_text().strip()
    identity = json.loads(Path('/result/manifest.json').read_bytes())
    batches = clickhouse('SELECT result_batch_id, manifest_key FROM current_feature_result '
                         'INNER JOIN feature_result_publication USING (batch_id, result_batch_id) '
                         'FORMAT JSONEachRow')
    if not any(row['result_batch_id'] == result for row in map(json.loads, batches.splitlines())):
        raise ValueError('Flink result batch has not been published')
    description = f"结果批次 `{result}` · 清单 `s3://{BUCKET}/features/{result}/manifest.json`"
    registered = {}
    names = ('dws_asset_daily_feature', 'dws_market_daily_feature', 'ads_asset_daily_regime',
             'ads_asset_pattern_event', 'ads_asset_pattern_evidence', 'audit_flink_late_observation')
    for name in names:
        columns = clickhouse_columns(name)
        if not columns:
            raise ValueError(f'Missing feature table {name}')
        registered[name] = put(token, 'tables', {
            'name': name, 'databaseSchema': schemas['clickhouse'], 'columns': columns, 'description': description,
        })
    daily, market, regime, event, evidence, late = (registered[name] for name in names)
    put(token, 'services/pipelineServices', {'name': 'guoyuan_flink', 'serviceType': 'CustomPipeline'})
    prepare, flink, risk = (put(token, 'pipelines', {'name': name, 'service': 'guoyuan_flink',
                           'description': description}) for name in ('prepare_replay', 'daily_features', 'alert_scoring'))
    put(token, 'services/messagingServices', {'name': 'guoyuan_kafka', 'serviceType': 'Kafka'})
    replay, vector = (put(token, 'topics', {'name': name, 'service': 'guoyuan_kafka', 'partitions': 1})
                      for name in ('guoyuan.market.replay.v1', 'guoyuan.risk.features.v1'))
    models, rule = (put(token, 'containers', {
        'name': f'{name}_{result}', 'displayName': label, 'service': STORAGE_SERVICE,
        'parent': reference(bucket, 'container'), 'fullPath': f's3://{BUCKET}/features/{result}/{name}',
        'description': f'{description} · `{version}`',
    }) for name, label, version in (
        ('models', '冻结市场状态模型', identity['models_sha256']),
        ('rule.json', '冻结高波动预警规则', identity['rule_version']),
    ))
    mysql_db = put(token, 'databases', {'name': 'default', 'service': 'guoyuan_mysql'})
    alerts_schema = put(token, 'databaseSchemas', {'name': 'guoyuan_alerts', 'database': mysql_db['fullyQualifiedName']})
    with pymysql.connect(host='mysql', user='alert_service', password=Path('/alerts/alerts_mysql').read_text().strip(),
                         database='guoyuan_alerts') as connection:
        with connection.cursor() as cursor:
            risk_daily, alert_event = (put(token, 'tables', {
                'name': name, 'databaseSchema': alerts_schema['fullyQualifiedName'],
                'columns': mysql_columns(cursor, name, 'guoyuan_alerts'), 'description': description,
            }) for name in ('risk_daily', 'alert_event'))
    asset_product, _, assets = datasets['dwd_asset_daily']
    indicator_product, _, _ = datasets['dwd_indicator_value']
    mappings = [
        (asset_product, 'container', replay, 'topic', prepare, '按交易日生成行情观测和日终封口消息。', []),
        (indicator_product, 'container', replay, 'topic', prepare, '筛选商品成交额指标观测。', []),
        (replay, 'topic', daily, 'table', flink, '按资产和观测类型计算日频及滚动特征。', []),
        (assets, 'table', daily, 'table', flink, '按代码及观测类型写入历史资产 ID。',
         [('asset_id', 'asset_id', '按历史资产目录查找')]),
        (replay, 'topic', market, 'table', flink, '对齐四指数和国债曲线，计算成交额与流动性。', []),
        (indicator_product, 'container', market, 'table', flink, '用成交额和前 20 个有效观测计算流动性。',
         [('value', 'turnover_trillion', '换算为万亿元'), ('value', 'liquidity_20', '当期成交额除以前 20 期均值，再减 1')]),
        (daily, 'table', regime, 'table', flink, '从同一结果批次的有效单资产特征读取模型输入。',
         [('feature_version', 'feature_version', '对应输入特征版本'), ('asset_id', 'asset_id', '对应同一资产')]),
        (models, 'container', regime, 'table', flink, '按 model_version 读取冻结标准化、PCA 和聚类参数。', []),
        (daily, 'table', event, 'table', flink, '根据指标交叉和标准分数识别模式。',
         [('event_rule_id', 'event_rule_id', '对应同一事件规则')]),
        (regime, 'table', event, 'table', flink, '根据连续状态推断判定状态切换。', []),
        (event, 'table', evidence, 'table', flink, 'Flink CEP 将匹配证据关联到同一事件。',
         [('event_id', 'event_id', '匹配已有事件')]),
        (replay, 'topic', late, 'table', flink, '留存封口后迟到的 Kafka 观测。', []),
        (daily, 'table', vector, 'topic', flink, '同一滚动窗口生成高波动风险向量。', []),
        (models, 'container', vector, 'topic', flink, '使用冻结模型中的波动率阈值。', []),
        (vector, 'topic', risk_daily, 'table', risk, '评分并写入 MySQL 每日预警决策。', []),
        (rule, 'container', risk_daily, 'table', risk, '加载冻结逻辑回归系数和触发阈值。', []),
        (risk_daily, 'table', alert_event, 'table', risk, '同一事务登记触发的预警。',
         [('rule_version', 'rule_version', '对应决策规则'), ('trade_date', 'trade_date', '对应决策交易日')]),
    ]
    expected = {}
    for upstream, src_type, downstream, dst_type, pipeline, details, fields in mappings:
        key = add_edge(token, reference(upstream, src_type), reference(downstream, dst_type), details, pipeline,
                       field_mapping(upstream, downstream, fields))
        expected.setdefault((dst_type, downstream['id']), {})[key] = bool(fields)
    for (kind, identifier), edges in expected.items():
        graph = request('GET', f'lineage/{kind}/{identifier}?upstreamDepth=1&downstreamDepth=0', token=token)
        actual = {(edge['fromEntity'], edge['toEntity']): edge for edge in graph['upstreamEdges']}
        if any(key not in actual or (fields and not actual[key].get('lineageDetails', {}).get('columnsLineage'))
               for key, fields in edges.items()):
            raise ValueError(f'Missing Flink lineage edges or column mappings for {identifier}')
    print(f'Flink result {result}: {len(mappings)} lineage edges verified')


def main():
    manifest = read_manifest(PACKAGE)
    with pymysql.connect(host='mysql', user='guoyuan', password=os.environ['MYSQL_PASSWORD'],
                         database=DATABASE, charset='utf8mb4') as connection:
        with connection.cursor() as cursor:
            keys = ready_manifests(cursor, manifest)
            token = authenticate()
            bucket, schemas = create_catalog(token)
            put(token, 'services/pipelineServices', {'name': 'guoyuan_history', 'serviceType': 'CustomPipeline',
                                                   'displayName': 'Guoyuan 历史数据作业'})
            datasets = {dataset['dataset']: register_dataset(token, cursor, dataset, keys[dataset['dataset']], bucket, schemas)
                        for dataset in manifest['datasets']}
            if os.environ.get('GUOYUAN_FEATURE_LINEAGE') == 'true':
                register_features(token, datasets, bucket, schemas)


if __name__ == '__main__':
    main()
