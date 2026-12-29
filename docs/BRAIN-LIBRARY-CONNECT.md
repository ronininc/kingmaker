# Use the Brain Library with any agent

From a terminal, with no agent at all, see [the last way](#3-from-a-terminal). Any agent that accepts an OpenAI-compatible model address or an MCP server can use the library. Kingmaker does not
need to be running.

## 1. As the model address

Start a model server first: Ollama, LM Studio, llama.cpp or vLLM, with any model. To use a library model:

```bash
kingmaker models library pull <tag>
```

`kingmaker models library` names the picks for this Mac, and `kingmaker models library list all` names everything in the
library. Give the agent the biggest model that fits. Open Jev is not one to talk to: it sorts, chooses and checks after
the big model has answered.

Then:

```bash
kingmaker library serve
```

Point the agent at `http://127.0.0.1:8765/v1`. Requests go to the model server that is already running. When a question
matches the library, the passages are added to that question. Answers stream back as the model writes them, and tool
calls pass through unchanged. If nothing matches, the request is sent on exactly as it came.

**Which model answers.** Give the agent the model name `kingmaker`. Then the biggest model your server has, of those that fit
into this machine, writes the answer. After that Jev, the small fast one, checks it: does it really answer the message? If not,
the big model is asked once more, and the agent gets the better answer. Jev never answers by itself. What is streamed is already
with the agent, so there only an answer without a single word is asked for again. Tool calls are not judged. Without a Jev on the
model server, or without room in memory for both, answers are passed on as they are. Any other model name goes to that model,
unchanged.

| Option | What it does |
|---|---|
| `--upstream http://host:port/v1` | Use this model server instead of the first local one found |
| `--knowledge DIR` | Where the large knowledge library's `.db` files are. The installed one is found by itself |
| `--plain` | Pass requests through without the library |
| `--port N`, `--host ADDRESS` | Where to listen. The default is this machine only, port 8765 |

To serve other machines, set `KINGMAKER_LIBRARY_TOKEN` (24 characters or more) and give the agent the same text as its
API key. Without it, only this machine is accepted. The address is plain HTTP, so use it on a private network or behind
HTTPS. If the model server needs a key, set `KINGMAKER_UPSTREAM_KEY`.

## 2. As tools

For an agent that keeps its own model:

```bash
kingmaker library mcp
```

It offers `library_search`, `library_list` and `library_read`. All three only read.

## 3. From a terminal

```bash
kingmaker library search "writing a method file"
```

```bash
kingmaker library ask "What goes in a method file?"
```

```bash
kingmaker library chat
```

`search` and `read <id>` need no model. `ask` and `chat` use the biggest model on the server already running, and Jev says so if
it doubts the answer; `--model NAME` picks another. Text piped into `ask` is added to the question. Answers go to stdout and the sources to stderr, so an answer can be
saved or piped. `--json` prints one JSON object, and `--plain` leaves the library out.

## Hermes

```bash
kingmaker library connect hermes
```

This prints settings for `~/.hermes/config.yaml`. `connect mcp` and `connect openai` print the general forms. Nothing
is written to another program's files. Hermes sends long prompts, so run the model server with a large context (for Ollama, `OLLAMA_CONTEXT_LENGTH=65536`)
and give Hermes the same number.

## Limits

- The connector does not run a model, and weights are not streamed into one. A library model is downloaded whole and checked, then the model server loads it.
- The bundled training text is small. Most of the written knowledge is in the large knowledge library, where that is installed.
- A knowledge search that takes over 3 seconds is dropped and the question goes on without it.

## 4. A local brain in the gateway seat (the brain slot)

Any local OpenAI-compatible brain (Ollama, llama.cpp, MLX, LM Studio, vLLM, another loopback `/v1` server) can be
registered and bound to the gateway seat (`kingmaker`). The record lives in `<state>/brain-slot.json` (0600). Only
loopback addresses are accepted, and only the NAME of an environment variable that holds a key (`keyEnv`) is stored,
never the key value.

```bash
kingmaker brain slot register local-llama --runtime llama.cpp --url http://127.0.0.1:8080 --model qwen3:8b --capabilities "can answer,can route"
kingmaker brain slot list
kingmaker brain slot check local-llama
kingmaker brain slot bind local-llama
kingmaker brain slot unbind
kingmaker brain slot remove local-llama
```

Capability tags are `can answer`, `can route`, `can speak` and `can call tools`. Only a brain tagged `can answer` may
be bound to the seat. `check` lists the brain's models and sends one 1-token completion to prove it loads; it can
load the model into memory on most runtimes. Add `--json` to any command for machine-readable output, and
`--no-probe` to `check` to skip the load probe. A gateway created with `state` sends requests for the `kingmaker` seat
to the bound brain; other model names go to the upstream model server. `kingmaker library serve` passes the state, so
the bound brain answers the `kingmaker` seat there. If no model server is found on this machine, `library serve`,
`library ask` and `library chat` use the bound brain as the model server.

To change a library model itself, see [the Bliterator](BLITERATOR.md).

## Licence

Individuals can use this for anything, including products they sell. A company needs a paid licence. See [LICENSE](../LICENSE).
