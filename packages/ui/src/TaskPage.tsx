import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Answer, Item, ItemOf, ModelOption, PrepStep, Session, Task, Workspace } from '@amotask/protocol';
import { ChangesTab, useChanges, type Changes } from './Changes';
import { host, isMac, keyHint } from './host';
import { formatDate, t, tr, type MsgKey } from './i18n';
import { Markdown } from './Markdown';
import { TerminalTab } from './Terminal';
import { platformIcon } from './Org';
import { Header } from './Shell';
import { remember } from './prefs';
import { deviceLabel, hostFor, modelsKey, prettyModel, resumeTask, sortItems, useAgentsFor, useCanOperate, useDevice, useDeviceLabel, useRemote, useStore, useTask, useTilde, type TaskTab } from './store';
import { Button, Chip, Dialog, Icon, IconButton, Menu, Mono, Popup, Ring, STATUS, deviceIcon, order, type IconName } from './ui';

// 任务页（D31）：对话一直在中间，改动、终端、信息在右边的面板里，面板能拖宽、能收起。审批和提问直接出现在对话里，点了就发一条命令。

const TOOL_ICON: Record<string, IconName> = { 搜索: 'search', 查找文件: 'search', 搜索网页: 'search', 运行: 'terminal', 打开网页: 'comment', 交给子代理: 'spark', '交给子 agent': 'spark', 更新待办: 'check' };

// ---------- 审批 ----------
// taskId：答复要发给任务所在的那台设备。canAnswer：别的设备上的任务，轮不到我答时只看不点
function Approval({ item, agentLabel, workspace, taskId, canAnswer = true }: { item: ItemOf<'approval'>; agentLabel: string; workspace: Workspace | null; taskId: string; canAnswer?: boolean }) {
  const tilde = useTilde();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [denying, setDenying] = useState(false);
  const [note, setNote] = useState('');
  const answer = async (decision: 'approve' | 'deny', o: { always?: boolean; note?: string } = {}) => {
    setBusy(true);
    const r = await (await hostFor(taskId)).command('approval.respond', { sessionId: item.sessionId, itemId: item.id, decision, ...(o.always ? { always: true } : {}), ...(o.note?.trim() ? { note: o.note.trim() } : {}) });
    if (!r.ok) setError(r.message);
    setBusy(false);
  };
  const pending = item.state === 'pending';
  const canAct = pending && canAnswer;
  const label = { pending: t('approval.pending'), approved: item.alwaysAllowed ? t('approval.approvedAlways') : t('approval.approved'), denied: t('approval.denied'), cancelled: t('approval.cancelled') }[item.state];
  // 在哪里执行：用 worktree 的任务在它自己的目录里，直接在项目目录里干活的就在项目目录里
  const where = workspace?.status === 'active' ? (workspace.mode === 'worktree' ? 'approval.inWorktree' : 'approval.inProject') : null;

  return (
    <section aria-label={label} className={`overflow-hidden rounded-card border bg-surface ${pending ? 'border-amber-line' : 'border-line'}`}>
      <div className={`flex items-center gap-2 px-3 py-2 text-[length:var(--fs2)] ${pending ? 'bg-amber-soft text-amber' : 'text-fg3'}`}>
        <span className="inline-flex items-center gap-1.5 font-semibold"><Icon name="shield" size={14} />{label}</span>
        <span className="min-w-0 truncate">{t('approval.wants', { agent: agentLabel, what: item.title })}</span>
      </div>
      <div className="flex flex-col gap-2.5 p-3">
        <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-ctrl border border-line bg-field px-3 py-[9px] font-mono text-[12.5px] leading-[18px]">{item.command}</pre>
        {item.detail && item.detail !== item.command && <span className="text-[length:var(--fs2)] text-fg3">{item.detail}</span>}
        {pending && where && workspace && <span className="break-all text-[length:var(--fs2)] text-fg3">{tr(where, { path: <Mono className="text-fg2">{tilde(workspace.path)}</Mono> })}</span>}
        {item.state === 'denied' && item.note && <span className="text-[length:var(--fs2)] text-fg2">{t('approval.yourNote', { note: item.note })}</span>}
        {canAct && !denying && (
          <div className="flex flex-wrap items-center gap-2">
            <Button kind="primary" hint={keyHint('enter')} disabled={busy} onClick={() => void answer('approve')}>{t('approval.approve')}</Button>
            {item.always && (
              <Button disabled={busy} title={t('approval.alwaysHint', { what: item.always })} onClick={() => void answer('approve', { always: true })}>
                {t('approval.always', { what: item.always })}
              </Button>
            )}
            <Button kind="ghost" disabled={busy} onClick={() => setDenying(true)}>{t('approval.denyWithNote')}</Button>
          </div>
        )}
        {canAct && denying && (
          <div className="flex flex-col gap-2">
            <textarea
              rows={2}
              autoFocus
              aria-label={t('approval.noteLabel')}
              placeholder={t('approval.notePlaceholder', { agent: agentLabel })}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="block w-full resize-none rounded-ctrl border border-line bg-field px-2.5 py-1.5 text-fg outline-0"
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button kind="danger" disabled={busy} onClick={() => void answer('deny', { note })}>{t('approval.deny')}</Button>
              <Button kind="ghost" disabled={busy} onClick={() => setDenying(false)}>{t('common.cancel')}</Button>
            </div>
          </div>
        )}
        {error && <span role="alert" className="text-[length:var(--fs2)] text-red">{error}</span>}
      </div>
    </section>
  );
}

