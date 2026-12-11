# 目标资产日行情清洗

核查日期为 2026 年 12 月 11 日。输入位于 `data/目标资产价格变量/`，包括代码对照及 39 份行情 CSV，共 314,318 条行情。逐文件校验了观测字段、日期格式与唯一性、有限数值、起止日期和原件条数。清洗产物及质量清单保留源文件关联，原件用于对账。

本轮清洗已完成。已确认的 49 条排除记录已应用到日经 225 清洗副本，7,158 项待核对记录保留在质量清单中。输出为本地 CSV。

## 按源文件记录

「基础核查通过」表示通过上述文件级校验。带待核对标记的记录保留源值。`dim_asset` 的行数与日期范围记录的是原件口径。

| 源文件 | Wind 代码 | 原件行数 | 行情处理 |
| --- | --- | ---: | --- |
| `代码对照.csv` | — | 40 | 剔除「全球高收益债」缺失记录，输出 39 条资产。移除状态列，标准化交易日历并补齐报价单位。 |
| `中证1000.csv` | `000852.SH` | 5,179 | 基础核查通过。 |
| `中证500.csv` | `000905.SH` | 5,179 | 基础核查通过。 |
| `中证红利.csv` | `000922.CSI` | 5,179 | 基础核查通过。 |
| `创业板指.csv` | `399006.SZ` | 3,865 | 基础核查通过。 |
| `恒生指数.csv` | `HSI.HI` | 11,428 | 基础核查通过。 |
| `恒生科技指数.csv` | `HSTECH.HI` | 2,786 | 基础核查通过。 |
| `沪深300.csv` | `000300.SH` | 5,899 | 基础核查通过。 |
| `科创50.csv` | `000688.SH` | 1,533 | 基础核查通过。 |
| `新兴市场指数.csv` | `891800.MI` | 9,655 | 基础核查通过。 |
| `日经225.csv` | `N225.GI` | 11,772 | 应用 49 条休市日前值排除，剩 11,723 行。其余 320 条历史周六价格、660 条同日收盘差异和 7 条参考收盘缺失保留待核对。 |
| `标普500.csv` | `SPX.GI` | 14,202 | 基础核查通过。 |
| `泛欧斯托克50.csv` | `SX5E.DF` | 3,748 | 基础核查通过。 |
| `纳斯达克100.csv` | `NDX.GI` | 10,392 | 基础核查通过。 |
| `英国富时100.csv` | `FTSE.GI` | 9,445 | 基础核查通过。 |
| `道琼斯工业平均.csv` | `DJI.GI` | 14,202 | 基础核查通过。 |
| `Brent原油.csv` | `B00.IPE` | 8,485 | 基础核查通过。 |
| `COMEX白银期货.csv` | `SI.CMX` | 9,149 | 基础核查通过。 |
| `COMEX铜期货.csv` | `HG.CMX` | 6,904 | 基础核查通过。 |
| `COMEX黄金期货.csv` | `GC.CMX` | 9,149 | 基础核查通过。 |
| `NYMEX天然气.csv` | `NG00.NYM` | 9,091 | 基础核查通过。 |
| `WTI原油.csv` | `CL00.NYM` | 9,662 | 保留 2020-04-20 的源值 −13.1 美元/桶。 |
| `伦敦金现货指数.csv` | `SPTAUUSDOZ.IDC` | 9,445 | 基础核查通过。 |
| `有色金属指数.csv` | `NH0700.NHF` | 1,901 | 基础核查通过。 |
| `波罗的海干散货指数BDI.csv` | `BDI.GI` | 9,445 | 基础核查通过。 |
| `豆粕.csv` | `M.DCE` | 6,261 | 3 条周末行情保留待核对。 |
| `欧元兑美元.csv` | `EURUSD.FX` | 12,941 | 1999-01-01 前 6,068 条记录保留并标记，历史汇率的构造口径待确认。 |
| `澳元兑美元.csv` | `AUDUSD.FX` | 11,994 | 基础核查通过。 |
| `美元兑日元.csv` | `USDJPY.FX` | 12,106 | 基础核查通过。 |
| `美元兑离岸人民币.csv` | `USDCNH.FX` | 3,521 | 基础核查通过。 |
| `美元指数DXY.csv` | `USDX.FX` | 13,950 | 基础核查通过。 |
| `中国10年国债收益率.csv` | `S0059749` | 6,076 | 139 条周末收益率与中债公开数据一致，保留。较早 25 条待核对。 |
| `中国1年国债收益率.csv` | `S0059744` | 6,076 | 周末日期与源 10 年期文件一致，保留。较早 25 条待核对。 |
| `中国30年国债收益率.csv` | `S0059752` | 6,076 | 周末日期与源 10 年期文件一致，保留。较早 25 条待核对。 |
| `中国5年国债收益率.csv` | `S0059747` | 6,076 | 周末日期与源 10 年期文件一致，保留。较早 25 条待核对。 |
| `德国10年期国债收益率.csv` | `G0008066` | 7,291 | 基础核查通过。 |
| `日本10年期国债收益率.csv` | `G1235664` | 9,846 | 70 条周末收益率逐条与日本财务省历史数据核对一致，保留。 |
| `美国10年期国债收益率.csv` | `G0000891` | 14,073 | 基础核查通过。 |
| `英国10年期国债收益率.csv` | `G0006353` | 7,157 | 基础核查通过。 |
| `比特币BTC.csv` | `BTCUSDT.BIN` | 3,179 | 按自然日核对，覆盖区间内无缺日，保留周末行情。 |

