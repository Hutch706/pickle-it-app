/* Pickle It: the shared jar page, pure rules (spec v1-scope 4.21).
   No storage, no DOM, never reads the clock (today and rows are passed in). Loads in the browser as the global `JarPage` (after due.js and assets.js) and in Node via require().
   The page's boxes are the Pantry's own (Due.pantryBoxes) for one jar; the Things list is Assets.run for one jar. jar-screen.js draws and saves. Tested in tests/r2-check.mjs. */
(function (root) {
  "use strict";
  const req = typeof module !== "undefined" && module.exports;
  const D = req ? require("./due.js") : root.Due, A = req ? require("./assets.js") : root.Assets;
  const JARS = ["vehicles", "home", "health", "finance"];
  const NAME = { vehicles: "Vehicles", home: "Home", health: "Health", finance: "Finance" };
  const ADD_LABEL = { vehicles: "Add a Vehicle", home: "Add a Home", health: "Add a Person", finance: "Add a Household" };
  const FIRST = 50, STEP = 100; // 4.21 AC 4 (as 4.17 AC 8)
  const FINANCE_LINE = "No deadlines this week. Your coins are in the jar."; // docs/design/system.md, Finance, This week

  const attnText = (n) => (n === 0 ? "Nothing needs attention this week" : n === 1 ? "1 task needs attention this week" : `${n.toLocaleString("en-US")} tasks need attention this week`);

  // The page's rows: this jar's tasks in the four Pantry boxes. attn = Overdue + Due This Week (the jar's red dot, 4.21 AC 2); total = rows in any box.
  function boxesFor(rows, jar) {
    const mine = rows.filter((r) => r.jar === jar), v = D.pantryBoxes(mine);
    return { boxes: v.boxes, attn: v.attn, total: mine.length };
  }
  // 4.21 AC 3: the witty line only when nothing is in Overdue or Due This Week and the jar has a task in some box. Pantry rows already leave out inactive things and paused tasks,
  // so a jar of only inactive things, of things with no tasks, or of only paused tasks gets none.
  const wittyShown = (page) => page.attn === 0 && page.total > 0;
  const wittyLine = (jar, today, lines) => (jar === "finance" ? FINANCE_LINE : lines[Math.floor(Date.parse(today) / 864e5) % lines.length]);

  // A box's rows up to `limit`, and the "Showing 50 of N" footer with the size of the next step (the smaller of 100 and what is left).
  function cap(list, limit = FIRST) {
    const shown = list.slice(0, limit), left = list.length - shown.length;
    return { shown, footer: left > 0 ? { shown: shown.length, of: list.length, more: Math.min(STEP, left) } : null };
  }

  // The vehicle order (spec v0.1.1-vehicle-jar-page AC 26b): active first, then inactive; in each group most recently added first (createdAt), then name A to Z, then id.
  const lc = (x) => String(x ?? "").toLowerCase(), cmpS = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const vehicleOrder = (items) => [...items].sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0) || cmpS(String(b.createdAt || ""), String(a.createdAt || "")) || cmpS(lc(a.name), lc(b.name)) || cmpS(a.id, b.id));
  const MPG_FIRST = 5; // Lifetime MPG shows 5 vehicles, then one Show All button (AC 26e)
  const mpgCap = (list, all) => { const shown = all || list.length <= MPG_FIRST ? list : list.slice(0, MPG_FIRST); return { shown, total: list.length, showAll: shown.length < list.length }; };
  // The Tasks card's count (AC 24): Overdue + Due This Week + Due This Month, not Due Later.
  const tasksCount = (boxes) => boxes.overdue.length + boxes["due-this-week"].length + boxes["due-this-month"].length;

  // The Things list: this jar's things in Next Due order, active things first and inactive last (QA R2 ruling; their hidden tasks would otherwise rank them by a date the row doesn't show), capped. model = Assets.buildModel(...).
  // The Vehicles jar uses the vehicle order above instead.
  function thingsFor(model, jar, limit = FIRST) {
    const res = A.run(model, { ...A.defaultState(), jars: [jar], sort: "due", limit: Infinity });
    const items = jar === "vehicles" ? vehicleOrder(res.items) : [...res.items.filter((t) => t.active), ...res.items.filter((t) => !t.active)], shown = items.slice(0, limit), left = items.length - shown.length;
    return { total: items.length, shown, footer: left > 0 ? { shown: shown.length, of: items.length, more: Math.min(STEP, left) } : null };
  }
  // The row's second line (4.21 AC 5): "3 tasks" / "1 task" / "No tasks"; "Inactive · 3 tasks" with no due text for an inactive thing; otherwise the soonest task or "all paused".
  function thingMeta(t) {
    const n = t.tasks.length, count = n === 0 ? "No tasks" : n === 1 ? "1 task" : `${n} tasks`;
    if (!t.active) return { count: "Inactive · " + count, soonest: null, allPaused: false };
    return { count, soonest: t.soonest, allPaused: n > 0 && !t.soonest };
  }

  // 4.21 AC 8e. clean = cleanText from data.js (trim, strip invisible characters, cut at 80 characters); except = the row being renamed.
  // Returns { name, error, cut }: a blank name, or a duplicate of another shop ignoring capitals and composed vs decomposed accents (NFC). Nothing is written when error is set.
  // cut is true when the typed name was longer than 80 characters and name is the cut one (QA R2 finding 8b).
  function shopNameCheck(raw, list, except = -1, clean) {
    const name = clean(raw, 80), cut = !!name && clean(raw, 1e6) !== name, key = (x) => String(x).trim().normalize("NFC").toLowerCase();
    if (!name) return { name, error: "Enter a shop name.", cut };
    if (list.some((s, i) => i !== except && key(s) === key(name))) return { name, error: `${name} is already in your list.`, cut };
    return { name, error: null, cut };
  }

  // Swipe action: returns null if too short or mostly vertical, "done" for right swipe, "skip" for left swipe.
  function swipeAction(dx, dy) {
    if (Math.abs(dx) < 72) return null;
    if (Math.abs(dx) < 2 * Math.abs(dy)) return null;
    return dx > 0 ? "done" : "skip";
  }

  // Is a Pantry box open while filtering? tapped: what the person did since the filter last changed (not saved).
  // A text search opens every box with matches; jar chips alone leave Month and Later (defOpen false) closed.
  function filteredBoxOpen(defOpen, searching, matches, saved, tapped) {
    if (tapped !== undefined) return tapped;
    if (!searching && !defOpen) return false;
    return matches > 0 || saved;
  }

  // Vehicle tasks due within 2 weeks or 500 miles of each other share one Pantry row (owner 2026-12-23). list = one box, most urgent first.
  // Every pair in a group is close, so a chain of near neighbours can't pull far-apart tasks together. Returns arrays, each placed where its first task was.
  const near = (a, b) => (a.days != null && b.days != null && Math.abs(a.days - b.days) <= 14)
    || (a.unit === "mi" && b.unit === "mi" && a.left != null && b.left != null && Math.abs(a.left - b.left) <= 500);
  function groupDue(list) {
    const groups = [];
    const can = (k) => k.jar === "vehicles" && !k.noDate && k.unit !== "hr" && (k.days != null || k.left != null);
    for (const k of list) {
      const g = can(k) && groups.find((x) => can(x[0]) && x[0].thingId === k.thingId && x.every((m) => near(m, k)));
      if (g) g.push(k); else groups.push([k]);
    }
    return groups;
  }

  const api = { groupDue, JARS, NAME, ADD_LABEL, FIRST, STEP, FINANCE_LINE, MPG_FIRST, vehicleOrder, mpgCap, tasksCount, attnText, boxesFor, wittyShown, wittyLine, cap, thingsFor, thingMeta, shopNameCheck, swipeAction, filteredBoxOpen };
  if (req) module.exports = api; else root.JarPage = api;
})(typeof self !== "undefined" ? self : this);
