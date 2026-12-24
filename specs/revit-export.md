# Revit 多版本导出规格

## 版本支持矩阵

必须支持下表所有 x64 版本。每次构建只生成一个年份的插件程序集和 `.addin`，禁止跨版本加载 Revit API 或用反射、动态绑定共用插件 DLL。

| Revit | 目标框架 | API 适配 |
| --- | --- | --- |
| 2019–2020 | `net48` | 传统单位和参数 API |
| 2021–2024 | `net48` | ForgeTypeId 单位 API，2024 起支持 64 位 ElementId |
| 2025–2026 | `net8.0-windows` | 现代 .NET 宿主 |
| 2027 | `net10.0-windows` | API 包要求 .NET 10 |

2028+ 属于后续扩展，沿用现代宿主分组。新增年份前必须验证并登记对应 API 包版本和目标框架。

## 架构与 API 适配

- `Core` 复用导出流程，定义几何、材质和属性中间模型并处理错误，不得引用任何 Revit API。
- `Adapters` 按 `RevitVersion` 条件编译，将目标版本 API 适配到 Core 接口。单位转换、参数读取及 `ElementId` 字符串转换均在此层完成。
- 唯一的 [SDK-style 参数化宿主项目](../src/RevitGltfExporter/RevitGltfExporter/RevitGltfExporter.csproj) 只引用目标年份的 Revit API，负责外部命令、WPF UI、宿主生命周期和版本清单。

## 导出行为

- 外部命令仅接受活动 `View3D`。否则提示切换三维视图，返回 `Cancelled` 且不创建文件。选项和保存流程见[共通验收](overview.md#共通验收)。
- 通过 `CustomExporter` 和 `IExportContext` 只读采集当前视图可见几何，不开事务修改模型。按图元建 node，按材质建 primitive。
- 位置转为 `(X, Z, -Y) * 0.3048`，法线只换轴。材质映射 PBR base color、alpha、metallic、roughness，透明材质使用 `alphaMode: BLEND`。
- 节点遵守 [GLB 属性约定](glb-contract.md#属性约定)。开启属性时写入参数字典，适配器须将双精度参数转为米、平方米等规范单位，禁止直接写入内部单位。

## 构建与依赖

构建参数必须包含 `RevitVersion`，据此选择框架、编译符号、API 包、程序集名及独立的输出和中间目录。VS 解决方案为每个年份提供 `Revit<年份>-Debug` 和 `Revit<年份>-Release`，年份映射到 `RevitVersion`，后缀映射到基础配置。命令行可传 `/p:RevitVersion`，示例见[编译 Revit 插件](../README.md#build-revit)。

| 编译引用 | 选择与校验 |
| --- | --- |
| 默认 NuGet | `Revit_All_Main_Versions_API_x64` 严格锁定 `<RevitVersion>.0.0`，不得自动升级 |
| `UseLocalRevitReferences=true` | 仅此模式用 `RevitInstallPath` 查找 API，允许同主版本更新版，不得修改默认路径适配本机 |

包版本不符，或本机模式下路径缺失、程序集不存在、主版本不符时，构建必须失败并明确诊断。运行时由宿主加载 API，不得将 API DLL 复制到输出目录。

## 输出与安装

`output/Revit<年份>/` 必须包含对应插件、`.addin`、`GltfExporter.Shared.dll`、`Newtonsoft.Json.dll` 和 `draco_encoder.dll`，2025+ 另含 `.deps.json`。

| 安装方式 | 清单目录 |
| --- | --- |
| 当前用户脚本 | `%AppData%/Autodesk/Revit/Addins/<version>/` |
| 全局 MSI，2019–2026 | `%ProgramData%/Autodesk/Revit/Addins/<version>/` |
| 全局 MSI，2027 | `%ProgramFiles%/Autodesk/Revit/Addins/2027/`（64 位） |

脚本应支持显式年份列表。找不到目标安装目录时跳过或失败并说明原因，不得静默安装到其他版本。不同年份不得共用清单或互相覆盖程序集。MSI 必须将插件及依赖放在清单相对路径指向的 `RevitGltfExporter` 子目录。发布见[发布验收](overview.md#发布验收)。

## 验收条件

1. 矩阵内每个年份至少独立完成一次 Release 构建、安装和宿主手工导出。用同一模型核对 GLB 契约，除版本诊断字段外，几何、材质和属性语义一致。
2. 普通三角 primitive 均有 `POSITION`、`NORMAL`、索引和材质，有 UV 时含 `TEXCOORD_0`。启用 [Draco](draco.md) 后仅压缩三角面，Viewer 能解码。
3. 保留链接模型和族实例变换，异常图元不得导致导出静默成功。逐版本验证非三维视图、取消、失败和路径错误，满足共通验收。
