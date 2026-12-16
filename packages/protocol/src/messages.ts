import { z } from 'zod';
import { AgentInfoSchema, AnswerSchema, AuditEntrySchema, ChangedFileSchema, DeviceInfoSchema, DevicePolicyPatchSchema, DiscoveredOrgSchema, FinishActionSchema, IncomingSchema, ItemSchema, JoinApplicationSchema, MemberRoleSchema, OrgStateSchema, OrgTaskSchema, ProjectGitSchema, ProjectSchema, RemotePendingSchema, SessionSchema, SessionStatusSchema, TaskSchema, TaskStatusSchema, TerminalRunSchema, WorkspaceModeSchema, WorkspaceSchema, ModelOptionSchema, PrepStepSchema } from './entities';

// 三种消息：命令、事件、查询。命名规则见 docs/architecture.md §5.4。
// 新增一条消息只改这个文件：在对应的表里加一项，类型和校验都从这里推导。

// 命令定义里写了 secretPayload 的，命令记录里不存它的内容（比如图片这种又大又没必要留底的）
export const commandDefs = {
  'attachment.add': {
    // 上传一张要发给 agent 的图片。data 是 base64；返回的编号在发消息时带上
    payload: z.object({ mediaType: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']), data: z.string().min(1).max(8_000_000) }),
    result: z.object({ id: z.string() }),
    secretPayload: true,
  },
  'project.add': {
    payload: z.object({ path: z.string().min(1), name: z.string().optional() }),
    result: z.object({ projectId: z.string() }),
  },
  'project.configure': {
    // 改项目设置：setup 脚本、要复制的被忽略文件、开始前要不要 git fetch、新建任务时预先选的 agent 和基线分支（空字符串是不指定）。
    // 只记在 AMOTask 里，不往项目目录里写东西
    payload: z.object({
      projectId: z.string(), setupScript: z.string().max(20_000).optional(), include: z.string().max(20_000).optional(), fetch: z.boolean().optional(),
      defaultAgent: z.string().max(100).optional(), baseBranch: z.string().max(500).optional(),
    }),
    result: z.object({}),
  },
  'project.remove': {
    // 只是从列表里拿掉，不动磁盘上的任何东西。界面用 run.removeProject，它会先检查还有没有没结束的任务
    payload: z.object({ projectId: z.string() }),
    result: z.object({}),
  },
  'task.delete': {
    // 彻底删除一个已归档的任务（只删任务这一条；会话和工作区的记录由 run.deleteTask 先删掉）
    payload: z.object({ taskId: z.string() }),
    result: z.object({}),
  },
  'task.create': {
    // 标题和需求至少给一个。界面建任务时只给标题：任务停在待办，不发给 agent，
    // 等发起人在任务里发出第一条具体需求（run.start）才开始。直接给了需求的（命令行、以后的派发）默认立刻开始。
    payload: z.object({
      need: z.string().min(1).optional(),
      title: z.string().min(1).optional(),
      agent: z.string().optional(),
      projectId: z.string().optional(),
      // 选了项目就必须给：在独立的 worktree 里干活，还是直接在项目目录里改。不给就建不成。
      workspaceMode: WorkspaceModeSchema.optional(),
      // 用 worktree 时从哪个本地分支开始。不给就用项目目录当前所在的分支。
      baseBranch: z.string().min(1).optional(),
      autoStart: z.boolean().optional(),
      // 任务编号由发起方给：只有组织派来的任务（origin 是 hub）才能带，它在送到这台设备之前就得有编号
      id: z.string().regex(/^task_[a-z0-9]{8,40}$/).optional(),
    }).refine((p) => !!(p.title?.trim() || p.need?.trim()), { message: '标题和需求至少给一个' }),
    result: z.object({ taskId: z.string() }),
  },
  'task.update': {
    // agent：换成哪个 agent 做。已经开始的任务换 agent 用 run.switchAgent，它会停掉旧的、起新的
    payload: z.object({ taskId: z.string(), title: z.string().min(1).optional(), need: z.string().optional(), agent: z.string().min(1).optional() }),
    result: z.object({}),
  },
  'task.archive': {
    // 把已经结束（完成或已取消）的任务从看板上收起来。记录都留着。
    payload: z.object({ taskId: z.string() }),
    result: z.object({}),
  },
  'task.unarchive': {
    payload: z.object({ taskId: z.string() }),
    result: z.object({}),
  },
  'task.move': {
    payload: z.object({ taskId: z.string(), status: TaskStatusSchema }),
    result: z.object({}),
  },
  'workspace.prepare': {
    // reopen：任务收尾过、现在重新打开（D36）。上次留着分支的（只保留分支、开了 PR）在那个分支上重建 worktree；
    // 合并过的从基线分支现在的位置新开一个分支；直接在项目目录里的重新记一下起点。没准备成时上次的记录原样留着
    // 给任务准备工作区。按 mode 来，不替人换方式：选了 worktree 却建不了（不是 git 仓库、还没有提交）就失败
    // number：任务编号，分支名和 worktree 目录用它（task/12-login-retry）；不给就用任务 id 的前几位
    // setup、include、fetch 是项目设置（只对 worktree 有用）。准备的每一步发 workspace.progress；可以用 workspace.cancelPrepare 取消，取消时建了一半的 worktree 和分支会删掉
    payload: z.object({ taskId: z.string(), repoPath: z.string(), title: z.string(), mode: WorkspaceModeSchema, base: z.string().optional(), number: z.number().int().positive().optional(), setup: z.string().optional(), include: z.string().optional(), fetch: z.boolean().optional(), reopen: z.boolean().optional() }),
    result: z.object({ path: z.string() }),
  },
  'workspace.finish': {
    // 收尾的第一步，只处理改动的去向：合并进基线分支、只保留分支、或丢弃。合并和保留会先把没提交的改动提交掉。
    // 这一步不删任何东西，失败了任务可以原样继续。
    payload: z.object({ taskId: z.string(), action: FinishActionSchema, method: z.enum(['squash', 'merge']).optional(), message: z.string().optional() }),
    result: z.object({}),
  },
  'run.start': {
    // 开始一个还在待办的任务（或者上次没开始成、还没有会话的失败任务）：prompt 是发起人在任务里写的具体需求，也是发给 agent 的第一条消息。
    // 按顺序做：记下需求 → 排队 → 准备工作区 → 启动 agent 会话。
    payload: z.object({ taskId: z.string(), prompt: z.string().min(1), model: z.string().optional(), permissionMode: z.string().optional(), effort: z.string().optional(), attachments: z.array(z.string()).max(5).optional() }),
    result: z.object({}),
  },
  'run.reopen': {
    // 重新打开一个已经完成的任务（D36）：重建工作区 → 开一个新对话，prompt 是这一轮要做的事，也是新对话收到的第一条消息。
    // 新对话不带之前的内容（用户定的），之前的对话留着能看。没准备成、或者准备时取消了，任务回到完成，什么都不变
    payload: z.object({ taskId: z.string(), prompt: z.string().min(1), model: z.string().optional(), permissionMode: z.string().optional(), effort: z.string().optional(), attachments: z.array(z.string()).max(5).optional() }),
    result: z.object({}),
  },
  'run.restart': {
    // 重新开始一个已取消的任务（D36）：回到待办，标题、需求、之前的对话都在。改动在放弃时已经丢了，要重新发需求从头做
    payload: z.object({ taskId: z.string() }),
    result: z.object({}),
  },
  'run.switchAgent': {
    // 换个 agent 接着做（D22）：停掉现在的 agent（它的会话留着能看，不能再接着聊）→ 任务改成新的 agent →
    // 在同一个工作区里起新的会话，prompt 是交接的话。还没开始的任务只改 agent，不发任何东西
    payload: z.object({ taskId: z.string(), agent: z.string().min(1), prompt: z.string().optional() }),
    result: z.object({}),
  },
  'run.removeProject': {
    // 从 AMOTask 里移除一个项目：项目下还有没结束的任务就不让移除。只是从列表里拿掉，不动磁盘上的文件夹
    payload: z.object({ projectId: z.string() }),
    result: z.object({}),
  },
  'run.deleteTask': {
    // 彻底删除一个已归档的任务：会话内容、附上的图片、工作区的记录、任务本身。不能恢复。
    // 不动 git：留着的任务分支还在仓库里
    payload: z.object({ taskId: z.string() }),
    result: z.object({}),
  },
  'run.draftCommit': {
    // 让任务的 agent 根据改动起草一条提交信息。它是在会话里问 agent 的，起草好之后发 run.commitDrafted
    payload: z.object({ taskId: z.string() }),
    result: z.object({}),
  },
  'run.cancel': {
    // 放弃一个还没结束的任务：结束 agent 进程 → 丢弃工作区（worktree 和任务分支删掉，改动不保留）→ 任务标为已取消。
    // 直接在项目目录里干活的任务，已经改过的文件不会被撤销。
    payload: z.object({ taskId: z.string() }),
    result: z.object({ leftover: z.string().nullable() }),
  },
  'run.finish': {
    // 界面发这一条来收尾。它按顺序做：任务进「收尾中」→ 处理改动的去向 → 结束 agent 进程 → 清理工作区 → 任务完成。
    // 第二步失败（比如合并冲突）时任务回到待审阅，agent 还在，可以接着让它解决。
    // keepBranch：合并之后任务分支留着不删（只对合并有用；只保留分支本来就不删）
    // deleteRemote：合并之后连远端 origin 上的同名分支一起删（只对合并有用）。删不掉不算收尾失败，原因放在 remoteError 里
    payload: z.object({ taskId: z.string(), action: FinishActionSchema, method: z.enum(['squash', 'merge']).optional(), message: z.string().optional(), keepBranch: z.boolean().optional(), deleteRemote: z.boolean().optional() }),
    result: z.object({ leftover: z.string().nullable(), remoteError: z.string().nullable().optional() }),
  },
  'workspace.cancelPrepare': {
    // 取消正在准备的工作区：停掉正在跑的 git fetch 或 setup 脚本，删掉建了一半的 worktree 和分支，任务回到待办
    payload: z.object({ taskId: z.string() }),
    result: z.object({}),
  },
  'workspace.open': {
    // 在这台设备上打开任务干活的目录：用文件管理器，或者开一个终端窗口停在那里
    payload: z.object({ taskId: z.string(), in: z.enum(['folder', 'terminal']) }),
    result: z.object({}),
  },
  'workspace.cleanup': {
    // 收尾的第二步：删掉 worktree，合并或丢弃时连任务分支一起删。可以重复执行。
    // leftover 是没删掉的目录（比如文件被别的程序占着），没有就是 null。keepBranch：不删任务分支。
    // deleteRemote：连远端 origin 上的同名分支一起删（只在合并之后有用）；删不掉时原因放在 remoteError 里，不算失败
    payload: z.object({ taskId: z.string(), keepBranch: z.boolean().optional(), deleteRemote: z.boolean().optional() }),
    result: z.object({ leftover: z.string().nullable(), remoteError: z.string().nullable().optional() }),
  },
  'session.close': {
    // 结束任务的 agent 进程。清理工作区之前要做：进程还开着的话，工作区的目录删不掉
    payload: z.object({ taskId: z.string() }),
    result: z.object({}),
  },
  'session.start': {
    // by：第一条消息是谁发的（成员编号），经主机从别的设备发来时才给，记在那条消息上
    payload: z.object({ taskId: z.string(), agent: z.string(), prompt: z.string().min(1), cwd: z.string().optional(), model: z.string().optional(), permissionMode: z.string().optional(), effort: z.string().optional(), attachments: z.array(z.string()).max(5).optional(), by: z.string().optional() }),
    result: z.object({ sessionId: z.string() }),
  },
  'session.purge': {
    // 删掉一个任务的所有会话、会话内容和附上的图片（彻底删除任务时用）。还有 agent 在跑的会话不能删
    payload: z.object({ taskId: z.string() }),
    result: z.object({}),
  },
  'workspace.forget': {
    // 删掉一个任务的工作区记录（彻底删除任务时用）。工作区还在用的不能删；不动 git 和磁盘上的目录
    payload: z.object({ taskId: z.string() }),
    result: z.object({}),
  },
  'session.send': {
    payload: z.object({ sessionId: z.string(), text: z.string().min(1), attachments: z.array(z.string()).max(5).optional() }),
    result: z.object({}),
  },
  'terminal.run': {
    // 在任务的目录里跑一条命令。cwd 是任务的工作目录（界面从 workspace.get 拿到）
    payload: z.object({ taskId: z.string(), cwd: z.string(), command: z.string().min(1).max(4000) }),
    result: z.object({ runId: z.string() }),
  },
  'terminal.kill': {
    payload: z.object({ runId: z.string() }),
    result: z.object({}),
  },
  'session.configure': {
    // 换模型、权限模式或思考强度。agent 正在跑就交给它（有的 agent 下一轮才生效）；没在跑就记下，下次接上时用。null 是换回 agent 自己的默认。
    payload: z.object({ sessionId: z.string(), model: z.string().nullable().optional(), permissionMode: z.string().nullable().optional(), effort: z.string().nullable().optional() }),
    result: z.object({}),
  },
  'session.interrupt': {
    payload: z.object({ sessionId: z.string() }),
    result: z.object({}),
  },
  'approval.respond': {
    payload: z.object({
      sessionId: z.string(),
      itemId: z.string(),
      decision: z.enum(['approve', 'deny']),
      note: z.string().optional(),
      // 批准，并且本次会话内同类操作不再问。只在审批项带了 always 说明时有效
      always: z.boolean().optional(),
    }),
    result: z.object({}),
  },
  'question.answer': {
    // answers 为 null 表示不回答，agent 会被告知并继续
    payload: z.object({ sessionId: z.string(), itemId: z.string(), answers: z.array(AnswerSchema).nullable() }),
    result: z.object({}),
  },
  // ---------- 组织（M3）----------
  'org.create': {
    // 创建组织：这台设备启动内嵌的 Hub，成为主机
    payload: z.object({ name: z.string().trim().min(1).max(60), memberName: z.string().trim().min(1).max(40) }),
    result: z.object({ orgId: z.string() }),
  },
  'org.join': {
    // 申请加入组织：address 是主机的地址（局域网里搜到的，或手动填的），memberName 是自己的名字。
    // 发出后等所有者或管理员批准（pending）；这台设备之前已经被批准过的话直接就加入了（joined）
    payload: z.object({ address: z.string().trim().min(1).max(200), memberName: z.string().trim().min(1).max(40) }),
    result: z.object({ orgId: z.string(), orgName: z.string(), state: z.enum(['pending', 'joined']) }),
  },
  'org.cancelJoin': {
    // 撤回还没批准的加入申请；被拒绝的申请也用它点掉
    payload: z.object({}),
    result: z.object({}),
  },
  'org.resolveRequest': {
    // 处理别的设备的加入申请：批准成新成员、认成自己的另一台设备（asMine）、拒绝
    payload: z.object({ requestId: z.string(), approve: z.boolean(), asMine: z.boolean().optional() }),
    result: z.object({}),
  },
  'org.leave': {
    // 退出组织：这台设备从组织里拿掉，本机的任务都留着。这台设备是主机时等于解散组织，要明确带上 dissolve
    payload: z.object({ dissolve: z.boolean().optional() }),
    result: z.object({}),
  },
  'org.setPolicy': {
    // 改这台设备的派发策略。只能在这台设备上改
    // 只带要改的那几项，没带的保持原样
    payload: DevicePolicyPatchSchema,
    result: z.object({}),
  },
  'org.removeDevice': { payload: z.object({ deviceId: z.string() }), result: z.object({}) },
  'org.removeMember': { payload: z.object({ memberId: z.string() }), result: z.object({}) },
  'org.setRole': { payload: z.object({ memberId: z.string(), role: MemberRoleSchema.exclude(['owner']) }), result: z.object({}) },
  'org.dispatch': {
    // 在另一台设备上建一个任务（只起标题，和本机新建任务一样不发给 agent）。projectId、agent 是那台设备上报的编号。
    // 主机不在线时先记在本机，主机回来后发出；执行设备不在线时由主机排队
    payload: z.object({
      deviceId: z.string(), title: z.string().trim().min(1).max(200), agent: z.string().optional(),
      projectId: z.string().optional(), workspaceMode: WorkspaceModeSchema.optional(), baseBranch: z.string().min(1).optional(),
    }),
    result: z.object({ taskId: z.string() }),
  },
  'org.withdraw': {
    // 撤回一个还没送到执行设备的任务（排队中、等对方接受、被拒绝的）
    payload: z.object({ taskId: z.string() }),
    result: z.object({}),
  },
  'org.accept': {
    // 设备主人处理别人派来、等着接受的任务：接受（这时才在本机建任务）或拒绝
    payload: z.object({ taskId: z.string(), accept: z.boolean(), reason: z.string().max(500).optional() }),
    result: z.object({}),
  },
  'org.relay': {
    // 把一条命令交给另一台设备执行（经主机转发）。那台设备按自己的策略决定接不接；返回的是那条命令自己的结果
    payload: z.object({ deviceId: z.string(), type: z.string(), payload: z.unknown(), deliveryId: z.string().min(1).optional() }),
    result: z.unknown(),
  },
  'org.addParticipant': {
    // 把组织里的一个成员加进任务当协作成员：能在任务里对话、答审批（按那台设备的策略）、换 agent。
    // 发起人和设备主人能加；发起人加的人还要是那台设备允许给它派任务的人。任务要已经送到那台设备、那台设备在线
    payload: z.object({ taskId: z.string(), memberId: z.string() }),
    result: z.object({}),
  },
  'org.removeParticipant': {
    // 把协作成员移出任务。发起人和设备主人能移除任何协作成员；协作成员能把自己移出去
    payload: z.object({ taskId: z.string(), memberId: z.string() }),
    result: z.object({}),
  },
  'org.shelve': {
    // 执行设备已经退出组织的单子：归档收起来（on），或者放回任务板（off）。发起人、所有者、管理员能做。
    // 只动主机上的任务板，不碰那台电脑上的任务；对话记录留着。那台设备重新加入后会自动接回、回到任务板
    payload: z.object({ taskId: z.string(), on: z.boolean() }),
    result: z.object({}),
  },
  'org.watch': {
    // 开始或停止实时接收一个远程任务的会话内容（打开、离开它的任务页时发）
    payload: z.object({ taskId: z.string(), on: z.boolean() }),
    result: z.object({}),
  },
} as const;

export const eventDefs = {
  'project.added': z.object({ project: ProjectSchema }),
  'project.removed': z.object({ projectId: z.string() }),
  'project.updated': z.object({ project: ProjectSchema }),
  // 这台设备上 agent 的情况变了（启动之后才登录的 agent 现在能用了）。带的是完整的列表
  'agent.changed': z.object({ agents: z.array(AgentInfoSchema) }),
  // 准备工作区时每一步的进展（setup 脚本的输出不在这里，用 workspace.preparation 取）
  'workspace.progress': z.object({ taskId: z.string(), steps: z.array(PrepStepSchema) }),
  'task.created': z.object({ task: TaskSchema, autoStart: z.boolean() }),
  'task.updated': z.object({ task: TaskSchema }),
  'task.archived': z.object({ taskId: z.string() }),
  'task.unarchived': z.object({ task: TaskSchema }),
  'task.deleted': z.object({ taskId: z.string() }),
  'session.purged': z.object({ taskId: z.string() }),
  'workspace.forgotten': z.object({ taskId: z.string() }),
  'task.statusChanged': z.object({ taskId: z.string(), from: TaskStatusSchema, to: TaskStatusSchema }),
  'run.commitDrafted': z.object({ taskId: z.string(), message: z.string() }),
  'workspace.ready': z.object({ workspace: WorkspaceSchema }),
  // 终端的开始和结束；中间的输出不进事件日志，界面边跑边用 terminal.runs 取
  'terminal.started': z.object({ run: TerminalRunSchema }),
  'terminal.exited': z.object({ runId: z.string(), taskId: z.string(), exitCode: z.number().nullable() }),
  'workspace.prepareFailed': z.object({ taskId: z.string(), reason: z.string() }),
  'workspace.finished': z.object({ workspace: WorkspaceSchema, action: FinishActionSchema }),
  // 没收尾成：合并冲突，或主工作区不干净。reason 是给人看的说明
  // conflicts：合并冲突时冲突的文件（这时命令的错误码是 conflict）
  'workspace.finishFailed': z.object({ taskId: z.string(), action: FinishActionSchema, reason: z.string(), conflicts: z.array(z.string()).optional() }),
  'session.started': z.object({ session: SessionSchema }),
  'session.updated': z.object({ session: SessionSchema }),
  'session.statusChanged': z.object({ sessionId: z.string(), taskId: z.string(), status: SessionStatusSchema }),
  'session.itemAppended': z.object({ item: ItemSchema }),
  'session.itemUpdated': z.object({ item: ItemSchema }),
  'approval.requested': z.object({ sessionId: z.string(), taskId: z.string(), itemId: z.string() }),
  'approval.resolved': z.object({
    sessionId: z.string(), taskId: z.string(), itemId: z.string(), decision: z.enum(['approve', 'deny']),
  }),
  'question.asked': z.object({ sessionId: z.string(), taskId: z.string(), itemId: z.string() }),
  'question.resolved': z.object({ sessionId: z.string(), taskId: z.string(), itemId: z.string(), answered: z.boolean() }),
  'session.turnCompleted': z.object({
    sessionId: z.string(), taskId: z.string(), outcome: z.enum(['done', 'interrupted', 'failed']),
  }),
  // ---------- 组织（M3）----------
  'org.changed': z.object({ state: OrgStateSchema }),
  'org.taskChanged': z.object({ task: OrgTaskSchema }),
  'org.taskRemoved': z.object({ taskId: z.string() }),
  // 别的设备上的任务发生的事（只有正在看的任务才会收到），event 就是那台设备上的原始事件
  'org.remoteEvent': z.object({ deviceId: z.string(), taskId: z.string(), event: z.object({ type: z.string(), payload: z.unknown(), at: z.number() }) }),
  'org.pendingChanged': z.object({}),
  'org.incomingChanged': z.object({}),
  'org.requestsChanged': z.object({}), // 等批准的加入申请变了
} as const;

export const queryDefs = {
  'project.list': { params: z.object({}), result: z.array(ProjectSchema) },
  'project.get': { params: z.object({ projectId: z.string() }), result: ProjectSchema.nullable() },
  'agent.list': { params: z.object({}), result: z.array(AgentInfoSchema) },
  'terminal.runs': { params: z.object({ taskId: z.string() }), result: z.array(TerminalRunSchema) },
  'attachment.get': { params: z.object({ id: z.string() }), result: z.object({ mediaType: z.string(), data: z.string() }).nullable() },
  // 最近用各个 agent 打开过的仓库，首次启动时列出来让人选
  // 在会话内容里找字：人和 agent 说的话。一个任务只给一条，带上找到的那句话
  'session.search': { params: z.object({ text: z.string().min(1).max(200) }), result: z.array(z.object({ taskId: z.string(), text: z.string() })) },
  // agent 现在能选哪些模型：向 agent 本身要（Claude Code 按账号和设置给），Host 记住一段时间。要不到时给 agent 自带的备用列表
  'agent.models': { params: z.object({ agent: z.string() }), result: z.array(ModelOptionSchema) },
  'agent.recentProjects': { params: z.object({}), result: z.array(z.object({ path: z.string(), name: z.string(), agent: z.string() })) },
  'project.git': { params: z.object({ projectId: z.string() }), result: ProjectGitSchema },
  'device.info': { params: z.object({}), result: DeviceInfoSchema },
  'workspace.get': { params: z.object({ taskId: z.string() }), result: WorkspaceSchema.nullable() },
  // agent 最近一次起草的提交信息（run.commitDrafted 发出的那条），界面刷新后用它找回来；没起草过是 null
  'run.draft': { params: z.object({ taskId: z.string() }), result: z.object({ message: z.string(), at: z.number() }).nullable() },
  // 所有任务的工作区，看板卡片上显示分支用
  'workspace.list': { params: z.object({}), result: z.array(WorkspaceSchema) },
  // 工作区没准备成的原因，给任务页显示；没出过问题就是 null
  // 准备工作区的过程：每一步的状态，和 setup 脚本的输出（只留最后一段）。没准备过是 null
  'workspace.preparation': { params: z.object({ taskId: z.string() }), result: z.object({ steps: z.array(PrepStepSchema), log: z.string(), running: z.boolean() }).nullable() },
  'workspace.problem': { params: z.object({ taskId: z.string() }), result: z.object({ reason: z.string().nullable() }) },
  'workspace.changes': {
    params: z.object({ taskId: z.string() }),
    result: z.object({
      files: z.array(ChangedFileSchema), additions: z.number(), deletions: z.number(), uncommitted: z.boolean(),
      commits: z.number(), // 任务分支上已经有几个提交（worktree 才有）
      baseAhead: z.number(), // 任务开始之后，基线分支上又多了几个提交
      repoClean: z.boolean().nullable(), // 项目目录（主工作区）里有没有没提交的改动；不适用时是 null
      onBase: z.boolean().nullable(), // 项目目录现在是不是在基线分支上；不适用时是 null
      remote: z.string().nullable(), // 远端 origin 的地址，推送和开 PR 要用；没有是 null
      remoteBranch: z.boolean(), // 远端 origin 上有没有这个任务分支（看本地记下的远端引用，不联网）
    }),
  },
  'workspace.diff': { params: z.object({ taskId: z.string(), path: z.string() }), result: z.object({ diff: z.string() }) },
  'task.list': { params: z.object({ includeArchived: z.boolean().optional() }), result: z.array(TaskSchema) },
  'task.get': { params: z.object({ taskId: z.string() }), result: TaskSchema.nullable() },
  'session.byTask': { params: z.object({ taskId: z.string() }), result: z.array(SessionSchema) },
  // 所有还在等人处理的审批和提问，跨任务。看板卡片和「需要你」用
  'session.pending': {
    params: z.object({}),
    result: z.array(z.object({ taskId: z.string(), sessionId: z.string(), item: ItemSchema })),
  },
  'session.items': { params: z.object({ sessionId: z.string() }), result: z.array(ItemSchema) },
  // ---------- 组织（M3）----------
  'org.state': { params: z.object({}), result: OrgStateSchema },
  // 组织任务板：组织里所有设备上的组织任务（上次同步到的，主机不在线时也能看）
  'org.tasks': { params: z.object({}), result: z.array(OrgTaskSchema) },
  // 别的设备上等我处理的审批和提问
  'org.pending': { params: z.object({}), result: z.array(RemotePendingSchema) },
  'org.incoming': { params: z.object({}), result: z.array(IncomingSchema) },
  // 等批准的加入申请（组织里的成员都看得到）
  'org.requests': { params: z.object({}), result: z.array(JoinApplicationSchema) },
  'org.audit': { params: z.object({ limit: z.number().int().min(1).max(500).optional() }), result: z.array(AuditEntrySchema) },
  // 在局域网里找组织（创建组织的设备会应答）。deep：连同附近的其他网段一起找，要多等几秒
  'org.discover': { params: z.object({ deep: z.boolean().optional() }), result: z.array(DiscoveredOrgSchema) },
  // 向另一台设备（或主机上存的那份）做一次查询，比如远程任务的会话内容、改动
  'org.remoteQuery': { params: z.object({ deviceId: z.string(), type: z.string(), params: z.unknown() }), result: z.unknown() },
} as const;

export type CommandType = keyof typeof commandDefs;
export type EventType = keyof typeof eventDefs;
export type QueryType = keyof typeof queryDefs;

export type CommandPayload<T extends CommandType> = z.infer<(typeof commandDefs)[T]['payload']>;
export type CommandData<T extends CommandType> = z.infer<(typeof commandDefs)[T]['result']>;
export type EventPayload<T extends EventType> = z.infer<(typeof eventDefs)[T]>;
export type QueryParams<T extends QueryType> = z.infer<(typeof queryDefs)[T]['params']>;
export type QueryResult<T extends QueryType> = z.infer<(typeof queryDefs)[T]['result']>;

export const isCommandType = (t: string): t is CommandType => Object.hasOwn(commandDefs, t);
export const isQueryType = (t: string): t is QueryType => Object.hasOwn(queryDefs, t);
