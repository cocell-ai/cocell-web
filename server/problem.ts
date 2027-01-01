export class Problem extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export class NativeSessionInUse extends Problem {
  constructor(agent = '') {
    super(`其他${agent ? ' ' + agent + ' ' : ''}客户端正在使用这段对话。请先在那边关闭会话，再重试。`, 409);
  }
}

export function writerProblem(agent: string, reason: 'busy' | 'unknown' | 'stale') {
  switch (reason) {
    case 'busy':
      return new NativeSessionInUse(agent);
    case 'unknown':
      return new Problem(`无法确认 ${agent} 会话状态，已暂停发送。请检查设备上的 CLI 和连接后重试。`, 409);
    case 'stale':
      return new Problem('对话历史已变化，消息未发送。请点击顶部的“释放给原生客户端”，再点“在 Web 继续”加载最新历史。', 409);
  }
}
