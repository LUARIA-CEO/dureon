// oxlint-disable t3code/no-global-process-runtime -- a standalone CI script with no Effect runtime.
// Opens a released installer on this runner and checks that the app window
// renders and that its own server answers. Usage: node fork-smoke-open.mjs <dir>
// where <dir> holds exactly one downloaded release file. Writes smoke-out/.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const PORT = 9347;
const platform = NodeOS.platform();
const OPERATOR_HOST = "collect.dureon.ai";
const downloads = NodePath.resolve(process.argv[2] ?? "dl");
const outDir = NodePath.resolve("smoke-out");
NodeFS.mkdirSync(outDir, { recursive: true });
const notes = [];
const note = (line) => {
  notes.push(line);
  console.log(line);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const run = (command, args, options = {}) =>
  NodeChildProcess.spawnSync(command, args, { encoding: "utf8", ...options });
const describeRun = (label, result) =>
  note(`${label}: exit ${result.status}\n${`${result.stdout ?? ""}${result.stderr ?? ""}`.trim()}`);

const file = NodeFS.readdirSync(downloads)
  .map((name) => NodePath.join(downloads, name))
  .find((path) => /\.(dmg|AppImage|exe)$/.test(path));
if (file === undefined) throw new Error(`no installer in ${downloads}`);
note(`file: ${NodePath.basename(file)} (${NodeFS.statSync(file).size} bytes)`);
note(`os: ${NodeOS.platform()} ${NodeOS.release()} ${NodeOS.arch()}`);

const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "smoke-home-"));
const children = [];
const spawnApp = (command, args, extraEnv = {}) => {
  const log = NodeFS.openSync(NodePath.join(outDir, `app-${children.length}.log`), "w");
  const child = NodeChildProcess.spawn(command, [...args, `--remote-debugging-port=${PORT}`], {
    env: { ...process.env, T3CODE_HOME: home, ...extraEnv },
    stdio: ["ignore", log, log],
    detached: platform !== "win32",
  });
  children.push(child);
  return child;
};
const stop = (child) => {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (platform === "win32") run("taskkill", ["/PID", String(child.pid), "/T", "/F"]);
  else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // The group is already gone.
    }
  }
};

const pageTarget = async (timeoutMs, child) => {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (child.exitCode !== null) return undefined;
    try {
      const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = targets.find((t) => t.type === "page" && !t.url.startsWith("devtools:"));
      if (page !== undefined) return page;
    } catch {
      // The app is not listening yet.
    }
    await sleep(1000);
  }
  return undefined;
};

const connect = (wsUrl) =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl);
    const pending = new Map();
    let nextId = 0;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      const waiter = pending.get(message.id);
      if (waiter === undefined) return;
      pending.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.message));
      else waiter.resolve(message.result);
    });
    socket.addEventListener("error", () => reject(new Error("devtools socket failed")));
    socket.addEventListener("open", () =>
      resolve({
        send: (method, params = {}) =>
          new Promise((res, rej) => {
            const id = ++nextId;
            pending.set(id, { resolve: res, reject: rej });
            socket.send(JSON.stringify({ id, method, params }));
          }),
        close: () => socket.close(),
      }),
    );
  });

const evaluate = async (cdp, expression) =>
  (await cdp.send("Runtime.evaluate", { expression, returnByValue: true })).result.value;
const waitForText = async (cdp, test, timeoutMs) => {
  const until = Date.now() + timeoutMs;
  let text = "";
  while (Date.now() < until) {
    text = String((await evaluate(cdp, "document.body ? document.body.innerText : ''")) ?? "");
    if (test(text)) return text;
    await sleep(1000);
  }
  return text;
};
const screenshot = async (cdp, name) => {
  const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
  NodeFS.writeFileSync(NodePath.join(outDir, name), Buffer.from(shot.data, "base64"));
};

