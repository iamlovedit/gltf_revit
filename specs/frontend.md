# Web 查看器规格

使用 Vite、React 18、TypeScript、three.js 和 pnpm 9。合并前必须通过 `pnpm typecheck`，`pnpm build` 生成含 Draco 解码资源的可部署 `dist/`。

## 加载与验收

- 通过本地文件选择器打开普通和 Draco `.glb`，按 [GLB 契约](glb-contract.md) 加载。`DRACOLoader` 使用同源 `/draco/` WASM，最多 4 个 worker。
- `fetch` 通过 `ReadableStream` 分块读取，按 `Content-Length` 更新进度。无长度时估算不超过 95%，仅在 `GLTFLoader.parseAsync` 解析成功后显示 100%。
- 禁止在 React 渲染阶段同步解析。分批加入可绘制对象并预编译材质，避免长时间阻塞主线程。加载时 UI 可操作、进度可见，网络或解析错误须在界面提示。
- 取消或替换文件时释放旧 URL、几何、材质和 renderer 资源。
- 通过 **3D Tiles** 地址框或 `?tileset=` 打开 HTTP(S) 空间目录时，遵守[超大模型引擎](large-model-engine.md)的分块、首屏、索引、缓存及交互规则。首帧后可立即操作，局部块失败允许独立重试。
- 支持[索引版本 1 与 2](large-model-engine.md#静态目录与索引版本)。按需读取 JSON 内页或解压二进制叶页。取消、关闭迭代器和解码失败要释放查询预算。混合目录中按模板和完整放置路径定位，旋转后包围盒包含相应构件的全部几何。只读取命中范围内的页面。

## 交互与验收

- OrbitControls 左键旋转、滚轮缩放、中键或右键平移，中键快速双击重置。
- 3D Tiles 模式在首帧显示源几何生成的概览，滚轮围绕光标平滑缩放，细节按[选块与细化规则](large-model-engine.md#选块与细化)过渡。单文件模式继续使用 OrbitControls 原有缩放。
- 提供适应屏幕、重置、前后左右上下及轴测视图、透视/正交相机、线框、可拖动剖面框。
- 逐个验证工具按钮的禁用与恢复。无场景时禁用场景工具，无选中对象时禁用“隐藏选中”和“隔离”，存在隐藏对象时才启用“显示全部”。
- 点击 mesh 或 line 拾取属性，高亮 mesh。面板原样显示 Revit `elementId` 及可用的 `category`、`family`、`type`、`parameters`。AutoCAD 图层、实体和块属性可拾取，图层可独立显隐。
- 性能浮层显示 FPS、帧耗时、三角形数和 Draw Call。按[性能回归](../development.md#性能回归)对比同一模型和环境下的加载与交互表现。
