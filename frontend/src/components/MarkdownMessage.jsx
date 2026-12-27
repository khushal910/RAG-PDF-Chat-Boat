import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

const cleanMarkdown = (raw) => {
  if (!raw) return "";
  return String(raw)
    .replace(/\r\n/g, "\n")
    .replace(/(?:\n\s*(?:[-*•]|\d+\.)\s*)+$/g, "")
    .trim();
};

const isSafeHref = (href) => {
  if (!href) return false;
  return /^(https?:|mailto:)/i.test(href.trim());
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
  a: ({ href, children }) =>
    isSafeHref(href) ? (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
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
