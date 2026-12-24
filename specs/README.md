# 规格索引

分析需求、制定计划、实现或测试前，按任务读完主规格和关联规格。跨模块任务须覆盖所有相关行。涉及压缩或解码时加读 [Draco](draco.md)。导出端和 Viewer 的改动都须遵守 [GLB 契约](glb-contract.md)。

| 任务 | 主规格 | 关联规格 |
| --- | --- | --- |
| 架构、共用选项、异常处理 | [总览](overview.md) | 受影响模块 |
| Revit 导出、API 适配、版本矩阵 | [Revit](revit-export.md) | 总览、GLB 契约 |
| AutoCAD 导出、图层、块 | [AutoCAD](autocad-export.md) | 总览、GLB 契约 |
| Shared、坐标、属性、扩展 | [GLB 契约](glb-contract.md) | 总览及受影响的导出端、Viewer |
| 原生库、编码与部署 | [Draco](draco.md) | 总览、GLB 契约及受影响模块 |
| Web 加载、交互、性能 | [Viewer](frontend.md) | GLB 契约 |
| 安装、MSI、Tag Release | [发布验收](overview.md#发布验收) | 对应插件、Draco |

## 验收规则

- 以本目录的行为约束和验收条件为准，正文中的“必须”同样适用。[构建指南](../README.md)和[开发文档](../development.md)供操作参考。
- 性能目标用于回归比较。宿主或浏览器无法自动化测试时，必须记录手工验证环境与结果。
