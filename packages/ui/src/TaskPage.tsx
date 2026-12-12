import { useEffect, useMemo, useRef, useState } from 'react';
import type { Answer, Item, ItemOf, Session } from '@amotask/protocol';
import { ChangesTab, useChanges } from './Changes';
import { host, keyHint } from './host';
import { Markdown } from './Markdown';
import { sortItems, useStore, useTask } from './store';
import { Button, Icon } from './ui';

// 任务页：对话占满。审批和提问直接出现在对话里，点了就发一条命令。

function Approval({ item }: { item: ItemOf<'approval'> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = async (decision: 'approve' | 'deny', always = false) => {
    setBusy(true);
    const r = await (await host()).command('approval.respond', { sessionId: item.sessionId, itemId: item.id, decision, ...(always ? { always } : {}) });
    if (!r.ok) setError(r.message);
    setBusy(false);
  };
  const pending = item.state === 'pending';
  const label = { pending: '等你批准', approved: item.alwaysAllowed ? '已批准，本次会话内不再问' : '已批准', denied: '已拒绝', cancelled: '已取消' }[item.state];
  return (
    <section aria-label="审批" className={`overflow-hidden rounded-card border bg-surface ${pending ? 'border-amber-line' : 'border-line'}`}>
      <div className={`flex items-center gap-2 px-3 py-2 text-xs ${pending ? 'bg-amber-soft text-amber' : 'text-fg3'}`}>
        <span className="inline-flex items-center gap-1.5 font-semibold">
          <Icon name="shield" size={14} />
          {label}
        </span>
        <span className="min-w-0 truncate">{item.title}</span>
      </div>
      <div className="flex flex-col gap-2.5 p-3">
        <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-ctrl border border-line bg-field px-3 py-2 font-mono text-[12.5px] leading-[18px]">{item.command}</pre>
        {item.detail && item.detail !== item.command && <span className="text-xs text-fg3">{item.detail}</span>}
        {pending && (
          <div className="flex flex-wrap items-center gap-2">
            <Button kind="primary" disabled={busy} onClick={() => void answer('approve')}>批准</Button>
            {item.always && <Button disabled={busy} onClick={() => void answer('approve', true)}>本次会话内总是允许</Button>}
            <Button disabled={busy} onClick={() => void answer('deny')}>拒绝</Button>
            {error && <span className="text-xs text-red">{error}</span>}
          </div>
        )}
        {pending && item.always && <span className="break-all text-xs text-fg3">选「总是允许」后，这次会话里不再问：<span className="font-mono">{item.always}</span></span>}
      </div>
    </section>
  );
}

function QuestionCard({ item }: { item: ItemOf<'question'> }) {
  // 每个问题选中的选项，和自己写的答案
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = item.state === 'pending';

  const toggle = (qid: string, label: string, multi: boolean) =>
    setPicked((p) => {
      const now = p[qid] ?? [];
      return { ...p, [qid]: multi ? (now.includes(label) ? now.filter((x) => x !== label) : [...now, label]) : [label] };
    });
  const answersOf = (): Answer[] =>
    item.questions.map((q) => ({ id: q.id, values: [...(picked[q.id] ?? []), ...(other[q.id]?.trim() ? [other[q.id]!.trim()] : [])] }));
  const complete = answersOf().every((a) => a.values.length > 0);
  const submit = async (answers: Answer[] | null) => {
    setBusy(true);
    const r = await (await host()).command('question.answer', { sessionId: item.sessionId, itemId: item.id, answers });
    if (!r.ok) setError(r.message);
    setBusy(false);
  };
  const label = { pending: '等你回答', answered: '已回答', dismissed: '没有回答', cancelled: '已取消' }[item.state];

  return (
    <section aria-label="提问" className={`overflow-hidden rounded-card border bg-surface ${pending ? 'border-amber-line' : 'border-line'}`}>
      <div className={`flex items-center gap-1.5 px-3 py-2 text-xs font-semibold ${pending ? 'bg-amber-soft text-amber' : 'text-fg3'}`}>
        <Icon name="question" size={14} />
        {label}
      </div>
      <div className="flex flex-col gap-4 p-3">
        {item.questions.map((q) => {
          const given = item.answers?.find((a) => a.id === q.id)?.values;
          return (
            <fieldset key={q.id} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
              <legend className="mb-1 p-0 font-semibold">{q.question}</legend>
              {pending ? (
                <>
                  {q.options.map((o) => (
                    <label key={o.label} className="flex cursor-pointer items-start gap-2">
                      <input
                        type={q.multiSelect ? 'checkbox' : 'radio'}
                        name={`${item.id}:${q.id}`}
                        checked={(picked[q.id] ?? []).includes(o.label)}
                        onChange={() => toggle(q.id, o.label, q.multiSelect)}
                        className="mt-1 accent-accent"
                      />
                      <span className="flex min-w-0 flex-col">
                        <span>{o.label}</span>
                        {o.description && <span className="text-xs text-fg3">{o.description}</span>}
                      </span>
                    </label>
                  ))}
                  <input
                    type="text"
                    aria-label={`${q.question} 的其他答案`}
                    placeholder="或者写下你的答案"
                    value={other[q.id] ?? ''}
                    onChange={(e) => setOther((x) => ({ ...x, [q.id]: e.target.value }))}
                    className="h-7 rounded-ctrl border border-line bg-field px-2.5 text-fg outline-0 [[data-platform=win]_&]:h-8"
                  />
                </>
              ) : (
                <span className="text-fg2">{given?.length ? given.join('、') : '—'}</span>
              )}
            </fieldset>
          );
        })}
        {pending && (
          <div className="flex flex-wrap items-center gap-2">
            <Button kind="primary" disabled={busy || !complete} onClick={() => void submit(answersOf())}>提交</Button>
            <Button kind="ghost" disabled={busy} onClick={() => void submit(null)}>不回答</Button>
            {error && <span className="text-xs text-red">{error}</span>}
          </div>
        )}
      </div>
    </section>
  );
}

function ItemView({ item }: { item: Item }) {
  if (item.kind === 'user') return <div className="max-w-[560px] self-end whitespace-pre-wrap rounded-xl bg-bubble px-3 py-2.5">{item.text}</div>;
  if (item.kind === 'agent') return <Markdown text={item.text} />;
  if (item.kind === 'notice') return <p className="m-0 text-xs text-fg3">{item.text}</p>;
  if (item.kind === 'approval') return <Approval item={item} />;
  if (item.kind === 'question') return <QuestionCard item={item} />;
  return (
    <div className="flex min-h-[30px] items-center gap-2 rounded-card border border-line px-2.5 text-xs">
      <span className="flex text-fg3"><Icon name="file" size={14} /></span>
      <span className="whitespace-nowrap text-fg2">{item.verb}</span>
      <span className="min-w-0 flex-1 truncate font-mono">{item.target}</span>
      {item.meta && <span className="whitespace-nowrap text-fg3">{item.meta}</span>}
      {item.state === 'ok' ? <span className="flex text-green"><Icon name="check" size={14} /></span> : <span className={item.state === 'error' ? 'text-red' : 'text-fg3'}>{item.state === 'running' ? '进行中' : '没成功'}</span>}
    </div>
  );
}

// 连着的工具调用算一段。一段太长时只留最后几步，前面的折起来，免得把对话冲走。
type Block = { kind: 'item'; item: Item } | { kind: 'tools'; id: string; items: ItemOf<'tool'>[] };
function group(items: Item[]): Block[] {
  const out: Block[] = [];
  for (const item of items) {
    const last = out.at(-1);
    if (item.kind !== 'tool') out.push({ kind: 'item', item });
    else if (last?.kind === 'tools') last.items.push(item);
    else out.push({ kind: 'tools', id: item.id, items: [item] });
  }
  return out;
}

const KEEP = 2; // 折叠时留在外面的步数
function ToolRun({ items }: { items: ItemOf<'tool'>[] }) {
  const [open, setOpen] = useState(false);
  // 只多出一步就不折了，折起来反而多一行
  if (items.length <= KEEP + 1) return <>{items.map((i) => <ItemView key={i.id} item={i} />)}</>;
  const hidden = items.slice(0, -KEEP);
  const errors = hidden.filter((i) => i.state === 'error').length;
  return (
    <>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="inline-flex min-h-6 items-center gap-1 self-start rounded-ctrl text-xs text-fg3 hover:text-fg2">
        <Icon name={open ? 'down' : 'right'} size={12} />
        {open ? `收起前面的 ${hidden.length} 步` : `前面还有 ${hidden.length} 步操作`}
        {!open && errors > 0 && <span className="text-red">，其中 {errors} 步没成功</span>}
      </button>
      {(open ? items : items.slice(-KEEP)).map((i) => <ItemView key={i.id} item={i} />)}
    </>
  );
}

type Result = { ok: true } | { ok: false; message: string };

// onStart：任务还没开始时给。这时发出去的第一条消息就是具体需求，发了任务才开始。
function Composer({ session, closed, onStart, agentLabel, initial = '', canSteer = false }: { session: Session | undefined; closed: boolean; onStart?: (text: string) => Promise<Result>; agentLabel: string; initial?: string; canSteer?: boolean }) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 任务收尾之后 agent 进程已经结束，不能再接着聊
  // 断开的会话（failed）也能发：发出去会重新接上 agent
  const idle = (session?.status === 'idle' || session?.status === 'failed') && !closed;
  const working = session?.status === 'running';
  // agent 支持的话，它干活途中也能发：消息会并进它正在做的这一轮
  const steering = working && canSteer && !closed;
  const canType = (!!onStart || idle || steering) && !busy;
  const send = async () => {
    const body = text.trim();
    if (!canType || !body) return;
    setBusy(true);
    const r: Result = onStart ? await onStart(body) : await (await host()).command('session.send', { sessionId: session!.id, text: body });
    setBusy(false);
    setError(r.ok ? null : r.message);
    if (r.ok) setText('');
  };
  const stop = async () => session && (await host()).command('session.interrupt', { sessionId: session.id });
  const placeholder = closed
    ? '任务已经结束'
    : busy
    ? '正在开始…'
    : onStart
    ? `写下具体需求和验收标准。发送后 ${agentLabel} 才开始干活`
    : !session
    ? '会话还没开始'
    : steering
    ? `${agentLabel} 正在干活。可以直接补充要求，它会在下一步看到…`
    : { running: 'agent 正在干活…', waiting_approval: 'agent 在等你批准上面的操作', waiting_answer: 'agent 在等你回答上面的问题', idle: '补充要求，或直接回复 agent…', failed: '会话断开了。发一条消息接着聊…', closed: '任务已经结束' }[session.status];
  return (
    <div className="flex flex-col gap-2">
      <div className={`flex flex-col gap-2 rounded-[12px] border bg-field px-3 py-2.5 ${onStart ? 'border-accent-fg' : 'border-line'}`}>
        <textarea
          aria-label={onStart ? '具体需求' : '给 agent 的消息'}
          rows={onStart ? 4 : 2}
          autoFocus={!!onStart}
          value={text}
          placeholder={placeholder}
          disabled={!canType}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send();
          }}
          className="block w-full resize-none border-0 bg-transparent p-0 text-fg outline-0"
        />
        <div className="flex items-center gap-2">
          <span className="flex-1" />
          {working && <Button onClick={() => void stop()}>停下</Button>}
          {working && !steering ? null : onStart ? (
            <Button kind="primary" hint={keyHint('enter')} disabled={!canType || !text.trim()} onClick={() => void send()}>{initial ? '再试一次' : '发送并开始'}</Button>
          ) : (
            <>
              <span className="text-[11px] text-fg3">{keyHint('enter')} 发送</span>
              <button type="button" aria-label="发送" disabled={!canType || !text.trim()} onClick={() => void send()} className="inline-flex size-7 items-center justify-center rounded-ctrl bg-bubble text-fg2 disabled:opacity-50">
                <Icon name="up" />
              </button>
            </>
          )}
        </div>
      </div>
      {error && <span role="alert" className="text-xs text-red">{error}</span>}
    </div>
  );
}

