# Revit、AutoCAD 与 Web Viewer 开发指南

开发前按[规格索引](specs/README.md)选择必读文档。行为和验收条件由 `specs/` 定义，构建、安装及发布命令见[仓库 README](README.md)。[初始需求](business.md)保留项目立项时的背景。

## 从哪里开始

| 改动 | 代码入口 | 调试时关注 |
| --- | --- | --- |
| Revit 视图与属性 | [命令](src/RevitGltfExporter/RevitGltfExporter/Commands/ExportGlbCommand.cs) → [Adapters](src/RevitGltfExporter/Adapters) → [Core](src/RevitGltfExporter/Core) | 宿主 API 差异、实例变换、单位换算 |
| DWG 实体与块 | [命令](src/AutoCadGltfExporter/Commands/ExportGlbCommand.cs) → [DwgExportContext](src/AutoCadGltfExporter/Export/DwgExportContext.cs) | 有效图层、颜色继承、块模板复用 |
| GLB 结构 | [GltfSchema](src/Shared/GltfSchema.cs)、[GltfBuilder](src/Shared/GltfBuilder.cs)、[LineBuilder](src/Shared/LineBuilder.cs) | 从节点跟踪到 primitive、accessor 和 BIN 字节 |
| Draco | [DracoNative](src/Shared/DracoNative.cs) → [原生包装库](src/draco_encoder_wrapper) | 编码错误、DLL 路径与属性映射 |
| 浏览器 | [App](src/web-viewer/src/App.tsx) → [Viewer](src/web-viewer/src/viewer/Viewer.tsx) → [SceneManager](src/web-viewer/src/viewer/SceneManager.ts) | 加载进度、场景资源、拾取和工具状态 |
| 安装与发布 | [安装脚本](scripts/install-plugins.ps1)、[打包脚本](scripts/build-release.ps1)、[WiX](installers)、[发布工作流](.github/workflows/release-installers.yml) | 清单位置、程序集路径、发布资产和校验和 |

## 构建和调试

先创建 `output/` 并构建 [Draco](specs/draco.md)。离线构建用 `-DracoSourceDir` 指向源码树。若要调试原生库，构建时用 `-Config Debug`，在 MSBuild 中匹配 `/p:DracoEncoderConfiguration=Debug`。

### Revit

在 [Revit 解决方案](src/RevitGltfExporter/RevitGltfExporter.slnx)中按[版本矩阵](specs/revit-export.md#版本支持矩阵)选择年份和配置。默认还原该年份的 NuGet API。调试时检查 `Revit.exe`、`.addin` 中的 `Assembly` 和 `output/Revit<年份>/` 是否对应同一宿主。

`Application.OnStartup` 注册 Ribbon 命令。三维视图的 `CustomExporter` 回调先填充中间模型，`RevitExportWriter` 再构建材质、节点和网格。排查几何问题时，分别检查适配层采集的数据和写入器产生的 GLB。详见 [Revit 导出实现](docs/revit-glb-export-implementation.md)。

### AutoCAD

本机开发时用 `AutoCadInstallPath` 指定 API 目录，发布脚本通过 `UseAutodeskNuGetReferences=true` 使用 NuGet 编译引用。检查完整的 `AutoCadGltfExporter.bundle`，重启 AutoCAD 后运行 `EXPORTGLB`。实体分派、曲线采样和块递归见 [AutoCAD 导出实现](docs/autocad-glb-export-implementation.md)。

### Web Viewer

在 `src/web-viewer/` 运行 `pnpm install` 和 `pnpm dev`。本地文件由 `App` 创建对象 URL，[AsyncGltfLoader](src/web-viewer/src/viewer/AsyncGltfLoader.ts) 分块读取并组装缓冲区后调用 `parseAsync`，`SceneManager` 分批加入场景。排查进度时分别观察读取结束、解析完成和场景就绪三个时点。

运行 `pnpm test` 回归检查进度、加载失败、取消、重试和图元 ID。运行 `pnpm typecheck` 和 `pnpm build` 后，检查 [Vite 配置](src/web-viewer/vite.config.ts)从 three.js 复制的 `dist/draco/` 解码资源。发布整个 `dist/` 目录并核对站点的 `/draco/` 请求。

## 联调检查

按[共通验收](specs/overview.md#共通验收)和对应模块规格选取样例。对同一模型切换压缩和属性选项，分别核对 GLB 内容与 Viewer 表现。

| 场景 | 检查方法 |
| --- | --- |
| Revit 链接、族实例、透明材质 | 对比各支持年份的变换、法线、UV、透明度和参数单位。保留逐年 Release 构建、安装和宿主手工导出结果 |
| 大整数 ID | 用 `"9007199254740993"` 作为 `elementId` 字符串样例，对照 JSON、拾取状态和面板文本，确认没有精度损失 |
| DWG 纯线、混合几何、块实例 | 检查[扩展声明](specs/glb-contract.md#draco-约定)、图层独立显隐和属性拾取。对平移、旋转和非均匀缩放的块，将模板顶点乘以实例矩阵，与 DWG 世界坐标换轴转米后的结果逐点比较 |
| 属性关闭 | 检查[节点字段](specs/glb-contract.md#属性约定)，区分始终保留的标识和需要省略的属性 |
| 取消或失败 | 检查诊断、目标文件和宿主状态。对 AutoCAD 另查 `Facetres`、文档锁、事务和写入中断 |
| 加载中断或文件损坏 | 分别检查有无 `Content-Length` 的进度、解析失败时的界面提示、替换文件后的资源释放 |

## 性能回归

记录模型与文件大小、是否启用 Draco、CPU/GPU、浏览器版本和加载方式。固定相机路径和操作顺序，用性能浮层及浏览器 Performance 面板比较改动前后结果。区分文件读取、解析解码、首帧显示和可交互时间。

下表保留原开发方案的性能预算，供回归比较。当前功能验收见 [Viewer 规格](specs/frontend.md)。

| 指标 | 原目标 |
| --- | --- |
| 首帧 TTI（200 MB GLB，带宽 50 Mbps） | < 8 s |
| 交互帧率（中端笔记本集显） | 稳定 ≥ 30 FPS |
| 单帧主线程阻塞 | < 16 ms |
| 内存峰值 | < 文件字节数 × 3 |

原 TTI 场景中，仅传输 200 MB 就至少需要约 32 秒（按 50 Mbps、无缓存计算）。当前 Viewer 从本地文件读取，测试时应标注数据来源和计时起点，避免把本地解析耗时与完整网络加载耗时直接比较。更多实验思路见[性能优化方案](docs/performance-optimization.md)。
