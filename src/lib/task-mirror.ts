import { getDatabase } from './db';

export interface TaskMirrorPayload {
  id: number;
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
  tags?: string[];
  metadata?: Record<string, unknown>;
}

export function upsertTaskMirror(task: TaskMirrorPayload): void {
  const db = getDatabase();
  const stmt = db.prepare(`
    INSERT INTO tasks (
      id, title, description, status, priority, assigned_to, created_by,
      created_at, updated_at, due_date, estimated_hours, actual_hours, tags, metadata
    ) VALUES (
      @id, @title, @description, @status, @priority, @assigned_to, @created_by,
      @created_at, @updated_at, @due_date, @estimated_hours, @actual_hours, @tags, @metadata
    )
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      description = excluded.description,
      status = excluded.status,
      priority = excluded.priority,
      assigned_to = excluded.assigned_to,
      created_by = excluded.created_by,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at,
      due_date = excluded.due_date,
      estimated_hours = excluded.estimated_hours,
      actual_hours = excluded.actual_hours,
      tags = excluded.tags,
      metadata = excluded.metadata
  `);

  stmt.run({
    id: task.id,
    title: task.title,
    description: task.description ?? null,
    status: task.status,
    priority: task.priority,
    assigned_to: task.assigned_to ?? null,
    created_by: task.created_by,
    created_at: task.created_at,
    updated_at: task.updated_at,
    due_date: task.due_date ?? null,
    estimated_hours: task.estimated_hours ?? null,
    actual_hours: task.actual_hours ?? null,
    tags: JSON.stringify(task.tags || []),
    metadata: JSON.stringify(task.metadata || {}),
  });
}

export function deleteTaskMirror(taskId: number): void {
  const db = getDatabase();
  db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);
}
