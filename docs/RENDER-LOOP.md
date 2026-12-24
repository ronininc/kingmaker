# The render loop

```
kingmaker render "a red ball on a beach at sunset" --like ~/Desktop/beach.jpg
```

In the app, say or type: *recreate ~/Desktop/clip.mp4 in Blender*.

It builds the whole scene as code: shapes, materials, light, camera, movement and effects. It renders it in Blender, measures it against your picture or video, and tries again until it is near.

## What it does

1. **Studies the reference.** It finds the coloured things in it and measures where each one is, how big it is and its colour. It also measures light, detail and movement. For a video it takes 5 moments from the first 10 seconds. If a model on this machine can see pictures, it describes it too.
2. **Looks things up, quickest place first:** its Blender and VFX index (`catalog/render-cases`), the how-to files Kingmaker ships, the knowledge library, then sites and videos you approved.
3. **Writes the scene, or changes one thing in it,** and renders a small version.
4. **Compares, thing by thing.** For example: *the cone shows at 50% across, should be 76%: move it right by about 2.1 units*. Nearer is kept. Not nearer is undone and written down. A script that stops is fixed first.
5. **Turns the numbers itself.** After every gain it changes one place, size, light or colour in the script at a time, renders it small, and keeps what is nearer. That takes a second or two a turn, so it does hundreds while a coder would do a few.
6. **Starts a different approach** after 7 tries with no gain. The nearest render is never lost.
7. **Finishes at full size** when it is near enough (85%), or with the nearest one when time runs out.

You get the picture or video, the Python script, and a `.blend` file to go on with by hand.

## Where Open JEV works

At every small choice in the loop:

- which known cause fits a crash
- which difference to work on next
- which line of the script to turn first
- which technique suits
- which looked-up passage helps

It is asked two easy questions first. If it gets them wrong, the next model makes the choices.

## What the percent means

0% is a blank picture in the right average colour. 100% is the same picture. It measures colour, shape, place, texture and movement. It is not a judge of beauty: look at the result.

## What it cannot do

- Load a picture into the scene. Everything is made by code.
- Use the network or write outside its own folder while a scene runs.
- Fetch a reference from the web unless you approved the site.

## Options

| Option | What it does |
|---|---|
| `--like FILE` | the picture or video to match. A web address works if you approved the site. |
| `--minutes N`, `--tries N` | how long to go on (120 minutes, 60 tries) |
| `--target N` | how near is near enough, in percent (85) |
| `--resume ID` | carries on from the nearest render |
| `--gpu` | renders on the graphics chip |
| `--out FOLDER` | where the result goes |
| `--model NAME`, `--server URL` | another coder, or another model server |

## Needs

- Blender: in Applications on a Mac, on the path on Linux, or a Python with Blender in it named by `KINGMAKER_BPY_PYTHON`.
- `ffmpeg`, which Kingmaker brings.
- A coding model on this machine. A model that sees pictures helps a lot.

## Limits

- A small coder gets simple scenes near. People, faces, animals and crowded places need a much bigger one.
- Sound is not made.
- Videos are matched for their first 10 seconds.
