import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export type TickStatus = 'backlog' | 'todo' | 'in_progress' | 'review' | 'done' | 'blocked' | string

export interface TickTaskRecord {
  id: string
  api_id: number
  title: string
  description?: string
  status: TickStatus
  priority: string
  assigned_to: string | null
  created_by: string
  created_at: string
  updated_at: string
  due_date?: number
  estimated_hours?: number
  actual_hours?: number
  tags: string[]
  depends_on: string[]
  metadata: Record<string, unknown>
  raw_yaml: string
  trailing_markdown: string
}

export interface TickDocument {
  pre_tasks_markdown: string
  post_tasks_markdown: string
  tasks: TickTaskRecord[]
  id_prefix: string
  next_id: number
  id_padding: number
  updated_at: string
}

export interface TickTaskCreateInput {
  title: string
  description?: string
  status?: TickStatus
  priority?: string
  assigned_to?: string | null
  created_by?: string
  due_date?: number
  estimated_hours?: number
  actual_hours?: number
  tags?: string[]
  depends_on?: string[]
  metadata?: Record<string, unknown>
}

export interface TickTaskPatch {
  title?: string
  description?: string
  status?: TickStatus
  priority?: string
  assigned_to?: string | null
  created_by?: string
  due_date?: number | null
  estimated_hours?: number | null
  actual_hours?: number | null
  tags?: string[]
  depends_on?: string[]
  metadata?: Record<string, unknown>
}

export const DEFAULT_TICK_FILE_PATH =
  process.env.TICK_FILE_PATH ||
  path.join(os.homedir(), '.openclaw', 'workspace', 'TICK.md')

const TASK_SECTION_HEADING = /^## Tasks\s*$/m
const TASK_HEADING_REGEX = /^###\s+.+$/gm

export function mapTickStatusToKanbanColumn(status: string): string {
  const normalized = normalizeTickStatus(status)
  if (normalized === 'in_progress' || normalized === 'blocked') return 'in-progress'
  if (normalized === 'backlog') return 'backlog'
  if (normalized === 'todo') return 'todo'
  if (normalized === 'review') return 'review'
  if (normalized === 'done') return 'done'
  return normalized
}

export function mapTickStatusToApiStatus(status: string): string {
  const normalized = normalizeTickStatus(status)
  switch (normalized) {
    case 'backlog':
      return 'inbox'
    case 'todo':
      return 'assigned'
    case 'blocked':
      return 'in_progress'
    case 'in_progress':
    case 'review':
    case 'done':
      return normalized
    default:
      return normalized
  }
}

export function mapApiStatusToTickStatus(status: string): TickStatus {
  switch (status) {
    case 'inbox':
      return 'backlog'
    case 'assigned':
      return 'todo'
    case 'quality_review':
    case 'review':
      return 'review'
    case 'in_progress':
      return 'in_progress'
    case 'done':
      return 'done'
    case 'blocked':
      return 'blocked'
    case 'todo':
    case 'backlog':
      return status
    default:
      return status
  }
}

