import { useCallback, useEffect, useRef, useState } from 'react';
import type { TerminalRun, Workspace } from '@amotask/protocol';
import { host } from './host';
import { t } from './i18n';
import { Button, Icon } from './ui';

// 任务页的「终端」标签页：在任务的目录里跑一次性的命令，实时看输出。
// 不是真正的终端（没有 PTY），交互式程序用不了；要完整的终端，用「更多操作 → 在终端里打开」。

const seconds = (r: TerminalRun) => (((r.endedAt ?? Date.now()) - r.startedAt) / 1000).toFixed(1);

export function TerminalTab({ taskId, workspace, onOpenSystem }: { taskId: string; workspace: Workspace | null; onOpenSystem(): void }) {
  const [runs, setRuns] = useState<TerminalRun[]>([]);
  const [command, setCommand] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [cursor, setCursor] = useState(-1); // 在历史里翻到第几条，-1 是正在输入的
  const [error, setError] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const running = runs.find((r) => r.running);
  // 工作区还在才能跑：用 worktree 的在 worktree 里，直接在项目目录里干活的在项目目录里
  const cwd = workspace?.status === 'active' ? workspace.path : null;

  const load = useCallback(async () => {
    const r = await (await host()).query('terminal.runs', { taskId }).then((x) => x.data, () => null);
    if (r) setRuns(r);
  }, [taskId]);
  useEffect(() => {
    void load();
  }, [load]);
  // 有命令在跑时，每 0.4 秒取一次输出
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => void load(), 400);
    return () => clearInterval(id);
  }, [running, load]);
  const tail = runs.at(-1)?.output.length ?? 0;
  // 副作用写成语句块：scrollIntoView 在新版浏览器里会返回 Promise，直接返回会被 React 当成清理函数
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [runs.length, tail]);

  const run = async () => {
    const c = command.trim();
    if (!c || !cwd || running) return;
    setError(null);
    const r = await (await host()).command('terminal.run', { taskId, cwd, command: c });
    if (!r.ok) return setError(r.message);
    setHistory((h) => [...h.filter((x) => x !== c), c].slice(-50));
    setCursor(-1);
    setCommand('');
    await load();
  };
  const stop = async () => running && (await host()).command('terminal.kill', { runId: running.id });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto bg-field px-4 py-3 font-mono text-xs leading-5" onClick={() => box.current?.focus()}>
        <p className="m-0 mb-2 font-sans text-[length:var(--fs2)] text-fg3">
          {t('terminal.note')}{' '}
          <button type="button" onClick={onOpenSystem} className="text-accent-fg hover:underline">{t('terminal.openSystem')}</button>
        </p>
        {runs.map((r) => (
          <div key={r.id} className="mb-3">
            <div className="text-fg2"><span className="select-none text-fg3">$ </span>{r.command}</div>
            {r.output && <pre className="m-0 whitespace-pre-wrap break-words text-fg">{r.output}</pre>}
            <div className={`font-sans text-[length:var(--fs2)] ${r.running ? 'text-fg3' : r.exitCode === 0 ? 'text-green' : 'text-red'}`}>
              {r.running ? t('terminal.running', { s: seconds(r) }) : r.exitCode === null ? t('terminal.stopped', { s: seconds(r) }) : t('terminal.exited', { code: r.exitCode, s: seconds(r) })}
            </div>
          </div>
        ))}
        {!runs.length && <p className="m-0 font-sans text-fg3">{cwd ? t('terminal.empty') : t('terminal.noWorkspace')}</p>}
        <div ref={end} />
      </div>
      <div className="flex shrink-0 items-center gap-2 border-t border-line px-4 py-2.5">
        <span className="flex min-w-0 max-w-[40%] items-center gap-1.5 font-mono text-xs text-fg3" title={cwd ?? ''}>
          <Icon name="folder" size={13} />
          <span className="truncate">{cwd ? cwd.split(/[\\/]/).at(-1) : '—'}</span>
          <span className="select-none">$</span>
        </span>
        <input
          ref={box}
          type="text"
          aria-label={t('terminal.inputLabel')}
          placeholder={cwd ? t('terminal.placeholder') : t('terminal.noWorkspace')}
          disabled={!cwd}
          value={command}
          onChange={(e) => {
            setCommand(e.target.value);
            setCursor(-1);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) void run();
            // ↑ ↓ 翻之前跑过的命令
            if (e.key === 'ArrowUp' && history.length) {
              e.preventDefault();
              const i = cursor === -1 ? history.length - 1 : Math.max(0, cursor - 1);
              setCursor(i);
              setCommand(history[i]!);
            }
            if (e.key === 'ArrowDown' && cursor !== -1) {
              e.preventDefault();
              const i = cursor + 1;
              setCursor(i >= history.length ? -1 : i);
              setCommand(i >= history.length ? '' : history[i]!);
            }
          }}
          className="h-[var(--ctrl-h)] min-w-0 flex-1 border-0 bg-transparent p-0 font-mono text-xs text-fg outline-0"
        />
        {running ? (
          <Button small kind="danger" onClick={() => void stop()}>{t('terminal.stop')}</Button>
        ) : (
          <Button small kind="primary" disabled={!cwd || !command.trim()} onClick={() => void run()}>{t('terminal.run')}</Button>
        )}
      </div>
      {error && <p role="alert" className="m-0 border-t border-line px-4 py-1.5 text-[length:var(--fs2)] text-red">{error}</p>}
    </div>
  );
}
