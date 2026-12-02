import { memo } from "react";
import Markdown from "react-markdown";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { normalizeMathMarkdown } from "@/lib/math-markdown.mjs";
import "katex/dist/katex.min.css";

const remarkPlugins = [remarkMath];
const rehypePlugins: NonNullable<
  Parameters<typeof Markdown>[0]["rehypePlugins"]
> = [[rehypeKatex, { strict: false, trust: false, maxExpand: 1000 }]];

export const AnswerMarkdown = memo(function AnswerMarkdown({
  text,
  pending = false,
  className = "",
}: {
  text: string;
  pending?: boolean;
  className?: string;
}) {
  return (
    <div className={`answer-markdown min-w-0 break-words ${className}`}>
      <Markdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} disallowedElements={["img"]}>
        {normalizeMathMarkdown(text, pending)}
      </Markdown>
    </div>
  );
});
