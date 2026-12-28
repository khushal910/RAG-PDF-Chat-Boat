import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { sanitizeLinkUrl } from "../utils/urlSanitize.js";

const isEmptyListMarkerLine = (line) => {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (trimmed === "-" || trimmed === "*" || trimmed === "•") return true;
  let idx = 0;
  while (idx < trimmed.length && trimmed[idx] >= "0" && trimmed[idx] <= "9") {
    idx += 1;
  }
  return idx > 0 && idx === trimmed.length - 1 && trimmed[idx] === ".";
};

const cleanMarkdown = (raw) => {
  if (!raw) return "";
  const lines = String(raw).replace(/\r\n/g, "\n").split("\n");
  while (lines.length > 0 && isEmptyListMarkerLine(lines[lines.length - 1])) {
    lines.pop();
  }
  return lines.join("\n").trim();
};

const CodeBlock = ({ className, children }) => {
  const [copied, setCopied] = useState(false);
  const codeText = String(children || "").replace(/\n$/, "");
  const match = /language-([\w-]+)/.exec(className || "");
  const language = match ? match[1] : "";

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(codeText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="md-code-block">
      <div className="md-code-header">
        <span>{language || "code"}</span>
        <button type="button" className="md-code-copy" onClick={handleCopy}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre>
        <code className={className}>{codeText}</code>
      </pre>
    </div>
  );
};

const MARKDOWN_COMPONENTS = {
  a: ({ href, children }) => {
    const safeHref = sanitizeLinkUrl(href);
    return safeHref ? (
      <a href={safeHref} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    );
  },
  img: ({ alt }) => {
    const label = typeof alt === "string" && alt.trim() ? alt.trim() : "external image";
    return <span className="md-blocked-image">[Image blocked: {label}]</span>;
  },
  table: ({ children }) => (
    <div className="md-table-wrap">
      <table>{children}</table>
    </div>
  ),
  pre: ({ children }) => <>{children}</>,
  code: ({ inline, className, children, node }) => {
    const text = String(children || "");
    const isBlock =
      !inline &&
      (Boolean(className) ||
        text.includes("\n") ||
        node?.position?.start?.line !== node?.position?.end?.line);

    if (isBlock) {
      return <CodeBlock className={className}>{children}</CodeBlock>;
    }
    return <code className="md-inline-code">{children}</code>;
  },
};

const MarkdownMessage = ({ content }) => {
  const cleaned = cleanMarkdown(content);
  if (!cleaned) return null;

  return (
    <div className="markdown-body">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>
        {cleaned}
      </ReactMarkdown>
    </div>
  );
};

export default MarkdownMessage;
