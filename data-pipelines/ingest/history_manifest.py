import csv
from hashlib import file_digest, sha256
import json
from pathlib import PurePosixPath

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
