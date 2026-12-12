// 所有 agent 都接到这个接口后面，见 docs/architecture.md §5.5。
// session 模块只认这里的归一化事件，不知道背后是 Claude、Codex 还是别的。

export interface AgentAvailability {
  installed: boolean;
  version?: string;
  loggedIn?: boolean;
  detail?: string;
}

export interface StartOptions {
  prompt: string;
  cwd?: string; // 任务的工作区。M0 还没有工作区模块，先不传
  resume?: string; // agent 自己的会话 id，恢复时用
}

// ref 是 agent 这一侧给消息、工具调用、审批起的编号，同一个 ref 的后续事件是对它的更新
export type AgentEvent =
  | { type: 'message'; ref: string; text: string; done: boolean }
  | { type: 'tool'; ref: string; verb: string; target: string; meta?: string; state: 'running' | 'ok' | 'error' }
  | { type: 'approval'; ref: string; title: string; command: string }
  | { type: 'turn'; outcome: 'done' | 'interrupted' | 'failed'; error?: string };

export interface AgentSession {
  readonly sessionRef: string;
  readonly events: AsyncIterable<AgentEvent>;
  send(text: string): Promise<void>;
  respond(ref: string, decision: 'approve' | 'deny', note?: string): Promise<void>;
  interrupt(): Promise<void>;
  dispose(): Promise<void>;
}

export interface AgentAdapter {
  readonly id: string;
  readonly label: string;
  probe(): Promise<AgentAvailability>;
  start(opts: StartOptions): Promise<AgentSession>;
}

// 把回调式的产出变成 AsyncIterable 的小队列
export class EventQueue<T> implements AsyncIterable<T> {
  private readonly items: T[] = [];
  private readonly waiters: ((r: IteratorResult<T>) => void)[] = [];
  private ended = false;

  push(item: T): void {
    if (this.ended) return;
    const w = this.waiters.shift();
    if (w) w({ value: item, done: false });
    else this.items.push(item);
  }

  end(): void {
    this.ended = true;
    for (const w of this.waiters.splice(0)) w({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const item = this.items.shift();
        if (item !== undefined) return Promise.resolve({ value: item, done: false });
        if (this.ended) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => this.waiters.push(resolve));
      },
    };
  }
}
