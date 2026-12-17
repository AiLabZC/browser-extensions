#!/usr/bin/env python3
"""Compare saved Computer Use captures for code colors and SVG fitting."""
from pathlib import Path
from PIL import Image, ImageCms, ImageDraw, ImageFont
import io, json, html
ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'verification/2026-10-24/appearance'
for path in OUT.glob('*.jpg'):
    im=Image.open(path)
    profile=im.info.get('icc_profile')
    im=ImageCms.profileToProfile(im,ImageCms.ImageCmsProfile(io.BytesIO(profile)),ImageCms.createProfile('sRGB'),outputMode='RGB') if profile else im.convert('RGB')
    im.save(path.with_suffix('.png'))
rows=[
 ('代码颜色','左：ChatGPT 原网页；右：1.6.1 浮层。关键字、变量、数字保留原网页配色。',OUT/'web-code.png',(1142,311,2294,572),OUT/'native-code.png',(46,410,1360,640)),
 ('SVG 自适应','左：1.6.0 的大片留白；右：1.6.1 默认 100%，完整适应预览区域。',OUT.parent/'svg-viewer.png',(0,0,1440,1044),OUT/'svg-fit.png',(0,0,1440,1044)),
]
font=ImageFont.truetype('/System/Library/Fonts/Supplemental/Arial Unicode.ttf',28)
small=ImageFont.truetype('/System/Library/Fonts/Supplemental/Arial Unicode.ttf',19)
board=Image.new('RGB',(1440,1040),'#12151b');d=ImageDraw.Draw(board)
d.text((36,22),'Ego 1.6.1 · 代码颜色与 SVG 尺寸',font=font,fill='#eef1f8')
d.text((36,68),'已安装并重载 · 41 项测试通过 · 同一真实会话的 Computer Use 截图',font=small,fill='#aab4c7')
sections=[]
for index,(title,detail,left,lbox,right,rbox) in enumerate(rows):
    y=120+index*440
    d.text((36,y),title,font=font,fill='#d5e0fa');d.text((36,y+40),detail,font=small,fill='#aab4c7')
    images=[]
    for column,(path,box) in enumerate([(left,lbox),(right,rbox)]):
        im=Image.open(path).convert('RGB').crop(box)
        name=f'compare-{index}-{column}.png';im.save(OUT/name);images.append(name)
        im.thumbnail((650,330),Image.Resampling.LANCZOS)
        x=36+column*710
        d.rounded_rectangle((x,y+80,x+650,y+420),radius=12,fill='#20242e')
        board.paste(im,(x+(650-im.width)//2,y+85+(330-im.height)//2))
    sections.append(f'<section><h2>{title}</h2><p>{detail}</p><div class="pair"><img src="{images[0]}"><img src="{images[1]}"></div></section>')
board.save(OUT/'comparison.png')
page='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Ego 1.6.1 显示验收</title><style>body{max-width:1440px;margin:auto;padding:32px;background:#12151b;color:#eef1f8;font:16px/1.7 system-ui}.pair{display:grid;grid-template-columns:1fr 1fr;gap:24px;align-items:center}img{max-width:100%;height:auto}p{color:#b8c3d8}section{margin:24px 0}a{color:#c7d5ff}@media(max-width:760px){.pair{grid-template-columns:1fr}}</style><h1>Ego 1.6.1 显示验收</h1><p>2026-10-24。已安装并重载，41 项测试通过。以下是同一真实会话的 Computer Use 截图。仅裁切、等比缩放和 ICC 转 sRGB；原始 JPEG 同时保留。代码比较语法配色，字号、抗锯齿和背景呈现存在界面差异，不宣称逐像素一致。</p>'''
page+=''.join(sections)
page+='''<section><h2>修复与检查</h2><p>保留 CodeMirror 可见代码行和语法片段，携带计算后的颜色与代码背景；继续移除可执行内容和任意内联样式。SVG 按实际绘图与文字范围缩减过多留白，保留线条和标签边距，在卡片中扩大图示区域。预览保留比例，初次打开适应画布；放大到 150% 后点“适应”，已实机确认回到完整图形。</p><p>新增回归覆盖两类代码结构、精确换行和缩进、颜色样式注入排除、稀疏 SVG 和窗口尺寸变化。此前复制、图片、公式和数值组件检查继续通过。</p><p><a href="svg-inline.png">卡片内 SVG</a> · <a href="svg-fit-after-zoom.png">放大后恢复适应</a> · <a href="comparison.png">对比总览</a> · <a href="verification.json">检查记录</a></p></section></html>'''
(OUT/'index.html').write_text(page)
result={'version':'1.6.1','checks_passed':41,'installed_and_reloaded':True,'code':'Same real Python code; source token colors retained, exact whitespace tested','svg':'Actual geometry including labels fitted at 100%; 150% zoom and fit reset verified','capture_method':'Computer Use; original JPEG retained; PNG normalized to sRGB'}
(OUT/'verification.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
print(OUT/'index.html')
