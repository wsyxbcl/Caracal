# Caracal 1.2.0-rc.2 与 Serval、Waxbill 的联调说明

2026-12-17 · [线上测试站](https://caracal.hinature.cn/) · [Caracal d3c97ec](https://github.com/wsyxbcl/Caracal/tree/d3c97ec) · [标注设计](https://github.com/wsyxbcl/Caracal/blob/d3c97ec/docs/media-annotation.md)

对照本地 Serval 0.8.3-rc.2（`caracal-rc2`，`c764d32`）和 Waxbill 2.1.0-rc.4（`dev`，`634adb0`）。本轮无需升级桥协议。以下涉及新增写入能力的内容均待协商。

## 现有交换规则

| CSV 列 | Caracal 约定 |
| --- | --- |
| `description` | 文件备注，支持多行。编辑后同步到该文件的全部观察行。原值冲突时保留，用户确认后才统一 |
| `count` | 当前观察行的总数量，新输入为正整数或空白 |
| `sex` | 可多选，例 `female\|male` |
| `life_stage` | 可多选，例 `adult\|juvenile`，另有 `subadult` |
| `behavior` | 多选，首项为主要行为，例 `marking\|vigilance`。兼容旧词条和自定义值 |

多选仅表达该行存在的属性，不表达各组数量或个体间的对应关系。保留已有重复观察行，不按数量拆行。无值时不要求增加新列。用户需导出 CSV 保存完整标注，重新从 XMP 生成表无法还原仅在 Caracal 修改的这些值。

## 给 Serval

1. 请确认 `observe -x` 的数量和性别语义。在 `src/tags.rs` 中先对文件标签使用竖线拼接，再按 image 连接物种和个体行。同一文件有多个物种时，数量和性别可能被复制到多行。请提供一份已脱敏的多物种、多数量与性别标签样表，约定能否识别文件级来源。双方先避免把重复值累计为各物种的独立数量，或把用户逐行修改的值合并写回文件标签。
2. 请确认有哪些表格处理命令承诺透传额外列，优先验证 Caracal 导出后经 capture 生成事件表的路径。检查中文、引号、换行、分隔符和重复观察行。若输出会丢列，请明确提示保留原标注表。当前不要求调整 observe 的默认列数。
3. 后续若接入文件备注，请先约定读取来源、写入目标、字段缺省与明确清空、原文冲突和多语言保留。`src/tags/coordinates.rs` 在标准 GPS 不可用时也会检查 `dc:description` 等注释，需验证写入前后坐标来源和结果不变。现有 `src/protocol.rs` 不接受 `description` 写入，不要直接发送。

## 给 Waxbill

1. 保留 `capabilities.batchWriteback`、`X-Caracal-View`、`POST apply` 和逐文件回执。可写字段仍为 `species`、`individual`、`rating`。Caracal 会从提交 CSV 和字段清单排除上述五列。批量物种替换、移除仍按文件提交最终字段值，不新增操作类型。
2. 请验证确认页只列本次实际写入的字段。批量移除在浏览器中预检，涉及最后一个物种或个体时整批取消，无需 Waxbill 重复实现界面。确认写入不会更新原始 CSV，成功提示应限定为提交的 XMP 字段。
3. 将来仅在已确认配套 Serval 支持时，再通过单独的能力声明启用备注。不要从批量回写能力推断备注支持。观察行属性仍需先解决行与文件之间的映射。

## Windows Edge 联测

使用可丢弃的媒体副本和已有 sidecar。请记录三端版本、授权过程、原生确认页、写回后读回结果及失败步骤。

- 仅改备注或观察属性，待写入为零。下载 CSV 后重新打开应保留修改。
- 同一文件改评分和备注，确认页只出现评分。先取消并核对 XMP 不变，再确认并读回。CSV 仍可导出备注。
- 批量替换物种，覆盖多物种和重复观察行。验证一次确认、个体保留、部分失败仅重试剩余文件。另测只读桥与普通 CSV 仍能导出。
- 验证本机网络授权、照片加载、视频拖动、倍速，以及在中文输入法中按 Esc 不误关查看器。

已完成浏览器模拟回写和 Serval `xmp write --dry-run`。真实 Waxbill 批量链路使用 `xmp set`，仍需 Windows 原生确认及落盘读回验证。

## 2026-12-20 补充 · 六列标注与 capture 实测

Caracal 工作版在上述五列之外增加媒体级 `keywords`。手动关键词用 `|` 分隔，备注中的 #词 只参与检索。六列均随完整标注 CSV 导出，均不提交给 Waxbill 回写。

用 Caracal 导出的合成表（3 个文件、5 行，含同文件多物种和多个体、空值、中文、引号、换行及多值）测试 Serval 0.8.3-rc.2。分别以 `species` 和 `individual` 为分组运行 `capture tags.csv --event --by <分组> --min-gap 30 --measure-from last-record --deployment-level 2`，两次均成功。

| 分组 | 事件表行数 | 独立捕获表行数 | 两类表保留的标注列 |
| --- | ---: | ---: | --- |
| species | 5 | 3 | 0 / 6 |
| individual | 5 | 2 | 0 / 6 |

**请保留 Caracal 导出的原标注 CSV。** 两类分析表都缺少 `description`、`keywords`、`count`、`sex`、`life_stage` 和 `behavior`。汇总表的 `count` 表示捕获统计，不能用于恢复观察数量。请 Serval 侧明确事件表是否计划透传额外列，独立捕获合并多行时也需明确字段取舍。Windows Edge 下的实际 XMP 写入与读回仍待联测。
