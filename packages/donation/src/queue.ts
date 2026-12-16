// @effect-diagnostics nodeBuiltinImport:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
// 전송 대기 큐.
// 기기 안 검수를 통과한 레코드를 잠깐 두었다가 전송 대상으로 넘긴다. 건별 확인은 받지 않는다.
// 그사이 사용자는 지울 수 있고, 메시지를 고치거나 기부를 끄면 함께 지워진다.
// 민감할 수 있는 레코드만 사용자가 허락할 때까지 기기에 남는다.

import * as NodeCrypto from "node:crypto";
import { readJsonFile, writeJsonFile } from "./jsonFile.ts";
import { sensitiveTopicsOf } from "./pipeline/sensitive.ts";
import type { AnnotationContent, OutboundRecord, QueueItem } from "./types.ts";

export const DEFAULT_HOLD_MS = 10 * 60 * 1000;
/** 대기 항목을 이 컴퓨터에 두는 가장 긴 기간. 그때까지 나가지 못한 항목은 보내지 않고 지운다. */
export const QUEUE_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** 보낼 곳이 없는 채로 쌓이기만 하는 것을 막는다. 넘으면 오래된 것부터 버린다. */
export const MAX_QUEUE_ITEMS = 2000;

export class OutboundQueue {
  private readonly path: string;
  private readonly holdMs: number;

  constructor(path: string, holdMs: number = DEFAULT_HOLD_MS) {
    this.path = path;
    this.holdMs = holdMs;
  }

  private read(): QueueItem[] {
    const stored = readJsonFile(this.path);
    return Array.isArray(stored) ? (stored as QueueItem[]) : [];
  }

  private write(items: QueueItem[]): void {
    writeJsonFile(this.path, items);
  }

  /** 레코드를 대기 큐에 넣는다. threadId와 messageId는 기기 안에서만 쓰고 보내지 않는다. */
  enqueue(
    record: OutboundRecord,
    now: Date = new Date(),
    threadId?: string,
    messageId?: string,
  ): QueueItem {
    const sensitive = sensitiveTopicsOf(record);
    // 표시(annotation)가 이 값으로 레코드를 가리킨다. 대화나 계정에서 나온 값이 아니다.
    record.ref ??= NodeCrypto.randomBytes(12).toString("hex");
    const item: QueueItem = {
      id: NodeCrypto.randomUUID(),
      heldUntil: new Date(now.getTime() + this.holdMs).toISOString(),
      ...(threadId === undefined ? {} : { threadId }),
      ...(messageId === undefined ? {} : { messageId }),
      ...(sensitive.length === 0 ? {} : { sensitive }),
      record,
    };
    const items = this.read();
    items.push(item);
    this.write(items.slice(-MAX_QUEUE_ITEMS));
    return item;
  }

  /** 대기 중인 항목 전체. 사용자가 확인하는 화면에 쓰인다. */
  list(): QueueItem[] {
    return this.read();
  }

  /** 항목 하나를 지운다. 지웠으면 true. */
  remove(id: string): boolean {
    return this.removeWhere((it) => it.id === id) > 0;
  }

  /** 조건에 맞는 항목을 모두 지우고 지운 수를 돌려준다. 지운 항목에 붙인 표시도 함께 지운다. */
  removeWhere(match: (item: QueueItem) => boolean): number {
    const items = this.read();
    const gone = new Set(items.filter(match).flatMap((it) => it.record.ref ?? []));
    const next = items.filter((it) => !match(it) && !gone.has(it.record.annotation?.target ?? ""));
    if (next.length !== items.length) this.write(next);
    return items.length - next.length;
  }

