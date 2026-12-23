from calendar import monthrange
from dataclasses import dataclass
from datetime import date, timedelta
from functools import lru_cache
from hashlib import sha256
import re
import unicodedata


MONTH = r'(?:1[0-2]|[1-9])'
DAY = r'(?:3[01]|[12][0-9]|0?[1-9])'
WEEK = re.compile(rf'(?:截至)?({MONTH})月({DAY})日当周')
WEEK_SUFFIX = re.compile(r'\(至([01][0-9])([0-3][0-9])\)')
DAY_PREFIX = re.compile(rf'^([^\d]{{0,16}}?)({MONTH})月({DAY})日')
MONTH_PREFIX = re.compile(rf'^([^\d]{{0,16}}?)(?:1[-—至])?({MONTH})月(?![期龄年月日])')
QUARTER = re.compile(r'第([一二三四1-4])季度')
QUARTERS = dict(zip('一二三四1234', (1, 2, 3, 4) * 2))
STAGE = re.compile(r'初值|修正值|修订值|终值')
UNIT = re.compile(r'\((%|点|指数点|万[人桶套户]|人|千人|亿[^()]{1,8}|万亿[^()]{1,8}|万桶/日|千克|吨|美元/公吨|桶|口)\)$')
MEASURE_RULES = (
    ('annualized_qoq', r'年化季率|年化环比'), ('yoy', r'年率|同比'),
    ('mom', r'月率|环比'), ('qoq', r'季率'), ('wow', r'周率|较上周'),
    ('change', r'变[化动]|增减'),
)
MEASURES = [(code, re.compile(pattern)) for code, pattern in MEASURE_RULES]
CHANGE_MEASURES = {code for code, _ in MEASURES}
REGIONS = re.compile(
    r'^中国香港|^中国台湾|^(?:中国|美国|日本|英国|德国|法国|欧元区|加拿大|意大利|澳大利亚|新西兰|瑞士|'
    r'西班牙|荷兰|瑞典|挪威|韩国|巴西|印度尼西亚|印度|俄罗斯|南非|墨西哥|土耳其|奥地利|比利时|芬兰|葡萄牙|'
    r'希腊|爱尔兰|丹麦|波兰|捷克|匈牙利|新加坡|马来西亚|泰国|菲律宾|香港|台湾|全球)'
)
RATE = re.compile(r'利率决定|利率(?:的)?决[定议]|政策余额利率|联邦基金利率目标|央行基准利率|货币政策评估报告')
CATEGORIES = (
    ('通胀', 'CPI', r'CPI|消费者物价|消费物价|居民消费价格'),
    ('通胀', 'PPI', r'PPI|生产者物价|生产者价格|生产者出厂价格'),
    ('通胀', 'PCE物价指数', r'(?:个人消费支出|PCE).*?(?:物价|价格)|PCE'),
    ('通胀', '其他价格指标', r'物价|价格指数|通[胀膨]|平减指数|价格平均中标价'),
    ('就业', '劳动力市场', r'失业|就业|非农|失业金|薪[酬资]|工[资时]|职位空缺|劳动力'),
    ('经济增长', 'GDP', r'GDP|国内生产总值'),
    ('经济增长', '固定资产投资', r'固定资产投资'),
    ('景气调查', 'PMI', r'PMI|采购经理人?指数|制造业表现指数'),
    ('景气调查', '信心与景气', r'信心指数|信心调查|景气|商业状况|领先指标|同步指标|密歇根大学(?:现况|预期)指数'),
    ('消费与住房', '零售与消费', r'零售|消费支出|汽车销售|批发销售|连锁店销售'),
    ('消费与住房', '住房', r'住房|房屋|房价|房地产|营建许可|建筑许可|新屋|成屋|抵押贷款'),
    ('工业与贸易', '工业生产与订单', r'工业|产能利用|设备利用|工厂订单|制造业订单|耐用品|库存|原油产量'),
    ('工业与贸易', '能源与库存', r'钻井|仓单|EIA|API.*(?:原油|汽油|精炼油)|DOE.*(?:原油|汽油|乙醇|蒸馏油)'),
    ('工业与贸易', '贸易', r'出口|进口|进出口|贸易|经常帐|经常账户'),
    ('货币政策', '货币与信贷', r'货币供[应给]|货币[量总]|央行.*(?:购债|利率)|社会融资|新增.*贷款|活期存款|货币基础'),
    ('债券与金融市场', '债券与资金', r'国债|债券|证券投资|资本流[入出]|持仓|外汇储备|买进外国股票|外资买进日[债股]'),
)
CATEGORY_PATTERNS = [(category, group, re.compile(pattern, re.I)) for category, group, pattern in CATEGORIES]


@dataclass(frozen=True)
class Series:
    series_code: str
    category: str
    indicator_group: str
    name: str
    region_code: int
    value_kind: str = 'number'
    subject: str = ''
    source_name: str = ''
    frequency: str = ''
    measure_type: str = ''
    period_basis: str = ''
    seasonal_adjustment: str = ''
    unit: str = ''
    vote_options: tuple = ()


