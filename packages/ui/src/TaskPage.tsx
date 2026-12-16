import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Answer, Item, ItemOf, ModelOption, PrepStep, Session, Task, Workspace } from '@amotask/protocol';
import { addableMembers, canReadConversation, canShelve, deviceGone, CHAT_MIN, isPendingApproval, paneMin, roleOf, senderOf, taskRequest, visibleTaskTab } from './workbench';
import { useDesk, WorkbenchPane } from './WorkbenchPane';
import { unsent, type ComposerDraft, type SendResult } from './conversation';
import { ChangesTab, useChanges, type Changes } from './Changes';
import { host, isMac, keyHint } from './host';
import { formatAgo, formatDate, t, tr, type MsgKey } from './i18n';
import { Markdown } from './Markdown';
import { TerminalTab } from './Terminal';
import { platformIcon } from './Org';
import { Header, Reveal } from './Shell';
import { remember } from './prefs';
import { deviceLabel, hostFor, modelsKey, prettyModel, resumeTask, sortItems, useAgentsFor, useDevice, useDeviceLabel, useRemote, useStore, useTask, useTaskRole, useTilde, type TaskTab } from './store';
import { Avatar, Button, Chip, Dialog, Icon, IconButton, Menu, Mono, Popup, ProjectIcon, Ring, STATUS, useApprovalShortcut, useMinuteTick, deviceIcon, order, type IconName } from './ui';

// 任务页（D31）：对话一直在中间，改动、终端、信息在右边的面板里，面板能拖宽、能收起。审批和提问直接出现在对话里，点了就发一条命令。

const TOOL_ICON: Record<string, IconName> = { 搜索: 'search', 查找文件: 'search', 搜索网页: 'search', 运行: 'terminal', 打开网页: 'comment', 交给子代理: 'spark', '交给子 agent': 'spark', 更新待办: 'check' };

