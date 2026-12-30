"use strict";
/* Mock Winc host: drives main.js over Content-Length framed JSON-RPC. */
const { spawn } = require("child_process");
const path = require("path");
const assert = require("assert");

const MAIN = path.join(__dirname, "..", "plugins", "send-to-terminal", "main.js");

function frame(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  return Buffer.concat([
    Buffer.from(`Content-Length: ${body.length}\r\n\r\n`),
    body,
  ]);
}

class Host {
  constructor(replies) {
    this.replies = replies; // method -> result | (params) => result
    this.received = []; // requests + notifications from the plugin
    this.waiters = [];
    this.buffer = Buffer.alloc(0);
    this.child = spawn("node", [MAIN], { stdio: ["pipe", "pipe", "inherit"] });
    this.child.stdout.on("data", (chunk) => this.onData(chunk));
  }
  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const end = this.buffer.indexOf("\r\n\r\n");
      if (end === -1) return;
      const length = Number(
        /content-length:\s*(\d+)/i.exec(
          this.buffer.subarray(0, end).toString("ascii"),
        )[1],
      );
      if (this.buffer.length < end + 4 + length) return;
      const message = JSON.parse(
        this.buffer.subarray(end + 4, end + 4 + length).toString("utf8"),
      );
      this.buffer = this.buffer.subarray(end + 4 + length);
      this.received.push(message);
      if (message.id !== undefined && message.method) {
        const reply = this.replies[message.method];
        const result =
          typeof reply === "function" ? reply(message.params) : reply;
        if (result instanceof Error) {
          this.send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32000, message: result.message },
          });
        } else {
          this.send({ jsonrpc: "2.0", id: message.id, result: result ?? {} });
        }
      }
      this.waiters = this.waiters.filter((w) => !w(message));
    }
  }
  send(message) {
    this.child.stdin.write(frame(message));
  }
  notify(method, params) {
    this.send({ jsonrpc: "2.0", method, params });
  }
  waitFor(predicate, what) {
    const found = this.received.find(predicate);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`timeout waiting for ${what}`)),
        5000,
      );
      this.waiters.push((message) => {
        if (predicate(message)) {
          clearTimeout(timer);
          resolve(message);
          return true;
        }
        return false;
      });
    });
  }
  async stop() {
    this.notify("winc/exit", {});
    await new Promise((resolve) => this.child.on("exit", resolve));
  }
}

const EDITOR = {
  document: 1,
  name: "main.rs",
  path: "C:\\work\\proj\\src\\main.rs",
  remote: null,
  language: "rust",
  text: "fn main() {\n    let 名字 = \"你好\";\n    println!(\"{名字}\");\n}\n",
  selections: [
    {
      start: { line: 2, column: 5 },
      end: { line: 3, column: 22 },
      reversed: false,
    },
  ],
};

async function scenario(name, settings, replies, action, check, locale) {
  const host = new Host(replies);
  host.notify("winc/initialize", {
    settings,
    locale: locale || "zh-CN",
    workspace: { path: "C:\\work\\proj" },
  });
  host.notify("winc/action", { action });
  try {
    await check(host);
    console.log(`ok - ${name}`);
  } finally {
    await host.stop();
  }
}

