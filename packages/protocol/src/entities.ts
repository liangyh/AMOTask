import { z } from 'zod';

// 任务状态，见 docs/architecture.md §5.3
export const TASK_STATUSES = [
  'backlog', 'queued', 'preparing', 'running', 'needs_input', 'in_review', 'finishing', 'done', 'failed', 'cancelled',
] as const;
export const TaskStatusSchema = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

// 允许的状态流转。task 模块按这张表拒绝非法的移动。
// 只有人能让任务结束（完成、已取消），结束了的也能拿回来（D36）：完成的可以重新打开，已取消的可以重新开始。
// 失败不是结局：没开始成的可以重试，做到一半断了的可以接着做。
export const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  backlog: ['queued', 'cancelled'],
  queued: ['preparing', 'cancelled', 'backlog', 'done'], // backlog：排着队时 Host 重启了，回到待办；done：重新打开到一半 Host 重启了，回到完成
  preparing: ['running', 'failed', 'backlog', 'done'], // backlog：人取消了准备，任务回到待办；done：重新打开时没准备成或者取消了，回到完成
  // cancelled：人放弃了这个任务。除了正在准备和收尾的那一小会儿，没结束的任务都可以放弃。
  running: ['needs_input', 'in_review', 'failed', 'cancelled'],
  needs_input: ['running', 'in_review', 'failed', 'cancelled'], // in_review：等人的时候被人叫停
  in_review: ['running', 'finishing', 'cancelled'],
  finishing: ['in_review', 'done', 'cancelled'], // cancelled：收尾时选了丢弃
  done: ['queued'], // 重新打开：重建工作区，开一个新对话接着做
  failed: ['queued', 'running', 'cancelled'], // running：断开的会话重新接上了
  cancelled: ['backlog'], // 重新开始：回到待办，标题和需求还在，改动在放弃时已经丢了
};

// 任务在哪里干活。建任务时由人明确选，系统不替人决定：
// worktree：新建一个分支和一个独立的工作目录；in_place：不隔离，直接在项目目录里改
export const WorkspaceModeSchema = z.enum(['worktree', 'in_place']);
export type WorkspaceMode = z.infer<typeof WorkspaceModeSchema>;

export const TaskSchema = z.object({
  id: z.string(),
  title: z.string(),
  need: z.string(),
  status: TaskStatusSchema,
  agent: z.string(),
  projectId: z.string().nullable(), // 在哪个项目里干活；演示用的假 agent 可以没有
  workspaceMode: WorkspaceModeSchema.nullable().default(null), // 选了项目的任务一定有；没选项目的是 null
  baseBranch: z.string().nullable().default(null), // 用 worktree 时从哪个分支开始；null 表示用项目目录当前所在的分支
  archived: z.boolean().default(false), // 归档了的任务不在看板上显示
  number: z.number().int().default(0), // 任务编号：这台设备上从 1 往上数，分支名和 worktree 目录用它；0 是还没编号的老数据
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Task = z.infer<typeof TaskSchema>;

// 一个项目就是本机上的一个目录，通常是一个 git 仓库
export const ProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  isGit: z.boolean(),
  createdAt: z.number(),
  // 项目设置，只用在「独立的 worktree」上（直接在项目目录里干活时不动这些）：
  setupScript: z.string().default(''), // 建好 worktree 之后在里面跑的命令，比如 npm install；空的就不跑
  include: z.string().default(''), // 要从项目目录复制到 worktree 的被 git 忽略的文件，写法和 .gitignore 一样；和项目里的 .worktreeinclude 一起算
  fetch: z.boolean().default(true), // 开始前先 git fetch，看本地的基线分支是不是落后了
  // 新建任务时预先选好的（建的时候还能改）。空的是不指定：agent 用设置里的默认，基线用项目目录当前所在的分支
  defaultAgent: z.string().default(''),
  baseBranch: z.string().default(''),
});
export type Project = z.infer<typeof ProjectSchema>;

