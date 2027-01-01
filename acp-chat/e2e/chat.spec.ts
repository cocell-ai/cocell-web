import { test, expect } from '@playwright/test';

test('追加工具和逆序完成不会折叠已读详情', async ({ page }) => {
  await page.goto('/?step=3#tools');
  const first = page.locator('.acp-tool').first();
  await first.locator('summary').click();
  await expect(first).toHaveJSProperty('open', true);
  const next = page.getByLabel('下一条事件');
  await next.click();
  await expect(page.locator('.acp-tool')).toHaveCount(2);
  await expect(first).toBeVisible();
  await expect(first).toHaveJSProperty('open', true);
  await next.click();
  await next.click();
  await expect(first.locator('pre').last()).toContainText('Promise.all');
  await expect(first).toHaveJSProperty('open', true);
});

test('真实 oneOf 表单按 const 提交，用户回答不会伪造后续消息', async ({ page }) => {
  await page.goto('/#claude-air-ask-user-question');
  await expect(page.getByRole('radio')).toHaveCount(2);
  await page.getByRole('radio', { name: /Postgres/ }).check();
  await page.getByRole('button', { name: '提交', exact: true }).click();
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expect(page.locator('.acp-response')).toContainText('Postgres');
  const log = page.locator('.record-note pre');
  expect(JSON.parse((await log.textContent()) || '')).toEqual({
    type: 'answer',
    id: 'claude-air-ask-user-question:6',
    content: { question_0: 'Postgres' },
  });
  await expect(page.getByLabel('事件进度')).toHaveText('6 / 9');
  await page.getByLabel('加载完整历史').click();
  await expect(page.locator('.acp-response')).toHaveCount(1);
  await expect(page.locator('.acp-response')).toContainText('Postgres');
  await page.getByLabel('重置场景').click();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  expect(JSON.parse((await log.textContent()) || '').content).toBeNull();
});

test('授权命令可见，选项值不变，完成后停止生成', async ({ page }) => {
  await page.goto('/#codex-air-command-approval');
  await expect(page.locator('.acp-question pre')).toContainText('npm install');
  await page.getByRole('button', { name: '允许本次操作', exact: true }).click();
  expect(JSON.parse((await page.locator('.record-note pre').textContent()) || '')).toEqual({
    type: 'permission',
    id: 'codex-air-command-approval:8',
    optionId: 'allow_once',
  });
  await page.getByLabel('加载完整历史').click();
  await expect(page.locator('.acp-tool')).toHaveCount(1);
  await expect(page.locator('.acp-tool [aria-label="完成"]')).toHaveCount(1);
  await expect(page.getByLabel('停止生成')).toHaveCount(0);
});

test('历史回放过滤子会话，思考和回答分开', async ({ page }) => {
  await page.goto('/#claude-air-session-load-replay');
  await expect(page.locator('.acp-items')).toContainText('Fixed.');
  await expect(page.locator('.acp-items')).not.toContainText('Subagent text.');
  await page.selectOption('.demo-bar select', 'claude-air-text-and-thinking');
  await expect(page.locator('.acp-thought')).toHaveCount(1);
  await page.locator('.acp-thought summary').click();
  await expect(page.locator('.acp-thought .acp-message')).toBeVisible();
  await expect(page.locator('.acp-items > div > .acp-message')).toBeVisible();
});

test('阅读长历史时追加消息不抢位置，返回底部恢复跟随', async ({ page }) => {
  await page.goto('/?step=396#long');
  const history = page.locator('.acp-scroll');
  const gap = () => history.evaluate((e) => e.scrollHeight - e.clientHeight - e.scrollTop);
  await expect.poll(gap).toBeLessThan(2);
  await history.evaluate((e) => {
    e.scrollTop = 100;
  });
  const down = page.getByLabel('回到底部');
  await expect(down).toBeVisible();
  await page.getByLabel('下一条事件').click();
  await page.getByLabel('下一条事件').click();
  expect(await history.evaluate((e) => e.scrollTop)).toBe(100);
  await down.click();
  await page.getByLabel('加载完整历史').click();
  await expect.poll(gap).toBeLessThan(2);
  await expect(history.locator('.acp-user')).toHaveCount(100);
});

