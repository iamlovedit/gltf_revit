# Repository Guidelines

## Project Structure & Module Organization

- `src/RevitGltfExporter/` contains the x64 plug-in for the [supported Revit versions](specs/revit-export.md#版本支持矩阵). Host commands and UI live under `RevitGltfExporter/`, API callbacks and collectors under `Adapters/`, and host-independent export logic under `Core/`.
- `src/AutoCadGltfExporter/` contains the [AutoCAD plug-in](specs/autocad-export.md), with bundle metadata under `Bundle/`.
- `src/Shared/` targets the framework of the calling plug-in and holds the [GLB schema](specs/glb-contract.md), builders, options, and Draco interop.
- `src/draco_encoder_wrapper/` builds the native `draco_encoder.dll`; CMake fetches the pinned Draco source archive, while `-DracoSourceDir` supports offline builds.
- `src/web-viewer/` is the Vite + React + TypeScript + three.js viewer (`src/viewer/` contains viewer features). `docs/` contains implementation and performance notes; `scripts/` contains installation automation.

## Build, Test, and Development Commands

Run from the repository root in PowerShell. See the [build guide](README.md) for prerequisites and choose the Revit configuration from the [version matrix](specs/revit-export.md#版本支持矩阵).

```powershell
New-Item -ItemType Directory -Path .\output -Force | Out-Null
powershell -ExecutionPolicy Bypass -File .\src\draco_encoder_wrapper\build.ps1 -Config Release
msbuild .\src\RevitGltfExporter\RevitGltfExporter.slnx /restore /m /p:Configuration=Revit2025-Release /p:Platform=x64
msbuild .\src\AutoCadGltfExporter\AutoCadGltfExporter.slnx /restore /m /p:Configuration=Release /p:Platform=x64
Set-Location .\src\web-viewer
pnpm install
pnpm typecheck
pnpm build
```

Build Draco before either plug-in; outputs are staged in `output/`. Use `pnpm dev` for the viewer at `http://localhost:5173`. `scripts\install-plugins.ps1 -Target Revit|AutoCAD|Both` builds and installs plug-ins (administrator PowerShell may be required).

## Coding Style & Naming Conventions

Use four-space indentation in C# and TypeScript; retain existing braces and nullable-safe TypeScript. C# types/public members use `PascalCase`, locals/parameters `camelCase`, and interfaces the `I...` prefix. Name React components `PascalCase`, hooks `use...`, and keep feature files near their component. Keep generated files (`output/`, `dist/`, `bin/`, `obj/`, `node_modules/`) out of commits.

## Testing Guidelines

There is no repository-level C# test project. Validate by building both solutions and running `pnpm typecheck`/`pnpm build`; exercise exports and GLB loading in the matching Autodesk host and browser. Draco’s upstream tests are disabled by the wrapper by default. Name new tests `ThingTest.cs` or `thing_test.cc`.

## Commit & Pull Request Guidelines

Use short, imperative subjects with an optional prefix matching history (`feat:`, `refactor:`, `Add`, `Enhance`), e.g. `feat: preserve DWG layer metadata`. Keep commits focused. Pull requests should explain affected surfaces, list build/manual validation, link issues, and include screenshots or a recording for viewer/UI changes. Call out required Autodesk versions or path overrides.

## Configuration & Safety

Do not commit Autodesk SDK binaries, generated plug-in output, model files, or secrets. Pass non-default paths to MSBuild or the installer script without changing project defaults. Local Revit API references require `UseLocalRevitReferences=true` (installer switch `-UseLocalRevitReferences`) with `RevitInstallPath`. For AutoCAD use `AutoCadInstallPath`. Keep `draco_encoder.dll` alongside plug-in assemblies when testing Draco export.

## Mandatory spec workflow

在分析需求、制定计划、修改代码或编写测试之前，必须：

1. 首先阅读 [`specs/README.md`](specs/README.md)。
2. 按任务索引阅读全部主规格和关联规格。
3. 如果任务涉及多个模块，必须阅读这些模块对应的全部 spec。
4. `specs/` 下的文档是实现行为和验收标准的事实来源。
5. 如果用户要求与 spec 冲突，不要自行猜测或静默忽略 spec，必须指出冲突并请求确认。
6. 实现完成后，根据相关 spec 的验收标准检查代码和测试。