// 准备工作区的一步：拉取远端、建分支和 worktree、复制被忽略的文件、跑 setup 脚本
export const PrepStepSchema = z.object({
  step: z.enum(['fetch', 'worktree', 'copy', 'setup']),
  // warn：要提醒一下（连不上远端、本地分支落后、复制出错），不挡着任务；failed：这一步没成（setup 脚本出错也算，但它不挡着任务）
  state: z.enum(['pending', 'running', 'done', 'skipped', 'warn', 'failed', 'cancelled']),
  detail: z.string().default(''),
});
export type PrepStep = z.infer<typeof PrepStepSchema>;

// 任务的工作区：任务在哪个目录、哪个分支上干活
export const WorkspaceSchema = z.object({
  taskId: z.string(),
  repoPath: z.string(), // 项目的主工作区
  mode: WorkspaceModeSchema,
  path: z.string(), // agent 实际干活的目录
  branch: z.string().nullable(),
  baseBranch: z.string().nullable(),
  baseCommit: z.string().nullable(),
  status: z.enum(['active', 'merged', 'kept', 'pr', 'discarded']), // pr：推到远端并开了 PR
  prUrl: z.string().nullable().default(null), // 开好的 PR 的地址；没装 gh 时是去开 PR 的链接；都没有是 null
  createdAt: z.number(),
});
export type Workspace = z.infer<typeof WorkspaceSchema>;

export const ChangedFileSchema = z.object({
  path: z.string(),
  status: z.enum(['added', 'modified', 'deleted', 'renamed']),
  additions: z.number(),
  deletions: z.number(),
});
export type ChangedFile = z.infer<typeof ChangedFileSchema>;

export const FinishActionSchema = z.enum(['merge', 'pr', 'keep', 'discard']);
export type FinishAction = z.infer<typeof FinishActionSchema>;

// 这台设备上能用的 agent
// agent 能用的一个模型。id 是交给 agent 的写法；label 是好读的名字（Opus 5.5）
export const ModelOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().default(''),
  isDefault: z.boolean().default(false), // 「默认」：跟随 agent 自己的设置；label 是它现在指向的模型，看不出来时是空的
  main: z.boolean().default(true), // false 的是老版本，界面收在后面
});
export type ModelOption = z.infer<typeof ModelOptionSchema>;

export const AgentInfoSchema = z.object({
  id: z.string(),
  label: z.string(),
  installed: z.boolean(),
  version: z.string().optional(),
  detail: z.string().optional(),
  needsProject: z.boolean(), // 要在一个项目目录里才能干活
  steer: z.boolean().default(false), // 干活途中能插话
  models: z.array(z.string()).default([]), // 能选模型时不是空的（具体列表用 agent.models 查，这里只是 agent 自带的备用列表）
  login: z.enum(['subscription', 'apiKey', 'none']).nullable().default(null), // 登录了没有；看不出来是 null
  // 能选的权限模式，第一个是默认；名字和说明由 agent 的适配器给（各家不一样）。空的就不显示
  permissionModes: z.array(z.object({ id: z.string(), label: z.string(), description: z.string().default('') })).default([]),
  // 能选的思考强度，第一个是默认（跟随 agent 自己的设置）；空的就不显示
  efforts: z.array(z.object({ id: z.string(), label: z.string(), description: z.string().default('') })).default([]),
  images: z.boolean().default(false), // 能不能附上图片
});
export type AgentInfo = z.infer<typeof AgentInfoSchema>;

// failed：会话断开了（出错、Host 重启），发一条消息可以重新接上；closed：任务收尾时结束的，不能再聊
// 项目目录现在的 git 情况。每次都是现查的，不存。
export const ProjectGitSchema = z.object({
  isGit: z.boolean(),
  hasCommits: z.boolean(), // 还没有任何提交的仓库建不了 worktree
  current: z.string().nullable(), // 项目目录现在所在的分支；游离状态是 null
  defaultBranch: z.string().nullable(), // 远端的默认分支，没有远端时猜 main 或 master
  branches: z.array(z.string()), // 本地分支
  remote: z.string().nullable(), // origin 的地址
  worktreeInclude: z.string().nullable().default(null), // 项目里 .worktreeinclude 的内容；没有这个文件是 null
});
export type ProjectGit = z.infer<typeof ProjectGitSchema>;

