import fs from "node:fs/promises";
import path from "node:path";
import { TRANSCRIPTS_DIR } from "./config.mjs";

function safeName(sessionName) {
  const cleaned = String(sessionName || "default")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || "default";
}

function formatTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export async function appendTranscript({
  sessionName = "default",
  tabTitle = "",
  tabUrl = "",
  message = "",
  inlineSummaries = [],
  attachSummaries = [],
  replyMarkdown = "",
}) {
  await fs.mkdir(TRANSCRIPTS_DIR, { recursive: true });
  const filePath = path.join(TRANSCRIPTS_DIR, `${safeName(sessionName)}.md`);
  const ts = formatTimestamp();

  const entry = [
    "",
    "---",
    "",
    `## [${ts}] Antigravity -> Gemini Web`,
    `- **Tab**: ${tabTitle || "(untitled)"} (${tabUrl || "unknown"})`,
    `- **Inline Files**: ${inlineSummaries.length ? inlineSummaries.join(", ") : "None"}`,
    `- **Attachments**: ${attachSummaries.length ? attachSummaries.join(", ") : "None"}`,
    "",
    message,
    "",
    `## [${ts}] Gemini Web -> Antigravity`,
    "",
    replyMarkdown || "(empty reply)",
    "",
  ].join("\n");

  await fs.appendFile(filePath, entry, "utf8");
  return filePath;
}
