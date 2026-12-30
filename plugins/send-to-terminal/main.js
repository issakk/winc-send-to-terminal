"use strict";
/*
 * Send to Terminal — Winc code plugin main process.
 *
 * Winc starts this script with Node.js and exchanges JSON-RPC 2.0 messages
 * with it over stdin/stdout, each framed with a Content-Length header
 * (the Language Server Protocol framing).
 *
 * Actions (declared in plugin.json as main:issakk.send-to-terminal.<action>):
 *   send-selection  Paste the selected code (or the current line) into the
 *                   current terminal without pressing Enter.
 *   send-reference  Paste a file reference such as @src/main.rs#L42-L45
 *   send-file       Paste a path-only reference to the current file
 *                   into the current terminal, for Pi / Claude Code style
 *                   agents running there.
 *
 * The paste goes through winc/pasteTerminalText, which uses the terminal's
 * own paste semantics (bracketed paste when the program enabled it), adds
 * no Enter, and never touches the system clipboard. Winc refuses multi-line
 * pastes into programs without bracketed paste, so code can never run line
 * by line by accident.
 */

const MAX_PASTE_BYTES = 64 * 1024; // winc/pasteTerminalText limit

const state = {
  settings: {},
  locale: "zh-CN",
  workspacePath: null, // folder of the window, for relative references
  nextId: 1,
  pending: new Map(), // request id -> { resolve, reject }
  queue: Promise.resolve(), // actions run one at a time, in arrival order
};

// ---------------------------------------------------------------------------
// Messages, in the language Winc's interface uses (winc/initialize locale)
// ---------------------------------------------------------------------------

const STRINGS = {
  zh: {
    unsaved: "当前文档还没有保存为文件，无法生成路径引用。",
    noCursor: "没有可发送的内容：当前文档没有光标位置。",
    emptySelection: "选中的内容是空的，没有发送。",
    pickTitle: "发送到哪个终端？",
    noDocument: "当前没有打开的文本文档。",
    tooLarge: (kib) =>
      `要发送的内容有 ${kib} KiB，超过终端粘贴的 64 KiB 上限，没有发送。可以改用「发送文件引用到终端」，让代理自己读文件。`,
    noTerminal: "当前窗口没有打开的终端。先打开一个终端（例如运行 Pi），再发送。",
    sent: "已发送到终端（未回车）。",
    failed: (message, hint) => `发送到终端失败：${message}${hint}`,
    permissionHint:
      "请在「设置 → 插件 → 发送到终端」的权限列表里，确认相关权限都已打开（文件读取、查看终端并粘贴）。",
    stageRejected: (stage, message) => `${stage}时被拒绝：${message}`,
    readDocument: "读取当前文档",
    listTerminals: "列出终端",
    pasteTerminal: "粘贴到终端",
  },
  en: {
    unsaved: "The current document has not been saved to a file yet, so no path reference can be made.",
    noCursor: "Nothing to send: the current document has no cursor position.",
    emptySelection: "The selection is empty; nothing was sent.",
    pickTitle: "Send to which terminal?",
    noDocument: "No text document is open.",
    tooLarge: (kib) =>
      `The text to send is ${kib} KiB, over the 64 KiB terminal paste limit; nothing was sent. Try "Send File Reference to Terminal" and let the agent read the file itself.`,
    noTerminal: "No terminal is open in this window. Open one first (for example running Pi), then send.",
    sent: "Sent to the terminal (Enter not pressed).",
    failed: (message, hint) => `Send to Terminal failed: ${message}${hint}`,
    permissionHint:
      " In Settings → Plugins → Send to Terminal, check that the permissions are all on (file reading, viewing terminals and pasting).",
    stageRejected: (stage, message) => `${stage} was refused: ${message}`,
    readDocument: "Reading the current document",
    listTerminals: "Listing terminals",
    pasteTerminal: "Pasting into the terminal",
  },
};

function t(key, ...args) {
  const table = /^zh/i.test(state.locale || "") ? STRINGS.zh : STRINGS.en;
  const value = table[key];
  return typeof value === "function" ? value(...args) : value;
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

function send(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
}

function notify(message, error) {
  const params = { message };
  if (error) params.level = "error";
  send({ jsonrpc: "2.0", method: "winc/notify", params });
}

function request(method, params, stage) {
  const id = state.nextId++;
  return new Promise((resolve, reject) => {
    state.pending.set(id, {
      resolve,
      reject: (error) => {
        if (stage) error.message = t("stageRejected", t(stage), error.message);
        reject(error);
      },
    });
    send({ jsonrpc: "2.0", id, method, params: params || {} });
  });
}

let buffer = Buffer.alloc(0);

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd === -1) return;
    const header = buffer.subarray(0, headerEnd).toString("ascii");
    const match = /content-length:\s*(\d+)/i.exec(header);
    if (!match) {
      buffer = buffer.subarray(headerEnd + 4);
      continue;
    }
    const length = Number(match[1]);
    const start = headerEnd + 4;
    if (buffer.length < start + length) return;
    const body = buffer.subarray(start, start + length).toString("utf8");
    buffer = buffer.subarray(start + length);
    let message;
    try {
      message = JSON.parse(body);
    } catch {
      continue;
    }
    handle(message);
  }
});

