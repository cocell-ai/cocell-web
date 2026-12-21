import { useRef, type TouchEvent } from 'react';
import { ChevronLeft, ChevronRight, List, LogOut, RefreshCw, Server, Settings, X } from 'lucide-react';
import { deviceName } from './AgentPicker';

export type NavigationPanel = 'devices' | 'settings';

export function MobileNavigation({
  device,
  devices,
  conversationsOpen,
  panel,
  conversations,
  showPanel,
  selectDevice,
}: {
  device: string;
  devices: string[];
  conversationsOpen: boolean;
  panel?: NavigationPanel;
  conversations: () => void;
  showPanel: (panel?: NavigationPanel) => void;
  selectDevice: (id: string) => void;
}) {
  const touch = useRef<{ x: number; y: number }>(undefined);
  const choosing = panel === 'devices';
  const index = Math.max(0, devices.indexOf(device));
  function step(direction: -1 | 1) {
    const next = devices[index + direction];
    if (next) selectDevice(next);
  }
  function onTouchStart(e: TouchEvent) {
    const point = e.touches[0];
    touch.current = choosing && e.touches.length === 1 ? { x: point.clientX, y: point.clientY } : undefined;
  }
  function onTouchEnd(e: TouchEvent) {
    const start = touch.current;
    touch.current = undefined;
    if (!start || !choosing || !e.changedTouches.length) return;
    const { clientX, clientY } = e.changedTouches[0];
    const dx = clientX - start.x;
    if (Math.abs(dx) >= 44 && Math.abs(dx) > Math.abs(clientY - start.y)) step(dx < 0 ? 1 : -1);
  }
  return (
    <div className="mobile-controls">
      {choosing && devices.length > 0 && (
        <>
          <button
            type="button"
            className="mobile-device-backdrop"
            aria-label="关闭设备切换"
            onClick={() => showPanel()}
          />
          <div
            id="mobile-device-picker"
            className="mobile-device-picker"
            aria-label="切换设备"
            onTouchStart={onTouchStart}
            onTouchEnd={onTouchEnd}
          >
            <button className="icon" aria-label="上一个设备" disabled={index === 0} onClick={() => step(-1)}>
              <ChevronLeft />
            </button>
            <button
              className="mobile-device-current"
              onClick={() => {
                if (!device) selectDevice(devices[index]);
                showPanel();
              }}
            >
              <strong>{deviceName(devices[index])}</strong>
              {devices.length > 1 && <small>左右滑动切换设备</small>}
            </button>
            <button className="icon" aria-label="下一个设备" disabled={index >= devices.length - 1} onClick={() => step(1)}>
              <ChevronRight />
            </button>
          </div>
        </>
      )}
      <nav className="mobile-nav" aria-label="底部导航">
        <button type="button" aria-label="对话列表" aria-pressed={conversationsOpen && !panel} onClick={conversations}>
          <List aria-hidden="true" />
        </button>
        <button type="button" aria-expanded={choosing} disabled={!devices.length}
          aria-label={device ? `当前设备：${deviceName(device)}，切换设备` : '选择设备'}
          aria-controls={choosing ? 'mobile-device-picker' : undefined}
          onClick={() => showPanel(choosing ? undefined : 'devices')}
          onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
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
