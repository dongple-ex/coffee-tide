import React from "react";
import type { Preference } from "@/lib/driveMemo/memoryPolicy";
import styles from "../markdownLite.module.css";

interface Props {
  text: string;
  preferences: ReadonlyArray<{ key: Preference; value: string }>;
  renderOriginal: (text: string) => React.ReactNode;
}

const bulletPrefix = /^[-*•]\s+/;
const blockMarkup = /[`|<>[\]]|~~~|^(?:[ \t]+\S|#{1,6}\s|\d+[.)]\s|-{3,}\s*$|[-*•]\s+\*\*[^*]+\*\*[:：]?\s*$)/m;
const notice = /⚠|주의|경고|위험|금지|승인|출처|근거|미연동|샘플|모의 데이터|하지\s*마|안\s*(?:됩|돼)|mock|warning|caution/i;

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
    return (
      <div className={styles.tableScroll}>
        <table className={styles.table} aria-label="답변 내용">
          <thead>
            <tr><th scope="col">순서</th><th scope="col">내용</th></tr>
          </thead>
          <tbody>
            {items.map((item, index) => (
              <tr key={index}>
                <th scope="row">{index + 1}</th>
                <td>{renderOriginal(item)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (format === "paragraph") {
    return renderOriginal(items.join("\n").replace(/(?<=[.!?。！？])\n/g, " "));
  }
  return renderOriginal(lines.join("\n"));
}

function answerBody({ text, preferences, renderOriginal }: Props) {
  const format = preferences.find(item => item.key === "format")?.value;
  const length = preferences.find(item => item.key === "length")?.value;
  if ((!format && !length) || blockMarkup.test(text)) {
    return renderOriginal(text);
  }
  const rows = text.split(/\r?\n/).filter(line => line.trim());
  const lines = rows.length === 1 && !text.includes("*") ? rows[0].split(/(?<=[가-힣][.!?。！？])[ \t]+/) : rows;
  if (lines.length < 2 || notice.test(text) || (length !== "brief" && length !== "detailed")) {
    return format ? formatLines(lines, format, renderOriginal) : renderOriginal(text);
  }
  const [lead, ...rest] = lines;
  return (
    <>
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
