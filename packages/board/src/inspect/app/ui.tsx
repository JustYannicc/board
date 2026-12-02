import { Autocomplete, AutocompleteContent, AutocompleteEmpty, AutocompleteInput, AutocompleteItem, AutocompleteList } from '@ui-sdk/react/autocomplete'
import { MenuContent, MenuContextTrigger, MenuItem as MenuItemPart, Menu as MenuRoot, MenuSeparator as MenuSeparatorPart, MenuTrigger } from '@ui-sdk/react/menu'
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@ui-sdk/react/popover'
import { X } from 'lucide-react'
import { useRef, useState, type ReactElement, type ReactNode } from 'react'
import { displayEmoji } from '../../contract/emoji.ts'
import type { Listed } from './store.ts'
import { EMOJI_TABLE } from '../../contract/emoji-table.ts'

// ui-sdk's popups, dressed like Just Chat: square, one hairline, and an
// offset dot shadow instead of a blur. A popup's content is its frame: the
// box you see, with the dots behind it.

const dots = <i className="dots" aria-hidden />

const FOCUSABLE = 'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'

export function Menu(props: { trigger: ReactNode; title: string; className?: string; onOpenChange?: (open: boolean) => void; children: ReactNode }) {
  return (
    <MenuRoot {...(props.onOpenChange ? { onOpenChange: props.onOpenChange } : {})}>
      <MenuTrigger className={props.className ?? 'tool'} aria-label={props.title} title={props.title}>
        {props.trigger}
      </MenuTrigger>
      <MenuContent className="popup" align="end" sideOffset={4}>
        <div className="menu">{props.children}</div>
        {dots}
      </MenuContent>
    </MenuRoot>
  )
}

/** Right-click anywhere in `children` but on text (which keeps the browser's menu) opens `menu`. */
export function ContextMenuArea(props: { menu: ReactNode; onOpenChange?: (open: boolean) => void; children: ReactElement }) {
  return (
    <MenuRoot {...(props.onOpenChange ? { onOpenChange: props.onOpenChange } : {})}>
      <MenuContextTrigger render={props.children} />
      <MenuContent className="popup">
        <div className="menu">{props.menu}</div>
        {dots}
      </MenuContent>
    </MenuRoot>
  )
}

/**
 * Whether (x, y) is on a character, not the blank space a block leaves beside a short line or under
 * its last one: the caret's nearest text node, and whether the point is inside one of its lines.
 */
function onText(x: number, y: number): boolean {
  const node = document.caretPositionFromPoint?.(x, y)?.offsetNode ?? document.caretRangeFromPoint?.(x, y)?.startContainer
  if (node?.nodeType !== Node.TEXT_NODE) return false
  const range = document.createRange()
  range.selectNodeContents(node)
  return [...range.getClientRects()].some((line) => x >= line.left && x <= line.right && y >= line.top && y <= line.bottom)
}

/** Whether a right-click there keeps the browser's menu: on text, a link, or an image. */
const keepsBrowserMenu = (event: React.MouseEvent) => !!(event.target as Element).closest('a, img, video') || onText(event.clientX, event.clientY)

/**
 * Stops a right-click on text, a link, or an image from reaching the custom menu: you get copy and
 * look-up. The space around them is the row's, where its menu opens, and where the cursor is the
 * default one, not text's.
 */
export const nativeMenu = {
  onContextMenuCapture: (event: React.MouseEvent) => {
    if (keepsBrowserMenu(event)) event.stopPropagation()
  },
  // Not while a button is down: a selection being dragged keeps its cursor.
  onMouseMove: (event: React.MouseEvent<HTMLElement>) => {
    if (event.buttons === 0) event.currentTarget.style.cursor = keepsBrowserMenu(event) ? '' : 'default'
  },
}

/** Keeps the browser's menu everywhere in something you type in. */
export const fieldMenu = { onContextMenuCapture: (event: React.MouseEvent) => event.stopPropagation() }

/**
 * `onSelect` runs for a click, Enter, and Space alike. Its result is dropped: a promise there would
 * hold the menu open until it settled, and these close as soon as they're chosen.
 */
