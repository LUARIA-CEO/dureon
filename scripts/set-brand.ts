#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - A one-shot maintenance script; synchronous Node APIs keep it small.
// Renames the product across the tree in one pass. `brand.json` holds the chosen name (empty means
// undecided, so the neutral placeholder shows) and the name currently written in the tree.
//
//   node scripts/set-brand.ts                                  show the current state
//   node scripts/set-brand.ts --name "Dureon" --name-ko "두레온"  rename
//   node scripts/set-brand.ts --clear                          back to the placeholder
//   add --dry-run to count without writing, --force to accept a name already found in the tree
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

interface BrandNames {
  readonly name: string;
  readonly nameKo: string;
}
interface BrandFile extends BrandNames {
  readonly placeholder: BrandNames;
  readonly applied: BrandNames;
}
type Catalog = Record<string, unknown>;

const root = NodePath.resolve(import.meta.dirname, "..");
const brandPath = NodePath.join(root, "brand.json");
const brand: BrandFile = JSON.parse(NodeFS.readFileSync(brandPath, "utf8"));

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const option = (name: string) => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : (args[index + 1] ?? "").trim();
};
const dryRun = flag("--dry-run");
const requested = flag("--clear")
  ? { name: "", nameKo: "" }
  : { name: option("--name"), nameKo: option("--name-ko") };

// The name is written into URLs, identifiers and the regular expressions built below.
const NAME_SHAPE = /^[A-Za-z][A-Za-z0-9]*(?: [A-Za-z0-9]+)*$/;
const NAME_KO_SHAPE = /^[가-힣A-Za-z0-9]+(?: [가-힣A-Za-z0-9]+)*$/;
function usageError(message: string): never {
  console.error(message);
  process.exit(1);
}
if (!flag("--clear")) {
  if (
    requested.name !== undefined &&
    (requested.name.length > 40 || !NAME_SHAPE.test(requested.name))
  ) {
    usageError(
      '--name needs English letters and digits, starting with a letter, with single spaces between words (for example "Dureon").',
    );
  }
  if (
    requested.nameKo !== undefined &&
    (requested.nameKo.length > 40 || !NAME_KO_SHAPE.test(requested.nameKo))
  ) {
    usageError(
      '--name-ko needs Korean or English letters and digits, with single spaces between words (for example "두레온").',
    );
  }
}
// An empty applied name would match everywhere and rewrite the whole tree.
if (!NAME_SHAPE.test(brand.applied.name) || !NAME_KO_SHAPE.test(brand.applied.nameKo)) {
  usageError("brand.json: `applied` must hold the name that is written in the tree now.");
}

if (requested.name === undefined && requested.nameKo === undefined) {
  console.log(
    [
      `name:    ${brand.name === "" ? "(not decided)" : brand.name}`,
      `nameKo:  ${brand.nameKo === "" ? "(not decided)" : brand.nameKo}`,
      `in tree: ${brand.applied.name} / ${brand.applied.nameKo}`,
      "",
      'Rename with: node scripts/set-brand.ts --name "<English name>" --name-ko "<Korean name>"',
    ].join("\n"),
  );
  process.exit(0);
}

const chosen: BrandNames = {
  name: requested.name ?? brand.name,
  nameKo: requested.nameKo ?? brand.nameKo,
};
const target: BrandNames = {
  name: chosen.name === "" ? brand.placeholder.name : chosen.name,
  nameKo: chosen.nameKo === "" ? brand.placeholder.nameKo : chosen.nameKo,
};

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const words = (name: string) => name.trim().split(/\s+/);

// A multi-word name also appears URL-encoded, dashed and wrapped across JSX lines.
const SEPARATOR = "(?:\\s+|%20|-)";
// The name may follow an escape (`\nDureon`) and may take a lowercase ending (Swedish `Dureons`).
const latinPattern = new RegExp(
  `(?:(?<![A-Za-z0-9_])|(?<=\\\\[nrt])|(?<=\\\\u[0-9a-fA-F]{4}))${words(brand.applied.name)
    .map(escapeRegExp)
    .join(`(${SEPARATOR})`)}(?![A-Z0-9_])`,
  "g",
);
const PARTICLES = ["은", "는", "이", "가", "을", "를", "과", "와", "으로", "로"];
const koreanPattern = new RegExp(
  `${words(brand.applied.nameKo).map(escapeRegExp).join("(?:\\s+|-)")}(?:(${PARTICLES.join("|")})(?![가-힣]))?`,
  "g",
);

