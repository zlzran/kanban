// 性能测试数据种子脚本
// 生成一个独立的 YishanKanban 工作空间文件（SQLite），写入一个“性能测试”项目、若干看板和
// 大量带随机到期时间的任务卡片，用于压测渲染/计算性能。
//
// 用法：
//   node scripts/seed-perf-cards.mjs --db <工作空间文件路径> [选项]
//
// 选项：
//   --db <path>        目标 .yishankanban / .sqlite 文件路径（必填）。建议用一个全新文件。
//   --cards <n>        卡片总数，默认 100000
//   --boards <n>       看板数量，卡片会尽量均分，默认 10
//   --project <title>  项目标题，默认“性能测试”
//   --days <n>         到期时间随机范围：now ± n 天，默认 365
//   --force            允许写入一个已存在且非空的数据库（默认会拒绝，避免污染真实工作空间）
//
// 示例：
//   node scripts/seed-perf-cards.mjs --db ~/Desktop/perf.yishankanban
//   node scripts/seed-perf-cards.mjs --db ~/Desktop/perf.yishankanban --cards 200000 --boards 20
//
// 生成后，在应用里“打开工作空间”选择该文件即可。删除该文件不会影响你的真实数据。

import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'

// ---- 与 src/main/storage/schema.ts 保持一致的建表 DDL（幂等）----
// 应用打开该文件时会再跑一次 ensureSchema()，这里先建好核心表，
// 保证文件被识别为合法工作空间（需要 metadata / boards / cards 三张表），
// 并让脚本可以插入 projects / boards / cards。
const SCHEMA_DDL = `
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;

  CREATE TABLE IF NOT EXISTS metadata (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    title_auto_generated INTEGER NOT NULL DEFAULT 0,
    color TEXT NOT NULL DEFAULT '',
    sort INTEGER NOT NULL DEFAULT 0,
    focus_minutes REAL NOT NULL DEFAULT 0,
    pomodoro_count REAL NOT NULL DEFAULT 0,
    record_version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    archived_at TEXT
  );

  CREATE TABLE IF NOT EXISTS boards (
    id TEXT PRIMARY KEY,
    project_id TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    status_changed_at TEXT,
    title TEXT NOT NULL,
    title_auto_generated INTEGER NOT NULL DEFAULT 0,
    color TEXT NOT NULL DEFAULT '',
    sort INTEGER NOT NULL DEFAULT 0,
    height INTEGER,
    execution_mode TEXT NOT NULL DEFAULT 'parallel',
    focus_minutes REAL NOT NULL DEFAULT 0,
    pomodoro_count REAL NOT NULL DEFAULT 0,
    filter_pending INTEGER NOT NULL DEFAULT 1,
    filter_staged INTEGER NOT NULL DEFAULT 0,
    filter_in_progress INTEGER NOT NULL DEFAULT 1,
    filter_done INTEGER NOT NULL DEFAULT 0,
    filter_abandoned INTEGER NOT NULL DEFAULT 0,
    filter_deleted INTEGER NOT NULL DEFAULT 0,
    record_version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );

  CREATE TABLE IF NOT EXISTS cards (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    parent_id TEXT,
    title TEXT NOT NULL,
    title_auto_generated INTEGER NOT NULL DEFAULT 0,
    content TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'task',
    card_type TEXT NOT NULL DEFAULT 'task',
    content_mode TEXT NOT NULL DEFAULT 'standard',
    execution_status TEXT NOT NULL DEFAULT 'in_progress',
    lifecycle_status TEXT NOT NULL DEFAULT 'normal',
    generated_by_rule_id TEXT,
    note_archived_at TEXT,
    status TEXT NOT NULL DEFAULT 'in_progress',
    status_before_delete TEXT,
    status_changed_at TEXT,
    flagged INTEGER NOT NULL DEFAULT 0,
    due_at TEXT,
    trigger_at TEXT,
    available_at TEXT,
    started_at TEXT,
    repeat_enabled INTEGER NOT NULL DEFAULT 0,
    repeat_paused INTEGER NOT NULL DEFAULT 0,
    repeat_paused_at TEXT,
    repeat_instance INTEGER NOT NULL DEFAULT 0,
    is_directory INTEGER NOT NULL DEFAULT 0,
    repeat_interval INTEGER NOT NULL DEFAULT 1,
    repeat_unit TEXT NOT NULL DEFAULT 'day',
    repeat_start TEXT,
    repeat_weekdays TEXT NOT NULL DEFAULT '[]',
    repeat_month_days TEXT NOT NULL DEFAULT '[]',
    repeat_auto_abandon_enabled INTEGER NOT NULL DEFAULT 0,
    repeat_auto_abandon_after INTEGER NOT NULL DEFAULT 1,
    repeat_due_enabled INTEGER NOT NULL DEFAULT 0,
    repeat_due_interval INTEGER NOT NULL DEFAULT 1,
    repeat_due_unit TEXT NOT NULL DEFAULT 'hour',
    repeat_cycle_interval INTEGER,
    repeat_cycle_unit TEXT,
    child_mode TEXT NOT NULL DEFAULT 'parallel',
    sort REAL NOT NULL DEFAULT 0,
    focus_minutes INTEGER NOT NULL DEFAULT 0,
    pomodoro_count INTEGER NOT NULL DEFAULT 0,
    record_version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_cards_board_sort ON cards(board_id, sort, id);
  CREATE INDEX IF NOT EXISTS idx_cards_parent ON cards(parent_id);
  CREATE INDEX IF NOT EXISTS idx_cards_updated ON cards(updated_at);

  CREATE TABLE IF NOT EXISTS tags (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    title_auto_generated INTEGER NOT NULL DEFAULT 0,
    parent_id TEXT,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );

  CREATE TABLE IF NOT EXISTS card_tags (
    card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (card_id, tag_id)
  );

  CREATE TABLE IF NOT EXISTS card_dependencies (
    card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    prerequisite_card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (card_id, prerequisite_card_id)
  );

  CREATE TABLE IF NOT EXISTS app_state (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS focus_records (
    id TEXT PRIMARY KEY,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    project_id TEXT,
    completed_at TEXT NOT NULL,
    minutes REAL NOT NULL DEFAULT 0,
    pomodoros REAL NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_focus_records_completed_at ON focus_records(completed_at);
  CREATE INDEX IF NOT EXISTS idx_focus_records_target_completed ON focus_records(target_type, target_id, completed_at DESC);
`

