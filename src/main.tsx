import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './ui/theme.css';
import { App } from './ui/App';
import { bootstrap } from './ui/bootstrap';
import { createAppStore, type AppStore } from './ui/store/appStore';

async function main() {
  const container = document.getElementById('root');
  if (!container) return;
  const root = createRoot(container);
  let store: AppStore | null = null;
  const platform = await bootstrap(
    () => store?.getState().history.present.settings.scheduler.timeZone ?? 'America/New_York',
  );
  let started = false;
  const startOnce = () => {
    if (!started && store) {
      started = true;
      store.getState().start();
    }
  };
  const connect = platform.services.connect;
  store = createAppStore({
    ...platform.services,
    connect: connect
      ? async () => {
          const ok = await connect();
          if (ok) startOnce();
          return ok;
        }
      : undefined,
  });
  (window as unknown as { __oneTwoTask?: unknown }).__oneTwoTask = { store, platform };
  root.render(
    <StrictMode>
      <App store={store} />
    </StrictMode>,
  );
  await store.getState().init();
  // Web mode: only start calendar polling once the user has connected Google (see Settings).
  if (platform.mode === 'artifact') startOnce();
  else {
    // Web: reminders and missed blocks tick locally; calendar polling starts after "Connect Google".
    setInterval(() => {
      if (!started) store?.getState().tick();
    }, 30_000);
  }
}

void main();
