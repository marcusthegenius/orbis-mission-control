import { NextRequest, NextResponse } from 'next/server';
import { getDatabase, db_helpers } from '@/lib/db';
import { eventBus } from '@/lib/event-bus';
import { requireRole } from '@/lib/auth';
import { mutationLimiter } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';
import { validateBody, updateTaskSchema } from '@/lib/validation';
import { deleteTaskInSupabase, getTaskByNumber, updateTaskInSupabase } from '@/lib/supabase-tasks';
import { deleteTaskMirror, upsertTaskMirror } from '@/lib/task-mirror';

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
 * GET /api/tasks/[id] - Get a specific task
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = requireRole(request, 'viewer');
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

  try {
    const resolvedParams = await params;
    const taskId = parseInt(resolvedParams.id, 10);

    if (isNaN(taskId)) {
      return NextResponse.json({ error: 'Invalid task ID' }, { status: 400 });
    }

    const task = await getTaskByNumber(taskId);

    if (!task) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 });
    }

    return NextResponse.json({ task });
  } catch (error) {
    logger.error({ err: error }, 'GET /api/tasks/[id] error');
    return NextResponse.json({ error: 'Failed to fetch task' }, { status: 500 });
  }
}

/**
 * PUT /api/tasks/[id] - Update a specific task
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = requireRole(request, 'operator');
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const rateCheck = mutationLimiter(request);
  if (rateCheck) return rateCheck;

  try {
    const db = getDatabase();
    const resolvedParams = await params;
    const taskId = parseInt(resolvedParams.id, 10);
    const validated = await validateBody(request, updateTaskSchema);
    if ('error' in validated) return validated.error;
    const body = validated.data;

    if (isNaN(taskId)) {
      return NextResponse.json({ error: 'Invalid task ID' }, { status: 400 });
    }

    const currentTask = await getTaskByNumber(taskId);

    if (!currentTask) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 });
    }

    if (body.status === 'done' && !hasAegisApproval(db, taskId)) {
      return NextResponse.json(
        { error: 'Aegis approval is required to move task to done.' },
        { status: 403 }
      );
    }

    const updated = await updateTaskInSupabase(taskId, {
      title: body.title,
      description: body.description,
      status: body.status,
      priority: body.priority,
      assigned_to: body.assigned_to,
      due_date: body.due_date,
      estimated_hours: body.estimated_hours,
      actual_hours: body.actual_hours,
      tags: body.tags,
      metadata: body.metadata as Record<string, unknown> | undefined,
    });

    if (!updated) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 });
    }

    upsertTaskMirror(updated.after);

    const changes: string[] = [];

    if (updated.before.status !== updated.after.status) {
      changes.push(`status: ${updated.before.status} → ${updated.after.status}`);

      if (updated.before.assigned_to) {
        db_helpers.createNotification(
          updated.before.assigned_to,
          'status_change',
          'Task Status Updated',
          `Task "${updated.before.title}" status changed to ${updated.after.status}`,
          'task',
          taskId
        );
      }
    }

    if (updated.before.assigned_to !== updated.after.assigned_to) {
      changes.push(
        `assigned: ${updated.before.assigned_to || 'unassigned'} → ${updated.after.assigned_to || 'unassigned'}`
      );

      if (updated.after.assigned_to) {
        db_helpers.ensureTaskSubscription(taskId, updated.after.assigned_to);
        db_helpers.createNotification(
          updated.after.assigned_to,
          'assignment',
          'Task Assigned',
          `You have been assigned to task: ${updated.after.title}`,
          'task',
          taskId
        );
      }
    }

    if (updated.before.title !== updated.after.title) {
      changes.push('title updated');
    }

    if (updated.before.priority !== updated.after.priority) {
      changes.push(`priority: ${updated.before.priority} → ${updated.after.priority}`);
    }

    if (changes.length > 0) {
      db_helpers.logActivity(
        'task_updated',
        'task',
        taskId,
        auth.user.username || 'system',
        `Task updated: ${changes.join(', ')}`,
        {
          changes,
          oldValues: {
            title: updated.before.title,
            status: updated.before.status,
            priority: updated.before.priority,
            assigned_to: updated.before.assigned_to,
          },
          newValues: {
            title: updated.after.title,
            status: updated.after.status,
            priority: updated.after.priority,
            assigned_to: updated.after.assigned_to,
          },
          tick_id: updated.after.tick_id,
        }
      );
    }

    eventBus.broadcast('task.updated', updated.after);

    return NextResponse.json({ task: updated.after });
  } catch (error) {
    logger.error({ err: error }, 'PUT /api/tasks/[id] error');
    return NextResponse.json({ error: 'Failed to update task' }, { status: 500 });
  }
}

/**
 * DELETE /api/tasks/[id] - Delete a specific task
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = requireRole(request, 'operator');
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const rateCheck = mutationLimiter(request);
  if (rateCheck) return rateCheck;

  try {
    const resolvedParams = await params;
    const taskId = parseInt(resolvedParams.id, 10);

    if (isNaN(taskId)) {
      return NextResponse.json({ error: 'Invalid task ID' }, { status: 400 });
    }

    const removedTask = await deleteTaskInSupabase(taskId);

    if (!removedTask) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 });
    }

    deleteTaskMirror(taskId);

    db_helpers.logActivity(
      'task_deleted',
      'task',
      taskId,
      auth.user.username || 'system',
      `Deleted task: ${removedTask.title}`,
      {
        title: removedTask.title,
        status: removedTask.status,
        assigned_to: removedTask.assigned_to,
        tick_id: removedTask.tick_id,
      }
    );

    eventBus.broadcast('task.deleted', { id: taskId, title: removedTask.title });

    return NextResponse.json({ success: true });
  } catch (error) {
    logger.error({ err: error }, 'DELETE /api/tasks/[id] error');
    return NextResponse.json({ error: 'Failed to delete task' }, { status: 500 });
  }
}
