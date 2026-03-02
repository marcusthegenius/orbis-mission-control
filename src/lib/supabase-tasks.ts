import { getSupabaseAdminClient } from './supabase';

export const MISSION_CONTROL_REVIEW_STAGE = 'mission_control';

const TASK_COLUMNS = [
  'id',
  'title',
  'description',
  'status',
  'priority',
  'assigned_to',
  'created_by',
  'tags',
  'created_at',
  'updated_at',
  'task_number',
  'due_date',
  'blocked_reason',
  'review_stage',
].join(',');

const EXTRAS_PREFIX = '__mc_extras__:';

interface SupabaseTaskRow {
  id: string;
  title: string;
  description: string | null;
  status: string | null;
  priority: string | null;
  assigned_to: string | null;
  created_by: string | null;
  tags: string[] | null;
  created_at: string;
  updated_at: string;
  task_number: number | null;
  due_date: string | null;
  blocked_reason: string | null;
  review_stage: string | null;
}

interface TaskExtras {
  metadata: Record<string, unknown>;
  depends_on: string[];
  due_date?: number;
  estimated_hours?: number;
  actual_hours?: number;
}

export interface ApiTaskRecord {
  id: number;
  tick_id: string;
  title: string;
  description?: string;
  status: string;
  priority: string;
  assigned_to?: string;
  created_by: string;
  created_at: number;
  updated_at: number;
  due_date?: number;
  estimated_hours?: number;
  actual_hours?: number;
  tags: string[];
  metadata: Record<string, unknown>;
}

export interface TaskCreateInput {
  title: string;
  description?: string;
  status?: string;
  priority?: string;
  assigned_to?: string;
  created_by?: string;
  due_date?: number;
  estimated_hours?: number;
  actual_hours?: number;
  tags?: string[];
  depends_on?: string[];
  metadata?: Record<string, unknown>;
}

export interface TaskPatch {
  title?: string;
  description?: string;
  status?: string;
  priority?: string;
  assigned_to?: string | null;
  due_date?: number | null;
  estimated_hours?: number | null;
  actual_hours?: number | null;
  tags?: string[];
  depends_on?: string[];
  metadata?: Record<string, unknown>;
}

export function mapSupabaseStatusToApiStatus(status: string): string {
  const normalized = status.trim().toLowerCase();
  switch (normalized) {
    case 'backlog':
      return 'inbox';
    case 'todo':
      return 'assigned';
    case 'blocked':
      return 'in_progress';
    case 'quality_review':
      return 'review';
    default:
      return normalized;
  }
}

export function mapApiStatusToSupabaseStatus(status: string): string {
  const normalized = status.trim().toLowerCase();
  switch (normalized) {
    case 'inbox':
      return 'backlog';
    case 'assigned':
      return 'todo';
    case 'quality_review':
      return 'review';
    case 'todo':
    case 'backlog':
    case 'blocked':
    case 'in_progress':
    case 'review':
    case 'done':
      return normalized;
    default:
      return normalized;
  }
}

function mapSupabasePriorityToApiPriority(priority: string): string {
  const normalized = priority.trim().toLowerCase();
  switch (normalized) {
    case 'normal':
      return 'medium';
    case 'urgent':
      return 'critical';
    default:
      return normalized;
  }
}

function mapApiPriorityToSupabasePriority(priority: string): string {
  const normalized = priority.trim().toLowerCase();
  if (normalized === 'urgent') return 'critical';
  return normalized;
}

function toUnixSeconds(iso: string): number {
  const value = Math.floor(Date.parse(iso) / 1000);
  return Number.isFinite(value) ? value : Math.floor(Date.now() / 1000);
}

function dateToUnixSeconds(dateValue: string): number | undefined {
  const parsed = Date.parse(`${dateValue}T00:00:00.000Z`);
  if (Number.isNaN(parsed)) return undefined;
  return Math.floor(parsed / 1000);
}

function unixSecondsToDate(value: number | null | undefined): string | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return new Date(value * 1000).toISOString().slice(0, 10);
}

