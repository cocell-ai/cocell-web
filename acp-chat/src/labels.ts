// Translate only recognized UI strings. Never translate protocol keys or submitted values.
const prompts = new Map(
  Object.entries({
    'None of the above': '以上都不是',
    'Provide a different answer in the note field.': '请在备注中填写其他答案。',
    'Additional answer or note': '补充回答或备注',
    Other: '其他',
    'Type your own answer, or add a note to the option you chose above (optional).':
      '可填写其他答案，或补充说明（选填）。',
    'Asking for your input': '等待你回答',
    'Yes, proceed': '允许本次操作',
    "Yes, and don't ask again for this command in this session": '本会话始终允许此命令',
    "Yes, and don't ask again for these files": '允许，不再询问这些文件',
    'No, continue without running it': '拒绝并继续',
    'No, and tell Codex what to do differently': '拒绝并说明其他做法',
    Allow: '允许',
    Deny: '拒绝',
    'Allow for this session': '本会话允许',
    Cancel: '取消',
    'Yes, just this once': '仅允许一次',
    'Yes, grant these permissions for this turn': '允许本轮使用这些权限',
    'Yes, grant for this turn with strict auto review': '允许本轮使用并启用严格自动审核',
    'Yes, grant these permissions for this session': '允许本会话使用这些权限',
    'No, continue without permissions': '拒绝授权并继续',
    'Yes, implement this plan': '执行该计划',
    Yes: '是',
    No: '否',
    'Yes, manually approve edits': '允许，手动审批编辑',
    'Yes, and use auto mode': '允许并使用自动模式',
    'Yes, and bypass permissions': '允许并跳过权限检查',
    'No, keep planning': '继续制定计划',
  }),
);
export function promptLabel(text: string) {
  const key = text.trim();
  const host = key.match(/^Yes, and don't ask again for ([a-z0-9.-]+)$/i);
  return prompts.get(key) ?? (host ? '允许，不再询问 ' + host[1] : text);
}
export function sameTitle(a: string, b: string) {
  const normalize = (s: string) =>
    s
      .trim()
      .replace(/\s+/g, ' ')
      .replace(/[？?：:]$/, '');
  return normalize(a) === normalize(b);
}
const settings = new Map(
  Object.entries({
    Model: '模型',
    Mode: '模式',
    'Reasoning effort': '思考强度',
    'Reasoning Effort': '思考强度',
    Effort: '思考强度',
    'Collaboration mode': '协作模式',
    'Fast mode': '快速模式',
    Default: '默认',
    Auto: '自动',
    Low: '低',
    Medium: '中',
    High: '高',
    'Extra High': '极高',
    Max: '最高',
    On: '开启',
    Off: '关闭',
    Plan: '计划',
    'Full access': '完全访问',
    'Agent (Full Access)': 'Agent（完全访问）',
  }),
);
export const settingLabel = (value: string) => settings.get(value) ?? value;
