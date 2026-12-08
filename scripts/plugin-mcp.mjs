import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function hasLocalDependencies(baseDir) {
  return (
    fs.existsSync(path.join(baseDir, "node_modules", "@modelcontextprotocol", "sdk", "package.json")) &&
    fs.existsSync(path.join(baseDir, "node_modules", "ws", "package.json"))
  );
}

export function findNpmExecutable(nodeExecPath = process.execPath, existsSyncFn = fs.existsSync) {
  const npmName = process.platform === "win32" ? "npm.cmd" : "npm";
  const siblingNpm = path.join(path.dirname(path.resolve(nodeExecPath)), npmName);
  if (existsSyncFn(siblingNpm)) {
    return { command: siblingNpm, shell: process.platform === "win32" };
  }
  return { command: npmName, shell: process.platform === "win32" };
}

function buildEnvWithNodeDir(nodeExecPath = process.execPath, baseEnv = process.env) {
  const nodeDir = path.dirname(path.resolve(nodeExecPath));
  const env = { ...baseEnv };
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") || "PATH";
  const currentPath = env[pathKey] || "";
  const parts = currentPath.split(path.delimiter).filter(Boolean);
  if (!parts.includes(nodeDir)) {
    env[pathKey] = currentPath ? `${nodeDir}${path.delimiter}${currentPath}` : nodeDir;
  }
  return env;
}

export async function runNpmInstall({ runtimeDir, hasLockfile }) {
  const { command, shell } = findNpmExecutable(process.execPath);
  const args = [
    hasLockfile ? "ci" : "install",
    "--omit=dev",
    "--no-audit",
    "--no-fund",
  ];

  await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: runtimeDir,
      shell,
      env: buildEnvWithNodeDir(process.execPath, process.env),
      // Never inherit stdout: npm output must stay off the MCP JSON-RPC stdout stream
      stdio: ["ignore", "pipe", "pipe"],
    });

    child.stdout?.on("data", (chunk) => process.stderr.write(chunk));
    child.stderr?.on("data", (chunk) => process.stderr.write(chunk));
    child.on("error", (err) => {
      reject(new Error(`Failed to execute ${command} ${args.join(" ")}: ${err.message}`));
    });
    child.on("close", (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            `${command} ${args.join(" ")} exited with ${signal ? `signal ${signal}` : `code ${code}`}`
          )
        );
      }
    });
  });
}

export async function acquireInstallLock(
  lockDir,
  { timeoutMs = 240_000, staleMs = 180_000, pollMs = 250 } = {}
) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      await fsp.mkdir(lockDir);
      return async () => {
        await fsp.rm(lockDir, { recursive: true, force: true }).catch(() => {});
      };
    } catch (err) {
      if (err?.code !== "EEXIST") {
        throw err;
      }
      try {
        const stat = await fsp.stat(lockDir);
        if (Date.now() - stat.mtimeMs > staleMs) {
          await fsp.rm(lockDir, { recursive: true, force: true }).catch(() => {});
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for plugin install lock at ${lockDir}`);
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }
}

async function readTrimmedIfExists(filePath) {
  try {
    return (await fsp.readFile(filePath, "utf8")).trim();
  } catch {
    return "";
  }
}

export async function ensureRuntimeReady({
  pluginRoot = path.resolve(__dirname, ".."),
  dataDir = process.env.GEMINI_BRIDGE_DATA_DIR || process.env.PLUGIN_DATA || pluginRoot,
  installFn = runNpmInstall,
  lockOptions = {},
} = {}) {
  const resolvedRoot = path.resolve(pluginRoot);
  const resolvedDataDir = path.resolve(dataDir);

  if (hasLocalDependencies(resolvedRoot)) {
    return {
      entryPath: path.join(resolvedRoot, "src", "mcp-server.mjs"),
      dataDir: resolvedDataDir,
      bootstrapped: false,
    };
  }

  const pkg = JSON.parse(await fsp.readFile(path.join(resolvedRoot, "package.json"), "utf8"));
  const expectedVersion = String(pkg.version || "0.0.0").trim();
  const runtimeDir = path.join(resolvedDataDir, "runtime");
  const markerFile = path.join(runtimeDir, ".bridge-version");
  const entryPath = path.join(runtimeDir, "src", "mcp-server.mjs");

  const isReady = async () =>
    hasLocalDependencies(runtimeDir) &&
    fs.existsSync(entryPath) &&
    (await readTrimmedIfExists(markerFile)) === expectedVersion;

  if (await isReady()) {
    return { entryPath, dataDir: resolvedDataDir, bootstrapped: false };
  }

  await fsp.mkdir(runtimeDir, { recursive: true });
  const release = await acquireInstallLock(path.join(runtimeDir, ".install.lock"), lockOptions);
  try {
    if (await isReady()) {
      return { entryPath, dataDir: resolvedDataDir, bootstrapped: false };
    }

    console.error(
      `[gemini-web-bridge] Bootstrapping runtime v${expectedVersion} dependencies into ${runtimeDir}...`
    );

    await fsp.rm(markerFile, { force: true });
    const runtimeSrcDir = path.join(runtimeDir, "src");
    await fsp.rm(runtimeSrcDir, { recursive: true, force: true });
    await fsp.cp(path.join(resolvedRoot, "src"), runtimeSrcDir, { recursive: true });
    await fsp.copyFile(path.join(resolvedRoot, "package.json"), path.join(runtimeDir, "package.json"));

    const rootLockfile = path.join(resolvedRoot, "package-lock.json");
    const runtimeLockfile = path.join(runtimeDir, "package-lock.json");
    const hasLockfile = fs.existsSync(rootLockfile);
    if (hasLockfile) {
      await fsp.copyFile(rootLockfile, runtimeLockfile);
    } else {
      await fsp.rm(runtimeLockfile, { force: true });
    }

    await installFn({ runtimeDir, hasLockfile });

    if (!hasLocalDependencies(runtimeDir)) {
      throw new Error(`Runtime dependency verification failed in ${runtimeDir}`);
    }

    // Write marker only after dependencies installed cleanly
    await fsp.writeFile(markerFile, `${expectedVersion}\n`, "utf8");
    console.error(`[gemini-web-bridge] Runtime v${expectedVersion} ready.`);
    return { entryPath, dataDir: resolvedDataDir, bootstrapped: true };
  } finally {
    await release();
  }
}

export async function main() {
  const { entryPath, dataDir } = await ensureRuntimeReady();
  process.env.GEMINI_BRIDGE_DATA_DIR = dataDir;
  await import(pathToFileURL(entryPath).href);
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(__filename);
  }
}

if (isDirectExecution()) {
  main().catch((err) => {
    console.error(`[gemini-web-bridge] Plugin MCP bootstrap failed: ${err?.stack || err?.message || err}`);
    process.exit(1);
  });
}
