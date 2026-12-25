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
# These rules were checked against the unmatched-source audit. Keep the first set
# ahead of them so existing series retain their published categories.
ADDITIONAL_CATEGORIES = (
    ('通胀', '其他价格指标', r'HICP|WPI|RBA商品指数|GDT平均中标价|部门因子-消费价格|通货膨胀率'),
    ('就业', '劳动力市场',
     r'劳动参与率|岗位变动|招聘广告|求才求职|求职(?:总)?人数|裁员|劳工成本|劳动成本|'
     r'实际周薪|实际收入|劳动现金收入|平均时薪|平均每周收入|月薪'),
    ('景气调查', 'ISM调查', r'ISM'),
    ('景气调查', 'PMI', r'采购经理人|(?:AIG(?:/CBA)?|BNZ|新西兰)服务业表现指数|AIG建筑业表现指数'),
    ('景气调查', '信心与景气',
     r'ZEW|IFO商业|PCSI|谘商会|密歇根大学|经济观察家|短观|CFIB商业晴雨表|CBI企业乐观|NZIER商业信心|'
     r'(?:N?BNZ|ANZ)商业|INSEE(?:生产|产出)前景|先行指标|德州服务(?:部门)?展望|ANZ消费者|'
     r'瑞信/CFA经济(?:预期|现况)|商业预期.*制造业乐观|看好.*货币条件|企业展望未来|未来3个月无法偿最低债'),
    ('景气调查', '地区联储调查', r'(?:费城|纽约|达拉斯|芝加哥|里士满|里奇蒙德|堪萨斯(?:城)?)联储.*指数'),
    ('财政', '公共财政',
     r'政府预算|政府收支|政府差额|公共部门.*净借款|预算(?:盈余|余额|收支|现金余额)|'
     r'财政(?:余额|赤字|预算)|联邦税收|OBEGAL|政府消费性支出'),
    ('消费与住房', '零售与消费',
     r'家庭支出|家庭收入增长预期|个人支出|个人收入|消费者支出|私人支出|信用卡支出|'
     r'(?:超市|商场|新车)销售|(?:新车|车辆)登记|(?:卡车|汽车)销量|新汽车总量|UBS消费指数'),
    ('消费与住房', '住房', r'NAHB房产|新建住宅|营建(?:订单|完工)|投资房贷款|自住型贷款'),
    ('经济增长', '投资与企业经营',
     r'固定资本|资本支出|商业投资|商业总值|企业(?:破产|获利|盈利|经营利润)|公司税前利润|勘探支出'),
    ('经济增长', '经济活动与产出',
     r'最终销售|总需求|劳动生产率|制造业(?:产出|产值|产量|活动|装船|销售|生产|新订单|未完成订单)|'
     r'建筑业产出|(?:第三|所有)产业活动|服务业(?:产出|年率|月率)|服务部门增长|IGAE经济活动|'
     r'IBC-BR经济活动|基础设施产值|营建支出|所有建筑价值|生产能力指数'),
    ('工业与贸易', '工业生产与订单',
     r'核心机械订单|机床订单|装船月率|资本品(?:订单|出货)|SEMI订单出货|汽车产量|'
     r'(?:钢铁|汽车)产出|(?:机械|资源)输出|供应链压力指数|外销订单'),
    ('工业与贸易', '能源与原材料',
     r'发电装机容量|(?:用|供)电量|精炼厂平均开工率|METI(?:汽油|煤油|总油品)销售|'
     r'(?:黄金|白银|矿业|铂(?:金|族金属)|原铝|棕榈油)产量|USDA.*产量预估|LME铜存量'),
    ('工业与贸易', '贸易', r'国际收支|经常账'),
    ('货币政策', '政策利率与操作',
     r'现金利率|基准利率|基本利率|政策利率|贷款市场报价利率|中国(?:一年|五年)期贷款利率|'
     r'存款利率|贴现率|(?:逆回购|回购)利率|(?:贷款|存款)工具利率|隔夜(?:拆借|借款|目标)利率|'
     r'SELICE?利率|长期贷款利率TJLP|(?:附加|基础|基本)余额利率|(?:宏观附加|基础)平衡利率|'
     r'LIBOR.*(?:目标|区间)|联邦基金利率FFR预期|超额准备金|央行.*(?:资产购买|企业债购买|量化宽松|收益率目标|MPC投票)|'
     r'美联储资产负债表|MLF.*(?:操作规模|中标利率)|存款准备金率|^韩国利率$'),
    ('货币政策', '货币与信贷',
     r'基础货币|广义货币|金融机构流动性|(?:银行|企业|家庭|私人|投资者|各项)贷款|'
     r'贷款与贴现|贷款人员变动|印尼贷款|^日本贷款$|消费信贷|信贷扩张|个人融资|存款增长'),
    ('债券与金融市场', '资本与外汇',
     r'资本净流入|外国直接投资|外商直接投资|净直接投资|直接投资与投资组合|投资组合净流入|'
     r'净买入.*(?:证券|公债)|买进外[股债]|外资买进|外资持有.*公债|外汇存底|外汇流|外汇(?:交易|干预)|'
     r'结售汇|黄金储备|国际储备|储备资产|官方.*储备|外币流动性|人民币在全球支付中占比|'
     r'料本财年.*兑日元均值|黄金涨幅预期'),
    ('债券与金融市场', '债券发行与风险', r'FRN浮息票据|TIPS竞拍|公债|国库券|持有美债|外债额|公司债市困境|整体全面风险评分'),
    ('人口与旅游', '人口流动与旅游', r'移民净流入|国际旅游人数|隔夜停留总人数|海外游客'),
)
CATEGORY_PATTERNS = [(category, group, re.compile(pattern, re.I))
                     for category, group, pattern in CATEGORIES + ADDITIONAL_CATEGORIES]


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
    if region == 304 and name == '德国季调后消费品指数-制造业分项':
        return Series('de_manufacturing_consumer_goods_new_orders_value_sa', '工业与贸易', '工业生产与订单',
                      '德国制造业消费品新订单金额指数（季调）', region, source_name='德国联邦银行',
                      frequency='monthly', period_basis='single_period', seasonal_adjustment='季调', unit='指数点')
    if region == 110 and re.fullmatch(r'中国香港MPFA(?:积金局)?规定储蓄率\(‰\)(?:\(发布\))?', name):
        return Series('hk_mpfa_prescribed_savings_rate', '社会保障', '强积金', '香港积金局规定储蓄率', region,
                      source_name='香港强制性公积金计划管理局', frequency='monthly', unit='‰')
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
