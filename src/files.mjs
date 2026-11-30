import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { MAX_ATTACHMENT_BYTES, MAX_INLINE_BYTES } from "./config.mjs";

// tabKey -> Map<cacheKey, sha256Prefix16>
const sessionHashes = new Map();

const SENSITIVE_NAME_PATTERNS = [
  /^\.env(\..+)?$/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /^id_rsa/i,
  /^id_ed25519/i,
  /^\.npmrc$/i,
  /^\.netrc$/i,
  /secret/i,
  /credential/i,
];

const SENSITIVE_PATH_PATTERNS = [
  /(^|\/)\.ssh(\/|$)/i,
  /(^|\/)\.aws(\/|$)/i,
  /(^|\/)\.kube(\/|$)/i,
  /(^|\/)\.gnupg(\/|$)/i,
  /(^|\/)\.docker\/config\.json$/i,
];

const MIME_MAP = {
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".log": "text/plain",
  ".ips": "text/plain",
  ".json": "application/json",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".ts": "text/typescript",
  ".py": "text/x-python",
  ".c": "text/x-c",
  ".h": "text/x-c",
  ".cpp": "text/x-c++",
  ".hpp": "text/x-c++",
  ".m": "text/x-objective-c",
  ".mm": "text/x-objective-c",
  ".metal": "text/plain",
  ".sh": "text/x-shellscript",
  ".tsv": "text/tab-separated-values",
  ".csv": "text/csv",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export function expandHome(filePath) {
  if (filePath === "~") return os.homedir();
  if (filePath.startsWith("~/")) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

export function isSensitiveFile(filePath) {
  const normalized = String(filePath || "").replace(/\\/g, "/");
  const base = path.basename(normalized);
  if (SENSITIVE_NAME_PATTERNS.some((re) => re.test(base))) return true;
  return SENSITIVE_PATH_PATTERNS.some((re) => re.test(normalized));
}

export function parseFileSpec(spec) {
  const trimmed = String(spec || "").trim();
  const match = trimmed.match(/^(.*):(\d+)-(\d+)$/);
  if (match) {
    return {
      rawPath: match[1],
      startLine: Number.parseInt(match[2], 10),
      endLine: Number.parseInt(match[3], 10),
    };
  }
  return { rawPath: trimmed, startLine: null, endLine: null };
}

function getTabCache(tabKey) {
  const key = String(tabKey || "default");
  let map = sessionHashes.get(key);
  if (!map) {
    map = new Map();
    sessionHashes.set(key, map);
  }
  return map;
}

export function resetFileCache(tabKey) {
  if (tabKey === undefined || tabKey === null || tabKey === "") {
    const count = sessionHashes.size;
    sessionHashes.clear();
    return count;
  }
  return sessionHashes.delete(String(tabKey)) ? 1 : 0;
}

export function commitFileCache(tabKey, pendingCommits = []) {
  if (!pendingCommits.length) return;
  const cache = getTabCache(tabKey);
  for (const [cacheKey, digest] of pendingCommits) {
    cache.set(cacheKey, digest);
  }
}

export async function readInlineFiles(specs = [], tabKey = "default") {
  const cache = getTabCache(tabKey);
  const blocks = [];
  const summaries = [];
  const pendingCommits = [];

  for (const spec of specs) {
    const { rawPath, startLine, endLine } = parseFileSpec(spec);
    const resolved = path.resolve(expandHome(rawPath));

    if (isSensitiveFile(resolved)) {
      blocks.push(`=== BLOCKED SENSITIVE FILE: ${spec} ===`);
      summaries.push(`${path.basename(resolved)} (blocked: sensitive)`);
      continue;
    }

    let realPath;
    let stat;
    try {
      realPath = await fs.realpath(resolved);
      if (isSensitiveFile(realPath)) {
        blocks.push(`=== BLOCKED SENSITIVE FILE (symlink target): ${spec} ===`);
        summaries.push(`${path.basename(resolved)} (blocked: sensitive)`);
        continue;
      }
      stat = await fs.stat(realPath);
    } catch {
      blocks.push(`=== FILE MISSING: ${spec} ===`);
      summaries.push(`${spec} (missing)`);
      continue;
    }

    if (!stat.isFile()) {
      blocks.push(`=== NOT A FILE: ${spec} ===`);
      summaries.push(`${spec} (not a file)`);
      continue;
    }

    if (stat.size > MAX_INLINE_BYTES && (startLine === null || endLine === null)) {
      blocks.push(
        `=== FILE TOO LARGE (${stat.size} bytes > ${Math.round(MAX_INLINE_BYTES / (1024 * 1024))}MB): ${spec}. Use line slicing (:start-end) or attach_files. ===`
      );
      summaries.push(`${path.basename(resolved)} (too large)`);
      continue;
    }

    let header;
    let body;
    let cacheKey;

    if (startLine !== null && endLine !== null) {
      const s = Math.max(1, startLine);
      const e = Math.max(s, endLine);
      const numbered = [];
      let totalChars = 0;

      if (stat.size > MAX_INLINE_BYTES) {
        const fsSync = await import("node:fs");
        const readline = await import("node:readline");
        const rl = readline.createInterface({
          input: fsSync.createReadStream(realPath, { encoding: "utf8" }),
          crlfDelay: Infinity,
        });
        let lineNo = 0;
        for await (const line of rl) {
          lineNo += 1;
          if (lineNo < s) continue;
          if (lineNo > e) {
            rl.close();
            break;
          }
          const formatted = `${lineNo}: ${line}`;
          totalChars += formatted.length + 1;
          if (totalChars > MAX_INLINE_BYTES) {
            rl.close();
            throw new Error(`Requested line slice exceeds 2MB inline limit: ${spec}`);
          }
          numbered.push(formatted);
        }
        const actualEnd = Math.min(e, lineNo);
        header = `=== FILE SLICE: ${path.basename(resolved)} (${resolved}:${s}-${actualEnd}) ===`;
        cacheKey = `${realPath}:${s}-${actualEnd}`;
      } else {
        const content = await fs.readFile(realPath, "utf8");
        const lines = content.split(/\r?\n/);
        const clampedEnd = Math.min(lines.length, e);
        for (let i = s; i <= clampedEnd; i += 1) {
          numbered.push(`${i}: ${lines[i - 1]}`);
        }
        header = `=== FILE SLICE: ${path.basename(resolved)} (${resolved}:${s}-${clampedEnd}) ===`;
        cacheKey = `${realPath}:${s}-${clampedEnd}`;
      }
      body = numbered.join("\n");
    } else {
      const content = await fs.readFile(realPath, "utf8");
      header = `=== FILE FULL: ${path.basename(resolved)} (${resolved}) ===`;
      body = content;
      cacheKey = realPath;
    }

    const digest = crypto.createHash("sha256").update(body, "utf8").digest("hex").slice(0, 16);
    if (cache.get(cacheKey) === digest) {
      blocks.push(`[FILE UNCHANGED: ${cacheKey}]`);
      summaries.push(`${path.basename(resolved)} (cached)`);
      continue;
    }

    pendingCommits.push([cacheKey, digest]);
    blocks.push(`${header}\n\`\`\`\n${body}\n\`\`\``);
    summaries.push(`${path.basename(resolved)} (${body.length} chars)`);
  }

  return { blocks, summaries, pendingCommits };
}

export async function readAttachFiles(filePaths = []) {
  const attachments = [];
  const summaries = [];

  for (const raw of filePaths) {
    const resolved = path.resolve(expandHome(String(raw || "").trim()));

    if (isSensitiveFile(resolved)) {
      throw new Error(`Refusing to attach sensitive file: ${path.basename(resolved)}`);
    }

    const realPath = await fs.realpath(resolved);
    if (isSensitiveFile(realPath)) {
      throw new Error(`Refusing to attach sensitive symlink target: ${path.basename(resolved)}`);
    }

    const stat = await fs.stat(realPath);
    if (!stat.isFile()) {
      throw new Error(`Attachment path is not a file: ${resolved}`);
    }
    if (stat.size > MAX_ATTACHMENT_BYTES) {
      throw new Error(
        `Attachment exceeds ${Math.round(MAX_ATTACHMENT_BYTES / (1024 * 1024))} MB limit: ${path.basename(resolved)} (${stat.size} bytes)`
      );
    }

    const buf = await fs.readFile(realPath);
    const ext = path.extname(resolved).toLowerCase();
    const mimeType = MIME_MAP[ext] || "application/octet-stream";
    const name = path.basename(resolved);

    attachments.push({
      name,
      mimeType,
      base64: buf.toString("base64"),
      size: stat.size,
    });
    summaries.push(`${name} (${stat.size} bytes)`);
  }

  return { attachments, summaries };
}