## 任务文件

| 文件 | 内容及用途 |
| --- | --- |
| [`patches/nikkei_closed_days.csv`](patches/nikkei_closed_days.csv) | 49 条经假日资料和日经参考序列核对的休市日沿用前值记录。只有日期和原值同时匹配时才排除。 [日本内阁府节假日](https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html) · [JPX 历史](https://www.jpx.co.jp/corporate/about-jpx/history/01-01.html) |
| [`reference/nikkei_reference.csv`](reference/nikkei_reference.csv) | 12,090 条参考记录，覆盖 1979-12-28 至 2026-04-30，保留来源的缺值标记，用于收盘价对照。 [FRED 数据列表](https://fred.stlouisfed.org/data/NIKKEI225) |
| [`reference/japan_public_holidays.csv`](reference/japan_public_holidays.csv) | 从日本内阁府公开 CSV 提取的同区间假日。 [来源 CSV](https://www8.cao.go.jp/chosei/shukujitsu/syukujitsu.csv) |
| [`reference/japan_10y_weekends.csv`](reference/japan_10y_weekends.csv) | 从日本财务省历史数据提取的 70 条周末收益率，单位为百分数。 [日本财务省](https://www.mof.go.jp/english/policy/jgbs/reference/interest_rate/index.htm) |
| [`reference/chinabond_10y_weekends.csv`](reference/chinabond_10y_weekends.csv) | 从中债 10 年期历史查询提取的 139 条周末收益率，单位为百分数。 [中债国债收益率曲线](https://yield.chinabond.com.cn/cbweb-pbc-web/pbc/showHistory) |
| [prepare_references.py](prepare_references.py) | 从已下载的 FRED、日本内阁府、日本财务省和中债来源文件提取本表所列的四份参考 CSV。 |

欧元由 1999 年 1 月 1 日起启用，该日期用于标记早于启用日的 EURUSD 观测。 [欧洲央行](https://www.ecb.europa.eu/euro/intro/html/index.en.html)

## 重跑

从仓库根目录执行。质量核查使用任务目录内的固定参考 CSV，无需联网。

```sh
rtk proxy python3 data-pipelines/ingest/dim_asset.py \
  --source 'data/目标资产价格变量/代码对照.csv' \
  --output cleaned-data/dim_asset.csv

rtk proxy python3 data-pipelines/ingest/market_quality.py \
  --source-dir 'data/目标资产价格变量' \
  --output-dir cleaned-data/market \
  --nikkei-reference 'data-pipelines/cleaning/目标资产价格变量/reference/nikkei_reference.csv'
```

### 生成文件

| 文件 | 用途 |
| --- | --- |
| `cleaned-data/dim_asset.csv` | 39 条资产字典记录，供 MySQL `dim_asset` 导入。日期和行数采用原件口径。 |
| `cleaned-data/market/日经225.csv` | 应用排除清单后的行情副本，共 11,723 行。 |
| `cleaned-data/market/market_quality.csv` | 按源文件和原件行号追溯质量标记，记录日期、原值、处理结果、原因及可用的参考值。该批次有 49 条排除记录、627 条保留标记和 7,158 项待核对记录。 |

需要更新参考快照时，用 `prepare_references.py --help` 查看提取参数。FRED 使用数据列表页面，日本国债使用 `jgbcme_all.csv`，中债使用国债收益率曲线 10 年期分年查询页面。更新排除清单时复核命中的源日期和原值。 [参考数据提取脚本](prepare_references.py) · [资产字典脚本](../../ingest/dim_asset.py) · [行情质量脚本](../../ingest/market_quality.py)