function parseArgs(argv) {
  const args = { db: null, cards: 100000, boards: 10, project: '性能测试', days: 365, force: false }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    switch (token) {
      case '--db': args.db = argv[++i]; break
      case '--cards': args.cards = Number(argv[++i]); break
      case '--boards': args.boards = Number(argv[++i]); break
      case '--project': args.project = argv[++i]; break
      case '--days': args.days = Number(argv[++i]); break
      case '--force': args.force = true; break
      default:
        console.error(`未知参数：${token}`)
        process.exit(1)
    }
  }
  return args
}

function fail(message) {
  console.error(`\n✖ ${message}`)
  process.exit(1)
}

const args = parseArgs(process.argv.slice(2))
if (!args.db) fail('必须通过 --db 指定目标工作空间文件路径。')
if (!Number.isInteger(args.cards) || args.cards <= 0) fail('--cards 必须是正整数。')
if (!Number.isInteger(args.boards) || args.boards <= 0) fail('--boards 必须是正整数。')
if (!Number.isFinite(args.days) || args.days <= 0) fail('--days 必须是正数。')

const dbPath = args.db
const fileExisted = existsSync(dbPath)

// 安全护栏：默认拒绝写入已存在且非空的数据库，避免污染真实工作空间。
if (fileExisted && !args.force) {
  const probe = new DatabaseSync(dbPath)
  try {
    const tables = probe.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'cards'"
    ).all()
    if (tables.length > 0) {
      const { count } = probe.prepare('SELECT COUNT(*) AS count FROM cards').get()
      if (count > 0) {
        probe.close()
        fail(`目标文件已存在且包含 ${count} 张卡片。请换一个全新路径，或加 --force 强制追加。`)
      }
    }
  } finally {
    if (probe.isOpen) probe.close()
  }
}

