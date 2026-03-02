import { NextRequest, NextResponse } from 'next/server';
import { getDatabase, db_helpers } from '@/lib/db';
import { eventBus } from '@/lib/event-bus';
import { requireRole } from '@/lib/auth';
import { mutationLimiter } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';
import { validateBody, createTaskSchema } from '@/lib/validation';
import {
  createTaskInSupabase,
  findTaskByTitle,
  listTasksFromSupabase,
  updateTaskInSupabase,
} from '@/lib/supabase-tasks';
import { upsertTaskMirror } from '@/lib/task-mirror';

function hasAegisApproval(db: ReturnType<typeof getDatabase>, taskId: number): boolean {
  const review = db.prepare(`
    SELECT status FROM quality_reviews
    WHERE task_id = ? AND reviewer = 'aegis'
    ORDER BY created_at DESC
    LIMIT 1
  `).get(taskId) as { status?: string } | undefined;

  return review?.status === 'approved';
}

/**
 * GET /api/tasks - List all tasks with optional filtering
 * Query params: status, assigned_to, priority, limit, offset
 */
export async function GET(request: NextRequest) {
  const auth = requireRole(request, 'viewer');
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

  try {
    const { searchParams } = new URL(request.url);

    const status = searchParams.get('status');
    const assigned_to = searchParams.get('assigned_to');
    const priority = searchParams.get('priority');
    const limit = Math.min(parseInt(searchParams.get('limit') || '50', 10), 200);
    const offset = parseInt(searchParams.get('offset') || '0', 10);

    const { tasks, total } = await listTasksFromSupabase({
      status,
      assigned_to,
      priority,
      limit,
      offset,
    });

    return NextResponse.json({
      tasks,
      total,
      page: Math.floor(offset / limit) + 1,
      limit,
    });
  } catch (error) {
    logger.error({ err: error }, 'GET /api/tasks error');
    return NextResponse.json({ error: 'Failed to fetch tasks' }, { status: 500 });
  }
}

/**
 * POST /api/tasks - Create a new task
 */
export async function POST(request: NextRequest) {
  const auth = requireRole(request, 'operator');
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const rateCheck = mutationLimiter(request);
  if (rateCheck) return rateCheck;

  try {
    const validated = await validateBody(request, createTaskSchema);
    if ('error' in validated) return validated.error;
    const body = validated.data;

    const user = auth.user;
    const {
      title,
      description,
      status = 'inbox',
      priority = 'medium',
      assigned_to,
      created_by = user?.username || 'system',
      due_date,
      estimated_hours,
      actual_hours,
      tags = [],
      metadata = {},
    } = body;

    const duplicate = await findTaskByTitle(title.trim());
    if (duplicate) {
      return NextResponse.json({ error: 'Task with this title already exists' }, { status: 409 });
    }

    const createdTask = await createTaskInSupabase({
      title,
      description,
      status,
      priority,
      assigned_to,
      created_by,
      due_date,
      estimated_hours,
      actual_hours,
      tags,
      metadata,
      depends_on: [],
    });

    upsertTaskMirror(createdTask);

    db_helpers.logActivity('task_created', 'task', createdTask.id, created_by, `Created task: ${title}`, {
      title,
      status: createdTask.status,
      priority: createdTask.priority,
      assigned_to,
      tick_id: createdTask.tick_id,
    });

    if (created_by) {
      db_helpers.ensureTaskSubscription(createdTask.id, created_by);
    }

    if (assigned_to) {
      db_helpers.ensureTaskSubscription(createdTask.id, assigned_to);
      db_helpers.createNotification(
        assigned_to,
        'assignment',
        'Task Assigned',
        `You have been assigned to task: ${title}`,
        'task',
        createdTask.id
      );
    }

    eventBus.broadcast('task.created', createdTask);

    return NextResponse.json({ task: createdTask }, { status: 201 });
  } catch (error) {
    logger.error({ err: error }, 'POST /api/tasks error');
    return NextResponse.json({ error: 'Failed to create task' }, { status: 500 });
  }
}

/**
 * PUT /api/tasks - Update multiple tasks (for drag-and-drop status changes)
 */
export async function PUT(request: NextRequest) {
  const auth = requireRole(request, 'operator');
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const rateCheck = mutationLimiter(request);
  if (rateCheck) return rateCheck;

  try {
    const db = getDatabase();
    const payload = await request.json() as { tasks?: Array<{ id: number | string; status: string }> };
    const tasks = payload.tasks;

    if (!Array.isArray(tasks)) {
      return NextResponse.json({ error: 'Tasks must be an array' }, { status: 400 });
    }

    const actor = auth.user.username;
    const updatesForBroadcast: Array<{ id: number; status: string; updated_at: number }> = [];

    for (const requestedTask of tasks) {
      const taskId = Number(requestedTask.id);

      if (!Number.isFinite(taskId)) {
        throw new Error(`Task not found: ${requestedTask.id}`);
      }

      if (requestedTask.status === 'done' && !hasAegisApproval(db, taskId)) {
        throw new Error(`Aegis approval required for task ${taskId}`);
      }

      const updated = await updateTaskInSupabase(taskId, { status: requestedTask.status });
      if (!updated) {
        throw new Error(`Task not found: ${taskId}`);
      }

      upsertTaskMirror(updated.after);

      if (updated.before.status !== updated.after.status) {
        db_helpers.logActivity(
          'task_updated',
          'task',
          taskId,
          actor,
          `Task moved from ${updated.before.status} to ${updated.after.status}`,
          {
            oldStatus: updated.before.status,
            newStatus: updated.after.status,
            tickId: updated.after.tick_id,
          }
        );
      }

      updatesForBroadcast.push({
        id: taskId,
        status: updated.after.status,
        updated_at: updated.after.updated_at,
      });
    }

    for (const update of updatesForBroadcast) {
      eventBus.broadcast('task.status_changed', update);
    }

    return NextResponse.json({ success: true, updated: tasks.length });
  } catch (error) {
    logger.error({ err: error }, 'PUT /api/tasks error');
    const message = error instanceof Error ? error.message : 'Failed to update tasks';
    if (message.includes('Aegis approval required')) {
      return NextResponse.json({ error: message }, { status: 403 });
    }
    if (message.startsWith('Task not found:')) {
      return NextResponse.json({ error: message }, { status: 404 });
    }
    return NextResponse.json({ error: 'Failed to update tasks' }, { status: 500 });
  }
}
