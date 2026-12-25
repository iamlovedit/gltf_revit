# GLB 数据契约

## 文件与根对象

- 输出 glTF 2.0 Binary（`.glb`），依次含一个 JSON chunk 和一个 BIN chunk。两个 chunk 和 `buffers[0].byteLength` 均按 4 字节对齐。
- 根对象包含 `asset.version: "2.0"`、`scene: 0`、`scenes[0]`、`nodes`、`meshes`、`materials`、`accessors`、`bufferViews`、`buffers[0]`。
- 坐标为右手系、Y-up、米。三角面使用 `mode: 4`，线段使用 `mode: 1`。

## 属性约定

根 `extras` 必须含 `schemaVersion: "1.0.0"`、`unit: "meter"` 和 `source`（`"Revit"` 或 `"AutoCAD"`）。AutoCAD 另写 `originalUnit` 字符串。Revit 应写 `sourceVersion`（如 `"2024"`），仅供诊断，Viewer 不得据此决定加载逻辑。

| 节点 `extras` | 始终保留 | 按条件写入 |
| --- | --- | --- |
| Revit 图元 | `elementId`，十进制字符串，兼容 64 位 ID | 可选字符串 `category`、`family`、`type`。开启属性时写 `parameters` 字典 |
| AutoCAD 图层 | `layer` 字符串 | 有颜色时写 `layerColor`（RGB 整数数组，各 0–255）。开启属性时写 `entities` 实体数组 |
| AutoCAD 块实例 | `handle`、`layer` 字符串 | 可选 `linetype`、`lineweight`、颜色、`xdata`、`extDict` 引用 |

关闭属性时省略 `parameters`、`entities` 等受开关控制的字段，不得以空对象或空数组代替。Viewer 忽略未知字段。

用于[超大模型分块](large-model-engine.md)的可选信息遵循以下约定。

- 导出的链接图元或嵌套块可附加字符串 `instancePath`，按父到子依次记录放置标识。同一批次由多个文件组成时，处理器使用相对文件路径区分来源。若指定根 `extras.documentId`，它须唯一标识来源文档。
- 开启属性时，AutoCAD 的 `entities` 条目可附加 `indexRange: [primitiveIndex, firstIndex, indexCount]`。三个值均为整数，前两项从零开始，后两项以索引元素计数。只在明确知道最终顺序的 primitive 上记录，Draco 三角面省略。处理器仅在整个图层有完整、互不重叠的映射时使用实体粒度。旧文件可继续按图层查看。
- 流式采集的每批都是可独立读取的 GLB。根 `extras.documentId` 在同一导出会话内保持一致，`part` 为从零起的批次整数。批号只参与没有源标识的图层或节点回退键。节点矩阵按列存储，平移量在本地坐标重定位前保持双精度。各批次的 mesh、材质、accessor、bufferView 下标均从自己的表中解析。
- [增量模式](large-model-engine.md#增量导出与断点续传)使用稳定的来源摘要作为 `documentId`，发布物不得写入本机完整路径。每批仍可单独打开，不含指向私有几何缓存的 URI。复用不改变源节点属性或实例路径。
- 流式根对象可包含 `extras.moduleCandidate`，其中 `path` 是以斜杠开头的完整链接或块实例路径，`translation` 是以米为单位的 Y-up 平移三元组。可选 `rotation` 是列主序 Y-up 正交旋转矩阵的 9 个分量，缺省为单位阵。可选 `definition` 只帮助选择待比对的候选。批次仍包含原始完整路径和世界变换。处理器须按[重复模块验证规则](large-model-engine.md#重复模块)核对后才能复用。
- 需要跨源分片时，各片显式给出同一个 `documentId`、`instancePath` 和源对象标识，并在节点 `extras` 中设置 `fragment`。没有分片标记的冲突不能静默合并。

## Draco 约定

- 启用压缩时仅编码三角面。`LINES` 始终使用普通 bufferView，不得声明 Draco 扩展。
- 有压缩 primitive 时，根 `extensionsUsed` 和 `extensionsRequired` 必须同时声明 `KHR_draco_mesh_compression`。关闭压缩或仅含线段时均不声明。
- 每个压缩 primitive 的扩展必须给出无 `target` 的 `bufferView` 及属性映射。保留 shadow accessors 描述解码后的 `count`、`type`、`componentType` 和适用的 `min/max`。
