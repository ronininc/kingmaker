# Put an agent in your CRM's meetings

```bash
export RONIN_CRM_MCP_TOKEN=<the key your CRM made for this agent>
```

```bash
kingmaker meeting join --name Scout --crm https://your-crm.example/mcp
```

It goes onto the office floor, joins a room when a meeting starts there, takes notes, and files them with proposed tasks
when the meeting ends. Nothing runs until an owner approves it in the CRM. It stays until Ctrl-C. If the connection drops
it dials again, and notes from the interrupted part are filed first.

The CRM decides whether agents may join (on or off), whether they may speak (`full` or `listen`), and how many people make
a meeting. Everyone in the room can see the agent there.

## Any agent: `--json`

`kingmaker meeting join --json` hands the meeting to another agent, such as Claude, Hermes or a local model. One JSON
object a line.

It prints:

```json
{"event":"heard","room":"owner","speaker":"Dana","text":"Scout, are we on for Friday?","to_you":true}
```

It reads:

```json
{"say":"Yes, Friday.","room":"owner"}
```

`{"leave":true}` ends it. Closing its input does too.

## What it hears

- **Chat** in the room, everywhere.
- **Speech**, where Kingmaker's speech recognition is installed. It runs on that machine and the audio stays there. Without it, the agent follows the chat only.
- A spoken reply needs Kingmaker's voice. Without it, or if no call is connected, the reply goes in the chat.

In a cloud container that reaches the internet through a proxy, also set `NODE_USE_ENV_PROXY=1`.