// Korean particles depend on whether the name ends in a final consonant.
function particleFor(name: string, particle: string): string {
  const code = name.charCodeAt(name.length - 1) - 0xac00;
  if (code < 0 || code >= 11172) return particle;
  const final = code % 28;
  const pair = [
    ["은", "는"],
    ["이", "가"],
    ["을", "를"],
    ["과", "와"],
    ["으로", "로"],
  ].find((forms) => forms.includes(particle));
  if (pair === undefined) return particle;
  if (pair[1] === "로") return final === 0 || final === 8 ? "로" : "으로";
  return final === 0 ? pair[1]! : pair[0]!;
}

let hits = 0;
function rename(text: string): string {
  const targetWords = words(target.name);
  // A one-word name has no separator group, so the second argument is then the match offset.
  const latin = text.replace(latinPattern, (_match, firstSeparator: unknown) => {
    hits += 1;
    const separator =
      typeof firstSeparator === "string" && !/^\s+$/.test(firstSeparator) ? firstSeparator : " ";
    return targetWords.join(separator);
  });
  return latin.replace(koreanPattern, (_match, particle: string | undefined) => {
    hits += 1;
    return target.nameKo + (particle === undefined ? "" : particleFor(target.nameKo, particle));
  });
}

function mapLeaves(value: unknown, fn: (leaf: string) => string): unknown {
  if (typeof value === "string") return fn(value);
  if (Array.isArray(value)) return value.map((item) => mapLeaves(item, fn));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, mapLeaves(item, fn)]),
    );
  }
  return value;
}
function flatten(value: unknown): string {
  const parts: Array<string> = [];
  mapLeaves(value, (leaf) => {
    parts.push(leaf);
    return leaf;
  });
  // Joined without a separator: a reformatted JSX message splits the same sentence differently.
  return parts.join("").replace(/\s+/g, " ").toLowerCase();
}

const SKIPPED = new Set([
  "brand.json",
  "scripts/set-brand.ts",
  "docs/UPSTREAM_README.md",
  "pnpm-lock.yaml",
  "LICENSE",
  "TRADEMARK.md",
]);
const BINARY =
  /\.(png|jpe?g|gif|webp|ico|icns|woff2?|ttf|otf|mp4|mov|webm|zip|gz|pdf|sqlite|node|wasm)$/i;
const CATALOG = /^apps\/[^/]+\/src\/i18n\/translations\/[^/]+\.json$/;

// Tracked files only: notes, build output and other untracked files are not this script's to edit.
const listed = NodeChildProcess.spawnSync("git", ["ls-files", "-z"], {
  cwd: root,
  encoding: "utf8",
  maxBuffer: 256 * 1024 * 1024,
});
if (listed.status !== 0) {
  console.error(`git ls-files failed:\n${listed.stderr}`);
  process.exit(1);
}
const files = listed.stdout
  .split("\u0000")
  .filter(
    (file) =>
      file !== "" && !SKIPPED.has(file) && !file.startsWith(".repos/") && !BINARY.test(file),
  );

const readText = (file: string): string | null => {
  const path = NodePath.join(root, file);
  if (!NodeFS.existsSync(path) || !NodeFS.statSync(path).isFile()) return null;
  const text = NodeFS.readFileSync(path, "utf8");
  return text.includes("\u0000") ? null : text;
};

// A name that already occurs in the tree could not be told apart from the product name later.
if (!flag("--force")) {
  const fresh = [
    target.name === brand.applied.name ? null : target.name,
    target.nameKo === brand.applied.nameKo ? null : target.nameKo,
  ].filter((name) => name !== null);
  for (const name of fresh) {
    const found = files.find((file) => readText(file)?.includes(name));
    if (found !== undefined) {
      console.error(`"${name}" already occurs in ${found}. Pick another name or pass --force.`);
      process.exit(1);
    }
  }
}

const translationApps = NodeFS.readdirSync(NodePath.join(root, "apps")).filter((app) =>
  NodeFS.existsSync(NodePath.join(root, "apps", app, "src/i18n/translations/en.json")),
);
const translationsDir = (app: string) => NodePath.join(root, "apps", app, "src/i18n/translations");
const readCatalogs = (app: string): Map<string, Catalog> =>
  new Map(
    NodeFS.readdirSync(translationsDir(app))
      .filter((file) => file.endsWith(".json"))
      .map((file) => [
        file,
        JSON.parse(
          NodeFS.readFileSync(NodePath.join(translationsDir(app), file), "utf8"),
        ) as Catalog,
      ]),
  );
const catalogsBefore = new Map(translationApps.map((app) => [app, readCatalogs(app)]));

const changed: Array<string> = [];
for (const file of files) {
  if (CATALOG.test(file)) continue;
  const text = readText(file);
  if (text === null) continue;
  const next = rename(text);
  if (next === text) continue;
  changed.push(file);
  if (!dryRun) NodeFS.writeFileSync(NodePath.join(root, file), next);
}
console.log(`${dryRun ? "would change" : "changed"} ${changed.length} files, ${hits} places`);