// ---------- 提问 ----------
function QuestionCard({ item, taskId, canAnswer = true }: { item: ItemOf<'question'>; taskId: string; canAnswer?: boolean }) {
  // 每个问题选中的选项，和自己写的答案
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = (qid: string, label: string, multi: boolean) =>
    setPicked((p) => {
      const now = p[qid] ?? [];
      return { ...p, [qid]: multi ? (now.includes(label) ? now.filter((x) => x !== label) : [...now, label]) : [label] };
    });
  const answersOf = (): Answer[] => item.questions.map((q) => ({ id: q.id, values: [...(picked[q.id] ?? []), ...(other[q.id]?.trim() ? [other[q.id]!.trim()] : [])] }));
  const complete = answersOf().every((a) => a.values.length > 0);
  const submit = async (answers: Answer[] | null) => {
    setBusy(true);
    const r = await (await hostFor(taskId)).command('question.answer', { sessionId: item.sessionId, itemId: item.id, answers });
    if (!r.ok) setError(r.message);
    setBusy(false);
  };

  // 已经答过的：照设计稿收成一张小卡片，问题和你的回答各一行
  if (item.state !== 'pending') {
    return (
      <div className="flex flex-col gap-2 rounded-card border border-line bg-surface px-3 py-2.5">
        {item.questions.map((q) => {
          const given = item.answers?.find((a) => a.id === q.id)?.values;
          return (
            <div key={q.id} className="flex gap-2.5">
              <span className="mt-0.5 flex text-fg3"><Icon name="question" size={15} /></span>
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-fg2">{q.question}</span>
                <span>
                  <span className="text-[length:var(--fs2)] text-fg3">{t('question.yourAnswer')}　</span>
                  {item.state === 'answered' && given?.length ? given.join('、') : <span className="text-fg3">{item.state === 'cancelled' ? t('question.cancelled') : t('question.dismissed')}</span>}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <section aria-label={t('question.pending')} className="overflow-hidden rounded-card border border-amber-line bg-surface">
      <div className="flex items-center gap-1.5 bg-amber-soft px-3 py-2 text-[length:var(--fs2)] font-semibold text-amber">
        <Icon name="question" size={14} />
        {t('question.pending')}
      </div>
      <div className="flex flex-col gap-4 p-3">
        {item.questions.map((q) => (
          <fieldset key={q.id} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
            <legend className="mb-1 p-0 font-semibold">{q.question}</legend>
            {q.options.map((o) => (
              <label key={o.label} className="flex cursor-pointer items-start gap-2">
                <input type={q.multiSelect ? 'checkbox' : 'radio'} name={`${item.id}:${q.id}`} checked={(picked[q.id] ?? []).includes(o.label)} onChange={() => toggle(q.id, o.label, q.multiSelect)} className="mt-1 accent-accent" />
                <span className="flex min-w-0 flex-col">
                  <span>{o.label}</span>
                  {o.description && <span className="text-[length:var(--fs2)] text-fg3">{o.description}</span>}
                </span>
              </label>
            ))}
            <input
              type="text"
              aria-label={t('question.otherLabel', { q: q.question })}
              placeholder={t('question.otherPlaceholder')}
              value={other[q.id] ?? ''}
              onChange={(e) => setOther((x) => ({ ...x, [q.id]: e.target.value }))}
              className="h-[var(--ctrl-h)] rounded-ctrl border border-line bg-field px-2.5 text-fg outline-0"
            />
          </fieldset>
        ))}
        <div className="flex flex-wrap items-center gap-2">
          <Button kind="primary" disabled={busy || !complete || !canAnswer} onClick={() => void submit(answersOf())}>{t('question.submit')}</Button>
          <Button kind="ghost" disabled={busy || !canAnswer} onClick={() => void submit(null)}>{t('question.skip')}</Button>
          {error && <span role="alert" className="text-[length:var(--fs2)] text-red">{error}</span>}
        </div>
      </div>
    </section>
  );
}

// ---------- 工具调用：连着的几步合在一个框里，一步一行 ----------
function ToolRow({ item, first }: { item: ItemOf<'tool'>; first: boolean }) {
  return (
    <div className={`flex min-h-[30px] items-center gap-2 px-2.5 text-[length:var(--fs2)] ${first ? '' : 'border-t border-line'}`}>
      <span className="flex text-fg3"><Icon name={TOOL_ICON[item.verb] ?? 'file'} size={14} /></span>
      <span className="whitespace-nowrap text-fg2">{item.verb}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-fg">{item.target}</span>
      {item.meta && <span className="whitespace-nowrap text-fg3">{item.meta}</span>}
      {item.state === 'ok' && <span className="flex text-green" title={t('tool.ok')}><Icon name="check" size={14} /></span>}
      {item.state === 'error' && <span className="flex text-red" title={t('tool.error')}><Icon name="x" size={14} /></span>}
      {item.state === 'running' && <span className="whitespace-nowrap text-fg3">{t('tool.running')}</span>}
    </div>
  );
}

// 一段太长时只留最后几步，前面的折起来，免得把对话冲走
const KEEP = 2;
function ToolRun({ items }: { items: ItemOf<'tool'>[] }) {
  const [open, setOpen] = useState(false);
  const fold = items.length > KEEP + 1;
  const hidden = fold ? items.slice(0, -KEEP) : [];
  const errors = hidden.filter((i) => i.state === 'error').length;
  const shown = fold && !open ? items.slice(-KEEP) : items;
  return (
    <div className="overflow-hidden rounded-card border border-line">
      {fold && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-[30px] w-full items-center gap-1.5 px-2.5 text-left text-[length:var(--fs2)] text-fg3 hover:text-fg2">
          <Icon name={open ? 'down' : 'right'} size={12} />
          {open ? t('tool.collapse', { n: hidden.length }) : t('tool.more', { n: hidden.length })}
          {!open && errors > 0 && <span className="text-red">{t('tool.moreErrors', { n: errors })}</span>}
        </button>
      )}
      {shown.map((i, n) => <ToolRow key={i.id} item={i} first={!fold && n === 0} />)}
    </div>
  );
}

// 把会话内容排成一块块：工具调用合并，agent 每一轮开头标上是谁在说话
type Block = { kind: 'item'; item: Item } | { kind: 'tools'; id: string; items: ItemOf<'tool'>[] } | { kind: 'who'; id: string };
function blocks(items: Item[]): Block[] {
  const out: Block[] = [];
  let needWho = true;
  for (const item of items) {
    if (item.kind === 'user') needWho = true;
    else if (item.kind !== 'notice' && needWho) {
      out.push({ kind: 'who', id: `who:${item.id}` });
      needWho = false;
    }
    const last = out.at(-1);
    if (item.kind !== 'tool') out.push({ kind: 'item', item });
    else if (last?.kind === 'tools') last.items.push(item);
    else out.push({ kind: 'tools', id: item.id, items: [item] });
  }
  return out;
}

// ---------- 准备工作区 ----------
const PREP_LABEL: Record<PrepStep['step'], MsgKey> = { fetch: 'prep.fetch', worktree: 'prep.worktree', copy: 'prep.copy', setup: 'prep.setup' };
function StepMark({ state }: { state: PrepStep['state'] }) {
  if (state === 'done') return <span className="flex text-green"><Icon name="check" size={14} /></span>;
  if (state === 'warn') return <span className="flex text-accent-fg"><Icon name="info" size={14} /></span>;
  if (state === 'failed') return <span className="flex text-red"><Icon name="x" size={14} /></span>;
  if (state === 'running') return <span className="flex size-3.5 items-center justify-center"><span className="size-2 animate-pulse rounded-full bg-accent-fg" /></span>;
  if (state === 'skipped' || state === 'cancelled') return <span className="flex size-3.5 items-center justify-center text-fg3">–</span>;
  return <span className="flex size-3.5 items-center justify-center"><Ring /></span>;
}

// 准备工作区的过程。准备中：一步步显示，能取消，setup 在跑时自动展开它的输出。
// 准备完了：只在有要注意的事（本地分支落后、连不上远端、setup 没跑成功）时留一张卡片；取消了就说一句怎么重来
function Preparation({ task, remote = false }: { task: Task; remote?: boolean }) {
  const live = useStore((s) => s.prep[task.id]);
  const [prep, setPrep] = useState<{ steps: PrepStep[]; log: string; running: boolean } | null>(null);
  const [showLog, setShowLog] = useState<boolean | null>(null); // null：跟着走（setup 在跑就展开）
  const [cancelling, setCancelling] = useState(false);
  const logBox = useRef<HTMLPreElement>(null);
  const preparing = task.status === 'preparing';
  // 准备中每秒取一次（主要是 setup 的输出）；步骤的变化另外有事件实时推过来
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const r = await (await hostFor(task.id)).query('workspace.preparation', { taskId: task.id }).then((x) => x.data, () => null);
      if (alive) setPrep(r);
    };
    void load();
    const timer = preparing ? setInterval(() => void load(), 1000) : undefined;
    if (!preparing) setCancelling(false);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [task.id, preparing]);
  const log = prep?.log ?? '';
  useEffect(() => {
    if (logBox.current) logBox.current.scrollTop = logBox.current.scrollHeight;
  }, [log]);

  const steps = (preparing ? (live ?? prep?.steps) : (prep?.steps ?? live)) ?? [];
  if (!steps.length) return preparing ? <p className="m-0 text-[length:var(--fs2)] text-fg3">{t('prep.title')}…</p> : null;
  const warns = steps.filter((s) => s.state === 'warn' || s.state === 'failed');
  if (!preparing && steps.some((s) => s.state === 'cancelled')) return task.status === 'backlog' ? <p className="m-0 text-[length:var(--fs2)] text-fg3">{t('prep.cancelledHint')}</p> : null;
  if (!preparing && !warns.length) return null;
  const setupRunning = steps.some((s) => s.step === 'setup' && s.state === 'running');
  const logOpen = showLog ?? (preparing && setupRunning);
  const cancel = async () => {
    setCancelling(true);
    const r = await (await hostFor(task.id)).command('workspace.cancelPrepare', { taskId: task.id });
    if (!r.ok) setCancelling(false);
  };
  return (
    <div className="flex flex-col gap-2.5 rounded-card border border-line bg-surface px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 font-semibold">{preparing ? t('prep.title') : t('prep.doneTitle')}</span>
        {task.projectId && !remote && <Button small kind="ghost" icon="gear" onClick={() => useStore.getState().setProjectSettings(task.projectId!)}>{t('prep.settings')}</Button>}
        {preparing && <Button small disabled={cancelling} onClick={() => void cancel()}>{cancelling ? t('prep.cancelling') : t('prep.cancel')}</Button>}
      </div>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {(preparing ? steps : warns).map((s) => (
          <li key={s.step} className="flex gap-2">
            <span className="mt-[3px]"><StepMark state={s.state} /></span>
            <span className="flex min-w-0 flex-col">
              <span className={s.state === 'pending' || s.state === 'skipped' ? 'text-fg3' : ''}>{t(PREP_LABEL[s.step])}</span>
              {s.detail && <span className={`break-words text-[length:var(--fs2)] ${s.state === 'warn' ? 'text-fg2' : s.state === 'failed' ? 'text-red' : 'text-fg3'}`}>{s.detail}</span>}
            </span>
          </li>
        ))}
      </ul>
      {log && (
        <div className="flex flex-col gap-1.5">
          <button type="button" onClick={() => setShowLog(!logOpen)} className="w-fit rounded-ctrl text-[length:var(--fs2)] text-accent-fg hover:underline">{logOpen ? t('prep.hideLog') : t('prep.showLog')}</button>
          {logOpen && <pre ref={logBox} className="m-0 max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-ctrl border border-line bg-field px-2.5 py-2 font-mono text-xs leading-5 text-fg2">{log}</pre>}
        </div>
      )}
    </div>
  );
}

// ---------- 图片 ----------
// 消息里附的图片：显示成小缩略图。图片本身向 Host 取一次，记在这里
const imageCache = new Map<string, Promise<string | null>>();
function imageUrl(id: string, taskId: string): Promise<string | null> {
  if (!imageCache.has(id)) imageCache.set(id, (async () => {
    const r = await (await hostFor(taskId)).query('attachment.get', { id }).then((x) => x.data, () => null);
    return r ? `data:${r.mediaType};base64,${r.data}` : null;
  })());
  return imageCache.get(id)!;
}
function Thumb({ id, taskId }: { id: string; taskId: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    void imageUrl(id, taskId).then(setUrl);
  }, [id, taskId]);
  return url ? <a href={url} target="_blank" rel="noreferrer"><img src={url} alt="" className="size-16 rounded-[6px] border border-line object-cover" /></a> : <span className="size-16 rounded-[6px] border border-line bg-field" />;
}

// 输入框里选好、还没发出去的图片
interface Picked { mediaType: string; data: string; url: string; name: string }
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_IMAGES = 5;
const MAX_BYTES = 5 * 1024 * 1024;
const readImage = (file: File): Promise<Picked> =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const url = String(r.result);
      resolve({ mediaType: file.type, data: url.slice(url.indexOf(',') + 1), url, name: file.name });
    };
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

