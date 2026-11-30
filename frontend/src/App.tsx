import { lazy, Suspense, useEffect, useMemo } from "react";
import { ClusterContext, CLUSTERS_PATH, type ClusterCtx } from "./api/hooks";
import { useFailures, useResource } from "./api/store";
import type { Cluster } from "./api/types";
import { Loading, Empty } from "./components/ui";
import { fmtAge, fmtRefresh } from "./lib/format";
import { buildHash, navigate, useRoute, type View } from "./lib/router";
import { clientMsToServer, useNow } from "./lib/clock";
import { setThemePref, useTheme, type ThemePref } from "./lib/theme";
import { OverviewView } from "./views/Overview";

const NodesView = lazy(() => import("./views/Nodes").then((m) => ({ default: m.NodesView })));
const JobsView = lazy(() => import("./views/Jobs").then((m) => ({ default: m.JobsView })));
const AccountsView = lazy(() => import("./views/Accounts").then((m) => ({ default: m.AccountsView })));
const PartitionsView = lazy(() => import("./views/Partitions").then((m) => ({ default: m.PartitionsView })));
const ReservationsView = lazy(() => import("./views/Reservations").then((m) => ({ default: m.ReservationsView })));
const QosView = lazy(() => import("./views/Qos").then((m) => ({ default: m.QosView })));

const NAV: { view: View; label: string }[] = [
  { view: "overview", label: "Overview" },
  { view: "nodes", label: "Nodes" },
  { view: "jobs", label: "Jobs" },
  { view: "accounts", label: "Accounts" },
  { view: "partitions", label: "Partitions" },
  { view: "reservations", label: "Reservations" },
  { view: "qos", label: "QOS" },
];

function clustersInterval(data: unknown): number {
  const list = Array.isArray(data) ? (data as Cluster[]) : [];
  const ivs = list.map((c) => c.poll_interval).filter((n) => n > 0);
  return ivs.length ? Math.max(2, Math.min(...ivs)) : 20;
}

export function App() {
  const route = useRoute();
  // The cluster list is small; poll it at the shortest cluster interval (status and summary live there).
  const clustersRes = useResource<Cluster[]>(CLUSTERS_PATH, clustersInterval);
  const clusters = useMemo(() => clustersRes.data ?? [], [clustersRes.data]);
  const active = clusters.find((c) => c.id === route.cluster) ?? null;

  // Land on the first cluster when the URL does not name a known one.
  useEffect(() => {
    if (!clusters.length) return;
    if (!route.cluster || !clusters.some((c) => c.id === route.cluster)) {
      navigate(buildHash((clusters[0] as Cluster).id, route.view), true);
    }
  }, [clusters, route.cluster, route.view]);

  useEffect(() => {
    const label = NAV.find((n) => n.view === route.view)?.label ?? "";
    document.title = active ? `${label} · ${active.name} · Slurm Web Navigator` : "Slurm Web Navigator";
  }, [active, route.view]);

  const ctx: ClusterCtx | null = useMemo(
    () => (active ? { cluster: active, interval: Math.max(2, active.poll_interval || 20) } : null),
    [active],
  );

  return (
    <div className="app">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="topbar">
        <div className="brand" aria-label="Slurm Web Navigator">
          <svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true">
            <rect x="1" y="1" width="6" height="6" rx="1.2" className="b1" />
            <rect x="9" y="1" width="6" height="6" rx="1.2" className="b1" />
            <rect x="1" y="9" width="6" height="6" rx="1.2" className="b1" />
            <rect x="9" y="9" width="6" height="6" rx="1.2" className="b2" />
          </svg>
          <span className="brand-name">Slurm Web Navigator</span>
        </div>
        <nav className="ctabs" aria-label="Clusters">
          {clusters.map((c) => (
            <a
              key={c.id}
              href={buildHash(c.id, route.view)}
              className={`ctab${c.id === active?.id ? " on" : ""}`}
              aria-current={c.id === active?.id ? "page" : undefined}
              title={c.description || c.name}
            >
              <span className={`dot s-${c.status}`} aria-label={`status ${c.status}`} role="img" />
              <span className="ctab-name">{c.name}</span>
              {c.demo ? <span className="badge">demo</span> : null}
            </a>
          ))}
        </nav>
        <ThemeToggle />
      </header>
      {active && ctx ? (
        <ClusterContext.Provider value={ctx}>
          <ClusterBar cluster={active} view={route.view} />
          <main id="main" className={`main v-${route.view}`} tabIndex={-1}>
            <Suspense fallback={<Loading what="view" />}>
              <ViewSwitch view={route.view} key={active.id} />
            </Suspense>
          </main>
        </ClusterContext.Provider>
      ) : (
        <main id="main" className="main">
          {clustersRes.error && !clustersRes.data ? (
            <Empty title="Cannot reach the server">
              <code>{clustersRes.error}</code>
              <p>Retrying in the background.</p>
            </Empty>
          ) : clustersRes.data && !clusters.length ? (
            <Empty title="No clusters configured" />
          ) : (
            <Loading what="clusters" />
          )}
        </main>
      )}
    </div>
  );
}

