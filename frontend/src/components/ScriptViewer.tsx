import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useJobScript, loadScript } from "../api/script";
import { classifyLines, SCRIPT_REASON_TEXT, scriptFileName, type LineKind } from "../lib/script";
import { fmtInt } from "../lib/format";

/**
 * "Script" section of the job drawer. Nothing is fetched until the user asks for it,
 * because the backend looks the script up in accounting on every request.
 */
export function ScriptSection(props: { clusterId: string; jobId: string }) {
  const [open, setOpen] = useState(false);
  const regionId = useId();
  const state = useJobScript(props.clusterId, props.jobId, open);

  return (
    <section className="dsec">
      <h3>
        <span>Script</span>
        <button type="button" className="btn small" aria-expanded={open} aria-controls={regionId} onClick={() => setOpen((v) => !v)}>
          {open ? "Hide script" : "Show script"}
        </button>
      </h3>
      <div id={regionId} hidden={!open}>
        {!open ? null : state.status === "idle" || state.status === "loading" ? (
          <div className="loading small" role="status">
            <span className="spinner" aria-hidden="true" />
            Looking up the script…
          </div>
        ) : state.status === "error" ? (
          <div className="script-msg err" role="alert">
            <p>Could not load the script. {state.error}</p>
            <button type="button" className="btn small" onClick={() => loadScript(props.clusterId, props.jobId)}>
              Try again
            </button>
          </div>
        ) : state.data.script === null ? (
          <div className={`script-msg${state.data.reason === "unavailable" ? " warn" : ""}`} role="status">
            <p>{SCRIPT_REASON_TEXT[state.data.reason ?? ""] ?? "No script is available for this job."}</p>
            {state.data.reason === "unavailable" ? (
              <ReloadButton clusterId={props.clusterId} jobId={props.jobId} />
            ) : null}
          </div>
        ) : (
          <ScriptView script={state.data.script} jobId={props.jobId} />
        )}
      </div>
    </section>
  );
}

/** "unavailable" is a successful response, so the cached entry has to be dropped to retry. */
function ReloadButton(props: { clusterId: string; jobId: string }) {
  return (
    <button type="button" className="btn small" onClick={() => loadScript(props.clusterId, props.jobId, true)}>
      Try again
    </button>
  );
}

const KIND_LABEL: Partial<Record<LineKind, string>> = {
  ignored: "ignored by sbatch: it comes after the first command",
};

function ScriptView(props: { script: string; jobId: string }) {
  const lines = useMemo(() => classifyLines(props.script), [props.script]);
  const [copyMsg, setCopyMsg] = useState("");
  const box = useRef<HTMLDivElement>(null);
  // The section sits at the bottom of the drawer: bring the script into view once it arrives.
  useEffect(() => {
    box.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const width = Math.max(...lines.map((l) => l.text.length));

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.script);
      setCopyMsg("Copied");
    } catch {
      // Clipboard API refused (permissions, insecure context): select the text instead.
      const code = box.current?.querySelector("code");
      if (code) {
        const range = document.createRange();
        range.selectNodeContents(code);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
      setCopyMsg("Copy blocked by the browser: the text is selected, press Ctrl+C / Cmd+C");
    }
    window.setTimeout(() => setCopyMsg(""), 4000);
  };

  const download = () => {
    // A temporary blob: link inside the drawer (the rest of the page is inert while it is open).
    const url = URL.createObjectURL(new Blob([props.script], { type: "text/x-shellscript" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = scriptFileName(props.jobId);
    a.hidden = true;
    (box.current ?? document.body).appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  return (
    <div className="script-wrap">
      <div className="script-bar">
        <span className="dim num">
          {fmtInt(lines.length)} lines · {fmtInt(width)} columns
        </span>
        <span className="script-actions">
          <span className="script-copied" role="status" aria-live="polite">
            {copyMsg}
          </span>
          <button type="button" className="btn small" onClick={() => void copy()}>
            Copy
          </button>
          <button type="button" className="btn small" onClick={download}>
            Download
          </button>
        </span>
      </div>
      <div className="script" ref={box} tabIndex={0} role="region" aria-label={`Batch script, ${lines.length} lines`}>
        <pre>
          <code>
            {lines.map((l, i) => (
              <span key={i} className={`sl k-${l.kind}`} title={KIND_LABEL[l.kind]}>
                {l.kind === "sbatch" || l.kind === "ignored" ? (
                  <>
                    <span className="kw">#SBATCH</span>
                    {l.text.slice(7)}
                  </>
                ) : (
                  l.text
                )}
                {"\n"}
              </span>
            ))}
          </code>
        </pre>
      </div>
    </div>
  );
}
