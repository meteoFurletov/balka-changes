import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Board, Change, Chat, ChatState, Folds, Stage } from '../types'

const PANE = 'balka-changes'
const TITLE = 'Balka changes'
const REFRESH_MS = 20_000
const FOLLOW_MS = 4_000
const STAGES: Stage[] = ['Plan', 'Design', 'Build', 'Test', 'Deploy', 'Maintain']

const board = atom(
  { plugin: 'balka-changes', key: 'board' } as const,
  { changes: [], at: 0, problem: '' } as Board,
  { shape: 'board-3' },
)
const folds = atom({ plugin: 'balka-changes', key: 'folds' } as const, {} as Folds, {
  shape: 'folds-1',
})

// The arrow line of meteofurletov.com's hero: its shapes and its palette.
const SAFFRON = '#E0A23B' // an open folder, and what waits for the person
const TERRACOTTA = '#CC5E3C' // the stage under way
const OLIVE = '#8E9455' // the stages done
const PETROL = '#7E97A0' // a closed folder
const FAINT = '#5F727A' // the stages ahead
const DIAMOND = 'M16 2 L30 16 L16 30 L2 16 Z M16 9 L23 16 L16 23 L9 16 Z'
const drawing = (width: number, height: number, scale: number, color: string, path: string) => ({
  source:
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" ` +
    `width="${width * scale}" height="${height * scale}" fill="none" stroke="${color}" ` +
    `stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`,
  width: width * scale,
  height: height * scale,
})
const folderMark = (isOpen: boolean, color: string) =>
  drawing(76, 32, 0.75, color, `${DIAMOND} ${
    isOpen ? 'M47 5 L58 15 L69 5 M47 17 L58 27 L69 17' : 'M46 6 L56 16 L46 26 M62 6 L72 16 L62 26'
  }`)
const arrowHead = (color: string) => drawing(28, 32, 0.75, color, 'M0 16 H25 M4 3 L25 16 L4 29')
const chevrons = (isOpen: boolean, color: string) =>
  drawing(32, 32, 0.5, color, isOpen
    ? 'M5 5 L16 15 L27 5 M5 17 L16 27 L27 17'
    : 'M5 5 L15 16 L5 27 M17 5 L27 16 L17 27')

type Point = 'done' | 'now' | 'next'
const POINT_GLYPH: Record<Point, string> = { done: '◆', now: '◈', next: '◇' }

/** A stage's diamond, with its ends of the line on both sides, so that the line
 * meets it. An end with no color is not drawn. */
function pointDrawing(point: Point, color: string, before?: string, after?: string) {
  const reach = point === 'now' ? 2 : 8
  const small = `<path d="M16 8 L24 16 L16 24 L8 16 Z" stroke="${color}"`
  const shape = {
    done: `${small} fill="${color}"/>`,
    now:
      `<path d="M16 2 L30 16 L16 30 L2 16 Z" stroke="${color}"/>` +
      `<path d="M16 10 L22 16 L16 22 L10 16 Z" stroke="${color}" fill="${color}"/>`,
    next: `${small}/>`,
  }[point]
  const left = before ? `<path d="M0 16 H${reach}" stroke="${before}"/>` : ''
  const right = after ? `<path d="M${32 - reach} 16 H32" stroke="${after}"/>` : ''
  return {
    source:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="22" height="22" ' +
      `fill="none" stroke-width="2.9" stroke-linejoin="round">${left}${right}${shape}</svg>`,
    width: 22,
    height: 22,
  }
}

type RawChat = {
  stages: Stage[]
  id: string
  title: string
  at: number
  asksUser: boolean
}
type RawChange = Omit<Change, 'chats'> & { chats: RawChat[] }

const RANK: Record<ChatState, number> = { needs_input: 0, failed: 1, working: 2, unread: 3, idle: 4 }
/** The state the app's sidebar shows for each chat, or null when it can't say. */
async function sidebarStates($: EngineInterface): Promise<Map<string, ChatState> | null> {
  try {
    const answer = await $.mcp.call('ccd_session_mgmt', 'list_sessions', { limit: 200 })
    if (answer.isError) return null
    const text = answer.content.map(block => ('text' in block ? String(block.text) : '')).join('')
    const rows = JSON.parse(text) as { sessionId: string; state?: ChatState }[]
    return new Map(rows.map(row => [row.sessionId, row.state ?? 'idle']))
  } catch {
    return null
  }
}

