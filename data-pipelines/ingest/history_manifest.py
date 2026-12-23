import csv
from hashlib import file_digest, sha256
import json
from pathlib import PurePosixPath

import pyarrow.parquet as parquet

LEGACY_FORMAT_VERSION = 1
FORMAT_VERSION = 2


def source_object_key(source_name, checksum, version=FORMAT_VERSION):
    source = PurePosixPath(source_name)
    if source.is_absolute() or not source.name or '..' in source.parts or source.as_posix() != source_name:
        raise ValueError(f'Invalid relative source path: {source_name}')
    if version == LEGACY_FORMAT_VERSION:
        return f'raw/{checksum}/{source.name}'
    return (PurePosixPath('raw') / source.parent / f'{source.stem}--{checksum}{source.suffix}').as_posix()


def digest(path):
    with path.open('rb') as stream:
        return file_digest(stream, 'sha256').hexdigest()


def json_bytes(data):
    return json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')


def identifier(data):
    return sha256(json_bytes(data)).hexdigest()


def csv_rows(path):
    with path.open(encoding='utf-8', newline='') as stream:
        yield from csv.DictReader(stream, strict=True)


DIMENSIONS = {
    'dwd_asset_daily': ('dim_asset', 'wind_code', 'asset_id', (
        'asset_class', 'name', 'measure', 'unit', 'calendar', 'start_date', 'end_date', 'row_count', 'note',
    )),
    'dwd_indicator_value': ('dim_indicator', 'indicator_code', 'indicator_id', ('name', 'frequency', 'unit')),
    'dwd_calendar_release': ('dim_indicator_definition', 'series_code', 'series_id', (
        'category', 'indicator_group', 'name', 'region_code', 'value_kind', 'subject', 'source_name',
        'frequency', 'measure_type', 'period_basis', 'seasonal_adjustment', 'unit', 'vote_options',
    )),
}


def check_artifact(root, metadata):
    path = (root / metadata['path']).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise ValueError(f"Invalid package path: {metadata['path']}")
    if path.stat().st_size != metadata['bytes'] or digest(path) != metadata['sha256']:
        raise ValueError(f"Checksum or size mismatch: {metadata['path']}")
    return path


def read_manifest(root):
    root = root.resolve()
    manifest = json.loads((root / 'manifest.json').read_bytes())
    package_id = manifest['package_id']
    expected = identifier({name: value for name, value in manifest.items() if name != 'package_id'})
    version = manifest['schema_version']
    if package_id != expected or version not in (LEGACY_FORMAT_VERSION, FORMAT_VERSION):
        raise ValueError('Unexpected package identity or schema version')
    datasets = manifest['datasets']
    if sorted(dataset['dataset'] for dataset in datasets) != sorted(DIMENSIONS):
        raise ValueError('Package must include the three structured history datasets')
    for dataset in datasets:
        descriptor = {name: value for name, value in dataset.items() if name != 'batch_id'}
        if dataset['batch_id'] != identifier({'schema_version': version, **descriptor}):
            raise ValueError(f"Invalid batch identifier for {dataset['dataset']}")
        if dataset['dictionary']['table'] != DIMENSIONS[dataset['dataset']][0]:
            raise ValueError(f"Unexpected dictionary for {dataset['dataset']}")
        fact = dataset['facts']
        path = check_artifact(root, fact)
        if parquet.read_metadata(path).num_rows != fact['rows'] or fact['rows'] != dataset['counts']['accepted']:
            raise ValueError(f'Parquet row count mismatch: {path.name}')
        dictionary = check_artifact(root, dataset['dictionary'])
        if sum(1 for _ in csv_rows(dictionary)) != dataset['dictionary']['rows']:
            raise ValueError(f'Dictionary row count mismatch: {dictionary.name}')
        for source in dataset['sources']:
            name = source['source_name']
            if source['path'] != f'ods/{name}' or source['object_key'] != source_object_key(name, source['sha256'], version):
                raise ValueError(f'Invalid source path or object key: {name}')
            check_artifact(root, source)
        for item in dataset['audit']:
            check_artifact(root, item)
    return manifest
