import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { host, isMac, keyHint } from './host';
import { formatElapsed, t } from './i18n';
import { pendingText } from './Board';
import { hostFor, start, useStore } from './store';
import { Button, Dot, useMinuteTick } from './ui';

// 托盘（菜单栏）弹出面板，照设计稿的 tray：等你处理的事在上面，能批准的直接批准；下面是进行中的任务。
// 桌面壳用 ?window=tray 打开一个小窗口显示它，点到别处就收起。

export function TrayPanel() {
  const tasks = useStore((s) => s.tasks);
  const pending = useStore((s) => s.pending);
  const loaded = useStore((s) => s.loaded);
  const now = useMinuteTick();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void start();
    // 面板是透明窗口里的一块，页面本身不要底色
    document.documentElement.dataset.window = 'tray';
  }, []);
  // 内容多少变了，告诉桌面壳把窗口调到合适的高度
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const report = () => void window.amotask?.trayResize?.(Math.ceil(el.getBoundingClientRect().height) + 2);
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // ⌘O / Ctrl+O 打开主窗口
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        void window.amotask?.showMain?.();
      }
      if (e.key === 'Escape') void window.amotask?.hideTray?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const waiting = pending.filter((p) => tasks[p.taskId]);
  const running = Object.values(tasks).filter((x) => x.status === 'running' || x.status === 'preparing').sort((a, b) => a.updatedAt - b.updatedAt);
  const approve = async (p: (typeof waiting)[number]) => {
    await (await hostFor(p.taskId)).command('approval.respond', { sessionId: p.sessionId, itemId: p.item.id, decision: 'approve' });
  };
  // 只有一个单选问题、而且有选项时，选项直接做成按钮在这里答；别的情况打开主窗口去答
  const [answering, setAnswering] = useState<string | null>(null);
  const [answerError, setAnswerError] = useState<string | null>(null);
  const answer = async (p: (typeof waiting)[number], value: string) => {
    if (p.item.kind !== 'question') return;
    const q = p.item.questions[0]!;
    setAnswering(p.item.id);
    setAnswerError(null);
    const r = await (await hostFor(p.taskId)).command('question.answer', { sessionId: p.sessionId, itemId: p.item.id, answers: [{ id: q.id, values: [value] }] });
    setAnswering(null);
    if (!r.ok) setAnswerError(r.message);
  };
  const head = (text: string, n: number, amber?: boolean) => (
    <div className="flex items-center gap-1.5 px-3 pb-1 pt-2.5 text-[length:var(--fs3)] font-semibold text-fg3">
      {text}
      <span className={amber && n ? 'text-amber' : ''}>{n}</span>
    </div>
  );

  return (
    <div ref={box} className={`m-px overflow-hidden border border-line bg-surface ${isMac ? 'rounded-[12px]' : 'rounded-[8px]'}`}>
      {head(t('tray.waiting'), waiting.length, true)}
      {!waiting.length && <p className="m-0 px-3 py-1.5 text-[length:var(--fs2)] text-fg3">{loaded ? t('tray.nothing') : t('common.loading')}</p>}
      {waiting.map((p) => {
        const q = p.item.kind === 'question' ? p.item.questions[0] : undefined;
        const simple = p.item.kind === 'question' && p.item.questions.length === 1 && !!q && !q.multiSelect && q.options.length > 0;
        return (
          <div key={p.item.id} className="flex flex-col gap-1.5 px-3 py-1.5">
            <div className="flex items-center gap-2.5">
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-semibold">{tasks[p.taskId]!.title}</span>
                <span className={`text-[length:var(--fs2)] text-amber ${simple ? '' : 'truncate'}`}>{simple ? q!.question : pendingText(p)}</span>
              </div>
              {p.item.kind === 'approval' ? (
                <Button small kind="primary" onClick={() => void approve(p)}>{t('approval.approve')}</Button>
              ) : (
                <Button small kind={simple ? 'ghost' : 'primary'} onClick={() => void window.amotask?.openTaskFromTray?.(p.taskId)}>{simple ? t('tray.openTask') : t('tray.answer')}</Button>
              )}
            </div>
            {simple && (
              <div className="flex flex-wrap gap-1.5">
                {q!.options.map((o) => (
                  <Button key={o.label} small disabled={answering === p.item.id} title={o.description} onClick={() => void answer(p, o.label)}>{o.label}</Button>
                ))}
              </div>
            )}
          </div>
        );
      })}
      {answerError && <p role="alert" className="m-0 px-3 py-1 text-[length:var(--fs2)] text-red">{answerError}</p>}
      <div className="mt-1.5 h-px bg-line" />
      {head(t('tray.running'), running.length)}
      {!running.length && <p className="m-0 px-3 py-1.5 text-[length:var(--fs2)] text-fg3">{t('tray.noneRunning')}</p>}
      {running.map((x) => (
        <button key={x.id} type="button" onClick={() => void window.amotask?.openTaskFromTray?.(x.id)} className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-sel/50">
          <Dot className="bg-accent-fg" />
          <span className="min-w-0 flex-1 truncate">{x.title}</span>
          <span className="whitespace-nowrap text-[length:var(--fs2)] text-fg3">{formatElapsed(now - x.updatedAt)}</span>
        </button>
      ))}
      <div className={`mt-1.5 flex items-center gap-2 border-t border-line p-2 ${isMac ? '' : 'bg-chrome'}`}>
        <Button small kind="ghost" hint={keyHint('O')} onClick={() => void window.amotask?.showMain?.()}>{t('tray.open')}</Button>
        <span className="flex-1" />
        <Button small icon="plus" onClick={() => void window.amotask?.newTaskFromTray?.()}>{t('board.newTask')}</Button>
      </div>
    </div>
  );
}
