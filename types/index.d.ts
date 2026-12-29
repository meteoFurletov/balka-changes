export type ChatState = 'needs_input' | 'working' | 'unread' | 'failed' | 'idle'
export type Stage = 'Plan' | 'Design' | 'Build' | 'Test' | 'Deploy' | 'Maintain'
export type Chat = {
  /** The stages this chat handled or is handling, in the loop's order. */
  stages: Stage[]
  id: string
  title: string
  state: ChatState
  at: number
}
export type Change = {
  key: string
  repo: string
  /** The project's folder, as in `work/my-project`. */
  folder: string
  id: string
  title: string
  stage: string
  /** How many of the six stages are behind the change. */
  behind: number
  isFinished: boolean
  chats: Chat[]
}
/** The folders the person opened (true) or closed (false); the rest keep the default. */
export type Folds = Record<string, boolean>
export type Board = { changes: Change[]; at: number; problem: string }

declare module 'claude-code' {
  interface PluginState {
    'balka-changes': {
      board: Shaped<Board>
      folds: Shaped<Folds>
    }
  }
}
