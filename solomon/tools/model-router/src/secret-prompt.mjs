// Hidden terminal entry for credentials, and the visible "tap" confirmation the
// operator types to approve a provider or a key.
//
// Both read the controlling terminal directly (/dev/tty, or the Windows
// console through PowerShell), never stdin. A secret therefore cannot arrive
// through a pipe, a chat transcript, an argv, or an environment variable, and
// an agent driving the CLI over stdin cannot answer an approval on Robbie's
// behalf.

import { execFileSync } from "node:child_process";
import { closeSync, openSync, readSync, writeSync } from "node:fs";

function openTerminal() {
  try {
    return openSync("/dev/tty", "r+");
  } catch {
    throw new Error(
      "FAIL_CLOSED: an interactive terminal is required. Run this command yourself in a terminal; secrets and approvals are never accepted from a pipe or from chat.",
    );
  }
}

function stty(fd, args, capture = false) {
  return execFileSync("stty", args, {
    stdio: [fd, capture ? "pipe" : "ignore", "ignore"],
    encoding: capture ? "utf8" : undefined,
  });
}

function readLine(fd) {
  const bytes = [];
  const one = Buffer.alloc(1);
  for (;;) {
    let count;
    try {
      count = readSync(fd, one, 0, 1, null);
    } catch (error) {
      if (error.code === "EAGAIN") continue;
      throw error;
    }
    if (count !== 1) break;
    const byte = one[0];
    if (byte === 0x0a || byte === 0x0d) break;
    if (byte === 0x7f || byte === 0x08) {
      bytes.pop();
      continue;
    }
    bytes.push(byte);
  }
  const text = Buffer.from(bytes).toString("utf8");
  bytes.fill(0);
  return text;
}

function posixPrompt(label, { hidden }) {
  const fd = openTerminal();
  let saved;
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    if (saved) {
      try {
        stty(fd, [saved]);
      } catch {
        // Best effort: the terminal may be gone.
      }
    }
    if (hidden) {
      try {
        writeSync(fd, "\n");
      } catch {
        // Terminal closed.
      }
    }
  };
  const onSignal = (signal) => {
    restore();
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  try {
    if (hidden) {
      saved = String(stty(fd, ["-g"], true)).trim();
      process.on("SIGINT", onSignal);
      process.on("SIGTERM", onSignal);
      process.on("SIGHUP", onSignal);
    }
    writeSync(fd, `${label}: `);
    if (hidden) stty(fd, ["-echo"]);
    return readLine(fd);
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    process.off("SIGHUP", onSignal);
    restore();
    closeSync(fd);
  }
}

const WINDOWS_HIDDEN = [
  "$s = Read-Host -Prompt $env:SMR_PROMPT_LABEL -AsSecureString",
  "$p = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)",
  "try { [Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($p)) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p) }",
].join("; ");
const WINDOWS_VISIBLE = "[Console]::Out.Write((Read-Host -Prompt $env:SMR_PROMPT_LABEL))";

function windowsPrompt(label, { hidden }) {
  const script = hidden ? WINDOWS_HIDDEN : WINDOWS_VISIBLE;
  const args = ["-NoLogo", "-NoProfile", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
  let lastError;
  for (const shell of ["powershell.exe", "pwsh.exe"]) {
    try {
      return execFileSync(shell, args, {
        encoding: "utf8",
        env: { ...process.env, SMR_PROMPT_LABEL: label },
        stdio: ["inherit", "pipe", "inherit"],
      });
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`FAIL_CLOSED: PowerShell is required for console entry (${lastError?.code || "unavailable"}).`);
}

function prompt(label, options) {
  return process.platform === "win32" ? windowsPrompt(label, options) : posixPrompt(label, options);
}

// Returns the secret and a human-safe receipt (length only).
export function promptSecret(label) {
  const value = prompt(label, { hidden: true }).replace(/[\r\n]+$/, "");
  return { value, receipt: `received ${value.length} characters (input hidden)` };
}

export function promptVisible(label) {
  return prompt(label, { hidden: false }).trim();
}

// The operator's tap: they must type the exact word shown. Anything else is a no.
export function confirmTap(question, word) {
  const answer = promptVisible(`${question}\nType ${word} to approve, anything else to cancel`);
  return answer === word;
}

// Non-interactive passphrase source for unattended unlock: an inherited file
// descriptor (for example a pipe from the operator's password manager). Never
// an environment variable or an argv value.
export function readPassphraseFromFd(fdNumber) {
  const fd = Number(fdNumber);
  if (!Number.isInteger(fd) || fd < 3) {
    throw new Error("FAIL_CLOSED: --passphrase-fd must name an inherited descriptor (3 or higher).");
  }
  const chunks = [];
  const buffer = Buffer.alloc(4096);
  for (;;) {
    let count;
    try {
      count = readSync(fd, buffer, 0, buffer.length, null);
    } catch (error) {
      if (error.code === "EAGAIN") continue;
      if (error.code === "EOF") break;
      throw error;
    }
    if (!count) break;
    chunks.push(Buffer.from(buffer.subarray(0, count)));
    if (buffer.subarray(0, count).includes(0x0a)) break;
  }
  buffer.fill(0);
  return Buffer.concat(chunks).toString("utf8").split(/\r?\n/)[0];
}

// A value that is exactly two copies of the same string is almost always a
// double paste. Ask before storing it.
export function looksDoublePasted(value) {
  if (value.length < 16 || value.length % 2) return false;
  const half = value.length / 2;
  return value.slice(0, half) === value.slice(half);
}
