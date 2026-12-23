#!/usr/bin/env python3
import argparse
import base64
import io
import json
import math
import os
import re
import sqlite3
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import uuid
from contextlib import closing
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps

ORIGIN = 'https://aihub.top'
MODEL = 'gpt-image-2'
FORMATS = {'.png': 'PNG', '.jpg': 'JPEG', '.jpeg': 'JPEG', '.webp': 'WEBP'}
PROMPT = '''Translate only the Chinese text on IMAGE 1 into English. IMAGE 1 is the base artwork and composition; IMAGE 2 is a reference solely for English wording and typography, never for its background, characters, objects, framing, or text positions.
Copy the exact corresponding English words, numbers, punctuation and capitalization from IMAGE 2. Translate only when there is no corresponding English text. Recreate its lettering style, color per word or phrase, metallic highlights, outline and shadow. Preserve distinctive keyword colors and contrast; do not apply one color to all words. Keep each text block at its position on IMAGE 1, preserving hierarchy, alignment and spacing; fit English inside its area without clipping. Remove all replaced Chinese lettering. Keep all other pixels, artwork, proportions and framing unchanged. Do not add text or import artwork from IMAGE 2.'''


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


opener = urllib.request.build_opener(NoRedirect())


def request(url, *, key=None, body=None, content_type=None, timeout=10):
    headers = {'User-Agent': 'translate-image-en/1.0'}
    if key:
        headers['Authorization'] = f'Bearer {key}'
    if content_type:
        headers['Content-Type'] = content_type
    req = urllib.request.Request(url, data=body, headers=headers)
    action = f'{req.get_method()} {urllib.parse.urlsplit(url).path}' if key else '下载生成结果'
    try:
        with opener.open(req, timeout=timeout) as response:
            return response.read()
    except urllib.error.HTTPError as error:
        with error:
            raise RuntimeError(f'{action}: HTTP {error.code}') from None
    except urllib.error.URLError:
        raise RuntimeError(f'{action}: connection failed') from None


def configured_keys():
    explicit = os.environ.get('AIHUB_IMAGE_API_KEY')
    if explicit:
        return [explicit]
    db_path = Path.home() / '.cc-switch' / 'cc-switch.db'
    provider_id = os.environ.get('AIHUB_IMAGE_PROVIDER_ID')
    with closing(sqlite3.connect(f'{db_path.as_uri()}?mode=ro', uri=True)) as db:
        if provider_id:
            rows = db.execute("SELECT settings_config FROM providers WHERE app_type='codex' AND id=?", (provider_id,))
        else:
            rows = db.execute("SELECT settings_config FROM providers WHERE app_type='codex' AND name='AIHub'")
        keys = set()
        for (raw,) in rows:
            config = json.loads(raw)
            match = re.search(r'''^\s*base_url\s*=\s*["']([^"']+)''', config.get('config') or '', re.M)
            key = (config.get('auth') or {}).get('OPENAI_API_KEY')
            if match and urllib.parse.urlsplit(match[1]).netloc == 'aihub.top' and match[1].startswith(ORIGIN) and key:
                keys.add(key)
    return keys


def image_key():
    candidates = []
    failures = []
    for key in configured_keys():
        try:
            models = json.loads(request(f'{ORIGIN}/v1/models', key=key))['data']
        except RuntimeError as error:
            failures.append(str(error))
            continue
        if any(item.get('id') == MODEL for item in models):
            candidates.append(key)
    if len(candidates) == 1:
        return candidates[0]
    if candidates:
        raise ValueError('找到多个 AIHub 生图凭证；用 AIHUB_IMAGE_PROVIDER_ID 或 AIHUB_IMAGE_API_KEY 指定一个。')
    detail = f'（模型查询失败：{"；".join(sorted(set(failures)))}）' if failures else ''
    raise ValueError(f'没有找到能访问 {MODEL} 的 AIHub 生图凭证{detail}。')


def load_image(path):
    with Image.open(path) as image:
        image = ImageOps.exif_transpose(image)
        return image.convert('RGBA' if 'A' in image.getbands() or 'transparency' in image.info else 'RGB')


def canvas_for(base):
    w, h = base.size
    w, h = max(w, h / 3), max(h, w / 3)
    scale = max(min(1, 2048 / max(w, h)), math.sqrt(655360 / (w * h)))
    w, h = (math.ceil(edge * scale / 16) * 16 for edge in (w, h))
    w, h = max(w, math.ceil(h / 48) * 16), max(h, math.ceil(w / 48) * 16)
    fitted = ImageOps.contain(base, (w, h), Image.Resampling.LANCZOS)
    x, y = (w - fitted.width) // 2, (h - fitted.height) // 2
    canvas = Image.new(base.mode, (w, h))
    canvas.paste(fitted, (x, y))
    return canvas, (x, y, x + fitted.width, y + fitted.height)


def prepare_layout(path, size):
    entries = json.loads(path.read_text(encoding='utf-8'))
    if not isinstance(entries, list) or not entries:
        raise ValueError('布局必须是非空 JSON 数组。')
    mask = Image.new('L', size)
    draw = ImageDraw.Draw(mask)
    notes = []
    for item in entries:
        if not isinstance(item, dict):
            raise ValueError('布局数组的每项必须是对象。')
        box, text, style = item.get('box'), item.get('text'), item.get('style', '')
        if not isinstance(box, list) or len(box) != 4 or any(type(v) is not int for v in box):
            raise ValueError('box 必须为四个整数：[left, top, right, bottom]。')
        x0, y0, x1, y1 = box
        if not (0 <= x0 < x1 <= size[0] and 0 <= y0 < y1 <= size[1]):
            raise ValueError(f'文字框 {box} 超出中文图范围或面积为零。')
        if not isinstance(text, str) or not text.strip() or not isinstance(style, str):
            raise ValueError('每个文字框必须有非空英文 text，style 必须是字符串。')
        draw.rectangle((x0, y0, x1 - 1, y1 - 1), fill=255)
        notes.append((box, text, style))
    return mask, notes


