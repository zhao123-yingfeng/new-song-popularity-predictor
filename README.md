# 新歌热度预测网站（New Song Popularity Predictor）

输入一首 MP3 / MP4，自动读取音频特征与歌曲标签，结合歌手热度计算程序，输出新歌高热度潜力预测与特征贡献解释。

## 在线体验

**固定公网地址：** https://37qazv8qq8jxvg3cyto.traesite.cn

支持任意电脑、手机浏览器直接访问和上传歌曲，无需安装环境。

## 主要功能

- **歌曲上传与本地音频解析**：浏览器端解码 MP3 / MP4，估算可舞性、能量感、调性、BPM、响度、语音感、原声度、器乐度、现场感、情绪正向度等 13 项 Spotify 风格音频特征，并生成中文特征标签、指标仪表与波形。
- **歌手热度计算程序**：
  1. 手动指标模式：粉丝数、月听众、平台热度分、代表作热度、近 30 天播放量按权重计算；
  2. 外部公开接口：优先网易云音乐公开接口，估算歌手热度并映射粉丝数；
  3. 内置歌手库：10,708 位训练数据歌手档案兜底；
  4. 未匹配时按缺失值处理，使用训练集中位数填补并标注。
- **双模型预测**：
  - 完整模型（29 项特征，融合歌手热度与音频/发行特征）：测试集 ROC-AUC ≈ 0.83；
  - 纯歌曲模型（21 项特征，不依赖歌手数据）：测试集 ROC-AUC ≈ 0.75；
  - 额外训练热度回归模型输出 0–100 预测热度分。
- **可解释性**：展示各特征对高热度概率的贡献排序、类别占比与主要正向 / 负向因素。
- **在线版架构**：前端浏览器本地提取音频特征，只上传轻量 JSON；Node.js 20 零依赖后端负责歌手热度查询与 XGBoost 模型推理，解决临时公网隧道上传大文件慢的问题。

## 目录结构

```
backend/                Python FastAPI 后端与模型训练脚本
  app/
    main.py             API 路由（上传分析、歌手查询、重新预测）
    audio_features.py   ffmpeg 解码 + librosa 启发式音频特征提取
    artist_heat.py      歌手热度计算（手动公式 / 网易云接口 / 内置歌手库）
    predictor.py        特征构建、双模型预测与 SHAP 解释
  train_models.py       从特征表训练并保存模型
backend_node/           Node.js 20 在线部署版后端（server.js）
frontend/               原生 HTML/CSS/JS 前端 + 浏览器端音频分析 analyzer.js
models/                 训练好的模型、元数据与歌手库
examples/               本地课堂演示用 MP3（因版权原因未提交到仓库）
assets/                 页面 / 文档使用的图片素材
ppt_build/              演示文稿生成脚本与图片素材
requirements.txt        Python 依赖
start.bat               本地 Python 版一键启动
start_public.ps1/.bat   临时公网隧道启动脚本（备用）
新歌热度预测网站_设计说明与演示指南.docx   项目设计说明与课堂演示指南
```

## 本地运行（Python 版）

要求 Windows + Python 3.10+：

```powershell
python -m venv .venv --system-site-packages
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn backend.app.main:app --host 127.0.0.1 --port 8000
```

或直接双击 `start.bat`，浏览器打开 http://127.0.0.1:8000 。

## 在线版运行（Node.js 20，零第三方依赖）

`backend_node/server.js` 直接读取 `frontend/` 与 `models/`：

```bash
node backend_node/server.js
```

前端 `frontend/analyzer.js` 在浏览器中解码音频并提取特征，发送到 `/api/analyze` 或 `/api/predict`；模型推理在 `server.js` 中用纯 JavaScript 遍历 XGBoost JSON 树实现。

## 模型与数据说明

- 训练数据：29,415 条歌曲记录，时间切分为 2019–2020 年训练、2021 年测试。
- 分类标签：`popularity >= 60` 记为 1（高热度），否则为 0；模型输出经 Sigmoid 转换为高热度概率百分比。
- 完整模型测试集 ROC-AUC ≈ 0.8308，纯歌曲模型 ≈ 0.7478，回归模型 R² ≈ 0.404。
- 音频特征为启发式近似（平台官方特征未公开），器乐度 / 人声判断与平台口径可能存在差异，可在页面「高级参数」微调。

## 演示音频来源

- 低分示例：《雨停在你的名字里》— Adeline Yeo (HP)，Free Music Archive：  
  https://freemusicarchive.org/music/adeline-yeo-hp/single/yutingzainidemingzili/
- 高分示例：《倍儿爽》— 大张伟，网易云音乐：  
  https://music.163.com/song?id=28240119

> 音频仅用于课堂演示，版权归原权利人所有，因此本仓库不包含 MP3 文件；可自行按上方链接获取或在本地 `examples/` 目录放置演示文件。

## 设计文档

详细的关键步骤设计与新版改进说明见仓库根目录的 `新歌热度预测网站_设计说明与演示指南.docx`。