// ---------- 输入框 ----------
type Result = { ok: true } | { ok: false; message: string };

// 模型和权限模式的名字。认不得的就直接显示 id
// 模型的名字：在 agent 给的列表里就用列表上的（默认那一项写明指向哪个模型）；不在列表里的（以前选的别名）首字母大写
const modelLabel = (id: string, list: ModelOption[] | undefined) => {
  const m = list?.find((x) => x.id === id);
  if (m?.isDefault || (!m && id === 'default')) return m?.label ? t('model.defaultIs', { model: m.label }) : t('model.default');
  return m?.label ?? id[0]!.toUpperCase() + id.slice(1);
};

// 输入框底下那一行的选项：权限怎么给在左边，用哪个模型、想多深在右边。agent 没声明就不显示；模型列表还没取到时也先不显示
// 权限模式的名字和说明由 agent 的适配器给，各家不一样
type Choice = { id: string; label: string; description: string };
// agents：任务还没开始、而且有别的 agent 可换时才给（开始之后换 agent 要交接，在「更多」菜单里）
// models 里的 short：收起来时显示的短名字
export interface Tuning { agents: { value: string; label: string }[]; agent: string; onAgent(v: string): void; models: { value: string; label: string; group?: string; short?: string }[]; modes: Choice[]; efforts: Choice[]; model: string; mode: string; effort: string; onModel(v: string): void; onMode(v: string): void; onEffort(v: string): void }

// 输入框最多长到这么高，再多就在里面滚
const COMPOSER_MAX = 240;

