import { useEffect, useMemo, useRef, useState } from 'react';
import type { Item, ItemOf, Session } from '@amotask/protocol';
import { host, keyHint } from './host';
import { sortItems, useStore } from './store';
import { Button, Icon } from './ui';

// 任务页：对话占满。审批直接出现在对话里，点了就发一条 approval.respond 命令。

function Approval({ item }: { item: ItemOf<'approval'> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = async (decision: 'approve' | 'deny') => {
    setBusy(true);
    const r = await (await host()).command('approval.respond', { sessionId: item.sessionId, itemId: item.id, decision });
    if (!r.ok) setError(r.message);
    setBusy(false);
  };
  const pending = item.state === 'pending';
  return (
    <section aria-label="审批" className={`overflow-hidden rounded-card border bg-surface ${pending ? 'border-amber-line' : 'border-line'}`}>
      <div className={`flex items-center gap-2 px-3 py-2 text-xs ${pending ? 'bg-amber-soft text-amber' : 'text-fg3'}`}>
        <span className="inline-flex items-center gap-1.5 font-semibold">
          <Icon name="shield" size={14} />
          {pending ? '等你批准' : item.state === 'approved' ? '已批准' : '已拒绝'}
        </span>
        <span>{item.title}</span>
      </div>
      <div className="flex flex-col gap-2.5 p-3">
        <pre className="m-0 whitespace-pre-wrap rounded-ctrl border border-line bg-field px-3 py-2 font-mono text-[12.5px] leading-[18px]">{item.command}</pre>
        {pending && (
          <div className="flex flex-wrap items-center gap-2">
            <Button kind="primary" disabled={busy} onClick={() => void answer('approve')}>批准</Button>
            <Button disabled={busy} onClick={() => void answer('deny')}>拒绝</Button>
            {error && <span className="text-xs text-red">{error}</span>}
          </div>
        )}
      </div>
    </section>
  );
}

function ItemView({ item }: { item: Item }) {
  if (item.kind === 'user') return <div className="max-w-[560px] self-end whitespace-pre-wrap rounded-xl bg-bubble px-3 py-2.5">{item.text}</div>;
  if (item.kind === 'agent') return <p className="m-0 whitespace-pre-wrap text-pretty">{item.text}</p>;
  if (item.kind === 'notice') return <p className="m-0 text-xs text-fg3">{item.text}</p>;
  if (item.kind === 'approval') return <Approval item={item} />;
  return (
    <div className="flex min-h-[30px] items-center gap-2 rounded-card border border-line px-2.5 text-xs">
      <span className="flex text-fg3"><Icon name="file" size={14} /></span>
      <span className="whitespace-nowrap text-fg2">{item.verb}</span>
      <span className="min-w-0 flex-1 truncate font-mono">{item.target}</span>
      {item.meta && <span className="whitespace-nowrap text-fg3">{item.meta}</span>}
      {item.state === 'ok' ? <span className="flex text-green"><Icon name="check" size={14} /></span> : <span className="text-fg3">{item.state === 'running' ? '进行中' : '出错'}</span>}
    </div>
  );
}

function Composer({ session }: { session: Session | undefined }) {
  const [text, setText] = useState('');
  const idle = session?.status === 'idle';
  const send = async () => {
    if (!session || !idle || !text.trim()) return;
    const r = await (await host()).command('session.send', { sessionId: session.id, text: text.trim() });
    if (r.ok) setText('');
  };
  const placeholder = !session ? '会话还没开始' : session.status === 'waiting_approval' ? 'agent 在等你批准上面的命令' : idle ? '补充要求，或直接回复 agent…' : 'agent 正在干活…';
  return (
    <div className="flex flex-col gap-2 rounded-[12px] border border-line bg-field px-3 py-2.5">
      <textarea
        aria-label="给 agent 的消息"
        rows={2}
        value={text}
        placeholder={placeholder}
        disabled={!idle}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send();
        }}
        className="block w-full resize-none border-0 bg-transparent p-0 text-fg outline-0"
      />
      <div className="flex items-center gap-2">
        <span className="flex-1" />
        <span className="text-[11px] text-fg3">{keyHint('enter')} 发送</span>
        <button type="button" aria-label="发送" disabled={!idle || !text.trim()} onClick={() => void send()} className="inline-flex size-7 items-center justify-center rounded-ctrl bg-bubble text-fg2 disabled:opacity-50">
          <Icon name="up" />
        </button>
      </div>
    </div>
  );
}

export function TaskPage({ taskId }: { taskId: string }) {
  const sessions = useStore((s) => s.sessions[taskId]);
  const session = sessions?.at(-1);
  // 选择器要返回稳定的引用（仓库里的那份对象），排序放到 useMemo 里做
  const raw = useStore((s) => (session ? s.items[session.id] : undefined));
  const items = useMemo(() => sortItems(raw), [raw]);
  const end = useRef<HTMLDivElement>(null);
  const last = items.at(-1);
  // 有新内容时滚到底
  const tail = last?.kind === 'agent' ? last.text.length : last?.kind === 'approval' ? last.state : '';
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [items.length, tail]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-4">
        <div className="mx-auto flex w-full max-w-[760px] flex-col gap-3.5">
          {session && (
            <span className="inline-flex items-center gap-1.5 text-xs text-fg3">
              <Icon name="spark" size={13} />
              {session.agent}
            </span>
          )}
          {items.map((item) => <ItemView key={item.id} item={item} />)}
          {!items.length && <p className="m-0 text-xs text-fg3">这个任务还没有会话。</p>}
          <div ref={end} />
        </div>
      </div>
      <div className="px-5 pb-4 pt-3">
        <div className="mx-auto w-full max-w-[760px]"><Composer session={session} /></div>
      </div>
    </div>
  );
}
