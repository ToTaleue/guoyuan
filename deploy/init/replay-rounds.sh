#!/bin/bash
# Only the isolated workbench replay database gets a round dimension.
set -eu
for table in daily market_group cep_match late; do
  case "$table" in
    daily) key='batch_id, wind_code, measure, trade_date' ;;
    market_group) key='batch_id, group_version, trade_date' ;;
    cep_match) key='batch_id, wind_code, measure, trade_date, event_rule_id, event_id' ;;
    late) key='batch_id, kafka_partition, kafka_offset' ;;
  esac
  if [[ $(clickhouse-client -q "SELECT count() FROM system.columns WHERE database='guoyuan' AND table='$table' AND name='replay_round'") = 0 ]]; then
    clickhouse-client -q "ALTER TABLE guoyuan.$table ADD COLUMN replay_round UInt64, MODIFY ORDER BY ($key,replay_round)"
  fi
done
