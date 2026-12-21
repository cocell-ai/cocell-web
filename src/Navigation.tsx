import { ChevronRight, List, LogOut, RefreshCw, Server, Settings, X } from 'lucide-react';
import { deviceName } from './AgentPicker';

export type NavigationPanel = 'devices' | 'settings';

export function MobileNavigation({
  device,
  canSwitch,
  conversationsOpen,
  panel,
  conversations,
  showPanel,
}: {
  device: string;
  canSwitch: boolean;
  conversationsOpen: boolean;
  panel?: NavigationPanel;
  conversations: () => void;
  showPanel: (panel?: NavigationPanel) => void;
}) {
  const choosing = panel === 'devices';
  return (
    <div className="mobile-controls">
      <nav className="mobile-nav" aria-label="底部导航">
        <button type="button" aria-label="对话列表" aria-pressed={conversationsOpen && !panel} onClick={conversations}>
          <List aria-hidden="true" />
        </button>
        <button type="button" aria-expanded={choosing} disabled={!canSwitch}
          aria-label={device ? `当前设备：${deviceName(device)}，切换设备` : '选择设备'}
          aria-controls={choosing ? 'agent-picker' : undefined}
          onClick={() => showPanel(choosing ? undefined : 'devices')}>
          <Server aria-hidden="true" />
        </button>
        <button type="button" aria-label="设置" aria-pressed={panel === 'settings'}
          onClick={() => showPanel(panel === 'settings' ? undefined : 'settings')}>
          <Settings aria-hidden="true" />
        </button>
      </nav>
    </div>
  );
}

export function AppSettings({
  devices,
  refresh,
  logout,
  signingOut,
  error,
  close,
}: {
  devices: boolean;
  refresh: () => void;
  logout?: () => void;
  signingOut: boolean;
  error: string;
  close: () => void;
}) {
  return (
    <section className="app-settings" aria-labelledby="app-settings-title">
      <div className="app-settings-card">
        <div className="between">
          <h1 id="app-settings-title">设置</h1>
          <button type="button" className="icon" aria-label="关闭设置" onClick={close} autoFocus><X /></button>
        </div>
        {devices && (
          <a className="row" href="#devices" onClick={close}>
            <Server />
            <span className="grow">设备管理</span>
            <ChevronRight />
          </a>
        )}
        <button type="button" className="row" onClick={refresh}>
          <RefreshCw />
          <span>刷新项目</span>
        </button>
        {logout && (
          <button type="button" className="row" disabled={signingOut} onClick={logout}>
            <LogOut />
            <span>{signingOut ? '正在退出…' : '退出登录'}</span>
          </button>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </section>
  );
}
