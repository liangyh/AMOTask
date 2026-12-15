import type { EventEnvelope, Session, Task } from '@amotask/protocol';

type SessionEvent = EventEnvelope<'session.started'> | EventEnvelope<'session.updated'> | EventEnvelope<'session.statusChanged'>;

function update(list: Session[], e: SessionEvent): Session[] {
  if (e.type === 'session.started') {
    const { session } = e.payload;
    return list.some((x) => x.id === session.id) ? list : [...list, session];
  }
  const id = e.type === 'session.updated' ? e.payload.session.id : e.payload.sessionId;
  const index = list.findIndex((x) => x.id === id);
  if (index === -1) return list;
  const next = e.type === 'session.updated' ? e.payload.session : { ...list[index]!, status: e.payload.status };
  return list.with(index, next);
}

// 查询第一次返回前，还没有会话可供 statusChanged 更新。只在取快照期间暂存事件，
// 本机和转发事件都按本机 Host 的 seq 与查询对齐。重连、切换和删除不能让旧请求回写。
export class SessionLoads {
  private reads = new Map<string, { events: SessionEvent[] | null }>();

  begin(taskId: string) {
    const read: { events: SessionEvent[] | null } = { events: [] };
    this.reads.set(taskId, read);
    const current = () => this.reads.get(taskId) === read;
    return {
      current,
      merge({ data, seq }: { data: Session[]; seq: number }) {
        let list = data;
        for (const e of read.events ?? []) if (e.seq > seq) list = update(list, e);
        read.events = null;
        return list;
      },
      finish: () => { if (current()) this.invalidate(taskId); },
    };
  }

  invalidate(taskId: string) {
    this.reads.delete(taskId);
  }

  receive(sessions: Record<string, Session[]>, e: SessionEvent) {
    const id = e.type === 'session.statusChanged' ? e.payload.taskId : e.payload.session.taskId;
    this.reads.get(id)?.events?.push(e);
    const list = sessions[id] ?? [];
    const next = update(list, e);
    return list === next ? sessions : { ...sessions, [id]: next };
  }
}

export type ComposerDraft = { text: string; picked: File[] };

// 一个任务只保留当前一轮的手动编辑。图片留原文件，发送时才逐张编码，
// 超过窗口总量时拒绝新附件，不在切换任务时悄悄丢掉别的草稿。
export class ComposerDrafts {
  private drafts = new Map<string, { key: string; draft: ComposerDraft }>();
  constructor(private readonly maxBytes = 100 * 1024 * 1024) {}

  get(taskId: string, key: string) {
    const entry = this.drafts.get(taskId);
    return entry?.key === key ? entry.draft : undefined;
  }

  save(taskId: string, key: string, draft: ComposerDraft, initial: string) {
    if (!draft.picked.length && draft.text === initial) {
      this.clear(taskId);
      return true;
    }
    if (draft.picked.length && draft.picked !== this.get(taskId, key)?.picked) {
      let bytes = draft.picked.reduce((sum, f) => sum + f.size, 0);
      for (const [id, entry] of this.drafts) {
        if (id !== taskId) for (const file of entry.draft.picked) bytes += file.size;
      }
      if (bytes > this.maxBytes) return false;
    }
    this.drafts.set(taskId, { key, draft });
    return true;
  }

  retain(taskId: string, key: string) {
    if (this.drafts.get(taskId)?.key !== key) this.clear(taskId);
  }

  // 切走远端任务时不再订阅会话，回来后用快照补上漏掉的换轮。工作区还在准备时，
  // 最近的会话可能仍是上一轮，先保留「开始」或「重新打开」的草稿。
  sync(taskId: string, status: Task['status'], sessionId?: string) {
    if (status === 'cancelled') this.clear(taskId);
    else if (status === 'done') this.retain(taskId, 'reopen');
    else if (status === 'backlog') this.retain(taskId, 'start');
    else if (sessionId && ['running', 'needs_input', 'in_review', 'failed'].includes(status)) this.retain(taskId, sessionId);
  }

  clear(taskId: string) {
    this.drafts.delete(taskId);
  }
}

export const unsent = new ComposerDrafts();
