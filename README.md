# 🏗️ Revit / AutoCAD GLB 导出器与 Web 查看器

🎯 本项目用于将 Revit 或 AutoCAD 模型导出为标准 `.glb` 文件，并在浏览器中查看模型、构件属性和图层信息。

开发前请按[规格索引](specs/README.md)查阅行为和验收要求。源码入口、联调与性能回归见[开发指南](development.md)。

## ✨ 功能介绍

### 🏢 Revit GLB 导出器

- 🧭 支持 [Revit 2019–2027](specs/revit-export.md#版本支持矩阵)，导出当前激活的三维视图。
- 🧱 导出模型几何、材质以及构件层级。
- 🏷️ 可将构件类别、族、类型和参数写入 glTF `extras`。
- 🗜️ 可选 Draco 几何压缩，并支持设置压缩等级。
- 📐 自动将 Revit 的英尺、Z-up 坐标转换为 glTF 使用的米、Y-up 坐标。

### 📐 AutoCAD GLB 导出器

- 🗺️ 支持 [AutoCAD 2020–2024](specs/autocad-export.md)，导出当前 DWG 中可见的 ModelSpace 实体。
- 🧊 支持三维实体、曲面、曲线、文字、标注、填充和块参照等对象。
- 🏷️ 保留图层、颜色、实体句柄和 XData 等信息。
- 🔄 根据 DWG 的 `INSUNITS` 转换为米，并将 Z-up 坐标转换为 Y-up。
- 🗜️ 可选对三维网格启用 Draco 压缩。

### 🌐 Web GLB 查看器

- 📂 从本地打开普通或 Draco 压缩的 `.glb` 文件。
- 🖱️ 支持旋转、缩放、平移、适应屏幕和标准视图。
- 🎥 支持透视/正交相机、线框显示、隐藏、隔离和显示全部。
- ✂️ 支持按图层控制可见性、交互式剖面框和构件属性查看。
- 📊 实时显示 FPS、帧耗时、三角形数量和 Draw Call。

## 🖼️ 界面预览

导出的 GLB 文件可以直接在 Web 查看器中打开，并根据使用场景切换不同的查看方式：

### 🏢 建筑模型浏览

![🏢 建筑模型浏览](docs/viewer.png)

查看建筑整体模型，使用鼠标进行旋转、缩放和平移，并在右上角观察实时性能指标。

### ✂️ 剖面框查看

![✂️ 剖面框查看](docs/viewer1.png)

启用剖面框后，可以拖动边界和控制点裁切模型，用于查看建筑内部空间和构件关系。

### 🗂️ AutoCAD 图层查看

![🗂️ AutoCAD 图层查看](docs/viewer2.png)

AutoCAD 导出的模型会保留图层信息，可以在右侧图层面板中单独显示或隐藏图层。

## 📁 项目组成

| 目录 | 说明 |
| --- | --- |
| `src/RevitGltfExporter` | Revit 参数化宿主项目、API 适配器和导出核心 |
| `src/AutoCadGltfExporter` | AutoCAD 导出插件与 bundle 清单 |
| `src/Shared` | 两个导出器共用的 [GLB 构建代码与数据契约](specs/glb-contract.md) |
| `src/draco_encoder_wrapper` | Draco 原生编码 DLL |
| `src/web-viewer` | React + three.js Web 查看器 |

## 🛠️ 源码编译

### 💻 环境要求

- Windows 64 位
- Visual Studio 2022/2026 或 Build Tools（包含 MSBuild、.NET 桌面开发和 C++ 桌面开发工具；在 VS 内构建 Revit 2027 需要支持 .NET 10 的 Visual Studio 2026，也可使用 .NET 10 SDK 命令行构建）
- 按 [Revit 版本矩阵](specs/revit-export.md#版本支持矩阵)安装对应的 .NET Framework 4.8 Developer Pack、.NET 8 SDK 或 .NET 10 SDK。AutoCAD 插件使用 .NET Framework 4.8 Developer Pack。
- CMake
- 目标版本的 Revit（使用本机 API、运行安装脚本、F5 调试或手工验证时需要）
- 默认使用受支持的本机 AutoCAD 编译插件，发布脚本使用 NuGet API 引用。
- Node.js 和 pnpm 9（编译 Web 查看器时需要）

以下命令均在仓库根目录的 PowerShell 中执行。

<a id="build-draco"></a>

### 1️⃣ 编译 Draco 原生库

两个导出插件都依赖 `draco_encoder.dll`，因此应先编译它：

```powershell
New-Item -ItemType Directory -Path .\output -Force | Out-Null
powershell -ExecutionPolicy Bypass -File .\src\draco_encoder_wrapper\build.ps1 -Config Release
```

首次构建会下载经过 SHA256 校验的 Draco 1.5.7 官方源码归档，并缓存到 `src\draco_encoder_wrapper\build\_deps`。离线环境可预先准备同版本源码并指定目录：

```powershell
powershell -ExecutionPolicy Bypass -File .\src\draco_encoder_wrapper\build.ps1 -Config Release -DracoSourceDir D:\deps\draco-1.5.7
```

✅ 产物将复制到 `output\draco_encoder.dll`。

<a id="build-revit"></a>

### 2️⃣ 编译 Revit 插件

Revit 插件只有一个 SDK-style `.csproj`。在 Visual Studio 中打开 `src\RevitGltfExporter\RevitGltfExporter.slnx`，选择目标年份配置（例如 `Revit2025-Release | x64`）后构建；也可以在 Developer PowerShell 中执行：

```powershell
msbuild .\src\RevitGltfExporter\RevitGltfExporter\RevitGltfExporter.csproj /restore /m /p:Configuration=Release /p:Platform=x64 /p:RevitVersion=2025
```

默认通过 `Revit_All_Main_Versions_API_x64` NuGet 包引用目标版本的编译期 API，包版本固定为 `<RevitVersion>.0.0`（例如 Revit 2019 使用 `2019.0.0`）。需要使用本机 Revit SDK 校验时，增加：

```powershell
/p:UseLocalRevitReferences=true /p:RevitInstallPath="D:\Autodesk\Revit 2025"
```

✅ 示例产物为 `output\Revit2025\RevitGltfExporter.2025.dll`。每个年份使用独立目录，完整依赖和清单位置见[输出与安装](specs/revit-export.md#输出与安装)。

Visual Studio 的 `Revit<年份>-Debug` 和 `Revit<年份>-Release` 配置会设置 `RevitVersion` 并选择对应的框架、API、输出目录和调试程序。编译或 F5 调试前请关闭目标 Revit，避免插件 DLL 被锁定。

### 3️⃣ 编译 AutoCAD 插件

在 Visual Studio 中打开 `src\AutoCadGltfExporter\AutoCadGltfExporter.slnx`，选择 `Release | x64` 后构建；也可以执行：

```powershell
msbuild .\src\AutoCadGltfExporter\AutoCadGltfExporter.slnx /restore /m /p:Configuration=Release /p:Platform=x64
```

项目会自动查找[支持的 AutoCAD 版本](specs/autocad-export.md)。安装在其他目录时，追加以下参数。

```powershell
/p:AutoCadInstallPath="D:\Autodesk\AutoCAD 2024"
```

✅ 主要产物为：

```text
output\AutoCadGltfExporter.dll
output\AutoCadGltfExporter.bundle\
```

### 4️⃣ 编译 Web 查看器

```powershell
Set-Location .\src\web-viewer
pnpm install
pnpm typecheck
pnpm build
```

✅ 生产构建输出到 `src\web-viewer\dist`。本地开发可运行 `pnpm dev`，默认访问 `http://localhost:5173`。

## 🚢 发布安装包

推送 `v主版本.次版本.修订号` 格式的 tag 后，GitHub Actions 构建 Draco 和两个插件，按[发布验收](specs/overview.md#发布验收)上传各年份的 Revit MSI、AutoCAD MSI 和 `SHA256SUMS.txt`。Web Viewer 独立部署。

```powershell
git tag v1.2.3
git push origin v1.2.3
```

本地可使用相同脚本复现安装包构建，产物位于 `release\`：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build-release.ps1 -Version v1.2.3
```

该命令默认覆盖全部支持年份。本地只需构建指定年份的 Revit 安装包时，可追加 `-RevitVersions 2025`，AutoCAD MSI 仍会生成。

## 📦 安装插件

### ⚡ 一键构建并安装

管理员 PowerShell 中执行：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-plugins.ps1
```

🚀 脚本默认构建 Draco、Revit 2019 和 AutoCAD 插件。Revit 清单写入当前用户的 Addins 目录，AutoCAD bundle 写入全局 ApplicationPlugins 目录。可在 PowerShell 中直接调用脚本选择目标和年份。

```powershell
.\scripts\install-plugins.ps1 -Target Revit -RevitYears 2019,2025,2027
.\scripts\install-plugins.ps1 -Target AutoCAD
```

Revit 默认用 NuGet 编译，安装脚本仍会检查目标宿主目录。使用本机 API 时加 `-UseLocalRevitReferences`，自定义目录用 `-RevitInstallPath`，多个目录用 `-RevitInstallPaths` 并按年份列表排序。AutoCAD 用 `-AutoCadInstallPath` 指定安装路径。

### 🏢 手动安装 Revit 插件

1. 构建目标版本，例如 `RevitVersion=2025`，生成 `output\Revit2025\RevitGltfExporter.2025.dll`。
2. 将该目录中的 `.addin` 文件复制到 `%AppData%\Autodesk\Revit\Addins\2025\`。
3. 确认清单的 `Assembly` 指向该年份的插件 DLL，并将依赖保留在 DLL 所在目录。全局 MSI 使用[按版本区分的清单目录](specs/revit-export.md#输出与安装)。
4. 重启 Revit。

### 📐 手动安装 AutoCAD 插件

将整个 `output\AutoCadGltfExporter.bundle` 复制到以下任一目录，然后重启 AutoCAD：

```text
%AppData%\Autodesk\ApplicationPlugins\
%ProgramData%\Autodesk\ApplicationPlugins\
```

## 🚀 功能使用

### 🏢 从 Revit 导出 GLB

1. 打开 Revit 模型并切换到需要导出的三维视图。
2. 依次打开 `GLB Tools` → `Export` → `Export GLB`。
3. 选择是否启用 Draco 压缩、压缩等级以及是否包含构件参数。
4. 选择保存位置，等待导出完成。

💡 Revit 导出器只导出当前三维视图中可见的模型内容；二维视图不能执行导出。

### 📐 从 AutoCAD 导出 GLB

1. 打开 DWG，确认待导出对象位于 ModelSpace 且可见。
2. 在命令行输入 `EXPORTGLB`。
3. 选择是否启用 Draco 压缩以及是否包含实体属性。
4. 选择保存位置，等待命令行提示导出完成。

### 🌐 在 Web 查看器中查看 GLB

启动开发服务器：

```powershell
Set-Location .\src\web-viewer
pnpm install
pnpm dev
```

🌐 浏览器打开 `http://localhost:5173`，点击左上角 `Open .glb` 选择导出的文件。加载后可以：

- 🖱️ 鼠标旋转、平移和缩放模型；
- 🔎 点击构件查看属性；
- 👁️ 按图层显示或隐藏对象；
- 🧰 使用底部工具栏切换视图、线框、隐藏、隔离和剖面框。

## ⚠️ 注意事项

- 🗜️ 启用 Draco 时，`draco_encoder.dll` 必须与插件 DLL 位于同一目录。
- 🔧 Revit 默认引用缺失时检查 NuGet 还原和目标年份。本机 API 模式下检查安装路径及程序集版本。
- 🔁 插件安装或更新后，应重启 Revit/AutoCAD。

## 📚 相关文档

- [Revit GLB 导出实现](docs/revit-glb-export-implementation.md)
- [AutoCAD GLB 导出实现](docs/autocad-glb-export-implementation.md)
- [性能优化说明](docs/performance-optimization.md)

## 许可证

本仓库作者自有的源代码和文档采用 [MITNC-1.0](./LICENSE) 许可证。第三方代码、依赖、库、SDK、二进制文件及素材仍受各自的原有许可证约束。Draco 继续采用 Apache-2.0 许可证，详见 [Draco 许可](./THIRD_PARTY_NOTICES/Draco-LICENSE.txt)。
