# Web 查看器规格

使用 Vite、React 18、TypeScript、three.js 和 pnpm 9。合并前必须通过 `pnpm typecheck`，`pnpm build` 生成含 Draco 解码资源的可部署 `dist/`。

## 加载与验收

- 通过本地文件选择器打开普通和 Draco `.glb`，按 [GLB 契约](glb-contract.md) 加载。`DRACOLoader` 使用同源 `/draco/` WASM，最多 4 个 worker。
- `fetch` 通过 `ReadableStream` 分块读取，按 `Content-Length` 更新进度。无长度时估算不超过 95%，仅在 `GLTFLoader.parseAsync` 解析成功后显示 100%。
- 禁止在 React 渲染阶段同步解析。分批加入可绘制对象并预编译材质，避免长时间阻塞主线程。加载时 UI 可操作、进度可见，网络或解析错误须在界面提示。
- 取消或替换文件时释放旧 URL、几何、材质和 renderer 资源。

## 交互与验收

- OrbitControls 左键旋转、滚轮缩放、中键或右键平移，中键快速双击重置。
- 提供适应屏幕、重置、前后左右上下及轴测视图、透视/正交相机、线框、可拖动剖面框。
- 逐个验证工具按钮的禁用与恢复。无场景时禁用场景工具，无选中对象时禁用“隐藏选中”和“隔离”，存在隐藏对象时才启用“显示全部”。
- 点击 mesh 或 line 拾取属性，高亮 mesh。面板原样显示 Revit `elementId` 及可用的 `category`、`family`、`type`、`parameters`。AutoCAD 图层、实体和块属性可拾取，图层可独立显隐。
- 性能浮层显示 FPS、帧耗时、三角形数和 Draw Call。按[性能回归](../development.md#性能回归)对比同一模型和环境下的加载与交互表现。