function resolveTaskNumber(row: SupabaseTaskRow): number {
  if (typeof row.task_number === 'number' && Number.isFinite(row.task_number)) {
    return row.task_number;
  }

  const fallback = Number.parseInt(String(row.id).replace(/\D/g, '').slice(-9), 10);
  return Number.isFinite(fallback) ? fallback : 0;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseTaskExtras(raw: string | null): TaskExtras {
  if (!raw || !raw.startsWith(EXTRAS_PREFIX)) {
    return {
      metadata: {},
      depends_on: [],
    };
  }

  try {
    const parsed = JSON.parse(raw.slice(EXTRAS_PREFIX.length));
    const metadata = isObject(parsed?.metadata) ? parsed.metadata : {};
    const depends_on = Array.isArray(parsed?.depends_on)
      ? parsed.depends_on.filter((entry: unknown): entry is string => typeof entry === 'string')
      : [];

    const due_date = typeof parsed?.due_date === 'number' ? parsed.due_date : undefined;
    const estimated_hours = typeof parsed?.estimated_hours === 'number' ? parsed.estimated_hours : undefined;
    const actual_hours = typeof parsed?.actual_hours === 'number' ? parsed.actual_hours : undefined;

    return {
      metadata,
      depends_on,
      due_date,
      estimated_hours,
      actual_hours,
    };
  } catch {
    return {
      metadata: {},
      depends_on: [],
    };
  }
}

function serializeTaskExtras(extras: TaskExtras): string {
  return `${EXTRAS_PREFIX}${JSON.stringify({
    metadata: extras.metadata,
    depends_on: extras.depends_on,
    due_date: extras.due_date,
    estimated_hours: extras.estimated_hours,
    actual_hours: extras.actual_hours,
  })}`;
}

function toApiTask(row: SupabaseTaskRow): ApiTaskRecord {
  const extras = parseTaskExtras(row.blocked_reason);
  const taskNumber = resolveTaskNumber(row);
  const dueDate = extras.due_date ?? (row.due_date ? dateToUnixSeconds(row.due_date) : undefined);

  return {
    id: taskNumber,
    tick_id: row.id,
    title: row.title,
    description: row.description ?? undefined,
    status: mapSupabaseStatusToApiStatus(row.status || 'backlog'),
    priority: mapSupabasePriorityToApiPriority(row.priority || 'medium'),
    assigned_to: row.assigned_to ?? undefined,
    created_by: row.created_by || 'system',
    created_at: toUnixSeconds(row.created_at),
    updated_at: toUnixSeconds(row.updated_at),
    due_date: dueDate,
    estimated_hours: extras.estimated_hours,
    actual_hours: extras.actual_hours,
    tags: row.tags || [],
    metadata: {
      ...extras.metadata,
      depends_on: extras.depends_on,
      supabase_id: row.id,
      tick_status: row.status || 'backlog',
      review_stage: row.review_stage,
    },
  };
}

function taskFilterStatuses(status: string): string[] {
  const normalized = status.trim().toLowerCase();
  switch (normalized) {
    case 'inbox':
      return ['inbox', 'backlog'];
    case 'assigned':
      return ['assigned', 'todo'];
    case 'in_progress':
      return ['in_progress', 'blocked'];
    case 'review':
      return ['review', 'quality_review'];
    case 'quality_review':
      return ['quality_review', 'review'];
    default:
      return [normalized];
  }
}

async function getTaskRowByNumber(taskNumber: number): Promise<SupabaseTaskRow | null> {
  const client = getSupabaseAdminClient();
  const { data, error } = await client
    .from('tasks')
    .select(TASK_COLUMNS)
    .eq('review_stage', MISSION_CONTROL_REVIEW_STAGE)
    .eq('task_number', taskNumber)
    .limit(1)
    .maybeSingle();

  if (error) {
    throw error;
  }

  return (data as SupabaseTaskRow | null) ?? null;
}

async function getNextTaskNumber(): Promise<number> {
  const client = getSupabaseAdminClient();
  const { data, error } = await client
    .from('tasks')
    .select('task_number')
    .eq('review_stage', MISSION_CONTROL_REVIEW_STAGE)
    .order('task_number', { ascending: false })
    .limit(1);

  if (error) {
    throw error;
  }

  const current = data?.[0]?.task_number;
  if (typeof current === 'number' && Number.isFinite(current)) {
    return current + 1;
  }

  return 1;
}

export async function findTaskByTitle(title: string): Promise<ApiTaskRecord | null> {
  const client = getSupabaseAdminClient();
  const { data, error } = await client
    .from('tasks')
    .select(TASK_COLUMNS)
    .eq('review_stage', MISSION_CONTROL_REVIEW_STAGE)
    .eq('title', title)
    .limit(1)
    .maybeSingle();

  if (error) {
    throw error;
  }

  return data ? toApiTask(data as unknown as SupabaseTaskRow) : null;
}

export async function listTasksFromSupabase(options: {
  status?: string | null;
  assigned_to?: string | null;
  priority?: string | null;
  limit: number;
  offset: number;
}): Promise<{ tasks: ApiTaskRecord[]; total: number }> {
  const client = getSupabaseAdminClient();
  const { status, assigned_to, priority, limit, offset } = options;

  let query = client
    .from('tasks')
    .select(TASK_COLUMNS, { count: 'exact' });

  if (status) {
    const statusFilter = taskFilterStatuses(status);
    query = statusFilter.length === 1
      ? query.eq('status', statusFilter[0])
      : query.in('status', statusFilter);
  }

  if (assigned_to) {
    query = query.eq('assigned_to', assigned_to);
  }

  if (priority) {
    query = query.eq('priority', mapApiPriorityToSupabasePriority(priority));
  }

  const { data, error, count } = await query
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) {
    throw error;
  }

  const tasks = (data as unknown as SupabaseTaskRow[] | null)?.map((row) => toApiTask(row)) || [];
  return { tasks, total: count || 0 };
}

