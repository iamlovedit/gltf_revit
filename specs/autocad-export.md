# AutoCAD 2020–2024 导出规格

## 构建与安装

目标为 x64、.NET Framework 4.8。默认自动查找 `acdbmgd.dll` 等 API，或指定 `AutoCadInstallPath`。安装脚本和 MSI 将 `AutoCadGltfExporter.bundle` 部署到 `%ProgramData%/Autodesk/ApplicationPlugins/`，保留 `PackageContents.xml` 和 `Contents/` 下的插件及依赖。

## 导出行为

- `EXPORTGLB` 按[共通流程](overview.md#共通验收)导出当前 DWG 可见的 `ModelSpace` 实体。临时提高 `Database.Facetres`，成功或异常均须恢复原值并释放文档锁和事务。
- 支持实体、曲面、网格、Region、Hatch、文字/标注、Curve 和 BlockReference。复杂注记可递归分解，块递归最多 32 层。
- 按有效图层聚合节点，分别输出三角面和线段，曲线按线段处理。块内容不依赖插入颜色或图层时复用模板 mesh 并保留实例矩阵，否则展开并继承上下文。
- 按 `INSUNITS` 转米，Z-up 转 Y-up。按 ByLayer、ByBlock 或实体颜色生成 PBR 材质。图层和块属性遵守 [GLB 契约](glb-contract.md#属性约定)。

## 验收条件

1. 排除 PaperSpace。不可见或处理失败的实体计入跳过统计并输出诊断。
2. 对混合几何和纯线模型核对 [Draco 约定](glb-contract.md#draco-约定)，线段始终未压缩。
3. Viewer 可枚举、独立显示或隐藏图层，能拾取块实例的变换和属性。
