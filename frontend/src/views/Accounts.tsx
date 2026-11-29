import { useDeferredValue, useMemo, useState, type KeyboardEvent } from "react";
import { useCluster, useClusterData } from "../api/hooks";
import type { Account, Limits } from "../api/types";
import { Empty, LoadError, Loading } from "../components/ui";
import { allAccountNames, flattenTree, searchTree, type FlatRow } from "../lib/accounts";
import { fmtInt, fmtLimit } from "../lib/format";
import { buildHash, setParams, useRoute } from "../lib/router";
import { useDebouncedParam } from "../lib/useDebouncedParam";

export function AccountsView() {
  const { cluster } = useCluster();
  const route = useRoute();
  const res = useClusterData("accounts");
  const [q, setQ] = useDebouncedParam(route.params.get("q") ?? "", (v) => setParams({ q: v }));
  const deferredQ = useDeferredValue(q);
  const roots = useMemo(() => res.data?.accounts ?? [], [res.data]);
  // Root and its direct children start open.
  const [expanded, setExpanded] = useState<Set<string> | null>(null);
  const defaultOpen = useMemo(() => {
    const s = new Set<string>();
    for (const r of roots) s.add(r.name);
    return s;
  }, [roots]);
  const open = expanded ?? defaultOpen;
  const match = useMemo(() => searchTree(roots, deferredQ), [roots, deferredQ]);
  const effectiveOpen = useMemo(() => (match ? new Set([...open, ...match.expand]) : open), [open, match]);
  const rows = useMemo(() => flattenTree(roots, effectiveOpen, match?.visible ?? null), [roots, effectiveOpen, match]);

  if (!res.data) {
    if (res.error) return <LoadError what="accounts" error={res.error} />;
    return <Loading what="accounts" />;
  }

  const toggle = (name: string) => {
    const s = new Set(effectiveOpen);
    if (s.has(name)) s.delete(name);
    else s.add(name);
    setExpanded(s);
  };

  return (
    <div className="accounts-view">
      <div className="toolbar" role="search" aria-label="Search accounts">
        <label className="search">
          <span className="sr-only">Search accounts and users</span>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <input type="search" value={q} placeholder="Account, organisation or user…" onChange={(e) => setQ(e.target.value)} spellCheck={false} />
        </label>
        <button type="button" className="btn ghost" onClick={() => setExpanded(new Set(allAccountNames(roots)))}>
          Expand all
        </button>
        <button type="button" className="btn ghost" onClick={() => setExpanded(new Set())}>
          Collapse all
        </button>
        <span className="toolbar-count num">{match ? `${fmtInt(match.hits.size)} matching accounts` : `${fmtInt(allAccountNames(roots).length)} accounts`}</span>
      </div>
      {!roots.length ? (
        <Empty title="No accounts">The accounting database is not available for this cluster, or it has no accounts.</Empty>
      ) : (
        <div className="atree" role="tree" aria-label="Accounts" onKeyDown={(e) => treeKey(e, toggle)}>
          <div className="arow ahead" aria-hidden="true">
            <span>Account</span>
            <span className="num">Running</span>
            <span className="num">Pending</span>
            <span className="num">CPUs</span>
            <span className="num">GPUs</span>
          </div>
          {rows.map((r) => (
            <AccountRow
              key={r.account.name}
              row={r}
              open={effectiveOpen.has(r.account.name)}
              hit={match?.hits.has(r.account.name) ?? false}
              q={deferredQ.trim().toLowerCase()}
              onToggle={() => toggle(r.account.name)}
              clusterId={cluster.id}
            />
          ))}
          {match && !rows.length ? <Empty title="No match">Nothing matches “{deferredQ}”.</Empty> : null}
        </div>
      )}
    </div>
  );
}

