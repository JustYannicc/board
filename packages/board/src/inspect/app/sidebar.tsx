import { Check, ChevronDown, ChevronRight, ChevronsUpDown, Lock, PanelLeftClose, Plus, Search, Settings } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Me } from '../../api/routes.ts'
import * as board from './board.ts'
import { toast } from './chrome.ts'
import { fold, useFolded } from './folds.ts'
import { JUMP_KEYS } from './jump.tsx'
import { Avatar } from './message.tsx'
import { Link, navigate, type Route } from './nav.tsx'
import { groupOf, groupsOver, held, nest, type Group } from './nest.ts'
import { openTasks, type State } from './store.ts'
import { ContextMenuArea, Menu, MenuItem, MenuSeparator } from './ui.tsx'
import { boardWords, shownName } from './words.ts'

// --- sidebar -------------------------------------------------------------------------

function useSeen(state: State, current: Route): Record<string, number> {
  const storage = `board.seen:${state.discovery?.url ?? location.host}`
  const [seen, setSeen] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem(storage) ?? 'null') ?? {}
    } catch {
      return {}
    }
  })
  const save = (next: Record<string, number>) => {
    setSeen(next)
    try {
      localStorage.setItem(storage, JSON.stringify(next))
    } catch {}
  }
  // The first visit marks everything read; after that, dots mean news.
  useEffect(() => {
    const channels = Object.values(state.channels)
    if (Object.keys(seen).length === 0 && channels.length > 0)
      save(Object.fromEntries(channels.map((channel) => [channel.path, channel.lastIndex ?? 0])))
  }, [state.channels])
  useEffect(() => {
    if (current.view !== 'channel') return
    const channel = state.channels[current.channel]
    if (channel?.lastIndex !== undefined && (seen[channel.path] ?? 0) < channel.lastIndex) save({ ...seen, [channel.path]: channel.lastIndex })
  }, [current, state.channels])
  return seen
}

export function Sidebar({ state, current, onCollapse, onJump }: { state: State; current: Route; onCollapse: () => void; onJump: () => void }) {
  const seen = useSeen(state, current)
  // Where this browser keeps what's yours on this board: the same place what you've seen is kept.
  const here = state.discovery?.url ?? location.host
  const folded = useFolded(here)
  // The channels as the tree their paths make (`nest.ts`). The channels under no path lead it, under `channels`, which is there before any is: it's where one is made.
  const groups = useMemo(() => {
    const tree = nest(Object.keys(state.channels))
    return tree[0]?.path === '' ? tree : [{ path: '', label: '', channels: [], groups: [] }, ...tree]
  }, [state.channels])
  const active = current.view === 'channel' ? current.channel : null
  // Only where the board keeps a channel's last position: Vercel's API doesn't.
  const unread = (path: string) => path !== active && (state.channels[path]?.lastIndex ?? 0) > (seen[path] ?? Number.POSITIVE_INFINITY)
  const open = openTasks(state)
  const where = boardWords(state.discovery)
  const [adding, setAdding] = useState(false)
  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => toast(`copied ${text}`))
  const row = (path: string) => {
    const channel = state.channels[path]!
    const news = unread(path)
    return (
      <ContextMenuArea
        key={path}
        menu={
          <>
            <MenuItem onClick={() => copy(path)}>copy name</MenuItem>
            <MenuItem onClick={() => copy(`vb read ${path}`)}>copy vb read command</MenuItem>
          </>
        }
      >
        <Link to={`/c/${path}`} className={`item${news ? ' unread' : ''}`} current={path === active} title={path}>
          <span className="name">#{path.slice(path.lastIndexOf('/') + 1)}</span>
          {news ? <i className="dot" /> : channel.threads !== undefined ? <span className="count">{channel.threads}</span> : null}
        </Link>
      </ContextMenuArea>
    )
  }
  /**
   * A group of channels under its name, which folds it: its channels, then the groups under it, each
   * drawn the same way a step in. Folded, it says what the rows under it would: that something there
   * is new, or else how many channels it holds, and that you're in one of them.
   */
  const group = (one: Group): ReactNode => {
    const under = held(one)
    const shut = under.length > 0 && folded.includes(one.path)
    const news = shut && under.some(unread)
    return (
      <section key={one.path} className="group">
        <h2>
          {under.length > 0 ? (
            <button
              type="button"
              className={`group-name${news ? ' unread' : ''}`}
              aria-expanded={!shut}
              data-here={(shut && active !== null && under.includes(active)) || undefined}
              title={one.path || undefined}
              onClick={() => fold(here, [one.path], !shut)}
            >
              <span className="name">{one.label || 'channels'}</span>
              {shut ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
            </button>
          ) : (
            <span className="group-name">
              <span className="name">{one.label || 'channels'}</span>
            </span>
          )}
          {shut && (news ? <i className="dot" /> : <span className="count">{under.length}</span>)}
          {one.path === '' && (
            <button className="tool" title="new channel" onClick={() => setAdding(true)}>
              <Plus size={12} />
            </button>
          )}
        </h2>
        {/* A channel is listed where it was made: the groups you folded over it open for it. */}
        {one.path === '' && adding && <NewChannel onDone={() => setAdding(false)} onMade={(path) => fold(here, groupsOver(groupOf(path)), false)} />}
        {!shut && one.channels.map(row)}
        {!shut && one.groups.map(group)}
      </section>
    )
  }
  return (
    <div className="sidebar-col">
      <div className="brand">
        <span className="which" title={state.discovery?.url}>
          <span className="name">{where.name}</span>
          {where.at && <span className="at">{where.at}</span>}
        </span>
        <span className="brand-tools">
          <button className="tool" title={`go to a channel (${JUMP_KEYS})`} onClick={onJump}>
            <Search size={14} strokeWidth={1.75} />
          </button>
          <button className="tool" title="hide the sidebar" onClick={onCollapse}>
            <PanelLeftClose size={15} strokeWidth={1.75} />
          </button>
        </span>
      </div>
      <div className="sidebar-scroll">
        <Link to="/" className="item" current={current.view === 'activity'}>
          <span>activity</span>
        </Link>
        <Link to="/tasks" className="item" current={current.view === 'tasks'}>
          <span className="name">tasks</span>
          {open !== null && open > 0 && <span className="count">{open}</span>}
        </Link>
        {groups.map(group)}
      </div>
      <div className="sidebar-foot">
        <Link to="/settings/access" className="item settings" current={current.view === 'settings'}>
          <Settings size={14} strokeWidth={1.75} />
          <span>settings</span>
        </Link>
        <ProfileMenu me={state.me!} />
      </div>
    </div>
  )
}

