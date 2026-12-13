import csv
from hashlib import file_digest, sha256
import json

FORMAT_VERSION = 1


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
