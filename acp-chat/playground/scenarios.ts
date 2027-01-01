import type { SessionUpdate, SessionConfigOption } from '../src';
import type { ChatEvent } from '../src';

export const update = (update: SessionUpdate): ChatEvent => ({ type: 'update', update });
export const start: ChatEvent = { type: 'start' };
export const stop: ChatEvent = { type: 'stop', reason: 'end_turn' };
const chunk =
  (sessionUpdate: 'agent_message_chunk' | 'agent_thought_chunk' | 'user_message_chunk') =>
  (text: string, messageId?: string) =>
    update({ sessionUpdate, messageId, content: { type: 'text', text } });
export const user = chunk('user_message_chunk');
export const reply = chunk('agent_message_chunk');
export const thought = chunk('agent_thought_chunk');
export const config: SessionConfigOption[] = [
  {
    id: 'model',
    category: 'model',
    type: 'select',
    name: '模型',
    currentValue: 'standard',
    options: [
      { value: 'standard', name: 'Atlas Demo' },
      { value: 'fast', name: 'Atlas Mini' },
    ],
  },
  {
    id: 'effort',
    category: 'thought_level',
    type: 'select',
    name: '思考强度',
    currentValue: 'high',
    options: [
      { value: 'medium', name: '中' },
      { value: 'high', name: '高' },
    ],
  },
  {
    id: 'mode',
    category: 'mode',
    type: 'select',
    name: '工作模式',
    currentValue: 'edit',
    options: [
      { value: 'edit', name: '编辑' },
      { value: 'plan', name: '计划' },
    ],
  },
];
export const settings = (configOptions: SessionConfigOption[]) =>
  update({ sessionUpdate: 'config_option_update', configOptions });

const tools = [
  update({
    sessionUpdate: 'tool_call',
    toolCallId: 'read',
    kind: 'read',
    status: 'in_progress',
    title: '读取 src/home.ts',
    rawInput: { path: 'src/home.ts' },
  }),
  update({
    sessionUpdate: 'tool_call',
    toolCallId: 'trace',
    kind: 'execute',
    status: 'in_progress',
    title: '检查首屏请求',
    rawInput: { command: 'pnpm profile' },
  }),
  update({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'trace',
    status: 'completed',
    content: [
      {
        type: 'content',
        content: { type: 'text', text: 'GET /recent      120 ms\nGET /files      1620 ms' },
      },
    ],
  }),
  update({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'read',
    status: 'completed',
    rawOutput: 'await Promise.all([loadRecent(), loadFiles()])',
  }),
];
const edit = [
  update({
    sessionUpdate: 'tool_call',
    toolCallId: 'edit',
    kind: 'edit',
    title: '修改 src/home.ts',
    status: 'in_progress',
  }),
  update({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'edit',
    status: 'completed',
    content: [
      {
        type: 'diff',
        path: 'src/home.ts',
        oldText: 'await Promise.all([loadRecent(), loadFiles()])',
        newText: 'await loadRecent()\nonOpenFiles(loadFiles)',
      },
    ],
  }),
];
const mixed = [
  start,
  user('手机打开首页有点慢，能帮我看看吗？'),
  thought('检查首页的请求顺序，', 'a'),
  thought('对比接口耗时。', 'a'),
  thought('重点关注首屏渲染之前的等待。', 'b'),
  ...tools,
  thought('文件列表耗时最长，可以在用户打开文件面板时再请求。', 'c'),
  reply('首页要等文件列表加载完成才显示最近对话。', 'd'),
  reply('建议先展示对话，等打开文件面板时再请求文件列表。', 'd'),
  stop,
  start,
  user('好，按这个方案改。'),
  ...edit,
  reply('已更新 **首页加载顺序**。'),
  reply('现在可以打开[本地预览](http://127.0.0.1:5173/)检查效果。'),
  update({ sessionUpdate: 'usage_update', used: 7200, size: 32000 }),
  stop,
];
const inputs: ChatEvent[] = [
  start,
  user('帮我安排一次移动端回归测试。'),
  reply('请选一下测试范围。'),
  {
    type: 'question',
    id: 'scope',
    message: '这次优先覆盖哪些场景？',
    schema: {
      type: 'object',
      required: ['platform', 'checks'],
      properties: {
        platform: { type: 'string', title: '平台', enum: ['手机', '桌面', '全部'] },
        checks: {
          type: 'array',
          title: '检查项',
          minItems: 1,
          items: { type: 'string', enum: ['断线恢复', '消息顺序', '键盘遮挡'] },
        },
        note: { type: 'string', title: '补充要求' },
      },
    },
  },
];
const permission: ChatEvent[] = [
  start,
  user('帮我更新主题颜色。'),
  {
    type: 'permission',
    id: 'write',
    request: {
      sessionId: 'demo',
      toolCall: {
        toolCallId: 'theme',
        title: '写入 src/theme.css',
        kind: 'edit',
        status: 'pending',
      },
      options: [
        { kind: 'allow_once', optionId: 'yes', name: '仅允许这次' },
        { kind: 'reject_once', optionId: 'no', name: '拒绝' },
      ],
    },
  },
];
const markdown = [
  start,
  user('给我一份首屏性能对比报告，附上代码。'),
  reply(
    [
      '### 首屏性能对比',
      '',
      '| 指标 | 调整前 | 调整后 |',
      '| --- | ---: | ---: |',
      '| 请求数 | 12 | 4 |',
      '| 可交互时间 | 1.7 s | 0.3 s |',
      '',
      '> 样例数据，仅用于回放。',
      '',
      '~~~ts',
      'const sessions = await loadRecent()',
      'onOpenFiles(() => loadFiles({ cache: true, sort: "modified", includeHidden: false }))',
      '~~~',
      '',
      '- [x] 列表优先',
      '- [ ] [预览页面](http://demo.local:5173/home?tab=recent#top)',
    ].join('\n'),
  ),
  stop,
];
const plan = (done: boolean) =>
  update({
    sessionUpdate: 'plan',
    entries: [
      { content: '分析网络耗时', priority: 'high', status: 'completed' },
      { content: '拆分首屏请求', priority: 'high', status: done ? 'completed' : 'in_progress' },
      { content: '验证移动端', priority: 'medium', status: done ? 'completed' : 'pending' },
    ],
  });
