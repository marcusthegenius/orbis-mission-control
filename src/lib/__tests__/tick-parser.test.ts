import { describe, it, expect } from 'vitest'
import {
  parseTickMarkdown,
  stringifyTickMarkdown,
  updateTaskInDocument,
  createTaskInDocument,
  mapApiStatusToTickStatus,
  mapTickStatusToKanbanColumn,
} from '@/lib/tick-parser'

const SAMPLE_TICK = `---
project: demo
id_prefix: TASK
next_id: 3
updated: 2026-03-01T00:00:00.000Z
---

## Tasks

### TASK-001 · First task

\`\`\`yaml
id: TASK-001
status: backlog
priority: high
assigned_to: "@cody"
created_at: 2026-03-01T00:00:00.000Z
updated_at: 2026-03-01T00:00:00.000Z
tags:
  - backend
depends_on:
  - TASK-000
\`\`\`

> First description

### TASK-002 · Second task

\`\`\`yaml
id: TASK-002
status: in_progress
priority: medium
assigned_to: null
created_at: 2026-03-01T01:00:00.000Z
updated_at: 2026-03-01T01:00:00.000Z
\`\`\`
`

describe('tick-parser', () => {
  it('parses task sections from markdown', () => {
    const doc = parseTickMarkdown(SAMPLE_TICK)

    expect(doc.tasks).toHaveLength(2)
    expect(doc.tasks[0].id).toBe('TASK-001')
    expect(doc.tasks[0].title).toBe('First task')
    expect(doc.tasks[0].status).toBe('backlog')
    expect(doc.tasks[0].priority).toBe('high')
    expect(doc.tasks[0].assigned_to).toBe('@cody')
    expect(doc.tasks[0].tags).toEqual(['backend'])
    expect(doc.tasks[0].depends_on).toEqual(['TASK-000'])
    expect(doc.tasks[0].description).toBe('First description')
    expect(typeof doc.tasks[0].api_id).toBe('number')
  })

  it('maps statuses between API and kanban columns', () => {
    expect(mapApiStatusToTickStatus('inbox')).toBe('backlog')
    expect(mapApiStatusToTickStatus('assigned')).toBe('todo')
    expect(mapTickStatusToKanbanColumn('in_progress')).toBe('in-progress')
    expect(mapTickStatusToKanbanColumn('blocked')).toBe('in-progress')
  })

  it('updates a task and writes new timestamps to markdown', () => {
    const doc = parseTickMarkdown(SAMPLE_TICK)
    const task = doc.tasks[0]

    updateTaskInDocument(doc, task.api_id, {
      status: 'done',
      title: 'First task updated',
      assigned_to: '@marcus',
    }, '2026-03-02T11:00:00.000Z')

    const output = stringifyTickMarkdown(doc)
    expect(output).toContain('### TASK-001 · First task updated')
    expect(output).toContain('status: done')
    expect(output).toContain('assigned_to: @marcus')
    expect(output).toContain('updated: 2026-03-02T11:00:00.000Z')
  })

  it('creates a new task and increments next_id', () => {
    const doc = parseTickMarkdown(SAMPLE_TICK)

    const created = createTaskInDocument(doc, {
      title: 'Created from API',
      status: 'todo',
      priority: 'low',
      assigned_to: '@qa',
      tags: ['api'],
      depends_on: ['TASK-001'],
      description: 'Generated task',
    }, '2026-03-02T11:05:00.000Z')

    expect(created.id).toBe('TASK-003')

    const output = stringifyTickMarkdown(doc)
    expect(output).toContain('### TASK-003 · Created from API')
    expect(output).toContain('next_id: 4')
    expect(output).toContain('status: todo')
    expect(output).toContain('assigned_to: @qa')
  })
})
