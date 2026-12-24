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

## Draco 约定

- 启用压缩时仅编码三角面。`LINES` 始终使用普通 bufferView，不得声明 Draco 扩展。
- 有压缩 primitive 时，根 `extensionsUsed` 和 `extensionsRequired` 必须同时声明 `KHR_draco_mesh_compression`。关闭压缩或仅含线段时均不声明。
- 每个压缩 primitive 的扩展必须给出无 `target` 的 `bufferView` 及属性映射。保留 shadow accessors 描述解码后的 `count`、`type`、`componentType` 和适用的 `min/max`。