def png_bytes(image):
    buffer = io.BytesIO()
    image.save(buffer, 'PNG')
    return buffer.getvalue()


def multipart(fields, images):
    boundary = uuid.uuid4().hex
    body = io.BytesIO()
    for name, value in fields.items():
        body.write(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
    for name, filename, image in images:
        body.write(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; filename="{filename}"\r\nContent-Type: image/png\r\n\r\n'.encode())
        body.write(png_bytes(image))
        body.write(b'\r\n')
    body.write(f'--{boundary}--\r\n'.encode())
    return f'multipart/form-data; boundary={boundary}', body.getvalue()


def edit(base, reference, mask, notes, quality):
    canvas, rect = canvas_for(base)
    reference.thumbnail((2048, 2048), Image.Resampling.LANCZOS)
    images = [('image[]', 'base.png', canvas), ('image[]', 'english-reference.png', reference)]
    prompt = PROMPT
    if mask is not None:
        x, y, right, bottom = rect
        sx, sy = (right - x) / base.width, (bottom - y) / base.height
        api_mask = Image.new('RGBA', canvas.size, 'white')
        api_mask.paste((255, 255, 255, 0), rect, mask.resize((right - x, bottom - y), Image.Resampling.NEAREST))
        images.append(('mask', 'editable-text.png', api_mask))
        prompt += '\nEdit only the transparent regions on IMAGE 1. Follow these regions from top to bottom (boxes are in submitted canvas pixels):'
        for (x0, y0, x1, y1), text, style in sorted(notes, key=lambda item: (item[0][1], item[0][0])):
            bounds = [round(x + x0 * sx), round(y + y0 * sy), round(x + x1 * sx), round(y + y1 * sy)]
            prompt += f'\nBox {bounds}; use exactly this text and preserve its line breaks:\n{text}\nStyle: {style}'
    width, height = canvas.size
    content_type, body = multipart({'model': MODEL, 'prompt': prompt, 'size': f'{width}x{height}',
                                    'quality': quality, 'output_format': 'png', 'n': '1'}, images)
    result = json.loads(request(f'{ORIGIN}/v1/images/edits', key=image_key(), body=body, content_type=content_type, timeout=240))
    data = result.get('data') or []
    item = data[0] if data else {}
    if item.get('b64_json'):
        raw = base64.b64decode(item['b64_json'], validate=True)
    else:
        url = item.get('url') or ''
        parsed = urllib.parse.urlsplit(url)
        if parsed.scheme != 'https' or not parsed.hostname or parsed.username:
            raise ValueError('AIHub 没有返回图片数据或可用的 HTTPS 下载地址。')
        raw = request(url, timeout=30)
    with Image.open(io.BytesIO(raw)) as result:
        if result.size != canvas.size:
            raise ValueError(f'生图返回尺寸 {result.size}，与提交画布 {canvas.size} 不符，未写入输出。')
        painted = result.convert(base.mode).crop(rect).resize(base.size, Image.Resampling.LANCZOS)
    if mask is not None:
        blend = ImageChops.multiply(mask, mask.filter(ImageFilter.GaussianBlur(2)))
        return Image.composite(painted, base, blend)
    return painted


def save(image, path, fmt):
    path.parent.mkdir(parents=True, exist_ok=True)
    options = {'quality': 96, 'subsampling': 0} if fmt == 'JPEG' else {'lossless': True} if fmt == 'WEBP' else {}
    if fmt == 'JPEG':
        image = image.convert('RGB')
    # Encode privately, then publish atomically without overwriting even if another agent finishes first.
    with tempfile.NamedTemporaryFile(dir=path.parent) as staged:
        image.save(staged, fmt, **options)
        staged.flush()
        os.link(staged.name, path)


def main():
    parser = argparse.ArgumentParser(description='中文图作底；按英文参考图换文字、保留尺寸和配色。')
    parser.add_argument('chinese', type=Path, nargs='?', help='中文底图')
    parser.add_argument('english', type=Path, nargs='?', help='英文参考图')
    parser.add_argument('output', type=Path, nargs='?', help='输出文件（不能已存在）')
    parser.add_argument('--layout', type=Path, help='文字位置与指定文案的 JSON')
    parser.add_argument('--quality', default='medium', choices=['low', 'medium', 'high'])
    parser.add_argument('--check', action='store_true', help='只查生图模型权限，不生成')
    args = parser.parse_args()
    try:
        if args.check:
            image_key()
            print(f'AIHub 生图分组可访问 {MODEL}；未请求出图。')
            return
        if not all((args.chinese, args.english, args.output)):
            parser.error('需要中文底图、英文参考图和输出路径。')
        if os.path.lexists(args.output):
            raise ValueError(f'输出文件已存在，不覆盖：{args.output}')
        fmt = FORMATS.get(args.output.suffix.lower())
        if not fmt:
            raise ValueError('输出后缀应为 .png、.jpg、.jpeg 或 .webp。')
        base = load_image(args.chinese)
        reference = load_image(args.english)
        mask, notes = prepare_layout(args.layout, base.size) if args.layout else (None, [])
        output = edit(base, reference, mask, notes, args.quality)
        save(output, args.output, fmt)
        print(f'{args.output} ({output.width}x{output.height})')
    except (OSError, ValueError, RuntimeError, sqlite3.Error) as error:
        parser.exit(1, f'{error}\n')


if __name__ == '__main__':
    main()