// onStart：任务还没开始时给。这时发出去的第一条消息就是具体需求，发了任务才开始。
// blocked：现在不能在这里发消息的原因（别的设备上的任务轮不到我操作、还没送到、连不上主机），显示在输入框里
// context：贴在输入框上沿的一行（这个任务在哪台设备、哪个项目、哪个分支上干活）
// startHint、startLabel：onStart 不是「开始任务」而是别的（重新打开一个完成的任务）时，输入框里的提示和发送按钮叫什么
function Composer({ session, closed, onStart, agentLabel, initial = '', canSteer = false, tuning, canAttach = false, preparing = false, blocked, context, startHint, startLabel }: {
  preparing?: boolean; session: Session | undefined; closed: boolean; onStart?: (text: string, attachments?: string[]) => Promise<Result>; agentLabel: string; initial?: string; canSteer?: boolean; tuning?: Tuning; canAttach?: boolean; blocked?: string; context?: ReactNode; startHint?: string; startLabel?: string;
}) {
  const [text, setText] = useState(initial);
  // 输入框跟着内容长高。宽度变了（拖右边的面板、面板盖住对话又回来）折行会变，也重新量一遍
  const area = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const fit = () => {
      el.style.height = 'auto';
      if (el.scrollHeight) el.style.height = `${Math.min(el.scrollHeight, COMPOSER_MAX)}px`;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text]);
  const [picked, setPicked] = useState<Picked[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 断开的会话（failed）也能发：发出去会重新接上 agent。任务收尾之后不能再聊。
  const idle = (session?.status === 'idle' || session?.status === 'failed') && !closed;
  const working = session?.status === 'running';
  // agent 支持的话，它干活途中也能发：消息会并进它正在做的这一轮
  const steering = working && canSteer && !closed;
  const canType = (!!onStart || idle || steering) && !busy && !blocked;
  // 附图片：从文件选，或者直接粘贴进输入框
  const addFiles = async (files: Iterable<File>) => {
    const list = [...files].filter((f) => IMAGE_TYPES.includes(f.type));
    if (!list.length) return;
    if (list.some((f) => f.size > MAX_BYTES)) return setError(t('composer.imageTooBig'));
    const more = await Promise.all(list.map(readImage));
    setPicked((p) => [...p, ...more].slice(0, MAX_IMAGES));
    setError(null);
  };
  const send = async () => {
    const body = text.trim();
    if (!canType || !body) return;
    setBusy(true);
    // 先把图片一张张传上去，拿到编号，再发消息
    const h = await host();
    const ids: string[] = [];
    for (const p of picked) {
      const up = await h.command('attachment.add', { mediaType: p.mediaType as 'image/png', data: p.data });
      if (!up.ok) {
        setBusy(false);
        return setError(up.message);
      }
      ids.push(up.data.id);
    }
    const attachments = ids.length ? ids : undefined;
    const r: Result = onStart ? await onStart(body, attachments) : await (await hostFor(session!.taskId)).command('session.send', { sessionId: session!.id, text: body, ...(attachments ? { attachments } : {}) });
    setBusy(false);
    setError(r.ok ? null : r.message);
    if (r.ok) {
      setText('');
      setPicked([]);
    }
  };
  const stop = async () => session && (await hostFor(session.taskId)).command('session.interrupt', { sessionId: session.id });
  const placeholder = closed
    ? t('composer.closed')
    : blocked
      ? blocked
    : preparing
      ? t('composer.preparing', { agent: agentLabel })
      : busy
      ? t('composer.starting')
      : onStart
        ? (startHint ?? t('composer.firstNeed'))
        : !session
          ? t('composer.noSession')
          : steering
            ? t('composer.steer', { agent: agentLabel })
            : {
                running: t('composer.running', { agent: agentLabel }),
                waiting_approval: t('composer.waitingApproval', { agent: agentLabel }),
                waiting_answer: t('composer.waitingAnswer', { agent: agentLabel }),
                idle: t('composer.idle'),
                failed: t('composer.failed'),
                closed: t('composer.closed'),
              }[session.status];

  const canSend = canType && !!text.trim();
  const sendLabel = onStart ? (startLabel ?? (initial ? t('composer.retry') : t('composer.sendAndStart'))) : t('composer.send');
  const round = 'inline-flex size-[var(--ctrl-h)] shrink-0 items-center justify-center rounded-full';

  return (
    <div className="flex flex-col gap-2">
      {/* 外面一层是上沿那一行的底色，输入框压在它下半边：看起来像输入框上面贴着一张标签 */}
      <div className="rounded-[calc(var(--radius-card)+8px)] bg-surface">
        {context}
        <div className="flex flex-col gap-1 rounded-[calc(var(--radius-card)+8px)] border border-line bg-raised px-2 pb-2 pt-3 focus-within:border-fg3/70">
          {picked.length > 0 && (
            <div className="flex flex-wrap gap-2 px-1.5 pb-1">
              {picked.map((p, i) => (
                <span key={i} className="relative">
                  <img src={p.url} alt={p.name} className="size-14 rounded-[6px] border border-line object-cover" />
                  <button type="button" aria-label={t('composer.removeImage')} onClick={() => setPicked((x) => x.filter((_, j) => j !== i))} className="absolute -right-1.5 -top-1.5 inline-flex size-[18px] items-center justify-center rounded-full border border-line bg-raised text-fg2 hover:text-fg">
                    <Icon name="x" size={10} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <textarea
            ref={area}
            onPaste={(e) => {
              if (!canAttach) return;
              const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
              if (files.length) {
                e.preventDefault();
                void addFiles(files);
              }
            }}
            aria-label={onStart ? t('composer.needLabel') : t('composer.label', { agent: agentLabel })}
            rows={1}
            autoFocus={!!onStart && !startLabel}
            value={text}
            placeholder={placeholder}
            disabled={!canType}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              // 回车直接发送；Ctrl+回车（mac 上 ⌘+回车也算）和 Shift+回车换行。输入法正在选字时的回车不算
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
              if (e.shiftKey || e.altKey) return; // 浏览器自己会换行
              e.preventDefault();
              e.stopPropagation();
              if (!(e.ctrlKey || e.metaKey)) return void send();
              // 带 Ctrl 的回车浏览器不会自己换行：在光标处插一个。execCommand 能保住撤销记录，不行再直接改
              const el = e.currentTarget;
              if (document.execCommand?.('insertText', false, '\n')) return;
              const at = el.selectionStart;
              setText(el.value.slice(0, at) + '\n' + el.value.slice(el.selectionEnd));
              requestAnimationFrame(() => el.setSelectionRange(at + 1, at + 1));
            }}
            style={{ maxHeight: COMPOSER_MAX }}
            className={`block w-full resize-none border-0 bg-transparent px-1.5 py-0 text-fg outline-0 ${closed ? '' : 'min-h-10'}`}
          />
          {/* 底下一行：左边是附图片和权限怎么给，右边是模型、想多深，最后是停下和发送。任务结束了就不要这一行。
              窄到一行放不下时，右边那一组整个落到下一行、仍然靠右，不把每个选项都挤成省略号 */}
          {!closed && (
            <div className="flex flex-wrap items-center justify-end gap-x-0.5 gap-y-1">
              <div className="mr-auto flex min-w-0 items-center gap-0.5">
                {canAttach && (
                  <>
                    <IconButton icon="plus" label={t('composer.attach')} disabled={!canType || picked.length >= MAX_IMAGES} onClick={() => fileInput.current?.click()} className="!rounded-full hover:bg-sel" />
                    <input ref={fileInput} type="file" accept={IMAGE_TYPES.join(',')} multiple hidden onChange={(e) => { void addFiles(e.target.files ?? []); e.target.value = ''; }} />
                  </>
                )}
                {tuning && tuning.modes.length > 1 && (
                  <Popup plain label={t('composer.mode')} title={tuning.modes.find((m) => m.id === tuning.mode)?.description} value={tuning.mode} onChange={tuning.onMode} options={tuning.modes.map((m) => ({ value: m.id, label: m.label }))} />
                )}
              </div>
              <div className="flex min-w-0 items-center gap-0.5">
                {tuning && tuning.agents.length > 1 && (
                  <Popup plain icon="spark" label={t('composer.agent')} value={tuning.agent} onChange={tuning.onAgent} options={tuning.agents} />
                )}
                {tuning && tuning.models.length > 1 && (
                  <Popup plain label={t('composer.model')} value={tuning.model} onChange={tuning.onModel} options={tuning.models} />
                )}
                {tuning && tuning.efforts.length > 1 && (
                  <Popup plain label={t('composer.effort')} title={tuning.efforts.find((m) => m.id === tuning.effort)?.description} value={tuning.effort} onChange={tuning.onEffort} options={tuning.efforts.map((m) => ({ value: m.id, label: m.label }))} />
                )}
                {working && !blocked && (
                  <button type="button" aria-label={t('composer.stop')} title={t('composer.stop')} onClick={() => void stop()} className={`${round} ml-1 bg-fg text-window hover:opacity-85`}>
                    <Icon name="stop" />
                  </button>
                )}
                {/* agent 在干活、又不能中途插话时，只有「停下」 */}
                {!(working && !steering) && (
                  <button
                    type="button"
                    aria-label={sendLabel}
                    title={`${sendLabel}（${t('composer.sendHint', { key: keyHint('newline') })}）`}
                    disabled={!canSend}
                    onClick={() => void send()}
                    className={`${round} ml-1 bg-accent text-on-accent disabled:opacity-40`}
                  >
                    <Icon name="up" />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
      {error && <span role="alert" className="px-1 text-[length:var(--fs2)] text-red">{error}</span>}
    </div>
  );
}

// ---------- 信息 ----------
function InfoTab({ task, workspace, agentLabel }: { task: Task; workspace: Workspace | null; agentLabel: string }) {
  const project = useStore((s) => (task.projectId ? s.projects[task.projectId] : undefined));
  const remote = useRemote(task.id);
  const remoteLabel = useDeviceLabel(remote?.deviceId);
  const tilde = useTilde();
  const row = (k: string, v: React.ReactNode) => (
    <div className="flex flex-wrap gap-x-4 gap-y-0.5 border-t border-line px-3.5 py-2.5 first:border-t-0">
      <span className="w-[120px] shrink-0 text-fg3">{k}</span>
      <span className="min-w-0 flex-1 break-words">{v}</span>
    </div>
  );
  const mode = task.workspaceMode === 'worktree' ? t('info.worktree') : task.workspaceMode === 'in_place' ? t('info.inPlace') : '—';
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[760px] flex-col gap-4 px-5 py-4">
        <div className="overflow-hidden rounded-card border border-line bg-surface">
          {task.number > 0 && row(t('info.number'), <Mono>#{task.number}</Mono>)}
          {row(t('info.status'), t(STATUS[task.status].label))}
          {row(t('info.agent'), agentLabel)}
          {remote && row(t('org.colDevice'), remoteLabel)}
          {row(t('info.project'), remote ? remote.projectName || '—' : project ? <>{project.name}　<Mono className="text-fg3">{tilde(project.path)}</Mono></> : '—')}
          {row(t('info.mode'), mode)}
          {workspace?.branch && row(t('info.branch'), <><Mono>{workspace.branch}</Mono>{workspace.baseBranch && <span className="text-fg3">　{t('info.from', { base: workspace.baseBranch })}</span>}</>)}
          {workspace && row(t('info.dir'), <Mono className="break-all">{tilde(workspace.path)}</Mono>)}
          {row(t('info.created'), formatDate(task.createdAt))}
        </div>
        <div className="flex flex-col gap-1.5">
          <h2 className="m-0 text-[length:var(--fs)] font-semibold">{t('info.need')}</h2>
          {task.need ? <div className="whitespace-pre-wrap rounded-card border border-line bg-surface px-3.5 py-2.5">{task.need}</div> : <p className="m-0 text-fg3">{t('info.noNeed')}</p>}
        </div>
      </div>
    </div>
  );
}

// ---------- 放弃任务的确认 ----------
// 说清楚会丢掉什么：用 worktree 的任务会连改动一起删，直接在项目目录里干活的不会撤销已经改的文件。
function CancelTask({ task, onClose }: { task: Task; onClose(): void }) {
  const [workspace, setWorkspace] = useState<Workspace | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void (async () => setWorkspace(await (await hostFor(task.id)).query('workspace.get', { taskId: task.id }).then((r) => r.data, () => null)))();
  }, [task.id]);

  const active = workspace?.status === 'active' ? workspace : null;
  const working = task.status === 'running' || task.status === 'needs_input';
  const confirm = async () => {
    setBusy(true);
    const r = await (await hostFor(task.id)).command('run.cancel', { taskId: task.id });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    if (r.data.leftover) return setError(t('cancel.leftover', { path: r.data.leftover }));
    onClose();
  };
  return (
    <Dialog
      id="ct-title"
      role="alertdialog"
      width={480}
      title={t('cancel.title', { title: task.title })}
      onClose={onClose}
      footer={<><span className="flex-1" />{order(<Button kind="danger" disabled={busy || workspace === undefined} onClick={() => void confirm()}>{busy ? t('common.working') : t('cancel.confirm')}</Button>, <Button hint={keyHint('esc')} onClick={onClose}>{t('cancel.keep')}</Button>)}</>}
    >
      <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5 text-fg2">
        {working && <li>{t('cancel.stopAgent')}</li>}
        {active?.mode === 'worktree' && <li>{tr('cancel.dropWorktree', { branch: <Mono className="text-fg">{active.branch}</Mono>, warn: <span className="font-semibold text-red">{t('cancel.dropWarn')}</span> })}</li>}
        {active?.mode === 'in_place' && <li>{t('cancel.inPlace')}</li>}
        <li>{t('cancel.after')}</li>
      </ul>
      {error && <span role="alert" className="break-all text-[length:var(--fs2)] text-red">{error}</span>}
    </Dialog>
  );
}

// ---------- 标题：可以在「更多操作」里改 ----------
function Title({ task, editing, onDone }: { task: Task; editing: boolean; onDone(): void }) {
  const [text, setText] = useState(task.title);
  useEffect(() => {
    setText(task.title);
  }, [task.title, editing]);
  const save = async () => {
    const title = text.trim();
    onDone();
    if (title && title !== task.title) await (await hostFor(task.id)).command('task.update', { taskId: task.id, title });
  };
  if (!editing) return <h1 className="m-0 min-w-0 truncate text-[15px] font-semibold" onDoubleClick={() => undefined}>{task.title}</h1>;
  return (
    <input
      type="text"
      aria-label={t('task.titleLabel')}
      autoFocus
      value={text}
      maxLength={80}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => void save()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) void save();
        if (e.key === 'Escape') onDone();
      }}
      className="no-drag h-[var(--ctrl-h)] min-w-0 flex-1 rounded-ctrl border border-accent-fg bg-field px-2 text-[15px] font-semibold text-fg outline-0"
    />
  );
}

// 右边面板的宽度：最窄 320，对话至少留 400；两样都放不下时，面板打开就盖住对话
const PANEL_MIN = 320;
const CHAT_MIN = 400;
const PANEL_DEFAULT = 460;
const savedTab = (): TaskTab => {
  const v = remember.get('task.panelTab');
  return v === 'changes' || v === 'terminal' ? v : 'info';
};
const savedWidth = () => Number(remember.get('task.panelWidth')) || PANEL_DEFAULT;

export function TaskPage({ taskId }: { taskId: string }) {
  const task = useTask(taskId);
  const view = useStore((s) => s.view);
  const open = useStore((s) => s.open);
  // 右边的面板：看哪一页、开没开。从看板点「看改动」进来的直接开在那一页；别的按上次的样子（记在本机）
  const asked = view.name === 'task' ? view.tab : undefined;
  const [tab, setTab] = useState<TaskTab>(() => asked ?? savedTab());
  const [panelOpen, setPanelOpen] = useState(() => !!asked || remember.get('task.panelOpen') !== '0');
  // 是人点开的（或者指定了要看哪一页）：窗口窄、放不下两栏时，只有这种才盖住对话；按上次的样子自动开的不盖
  const [chosen, setChosen] = useState(!!asked);
  const [panelWidth, setPanelWidth] = useState(savedWidth);
  const body = useRef<HTMLDivElement>(null);
  const [bodyWidth, setBodyWidth] = useState(0);
  const hasTask = !!task;
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBodyWidth(el.clientWidth));
    ro.observe(el);
    setBodyWidth(el.clientWidth);
    return () => ro.disconnect();
  }, [hasTask]);
  const showPanel = (open: boolean, which?: TaskTab) => {
    setPanelOpen(open);
    setChosen(true);
    remember.set('task.panelOpen', open ? '1' : '0');
    if (!which) return;
    setTab(which);
    remember.set('task.panelTab', which);
  };
  const [editing, setEditing] = useState(false);
  // 从看板卡片上点「放弃」过来的：打开就弹确认框，把后果写清楚
  const [cancelling, setCancelling] = useState(view.name === 'task' && view.ask === 'cancel');
  const sessions = useStore((s) => s.sessions[taskId]);
  // 别的设备上的任务：agent、模型、项目都是那台设备上的；命令和查询经主机转过去（hostFor）
  const remote = useRemote(taskId);
  const remoteDevice = useDevice(remote?.deviceId);
  const canOperate = useCanOperate(taskId);
  const org = useStore((s) => s.org);
  const agents = useAgentsFor(taskId);
  const device = useStore((s) => s.device);
  const pendingKind = useStore((s) => s.pending.find((p) => p.taskId === taskId)?.item.kind);
  const session = sessions?.at(-1);
  // 对话里 agent 名字后面显示的模型：agent 报上来的实际模型优先，没报过就用人选的
  // 还在待办、没有会话：任务只有标题，agent 还没收到任何内容。
  // 上次没开始成、连会话都没有的失败任务也算：可以改一改需求再试一次。sessions 还没加载完时不下结论。
  // 待办的任务可能有以前的会话（放弃之后又重新开始的，D36）：照样算还没开始，发出去的是新一轮的第一条需求
  const notStarted = sessions !== undefined && (task?.status === 'backlog' || (task?.status === 'failed' && !session));
  const agentLabel = agents.find((a) => a.id === task?.agent)?.label ?? task?.agent ?? 'agent';
  // 还没开始的任务：模型和权限先记在这里，开始时一起带上；开始之后改的是会话上的
  const agentInfo = agents.find((a) => a.id === task?.agent);
  // 模型列表向 agent 实时要（按账号和 agent 自己的配置给）；agent 声明了能选模型才去要
  // 备用列表不是空的就去要（Codex 的备用列表只有「默认」一项）；要回来的不止一项才显示下拉
  const canPickModel = (agentInfo?.models.length ?? 0) > 0;
  const modelList = useStore((s) => (task ? s.models[modelsKey(task.agent, remote?.deviceId)] : undefined));
  // 列表被清掉了（那台设备上 agent 的情况变了）也重新要
  const noModels = !modelList;
  useEffect(() => {
    if (task?.agent && canPickModel && noModels) void useStore.getState().loadModels(task.agent, remote?.deviceId);
  }, [task?.agent, canPickModel, remote?.deviceId, noModels]);
  const defaultModel = modelList?.find((m) => m.isDefault)?.id ?? 'default';
  const modes = agentInfo?.permissionModes ?? [];
  // 对话里 agent 名字后面显示的模型：agent 报上来的实际模型优先，没报过就用人选的
  const usingModel = session?.activeModel ? prettyModel(session.activeModel) : session?.model ? modelLabel(session.model, modelList) : null;
  const [startModel, setStartModel] = useState('');
  const [startMode, setStartMode] = useState('');
  const efforts = agentInfo?.efforts ?? [];
  const [startEffort, setStartEffort] = useState('');
  // 开始任务。人在准备过程中点了取消，不算出错：输入框里的话留着，再发一次就重新准备
  const start = async (text: string, attachments?: string[]): Promise<Result> => {
    const r = await runStart(text, attachments);
    return r.ok || r.code !== 'cancelled' ? r : { ok: false, message: '' };
  };
  // 开始时带上的模型、权限、思考强度（选的是默认就不带）
  const picked = () => ({ ...(startModel && startModel !== defaultModel ? { model: startModel } : {}), ...(startMode && startMode !== modes[0]?.id ? { permissionMode: startMode } : {}), ...(startEffort && startEffort !== efforts[0]?.id ? { effort: startEffort } : {}) });
  const runStart = async (text: string, attachments?: string[]) =>
    (await hostFor(taskId)).command('run.start', { taskId, prompt: text, ...(attachments ? { attachments } : {}), ...picked() });
  // 重新打开一个完成的任务（D36）：输入框里写的是这一轮要做的事，发出去就重新准备工作区、开一个新对话。
  // reopening：从发出去到有结果这一段。这期间输入框不换，没打开成的话写的字还在
  const [reopening, setReopening] = useState(false);
  const reopen = async (text: string, attachments?: string[]): Promise<Result> => {
    setReopening(true);
    const r = await (await hostFor(taskId)).command('run.reopen', { taskId, prompt: text, ...(attachments ? { attachments } : {}), ...picked() });
    setReopening(false);
    if (r.ok) {
      setStartModel('');
      setStartMode('');
      setStartEffort('');
    }
    // 准备过程中点了取消，不算出错
    return r.ok || r.code !== 'cancelled' ? r : { ok: false, message: '' };
  };
  const [tuneError, setTuneError] = useState<string | null>(null);
  const [reviving, setReviving] = useState(false);
  // 模型下拉的选项：主要的在前，老版本收在「更早的版本」里；现在选着的不在列表里（以前选的别名）也放进去，免得显示成空的
  // 发出去会开一个新会话的时候（还没开始的任务、重新打开完成的任务）：模型和权限选的是「开始时带上的」，不是现有会话上的
  const fresh = notStarted || task?.status === 'done' || reopening;
  const currentModel = fresh ? startModel || defaultModel : session?.model ?? defaultModel;
  const modelOptions = !canPickModel || !modelList ? [] : [
    ...modelList.map((m) => ({ value: m.id, label: modelLabel(m.id, modelList), ...(m.isDefault && m.label ? { short: m.label } : {}), ...(m.main ? {} : { group: t('model.older') }) })),
    ...(modelList.some((m) => m.id === currentModel) ? [] : [{ value: currentModel, label: modelLabel(currentModel, modelList) }]),
  ];
  const switchNow = async (agent: string) => {
    const r = await (await hostFor(taskId)).command('run.switchAgent', { taskId, agent });
    setTuneError(r.ok ? null : r.message);
    if (!r.ok) return;
    setStartModel('');
    setStartMode('');
    setStartEffort('');
  };
  const configure = async (change: { model?: string; permissionMode?: string; effort?: string }) => {
    if (!session) return;
    const r = await (await hostFor(taskId)).command('session.configure', { sessionId: session.id, ...change });
    setTuneError(r.ok ? null : r.message);
  };
  // 换过 agent 的任务有好几个会话：按先后接着显示，中间写明从哪里换了谁。输入框和审批快捷键只对最后一个
  // 选择器要返回稳定的引用（仓库里的那份对象），排序放到 useMemo 里做
  const allItems = useStore((s) => s.items);
  const sections = useMemo(() => (sessions ?? []).map((x) => ({ session: x, items: sortItems(allItems[x.id]) })), [sessions, allItems]);
  const items = useMemo(() => sections.at(-1)?.items ?? [], [sections]);
  const total = sections.reduce((n, x) => n + x.items.length, 0);
  const [switching, setSwitching] = useState<string | null>(null); // 要换成的 agent；空字符串是还没选
  const end = useRef<HTMLDivElement>(null);
  const last = items.at(-1);
  const project = useStore((s) => (task?.projectId ? s.projects[task.projectId] : undefined));
  // 窗口窄、放不下两栏：面板打开时盖住对话
  const narrow = bodyWidth > 0 && bodyWidth < CHAT_MIN + PANEL_MIN;
  const panelShown = panelOpen && (!narrow || chosen);
  const cover = panelShown && narrow;
  // 有新内容时滚到底
  const tail = last?.kind === 'agent' ? last.text.length : last?.kind === 'approval' || last?.kind === 'question' || last?.kind === 'tool' ? last.state : '';
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [total, tail, cover]);

  // 工具调用每结束一个、任务状态每变一次，就重新算一遍改动
  const toolsDone = items.filter((i) => i.kind === 'tool' && i.state !== 'running').length;
  const refresh = `${toolsDone}:${task?.status}`;
  const { workspace, changes, problem, reload } = useChanges(taskId, refresh);
  const [openError, setOpenError] = useState<string | null>(null);
  const openIn = async (where: 'folder' | 'terminal') => {
    const r = await (await host()).command('workspace.open', { taskId, in: where });
    setOpenError(r.ok ? null : r.message);
  };

  // ⌘↩ / Ctrl+Enter：有在等你批准的操作时，直接批准它（输入框里在打字时除外）
  const pendingApproval = items.find((i): i is ItemOf<'approval'> => i.kind === 'approval' && i.state === 'pending');
  useEffect(() => {
    if (!pendingApproval) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
      const el = document.activeElement;
      if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return;
      e.preventDefault();
      void (async () => (await hostFor(taskId)).command('approval.respond', { sessionId: pendingApproval.sessionId, itemId: pendingApproval.id, decision: 'approve' }))();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pendingApproval, taskId]);

  if (!task) return null;
  const closed = task.status === 'done' || task.status === 'cancelled';
  // 别的设备上的任务：还没送到、连不上主机、那台设备不在线、轮不到我操作时，这里只能看
  const deviceName = deviceLabel(org, remoteDevice);
  const undelivered = remote && remote.delivery !== 'delivered' ? remote.delivery : null;
  const iCreated = !!remote && remote.createdBy === org?.me?.memberId;
  const blocked = !remote || closed
    ? undefined
    : undelivered
      ? t('composer.notDelivered')
      : !org?.connected
        ? t('task.hubOffline')
        : !remoteDevice?.online
          ? t('task.deviceOffline', { device: deviceName })
          : !canOperate
            ? t('composer.readonly')
            : undefined;
  // 审批和提问我能不能答：设备的主人都能；发起人要那台设备没有收紧成只有主人能答
  const canAnswer = !remote || (!blocked && (remoteDevice?.memberId === org?.me?.memberId || remoteDevice?.policy.approvals === 'both'));
  const act = !remote || !blocked; // 能不能对这个任务做操作（改名、放弃、归档）
  const canCancel = act && ['backlog', 'queued', 'running', 'needs_input', 'in_review', 'failed'].includes(task.status);
  const canArchive = act && !task.archived && closed;
  // 结束了的任务可以拿回来（D36）：完成的重新打开，已取消的重新开始。归档了的要先取消归档；
  // 别的设备上的要轮得到我操作，而且那台设备现在连得上
  const canRevive = !task.archived && (!remote || (canOperate && !!org?.connected && !!remoteDevice?.online));
  const canReopen = task.status === 'done' && canRevive;
  const revive = async (what: 'restart' | 'resume') => {
    setReviving(true);
    const r = what === 'restart' ? await (await hostFor(taskId)).command('run.restart', { taskId }) : await resumeTask(task);
    setReviving(false);
    setTuneError(r.ok ? null : r.message);
  };
  const withdraw = async () => {
    const r = await (await host()).command('org.withdraw', { taskId });
    if (!r.ok) setTuneError(r.message);
  };
  // 换 agent：还没开始的只是换一个；开始了的要在进行中、等你处理、待审阅或失败时，换成另一个装好的 agent 接着做
  const others = agents.filter((a) => a.installed && a.id !== task.agent);
  // 别的设备上的任务：能操作它的人（发起人、那台设备的主人）都能换，换成那台设备上装好的 agent；让不让由那台设备把关
  const canSwitch = (!remote || !blocked) && !task.archived && others.length > 0 && ['backlog', 'running', 'needs_input', 'in_review', 'failed'].includes(task.status);
  const chipText = task.status === 'needs_input' ? (pendingKind === 'question' ? t('card.waitingAnswer') : t('card.waitingApproval')) : task.status === 'failed' && notStarted ? t('inbox.neverStarted') : t(STATUS[task.status].label);
  const showBranch = workspace?.branch && (workspace.status === 'active' || workspace.status === 'kept');
  // 任务所在的项目叫什么（别的设备上的任务用那边报上来的名字）
  const placeName = remote ? remote.projectName : project?.name;

  // 别的设备上的任务没有终端这一页
  const page: TaskTab = tab === 'terminal' && remote ? 'info' : tab;
  const width = bodyWidth ? Math.max(PANEL_MIN, Math.min(panelWidth, bodyWidth - CHAT_MIN)) : panelWidth;
  const clampWidth = (w: number) => Math.round(Math.max(PANEL_MIN, Math.min(w, (body.current?.clientWidth ?? 0) - CHAT_MIN)));
  const saveWidth = (w: number) => {
    setPanelWidth(w);
    remember.set('task.panelWidth', String(w));
  };
  // 拖面板左边的那条线改宽度；松手时记下来
  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const right = body.current!.getBoundingClientRect().right;
    let w = width;
    const move = (ev: PointerEvent) => setPanelWidth((w = clampWidth(right - ev.clientX)));
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      saveWidth(w);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  const tabButton = (key: TaskTab, label: string, count?: number) => (
    <button
      type="button"
      role="tab"
      aria-selected={page === key}
      onClick={() => showPanel(true, key)}
      className={`box-border inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 ${isMac ? 'h-9' : 'h-10'} ${page === key ? 'border-accent-fg font-semibold text-fg' : 'border-transparent text-fg2 hover:text-fg'}`}
    >
      {label}
      {!!count && <span className="inline-flex h-4 items-center rounded-full bg-bubble px-[5px] text-[11px] font-medium leading-none text-fg2">{count}</span>}
    </button>
  );
  const fileCount = changes?.files.length ?? 0;

  return (
    <>
      <Header
        left={
          <>
            {isMac && (
              <button type="button" aria-label={task.archived ? t('task.backArchived') : t('task.backBoard')} onClick={() => open({ name: task.archived ? 'archived' : 'board' })} className="no-drag inline-flex size-7 shrink-0 items-center justify-center rounded-ctrl text-fg2 hover:text-fg">
                <Icon name="left" />
              </button>
            )}
            <Title task={task} editing={editing} onDone={() => setEditing(false)} />
            {!editing && <Chip tone={STATUS[task.status].tone}>{chipText}</Chip>}
            {!editing && task.archived && <Chip>{t('task.archived')}</Chip>}
          </>
        }
        right={<>
          <button
            type="button"
            aria-label={panelShown ? t('task.panelHide') : t('task.panelShow')}
            title={panelShown ? t('task.panelHide') : t('task.panelShow')}
            aria-pressed={panelShown}
            onClick={() => showPanel(!panelShown)}
            className={`inline-flex h-[var(--ctrl-h)] shrink-0 items-center gap-1 rounded-ctrl px-1.5 ${panelShown ? 'bg-sel text-fg' : 'text-fg2 hover:text-fg'}`}
          >
            <Icon name="panel" />
            {/* 面板收着时，有改动就把文件数写在开关上 */}
            {!panelShown && fileCount > 0 && <span className="text-[length:var(--fs2)] tabular-nums">{fileCount}</span>}
          </button>
          <Menu
            label={t('task.more')}
            items={[
              { label: t('task.rename'), icon: 'pencil', disabled: !act || !!undelivered, onSelect: () => setEditing(true) },
              // 打开目录、终端、项目设置、换 agent 都是任务所在那台电脑上的事，别的设备上的任务不提供
              ...(remote ? [] : [
                { label: t('task.openFolder'), icon: 'folder' as const, disabled: !workspace, onSelect: () => void openIn('folder') },
                { label: t('task.openTerminal'), icon: 'terminal' as const, disabled: !workspace, onSelect: () => void openIn('terminal') },
                ...(task.projectId ? [{ label: t('task.projectSettings'), icon: 'gear' as const, onSelect: () => useStore.getState().setProjectSettings(task.projectId!) }] : []),
                { label: notStarted ? t('task.switchAgentNotStarted') : t('task.switchAgent'), icon: 'spark' as const, disabled: !canSwitch, onSelect: () => setSwitching('') },
              ]),
              'sep',
              ...(canArchive ? [{ label: t('task.archive'), icon: 'archive' as const, onSelect: () => void (async () => (await hostFor(taskId)).command('task.archive', { taskId }))() }] : []),
              ...(task.archived ? [{ label: t('task.unarchive'), icon: 'archive' as const, onSelect: () => void (async () => (await host()).command('task.unarchive', { taskId }))() }] : []),
              // 还没送到那台设备的：撤回就行，不用放弃
              ...(undelivered && iCreated ? [{ label: t('task.withdraw'), icon: 'trash' as const, danger: true, onSelect: () => void withdraw() }] : []),
              ...(undelivered ? [] : [{ label: t('task.cancel'), icon: 'trash' as const, danger: true, disabled: !canCancel, onSelect: () => setCancelling(true) }]),
            ]}
          />
        </>}
      />
      <div ref={body} className="flex min-h-0 flex-1">
        {/* 对话：一直在，居中。窗口窄、面板盖住它时只是藏起来，输入框里打了一半的话还在 */}
        <section aria-label={t('task.tabChat')} className={cover ? 'hidden' : 'flex min-w-0 flex-1 flex-col'}>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-4">
            <div className="mx-auto flex min-h-full w-full max-w-[760px] flex-col gap-3.5">
              {/* 准备中还没有会话：先把发出去的需求显示出来 */}
              {!items.length && task.status === 'preparing' && task.need && <div className="max-w-[560px] self-end whitespace-pre-wrap rounded-xl bg-bubble px-3 py-2.5">{task.need}</div>}
              {/* 别的设备上的任务：它现在卡在哪一步、为什么这里只能看 */}
              {remote && undelivered && (
                <div className="flex flex-col gap-2 rounded-card border border-line bg-surface px-3.5 py-3">
                  <span className={undelivered === 'rejected' ? 'text-red' : 'text-fg2'}>
                    {undelivered === 'rejected' ? t('task.deliveryRejected', { device: deviceName, reason: remote.reason }) : t(undelivered === 'outbox' ? 'task.deliveryOutbox' : undelivered === 'queued' ? 'task.deliveryQueued' : 'task.deliveryPending', { device: deviceName })}
                  </span>
                  {iCreated && <div><Button small onClick={() => void withdraw()}>{t('task.withdraw')}</Button></div>}
                </div>
              )}
              {remote && !undelivered && !closed && !canOperate && <p className="m-0 text-[length:var(--fs2)] text-fg3">{t('task.remoteReadonly', { device: deviceName })}</p>}
              <Preparation task={task} remote={!!remote} />
              {sections.map((sec, i) => {
                // 每一段用它自己那个 agent 的名字和模型；最后一段的模型名能用上实时的模型列表
                const latest = i === sections.length - 1;
                const label = latest ? agentLabel : (agents.find((a) => a.id === sec.session.agent)?.label ?? sec.session.agent);
                const model = latest ? usingModel : sec.session.activeModel ? prettyModel(sec.session.activeModel) : sec.session.model;
                return (
                  <Fragment key={sec.session.id}>
                    {i > 0 && (
                      <div className="flex items-center gap-3 text-[length:var(--fs2)] text-fg3">
                        <span className="h-px flex-1 bg-line" />
                        {sec.session.agent === sections[i - 1]!.session.agent ? t('task.newSession', { agent: label }) : t('task.switchedTo', { agent: label })}
                        <span className="h-px flex-1 bg-line" />
                      </div>
                    )}
                    {blocks(sec.items).map((b) => {
                      if (b.kind === 'who') return <span key={b.id} className="-mb-2.5 inline-flex items-center gap-1.5 text-[length:var(--fs2)] text-fg3"><Icon name="spark" size={13} />{label}{model && ` · ${model}`}</span>;
                      if (b.kind === 'tools') return <ToolRun key={b.id} items={b.items} />;
                      const item = b.item;
                      if (item.kind === 'user')
                        return (
                          <div key={item.id} className="flex max-w-[560px] flex-col items-end gap-1.5 self-end">
                            {!!item.attachments?.length && <div className="flex flex-wrap justify-end gap-1.5">{item.attachments.map((a) => <Thumb key={a.id} id={a.id} taskId={taskId} />)}</div>}
                            <div className="whitespace-pre-wrap rounded-xl bg-bubble px-3 py-2.5">{item.text}</div>
                          </div>
                        );
                      if (item.kind === 'agent') return <Markdown key={item.id} text={item.text} />;
                      if (item.kind === 'notice') return <p key={item.id} className="m-0 text-[length:var(--fs2)] text-fg3">{item.text}</p>;
                      if (item.kind === 'approval') return <Approval key={item.id} item={item} agentLabel={label} workspace={workspace} taskId={taskId} canAnswer={canAnswer} />;
                      if (item.kind === 'question') return <QuestionCard key={item.id} item={item} taskId={taskId} canAnswer={canAnswer} />;
                      return null;
                    })}
                  </Fragment>
                );
              })}
              {!items.length && problem && <p role="alert" className="m-0 text-red">{t('task.prepareFailed', { reason: problem })}</p>}
              {!items.length && !problem && notStarted && task.status === 'failed' && <p role="alert" className="m-0 text-red">{t('task.startFailed')}</p>}
              {/* 还没开始：中间只放一句话，问要做什么；任务只有标题、发了才开始这件事写在下面一行小字里（D10） */}
              {!items.length && !problem && notStarted && task.status === 'backlog' && !undelivered && (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 pb-6 text-center">
                  <span className="flex text-fg3"><Icon name="spark" size={30} /></span>
                  <h2 className="m-0 text-[22px] font-semibold leading-8">{placeName ? t('task.askWhatIn', { agent: agentLabel, project: placeName }) : t('task.askWhat', { agent: agentLabel })}</h2>
                  <p className="m-0 max-w-[440px] text-[length:var(--fs2)] text-fg3">{t('task.notStartedBody', { agent: agentLabel })}</p>
                </div>
              )}
              {!items.length && !problem && !notStarted && sessions !== undefined && task.status !== 'preparing' && <p className="m-0 text-[length:var(--fs2)] text-fg3">{t('task.noSession')}</p>}
              {/* 出错停下、已经结束的任务，在对话最后说清楚现在能做什么（D36） */}
              {task.status === 'failed' && !notStarted && act && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-card border border-line bg-surface px-3.5 py-2.5">
                  <span className="min-w-0 flex-[1_1_260px] text-fg2">{t('task.stoppedHint', { agent: agentLabel })}</span>
                  <Button kind="primary" disabled={reviving} onClick={() => void revive('resume')}>{reviving ? t('common.working') : t('card.resume')}</Button>
                </div>
              )}
              {task.status === 'done' && (canReopen || task.archived) && !reopening && (
                <p className="m-0 text-[length:var(--fs2)] text-fg3">{t(task.archived ? 'task.doneArchivedHint' : 'task.doneHint', { agent: agentLabel })}</p>
              )}
              {task.status === 'cancelled' && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-card border border-line bg-surface px-3.5 py-2.5">
                  <span className="min-w-0 flex-[1_1_260px] text-fg2">{t(task.archived ? 'task.cancelledArchivedHint' : 'task.cancelledHint')}</span>
                  {canRevive && <Button disabled={reviving} onClick={() => void revive('restart')}>{reviving ? t('common.working') : t('task.restart')}</Button>}
                </div>
              )}
              <div ref={end} />
            </div>
          </div>
          <div className="px-5 pb-4 pt-3">
            <div className="mx-auto w-full max-w-[760px]">
              <Composer
                key={notStarted ? 'start' : canReopen || reopening ? 'reopen' : 'chat'}
                session={session}
                closed={closed && !canReopen}
                onStart={notStarted ? start : canReopen || reopening ? reopen : undefined}
                startHint={notStarted ? undefined : t('task.reopenHint', { agent: agentLabel })}
                startLabel={notStarted ? undefined : t('task.reopen')}
                agentLabel={agentLabel}
                initial={notStarted ? task.need : ''}
                canSteer={agents.find((a) => a.id === session?.agent)?.steer}
                // 图片要先传到任务所在的那台设备上，别的设备上的任务先不支持
                canAttach={!remote && agentInfo?.images}
                blocked={blocked}
                preparing={task.status === 'preparing'}
                // 输入框上沿一行：这个任务在哪台设备、哪个项目、哪个分支上干活。点了在右边看详情
                context={
                  <button type="button" title={t('task.tabInfo')} onClick={() => showPanel(true, 'info')} className="flex h-8 w-full items-center gap-x-4 overflow-hidden px-3.5 text-left text-[length:var(--fs2)] text-fg3 hover:text-fg2">
                    {remote ? (
                      <span className="inline-flex shrink-0 items-center gap-[5px] whitespace-nowrap"><Icon name={platformIcon(remoteDevice?.platform ?? '')} size={13} />{deviceName}{remoteDevice && !remoteDevice.online && <span>· {t('org.offlineState')}</span>}</span>
                    ) : device && (
                      <span className="inline-flex shrink-0 items-center gap-[5px] whitespace-nowrap"><Icon name={deviceIcon} size={13} />{device.name.replace(/\.local$/, '')}</span>
                    )}
                    {placeName && <span className="inline-flex min-w-0 shrink-0 items-center gap-[5px]"><Icon name="folder" size={13} /><span className="truncate">{placeName}</span></span>}
                    {showBranch && (
                      <span className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap">
                        <Icon name="branch" size={13} />
                        <Mono className="truncate">{workspace!.branch}</Mono>
                        {workspace!.baseBranch && <>{t('task.from')}<Mono className="truncate">{workspace!.baseBranch}</Mono></>}
                      </span>
                    )}
                    {workspace?.mode === 'in_place' && workspace.status === 'active' && <span className="truncate">{t('card.inPlace')}</span>}
                  </button>
                }
                tuning={{
                  // 还没开始、又有别的 agent 可换时才给：这时只是换一个，不发任何东西。开始之后换 agent 要交接，在「更多」菜单里
                  agents: canSwitch && notStarted ? agents.filter((a) => a.installed || a.id === task.agent).map((a) => ({ value: a.id, label: a.label })) : [],
                  agent: task.agent,
                  onAgent: (v) => {
                    if (v !== task.agent) void switchNow(v);
                  },
                  models: modelOptions,
                  modes,
                  model: currentModel,
                  mode: fresh ? startMode || modes[0]?.id || '' : session?.permissionMode ?? modes[0]?.id ?? '',
                  onModel: (v) => (fresh ? setStartModel(v) : void configure({ model: v })),
                  onMode: (v) => (fresh ? setStartMode(v) : void configure({ permissionMode: v })),
                  efforts,
                  effort: fresh ? startEffort || efforts[0]?.id || '' : session?.effort ?? efforts[0]?.id ?? '',
                  onEffort: (v) => (fresh ? setStartEffort(v) : void configure({ effort: v })),
                }}
              />
              {tuneError && <span role="alert" className="mt-1 block px-1 text-[length:var(--fs2)] text-red">{tuneError}</span>}
              {openError && <span role="alert" className="mt-1 block px-1 text-[length:var(--fs2)] text-red">{openError}</span>}
            </div>
          </div>
        </section>
        {panelShown && (
          <aside aria-label={t('task.panel')} style={cover ? undefined : { width }} className={`relative flex min-w-0 flex-col ${cover ? 'flex-1' : 'shrink-0 border-l border-line'}`}>
            {!cover && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label={t('task.panelResize')}
                tabIndex={0}
                onPointerDown={drag}
                onDoubleClick={() => saveWidth(clampWidth(PANEL_DEFAULT))}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                  e.preventDefault();
                  saveWidth(clampWidth(width + (e.key === 'ArrowLeft' ? 24 : -24)));
                }}
                className="absolute inset-y-0 -left-[3px] z-10 w-[6px] cursor-col-resize hover:bg-accent-fg/40 focus-visible:bg-accent-fg/40"
              />
            )}
            <div role="tablist" aria-label={t('task.panel')} className="flex shrink-0 items-center gap-x-5 border-b border-line pl-4 pr-2">
              {/* 窗口窄、面板盖住了对话：页签里补一个「对话」，点了回去 */}
              {cover && (
                <button type="button" onClick={() => showPanel(false)} className={`box-border inline-flex items-center whitespace-nowrap border-b-2 border-transparent text-fg2 hover:text-fg ${isMac ? 'h-9' : 'h-10'}`}>{t('task.tabChat')}</button>
              )}
              {tabButton('changes', t('task.tabChanges'), fileCount)}
              {!remote && tabButton('terminal', t('task.tabTerminal'))}
              {tabButton('info', t('task.tabInfo'))}
              <span className="flex-1" />
              <IconButton icon="x" label={cover ? t('task.panelBack') : t('task.panelHide')} onClick={() => showPanel(false)} />
            </div>
            {page === 'changes' ? (
              <ChangesTab
                task={task}
                workspace={workspace}
                changes={changes}
                refresh={refresh}
                onDone={reload}
                agentLabel={agentLabel}
                // 批注发回会话：会话在等下一句话（或断开了、能重新接上）时才能发
                send={{
                  can: !closed && !!session && (session.status === 'idle' || session.status === 'failed'),
                  run: async (text) => (await hostFor(taskId)).command('session.send', { sessionId: session!.id, text }),
                }}
              />
            ) : page === 'terminal' ? (
              <TerminalTab taskId={taskId} workspace={workspace} onOpenSystem={() => void openIn('terminal')} />
            ) : (
              <InfoTab task={task} workspace={workspace} agentLabel={agentLabel} />
            )}
          </aside>
        )}
      </div>
      {switching !== null && <SwitchAgent task={task} workspace={workspace} changes={changes} fromLabel={agentLabel} notStarted={notStarted} running={task.status === 'running' || task.status === 'needs_input'} initialTo={switching} onClose={() => setSwitching(null)} />}
      {cancelling && <CancelTask task={task} onClose={() => setCancelling(false)} />}
    </>
  );
}

