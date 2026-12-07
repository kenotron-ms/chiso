#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["Pillow==13.0.0"]
# ///
"""Export the reviewed Gemini bowl artwork for web and native launchers.

This exports the reviewed transparent raster masters. Launcher artwork keeps
its original colors; New Chat gets two alpha layers colored by the app theme.
Run with uv; --native-only refreshes native files.
"""
import argparse
import base64
from io import BytesIO
import math
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
ART = ROOT / 'web/icon-artwork'
PUBLIC = ROOT / 'web/public'
RESAMPLE = Image.Resampling.LANCZOS
PAPER = '#edf5f2'


def source(kind, name, tone):
    image = Image.open(ART/kind/f'{name}-{tone}.webp').convert('RGBA')
    if image.getchannel('A').getextrema()[0] != 0:
        raise ValueError(f'{kind}/{name}-{tone} needs a transparent foreground master')
    return image


def foreground(image, size, fraction=0.82):
    box = image.getchannel('A').getbbox()
    if not box:
        raise ValueError('Artwork has no visible foreground')
    crop = image.crop(box)
    scale = size*fraction/max(crop.size)
    crop = crop.resize((max(1,round(crop.width*scale)),max(1,round(crop.height*scale))),RESAMPLE)
    canvas = Image.new('RGBA',(size,size))
    canvas.alpha_composite(crop,((size-crop.width)//2,(size-crop.height)//2))
    return canvas


def save(image, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path, optimize=True)


def canonical():
    return foreground(source('themes','lagoon','tritone'),1024)


def export_stamp(image, out):
    image = foreground(image,256)
    ink, paper = [], []
    for r,g,b,a in image.get_flattened_data():
        light = 0.2126*r+0.7152*g+0.0722*b
        weight = max(0,min(1,(light-110)/65))
        pale = round(a*weight)
        ink.append(a-pale)
        paper.append(pale)
    for name,pixels in [('ink',ink),('paper',paper)]:
        alpha = Image.new('L',image.size)
        alpha.putdata(pixels)
        layer = Image.new('LA',image.size,(255,0))
        layer.putalpha(alpha)
        save(layer,out/f'stamp-{name}.png')


def export_family(kind, name):
    tri, duo = source(kind,name,'tritone'), source(kind,name,'duotone')
    out = PUBLIC/'pwa'/kind/name
    for filename,size in [('icon-512.png',512),('icon-192.png',192)]:
        save(foreground(tri,size),out/filename)
    save(foreground(duo,32,0.94),out/'favicon-32.png')
    # Apple and maskable launchers need one full-bleed canvas, never a baked tile.
    touch = Image.new('RGBA',(180,180),PAPER)
    touch.alpha_composite(foreground(tri,180))
    save(touch.convert('RGB'),out/'apple-touch-icon.png')
    maskable = Image.new('RGBA',(512,512),PAPER)
    # A square with this extent fits inside the central maskable safe circle.
    maskable.alpha_composite(foreground(tri,512,0.8/math.sqrt(2)))
    save(maskable.convert('RGB'),out/'icon-maskable-512.png')
    export_stamp(duo,out)


def svg_bitmap(image, path, label):
    stream=BytesIO();image.save(stream,format='PNG',optimize=True)
    data=base64.b64encode(stream.getvalue()).decode()
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(f'<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512" role="img" aria-label="{label}"><title>{label}</title><!-- Original Gemini raster artwork; no vector reconstruction. --><image width="512" height="512" href="data:image/png;base64,{data}"/></svg>\n')


def native_foreground():
    image=source('themes','lagoon','tritone')
    alpha=image.getchannel('A')
    mask=alpha.load()
    box=alpha.getbbox()
    if not box: raise ValueError('Selected bowl has no foreground')
    cx,cy=(box[0]+box[2]-1)/2,(box[1]+box[3]-1)/2
    radius=max(math.hypot(x-cx,y-cy) for y in range(box[1],box[3]) for x in range(box[0],box[2]) if mask[x,y]>16)
    scale=(512*32/108)/radius
    crop=image.crop(box)
    crop=crop.resize((round(crop.width*scale),round(crop.height*scale)),RESAMPLE)
    foreground=Image.new('RGBA',(512,512))
    foreground.alpha_composite(crop,((512-crop.width)//2,(512-crop.height)//2))
    mono=Image.new('RGBA',(512,512));pixels=[]
    for r,g,b,a in foreground.get_flattened_data():
        light=0.2126*r+0.7152*g+0.0722*b
        pixels.append((255,255,255,round(a*max(0,min(1,(205-light)/65)))))
    mono.putdata(pixels)
    return foreground,mono


def export_native(icon):
    save(icon,ROOT/'desktop/build/Muxterm-1024.png')
    icon.save(ROOT/'desktop/build/Muxterm.icns')
    res=ROOT/'android/app/src/main/res'
    foreground,mono=native_foreground()
    save(foreground,res/'drawable-nodpi/chiso_launcher_foreground.png')
    save(mono,res/'drawable-nodpi/chiso_launcher_monochrome.png')
    for name in ['foreground','monochrome']:
        (res/f'drawable/ic_launcher_{name}.xml').write_text(f'<?xml version="1.0" encoding="utf-8"?>\n<!-- Gemini bowl raster, normalized inside the adaptive icon safe area. -->\n<bitmap xmlns:android="http://schemas.android.com/apk/res/android" android:src="@drawable/chiso_launcher_{name}" android:gravity="fill" android:filter="true"/>\n')
    (res/'drawable/ic_launcher_background.xml').write_text(f'<?xml version="1.0" encoding="utf-8"?>\n<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle"><solid android:color="{PAPER}"/></shape>\n')
    for density,size in [('mdpi',48),('hdpi',72),('xhdpi',96),('xxhdpi',144),('xxxhdpi',192)]:
        normal=Image.new('RGBA',(size,size),PAPER)
        normal.alpha_composite(icon.resize((size,size),RESAMPLE))
        save(normal.convert('RGB'),res/f'mipmap-{density}/ic_launcher.png')
        circle=Image.new('L',(size*4,size*4));ImageDraw.Draw(circle).ellipse((0,0,size*4-1,size*4-1),fill=255)
        normal.putalpha(circle.resize((size,size),RESAMPLE))
        save(normal,res/f'mipmap-{density}/ic_launcher_round.png')


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--native-only',action='store_true')
    args=parser.parse_args()
    icon=canonical()
    export_native(icon)
    if args.native_only:return
    for kind in ['themes','backdrops']:
        for image in sorted((ART/kind).glob('*-tritone.webp')):
            export_family(kind,image.name.removesuffix('-tritone.webp'))
    svg_bitmap(icon.resize((512,512),RESAMPLE),PUBLIC/'icons/icon.svg','Chiso folded bowl')
    svg_bitmap(icon.resize((512,512),RESAMPLE),ROOT/'site/assets/favicon.svg','Chiso folded bowl')
    save(icon.resize((256,256),RESAMPLE),ROOT/'site/assets/chiso-mark.png')
    mask=Image.open(PUBLIC/'pwa/backdrops/none/icon-maskable-512.png').convert('RGB')
    svg_bitmap(mask,PUBLIC/'icons/icon-maskable.svg','Chiso folded bowl, maskable')
    print('Exported Gemini bowl family for web, installed web apps, Mac and Android')


if __name__=='__main__':main()
