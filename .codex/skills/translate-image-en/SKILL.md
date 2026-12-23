---
name: translate-image-en
description: 用 GPT Image 将中文游戏海报、加载图或其他图片翻成英文。输入中文底图、对应英文参考图和输出文件；只换文字，保留中文图构图和像素尺寸，按英文图保留文案、字号层级和关键词分色。
---

# 中文图片转英文

用中文图作底。英文图只提供文案、文字样式和分色，不提供背景、人物、构图或文字坐标。输出到用户指定的新文件，不覆盖两张源图或已有的输出。

## Agent 调用

1. 打开两张本地图。对照标题、宣传语等需要替换的文字，按行记录英文原文（大小写、数字、标点不能改）。记下英文字的颜色分组、描边和阴影，不要把整段统一成一个颜色。没有对应英文的中文文字才自行翻译。
2. 以**中文图原始像素**标出文字区，框刚好覆盖中文旧字和放入英文所需的空间。优先传 `--layout`：脚本会把蒙版区域外合回中文原图，避免模型重画背景。每个 `box` 是 `[left, top, right, bottom]`，后两个坐标不含边界像素；`text` 用 `\n` 标英文断行，`style` 写准确的分色、字号层级等。坐标须按该图实际测量，不能从下例照抄。

   ```json
   [
     {
       "box": [40, 185, 725, 480],
       "text": "WILD BOUNTY\nSHOWDOWN",
       "style": "Small gold first line; large beveled gold second line. Keep the wooden sign and steer skull."
     },
     {
       "box": [45, 888, 705, 1015],
       "text": "WIN WITH GOLD FRAMED SYMBOLS\n& MULTIPLIER UP TO X1024!",
       "style": "WIN WITH and & are cool silver-white. GOLD FRAMED SYMBOLS and MULTIPLIER UP TO X1024! are gold. Keep dark outlines and beveled metallic highlights."
     }
   ]
   ```

3. 执行技能目录下的脚本。只给三个路径也能跑；不传 `--layout` 时，由模型寻找文字，尺寸仍保持不变，但文字区外不保证逐像素一致。对背景必须不变的任务，不要省略布局。

   ```bash
   python3 .codex/skills/translate-image-en/scripts/translate.py \
     '中文原图.jpg' '英文参考图.jpg' '输出/英文版.png' --layout /tmp/image-layout.json
   ```

4. 打开输出图验收：原始尺寸、文案拼写/换行、关键词颜色、旧中文是否清干净、字形有无裁切、背景有无接缝。若只有分色偏差，优先局部处理相应字面，保留描边和明暗，不要自动发第二次付费请求。PNG 是保留背景像素的推荐格式；JPG 输出会重新压缩。格式按输出后缀选择，支持 PNG、JPG/JPEG、WebP（无损）。

## 环境

- Python 3.10+，需要 Pillow（`python3 -m pip install Pillow`）。脚本不依赖 MCP 或当前聊天渠道，其他 agent 可直接运行。
- 默认通过 `aihub.top` 的 Images API 调用 `gpt-image-2`，只提交一次付费编辑请求，不自动重试。脚本只读 CC Switch 数据库，在 AIHub 的 Codex 配置中找有该生图模型的凭证，不切换当前供应商。若有多个生图凭证，可设 `AIHUB_IMAGE_PROVIDER_ID` 指定 CC Switch 记录，或用环境变量 `AIHUB_IMAGE_API_KEY`（仅发送到 `https://aihub.top`）；不要把 Key 写进仓库、命令参数或对话。
- `python3 .codex/skills/translate-image-en/scripts/translate.py --check` 只检查模型权限，不出图、不扣生图额度。可用 `--quality low|medium|high` 选择质量，默认 `medium`。
