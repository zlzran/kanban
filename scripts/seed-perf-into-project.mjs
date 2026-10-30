// 向【既有】YishanKanban 工作空间的指定项目注入大量性能测试卡片。
// 与 seed-perf-cards.mjs 的区别：不新建工作空间、不新建项目，而是复用已存在的项目
// （按标题或 id 定位），在其下新建专用看板并灌入卡片，绝不触碰项目内既有看板/卡片。
//
// ⚠️ 运行前必须【完全退出 YishanKanban】（所有 dev / Electron 实例）。
//    否则渲染层的自动保存会做全量快照，把不在内存 state 里的卡片全部删除——
//    本次写入会被清掉，还可能触发 SQLITE_BUSY 锁冲突。
//
// 用法：
//   node scripts/seed-perf-into-project.mjs --db "<workspace>/data.sqlite" --project "性能测试" [选项]
//
// 选项：
//   --db <path>          目标 data.sqlite 文件路径（必填）。
//   --project <title>    按标题定位既有项目（与 --project-id 二选一）。
//   --project-id <id>    按 id 定位既有项目。
//   --cards <n>          注入卡片总数，默认 100000。
//   --boards <n>         新建看板数量，卡片尽量均分，默认 10。
//   --days <n>           到期时间随机范围：now ± n 天，默认 365。
//   --board-prefix <s>   新建看板标题前缀，默认“性能测试看板”。
//
// 清理（测试结束后，删除本脚本注入的所有数据）：
//   node scripts/seed-perf-into-project.mjs --db "<...>/data.sqlite" --project "性能测试" --cleanup
//
// 安全：单事务写入，任何失败自动回滚；只操作 id 以 perfboard_/perfcard_ 开头的行。

import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'

