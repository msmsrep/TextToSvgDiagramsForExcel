# -*- coding: utf-8 -*-
"""Microsoft Store の掲載画像（スクリーンショット・ポスター・ボックス・ロゴ・スーパーヒーロー）を作る。

実画面は store/raw/<言語>/*.png（capture-screenshots.ps1 が撮ったウィンドウ）を使い、ここは合成だけを担当する。
ほかのアプリの掲載画像と作風をそろえ、白地に、アイコンの青を淡くした円を敷く。

  スクリーンショット   1920x1080  左に見出しと説明、右に実画面
  ポスター アート      1440x2160  製品名入り
  ボックス アート      2160x2160  製品名入り
  ストア ロゴ          300x300    図柄だけ
  スーパー ヒーロー    3840x2160  文字を入れない。下 1/3 はストアが文字を重ねるので主役を置かない

使い方: python desktop/store/make-store-art.py   （Pillow と Inkscape が必要）
"""
import os
import shutil
import subprocess
import tempfile

from PIL import Image, ImageDraw, ImageFilter, ImageFont

INK = (24, 25, 63)          # 見出し（アイコンの紺）
SUB = (88, 94, 118)         # 説明文（紺寄りのグレー）
SKY = (222, 238, 253)       # 背景の円（アイコンの青を淡くしたもの）
SKY_DEEP = (196, 225, 251)  # 背景の円（濃いほう）
WHITE = (255, 255, 255)

ROOT = os.path.dirname(os.path.abspath(__file__))
ICON = os.path.join(ROOT, 'icon.svg')
ICONS = {}  # 大きさごとに一度だけ描く
LATIN = r'C:\Windows\Fonts\seguisb.ttf'
NAME = 'Text-to-SVG Diagrams'
SUFFIX = 'for Excel'

# shots は (ファイル名, 見出し, 説明, 並べ方)。キャプションは listing.*.md の表に合わせる。
LANGS = {
    'ja': {
        'bold': r'C:\Windows\Fonts\YuGothB.ttc',
        'reg': r'C:\Windows\Fonts\YuGothR.ttc',
        'kind': 'テキストから図を作り、シートに挿入',
        'shots': [
            ('01-editor', 'テキストを書くと\nすぐ図になる',
             'Mermaid のコードを入力すると、\n横のプレビューに図が出ます。', 'editor'),
            ('02-from-text', '普通の文章から\nAI が図を作成',
             'この PC の中の小さな AI が作ります。\n文章を外へ送りません。', 'text'),
            ('03-cells-to-gantt', 'セルの表から\nガントチャート',
             '表を選ぶだけで図になり、\nそのままシートに挿入できます。', 'gantt'),
            ('04-editable-shapes', '編集できる図形で\nシートに挿入',
             'フローチャートは、あとから\nExcel で動かせる図形になります。', 'shapes'),
            ('05-error', 'エラーの行が\nひと目で分かる',
             '間違いのある行を強調し、\nその行へ移動できます。', 'error'),
        ],
    },
    'en': {
        'bold': r'C:\Windows\Fonts\segoeuib.ttf',
        'reg': r'C:\Windows\Fonts\segoeui.ttf',
        'kind': 'From text to diagrams in your sheets',
        'shots': [
            ('01-editor', 'Type text,\nsee the diagram',
             'Write Mermaid code and the\npreview next to it updates.', 'editor'),
            ('02-from-text', 'Diagrams from\nplain sentences',
             'A small AI model on your PC\nmakes them. Nothing is sent out.', 'text'),
            ('03-cells-to-gantt', 'Gantt charts\nfrom your cells',
             'Select a table to turn it into a\ndiagram, then insert it.', 'gantt'),
            ('04-editable-shapes', 'Insert as\nExcel shapes',
             'Flowcharts become shapes that\nyou can move and edit in Excel.', 'shapes'),
            ('05-error', 'Spot the line\nwith the error',
             'The line is highlighted, with\na link to jump to it.', 'error'),
        ],
    },
}


def font(path, size):
    return ImageFont.truetype(path, size)


