import React from "react";
import type { Preference } from "@/lib/driveMemo/memoryPolicy";
import styles from "../markdownLite.module.css";

interface Props {
  text: string;
  preferences: ReadonlyArray<{ key: Preference; value: string }>;
  renderOriginal: (text: string) => React.ReactNode;
}

const bulletPrefix = /^[-*•]\s+/;
const blockMarkup = /[`|<>]|~~~|^(?:[ \t]+\S|#{1,6}\s|\d+[.)]\s|-{3,}\s*$|[-*•]\s+\*\*[^*]+\*\*[:：]?\s*$)/m;
const bracketMarkup = /!\[|\[\^|\][ \t]*\(|\]\[|\]:|^(?:[-*+][ \t]+)?\[[ xX]\][ \t]/m;
const narration = /^(?:\[[^[\]]+\]|\([^()]+\)|\*(?!\s)[^*]+\*)(?=[ \t]|$)/;
const sentenceBreak = /(?<=[가-힣][.!?。！？])[ \t]+/;
const inlineOrBreak = /\[[^[\]]*\]|\([^()]*\)|\*\*[^*]+\*\*|\*[^*]+\*|(?<=[가-힣][.!?。！？])[ \t]+/g;
const notice = /⚠|주의|경고|위험|금지|승인|출처|근거|미연동|샘플|모의 데이터|하지\s*마|안\s*(?:됩|돼)|mock|warning|caution/i;

function preserveBrackets(text: string, format?: string) {
  if (!/[[\]]/.test(text)) { return false; }
  return format !== "table" || bracketMarkup.test(text) || /[[\]]/.test(text.replace(/\[[^[\]\r\n]*\]/g, ""));
}

function isNarration(line: string) {
  return line.match(narration)?.[0] === line;
}

function tableLines(rows: string[]) {
  const splitSentences = rows.length === 1 || rows.some(line => narration.test(line));
  return rows.flatMap(row => {
    const action = row.match(narration)?.[0];
    const body = row.slice(action?.length ?? 0).trim();
    if (!body) { return [row.trimEnd()]; }
    const lines = splitSentences
      ? body.replace(inlineOrBreak, part => part.trim() ? part : "\n").split("\n")
      : [body];
    return action ? [action, ...lines] : lines;
  });
}

function formatTable(items: string[], renderOriginal: Props["renderOriginal"]) {
  const blocks: React.ReactNode[] = [];
  let start = 0;
  let offset = 0;
  function flush(end: number) {
    if (start === end) { return; }
    blocks.push(
      <div key={start} className={styles.tableScroll}>
        <table className={styles.table} aria-label="답변 내용">
          <thead>
            <tr><th scope="col">순서</th><th scope="col">내용</th></tr>
          </thead>
          <tbody>
            {items.slice(start, end).map((item, index) => (
              <tr key={index}>
                <th scope="row">{offset + index + 1}</th>
                <td>{renderOriginal(item)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
    offset += end - start;
  }
  items.forEach((item, index) => {
    if (!isNarration(item)) { return; }
    flush(index);
    blocks.push(<React.Fragment key={index}>{renderOriginal(item)}</React.Fragment>);
    start = index + 1;
  });
  flush(items.length);
  return blocks;
}

function formatLines(lines: string[], format: string | undefined, renderOriginal: Props["renderOriginal"]) {
  if (!format) {
    return renderOriginal(lines.join("\n"));
  }
  const items = lines.map(line => line.replace(bulletPrefix, ""));
  if (format === "bullets") {
    return (
      <ul className={styles.list}>
        {items.map((item, index) => <li key={index}>{renderOriginal(item)}</li>)}
      </ul>
    );
  }
  if (format === "table") {
    return formatTable(items, renderOriginal);
  }
  if (format === "paragraph") {
    return renderOriginal(items.join("\n").replace(/(?<=[.!?。！？])\n/g, " "));
  }
  return renderOriginal(lines.join("\n"));
}

function answerBody({ text, preferences, renderOriginal }: Props) {
  const format = preferences.find(item => item.key === "format")?.value;
  const length = preferences.find(item => item.key === "length")?.value;
  if ((!format && !length) || blockMarkup.test(text) || preserveBrackets(text, format)) {
    return renderOriginal(text);
  }
  const rows = text.split(/\r?\n/).filter(line => line.trim());
  const lines = format === "table" ? tableLines(rows) :
    rows.length === 1 && !text.includes("*") ? rows[0].split(sentenceBreak) : rows;
  const first = format === "table" ? lines.findIndex(line => !isNarration(line)) : 0;
  if (first < 0 || first + 1 >= lines.length || notice.test(text) || (length !== "brief" && length !== "detailed")) {
    return format ? formatLines(lines, format, renderOriginal) : renderOriginal(text);
  }
  const [lead, ...rest] = lines.slice(first);
  return (
    <>
      {lines.slice(0, first).map((line, index) => <React.Fragment key={index}>{renderOriginal(line)}</React.Fragment>)}
      {renderOriginal(format ? lead.replace(bulletPrefix, "") : lead)}
      <details open={length === "detailed"}>
        <summary style={{ cursor: "pointer" }}>세부 내용 {rest.length}개</summary>
        {formatLines(rest, format, renderOriginal)}
      </details>
    </>
  );
}

export function PersonalizedAnswer(props: Props) {
  const { text, preferences, renderOriginal } = props;
  if (!preferences.length || !text.trim()) {
    return renderOriginal(text);
  }
  const tone = preferences.find(item => item.key === "tone")?.value;
  const intro = tone === "formal" ? "요청하신 내용을 안내드립니다." : tone === "friendly" ? "같이 살펴볼까요?" : "";
  const body = answerBody(props);
  if (!intro || text.trimStart().startsWith(intro)) {
    return body;
  }
  return (
    <div className={styles.root}>
      <p className={styles.p}>{intro}</p>
      {body}
    </div>
  );
}
