import type { OutputRevision } from "@veyra/contracts";

export function formatPostExport(
  revision: OutputRevision,
  format: "md" | "txt",
): { filename: string; blob: Blob } {
  const extension = format;
  const text = format === "md" ? revision.text : toPlainText(revision.text);
  return {
    filename: `topic-${revision.topicId}-post-r${revision.version}.${extension}`,
    blob: new Blob([text], {
      type:
        format === "md"
          ? "text/markdown;charset=utf-8"
          : "text/plain;charset=utf-8",
    }),
  };
}

function toPlainText(source: string): string {
  // Keep each exact line terminator, including a final line ending, intact.
  return source.replace(/[^\r\n]*(?:\r\n|\r|\n|$)/g, (line) => {
    if (line === "") return "";
    const terminator = line.match(/(?:\r\n|\r|\n)$/)?.[0] ?? "";
    let content = line.slice(0, line.length - terminator.length);
    content = content.replace(/^#{1,6} /, "");
    return convertLine(content) + terminator;
  });
}

function convertLine(line: string): string {
  const output: string[] = [];
  let index = 0;
  while (index < line.length) {
    const remaining = line.slice(index);
    const link = /^\[([^\x5B\x5D]+)\]\((https?:\/\/[^\s()]+)\)/.exec(remaining);
    if (link) {
      output.push(`${link[1]} (${link[2]})`);
      index += link[0].length;
      continue;
    }

    const url = /^https?:\/\/[^\s]+/.exec(remaining);
    if (url) {
      output.push(url[0]);
      index += url[0].length;
      continue;
    }

    // Any bracket syntax that did not match the supported link form makes this
    // line unsupported; retain it literally rather than partially converting.
    if (line[index] === "[" || line[index] === "]") return line;

    const emphasis = /^(\*\*([A-Za-z0-9_]+)\*\*|\*([A-Za-z0-9_]+)\*|`([A-Za-z0-9_]+)`)/.exec(remaining);
    if (emphasis) {
      output.push(emphasis[2] ?? emphasis[3] ?? emphasis[4]);
      index += emphasis[0].length;
      continue;
    }
    output.push(line[index]);
    index += 1;
  }
  return output.join("");
}