const failure: ChatEvent[] = [
  start,
  user('检查构建结果。'),
  update({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'build',
    title: '构建',
    status: 'failed',
    rawOutput: 'Command failed: exit 1',
  }),
  { type: 'error', message: '模拟连接中断，请重新发送。' },
  start,
  user('再试一次。'),
  thought('准备重试。'),
  { type: 'stop', reason: 'cancelled' },
  start,
  user('继续。'),
  reply('已恢复，可以继续对话。'),
  stop,
];
type Scenario = { id: string; name: string; events: ChatEvent[] };
export const scenarios: Scenario[] = [
  {
    id: 'choice',
    name: '单选与补充说明',
    events: [
      start,
      user('请让我选择一种颜色。'),
      reply('你想要哪种颜色？\n- 绿色\n- 蓝色'),
      {
        type: 'question',
        id: 'color',
        message: '你想要哪种颜色？',
        schema: {
          type: 'object',
          required: ['color'],
          properties: {
            color: {
              type: 'string',
              title: '你想要哪种颜色？',
              oneOf: [
                { const: 'green', title: '绿色' },
                { const: 'blue', title: '蓝色' },
                {
                  const: 'other',
                  title: 'None of the above',
                  description: 'Provide a different answer in the note field.',
                },
              ],
            },
            note: { type: 'string', title: 'Additional answer or note' },
          },
        },
      },
    ],
  },
  { id: 'chat', name: '完整对话', events: mixed },
  {
    id: 'math',
    name: '公式与图表',
    events: [
      start,
      user('对比串行和并行加载，用图示说明。'),
      reply(
        '串行耗时为 $T=a+b$，并行耗时取较大值。\n\n\\[\nT_{parallel}=\\max(a,b)\n\\]\n\n~~~mermaid\nflowchart LR\n A[打开首页] --> B[加载会话]\n A --> C[读取项目]\n B --> D[展示结果]\n C --> D\n~~~',
      ),
      stop,
    ],
  },
  {
    id: 'invalid-diagram',
    name: '图表语法错误',
    events: [
      start,
      user('如果图表还没写完呢？'),
      reply('~~~mermaid\nnot-a-diagram ???\n~~~\n\n后续正文仍应可读。'),
      stop,
    ],
  },
  {
    id: 'thought',
    name: '多段思考',
    events: [
      start,
      user('总结一下改动。'),
      thought('', 'a'),
      thought('检查变更', 'a'),
      thought('的范围。', 'a'),
      thought('汇总主要影响。', 'b'),
      reply('仅调整首页加载顺序。'),
      stop,
    ],
  },
  {
    id: 'tools',
    name: '并行工具',
    events: [start, user('检查首页并调整。'), ...tools, ...edit, reply('检查结束。'), stop],
  },
  { id: 'question', name: '主动提问', events: inputs },
  { id: 'permission', name: '权限审批', events: permission },
  {
    id: 'plan',
    name: '任务计划',
    events: [
      start,
      user('分步优化首页。'),
      plan(false),
      ...edit,
      plan(true),
      reply('三个步骤均已完成。'),
      stop,
    ],
  },
  { id: 'markdown', name: '富文本与链接', events: markdown },
  { id: 'failure', name: '失败与取消', events: failure },
  {
    id: 'long',
    name: '长历史 · 100 轮',
    events: Array.from({ length: 100 }, (_, i) => [
      start,
      user('第 ' + (i + 1) + ' 轮检查'),
      reply('完成第 ' + (i + 1) + ' 轮检查。'),
      stop,
    ]).flat(),
  },
  { id: 'retry', name: '首次发送失败', events: [] },
  { id: 'empty', name: '空会话', events: [] },
];
