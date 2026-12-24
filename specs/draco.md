# Draco 原生压缩规格

## 构建与部署

- `draco_encoder_wrapper` 用 CMake、C++14 静态链接 Draco `1.5.7`，启用 `DRACO_GLTF_BITSTREAM`。禁止提交 Draco 源码。
- 默认通过 `FetchContent` 从固定的官方 URL 下载并校验固定 SHA256，后续复用 `build/_deps`。离线时支持 `build.ps1 -DracoSourceDir <path>` 指向同版本源码树。
- 按[构建指南](../README.md#build-draco)执行 `src/draco_encoder_wrapper/build.ps1 -Config Release`，必须生成 x64 `draco_encoder.dll` 并复制到 `output/`。C# 构建前必须检查对应配置的 DLL 是否存在。
- DLL 与插件程序集同目录，Revit 按年份独立部署。原生库不依赖 Revit API，受支持的 .NET Framework 4.8 宿主可共用，.NET 8 和 .NET 10 须分别验证加载路径。

## 编码与验收

1. Debug、Release 各至少构建验证一次。至少验证一次带 SHA256 校验的默认下载或本地源码覆盖。
2. 按[共用选项](overview.md#共通验收)限制压缩等级。只编码三角网格的位置、法线、索引和可用 UV，遵守 [GLB 扩展约定](glb-contract.md#draco-约定)。
3. 同一模型的普通和压缩输出均能在 [Viewer](frontend.md) 打开，材质和属性一致。
4. 编码失败必须返回错误，插件须显示明确的失败信息，不得生成声称已压缩却无法解码的文件。
