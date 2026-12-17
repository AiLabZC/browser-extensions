#!/usr/bin/env python3
"""Build the 1.6 interaction report from saved Computer Use captures."""
from pathlib import Path
from PIL import Image, ImageCms, ImageDraw, ImageFont
from statistics import median
import io, json, html
ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'verification/2026-10-24'
for path in OUT.glob('*.png'):
    image=Image.open(path)
    if image.format!='JPEG':continue
    path.with_suffix('.raw.jpg').write_bytes(path.read_bytes())
    profile=image.info.get('icc_profile')
    image=ImageCms.profileToProfile(image,ImageCms.ImageCmsProfile(io.BytesIO(profile)),ImageCms.createProfile('sRGB'),outputMode='RGB') if profile else image.convert('RGB')
    image.save(path,format='PNG')
rows=[
 ('代码复制','复制前 / 已复制。实机粘贴核对内容，回归检查换行和四空格缩进。','conversation-controls.png',(46,410,1360,640),'code-copied.png',(46,410,1360,640)),
 ('SVG 预览','适应窗口 / 放大到 200%。保留三角形、三边正方形和 a/b/c 标签。','svg-viewer.png',(0,0,1440,1044),'svg-zoom-200.png',(0,0,1440,1044)),
 ('图片比对','同一张 2:1 测试图。左为原网页，右为本轮 1.6.0 图片预览。','../2026-10-23/source-image-full.png',(1160,662,2024,1094),'image-viewer.png',(30,195,1410,885)),
 ('查看与返回','放大至 200% 后滚动 / Esc 返回对话，保留原来的浏览位置。','image-zoom-200.png',(0,0,1440,1044),'image-return.png',(0,0,1440,1044)),
]
font=ImageFont.truetype('/System/Library/Fonts/Supplemental/Arial Unicode.ttf',27)
small=ImageFont.truetype('/System/Library/Fonts/Supplemental/Arial Unicode.ttf',19)
board=Image.new('RGB',(1440,1560),'#12151b');draw=ImageDraw.Draw(board)
draw.text((42,24),'Ego 搜索浮层 1.6.0 · 真实交互截图',font=font,fill='#eef1f8')
draw.text((42,70),'2026-10-24 · 已安装并重载 · Computer Use 实机操作 · 38 项检查通过',font=small,fill='#aab4c7')
sections=[]
for index,(title,detail,left,lbox,right,rbox) in enumerate(rows):
    y=120+index*345
    draw.text((42,y),title,font=font,fill='#d5e0fa');draw.text((195,y+6),detail,font=small,fill='#aab4c7')
    crops=[]
    for column,(name,box) in enumerate([(left,lbox),(right,rbox)]):
        image=Image.open(OUT/name).convert('RGB').crop(box)
        crop=f'comparison-{index}-{column}.png';image.save(OUT/crop);crops.append(crop)
        image.thumbnail((650,250),Image.Resampling.LANCZOS)
        x=42+column*700
        draw.rounded_rectangle((x,y+48,x+650,y+310),radius=12,fill='#20242e')
        board.paste(image,(x+(650-image.width)//2,y+54+(250-image.height)//2))
    sections.append(f'<section><h2>{html.escape(title)}</h2><p>{html.escape(detail)}</p><div class="pair"><img src="{crops[0]}"><img src="{crops[1]}"></div><details><summary>完整截图</summary><div class="pair"><a href="{left}"><img src="{left}"></a><a href="{right}"><img src="{right}"></a></div></details></section>')
board.save(OUT/'overview.png')
source=Image.open(OUT/'../2026-10-23/source-image-full.png').convert('RGB').crop((1160,662,2024,1094)).resize((480,240),Image.Resampling.LANCZOS)
preview=Image.open(OUT/'image-viewer.png').convert('RGB').crop((30,195,1410,885)).resize((480,240),Image.Resampling.LANCZOS)
samples=[]
for label,x in [('red',60),('green',180),('blue',300),('yellow',420)]:
    values=[[int(median(im.getpixel((xx,yy))[c] for xx in range(x-3,x+4) for yy in range(37,44))) for c in range(3)] for im in [source,preview]]
    samples.append({'color':label,'web':values[0],'preview':values[1],'max_channel_difference':max(abs(a-b) for a,b in zip(*values))})
result={'version':'1.6.0','date':'2026-10-24','checks_passed':38,'installed_and_reloaded':True,'strict_signature':'passed','real_ui_verified':['code copy and clipboard paste content','SVG viewer at 100% and 200%','complete 2:1 image','image zoom and scroll','Escape returns to conversation'],'thinking_disclosure':{'regression':'passed','real_ui':'Thinking status appeared during generation; completed test replies did not expose an expandable summary. Live expansion is not marked as verified.'},'color_samples':samples,'method':'Actual Computer Use captures; JPEG originals preserved; ICC normalized to sRGB. Cropping and proportional resizing only. Flat-color samples do not prove whole-image pixel identity.'}
(OUT/'verification.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
page='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Ego 1.6.0 交互验收</title><style>body{margin:auto;max-width:1440px;padding:32px;background:#12151b;color:#eef1f8;font:16px/1.7 system-ui}.pair{display:grid;grid-template-columns:1fr 1fr;gap:24px;align-items:center}img{max-width:100%;height:auto}section{border-top:1px solid #ffffff18;margin-top:28px;padding-top:18px}p,summary{color:#b8c3d8}a{color:#c7d5ff}summary{cursor:pointer}details{margin-top:16px}@media(max-width:760px){.pair{grid-template-columns:1fr}body{padding:18px}}</style><h1>Ego 1.6.0 交互验收</h1><p>已安装并在 Ego Lite 重新加载，38 项检查通过。除图片原网页对照沿用同一对话的早期截图外，以下浮层截图均为本轮 1.6.0 的真实操作。</p>'''
page+=''.join(sections)
page+='''<section><h2>公开思考折叠区</h2><p>已实现原网页公开折叠区的展开、收起与内容同步，通过回归验证。只同步网页公开显示的内容。实机测试中，复杂题生成时出现“正在思考”；完成后的两个测试回复均没有摘要折叠入口，因此本轮没有把真实网页的摘要展开记为通过。</p><p>其他尚未适配的工具、代码运行和任意网页交互没有被列为已支持。</p></section><section><h2>验证资料</h2><p><a href="overview.png">总览图</a> · <a href="verification.json">检查与色块抽查数据</a> · <a href="../2026-10-23/comparison.html">此前的 SVG、图片、代码、公式与数学组件对照</a> · <a href="installed-1.6.0.png">扩展重载截图</a></p><p>截图仅裁切、等比缩放和规范化色彩配置，未重绘内容。原始 JPEG 保留为 .raw.jpg，颜色抽查不代表整图逐像素一致。</p></section></html>'''
(OUT/'index.html').write_text(page)
print(json.dumps({'report':str(OUT/'index.html'),'max_flat_color_channel_difference':max(s['max_channel_difference'] for s in samples),'pairs':len(rows)},ensure_ascii=False))