// 在任务目录里跑的一次命令（终端标签页）
export const TerminalRunSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  command: z.string(),
  cwd: z.string(),
  output: z.string(),
  exitCode: z.number().nullable(),
  running: z.boolean(),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
});
export type TerminalRun = z.infer<typeof TerminalRunSchema>;

// 这台设备自己的情况
export const DeviceInfoSchema = z.object({
  name: z.string(), // 主机名
  platform: z.string(), // darwin、win32、linux
  arch: z.string(),
  dataDir: z.string(),
  version: z.string(), // AMOTask 的版本
  git: z.object({ installed: z.boolean(), version: z.string().optional() }),
  gh: z.object({ installed: z.boolean(), version: z.string().optional() }).default({ installed: false }), // GitHub 的命令行，开 PR 用
  home: z.string().default(''), // 家目录：界面显示路径时把它缩成 ~
});
export type DeviceInfo = z.infer<typeof DeviceInfoSchema>;

export const SessionStatusSchema = z.enum(['running', 'waiting_approval', 'waiting_answer', 'idle', 'failed', 'closed']);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const SessionSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  agent: z.string(),
  status: SessionStatusSchema,
  cwd: z.string().nullable(),
  agentRef: z.string().nullable(), // agent 自己的会话 id，恢复会话时用
  model: z.string().nullable().default(null), // 用哪个模型；null 是跟随 agent 自己的设置
  permissionMode: z.string().nullable().default(null), // 权限模式；null 是 agent 的默认（每次询问）
  effort: z.string().nullable().default(null), // 思考强度；null 是跟随 agent 自己的设置
  activeModel: z.string().nullable().default(null), // agent 报上来的、实际在用的模型（比如 claude-opus-5-5）；没报过是 null
  createdAt: z.number(),
});
export type Session = z.infer<typeof SessionSchema>;

// agent 向人提的问题：每个问题有几个选项，也可以自己写答案
export const QuestionSchema = z.object({
  id: z.string(),
  header: z.string().optional(),
  question: z.string(),
  options: z.array(z.object({ label: z.string(), description: z.string().optional() })),
  multiSelect: z.boolean(),
});
export type Question = z.infer<typeof QuestionSchema>;
export const AnswerSchema = z.object({ id: z.string(), values: z.array(z.string()) });
export type Answer = z.infer<typeof AnswerSchema>;

// 会话内容是一串 item。审批和提问也是 item，这样界面、重连补课、远程同步走同一条路。
const itemBase = { id: z.string(), sessionId: z.string(), seq: z.number(), at: z.number() };

export const ItemSchema = z.discriminatedUnion('kind', [
  // attachments：附上的图片（只记编号和类型，图片本身用 attachment.get 取）
  // by：谁发的（成员编号）。只有经主机从别的设备发来的才有；没有的是在任务所在的这台设备上发的，也就是设备的主人
  z.object({ ...itemBase, kind: z.literal('user'), text: z.string(), attachments: z.array(z.object({ id: z.string(), mediaType: z.string() })).optional(), by: z.string().optional() }),
  z.object({ ...itemBase, kind: z.literal('agent'), text: z.string(), done: z.boolean() }),
  z.object({
    ...itemBase, kind: z.literal('tool'), verb: z.string(), target: z.string(), meta: z.string().optional(),
    state: z.enum(['running', 'ok', 'error']),
  }),
  z.object({
    ...itemBase, kind: z.literal('approval'), title: z.string(), command: z.string(),
    tool: z.string().optional(), detail: z.string().optional(),
    // always：选「本次会话内总是允许」会放行什么（给人看的说明）。agent 没给就不提供这个选项。
    always: z.string().optional(), alwaysAllowed: z.boolean().optional(),
    state: z.enum(['pending', 'approved', 'denied', 'cancelled']), note: z.string().optional(),
  }),
  z.object({
    ...itemBase, kind: z.literal('question'), questions: z.array(QuestionSchema),
    state: z.enum(['pending', 'answered', 'dismissed', 'cancelled']), answers: z.array(AnswerSchema).optional(),
  }),
  z.object({ ...itemBase, kind: z.literal('notice'), text: z.string() }),
]);
export type Item = z.infer<typeof ItemSchema>;
export type ItemOf<K extends Item['kind']> = Extract<Item, { kind: K }>;

