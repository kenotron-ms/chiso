# Render the landing page demos

The published videos are checked in so the Pages build can serve them directly. Remotion edits screen recordings from the isolated app. The local Snapcn components and their license are in [snapcn/](snapcn/).

## Hero

The [storyboard](../../docs/marketing/hero-storyboard.md) follows one project brief into its linked Work items.

```sh
npm ci
mkdir -p public
cp epic-source/walkthrough.mp4 public/
npx remotion render hero.jsx Hero public/hero.mp4
ffmpeg -y -i public/hero.mp4 -vf 'scale=960:540:out_range=tv,format=yuv420p' -c:v libx264 -profile:v main -crf 24 -movflags +faststart -an ../assets/project-demo.mp4
ffmpeg -y -ss 1 -i ../assets/project-demo.mp4 -frames:v 1 ../assets/hero-reel.webp
```

## Feature scenes

```sh
mkdir -p public/feature
cp -R feature-source/. public/feature/
cp epic-source/epic-brief.png epic-source/workspace.mp4 public/feature/
cp device-source/browser-chat-test.mp4 device-source/catalog-research.mp4 device-source/phone.mp4 public/feature/
for id in Chat Epic Work Files Phone Browser Research; do
  npx remotion render features.jsx "$id" "public/scene-$id.mp4"
  ffmpeg -y -i "public/scene-$id.mp4" -vf 'scale=min(960\,iw):-2:out_range=tv,format=yuv420p' -c:v libx264 -profile:v main -crf 21 -movflags +faststart -an "../assets/scene-$id.mp4"
  ffmpeg -y -ss 1 -i "../assets/scene-$id.mp4" -frames:v 1 "../assets/scene-$id.webp"
done
```

The Mac demos pair the isolated Muxterm chat with the native browser pane on Ultraman. The browser acted on a sample form and a fictional store. The device source directory contains only the composed crops used by the published videos.

The Work graph is an editorial representation of the actual filed Work items. [The rendering source](epic.jsx) and [the Work links](epic-items.json) preserve the provenance of the graph image used in the feature.
