import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { MouseEvent, ReactNode } from 'react';

type IconName = 'box' | 'grid' | 'layers' | 'people' | 'chart' | 'pulse' | 'sun' | 'moon'
  | 'search';

const iconPaths: Record<IconName, ReactNode> = {
  box: <path d="m3 7 9-4 9 4v10l-9 4-9-4V7Zm0 0 9 4 9-4m-9 4v10M7.5 5l9 4" />,
  grid: <path d="M3 3h7v7H3zm11 0h7v7h-7zM3 14h7v7H3zm11 0h7v7h-7z" />,
  layers: <path d="m12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 16l9 5 9-5" />,
  people: <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-4M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm8 0a4 4 0 0 0 0-8" />,
  chart: <path d="M3 3v18h18M8 16v-4m5 4V8m5 8V4" />,
  pulse: <path d="M3 12h4l3-7 4 14 3-7h4" />,
  sun: <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5m-2 7a5 5 0 1 0-10 0 5 5 0 0 0 10 0Z" />,
  moon: <path d="M20.5 14A8 8 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z" />,
  search: <path d="M21 21l-4.5-4.5M18 11a7 7 0 1 0-14 0 7 7 0 0 0 14 0Z" />,
};

export function Icon({ name }: { name: IconName }) {
  return (
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      {iconPaths[name]}
    </svg>
  );
}

export interface WorkspaceLink {
  path: string;
  label: string;
  icon: IconName;
}

export interface WorkspaceGroup {
  label: string;
  links: readonly WorkspaceLink[];
}

interface WorkspaceProps {
  navigation: readonly WorkspaceGroup[];
  path: string;
  pageLabel: string;
  identity?: ReactNode;
  onNavigate: (path: string) => void;
  children: ReactNode;
}

const systemDarkQuery = '(prefers-color-scheme: dark)';

function subscribeTheme(onChange: () => void) {
  const preference = window.matchMedia?.(systemDarkQuery);
  preference?.addEventListener('change', onChange);
  return () => preference?.removeEventListener('change', onChange);
}

function prefersDark() {
  return window.matchMedia?.(systemDarkQuery).matches ?? false;
}

export default function Workspace({
  navigation, path, pageLabel, identity, onNavigate, children,
}: WorkspaceProps) {
  const main = useRef<HTMLElement>(null);
  const previousPath = useRef(path);
  const [darkOverride, setDarkOverride] = useState<boolean>();
  const systemDark = useSyncExternalStore(subscribeTheme, prefersDark);
  const dark = darkOverride ?? systemDark;

  useEffect(() => {
    document.documentElement.dataset.inventoryTheme = dark ? 'dark' : 'light';
    return () => { delete document.documentElement.dataset.inventoryTheme; };
  }, [dark]);

  useEffect(() => {
    if (previousPath.current !== path) {
      previousPath.current = path;
      (main.current?.querySelector<HTMLElement>('h1') ?? main.current)?.focus();
    }
  }, [path]);

  function navigate(event: MouseEvent<HTMLAnchorElement>, target: string) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey
      || event.altKey || event.shiftKey) {
      return;
    }
    event.preventDefault();
    onNavigate(target);
  }

  return (
    <div className="workspace">
      <a className="skip-link" href="#workspace-main" onClick={(event) => {
        event.preventDefault();
        main.current?.focus();
      }}>Skip to content</a>
      <aside className="workspace-sidebar">
        <a className="workspace-brand" href="/" onClick={(event) => navigate(event, '/')}>
          <span className="brand-mark"><Icon name="box" /></span>
          <span>Smart Inventory<small>Store workspace</small></span>
        </a>
        <nav className="workspace-nav" aria-label="Workspace">
          {navigation.map((group) => (
            <div className="nav-group" key={group.label}>
              <p className="nav-label">{group.label}</p>
              <ul aria-label={group.label}>
                {group.links.map((link) => (
                  <li key={link.path}>
                    <a href={link.path} aria-current={path === link.path ? 'page' : undefined}
                      onClick={(event) => navigate(event, link.path)}>
                      <Icon name={link.icon} />{link.label}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </aside>
      <div className="workspace-body">
        <header className="workspace-bar">
          <nav aria-label="Breadcrumb" className="workspace-breadcrumb">
            <ol>
              <li><a href="/" onClick={(event) => navigate(event, '/')}>Workspace</a></li>
              <li><span aria-hidden="true">/</span><span aria-current="page">{pageLabel}</span></li>
            </ol>
          </nav>
          <div className="workspace-tools">
            <button className="icon-button" type="button" onClick={() => setDarkOverride(!dark)}
              aria-label="Dark theme" aria-pressed={dark} title="Toggle color theme">
              <Icon name={dark ? 'sun' : 'moon'} />
            </button>
            {identity && <div className="workspace-identity">{identity}</div>}
          </div>
        </header>
        <main id="workspace-main" className="workspace-main" tabIndex={-1} ref={main}>
          {children}
        </main>
      </div>
    </div>
  );
}