// ---------- 组织与组网（M3），见 docs/architecture.md §5.7、§5.8 ----------

export const MemberRoleSchema = z.enum(['owner', 'admin', 'member']);
export type MemberRole = z.infer<typeof MemberRoleSchema>;
export const MemberSchema = z.object({ id: z.string(), name: z.string(), role: MemberRoleSchema, joinedAt: z.number() });
export type Member = z.infer<typeof MemberSchema>;

// 设备策略：设备主人说了算，只能在这台设备上改
const policyFields = {
  dispatch: z.enum(['owner', 'members', 'org']), // 谁可以给这台设备派任务：只有主人、指定成员、全组织
  members: z.array(z.string()), // dispatch 是 members 时，允许的成员
  projects: z.union([z.literal('all'), z.array(z.string())]), // 别人可以派哪些项目（这台设备上的项目编号）
  permission: z.enum(['ask', 'any']), // 别人派来的任务最高用什么权限：只能每次询问，或 agent 提供的模式都行（跳过所有审批的模式 agent 本来就不提供）
  accept: z.enum(['manual', 'auto']), // 别人派来任务时：要主人点接受，还是自动接受
  maxConcurrent: z.number().int().min(1).max(20), // 别人派来的任务同时最多跑几个
  approvals: z.enum(['both', 'owner']), // 别人派来的任务，审批和提问谁能答：发起人和主人都行（先答为准），或只有主人
};
// 没设过的项用默认值（用户定的，D27、D28）：组织里的成员都能派、全部项目、权限模式不限、要主人点接受、同时最多 2 个、发起人和主人都能答
export const DevicePolicySchema = z.object({
  dispatch: policyFields.dispatch.default('org'),
  members: policyFields.members.default([]),
  projects: policyFields.projects.default('all'),
  permission: policyFields.permission.default('any'),
  accept: policyFields.accept.default('manual'),
  maxConcurrent: policyFields.maxConcurrent.default(2),
  approvals: policyFields.approvals.default('both'),
});
export type DevicePolicy = z.infer<typeof DevicePolicySchema>;
// 改策略时传的：只带要改的那几项。不能直接拿 DevicePolicySchema.partial() 用——它会把没传的项补成默认值，
// 结果每改一项，别的项都被默认值盖掉
export const DevicePolicyPatchSchema = z.object(policyFields).partial();

// 设备上报的能力：装了哪些 agent、配置了哪些项目。项目只报名字，不报本机路径
export const DeviceProjectSchema = z.object({ id: z.string(), name: z.string(), isGit: z.boolean(), remote: z.string().nullable().default(null) }); // remote：规范化后的 origin 地址，认出「同一个仓库」用
export type DeviceProject = z.infer<typeof DeviceProjectSchema>;
export const DeviceReportSchema = z.object({
  name: z.string().max(200), platform: z.string().max(40), version: z.string().max(40),
  agents: z.array(AgentInfoSchema).max(50), projects: z.array(DeviceProjectSchema).max(500),
});
export type DeviceReport = z.infer<typeof DeviceReportSchema>;

export const OrgDeviceSchema = DeviceReportSchema.extend({
  id: z.string(), memberId: z.string(), // 主人
  online: z.boolean(), lastSeenAt: z.number(),
  isHost: z.boolean(), // 组织的主机（Hub 在这台设备上）
  policy: DevicePolicySchema,
  activeTasks: z.number(), // 正在这台设备上进行的组织任务
});
export type OrgDevice = z.infer<typeof OrgDeviceSchema>;

// 组织任务送到执行设备了没有。outbox：还在发起的设备上，等主机上线；queued：等执行设备上线；pending：等设备主人点接受
export const DeliverySchema = z.enum(['outbox', 'queued', 'pending', 'delivered', 'rejected']);
export type Delivery = z.infer<typeof DeliverySchema>;

