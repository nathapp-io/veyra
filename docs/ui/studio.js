const paths = {
  topics: "M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v6H3zM14 15h7v6h-7z",
  list: "M8 5h13M8 12h13M8 19h13M3 5h.1M3 12h.1M3 19h.1",
  review: "M20 11a9 9 0 1 1-6-8M9 11l3 3 9-10",
  media:
    "M3 4h18v16H3zM3 17l5-5 4 4 5-6 4 4M10 9a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0",
  jobs: "M4 6h15M4 12h11M4 18h7M18 14l4 3-4 3z",
  archive: "M2 4h20v5H2zM4 9v11h16V9M10 13h4",
  settings:
    "M4 7h8m4 0h4M4 17h3m4 0h9M16 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M11 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  plus: "M5 12h14M12 5v14",
  x: "M6 6l12 12M6 18 18 6",
  next: "M9 6l6 6-6 6",
  back: "M15 6l-6 6 6 6",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  post: "M5 2h9l5 5v15H5zM14 2v6h5M9 12h6M9 16h5",
  video: "M3 6h12v12H3zM15 10l6-4v12l-6-4z",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
  more: "M5 12h.1M12 12h.1M19 12h.1",
  book: "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14",
  spark:
    "M11 3Q11 12 2 12Q11 12 11 21Q11 12 20 12Q11 12 11 3M19 2v5m-2.5-2.5h5",
  menu: "M3 5h18M3 12h18M3 19h18",
  download: "M12 3v13m-5-5 5 5 5-5M4 16v5h16v-5",
  play: "M6 3v18l14-9z",
  pause: "M8 4v16M16 4v16",
  edit: "M3 21l1-5L17 3l4 4L8 20zM14 6l4 4",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3",
  sort: "M8 4v16m-4-4 4 4 4-4m4 4V4m-4 4 4-4 4 4",
};
const $ = (id) => document.getElementById(id),
  esc = (s) =>
    String(s ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
const icon = (k) =>
  k
    ? `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[k]}" ${k === "more" ? 'style="stroke-width:4"' : ""}/></svg>`
    : "";
const btn = (label, action, i = "", cls = "") =>
  `<button type="button" class="${cls}" onclick="${action}">${icon(i)}${esc(label)}</button>`;
const square = (label, i, action, cls = "") =>
  `<button class="square ${cls}" type="button" title="${label}" aria-label="${label}" onclick="${action}">${icon(i)}</button>`;
const options = (items, value) =>
  items
    .map((x) => `<option ${x === value ? "selected" : ""}>${esc(x)}</option>`)
    .join("");
const tabs = (items, current, method) =>
  `<div class="tabs">${items.map((x) => `<button aria-pressed="${current === x}" class="${current === x ? "selected" : ""}" onclick="${method}('${x}')">${x}</button>`).join("")}</div>`;
const visual = (t, extra = "") =>
  `<div class="art">${illustration(t.id)}${extra}</div>`;
const title = (text, actions = "") =>
  `<div class="between heading"><h1>${esc(text)}</h1><div class="actions">${actions}</div></div>`;
const label = (text, cls = "") =>
  `<span class="pill ${cls}"><i class="dot"></i>${esc(text)}</span>`;
const states = {
  Approved: "good",
  "In review": "warm",
  Draft: "link",
  Research: "muted",
  Rendering: "gold",
  Recheck: "gold",
  "Changes requested": "warm",
};
const steps = ["Hook", "Setup", "Change", "Result", "Takeaway"];
const sample =
  "A 1,000 KB image became a 600 KB WebP file. That saved 400 KB, or 40% of the original file size.\n\nSubtract the new size from the original, then divide by the original size. In this example, 400 ÷ 1,000 = 0.40.\n\nThe result applies to this image. Compare the visual quality before choosing a format.";
const lines = [
  "Can a smaller file keep the same view?",
  "Our original image weighs 1,000 KB.",
  "We converted the same picture to WebP. The new file weighs 600 KB.",
  "That saves 400 KB. Divide the difference by the original size and you get 40 percent.",
  "Try this with one of your photos and check the fine details before replacing the original.",
];
function topic(id, name, post, video, time, style = "Color") {
  const t = {
    id,
    name,
    time,
    style,
    outputs: {},
    sources:
      id === 0 ? ["Original image • 1,000 KB", "WebP export • 600 KB"] : [],
    claims:
      id === 0
        ? [
            ["Original file size is 1,000 KB", "Verified"],
            ["Converted file size is 600 KB", "Verified"],
            ["Fine details look identical", "Open"],
          ]
        : [],
    brief:
      id === 0
        ? "Show how one image shrank from 1,000 KB to 600 KB. Explain the 400 KB saving and the 40% reduction. Avoid claims about image quality."
        : "",
    version: id === 0 ? 1 : 0,
    stale: false,
    archive: false,
  };
  for (const [key, status] of Object.entries({ Post: post, Video: video }))
    if (status) {
      const data =
        key === "Post"
          ? id === 0
            ? sample
            : status === "Research"
              ? ""
              : name
          : steps.map((step, i) => ({
              line: id === 0 ? lines[i] : i === 0 ? name : "",
              duration: [4, 6, 6, 7, 7][i],
              note: "",
            }));
      const rev = { data, status, brief: t.version, style };
      t.outputs[key] =
        id === 0
          ? [
              {
                ...rev,
                status: "Draft",
                data:
                  key === "Post"
                    ? sample.split("\n")[0]
                    : data.map((s, i) =>
                        i === 4
                          ? {
                              ...s,
                              line: "Compare your original to the export.",
                            }
                          : s,
                      ),
              },
              rev,
            ]
          : [rev];
    }
  return t;
}
const topics = [
  topic(
    0,
    "How much space does WebP save?",
    "Approved",
    "In review",
    "12 min ago",
  ),
  topic(
    1,
    "Why do ocean waves glow at night?",
    null,
    "Draft",
    "45 min ago",
    "Documentary",
  ),
  topic(2, "Can trees cool an entire city?", "In review", null, "2 hours ago"),
  topic(
    3,
    "What would Saturn look like from its rings?",
    "Research",
    "Research",
    "Yesterday",
    "Simple",
  ),
  topic(4, "The hidden cost of a longer commute", "Draft", null, "Yesterday"),
  topic(
    5,
    "How far can you see from a lighthouse?",
    null,
    "Approved",
    "3 days ago",
    "Simple",
  ),
];
// Additional synthetic observations make the queue and approved examples reviewable.
for (const [id, source, statement] of [
  [
    1,
    "Night surf · field notes",
    "Light appeared along the crest of a breaking wave.",
  ],
  [
    2,
    "Shaded and exposed sensors · noon",
    "The shaded sensor read 2 °C cooler at noon.",
  ],
  [
    4,
    "Sample travel diary · one working week",
    "Ten extra minutes each way added 100 minutes over five days.",
  ],
  [
    5,
    "Coastal visibility · observation log",
    "A marker 8 km offshore was visible from the upper gallery.",
  ],
]) {
  const t = topics[id];
  t.sources = [source];
  t.claims = [[statement, "Verified", "S1"]];
  t.brief = statement;
  t.version = 1;
  const r = Object.values(t.outputs)[0][0];
  r.brief = 1;
  if (typeof r.data === "string")
    r.data =
      statement +
      "\n\n" +
      (id === 2
        ? "A single reading tells us about one spot. To estimate a citywide effect, compare multiple sites and times of day."
        : "That comes to an extra hour and forty minutes each week.");
  else
    r.data.forEach(
      (s, i) =>
        (s.line = [
          t.name,
          "We started with one observation.",
          source,
          statement,
          "Check another day before drawing a wider conclusion.",
        ][i]),
    );
}
let current = topics[0],
  page = "Topics",
  tab = "Research",
  filter = "All topics",
  query = "",
  sort = "Recently updated",
  layout = "grid",
  kind = "Video",
  scene = 0,
  player,
  toastTimer,
  voice = "Puck",
  provider = "Local demo",
  model = "Studio sample";
const latest = (t, k) => t.outputs[k]?.at(-1);
const state = (t, k) =>
  t.stale || (latest(t, k).brief && latest(t, k).brief !== t.version)
    ? "Recheck"
    : latest(t, k).status;
const entries = () =>
  topics
    .filter((t) => !t.archive)
    .flatMap((t) => Object.keys(t.outputs).map((k) => [t, k]));
function toast(message) {
  $("notice").textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("notice").textContent = ""), 3200);
}
function dialog(name, html, submit, action) {
  $("modal").innerHTML =
    `<form class="stack"><div class="between"><h2 id="dialogTitle">${esc(name)}</h2>${square("Close", "x", "$('modal').close()")}</div>${html}${submit ? `<button class="primary">${submit}</button>` : ""}</form>`;
  $("modal").setAttribute("aria-labelledby", "dialogTitle");
  $("modal").querySelector("form").onsubmit = (e) => {
    e.preventDefault();
    if (!action) return;
    const data = Object.fromEntries(new FormData(e.target));
    $("modal").close();
    action(data);
  };
  if (!$("modal").open) $("modal").showModal();
}
function go(p) {
  page = p;
  query = "";
  filter = "All topics";
  $("rail").classList.remove("open");
  $("modal").close();
  render();
  window.scrollTo(0, 0);
}
function openTopic(id, section, output) {
  current = topics.find((t) => t.id === id);
  tab = section || "Research";
  kind = output || Object.keys(current.outputs)[0];
  scene = 0;
  go("Topic");
}
function section(s) {
  tab = s;
  scene = 0;
  if (current.outputs[s]) kind = s;
  render();
}
function drawRail() {
  const nav = (name, i, count) =>
    `<button class="${page === name || (page === "Topic" && name === "Topics") ? "selected" : ""}" onclick="go('${name}')">${icon(i)}${name}${count ? `<span class="badge">${count}</span>` : ""}</button>`;
  $("rail").innerHTML =
    `<div class="brand"><img src="../../apps/web/app/icon.svg" alt="">Veyra${square("Close menu", "x", "$('rail').classList.remove('open')")}</div>
 <div class="eyebrow">Workspace</div><nav>${nav("Topics", "topics")}${nav("Review queue", "review", entries().filter(([t, k]) => state(t, k) === "In review").length)}${nav("Media library", "media")}${nav("Render jobs", "jobs")}</nav>
 <div class="eyebrow">Library</div><nav>${nav("Archive", "archive")}</nav>
 <div class="grow"></div><nav>${nav("Settings", "settings")}${btn("Prototype guide", "guide()", "book")}</nav>
 <div class="flex profile"><div class="avatar">VS</div><div><b>Veyra Studio</b><br><small>Private workspace</small></div></div>`;
}
function render() {
  clearInterval(player);
  drawRail();
  $("screen").className =
    page === "Topic"
      ? tab === "Review"
        ? "reviewing"
        : tab === "Video"
          ? "story"
          : "reading"
      : "";
  const wordmark =
    '<span class="wordmark flex"><img src="../../apps/web/app/icon.svg" alt="">Veyra</span>';
  const home = page === "Topics" || page === "Archive";
  $("bar").innerHTML =
    square("Open menu", "menu", "$('rail').classList.add('open')", "mobile") +
    wordmark +
    `<span class="crumb muted">Studio</span><span class="crumb muted">${icon("next")}</span>` +
    (page === "Topic"
      ? btn("Topics", "go('Topics')", "back") + icon("next") + tab
      : '<span class="' + (home ? "home-name" : "") + '">' + page + "</span>") +
    `<div class="grow"></div>${home ? `<label class="search flex">${icon("search")}<input aria-label="Search topics" id="search" type="search" placeholder="Search topics" value="${esc(query)}" oninput="query=this.value;cards()"><kbd>⌘ K</kbd></label>` : ""}<div class="flex local"><i class="dot good"></i>Local studio</div>`;
  $("screen").innerHTML = home
    ? homeView()
    : page === "Topic"
      ? detail()
      : other();
  if (home) cards();
}
function homeView() {
  return `<div class="between"><div class="flex"><h1>${page}</h1><span class="count" id="count"></span></div>${page === "Topics" ? btn("New topic", "editTopic()", "plus", "primary") : ""}</div>
 <div class="tools">${tabs(["All topics", "Post", "Video", "Both"], filter, "filterBy")}<div class="actions"><div class="flex muted">${icon("sort")}<select aria-label="Sort topics" onchange="sort=this.value;cards()">${options(["Recently updated", "Title A–Z", "Oldest first"], sort)}</select></div><div class="switch">${["grid", "list"].map((x) => square(x === "grid" ? "Grid view" : "List view", x === "grid" ? "topics" : "list", `view('${x}')`, layout === x ? "selected" : "")).join("")}</div></div></div>
 <div id="cards"></div>`;
}
function filterBy(x) {
  filter = x;
  render();
}
function view(x) {
  layout = x;
  render();
}
function cards() {
  const items = topics.filter(
    (t) =>
      t.archive === (page === "Archive") &&
      t.name.toLowerCase().includes(query.trim().toLowerCase()) &&
      (filter === "All topics" ||
        (filter === "Both"
          ? Object.keys(t.outputs).length === 2
          : t.outputs[filter])),
  );
  if (sort === "Oldest first") items.reverse();
  if (sort === "Title A–Z") items.sort((a, b) => a.name.localeCompare(b.name));
  $("count").textContent = items.length;
  $("cards").className = "grid " + layout;
  $("cards").innerHTML =
    items
      .map(
        (t) =>
          `<article class="card">${visual(t, square("Topic options", "more", `menu(${t.id})`))}<div class="body"><div class="info">${icon("clock")}${t.time}<span class="spacer">·</span>${icon("book")}${t.sources.length} ${t.sources.length === 1 ? "source" : "sources"}</div><h2><button onclick="${t.archive ? "menu" : "openTopic"}(${t.id})">${esc(t.name)}</button></h2><div class="outputs">${Object.keys(
            t.outputs,
          )
            .map(
              (k) =>
                `<span class="pill ${states[state(t, k)]}">${icon(k.toLowerCase())}${k} · ${state(t, k)}</span>`,
            )
            .join("")}</div></div></article>`,
      )
      .join("") ||
    `<div class="panel empty stack"><h2>${query || filter !== "All topics" ? "No matching topics" : "No archived topics"}</h2>${btn("Back to topics", "go('Topics')", "back", "secondary")}</div>`;
}
function menu(id) {
  const t = topics.find((t) => t.id === id);
  dialog(
    t.name,
    (t.archive ? "" : btn("Rename", `editTopic(${id})`, "edit", "secondary")) +
      btn(
        t.archive ? "Restore topic" : "Archive topic",
        `archive(${id})`,
        "archive",
        "secondary",
      ),
  );
}
function archive(id) {
  const t = topics.find((t) => t.id === id);
  t.archive = !t.archive;
  $("modal").close();
  render();
  toast(t.archive ? "Topic archived" : "Topic restored");
}
function editTopic(id) {
  const t = topics.find((t) => t.id === id);
  dialog(
    t ? "Rename topic" : "New topic",
    `<label>Topic title<input name="name" required pattern=".*\\S.*" maxlength="140" value="${esc(t?.name)}" placeholder="What do you want to explore?" autofocus></label>` +
      (t
        ? ""
        : `<details><summary class="link">${icon("spark")}Explore ideas with Nax-AI</summary>
 <div class="stack"><p>${provider} · ${model} · Offline preview</p>
 <small>Sample request</small><p>Suggest a question about photography that can be tested with two files.</p>
 ${btn("Preview suggestion", "$('candidate').hidden=false", "spark", "secondary")}
 <div id="candidate" hidden><p>How does resizing affect a JPEG?</p>
 <div class="actions">${btn("Use this idea", "this.form.elements.name.value='How does resizing affect a JPEG?';$('candidate').hidden=true", "plus", "link")}${btn("Discard", "$('candidate').hidden=true")}</div></div></div>
 </details><label>Output<select name="format" onchange="$('style').hidden=this.value==='Post'">${options(["Post", "Video", "Both"], "Both")}</select></label><div id="style"><label>Video treatment<select name="style">${options(["Color", "Simple", "Documentary"])}</select></label></div><p>A post and video share research. Each has its own revisions and approval.</p>`),
    t ? "Save title" : "Create topic",
    (d) => {
      if (t) {
        t.name = d.name.trim();
        touch(t);
        render();
        return;
      }
      const item = topic(
        topics.length,
        d.name.trim(),
        d.format !== "Video" ? "Research" : null,
        d.format !== "Post" ? "Research" : null,
        "Just now",
        d.style,
      );
      topics.unshift(item);
      openTopic(item.id);
    },
  );
}
function touch(t = current) {
  t.time = "Just now";
  topics.splice(topics.indexOf(t), 1);
  topics.unshift(t);
}
const work = (a, b) =>
  `<div class="split"><div class="stack">${a}</div><div class="stack preview">${b}</div></div>`;
