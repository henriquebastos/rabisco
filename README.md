# rabisco

Draw with an agent by voice and pointing, on a live Excalidraw canvas.

You draw in the browser. You hold a hotkey and talk to the canvas: "make these two more detailed", "paint this one green", "I messed up, fix it". While you talk, you point at the part you mean. The agent gets the words, the shapes you point at, and an image of that area. Then it edits the drawing in place. You do not type in a chat or copy and paste.

rabisco is a fork of [mcp_excalidraw](https://github.com/yctimlin/mcp_excalidraw). The canvas, the CLI, the MCP server and the agent skill come from upstream. Their documentation is in [UPSTREAM.md](UPSTREAM.md). This file describes only what rabisco adds.

## How a spoken request works

1. The canvas tab reports the pointer, the selection and its focus to the canvas server.
2. You press the dictation hotkey and speak. To point, you can:
   - circle shapes with the pencil or with the mouse,
   - select them, or
   - hover over one.
3. The dictation tool sends the text to `rabisco ask`, with the time when the dictation started.
4. The server finds what you pointed at in that time window. A circle wins over the selection. The selection wins over hover. The server keeps the request and answers at once.
5. The server wakes the agent session that owns the drawing with a short message, through [pi-intercom](https://www.npmjs.com/package/pi-intercom).
6. The agent runs `rabisco next`. It gets the request, the target shapes and an image of the area. Then it edits the canvas with the normal commands (`add`, `apply`, `update`, `delete`) and checks its work with `screenshot`.

## Commands

These commands come in addition to the upstream CLI:

| Command | Who runs it | What it does |
|---|---|---|
| `rabisco ask [--since <ms>] [text…]` | the dictation sink | Records a request and what it points at. Reads the text from stdin when there are no arguments. Does not start the canvas: when the canvas is not running, it exits with code 3. |
| `rabisco next [--no-image]` | the agent | Takes the oldest pending request and saves a PNG of its area. |
| `rabisco owner [<session>] [--clear]` | you or the agent | Shows or sets the agent session that gets the requests. |

The canvas server adds these routes: `GET /api/pointer`, `GET /api/focus`, `POST /api/requests`, `POST /api/requests/next`, `GET /api/requests[/:id[/image]]` and `GET|PUT /api/owner`.

## Setup

```sh
git clone https://github.com/henriquebastos/rabisco
cd rabisco
npm ci
npm run build
node dist/bin.js start    # then open http://localhost:3000
```

Open the canvas in one browser tab only. In the agent session that will own the drawing, run `rabisco owner <session name or id>`. You can also start the server with `RABISCO_OWNER=<session>`.

For dictation, rabisco uses [Prosa](https://github.com/henriquebastos/prosa), a macOS menu bar app for dictation. Prosa sends a dictation from the canvas tab to `rabisco ask` and sends a dictation from other tabs to the normal paste. The `[apps."com.google.Chrome"]` table in [Prosa's example config](https://github.com/henriquebastos/prosa/blob/main/examples/config.toml) sets this up. Any other dictation tool can call `rabisco ask` the same way.

## Limits

- One drawing and one owner session for each canvas server. The server keeps the owner and the requests in memory.
- When you circle an empty area, the request has no target. The agent finds the area from the pointer trail.
- When you delete a shape, its bound text stays on the canvas (upstream behaviour).

## Tests

`npm test` runs the upstream checks and two new ones: `test:pointing` and `test:requests`.

## License

MIT, as upstream. See [LICENSE](LICENSE).
