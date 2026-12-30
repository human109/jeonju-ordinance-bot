# 공유 미리보기 그림(/og.png)을 다시 만들 때만 쓰는 로컬 도구. 결과는 worker/src/ogImage.js에 넣어 커밋한다.
# 사용: python3 scripts/makeOgImage.py   (Pillow와 Noto Sans CJK 글꼴 필요)
import base64
import io
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

FONTS = Path('/usr/share/fonts/opentype/noto')
KOREAN = 1  # .ttc 안의 한국어 글꼴 순서


def font(weight, size):
    return ImageFont.truetype(str(FONTS / f'NotoSansCJK-{weight}.ttc'), size, index=KOREAN)


# 색은 layout.js의 밝은 화면 색과 같다
image = Image.new('RGB', (1200, 630), '#f7f8fa')
draw = ImageDraw.Draw(image)
draw.rounded_rectangle((60, 60, 1140, 570), 32, fill='#ffffff', outline='#dde2ea', width=3)
draw.rectangle((120, 150, 200, 160), fill='#1d4ed8')
draw.text((116, 185), '조례 알림', font=font('Bold', 112), fill='#1d4ed8')
draw.text((120, 365), '우리 지역 조례가 바뀌면 알려드립니다', font=font('Bold', 56), fill='#1c2330')
draw.text((120, 460), '바뀐 조문 비교 · 만들어지고 바뀐 이유 · 의회 회의록', font=font('Regular', 36), fill='#566072')

buffer = io.BytesIO()
image.quantize(32).save(buffer, 'PNG', optimize=True)
target = Path(__file__).resolve().parent.parent / 'worker/src/ogImage.js'
target.write_text('// scripts/makeOgImage.py가 만든 공유 미리보기 그림(1200×630 PNG). 손으로 고치지 말 것.\n'
                  f"export default '{base64.b64encode(buffer.getvalue()).decode()}';\n", encoding='utf-8')
print(f'{len(buffer.getvalue())} bytes')
Path('/tmp/og.png').write_bytes(buffer.getvalue())
