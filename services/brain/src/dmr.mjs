// Docker Model Runner: Docker Desktop's built-in model server (llama.cpp on the Mac's GPU, or on
// Linux with Docker Engine). The app downloads the model and sets its context size here, so nobody
// has to type docker commands. API: /models/create (pull), /models (list), /engines/_configure.
const jobs = new Map(); // model → { state, done, total, error, at }

export const isDmr = (baseUrl) => { try { return /^model-runner\.docker\.internal$|^localhost$|^127\.0\.0\.1$/.test(new URL(baseUrl).hostname) && /\/engines(\/|$)/.test(new URL(baseUrl).pathname); } catch { return false; } };
const root = (baseUrl) => { const u = new URL(baseUrl); return `${u.protocol}//${u.host}`; };

// Ollama (the app on this computer, or the container): /api/tags lists, /api/pull downloads.
const ollamaRoot = (baseUrl) => root(baseUrl);
async function ollamaInstalled(baseUrl) {
  const r = await fetch(`${ollamaRoot(baseUrl)}/api/tags`, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`the model server answered ${r.status}`);
  return ((await r.json()).models ?? []).map((m) => m.name ?? m.model).filter(Boolean);
}

/** Models already downloaded in Docker Model Runner. */
export async function installed(baseUrl) {
  if (!isDmr(baseUrl)) return ollamaInstalled(baseUrl);
  const r = await fetch(`${root(baseUrl)}/models`, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`Docker Model Runner answered ${r.status}`);
  const list = await r.json();
  return (Array.isArray(list) ? list : list.models ?? []).flatMap((m) => m.tags ?? [m.id ?? m.name]).filter(Boolean);
}
const has = (list, model) => list.some((t) => t === model || t === `docker.io/${model}` || t.replace(/^docker\.io\//, "") === model || (!model.includes(":") && t.startsWith(`${model}:`)));

/** Room for the workers' instructions and tools: llama.cpp's default (4096) cuts them off. */
const configured = new Set();
export async function configure(baseUrl, model, contextSize = Number(process.env.SLM_CONTEXT ?? 16384)) {
  const key = `${root(baseUrl)}|${model}|${contextSize}`;
  if (configured.has(key)) return;
  const r = await fetch(`${root(baseUrl)}/engines/_configure`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, "context-size": contextSize }), signal: AbortSignal.timeout(20000) });
  // 409: the model is already loaded with these settings; that's fine.
  if (!r.ok && r.status !== 409) throw new Error(`could not set the context size (${r.status}: ${(await r.text()).slice(0, 160)})`);
  configured.add(key);
}

/** Starts (or reports) a download. Returns the job's state. */
export function download(baseUrl, model) {
  const cur = jobs.get(model);
  if (cur && (cur.state === "downloading" || cur.state === "done")) return cur;
  const job = { state: "downloading", done: 0, total: 0, error: null, at: Date.now() };
  jobs.set(model, job);
  (async () => {
    try {
      if (has(await installed(baseUrl), model)) { job.state = "done"; if (isDmr(baseUrl)) await configure(baseUrl, model).catch(() => {}); return; }
      const r = isDmr(baseUrl)
        ? await fetch(`${root(baseUrl)}/models/create`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from: model }) })
        : await fetch(`${ollamaRoot(baseUrl)}/api/pull`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, stream: true }) });
      if (!r.ok) throw new Error(`${r.status}: ${(await r.text()).slice(0, 200)}`);
      // Progress comes as JSON lines: {"type":"progress","total":…,"pulled":…} … {"type":"success"}.
      const dec = new TextDecoder(); let buf = "";
      for await (const chunk of r.body) {
        buf += dec.decode(chunk, { stream: true });
        let i; while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line) continue;
          try {
            const e = JSON.parse(line);
            if (e.type === "error" || e.error) throw new Error(e.message ?? e.error ?? "download failed");
            // Docker: {total, pulled}. Ollama: {total, completed} per layer; the big layer is the model.
            if (e.total && e.total >= job.total) { job.total = e.total; if (e.completed != null) job.done = e.completed; }
            if (e.pulled != null) job.done = e.pulled;
          } catch (err) { if (err instanceof SyntaxError) continue; throw err; }
        }
      }
      if (!has(await installed(baseUrl), model)) throw new Error("the download ended but the model is not listed");
      if (isDmr(baseUrl)) await configure(baseUrl, model).catch(() => {});
      job.state = "done";
    } catch (err) { job.state = "error"; job.error = err.message; }
  })();
  return job;
}
export const status = (model) => jobs.get(model) ?? null;