const db = new DatabaseSync(dbPath)
const startedAt = Date.now()
try {
  db.exec(SCHEMA_DDL)

  const nowIso = new Date().toISOString()
  const runId = startedAt.toString(36)
  const projectId = `perfproj_${runId}`

  // 每次运行使用独立 id 前缀，重复运行（--force）不会主键冲突。
  db.prepare(`
    INSERT INTO projects (id, title, title_auto_generated, color, sort, focus_minutes, pomodoro_count, created_at, updated_at)
    VALUES (?, ?, 0, '#25ae9f', 0, 0, 0, ?, ?)
  `).run(projectId, args.project, nowIso, nowIso)

  const boardCount = args.boards
  const insertBoard = db.prepare(`
    INSERT INTO boards (
      id, project_id, status, title, title_auto_generated, color, sort, height, execution_mode,
      focus_minutes, pomodoro_count,
      filter_pending, filter_staged, filter_in_progress, filter_done, filter_abandoned, filter_deleted,
      created_at, updated_at, deleted_at
    ) VALUES (?, ?, 'active', ?, 0, '#657df0', ?, NULL, 'parallel', 0, 0, 1, 1, 1, 1, 0, 0, ?, ?, NULL)
  `)
  const boardIds = []
  for (let b = 0; b < boardCount; b += 1) {
    const boardId = `perfboard_${runId}_${b}`
    // 打开全部状态过滤（含 staged / done），保证灌入的卡片都可见。
    insertBoard.run(boardId, projectId, `看板 ${b + 1}`, b, nowIso, nowIso)
    boardIds.push(boardId)
  }

  const insertCard = db.prepare(`
    INSERT INTO cards (
      id, board_id, parent_id, title, title_auto_generated, content, kind, card_type, content_mode,
      execution_status, lifecycle_status, status, flagged, due_at, sort,
      focus_minutes, pomodoro_count, created_at, updated_at, deleted_at
    ) VALUES (?, ?, NULL, ?, 0, '', 'task', 'task', 'standard', ?, 'normal', ?, ?, ?, ?, 0, 0, ?, ?, NULL)
  `)

  const total = args.cards
  const base = Math.floor(total / boardCount)
  const remainder = total % boardCount
  const nowMs = Date.now()
  const spanMs = args.days * 24 * 60 * 60 * 1000

  // 状态分布：约 70% 进行中、20% 将来某时、10% 已完成。
  const pickStatus = () => {
    const r = Math.random()
    if (r < 0.7) return 'in_progress'
    if (r < 0.9) return 'staged'
    return 'done'
  }
  const randomDueIso = () => new Date(nowMs + (Math.random() * 2 * spanMs - spanMs)).toISOString()

  db.exec('BEGIN IMMEDIATE')
  try {
    let written = 0
    for (let b = 0; b < boardCount; b += 1) {
      const boardId = boardIds[b]
      const count = base + (b < remainder ? 1 : 0)
      for (let i = 0; i < count; i += 1) {
        const status = pickStatus()
        const flagged = Math.random() < 0.05 ? 1 : 0
        insertCard.run(
          `perfcard_${runId}_${written}`,
          boardId,
          `卡片 ${written + 1}`,
          status, // execution_status（staged/in_progress/done 与 status 一致）
          status,
          flagged,
          randomDueIso(),
          i, // sort：看板内递增
          nowIso,
          nowIso
        )
        written += 1
      }
      if ((b + 1) % 5 === 0 || b === boardCount - 1) {
        console.log(`  已写入 ${written}/${total} 张卡片（${b + 1}/${boardCount} 个看板）`)
      }
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }

  const { count } = db.prepare('SELECT COUNT(*) AS count FROM cards').get()
  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1)
  console.log(`\n✔ 完成，用时 ${seconds}s`)
  console.log(`  文件：${dbPath}`)
  console.log(`  项目：${args.project}（${projectId}）`)
  console.log(`  看板：${boardCount} 个`)
  console.log(`  卡片：本次写入 ${total} 张，库内 cards 总计 ${count} 张`)
  console.log('\n下一步：在应用里“打开工作空间”，选择上面这个文件即可开始性能测试。')
} catch (error) {
  console.error('\n✖ 生成失败：', error)
  process.exitCode = 1
} finally {
  if (db.isOpen) db.close()
}
