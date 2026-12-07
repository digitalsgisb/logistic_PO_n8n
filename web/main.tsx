import React, { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import './style.css';
import hondaLogo from './assets/bruhonda.png';
import companyMark from './assets/sugihara-mark.png';
import { Workflow } from './Workflow';
import { DateBoard } from './DateBoard';
import { HondaPO } from './HondaPO';
import { notifyFileTypeError } from './file-type-alert';
import type { FileTypeNotice } from './file-type-alert';

function BrandLockup() {
  return (
    <span className="brand-lockup">
      <img className="company-mark" src={companyMark} alt="Sugihara Grand Industries" />
      <span className="brand-workspace">
        <strong>Logistic Digital</strong>
      </span>
    </span>
  );
}

function UnitMark() {
  return (
    <div className="unit-mark">
      <span className="copyright-mark" aria-hidden="true">
        ©
      </span>
      <span>Digital Transformation Unit</span>
    </div>
  );
}
type Result = {
  id: string;
  status: 'ready' | 'review' | 'saved';
  order_id: string;
  kb_number?: string;
  destination?: string;
  date?: string;
  dates?: string[];
  order_count?: number;
  trip_count?: number;
  order_numbers?: string[];
  filename?: string;
  error?: string;
  sources: string[];
};
type Job = {
  id: string;
  file_type_error?: FileTypeNotice;
  perodua_date?: string;
  perodua_entry_id?: string;
  state: string;
  stage: string;
  progress: number;
  pages_done: number;
  pages_total: number;
  error?: string;
  results: Result[];
  files: { id: string; filename: string; size: number; duplicate?: boolean; error?: string;
    company?: 'PERODUA' | 'TOYOTA'; perodua?: { status: string; pido: string } }[];
};
const finished = new Set(['completed', 'partial', 'failed', 'interrupted']);
function Icon({ name, size = 22 }: { name: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {name === 'upload' ? (
        <>
          <path d="M12 16V3m-5 5 5-5 5 5" />
          <path d="M4 15v5h16v-5" />
        </>
      ) : name === 'download' ? (
        <>
          <path d="M12 3v13m-5-5 5 5 5-5" />
          <path d="M4 16v5h16v-5" />
        </>
      ) : name === 'file' ? (
        <>
          <path d="M14 2H5v20h14V7z" />
          <path d="M14 2v6h5M8 13h8M8 17h5" />
        </>
      ) : name === 'check' ? (
        <path d="m5 12 4 4L19 6" />
      ) : name === 'user' ? (
        <><circle cx="12" cy="8" r="3" /><path d="M5 20c0-4 2.7-6 7-6s7 2 7 6" /></>
      ) : name === 'calendar' ? (
        <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M7 3v4M17 3v4M3 10h18M8 14h3M14 14h3" /></>
      ) : name === 'arrow' ? (
        <path d="M3 12h18m-6-6 6 6-6 6" />
      ) : name === 'grid' ? (
        <>
          <rect x="3" y="3" width="7" height="7" rx="1" />
          <rect x="14" y="3" width="7" height="7" rx="1" />
          <rect x="3" y="14" width="7" height="7" rx="1" />
          <rect x="14" y="14" width="7" height="7" rx="1" />
        </>
      ) : (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v6m0 4h.01" />
        </>
      )}
    </svg>
  );
}
async function api(url: string, method = 'GET', body?: unknown) {
  const response = await fetch(url, {
    method,
    headers: { 'X-Requested-With': 'ToyotaPO', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  if (!response.ok)
    throw Object.assign(new Error(data.error ?? 'Request failed'), { status: response.status });
  return data;
}

type Session = {
  username: string;
  isAdmin: boolean;
  limits: { files: number; fileMb: number; batchMb: number };
};

type Account = { username: string; isAdmin: boolean; createdAt: string };

function AccountPanel({ session, close }: { session: Session; close: () => void }) {
  const [accounts, setAccounts] = useState<Account[]>([]),
    [newUsername, setNewUsername] = useState(''),
    [newUserPassword, setNewUserPassword] = useState(''),
    [currentPassword, setCurrentPassword] = useState(''),
    [newPassword, setNewPassword] = useState(''),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [panelError, setPanelError] = useState('');
  const loadAccounts = () => {
    if (session.isAdmin)
      api('/api/accounts')
        .then((data) => setAccounts(data.accounts))
        .catch((e) => setPanelError(e.message));
  };
  useEffect(loadAccounts, [session.isAdmin]);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setPanelError('');
    setMessage('');
    try {
      await action();
    } catch (e) {
      setPanelError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className="account-overlay"
      role="presentation"
      onMouseDown={(e) => e.target === e.currentTarget && close()}
    >
      <section className="account-panel" role="dialog" aria-modal="true" aria-labelledby="account-title">
        <div className="account-panel-heading">
          <div>
            <span className="eyebrow teal">USER ACCOUNT</span>
            <h2 id="account-title">Account settings</h2>
            <p>Signed in as {session.username}</p>
          </div>
          <button className="account-close" aria-label="Close account settings" onClick={close}>
            ×
          </button>
        </div>
        {(panelError || message) && (
          <div className={panelError ? 'error' : 'account-success'} role="status">
            {panelError || message}
          </div>
        )}
        <form
          className="account-form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await api('/api/account/password', 'POST', { currentPassword, newPassword });
              setCurrentPassword('');
              setNewPassword('');
              setMessage('Password updated. Other sessions for this account were signed out.');
            });
          }}
        >
          <h3>Change my password</h3>
          <label>
            Current password
            <input
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
            />
          </label>
          <label>
            New password
            <input
              type="password"
              autoComplete="new-password"
              minLength={12}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              required
            />
          </label>
          <button className="outline" disabled={busy}>
            Update password
          </button>
        </form>
        {session.isAdmin && (
          <div className="account-admin">
            <div className="account-section-heading">
              <div>
                <h3>Workspace accounts</h3>
                <p>Add a separate login for each operator.</p>
              </div>
              <span>
                {accounts.length} account{accounts.length === 1 ? '' : 's'}
              </span>
            </div>
            <div className="account-list">
              {accounts.map((account) => (
                <div className="account-row" key={account.username}>
                  <span className="avatar" aria-hidden="true">
                    {account.username[0].toUpperCase()}
                  </span>
                  <div>
                    <strong>{account.username}</strong>
                    <small>{account.isAdmin ? 'Administrator' : 'Operator'}</small>
                  </div>
                  {account.username.toLowerCase() !== session.username.toLowerCase() && (
                    <button
                      className="account-remove"
                      disabled={busy}
                      onClick={() => {
                        if (
                          !window.confirm(
                            `Remove ${account.username}? This will sign that account out everywhere.`,
                          )
                        )
                          return;
                        void run(async () => {
                          await api('/api/accounts/' + encodeURIComponent(account.username), 'DELETE');
                          loadAccounts();
                          setMessage(`${account.username} was removed.`);
                        });
                      }}
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}
            </div>
            <form
              className="account-form account-create"
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  await api('/api/accounts', 'POST', { username: newUsername, password: newUserPassword });
                  setNewUsername('');
                  setNewUserPassword('');
                  loadAccounts();
                  setMessage('Operator account created.');
                });
              }}
            >
              <h3>Add operator</h3>
              <label>
                Username
                <input
                  autoComplete="off"
                  minLength={3}
                  maxLength={32}
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  required
                />
              </label>
              <label>
                Temporary password
                <input
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  value={newUserPassword}
                  onChange={(e) => setNewUserPassword(e.target.value)}
                  required
                />
              </label>
              <button className="primary" disabled={busy}>
                Create account
              </button>
            </form>
          </div>
        )}
      </section>
    </div>
  );
}