export function MenuItem(props: { onClick: () => void; danger?: boolean; hint?: string; children: ReactNode }) {
  return (
    <MenuItemPart className={`item${props.danger ? ' danger' : ''}`} onSelect={() => void props.onClick()}>
      <span className="grow">{props.children}</span>
      {props.hint && <span className="hint">{props.hint}</span>}
    </MenuItemPart>
  )
}

export const MenuSeparator = () => <MenuSeparatorPart className="separator" />

export function MenuEmojiRow({ emojis, onPick }: { emojis: string[]; onPick: (name: string) => void }) {
  return (
    <div className="emoji-row">
      {emojis.map((name) => (
        <MenuItemPart key={name} className="item emoji" title={`:${name}:`} onSelect={() => void onPick(name)}>
          {displayEmoji(name)}
        </MenuItemPart>
      ))}
    </div>
  )
}

const ALL_EMOJI = Object.keys(EMOJI_TABLE)

/** Every reaction, in a popover anchored to its trigger. */
export function EmojiPicker(props: { trigger: ReactNode; onPick: (name: string) => void; onOpenChange?: (open: boolean) => void }) {
  const [open, setOpen] = useState(false)
  const change = (next: boolean) => {
    setOpen(next)
    props.onOpenChange?.(next)
  }
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger className="tool" aria-label="add a reaction" title="add a reaction">
        {props.trigger}
      </PopoverTrigger>
      <PopoverContent className="popup" align="end" sideOffset={4}>
        <div className="menu emoji-grid">
          {ALL_EMOJI.map((name) => (
            <button
              key={name}
              className="emoji"
              title={`:${name}:`}
              onClick={() => {
                props.onPick(name)
                change(false)
              }}
            >
              {displayEmoji(name)}
            </button>
          ))}
        </div>
        {dots}
      </PopoverContent>
    </Popover>
  )
}

/** A text field that suggests values but takes anything you type. */
export function Suggest(props: {
  value: string
  onChange: (value: string) => void
  items: string[]
  placeholder: string
  prefix?: string
  label?: (item: string) => ReactNode
  onEnter?: () => void
  className?: string
  autoFocus?: boolean
}) {
  const onEnter = props.onEnter
  // Suggestions open on a press or as you type, not on focus: a field that focuses itself as its
  // panel opens leaves the panel's Escape to the panel.
  const [open, setOpen] = useState(false)
  return (
    <Autocomplete
      value={props.value}
      onValueChange={props.onChange}
      open={open}
      onOpenChange={setOpen}
      // Enter with nothing highlighted takes what you typed, and only that: the form around it doesn't submit too.
      {...(onEnter
        ? {
            onSubmit: (_: string, details: { event?: Event }) => {
              details.event?.preventDefault()
              onEnter()
            },
          }
        : {})}
    >
      <label className={`suggest ${props.className ?? ''}`}>
        {props.prefix && <span className="prefix">{props.prefix}</span>}
        <AutocompleteInput placeholder={props.placeholder} autoFocus={props.autoFocus} spellCheck={false} onPointerDown={() => setOpen(true)} />
      </label>
      <AutocompleteContent className="popup" align="start" sideOffset={4}>
        <div className="menu list">
          <AutocompleteEmpty className="empty-item">nothing yet: type a new one</AutocompleteEmpty>
          <AutocompleteList>
            {props.items.map((item) => (
              <AutocompleteItem key={item} value={item} label={item} className="item">
                {props.label ? props.label(item) : item}
              </AutocompleteItem>
            ))}
          </AutocompleteList>
        </div>
        {dots}
      </AutocompleteContent>
    </Autocomplete>
  )
}

export type KnownLabels = Map<string, Set<string>>

/**
 * Labels as key=value rows: remove one, or add one with suggestions from the
 * labels already on the board.
 */
