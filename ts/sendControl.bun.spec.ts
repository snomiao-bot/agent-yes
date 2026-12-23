import { spawnSync } from "node:child_process";
import { constants, closeSync, openSync, readSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendGlobalPid } from "./globalPidIndex.ts";
import {
  controlCodeFromName,
  isNavigationCode,
  isSubmitCode,
  runSubcommand,
} from "./subcommands.ts";

test("native queued send stays Enter; immediate Alt+M and Ctrl+X Ctrl+S require an explicit code", () => {
  expect(controlCodeFromName("enter")).toBe("\r");
  for (const alias of ["alt-m", "alt+m"]) {
    expect(controlCodeFromName(alias)).toBe("\x1bm");
    expect(isSubmitCode(controlCodeFromName(alias))).toBe(true);
  }
  for (const alias of ["ctrl-x-ctrl-s", "ctrl+x+ctrl+s", "ctrl-x ctrl-s", "ctrl+x ctrl+s"]) {
    expect(controlCodeFromName(alias)).toBe("\x18\x13");
    expect(isSubmitCode(controlCodeFromName(alias))).toBe(true);
  }
  expect(controlCodeFromName("ctrl-x")).toBe("\x18");
  expect(controlCodeFromName("ctrl-s")).toBe("\x13");
  for (const code of ["esc", "ctrl-c", "ctrl-x", "ctrl-s", "tab", "none"])
    expect(isSubmitCode(controlCodeFromName(code))).toBe(false);
});

test("navigation codes are cursor keys, not a submit", () => {
  const nav = ["up", "down", "left", "right", "home", "end", "pgup", "pgdn", "pageup", "pagedown"];
  for (const name of nav) {
    expect(isNavigationCode(name)).toBe(true);
    expect(isNavigationCode(name.toUpperCase())).toBe(true);
    expect(isSubmitCode(controlCodeFromName(name))).toBe(false);
    expect(controlCodeFromName(name).length).toBeGreaterThan(0);
  }
  expect(controlCodeFromName("down")).toBe("\x1b[B");
  expect(controlCodeFromName("pgup")).toBe("\x1b[5~");
  expect(controlCodeFromName("pgdn")).toBe("\x1b[6~");
  for (const name of ["enter", "cr", "alt-m", "esc", "ctrl-c", "tab", "none", ""])
    expect(isNavigationCode(name)).toBe(false);
});

async function runSend(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    const code = await runSubcommand(["bun", "cli.ts", "send", ...args]);
    return { code: code ?? 1, stdout: stdout.join(""), stderr: stderr.join("") };
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
}

describe.serial("ay send empty body with a navigation key", () => {
  let home: string;
  let savedHome: string | undefined;
  let savedPid: string | undefined;

  beforeEach(async () => {
    home = await mkdtemp(path.join(tmpdir(), "ay-send-nav-"));
    savedHome = process.env.AGENT_YES_HOME;
    savedPid = process.env.AGENT_YES_PID;
    process.env.AGENT_YES_HOME = home;
    delete process.env.AGENT_YES_PID;
  });

  afterEach(async () => {
    if (savedHome === undefined) delete process.env.AGENT_YES_HOME;
    else process.env.AGENT_YES_HOME = savedHome;
    if (savedPid === undefined) delete process.env.AGENT_YES_PID;
    else process.env.AGENT_YES_PID = savedPid;
    await rm(home, { recursive: true, force: true });
  });

  test("enter, no key, and non-navigation codes are still refused", async () => {
    for (const args of [
      ["1111", ""],
      ["1111", "", "--code=enter"],
      ["1111", "", "--code=none"],
      ["1111", "", "--code=ctrl-c"],
      ["1111", "", "--code=esc"],
      ["1111", "", "--code=tab"],
      ["1111", "   "],
    ]) {
      const got = await runSend(args);
      expect(got.code).toBe(1);
      expect(got.stderr).toMatch(/refusing to send an empty message/);
      expect(got.stderr).not.toMatch(/no agent matched/);
    }
  });

  test("a missing target reaches resolve instead of the empty-message error", async () => {
    for (const code of ["down", "Down", "up", "left", "right", "home", "end", "pgup", "pgdn"]) {
      const got = await runSend(["999999", "", `--code=${code}`]);
      expect(got.code).toBe(1);
      expect(got.stderr).toMatch(/no agent matched "999999"/);
      expect(got.stderr).not.toMatch(/empty message/);
    }
    const blank = await runSend(["999999", "   ", "--code=pageup"]);
    expect(blank.stderr).toMatch(/no agent matched "999999"/);
    expect(blank.stderr).not.toMatch(/empty message/);
  });

  test("a remote target points at ay key and does not send", async () => {
    const got = await runSend(["fixture@127.0.0.1:9:menu", "", "--code=down"]);
    expect(got.code).toBe(1);
    expect(got.stderr).toMatch(/remote target cannot accept/);
    expect(got.stderr).toMatch(/ay key menu down/);
    expect(got.stderr).not.toMatch(/refusing to send an empty message/);
    expect(got.stdout).toBe("");
  });

  test("help documents empty navigation keys", async () => {
    const got = await runSend(["--help"]);
    expect(got.code).toBe(0);
    expect(got.stdout).toContain("pgup");
    expect(got.stdout).toContain("pgdn");
    expect(got.stdout).toMatch(/empty message/);
    expect(got.stdout).toContain("ay key");
  });

  test("writes only the key sequence", async () => {
    if (process.platform === "win32") return;
    const fifo = path.join(home, "menu.fifo");
    if (spawnSync("mkfifo", [fifo]).status !== 0) return;
    const fd = openSync(fifo, constants.O_RDWR | constants.O_NONBLOCK);
    await appendGlobalPid({
      pid: 1111,
      cli: "claude",
      prompt: "pick an option",
      cwd: home,
      log_file: null,
      fifo_file: fifo,
      status: "active",
      exit_code: null,
      exit_reason: null,
      started_at: Date.now(),
    });
    const readFifo = () => {
      const buf = Buffer.alloc(256);
      try {
        const n = readSync(fd, buf, 0, buf.length, null);
        return buf.subarray(0, n).toString();
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EAGAIN") return "";
        throw e;
      }
    };
    try {
      const down = await runSend(["1111", "", "--code=down", "--force"]);
      expect(down.code).toBe(0);
      expect(down.stdout).toMatch(/sent to pid 1111 \(claude\): down/);
      expect(down.stdout).not.toMatch(/ay-msg/);
      expect(readFifo()).toBe("\x1b[B");
    } finally {
      closeSync(fd);
    }
  });
});