function AccountRow(props: { row: FlatRow; open: boolean; hit: boolean; q: string; onToggle: () => void; clusterId: string }) {
  const { row, open } = props;
  const a: Account = row.account;
  const expandable = row.hasChildren || a.users.length > 0;
  const limits = Object.entries(a.limits ?? {}).filter(([, v]) => v !== null && v !== undefined && v !== "");
  return (
    <div className={`anode${props.hit ? " hit" : ""}`} data-account={a.name} role="treeitem" aria-expanded={expandable ? open : undefined} aria-level={row.depth + 1} aria-selected={false}>
      <div className="arow" style={{ paddingLeft: 8 + row.depth * 20 }}>
        <span className="aname">
          {expandable ? (
            <button type="button" className={`twisty${open ? " open" : ""}`} onClick={props.onToggle} aria-label={`${open ? "Collapse" : "Expand"} ${a.name}`}>
              <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
                <path d="M4 2.5L8 6l-4 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          ) : (
            <span className="twisty-space" />
          )}
          <a className="alink" href={buildHash(props.clusterId, "jobs", { account: a.name })} title={`Jobs of account ${a.name}`}>
            {a.name}
          </a>
          {a.organization && a.organization !== a.description ? <span className="aorg">{a.organization}</span> : null}
          {a.description && a.description !== a.name ? <span className="adesc trunc">{a.description}</span> : null}
          {!open && row.descendants ? <span className="pill">{row.descendants} sub</span> : null}
          {row.subtreeUsers ? <span className="pill">{row.subtreeUsers} users</span> : null}
        </span>
        <Live n={a.live.running_jobs} />
        <Live n={a.live.pending_jobs} />
        <Live n={a.live.cpus} />
        <Live n={a.live.gpus} />
      </div>
      {open && (limits.length || a.users.length) ? (
        <div className="adetail" style={{ paddingLeft: 38 + row.depth * 20 }}>
          {limits.length ? <LimitList limits={a.limits} /> : null}
          {a.users.length ? (
            <ul className="ausers" aria-label={`Users of ${a.name}`}>
              {a.users.map((u) => {
                const hit = props.q && u.name.toLowerCase().includes(props.q);
                const ul = Object.keys(u.limits ?? {}).length;
                return (
                  <li key={u.name} className={hit ? "hit" : ""}>
                    <a href={buildHash(props.clusterId, "jobs", { user: u.name, account: a.name })} title={`Jobs of ${u.name} in ${a.name}`}>
                      {u.name}
                    </a>
                    {u.default_qos ? <span className="dim"> · {u.default_qos}</span> : null}
                    {ul ? <span className="dim" title={limitText(u.limits)}> · limits</span> : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Live({ n }: { n: number }) {
  return <span className={`num alive${n ? "" : " zero"}`}>{fmtInt(n)}</span>;
}

function limitText(l: Limits): string {
  return Object.entries(l)
    .map(([k, v]) => {
      const l = fmtLimit(k, v);
      return `${l.label}: ${l.value}`;
    })
    .join("\n");
}

function LimitList({ limits }: { limits: Limits }) {
  return (
    <ul className="limits" aria-label="Limits">
      {Object.entries(limits).map(([k, v]) => {
        const l = fmtLimit(k, v);
        return (
          <li key={k}>
            <span className="lk">{l.label}</span>
            <span className="lv num">{l.value}</span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Keyboard navigation over the account links: Up/Down move between accounts, Right expands
 * (or moves to the first child), Left collapses (or moves to the parent), Home/End jump.
 */
function treeKey(e: KeyboardEvent<HTMLDivElement>, toggle: (name: string) => void) {
  const node = (e.target as HTMLElement).closest<HTMLElement>(".anode");
  if (!node || !(e.target as HTMLElement).classList.contains("alink")) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>(".anode")];
  const i = all.indexOf(node);
  const level = Number(node.getAttribute("aria-level"));
  const expanded = node.getAttribute("aria-expanded");
  const focusAt = (j: number) => all[j]?.querySelector<HTMLElement>(".alink")?.focus();
  const name = node.dataset.account ?? "";
  switch (e.key) {
    case "ArrowDown":
      focusAt(Math.min(all.length - 1, i + 1));
      break;
    case "ArrowUp":
      focusAt(Math.max(0, i - 1));
      break;
    case "Home":
      focusAt(0);
      break;
    case "End":
      focusAt(all.length - 1);
      break;
    case "ArrowRight":
      if (expanded === "false") toggle(name);
      else if (expanded === "true" && Number(all[i + 1]?.getAttribute("aria-level")) > level) focusAt(i + 1);
      break;
    case "ArrowLeft":
      if (expanded === "true") toggle(name);
      else {
        for (let j = i - 1; j >= 0; j--) {
          if (Number(all[j]?.getAttribute("aria-level")) < level) {
            focusAt(j);
            break;
          }
        }
      }
      break;
    default:
      return;
  }
  e.preventDefault();
}
