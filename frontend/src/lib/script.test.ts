import { describe, expect, it } from "vitest";
import { classifyLines, scriptFileName, splitLines } from "./script";

const kinds = (s: string) => classifyLines(s).map((l) => l.kind);

describe("classifyLines", () => {
  it("recognises shebang, directives, comments, blanks and code", () => {
    const s = ["#!/bin/bash -l", "# a comment", "#SBATCH --nodes=2", "", "  # indented comment", "srun hostname"].join("\n");
    expect(kinds(s)).toEqual(["shebang", "comment", "sbatch", "blank", "comment", "code"]);
  });

  it("only treats #! on the first line as a shebang", () => {
    expect(kinds("echo hi\n#!/bin/sh")).toEqual(["code", "comment"]);
  });

  it("marks #SBATCH after the first command as ignored, like sbatch does", () => {
    expect(kinds("#SBATCH -N 1\nmodule load x\n#SBATCH -N 4")).toEqual(["sbatch", "code", "ignored"]);
  });

  it("does not mistake commented-out or look-alike directives", () => {
    expect(kinds("##SBATCH --mail-type=END\n #SBATCH -N 2\n#SBATCHX\n#SBATCH")).toEqual(["comment", "comment", "comment", "sbatch"]);
  });

  it("keeps the text of each line", () => {
    expect(classifyLines("a\nb").map((l) => l.text)).toEqual(["a", "b"]);
  });
});

describe("splitLines", () => {
  it("handles CRLF, CR and a trailing newline", () => {
    expect(splitLines("a\r\nb\rc\n")).toEqual(["a", "b", "c"]);
    expect(splitLines("")).toEqual([""]);
    expect(splitLines("a\n\n")).toEqual(["a", ""]);
  });
});

describe("scriptFileName", () => {
  it("names the file after the job and keeps it safe", () => {
    expect(scriptFileName(1234)).toBe("job-1234.sh");
    expect(scriptFileName("12_3/x")).toBe("job-12_3_x.sh");
  });
});