test('发送失败保留草稿和图片，重试后仅发送一次', async ({ page }) => {
  await page.goto('/#retry');
  const input = page.getByLabel('消息', { exact: true });
  await input.fill('保留原文');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'tiny.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64',
    ),
  });
  await expect(page.getByAltText('待发送')).toBeVisible();
  const send = page.getByLabel('发送', { exact: true });
  await send.click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(input).toHaveValue('保留原文');
  await expect(page.getByAltText('待发送')).toBeVisible();
  await send.click();
  await expect(input).toHaveValue('');
  await expect(page.getByAltText('对话图片')).toBeVisible();
  await expect(page.getByText('保留原文', { exact: true })).toHaveCount(1);
  await page.getByLabel('停止生成').click();
  await expect(page.getByText('已停止生成')).toBeVisible();
});

test('逐个打开上游快照，加载完整历史，检查页面宽度和渲染异常', async ({ page }) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  const ids = await page
    .locator('optgroup[label="上游 ACP 快照"] option')
    .evaluateAll((nodes) => nodes.map((n) => (n as HTMLOptionElement).value));
  expect(ids.length).toBe(113);
  for (const id of ids) {
    await page.selectOption('.demo-bar select', id);
    const full = page.getByLabel('加载完整历史');
    if (await full.isEnabled()) await full.click();
    await expect(page.locator('.acp-chat'), id).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      id,
    ).toBe(true);
  }
  expect(errors).toEqual([]);
});

test('数学公式与按需渲染图表，源码可切换，错误局部降级', async ({ page }) => {
  await page.goto('/#math');
  await expect(page.locator('.acp-message math')).toHaveCount(2);
  const diagram = page.getByAltText('Mermaid 图表');
  await expect(diagram).toBeVisible({ timeout: 20000 });
  await expect
    .poll(() => diagram.evaluate((el) => (el as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  await page.getByText('查看源码').click();
  await expect(page.locator('.acp-code pre')).toContainText('flowchart LR');
  await page.getByText('查看图表').click();
  await expect(diagram).toBeVisible();
  await page.selectOption('.demo-bar select', 'invalid-diagram');
  await expect(page.locator('.acp-code pre')).toContainText('not-a-diagram');
  await expect(page.getByText('后续正文仍应可读。')).toBeVisible();
});

test('子 Agent 的状态和压缩摘要与主会话隔离', async ({ page }) => {
  await page.goto('/#claude-air-subagent-native-sessions');
  await expect(page.locator('.acp-child')).toHaveCount(1);
  await expect(page.locator('.acp-child summary')).toContainText('执行失败');
  await page.locator('.acp-child summary').click();
  await expect(page.locator('.acp-child p')).toHaveText('Make the build pass');
  await page.selectOption('.demo-bar select', 'codex-air-native-subagent-session');
  await expect(page.locator('.acp-child summary')).toContainText('已完成');
  await page.selectOption('.demo-bar select', 'claude-air-compaction-update');
  await page.getByText('上下文已压缩').click();
  await expect(page.locator('.acp-compaction p')).toHaveText('The summary.');
});

test('图表异步加载只在跟随模式下贴底', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 340 });
  for (const follow of [true, false]) {
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      '**/src/diagram.ts*',
      async (route) => {
        await barrier;
        await route.continue();
      },
      { times: 1 },
    );
    await page.goto('/?follow=' + follow + '#math');
    const scroll = page.locator('.acp-scroll');
    await expect(page.getByText('正在绘制图表…')).toBeVisible();
    if (!follow) {
      await scroll.evaluate((e) => {
        e.scrollTop = 0;
      });
      await expect(page.getByLabel('回到底部')).toBeVisible();
    }
    release();
    await expect(page.getByAltText('Mermaid 图表')).toBeVisible({ timeout: 15000 });
    await expect
      .poll(() =>
        scroll.evaluate(
          (e, f) => (f ? e.scrollHeight - e.scrollTop - e.clientHeight : e.scrollTop),
          follow,
        ),
      )
      .toBeLessThan(2);
  }
});
