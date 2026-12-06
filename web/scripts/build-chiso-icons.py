#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["Pillow==13.0.0"]
# ///
"""Export the reviewed Gemini bowl artwork for web and native launchers.

This resizes/crops existing artwork and derives platform alpha masks. It does
not draw or recolor the bowl. Run with uv; --native-only refreshes native files.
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
    return Image.open(ART/kind/f'{name}-{tone}.webp').convert('RGB')


def centered(image, fraction):
    side = round(min(image.size)*fraction)
    x, y = (image.width-side)//2, (image.height-side)//2
    return image.crop((x,y,x+side,y+side))


def save(image, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path, optimize=True)


def rounded(image, radius=0.24):
    image = image.convert('RGBA')
    alpha = Image.new('L',image.size)
    ImageDraw.Draw(alpha).rounded_rectangle((0,0,image.width-1,image.height-1),radius=round(image.width*radius),fill=255)
    image.putalpha(alpha)
    return image


def canonical():
    # The model's plate occupies this centered square in the selected reference.
    return rounded(centered(source('themes','lagoon','tritone'),0.69).resize((1024,1024),RESAMPLE))


def export_family(kind, name):
    tri, duo = source(kind,name,'tritone'), source(kind,name,'duotone')
    fraction = 0.69 if kind=='themes' or name=='none' else 0.90
    if name in {'orbits','petals'}: fraction=1.0
    if name in {'night-grid','wayfarer','skybound','moon-keep'}: fraction=0.80
    tile = centered(tri,fraction)
    out = PUBLIC/'pwa'/kind/name
    for filename,size in [('icon-512.png',512),('icon-192.png',192),('apple-touch-icon.png',180)]:
        save(tile.resize((size,size),RESAMPLE),out/filename)
    save(centered(duo,fraction).resize((32,32),RESAMPLE),out/'favicon-32.png')
    # Keep protruding motifs within the launcher's central safe region.
    maskable = Image.new('RGB',(512,512),tri.getpixel((0,0)))
    maskable.paste(tri.resize((400,400),RESAMPLE),(56,56))
    save(maskable,out/'icon-maskable-512.png')


def svg_bitmap(image, path, label):
    stream=BytesIO();image.save(stream,format='PNG',optimize=True)
    data=base64.b64encode(stream.getvalue()).decode()
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(f'<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512" role="img" aria-label="{label}"><title>{label}</title><!-- Original Gemini raster artwork; no vector reconstruction. --><image width="512" height="512" href="data:image/png;base64,{data}"/></svg>\n')


def native_foreground():
    image=source('themes','lagoon','tritone').convert('RGBA')
    alpha=Image.new('L',image.size)
    colors=image.load();mask=alpha.load()
    # The bowl lies inside the generated plate; exclude its surrounding shadow.
    for y in range(290,730):
        for x in range(220,810):
            r,g,b,_=colors[x,y]
            coverage=max(0.0,min(1.0,(225-min(r,g,b))/8,(min(g-r,b-r)-8)/8))
            mask[x,y]=round(255*coverage)
    image.putalpha(alpha)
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
        normal=icon.resize((size,size),RESAMPLE)
        save(normal,res/f'mipmap-{density}/ic_launcher.png')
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