const workspaceSections = {
  dispatch: { label: 'Daily dispatch', heading: 'Logistic Digital', icon: 'grid' },
  dates: { label: 'Orders by date', heading: 'Orders by date', icon: 'calendar' },
  honda: { label: 'Honda PO', heading: 'Honda PO' },
};
type WorkspaceSection = keyof typeof workspaceSections;
const sectionKeys = Object.keys(workspaceSections) as WorkspaceSection[];

function HondaNavLabel({ mobile = false }: { mobile?: boolean }) {
  return (
    <span className="honda-nav-label">
      <img src={hondaLogo} alt={mobile ? 'Honda' : ''} />
      <span>{mobile ? 'po' : workspaceSections.honda.label}</span>
    </span>
  );
}

function App() {
  const [peroduaRevision, setPeroduaRevision] = useState(0);
  const [peroduaTargetDate, setPeroduaTargetDate] = useState('');
  const [peroduaTargetId, setPeroduaTargetId] = useState('');
  const [session, setSession] = useState<Session | null>(null),
    [checking, setChecking] = useState(true),
    [files, setFiles] = useState<File[]>([]),
    [job, setJob] = useState<Job | null>(null),
    [error, setError] = useState(''),
    [upload, setUpload] = useState<number | null>(null),
    [password, setPassword] = useState(''),
    [username, setUsername] = useState('pilot'),
    [loginBusy, setLoginBusy] = useState(false),
    [retryBusy, setRetryBusy] = useState(false),
    [accountOpen, setAccountOpen] = useState(false),
    [historyGeneration, setHistoryGeneration] = useState(0),
    [section, setSection] = useState<WorkspaceSection>(() => {
      const saved = sessionStorage.getItem('toyota_section');
      return saved === 'dates' || saved === 'honda' ? saved : 'dispatch';
    });
  const showSection = (next: WorkspaceSection) => {
    sessionStorage.setItem('toyota_section', next);
    const moveToSection = (behavior: ScrollBehavior) => {
      if (next !== 'dispatch') window.scrollTo({ top: 0, behavior });
      else document.getElementById('workflow-upload')
        ?.scrollIntoView({ block: 'start', behavior });
    };
    const changesPage = section !== next;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (changesPage) document.documentElement.classList.add('has-switched-workspace');
    if (changesPage && !reducedMotion && document.startViewTransition) {
      document.documentElement.classList.add('native-workspace-transitions');
      document.startViewTransition(() => {
        flushSync(() => setSection(next));
        moveToSection('instant' as ScrollBehavior);
      });
    } else {
      setSection(next);
      requestAnimationFrame(() => moveToSection(changesPage || reducedMotion ? 'instant' as ScrollBehavior : 'smooth'));
    }
  };
  useEffect(() => {
    api('/api/session')
      .then(setSession)
      .catch(() => {})
      .finally(() => setChecking(false));
  }, []);
  useEffect(() => {
    if (!session) return;
    const id = localStorage.getItem('toyota_job');
    if (id)
      api('/api/jobs/' + id)
        .then(setJob)
        .catch((e) => {
          setError(e.message);
          if (e.status === 401) setSession(null);
          if (e.status === 404) localStorage.removeItem('toyota_job');
        });
  }, [session]);
  useEffect(() => {
    if (!session || !job || finished.has(job.state)) return;
    let live = true;
    const timer = setInterval(() => {
      api('/api/jobs/' + job.id)
        .then((j) => {
          if (live) {
            setJob(j);
            setError('');
          }
        })
        .catch((e) => {
          if (live) {
            setError(
              e.status === 401
                ? 'Your sign-in is no longer valid. Sign in again to resume viewing this batch.'
                : e.message,
            );
            if (e.status === 401) setSession(null);
          }
        });
    }, 2000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [job?.id, job?.state, session]);
  useEffect(() => {
    if (job && finished.has(job.state))
      notifyFileTypeError(job.file_type_error, window.sessionStorage, message => window.alert(message));
  }, [job?.id, job?.state, job?.file_type_error?.id]);
  const busy = upload !== null || (!!job && !finished.has(job.state));
  useEffect(() => {
    const addToDate = (event: Event) => {
      if (busy || retryBusy) { setError('Wait for document processing to finish.'); return; }
      setJob(null); setFiles([]); setError('');
      localStorage.removeItem('toyota_job');
      setHistoryGeneration(value => value + 1);
      setPeroduaTargetDate((event as CustomEvent<{ date: string }>).detail.date);
      setPeroduaTargetId((event as CustomEvent<{ entry_id?: string }>).detail.entry_id ?? '');
      showSection('dispatch');
    };
    window.addEventListener('add-perodua-pos', addToDate);
    return () => window.removeEventListener('add-perodua-pos', addToDate);
  }, [busy, retryBusy, section]);
  const add = (incoming: File[]) => {
    if (busy || job) return;
    setError('');
    const next = [...files];
    for (const f of incoming) {
      if (!/\.pdf$/i.test(f.name)) {
        setError('Please select PDF files only.');
        continue;
      }
      if (f.size > (session?.limits.fileMb ?? 20) * 1024 ** 2) {
        setError(`${f.name} exceeds the file size limit.`);
        continue;
      }
      if (!next.some((x) => x.name === f.name && x.size === f.size && x.lastModified === f.lastModified))
        next.push(f);
    }
    if (
      next.length > (session?.limits.files ?? 20) ||
      next.reduce((a, f) => a + f.size, 0) > (session?.limits.batchMb ?? 100) * 1024 ** 2
    ) {
      setError('This batch exceeds the upload limits. Remove some files.');
      return;
    }
    setFiles(next);
  };
  const submit = () => {
    if (!files.length || busy) return;
    setError('');
    setUpload(0);
    const form = new FormData();
    files.forEach((f) => form.append('files', f));
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/jobs' + (peroduaTargetId ? '?perodua_entry_id=' + encodeURIComponent(peroduaTargetId) : peroduaTargetDate ? '?perodua_date=' + encodeURIComponent(peroduaTargetDate) : ''));
    xhr.setRequestHeader('X-Requested-With', 'ToyotaPO');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) setUpload(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      setUpload(null);
      try {
        const data = JSON.parse(xhr.responseText);
        if (xhr.status !== 202) throw new Error(data.error ?? 'Upload failed');
        setJob(data);
        localStorage.setItem('toyota_job', data.id);
      } catch (e) {
        setError((e as Error).message);
      }
    };
    xhr.onerror = () => {
      setUpload(null);
      setError('Upload failed. Check your connection and try again.');
    };
    xhr.timeout = 120000;
    xhr.ontimeout = () => {
      setUpload(null);
      setError('Upload timed out. Please try again.');
    };
    xhr.send(form);
  };
  const restart = () => {
    setPeroduaTargetDate('');
    setPeroduaTargetId('');
    setJob(null);
    setFiles([]);
    setError('');
    localStorage.removeItem('toyota_job');
  };
  const refreshSavedOrders = async () => {
    if (job) setJob(await api('/api/jobs/' + job.id));
    setPeroduaRevision(value => value + 1);
  };
  const login = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginBusy(true);
    setError('');
    try {
      await api('/api/login', 'POST', { username, password });
      setPassword('');
      setSession(await api('/api/session'));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoginBusy(false);
    }
  };
  if (checking) return <div className="loading-screen">Opening your workspace…</div>;
  if (!session)
    return (
      <div className="login-page">
        <div className="login-art">
          <BrandLockup />
          <p className="eyebrow">OPERATIONS WORKSPACE</p>
          <h1>
            Less paperwork.
            <br />
            More clarity.
          </h1>
          <p>Prepare your daily orders, kanban workbooks and rack tags in one workspace.</p>
          <div className="login-line" />
          <UnitMark />
        </div>
        <form className="login-form" onSubmit={login}>
          <span className="eyebrow teal">LOGISTIC DIGITAL</span>
          <h2>Welcome back</h2>
          <p>Sign in to your internal workspace.</p>
          <label>
            Username
            <input
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </label>
          <label>
            Password
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          <button className="primary" disabled={loginBusy}>
            {loginBusy ? 'Signing in…' : 'Sign in'} <Icon name="arrow" size={18} />
          </button>
          <small>Private workspace · Logistic Digital</small>
        </form>
      </div>
    );
  return (
    <div className="app">
      <header className="topbar">
        <a className="mobile-brand" href="/" aria-label="Logistic Digital home">
          <BrandLockup />
        </a>
        <nav className="header-context" aria-label="Breadcrumb">
          <span>Workspace</span>
          <Icon name="arrow" size={15} />
          <strong>{workspaceSections[section].heading}</strong>
        </nav>
        <div className="top-right">
          <span className="private-label">{session.username}</span>
          <button
            className="avatar account-trigger"
            aria-label={`Account settings for ${session.username}`}
            onClick={() => setAccountOpen(true)}
          >
            {session.username[0].toUpperCase()}
          </button>
          <button className="account-button" onClick={() => setAccountOpen(true)}>
            Account
          </button>
          <button
            className="signout"
            onClick={async () => {
              try {
                await api('/api/logout', 'POST');
              } finally {
                setSession(null);
              }
            }}
          >
            Sign out
          </button>
        </div>
      </header>
      <aside className="sidebar">
        <a className="brand" href="/" aria-label="Logistic Digital home">
          <BrandLockup />
        </a>
        <nav className="sidebar-nav" aria-label="Workspace navigation">
          <div className="sidebar-nav-group">
            <p className="nav-label">OPERATIONS</p>
            {sectionKeys.map(key => <button key={key} className={`sidebar-link${section === key ? ' is-current' : ''}`}
              aria-current={section === key ? 'page' : undefined} onClick={() => showSection(key)}>
              {key === 'honda' ? <HondaNavLabel /> : (
                <>
                  <Icon name={workspaceSections[key].icon} />
                  <span>{workspaceSections[key].label}</span>
                </>
              )}
              <span className="sidebar-chevron" aria-hidden="true">›</span>
            </button>)}
          </div>
          <div className="sidebar-nav-group">
            <p className="nav-label">WORKSPACE</p>
            <button className="sidebar-link sidebar-account" onClick={() => setAccountOpen(true)}>
              <Icon name="user" />
              <span>Account settings</span>
              <span className="sidebar-chevron" aria-hidden="true">›</span>
            </button>
          </div>
        </nav>
        <div className="sidebar-bottom">
          <UnitMark />
        </div>
      </aside>
      <main>
        <nav className="workspace-mobile-nav" aria-label="Workspace navigation">
          {sectionKeys.map(key => <button type="button" key={key} className="outline"
            aria-current={section === key ? 'page' : undefined} onClick={() => showSection(key)}>
            {key === 'honda' ? <HondaNavLabel mobile /> : workspaceSections[key].label}
          </button>)}
        </nav>
        <div className="workspace-pane" hidden={section !== 'dispatch'}>
          {(peroduaTargetDate || job?.perodua_date) && <p className="tag-warning" role="status">
            Adding Perodua POs to <strong>{(peroduaTargetDate || job!.perodua_date!).split('-').reverse().join('/')}</strong>.
            {!job && <button type="button" className="outline" disabled={busy} onClick={() => { setPeroduaTargetDate(''); setPeroduaTargetId(''); }}>Cancel date selection</button>}
          </p>}
          <Workflow
            key={historyGeneration}
            files={files}
            job={job}
            busy={busy || retryBusy}
            error={error}
            add={add}
            remove={(i) => setFiles(files.filter((_, n) => n !== i))}
            submit={submit}
            restart={restart}
            maxMb={session.limits.fileMb}
            retry={async () => {
              setRetryBusy(true);
              try {
                setJob(await api('/api/jobs/' + job!.id + '/retry', 'POST'));
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setRetryBusy(false);
              }
            }}
            openDates={() => showSection('dates')}
            reviewRefreshKey={job?.id + ':' + job?.state + ':' + peroduaRevision + ':' + historyGeneration}
            onReviewUpdated={refreshSavedOrders}
          />
        </div>
        {section === 'honda' && <HondaPO limits={session.limits} />}
        {section === 'dates' && <section className="date-page" id="orders-by-date">
          <div className="page-heading">
            <div>
              <div className="eyebrow teal">ORDER HISTORY</div>
              <h1>Saved orders</h1>
            </div>
          </div>
          <DateBoard refreshKey={job?.id + ':' + job?.state + ':' + peroduaRevision} canClearHistory={session.isAdmin}
            onUpdated={refreshSavedOrders} onHistoryCleared={() => {
            setPeroduaTargetDate('');
            setPeroduaTargetId('');
            setJob(null);
            setFiles([]);
            setError('');
            localStorage.removeItem('toyota_job');
            setHistoryGeneration((value) => value + 1);
          }} />
        </section>}
      </main>
      {accountOpen && <AccountPanel session={session} close={() => setAccountOpen(false)} />}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
