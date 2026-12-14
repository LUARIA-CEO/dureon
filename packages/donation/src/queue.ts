// @effect-diagnostics nodeBuiltinImport:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
// 전송 대기 큐.
// 기기 안 검수를 통과한 레코드를 잠깐 두었다가 전송 대상으로 넘긴다. 건별 확인은 받지 않는다.
// 그사이 사용자는 지울 수 있고, 메시지를 고치거나 기부를 끄면 함께 지워진다.
// 민감할 수 있는 레코드만 사용자가 허락할 때까지 기기에 남는다.

import * as NodeCrypto from "node:crypto";
import { readJsonFile, writeJsonFile } from "./jsonFile.ts";
import { sensitiveTopicsOf } from "./pipeline/sensitive.ts";
import type { OutboundRecord, QueueItem } from "./types.ts";

export const DEFAULT_HOLD_MS = 10 * 60 * 1000;
/** 민감할 수 있는 항목을 허락 없이 두는 기간. 지나면 보내지 않고 지운다. */
export const SENSITIVE_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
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

  /** 조건에 맞는 항목을 모두 지우고 지운 수를 돌려준다. */
  removeWhere(match: (item: QueueItem) => boolean): number {
    const items = this.read();
    const next = items.filter((it) => !match(it));
    if (next.length !== items.length) this.write(next);
    return items.length - next.length;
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

  /** 허락받지 못한 채 보류 기간이 지난 민감 항목을 지우고 지운 수를 돌려준다. */
  expireUnapproved(now: Date = new Date()): number {
    return this.removeWhere(
      (it) =>
        it.sensitive !== undefined &&
        it.sensitive.length > 0 &&
        it.approved !== true &&
        new Date(it.record.createdAt).getTime() + SENSITIVE_KEEP_MS <= now.getTime(),
    );
  }

  /** 대기 시간이 지나 전송 대상이 된 항목. 허락받지 않은 민감 항목은 빠진다. */
  due(now: Date = new Date()): QueueItem[] {
    return this.read().filter(
      (it) =>
        new Date(it.heldUntil).getTime() <= now.getTime() &&
        (it.sensitive === undefined || it.sensitive.length === 0 || it.approved === true),
    );
  }
}
