import { register } from "node:module";
import { pathToFileURL } from "node:url";

const hookCode = `
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const rootDir = ${JSON.stringify(process.cwd())};

function tryResolveTs(filePath) {
  for (const ext of ["", ".ts", ".tsx", ".mjs", ".js"]) {
    const candidate = filePath + ext;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return pathToFileURL(candidate).href;
    }
  }
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "next/server") {
    return nextResolve("next/server.js", context);
  }
  if (specifier.startsWith("@/")) {
    const abs = path.join(rootDir, "src", specifier.slice(2));
    const resolved = tryResolveTs(abs);
    if (resolved) return { url: resolved, shortCircuit: true };
  }
  if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:")) {
    const parentDir = path.dirname(new URL(context.parentURL).pathname.replace(/^\\/([A-Za-z]:)/, "$1"));
    const abs = path.resolve(parentDir, specifier);
    const resolved = tryResolveTs(abs);
    if (resolved) return { url: resolved, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
`;

register("data:text/javascript," + encodeURIComponent(hookCode), pathToFileURL("./"));