// Returns true when the window rendered and settings showed the built-in server.
const probe = async (child, label) => {
  const target = await pageTarget(120_000, child);
  if (target === undefined) {
    note(`${label}: no window (exit code ${child.exitCode})`);
    return false;
  }
  note(`${label}: window at ${target.url}`);
  const cdp = await connect(target.webSocketDebuggerUrl);
  try {
    const first = await waitForText(cdp, (text) => text.trim().length > 20, 90_000);
    note(`${label}: first screen: ${first.replace(/\s+/g, " ").slice(0, 300)}`);
    note(`${label}: user agent: ${await evaluate(cdp, "navigator.userAgent")}`);
    await screenshot(cdp, "first.png");
    await evaluate(cdp, 'location.hash = "#/settings/donation"');
    const settings = await waitForText(cdp, (text) => text.includes(OPERATOR_HOST), 60_000);
    await screenshot(cdp, "settings.png");
    const found = settings.includes(OPERATOR_HOST);
    note(`${label}: settings shows ${OPERATOR_HOST}: ${found}`);
    if (!found) note(`${label}: settings text: ${settings.replace(/\s+/g, " ").slice(0, 400)}`);
    return first.trim().length > 20 && found;
  } finally {
    cdp.close();
  }
};

let ok = false;
try {
  if (platform === "darwin") {
    const mount = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "smoke-dmg-"));
    describeRun(
      "hdiutil attach",
      run("hdiutil", ["attach", "-nobrowse", "-mountpoint", mount, file]),
    );
    const appName = NodeFS.readdirSync(mount).find((name) => name.endsWith(".app"));
    if (appName === undefined) throw new Error("no .app in the disk image");
    const app = NodePath.join(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "smoke-app-")),
      appName,
    );
    describeRun("copy", run("cp", ["-R", NodePath.join(mount, appName), app]));
    run("hdiutil", ["detach", mount]);
    describeRun("codesign", run("codesign", ["-dv", "--verbose=2", app]));
    describeRun("codesign verify", run("codesign", ["--verify", "--deep", "--strict", app]));
    describeRun("gatekeeper", run("spctl", ["-a", "-vv", "-t", "exec", app]));
    const binDir = NodePath.join(app, "Contents", "MacOS");
    const bin = NodeFS.readdirSync(binDir).map((name) => NodePath.join(binDir, name))[0];
    describeRun("architecture", run("file", [bin]));
    ok = await probe(spawnApp(bin, []), "launch");
  } else if (platform === "linux") {
    NodeFS.chmodSync(file, 0o755);
    const display = ":99";
    const xvfb = NodeChildProcess.spawn("Xvfb", [display, "-screen", "0", "1440x900x24"], {
      stdio: "ignore",
      detached: true,
    });
    children.push(xvfb);
    await sleep(2000);
    const env = { DISPLAY: display };
    // A person who double-clicks the file gets the first attempt. The second
    // shows whether the sandbox was what stopped it.
    const plain = spawnApp(file, [], env);
    ok = await probe(plain, "launch");
    if (!ok) {
      stop(plain);
      await sleep(2000);
      note("retrying with --no-sandbox");
      const relaxed = spawnApp(file, ["--no-sandbox"], env);
      const relaxedOk = await probe(relaxed, "launch --no-sandbox");
      note(`opens only with --no-sandbox: ${relaxedOk}`);
    }
  } else {
    describeRun("install", run(file, ["/S"]));
    const programs = NodePath.join(process.env.LOCALAPPDATA ?? "", "Programs");
    const exe = NodeFS.readdirSync(programs, { recursive: true })
      .map((name) => NodePath.join(programs, String(name)))
      .find((path) => /\\Dureon[^\\]*\.exe$/.test(path) && !/Uninstall/i.test(path));
    if (exe === undefined) throw new Error(`no installed app under ${programs}`);
    note(`installed: ${exe}`);
    ok = await probe(spawnApp(exe, []), "launch");
  }
} catch (error) {
  note(`failed: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  for (const child of children.toReversed()) stop(child);
  NodeFS.writeFileSync(NodePath.join(outDir, "notes.txt"), `${notes.join("\n")}\n`, "utf8");
}
process.exit(ok ? 0 : 1);
