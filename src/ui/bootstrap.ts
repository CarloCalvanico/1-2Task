/**
 * Picks the platform services for the current mode.
 * Artifact: db (private per viewer) + user, mcp (Google Calendar, Microsoft 365), sample (AI).
 * Web: IndexedDB; Google Calendar via GIS only when VITE_GOOGLE_CLIENT_ID is set; no AI.
 * Every capability may be missing; the app then runs local-only with a banner.
 */
import { detectMode, type AppMode } from '../platform/mode';
import { artifactDownload, webDownload } from '../platform/download';
import { getClaude, loadCapability } from '../platform/claudeRuntime';
import { ArtifactDbStorage } from '../platform/storage/artifactDb';
import { LocalStorageStorage, safeLocalStorage } from '../platform/storage/local';
import { IndexedDbStorage } from '../platform/storage/indexeddb';
import { ConnectorCalendar } from '../platform/calendar/connector';
import { OutlookBusy } from '../platform/busy/outlook';
import { GoogleApiCalendar } from '../platform/calendar/googleApi';
import { GisAuth } from '../platform/calendar/gis';
import { NoneAi, SampleAi } from '../platform/ai/ai';
import type { Services } from './store/appStore';
import type { CalendarApi } from '../sync/types';
import { defaultSettings } from '../domain/factory';

export interface Platform {
  mode: AppMode;
  services: Services;
  gis: GisAuth | null;
}

function notifier(): Services['notify'] {
  return (title, body) => {
    try {
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted')
        return false;
      new Notification(title, { body });
      return true;
    } catch {
      return false;
    }
  };
}

/** Calendar that resolves the time zone lazily from the store's settings. */
export class LazyTzCalendar implements CalendarApi {
  readonly kind;
  constructor(
    private readonly make: (tz: string) => CalendarApi,
    private readonly tz: () => string,
  ) {
    this.kind = make('UTC').kind;
  }
  private get c() {
    return this.make(this.tz());
  }
  listCalendars() {
    return this.c.listCalendars();
  }
  listEvents(...a: Parameters<CalendarApi['listEvents']>) {
    return this.c.listEvents(...a);
  }
  getEvent(...a: Parameters<CalendarApi['getEvent']>) {
    return this.c.getEvent(...a);
  }
  createEvent(w: Parameters<CalendarApi['createEvent']>[0]) {
    return this.c.createEvent(w);
  }
  updateEvent(id: string, p: Parameters<CalendarApi['updateEvent']>[1]) {
    return this.c.updateEvent(id, p);
  }
  deleteEvent(id: string) {
    return this.c.deleteEvent(id);
  }
}

export async function bootstrap(
  getTz: () => string = () => defaultSettings().scheduler.timeZone,
): Promise<Platform> {
  const mode = detectMode(typeof window !== 'undefined' ? window : undefined);
  const now = () => new Date();
  if (mode === 'artifact') {
    const claude = getClaude();
    const [db, user, mcp, sample, downloads] = await Promise.all([
      loadCapability(claude, 'db'),
      loadCapability(claude, 'user'),
      loadCapability(claude, 'mcp'),
      loadCapability(claude, 'sample'),
      loadCapability(claude, 'downloads'),
    ]);
    const uid = user ? await user.id().catch(() => null) : null;
    const storage =
      db && uid ? new ArtifactDbStorage(db, uid) : new LocalStorageStorage(safeLocalStorage());
    const banner =
      db && uid
        ? null
        : 'Saved in this browser only: sign in to claude.ai (or open this artifact there) to keep your tasks across devices.';
    return {
      mode,
      gis: null,
      services: {
        storage,
        calendar: mcp ? new LazyTzCalendar((tz) => new ConnectorCalendar(mcp, tz), getTz) : null,
        busy: mcp ? new OutlookBusy(mcp, getTz) : null,
        ai: sample ? new SampleAi(sample) : new NoneAi(),
        now,
        notify: notifier(),
        banner: mcp
          ? banner
          : (banner ??
            'Calendar sync is off: allow the Google Calendar connector for this artifact to sync.'),
        calendarLabel: mcp ? 'Google Calendar (claude.ai connector)' : 'Not connected',
        mode,
        // The frame can't download directly: the `downloads` capability asks the viewer. Without
        // it (or if they decline) the UI shows copyable text instead.
        download: downloads ? artifactDownload(downloads) : async () => 'unavailable' as const,
      },
    };
  }
  const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;
  const gis = clientId ? new GisAuth(clientId) : null;
  return {
    mode,
    gis,
    services: {
      storage: new IndexedDbStorage(),
      calendar: gis
        ? new LazyTzCalendar((tz) => new GoogleApiCalendar(() => gis.getToken(), tz), getTz)
        : null,
      busy: null,
      ai: new NoneAi(),
      now,
      notify: notifier(),
      banner: null,
      calendarLabel: gis ? 'Google Calendar' : 'Not connected',
      mode,
      connect: gis
        ? async () => {
            await gis.connect();
            return true;
          }
        : undefined,
      connectionValid: gis ? () => gis.connected : undefined,
      // The constant check keeps this code out of the artifact build.
      download: __BUILD_TARGET__ === 'web' ? webDownload : async () => 'unavailable' as const,
    },
  };
}
