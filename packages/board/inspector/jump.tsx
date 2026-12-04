import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@ui-sdk/react/command'
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from '@ui-sdk/react/dialog'
import { Hash } from 'lucide-react'
import { useEffect, useState } from 'react'
import { navigate } from './nav.tsx'
import { find, places } from './places.ts'

// Going somewhere by its name. Cmd+K or Cmd+P, Ctrl off a Mac, puts a field over the page: what's
// typed finds a channel or one of the board's views, the arrows pick one, and Enter goes there.

/** Whether a key press is with the platform's own modifier: Cmd on a Mac, Ctrl anywhere else. */
const mod = (event: KeyboardEvent) => (/Mac|iPhone|iPad/.test(navigator.platform) ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)

/** The keys that open it, as this platform writes them: for a button that opens it too. */
export const JUMP_KEYS = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl+K'

/** Whether the field is over the page, and the way to put it there: its keys work from wherever the caret is. */
export function useJump(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const jump = (event: KeyboardEvent) => {
      if (!mod(event) || event.shiftKey || event.altKey || !['k', 'p'].includes(event.key.toLowerCase())) return
      event.preventDefault()
      event.stopPropagation()
      setOpen((now) => !now)
    }
    addEventListener('keydown', jump, true)
    return () => removeEventListener('keydown', jump, true)
  }, [])
  return [open, setOpen]
}

/** The field over the page, while it's open: made anew each time, so it opens with nothing typed. */
export function Jump({ channels, open, onOpenChange }: { channels: readonly string[]; open: boolean; onOpenChange: (open: boolean) => void }) {
  return open ? <Field channels={channels} onOpenChange={onOpenChange} /> : null
}

/** The field, and under it the places that answer what's typed. */
function Field({ channels, onOpenChange }: { channels: readonly string[]; onOpenChange: (open: boolean) => void }) {
  const [typed, setTyped] = useState('')
  const all = places(channels)
  const found = find(all, typed)
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogBackdrop className="jump-backdrop" />
      <DialogContent
        className="jump popup"
        aria-label="go to"
        // Escape shuts it at once, whatever is typed: the field's own Escape would only clear it first.
        onKeyDownCapture={(event) => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          onOpenChange(false)
        }}
      >
        <DialogTitle hidden>go to a channel</DialogTitle>
        <Command
          filter={false}
          loop
          query={typed}
          onQueryChange={setTyped}
          onAction={(value) => {
            const place = all.find((one) => one.key === value)
            if (!place) return
            onOpenChange(false)
            navigate(place.to)
          }}
        >
          <CommandInput className="jump-field" aria-label="go to a channel" placeholder="go to a channel…" spellCheck={false} />
          <CommandList className="jump-list">
            {found.map((place) => (
              <CommandItem key={place.key} className="item" value={place.key} label={place.name}>
                {place.kind === 'channel' ? <Hash size={13} strokeWidth={1.75} aria-hidden /> : <span className="jump-view" aria-hidden />}
                <span className="name">{place.name}</span>
              </CommandItem>
            ))}
          </CommandList>
          <CommandEmpty className="empty-item">nothing by that name</CommandEmpty>
        </Command>
        <i className="dots" aria-hidden />
      </DialogContent>
    </Dialog>
  )
}