def last_date(month, day, release_date):
    for year in (release_date.year, release_date.year - 1):
        if not 1 <= month <= 12 or not 1 <= day <= monthrange(year, month)[1]:
            continue
        candidate = date(year, month, day)
        if candidate <= release_date:
            return candidate
    return None


def split_name(raw_name, release_date):
    name = re.sub(r'\s+', '', unicodedata.normalize('NFKC', raw_name))
    stage = STAGE.search(name)
    name = STAGE.sub('', name)
    period_start = period_end = None
    frequency = basis = ''
    if match := WEEK.search(name) or WEEK_SUFFIX.search(name):
        period_end = last_date(*map(int, match.groups()), release_date)
        if period_end:
            period_start = period_end - timedelta(days=6)
            name = name[:match.start()] + name[match.end():]
            if (region := REGIONS.match(name)) and name[region.end():].startswith('上周'):
                name = name[:region.end()] + name[region.end() + len('上周'):]
            frequency = 'weekly'
    elif match := QUARTER.search(name):
        quarter = QUARTERS[match[1]]
        end_month = quarter * 3
        year = release_date.year - (end_month > release_date.month)
        period_start = date(year, end_month - 2, 1)
        period_end = date(year, end_month, monthrange(year, end_month)[1])
        name = name[:match.start()] + name[match.end():]
        frequency = 'quarterly'
    elif match := DAY_PREFIX.match(name):
        period_end = last_date(int(match[2]), int(match[3]), release_date)
        if period_end:
            period_start = period_end
            name = match[1] + name[match.end():]
            frequency = 'daily'
    elif match := MONTH_PREFIX.match(name):
        month = int(match[2])
        year = release_date.year - (month > release_date.month)
        basis = 'year_to_date' if re.search(r'1[-—至]\d+月', match[0]) or 'YTD' in name.upper() else 'single_period'
        period_start = date(year, 1 if basis == 'year_to_date' else month, 1)
        period_end = date(year, month, monthrange(year, month)[1])
        name = match[1] + name[match.end():]
        frequency = 'monthly'
    if re.search(r'[0-9一二三四]+周均值|滚动', name):
        basis = 'rolling'
    return name, period_start, period_end, stage[0] if stage else '', frequency, basis


@lru_cache(maxsize=16384)
def resolve_series(region, name, frequency, basis):
    if region == 116 and name == '日本央行行长白川方明将举行记者会':
        return Series('jp_boj_governor_press_conference', '货币政策', '央行记者会',
                      '日本央行行长记者会', region, 'none', source_name='日本央行')
    if region == 303 and re.fullmatch(r'英国扩大资产购买规模投票比例(?:\(扩大-不扩大\)|-扩大-不扩大)?(?:\(%\))?', name):
        return Series('uk_boe_asset_purchase_votes', '货币政策', '政策投票',
                      '英国扩大资产购买规模投票', region, 'votes', vote_options=('expand', 'do_not_expand'))
    if region == 303 and name == '英国利率决议比例-升息-不变-降息':
        return Series('uk_boe_rate_decision_votes', '货币政策', '政策投票',
                      '英国利率决议投票', region, 'votes', vote_options=('raise', 'hold', 'cut'))
    unit_match = UNIT.search(name)
    unit = unit_match[1] if unit_match else ''
    stem = name[:unit_match.start()] if unit_match else name
    if region == 142 and stem in ('中国城镇固定资产投资年率-YTD', '中国城镇固定资产投资年率'):
        if basis == 'year_to_date' or stem.endswith('-YTD'):
            return Series('cn_urban_fixed_asset_investment_ytd_yoy', '经济增长', '固定资产投资',
                          '中国城镇固定资产投资累计同比', region, frequency='monthly',
                          measure_type='yoy', period_basis='year_to_date', unit='%')
    if RATE.search(stem):
        category, group, value_kind = '货币政策', '央行利率决定', 'number_or_range'
        # The source records rates in percentage points, including the names with an omitted unit.
        unit = unit or '%'
    else:
        category, group = next(((c, g) for c, g, rule in CATEGORY_PATTERNS if rule.search(stem)), ('', ''))
        value_kind = 'number'
    if not category:
        return None
    measure = next((code for code, rule in MEASURES if rule.search(stem)), '')
    seasonal = '未季调' if re.search(r'未季调|未经季节调整|非季调', stem) else '季调' if '季调' in stem else ''
    identity = '\0'.join((str(region), name, frequency, basis))
    series_code = 'calendar_' + sha256(identity.encode()).hexdigest()
    return Series(series_code, category, group, stem, region, value_kind, subject=REGIONS.sub('', stem),
                  frequency=frequency, measure_type=measure, period_basis=basis, seasonal_adjustment=seasonal, unit=unit)
