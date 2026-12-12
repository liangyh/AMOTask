import { useState } from 'react';
import { host } from './host';
import { useStore } from './store';
import { Button, Icon } from './ui';

// 第一次打开（还没有项目，也没有任务）时显示：这台电脑上检测到了什么，缺的只提示那一项，然后引导加第一个项目。

function Check({ ok, name, children }: { ok: boolean; name: string; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2.5 border-t border-line px-3.5 py-2.5 first:border-t-0">
      <span className={`mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full ${ok ? 'bg-green-dot text-window' : 'border border-fg3'}`}>{ok && <Icon name="check" size={11} />}</span>
      <span className="flex min-w-0 flex-col">
        <span className="font-semibold">{name}</span>
        <span className="text-xs text-fg2">{children}</span>
      </span>
    </li>
  );
}

export function Welcome() {
  const agents = useStore((s) => s.agents);
  const device = useStore((s) => s.device);
  const setNewTaskOpen = useStore((s) => s.setNewTaskOpen);
  const [adding, setAdding] = useState(false);
  const [path, setPath] = useState('');
  const [error, setError] = useState<string | null>(null);

  const add = async (dir: string) => {
    if (!dir.trim()) return;
    const r = await (await host()).command('project.add', { path: dir.trim() });
    setError(r.ok ? null : r.message);
  };
  // 在桌面应用里弹系统的选文件夹对话框；在浏览器里只能手动填路径
  const pick = async () => {
    if (!window.amotask?.pickFolder) return setAdding(true);
    const dir = await window.amotask.pickFolder();
    if (dir) await add(dir);
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[560px] flex-col gap-5 px-5 py-10">
        <div className="flex flex-col gap-1.5">
          <h2 className="m-0 text-[20px] font-semibold leading-7">欢迎使用 AMOTask</h2>
          <p className="m-0 text-fg2">不用注册，也不用配置服务器。下面是在这台电脑上检测到的情况。</p>
        </div>

        <ul className="m-0 list-none overflow-hidden rounded-card border border-line bg-surface p-0">
          <Check ok={!!device?.git.installed} name="git">
            {!device ? '正在检测…' : device.git.installed ? `已安装${device.git.version ? ` ${device.git.version}` : ''}，任务可以在独立的 worktree 里干活。` : '没找到。任务只能直接在项目目录里干活；装好 git 后重启 AMOTask 就能用 worktree。'}
          </Check>
          {agents.map((a) => (
            <Check key={a.id} ok={a.installed} name={a.label}>
              {a.installed ? (a.detail ?? '可以用。') : `没找到。${a.detail ?? '装好后重启 AMOTask 就能用。'}`}
            </Check>
          ))}
        </ul>

        <div className="flex flex-col gap-2.5">
          <p className="m-0 text-fg2">先添加一个项目文件夹（你的代码仓库），然后新建任务。</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button kind="primary" onClick={() => void pick()}>
              <Icon name="folder" size={14} />
              添加项目文件夹
            </Button>
            <Button onClick={() => setNewTaskOpen(true)}>先不加项目，直接新建任务</Button>
          </div>
          {adding && (
            <div className="flex items-center gap-2">
              <input
                type="text"
                aria-label="项目文件夹的路径"
                autoFocus
                value={path}
                placeholder="项目文件夹的完整路径"
                onChange={(e) => setPath(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void add(path)}
                className="h-7 min-w-0 flex-1 rounded-ctrl border border-line bg-field px-2.5 font-mono text-xs text-fg outline-0 [[data-platform=win]_&]:h-8"
              />
              <Button onClick={() => void add(path)}>添加</Button>
            </div>
          )}
          {error && <span role="alert" className="text-xs text-red">{error}</span>}
        </div>
      </div>
    </div>
  );
}
