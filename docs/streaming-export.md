# Revit 与 AutoCAD 流式导出实测

[超大模型规格](../specs/large-model-engine.md) · [使用说明](../README.md#从插件直接生成超大模型目录) · [引擎回归记录](large-model-engine.md)

## 使用流程

1. 构建插件后，在仓库根目录运行 `powershell -ExecutionPolicy Bypass -File .\scripts\build-model-tools.ps1`，生成带生产版 Viewer 和解码资源的 `output/ModelProcessor`。安装脚本可加 `-WithModelProcessor` 随插件部署。单文件 GLB 不需要该工具。
2. 在 Revit 三维视图执行导出，或在 AutoCAD 中执行 `EXPORTGLB`。勾选 **超大模型 · 流式导出并生成 3D Tiles**。找不到配套程序时选择已发布目录中的 `ModelProcessor.exe`。选择新的目录名，例如 `D:\models\plant-01.tiles`。
3. 采集在宿主线程完成。每批为独立的临时 GLB。默认预留 96 条记录和约 0.19 MiB 余量，按记录数 4,096 或约 8 MiB 的原始几何上限在安全边界写盘。一个完整大图元、一个需要整体建模的块、属性、材质、编码缓冲及宿主自身内存可超出该预算。每批重新建立模板表，独立文件间会重复保存模板。
4. 文档采集结束后启动独立处理器。进度框允许取消分块。检查输出后整体发布，已有版本拒绝覆盖。成功时包含 `tileset.json`、概览、精细块、索引、`export-report.json` 和 `build-report.json`。前一份记录采集体积、复用、跳过统计和诊断示例，后一份记录分块耗时、峰值及警告。
5. 点击 **启动预览**，或用 `scripts/view-model.ps1 -Path D:\models\plant-01.tiles` 重新打开。预览仅在本机监听。直接部署时保持所有相对路径不变。

CAD 需要精确查询散实体时开启属性并关闭 Draco。仅有线段时不会声明 Draco。压缩三角形重排后缺少可靠范围的图层会按较粗粒度查询。过大的单个压缩网格仍需关闭压缩重新导出。

使用配套插件和处理器时，多个 Revit 链接或展开的 CAD 静态块可在混合场景中按完整路径自动归组。支持平移、旋转及嵌套放置。关闭 Draco，CAD 另需开启属性。检查 `build-report.json` 的 `automaticModule`、`moduleTemplates`、`capturedSources`、`sources` 和 `placements`。宿主仍采集每次放置，验证通过后共享精细瓦片和索引。未匹配的几何及视图相关的 Revit 标高独立处理。小型块额外的分批和概览可能增加体积，详见[本轮实测](index-and-modules.md)。

## 同机对照

基于 `ac9261f` 工作区，Windows x64、i9-11900K、64 GiB 内存、RTX 3080 Ti。单位 MB 取十进制。默认启用属性、关闭 Draco。各组用 3 个独立进程，表中每列分别取中位数。采集耗时包含遍历、变换、属性和写盘，剔除应用启动、打开图纸和离线处理。宿主峰值为进程从启动到写盘完成的峰值工作集，包含 Autodesk 基础内存。部分测试与浏览器回放同时运行，耗时会受系统负载影响。

Revit 实机基线使用保留的单 GLB 流程。CAD 和无宿主的 Core 对照使用此次修改前保留的 Release DLL。源数据列统计普通 GLB 或临时分批 GLB 之和。末列仅统计瓦片与概览 GLB，索引另计。

| 样本与路径 | 采集 ms | 进程峰值 MB | 源数据 MB | 分块 ms | 分块器峰值 MB | 瓦片 GLB MB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Revit 2019 结构样例，单文件 | 4,784 | 892.26 | 23.90 | 546 | 114.55 | 26.94 |
| 同一视图，流式 | 4,459 | 816.43 | 4.13 | 557 | 88.91 | 11.13 |
| AutoCAD 2020 Sections，单文件 | 1,200 | 320.97 | 12.57 | 7,898 | 258.47 | 70.41 |
| 同一图纸，流式 | 914 | 176.50 | 4.94 | 2,790 | 121.28 | 20.19 |
| AutoCAD 2020 合成块，单文件 | 578 | 202.47 | 12.98 | 3,921 | 136.81 | 43.07 |
| 同一批块，流式 | 556 | 144.65 | 3.66 | 3,100 | 124.02 | 23.57 |

- Revit 2019 通过独立 journal 使用 `rst_basic_sample_project.rvt` 副本的 `Structure (Complete)` 视图。489 个构件、535,765 个三角形、150 个网格，复用 339 次。逐一比较 516,123 个顶点，最大位置分量误差 0.00126 毫米以内，法线分量误差小于 0.000000066。构件键的源 ID 和路径、参数、材质、UV、索引一致。用同一副本在新工程中放置两次，默认的三维视图得到 463 对同号图元、两个独立路径和 926 个逻辑构件。463 对都引用相同 mesh，矩阵平移差为 106.68 米。
- AutoCAD 2020 Core Console 使用 `Sections.dwg` 副本的内存数据库。两条路径均得到 10,279 个对象、82,990 条线和 784 个三角形。对照索引中的每个源 ID、路径、图层和粒度。连续标注片段仅写一次归属和属性。流式报告记录 1 个跳过项，实体 `27E2E` 的 Hatch 在 Core Console 中调用 WorldDraw 失败。输出与基线计数一致，未验证该填充的可视还原。关闭属性并开启 Draco 时仍保留全部已导出的线面，186 个节点按图层或节点回退。另跑通 `PB-EX41.dwg` 与 `VW252-02-0300.dwg`。
- CAD 合成数据为 12,000 个旋转的 ByBlock 圆环实例，540,000 条线段。3 批共写入 6 个网格。按位置验证红、绿各 6,000 个。保留实例路径和有效材质。
- Chrome 实际打开结构样例和 Sections 目录，在分页查询中分别定位 `512319` 与 `232FC`，均核对选中键并完成旋转。两者近景 P95 均为 16.8 ms。

### Revit Core 单独压力测试

在 .NET 10 独立进程直接调用 Release 程序集的 Core，按顺序构造 5 万份图元数据，未启动 Revit。复用组循环机房的 5 种形状。差异组按序号改变每个局部网格的 Y 尺寸。两组均为确定性生成，无随机数。

| 负载 | 写盘 ms，旧 → 新 | 进程峰值 MB，旧 → 新 | 源数据 MB，旧 → 新 |
| --- | ---: | ---: | ---: |
| 5 万重复构件 | 3,355 → 938 | 611.34 → 67.84 | 91.38 → 11.13 |
| 5 万差异网格 | 2,677 → 1,485 | 613.01 → 103.69 | 91.73 → 95.21 |

差异组的源数据增大约 3.8%，每个实例的独立矩阵和批次表会产生额外开销。两组均分为 13 批。

### 亿级逻辑构件回放

用同一个 Core 导出 10,000 个合成机房构件，含 5 种几何、192,000 个三角形，按固定网格放置 100、1,000 和 10,000 次。新路径采集 3 批、实际写入 15 个 mesh，复用 9,985 次。亿级代表 1 亿次逻辑放置，未验证从单个 RVT 或 DWG 直接导出一亿个独立构件。

Chrome 159.0.8154.113，1366 × 850，DPR 1，本机 HTTP，无网络限速，36/27 px SSE，开启合批及遮挡剔除。冷组使用新浏览器上下文，热组复用上下文，未清空系统磁盘缓存。每档各 3 次，表内取中位数。每次全景和近景分别旋转 180 帧，定位 `9007199254740993`，从 B00001 到末栋再返回共 3 轮。定位包含查询和选中确认。模型资源字节取 Resource Timing 全程编码主体之和，包含缓存引用。

| 样本 | 首帧冷 / 热 ms | 首次定位冷 / 热 ms | 近景 P95 冷 / 热 ms | 平均 Draw Call | 资源 MB | 回到起点的驻留块 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| 百万，流式 | 108.8 / 108.6 | 678 / 635 | 16.8 / 16.8 | 3.06 | 12.30 | 75 / 75 / 75 |
| 千万，流式 | 111.6 / 115.5 | 668 / 677 | 16.8 / 16.8 | 3.06 | 12.69 | 87 / 87 / 87 |
| 一亿，原单文件 | 117.2 / 126.2 | 404 / 356 | 16.8 / 16.8 | 3.06 | 13.78 | 87 / 87 / 87 |
| 一亿，流式 | 129.6 / 133.9 | 413 / 402 | 16.8 / 16.8 | 3.06 | 12.54 | 87 / 87 / 87 |

- 初版把导出批次直接分成子树，亿级冷定位为 768 ms，平均 3.17 次绘制。最终版对同文档、总计不超过 4 MiB 的最多 4 个 Revit 批次联合空间划分，恢复到 413 ms 与 3.06 次。相对原单文件，冷首帧慢 12.4 ms，冷定位慢 9 ms，热定位慢 46 ms。全程资源少 9.0%。分块器单次峰值从 180.22 MB 降至 131.81 MB，GLB 合计由 1,365.93 MB 增至 1,375.02 MB。
- 最终亿级近景约 60 FPS，冷 / 热 P99 为 16.9 / 17.0 ms，CPU 提交 P95 均为 0.3 ms。最多同时驻留 89 块，单帧最多遍历 115 个目录节点。在 6 路下载、CPU 1 GB、GPU 512 MB 和每帧上传 4 MB 的预算下，引擎估算 CPU / GPU 峰值约 53.25 / 16.66 MB，上传峰值 3.54 MB。回程队列清空，未见驻留块逐轮增长。未独立采集驱动显存、浏览器进程内存和临时磁盘峰值。

## 复测入口

在仓库根目录构建匹配的 Release 插件和配套工具。下列宿主脚本启动独立进程，输出位于 `output/` 下的独立目录。Revit 脚本默认使用本地 2019 样本，CAD 脚本默认创建 ByBlock 负载。要比较旧 CAD 插件，在单文件命令上指定 `-Plugin` 指向保留的旧版 Contents 目录。

```powershell
$single = .\scripts\benchmarks\bench-revit.ps1 -Mode single
$stream = .\scripts\benchmarks\bench-revit.ps1 -Mode stream
node scripts/benchmarks/compare-revit.mjs "$($single.path)/model.glb" "$($stream.path)/inputs"
.\scripts\benchmarks\bench-revit.ps1 -Links

$a = .\scripts\benchmarks\bench-cad.ps1 -Mode single
$b = .\scripts\benchmarks\bench-cad.ps1 -Mode stream
node scripts/benchmarks/compare-cad.mjs $a.path $b.path blocks

dotnet build scripts/benchmarks/revit -c Release
$test = "scripts/benchmarks/revit/bin/Release/net10.0-windows/RevitExportTest.exe"
$cli = "output/ModelProcessor/ModelProcessor.exe"
$run = "output/" + [guid]::NewGuid().ToString("N")
& $test check $cli "$run/check"
node scripts/generate-tile-fixture.mjs "$run/seed" 5
& $test "$run/seed/000000.glb" single 50000 varied "$run/varied.glb"
& $test "$run/seed/000000.glb" stream 50000 varied "$run/varied" $cli capture
foreach ($n in 100,1000,10000) {
    node scripts/generate-placements.mjs "$run/$n.json" $n
    & $test "$run/seed/000000.glb" stream 10000 repeated "$run/tiles$n" $cli "$run/$n.json"
    pnpm --dir src/web-viewer bench --scale "../../$run/tiles$n"
}
```

Revit 2019–2027 和 AutoCAD Release 编译通过。宿主实际测试覆盖 Revit 2019 与 AutoCAD 2020 Core Console。尚未逐版本安装和手动点击 WPF 导出、取消、预览流程，未验证其他宿主版本和真实亿级项目。后续的[跨批几何复用、增量导出与恢复测试](incremental-export.md)单独记录。Core 自动检查覆盖几何与材质差异、压缩与属性开关、链接路径、双精度平移、取消、坏输入和拒绝覆盖。离线处理器和 Viewer 分别运行 `node scripts/test-model-processor.mjs`、`pnpm test`、`pnpm typecheck` 与 `pnpm build`。
