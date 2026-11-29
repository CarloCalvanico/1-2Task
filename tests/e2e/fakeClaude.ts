/**
 * A fake `window.claude` (runtime contract 0.2.99 shape) injected before the artifact's scripts:
 * db (in-memory, path-checked), user, mcp (Google Calendar + Microsoft 365 with synthetic data) and
 * sample. Everything it records is exposed on `window.__fake` for assertions.
 */
export function installFakeClaude(opts: { mode: 'full' | 'none' }) {
  type Json = Record<string, unknown>;
  const rec = {
    dbWrites: [] as string[],
    mcpCalls: [] as { server: string; tool: string; input: Json }[],
    sampleCalls: 0,
    saves: [] as { filename: string; bytes: number }[],
  };
  (window as unknown as { __fake: typeof rec }).__fake = rec;
  if (opts.mode === 'none') {
    (window as unknown as { claude: unknown }).claude = { use: () => Promise.resolve(null) };
    return;
  }
  const docs = new Map<string, Json>();
  const segs = (p: string) => p.split('/').length;
  // Limits of the real db (db.d.ts): segment characters and size, depth, document size.
  const invalid = (message: string) =>
    Object.assign(new Error(message), { code: 'invalid_argument' });
  const checkPath = (p: string) => {
    const parts = p.split('/');
    if (parts.length > 16) throw invalid(`path too deep: ${p}`);
    for (const seg of parts) {
      if (!/^[A-Za-z0-9_\-.~:@+]+$/.test(seg) || seg === '.' || seg === '..')
        throw invalid(`bad segment "${seg}" in ${p}`);
      if (new TextEncoder().encode(seg).length > 200) throw invalid(`segment too long in ${p}`);
    }
  };
  const checkDoc = (d: Json) => {
    if (new TextEncoder().encode(JSON.stringify(d)).length > 256 * 1024)
      throw invalid('document over 256 KiB');
  };
  const snap = (path: string) => ({
    id: path.split('/').pop()!,
    exists: docs.has(path),
    data: () => (docs.has(path) ? JSON.parse(JSON.stringify(docs.get(path))) : undefined),
    metadata: { fromCache: false, hasPendingWrites: false },
  });
  const docRef = (path: string): Json => {
    if (segs(path) % 2) throw new TypeError(`bad doc path ${path}`);
    checkPath(path);
    return {
      id: path.split('/').pop(),
      path,
      get: async () => snap(path),
      set: async (d: Json) => {
        checkDoc(d);
        rec.dbWrites.push(path);
        docs.set(path, JSON.parse(JSON.stringify(d)));
      },
      update: async (d: Json) => {
        const next = { ...(docs.get(path) ?? {}), ...d };
        checkDoc(next);
        rec.dbWrites.push(path);
        docs.set(path, next);
      },
      delete: async () => {
        rec.dbWrites.push(`delete ${path}`);
        docs.delete(path);
      },
      onSnapshot: () => () => {},
      collection: (s: string) => colRef(`${path}/${s}`),
    };
  };
  const colRef = (path: string): Json => {
    if (segs(path) % 2 === 0) throw new TypeError(`bad collection path ${path}`);
    checkPath(path);
    return {
      path,
      doc: (id: string) => docRef(`${path}/${id}`),
      get: async () => ({
        docs: [...docs.keys()]
          .filter((k) => k.startsWith(`${path}/`) && segs(k) === segs(path) + 1)
          .map(snap),
        metadata: { fromCache: false, hasPendingWrites: false },
      }),
      onSnapshot: () => () => {},
    };
  };
  const db = Object.freeze({ doc: docRef, collection: colRef });
  const user = Object.freeze({
    id: async () => 'viewer-1',
    isOwner: async () => true,
    canEdit: async () => true,
    can: async () => true,
  });

  // Synthetic Google Calendar: one meeting Monday 9–10 New York (14:00–15:00Z) in the week shown.
  const events = new Map<string, Json>();
  let seq = 0;
  const addMeeting = () => {
    events.set('meet1', {
      id: 'meet1',
      summary: 'Synthetic standup',
      start: { dateTime: '2026-11-30T14:00:00Z' },
      end: { dateTime: '2026-11-30T15:00:00Z' },
      status: 'confirmed',
      updated: '2026-11-01T00:00:00Z',
    });
  };
  addMeeting();
  const toIso = (local: string) => new Date(`${local}-05:00`).toISOString();
  const SERVERS: Record<string, string[]> = {
    'Google Calendar': [
      'list_calendars',
      'list_events',
      'get_event',
      'create_event',
      'update_event',
      'delete_event',
    ],
    'Microsoft 365': ['outlook_calendar_search'],
  };
  const handlers: Record<string, (i: Json) => unknown> = {
    list_calendars: () => ({
      calendars: [
        { id: 'owner@example.com', summary: 'owner@example.com', timeZone: 'America/New_York' },
      ],
    }),
    list_events: (i) => {
      const from = toIso(String(i.startTime));
      const to = toIso(String(i.endTime));
      const list = [...events.values()].filter((e) => {
        const s = (e.start as Json).dateTime as string;
        const en = (e.end as Json).dateTime as string;
        const text = `${e.summary ?? ''}\n${e.description ?? ''}`;
        return (
          new Date(en) > new Date(from) &&
          new Date(s) < new Date(to) &&
          (!i.fullText || text.includes(String(i.fullText)))
        );
      });
      return { accessRole: 'owner', events: list, timeZone: 'America/New_York' };
    },
    get_event: (i) => {
      const e = events.get(String(i.eventId));
      if (!e)
        throw {
          code: 'tool_error',
          message: 'The requested resource could not be found or has been deleted.',
        };
      return e;
    },
    create_event: (i) => {
      const id = `fake${++seq}`;
      const e = {
        id,
        summary: i.summary,
        description: i.description,
        start: { dateTime: toIso(String(i.startTime)) },
        end: { dateTime: toIso(String(i.endTime)) },
        availability: i.availability,
        colorId: i.colorId,
        status: 'confirmed',
        created: new Date().toISOString(),
        updated: new Date().toISOString(),
      };
      events.set(id, e);
      return e;
    },
    update_event: (i) => {
      const e = events.get(String(i.eventId));
      if (!e) throw { code: 'tool_error', message: 'not found' };
      if (i.summary) e.summary = i.summary;
      if (i.startTime) e.start = { dateTime: toIso(String(i.startTime)) };
      if (i.endTime) e.end = { dateTime: toIso(String(i.endTime)) };
      if (i.availability) e.availability = i.availability;
      e.updated = new Date().toISOString();
      return e;
    },
    delete_event: (i) => {
      events.delete(String(i.eventId));
      return { id: i.eventId, status: 'cancelled' };
    },
    outlook_calendar_search: () => [{ totalResultCount: 0 }],
  };
  const mcp = Object.freeze({
    callTool: async (server: string, tool: string, input: Json = {}) => {
      rec.mcpCalls.push({ server, tool, input });
      // Like the runtime: a server or tool outside the manifest is rejected, not a TypeError.
      if (!SERVERS[server]?.includes(tool))
        throw Object.assign(new Error(`${server}/${tool} is not granted`), {
          code: 'bad_request',
        });
      const out = handlers[tool]!(input);
      const items = Array.isArray(out) ? out : [out];
      return {
        content: items.map((x) => ({ type: 'text', text: JSON.stringify(x) })),
        payload: items[0],
      };
    },
    listTools: async () => ({ servers: [] }),
    watchTool: () => () => {},
  });
  const sampleFn = async () => ({ text: '{}', truncated: false });
  const sample = Object.assign(sampleFn, {
    json: async () => {
      rec.sampleCalls += 1;
      return { minutes: 50 };
    },
    limits: async () => ({ maxPromptBytes: 262144 }),
  });
  const downloads = Object.freeze({
    save: async (req: { filename: string; data: string }) => {
      if (!/\.(json|csv|txt|md)$/.test(req.filename))
        throw Object.assign(new Error('extension'), { code: 'rejected_extension' });
      rec.saves.push({ filename: req.filename, bytes: req.data.length });
      return { status: 'saved' };
    },
  });
  const caps: Record<string, unknown> = { db, user, mcp, sample, downloads };
  (window as unknown as { claude: unknown }).claude = Object.freeze({
    use: (name: string) => new Promise((r) => setTimeout(() => r(caps[name] ?? null), 20)),
  });
  (window as unknown as { __fakeEvents: Map<string, Json> }).__fakeEvents = events;
}
