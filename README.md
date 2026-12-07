# ezyolo

本地 YOLO 全流程工作台：**标注 → 数据体检 → 训练 → 导出 ONNX**，一个窗口搞定，不依赖 Roboflow / Label Studio / ClearML。

自带一个本地 Web 界面（Flask + Canvas），所有数据都留在自己电脑上。

```
┌──────────────────────────────────────────────────────────────┐
│  标注  │  模型库  │  训练  │  数据集  │  推理                   │
└──────────────────────────────────────────────────────────────┘
```

## 特性

| 模块 | 能力 |
|---|---|
| **标注** | Canvas 画框、8 点缩放、拖拽移动、快捷键、自动保存、撤销/重做、复制上一张 |
| **模型预标注** | 用已有权重先跑一遍，直接填入编辑区供你微调；支持整批写入未标注图 |
| **素材导入** | 拖文件夹、拖多文件、按路径浏览、**全选**、**递归子目录** |
| **数据集管理** | 新建/删除（进回收站不是真删）、类别编辑、train-val 划分 |
| **数据体检** | 有图无标签/空标签/类别越界/坐标越界/超小框/极端长宽比/重复图/损坏图，8 项检查 |
| **模型库** | 7 个模型族 × 全尺寸一键下载，三级源回退，下载后自动加载校验 |
| **训练** | 页面启动、实时曲线、日志滚动、历史运行对比、一键停止 |
| **推理** | 拖图即测，conf/iou 实时重跑，显示耗时与像素尺寸 |
| **导出** | ONNX（含 simplify / dynamic / fp16），导完自动用 onnxruntime 跑一遍验证 |

支持 **YOLO26 / YOLO11 / YOLOv8 / YOLOv10 / YOLOv9 / YOLO12 / YOLOv5(u)**，
按显卡算力自动选 torch wheel（cu121 / cu128），4090/3080Ti/1060 都能跑。

## 快速开始（Windows）

```bat
:: 1. 装环境（自动识别显卡，装对应的 torch）
setup.bat

:: 2. 起界面
start_server.bat
::    浏览器打开 http://127.0.0.1:7860

:: 3. 或者纯命令行训练
start_train.bat --data configs\datasets\smoke.yaml --model weights\yolo11s.pt --imgsz 416 --epochs 100
```

要求：Windows 10/11、NVIDIA 显卡（CPU 也能跑，只是慢）、约 6 GB 磁盘。
不需要预装 Python —— `tools/uv.exe` 会自己下载 3.12 解释器并建独立 venv。

> **路径请用纯英文**。`cv2.imread` 在 Windows 上读不了中文路径，
> 训练时 ultralytics 直接读文件会失败（标注界面走 HTTP 不受影响）。

## 目录结构

```
ezyolo/
├─ setup.bat              装环境
├─ start_server.bat       起 Web 界面
├─ start_train.bat        命令行训练
├─ fetch_wheels.bat       把依赖 wheel 下全，供离线部署
├─ pack.ps1               打包给另一台机器
├─ app/
│  ├─ server.py           Flask 后端（单文件）
│  ├─ templates/          5 个页面
│  └─ static/             原生 JS + Canvas，无前端框架
├─ scripts/
│  ├─ detect_gpu.py       显卡 → torch wheel 映射 + batch 推荐
│  ├─ check_env.py        环境验收
│  ├─ gen_smoke_dataset.py 合成冒烟数据集
│  ├─ export_onnx.py      ONNX 导出（CLI）
│  └─ compare_pt_onnx.py  .pt 与 .onnx 输出一致性对比
└─ configs/
   └─ models.json         7 个模型族的下载源与参数
```

运行时目录（不进版本库）：`.venv/` `wheels/` `weights/` `datasets/` `runs/` `configs/machine.json`

## 主题

顶栏最右侧一个按钮，点开是下拉菜单：**跟随系统 / 浅色 / 深色**，当前项打勾。
菜单锚定在按钮右下角，Esc 或点空白处关闭。选择存在 `localStorage`（`ezyolo.theme`），
默认跟随系统。`<head>` 里同步执行主题脚本，所以不会出现加载闪白。

深色是默认值；浅色只替换调色板，所有颜色都走 CSS 变量，没有第二套规则。

原生控件也跟着走：`:root { color-scheme }` 让 `<select>` 的弹出列表用深色渲染——
之前深色下这个列表是系统白底 + 白字，完全看不清。

**画布也跟随**：标注框、推理框、训练/数据集图表都是 `<canvas>` 画的，拿不到 CSS 继承。
`theme.js` 暴露 `window.ezyoloTheme.cssVar()` 和 `onChange()`，画布在主题切换时重读
`--canvas-bg` / `--canvas-handle` / `--chart-grid` 等变量并重绘。

## 标注

| 键 | 作用 |
|---|---|
| 拖拽 | 画框 |
| 点框 / 拖框 | 选中 / 移动 |
| 拖控制点 | 缩放框 |
| `1`–`9` | 选类别；选中框时直接改该类 |
| `Delete` | 删框 |
| `Ctrl+Z` / `Ctrl+Y` | 撤销 / 重做 |
| `Ctrl+S` | 保存（切图时也会自动保存） |
| `A` / `D`、`←` / `→` | 上一张 / 下一张 |
| `C` | 复制上一张的标注 |
| `H` | 隐藏/显示框 |
| 滚轮 / 空格+拖 / 中键拖 | 缩放 / 平移 |

缩略图颜色：绿=已标注，灰=无标签文件，黄=有文件但 0 框，红=异常（类别或坐标越界）。

## 模型预标注

标注页右侧面板：

- **预标注本图** — 模型结果直接填入编辑区，接着拖框微调
- **批量预标注** — 当前 split 下所有没有标签文件的图，结果直接写成 txt
- 勾「连已标注的也覆盖」才会动已有标签

