# 总体业务规格

将 Revit 或 AutoCAD 可见模型导出为 GLB，保留几何、材质和可查询属性。Viewer 必须能脱离 Autodesk 宿主加载、浏览和检查文件。

## 模块边界

| `src/` 下的模块 | 职责 |
| --- | --- |
| [RevitGltfExporter](revit-export.md) | 采集视图，映射图元、材质和属性 |
| [AutoCadGltfExporter](autocad-export.md) | 采集 DWG ModelSpace 实体、图层、块和属性 |
| [Shared](glb-contract.md) | 构建与宿主无关的 glTF 结构、二进制缓冲区和材质，调用 Draco |
| [draco_encoder_wrapper](draco.md) | 构建 `draco_encoder.dll`，保持导出语义 |
| [web-viewer](frontend.md) | 仅按 [GLB 契约](glb-contract.md) 读取文件，不调用宿主 API |

[超大模型模式](large-model-engine.md)在插件导出后增加离线分块和按需加载。空间目录由独立引擎读取，Viewer 复用现有交互。单文件 GLB 的导出、打开和安装流程保持不变。

## 共通验收

1. 两个插件先显示 `EnableDraco`、`DracoCompressionLevel`（0–10，默认 7）、`IncludeProperties`（默认开启）和 `LargeModel`（默认关闭）。普通模式选择 `.glb` 保存路径。超大模型模式指定新目录并调用独立处理器，遵循[采集与发布](large-model-engine.md#插件流式采集与发布)。
   超大模型可另选[增量导出与断点续传](large-model-engine.md#增量导出与断点续传)，默认关闭。界面提示本机保留模型与已导出的属性。
2. 输出符合 GLB 契约，可用支持相应扩展的标准 glTF 2.0 加载器打开。关闭属性或压缩时省略对应的可选数据或扩展。
3. 导出失败、取消或找不到目标宿主版本或路径时，必须提供诊断信息并恢复宿主临时状态，不得留下未完成的目标文件。

## 发布验收

每次 Tag Release 必须为 [Revit 支持矩阵](revit-export.md#版本支持矩阵)中的每个版本构建并上传独立安装包（当前 9 个 MSI，文件名含年份），同时上传 1 个 AutoCAD MSI 和覆盖全部 MSI 的 `SHA256SUMS.txt`。
