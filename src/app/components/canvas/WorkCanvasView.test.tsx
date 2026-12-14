import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { buildMergedView } from "@/lib/mergeView";
import { filterItemsByExecutionPolicy } from "@/lib/knowledge/policy";
import { addWorkCard, createBoardItem, readBoard, withBoard } from "@/lib/canvas/workCanvas";
import { resolveWorkspaceOwner, saveBoardSnapshot } from "@/lib/canvas/workspaceScope";
import { WorkCanvasView } from "./WorkCanvasView";

const task = { id: "A", source: "manual" as const, title: "동일한 업무", created_at: new Date().toISOString(),
  content: "일반 업무", url: "", author: { name: "작성자" } };
const other = { ...task, id: "B" };
const tasks = [task, other];
const parent = createBoardItem(task, tasks);
const linked = withBoard(parent, addWorkCard(readBoard(parent)!, {
  kind: "document", title: "고유 본문 문서", document: { id: "D1", type: "doc", title: "업무 문서",
    content: "업무 범위 밖에 표시 금지", createdAt: task.created_at, updatedAt: task.created_at },
}));

afterEach(() => vi.unstubAllGlobals());

function storage() {
  const store = new Map<string, string>([["local", JSON.stringify(tasks)]]);
  vi.stubGlobal("localStorage", { getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, data: string) => store.set(key, data) });
  return store;
}

describe("업무 캔버스 0단계", () => {
  const render = (taskId: string, items = [parent]) => renderToStaticMarkup(
    <WorkCanvasView ownerScope="guest" initialTaskId={taskId} tasks={tasks} items={[...tasks, ...items]}
      documents={[]} enabled onClose={vi.fn()} onSave={vi.fn()} onGeneralEditor={vi.fn()} />
  );

  it("선택, 생성, 문서 연결을 구분하고 선택 전 예시 카드를 넣지 않는다", () => {
    expect(render("")).toContain("업무를 선택해 주세요");
    expect(render("B")).toContain("이 업무에 캔버스가 없습니다");
    expect(render("A")).toContain("아직 연결된 문서가 없습니다");
    expect(render("A", [linked])).toContain("고유 본문 문서");
    expect(render("B", [linked])).not.toContain("고유 본문 문서");
  });

  it("복구 사본이나 미지원 보드는 자동으로 선택하거나 덮어쓰지 않는다", () => {
    expect(render("A", [linked, { ...linked, id: "copy" }])).toContain("열 캔버스를 선택해 주세요");
    const html = render("A", [{ ...parent, attributes: { workCanvas: { schema: 99 } } }]);
    expect(html).toContain("형식을 확인할 수 없습니다");
    expect(html).not.toContain("캔버스 만들기");
  });

  it("동일 제목 두 업무와 보드·카드·문서 ID를 왕복하고 목록·푸시·브리핑에서는 보드를 제외한다", () => {
    const store = storage();
    const rows = saveBoardSnapshot("local", tasks, undefined, parent);
    const items = saveBoardSnapshot("local", rows, parent, linked);
    const saved = JSON.parse(store.get("local")!);
    expect(saved).toEqual(items);
    expect(saved[2]).toMatchObject({ id: parent.id, sourceRef: task.id });
    expect(readBoard(saved[2])?.cards[0]).toMatchObject({ id: readBoard(linked)!.cards[0].id, document: { id: "D1" } });
    expect(buildMergedView(items, [], [], [], 24).map(item => item.id)).toEqual(["A", "B"]);
    expect(filterItemsByExecutionPolicy([linked], "cloud_allowed").allowed).toEqual([]);
    expect(filterItemsByExecutionPolicy([linked], "local_only").allowed).toEqual([]);
  });

  it("다른 탭과 저장소 용량 실패 시 둘 다 보존한다", () => {
    const store = storage();
    const rows = saveBoardSnapshot("local", tasks, undefined, parent);
    const changed = JSON.stringify([...rows, { ...task, id: "C" }]);
    store.set("local", changed);
    expect(() => saveBoardSnapshot("local", rows, parent, linked)).toThrow("다른 창");
    expect(store.get("local")).toBe(changed);
    store.set("local", JSON.stringify(rows));
    vi.stubGlobal("localStorage", { getItem: () => store.get("local"), setItem() { throw new Error("quota"); } });
    expect(() => saveBoardSnapshot("local", rows, parent, linked)).toThrow("quota");
    expect(JSON.parse(store.get("local")!)[2]).toEqual(parent);
  });

  it("같은 이전 이메일 범위라도 UUID가 다르면 같은 저장소에 쓰지 않는다", () => {
    storage();
    const a = resolveWorkspaceOwner("account1", "old@example.test");
    const b = resolveWorkspaceOwner("account2", "old@example.test");
    expect(a.scope).not.toBe(b.scope);
    expect(resolveWorkspaceOwner("account1", "old@example.test")).toEqual(a);
  });
});
