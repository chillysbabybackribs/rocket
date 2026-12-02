import { useRef } from 'react'
import { AddMenu } from './AddMenu.tsx'
import { addDraftFiles, useDraft } from '../drafts.ts'
import { Folder } from 'lucide-react'
import { chooseFolder, cwdOf, paneAt, useApp } from '../store.ts'
import { usePane, usePaneChatId } from '../pane.ts'
import { PhoneButton } from './PhoneSetup.tsx'
import { folderParts } from '../folder-path.ts'

/**
 * The slim row at the top of every chat pane (docs/mockups/chat-header, A): remote control and the
 * working folder, moved up from the composer's toolbar so it keeps its room for the message's own
 * controls. It is as tall as the side panel's tab strip, so its hairline meets the browser's.
 */
export function ChatHeader() {
  const pane = usePane()
  const chatId = usePaneChatId()
  const paneKey = useApp(state => paneAt(state, pane).key)
  const draftKey = chatId ?? `new:${paneKey}`
  const draft = useDraft(draftKey)
  const title = useApp(state => state.chats.find(chat => chat.id === chatId)?.title ?? 'the new chat')
  const picker = useRef<HTMLInputElement>(null)
  const cwd = useApp((state) => cwdOf(state, pane))
  const { parent, name } = folderParts(cwd, window.rocket.homeDir)
  return (
    <header className="chat-head">
      <PhoneButton />
      <span className="chat-head-sep" aria-hidden />
      <button type="button" className="composer-folder" title={`Working folder: ${cwd}. Click to change.`} onClick={() => void chooseFolder(pane)}>
        <Folder size={16} strokeWidth={1.75} />
        <span className="composer-folder-path">
          {parent && <span className="composer-folder-parent">{parent}</span>}
          <span className="composer-folder-name">{name}</span>
        </span>
      </button>
      <span className="chat-head-add">
        <AddMenu draftKey={draftKey} title={title} disabled={draft.sending} onAttach={() => picker.current?.click()} />
      </span>
      <input ref={picker} type="file" className="image-file-input" multiple hidden onChange={event => {
        addDraftFiles(draftKey, Array.from(event.target.files ?? []))
        event.target.value = ''
      }} />
    </header>
  )
}