process.stdin.on("end", () => process.exit(0));

function handle(message) {
  // A reply to one of our requests.
  if (message.id !== undefined && message.method === undefined) {
    const pending = state.pending.get(message.id);
    if (!pending) return;
    state.pending.delete(message.id);
    if (message.error) {
      const text =
        (message.error && message.error.message) || "Winc request failed";
      pending.reject(new Error(text));
    } else {
      pending.resolve(message.result);
    }
    return;
  }
  const params = message.params || {};
  switch (message.method) {
    case "winc/initialize":
      state.settings = params.settings || {};
      if (typeof params.locale === "string") state.locale = params.locale;
      state.workspacePath = placePath(params.workspace);
      break;
    case "winc/settingsChanged":
      state.settings = params.settings || {};
      break;
    case "winc/workspaceChanged":
      state.workspacePath = placePath(params);
      break;
    case "winc/action":
      if (params.action === "send-selection" ||
        params.action === "send-reference" ||
        params.action === "send-file") {
        const action = params.action;
        state.queue = state.queue.then(() => run(action)).catch(() => {});
      }
      break;
    case "winc/exit":
      process.exit(0);
      break;
    default:
      break;
  }
}

/** The folder a winc/initialize workspace / winc/workspaceChanged place names. */
function placePath(place) {
  if (!place || typeof place !== "object") return null;
  if (place.remote && typeof place.remote.path === "string") {
    return place.remote.path;
  }
  return typeof place.path === "string" ? place.path : null;
}

// ---------------------------------------------------------------------------
// Selection handling
// ---------------------------------------------------------------------------

function setting(key, fallback) {
  const value = state.settings[key];
  return value === undefined || value === null ? fallback : value;
}

/** Lines of `text` without their line endings. */
function linesOf(text) {
  return text.split("\n").map((line) => line.replace(/\r$/, ""));
}

/**
 * The text between two 1-based positions. Columns count Unicode code points,
 * as Winc reports them.
 */
function sliceText(text, start, end) {
  const lines = linesOf(text);
  const from = Math.min(start.line, end.line);
  const to = Math.max(start.line, end.line);
  const first = start.line <= end.line ? start : end;
  const last = start.line <= end.line ? end : start;
  const parts = [];
  for (let line = from; line <= to; line++) {
    const content = lines[line - 1] ?? "";
    const chars = [...content];
    const a = line === from ? first.column - 1 : 0;
    const b = line === to ? last.column - 1 : chars.length;
    parts.push(chars.slice(a, b).join(""));
  }
  return parts.join("\n");
}

/** Normalize a selection so start <= end; also report its line range. */
function normalize(selection) {
  const { start, end } = selection;
  const ordered =
    start.line < end.line ||
    (start.line === end.line && start.column <= end.column)
      ? { start, end }
      : { start: end, end: start };
  const empty =
    ordered.start.line === ordered.end.line &&
    ordered.start.column === ordered.end.column;
  // A selection ending in column 1 of a line does not include that line.
  let lastLine = ordered.end.line;
  if (!empty && ordered.end.column === 1 && lastLine > ordered.start.line) {
    lastLine -= 1;
  }
  return { ...ordered, empty, firstLine: ordered.start.line, lastLine };
}

/** The path of the document relative to the window folder, with `/`. */
function relativePath(editor) {
  const path =
    editor.path ||
    (editor.remote && editor.remote.path) ||
    null;
  if (!path) return null;
  const normalized = path.replace(/\\/g, "/");
  const root = (state.workspacePath || "").replace(/\\/g, "/").replace(/\/$/, "");
  if (root && normalized.toLowerCase().startsWith(root.toLowerCase() + "/")) {
    return normalized.slice(root.length + 1);
  }
  return normalized;
}

/** `@src/main.rs#L42-L45`, or `src/main.rs:42-45` in the plain format. */
function reference(editor, firstLine, lastLine) {
  const path = relativePath(editor);
  if (!path) return null;
  if (firstLine == null) {
    // Whole-file reference without line numbers, e.g. @.gitlab-ci.yml
    return setting("referenceFormat", "at") === "plain" ? path : `@${path}`;
  }
  const range =
    firstLine === lastLine ? `${firstLine}` : `${firstLine}-${lastLine}`;
  if (setting("referenceFormat", "at") === "plain") {
    return `${path}:${range}`;
  }
  const hashRange =
    firstLine === lastLine ? `L${firstLine}` : `L${firstLine}-L${lastLine}`;
  return `@${path}#${hashRange}`;
}