const panel = (body) => `<section class="panel stack">${body}</section>`;
const row = (a, b) => `<div class="row"><div class="grow">${a}</div>${b}</div>`;
function detail() {
  const t = current;
  let content =
    tab === "Research"
      ? research()
      : tab === "Brief"
        ? brief()
        : tab === "Review"
          ? review()
          : editor();
  return (
    title(t.name, square("Topic options", "more", `menu(${t.id})`)) +
    `<div class="tools">${tabs(["Research", "Brief", ...Object.keys(t.outputs), "Review"], tab, "section")}</div>` +
    (t.stale
      ? panel(
          label(
            "Evidence changed · Recheck the brief and affected outputs",
            "gold",
          ) + btn("Review evidence", "section('Brief')", "book", "secondary"),
        ) + "<br>"
      : "") +
    content
  );
}
function summary() {
  const t = current;
  return panel(
    visual(t) +
      "<h2>Outputs</h2><div>" +
      Object.keys(t.outputs)
        .map((k) =>
          row(
            `<b>${k} · r${t.outputs[k].length}</b>${label(state(t, k), states[state(t, k)])}`,
            btn("Open", `section('${k}')`, "next", "secondary"),
          ),
        )
        .join("") +
      "</div>",
  );
}
function research() {
  const t = current;
  return work(
    panel(
      `<div class="between"><h2>Sources</h2>${btn("Add source", "source()", "plus", "secondary")}</div><div>${t.sources.map((s, i) => row(`<small>S${i + 1}</small> &nbsp; ${esc(s)}`, square("Edit source", "edit", `source(${i})`))).join("") || "<p>Start with a URL, citation or observation.</p>"}</div>`,
    ) +
      panel(
        `<div class="between"><h2>Claims</h2>${btn("Add claim", "claim()", "plus", "secondary")}</div><div>${t.claims.map(([text, status, s], i) => row(`<b>${esc(text)}</b><br><small>${s || "S" + Math.min(2, i + 1)}</small>`, `<div class="flex">${label(status, status === "Verified" ? "good" : "gold")}${square("Edit claim", "edit", `claim(${i})`)}</div>`)).join("") || "<p>Record what each source supports.</p>"}</div><div class="actions">${btn("Open brief", "section('Brief')", "next", "primary")}${btn("Suggest a claim", "assist('claim')", "spark", "link")}</div>`,
      ),
    summary(),
  );
}
function changed() {
  if (current.version) current.stale = true;
  touch();
  render();
}
function source(i) {
  const t = current;
  dialog(
    "Source",
    `<label>URL or citation<input required name="text" value="${esc(t.sources[i])}"></label><p>Editing evidence flags the linked brief and outputs for review.</p>`,
    "Save source",
    (d) => {
      if (i !== undefined && t.sources[i] !== d.text)
        t.claims.forEach((c, n) => {
          if ((c[2] || "S" + Math.min(n + 1, 2)) === "S" + (i + 1))
            c[1] = "Open";
        });
      t.sources[i ?? t.sources.length] = d.text;
      changed();
    },
  );
}
function claim(i) {
  const t = current;
  if (!t.sources.length) return source();
  const c = t.claims[i];
  dialog(
    "Claim",
    `<label>Statement<input required name="text" value="${esc(c?.[0])}"></label><label>Source<select name="ref">${options(
      t.sources.map((_, n) => "S" + (n + 1)),
      c?.[2] || "S" + Math.min(2, i + 1),
    )}</select></label><label>Evidence status<select name="status">${options(["Open", "Verified", "Disputed"], c?.[1])}</select></label>`,
    "Save claim",
    (d) => {
      t.claims[i ?? t.claims.length] = [d.text, d.status, d.ref];
      changed();
    },
  );
}
function brief() {
  const t = current;
  return work(
    panel(
      `<div class="between"><h2>Evidence brief</h2>${label(t.version ? "Snapshot " + t.version : "Draft")}</div><label>Direction<textarea class="editor" id="briefText">${esc(t.brief)}</textarea></label><p>Freezing a new version keeps past approvals and requires a fresh review of each output.</p>${btn("Freeze brief", "freeze()", "lock", "primary")}`,
    ),
    panel(
      "<h2>Verified material</h2>" +
        t.claims
          .map(([s, status, ref], i) =>
            status === "Verified"
              ? row(esc(s), label(ref || "S" + (i + 1), "good"))
              : "",
          )
          .join("") +
        `<p>${t.claims.filter((c) => c[1] !== "Verified").length} open or disputed claims excluded.</p>` +
        btn("Check sources", "section('Research')", "book", "secondary"),
    ),
  );
}
function freeze() {
  const t = current;
  if (
    !t.claims.some((c) => c[1] === "Verified") ||
    !$("briefText").value.trim()
  )
    return toast("Add a verified claim and a brief first.");
  t.brief = $("briefText").value.trim();
  t.version++;
  t.stale = false;
  touch();
  render();
  toast(
    "Brief " + t.version + " frozen. Save a fresh revision for each output.",
  );
}
function editor() {
  const t = current,
    r = latest(t, tab),
    post = tab === "Post";
  const meta = `<div class="between"><h2>${post ? "Post editor" : "Storyboard"}</h2>${btn("Revision " + t.outputs[tab].length, "historyView()", "clock", "secondary")}</div>`;
  const tools = `<div class="actions">${btn("Save revision", "save()", "plus", "primary")}${btn("Review saved", "section('Review')", "review", "secondary")}${post ? btn("Suggest text", "assist('post')", "spark", "link") : ""}</div>`;
  const s = post ? null : r.data[scene];
  const body = post
    ? `<label>Markdown<textarea class="editor" id="copy">${esc(r.data)}</textarea></label>`
    : `<label>Treatment<select id="treatment" onchange="updateFrame()">${options(["Color", "Simple", "Documentary"], r.style)}</select></label>
 <div class="tabs">${steps.map((x, i) => btn(x, `selectScene(${i})`, "", i === scene ? "selected" : "")).join("")}</div>
 <label>Spoken line and caption<textarea id="copy" oninput="updateFrame()">${esc(s.line)}</textarea></label>
 <div class="actions"><label>Seconds<input id="seconds" type="number" min="1" max="90" value="${s.duration}"></label><label class="grow">Delivery note<input id="note" value="${esc(s.note)}" placeholder="Pause after the number"></label></div>
 <div class="actions">${btn("Narration", "narration()", "video", "secondary")}${btn("Queue saved video", "queueJob()", "jobs", "secondary")}</div>`;
  return work(
    panel(
      meta +
        label(
          state(t, tab) + " · " + (r.brief ? "Brief " + r.brief : "No brief"),
          states[state(t, tab)],
        ) +
        body +
        tools,
    ),
    post
      ? panel(
          "<h2>Brief " +
            (t.version || "draft") +
            "</h2><p>" +
            esc(t.brief || "Start with a verified claim.") +
            "</p>" +
            btn("View brief", "section('Brief')", "book", "secondary"),
        )
      : panel(
          '<div id="frame">' +
            frame(r.style, s.line, scene) +
            "</div><small>9:16 · Scene " +
            (scene + 1) +
            " of 5 · Still preview</small>",
        ),
  );
}
function frame(style, line, i) {
  const simple = style === "Simple";
  return `<div class="phone">${simple ? "" : visual(current)}<div class="eyebrow">${steps[i]}</div>${current.id === 0 && current.version === 1 && style === "Color" ? `<strong>40% smaller</strong><div class="bars"><b>1,000 KB</b><b style="width:60%">600 KB</b></div>` : `<strong>${esc(current.name)}</strong>`}<em>${esc(line || "Add a caption")}</em></div>`;
}
function updateFrame() {
  $("frame").innerHTML = frame($("treatment").value, $("copy").value, scene);
}
function selectScene(i) {
  const r = latest(current, "Video"),
    s = r.data[scene];
  if (
    ($("copy").value !== s.line ||
      $("note").value !== s.note ||
      +$("seconds").value !== s.duration ||
      $("treatment").value !== r.style) &&
    !confirm("Discard the unsaved scene edits?")
  )
    return;
  scene = i;
  render();
}
function append(data, style) {
  current.outputs[tab].push({
    data,
    style,
    brief: current.version,
    status: "Draft",
  });
  touch();
  render();
  toast("Draft saved as revision " + current.outputs[tab].length);
}
function save() {
  const text = $("copy").value.trim();
  if (!text) return toast("Write something before saving.");
  if (tab === "Post") return append(text);
  if (!$("seconds").reportValidity() || !$("seconds").value) return;
  const data = structuredClone(latest(current, "Video").data);
  data[scene] = {
    line: text,
    duration: +$("seconds").value,
    note: $("note").value,
  };
  append(data, $("treatment").value);
}
const plain = (r) =>
  typeof r.data === "string" ? r.data : r.data.map((s) => s.line).join(" ");
