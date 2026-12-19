import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { UnifiedSource } from "@/lib/types/unified";
import { TaskItemCard } from "./TaskItemCard";

function render(source: UnifiedSource, content: string) {
  const noop = () => undefined;
  return renderToStaticMarkup(
    <TaskItemCard
      item={{
        id: "mail-1", source, content, title: "견적 요청", author: { name: "보낸이" },
        url: "", created_at: new Date().toISOString(), overdue: 0,
      }}
      busy={false}
      contentExpanded={false}
      onToggleContent={noop}
      workNoteOpen={false}
      onToggleWorkNote={noop}
      workNote=""
      onChangeWorkNote={noop}
      subTasks={[]}
      onAddSubTask={noop}
      onToggleSubTask={noop}
      onRemoveSubTask={noop}
      canCaptureObsidian={false}
      canCaptureNotion={false}
      onSetStatus={noop}
      onDelete={noop}
      onReplyDraft={noop}
      onCompleteExternal={noop}
      onCapture={noop}
      onDismiss={noop}
    />
  );
}

it.each(["naver", "kakao"] as const)("%s 본문을 읽지 못한 경우 초안 버튼을 숨기고 이유를 알린다", source => {
  expect(render(source, "")).not.toContain("AI 답장 초안");
  expect(render(source, "  \n")).not.toContain("AI 답장 초안");
  expect(render(source, "")).toContain("견적 요청");
  expect(render(source, "")).toContain("본문이 없어");
});

it.each(["naver", "kakao", "outlook", "gmail"] as const)("%s 본문이 있으면 초안 버튼을 표시한다", source => {
  expect(render(source, "검토를 부탁드립니다.")).toContain("AI 답장 초안");
});
