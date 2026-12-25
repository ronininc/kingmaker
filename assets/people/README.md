# Where the people come from

The shapes and skins in this folder are other people's open work, brought into one form for `assets/render/people.py`.
Everything else about a person (hair, eyes, cloth, seams, shoes, poses, light) is Kingmaker's own code. The people it makes
are invented: no file here is the likeness of anyone, and none may be used to make one.

| File | Made from | Licence |
|---|---|---|
| `face.npz` | [ICT FaceKit](https://github.com/ICT-VGL/ICT-FaceKit): the light model of a face, its ways to differ and its expressions | MIT, below |
| `body.npz` | [MakeHuman](https://github.com/makehumancommunity/makehuman): the base body, its measures and its joints. Only the parts that stay bare in clothes, and a plain shell for cloth to lie on | CC0 1.0 |
| `skin_man-1` to `skin_man-4` (`.jpg`, `.npz`) | [Microsoft Rocketbox](https://github.com/microsoft/Microsoft-Rocketbox): skin photos of four avatars (Business_Male_02, Male_Adult_10, Male_Adult_09, Police_Male_05), moved onto the shape above, lit evenly, painted hair and eyes taken out | MIT, below |
| `pores.jpg` | "Infinite, 3D Head Scan" by Lee Perry-Smith, based on a work at www.triplegangers.com, taken from the three.js examples. Changed: only the fine relief of the skin is kept, moved onto another shape | [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). More permissions: http://www.ir-ltd.net/ |

A picture made with a head from here needs no credit line for the MIT and CC0 parts. For the relief of the skin its author asks:
"always mention where you got them from". `credits.txt`, which Kingmaker writes beside a finished render, names it.

## ICT FaceKit

```
MIT License

Copyright (c) 2020 USC Institute for Creative Technologies

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Microsoft Rocketbox

```
MIT License

Copyright (c) 2020 Microsoft

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