(async () => {
  // 1. Multi-line selection with CJK columns -> active terminal, raw, show.
  await scenario(
    "send-selection pastes raw code to the active terminal",
    {},
    {
      "winc/getEditor": EDITOR,
      "winc/listTerminals": {
        terminals: [
          { tab: 11, title: "pwsh", active: false, process: "pwsh" },
          { tab: 22, title: "pi", active: true, process: "pi" },
        ],
      },
      "winc/pasteTerminalText": {},
    },
    "send-selection",
    async (host) => {
      const paste = await host.waitFor(
        (m) => m.method === "winc/pasteTerminalText",
        "paste",
      );
      assert.strictEqual(paste.params.tab, 22);
      assert.strictEqual(paste.params.show, true);
      assert.strictEqual(
        paste.params.text,
        'let 名字 = "你好";\n    println!("{名字}");',
      );
    },
  );

  // 2. Reference format with relative Windows path.
  await scenario(
    "send-reference pastes @path#L2-L3 with trailing space",
    {},
    {
      "winc/getEditor": EDITOR,
      "winc/listTerminals": {
        terminals: [{ tab: 7, title: "pi", active: true, process: "pi" }],
      },
      "winc/pasteTerminalText": {},
    },
    "send-reference",
    async (host) => {
      const paste = await host.waitFor(
        (m) => m.method === "winc/pasteTerminalText",
        "paste",
      );
      assert.strictEqual(paste.params.text, "@src/main.rs#L2-L3 ");
    },
  );

  // 3. No selection -> current line; fenced format.
  await scenario(
    "no selection sends current line, fenced",
    { selectionFormat: "fenced", showTerminal: false },
    {
      "winc/getEditor": {
        ...EDITOR,
        selections: [
          {
            start: { line: 3, column: 6 },
            end: { line: 3, column: 6 },
            reversed: false,
          },
        ],
      },
      "winc/listTerminals": {
        terminals: [{ tab: 7, title: "pi", active: true }],
      },
      "winc/pasteTerminalText": {},
    },
    "send-selection",
    async (host) => {
      const paste = await host.waitFor(
        (m) => m.method === "winc/pasteTerminalText",
        "paste",
      );
      assert.strictEqual(
        paste.params.text,
        '```rust\n    println!("{名字}");\n```',
      );
      assert.strictEqual(paste.params.show, false);
      const note = await host.waitFor(
        (m) => m.method === "winc/notify",
        "notify",
      );
      assert.match(note.params.message, /未回车/);
    },
  );

  // 4. No terminal open -> error notification, no paste.
  await scenario(
    "no terminal notifies instead of pasting",
    {},
    {
      "winc/getEditor": EDITOR,
      "winc/listTerminals": { terminals: [] },
    },
    "send-selection",
    async (host) => {
      const note = await host.waitFor(
        (m) => m.method === "winc/notify",
        "notify",
      );
      assert.strictEqual(note.params.level, "error");
      assert.match(note.params.message, /没有打开的终端/);
      assert.ok(
        !host.received.some((m) => m.method === "winc/pasteTerminalText"),
      );
    },
  );

  // 5. Pick mode asks, then pastes to the chosen terminal.
  await scenario(
    "pick mode uses showPick result",
    { targetTerminal: "pick" },
    {
      "winc/getEditor": EDITOR,
      "winc/listTerminals": {
        terminals: [
          { tab: 11, title: "pwsh", active: true, process: "pwsh" },
          { tab: 22, title: "pi", active: false, process: "pi" },
        ],
      },
      "winc/showPick": { index: 1 },
      "winc/pasteTerminalText": {},
    },
    "send-reference",
    async (host) => {
      const paste = await host.waitFor(
        (m) => m.method === "winc/pasteTerminalText",
        "paste",
      );
      assert.strictEqual(paste.params.tab, 22);
      const pick = host.received.find((m) => m.method === "winc/showPick");
      assert.strictEqual(pick.params.selected, 0);
      assert.strictEqual(pick.params.items[1].label, "pi");
    },
  );

  // 6. Pi preference beats the active shell terminal.
  await scenario(
    "pi mode prefers the Pi terminal",
    { targetTerminal: "pi" },
    {
      "winc/getEditor": EDITOR,
      "winc/listTerminals": {
        terminals: [
          { tab: 11, title: "pwsh", active: true, process: "pwsh" },
          { tab: 22, title: "node", active: false, process: "pi" },
        ],
      },
      "winc/pasteTerminalText": {},
    },
    "send-selection",
    async (host) => {
      const paste = await host.waitFor(
        (m) => m.method === "winc/pasteTerminalText",
        "paste",
      );
      assert.strictEqual(paste.params.tab, 22);
    },
  );

  // 7. Oversized selection is refused with a hint.
  await scenario(
    "oversized selection is refused",
    {},
    {
      "winc/getEditor": {
        ...EDITOR,
        text: "x".repeat(70 * 1024),
        selections: [
          {
            start: { line: 1, column: 1 },
            end: { line: 1, column: 70 * 1024 + 1 },
            reversed: false,
          },
        ],
      },
    },
    "send-selection",
    async (host) => {
      const note = await host.waitFor(
        (m) => m.method === "winc/notify",
        "notify",
      );
      assert.match(note.params.message, /64 KiB/);
    },
  );

  // 8. Send-file pastes the whole document, ignoring the selection.
  await scenario(
    "send-file pastes the path-only reference",
    {},
    {
      "winc/getEditor": EDITOR,
      "winc/listTerminals": {
        terminals: [{ tab: 11, title: "pi", active: true, process: "pi" }],
      },
      "winc/pasteTerminalText": {},
    },
    "send-file",
    async (host) => {
      const paste = await host.waitFor(
        (m) => m.method === "winc/pasteTerminalText",
        "paste",
      );
      assert.strictEqual(paste.params.text, "@src/main.rs ");
    },
  );

  // 9. Send-file with referenceAndCode prefixes the whole-file reference.
  await scenario(
    "send-file plain format pastes the bare path",
    { referenceFormat: "plain" },
    {
      "winc/getEditor": EDITOR,
      "winc/listTerminals": {
        terminals: [{ tab: 11, title: "pi", active: true, process: "pi" }],
      },
      "winc/pasteTerminalText": {},
    },
    "send-file",
    async (host) => {
      const paste = await host.waitFor(
        (m) => m.method === "winc/pasteTerminalText",
        "paste",
      );
assert.strictEqual(paste.params.text, "src/main.rs ");
    },
  );

  // 10. English interface: notifications follow the initialize locale.
  await scenario(
    "english locale gets english messages",
    {},
    {
      "winc/getEditor": EDITOR,
      "winc/listTerminals": { terminals: [] },
    },
    "send-selection",
    async (host) => {
      const note = await host.waitFor(
        (m) => m.method === "winc/notify",
        "notify",
      );
      assert.match(note.params.message, /No terminal is open/);
    },
    "en-US",
  );

  console.log("all scenarios passed");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
