# Archify 原生图型与常见用法

核查日期为 2026-11-27，上游基线为 `d6b0f71f25a3337ed2fcd09c973cacf67be7baba`。上游 Skill 的图型路由列出 10 种原生图，Schema 文档列出对应的 `diagram_type` 和主要字段。以下示例为根据上游用途编写的简短示意。 [图型路由](https://github.com/tt-a1i/archify/blob/d6b0f71f25a3337ed2fcd09c973cacf67be7baba/archify/SKILL.md#type-router) · [Schema 文档](https://github.com/tt-a1i/archify/blob/d6b0f71f25a3337ed2fcd09c973cacf67be7baba/archify/schemas/README.md)

| 图型 | 上游标识 | 常见绘制需求 |
| --- | --- | --- |
| 架构图 | `architecture` | 哪些系统组成一项服务，组件怎样连接，服务及部署边界在哪里 |
| 流程图 | `workflow` | 退款审批经过哪些步骤，什么条件下转人工，失败后怎样处理 |
| 时序图 | `sequence` | 浏览器、API、缓存和数据库之间按什么顺序通信 |
| 数据流图 | `dataflow` | 订单数据来自哪里，经历哪些采集和转换，由哪些系统消费 |
| 状态图 | `lifecycle` | 订单何时从待支付进入已支付或已取消，哪些状态允许重试 |
| 实体关系图 | `erd` | 订单、商品、订单明细如何关联，主键、外键和基数是什么 |
| 类图 | `class` | 支付接口的实现、依赖和组合关系有哪些 |
| 树状图 | `tree` | 模块、功能或组织如何依单一父级逐层展开 |
| 时间线 | `timeline` | 事故从触发告警到恢复分别发生在什么时候 |
| 耗时瀑布图 | `waterfall` | 单次请求的 DNS、API、数据库等耗时区间如何重叠、嵌套 |

选定具体类型时，可把对应标识附进现有 `/archify` 草稿，再由已安装的 Skill 根据需求和对应 Schema 编写图数据，通过 `finalize <type> <candidate.json> <output.html>` 验证并交付交互式 HTML。对类型未指定的描述，上游提供场景路由，歧义时可用 `guide "<scenario>" --json` 辅助判断。 [Skill 工作流](https://github.com/tt-a1i/archify/blob/d6b0f71f25a3337ed2fcd09c973cacf67be7baba/archify/SKILL.md) · [官方场景指南](https://archify.si/guide.html)

启动器默认「其他」适合填写「用图说明退款怎样审批并如何重试」一类自然语言需求，也可手动写明图型或提供已有资料。「其他」是启动器入口，保留由当前安装的 Skill 判断如何绘制的空间。按钮在草稿里指定绘图类型或接收用户描述，后续仍由 DSH 当前会话中的 Archify Skill 处理。 [DSH 接入文档](https://github.com/tt-a1i/archify/blob/d6b0f71f25a3337ed2fcd09c973cacf67be7baba/integrations/deepseek-harness/README.md)

本稿核对了上游文档和 Schema 类型表。运行时类型以当前会话实际加载的 Skill 版本为准。
