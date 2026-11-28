/** Read-only busy time from Microsoft 365 (Outlook) through the viewer's connector. */
import type { McpLike } from '../claudeRuntime';
import type { BusyApi, CalEvent } from '../../sync/types';
import { parseOutlookContent } from '../../sync/normalize';

export const OUTLOOK_SERVER = 'Microsoft 365';
export const OUTLOOK_TOOLS = ['outlook_calendar_search'] as const;
const PAGE = 25;
const MAX_PAGES = 20;

export class OutlookBusy implements BusyApi {
  readonly kind = 'outlook' as const;

  constructor(
    private readonly mcp: McpLike,
    private readonly ownerTz: () => string = () => 'UTC',
  ) {}

  async listBusy(from: string, to: string): Promise<CalEvent[]> {
    const out: CalEvent[] = [];
    let offset = 0;
    for (let i = 0; i < MAX_PAGES; i++) {
      const r = await this.mcp.callTool(
        OUTLOOK_SERVER,
        'outlook_calendar_search',
        {
          query: '*',
          afterDateTime: from,
          beforeDateTime: to,
          limit: PAGE,
          offset,
          order: 'oldest',
        },
        { cache: false },
      );
      const page = parseOutlookContent(r.content, this.ownerTz());
      out.push(...page.events);
      if (page.nextOffset === undefined || page.nextOffset <= offset || page.nextOffset > 1000)
        break;
      offset = page.nextOffset;
    }
    return out.filter((e) => e.busy);
  }
}