/** A channel, made before anything posts to it. Private closes it to everyone but you. */
function NewChannel({ onDone, onMade }: { onDone: () => void; onMade: (path: string) => void }) {
  const [closed, setClosed] = useState(false)
  return (
    <form
      className="new-channel"
      onSubmit={(event) => {
        event.preventDefault()
        const path = new FormData(event.currentTarget).get('path')?.toString().trim().replace(/^#/, '')
        if (!path) return onDone()
        void board.createChannel(path, closed ? { private: true } : {}).then((made) => made && (onMade(path), navigate(`/c/${path}`)))
        onDone()
      }}
      onKeyDown={(event) => event.key === 'Escape' && onDone()}
      onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && onDone()}
    >
      <input name="path" autoFocus placeholder="name, e.g. incidents" pattern="[a-z0-9][a-z0-9_\-]*(/[a-z0-9][a-z0-9_\-]*)*" title="lowercase letters, numbers, - and _, with / between parts" spellCheck={false} />
      <button
        type="button"
        className={`tool${closed ? ' on' : ''}`}
        aria-pressed={closed}
        title={closed ? 'private: only you get in' : 'make it private'}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setClosed(!closed)}
      >
        <Lock size={12} />
      </button>
    </form>
  )
}

const AGENTS = ['claude', 'codex', 'grok']

/** The profile `name`, with the avatar you last gave it. */
function remembered(name: string): board.Profile {
  const avatar = board.avatarOf(name)
  return avatar ? { name, avatar } : { name }
}

/** Who you post as: yourself, one of your agents' profiles, or any profile you name, with the avatar you give it. */
function ProfileMenu({ me }: { me: Me }) {
  // The profile you're naming or changing, as it starts out; null while the menu shows.
  const [editing, setEditing] = useState<board.Profile | null>(null)
  const person = me.via?.name ?? me.handle
  const choose = (name: string | null) => void board.setProfile(name === null ? null : remembered(name))
  if (editing)
    return (
      <form
        className="whoami naming"
        onSubmit={(event) => {
          event.preventDefault()
          const form = new FormData(event.currentTarget)
          const name = form.get('profile')?.toString().trim()
          const avatar = form.get('avatar')?.toString().trim()
          if (name) void board.setProfile({ name, ...(avatar ? { avatar } : {}) })
          setEditing(null)
        }}
        onKeyDown={(event) => event.key === 'Escape' && setEditing(null)}
        // Leaving the form puts it away; moving between its fields doesn't.
        onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && setEditing(null)}
      >
        <input
          name="profile"
          autoFocus
          defaultValue={editing.name}
          placeholder="profile name, e.g. reviewer"
          pattern="[A-Za-z][A-Za-z0-9\-]{0,31}"
          title="a letter, then up to 31 letters, numbers, and hyphens"
          required
        />
        <input
          name="avatar"
          type="url"
          defaultValue={editing.avatar ?? ''}
          placeholder="avatar URL, https://… (optional)"
          // What the board takes: https, or http on this machine.
          pattern="https://.+|http://(localhost|127\.0\.0\.1)([:\/].*)?"
          title="an https URL (http only on localhost)"
        />
        {/* Safari and Firefox don't focus a button you click: without this, the field's blur closes the form before the click. */}
        <button type="submit" className="send small" onMouseDown={(event) => event.preventDefault()}>
          post as this
        </button>
      </form>
    )
  const item = (label: string, profile: string | null) => (
    <MenuItem onClick={() => choose(profile)}>
      <span className="choice">
        {label}
        {me.profile === profile && <Check size={13} />}
      </span>
    </MenuItem>
  )
  return (
    <div className="whoami-wrap" title={me.actor}>
      <Menu
        className="whoami"
        title="post as"
        trigger={
          <>
            <Avatar name={shownName(me)} url={me.avatar} size={24} />
            <span className="as grow">as {shownName(me)}</span>
            <ChevronsUpDown size={13} />
          </>
        }
      >
        {!board.named && item(`${person} (you)`, null)}
        {AGENTS.map((agent) => item(agent, agent))}
        {me.profile !== null && !AGENTS.includes(me.profile) && item(me.profile, me.profile)}
        <MenuSeparator />
        {me.profile !== null && (
          <MenuItem onClick={() => setEditing(remembered(me.profile!))}>
            {me.profile}'s name and avatar…
          </MenuItem>
        )}
        <MenuItem onClick={() => setEditing({ name: '' })}>another profile…</MenuItem>
        {!board.named && board.getProfile() !== undefined && <MenuItem onClick={() => void board.setProfile(undefined)}>as inspect started</MenuItem>}
      </Menu>
    </div>
  )
}
