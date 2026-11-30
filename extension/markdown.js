(function (root) {
  function getTag(node) {
    return node && node.tagName ? String(node.tagName).toLowerCase() : "";
  }

  function isElement(node) {
    return node && node.nodeType === 1;
  }

  function isText(node) {
    return node && node.nodeType === 3;
  }

  function collectText(node) {
    if (!node) return "";
    if (isText(node)) return node.nodeValue || "";
    if (!isElement(node)) return "";
    const children = Array.from(node.childNodes || []);
    return children.map(collectText).join("");
  }

  function detectCodeLang(preNode, codeNode) {
    const target = codeNode || preNode;
    if (target && target.className) {
      const m = String(target.className).match(/language-([a-zA-Z0-9_+-]+)/);
      if (m) return m[1];
    }
    if (preNode && preNode.previousElementSibling) {
      const headerText = collectText(preNode.previousElementSibling).trim();
      if (headerText && headerText.length < 30 && !/\s/.test(headerText)) {
        return headerText;
      }
    }
    // Check Gemini code-block header if present
    if (preNode && preNode.parentElement) {
      const parent = preNode.parentElement;
      const cls = String(parent.className || "");
      if (cls.includes("code-block") || getTag(parent) === "code-block") {
        const header = parent.querySelector && parent.querySelector(".code-block-decoration, .header, span");
        if (header) {
          const lang = collectText(header).trim().toLowerCase();
          if (lang && lang.length < 24 && !/\s/.test(lang)) return lang;
        }
      }
    }
    return "";
  }

  function convertTable(tableNode) {
    const rows = [];
    const trs = tableNode.querySelectorAll
      ? Array.from(tableNode.querySelectorAll("tr"))
      : [];
    for (const tr of trs) {
      const cells = Array.from(tr.children || []).filter((c) => {
        const t = getTag(c);
        return t === "th" || t === "td";
      });
      if (cells.length > 0) {
        rows.push(
          cells.map((cell) =>
            convertChildren(cell, { inTable: true }).replace(/\|/g, "\\|").replace(/\n+/g, " ").trim()
          )
        );
      }
    }
    if (rows.length === 0) return "";
    const colCount = Math.max(...rows.map((r) => r.length));
    const padRow = (r) => {
      const copy = r.slice();
      while (copy.length < colCount) copy.push("");
      return `| ${copy.join(" | ")} |`;
    };
    const header = padRow(rows[0]);
    const sep = `| ${Array(colCount).fill("---").join(" | ")} |`;
    const body = rows.slice(1).map(padRow);
    return `\n\n${[header, sep, ...body].join("\n")}\n\n`;
  }

  function convertList(listNode, ordered, depth) {
    const items = Array.from(listNode.children || []).filter((c) => getTag(c) === "li");
    const lines = [];
    const indent = "  ".repeat(depth);
    items.forEach((li, idx) => {
      const prefix = ordered ? `${idx + 1}. ` : "- ";
      const content = convertChildren(li, { listDepth: depth + 1 })
        .replace(/^\n+|\n+$/g, "")
        .replace(/\n{2,}/g, "\n" + indent + "  ");
      lines.push(`${indent}${prefix}${content}`);
    });
    const block = lines.join("\n");
    return depth === 0 ? `\n\n${block}\n\n` : `\n${block}`;
  }

  function convertNode(node, ctx = {}) {
    if (!node) return "";
    if (isText(node)) {
      return node.nodeValue || "";
    }
    if (!isElement(node)) return "";

    const tag = getTag(node);

    // Skip hidden/decorative copy buttons or SVG icons inside code blocks
    if (tag === "button" || tag === "svg" || tag === "mat-icon") {
      return "";
    }

    if (tag === "br") return "\n";
    if (tag === "hr") return "\n\n---\n\n";

    if (/^h[1-6]$/.test(tag)) {
      const level = Number.parseInt(tag[1], 10);
      const text = convertChildren(node, ctx).trim();
      return text ? `\n\n${"#".repeat(level)} ${text}\n\n` : "";
    }

    if (tag === "pre") {
      const codeNode = node.querySelector ? node.querySelector("code") : null;
      const lang = detectCodeLang(node, codeNode);
      const raw = collectText(codeNode || node).replace(/\n$/, "");
      return `\n\n\`\`\`${lang}\n${raw}\n\`\`\`\n\n`;
    }

    if (tag === "code") {
      const text = collectText(node);
      if (text.includes("`")) {
        return `\`\` ${text} \`\``;
      }
      return `\`${text}\``;
    }

    if (tag === "strong" || tag === "b") {
      const inner = convertChildren(node, ctx).trim();
      return inner ? `**${inner}**` : "";
    }

    if (tag === "em" || tag === "i") {
      const inner = convertChildren(node, ctx).trim();
      return inner ? `*${inner}*` : "";
    }

    if (tag === "del" || tag === "s") {
      const inner = convertChildren(node, ctx).trim();
      return inner ? `~~${inner}~~` : "";
    }

    if (tag === "a") {
      const href = node.getAttribute ? node.getAttribute("href") || "" : "";
      const inner = convertChildren(node, ctx).trim() || href;
      return href ? `[${inner}](${href})` : inner;
    }

    if (tag === "blockquote") {
      const inner = convertChildren(node, ctx).trim();
      if (!inner) return "";
      const quoted = inner
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
      return `\n\n${quoted}\n\n`;
    }

    if (tag === "ul") {
      return convertList(node, false, ctx.listDepth || 0);
    }

    if (tag === "ol") {
      return convertList(node, true, ctx.listDepth || 0);
    }

    if (tag === "table") {
      return convertTable(node);
    }

    if (tag === "p") {
      const inner = convertChildren(node, ctx).trim();
      return inner ? `\n\n${inner}\n\n` : "";
    }

    if (tag === "div" || tag === "section" || tag === "article") {
      // Skip Gemini's code-block header bar if it only contains language label / copy button
      const cls = String(node.className || "");
      if (cls.includes("code-block-decoration")) return "";
      return convertChildren(node, ctx);
    }

    return convertChildren(node, ctx);
  }

  function convertChildren(node, ctx = {}) {
    const children = Array.from(node.childNodes || []);
    return children.map((c) => convertNode(c, ctx)).join("");
  }

  function domToMarkdown(rootNode) {
    if (!rootNode) return "";
    const raw = convertNode(rootNode, { listDepth: 0 });
    return raw.replace(/\n{3,}/g, "\n\n").trim();
  }

  root.GeminiMarkdown = { domToMarkdown };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { domToMarkdown };
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