典型流程：批量预标注 → 缩略图由灰变绿 → 逐张微调（删错框、补漏框）。

**模型框和手工框是区分开的**：

- 模型框画**虚线**，标签带置信度（`rect 98%`），右侧列表挂「模型」小标
- 手画框是实线、没有置信度标记
- 保存后来源仍然保留，重开页面也认得出

来源写在同名的 `.json` 旁挂文件里（如 `labels/train/p1.json`），**`.txt` 永远只有 5 列**，
训练完全不受影响。不想要这个标记，删掉 `.json` 即可。

权重下拉里同时有 `weights/*.pt` 和 `runs/*/best.pt`，按训练时间倒序。

## 权重管理

模型库页底部「已下载权重」列出 `weights/*.pt` 和 `runs/*/best.pt`，显示来源（预训练/训练产物）、
大小和总占用。顶部有搜索框，按名字片段过滤（`smoke3`、`yolov8` 都行），
计数显示 `匹配数 / 总数`，Esc 或「清除」复位。

支持**多选批量删除**：每行有勾选框，点行任意位置也能勾选，表头「全选」只管当前筛选结果，
计数显示已选数量。点「删除选中」先变「确认删除 N 项」，再点才执行（3 秒不点自动取消）。

单行也保留了「删除」按钮（同样两步确认）。所有删除都是移到 `.trash/`，不是真删。
服务端只接受 `weights/` 和 `runs/` 下的 `.pt`，其他路径返回 403；批量时逐条校验，
一条失败不影响其余。

## 训练

| 参数 | 说明 |
|---|---|
| `--imgsz` | 416 / 512 / 640 / 768，页面会按显存给 batch 推荐值 |
| `--batch -1` | AutoBatch，ultralytics 按 60% 显存自己算，换机器最省心 |
| `--resume` | 续训，参数必须和上次一致 |

显存参考（YOLO11s @ 416，实测）：GTX 1060 6G → batch 16 占 1.94 GB；
3080 Ti 12G → batch 48。推理 10.9 ms/张 @416。

训练页可以点历史运行直接看那次的曲线，不用翻 CSV。

## 导出 ONNX

```bat
.venv\Scripts\python.exe scripts\export_onnx.py --model runs\smoke3\weights\best.pt --imgsz 416
```

或在「推理」页点「导出为 ONNX」。产物写在 `.pt` 旁边。

| 参数 | 说明 |
|---|---|
| `--imgsz` | **必须和训练时一致** |
| `--opset` | 12 最通用（TensorRT 8 / OpenVINO 都吃） |
| `--dynamic` | 变长输入，部署端要动态 batch 才开 |
| `--half` | fp16，需要 GPU |
| `--no-simplify` | 跳过图优化 |

验证导出的图是否真的对：

```bat
.venv\Scripts\python.exe scripts\compare_pt_onnx.py ^
  --pt runs\smoke3\weights\best.pt --onnx runs\smoke3\weights\best.onnx ^
  --image datasets\smoke\images\val\smoke_val_0011.jpg
```

```
pytorch : 4  [(0, 0.974), (0, 0.98), (2, 0.928), (2, 0.954)]
onnx    : 4  [(0, 0.974), (0, 0.98), (2, 0.928), (2, 0.954)]
```

## 换机器 / 离线部署

```powershell
.\fetch_wheels.bat        # 把依赖 wheel 下全（约 2.5 GB）
.\pack.ps1 -WithWheels    # 打包，排除 .venv/runs/.trash
```

目标机解压到**英文路径** → `setup.bat`。`configs/machine.json` 会按新显卡重新生成，
batch 推荐值随之改变；`data.yaml` 里的路径也按当前目录重写。

## 踩过的坑（都已修在代码里）

1. **`YOLO_AUTOINSTALL=false`** — ultralytics 导出时会自己 `pip install` 升级依赖，
   把 `onnxslim` 顶到新版连带 `sympy` 变化，直接破坏 `torch==2.5.1` 的约束；
   离线机器上还会卡死。本项目所有入口都设了这个变量。
2. **别用 `YOLO("xxx.onnx")` 推理** — 它会尝试装 `onnxruntime-gpu`，
   同样会卡。用原生 `onnxruntime.InferenceSession`（`compare_pt_onnx.py` 是完整示例）。
3. **RTX 50 系（sm_120）必须 cu128** — cu121 的 wheel 里没有该架构的 kernel，
   报 `no kernel image is available`。`setup.bat` 会按算力自动切换。
4. **中文路径** — 见上，训练链路会挂。
5. **重复图检测** — 普通 dHash 会被背景渐变带偏，导致大量误报。
   这里用「先高通滤波再 256 位 dHash」，只让内容参与比较。

## 依赖版本

```
torch==2.5.1+cu121        (sm_120 换 2.7.1+cu128)
torchvision==0.20.1+cu121
ultralytics==8.4.226
onnx==1.17.0              # 1.23 会拉 sympy 1.14，破坏 torch 的 pin
onnxslim==0.1.44          # 唯一不要求 sympy>=1.13.3 的版本
onnxruntime>=1.18
sympy==1.13.1             # torch 2.5.1 硬约束
```

## License

本项目自身代码采用 [Apache License 2.0](LICENSE) · Copyright 2026 unrightly。

**第三方组件**：运行时通过 pip 安装的 ultralytics 系列，v8 / v10 / v11 / v12 / v26 为
**AGPL-3.0**，v5 / v9 为 **GPL-3.0**。本仓库不包含、也不分发这些代码，
但当你把它与 AGPL 组件组合部署（尤其对外提供网络服务）时，AGPL 的网络分发条款会被触发。
商用或做 SaaS 前请自行确认合规。