function parseArgs(argv) {
  const args = {
    db: null, project: null, projectId: null,
    cards: 100000, boards: 10, days: 365,
    boardPrefix: '性能测试看板', cleanup: false
  }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    switch (token) {
      case '--db': args.db = argv[++i]; break
      case '--project': args.project = argv[++i]; break
      case '--project-id': args.projectId = argv[++i]; break
      case '--cards': args.cards = Number(argv[++i]); break
      case '--boards': args.boards = Number(argv[++i]); break
      case '--days': args.days = Number(argv[++i]); break
      case '--board-prefix': args.boardPrefix = argv[++i]; break
      case '--cleanup': args.cleanup = true; break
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
if (!args.db) fail('必须通过 --db 指定目标 data.sqlite 文件路径。')
if (!existsSync(args.db)) fail(`文件不存在：${args.db}`)
if (!args.project && !args.projectId) fail('必须通过 --project 或 --project-id 指定既有项目。')
if (!args.cleanup) {
  if (!Number.isInteger(args.cards) || args.cards <= 0) fail('--cards 必须是正整数。')
  if (!Number.isInteger(args.boards) || args.boards <= 0) fail('--boards 必须是正整数。')
  if (!Number.isFinite(args.days) || args.days <= 0) fail('--days 必须是正数。')
}

const db = new DatabaseSync(args.db)
const startedAt = Date.now()

function main() {
try {
  // ---- 定位既有项目（不新建，避免产生同名重复项目）----
  let project
  if (args.projectId) {
    project = db.prepare('SELECT id, title FROM projects WHERE id = ? AND deleted_at IS NULL').get(args.projectId)
  } else {
    const matches = db.prepare('SELECT id, title FROM projects WHERE title = ? AND deleted_at IS NULL').all(args.project)
    if (matches.length > 1) fail(`标题为“${args.project}”的项目有多个，请改用 --project-id 指定：\n` + matches.map((m) => `  ${m.id}`).join('\n'))
    project = matches[0]
  }
  if (!project) fail(`未找到既有项目（${args.projectId ? `id=${args.projectId}` : `title=${args.project}`}）。本脚本只复用既有项目，不会新建。`)
  const projectId = project.id
  console.log(`目标项目：${project.title}（${projectId}）`)

  // ---- 清理模式：删除本脚本此前注入的 perf 看板与卡片 ----
  if (args.cleanup) {
    const before = db.prepare('SELECT COUNT(*) c FROM cards WHERE id LIKE \'perfcard_%\'').get().c
    const beforeBoards = db.prepare('SELECT COUNT(*) c FROM boards WHERE id LIKE \'perfboard_%\'').get().c
    db.exec('BEGIN IMMEDIATE')
    try {
      // 先删卡片（外键 ON DELETE CASCADE 也会随看板删除，这里显式删更直观）
      db.prepare('DELETE FROM cards WHERE id LIKE \'perfcard_%\' AND board_id IN (SELECT id FROM boards WHERE project_id = ?)').run(projectId)
      db.prepare('DELETE FROM boards WHERE id LIKE \'perfboard_%\' AND project_id = ?').run(projectId)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    console.log(`\n✔ 清理完成：删除 ${before} 张 perfcard 卡片、${beforeBoards} 个 perfboard 看板。`)
    return
  }

  // ---- 计算新看板起始 sort（排在项目现有看板之后）----
  const { maxSort } = db.prepare('SELECT COALESCE(MAX(sort), 0) AS maxSort FROM boards WHERE project_id = ?').get(projectId)
  const nowIso = new Date().toISOString()
  const runId = startedAt.toString(36)

  const insertBoard = db.prepare(`
    INSERT INTO boards (
      id, project_id, status, title, title_auto_generated, color, sort, height, execution_mode,
      focus_minutes, pomodoro_count,
      filter_pending, filter_staged, filter_in_progress, filter_done, filter_abandoned, filter_deleted,
      record_version, created_at, updated_at, deleted_at
    ) VALUES (?, ?, 'active', ?, 0, '#657df0', ?, NULL, 'parallel', 0, 0, 1, 1, 1, 1, 0, 0, 1, ?, ?, NULL)
  `)

  const insertCard = db.prepare(`
    INSERT INTO cards (
      id, board_id, parent_id, title, title_auto_generated, content, kind, card_type, content_mode,
      execution_status, lifecycle_status, status, flagged, due_at, sort,
      focus_minutes, pomodoro_count, record_version, created_at, updated_at, deleted_at
    ) VALUES (?, ?, NULL, ?, 0, '', 'task', 'task', 'standard', ?, 'normal', ?, ?, ?, ?, 0, 0, 1, ?, ?, NULL)
  `)

  const boardCount = args.boards
  const total = args.cards
  const base = Math.floor(total / boardCount)
  const remainder = total % boardCount
  const nowMs = Date.now()
  const spanMs = args.days * 24 * 60 * 60 * 1000

  // 状态分布：约 70% 进行中、20% 将来某时（staged）、10% 已完成。
  const pickStatus = () => {
    const r = Math.random()
    if (r < 0.7) return 'in_progress'
    if (r < 0.9) return 'staged'
    return 'done'
  }
  const randomDueIso = () => new Date(nowMs + (Math.random() * 2 * spanMs - spanMs)).toISOString()

  db.exec('BEGIN IMMEDIATE')
  try {
    const boardIds = []
    for (let b = 0; b < boardCount; b += 1) {
      const boardId = `perfboard_${runId}_${b}`
      // 打开全部状态过滤（含 staged / done），保证灌入的卡片都可见。
      insertBoard.run(boardId, projectId, `${args.boardPrefix} ${b + 1}`, maxSort + b + 1, nowIso, nowIso)
      boardIds.push(boardId)
    }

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
          status, // execution_status
          status, // status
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
    try { db.exec('ROLLBACK') } catch { /* ignore */ }
    throw error
  }

  const projCards = db.prepare('SELECT COUNT(*) c FROM cards WHERE board_id IN (SELECT id FROM boards WHERE project_id = ?)').get(projectId).c
  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1)
  console.log(`\n✔ 完成，用时 ${seconds}s`)
  console.log(`  文件：${args.db}`)
  console.log(`  项目：${project.title}（${projectId}）`)
  console.log(`  本次新建看板：${boardCount} 个（${args.boardPrefix} 1..${boardCount}）`)
  console.log(`  本次写入卡片：${total} 张；该项目现有卡片总计 ${projCards} 张`)
  console.log('\n下一步：重新打开 YishanKanban（dev 则重跑 npm run dev），进入“性能测试”项目即可开始测试。')
  console.log(`测试结束清理：node scripts/seed-perf-into-project.mjs --db "${args.db}" --project-id ${projectId} --cleanup`)
} catch (error) {
  const msg = String(error && error.message ? error.message : error)
  if (/busy|locked/i.test(msg)) {
    console.error('\n✖ 数据库被占用（SQLITE_BUSY / locked）——YishanKanban 很可能仍在运行。')
    console.error('  请【完全退出所有 YishanKanban 实例】后重试；否则写入会被自动保存清掉。')
  } else {
    console.error('\n✖ 写入失败（已回滚，未改动既有数据）：', error)
  }
  process.exitCode = 1
} finally {
  if (db.isOpen) db.close()
}
}

main()
