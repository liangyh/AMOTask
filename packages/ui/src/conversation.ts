import { newId, type EventEnvelope, type Session, type Task } from '@amotask/protocol';
import { t } from './i18n';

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
export type SendResult = { ok: true } | { ok: false; message: string; code?: string };
type Delivery = { id: string; uploaded: string[] };
type SavedDraft = { key: string; draft: ComposerDraft; retry?: Delivery; error?: string };

// 一个任务只保留当前一轮的编辑。图片留原文件，发送时才逐张编码，
// 超过窗口总量时拒绝新附件，不在切换任务时悄悄丢掉别的草稿。
export class ComposerDrafts {
  private drafts = new Map<string, SavedDraft>();
  private sends = new Map<string, { key: string; job: Promise<SendResult> }>();
  constructor(private readonly maxBytes = 100 * 1024 * 1024) {}

  // 准备工作区时仍显示发出去的需求。进入新会话就按会话发消息，不等开始或重新打开的回执。
  keyFor(taskId: string, status: Task['status'], sessions: readonly Pick<Session, 'id'>[] | undefined) {
    if (status === 'done') return 'reopen';
    if (status === 'queued' || status === 'preparing') return this.drafts.get(taskId)?.key ?? 'chat';
    // 放弃后重新开始的任务可能有旧会话。会话没加载完时，先不判断能否重试开始。
    if (sessions && (status === 'backlog' || (status === 'failed' && !sessions.length))) return 'start';
    return sessions?.at(-1)?.id ?? 'chat';
  }

  // 挂载时就拿到这一次发送本身。哪怕回执早于输入框的 effect，也能等到同一个结果。
  open(taskId: string, key: string, initial = '') {
    const entry = this.drafts.get(taskId);
    const saved = entry?.key === key ? entry : undefined;
    const draft: ComposerDraft = saved?.draft ?? { text: initial, picked: [] };
    return { draft, job: this.sending(taskId, key), error: saved?.error ?? null };
  }

  track(taskId: string, key: string, sent: ComposerDraft, deliver: (id: string, uploaded: string[]) => Promise<SendResult>): Promise<SendResult> {
    const pending = this.sending(taskId, key);
    if (pending) return pending;
    // 命令总线也会记住明确拒绝的结果。只有送达不明且没编辑过的原稿才沿用命令号。
    const prev = this.drafts.get(taskId);
    const retry = prev?.key === key && prev.draft === sent ? prev.retry : undefined;
    const delivery = retry ?? { id: newId('cmd'), uploaded: [] };
    const entry: SavedDraft = { key, draft: sent };
    this.drafts.set(taskId, entry);
    const unconfirmed = (code: string): SendResult => {
      entry.retry = delivery;
      entry.error = t(code === 'in_progress' ? 'composer.inProgress' : 'composer.unconfirmed');
      return { ok: false, code, message: entry.error };
    };
    const done = Promise.resolve()
      .then(() => deliver(delivery.id, delivery.uploaded))
      .then((r) => {
        if (r.ok) {
          // 输入框卸载后也清草稿，但不动后来编辑或换轮产生的那一份。
          if (this.drafts.get(taskId) === entry) this.clear(taskId);
        } else if (r.code && ['in_progress', 'hub_offline', 'device_offline', 'timeout'].includes(r.code)) {
          return unconfirmed(r.code);
        } else {
          entry.error = r.message;
        }
        return r;
      }, () => unconfirmed('unconfirmed'))
      .finally(() => {
        if (this.sends.get(taskId)?.job === done) this.sends.delete(taskId);
      });
    this.sends.set(taskId, { key, job: done });
    return done;
  }

  sending(taskId: string, key: string): Promise<SendResult> | undefined {
    const entry = this.sends.get(taskId);
    return entry?.key === key ? entry.job : undefined;
  }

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