// ---------- 审批 ----------
// taskId：答复要发给任务所在的那台设备。canAnswer：别的设备上的任务，轮不到我答时只看不点
function Approval({ item, agentLabel, workspace, taskId, canAnswer, shortcut }: { shortcut: boolean; item: ItemOf<'approval'>; agentLabel: string; workspace: Workspace | null; taskId: string; canAnswer?: boolean }) {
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
  useApprovalShortcut(shortcut && !!canAct && !denying && !busy, taskId, item.id, () => void answer('approve'));
  const label = { pending: t(canAct ? 'approval.pending' : 'card.waitingOtherApproval'), approved: item.alwaysAllowed ? t('approval.approvedAlways') : t('approval.approved'), denied: t('approval.denied'), cancelled: t('approval.cancelled') }[item.state];
  // 在哪里执行：用 worktree 的任务在它自己的目录里，直接在项目目录里干活的就在项目目录里
  const where = workspace?.status === 'active' ? (workspace.mode === 'worktree' ? 'approval.inWorktree' : 'approval.inProject') : null;

  return (
    <section aria-label={label} className={`overflow-hidden rounded-card border ${canAct ? 'border-amber-line bg-amber-soft' : 'border-line bg-surface'}`}>
      <div className={`flex items-center gap-2 px-3.5 pt-3 text-[length:var(--fs2)] ${canAct ? 'text-amber' : 'text-fg3'}`}>
        <span className="inline-flex items-center gap-1.5 font-semibold"><Icon name="shield" size={14} />{label}</span>
        <span className="min-w-0 break-words font-medium text-fg">{t('approval.wants', { agent: agentLabel, what: item.title })}</span>
      </div>
      <div className="flex flex-col gap-2.5 p-3">
        <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-ctrl border border-line bg-field px-3 py-[9px] font-mono text-[12.5px] leading-[18px]">{item.command}</pre>
        {item.detail && item.detail !== item.command && <span className="text-[length:var(--fs2)] text-fg3">{item.detail}</span>}
        {pending && where && workspace && <span className="break-all text-[length:var(--fs2)] text-fg3">{tr(where, { path: <Mono className="text-fg2">{tilde(workspace.path)}</Mono> })}</span>}
        {item.state === 'denied' && item.note && <span className="text-[length:var(--fs2)] text-fg2">{t('approval.yourNote', { note: item.note })}</span>}
        {canAct && !denying && (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {item.always && (
              <Button disabled={busy} title={t('approval.alwaysHint', { what: item.always })} onClick={() => void answer('approve', { always: true })}>
                {t('approval.always', { what: item.always })}
              </Button>
            )}
            <Button disabled={busy} onClick={() => setDenying(true)}>{t('approval.denyWithNote')}</Button>
            <Button kind="amber" data-approve={item.id} title={shortcut ? keyHint('enter') : undefined} disabled={busy} onClick={() => void answer('approve')}>{t('desk.once')}</Button>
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
    <section aria-label={t('question.pending')} className={`overflow-hidden rounded-card border ${canAnswer ? 'border-amber-line bg-amber-soft' : 'border-line bg-surface'}`}>
      <div className={`flex items-center gap-1.5 px-3 pt-3 text-[length:var(--fs2)] font-semibold ${canAnswer ? 'text-amber' : 'text-fg3'}`}>
        <Icon name="question" size={14} />
        {t(canAnswer ? 'question.pending' : 'card.waitingOtherAnswer')}
      </div>
      <div className="flex flex-col gap-4 p-3">
        {item.questions.map((q) => (
          <fieldset disabled={!canAnswer} key={q.id} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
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
          <Button kind={canAnswer ? 'amber' : 'secondary'} disabled={busy || !complete || !canAnswer} onClick={() => void submit(answersOf())}>{t('question.submit')}</Button>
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

// 预览地址只在图片显示期间有效，切换任务或移除附件时立即释放。
function PickedImage({ file }: { file: File }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return <img src={url} alt={file.name} className="size-14 rounded-[6px] border border-line object-cover" />;
}

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_IMAGES = 5;
const MAX_BYTES = 5 * 1024 * 1024;
const readImage = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const url = String(r.result);
      resolve(url.slice(url.indexOf(',') + 1));
    };
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

// ---------- 输入框 ----------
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
function Composer({ taskId, draftKey, focus, session, closed, onStart, agentLabel, initial = '', canSteer = false, tuning, canAttach = false, preparing = false, blocked, context, startHint, startLabel }: {
  taskId: string; draftKey: string; focus: boolean; preparing?: boolean; session: Session | undefined; closed: boolean; onStart?: (id: string, text: string, attachments?: string[]) => Promise<SendResult>; agentLabel: string; initial?: string; canSteer?: boolean; tuning?: Tuning; canAttach?: boolean; blocked?: string; context?: ReactNode; startHint?: string; startLabel?: string;
}) {
  const [input, setInput] = useState(() => unsent.open(taskId, draftKey, initial));
  const { draft, job, error } = input;
  const busy = !!job;
  const { text, picked } = draft;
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
  const fileInput = useRef<HTMLInputElement>(null);
  // 新发送和切回来的输入框都等同一个 Promise，即使回执已经到了也不会错过。
  useEffect(() => {
    if (!job) return;
    let live = true;
    void job.then(() => {
      if (live) setInput(unsent.open(taskId, draftKey));
    });
    return () => { live = false; };
  }, [job, taskId, draftKey]);
  const setError = (message: string) => setInput((s) => ({ ...s, error: message }));
  const edit = (next: ComposerDraft) => {
    if (!unsent.save(taskId, draftKey, next, initial)) return setError(t('composer.imagesFull'));
    setInput({ draft: next, job: undefined, error: null });
  };
  // 断开的会话（failed）也能发：发出去会重新接上 agent。任务收尾之后不能再聊。
  const idle = (session?.status === 'idle' || session?.status === 'failed') && !closed;
  const working = session?.status === 'running';
  // agent 支持的话，它干活途中也能发：消息会并进它正在做的这一轮
  const steering = working && canSteer && !closed;
  const canType = (!!onStart || idle || steering) && !busy && !preparing && !blocked;
  const unsupportedImages = picked.length > 0 && !canAttach;
  // 附图片：从文件选，或者直接粘贴进输入框
  const addFiles = (files: Iterable<File>) => {
    const list = [...files].filter((f) => IMAGE_TYPES.includes(f.type));
    if (!list.length) return;
    if (list.some((f) => f.size > MAX_BYTES)) return setError(t('composer.imageTooBig'));
    edit({ text, picked: [...picked, ...list].slice(0, MAX_IMAGES) });
  };
  const body = text.trim();
  // 先上传图片再发消息。重试跳过已上传的图片，上传回执丢了也按原编号去重。
  const deliver = async (commandId: string, uploaded: string[]): Promise<SendResult> => {
    for (const file of picked.slice(uploaded.length)) {
      const data = await readImage(file).catch(() => null);
      if (data === null) return { ok: false, message: t('composer.imageReadFailed', { name: file.name }) };
      const up = await (await host()).command('attachment.add', { mediaType: file.type as 'image/png', data }, `${commandId}:attachment:${uploaded.length}`);
      if (!up.ok) return up;
      uploaded.push(up.data.id);
    }
    const attachments = uploaded.length ? uploaded : undefined;
    if (onStart) return onStart(commandId, body, attachments);
    return (await hostFor(taskId)).command('session.send', { sessionId: session!.id, text: body, ...(attachments ? { attachments } : {}) }, commandId);
  };
  const canSend = canType && !!body && !unsupportedImages;
  const send = () => {
    if (!canSend) return;
    const sending = unsent.track(taskId, draftKey, draft, deliver);
    setInput({ draft, job: sending, error: null });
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

  const sendLabel = onStart ? (startLabel ?? (initial ? t('composer.retry') : t('composer.sendAndStart'))) : t('composer.send');
  const round = 'inline-flex size-[var(--ctrl-h)] shrink-0 items-center justify-center rounded-full';

  return (
    <div className="flex flex-col gap-2">
      <div>
        {context}
        <div className="flex flex-col gap-1 rounded-[calc(var(--radius-card)+5px)] border border-edge bg-raised px-2.5 pb-2 pt-3 shadow-[0_2px_9px_#16244512] focus-within:border-accent-fg/70">
          {picked.length > 0 && (
            <div className="flex flex-wrap gap-2 px-1.5 pb-1">
              {picked.map((p, i) => (
                <span key={i} className="relative">
                  <PickedImage file={p} />
                  <button type="button" aria-label={t('composer.removeImage')} disabled={busy} onClick={() => edit({ text, picked: picked.filter((_, j) => j !== i) })} className="absolute -right-1.5 -top-1.5 inline-flex size-[18px] items-center justify-center rounded-full border border-line bg-raised text-fg2 hover:text-fg">
                    <Icon name="x" size={10} />
                  </button>
                </span>
              ))}
            </div>
          )}
          {unsupportedImages && <span role="alert" className="px-1.5 text-xs text-red">{t('desk.imageUnsupported')}</span>}
          <textarea
            ref={area}
            onPaste={(e) => {
              if (!canAttach) return;
              const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
              if (files.length) {
                e.preventDefault();
                addFiles(files);
              }
            }}
            aria-label={onStart ? t('composer.needLabel') : t('composer.label', { agent: agentLabel })}
            rows={1}
            autoFocus={focus && !!onStart && !startLabel} data-composer
            value={text}
            placeholder={placeholder}
            disabled={!canType}
            onChange={(e) => edit({ text: e.target.value, picked })}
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
              edit({ text: el.value.slice(0, at) + '\n' + el.value.slice(el.selectionEnd), picked });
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
                    <input ref={fileInput} type="file" accept={IMAGE_TYPES.join(',')} multiple hidden onChange={(e) => { addFiles(e.target.files ?? []); e.target.value = ''; }} />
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
                    className={`${round} ml-1 bg-accent text-on-accent disabled:bg-sel disabled:text-fg3`}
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
        <Collaborators taskId={task.id} />
        <div className="flex flex-col gap-1.5">
          <h2 className="m-0 text-[length:var(--fs)] font-semibold">{t('info.need')}</h2>
          {task.need ? <div className="whitespace-pre-wrap rounded-card border border-line bg-surface px-3.5 py-2.5">{task.need}</div> : <p className="m-0 text-fg3">{t('info.noNeed')}</p>}
        </div>
      </div>
    </div>
  );
}

// ---------- 谁在这个任务里 ----------
// 组织任务才有：发起人、执行设备的主人，和他们加进来的协作成员。协作成员能对话、答审批、换 agent；开始、收尾、放弃还是发起人和设备主人的事。
// 让不让加由执行设备把关（它的派发策略），所以要它在线、任务已经送到
function Collaborators({ taskId }: { taskId: string }) {
  const org = useStore((s) => s.org);
  const shared = useStore((s) => s.orgTasks[taskId]);
  const device = useDevice(shared?.deviceId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!org?.org || !org.me || !shared) return null;
  const me = org.me.memberId;
  const nameOf = (id: string) => (id === me ? t('org.me') : (org.members.find((m) => m.id === id)?.name ?? t('collab.gone')));
  const role = roleOf(org, shared);
  const list = shared.participants ?? [];
  const { members, ownerOnly } = addableMembers(org, shared);
  const ready = org.connected && shared.delivery === 'delivered' && (device?.id === org.me.deviceId || !!device?.online);
  const change = async (memberId: string, on: boolean) => {
    setBusy(true);
    const r = await (await host()).command(on ? 'org.addParticipant' : 'org.removeParticipant', { taskId, memberId });
    setBusy(false);
    setError(r.ok ? null : r.message);
  };
  const person = (id: string, what: string, action?: React.ReactNode) => (
    <li key={`${what}:${id}`} className="flex min-h-[38px] items-center gap-2 border-t border-line px-3.5 py-1.5 first:border-t-0">
      <Avatar name={nameOf(id)} />
      <span className="min-w-0 flex-1 truncate">{nameOf(id)}</span>
      <span className="shrink-0 text-[length:var(--fs2)] text-fg3">{what}</span>
      {action}
    </li>
  );
  const sameOwner = device?.memberId === shared.createdBy;
  return (
    <section aria-label={t('collab.title')} className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <h2 className="m-0 flex-1 text-[length:var(--fs)] font-semibold">{t('collab.title')}</h2>
        {role === 'full' && members.length > 0 && (
          <Popup small icon="plus" label={t('collab.add')} value="" disabled={busy || !ready} title={ready ? undefined : t('collab.notReady')}
            options={[{ value: '', label: t('collab.add') }, ...members.map((m) => ({ value: m.id, label: m.name }))]}
            onChange={(id) => { if (id) void change(id, true); }} />
        )}
      </div>
      <ul className="m-0 list-none overflow-hidden rounded-card border border-line bg-surface p-0">
        {person(shared.createdBy, t(sameOwner ? 'collab.creatorOwner' : 'collab.creator'))}
        {device && !sameOwner && person(device.memberId, t('collab.owner'))}
        {list.map((id) => person(id, t('collab.member'), (role === 'full' || id === me) && (
          <Button small disabled={busy || !ready} title={ready ? undefined : t('collab.notReady')} onClick={() => void change(id, false)}>{t(id === me && role !== 'full' ? 'collab.leave' : 'collab.remove')}</Button>
        )))}
      </ul>
      <p className="m-0 text-[length:var(--fs2)] text-fg3">
        {t('collab.note')}
        {role === 'full' && ownerOnly && ` ${t('collab.ownerOnly')}`}
        {role === 'full' && !ownerOnly && !members.length && !list.length && ` ${t('collab.nobody')}`}
      </p>
      {error && <span role="alert" className="text-[length:var(--fs2)] text-red">{error}</span>}
    </section>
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
  if (!editing) return <h1 title={task.title} className="m-0 line-clamp-2 min-w-0 break-words text-xl font-semibold">{task.title}</h1>;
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

const savedTab = (): TaskTab => {
  const v = remember.get('task.panelTab');
  return v === 'changes' || v === 'terminal' ? v : 'info';
};

// 选中的任务拥有会话订阅，包括列表的自动预览。退回看板、切换任务、离开组织都撤销订阅。
function useConversation(taskId: string, remote: boolean, available: boolean) {
  const [error, setError] = useState(false);
  const [tick, retry] = useState(0);
  useEffect(() => {
    setError(false);
    if (!available) return;
    let live = true;
    const load = async () => {
      if (remote) {
        const h = await host();
        if (!live) return;
        await h.command('org.watch', { taskId, on: true });
      }
      if (live) await useStore.getState().loadTask(taskId, () => live);
    };
    void load().catch(() => { if (live) setError(true); });
    return () => {
      live = false;
      if (remote) void host().then((h) => h.command('org.watch', { taskId, on: false })).catch(() => {});
    };
  }, [taskId, remote, available, tick]);
  return { error, reload: () => retry((n) => n + 1) };
}

export function TaskPage({ taskId, solo = true }: { taskId: string; solo?: boolean }) {
  const task = useTask(taskId);
  const view = useStore((s) => s.view);
  const open = useStore((s) => s.open);
  const request = taskRequest(view, taskId);
  const explicit = !!request;
  const now = useMinuteTick();
  // 默认让列表和对话并排。人点开面板、宽度又不够时，列表才把位置让给它（D38）。
  const asked = request?.tab;
  const [tab, setTab] = useState<TaskTab>(() => asked ?? savedTab());
  const [panelShown, setPanelOpen] = useState(!!asked);
  // 列表还在旁边时不用「返回列表」；让出位置以后才给返回箭头
  const listYielded = useDesk((s) => s.yielded);
  useEffect(() => {
    if (view.name === 'board') setPanelOpen(false);
    if (asked) { setTab(asked); setPanelOpen(true); }
  }, [view, asked]);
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
    if (!which) return;
    setTab(which);
    remember.set('task.panelTab', which);
  };
  const [editing, setEditing] = useState(false);
  const sessions = useStore((s) => s.sessions[taskId]);
  // 别的设备上的任务：agent、模型、项目都是那台设备上的；命令和查询经主机转过去（hostFor）
  const remote = useRemote(taskId);
  const remoteDevice = useDevice(remote?.deviceId);
  const role = useTaskRole(taskId);
  const org = useStore((s) => s.org);
  const agents = useAgentsFor(taskId);
  const pendingKind = useStore((s) => s.pending.find((p) => p.taskId === taskId)?.item.kind);
  // 别的设备上的任务：还没送到、连不上主机、那台设备不在线、轮不到我操作时，这里只能看
  // 执行设备已经不在组织里了：只剩主机上存的对话，谁也操作不了。发起人、所有者、管理员可以把它归档收起来
  const gone = deviceGone(org, remote);
  const mayShelve = canShelve(org, remote);
  const deviceName = gone ? t('org.deviceGone') : deviceLabel(org, remoteDevice);
  const undelivered = remote && remote.delivery !== 'delivered' ? remote.delivery : null;
  const iCreated = !!remote && remote.createdBy === org?.me?.memberId;
  const blocked = !remote
    ? undefined
    : undelivered
      ? t('composer.notDelivered')
      : !org?.connected
        ? t('task.hubOffline')
        : gone
          ? t('task.deviceGone')
        : !remoteDevice?.online
          ? t('task.deviceOffline', { device: deviceName })
          : role === 'view'
            ? t('composer.readonly')
            : undefined;
  // 审批和提问我能不能答：设备的主人都能；发起人要那台设备没有收紧成只有主人能答
  const canAnswer = !remote || (!blocked && !!pendingKind && (remoteDevice?.memberId === org?.me?.memberId || remoteDevice?.policy.approvals === 'both'));
  const talk = !remote || !blocked; // 能不能在任务里说话、换模型和权限、换 agent：发起人、设备主人、协作成员
  const act = talk && role === 'full'; // 能不能对这个任务做操作（改名、开始、收尾、放弃、归档）：协作成员不行
  // 组织任务板上的这一条（这台设备上的组织任务也有）：对话里写明每句话是谁说的要用
  const shared = useStore((s) => s.orgTasks[taskId]);
  const startedBy = shared?.createdBy;
  const connected = useStore((s) => s.connected);
  const readable = canReadConversation(connected, org, remote);
  const available = readable && (!remote || !!remoteDevice?.online);
  const conversation = useConversation(taskId, !!remote, readable);
  const session = sessions?.at(-1);
  const draftKey = task ? unsent.keyFor(taskId, task.status, sessions) : 'chat';
  const preparing = task?.status === 'queued' || task?.status === 'preparing';
  const notStarted = draftKey === 'start' && !preparing;
  // 第一条需求由发起人发（D10）：别人派来还没开始的任务，和协作成员遇到没开始成的任务，都等发起人
  const otherSender = startedBy && startedBy !== org?.me?.memberId && (task?.status === 'backlog' || (role === 'collab' && notStarted));
  const awaitSender = otherSender ? t('desk.awaitSender', { name: org?.members.find((m) => m.id === startedBy)?.name ?? '' }) : undefined;
  // 不是我说的话，在上面写明是谁说的。个人任务不写
  const speaker = (by?: string) => {
    const id = senderOf(org, shared, by);
    return !id || id === org?.me?.memberId ? null : (org?.members.find((m) => m.id === id)?.name ?? t('collab.gone'));
  };
  const agentLabel = agents.find((a) => a.id === task?.agent)?.label ?? task?.agent ?? 'agent';
  // 还没开始的任务：模型和权限先记在这里，开始时一起带上；开始之后改的是会话上的
  const agentInfo = agents.find((a) => a.id === task?.agent);
  // 模型列表向 agent 实时要（按账号和 agent 自己的配置给）；agent 声明了能选模型才去要
  // 备用列表不是空的就去要（Codex 的备用列表只有「默认」一项）；要回来的不止一项才显示下拉
  const canPickModel = (agentInfo?.models.length ?? 0) > 0;
  const modelList = useStore((s) => (task ? s.models[modelsKey(task.agent, remote?.deviceId)] : undefined));
  // 列表被清掉了（那台设备上 agent 的情况变了）也重新要
  const noModels = !modelList;
  // 自动预览不启动模型探测。直接在预览里写消息也可以唤出模型选项。
  const [composing, setComposing] = useState(false);
  const requestModels = (explicit || composing) && talk && !awaitSender && !task?.archived;
  useEffect(() => {
    if (requestModels && task?.agent && canPickModel && noModels) void useStore.getState().loadModels(task.agent, remote?.deviceId);
  }, [requestModels, task?.agent, canPickModel, remote?.deviceId, noModels]);
  const defaultModel = modelList?.find((m) => m.isDefault)?.id ?? 'default';
  const modes = agentInfo?.permissionModes ?? [];
  // 对话里 agent 名字后面显示的模型：agent 报上来的实际模型优先，没报过就用人选的
  const usingModel = session?.activeModel ? prettyModel(session.activeModel) : session?.model ? modelLabel(session.model, modelList) : null;
  const [startModel, setStartModel] = useState('');
  const [startMode, setStartMode] = useState('');
  const efforts = agentInfo?.efforts ?? [];
  const [startEffort, setStartEffort] = useState('');
  // 开始和重新打开都以第一条需求开启新会话。发哪条命令只看任务当前状态，回执丢失也不会卡在「重新打开」。
  const start = async (id: string, text: string, attachments?: string[]): Promise<SendResult> => {
    const r = await (await hostFor(taskId)).command(notStarted ? 'run.start' : 'run.reopen', {
      taskId, prompt: text, ...(attachments ? { attachments } : {}),
      ...(startModel && startModel !== defaultModel ? { model: startModel } : {}),
      ...(startMode && startMode !== modes[0]?.id ? { permissionMode: startMode } : {}),
      ...(startEffort && startEffort !== efforts[0]?.id ? { effort: startEffort } : {}),
    }, id);
    if (r.ok && !notStarted) {
      setStartModel('');
      setStartMode('');
      setStartEffort('');
    }
    // 准备过程中点了取消，不算出错，保留原稿。
    return r.ok || r.code !== 'cancelled' ? r : { ok: false, message: '' };
  };
  const [tuneError, setTuneError] = useState<string | null>(null);
  const [reviving, setReviving] = useState(false);
  // 模型下拉的选项：主要的在前，老版本收在「更早的版本」里；现在选着的不在列表里（以前选的别名）也放进去，免得显示成空的
  // 发出去会开一个新会话的时候（还没开始的任务、重新打开完成的任务）：模型和权限选的是「开始时带上的」，不是现有会话上的
  const fresh = draftKey === 'start' || draftKey === 'reopen';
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
  const [switching, setSwitching] = useState<string | null>(null); // 要换成的 agent；空字符串是还没选
  const transcript = useRef<HTMLDivElement>(null);
  const project = useStore((s) => (task?.projectId ? s.projects[task.projectId] : undefined));
  // 窗口窄、放不下两栏：面板打开时盖住对话
  const narrow = bodyWidth > 0 && bodyWidth < CHAT_MIN + paneMin.panel;
  const cover = panelShown && narrow;
  // 改动摘要、图片、工作区位置都可能晚于消息出现。仅在本来就读到末尾时跟随内容，
  // 不要在翻看旧消息时把人拽回去，也不要让 scrollIntoView 带动整个工作台滚动。
  useLayoutEffect(() => {
    const box = transcript.current;
    const content = box?.firstElementChild;
    if (!box || !content) return;
    let following = true;
    const track = () => {
      if (box.clientHeight) following = box.scrollHeight - box.clientHeight - box.scrollTop < 28;
    };
    const follow = () => { if (following && box.clientHeight) box.scrollTop = box.scrollHeight; };
    const observer = new ResizeObserver(follow);
    observer.observe(content);
    observer.observe(box);
    box.addEventListener('scroll', track);
    follow();
    return () => { observer.disconnect(); box.removeEventListener('scroll', track); };
  }, [hasTask, taskId]);

  // 工具调用每结束一个、任务状态每变一次，就重新算一遍改动
  const toolsDone = items.filter((i) => i.kind === 'tool' && i.state !== 'running').length;
  const refresh = `${toolsDone}:${task?.status}:${remoteDevice?.online}`;
  const { workspace: currentWorkspace, changes, problem, reload } = useChanges(taskId, refresh, available);
  const workspace = currentWorkspace ?? remote?.workspace ?? null;
  const [openError, setOpenError] = useState<string | null>(null);
  const openIn = async (where: 'folder' | 'terminal') => {
    const r = await (await host()).command('workspace.open', { taskId, in: where });
    setOpenError(r.ok ? null : r.message);
  };

  if (!task) return null;
  const closed = task.status === 'done' || task.status === 'cancelled';
  const canCancel = act && ['backlog', 'queued', 'running', 'needs_input', 'in_review', 'failed'].includes(task.status);
  const canArchive = act && !task.archived && closed;
  // 结束了的任务可以拿回来（D36）：完成的重新打开，已取消的重新开始。归档了的要先取消归档；
  // 别的设备上的要轮得到我操作，而且那台设备现在连得上
  const canRevive = !task.archived && act;
  const canReopen = task.status === 'done' && canRevive;
  const revive = async (what: 'restart' | 'resume') => {
    setReviving(true);
    const r = what === 'restart' ? await (await hostFor(taskId)).command('run.restart', { taskId }) : await resumeTask(task);
    setReviving(false);
    setTuneError(r.ok ? null : r.message);
  };
  const shelve = async (on: boolean) => {
    const r = await (await host()).command('org.shelve', { taskId, on });
    setTuneError(r.ok ? null : r.message);
  };
  const withdraw = async () => {
    const r = await (await host()).command('org.withdraw', { taskId });
    if (!r.ok) setTuneError(r.message);
  };
  // 换 agent：还没开始的只是换一个；开始了的要在进行中、等你处理、待审阅或失败时，换成另一个装好的 agent 接着做
  const others = agents.filter((a) => a.installed && a.id !== task.agent);
  // 别的设备上的任务：发起人、那台设备的主人、协作成员都能换，换成那台设备上装好的 agent；让不让由那台设备把关。
  // 还没开始的任务只有发起人和设备主人能换（协作成员要等第一条需求发出去）
  const canSwitch = (act || (talk && task.status !== 'backlog')) && !task.archived && others.length > 0 && ['backlog', 'running', 'needs_input', 'in_review', 'failed'].includes(task.status);
  const question = (pendingKind ?? remote?.waiting) === 'question';
  const waiting = task.status === 'needs_input' && canAnswer;
  const chipText = gone ? t('card.deviceGone') : task.status === 'needs_input' ? t(question ? (waiting ? 'card.waitingAnswer' : 'card.waitingOtherAnswer') : (waiting ? 'card.waitingApproval' : 'card.waitingOtherApproval'))
    : task.status === 'failed' && notStarted ? t('inbox.neverStarted') : t(STATUS[task.status].label);
  const showBranch = workspace?.branch && (workspace.status === 'active' || workspace.status === 'kept');
  // 任务所在的项目叫什么（别的设备上的任务用那边报上来的名字）
  const placeName = remote ? remote.projectName : project?.name;

  const page = visibleTaskTab(tab, !!remote);
  const tabButton = (key: TaskTab, label: string, count?: number) => (
    <button
      type="button"
      role="tab"
      aria-selected={page === key}
      onClick={() => showPanel(true, key)}
      className={`no-drag box-border inline-flex h-full items-center gap-1.5 whitespace-nowrap border-b-2 text-xs ${page === key ? 'border-accent-fg font-semibold text-fg' : 'border-transparent text-fg2 hover:text-fg'}`}
    >
      {label}
      {!!count && <span className="inline-flex h-4 items-center rounded-full bg-bubble px-[5px] text-[11px] font-medium leading-none text-fg2">{count}</span>}
    </button>
  );
  const fileCount = changes?.files.length ?? 0;

  const changeButton = fileCount > 0 && changes && (
    <button type="button" onClick={() => showPanel(true, 'changes')} className="inline-flex items-center gap-2 self-start rounded-ctrl border border-line bg-queue px-2.5 py-2 text-xs text-fg2 hover:border-accent-fg">
      <Icon name="diff" size={14} />{t('desk.changed', { n: fileCount })}
      <span className="font-mono text-[11px] text-green">+{changes.additions}</span><span className="font-mono text-[11px] text-red">−{changes.deletions}</span><Icon name="right" size={12} />
    </button>
  );
  const firstAsk = items.find((i) => (i.kind === 'approval' || i.kind === 'question') && i.state === 'pending');
  const firstApproval = items.find(isPendingApproval);
  return (
    <>
      <div ref={body} className="flex min-h-0 min-w-0 flex-1">
        <section aria-label={t('task.tabChat')} className={cover ? 'hidden' : 'flex min-w-0 flex-1 flex-col'}>
          <Header
            left={<>
              {(solo || (panelShown && listYielded)) && <IconButton icon="left" label={t(task.archived ? 'task.backArchived' : 'desk.backList')}
                onClick={() => panelShown && !solo ? showPanel(false) : open({ name: task.archived ? 'archived' : 'board' })} />}
              <ProjectIcon id={task.projectId} />
              <span className="truncate text-xs font-semibold text-fg2">{placeName || t(task.projectId ? 'card.projectRemoved' : 'card.noProject')}</span>
              {task.number > 0 && <span className="shrink-0 text-xs text-fg3">/　#{task.number}</span>}
            </>}
            right={<>
              <button type="button" aria-label={t('desk.reviewAction')} onClick={() => showPanel(true, 'changes')} className="inline-flex items-center gap-1.5 border-r border-line pr-3 text-xs text-fg2 hover:text-fg">
                <Icon name="diff" size={14} />{t('task.tabChanges')} {fileCount || ''}
              </button>
              <IconButton icon="panel" label={t(panelShown ? 'task.panelHide' : 'task.panelShow')} onClick={() => showPanel(!panelShown)} />
              <Menu
                label={t('task.more')}
                items={[
                  { label: t('task.rename'), icon: 'pencil', disabled: !act || !!undelivered, onSelect: () => setEditing(true) },
                  // 打开目录、终端、项目设置 都是任务所在那台电脑上的事，别的设备上的任务不提供
                  ...(remote ? [] : [
                    { label: t('task.openFolder'), icon: 'folder' as const, disabled: !workspace, onSelect: () => void openIn('folder') },
                    { label: t('task.openTerminal'), icon: 'terminal' as const, disabled: !workspace, onSelect: () => void openIn('terminal') },
                    ...(task.projectId ? [{ label: t('task.projectSettings'), icon: 'gear' as const, onSelect: () => useStore.getState().setProjectSettings(task.projectId!) }] : []),
                  ]),
                  { label: notStarted ? t('task.switchAgentNotStarted') : t('task.switchAgent'), icon: 'spark' as const, disabled: !canSwitch, onSelect: () => setSwitching('') },
                  'sep',
                  ...(canArchive ? [{ label: t('task.archive'), icon: 'archive' as const, onSelect: () => void (async () => (await hostFor(taskId)).command('task.archive', { taskId }))() }] : []),
                  ...(task.archived && !gone ? [{ label: t('task.unarchive'), icon: 'archive' as const, onSelect: () => void (async () => (await host()).command('task.unarchive', { taskId }))() }] : []),
                  // 执行设备已经退出组织的：归档、放回只改主机上的任务板
                  ...(mayShelve && !undelivered ? [{ label: t(remote?.shelved ? 'task.unshelve' : 'task.shelve'), icon: 'archive' as const, onSelect: () => void shelve(!remote?.shelved) }] : []),
                  // 还没送到那台设备的：撤回就行，不用放弃
                  ...(undelivered && iCreated ? [{ label: t('task.withdraw'), icon: 'trash' as const, danger: true, onSelect: () => void withdraw() }] : []),
                  ...(undelivered ? [] : [{ label: t('task.cancel'), icon: 'trash' as const, danger: true, disabled: !canCancel, onSelect: () => open({ name: 'task', taskId, ask: 'cancel' }) }]),
                ]}
              />
            </>}
          />
          <div className="shrink-0 px-[var(--chat-pad)] pb-4 pt-5">
            <div className="mx-auto flex max-w-[760px] flex-col gap-1.5">
              <Title task={task} editing={editing} onDone={() => setEditing(false)} />
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-fg3">
                <span className={`inline-flex items-center gap-1 ${waiting ? 'text-amber' : task.status === 'failed' ? 'text-red' : ''}`}>
                  <Icon name={waiting ? question ? 'question' : 'shield' : task.status === 'in_review' ? 'eye' : closed ? 'complete' : task.status === 'backlog' ? 'todo' : 'progress'} size={14} />{chipText}
                </span> · {formatAgo(Math.max(0, now - task.updatedAt))}
                {task.archived && <Chip>{t('task.archived')}</Chip>}
              </div>
            </div>
          </div>
          <div ref={transcript} className="min-h-0 flex-1 overflow-y-auto px-[var(--chat-pad)] [overflow-anchor:none]">
            <div className="mx-auto flex min-h-full w-full max-w-[760px] flex-col gap-4 pb-3">
              {conversation.error && <div role="alert" className="flex items-center gap-2 text-fg2">{t('desk.loadFailed')}<Button small onClick={conversation.reload}>{t('card.retry')}</Button></div>}
              {/* 准备中还没有会话：先把发出去的需求显示出来 */}
              {!items.length && task.status === 'preparing' && task.need && <div className="max-w-[560px] self-end whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-bubble px-4 py-3 leading-[22px]">{task.need}</div>}
              {/* 别的设备上的任务：它现在卡在哪一步、为什么这里只能看 */}
              {remote && undelivered && (
                <div className="flex flex-col gap-2 rounded-card border border-line bg-surface px-3.5 py-3">
                  <span className={undelivered === 'rejected' ? 'text-red' : 'text-fg2'}>
                    {undelivered === 'rejected' ? t('task.deliveryRejected', { device: deviceName, reason: remote.reason }) : t(undelivered === 'outbox' ? 'task.deliveryOutbox' : undelivered === 'queued' ? 'task.deliveryQueued' : 'task.deliveryPending', { device: deviceName })}
                  </span>
                  {iCreated && <div><Button small onClick={() => void withdraw()}>{t('task.withdraw')}</Button></div>}
                </div>
              )}
              {remote && !gone && !undelivered && !closed && role !== 'full' && <p className="m-0 text-[length:var(--fs2)] text-fg3">{t(role === 'collab' ? 'task.remoteCollab' : 'task.remoteReadonly', { device: deviceName })}</p>}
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
                      if (b.kind === 'who') return <span key={b.id} className="-mb-2 inline-flex items-center gap-2 text-xs text-fg3"><span className="text-accent-fg"><Icon name="spark" size={17} /></span><strong className="text-[13px] text-fg">{label}</strong>{model && ` · ${model}`}</span>;
                      if (b.kind === 'tools') return <ToolRun key={b.id} items={b.items} />;
                      const item = b.item;
                      if (item.kind === 'user') {
                        const who = speaker(item.by);
                        return (
                          <div key={item.id} className="flex max-w-[88%] flex-col items-end gap-1.5 self-end">
                            {who && <span className="inline-flex items-center gap-1.5 text-[length:var(--fs3)] text-fg3"><Avatar name={who} />{who}</span>}
                            {!!item.attachments?.length && <div className="flex flex-wrap justify-end gap-1.5">{item.attachments.map((a) => <Thumb key={a.id} id={a.id} taskId={taskId} />)}</div>}
                            <div className="whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-bubble px-4 py-3 leading-[22px]">{item.text}</div>
                          </div>
                        );
                      }
                      if (item.kind === 'agent') return <Markdown key={item.id} text={item.text} />;
                      if (item.kind === 'notice') return <p key={item.id} className="m-0 text-[length:var(--fs2)] text-fg3">{item.text}</p>;
                      if (item.kind === 'approval') return <Fragment key={item.id}>{item === firstAsk && changeButton}<Approval item={item} agentLabel={label} workspace={workspace} taskId={taskId} canAnswer={latest && canAnswer} shortcut={explicit && !cover && item === firstApproval} /></Fragment>;
                      if (item.kind === 'question') return <Fragment key={item.id}>{item === firstAsk && changeButton}<QuestionCard item={item} taskId={taskId} canAnswer={latest && canAnswer} /></Fragment>;
                      return null;
                    })}
                  </Fragment>
                );
              })}
              {!firstAsk && changeButton}
              {task.status === 'in_review' && act && <button type="button" className="flex items-center gap-2 rounded-ctrl bg-well px-3 py-3 text-left text-xs text-fg2 hover:bg-sel" onClick={() => showPanel(true, 'changes')}>
                <span className="text-review"><Icon name="eye" size={14} /></span>{t('desk.review')}
              </button>}
              {awaitSender && !undelivered && <p className="text-fg2">{awaitSender}</p>}
              {!items.length && problem && <p role="alert" className="m-0 text-red">{t('task.prepareFailed', { reason: problem })}</p>}
              {!items.length && !problem && notStarted && task.status === 'failed' && !gone && <p role="alert" className="m-0 text-red">{t('task.startFailed')}</p>}
              {/* 还没开始：中间只放一句话，问要做什么；任务只有标题、发了才开始这件事写在下面一行小字里（D10） */}
              {!items.length && !problem && notStarted && task.status === 'backlog' && !undelivered && !awaitSender && act && (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 pb-6 text-center">
                  <span className="flex text-fg3"><Icon name="spark" size={30} /></span>
                  <h2 className="m-0 text-[22px] font-semibold leading-8">{placeName ? t('task.askWhatIn', { agent: agentLabel, project: placeName }) : t('task.askWhat', { agent: agentLabel })}</h2>
                  <p className="m-0 max-w-[440px] text-[length:var(--fs2)] text-fg3">{t('task.notStartedBody', { agent: agentLabel })}</p>
                </div>
              )}
              {!items.length && !problem && !notStarted && sessions !== undefined && task.status !== 'preparing' && <p className="m-0 text-[length:var(--fs2)] text-fg3">{t('task.noSession')}</p>}
              {/* 执行设备已经退出组织：放在对话最后，打开任务时一眼能看到 */}
              {remote && gone && !undelivered && (
                <div className="flex flex-col gap-2 rounded-card border border-line bg-surface px-3.5 py-3">
                  <span className="text-fg2">{remote.shelved
                    ? t('task.goneShelved', { name: remote.shelved.by === org?.me?.memberId ? t('org.me') : (org?.members.find((m) => m.id === remote.shelved!.by)?.name ?? t('collab.gone')), date: formatDate(remote.shelved.at) })
                    : t('task.goneBody')}</span>
                  {mayShelve
                    ? <div><Button small onClick={() => void shelve(!remote.shelved)}>{t(remote.shelved ? 'task.unshelve' : 'task.shelve')}</Button></div>
                    : !remote.shelved && <span className="text-[length:var(--fs2)] text-fg3">{t('task.goneAsk')}</span>}
                </div>
              )}
              {/* 出错停下、已经结束的任务，在对话最后说清楚现在能做什么（D36） */}
              {task.status === 'failed' && !notStarted && act && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-card border border-line bg-surface px-3.5 py-2.5">
                  <span className="min-w-0 flex-[1_1_260px] text-fg2">{t('task.stoppedHint', { agent: agentLabel })}</span>
                  <Button kind="primary" disabled={reviving} onClick={() => void revive('resume')}>{reviving ? t('common.working') : t('card.resume')}</Button>
                </div>
              )}
              {task.status === 'done' && (canReopen || task.archived) && (
                <p className="m-0 text-[length:var(--fs2)] text-fg3">{t(task.archived ? 'task.doneArchivedHint' : 'task.doneHint', { agent: agentLabel })}</p>
              )}
              {task.status === 'cancelled' && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-card border border-line bg-surface px-3.5 py-2.5">
                  <span className="min-w-0 flex-[1_1_260px] text-fg2">{t(task.archived ? 'task.cancelledArchivedHint' : 'task.cancelledHint')}</span>
                  {canRevive && <Button disabled={reviving} onClick={() => void revive('restart')}>{reviving ? t('common.working') : t('task.restart')}</Button>}
                </div>
              )}
            </div>
          </div>
          <div onFocusCapture={() => setComposing(true)} className="shrink-0 px-[var(--chat-pad)] pb-5 pt-1">
            <div className="mx-auto w-full max-w-[760px]">
              <Composer
                key={draftKey} taskId={taskId} draftKey={draftKey} focus={explicit && !cover}
                session={session}
                closed={closed && !canReopen}
                onStart={notStarted || canReopen ? start : undefined}
                startHint={notStarted ? undefined : t('task.reopenHint', { agent: agentLabel })}
                startLabel={notStarted ? undefined : t('task.reopen')}
                agentLabel={agentLabel}
                initial={notStarted ? task.need : ''}
                canSteer={agents.find((a) => a.id === session?.agent)?.steer}
                // 图片要先传到任务所在的那台设备上，别的设备上的任务先不支持
                canAttach={!remote && agentInfo?.images}
                blocked={blocked ?? awaitSender}
                preparing={preparing}
                // 输入框上沿一行：这个任务在哪台设备、哪个项目、哪个分支上干活。点了在右边看详情
                context={
                  <button type="button" title={t('task.tabInfo')} onClick={() => showPanel(true, 'info')} className="flex h-8 w-full items-center gap-x-2 overflow-hidden px-0.5 text-left text-[length:var(--fs3)] text-fg3 hover:text-fg2">
                    <Icon name={remote ? platformIcon(remoteDevice?.platform ?? '') : deviceIcon} size={13} />
                    <span className="max-w-[52%] truncate">{remote ? deviceName : t('desk.local')}</span>
                    {remoteDevice && !remoteDevice.online && <span>· {t('org.offlineState')}</span>}
                    {(workspace?.mode ?? task.workspaceMode) && <span className="shrink-0">·　{t((workspace?.mode ?? task.workspaceMode) === 'worktree' ? 'desk.worktree' : 'desk.inPlace')}</span>}
                    {showBranch && <><Icon name="branch" size={13} /><span className="min-w-0 truncate">{workspace!.branch}</span></>}
                  </button>
                }
                tuning={talk && !awaitSender ? {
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
                } : undefined}
              />
              {tuneError && <span role="alert" className="mt-1 block px-1 text-[length:var(--fs2)] text-red">{tuneError}</span>}
              {openError && <span role="alert" className="mt-1 block px-1 text-[length:var(--fs2)] text-red">{openError}</span>}
            </div>
          </div>
        </section>
        {panelShown && (
          <WorkbenchPane pane="panel" split={!cover} tab={tab}>
            <div role="tablist" aria-label={t('task.panel')} className={`flex h-[var(--bar)] shrink-0 items-center gap-x-5 border-b border-line pl-4 pr-2 ${isMac ? 'drag' : ''}`}>
              {cover && <Reveal />}
              {tabButton('changes', t('task.tabChanges'))}
              {tabButton('info', t('task.tabInfo'))}
              {!remote && tabButton('terminal', t('task.tabTerminal'))}
              <span className="flex-1" />
              <IconButton icon="x" label={cover ? t('task.panelBack') : t('task.panelHide')} onClick={() => showPanel(false)} />
            </div>
            {page === 'changes' && remote && !available ? (
              <p className="p-5 text-sm leading-6 text-fg2">{blocked ?? t('nav.hostOffline')}</p>
            ) : page === 'changes' ? (
              <ChangesTab
                task={task}
                workspace={workspace}
                changes={changes}
                refresh={refresh}
                onDone={reload}
                canOperate={act}
                canComment={talk}
                onContinue={() => {
                  showPanel(false);
                  requestAnimationFrame(() => body.current?.querySelector<HTMLTextAreaElement>('[data-composer]')?.focus());
                }}
                agentLabel={agentLabel}
                // 批注发回会话：会话在等下一句话（或断开了、能重新接上）时才能发
                send={{
                  can: talk && !closed && !!session && (session.status === 'idle' || session.status === 'failed'),
                  run: async (text) => (await hostFor(taskId)).command('session.send', { sessionId: session!.id, text }),
                }}
              />
            ) : page === 'terminal' ? (
              <TerminalTab taskId={taskId} workspace={workspace} onOpenSystem={() => void openIn('terminal')} />
            ) : (
              <InfoTab task={task} workspace={workspace} agentLabel={agentLabel} />
            )}
          </WorkbenchPane>
        )}
      </div>
      {switching !== null && <SwitchAgent task={task} workspace={workspace} changes={changes} fromLabel={agentLabel} notStarted={notStarted} running={task.status === 'running' || task.status === 'needs_input'} initialTo={switching} onClose={() => setSwitching(null)} />}
      {request?.ask === 'cancel' && <CancelTask task={task} onClose={() => {
        if (useStore.getState().view === request) open({ name: 'task', taskId });
      }} />}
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