async function refresh($: EngineInterface): Promise<void> {
  try {
    const env = await $.process.hookEnv()
    const ran = await $.process.run(
      ['python3', `${$.plugin.root}/scripts/collect.py`, env.CLAUDE_PLUGIN_DATA ?? ''],
      { timeoutMs: 60_000 },
    )
    if (ran.exitCode !== 0) throw new Error(ran.stderr.trim().split('\n').pop() || 'no answer')
    const raw = JSON.parse(ran.stdout) as { changes: RawChange[] }
    const states = await sidebarStates($)
    const now = await $.clock.now()
    const changes = raw.changes.map(change => ({
      ...change,
      chats: change.chats
        .map(({ asksUser, ...chat }): Chat => {
          const state = states ? (states.get(chat.id) ?? 'idle') : asksUser ? 'needs_input' : 'idle'
          return { ...chat, state }
        })
        .sort((a, b) => RANK[a.state] - RANK[b.state] || b.at - a.at),
    }))
    const problem = states ? '' : "Couldn't read the sidebar's marks, so who needs you is a guess."
    await update($, board, () => ({ changes, at: now, problem }))
  } catch (error) {
    const problem = `Couldn't refresh: ${error instanceof Error ? error.message : String(error)}`
    await update($, board, held => ({ ...held, problem }))
  }
}

/** The chat behind a stage's diamond: of those that handled the stage, the one with
 * the fewest others, then the first in the chats' order. Test runs inside
 * Build, so without a chat of its own it has Build's. */
function chatOf(change: Change, stage: Stage): Chat | undefined {
  const [own] = change.chats
    .filter(chat => chat.stages.includes(stage))
    .sort((a, b) => a.stages.length - b.stages.length)
  return own ?? (stage === 'Test' ? chatOf(change, 'Build') : undefined)
}

/** Brings in what the person opened and closed in any chat. A press that lands
 * meanwhile is newer than what was read here, so it stays. */
async function followFolds($: EngineInterface): Promise<void> {
  const before = JSON.stringify(await read($, folds))
  const shared = ((await $.store.get('folds')) ?? {}) as Folds
  if (JSON.stringify(shared) === before) return
  await update($, folds, held => (JSON.stringify(held) === before ? shared : held))
}

