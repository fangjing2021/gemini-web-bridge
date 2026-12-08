import assert from "node:assert/strict";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { BRIDGE_VERSION, UI_DEFAULTS, parseBool, parseIntClamp, resolveDataDir } from "../src/config.mjs";
import { commitFileCache, isSensitiveFile, readInlineFiles, resetFileCache } from "../src/files.mjs";
import { acquireInstallLock, ensureRuntimeReady, findNpmExecutable } from "../scripts/plugin-mcp.mjs";

const mdCode = await fs.readFile(new URL("../extension/markdown.js", import.meta.url), "utf8");
vm.runInThisContext(mdCode);
const { domToMarkdown } = globalThis.GeminiMarkdown;

async function testFiles() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "gwb-test-"));
  try {
    const sampleFile = path.join(tmpDir, "sample.txt");
    await fs.writeFile(sampleFile, "line1\nline2\nline3\nline4\n", "utf8");

    const envFile = path.join(tmpDir, ".env");
    await fs.writeFile(envFile, "SECRET=123\n", "utf8");

    const symlinkToEnv = path.join(tmpDir, "innocent.txt");
    await fs.symlink(envFile, symlinkToEnv);

    const bigFile = path.join(tmpDir, "big.log");
    await fs.writeFile(bigFile, Buffer.alloc(2 * 1024 * 1024 + 10, "a"));

    resetFileCache("test-tab");

    // 1. Line slice (before commit: should NOT cache yet)
    const r1 = await readInlineFiles([`${sampleFile}:2-3`], "test-tab");
    assert.equal(r1.blocks.length, 1);
    assert.match(r1.blocks[0], /2: line2\n3: line3/);
    assert.equal(r1.pendingCommits.length, 1);

    const r1b = await readInlineFiles([`${sampleFile}:2-3`], "test-tab");
    assert.match(r1b.blocks[0], /2: line2\n3: line3/);

    // 2. Commit cache -> same tab deduplicates
    commitFileCache("test-tab", r1b.pendingCommits);
    const r2 = await readInlineFiles([`${sampleFile}:2-3`], "test-tab");
    assert.match(r2.blocks[0], /^\[FILE UNCHANGED:/);

    // 3. Different tab is not deduplicated
    const r3 = await readInlineFiles([`${sampleFile}:2-3`], "other-tab");
    assert.match(r3.blocks[0], /2: line2/);

    // 4. Sensitive file & symlink blocked
    const r4 = await readInlineFiles([envFile, symlinkToEnv], "test-tab");
    assert.match(r4.blocks[0], /BLOCKED SENSITIVE FILE/);
    assert.match(r4.blocks[1], /BLOCKED SENSITIVE FILE/);

    assert.equal(isSensitiveFile("/Users/test/.ssh/config"), true);
    assert.equal(isSensitiveFile("/Users/test/.aws/credentials"), true);

    // 5. >2MB full inline file blocked, but >2MB line slice succeeds
    const r5 = await readInlineFiles([bigFile], "test-tab");
    assert.match(r5.blocks[0], /FILE TOO LARGE/);

    const bigLinesFile = path.join(tmpDir, "big_lines.log");
    await fs.writeFile(bigLinesFile, ("0123456789".repeat(10) + "\n").repeat(22000), "utf8");
    const r6 = await readInlineFiles([`${bigLinesFile}:5-6`], "test-tab");
    assert.match(r6.blocks[0], /5: 0123456789/);
    assert.match(r6.blocks[0], /6: 0123456789/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

function makeText(value) {
  return { nodeType: 3, nodeValue: value };
}

function makeEl(tag, children = [], attrs = {}, className = "") {
  const el = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    className,
    childNodes: children,
    children: children.filter((c) => c.nodeType === 1),
    getAttribute: (k) => attrs[k] || null,
    querySelector: (sel) => {
      if (sel === "code") return el.children.find((c) => c.tagName === "CODE") || null;
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel === "tr") {
        const out = [];
        const walk = (n) => {
          for (const c of n.children || []) {
            if (c.tagName === "TR") out.push(c);
            else walk(c);
          }
        };
        walk(el);
        return out;
      }
      return [];
    },
  };
  return el;
}

function testMarkdown() {
  const doc = makeEl("div", [
    makeEl("h2", [makeText("标题")]),
    makeEl("ul", [
      makeEl("li", [makeText("第一项 "), makeEl("strong", [makeText("加粗")])]),
      makeEl("li", [makeText("第二项 "), makeEl("code", [makeText("inline()")])]),
    ]),
    makeEl("pre", [
      makeEl("code", [makeText("const x = 1;\n")], {}, "language-js"),
    ]),
    makeEl("table", [
      makeEl("thead", [
        makeEl("tr", [makeEl("th", [makeText("Col A")]), makeEl("th", [makeText("Col B")])]),
      ]),
      makeEl("tbody", [
        makeEl("tr", [makeEl("td", [makeText("1")]), makeEl("td", [makeText("2")])]),
      ]),
    ]),
  ]);

  const md = domToMarkdown(doc);
  assert.match(md, /## 标题/);
  assert.match(md, /- 第一项 \*\*加粗\*\*/);
  assert.match(md, /- 第二项 `inline\(\)`/);
  assert.match(md, /```js\nconst x = 1;\n```/);
  assert.match(md, /\| Col A \| Col B \|/);
  assert.match(md, /\| --- \| --- \|/);
  assert.match(md, /\| 1 \| 2 \|/);
}

function testConfig() {
  assert.equal(BRIDGE_VERSION, "1.0.8");
  assert.equal(parseBool("1", false), true);
  assert.equal(parseBool("false", true), false);
  assert.equal(parseBool("", true), true);
  assert.equal(parseIntClamp("999999", 1000, 100, 5000), 5000);
  assert.equal(parseIntClamp("bad", 1000, 100, 5000), 1000);
  assert.equal(UI_DEFAULTS.chatMode, "task");
  assert.equal(UI_DEFAULTS.model, "neon");
  assert.equal(UI_DEFAULTS.thinkingLevel, "high");
  assert.equal(UI_DEFAULTS.strictUiConfig, true);

  assert.equal(resolveDataDir({}, "/tmp/fallback-root"), path.resolve("/tmp/fallback-root"));
  assert.equal(resolveDataDir({ PLUGIN_DATA: "/tmp/plugin-data" }, "/tmp/fallback-root"), path.resolve("/tmp/plugin-data"));
  assert.equal(
    resolveDataDir(
      { GEMINI_BRIDGE_DATA_DIR: "/tmp/custom-data", PLUGIN_DATA: "/tmp/plugin-data" },
      "/tmp/fallback-root"
    ),
    path.resolve("/tmp/custom-data")
  );
}

async function testPluginBootstrap() {
  const npmName = process.platform === "win32" ? "npm.cmd" : "npm";
  const foundSibling = findNpmExecutable("/custom/bin/node", (p) => p === path.join(path.resolve("/custom/bin"), npmName));
  assert.equal(foundSibling.command, path.join(path.resolve("/custom/bin"), npmName));

  const fallbackNpm = findNpmExecutable("/custom/bin/node", () => false);
  assert.equal(fallbackNpm.command, npmName);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "gwb-plugin-test-"));
  try {
    const pluginRoot = path.join(tmpDir, "plugin-root");
    const dataDir = path.join(tmpDir, "plugin-data");
    await fs.mkdir(path.join(pluginRoot, "src"), { recursive: true });
    await fs.writeFile(path.join(pluginRoot, "src", "mcp-server.mjs"), "// mock mcp\n", "utf8");
    await fs.writeFile(path.join(pluginRoot, "package.json"), JSON.stringify({ name: "gemini-web-bridge", version: "1.0.8" }), "utf8");
    await fs.writeFile(path.join(pluginRoot, "package-lock.json"), "{}\n", "utf8");

    // Pre-plant obsolete file in runtime/src to verify clean src sync
    const runtimeDir = path.join(dataDir, "runtime");
    await fs.mkdir(path.join(runtimeDir, "src"), { recursive: true });
    await fs.writeFile(path.join(runtimeDir, "src", "obsolete.mjs"), "// old\n", "utf8");

    // 1. Failed install must NOT leave .bridge-version marker
    await assert.rejects(
      ensureRuntimeReady({
        pluginRoot,
        dataDir,
        installFn: async () => {
          throw new Error("network down");
        },
        lockOptions: { pollMs: 20 },
      }),
      /network down/
    );
    assert.equal(fsSync.existsSync(path.join(runtimeDir, ".bridge-version")), false);

    // 2. Concurrent bootstrap runs installFn only once via double-check locking
    let installCalls = 0;
    const mockInstall = async ({ runtimeDir: targetDir, hasLockfile }) => {
      installCalls += 1;
      assert.equal(hasLockfile, true);
      await new Promise((r) => setTimeout(r, 80));
      await fs.mkdir(path.join(targetDir, "node_modules", "@modelcontextprotocol", "sdk"), { recursive: true });
      await fs.mkdir(path.join(targetDir, "node_modules", "ws"), { recursive: true });
      await fs.writeFile(path.join(targetDir, "node_modules", "@modelcontextprotocol", "sdk", "package.json"), "{}", "utf8");
      await fs.writeFile(path.join(targetDir, "node_modules", "ws", "package.json"), "{}", "utf8");
    };

    const [resA, resB] = await Promise.all([
      ensureRuntimeReady({ pluginRoot, dataDir, installFn: mockInstall, lockOptions: { pollMs: 20 } }),
      ensureRuntimeReady({ pluginRoot, dataDir, installFn: mockInstall, lockOptions: { pollMs: 20 } }),
    ]);

    assert.equal(installCalls, 1);
    assert.equal(resA.entryPath, path.join(runtimeDir, "src", "mcp-server.mjs"));
    assert.equal(resB.entryPath, resA.entryPath);
    assert.equal(fsSync.existsSync(path.join(runtimeDir, "src", "obsolete.mjs")), false);
    assert.equal((await fs.readFile(path.join(runtimeDir, ".bridge-version"), "utf8")).trim(), "1.0.8");

    // 3. Subsequent call hits cache without running installFn
    const resC = await ensureRuntimeReady({ pluginRoot, dataDir, installFn: mockInstall, lockOptions: { pollMs: 20 } });
    assert.equal(installCalls, 1);
    assert.equal(resC.bootstrapped, false);

    // 4. Stale lock recovery
    const staleLockDir = path.join(runtimeDir, ".stale.lock");
    await fs.mkdir(staleLockDir);
    const oldTime = new Date(Date.now() - 10_000);
    await fs.utimes(staleLockDir, oldTime, oldTime);
    const releaseStale = await acquireInstallLock(staleLockDir, { staleMs: 1_000, pollMs: 20, timeoutMs: 2_000 });
    await releaseStale();
    assert.equal(fsSync.existsSync(staleLockDir), false);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

await testFiles();
testMarkdown();
testConfig();
await testPluginBootstrap();
console.log("ALL_UNIT_TESTS_PASSED");