function fenced(code, language) {
  let longest = 0;
  for (const match of code.matchAll(/`+/g)) {
    longest = Math.max(longest, match[0].length);
  }
  const fence = "`".repeat(Math.max(3, longest + 1));
  const lang = /^[A-Za-z0-9_+-]*$/.test(language || "") ? language : "";
  return `${fence}${lang}\n${code.replace(/\n+$/, "")}\n${fence}`;
}

/** The text to paste for one action, or null after telling the user why not. */
function buildText(action, editor) {
  const text = editor.text || "";
  const lines = linesOf(text);

  if (action === "send-file") {
    // The current file as a path-only reference, no line numbers:
    // @.gitlab-ci.yml followed by a space for the prompt.
    const ref = reference(editor, null, null);
    if (ref === null) {
      notify(t("unsaved"), true);
      return null;
    }
    return ref + " ";
  }

  const selections = (editor.selections || []).map(normalize);
  if (selections.length === 0) {
    notify(t("noCursor"), true);
    return null;
  }

  if (action === "send-reference") {
    const refs = selections.map((sel) =>
      reference(editor, sel.firstLine, sel.lastLine),
    );
    if (refs.some((ref) => ref === null)) {
      notify(t("unsaved"), true);
      return null;
    }
    // A trailing space lets the user keep typing the prompt right away.
    return refs.join(" ") + " ";
  }

  // send-selection: the selected code, or the whole current line when
  // nothing is selected.
  const format = setting("selectionFormat", "raw");
  const blocks = selections.map((sel) => {
    const code = sel.empty
      ? (lines[sel.firstLine - 1] ?? "")
      : sliceText(text, sel.start, sel.end);
    if (format === "fenced") return fenced(code, editor.language);
    if (format === "referenceAndCode") {
      const ref = reference(editor, sel.firstLine, sel.lastLine);
      const body = fenced(code, editor.language);
      return ref ? `${ref}\n${body}` : body;
    }
    return code;
  });
  const joined = blocks.join("\n\n").replace(/\n+$/, "");
  if (!joined.trim()) {
    notify(t("emptySelection"), true);
    return null;
  }
  return joined;
}

// ---------------------------------------------------------------------------
// Terminal choice and paste
// ---------------------------------------------------------------------------

function looksLikePi(terminal) {
  const haystack = `${terminal.process || ""} ${terminal.title || ""}`;
  return /(^|[\s/\\_-])pi([\s._-]|$)/i.test(haystack);
}

async function chooseTerminal(terminals) {
  if (terminals.length === 1) return terminals[0];
  const target = setting("targetTerminal", "active");
  if (target === "pi") {
    const pi = terminals.find(looksLikePi);
    if (pi) return pi;
  }
  if (target !== "pick") {
    const active = terminals.find((terminal) => terminal.active);
    if (active) return active;
  }
  const items = terminals.map((terminal) => ({
    label: terminal.title || "Terminal",
    detail:
      terminal.process && terminal.process !== terminal.title
        ? terminal.process
        : null,
  }));
  const selected = terminals.findIndex((terminal) => terminal.active);
  const reply = await request("winc/showPick", {
    title: t("pickTitle"),
    items,
    selected: selected === -1 ? null : selected,
  });
  if (!reply || typeof reply.index !== "number") return null; // cancelled
  return terminals[reply.index] || null;
}

async function run(action) {
  try {
    const editor = await request("winc/getEditor", {}, "readDocument");
    if (!editor) {
      notify(t("noDocument"), true);
      return;
    }
    const text = buildText(action, editor);
    if (text === null) return;
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > MAX_PASTE_BYTES) {
      notify(t("tooLarge", Math.ceil(bytes / 1024)), true);
      return;
    }
    const reply = await request("winc/listTerminals", {}, "listTerminals");
    const terminals = (reply && reply.terminals) || [];
    if (terminals.length === 0) {
      notify(t("noTerminal"), true);
      return;
    }
    const terminal = await chooseTerminal(terminals);
    if (!terminal) return; // the user cancelled the picker
    const show = setting("showTerminal", true) !== false;
    await request(
      "winc/pasteTerminalText",
      { tab: terminal.tab, text, show },
      "pasteTerminal",
    );
    if (!show) notify(t("sent"));
  } catch (error) {
    const message = String((error && error.message) || error);
    const hint = /权限|permission/i.test(message) ? t("permissionHint") : "";
    notify(t("failed", message, hint), true);
  }
}