export function TaskPage({ taskId }: { taskId: string }) {
  const task = useTask(taskId);
  const [tab, setTab] = useState<'chat' | 'changes'>('chat');
  const sessions = useStore((s) => s.sessions[taskId]);
  const agents = useStore((s) => s.agents);
  const projects = useStore((s) => s.projects);
  const session = sessions?.at(-1);
  // 还在待办、没有会话：任务只有标题，agent 还没收到任何内容
  // 上次没开始成、连会话都没有的失败任务也算：可以改一改需求再试一次
  // sessions 还是 undefined 说明会话列表还没加载完，这时不能下结论
  const notStarted = sessions !== undefined && (task?.status === 'backlog' || task?.status === 'failed') && !session;
  const agentLabel = agents.find((a) => a.id === task?.agent)?.label ?? task?.agent ?? 'agent';
  const project = task?.projectId ? projects[task.projectId] : undefined;
  const start = async (text: string) => (await host()).command('run.start', { taskId, prompt: text });
  // 选择器要返回稳定的引用（仓库里的那份对象），排序放到 useMemo 里做
  const raw = useStore((s) => (session ? s.items[session.id] : undefined));
  const items = useMemo(() => sortItems(raw), [raw]);
  const end = useRef<HTMLDivElement>(null);
  const last = items.at(-1);
  // 有新内容时滚到底
  const tail = last?.kind === 'agent' ? last.text.length : last?.kind === 'approval' || last?.kind === 'question' || last?.kind === 'tool' ? last.state : '';
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [items.length, tail]);

  // 工具调用每结束一个、任务状态每变一次，就重新算一遍改动
  const toolsDone = items.filter((i) => i.kind === 'tool' && i.state !== 'running').length;
  const refresh = `${toolsDone}:${task?.status}`;
  const { workspace, changes, problem, reload } = useChanges(taskId, refresh);
  const [openError, setOpenError] = useState<string | null>(null);
  const openIn = async (where: 'folder' | 'terminal') => {
    const r = await (await host()).command('workspace.open', { taskId, in: where });
    setOpenError(r.ok ? null : r.message);
  };
  const tabClass = (on: boolean) => `inline-flex h-9 items-center gap-1.5 border-b-2 [[data-platform=win]_&]:h-10 ${on ? 'border-accent-fg font-semibold text-fg' : 'border-transparent text-fg2'}`;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-5 border-b border-line px-4">
        <button type="button" aria-current={tab === 'chat' ? 'page' : undefined} onClick={() => setTab('chat')} className={tabClass(tab === 'chat')}>对话</button>
        <button type="button" aria-current={tab === 'changes' ? 'page' : undefined} onClick={() => setTab('changes')} className={tabClass(tab === 'changes')}>
          改动
          {!!changes?.files.length && <span className="inline-flex h-4 items-center rounded-full bg-bubble px-1.5 text-[11px] font-medium leading-none text-fg2">{changes.files.length}</span>}
        </button>
        <span className="flex-1" />
        {workspace?.branch && (workspace.status === 'active' || workspace.status === 'kept') && (
          <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-fg3">
            <span className="min-w-0 truncate font-mono text-fg2">{workspace.branch}</span>来自<span className="font-mono text-fg2">{workspace.baseBranch}</span>
          </span>
        )}
        {workspace?.mode === 'in_place' && workspace.status === 'active' && <span className="text-xs text-fg3">直接在项目目录里</span>}
        {workspace && (
          <span className="inline-flex items-center gap-0.5">
            {openError && <span role="alert" className="mr-1 text-xs text-red">{openError}</span>}
            <button type="button" aria-label="打开任务的目录" title={`打开目录 ${workspace.path}`} onClick={() => void openIn('folder')} className="inline-flex size-7 items-center justify-center rounded-ctrl text-fg3 hover:text-fg">
              <Icon name="folder" size={15} />
            </button>
            <button type="button" aria-label="在终端打开任务的目录" title="开一个终端窗口，停在任务的目录里" onClick={() => void openIn('terminal')} className="inline-flex size-7 items-center justify-center rounded-ctrl text-fg3 hover:text-fg">
              <Icon name="terminal" size={15} />
            </button>
          </span>
        )}
      </div>
      {tab === 'changes' && task ? (
        <ChangesTab task={task} workspace={workspace} changes={changes} refresh={refresh} onDone={reload} />
      ) : (
      <>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-4">
        <div className="mx-auto flex w-full max-w-[760px] flex-col gap-3.5">
          {session && (
            <span className="inline-flex items-center gap-1.5 text-xs text-fg3">
              <Icon name="spark" size={13} />
              {agents.find((a) => a.id === session.agent)?.label ?? session.agent}
              {session.cwd && <span className="min-w-0 truncate font-mono">· {session.cwd}</span>}
            </span>
          )}
          {group(items).map((b) => (b.kind === 'tools' ? <ToolRun key={b.id} items={b.items} /> : <ItemView key={b.item.id} item={b.item} />))}
          {!items.length && problem && <p role="alert" className="m-0 text-red">工作区没准备成，任务没有开始。{problem}</p>}
          {!items.length && !problem && notStarted && task?.status === 'failed' && <p role="alert" className="m-0 text-red">上次没开始成。可以在下面改一改需求再试一次。</p>}
          {!items.length && !problem && notStarted && task?.status === 'backlog' && (
            <div className="flex flex-col gap-1.5 rounded-[8px] border border-line bg-surface px-3.5 py-3">
              <span className="font-semibold">任务还没开始</span>
              <span className="text-fg2">现在只有标题，{agentLabel} 还没收到任何内容。在下面写下具体需求，发送后它才开始干活。</span>
              <span className="break-all text-xs text-fg3">
                {agentLabel}
                {project && <> · 项目 <span className="font-mono">{project.path}</span> · {task?.workspaceMode === 'worktree' ? '在独立的 worktree 里干活' : '直接在项目目录里干活'}</>}
              </span>
            </div>
          )}
          {!items.length && !problem && !notStarted && <p className="m-0 text-xs text-fg3">这个任务还没有会话。</p>}
          <div ref={end} />
        </div>
      </div>
      <div className="px-5 pb-4 pt-3">
        <div className="mx-auto w-full max-w-[760px]"><Composer key={notStarted ? 'start' : 'chat'} session={session} closed={task?.status === 'done' || task?.status === 'cancelled'} onStart={notStarted ? start : undefined} agentLabel={agentLabel} initial={notStarted ? task?.need : ''} canSteer={agents.find((a) => a.id === session?.agent)?.steer} /></div>
      </div>
      </>
      )}
    </div>
  );
}
