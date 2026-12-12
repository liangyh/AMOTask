import { useState } from 'react';
import { getAppearance, remember, setAppearance, type Appearance } from './prefs';
import { useStore } from './store';
import { Dot } from './ui';

// 设置页。外观和默认 agent 是这台设备上这个界面的偏好，记在本机；
// 「这台设备」和「环境」是向 Host 查出来的，只读。

const APPEARANCES: { id: Appearance; name: string }[] = [
  { id: 'system', name: '跟随系统' },
  { id: 'light', name: '浅色' },
  { id: 'dark', name: '深色' },
];
const PLATFORMS: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <h2 className="m-0 px-1 pb-1 text-xs font-semibold text-fg3">{title}</h2>
      <div className="overflow-hidden rounded-card border border-line bg-surface">{children}</div>
    </section>
  );
}
function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-line px-3.5 py-2.5 first:border-t-0">
      <div className="flex min-w-[140px] flex-[1_1_180px] flex-col">
        <span>{label}</span>
        {hint && <span className="text-xs text-fg3">{hint}</span>}
      </div>
      <div className="flex min-w-0 flex-[2_1_260px] items-center gap-2">{children}</div>
    </div>
  );
}
const Mono = ({ children }: { children: React.ReactNode }) => <span className="min-w-0 select-text break-all font-mono text-xs text-fg2">{children}</span>;

export function Settings() {
  const agents = useStore((s) => s.agents);
  const device = useStore((s) => s.device);
  const connected = useStore((s) => s.connected);
  const usable = agents.filter((a) => a.installed);
  const [appearance, setLook] = useState(getAppearance());
  const [agent, setAgent] = useState(() => usable.find((a) => a.id === remember.get('agent'))?.id ?? usable[0]?.id ?? '');

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[680px] flex-col gap-5 p-5">
        <Section title="界面">
          <Row label="外观" hint="选跟随系统时，系统切换深浅色，界面立刻跟着变">
            <div role="radiogroup" aria-label="外观" className="inline-flex rounded-ctrl border border-line bg-field p-0.5">
              {APPEARANCES.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  role="radio"
                  aria-checked={appearance === a.id}
                  onClick={() => {
                    setLook(a.id);
                    setAppearance(a.id);
                  }}
                  className={`h-6 rounded-[4px] px-3 text-xs [[data-platform=win]_&]:h-7 ${appearance === a.id ? 'bg-raised font-semibold text-fg shadow-sm' : 'text-fg2'}`}
                >
                  {a.name}
                </button>
              ))}
            </div>
          </Row>
          <Row label="新任务默认用的 agent" hint="新建任务时预先选好，建的时候还可以改">
            <select
              aria-label="新任务默认用的 agent"
              value={agent}
              onChange={(e) => {
                setAgent(e.target.value);
                remember.set('agent', e.target.value);
              }}
              className="h-7 min-w-0 rounded-ctrl border border-line bg-raised px-2 text-fg outline-0 [[data-platform=win]_&]:h-8"
            >
              {usable.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
            </select>
          </Row>
        </Section>

        <Section title="环境">
          <Row label="git" hint={device && !device.git.installed ? '没找到 git：任务只能直接在项目目录里干活，用不了 worktree' : undefined}>
            <Dot className={device?.git.installed ? 'bg-green-dot' : 'border border-fg3'} />
            <span className="text-fg2">{!device ? '…' : device.git.installed ? `已安装${device.git.version ? ` ${device.git.version}` : ''}` : '没找到'}</span>
          </Row>
          {agents.map((a) => (
            <Row key={a.id} label={a.label} hint={a.detail}>
              <Dot className={a.installed ? 'bg-green-dot' : 'border border-fg3'} />
              <span className="text-fg2">{a.installed ? `可以用${a.version && a.version !== '0' ? ` · ${a.version}` : ''}` : '没找到'}</span>
            </Row>
          ))}
        </Section>

        <Section title="这台设备">
          <Row label="设备名"><span className="select-text text-fg2">{device?.name ?? '…'}</span></Row>
          <Row label="系统"><span className="text-fg2">{device ? `${PLATFORMS[device.platform] ?? device.platform} · ${device.arch}` : '…'}</span></Row>
          <Row label="AMOTask 版本"><span className="text-fg2">{device?.version ?? '…'}</span></Row>
          <Row label="数据目录" hint="任务、会话记录和任务的 worktree 都在这里"><Mono>{device?.dataDir ?? '…'}</Mono></Row>
          <Row label="Host" hint="每台设备一个的后台进程，关掉窗口它也继续运行">
            <Dot className={connected ? 'bg-green-dot' : 'border border-fg3'} />
            <span className="text-fg2">{connected ? '已连接' : '没连上'}</span>
            <Mono>{location.origin}</Mono>
          </Row>
        </Section>
      </div>
    </div>
  );
}
