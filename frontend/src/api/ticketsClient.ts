import { SymphonyApiError, type ApiClientContext } from './regulatoryClient';

export type TicketTargetModule = 'property' | 'pharmacy' | 'platform_support';
export type TicketPriority = 'Routine' | 'Priority' | 'Urgent';
export type TicketStatus = 'open' | 'in_progress' | 'resolved';

export interface TicketRead {
  id: string;
  ticket_code: string;
  org_id: string;
  facility_id: string | null;
  target_module: TicketTargetModule;
  title: string;
  description: string;
  priority: TicketPriority;
  status: TicketStatus;
  linked_entity_type: string | null;
  linked_entity_id: string | null;
  created_by: string | null;
  created_by_name: string;
  assigned_to: string | null;
  created_at: string;
  updated_at: string;
}

export interface TicketCreateInput {
  org_id?: string;
  facility_id?: string;
  target_module: TicketTargetModule;
  title: string;
  description?: string;
  priority?: TicketPriority;
  linked_entity_type?: string | null;
  linked_entity_id?: string | null;
}

export interface TicketUpdateInput {
  status?: TicketStatus;
  assigned_to?: string | null;
  priority?: TicketPriority;
  title?: string;
  description?: string;
  /** Explicit reopen flag when moving a resolved ticket back to open/in_progress. */
  reopen?: boolean;
}

export interface TicketListFilters {
  org_id?: string;
  facility_id?: string;
  target_module?: TicketTargetModule;
  status?: TicketStatus;
  limit?: number;
}

const DEFAULT_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';

async function parseDetail(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { detail?: string | Array<{ msg?: string }> };
    if (typeof body.detail === 'string') return body.detail;
    if (Array.isArray(body.detail)) {
      return body.detail.map((d) => d.msg ?? '').filter(Boolean).join('; ');
    }
  } catch {
    // ignore non-JSON error body
  }
  return `HTTP ${res.status} ${res.statusText}`;
}

async function requestJson<T>(
  path: string,
  init: RequestInit,
  ctx?: ApiClientContext
): Promise<T> {
  const base = ctx?.baseUrl ?? DEFAULT_BASE_URL;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    ...(ctx?.authToken ? { Authorization: `Bearer ${ctx.authToken}` } : {}),
  };
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, { ...init, headers });
  } catch (err) {
    throw new SymphonyApiError(
      0,
      err instanceof Error ? err.message : 'Backend API unreachable.',
      'NETWORK'
    );
  }
  if (!res.ok) {
    throw new SymphonyApiError(res.status, await parseDetail(res));
  }
  return (await res.json()) as T;
}

export async function fetchTickets(
  ctx?: ApiClientContext,
  filters?: TicketListFilters
): Promise<TicketRead[]> {
  const params = new URLSearchParams();
  if (filters?.org_id) params.set('org_id', filters.org_id);
  if (filters?.facility_id) params.set('facility_id', filters.facility_id);
  if (filters?.target_module) params.set('target_module', filters.target_module);
  if (filters?.status) params.set('status', filters.status);
  if (filters?.limit) params.set('limit', String(filters.limit));
  const qs = params.toString();
  return requestJson<TicketRead[]>(`/api/v1/tickets${qs ? `?${qs}` : ''}`, { method: 'GET' }, ctx);
}

export async function createTicketRequest(
  input: TicketCreateInput,
  ctx?: ApiClientContext
): Promise<TicketRead> {
  return requestJson<TicketRead>(
    '/api/v1/tickets',
    { method: 'POST', body: JSON.stringify(input) },
    ctx
  );
}

export async function updateTicketRequest(
  ticketId: string,
  input: TicketUpdateInput,
  ctx?: ApiClientContext
): Promise<TicketRead> {
  return requestJson<TicketRead>(
    `/api/v1/tickets/${encodeURIComponent(ticketId)}`,
    { method: 'PATCH', body: JSON.stringify(input) },
    ctx
  );
}