// 组织任务板上的一个任务。task 是执行设备上那个任务的快照（还没送到时由 Hub 按派发的内容拼出来）
export const OrgTaskSchema = z.object({
  task: TaskSchema,
  deviceId: z.string(), // 在哪台设备上做
  createdBy: z.string(), // 发起人（成员编号）
  delivery: DeliverySchema,
  reason: z.string().default(''), // 没送成的原因
  projectName: z.string().default(''),
  workspace: WorkspaceSchema.nullable().default(null),
  waiting: z.enum(['approval', 'question']).nullable().default(null), // 在等人处理什么
  // 协作成员（成员编号）：发起人和设备主人之外，也能在任务里对话、答审批、换 agent 的人。开始、收尾、放弃还是只有发起人和设备主人能做
  participants: z.array(z.string()).default([]),
  // 执行设备退出组织之后，发起人、所有者或管理员把这张单子归档收了起来（谁、什么时候）。记录都留着；那台设备重新加入、接回任务时清掉
  shelved: z.object({ by: z.string(), at: z.number() }).nullable().default(null),
});
export type OrgTask = z.infer<typeof OrgTaskSchema>;

// 加入申请：一台设备申请加入组织，等所有者或管理员批准。code 是核对码，申请的那台设备上显示的是同一个
export const JoinApplicationSchema = z.object({ id: z.string(), memberName: z.string(), deviceName: z.string(), platform: z.string(), code: z.string(), at: z.number() });
export type JoinApplication = z.infer<typeof JoinApplicationSchema>;

// 这台设备发出去、还没有结果的加入申请。rejected：被拒绝了，留着给人看，重新申请或点掉后才没有
export const OrgApplicationSchema = z.object({
  orgId: z.string(), orgName: z.string(), address: z.string(), memberName: z.string(),
  code: z.string(), // 核对码
  state: z.enum(['pending', 'rejected']), at: z.number(),
});
export type OrgApplication = z.infer<typeof OrgApplicationSchema>;

export const AuditEntrySchema = z.object({
  id: z.number(), at: z.number(),
  memberId: z.string().nullable(), memberName: z.string(), // 谁做的；在执行设备上直接做的记在设备主人名下
  deviceId: z.string().nullable(), taskId: z.string().nullable(),
  action: z.string(), detail: z.string(),
});
export type AuditEntry = z.infer<typeof AuditEntrySchema>;

// 这台设备和组织的关系。没加入组织时 org 是 null，其余都是空的
export const OrgStateSchema = z.object({
  org: z.object({ id: z.string(), name: z.string() }).nullable(),
  me: z.object({ memberId: z.string(), name: z.string(), role: MemberRoleSchema, deviceId: z.string() }).nullable(),
  isHost: z.boolean(), // 这台设备是组织的主机
  connected: z.boolean(), // 现在连没连上主机
  hubAddress: z.string(), // 主机的地址
  addresses: z.array(z.string()), // 主机才有：别的设备手动填地址时可以填哪些
  members: z.array(MemberSchema),
  devices: z.array(OrgDeviceSchema),
  policy: DevicePolicySchema, // 这台设备的策略
  outbox: z.number(), // 等主机上线后再发出去的有几件
  application: OrgApplicationSchema.nullable().default(null), // 还没加入时：发出去的加入申请
});
export type OrgState = z.infer<typeof OrgStateSchema>;

// 局域网里发现的组织
export const DiscoveredOrgSchema = z.object({ orgId: z.string(), orgName: z.string(), ownerName: z.string().default(''), hostName: z.string(), address: z.string(), members: z.number() }); // ownerName：组织所有者的名字，比主机的机器名好认
export type DiscoveredOrg = z.infer<typeof DiscoveredOrgSchema>;

// 别人派到这台设备、等主人点接受的任务
export const IncomingSchema = z.object({
  taskId: z.string(), title: z.string(), projectId: z.string().nullable(), projectName: z.string(), agent: z.string(),
  workspaceMode: WorkspaceModeSchema.nullable(), baseBranch: z.string().nullable(),
  from: z.object({ memberId: z.string(), name: z.string() }), at: z.number(),
});
export type Incoming = z.infer<typeof IncomingSchema>;

// 别的设备上等人处理的审批和提问
export const RemotePendingSchema = z.object({ taskId: z.string(), sessionId: z.string(), deviceId: z.string(), item: ItemSchema });
export type RemotePending = z.infer<typeof RemotePendingSchema>;