function ViewSwitch({ view }: { view: View }) {
  switch (view) {
    case "overview":
      return <OverviewView />;
    case "nodes":
      return <NodesView />;
    case "jobs":
      return <JobsView />;
    case "accounts":
      return <AccountsView />;
    case "partitions":
      return <PartitionsView />;
    case "reservations":
      return <ReservationsView />;
    case "qos":
      return <QosView />;
  }
}

function ClusterBar({ cluster, view }: { cluster: Cluster; view: View }) {
  const now = useNow();
  const failures = useFailures();
  const serverDown = failures.find((f) => f.path === CLUSTERS_PATH);
  // Failures of what this cluster's view is using (the cluster's own 503 is covered by its status banner).
  // A 404 (e.g. a job that has left the queue) is shown where it happens, not as a refresh failure.
  const viewFailures = failures.filter(
    (f) => f.path !== CLUSTERS_PATH && f.status !== 404 && !(f.status === 503 && cluster.status !== "ok"),
  );
  const health = serverDown ? "down" : viewFailures.length ? "stale" : cluster.status;
  const lastGood = serverDown?.fetchedAt ?? viewFailures[0]?.fetchedAt ?? null;
  return (
    <>
      <div className="subbar">
        <nav className="vtabs" aria-label="Views">
          {NAV.map((n) => (
            <a
              key={n.view}
              href={buildHash(cluster.id, n.view)}
              className={`vtab${n.view === view ? " on" : ""}`}
              aria-current={n.view === view ? "page" : undefined}
            >
              {n.label}
            </a>
          ))}
        </nav>
        <div className="freshness" title={cluster.updated_at ? new Date(cluster.updated_at * 1000).toLocaleString() : "never updated"}>
          <span className={`dot s-${health}`} aria-hidden="true" />
          <span className="num">{serverDown ? "server unreachable · " : viewFailures.length ? "refresh failing · " : ""}updated {fmtAge(cluster.updated_at, now)}</span>
          <span className="dim"> · {fmtRefresh(cluster.poll_interval, cluster.jobs_interval)}</span>
        </div>
      </div>
      {serverDown ? (
        <div className="banner b-down" role="alert">
          <strong>Cannot reach the server.</strong> Showing data from{" "}
          {lastGood ? fmtAge(clientMsToServer(lastGood), now) : "earlier"}; retrying in the background.
          <code className="banner-err">{serverDown.error}</code>
        </div>
      ) : viewFailures.length ? (
        <div className="banner b-stale" role="status">
          <strong>Refresh failing.</strong> Showing data from{" "}
          {lastGood ? fmtAge(clientMsToServer(lastGood), now) : "earlier"}; retrying in the background.
          <code className="banner-err">
            {viewFailures[0]?.path.replace(/^\/api\/clusters\/[^/]+\//, "")}: {viewFailures[0]?.error}
          </code>
        </div>
      ) : null}
      {cluster.status !== "ok" ? (
        <div className={`banner b-${cluster.status}`} role="status">
          <strong>{cluster.status === "down" ? "Cluster unreachable." : "Data is stale."}</strong>{" "}
          {cluster.status === "down"
            ? "The server cannot poll this cluster; what you see may be old or missing."
            : `Last successful poll ${fmtAge(cluster.updated_at, now)}.`}
          {cluster.error ? <code className="banner-err">{cluster.error}</code> : null}
        </div>
      ) : null}
    </>
  );
}

function ThemeToggle() {
  const { pref } = useTheme();
  const next: Record<ThemePref, ThemePref> = { auto: "light", light: "dark", dark: "auto" };
  const label = { auto: "Theme: follow system", light: "Theme: light", dark: "Theme: dark" }[pref];
  return (
    <button type="button" className="icon-btn theme-btn" onClick={() => setThemePref(next[pref])} aria-label={`${label}. Click to change.`} title={label}>
      {pref === "light" ? (
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <circle cx="8" cy="8" r="3.2" fill="currentColor" />
          <g stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
            <path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1" />
          </g>
        </svg>
      ) : pref === "dark" ? (
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <path d="M13.5 10.2A5.8 5.8 0 0 1 5.8 2.5a5.8 5.8 0 1 0 7.7 7.7z" fill="currentColor" />
        </svg>
      ) : (
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <path d="M8 2.2a5.8 5.8 0 0 1 0 11.6z" fill="currentColor" />
        </svg>
      )}
    </button>
  );
}
