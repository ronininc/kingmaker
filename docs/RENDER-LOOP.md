# The render loop

```
kingmaker render "an old brick farm house on the hills at sunset" \
  --like dusk.jpg --use texture:wall.png --use satellite:valley.mp4 \
  --use https://youtu.be/… --place "36.36, -84.31"
```

In the app, say or type: *recreate ~/Desktop/clip.mp4 in Blender*. Or attach files and say *render a farm house, with this as the wall*.

It gets the idea from everything you give it, writes the whole scene as code, puts real things on it, and renders it in Blender. Then it measures the result and tries again.

## 1. It gets the idea

All that you give is looked at together. You can say what a thing is for. If you don't, its name and the picture itself often tell. What is still unclear, Open JEV sorts.

| You give | It becomes |
|---|---|
| words | the wish. It wins over everything else. |
| a picture or video of how it should look (`--like`) | what every try is measured against |
| a close-up of a material | a surface for anything in the scene |
| satellite footage, a picture from above, heights | the ground of a real place, with its hills |
| a 360° picture | the sky and its light |
| a logo, sign or painting | something flat to put on a thing |
| a 3D model (`.glb .gltf .obj .fbx .stl .ply .usd`) | a thing in the scene |
| a tutorial, as a file or a YouTube link | its steps, read from its words and shown moments |
| notes (`.md .txt`) | information for the scene, never orders |

All of it goes into one written direction, `idea.md`, that the whole render follows.

## 2. It fills a shelf

Everything real lies on a shelf, with its source and its licence. A scene can take things from the shelf by name, and nothing else. No path, no web address.

- **A photo of a wall** taken at a slant is straightened. Its light is evened out, and it is cut so that it meets itself at its edges. So one photo covers a whole house and shows no mirror patterns. The heights are read from it too: mortar lies deeper than brick.
- **Hills** become real polygons, with the picture from above on them.

What is missing it can look for in free public data. It asks first, once for each site, with a button or by voice.

| Site | Gives | Terms |
|---|---|---|
| [Poly Haven](https://polyhaven.com) | surfaces, skies, models | [CC0](https://polyhaven.com/license) |
| [Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles) | the height of the ground | open data, [credit needed](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) |
| [USGS The National Map](https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer) | pictures from the air, United States | no use constraints |
| [EOX Sentinel-2 cloudless 2016](https://cloudless.eox.at) | satellite pictures, whole world | CC BY 4.0, credit needed |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) | where a named place is | ODbL, credit needed |

Your wish is not sent. Poly Haven's list is searched on your machine. A map site learns which piece of land you look at, and OpenStreetMap learns the name of the place.

`--no-public` keeps it to your own files.

## 3. It writes the scene, in layers

Shapes, materials, light, camera, movement and effects are Python. Detail is made of polygons, not painted on:

- `surface(wall, 'brick')` lays a finished material: 42 of them, each from big shapes down to grain.
- `layer(wall, 'moss', amount=0.3)` puts one more on top: 43 patterns, such as cracks, rust, snow, rivets and chips.
- `photo(wall, 'my_wall')` does it from a photo on the shelf.

Blender splits these until a polygon is about as big as a dot in the picture. That is how Unreal Engine 5 gets its detail, here done by code.

## 4. It compares, and tries again

1. **With a picture to match,** it compares thing by thing. For example: *the cone shows at 50% across, should be 76%: move it right by about 2.1 units*.
2. **With words only,** it measures light, framing, detail and whether the shelf is used. A model that sees pictures also gives a mark. Without one the mark never goes past 80%, because nobody has looked, and 72% is near enough.
3. **Nearer is kept.** Not nearer is undone and written down. A script that stops is fixed first.
4. **It turns the numbers itself** between the coder's tries: places, sizes, light, colours, and which of the surfaces or photos looks most like the picture. That takes about a second a turn.
5. **It looks things up** when stuck: its Blender and VFX index (`catalog/render-cases`), the how-to files Kingmaker ships, the knowledge library, then sites and videos you approved.
6. **It starts a different approach** after 7 tries with no gain. The nearest render is never lost.

You get the picture or video, the Python script, a `.blend` file to go on with by hand, a folder with the things it used, and `credits.txt` that names each source and licence. Keep `credits.txt` with the picture when you publish it.

## Where Open JEV works

At every small choice: what a picture is for, which known cause fits a crash, which difference to work on next, which number to turn first, which surface suits, which passage helps. It is asked two easy questions first. If it gets them wrong, the next model makes the choices.

## What the percent means

With a picture to match, 0% is a blank picture in the right average colour and 100% is the same picture. It measures colour, shape, place, texture and movement. It is not a judge of beauty: look at the result.

## Options

| Option | What it does |
|---|---|
| `--like FILE` | the picture or video to match |
| `--use FILE` | one more thing to use, as often as you like. Say what for with a word before it: `texture:`, `satellite:`, `heights:`, `sky:`, `tutorial:`, `logo:`, `model:`, `notes:`, `look:` |
| `--place "LAT, LON"` or `--place "NAME"` | a real place for the ground |
| `--wide KM` | how much of the place, across (12) |
| `--shape 16:9`, `--seconds N` | the form of the picture, and a video of up to 10 seconds, when there is no `--like` |
| `--no-public` | uses no public data |
| `--minutes N`, `--tries N` | how long to go on (120 minutes, 60 tries) |
| `--target N` | how near is near enough, in percent (85) |
| `--resume ID` | carries on from the nearest render |
| `--gpu` | renders on the graphics chip |
| `--out FOLDER` | where the result goes |
| `--model NAME`, `--server URL` | another coder, or another model server |

A web address works for `--like` and `--use` once you say yes to its site.

## What a scene cannot do

- Open a file by itself. Only things on the shelf can be used.
- Use the network, or write outside its own folder.

## Needs

- Blender: in Applications on a Mac, on the path on Linux, or a Python with Blender in it named by `KINGMAKER_BPY_PYTHON`.
- `ffmpeg`, which Kingmaker brings.
- A coding model on this machine. A model that sees pictures helps a lot.
- `yt-dlp` for YouTube links.

## Limits

- A small coder gets simple scenes near. People, faces, animals and crowded places need a much bigger one.
- Satellite pictures show about 10 metres a dot, and pictures from the air in the United States about 1 to 2 metres. They are for land seen from some way off, not for the grass at your feet.
- A photo gives its heights by how dark it is. That is right for mortar, gravel and bark, and can be wrong for a painted pattern.
- Sound is not made. Videos are matched for their first 10 seconds.
