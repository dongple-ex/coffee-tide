import type { ReactNode } from "react";
import { parseMarkdownTable } from "@/lib/markdown/table";
import { textareaText } from "@/lib/canvas/workEditorText";

function inline(value: string) {
  return value.split(/(\*\*[^*\n]+\*\*|_[^_\n]+_|\x60[^\x60\n]+\x60)/g).map((part, index) => {
    if (index % 2 === 0) { return part; }
    if (part.startsWith("**")) { return <strong key={index}>{part.slice(2, -2)}</strong>; }
    if (part.startsWith("_")) { return <em key={index}>{part.slice(1, -1)}</em>; }
    return <code key={index}>{part.slice(1, -1)}</code>;
  });
}

export function WorkMarkdown({ content, code, onEdit }: { content: string; code: boolean; onEdit: (start: number) => void }) {
  if (code) { return <pre>{content}</pre>; }
  const lines = textareaText(content).split("\n");
  const blocks: ReactNode[] = [];
  let offset = 0;
  for (let i = 0; i < lines.length; i++) {
    const start = i;
    const position = offset;
    const line = lines[i];
    const table = parseMarkdownTable(lines, i);
    const fence = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    let child: ReactNode;
    if (fence) {
      while (i < lines.length - 1 && !lines[++i].trimStart().startsWith(fence)) { continue; }
      child = <pre>{lines.slice(start, i + 1).join("\n")}</pre>;
    } else if (table) {
      child = <table><thead><tr>{table.header.map((cell, j) =>
        <th key={j} style={{ textAlign: table.alignments[j] }}>{inline(cell)}</th>)}</tr></thead>
        <tbody>{table.rows.map((row, n) => <tr key={n}>{row.map((cell, j) =>
          <td key={j} style={{ textAlign: table.alignments[j] }}>{inline(cell)}</td>)}</tr>)}</tbody></table>;
      i = table.endIndex;
    } else if (/^#{1,6} /.test(line)) {
      child = <h2>{inline(line.replace(/^#{1,6} +/, ""))}</h2>;
    } else if (/^[-*+] /.test(line)) {
      child = <ul><li>{inline(line.slice(2))}</li></ul>;
    } else {
      child = <p>{inline(line)}</p>;
    }
    for (let k = start; k <= i; k++) { offset += lines[k].length + 1; }
    blocks.push(<div key={start} data-from={position} data-to={offset - 1} onDoubleClick={() => onEdit(position)}>{child}</div>);
  }
  return blocks;
}