export function parseTickMarkdown(markdown: string): TickDocument {
  const tasksHeadingMatch = TASK_SECTION_HEADING.exec(markdown)
  if (!tasksHeadingMatch) {
    throw new Error('TICK.md parse error: missing "## Tasks" section')
  }

  const headingEnd = tasksHeadingMatch.index + tasksHeadingMatch[0].length
  let tasksContentStart = headingEnd
  while (tasksContentStart < markdown.length && /[\r\n]/.test(markdown[tasksContentStart])) {
    tasksContentStart += 1
  }

  const restAfterTasksStart = markdown.slice(tasksContentStart)
  const nextSectionMatch = restAfterTasksStart.match(/\n##\s+[^\n]+/)
  const tasksContentEnd = nextSectionMatch
    ? tasksContentStart + (nextSectionMatch.index ?? 0)
    : markdown.length

  const pre_tasks_markdown = markdown.slice(0, tasksContentStart)
  const post_tasks_markdown = markdown.slice(tasksContentEnd)
  const tasksBlock = markdown.slice(tasksContentStart, tasksContentEnd)

  const parsedTasks: TickTaskRecord[] = []
  const taskSections = splitTaskSections(tasksBlock)

  for (const section of taskSections) {
    const sectionMatch = section.match(/^###\s+(.+?)\n+```yaml\n([\s\S]*?)\n```\n?([\s\S]*)$/m)
    if (!sectionMatch) continue

    const heading = sectionMatch[1].trim()
    const rawYaml = sectionMatch[2].trimEnd()
    const trailingMarkdown = (sectionMatch[3] || '').trimEnd()

    const yamlId = extractYamlScalar(rawYaml, 'id')
    const headingId = extractIdFromHeading(heading)
    const id = (typeof yamlId === 'string' && yamlId) || headingId || `TASK-${parsedTasks.length + 1}`

    const title = extractTitleFromHeading(heading, id) || extractYamlScalar(rawYaml, 'title') || id
    const status = normalizeTickStatus(extractYamlScalar(rawYaml, 'status') || 'backlog')
    const priority = extractYamlScalar(rawYaml, 'priority') || 'medium'
    const assigned_to = toNullableString(extractYamlScalar(rawYaml, 'assigned_to'))
    const created_by = extractYamlScalar(rawYaml, 'created_by') || 'system'

    const nowIso = new Date().toISOString()
    const created_at =
      extractYamlScalar(rawYaml, 'created_at') ||
      extractYamlScalar(rawYaml, 'created') ||
      nowIso
    const updated_at =
      extractYamlScalar(rawYaml, 'updated_at') ||
      extractYamlScalar(rawYaml, 'updated') ||
      created_at

    const tags = extractYamlArray(rawYaml, 'tags')
    const depends_on = extractYamlArray(rawYaml, 'depends_on')

    const due_date = toOptionalNumber(extractYamlScalar(rawYaml, 'due_date'))
    const estimated_hours = toOptionalNumber(extractYamlScalar(rawYaml, 'estimated_hours'))
    const actual_hours = toOptionalNumber(extractYamlScalar(rawYaml, 'actual_hours'))

    const metadata = parseMetadata(rawYaml)

    parsedTasks.push({
      id,
      api_id: 0,
      title,
      description: extractDescription(trailingMarkdown),
      status,
      priority,
      assigned_to,
      created_by,
      created_at,
      updated_at,
      due_date,
      estimated_hours,
      actual_hours,
      tags,
      depends_on,
      metadata,
      raw_yaml: rawYaml,
      trailing_markdown: trailingMarkdown,
    })
  }

  assignApiIds(parsedTasks)

  const { idPrefix, nextId, idPadding, updatedAt } = parseFrontmatterMeta(
    pre_tasks_markdown,
    parsedTasks,
  )

  return {
    pre_tasks_markdown,
    post_tasks_markdown,
    tasks: parsedTasks,
    id_prefix: idPrefix,
    next_id: nextId,
    id_padding: idPadding,
    updated_at: updatedAt,
  }
}

export function stringifyTickMarkdown(document: TickDocument): string {
  const updatedPreTasks = withUpdatedFrontmatter(document)

  const tasksMarkdown = document.tasks
    .map((task) => serializeTask(task))
    .join('\n\n')

  const body = tasksMarkdown.length > 0 ? `${tasksMarkdown}\n` : ''

  if (!document.post_tasks_markdown) {
    return `${updatedPreTasks}${body}`
  }

  const separator = document.post_tasks_markdown.startsWith('\n') ? '' : '\n'
  return `${updatedPreTasks}${body}${separator}${document.post_tasks_markdown}`
}

export async function readTickDocument(filePath: string = DEFAULT_TICK_FILE_PATH): Promise<TickDocument> {
  const markdown = await fs.readFile(filePath, 'utf8')
  return parseTickMarkdown(markdown)
}

export async function writeTickDocument(
  document: TickDocument,
  filePath: string = DEFAULT_TICK_FILE_PATH,
): Promise<void> {
  const content = stringifyTickMarkdown(document)
  await fs.writeFile(filePath, content, 'utf8')
}

export function getTaskByApiId(document: TickDocument, apiId: number): TickTaskRecord | undefined {
  return document.tasks.find((task) => task.api_id === apiId)
}

export function updateTaskInDocument(
  document: TickDocument,
  apiId: number,
  patch: TickTaskPatch,
  nowIso: string = new Date().toISOString(),
): TickTaskRecord | null {
  const task = getTaskByApiId(document, apiId)
  if (!task) return null

  if (patch.title !== undefined) task.title = patch.title
  if (patch.description !== undefined) {
    task.description = patch.description
    task.trailing_markdown = descriptionToTrailingMarkdown(patch.description)
  }
  if (patch.status !== undefined) task.status = normalizeTickStatus(patch.status)
  if (patch.priority !== undefined) task.priority = patch.priority
  if (patch.assigned_to !== undefined) task.assigned_to = patch.assigned_to
  if (patch.created_by !== undefined) task.created_by = patch.created_by

  if (patch.due_date !== undefined) {
    task.due_date = patch.due_date === null ? undefined : patch.due_date
  }
  if (patch.estimated_hours !== undefined) {
    task.estimated_hours = patch.estimated_hours === null ? undefined : patch.estimated_hours
  }
  if (patch.actual_hours !== undefined) {
    task.actual_hours = patch.actual_hours === null ? undefined : patch.actual_hours
  }
  if (patch.tags !== undefined) task.tags = patch.tags
  if (patch.depends_on !== undefined) task.depends_on = patch.depends_on
  if (patch.metadata !== undefined) task.metadata = patch.metadata

  task.updated_at = nowIso
  task.raw_yaml = syncTaskYaml(task)
  touchDocument(document, nowIso)

  return task
}

export function createTaskInDocument(
  document: TickDocument,
  input: TickTaskCreateInput,
  nowIso: string = new Date().toISOString(),
): TickTaskRecord {
  const idNumeric = document.next_id
  const newTaskId = `${document.id_prefix}-${String(idNumeric).padStart(document.id_padding, '0')}`
  document.next_id += 1

  const newTask: TickTaskRecord = {
    id: newTaskId,
    api_id: nextAvailableApiId(document.tasks, newTaskId),
    title: input.title,
    description: input.description,
    status: normalizeTickStatus(input.status || 'backlog'),
    priority: input.priority || 'medium',
    assigned_to: input.assigned_to ?? null,
    created_by: input.created_by || 'system',
    created_at: nowIso,
    updated_at: nowIso,
    due_date: input.due_date,
    estimated_hours: input.estimated_hours,
    actual_hours: input.actual_hours,
    tags: input.tags || [],
    depends_on: input.depends_on || [],
    metadata: input.metadata || {},
    raw_yaml: '',
    trailing_markdown: descriptionToTrailingMarkdown(input.description),
  }

  newTask.raw_yaml = syncTaskYaml(newTask)
  document.tasks.push(newTask)
  touchDocument(document, nowIso)

  return newTask
}

export function deleteTaskInDocument(
  document: TickDocument,
  apiId: number,
  nowIso: string = new Date().toISOString(),
): TickTaskRecord | null {
  const index = document.tasks.findIndex((task) => task.api_id === apiId)
  if (index === -1) return null

  const [removed] = document.tasks.splice(index, 1)
  touchDocument(document, nowIso)
  return removed
}

export function toApiTask(task: TickTaskRecord): {
  id: number
  tick_id: string
  title: string
  description?: string
  status: string
  priority: string
  assigned_to?: string
  created_by: string
  created_at: number
  updated_at: number
  due_date?: number
  estimated_hours?: number
  actual_hours?: number
  tags: string[]
  metadata: Record<string, unknown>
} {
  const createdAt = toUnix(task.created_at)
  const updatedAt = toUnix(task.updated_at)

  const metadata: Record<string, unknown> = {
    ...task.metadata,
    tick_id: task.id,
    tick_status: task.status,
    kanban_status: mapTickStatusToKanbanColumn(task.status),
    blocked: normalizeTickStatus(task.status) === 'blocked',
    depends_on: task.depends_on,
  }

  return {
    id: task.api_id,
    tick_id: task.id,
    title: task.title,
    description: task.description,
    status: mapTickStatusToApiStatus(task.status),
    priority: task.priority,
    assigned_to: task.assigned_to || undefined,
    created_by: task.created_by || 'system',
    created_at: createdAt,
    updated_at: updatedAt,
    due_date: task.due_date,
    estimated_hours: task.estimated_hours,
    actual_hours: task.actual_hours,
    tags: task.tags,
    metadata,
  }
}

function serializeTask(task: TickTaskRecord): string {
  const yaml = syncTaskYaml(task)
  const heading = `### ${task.id} · ${task.title}`

  if (task.trailing_markdown.trim().length > 0) {
    return `${heading}\n\n\`\`\`yaml\n${yaml}\n\`\`\`\n\n${task.trailing_markdown.trimEnd()}`
  }

  return `${heading}\n\n\`\`\`yaml\n${yaml}\n\`\`\``
}

function syncTaskYaml(task: TickTaskRecord): string {
  const baseLines = task.raw_yaml ? task.raw_yaml.split(/\r?\n/) : []
  let lines = [...baseLines]

  lines = setYamlScalar(lines, 'id', task.id)
  lines = setYamlScalar(lines, 'status', normalizeTickStatus(task.status))
  lines = setYamlScalar(lines, 'priority', task.priority)
  lines = setYamlScalar(lines, 'assigned_to', task.assigned_to)
  lines = setYamlScalar(lines, 'created_by', task.created_by || '')
  lines = setYamlScalar(lines, 'created_at', task.created_at)
  lines = setYamlScalar(lines, 'updated_at', task.updated_at)

  lines = setYamlOptionalNumber(lines, 'due_date', task.due_date)
  lines = setYamlOptionalNumber(lines, 'estimated_hours', task.estimated_hours)
  lines = setYamlOptionalNumber(lines, 'actual_hours', task.actual_hours)

  lines = setYamlArray(lines, 'tags', task.tags)
  lines = setYamlArray(lines, 'depends_on', task.depends_on)

  const metadataJson = Object.keys(task.metadata || {}).length > 0
    ? JSON.stringify(task.metadata)
    : null
  lines = setYamlScalar(lines, 'metadata_json', metadataJson)

  return trimTrailingBlankLines(lines).join('\n')
}

function setYamlOptionalNumber(lines: string[], key: string, value: number | undefined): string[] {
  if (value === undefined || Number.isNaN(value)) {
    return removeYamlKey(lines, key)
  }
  return setYamlScalar(lines, key, String(value))
}

function setYamlScalar(lines: string[], key: string, value: string | null): string[] {
  const nextLines = [...lines]
  const index = findYamlKeyIndex(nextLines, key)

  if (value === null) {
    if (index === -1) return nextLines
    nextLines[index] = `${key}: null`
    return nextLines
  }

  const serialized = `${key}: ${formatYamlValue(value)}`

  if (index !== -1) {
    nextLines[index] = serialized
    return nextLines
  }

  const insertAt = preferredInsertIndex(nextLines)
  nextLines.splice(insertAt, 0, serialized)
  return nextLines
}

function setYamlArray(lines: string[], key: string, values: string[]): string[] {
  const withoutExisting = removeYamlKey(lines, key)
  if (values.length === 0) return withoutExisting

  const block = [
    `${key}:`,
    ...values.map((value) => `  - ${formatYamlValue(value)}`),
  ]

  const insertAt = preferredInsertIndex(withoutExisting)
  const nextLines = [...withoutExisting]
  nextLines.splice(insertAt, 0, ...block)
  return nextLines
}

function removeYamlKey(lines: string[], key: string): string[] {
  const nextLines = [...lines]
  const index = findYamlKeyIndex(nextLines, key)
  if (index === -1) return nextLines

  let endIndex = index + 1
  while (endIndex < nextLines.length && /^\s+/.test(nextLines[endIndex])) {
    endIndex += 1
  }

  nextLines.splice(index, endIndex - index)
  return nextLines
}

function preferredInsertIndex(lines: string[]): number {
  const orderedKeys = ['updated_at', 'created_at', 'created_by', 'assigned_to', 'priority', 'status', 'id']
  for (const key of orderedKeys) {
    const index = findYamlKeyIndex(lines, key)
    if (index !== -1) return index + 1
  }
  return lines.length
}

function findYamlKeyIndex(lines: string[], key: string): number {
  const regex = new RegExp(`^${escapeRegExp(key)}:\\s*`)
  return lines.findIndex((line) => regex.test(line))
}


function splitTaskSections(tasksBlock: string): string[] {
  const matches = Array.from(tasksBlock.matchAll(TASK_HEADING_REGEX))
  if (matches.length === 0) return []

  const sections: string[] = []
  for (let index = 0; index < matches.length; index += 1) {
    const start = matches[index].index ?? 0
    const end = index + 1 < matches.length
      ? (matches[index + 1].index ?? tasksBlock.length)
      : tasksBlock.length

    const section = tasksBlock.slice(start, end).trim()
    if (section.length > 0) {
      sections.push(section)
    }
  }

  return sections
}

function parseFrontmatterMeta(
  preTasksMarkdown: string,
  tasks: TickTaskRecord[],
): { idPrefix: string; nextId: number; idPadding: number; updatedAt: string } {
  const frontmatterMatch = preTasksMarkdown.match(/^---\n([\s\S]*?)\n---/)
  const nowIso = new Date().toISOString()

  if (!frontmatterMatch) {
    return {
      idPrefix: 'TASK',
      nextId: inferNextId(tasks, 'TASK'),
      idPadding: inferIdPadding(tasks, 'TASK'),
      updatedAt: nowIso,
    }
  }

  const frontmatterBody = frontmatterMatch[1]
  const idPrefix = readFrontmatterValue(frontmatterBody, 'id_prefix') || 'TASK'
  const nextIdRaw = readFrontmatterValue(frontmatterBody, 'next_id')
  const updatedRaw = readFrontmatterValue(frontmatterBody, 'updated') || nowIso

  const nextId = nextIdRaw ? Number.parseInt(nextIdRaw, 10) : inferNextId(tasks, idPrefix)
  const safeNextId = Number.isFinite(nextId) ? nextId : inferNextId(tasks, idPrefix)

  return {
    idPrefix,
    nextId: safeNextId,
    idPadding: inferIdPadding(tasks, idPrefix),
    updatedAt: updatedRaw,
  }
}

function withUpdatedFrontmatter(document: TickDocument): string {
  let output = document.pre_tasks_markdown
  output = setFrontmatterValue(output, 'updated', document.updated_at)
  output = setFrontmatterValue(output, 'next_id', String(document.next_id))
  output = setFrontmatterValue(output, 'id_prefix', document.id_prefix)
  return output
}

function setFrontmatterValue(markdown: string, key: string, value: string): string {
  const frontmatterMatch = markdown.match(/^---\n([\s\S]*?)\n---/)
  if (!frontmatterMatch) return markdown

  const frontmatterBody = frontmatterMatch[1]
  const lineRegex = new RegExp(`^${escapeRegExp(key)}:\\s*.*$`, 'm')

  const updatedBody = lineRegex.test(frontmatterBody)
    ? frontmatterBody.replace(lineRegex, `${key}: ${value}`)
    : `${frontmatterBody}\n${key}: ${value}`

  return markdown.replace(frontmatterBody, updatedBody)
}

function readFrontmatterValue(frontmatterBody: string, key: string): string | null {
  const regex = new RegExp(`^${escapeRegExp(key)}:\\s*(.*)$`, 'm')
  const match = frontmatterBody.match(regex)
  if (!match) return null
  return stripQuotes(match[1].trim())
}

function inferNextId(tasks: TickTaskRecord[], idPrefix: string): number {
  const prefix = `${idPrefix}-`
  let max = 0

  for (const task of tasks) {
    if (!task.id.startsWith(prefix)) continue
    const suffix = task.id.slice(prefix.length)
    const numeric = Number.parseInt(suffix, 10)
    if (Number.isFinite(numeric) && numeric > max) {
      max = numeric
    }
  }

  return max + 1
}

function inferIdPadding(tasks: TickTaskRecord[], idPrefix: string): number {
  const prefix = `${idPrefix}-`
  let maxLength = 0

  for (const task of tasks) {
    if (!task.id.startsWith(prefix)) continue
    const suffix = task.id.slice(prefix.length)
    if (/^\d+$/.test(suffix)) {
      maxLength = Math.max(maxLength, suffix.length)
    }
  }

  return maxLength > 0 ? maxLength : 3
}

function assignApiIds(tasks: TickTaskRecord[]): void {
  const used = new Set<number>()

  for (const task of tasks) {
    let candidate = stablePositiveHash(task.id)
    while (used.has(candidate)) {
      candidate = candidate >= 2_147_483_646 ? 1 : candidate + 1
    }
    used.add(candidate)
    task.api_id = candidate
  }
}

function nextAvailableApiId(existing: TickTaskRecord[], taskId: string): number {
  const used = new Set(existing.map((task) => task.api_id))
  let candidate = stablePositiveHash(taskId)
  while (used.has(candidate)) {
    candidate = candidate >= 2_147_483_646 ? 1 : candidate + 1
  }
  return candidate
}

function stablePositiveHash(input: string): number {
  let hash = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  const positive = hash >>> 0
  return (positive % 2_147_483_646) + 1
}

function extractIdFromHeading(heading: string): string | null {
  const [left] = heading.split('·')
  const candidate = left.trim()
  return candidate.length > 0 ? candidate : null
}

function extractTitleFromHeading(heading: string, fallbackId: string): string {
  const parts = heading.split('·')
  if (parts.length > 1) {
    return parts.slice(1).join('·').trim()
  }

  if (heading.startsWith(fallbackId)) {
    return heading.slice(fallbackId.length).trim() || fallbackId
  }

  return heading.trim()
}

function extractYamlScalar(yaml: string, key: string): string | null {
  const regex = new RegExp(`^${escapeRegExp(key)}:\\s*(.*)$`, 'm')
  const match = yaml.match(regex)
  if (!match) return null
  const value = match[1].trim()
  if (value === 'null' || value === '~') return null
  return stripQuotes(value)
}

function extractYamlArray(yaml: string, key: string): string[] {
  const lines = yaml.split(/\r?\n/)

  for (let i = 0; i < lines.length; i += 1) {
    const keyMatch = lines[i].match(new RegExp(`^${escapeRegExp(key)}:\\s*(.*)$`))
    if (!keyMatch) continue

    const inlineValue = keyMatch[1].trim()
    if (inlineValue.startsWith('[') && inlineValue.endsWith(']')) {
      return inlineValue
        .slice(1, -1)
        .split(',')
        .map((item) => stripQuotes(item.trim()))
        .filter(Boolean)
    }

    const values: string[] = []
    let cursor = i + 1

    while (cursor < lines.length && /^\s+/.test(lines[cursor])) {
      const line = lines[cursor]
      const itemMatch = line.match(/^\s*-\s*(.*)$/)
      if (itemMatch) {
        values.push(stripQuotes(itemMatch[1].trim()))
      }
      cursor += 1
    }

    return values
  }

  return []
}

function parseMetadata(yaml: string): Record<string, unknown> {
  const metadataRaw = extractYamlScalar(yaml, 'metadata_json')
  if (!metadataRaw) return {}

  try {
    const parsed = JSON.parse(metadataRaw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Ignore malformed metadata_json
  }

  return {}
}

function extractDescription(trailingMarkdown: string): string | undefined {
  if (!trailingMarkdown) return undefined
  const lines = trailingMarkdown.split(/\r?\n/)
  const quoteLines = lines
    .map((line) => line.trim())
    .filter((line) => line.startsWith('>'))
    .map((line) => line.replace(/^>\s?/, ''))
    .filter(Boolean)

  if (quoteLines.length === 0) return undefined
  return quoteLines.join('\n')
}

function descriptionToTrailingMarkdown(description?: string): string {
  if (!description || description.trim().length === 0) return ''

  return description
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n')
}

function normalizeTickStatus(status: string): TickStatus {
  switch (status) {
    case 'in-progress':
      return 'in_progress'
    case 'inbox':
      return 'backlog'
    case 'assigned':
      return 'todo'
    case 'quality_review':
      return 'review'
    default:
      return status
  }
}

function touchDocument(document: TickDocument, nowIso: string): void {
  document.updated_at = nowIso
}

function toNullableString(value: string | null): string | null {
  if (value === null) return null
  if (value.length === 0) return null
  return value
}

function toOptionalNumber(value: string | null): number | undefined {
  if (value === null || value === '') return undefined
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return undefined
  return parsed
}

function toUnix(value: string): number {
  const parsed = Date.parse(value)
  if (Number.isFinite(parsed)) {
    return Math.floor(parsed / 1000)
  }

  const asNumber = Number(value)
  if (Number.isFinite(asNumber)) {
    return asNumber
  }

  return Math.floor(Date.now() / 1000)
}

function stripQuotes(value: string): string {
  if (value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1)
  }
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'")
  }
  return value
}

function formatYamlValue(value: string): string {
  if (value === '') return '""'

  if (/^[A-Za-z0-9_@./:-]+$/.test(value) && value !== 'null' && value !== 'true' && value !== 'false') {
    return value
  }

  const escaped = value.replace(/'/g, "''")
  return `'${escaped}'`
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function trimTrailingBlankLines(lines: string[]): string[] {
  const nextLines = [...lines]
  while (nextLines.length > 0 && nextLines[nextLines.length - 1].trim() === '') {
    nextLines.pop()
  }
  return nextLines
}