function historyView() {
  const all = current.outputs[tab];
  dialog(
    tab + " revisions",
    all
      .map(
        (r, i) =>
          `<div class="stack"><h3>r${i + 1} · ${r.status} · Brief ${r.brief}</h3><p>${esc(plain(r))}</p>${r.feedback ? "<small>" + esc(r.feedback) + "</small>" : ""}${i < all.length - 1 ? btn("Restore as new draft", `restore(${i})`, "clock", "secondary") : ""}</div>`,
      )
      .reverse()
      .join(""),
  );
}
function restore(i) {
  const r = current.outputs[tab][i];
  $("modal").close();
  append(structuredClone(r.data), r.style);
}
function review() {
  const t = current,
    r = latest(t, kind),
    post = kind === "Post",
    n = t.outputs[kind].length,
    st = state(t, kind);
  const view = post
    ? `<div class="copy">${esc(r.data || "No post saved yet.")}</div>`
    : `<div id="frame">${frame(r.style, r.data[0].line, 0)}</div><div class="flex">${square("Play silent storyboard", "play", "playback(this)")}<input aria-label="Preview time" id="seek" type="range" min="0" max="${r.data.reduce((n, s) => n + s.duration, 0) - 1}" value="0" oninput="seekFrame()"><small id="stamp">0s</small></div><small>Silent storyboard · ${r.style} · 9:16</small>`;
  let action = btn("Edit " + kind, `section('${kind}')`, "edit", "secondary");
  if (st === "Approved")
    action = post
      ? btn("Markdown", "download('md')", "download", "primary") +
        btn("Plain text", "download('txt')", "download", "secondary")
      : btn("Export video", "exportVideo()", "download", "primary");
  else if (st === "Recheck" || !r.brief || !plain(r).trim())
    action =
      "<p>Check the brief and save a current revision first.</p>" + action;
  else if (st === "In review")
    action =
      btn("Approve r" + n, `decision('Approved',${n})`, "review", "primary") +
      btn(
        "Request changes",
        `decision('Changes requested',${n})`,
        "edit",
        "secondary",
      );
  else if (st === "Draft")
    action =
      btn("Send to review", `decision('In review',${n})`, "review", "primary") +
      action;
  return work(
    panel(
      `<div class="between"><h2>${kind} · r${n}</h2><span class="pill warm">${icon("lock")}Private review</span></div>${view}`,
    ),
    panel(
      `<div class="actions">${Object.keys(t.outputs)
        .map((k) =>
          btn(
            "Review " + k,
            `kind='${k}';render()`,
            k.toLowerCase(),
            k === kind ? "primary" : "secondary",
          ),
        )
        .join(
          "",
        )}</div>${label(st, states[st])}<p>${kind} revision ${n} · Brief ${r.brief || "pending"}</p>${r.feedback ? "<p>" + esc(r.feedback) + "</p>" : ""}<div class="actions">${action}</div><small>Decisions apply only to this revision. Nothing is published.</small>`,
    ),
  );
}
function seekFrame() {
  const r = latest(current, "Video"),
    sec = +$("seek").value;
  let sum = 0;
  const i = r.data.findIndex((s) => (sum += s.duration) > sec);
  $("stamp").textContent = sec + "s";
  $("frame").innerHTML = frame(r.style, r.data[i].line, i);
}
function playback(b) {
  if (b.dataset.play) {
    clearInterval(player);
    delete b.dataset.play;
    b.setAttribute("aria-label", "Play silent storyboard");
    b.innerHTML = icon("play");
    return;
  }
  if ($("seek").value === $("seek").max) $("seek").value = 0;
  b.dataset.play = "1";
  b.setAttribute("aria-label", "Pause storyboard");
  b.innerHTML = icon("pause");
  seekFrame();
  player = setInterval(() => {
    if ($("seek").value === $("seek").max) return playback(b);
    $("seek").stepUp();
    seekFrame();
  }, 1000);
}
function decision(status, n) {
  const t = current,
    k = kind,
    r = latest(t, k),
    stamp = $("seek")?.value,
    changes = status === "Changes requested";
  dialog(
    changes
      ? "Request changes"
      : status === "Approved"
        ? "Approve revision?"
        : "Send for review?",
    `<p>${esc(t.name)} · ${k} r${n}${stamp ? " · " + stamp + "s" : ""}</p>${changes ? '<label>Review note<textarea required name="note"></textarea></label>' : ""}`,
    changes
      ? "Request changes"
      : status === "Approved"
        ? "Approve r" + n
        : "Send to review",
    (d) => {
      if (t.outputs[k].length !== n || state(t, k) === "Recheck")
        return toast("Revision changed. Reopen review.");
      r.status = status;
      r.feedback = changes ? (stamp ? stamp + "s · " : "") + d.note : "";
      touch(t);
      render();
    },
  );
}
function download(ext) {
  const r = latest(current, "Post");
  if (state(current, "Post") !== "Approved") return;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob(
      [
        ext === "txt"
          ? r.data
              .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
              .replace(/[*#_`]/g, "")
          : r.data,
      ],
      { type: "text/plain" },
    ),
  );
  a.download =
    "topic-" + current.id + "-post-r" + current.outputs.Post.length + "." + ext;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function exportVideo() {
  dialog(
    "Video export",
    `<p>Video r${current.outputs.Video.length} · MP4 + matching captions</p><p>This mockup previews the export choices. No media is rendered.</p>`,
    "Done",
    () => {},
  );
}
const jobs = [{ id: 1, n: 1, status: "Waiting for narration" }];
function queueJob() {
  const r = latest(current, "Video"),
    n = current.outputs.Video.length;
  if (state(current, "Video") === "Recheck" || !r.brief)
    return toast("Review the evidence brief first.");
  if (!jobs.some((j) => j.id === current.id && j.n === n))
    jobs.unshift({ id: current.id, n, status: "Queued" });
  go("Render jobs");
}
function narration() {
  dialog(
    "Narration preview",
    `<p>${esc($("copy").value)}</p><label>Voice<select name="voice">${options(["Puck", "Heart", "Michael", "Supplied audio"], voice)}</select></label><p>Preview one line at a time. Audio generation is simulated in this prototype.</p>`,
    "Select voice",
    (d) => {
      voice = d.voice;
      toast(voice + " selected for preview");
    },
  );
}
function assist(type) {
  const post = type === "post",
    outgoing = post ? current.brief : current.sources.join("\n");
  if (!outgoing)
    return toast(post ? "Freeze a brief first." : "Add a source first.");
  dialog(
    "Nax-AI · Preview request",
    `<p>${provider} · ${model}</p><div class="copy">${esc(outgoing)}</div><small>Simulation only. No data leaves this browser.</small>`,
    "Preview sample suggestion",
    () => {
      const idea = post
        ? "What changed? " + current.brief
        : "Check the observation in " + current.sources[0];
      dialog(
        "Suggested " + type,
        (post
          ? "<small>Your draft</small><p>" + esc($("copy").value) + "</p>"
          : "") +
          "<small>Suggestion</small><p>" +
          esc(idea) +
          "</p>" +
          btn("Discard", "$('modal').close()", "x", "secondary"),
        post ? "Use in editor" : "Add as open claim",
        () => {
          if (post) $("copy").value = idea;
          else {
            current.claims.push([idea, "Open", "S1"]);
            changed();
          }
        },
      );
    },
  );
}
function other() {
  if (page === "Review queue")
    return (
      title(page) +
      "<br>" +
      panel(
        "<h2>Awaiting a decision</h2>" +
          (entries()
            .filter(([t, k]) => state(t, k) === "In review")
            .map(([t, k]) =>
              row(
                `<h3>${esc(t.name)}</h3><small>${k} · r${t.outputs[k].length}</small>`,
                btn(
                  "Review",
                  `openTopic(${t.id},'Review','${k}')`,
                  "review",
                  "secondary",
                ),
              ),
            )
            .join("") || "<p>All caught up.</p>"),
      )
    );
  if (page === "Media library")
    return (
      title(page) +
      '<br><div class="grid">' +
      topics
        .filter((t) => !t.archive)
        .map(
          (t) =>
            `<article class="card">${visual(t)}<div class="body"><h3>${esc(t.name)}</h3><small>Original illustration · Demo rights cleared</small>${btn("View asset", `asset(${t.id})`, "media", "secondary")}</div></article>`,
        )
        .join("") +
      "</div>"
    );
  if (page === "Render jobs")
    return (
      title(page) +
      "<br>" +
      panel(
        "<small>Simulated worker · No renders run on your machine</small>" +
          jobs
            .map((j, i) =>
              row(
                "<h3>" +
                  esc(topics.find((t) => t.id === j.id).name) +
                  "</h3><small>Video r" +
                  j.n +
                  " · " +
                  j.status +
                  "</small>",
                btn(
                  j.status === "Paused" ? "Resume" : "Pause",
                  `jobs[${i}].status='${j.status === "Paused" ? "Queued" : "Paused"}';render()`,
                  j.status === "Paused" ? "play" : "pause",
                  "secondary",
                ),
              ),
            )
            .join(""),
      )
    );
  return (
    title("Settings") +
    "<br>" +
    work(
      panel(
        `<h2>Nax-AI</h2><p>Optional assistance · Sample providers only</p><label>Provider<select onchange="provider=this.value">${options(["Local demo", "Offline test"], provider)}</select></label><label>Model<select onchange="model=this.value">${options(["Studio sample", "Writer sample"], model)}</select></label><small>Review the exact material before each request.</small>`,
      ),
      panel(
        "<h2>Backup and restore</h2><p>Preview a private backup of topics, evidence, revisions, decisions and media.</p>" +
          btn("Inspect sample backup", "backup()", "archive", "secondary") +
          btn("Reset demo", "resetDemo()", "back", "secondary"),
      ),
    )
  );
}
function asset(id) {
  dialog(
    "Private media",
    visual({ id }) +
      "<p>Illustration · Original still available</p><small>Motion preview unavailable. Keep the original still or choose Simple in the storyboard.</small>",
    "Done",
    () => {},
  );
}
function backup() {
  dialog(
    "Restore preview",
    "<h3>Sample archive</h3><p>6 topics · 6 citations · 6 illustrations</p><p>Restore into an empty studio and verify media references and approval history. This preview makes no changes.</p>",
    "Close",
    () => {},
  );
}
function resetDemo() {
  dialog(
    "Reset the demo?",
    "<p>Discard this session’s changes and reload the examples.</p>",
    "Reset demo",
    () => location.reload(),
  );
}
function guide() {
  dialog(
    "Studio prototype",
    "<p>Explore a synthetic topic from research to export. Try editing the WebP measurement to see approvals flagged for review.</p><p>Session edits reset on reload. Post downloads work locally. AI, media, render jobs and backups are previews.</p>" +
      btn("Open example", "openTopic(0)", "book", "primary") +
      btn(
        "Review video",
        "openTopic(0,'Review','Video')",
        "video",
        "secondary",
      ),
  );
}
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") $("rail").classList.remove("open");
  if (
    (e.metaKey || e.ctrlKey) &&
    e.key.toLowerCase() === "k" &&
    !$("modal").open
  ) {
    e.preventDefault();
    if (!$("search")) go("Topics");
    $("search").focus();
  }
});
document.addEventListener("click", (e) => {
  if (!$("rail").contains(e.target) && !e.target.closest(".mobile"))
    $("rail").classList.remove("open");
});
if (location.hash === "#review") openTopic(0, "Review", "Video");
else if (location.hash === "#post") openTopic(0, "Post");
else if (location.hash === "#video") openTopic(0, "Video");
else if (location.hash === "#research") openTopic(0);
else render();
