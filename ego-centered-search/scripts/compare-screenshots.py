#!/usr/bin/env python3
"""Build a comparison from actual Computer Use captures, without altering UI content."""
from pathlib import Path
from PIL import Image, ImageCms, ImageDraw, ImageFont
from statistics import median
import io,json,html
ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'verification/2026-10-23'
# Computer Use returns JPEG bytes even when a caller gives the file a .png suffix.
# Preserve the original capture and normalize display-profile RGB for the report.
for path in OUT.glob('*.png'):
    im=Image.open(path)
    if im.format!='JPEG': continue
    path.with_suffix('.raw.jpg').write_bytes(path.read_bytes())
    profile=im.info.get('icc_profile')
    im=ImageCms.profileToProfile(im,ImageCms.ImageCmsProfile(io.BytesIO(profile)),ImageCms.createProfile('sRGB'),outputMode='RGB') if profile else im.convert('RGB')
    im.save(path,format='PNG')
rows=[
 ('SVG','同一三角形与三边正方形；核对 a / b / c、轮廓和颜色。','source-svg-code-math.png',(2180,640,2330,785),'overlay-svg.png',(290,465,440,610)),
 ('图片','完整 2:1 色块原图；四种颜色、圆形、黑白棋盘格均保留。','source-image-full.png',(1160,662,2024,1094),'overlay-image.png',(74,258,1034,738)),
 ('代码','相同三行函数；换行、四空格缩进和符号均保留。','source-complex-math-code.png',(1230,970,1670,1090),'overlay-complex-math-code.png',(65,790,510,910)),
 ('公式','分式、求和、根号、上下标和二阶矩阵结构均显示。','source-complex-math-code.png',(1620,680,2190,795),'overlay-complex-math-code.png',(500,575,940,680)),
 ('交互组件','a=3.5、b=4、c=5.32；原网页与浮层的公式、滑块和 SVG 同步。','interactive-source-number.png',(1135,615,2300,1080),'interactive-overlay-number.png',(46,520,1360,960)),
]
font=ImageFont.truetype('/System/Library/Fonts/Supplemental/Arial Unicode.ttf',27)
small=ImageFont.truetype('/System/Library/Fonts/Supplemental/Arial Unicode.ttf',19)
board=Image.new('RGB',(1440,1875),'#12151b');draw=ImageDraw.Draw(board)
draw.text((42,25),'ChatGPT 网页 / Ego 搜索浮层 · 实际截图比对',font=font,fill='#eef1f8')
draw.text((42,70),'2026-10-23 · 1.4 → 1.5 连续验收 · 左为网页，右为浮层。裁切与等比缩放，不修改截图内容。',font=small,fill='#aab4c7')
sections=[]
y=120
for title,detail,source,sbox,overlay,obox in rows:
    draw.text((42,y),title,font=font,fill='#d5e0fa');draw.text((170,y+6),detail,font=small,fill='#aab4c7')
    cropped=[]
    for column,(name,box) in enumerate([(source,sbox),(overlay,obox)]):
        im=Image.open(OUT/name).convert('RGB').crop(box)
        cropname=f'crop-{title if title=="SVG" else {"图片":"image","代码":"code","公式":"math","交互组件":"interactive"}[title]}-{column}.png'
        im.save(OUT/cropname)
        im.thumbnail((650,250),Image.Resampling.LANCZOS)
        x=42+column*700
        draw.rounded_rectangle((x,y+48,x+650,y+310),radius=12,fill='#20242e')
        board.paste(im,(x+(650-im.width)//2,y+54+(250-im.height)//2))
        cropped.append(cropname)
    sections.append(f'<section><h2>{html.escape(title)}</h2><p>{html.escape(detail)}</p><div class="pair"><figure><img src="{cropped[0]}"><figcaption>ChatGPT 网页原样</figcaption></figure><figure><img src="{cropped[1]}"><figcaption>Ego 搜索浮层</figcaption></figure></div><details><summary>查看完整原始截图</summary><div class="pair"><a href="{source}"><img src="{source}"></a><a href="{overlay}"><img src="{overlay}"></a></div></details></section>')
    y+=345
board.save(OUT/'comparison.png')
# Sample flat color interiors, not antialiased edges, rounded corners, or pointer glow.
src=Image.open(OUT/'source-image-full.png').crop((1160,662,2024,1094)).resize((480,240),Image.Resampling.LANCZOS)
dst=Image.open(OUT/'overlay-image.png').crop((74,258,1034,738)).resize((480,240),Image.Resampling.LANCZOS)
metrics=[]
for label,x in [('red',60),('green',180),('blue',300),('yellow',420)]:
    values=[]
    for im in [src,dst]:
        values.append([int(median(im.getpixel((xx,yy))[channel] for xx in range(x-3,x+4) for yy in range(37,44))) for channel in range(3)])
    metrics.append({'sample':label,'web_sRGB':values[0],'overlay_sRGB':values[1],'max_channel_difference':max(abs(a-b) for a,b in zip(*values))})
result={'version':'1.5.0','date':'2026-10-23','method':'Actual Computer Use captures; ICC normalized to sRGB; 7×7 median samples in four flat color interiors. JPEG captures and different scaling are not a lossless pixel comparison.','source_image_aspect':2,'overlay_image_aspect':2,'color_samples':metrics,'all_four_categories_visually_checked':True,'interactive_widget':{'initial':[3,4,5],'drag':[3.3,4,5.19],'number_enter':[3.5,4,5.32],'reset':[3,4,5],'real_source_matched':True}}
(OUT/'comparison-metrics.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
maxdiff=max(r['max_channel_difference'] for r in metrics)
page='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>ChatGPT 显示截图比对 · Ego 1.5.0</title><style>body{margin:0 auto;max-width:1440px;padding:40px 30px;background:#12151b;color:#eef1f8;font:16px/1.65 system-ui}h1{font-size:30px}h2{font-size:24px}.pair{display:grid;grid-template-columns:1fr 1fr;gap:24px}figure{margin:0;padding:20px;background:#20242e;border-radius:14px;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:240px}img{max-width:100%;height:auto;object-fit:contain;max-height:390px}figcaption,p{color:#b8c3d8}section{margin:35px 0;padding-top:20px;border-top:1px solid #ffffff18}a{color:#c7d5ff}details{margin-top:16px}details img{max-height:none}summary{cursor:pointer}@media(max-width:750px){.pair{grid-template-columns:1fr}body{padding:22px}}</style><h1>ChatGPT 网页与 Ego 搜索浮层截图比对</h1><p>2026-10-23 · 1.5.0 已在浏览器重载启用。全部截图来自同一条真实 ChatGPT 验收对话，通过 Computer Use 拍摄。四类静态内容保留本次早期验收截图；交互对照与操作序列来自最终 1.5.0。下方仅裁切、等比缩放与统一截图色彩配置，不重绘测试内容。</p>'''
timeline=Image.new('RGB',(1440,800),'#12151b');td=ImageDraw.Draw(timeline)
td.text((42,22),'真实交互验收 · 拖动 / 输入 / 重置',font=font,fill='#eef1f8')
steps=[('初始：a=3，c=5.00','before'),('拖动：a=3.3，c=5.19','drag'),('输入并回车：a=3.5，c=5.32','number'),('重置：a=3，c=5.00','reset')]
for i,(label,name) in enumerate(steps):
    x=32+(i%2)*708;y=85+(i//2)*350
    td.text((x,y),label,font=small,fill='#d5e0fa')
    im=Image.open(OUT/f'interactive-overlay-{name}.png').convert('RGB').crop((46,520,1360,960));im.thumbnail((676,285),Image.Resampling.LANCZOS)
    timeline.paste(im,(x,y+40))
timeline.save(OUT/'interactive-sequence.png')
sections.append('<section><h2>交互操作全过程</h2><p>全部为 Computer Use 的真实操作与截图。滑块拖动后，数值输入并回车，再点击恢复初始值。每一步均等待原网页返回的公式与 SVG；不是只改变本地输入框。</p><a href="interactive-sequence.png"><img style="max-height:none" src="interactive-sequence.png"></a><p><a href="interactive-source-reset.png">原网页重置状态</a></p></section>')
page+=''.join(sections)+f'<section><h2>验收结果</h2><p>四类内容均已实际查看。图片原图和浮层均为 2:1；四个色块中心的 sRGB 通道中位数最大差值为 {maxdiff}/255。原始截图为 JPEG，且两个界面缩放不同，这个数值仅用于平坦色块抽查，不能表示整图逐像素相同。</p><p>SVG 渐变、裁剪、内部 use 引用另外有回归测试。代码与公式保持内容与结构，采用浮层字号和主题；数学图示的滑块、数值输入与重置已实际操作并与原网页比对。未适配的复杂工具和运行代码仍在原网页使用。</p><p><a href="comparison.png">查看一张总览图</a> · <a href="comparison-metrics.json">查看抽查数据</a></p></section></html>'
(OUT/'comparison.html').write_text(page)
print(json.dumps({'report':str(OUT/'comparison.html'),'max_flat_color_channel_difference':maxdiff,'pairs':5},ensure_ascii=False))
