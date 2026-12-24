# The Bliterator, applied to the Brain Library

```
kingmaker library apply bliterate MODEL
```

`MODEL` is any model in the library. The Bliterator removes its built-in refusals and makes a **new** model. The original is only read.

## What happens

1. The library says which original model it stands on. An already-altered model is redone from its original. If the library does not record the original, name it with `--base publisher/model`.
2. The publisher's own file list is read: every file, its size and its hash, at one exact version.
3. **You are asked, with a button.** The question names the model, licence, machine, output and settings. One yes is for one run. No answer means no.
4. The weights are downloaded, or read from `--weights FOLDER`. Every file must match the publisher's hash. Code files and pickled weights are never fetched.
5. [Heretic](https://github.com/p-e-w/heretic) does the work as a separate program. It is AGPL-3.0, so it is not part of Kingmaker and is never bundled. It cannot upload: "save" is the only action it is given. It gets none of your keys.
6. The result must be a complete model that differs from the original. It gets a hash and a receipt (`kingmaker-receipt.json`). A failed or stopped run leaves no model.

The new model then shows in `kingmaker library list`.

## Setting up

On the machine that will do the work (Python 3.10 or newer):

```
uv tool install heretic-llm
```

Heretic 2.x is needed. If it is somewhere else, set `KINGMAKER_HERETIC` to its command. For a model whose licence must be accepted on Hugging Face, accept it there and set `HF_TOKEN`.

## Options

| Option | What it does |
|---|---|
| `--ollama NAME` | also adds the new model to Ollama, at 4-bit. It never replaces a model that is there. |
| `--weights FOLDER` | uses original weights you already have |
| `--base PUBLISHER/MODEL` | names the original |
| `--out FOLDER` | where the new model goes |
| `--trials N` | how many settings Heretic tries (100). Fewer is faster and worse. |
| `--seed N` | the random seed (1) |
| `--config FILE` | a Heretic settings file. Its hash is part of what you approve. |
| `--resume` | carries on a stopped run. The other options must be the same, and it asks again. |

Ctrl-C stops it.

## Limits

- It needs original safetensors weights. A GGUF or Ollama model cannot be modified directly.
- The unmodified weights must fit in memory. The question says so when they may not.
- `--ollama` depends on Ollama being able to read that kind of model. If it cannot, the finished model folder is still there.
- The library's other engine slot, `kingmaker library apply distill`, has no distiller connected yet.
