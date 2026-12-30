import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'balka-changes',
  component: 'Pane',
  requestId: 'balka-changes',
  surface: 'desktop',
  props: {
    title: 'Balka changes',
    isFocused: false,
    bodyColumns: 50,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const chat = (id: string, title: string, stages: string[]) => ({
  stages, id, title, at: 1_000, asksUser: false,
})
const change = (
  folder: string, id: string, stage: string, behind: number, isFinished: boolean, chats: unknown[],
) => ({
  key: `${folder}/${id}`, repo: 'repo', folder, id, title: `Title ${id}`, stage, behind, isFinished, chats,
})
const COLLECTED = {
  changes: [
    change('x/repo', '001-a', 'Design', 1, false, [chat('one', 'Design A', ['Design'])]),
    change('x/repo', '002-b', 'Build', 2, false, [chat('two', 'Build B', ['Plan', 'Design', 'Build'])]),
    change('x/repo', '003-c', 'Delivered', 5, true, [chat('three', 'Deploy C', ['Deploy'])]),
    change('old', '004-d', 'Delivered', 5, true, [chat('four', 'Deploy D', ['Deploy'])]),
  ],
}

/** Answers what the panel asks of the engine; `world` is what a test may change. */
function setUp(on: On, collected: { changes: unknown[] }, states: { sessionId: string; state: string }[]) {
  const world = { collected, states, ran: [] as (readonly string[])[], saved: {} as Record<string, unknown> }
  on('store.get', (_, e) => ({ value: world.saved[e.key] }))
  on('store.set', (_, e) => {
    world.saved[e.key] = e.value
    return { value: undefined }
  })
  mock.clock(on)
  on('command.register', () => ({ value: { command: 'balka' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.close', () => ({ value: undefined }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: '/data' } }))
  on('process.run', (_, e) => {
    world.ran.push(e.argv)
    return { value: { exitCode: 0, stdout: JSON.stringify(world.collected), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('mcp.call', () => ({
    value: {
      isError: false,
      content: [{ type: 'text', text: JSON.stringify(world.states) }],
    },
  }))

  return world
}
const BALKA = {
  command: 'balka',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 120 },
} as const

test('groups the changes into folders, folds them, and opens the chat of a stage', async ($, on) => {
  const { ran, saved } = setUp(on, COLLECTED, [{ sessionId: 'one', state: 'needs_input' }])

  await $.command.run(BALKA)
  const ui = await $.ui.mount(PANE)

  const has = async (text: RegExp) => Boolean(await ui.find({ type: 'Text', text }))

  // A folder with work under way is open; one with finished changes alone is not.
  expect(await has(/^x\/repo$/)).toBe(true)
  expect(await has(/^1 needs you$/)).toBe(true)
  expect(await has(/^repo · 001$/)).toBe(true)
  expect(await has(/Title 003-c/)).toBe(false)
  expect(await has(/Title 004-d/)).toBe(false)
  // The chats are behind the dots alone: no row of their own.
  expect(await has(/Build B/)).toBe(false)

  // Every stage of B has the one chat, Test through Build; Deploy has none yet.
  for (const stage of ['Plan', 'Design', 'Build', 'Test']) {
    await ui.press({ key: `dot:x/repo/002-b:${stage}` })
    expect(ran.at(-1)).toEqual(['open', 'claude://claude.ai/epitaxy/two'])
  }
  expect(await ui.find({ type: 'Button', key: 'dot:x/repo/002-b:Deploy' })).toBeFalsy()
  await ui.press({ key: 'name:x/repo/001-a:Design' })
  expect(ran.at(-1)).toEqual(['open', 'claude://claude.ai/epitaxy/one'])

  await ui.press({ key: 'finished:x/repo' })
  expect(await has(/Title 003-c/)).toBe(true)
  await ui.press({ key: 'folder:old' })
  expect(await has(/Title 004-d/)).toBe(true)
  await ui.press({ key: 'folder:x/repo' })
  expect(await has(/Title 001-a/)).toBe(false)
  // Every surface draws, those without Svg too.
  for (const surface of ['terminal', 'vscode', 'mobile'] as const) {
    const other = await $.ui.mount({ ...PANE, surface })
    expect(await other.find({ type: 'Button', key: 'folder:old' })).toBeTruthy()
    await other.unmount()
  }
  // Kept for the other chats.
  expect(saved.folds).toEqual({ 'x/repo#finished': true, old: true, 'x/repo': false })
  await ui.unmount()
})

test('keeps the order from old to new, whatever the chats do', async ($, on) => {
  const at = (when: number, one: ReturnType<typeof chat>) => ({ ...one, at: when })
  const world = setUp(on, {
    changes: [
      change('b', 'DUA-1000', 'Design', 1, false, [at(9_000, chat('one', 'One', ['Design']))]),
      change('b', 'DUA-999', 'Design', 1, false, [at(1_000, chat('two', 'Two', ['Design']))]),
      change('a', '002-b', 'Design', 1, false, [at(2_000, chat('three', 'Three', ['Design']))]),
      change('a', '001-a', 'Design', 1, false, [at(1_000, chat('four', 'Four', ['Design']))]),
    ],
  }, [])
  const ORDER = ['Title 001-a', 'Title 002-b', 'Title DUA-999', 'Title DUA-1000']
  await $.command.run(BALKA)
  const ui = await $.ui.mount(PANE)
  const titles = async () =>
    (await ui.findAll({ type: 'Text', text: /^Title / })).map(found => found.text)
  expect(await titles()).toEqual(ORDER)

  // A chat is used, and another one starts to wait.
  world.collected = { changes: [...world.collected.changes].reverse() }
  world.states = [{ sessionId: 'one', state: 'needs_input' }]
  await $.command.run(BALKA)
  expect(await titles()).toEqual(ORDER)
  await ui.unmount()
})

test('the Finished line hides every finished change, and keeps what other chats saved', async ($, on) => {
  const world = setUp(on, COLLECTED, [{ sessionId: 'three', state: 'needs_input' }])
  await $.command.run(BALKA)
  const ui = await $.ui.mount(PANE)
  const has = async (text: RegExp) => Boolean(await ui.find({ type: 'Text', text }))

  // C is finished and its chat waits: it stays under the line, which says so.
  expect(await has(/Title 003-c/)).toBe(false)
  expect((await ui.findAll({ type: 'Text', text: /^1 needs you$/ })).length).toBe(2)
  await ui.press({ key: 'finished:x/repo' })
  expect(await has(/Title 003-c/)).toBe(true)

  // Another chat opens a folder before this one has looked again.
  world.saved.folds = { ...(world.saved.folds as object), old: true }
  await ui.press({ key: 'finished:x/repo' })
  expect(await has(/Title 003-c/)).toBe(false)
  expect(world.saved.folds).toEqual({ 'x/repo#finished': false, old: true })
  await ui.unmount()
})