def icon(size):
    """icon.svg を、図柄が size の正方形に収まる透過 PNG にする"""
    inkscape = shutil.which('inkscape') or r'C:\Program Files\Inkscape\bin\inkscape.exe'
    if size not in ICONS:
        with tempfile.TemporaryDirectory() as work:
            path = os.path.join(work, 'icon.png')
            subprocess.run([inkscape, '--export-type=png', '-h', str(size), '--export-filename=' + path, ICON],
                           check=True, capture_output=True)
            img = Image.open(path).convert('RGBA')
        ICONS[size] = Image.new('RGBA', (size, size), (0, 0, 0, 0))
        ICONS[size].alpha_composite(img, ((size - img.width) // 2, 0))
    return ICONS[size]


def canvas(w, h, circles):
    """白地に円を敷いた下地。円の縁がなめらかになるよう、2 倍で描いて縮める"""
    base = Image.new('RGB', (w * 2, h * 2), WHITE)
    d = ImageDraw.Draw(base)
    for (x, y, r), color in circles:
        d.ellipse([2 * v for v in (x - r, y - r, x + r, y + r)], fill=color)
    return base.resize((w, h), Image.LANCZOS).convert('RGBA')


def load(lang, name):
    """実画面を読む。ウィンドウの枠線（1px）は落とす"""
    img = Image.open(os.path.join(ROOT, 'raw', lang, name + '.png')).convert('RGB')
    return img.crop((1, 1, img.width - 1, img.height - 1))


def place(base, img, x, y, width=None, radius=10):
    """角丸にして影を敷き、左上を (x, y) にして置く"""
    if width:
        radius = round(radius * width / img.width)
        img = img.resize((width, round(img.height * width / img.width)), Image.LANCZOS)
    w, h = img.size
    mask = Image.new('L', (w * 4, h * 4), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, w * 4 - 1, h * 4 - 1), radius=radius * 4, fill=255)
    mask = mask.resize((w, h), Image.LANCZOS)
    blur = max(26, w // 40)
    shadow = Image.new('L', base.size, 0)
    shadow.paste(mask.point(lambda v: v * 60 // 255), (x, y + blur // 2))
    base.paste(Image.new('RGBA', base.size, INK + (255,)), (0, 0), shadow.filter(ImageFilter.GaussianBlur(blur)))
    base.paste(img, (x, y), mask)
    return h


def lines(d, x, y, text, fnt, fill, step):
    for line in text.split('\n'):
        d.text((x, y), line, font=fnt, fill=fill)
        y += step
    return y


def center(d, cx, y, text, fnt, fill):
    d.text((cx, y), text, font=fnt, fill=fill, anchor='ma')


def screenshot(code, lang, headline, body, layout):
    w, h = 1920, 1080
    base = canvas(w, h, [((60, 1110, 640), SKY)])
    d = ImageDraw.Draw(base)
    y = lines(d, 100, 330, headline, font(lang['bold'], 60), INK, 86)
    lines(d, 102, y + 36, body, font(lang['reg'], 27), SUB, 46)
    base.alpha_composite(icon(112), (100, 868))

    if layout in ('gantt', 'shapes'):
        # シートの右にアプリを重ねる
        place(base, load(code, layout + '-excel'), 650, 190)
        place(base, load(code, layout + '-app'), 1270, 150, width=590)
    elif layout == 'text':
        # 作った図の手前に、元の文章のダイアログを重ねる
        place(base, load(code, 'fromtext-result'), 750, 70, width=1090)
        place(base, load(code, 'fromtext-dialog'), 610, 670, width=760)
    else:
        img = load(code, layout)
        place(base, img, 740, (h - img.height) // 2)
    return base


def poster(code, lang):
    w, h = 1440, 2160
    base = canvas(w, h, [((480, 2180, 1240), SKY)])
    base.alpha_composite(icon(420), ((w - 420) // 2, 200))
    d = ImageDraw.Draw(base)
    center(d, w / 2, 730, NAME, font(LATIN, 124), INK)
    center(d, w / 2, 890, SUFFIX, font(LATIN, 84), INK)
    center(d, w / 2, 1050, lang['kind'], font(lang['reg'], 54), SUB)
    place(base, load(code, 'editor'), 170, 1270, width=1100)
    return base


def box(code, lang):
    w = h = 2160
    base = canvas(w, h, [((300, 2580, 1340), SKY), ((2100, 60, 580), SKY_DEEP)])
    base.alpha_composite(icon(600), ((w - 600) // 2, 400))
    d = ImageDraw.Draw(base)
    center(d, w / 2, 1150, NAME, font(LATIN, 180), INK)
    center(d, w / 2, 1385, SUFFIX, font(LATIN, 116), INK)
    center(d, w / 2, 1630, lang['kind'], font(lang['reg'], 80), SUB)
    return base


def hero(code, lang):
    w, h = 3840, 2160
    base = canvas(w, h, [((540, 420, 1260), SKY), ((3760, 1880, 760), SKY_DEEP)])
    base.alpha_composite(icon(620), (500, 400))
    # 主役は上 2/3（y < 1440）に収める
    place(base, load(code, 'gantt-excel'), 1560, 330, width=1240)
    place(base, load(code, 'editor'), 2220, 150, width=1440)
    return base


def logo():
    base = Image.new('RGBA', (300, 300), WHITE + (255,))
    base.alpha_composite(icon(232), (34, 34))
    return base


def save(img, *path):
    out = os.path.join(ROOT, 'images', *path)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    img.convert('RGB').save(out, optimize=True)
    print('  ' + '/'.join(path))


if __name__ == '__main__':
    for code, lang in LANGS.items():
        for name, headline, body, layout in lang['shots']:
            save(screenshot(code, lang, headline, body, layout), 'screenshots', code, name + '.png')
        save(poster(code, lang), 'promo', 'poster-9x16.%s.png' % code)
        save(box(code, lang), 'promo', 'box-1x1.%s.png' % code)
        save(hero(code, lang), 'promo', 'hero-16x9.%s.png' % code)
    save(logo(), 'promo', 'store-logo-300.png')
