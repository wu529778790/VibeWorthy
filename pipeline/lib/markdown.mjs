// 极简 Markdown → HTML（零依赖，与项目其余部分一致：不引入 node_modules）。
// 只支持文章真正用到的语法：front matter、ATX 标题、段落、无序/有序列表、引用、表格、
// 围栏代码、分隔线；行内支持 **粗** / *斜* / `行内码` / [链接](url)。
// 先做 HTML 转义再做行内替换——正文里的 < > & 永远不会变成真标签，生成的标签只来自本文件。

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// 行内语法：转义后按「先码、再粗、再斜、最后链接」的顺序替换
function inline(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    // 只放行 http(s) / 站内绝对路径 / mailto，其余当纯文本（避免 javascript: 之类被写进正文）
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, text, url) =>
      /^(https?:\/\/|\/|mailto:)/i.test(url) ? `<a href="${url}">${text}</a>` : text);
}

// front matter：文件开头 --- 包住的 key: value（值里的引号可选）
export function parseFrontMatter(raw) {
  const text = String(raw).replace(/\r\n/g, "\n");
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (!kv) continue;
    meta[kv[1].toLowerCase()] = kv[2].trim().replace(/^["']|["']$/g, "");
  }
  return { meta, body: text.slice(m[0].length) };
}

const isTableSep = (line) => /^\s*\|[\s:|-]+\|\s*$/.test(line ?? "");
const listItem = (line) => {
  const ul = line.match(/^\s*[-*+]\s+(.*)$/);
  if (ul) return { type: "ul", text: ul[1] };
  const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
  if (ol) return { type: "ol", text: ol[1] };
  return null;
};

export function renderMarkdown(md) {
  const lines = String(md).replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }

    // 围栏代码
    if (/^\s*```/.test(line)) {
      const lang = line.replace(/^\s*```/, "").trim();
      const buf = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) { buf.push(lines[i]); i += 1; }
      i += 1; // 跳过收尾的 ```
      out.push(`<pre><code${lang ? ` class="lang-${esc(lang)}"` : ""}>${esc(buf.join("\n"))}</code></pre>`);
      continue;
    }

    // 分隔线
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { out.push("<hr>"); i += 1; continue; }

    // 标题：正文里 # 与 ## 都当 h2（页面 h1 由 front matter 的 title 提供，避免层级跳跃）
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const lv = Math.max(2, Math.min(h[1].length, 6));
      out.push(`<h${lv}>${inline(h[2])}</h${lv}>`);
      i += 1;
      continue;
    }

    // 引用（连续的 > 行合成一块）
    if (/^\s*>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^\s*>\s?/, "")); i += 1; }
      out.push(`<blockquote>${renderMarkdown(buf.join("\n"))}</blockquote>`);
      continue;
    }

    // 表格：表头 + 分隔行 + 数据行
    if (/^\s*\|/.test(line) && isTableSep(lines[i + 1])) {
      const cells = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(cells(lines[i])); i += 1; }
      out.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${
        rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
      continue;
    }

    // 列表（只支持单层；文章里的列表都是平铺的）
    const first = listItem(line);
    if (first) {
      const items = [];
      while (i < lines.length) {
        const it = listItem(lines[i]);
        if (!it) break;
        items.push(it);
        i += 1;
        // 列表项的续行（缩进但不构成新条目）：并进上一项
        while (i < lines.length && lines[i].trim() && !listItem(lines[i]) && /^\s{2,}/.test(lines[i])) {
          items[items.length - 1].text += ` ${lines[i].trim()}`;
          i += 1;
        }
      }
      const tag = first.type;
      out.push(`<${tag}>${items.map((it) => `<li>${inline(it.text)}</li>`).join("")}</${tag}>`);
      continue;
    }

    // 段落：一直吃到空行或下一个块级起点
    const buf = [];
    while (
      i < lines.length && lines[i].trim() &&
      !/^\s*(#{1,6}\s|>|```|\||-{3,}\s*$|\*{3,}\s*$)/.test(lines[i]) && !listItem(lines[i])
    ) { buf.push(lines[i]); i += 1; }
    if (buf.length) out.push(`<p>${inline(buf.join(" "))}</p>`);
  }

  return out.join("\n");
}