// ---------- 换个 agent 接着做（D22）----------
// 新的 agent 看不到前面的对话：交接的话自动写好（原始需求、改过哪些文件、怎么看已经做了什么），人可以改了再发。
// 还没开始的任务只是换一个 agent，不发任何东西
function SwitchAgent({ task, workspace, changes, fromLabel, notStarted, running, initialTo = '', onClose }: {
  task: Task; workspace: Workspace | null; changes: Changes | null; fromLabel: string; notStarted: boolean; running: boolean; initialTo?: string; onClose(): void;
}) {
  // 任务在别的设备上时，能换成的是那台设备上的 agent，命令也经主机转过去
  const agents = useAgentsFor(task.id);
  const others = agents.filter((a) => a.installed && a.id !== task.agent);
  const [to, setTo] = useState(others.some((a) => a.id === initialTo) ? initialTo : (others[0]?.id ?? ''));
  const toLabel = others.find((a) => a.id === to)?.label ?? to;
  const handoff = () => {
    const need = task.need || task.title;
    if (workspace?.status !== 'active') return t('switch.promptNoRepo', { from: fromLabel, need });
    const files = changes?.files.map((f) => f.path) ?? [];
    const list = files.length ? t('switch.files', { list: [...files.slice(0, 20).map((f) => `- ${f}`), ...(files.length > 20 ? ['- …'] : [])].join('\n') }) : '';
    return t('switch.prompt', { from: fromLabel, need, files: list }) + (workspace.mode === 'in_place' ? t('switch.inPlace') : '');
  };
  const [prompt, setPrompt] = useState(handoff);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setBusy(true);
    const r = await (await hostFor(task.id)).command('run.switchAgent', { taskId: task.id, agent: to, ...(notStarted ? {} : { prompt }) });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    onClose();
  };
  return (
    <Dialog
      id="sa-title"
      width={560}
      title={notStarted ? t('switch.titleNotStarted') : t('switch.title')}
      onClose={onClose}
      footer={<>{error && <span role="alert" className="min-w-0 flex-1 text-[length:var(--fs2)] text-red">{error}</span>}<span className="flex-1" />{order(<Button kind="primary" disabled={busy || !to || (!notStarted && !prompt.trim())} onClick={() => void confirm()}>{busy ? t('common.working') : notStarted ? t('switch.confirmNotStarted', { to: toLabel }) : t('switch.confirm', { to: toLabel })}</Button>, <Button hint={keyHint('esc')} onClick={onClose}>{t('common.cancel')}</Button>)}</>}
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2.5">
          <span className="font-semibold">{t('switch.to')}</span>
          <Popup icon="spark" label={t('switch.to')} value={to} onChange={setTo} options={others.map((a) => ({ value: a.id, label: a.label }))} className="min-w-[180px]" />
        </div>
        {notStarted ? (
          <p className="m-0 text-fg2">{t('switch.notStartedNote')}</p>
        ) : (
          <>
            <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-fg2">
              {running && <li>{t('switch.stopRunning', { from: fromLabel })}</li>}
              <li>{t('switch.stopFrom', { from: fromLabel })}</li>
              {workspace?.status === 'active' && <li>{t('switch.sameWorkspace', { to: toLabel })}</li>}
            </ul>
            <div className="flex flex-col gap-1.5">
              <span className="font-semibold">{t('switch.handoff')}</span>
              <textarea aria-label={t('switch.handoff')} rows={9} value={prompt} onChange={(e) => setPrompt(e.target.value)} className="box-border block w-full resize-y rounded-ctrl border border-line bg-field px-2.5 py-1.5 leading-5 text-fg outline-0" />
              <span className="text-[length:var(--fs2)] text-fg3">{t('switch.handoffHint', { to: toLabel })}</span>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