  /**
   * 대기 중인 항목에 기부자의 표시를 붙인다. 표시는 그 항목을 가리키는 별도의 레코드로 같은 대기
   * 시간을 두고 나간다. 같은 항목에 다시 붙이면 앞의 표시를 바꾸고, 빈 표시는 지운다.
   */
  annotate(
    id: string,
    marks: Pick<AnnotationContent, "outcome" | "difficulty">,
    usageTag: "train" | "eval_only" | "excluded",
    now: Date = new Date(),
  ): boolean {
    const items = this.read();
    const target = items.find((it) => it.id === id);
    const ref = target?.record.ref;
    if (target === undefined || ref === undefined || target.record.recordType === "annotation") {
      return false;
    }
    const rest = items.filter((it) => it.record.annotation?.target !== ref);
    const empty = marks.outcome === undefined && marks.difficulty === undefined;
    if (!empty && usageTag !== "excluded") {
      const {
        content: _c,
        editOp: _e,
        preference: _p,
        context: _x,
        ref: _r,
        ...base
      } = target.record;
      rest.push({
        id: NodeCrypto.randomUUID(),
        heldUntil: new Date(
          Math.max(new Date(target.heldUntil).getTime(), now.getTime()),
        ).toISOString(),
        ...(target.threadId === undefined ? {} : { threadId: target.threadId }),
        ...(target.messageId === undefined ? {} : { messageId: target.messageId }),
        record: {
          ...base,
          recordType: "annotation",
          usageTag,
          ref: NodeCrypto.randomBytes(12).toString("hex"),
          annotation: { target: ref, ...marks },
          inputSource: { typedChars: 0, pastedChars: 0 },
          createdAt: now.toISOString(),
        },
      });
    }
    this.write(rest);
    return true;
  }

  /** 민감할 수 있는 항목을 보내도 된다고 표시한다. 표시했으면 true. */
  approve(id: string): boolean {
    const items = this.read();
    const item = items.find((it) => it.id === id);
    if (!item) return false;
    item.approved = true;
    this.write(items);
    return true;
  }

  /** 아직 나가지 않은 항목의 허락을 모두 거둔다. 민감 항목을 다루는 동의를 거뒀을 때 쓴다. */
  disapproveAll(): void {
    const items = this.read();
    if (!items.some((it) => it.approved === true)) return;
    for (const item of items) delete item.approved;
    this.write(items);
  }

  /**
   * 보관 기간이 지나도록 나가지 못한 항목을 지우고 지운 수를 돌려준다. 허락받지 못한 민감 항목,
   * 수집 서버 주소가 없거나 서버에 닿지 못해 남은 항목이 여기에 든다. 오래 묵은 글이 한참 뒤에
   * 한꺼번에 나가는 일을 막는다.
   */
  expire(now: Date = new Date()): number {
    return this.removeWhere(
      (it) => new Date(it.record.createdAt).getTime() + QUEUE_KEEP_MS <= now.getTime(),
    );
  }

  /** 서버가 답한 항목을 지운다. 아직 나가지 않은 표시는 가리키는 항목이 나간 뒤에도 남긴다. */
  removeAnswered(ids: ReadonlySet<string>): void {
    const items = this.read();
    const next = items.filter((it) => !ids.has(it.id));
    if (next.length !== items.length) this.write(next);
  }

  /**
   * 대기 시간이 지나 전송 대상이 된 항목. 허락받지 않은 민감 항목은 빠진다. 표시는 가리키는 항목이
   * 아직 이 기기에서 기다리는 동안에는 먼저 나가지 않는다.
   */
  due(now: Date = new Date()): QueueItem[] {
    const items = this.read();
    const ready = items.filter(
      (it) =>
        new Date(it.heldUntil).getTime() <= now.getTime() &&
        (it.sensitive === undefined || it.sensitive.length === 0 || it.approved === true),
    );
    const readyIds = new Set(ready.map((it) => it.id));
    const waiting = new Set(
      items.filter((it) => !readyIds.has(it.id)).flatMap((it) => it.record.ref ?? []),
    );
    return ready.filter((it) => !waiting.has(it.record.annotation?.target ?? ""));
  }
}
