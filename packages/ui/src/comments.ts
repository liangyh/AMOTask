import { useSyncExternalStore } from 'react';
import { t } from './i18n';

// 改动行上的批注。只是给 agent 的修改意见，攒几条一起发回会话里，所以不经过 Host，记在这台设备上（按任务分开）。
// 发回之后留着、标成「已发回」，看得到哪些意见已经交代过。

export interface Comment {
  id: string;
  path: string;
  side: 'old' | 'new'; // 批在删掉的那行（旧行号）还是新加或没动的那行（新行号）
  line: number;
  code: string; // 那一行的内容，发给 agent 时带上，免得行号对不上
  text: string;
  sent: boolean;
  at: number;
}

const key = (taskId: string) => `amotask.comments.${taskId}`;
const listeners = new Set<() => void>();
const cache = new Map<string, Comment[]>();

function read(taskId: string): Comment[] {
  if (!cache.has(taskId)) {
    try {
      cache.set(taskId, JSON.parse(localStorage.getItem(key(taskId)) ?? '[]') as Comment[]);
    } catch {
      cache.set(taskId, []);
    }
  }
  return cache.get(taskId)!;
}
function write(taskId: string, list: Comment[]) {
  cache.set(taskId, list);
  if (list.length) localStorage.setItem(key(taskId), JSON.stringify(list));
  else localStorage.removeItem(key(taskId));
  for (const l of listeners) l();
}

export function useComments(taskId: string): Comment[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => read(taskId),
  );
}

export const addComment = (taskId: string, c: Omit<Comment, 'id' | 'sent' | 'at'>) =>
  write(taskId, [...read(taskId), { ...c, id: crypto.randomUUID(), sent: false, at: Date.now() }]);
export const removeComment = (taskId: string, id: string) => write(taskId, read(taskId).filter((c) => c.id !== id));
export const markSent = (taskId: string, ids: string[]) => write(taskId, read(taskId).map((c) => (ids.includes(c.id) ? { ...c, sent: true } : c)));

// 发给 agent 的那段话：每条写清楚哪个文件第几行、那一行是什么、要怎么改
export function commentsMessage(list: Comment[]): string {
  const items = list.map((c, i) =>
    [
      `${i + 1}. ${t('comments.where', { path: c.path, line: c.line, side: c.side === 'old' ? t('comments.oldSide') : '' })}`,
      c.code.trim() ? `   \`${c.code.trim()}\`` : '',
      ...c.text.trim().split('\n').map((l) => `   ${l}`),
    ].filter(Boolean).join('\n'),
  );
  return `${t('comments.intro', { n: list.length })}\n\n${items.join('\n\n')}`;
}
