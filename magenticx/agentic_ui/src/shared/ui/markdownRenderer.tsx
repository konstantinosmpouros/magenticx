import React from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { hideUnclosedCitationMarker } from "@/shared/lib/citations";
import { isDiagramLanguage } from "@/shared/lib/mermaid";
import { CITATION_ELEMENT, remarkCitations } from "@/shared/lib/remarkCitations";
import { CitationElement } from "@/shared/ui/ai-elements/inline-citation";
import { MarkdownImage } from "@/shared/ui/markdown-image";
import { MermaidDiagram } from "@/shared/ui/mermaid-diagram";

interface MarkdownRendererProps {
  content: string;
  className?: string;
  /**
   * An agent's text: `[src:…]` markers become citation pills (plan 42),
   * resolved against the conversation's sources (`CitationSourcesContext`).
   * Off by default — attachment previews and anything a person wrote keep
   * their text exactly as written.
   */
  citations?: boolean;
  /** Still arriving: with `citations`, a marker that has not closed is held back. */
  streaming?: boolean;
  /**
   * A whole Markdown file: its ```mermaid blocks are drawn as diagrams. Off by
   * default: a thought or a tool's result shows them as the code they are.
   */
  diagrams?: boolean;
}

const PLAIN_REMARK_PLUGINS = [remarkGfm];
const CITATION_REMARK_PLUGINS = [remarkGfm, remarkCitations];
// `mx-citation` is not an HTML element, so it is not in react-markdown's
// `Components` keys; the renderer still looks it up by tag name.
const CITATION_COMPONENTS = { [CITATION_ELEMENT]: CitationElement } as Record<string, unknown>;

// A fence without a language reaches `code` like inline code; the `[&>code]`
// rules drop the inline chip's background and padding inside a block.
const CodeBlock: Components["pre"] = ({ children, ...props }) => (
  <pre
    className="bg-muted/50 border border-border rounded-lg p-4 overflow-x-auto [&>code]:bg-transparent [&>code]:p-0 [&>code]:rounded-none"
    {...props}
  >
    {children}
  </pre>
);

// Built once (plan 45): inline element renderers are new functions on every
// render, which makes react-markdown remount every element of the text.
//
// Code is not syntax-highlighted here (plan 45): this renderer draws thoughts,
// previews and secondary text, where colour would be noise, and highlight.js
// cost ~305 KB of the first download. Fenced code is a plain block in the
// theme's own colours; the chat's answers highlight through Streamdown.
const BASE_COMPONENTS: Components = {
  // A remote image is a link chip: the page only loads its own images.
  img: MarkdownImage,
  // Customize rendering of specific elements
  code: ({ node, className, children, ...props }) => {
    const match = /language-(\w+)/.exec(className || "");
    return match ? (
      <code className={`${className} font-mono text-sm`} {...props}>
        {children}
      </code>
    ) : (
      <code className="bg-muted px-1.5 py-0.5 rounded-md text-sm font-mono" {...props}>
        {children}
      </code>
    );
  },
  pre: CodeBlock,
  blockquote: ({ children, ...props }) => (
    <blockquote
      className="border-l-4 border-primary/30 pl-4 italic text-muted-foreground"
      {...props}
    >
      {children}
    </blockquote>
  ),
  table: ({ children, ...props }) => (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse border border-border rounded-lg" {...props}>
        {children}
      </table>
    </div>
  ),
  th: ({ children, ...props }) => (
    <th className="border border-border bg-muted/50 px-3 py-2 text-left font-semibold" {...props}>
      {children}
    </th>
  ),
  td: ({ children, ...props }) => (
    <td className="border border-border px-3 py-2" {...props}>
      {children}
    </td>
  ),
  a: ({ children, href, ...props }) => (
    <a
      href={href}
      className="rounded-sm text-primary hover:text-primary/80 underline decoration-primary/30 hover:decoration-primary/60 transition-colors focus-ring"
      target="_blank"
      rel="noopener noreferrer"
      {...props}
    >
      {children}
    </a>
  ),
  h1: ({ children, ...props }) => (
    <h1 className="text-2xl font-bold text-inherit mt-6 mb-4 first:mt-0" {...props}>
      {children}
    </h1>
  ),
  h2: ({ children, ...props }) => (
    <h2 className="text-xl font-semibold text-inherit mt-5 mb-3 first:mt-0" {...props}>
      {children}
    </h2>
  ),
  h3: ({ children, ...props }) => (
    <h3 className="text-lg font-semibold text-inherit mt-4 mb-2 first:mt-0" {...props}>
      {children}
    </h3>
  ),
  p: ({ children, ...props }) => (
    <p className="text-inherit leading-relaxed mb-3 last:mb-0" {...props}>
      {children}
    </p>
  ),
  ul: ({ children, ...props }) => (
    <ul className="list-disc pl-6 mb-3 space-y-1" {...props}>
      {children}
    </ul>
  ),
  ol: ({ children, ...props }) => (
    <ol className="list-decimal pl-6 mb-3 space-y-1" {...props}>
      {children}
    </ol>
  ),
  li: ({ children, ...props }) => (
    <li className="text-inherit" {...props}>
      {children}
    </li>
  ),
};
const CITED_COMPONENTS = { ...CITATION_COMPONENTS, ...BASE_COMPONENTS } as Components;

/** A fenced block of a Markdown file: its diagram when it is a Mermaid one, else the block as it is. */
const DiagramOrCode: Components["pre"] = (props) => {
  const block = <CodeBlock {...props} />;
  const fence = React.Children.toArray(props.children)[0];
  if (!React.isValidElement<{ className?: string; children?: React.ReactNode }>(fence)) return block;
  const language = /language-(\S+)/.exec(fence.props.className ?? "")?.[1];
  if (!isDiagramLanguage(language)) return block;
  const code = React.Children.toArray(fence.props.children).join("").replace(/\n$/, "");
  return <MermaidDiagram code={code}>{block}</MermaidDiagram>;
};
const DIAGRAM_COMPONENTS: Components = { pre: DiagramOrCode };
const FILE_COMPONENTS: Components = { ...BASE_COMPONENTS, ...DIAGRAM_COMPONENTS };
const CITED_FILE_COMPONENTS: Components = { ...CITED_COMPONENTS, ...DIAGRAM_COMPONENTS };

/**
 * Markdown for thoughts, previews and other secondary text. Memoized: its props
 * are plain values, so an unchanged text never re-parses (plan 45).
 */
export const MarkdownRenderer = React.memo(function MarkdownRenderer({
  content,
  className = "",
  citations = false,
  streaming = false,
  diagrams = false,
}: MarkdownRendererProps) {
  const markdown = citations && streaming ? hideUnclosedCitationMarker(content) : content;
  const cited = diagrams ? CITED_FILE_COMPONENTS : CITED_COMPONENTS;
  const plain = diagrams ? FILE_COMPONENTS : BASE_COMPONENTS;
  return (
    <div className={`prose prose-sm max-w-none dark:prose-invert ${className}`}>
      <ReactMarkdown
        remarkPlugins={citations ? CITATION_REMARK_PLUGINS : PLAIN_REMARK_PLUGINS}
        components={citations ? cited : plain}
      >
        {markdown}
      </ReactMarkdown>
    </div>
  );
});