let failed = false;
const formatter = NodePath.join(root, "node_modules/vite-plus/bin/vp");
function format(paths: ReadonlyArray<string>): void {
  const formattable = paths.filter((file) => /\.(ts|tsx|mts|cts|js|mjs|cjs|jsx|json)$/.test(file));
  if (dryRun || formattable.length === 0) return;
  if (!NodeFS.existsSync(formatter)) {
    failed = true;
    console.error("vp is not installed, so the changed files were not formatted.");
    return;
  }
  for (let start = 0; start < formattable.length; start += 100) {
    const formatted = NodeChildProcess.spawnSync(
      process.execPath,
      [formatter, "fmt", ...formattable.slice(start, start + 100)],
      { cwd: root, encoding: "utf8" },
    );
    if (formatted.status !== 0) {
      failed = true;
      console.error(`vp fmt failed\n${formatted.stdout}${formatted.stderr}`);
    }
  }
}
// A shorter or longer name moves line breaks. Sources are formatted before the catalogs are
// generated, because rewrapped JSX text is a different message with a different key.
format(changed);

// Catalog keys are hashes of the English message, so a renamed message gets a new key. `gt generate`
// writes the new keys; the translations are then carried over from the old keys.
const gtBinary = translationApps
  .map((app) => NodePath.join(root, "apps", app, "node_modules/gt/bin/main.js"))
  .find((path) => NodeFS.existsSync(path));
for (const app of translationApps) {
  const before = catalogsBefore.get(app)!;
  const enBefore = before.get("en.json")!;
  const beforeHits = hits;
  for (const catalog of before.values()) mapLeaves(catalog, rename);
  if (hits === beforeHits) continue;
  if (dryRun) {
    console.log(`apps/${app}: would re-key its catalogs (${hits - beforeHits} places)`);
    continue;
  }
  if (gtBinary === undefined) {
    failed = true;
    console.error(`apps/${app}: the gt CLI is not installed, so its catalogs were not re-keyed.`);
    continue;
  }
  const generated = NodeChildProcess.spawnSync(process.execPath, [gtBinary, "generate"], {
    cwd: NodePath.join(root, "apps", app),
    encoding: "utf8",
  });
  if (generated.status !== 0) {
    failed = true;
    console.error(`apps/${app}: gt generate failed\n${generated.stdout}${generated.stderr}`);
    continue;
  }
  const after = readCatalogs(app);
  const enAfter = after.get("en.json")!;
  const added = new Map<string, Array<string>>();
  for (const key of Object.keys(enAfter)) {
    if (key in enBefore) continue;
    const text = flatten(enAfter[key]);
    added.set(text, [...(added.get(text) ?? []), key]);
  }
  const pairs: Array<readonly [string, string]> = [];
  let unmatched = 0;
  for (const key of Object.keys(enBefore)) {
    if (key in enAfter) continue;
    const next = added.get(flatten(mapLeaves(enBefore[key], rename)))?.shift();
    if (next === undefined) unmatched += 1;
    else pairs.push([key, next]);
  }
  for (const [file, catalog] of after) {
    if (file === "en.json") continue;
    const old = before.get(file) ?? {};
    for (const [oldKey, newKey] of pairs) {
      if (oldKey in old) catalog[newKey] = old[oldKey];
    }
    const renamed = mapLeaves(catalog, rename);
    NodeFS.writeFileSync(
      NodePath.join(translationsDir(app), file),
      `${JSON.stringify(renamed, null, 2)}\n`,
    );
  }
  format([...after.keys()].map((file) => `apps/${app}/src/i18n/translations/${file}`));
  console.log(
    `apps/${app}: carried ${pairs.length} translations to new keys, ${unmatched} left in English`,
  );
  if (unmatched > 0) failed = true;
}

if (failed) {
  // brand.json keeps the old name so that the same command, run again, finishes the catalogs.
  console.error(
    "Not finished. Fix the error above and run the same command again with --force. brand.json was left unchanged.",
  );
  process.exitCode = 1;
} else if (!dryRun) {
  const next: BrandFile = { ...chosen, placeholder: brand.placeholder, applied: target };
  NodeFS.writeFileSync(brandPath, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`brand.json: ${target.name} / ${target.nameKo}`);
  if (changed.length > 0) {
    console.log(
      "The text sent to agents changed length. In apps/server run `vp test run src/provider/AgentContextBudget.test.ts` and copy the measured values into src/provider/agentContextBudget.json.",
    );
  }
}