export async function getTaskByNumber(taskNumber: number): Promise<ApiTaskRecord | null> {
  const row = await getTaskRowByNumber(taskNumber);
  return row ? toApiTask(row) : null;
}

export async function createTaskInSupabase(input: TaskCreateInput): Promise<ApiTaskRecord> {
  const client = getSupabaseAdminClient();
  const nowIso = new Date().toISOString();
  const taskNumber = await getNextTaskNumber();

  const extras: TaskExtras = {
    metadata: input.metadata || {},
    depends_on: input.depends_on || [],
    due_date: input.due_date,
    estimated_hours: input.estimated_hours,
    actual_hours: input.actual_hours,
  };

  const payload = {
    title: input.title,
    description: input.description ?? null,
    status: mapApiStatusToSupabaseStatus(input.status || 'inbox'),
    priority: mapApiPriorityToSupabasePriority(input.priority || 'medium'),
    assigned_to: input.assigned_to ?? null,
    created_by: input.created_by || 'system',
    tags: input.tags || [],
    created_at: nowIso,
    updated_at: nowIso,
    task_number: taskNumber,
    due_date: unixSecondsToDate(input.due_date),
    blocked_reason: serializeTaskExtras(extras),
    review_stage: MISSION_CONTROL_REVIEW_STAGE,
    is_deep_work: false,
    is_archived: false,
    sort_order: 0,
  };

  const { data, error } = await client
    .from('tasks')
    .insert(payload)
    .select(TASK_COLUMNS)
    .single();

  if (error) {
    throw error;
  }

  return toApiTask(data as unknown as SupabaseTaskRow);
}

export async function updateTaskInSupabase(taskNumber: number, patch: TaskPatch): Promise<{
  before: ApiTaskRecord;
  after: ApiTaskRecord;
} | null> {
  const client = getSupabaseAdminClient();
  const row = await getTaskRowByNumber(taskNumber);
  if (!row) return null;

  const before = toApiTask(row);
  const extras = parseTaskExtras(row.blocked_reason);
  const updates: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (patch.title !== undefined) updates.title = patch.title;
  if (patch.description !== undefined) updates.description = patch.description;
  if (patch.status !== undefined) updates.status = mapApiStatusToSupabaseStatus(patch.status);
  if (patch.priority !== undefined) updates.priority = mapApiPriorityToSupabasePriority(patch.priority);
  if (patch.assigned_to !== undefined) updates.assigned_to = patch.assigned_to;
  if (patch.tags !== undefined) updates.tags = patch.tags;

  if (patch.metadata !== undefined) {
    extras.metadata = patch.metadata;
  }

  if (patch.depends_on !== undefined) {
    extras.depends_on = patch.depends_on;
  }

  if (patch.due_date !== undefined) {
    extras.due_date = patch.due_date === null ? undefined : patch.due_date;
    updates.due_date = unixSecondsToDate(patch.due_date === null ? undefined : patch.due_date);
  }

  if (patch.estimated_hours !== undefined) {
    extras.estimated_hours = patch.estimated_hours === null ? undefined : patch.estimated_hours;
  }

  if (patch.actual_hours !== undefined) {
    extras.actual_hours = patch.actual_hours === null ? undefined : patch.actual_hours;
  }

  updates.blocked_reason = serializeTaskExtras(extras);

  const { data, error } = await client
    .from('tasks')
    .update(updates)
    .eq('review_stage', MISSION_CONTROL_REVIEW_STAGE)
    .eq('task_number', taskNumber)
    .select(TASK_COLUMNS)
    .single();

  if (error) {
    throw error;
  }

  const after = toApiTask(data as unknown as SupabaseTaskRow);
  return { before, after };
}

export async function deleteTaskInSupabase(taskNumber: number): Promise<ApiTaskRecord | null> {
  const client = getSupabaseAdminClient();
  const row = await getTaskRowByNumber(taskNumber);
  if (!row) return null;

  const { error } = await client
    .from('tasks')
    .delete()
    .eq('review_stage', MISSION_CONTROL_REVIEW_STAGE)
    .eq('task_number', taskNumber);

  if (error) {
    throw error;
  }

  return toApiTask(row);
}
