import { createRoot } from 'react-dom/client'
import { App } from '../../inspector/App.tsx'
import { entry } from './entry.ts'

// The page's entry: its stylesheet in the document, and `<App>` on the handle its server set up.

/** `inspector/style.css`, which the build puts here as text: an app of yours imports the file. */
declare const INSPECTOR_STYLE: string

const style = document.createElement('style')
style.textContent = INSPECTOR_STYLE
document.head.append(style)

const { team, base, shared } = entry()
createRoot(document.getElementById('root')!).render(<App team={team} base={base} shared={shared} />)