export function LabelEditor(props: {
  labels: Record<string, string>
  known: KnownLabels
  onSet: (key: string, value: string) => void
  onUnset: (key: string) => void
}) {
  const [key, setKey] = useState('')
  const [value, setValue] = useState('')
  const valueRef = useRef<HTMLDivElement>(null)
  const add = () => {
    const k = key.trim()
    if (!k) return
    props.onSet(k, value.trim())
    setKey('')
    setValue('')
  }
  // Labels under `board.` are the board's own: it writes them, and no one else can.
  const entries = Object.entries(props.labels).filter(([k]) => !k.startsWith('board.'))
  return (
    <div className="labels-editor">
      {entries.length === 0 ? (
        <p className="hint">no labels</p>
      ) : (
        <div className="label-rows">
          {entries.map(([k, v]) => (
            <div key={k} className="label-row">
              <span className="label-key">{k}</span>
              <span className="label-value">{v || '—'}</span>
              <button className="tool" title={`remove ${k}`} onClick={() => props.onUnset(k)}>
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="label-add">
        <Suggest
          value={key}
          onChange={setKey}
          items={[...props.known.keys()].filter((k) => !(k in props.labels) && !k.startsWith('board.'))}
          placeholder="key"
          autoFocus
          onEnter={() => valueRef.current?.querySelector('input')?.focus()}
        />
        <span className="faint">=</span>
        <div ref={valueRef} className="grow">
          <Suggest value={value} onChange={setValue} items={[...(props.known.get(key.trim()) ?? [])]} placeholder="value" onEnter={add} />
        </div>
        <button className="send small" disabled={!key.trim()} onClick={add}>
          set
        </button>
      </div>
    </div>
  )
}

/** A titled popover, opened from its trigger or held open by its owner (anchored elsewhere). */
export function Panel(props: {
  title: string
  trigger?: ReactNode
  triggerTitle?: string
  /** The trigger's class: a toolbar's icon button unless it says otherwise. */
  triggerClass?: string
  /** Which edge of its trigger it lines up with: the end unless the trigger sits at the start of its row. */
  align?: 'start' | 'end'
  open: boolean
  onOpenChange: (open: boolean) => void
  anchor?: React.RefObject<Element | null>
  children: ReactNode
}) {
  const content = useRef<HTMLDivElement>(null)
  // A field that focuses itself (`autoFocus`) keeps it; otherwise the first thing that takes focus gets it.
  const initialFocus = () => {
    const inside = content.current?.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null
    return inside ?? content.current?.querySelector<HTMLElement>(FOCUSABLE)
  }
  return (
    <Popover open={props.open} onOpenChange={props.onOpenChange}>
      {props.trigger && (
        <PopoverTrigger className={props.triggerClass ?? 'tool'} aria-label={props.triggerTitle ?? props.title} title={props.triggerTitle ?? props.title}>
          {props.trigger}
        </PopoverTrigger>
      )}
      {/* The anchor is read as the popover opens: by then its owner has rendered it. */}
      <PopoverContent
        ref={content}
        className="popup"
        align={props.align ?? 'end'}
        sideOffset={6}
        initialFocus={initialFocus}
        {...(props.anchor ? { anchor: props.anchor.current } : {})}
      >
        <div className="menu popover">
          <PopoverTitle className="popover-title">{props.title}</PopoverTitle>
          {props.children}
        </div>
        {dots}
      </PopoverContent>
    </Popover>
  )
}

/** Drag to resize; arrow keys too. Reports the pointer's x while dragging. */
export function ResizeHandle(props: {
  side: 'left' | 'right'
  label: string
  onDrag: (clientX: number) => void
  onDone: () => void
  onStep: (delta: number) => void
}) {
  const [dragging, setDragging] = useState(false)
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={props.label}
      tabIndex={0}
      className={`resize ${props.side}${dragging ? ' dragging' : ''}`}
      onPointerDown={(event) => {
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        setDragging(true)
      }}
      onPointerMove={(event) => dragging && props.onDrag(event.clientX)}
      onPointerUp={() => {
        setDragging(false)
        props.onDone()
      }}
      onPointerCancel={() => {
        setDragging(false)
        props.onDone()
      }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') props.onStep(-16)
        if (event.key === 'ArrowRight') props.onStep(16)
      }}
    >
      <i />
    </div>
  )
}

/** A view's header: its title, a quiet line beside it, its controls, and whether the feed is live. */
export function Header(props: { title: string; meta?: string | undefined; live?: 'connecting' | 'live' | 'reconnecting'; lead?: ReactNode; flat?: boolean; children?: ReactNode }) {
  return (
    <header className={`header${props.flat ? ' flat' : ''}`}>
      {props.lead}
      <span className="title">{props.title}</span>
      {props.meta && <span className="meta">{props.meta}</span>}
      <span className="spacer" />
      {props.children}
      {props.live && (
        <span className={`live ${props.live}`} title={props.live === 'live' ? 'receiving board events' : 'the feed reconnects on its own'}>
          <i />
          {props.live === 'live' ? 'live' : props.live}
        </span>
      )}
    </header>
  )
}

/** One thing a form asks for: a line, a longer note, or a line with suggestions. */
export type AskField = { name: string; placeholder: string; required?: boolean; items?: string[]; long?: boolean; value?: string }

/** What a small form asks for, and what it does with the answers. */
export type AskProps = {
  fields: AskField[]
  submit: string
  note?: string | undefined
  disabled?: boolean
  onSubmit: (values: Record<string, string>) => unknown
}

/** A small form: a field per thing it asks, sent with Enter (⌘Enter from a note). `onDone` hears that it was sent. */
export function AskForm(props: AskProps & { onDone?: () => void }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(props.fields.map((field) => [field.name, field.value ?? ''])))
  const value = (name: string) => values[name] ?? ''
  const put = (name: string, next: string) => setValues((current) => ({ ...current, [name]: next }))
  const ready = !props.disabled && props.fields.every((field) => !field.required || value(field.name).trim() !== '')
  const send = () => {
    if (!ready) return
    props.onDone?.()
    props.onSubmit(Object.fromEntries(props.fields.map((field) => [field.name, value(field.name).trim()])))
  }
  return (
    <form
      className="ask"
      onSubmit={(event) => {
        event.preventDefault()
        send()
      }}
      {...fieldMenu}
    >
      {props.fields.map((field, i) =>
        field.items ? (
          <Suggest key={field.name} value={value(field.name)} onChange={(next) => put(field.name, next)} items={field.items} placeholder={field.placeholder} autoFocus={i === 0} onEnter={send} />
        ) : field.long ? (
          <textarea
            key={field.name}
            rows={3}
            autoFocus={i === 0}
            value={value(field.name)}
            placeholder={field.placeholder}
            onChange={(event) => put(field.name, event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) send()
            }}
          />
        ) : (
          <label key={field.name} className="suggest">
            <input autoFocus={i === 0} value={value(field.name)} placeholder={field.placeholder} spellCheck={false} onChange={(event) => put(field.name, event.target.value)} />
          </label>
        ),
      )}
      {props.note && <p className="hint">{props.note}</p>}
      <button type="submit" className="send small" disabled={!ready}>
        {props.submit}
      </button>
    </form>
  )
}

/** A button that asks before it acts: its form in a popover, closed once it's sent. */
export function Ask(props: AskProps & { label: ReactNode; title: string; triggerTitle?: string; className?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <Panel title={props.title} trigger={props.label} triggerTitle={props.triggerTitle ?? props.title} triggerClass={props.className ?? 'act'} open={open} onOpenChange={setOpen}>
      <AskForm fields={props.fields} submit={props.submit} note={props.note} {...(props.disabled !== undefined ? { disabled: props.disabled } : {})} onSubmit={props.onSubmit} onDone={() => setOpen(false)} />
    </Panel>
  )
}

/** What shows in place of a list the board hasn't given: it's on its way, or what the board answered instead. */
export function Unlisted({ listed }: { listed: Listed<unknown> }) {
  if (listed.is === 'here') return null
  if (listed.is === 'failed') return <p className="empty error">{listed.why}</p>
  return <p className="empty">loading…</p>
}
