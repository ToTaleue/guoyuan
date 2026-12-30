"""Shared asset matching rules for live and historical news."""
import re

# The dictionary represents Bitcoin with its Binance USDT spot series.
ASSET_ALIASES = {'BTCUSDT.BIN': ('BTC', 'Bitcoin', '比特币', 'BTCUSDT', 'BTC/USDT')}


def asset_pattern(term):
    pattern = re.escape(term)
    if term[0].isascii() and term[0].isalnum():
        pattern = r'(?<![A-Za-z0-9_])' + pattern
    if term[-1].isascii() and term[-1].isalnum():
        pattern += r'(?![A-Za-z0-9_])'
    return re.compile(pattern, re.IGNORECASE)
