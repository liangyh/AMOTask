import type { Answer, Question } from '@amotask/protocol';

// 所有 agent 都接到这个接口后面，见 docs/architecture.md §5.5。
// session 模块只认这里的归一化事件，不知道背后是 Claude、Codex 还是别的。
// 接一种新的 agent：实现 AgentAdapter，在 Host 里登记，其他地方不用动。

export interface AgentAvailability {
  installed: boolean;
  version?: string;
  detail?: string;
  // 登录了没有：subscription 是用账号登录（订阅），apiKey 是用环境变量里的 API key；看不出来就不给
  login?: 'subscription' | 'apiKey' | 'none';
}

// 各家 agent 能做的事不一样。适配器声明自己支持什么，界面按声明显示功能，不假设都有。
export interface AgentCapabilities {
  needsProject: boolean; // 要在一个项目目录里才能干活
  questions: boolean; // 会向人提问（选项题）
  resume: boolean; // Host 重启后能接着原来的会话
  steer: boolean; // 干活途中能插话
  models?: string[]; // 能选的模型；第一个是默认（跟随 agent 自己的设置）
  // 能选的权限模式；第一个是默认。各家的模式不一样，名字和说明由适配器给，界面照着显示
  permissionModes?: ModeChoice[];
  efforts?: ModeChoice[]; // 能选的思考强度；第一个是默认（跟随 agent 自己的设置）
  images?: boolean; // 消息里能不能带图片
}

export interface ModeChoice { id: string; label: string; description?: string }

// listModels 给的一项：id 是交给 agent 的写法，label 是好读的名字；isDefault 是「跟随 agent 自己的设置」；main 为 false 的是老版本
export interface ModelChoice { id: string; label: string; description?: string; isDefault?: boolean; main?: boolean }

export interface ImageInput { mediaType: string; data: string } // data 是 base64

export interface StartOptions {
  prompt: string;
  cwd?: string; // 任务的工作目录
  resume?: string; // agent 自己的会话 id，恢复时用
  model?: string; // 不给就跟随 agent 自己的设置
  permissionMode?: string; // 不给就是默认（每次询问）
  effort?: string; // 思考强度；不给就跟随 agent 自己的设置
  images?: ImageInput[]; // 第一条消息附上的图片
}

// ref 是 agent 这一侧给消息、工具调用、审批、提问起的编号，同一个 ref 的后续事件是对它的更新
export type AgentEvent =
  | { type: 'session'; sessionRef: string; model?: string } // agent 报出自己的会话 id，以及实际在用的模型
  | { type: 'message'; ref: string; text: string; done: boolean }
  | { type: 'tool'; ref: string; verb: string; target: string; meta?: string; state: 'running' | 'ok' | 'error' }
  // always：这个 agent 支持「本次会话内总是允许」时给，说明会放行什么
  | { type: 'approval'; ref: string; title: string; command: string; tool?: string; detail?: string; always?: string }
  | { type: 'question'; ref: string; questions: Question[] }
  | { type: 'cancelled'; ref: string } // 一个审批或提问不再需要回答了（比如被中断）
  | { type: 'notice'; text: string }
  | { type: 'turn'; outcome: 'done' | 'interrupted' | 'failed'; error?: string };

export interface AgentSession {
  readonly events: AsyncIterable<AgentEvent>;
  send(text: string, images?: ImageInput[]): Promise<void>;
  respond(ref: string, decision: 'approve' | 'deny', opts?: { note?: string; always?: boolean }): Promise<void>;
  answer(ref: string, answers: Answer[] | null): Promise<void>; // null 表示不回答
  interrupt(): Promise<void>;
  dispose(): Promise<void>;
  // 会话中途换模型、换权限模式（声明了 models / permissionModes 的 agent 才有）
  setModel?(model: string | null): Promise<void>;
  setPermissionMode?(mode: string | null): Promise<void>;
  setEffort?(effort: string | null): Promise<void>; // 声明了 efforts 的 agent 才有
}

export interface AgentAdapter {
  readonly id: string;
  readonly label: string;
  readonly capabilities: AgentCapabilities;
  probe(): Promise<AgentAvailability>;
  // 最近用这个 agent 打开过的仓库（绝对路径，最近的在前）。首次启动时列出来让人选
  recentProjects?(): Promise<string[]>;
  // 现在能选哪些模型：问 agent 本身（按账号、设置）。没有这个方法的 agent 用 capabilities.models
  listModels?(): Promise<ModelChoice[]>;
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
