# Look and talk

On a call from the phone, the owner can open the camera and talk about what it sees. The words go to Kingmaker together with one picture: what the camera was looking at while they were said.

This page is the contract for every client: the phone page Kingmaker serves (`lib/phone-companion.mjs`) and any app that talks to the same Mac.

## On the phone

1. The call screen has a Camera button, for a live call and for hold-to-talk. A tap opens the rear camera there, live, with the orb and the call's controls still in reach, and with buttons to flip it and to close it. The system asks its own permission on that tap. The camera never opens by itself.
2. A clear mark ("Camera on") shows for as long as the camera is on. The camera stops when it is closed, when the call ends, when Kingmaker rings the phone, and when the app goes to the background.
3. While it is open, recent frames are kept in memory only: one about every 400 ms, longest side 1280 px, JPEG quality about 0.8, at most the last 35 seconds and 24 MB.
4. When an utterance ends, the phone picks one frame. Of those taken from 0.3 s before the speech began to its end, it takes the sharpest (gradient energy on a grey copy 320 px on its longest side). If none was taken then, it takes the newest. `chooseFrame` in `lib/phone-look.mjs` is this rule, and it is the code the page runs.
5. Only that frame leaves the phone. There is no stream.
6. With the camera closed, an utterance goes to `/voice/turn` exactly as before. If the camera is closed while something is being said, those words still go with a frame from while it was open.

## The request

The words and the picture are one request, so they are one turn or none.

```
POST /voice/look?speech=<N>
Cookie: km=<the paired phone's cookie>
Content-Type: application/octet-stream

<N bytes of speech><the picture, to the end of the body>
```

- **Speech** is raw sound, as for `/voice/turn`: 16 kHz, mono, 16-bit little-endian, no header. `N` is its length in bytes, at most 1,920,000 (60 seconds).
- **The picture** follows directly: one JPEG, at most 8 MB. PNG, WebP and HEIC are taken too. The Mac goes by its first bytes, so it needs no name and no type.
- **No frame to send?** Send the speech alone, still to `/voice/look`. `/voice/turn` would have Kingmaker answer without saying that it saw nothing.

## The replies

| What happened | Status | Body |
|---|---|---|
| One turn, with the picture | 200 | `{"ok":true,"heard":"what is this","attached":true,"saved":"<file name>"}` |
| Heard, but no picture: no turn was run | 200 | `{"ok":true,"heard":"what is this","attached":false,"error":"missing","say":"I heard “what is this”, but the picture didn't reach me, …"}` |
| A bare answer: one turn, the words alone | 200 | `{"ok":true,"heard":"Yes, run it.","attached":false}` |
| No words | 200 | `{"ok":true,"heard":""}` |
| `speech` is not a length, or the body is shorter than it | 400 | `{"ok":false,"error":"speech"}` or `"short"` |
| Not paired | 401 | `not paired` |
| Over 60 seconds of speech, or over 32 MB after it | 413 | `{"ok":false,"error":"too much speech"}` or `"too big"` |
| The Mac could not make words of it, or its engine is not taking turns | 500, 503 | `{"ok":false}` |

- When there is a `say`, show it and speak it (`POST /voice/say`). `error` is `missing`, `too big`, `not a picture` or `not saved`.
- Kingmaker's answer to a turn comes on `/events` and is spoken as in any call.
- A reply can arrive after the call was hung up, or while Kingmaker is ringing the phone. Show it in the conversation, but do not speak it, and leave the screen as it is. The next call must hear the owner at once, whether or not an answer came.
- 404 means an older Kingmaker that cannot do this. Say so. Do not send the body anywhere else.

## On the Mac

- The picture is a field photo: the same folder, the same conversion (HEIC and WebP become JPEG), the same 8 MB the vision lane can read, and the same `image` on the turn. `lib/field-photo.mjs` decides which tool takes it, so "what is this", "read this" and "save this" do what they do for a photo sent from the phone.
- It goes on the turn of the words it came with. It never waits for a later turn and never meets another phone's.
- A bare answer ("yes, run it", "no", "confirm tiger lamp") goes on without the picture, so an approval can be given by voice with the camera open.
- The sound is wiped once it is words. The picture stays in the Field folder like any photo from the phone. When nothing was said, or only a bare answer, it is not kept.
- Words that do not point at anything ("count the boxes") go to the brain as they do after a sent photo, and it may answer without looking. Say "this", "that" or "look".
