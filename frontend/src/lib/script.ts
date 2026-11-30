// Batch script display helpers: per-line classification for light syntax cues.

export type LineKind = "shebang" | "sbatch" | "ignored" | "comment" | "blank" | "code";

/**
 * Classifies each line of a batch script the way sbatch reads it:
 * - "shebang": "#!" on the first line;
 * - "sbatch": "#SBATCH" directives before the first command (sbatch only honours those);
 * - "ignored": "#SBATCH" lines after the first command (sbatch skips them, worth seeing);
 * - "comment": other lines starting with "#" (leading spaces allowed);
 * - "blank" and "code" for the rest.
 */
export function classifyLines(script: string): { text: string; kind: LineKind }[] {
  const lines = splitLines(script);
  let seenCommand = false;
  return lines.map((text, i) => {
    let kind: LineKind;
    if (i === 0 && text.startsWith("#!")) kind = "shebang";
    else if (/^#SBATCH(\s|$)/.test(text)) kind = seenCommand ? "ignored" : "sbatch";
    else if (/^\s*#/.test(text)) kind = "comment";
    else if (!text.trim()) kind = "blank";
    else {
      kind = "code";
      seenCommand = true;
    }
    return { text, kind };
  });
}

/** Splits on \n, \r\n or \r; a single trailing newline does not add an empty last line. */
export function splitLines(script: string): string[] {
  const lines = script.split(/\r\n|\r|\n/);
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

export const SCRIPT_REASON_TEXT: Record<string, string> = {
  disabled: "Job scripts are hidden by the administrator of this dashboard.",
  not_stored:
    "No script is stored for this job. Either this cluster does not keep job scripts in accounting, or the job has none (for example an interactive allocation).",
  unavailable: "The accounting database could not be reached just now, so the script could not be looked up. Try again in a moment.",
};

/** File name offered for download. */
export function scriptFileName(jobId: number | string): string {
  return `job-${String(jobId).replace(/[^\w.-]/g, "_")}.sh`;
}