async function isUp($: EngineInterface): Promise<boolean> {
  return (await $.ui.panes()).some(pane => pane.id === PANE)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'balka', description: 'Show your Balka changes across all chats' })

    // The panel is open or closed in every chat at once, so that it is still
    // there after a jump: each chat follows the one shared value.
    let refreshedAt = 0
    const follow = async () => {
      const isWanted = (await $.store.get('isOpen')) !== false
      const isOpen = await isUp($)
      if (isWanted && !isOpen) await $.ui.open({ id: PANE, title: TITLE })
      if (!isWanted && isOpen) await $.ui.close({ id: PANE })
      if (isWanted) await followFolds($)
      const now = await $.clock.now()
      if (isWanted && now - refreshedAt >= REFRESH_MS) {
        refreshedAt = now
        await refresh($)
      }
    }
    const tick = () =>
      void follow().catch(error => $.ui.log(`balka-changes: ${String(error)}`, { to: 'debug' }))
    tick()
    $.clock.every(FOLLOW_MS, tick)

    return started
  })

  on('command.run', { command: 'balka' }, async $ => {
    await $.store.set('isOpen', true)
    await $.ui.open({ id: PANE, title: TITLE })
    await refresh($)

    return { text: 'Balka changes panel opened.' }
  })

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && e.origin.kind === 'person') await $.store.set('isOpen', false)

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    // The surfaces that draw no Svg get a plain glyph in its place.
    const Svg = e.surface === 'desktop' || e.surface === 'mobile' ? $.ui.resolve(e).Svg : undefined
    const { changes, at, problem } = await read($, board)
    const held = await read($, folds)

    const toggle = async (key: string, isOpen: boolean) => {
      // Another chat may have saved its own since this one last looked.
      const shared = ((await $.store.get('folds')) ?? {}) as Folds
      const next = { ...shared, [key]: !isOpen }
      await $.store.set('folds', next)
      await update($, folds, () => next)
    }
    const waits = (change: Change) => change.chats.some(chat => chat.state === 'needs_input')

    // The order never depends on the chats, so nothing moves when the person opens
    // one: folders go by name, and changes by number, which is from old to new.
    const folders = [...new Set(changes.map(change => change.folder))]
      .map(name => {
        const list = changes
          .filter(change => change.folder === name)
          .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))
        return {
          name,
          active: list.filter(change => !change.isFinished),
          finished: list.filter(change => change.isFinished),
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))

    const openChat = (chat: Chat) => () =>
      $.process.run(['open', `claude://claude.ai/epitaxy/${chat.id}`])

    // Six diamonds on one line. The diamond and its name both open the stage's chat.
    const track = (change: Change) => (
      <Box>
        {STAGES.map((stage, index) => {
          const chat = chatOf(change, stage)
          const isDone = index < change.behind
          const isNow = index === change.behind && !change.isFinished
          const isWaiting = chat?.state === 'needs_input'
          const now = isWaiting ? SAFFRON : TERRACOTTA
          const point: Point = isDone ? 'done' : isNow ? 'now' : 'next'
          const color = { done: OLIVE, now, next: FAINT }[point]
          const before = index === 0 ? undefined : index <= change.behind ? OLIVE : FAINT
          const after =
            index === STAGES.length - 1 ? undefined : index < change.behind ? OLIVE : FAINT
          const dot = Svg ? (
            <Svg {...pointDrawing(point, color, before, after)} alt={`${stage}: ${point}`} />
          ) : (
            <Text color={color}>{POINT_GLYPH[point]}</Text>
          )
          const name = (
            <Text
              size="caption"
              color={isWaiting ? SAFFRON : isNow ? now : undefined}
              weight={isNow ? 'semibold' : 'regular'}
              dimColor={!isNow && !chat}
            >
              {stage}
            </Text>
          )
          const line = (ink?: string) => <Box flexGrow={1} height={0.1} backgroundColor={ink} />
          const button = (part: string, child: typeof dot) =>
            chat ? (
              <Button
                key={`${part}:${change.key}:${stage}`}
                label={`${stage}: open ${chat.title}`}
                plain
                onPress={openChat(chat)}
              >
                {child}
              </Button>
            ) : (
              child
            )
          return (
            <Box flexDirection="column" flexGrow={1} width="16%">
              <Box alignItems="center">
                {line(before)}
                {button('dot', dot)}
                {line(after)}
              </Box>
              <Box justifyContent="center">{button('name', name)}</Box>
            </Box>
          )
        })}
      </Box>
    )

    const needsYou = (list: Change[]) => {
      const waiting = list.filter(waits).length
      return (
        waiting > 0 && (
          <Text size="caption" color={SAFFRON}>
            {waiting} {waiting === 1 ? 'needs' : 'need'} you
          </Text>
        )
      )
    }

    const changeCard = (change: Change) => (
      <Box key={change.key} flexDirection="column" gap="xs">
        <Text size="heading" weight="semibold">
          {change.repo} · {change.id.replace(/^(\d{3})-.*/, '$1')}
        </Text>
        <Text dimColor maxLines={2}>
          {change.title || 'The intent is not written yet'}
        </Text>
        {track(change)}
      </Box>
    )

    const folderCard = ({ name, active, finished }: (typeof folders)[number]) => {
      const isOpen = held[name] ?? active.length > 0
      const color = isOpen ? SAFFRON : PETROL
      const finishedKey = `${name}#finished`
      const isFinishedOpen = held[finishedKey] ?? active.length === 0
      return (
        <Box key={`in:${name}`} flexDirection="column" gap="md">
          <Box gap="sm" alignItems="center">
            <Button key={`folder:${name}`} label={name} plain onPress={() => toggle(name, isOpen)}>
              <Box gap="sm" alignItems="center">
                {Svg ? (
                  <Svg {...folderMark(isOpen, color)} alt={isOpen ? 'open' : 'closed'} />
                ) : (
                  <Text color={color}>{isOpen ? '◈ ▾' : '◈ ▸'}</Text>
                )}
                <Text weight="semibold">{name}</Text>
              </Box>
            </Button>
            <Box flexGrow={1} alignItems="center">
              <Box flexGrow={1} height={0.1} backgroundColor={color} />
              {Svg && <Svg {...arrowHead(color)} alt="arrow" />}
            </Box>
            {needsYou([...active, ...finished])}
            <Text size="caption" dimColor>
              {active.length + finished.length}
            </Text>
          </Box>
          {isOpen && (
            <Box flexDirection="column" gap="lg" paddingLeft={2}>
              {active.map(changeCard)}
              {finished.length > 0 && (
                <Button
                  key={`finished:${name}`}
                  label={`Finished · ${finished.length}`}
                  plain
                  onPress={() => toggle(finishedKey, isFinishedOpen)}
                >
                  <Box gap="sm" alignItems="center">
                    {Svg ? (
                      <Svg {...chevrons(isFinishedOpen, PETROL)} alt={isFinishedOpen ? 'open' : 'closed'} />
                    ) : (
                      <Text dimColor>{isFinishedOpen ? '▾' : '▸'}</Text>
                    )}
                    <Text dimColor>Finished · {finished.length}</Text>
                    {needsYou(finished)}
                  </Box>
                </Button>
              )}
              {isFinishedOpen && finished.map(changeCard)}
            </Box>
          )}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap="lg">
        {problem !== '' && <Text color="warning">{problem}</Text>}
        {changes.length === 0 && problem === '' && (
          <Text dimColor>{at === 0 ? 'Reading your chats…' : 'No open chat works on a Balka change.'}</Text>
        )}
        {folders.map(folderCard)}
      </Box>
    )
  })
}
