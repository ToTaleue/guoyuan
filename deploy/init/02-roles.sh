#!/bin/bash
# The ClickHouse image runs init scripts locally while remote default access is disabled.
(
  set -eu
  writer=$(sha256sum /write/ch_writer | cut -d' ' -f1)
  reader=$(sha256sum /read/ch_reader | cut -d' ' -f1)
  clickhouse-client --multiquery <<SQL
CREATE USER IF NOT EXISTS stream_writer IDENTIFIED WITH sha256_hash BY '$writer';
CREATE USER IF NOT EXISTS stream_reader IDENTIFIED WITH sha256_hash BY '$reader';
GRANT INSERT ON guoyuan.cep_match TO stream_writer;
GRANT SELECT ON guoyuan.cep_match TO stream_reader;
GRANT INSERT ON guoyuan.daily TO stream_writer;
GRANT INSERT ON guoyuan.late TO stream_writer;
GRANT INSERT ON guoyuan.market_group TO stream_writer;
GRANT SELECT ON guoyuan.daily TO stream_reader;
GRANT SELECT ON guoyuan.replay_snapshot_parts TO stream_reader;
GRANT SELECT ON guoyuan.late TO stream_reader;
GRANT SELECT ON guoyuan.market_group TO stream_reader;
SQL
)
