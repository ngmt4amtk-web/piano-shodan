import { scoreFrame, tightFrame, scorePages, highlightNote, insertScoreLayer, addBassNames, addTrebleNames } from "./score-frame.mjs";
import { Practice, noteName, openMic, releaseMic } from "./practice.mjs";
import { createHolder, detect, TOL } from "./pitch.js";
import { alignPerformance, scorePerformance, damageFor } from "./battle-score.mjs";
import { childWords } from "./child-text.mjs";
import { day } from "./state.mjs";
import { adventureState, BUDDY_LINES, WORLDS, buildLesson, needsBreak,
  battleResult, weekNumber, streak } from "./journey.mjs";

const esc = value => String(value ?? "").replace(/[&<>"']/g,
  c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const words = value => esc(childWords(value));
const image = (name, cls = "", alt = "") =>
  `<img class="art ${cls}" src="./art/${name}.webp" alt="${esc(alt)}" draggable="false">`;
const B = (label, action, cls = "", extra = "") =>
  `<button type="button" class="${cls}" data-game="${action}" ${extra}>${label}</button>`;
const TITLES = {
  confirm: "音と ゆびを たしかめよう", play: "ピアノでひこう", mimic: "まねしてひこう", finger: "どのゆび？",
  note: "この音を、ピアノでひこう", listen: "どっちが高い？", rhythm: "リズムをたたこう", teacher: "先生に聞いてもらおう"
};
const WHITE = [0, 2, 4, 5, 7, 9, 11, 12];
const RULES = ["先生は左手でひく", "先生は目をつぶる", "先生はしゃべりながら", "先生は2ばいの速さ", "先生のこうげきは半分", "先生は小ゆびだけ"];

export class Adventure {
  constructor({ root, store, piano, catalog, songs, navigate, notify }) {
    Object.assign(this, { root, store, piano, catalog, songs, navigate, notify });
    this.cache = new Map();
    this.battleTimers = new Set();
    this.lessonTimers = new Set();
    this.waitResolvers = new Map();
    this.serial = 0;
    root.addEventListener("click", event => {
      const el = event.target.closest("[data-game]");
      if (!el || el.disabled) return;
      this.act(el.dataset.game, el).catch(error => this.fail(error));
    });
    root.addEventListener("input", event => this.input(event.target));
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.practice?.stop();
        if (this.route === "boss" && this.battle?.active) { this.clearBattleTimers(); this.stopBattleMic(); this.applyBattleDamage(); this.battle.phase = "paused"; }
        this.modelToken = (this.modelToken || 0) + 1;
        if (this.lesson && this.route === "lesson") this.persistLesson();
      } else if (this.route === "boss" && this.battle?.active && this.battle.phase === "paused") {
        if (!this.battle.child || !this.battle.teacher || this.battle.round >= 8) this.endBattle(false);
        else this.renderBattle();
      } else if (this.lesson && this.route === "lesson") {
        this.renderQuestion(true).catch(error => this.fail(error));
      }
    });
    window.addEventListener("pagehide", () => {
      this.practice?.stop();
      if (this.lesson && this.route === "lesson") this.persistLesson();
    });
    this.tick = setInterval(() => this.clock(), 250);
  }

  get a() { return adventureState(this.store.state.shodan); }
  save() { this.store.save(); }
  buddy() {
    const n = Object.keys(this.a.bosses).length;
    return `buddy-dog-${n === 0 ? 1 : n === 1 ? 2 : n < 4 ? 4 : n < 7 ? 5 : 6}`;
  }
  line(index = Math.floor(Math.random() * BUDDY_LINES.length)) { return BUDDY_LINES[index % BUDDY_LINES.length]; }
  say(text, picture = this.buddy()) {
    return `<div class="buddy-says">${image(picture, "buddy-portrait")}<div class="bubble" role="status">${esc(text)}</div></div>`;
  }
  shell(title, body, cls = "", back = "home") {
    document.body.dataset.screen = this.route;
    document.body.classList.add("adventure");
    this.root.innerHTML = `<header class="ad-header">${B("‹ マップ", "nav:" + back, "small-button")}
      <span class="ad-wordmark">ピアノ初段<span class="wordmark-dot">●</span></span>
      <span class="mini-xp">★ ${this.a.xp}</span></header>
      <main class="ad-main ${cls}"><h1 tabindex="-1">${esc(title)}</h1>${body}</main>`;
  }
  clearBattleTimers() { for (const timer of this.battleTimers) clearTimeout(timer); for (const timer of this.battleTimers) { this.waitResolvers.get(timer)?.(); this.waitResolvers.delete(timer); } this.battleTimers.clear(); }
  battleLater(fn, delay) {
    const b = this.battle, token = b.token, round = b.round;
    const timer = setTimeout(() => { this.battleTimers.delete(timer); if (this.battle !== b || !b.active || b.token !== token || b.round !== round) return; fn(); }, delay);
    this.battleTimers.add(timer); return timer;
  }
  clearLessonTimers() { for (const timer of this.lessonTimers) clearTimeout(timer); for (const timer of this.lessonTimers) { this.waitResolvers.get(timer)?.(); this.waitResolvers.delete(timer); } this.lessonTimers.clear(); }
  lessonLater(fn, delay) {
    const lesson = this.lesson, id = lesson.id, index = lesson.index;
    const timer = setTimeout(() => { this.lessonTimers.delete(timer); if (this.route !== "lesson" || this.lesson !== lesson || this.lesson.id !== id || this.lesson.index !== index) return; fn(); }, delay);
    this.lessonTimers.add(timer); return timer;
  }
  waitLesson(delay) {
    return new Promise(resolve => { const timer = this.lessonLater(() => { this.waitResolvers.delete(timer); resolve(); }, delay); this.waitResolvers.set(timer, resolve); });
  }
  waitBattle(delay) {
    return new Promise(resolve => { const timer = this.battleLater(() => { this.waitResolvers.delete(timer); resolve(); }, delay); this.waitResolvers.set(timer, resolve); });
  }
  leave() {
    this.clearLessonTimers();
    this.clearBattleTimers();
    releaseMic();
    if (this.lesson && this.route === "lesson") this.persistLesson();
    this.lesson = null;
    this.serial++;
    this.practice?.stop();
    this.stopBattleMic();
    if (this.battle) this.battle.active = false;
    this.practice = null;
    this.modelToken = (this.modelToken || 0) + 1;
    clearTimeout(this.transition);
    clearTimeout(this.autoReturn);
    clearTimeout(this.maskTimer);
    this.route = null;
    this.busy = false;
    document.body.classList.remove("adventure");
  }
  async show(route, id) {
    this.route = route;
    document.body.classList.add("adventure");
    if (route === "home") this.map();
    if (route === "lesson") await this.startLesson(id);
    if (route === "boss") this.bossSetup(Number(id) || 0);
    if (route === "create") this.create();
    if (route === "collection") this.collection();
    if (route === "found") this.found();
    if (route === "rest") this.rest(() => this.navigate("home"));
  }
  fail(error) {
    this.notify(error.message || "もう1回ためしてね。");
    this.busy = false;
    if (this.lesson && this.route === "lesson") {
      this.shell("もう1回ひらこう", `<p role="alert">楽ふがとどきませんでした。</p>
        ${B("もう1回ひらく", "retry-question", "big-button")}`, "center-stage");
    }
  }

  map() {
    const current = this.catalog.drills.find(d => d.id === this.a.resume?.id) ||
      this.catalog.drills.find(d => !this.a.completed[d.id]) || this.catalog.drills.at(-1);
    const openCh = Math.max(current.ch, this.catalog.drills.find(d => !this.a.completed[d.id])?.ch ?? 8);
    this.shell("音のぼうけん", `<div class="map-motto"><span>きょうは、どこまで？</span><span class="map-counter">${Object.keys(this.a.completed).length} / 42</span></div>
      <div class="trail-worlds">${WORLDS.map((world, ch) => {
        const drills = this.catalog.drills.filter(d => d.ch === ch);
        const done = drills.filter(d => this.a.completed[d.id]).length;
        const path = ["M 190 28"];
        for (let i = 1; i < drills.length + 2; i++) {
          const from = [190, 275, 190, 105][(i - 1) % 4];
          const to = [190, 275, 190, 105][i % 4];
          const y = (i - 1) * 124 + 28;
          path.push(`C ${from} ${y + 75}, ${to} ${y + 49}, ${to} ${y + 124}`);
        }
        return `<section class="trail-world world-${world.color}" id="world-${ch}" aria-label="${esc(world.name)}">
          <div class="world-banner"><span class="world-number">${String(ch + 1).padStart(2, "0")}</span><div><small>${ch === 8 ? "きょく" : "音のぼうけん"}</small><h2>${esc(world.name)}</h2></div><span>${ch === 8 ? "18曲" : `${done}/${drills.length}`}</span></div>
          ${ch === 8 ? `<div class="song-island">${image("journey-3", "piano-house")}<h3>すきなきょくに、会いにいこう。</h3>${B("18きょくの地図へ", "nav:chapter/8", "big-button")}</div>` :
          `<div class="trail" style="--steps:${drills.length + 2}">
            <svg class="trail-line" viewBox="0 0 380 ${(drills.length + 1) * 124 + 28}" preserveAspectRatio="none" aria-hidden="true"><path d="${path.join(" ")}"/></svg>
            ${drills.map((d, i) => {
              const x = [50, 72.4, 50, 27.6][i % 4];
              const completed = !!this.a.completed[d.id];
              const locked = ch > openCh;
              return `<div class="trail-stop ${i % 4 === 1 ? "stop-right" : i % 4 === 3 ? "stop-left" : ""} ${d.id === current.id ? "current-stop" : ""}" style="--x:${x}%;--row:${i}" data-stop="${d.id}">
                ${d.id === current.id ? `<div class="map-buddy">${image(this.a.lastPlayed && Date.now() - this.a.lastPlayed > 14 * 86400000 ? "buddy-dog-3" : this.buddy(), "bouncing")}<span class="bubble">${esc(this.a.resume ? "つづき、いこ。" : "ちょっとひいて。")}</span></div>` : ""}
                ${B(completed ? "✓" : locked ? "·" : "♪", "step:" + d.id, `step ${completed ? "completed" : ""} ${d.id === current.id ? "current" : ""}`,
                  `data-step="${d.id}" aria-label="${words(d.title)}${completed ? "、できた" : ""}" aria-expanded="false" ${locked ? 'aria-disabled="true"' : ""}`)}
                <span class="step-name">${words(d.title)}</span><div class="step-ticket" hidden></div>
              </div>`;
            }).join("")}
            <div class="trail-chest" style="--row:2">${B(image("fx-3"), "chest:" + ch, "art-button", 'aria-label="たからばこをのぞく"')}</div>
            <div class="trail-scenery scenery-one" aria-hidden="true">${image("journey-4")}</div>
            <div class="trail-scenery scenery-two" aria-hidden="true">${image("journey-5")}</div>
            <div class="boss-stop" style="--row:${drills.length}">${B(image(world.boss) + `<span>${esc(this.a.bossNames[ch] || world.title)}</span>`, "boss-door:" + ch, "boss-door", `aria-label="${esc(world.title)}とたいけつ"`)}
            <span class="boss-step-caption">${this.a.bosses[ch] ? "✓ なかまになった！" : "先生とたいけつ"}</span></div>
            ${ch < 7 ? `<div class="fork-stop" style="--row:${drills.length + 1}"><span>つぎ、どっち？</span>${B("音の道", "branch:" + (ch + 1), "small-button")}${B("リズムの道", "rhythm-branch:" + (ch + 1), "small-button")}</div>` : ""}
          </div>`}</section>`;
      }).join("")}</div>
      <button class="force-tag" data-act="forced">60びょう ひこう</button>
      <nav class="map-nav" aria-label="あそび">${B("♪ つくる", "nav:create")}${B("ずかん", "nav:collection")}${B("音ぷ・きょくあて", "nav:play")}</nav>`, "map-main");
    const header = this.root.querySelector(".ad-header");
    header.innerHTML = `<span class="weekly-streak" aria-label="れんぞく${streak(this.a.weeks)}しゅう"><span class="streak-mark" aria-hidden="true">◈</span><span><small>れんぞく</small><strong>${streak(this.a.weeks)} しゅう</strong></span></span>
      <span class="mini-xp">★ ${this.a.xp}</span>${B(image("fx-5") + "ガチャ", "nav:gacha", "header-gacha")}${B("⚙", "nav:settings", "gear", 'aria-label="先生の部屋"')}`;
    if (this.a.lastCompleted) {
      this.root.querySelector(`[data-step="${this.a.lastCompleted}"]`)?.classList.add("just-completed");
    }
    requestAnimationFrame(() => {
      if (openCh === 8 && !this.a.resume) this.root.querySelector("#world-8")?.scrollIntoView({ block: "start" });
      else this.revealStop(this.root.querySelector(".current-stop"));
    });
  }

  ticket(id) {
    const d = this.catalog.drills.find(d => d.id === id);
    const stop = this.root.querySelector(`[data-stop="${id}"]`);
    if (!d || !stop) return;
    const locked = stop.querySelector(".step").getAttribute("aria-disabled") === "true";
    if (locked) return this.notify("先生のへやからも、ひらけるよ。");
    this.root.querySelectorAll(".step-ticket").forEach(el => { el.hidden = true; });
    this.root.querySelectorAll(".step[aria-expanded]").forEach(el => el.setAttribute("aria-expanded", "false"));
    const ticket = stop.querySelector(".step-ticket");
    ticket.hidden = false;
    stop.querySelector(".step").setAttribute("aria-expanded", "true");
    ticket.innerHTML = `<strong>${words(d.title)}</strong>${!this.a.introduced ?
      `<label>なんてよぶ？<input id="first-name" maxlength="40" autocomplete="off" placeholder="よび名" value="${esc(this.store.state.name)}"></label>` : ""}
      ${B(this.a.resume?.id === id ? "つづける" : "はじめる", "start:" + id, "big-button")}`;
    requestAnimationFrame(() => this.revealStop(stop));
  }
  revealStop(stop) {
    if (!stop || this.route !== "home") return;
    const targets = [...stop.querySelectorAll(".step, .step-name, .step-ticket:not([hidden])")];
    const rects = targets.map(el => el.getBoundingClientRect());
    const top = this.root.querySelector(".ad-header").getBoundingClientRect().bottom + 10;
    const bottom = Math.min(innerHeight, ...[...document.querySelectorAll(".map-nav, .sh-clock")]
      .map(el => el.getBoundingClientRect().top)) - 10;
    const first = Math.min(...rects.map(r => r.top));
    const last = Math.max(...rects.map(r => r.bottom));
    if (innerHeight <= 440) {
      // 短い横画面は現在地を真ん中へ。上の余白に隠れず、次の丸も見える。
      const middle = (first + last) / 2 - (top + bottom) / 2;
      window.scrollBy(0, last - first > bottom - top ? first - top : middle);
      return;
    }
    window.scrollBy(0, last > bottom ? last - bottom : first < top ? first - top : 0);
  }

  songMap() {
    this.route = "song-islands";
    this.shell("18きょくのたから島", `${this.say("ひける音で、きょくに会おう。", "journey-2")}
      <div class="song-path">${this.store.state.order.map((no, i) => {
        const song = this.songs.find(s => s.no === no);
        return `<div class="song-landmark world-${WORLDS[i % 8].color}" style="--side:${i % 2 ? 1 : -1}">
          ${B(image(i % 3 === 0 ? "journey-3" : i % 3 === 1 ? "journey-5" : "journey-6") + `<span class="song-number">${i + 1}</span><strong>${words(song.ja)}</strong>`, "nav:song/" + no, "song-landmark-button", `data-song="${no}"`)}
        </div>`;
      }).join("")}</div>`, "songs-map-main");
  }

  async startLesson(id) {
    this.serial++;
    this.busy = false;
    const drill = this.catalog.drills.find(d => d.id === id) || this.catalog.drills[0];
    const drillIndex = this.catalog.drills.indexOf(drill);
    const previous = this.catalog.drills.slice(Math.max(0, drillIndex - 1), drillIndex).reverse();
    const resume = this.a.resume?.id === drill.id ? this.a.resume : null;
    const questions = buildLesson(drill, previous);
    const branch = resume?.branch || this.a.branch;
    if (this.a.input === "teacher") this.a.input = "mic";
    this.a.branch = null;
    this.lesson = { id: drill.id, drill, questions, branch, index: resume ? Math.max(0, Math.min(questions.length - 1, resume.index || 0)) : 0,
      combo: Math.min(questions.length, resume?.combo || 0), best: Math.min(questions.length, resume?.best || 0), correct: Math.min(questions.length, resume?.correct || 0) };
    this.a.introduced = true;
    this.store.state.shodan.lastDrill = drill.id;
    if (!this.store.state.lessonStart || Date.now() - this.store.state.lessonStart > 1800000 || this.a.sessionEnded) {
      this.store.state.lessonStart = Date.now();
      this.a.breaks = 0;
      this.a.sessionEnded = false;
      this.store.state.shodan.lessonNotice = 0;
    }
    this.persistLesson();
    await this.renderQuestion();
  }
  persistLesson() {
    const { id, index, combo, best, correct, branch } = this.lesson;
    this.a.resume = { id, index, combo, best, correct, branch };
    this.save();
  }
  q() { return this.lesson.questions[this.lesson.index]; }
  async layoutFor(q) {
    const d = this.catalog.drills.find(d => d.id === q.drillId) || this.lesson.drill;
    const p = d.positions[d.pos[0]];
    const key = p.layouts[d.hands === "B" && q.hand === "B" ? "B" : q.hand];
    if (!this.cache.has(key)) {
      const response = await fetch(new URL("../data/drills/" + key, import.meta.url));
      if (!response.ok) throw Error("楽ふがとどきません。もう1回ひらこう。");
      const layout = await response.json();
      const svg = await fetch(new URL("../data/drills/" + layout.svg, import.meta.url));
      if (!svg.ok) throw Error("楽ふがとどきません。もう1回ひらこう。");
      this.cache.set(key, { ...layout, source: await svg.text() });
    }
    return this.cache.get(key);
  }
  async renderQuestion(resuming = false) {
    this.clearLessonTimers();
    this.practice?.stop();
    this.busy = false;
    this.modelToken = (this.modelToken || 0) + 1;
    const token = ++this.serial;
    if (needsBreak(this.a, this.store.state.lessonStart) || this.a.restUntil > Date.now()) {
      return this.rest(() => this.renderQuestion());
    }
    this.route = "lesson";
    const q = this.q();
    q.type = q.originalType || q.type;
    this.shell(q.recall ? "おもいだしクイズ" : TITLES[q.type], `<div class="lesson-top"><div class="lesson-progress" role="progressbar" aria-label="レッスンのすすみぐあい" aria-valuemin="0" aria-valuemax="${this.lesson.questions.length}" aria-valuenow="${this.lesson.index}"><span style="width:${this.lesson.index / this.lesson.questions.length * 100}%"></span></div><strong>${this.lesson.index + 1}/${this.lesson.questions.length}</strong><span class="combo">${this.lesson.combo} れんぞく</span></div>
      <section class="question-stage" data-type="${q.type}">
        <div class="question-buddy">${this.say(q.finale ? "さいご、つなげてみよ。" : q.warmup ? "まず、4つひこう。" : this.line(this.lesson.index + this.a.xp))}</div>
        <div class="question-content"><div class="question-caption">${q.hand === "B" ? "りょう手" : q.hand === "L" ? "左手" : "右手"}${q.finale ? "・さいごまで" : ""}</div>
          <div id="question-score" class="question-score" aria-label="楽ふをよみこみ中" role="status">楽ふをひらいてるよ…</div>
          <div id="note-trail" class="note-trail"></div><p id="question-status" role="status" aria-live="polite"></p>
          <div id="question-controls"></div><div class="question-tools">${q.type === "confirm" ? "" : `${B("おてほん", "model", "small-button")}${B("ヒント", "hint", "small-button")}${B("もう1回", "repeat", "small-button")}`}</div>
          <details class="input-options" ${["confirm", "finger", "note"].includes(q.type) ? "hidden" : ""}><summary>ひき方をかえる</summary><div>${B("ピアノ・マイク", "input:mic")}${B("画面のけんばん", "input:keys")}${B("先生チェック", "input:teacher")}</div></details>
        </div>
      </section>`, "lesson-main");
    this.layout = await this.layoutFor(q);
    if (token !== this.serial) return;
    this.noteIndex = 0;
    this.scorePage = 0;
    this.paintScore(0);
    this.controls();
    if (q.type === "listen") {
      this.root.querySelector("#question-score").innerHTML = '<div class="listening-notes" aria-hidden="true"><span>1 ♪</span><span>2 ♪</span></div>';
      this.root.querySelector("#note-trail").hidden = true;
    }
    this.persistLesson();
    window.scrollTo(0, 0);
    this.root.querySelector("h1")?.focus({ preventScroll: true });
    if (q.type === "confirm") {
      this.confirmModel();
    } else if (["play", "mimic"].includes(q.type)) {
      if (this.a.input === "teacher") this.teacherFallback();
      else if (q.type === "mimic" && !resuming) await this.model(true);
      else await this.listenForNotes();
    } else if (q.type === "listen") {
      await this.listenPair();
    } else if (q.type === "rhythm") {
      this.startRhythm();
    }
  }

  paintScore(index) {
    this.noteIndex = index;
    const host = this.root.querySelector("#question-score");
    if (!host || !this.layout) return;
    const q = this.q();
    const events = q.events;
    const target = events[Math.min(index, events.length - 1)];
    // クイズでは問題の音を含む元の手の楽譜を、その前後とともに示す。
    const quiz = q.type === "finger" || q.type === "note";
    const context = quiz ? this.layout.notes.filter(n => n.hand === (q.hand || target.hand)).map(n => ({ ...n, t: n.t })) : events;
    const chunkSize = q.type === "confirm" || quiz ? 5 : host.clientWidth < 440 ? 4 : 8;
    const pages = scorePages(context, chunkSize, q.hand === "B");
    const selected = q.type === "teacher" ? Math.min(this.scorePage || 0, pages.length - 1) :
      pages.findIndex(page => quiz ? page.some(n => n.m === target.m && Math.abs(n.t - (target.gt ?? target.t)) < .0001) : page.includes(target));
    const visible = pages[Math.max(0, selected)];
    const chunk = Math.max(0, events.indexOf(visible[0]));
    const notes = this.layout.notes.filter(n => visible.some(e => (!e.hand || e.hand === n.hand) && e.m === n.m && Math.abs((e.gt ?? e.t) - n.t) < .0001));
    const svg = new DOMParser().parseFromString(this.layout.source, "image/svg+xml").documentElement;
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", `${q.hand === "L" ? "左手" : "右手"}の楽ふ。${visible.map(n => noteName(n.m)).join("、")}`);
    if (["finger", "note"].includes(q.type)) svg.querySelector('[aria-label="ゆびばんごう"]')?.remove();
    if (q.type === "confirm") svg.querySelectorAll('[aria-label="ゆびばんごう"] text').forEach(text => text.setAttribute("font-size", "2.6"));
    const stripped = ["finger", "note"].includes(q.type);
    const [x, , w] = scoreFrame(this.layout);
    const [, y, , h] = tightFrame(this.layout, notes, stripped);
    if (notes.length) {
      const firstX = Math.min(...notes.map(n => n.x));
      const lastX = Math.max(...notes.map(n => n.x));
      const before = this.layout.notes.filter(n => n.x < firstX - .01);
      const after = this.layout.notes.filter(n => n.x > lastX + .01);
      const left = before.length ? Math.min(firstX - 1.25, (Math.max(...before.map(n => n.x)) + firstX) / 2) : x;
      const right = after.length ? Math.max(lastX + 1.25, (Math.min(...after.map(n => n.x)) + lastX) / 2) : x + w;
      svg.setAttribute("viewBox", `${left} ${y} ${right - left} ${h}`);
      svg.setAttribute("width", right - left);
      svg.setAttribute("height", h);
      const layer = document.createElementNS("http://www.w3.org/2000/svg", "g");
      layer.classList.add("score-highlights");
      for (const n of notes) {
        if (quiz) {
          if (n.m === target.m && Math.abs(n.t - (target.gt ?? target.t)) < .0001) {
            if (q.type === "note") {
              const band = highlightNote(n, this.layout.staffLines, false);
              band.setAttribute("y", n.y - .45);
              band.setAttribute("height", .9);
              layer.append(band);
            }
            const ring = document.createElementNS("http://www.w3.org/2000/svg", "ellipse");
            for (const [key, value] of Object.entries({cx: n.x, cy: n.y, rx: 1.15, ry: .85, fill: "#e43d45", opacity: .7, class: "quiz-target"})) ring.setAttribute(key, value);
            layer.append(ring);
          }
          continue;
        }
        const eventIndex = events.findIndex((e, i) => i >= chunk && (!e.hand || e.hand === n.hand) && e.m === n.m && Math.abs((e.gt ?? e.t) - n.t) < .0001);
        if (eventIndex > index) continue;
        layer.append(highlightNote(n, this.layout.staffLines, eventIndex < index));
      }
      insertScoreLayer(svg, layer);
      if (quiz) {
        const chosen = notes.filter(n => n.m === target.m && Math.abs(n.t - (target.gt ?? target.t)) < .0001);
        addBassNames(svg, chosen.map(n => ({ ...n, hand: "L" })), true, this.layout.staffLines, 3.5);
      } else {
        addBassNames(svg, notes, q.type === "confirm" || this.store.state.shodan.bassNames !== false, this.layout.staffLines);
        if (q.type === "confirm") addTrebleNames(svg, notes, this.layout.staffLines);
      }
      svg.addEventListener("click", e => {
        const point = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse());
        const nearest = notes.map(n => ({ n, d: Math.hypot(n.x - point.x, n.y - point.y) })).sort((a, b) => a.d - b.d)[0];
        if (!nearest || nearest.d > 3) return;
        const selected = events.findIndex((event, i) => i >= chunk && event.m === nearest.n.m && Math.abs((event.gt ?? event.t) - nearest.n.t) < .0001);
        // もどってやり直す時だけ選べる。先の音へ飛んでクリアにはしない。
        if (selected < 0 || selected > index) return;
        if (this.practice && ["play", "mimic", "note"].includes(q.type)) {
          this.practice.index = selected;
          this.practice.holder?.reset();
        }
        this.paintScore(selected);
      });
    }
    host.replaceChildren(svg);
    if (q.type === "teacher" && pages.length > 1) {
      const pager = document.createElement("nav");
      pager.className = "score-pages";
      pager.setAttribute("aria-label", "楽ふをおくる");
      pager.innerHTML = `${B("まえ", "score-page:-1", "small-button", selected === 0 ? "disabled" : "")}
        <span>${selected + 1}/${pages.length}</span>${B("つぎ", "score-page:1", "small-button", selected === pages.length - 1 ? "disabled" : "")}`;
      host.append(pager);
    }
    host.removeAttribute("role");
    host.removeAttribute("aria-label");
    const trail = this.root.querySelector("#note-trail");
    trail.dataset.index = index;
    if (q.type === "finger" && q.quiz) {
      trail.innerHTML = q.events.map((n, i) => `<span class="note-pebble ${i < index ? "played" : ""}" ${i === index ? 'aria-current="step"' : ""}>${i < index ? "✓" : ""}</span>`).join("");
    } else trail.innerHTML = visible.map((n, i) => `<span aria-label="${noteName(n.m)}" class="note-pebble ${chunk + i < index ? "played" : ""}" ${chunk + i === index ? 'aria-current="step"' : ""}>${chunk + i < index ? "✓" : ""}</span>`).join("");
    const keyboard = this.root.querySelector("#question-controls .ad-keyboard");
    if (keyboard && target && !keyboard.querySelector(`[data-midi="${target.m}"]`)) {
      keyboard.outerHTML = this.keys(q.type === "confirm" ? "confirm-key" : "key", Math.floor(target.m / 12) * 12);
    }
  }

  keys(action = "key", base) {
    base ??= Math.floor(this.q().events[0].m / 12) * 12;
    const white = WHITE.map((n, i) => B(`<span>${noteName(base + n)}</span>`, action + ":" + (base + n), "piano-white", `data-midi="${base + n}" style="--key:${i}" aria-label="${noteName(base + n)}、${Math.floor((base + n) / 12) - 1}オクターブ"`)).join("");
    const blacks = [1, 3, 6, 8, 10].map((n, i) => B("", action + ":" + (base + n), "piano-black", `data-midi="${base + n}" style="--black:${[1, 2, 4, 5, 6][i]}" aria-label="${noteName(base + n)}"`)).join("");
    return `<div class="ad-keyboard" role="group" aria-label="画面のけんばん">${white}${blacks}</div>`;
  }
  controls() {
    const q = this.q();
    const host = this.root.querySelector("#question-controls");
    if (q.type === "confirm") {
      host.innerHTML = this.keys("confirm-key") + `<div class="confirm-buttons">${B("もう1回きく", "confirm-repeat", "small-button")}${B("わかった！", "confirm-done", "big-button")}</div>`;
    } else if (q.type === "note") {
      host.innerHTML = this.keys();
      this.setStatus(q.recall ? "さっき ひいた この音は？" : "この音を画面のけんばんでおそう。");
    } else if (["play", "mimic"].includes(q.type)) {
      host.innerHTML = this.a.input === "keys" ? this.keys() :
        `<div class="mic-listening"><span class="sound-bars" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><span>マイク オン</span></div>${B("先生チェックにする", "fallback", "small-button")}`;
    } else if (q.type === "finger") {
      const choices = [1, 2, 3, 4, 5];
      host.innerHTML = `<div class="finger-answers" role="group" aria-label="ゆびをえらぶ">${choices.map(n => B(`<strong>${n}</strong><span>${["", "おやゆび", "ひとさしゆび", "中ゆび", "くすりゆび", "小ゆび"][n]}</span>`, "answer:" + n, "finger-choice")).join("")}</div>`;
      if (q.quiz) { try { this.piano.note(q.events[this.noteIndex].m); } catch {} }
      this.setStatus(q.recall ? (q.previousTitle ? `1つまえの「${q.previousTitle}」では、この音を何ばんでひいた？` : "さっき ひいた この音は、何ばんだった？") : `この音は、何ばんのゆび？　${this.noteIndex + 1}/3`);
    } else if (q.type === "listen") {
      host.innerHTML = `<div class="listen-answers">${B("1こめ", "answer:first", "big-button")}${B("2こめ", "answer:second", "big-button")}</div>`;
    } else if (q.type === "rhythm") {
      host.innerHTML = `<div class="beat-dots" aria-hidden="true">${q.events.map(() => "<i></i>").join("")}</div>${B("トン！", "tap", "tap-drum", 'aria-label="リズムをたたく"')}`;
    } else {
      host.innerHTML = `<p class="teacher-label">先生、どうだった？</p><div class="teacher-answers">${B("○ できた", "judge:yes", "big-button")}${B("× もう1回", "judge:no", "light-button")}</div>`;
      this.setStatus("ひいたら、先生が○か×をおしてね。");
    }
  }
  setStatus(text, kind = "") {
    const el = this.root.querySelector("#question-status");
    if (el) { el.textContent = text; el.dataset.kind = kind; }
  }
  async confirmModel() {
    const q = this.q();
    const token = this.modelToken = (this.modelToken || 0) + 1;
    try { await this.piano.unlock(); } catch { /* The visual guide still works. */ }
    for (let i = 0; i < q.events.length; i++) {
      if (token !== this.modelToken || this.route !== "lesson") return;
      const n = q.events[i];
      this.paintScore(i);
      const key = this.root.querySelector(`[data-midi="${n.m}"]`);
      key?.classList.add("key-hint");
      if (key && n.f) key.insertAdjacentHTML("beforeend", `<b class="confirm-finger">${n.f}</b>`);
      try { this.piano.note(n.m); } catch {}
      await this.waitLesson(700);
      key?.classList.remove("key-hint");
      key?.querySelector(".confirm-finger")?.remove();
    }
  }
  teacherFallback() {
    const q = this.q();
    if (q.type !== "teacher") q.originalType = q.type;
    q.type = "teacher";
    this.practice?.stop();
    this.root.querySelector(".question-stage").dataset.type = "teacher";
    this.root.querySelector("h1").textContent = TITLES.teacher;
    this.controls();
    this.paintScore(0);
  }
  async listenForNotes() {
    const stage = this.root.querySelector(".question-stage");
    if (stage) stage.dataset.phase = "waiting";
    const q = this.q();
    const offset = q.events[0].t;
    const events = q.events.map(n => ({ ...n, t: n.t - offset }));
    const end = Math.max(...events.map(n => n.t + n.d));
    this.practice = new Practice({ drill: this.lesson.drill,
      position: { events: { [q.hand]: events }, end },
      stage: { hand: q.hand, metro: false }, piano: this.piano, bpm: 90,
      input: this.a.input || "mic",
      onStatus: (text, kind) => {
        if (kind === "teacher") return this.teacherFallback();
        if (kind === "wrong") { this.wrong(text); return; }
        if (kind === "mic-error") {
          this.setStatus("先生チェックでも、つづけられるよ。", kind);
          this.root.querySelector("#question-controls").innerHTML = `<p class="teacher-label">マイクがつかえません</p>${B("マイクをオンにする", "mic-retry", "big-button")}${B("先生チェックにする", "fallback", "small-button")}`;
          return;
        }
        if (kind === "loading") this.setStatus("マイクの用意中。先生チェックでもいけるよ。");
        else this.setStatus(this.a.input === "keys" ? "楽ふの音をひこう。" : "ピアノで、ひいてみよう。");
      },
      onLevel: level => { const bars = this.root.querySelector(".sound-bars"); if (bars) bars.style.setProperty("--mic-level", Math.max(.15, level)); },
      onProgress: index => {
        this.paintScore(index);
        if (index > 0 && this.a.input === "keys") this.sound("note");
      },
      onEnd: () => this.correct()
    });
    await this.practice.start();
  }
  async sound(kind = "tap") {
    try {
      await this.piano.unlock();
      const c = this.piano.context;
      const complete = kind === "complete";
      const success = kind === "success" || complete;
      const pitches = complete ? [72, 76, 79, 84, 88] : success ? [76, 79, 84] : kind === "wrong" ? [55, 53] : kind === "hit" ? [43, 36] : kind === "note" ? [88] : [81];
      pitches.forEach((m, i) => this.piano.note(m, c.currentTime + i * (complete ? .16 : .075),
        complete ? .38 : success ? .18 : .07, success ? .3 : .16));
    } catch { /* Visual response and teacher input remain available. */ }
  }
  async model(thenListen = false) {
    this.practice?.stop();
    const q = this.q();
    const token = this.modelToken = (this.modelToken || 0) + 1;
    this.setStatus("まず、聞いてね。");
    const stage = this.root.querySelector(".question-stage");
    if (stage) stage.dataset.phase = "model";
    this.root.querySelectorAll("#question-controls button").forEach(el => { el.disabled = true; });
    this.root.querySelector(".buddy-portrait")?.classList.add("bouncing");
    try { await this.piano.unlock(); } catch { return this.teacherFallback(); }
    const events = q.events;
    const offset = events[0].t;
    const start = this.piano.context.currentTime;
    const unit = 1.5;
    events.forEach(n => this.piano.note(n.m, start + (n.t - offset) * unit, Math.min(.65, (n.soundD ?? n.d) * unit)));
    const duration = (Math.max(...events.map(n => n.t + n.d)) - offset) * unit * 1000;
    await this.waitLesson(duration + 100);
    if (token !== this.modelToken || this.route !== "lesson") return;
    this.root.querySelector(".buddy-portrait")?.classList.remove("bouncing");
    this.setStatus("こんどは、きみのばん。");
    if (stage) stage.dataset.phase = "waiting";
    this.root.querySelectorAll("#question-controls button").forEach(el => { el.disabled = false; });
    if (["play", "mimic", "note"].includes(q.type) || thenListen) await this.listenForNotes();
  }
  async listenPair() {
    const q = this.q();
    const first = q.events[0].m;
    const other = q.events[1]?.m;
    q.listenNotes = [first, other !== undefined && other !== first ? other : first + 2];
    q.answer = q.listenNotes[0] > q.listenNotes[1] ? "first" : "second";
    this.setStatus("どっちが高い？ 聞き直してもいいよ。");
    try {
      await this.piano.unlock();
      q.listenNotes.forEach((n, i) => this.piano.note(n, this.piano.context.currentTime + i * .65, .4));
    } catch { this.setStatus("音を出すには「おてほん」をおしてね。"); }
  }
  startRhythm() {
    this.rhythm = { index: 0, start: null, modelAt: performance.now() };
    this.setStatus("音のまねで、トン、トン。");
    const q = this.q();
    this.piano.unlock().then(() => {
      q.events.forEach((n, i) => this.piano.click(this.piano.context.currentTime + (n.t - q.events[0].t) * 2, i === 0));
    }).catch(() => {});
  }
  tap() {
    if (this.busy) return;
    const q = this.q();
    const r = this.rhythm;
    if (r.start === null) r.start = performance.now();
    const expected = (q.events[r.index].t - q.events[0].t) * 2000;
    const elapsed = performance.now() - r.start;
    const gaps = q.events.slice(1).map((n, i) => (n.t - q.events[i].t) * 2000).filter(gap => gap > 0);
    const tolerance = Math.min(380, ...gaps.map(gap => gap / 2));
    if (r.index && Math.abs(elapsed - expected) > tolerance) {
      this.wrong("音といっしょに、もう1回。");
      this.startRhythm();
      this.root.querySelectorAll(".beat-dots i").forEach(el => el.classList.remove("beat-hit"));
      return;
    }
    this.root.querySelectorAll(".beat-dots i")[r.index]?.classList.add("beat-hit");
    this.paintScore(++r.index);
    if (r.index === q.events.length) this.correct();
  }
  wrong(text = "もう1回、さがそう。") {
    this.lesson.combo = 0;
    this.setStatus(text, "wrong");
    this.sound("wrong");
    const stage = this.root.querySelector(".question-stage");
    stage?.classList.remove("wiggle");
    requestAnimationFrame(() => stage?.classList.add("wiggle"));
    this.persistLesson();
  }
  correct() {
    if (this.busy || this.route !== "lesson") return;
    this.busy = true;
    this.practice?.stop();
    this.sound("success");
    this.lesson.correct++;
    this.lesson.combo++;
    this.lesson.best = Math.max(this.lesson.best, this.lesson.combo);
    this.root.querySelector(".question-stage")?.classList.add("question-correct");
    this.setStatus("✓ " + this.line(this.lesson.correct + 2), "correct");
    this.root.querySelectorAll("#question-controls button, .question-tools button, .input-options button").forEach(el => { el.disabled = true; });
    const index = this.lesson.index + 1;
    this.lessonLater(() => {
      if (index >= this.lesson.questions.length) this.finishLesson();
      else {
        this.lesson.index = index;
        this.persistLesson();
        this.renderQuestion().catch(error => this.fail(error));
      }
    }, 650);
  }
  finishLesson() {
    const l = this.lesson;
    const xp = 10 + l.best;
    this.a.completed[l.id] = true;
    this.a.lastCompleted = l.id;
    this.a.xp += xp;
    this.a.lastPlayed = Date.now();
    const week = weekNumber();
    if (!this.a.weeks.includes(week)) this.a.weeks.push(week);
    this.a.resume = null;
    this.store.state.shodan.done[l.id + ":" + (l.drill.hands === "L" ? "L" : l.drill.hands === "B" ? "B" : "R")] = true;
    this.store.state.shodan.credits++;
    const surprise = Object.keys(this.a.completed).length % 3 === 0 && this.a.surpriseAt !== Object.keys(this.a.completed).length;
    if (surprise) this.a.surpriseAt = Object.keys(this.a.completed).length;
    this.save();
    this.route = "complete";
    this.shell("ひけたじゃん！", `<div class="finish-scene">${image("fx-4", "finish-stars")}${image(this.buddy(), "finish-buddy")}</div>
      <div class="finish-numbers"><span><strong>+${xp}</strong>ほし</span><span><strong>${l.best}</strong>れんぞく</span></div>
      <p class="finish-line">${esc(this.line(l.best))}</p><p class="auto-label">マップへもどるよ</p>`, "finish-main");
    this.sound("complete");
    this.lesson = null;
    this.autoReturn = setTimeout(() => surprise ? this.surprise() : this.navigate("home"), surprise ? 800 : 2300);
  }
  surprise() {
    this.route = "surprise";
    this.shell("あ、何か見つけた。", `${image("fx-3", "surprise-chest")}<p>たからばこに、きらきらの音！</p>`, "center-stage");
    this.sound("success");
    this.autoReturn = setTimeout(() => this.navigate("home"), 1200);
  }

  bossSetup(ch) {
    this.bossCh = Math.max(0, Math.min(7, ch));
    this.battle = null;
    this.rule = "";
    this.spins = 0;
    this.renderBossSetup();
  }
  renderBossSetup() {
    const world = WORLDS[this.bossCh];
    this.shell("先生とたいけつ", `<div class="boss-intro">${image(world.boss, "boss-intro-art")}<div><span class="eyebrow">BOSS ${this.bossCh + 1}</span><h2>${esc(this.a.bossNames[this.bossCh] || world.title)}</h2><p>きみと${esc(this.a.buddy)}で、いくぞ。</p></div></div>
      <div class="boss-rules"><h3>先生のハンデ</h3><p class="handicap-result">${esc(this.rule || "ルーレットで決めよう！")}</p>
        ${B(this.spins ? "もう1回まわす" : "ルーレットをまわす", "battle-spin", "light-button", this.spins >= 2 ? "disabled" : "")}
        <label class="custom-rule-label">自分のルール<input id="custom-rule" maxlength="60" placeholder="こんなルールはどう？" value="${esc(this.customRule || "")}"></label>
        ${B("たいけつする", "battle-start", "big-button", this.rule ? "" : "disabled")}
        <p class="boss-fineprint">4回ずつ。HPのさが10までなら引き分け。</p></div>`, "boss-setup");
  }
  startBattle() {
    this.practice?.stop();
    this.battle = { child: 100, teacher: 100, turn: "child", round: 0,
      maskUntil: 0, used: { child: false, teacher: false }, active: true, phase: "ready", token: 0 };
    this.renderBattle();
  }
  battleTask() {
    const b = this.battle;
    const drills = this.catalog.drills.filter(d => d.ch === this.bossCh);
    const candidates = [];
    for (const drill of drills) {
      const events = drill.positions[drill.pos[0]].events;
      for (const hand of ["R", "L"]) {
        const notes = events[hand] || [];
        if (notes.length && new Set(notes.map(n => n.t)).size === notes.length)
          candidates.push({ drill, hand, notes, arpeggio: false });
      }
    }
    if (!candidates.length) {
      for (const drill of drills) {
        const events = drill.positions[drill.pos[0]].events;
        for (const hand of ["R", "L"]) {
          const notes = events[hand] || [];
          if (!notes.length) continue;
          const sorted = [...notes].sort((a, b) => a.t - b.t || a.m - b.m);
          candidates.push({ drill, hand, arpeggio: true,
            notes: sorted.map((n, i) => ({ ...n, originalT: n.t, t: i * .25 })) });
        }
      }
    }
    const count = b.turn === "child" ? Math.min(8, 4 + Math.floor(b.round / 2) * 2) : 8;
    const pool = b.turn === "child" ? candidates : [...candidates].reverse();
    const candidate = pool.find(c => c.notes.length >= count) || pool[0];
    this.battleDrill = candidate.drill;
    this.battleHand = candidate.hand;
    this.battleArpeggio = candidate.arpeggio;
    this.battleEvents = candidate.notes.slice(0, count);
    const intervals = this.battleEvents.slice(1).map((n, i) => n.t - this.battleEvents[i].t).filter(n => n > 0);
    const min = intervals.length ? Math.min(...intervals) : .25;
    this.battleBpm = Math.max(40, Math.min(90, Math.floor(min * 600)));
    if (b.turn === "teacher" && this.rule === "先生は2ばいの速さ") this.battleBpm *= 2;
  }
  renderBattle() {
    this.stopBattleMic();
    const b = this.battle;
    b.phase = "ready";
    this.battleTask();
    const world = WORLDS[this.bossCh];
    const child = b.turn === "child";
    this.shell("先生とたいけつ", `<div class="battle-hud"><div><span>${esc(this.a.buddy)}ときみ</span><strong class="child-hp">${b.child}</strong><meter max="100" value="${b.child}" aria-label="きみの体力"></meter></div>
      <strong class="battle-time" aria-label="拍"></strong><div><span>${esc(this.a.bossNames[this.bossCh] || world.title)}</span><strong class="teacher-hp">${b.teacher}</strong><meter max="100" value="${b.teacher}" aria-label="ボスの体力"></meter></div></div>
      <div class="battle-scene">${image(this.buddy(), "fighter buddy-fighter")}${image(world.boss, "fighter boss-fighter")}<span class="versus">VS</span><div class="hit-fx" hidden>${image("fx-1")}${image("fx-2")}</div></div>
      <div class="battle-controls"><p class="battle-turn">${child ? "きみのかだい" : "先生のかだい"} <small>${Math.floor(b.round / 2) + 1}/4</small>${this.battleArpeggio ? "<br>わおんを 下から1音ずつ（丸の音だけ）" : ""}</p>
      <div class="battle-score" aria-label="たいけつの楽ふ"><span class="score-mask" hidden>見えなくなった！</span></div>
      <div class="battle-actions">${B("じゅんび OK", "battle-ready", "big-button")}${B("おわり", "battle-end-turn", "light-button")}</div>
      <div class="battle-judges"><span class="teacher-label">先生がはんてい</span>${B("かんぺき", "battle-judge:100", "big-button")}${B("まあまあ", "battle-judge:65", "light-button")}${B("ミスあり", "battle-judge:30", "light-button")}</div>
      ${B(child ? "先生：じゃまする" : "きみ：じゃまする", "interfere", "interfere", b.used[child ? "teacher" : "child"] ? "disabled" : "")}<p class="battle-rule">${esc([this.rule, this.customRule].filter(Boolean).join("・"))}</p><p class="battle-mic-status" role="status">じゅんびOKをおしてね</p></div>`, "battle-main");
    this.paintBattleScore(b.round).catch(error => this.notify(error.message));
  }
  async paintBattleScore(round) {
    const layout = await this.layoutFor({ drillId: this.battleDrill.id, hand: this.battleHand, type: "play" });
    if (this.route !== "boss" || this.battle?.round !== round) return;
    const svg = new DOMParser().parseFromString(layout.source, "image/svg+xml").documentElement;
    const notes = layout.notes.filter(n => this.battleEvents.some(e => n.m === e.m && Math.abs(n.t - (e.gt ?? e.originalT ?? e.t)) < .0001));
    if (!notes.length) return;
    const lastX = Math.max(...notes.map(n => n.x));
    const next = layout.notes.filter(n => n.x > lastX + .01);
    const right = next.length ? Math.max(lastX + 1.25, (Math.min(...next.map(n => n.x)) + lastX) / 2) : layout.viewBox[0] + layout.viewBox[2];
    const [, y, , h] = tightFrame(layout, notes, false);
    svg.setAttribute("viewBox", `${layout.viewBox[0]} ${y} ${right - layout.viewBox[0]} ${h}`);
    svg.setAttribute("width", right - layout.viewBox[0]); svg.setAttribute("height", h);
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("role", "img"); svg.setAttribute("aria-label", childWords(this.battleDrill.title));
    if (this.battleArpeggio) {
      // 和音を下からひく順番を、符頭のそばに丸数字で示す。
      this.battleEvents.forEach((event, index) => {
        const n = notes.find(item => item.m === event.m && Math.abs(item.t - (event.gt ?? event.originalT)) < .0001);
        if (!n) return;
        const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
        const group = notes.filter(item => Math.abs(item.t - (event.gt ?? event.originalT)) < .0001);
        label.setAttribute("x", Math.min(...group.map(item => item.x)) - 1.1); label.setAttribute("y", n.y + .4);
        label.setAttribute("text-anchor", "end"); label.setAttribute("font-size", "1.3"); label.setAttribute("fill", "#ad463e");
        label.textContent = "①②③④⑤⑥⑦⑧"[index]; svg.append(label);
      });
    }
    this.battleEvents.forEach((event, index) => {
      const n = notes.find(item => item.m === event.m && Math.abs(item.t - (event.gt ?? event.originalT ?? event.t)) < .0001);
      if (!n) return;
      const mark = document.createElementNS("http://www.w3.org/2000/svg", "ellipse");
      mark.setAttribute("cx", n.x); mark.setAttribute("cy", n.y);
      mark.setAttribute("rx", ".72"); mark.setAttribute("ry", ".45");
      mark.setAttribute("fill", "#198754"); mark.setAttribute("visibility", "hidden");
      mark.dataset.battleNote = index;
      svg.append(mark);
    });
    const host = this.root.querySelector(".battle-score");
    if (host) host.replaceChildren(svg, host.querySelector(".score-mask"));
  }
  stopBattleMic() {
    if (this.battle) this.battle.token++;
    cancelAnimationFrame(this.battleRaf);
    clearTimeout(this.battleTimer);
  }
  async battleReady() {
    const b = this.battle;
    if (!b?.active || b.phase !== "ready") return;
    b.phase = "opening";
    const token = ++b.token;
    const status = this.root.querySelector(".battle-mic-status");
    status.textContent = "マイクをよういしています";
    let mic;
    try { mic = await openMic(this.piano); } catch { if (b.token === token) { status.textContent = "マイクがつかえません。先生のボタンでいこう。"; b.phase = "ready"; } return; }
    if (b.token !== token || !b.active || this.route !== "boss") { releaseMic(); return; }
    b.phase = "count";
    const beat = 60000 / this.battleBpm;
    for (let i = 1; i <= 4; i++) {
      if (b.token !== token || !b.active) return;
      this.root.querySelector(".battle-time").textContent = i;
      status.textContent = String(i);
      this.sound("tap");
      await this.waitBattle(beat);
    }
    if (b.token !== token || !b.active) return;
    b.phase = "listening";
    this.root.querySelector(".battle-time").textContent = "●";
    status.textContent = "ひいて！";
    b.heard = []; b.wrongShown = 0;
    const holder = createHolder(TOL.loose);
    const start = performance.now();
    const duration = (this.battleEvents.at(-1).t - this.battleEvents[0].t + (this.battleEvents.at(-1).d || 0)) * 240000 / this.battleBpm;
    this.battleLater(() => this.battleFinishListening(), duration * 1.5 + 6000);
    let finalTimer = null;
    const frame = () => {
      if (b.token !== token || !b.active || b.phase !== "listening") return;
      const now = performance.now();
      const dot = this.root.querySelector(".battle-time");
      if (dot) dot.style.opacity = Math.floor((now - start) / beat) % 2 ? ".3" : "1";
      if (!this.piano.micBlocked()) {
        const x = mic.read();
        let det = detect(x, mic.sampleRate);
        const low = detect(x, mic.sampleRate * 2);
        if (low.f > 0 && low.f / 2 < 180 && low.conf > det.conf) det = { ...low, f: low.f / 2 };
        const result = holder.feed(now, det);
        if (result) {
          const m = Math.round(69 + 12 * Math.log2(result.freq / 440));
          const at = now - result.held;
          {
            b.heard.push({ m, at });
            const alignment = alignPerformance(this.battleEvents, b.heard);
            const matches = alignment.matches;
            for (const match of matches) {
              const mark = this.root.querySelector(`[data-battle-note="${match.expectedIndex}"]`);
              if (mark) mark.setAttribute("visibility", "visible");
            }
            if (alignment.wrong > (b.wrongShown || 0)) {
              const score = this.root.querySelector(".battle-score");
              score?.classList.remove("battle-mistake");
              void score?.offsetWidth;
              score?.classList.add("battle-mistake");
              b.wrongShown = alignment.wrong;
            }
            if (!finalTimer && matches.length >= this.battleEvents.length - 1 && matches.some(match => match.expectedIndex === this.battleEvents.length - 1))
              finalTimer = this.battleLater(() => this.battleFinishListening(), 1200);
          }
          holder.reset();
        }
      } else holder.reset();
      if (!b.heard.length && now - start >= 8000) return this.battleFinishListening();
      this.battleRaf = requestAnimationFrame(frame);
    };
    this.battleRaf = requestAnimationFrame(frame);
  }
  battleFinishListening() {
    const b = this.battle;
    if (!b?.active || b.phase !== "listening") return;
    const result = scorePerformance(this.battleEvents, b.heard, this.battleBpm);
    this.battleJudge(result, !b.heard.length);
  }
  battleJudge(result, silent = false) {
    const b = this.battle;
    if (!b?.active || b.phase === "result") return;
    this.clearBattleTimers();
    this.stopBattleMic();
    b.phase = "result";
    this.root.querySelector(".battle-time").textContent = "";
    if (typeof result === "number") result = { teacherJudgment: true, total: result, critical: result >= 90, hits: null, missed: 0, wrong: 0, rhythmMarks: [] };
    const damage = silent ? { toOpponent: 0, toSelf: 0 } : damageFor(result, b.turn, this.rule);
    const opponent = b.turn === "child" ? "teacher" : "child";
    const status = this.root.querySelector(".battle-mic-status");
    const marks = result.rhythmMarks || [];
    const rhythm = !marks.length ? "―" : marks.includes("△") ? "△" : marks.includes("○") ? "○" : "◎";
    status.innerHTML = `<strong class="battle-result-card">${silent ? "聞こえなかった" : `音 ${result.hits ?? "―"}/${this.battleEvents.length}・ミスタッチ ${result.wrong}・リズム ${rhythm}<br>${result.total}点 ${result.critical ? "クリティカル！" : ""}`}</strong>`;
    b.pendingDamage = { damage, opponent, turn: b.turn };
    this.battleLater(() => {
      status.innerHTML = "";
      this.applyBattleDamage();
      const target = this.root.querySelector(opponent === "teacher" ? ".boss-fighter" : ".buddy-fighter");
      target?.classList.add("wiggle");
      if (target && opponent === "teacher") target.src = `./art/${WORLDS[this.bossCh].hurt}.webp`;
      this.root.querySelector(".battle-scene")?.insertAdjacentHTML("beforeend", `<span class="battle-damage ${opponent}">−${damage.toOpponent}</span>${damage.toSelf ? `<span class="battle-recoil ${b.pendingTurn || (opponent === "teacher" ? "child" : "teacher")}">${image("fx-6", "recoil-art")}<span class="recoil-impact">ドーン！ −${damage.toSelf}</span></span>` : ""}`);
      this.battleLater(() => {
        if (!b.child || !b.teacher || b.round >= 8) this.endBattle(false);
        else this.renderBattle();
      }, 1400);
    }, 1600);
  }
  applyBattleDamage() {
    const b = this.battle, pending = b?.pendingDamage;
    if (!pending) return;
    b.pendingDamage = null;
    b[pending.opponent] = Math.max(0, b[pending.opponent] - pending.damage.toOpponent);
    b[pending.turn] = Math.max(0, b[pending.turn] - pending.damage.toSelf);
    const opponentHp = this.root.querySelector(`.${pending.opponent}-hp`), turnHp = this.root.querySelector(`.${pending.turn}-hp`);
    if (opponentHp) opponentHp.textContent = b[pending.opponent];
    if (turnHp) turnHp.textContent = b[pending.turn];
    const meters = this.root.querySelectorAll(".battle-hud meter");
    if (meters.length >= 2) { meters[0].value = b.child; meters[1].value = b.teacher; }
    b.round++; b.turn = pending.opponent; b.maskUntil = 0;
  }
  endBattle(timedOut) {
    const b = this.battle;
    if (!b?.active) return;
    b.active = false;
    this.practice?.stop();
    this.stopBattleMic();
    this.clearBattleTimers();
    releaseMic();
    this.busy = false;
    const result = Math.abs(b.child - b.teacher) <= 10 ? "draw" : b.child > b.teacher ? "win" : "lose";
    this.route = "boss-result";
    if (result === "win") {
      this.a.bosses[this.bossCh] = true;
      this.a.sessionEnded = true;
      this.a.xp += 30;
      this.a.resume = null;
      this.store.state.lessonStart = null;
      this.save();
    }
    this.shell(result === "win" ? "やった！ 今日はおしまい。" : result === "draw" ? "引き分け！" : "今日は先生の勝ち。",
      `${image(result === "win" ? this.buddy() : WORLDS[this.bossCh].boss, "result-buddy")}
       <p class="result-score">${b.child} : ${b.teacher}</p><p>${result === "win" ? `あれ？ ${esc(this.a.buddy)}のすがたが…！` : timedOut ? "時間切れ。またいっしょに、いこう。" : result === "draw" ? "もう1回、いく？" : "いっしょに、またやろう。"}</p>
       ${result === "draw" ? B("もう1回たいけつ", "battle-start", "big-button") : ""}${B(result === "win" ? "マップへ" : "今日はおしまい", "battle-finish", "light-button")}`, "center-stage");
    if (result === "win") this.sound("complete");
    if (result !== "draw") {
      this.a.sessionEnded = true;
      this.store.state.lessonStart = null;
      this.save();
      this.autoReturn = setTimeout(() => this.navigate("home"), 2600);
    }
  }
  rest(resume) {
    this.practice?.stop();
    this.resumeRest = resume;
    this.route = "rest";
    if (!(this.a.restUntil > Date.now())) {
      this.a.breaks++;
      this.a.restUntil = Date.now() + 30000;
      this.save();
    }
    this.shell("きゅうけい", `${image("journey-1", "sleeping-buddy")}<p>手も、耳も、ひとやすみ。</p><strong class="rest-seconds" role="timer">${Math.ceil((this.a.restUntil - Date.now()) / 1000)}</strong>
      <p>何もしなくていいよ。</p><details class="rest-teacher"><summary>先生のボタン</summary>${B("きゅうけいをとばす", "rest-skip", "small-button")}</details>`, "center-stage rest-main");
    this.sound("note");
  }
  clock() {
    if (this.route === "rest") {
      const left = Math.max(0, Math.ceil((this.a.restUntil - Date.now()) / 1000));
      const timer = this.root.querySelector(".rest-seconds");
      if (timer) timer.textContent = left;
      if (!left) {
        this.a.restUntil = 0;
        this.save();
        this.route = "lesson";
        this.resumeRest?.();
      }
    }
    const b = this.battle;
    if (this.route !== "boss" || !b?.active) return;
    const mask = this.root.querySelector(".score-mask");
    if (mask) mask.hidden = b.maskUntil <= Date.now();
  }

  create() {
    this.composing = this.composing || [];
    this.shell("きみの8音", `${this.say("こんどは、きみが先生。", "journey-2")}
      <div class="compose-slots" aria-label="作っている8音">${Array.from({ length: 8 }, (_, i) => `<span class="${this.composing[i] ? "filled" : ""}">${this.composing[i] ? noteName(this.composing[i]) : "·"}</span>`).join("")}</div>
      ${this.keys("compose-key", 60)}<p class="compose-status" role="status">${this.composing.length === 8 ? "8音できた！ 聞いてみよう。" : `あと${8 - this.composing.length}音、おいてね。`}</p>
      <div class="compose-tools compose-play-tools">${B("1音もどす", "compose-undo", "small-button", this.composing.length ? "" : "disabled")}${B("聞いてみる", "compose-play", "big-button", this.composing.length ? "" : "disabled")}</div>
      <label class="composition-name">きょくの名前<input id="composition-name" maxlength="40" value="${esc(this.compositionName || "")}" placeholder="ぼくのメロディー"></label>
      <div class="compose-tools compose-save-tools">${B("ほぞんする", "compose-save", "big-button", this.composing.length === 8 ? "" : "disabled")}${B("先生に出す", "compose-challenge", "light-button", this.composing.length === 8 ? "" : "disabled")}</div>
      <div id="compose-judge" role="status"></div>`, "create-main");
  }
  playComposition(notes) {
    this.piano.unlock().then(() => notes.forEach((n, i) => this.piano.note(n, this.piano.context.currentTime + i * .32, .25))).catch(() => this.notify("もう1回「聞いてみる」をおしてね。"));
    this.root.querySelector(".buddy-portrait")?.classList.add("bouncing");
    clearTimeout(this.compositionAnimation);
    this.compositionAnimation = setTimeout(() => this.root.querySelector(".buddy-portrait")?.classList.remove("bouncing"), notes.length * 320);
  }
  collection() {
    const bosses = Object.keys(this.a.bosses).map(Number).filter(n => n >= 0 && n < 8);
    this.shell("見つけたもの", `<div class="collection-buddy">${this.say("きみだけの、たからもの。")}</div>
      <h2>なかまになったボス</h2>${bosses.length ? `<div class="boss-collection">${bosses.map(ch => `<label>${image(WORLDS[ch].boss)}名前をかえる<input data-boss-name="${ch}" maxlength="24" value="${esc(this.a.bossNames[ch] || WORLDS[ch].title)}"></label>`).join("")}</div>` : `<div class="empty-illustration">${image("boss-tanuki-1")}<p>先生とたいけつすると、ここに。</p></div>`}
      <h2>見つけたこと</h2>${this.a.discoveries.length ? `<ul class="discovery-list">${this.a.discoveries.map(x => `<li><span class="discovery-star">✦</span><span>${esc(x.text)}</span></li>`).join("")}</ul>` : "<p>気づいたことがあったら、先生に話してね。</p>"}
      <h2>きみのきょく</h2>${this.a.compositions.length ? this.a.compositions.map((x, i) => B(`<strong>${esc(x.name)}</strong><span>${x.notes.map(noteName).join(" ")}</span>`, "saved-song:" + i, "saved-composition")).join("") : B("はじめの8音をつくる", "nav:create", "big-button")}`, "collection-main");
  }
  found() {
    this.shell("見つけた！", `${this.say("何に気づいたの？")}
      <label class="found-label">先生：見つけたことを一言で<textarea id="discovery-text" maxlength="100" rows="3" placeholder="たとえば、左手も同じ形だった">${esc(this.discoveryText || "")}</textarea></label>
      <p id="discovery-error" role="alert"></p>${B("見つけたことをのこす", "found-save", "big-button")}`, "found-main", "settings");
  }
  input(el) {
    if (el.id === "first-name") { this.store.state.name = el.value.slice(0, 40); this.save(); }
    if (el.id === "custom-rule") this.customRule = el.value.slice(0, 60);
    if (el.id === "composition-name") this.compositionName = el.value.slice(0, 40);
    if (el.id === "discovery-text") this.discoveryText = el.value.slice(0, 100);
    if (el.dataset.bossName !== undefined) { this.a.bossNames[el.dataset.bossName] = el.value.slice(0, 24); this.save(); }
    if (el.id === "buddy-name") { this.a.buddy = el.value.slice(0, 20) || "ポチ"; this.save(); }
  }

  async act(action, el) {
    const [kind, ...parts] = action.split(":");
    const value = parts.join(":");
    if (kind === "score-page") {
      this.scorePage = Math.max(0, (this.scorePage || 0) + Number(value));
      return this.paintScore(this.noteIndex);
    }
    if (kind === "nav") return this.navigate(value);
    if (kind === "step") return this.ticket(value);
    if (kind === "start") return this.navigate("lesson/" + value);
    if (kind === "retry-question") return this.renderQuestion();
    if (kind === "boss-door") {
      const drills = this.catalog.drills.filter(d => d.ch === Number(value));
      if (!drills.every(d => this.a.completed[d.id])) return this.notify("道の音をひくと、たいけつできるよ。");
      this.rule = null;
      return this.navigate("boss/" + value);
    }
    if (kind === "chest") { this.sound("success"); return this.notify("中で、音がした。"); }
    if (kind === "branch" || kind === "rhythm-branch") {
      this.a.branch = kind === "rhythm-branch" ? "rhythm" : "notes";
      this.save();
      const next = this.catalog.drills.filter(d => d.ch === Number(value));
      const d = next[kind === "rhythm-branch" && next.length > 1 ? 1 : 0];
      return this.navigate("lesson/" + d.id);
    }
    if (kind === "confirm-repeat") return this.confirmModel();
    if (kind === "confirm-done") { this.modelToken++; return this.correct(); }
    if (kind === "confirm-key") return;
    if (kind === "fallback") return this.teacherFallback();
    if (kind === "mic-retry") { this.controls(); return this.listenForNotes(); }
    if (kind === "input") { this.a.input = value; this.save(); return this.renderQuestion(true); }
    if (kind === "model") return this.q().type === "listen" ? this.listenPair() : this.q().type === "rhythm" ? this.startRhythm() : this.model();
    if (kind === "repeat") return this.renderQuestion(true);
    if (kind === "hint") {
      const q = this.q();
      const target = q.events[this.noteIndex]?.m || q.events[0].m;
      this.setStatus(q.type === "finger" ? `ヒント：${q.events[this.noteIndex].f}ばん。` : `ヒント：「${noteName(target)}」だよ。`);
      this.root.querySelector(`[data-midi="${target}"]`)?.classList.add("key-hint");
      this.piano.note(target);
      return;
    }
    if (kind === "key") {
      if (this.busy) return;
      const midi = Number(value);
      this.piano.note(midi);
      if (this.q().type === "note") return midi === this.q().events[0].m ? this.correct() : this.wrong();
      this.practice?.hear(midi);
      return;
    }
    if (kind === "answer") {
      if (this.busy) return;
      const q = this.q();
      const target = q.events[this.noteIndex];
      const correct = q.type === "finger" ? Number(value) === target.f : value === q.answer;
      if (!correct && q.type === "finger") {
        this.wrong(`${target.f}ばんだよ。もう1回。`);
        const host = this.root.querySelector("#question-controls");
        host.insertAdjacentHTML("beforeend", this.keys("confirm-key", Math.floor(target.m / 12) * 12));
        const key = host.querySelector(`[data-midi="${target.m}"]`);
        key?.classList.add("key-hint");
        key?.insertAdjacentHTML("beforeend", `<b class="confirm-finger">${target.f}</b>`);
        this.lessonLater(() => host.querySelector(".ad-keyboard")?.remove(), 1000);
        return;
      }
      if (!correct) return this.wrong();
      if (q.type === "finger" && this.noteIndex + 1 < q.events.length) {
        this.paintScore(this.noteIndex + 1);
        this.controls();
        return;
      }
      if (q.recall && q.currentFinger) {
        this.busy = true;
        this.setStatus(q.currentFinger === target.f ? `今回も ${q.currentHand === "L" ? "左手" : "右手"}で ${q.currentFinger}ばん。同じ` : `今回は ${q.currentHand === "L" ? "左手" : "右手"}で ${q.currentFinger}ばん。同じ${noteName(target.m)}でも ちがうね`, "correct");
        this.lessonLater(() => { this.busy = false; this.correct(); }, 1500);
        return;
      }
      return this.correct();
    }
    if (kind === "tap") return this.tap();
    if (kind === "judge") return value === "yes" ? this.correct() : this.wrong("もう1回、先生とひこう。");
    if (kind === "battle-spin") {
      el.disabled = true;
      const result = RULES[Math.floor(Math.random() * RULES.length)];
      const display = this.root.querySelector(".handicap-result");
      for (let i = 0; i < 8; i++) {
        if (!display.isConnected) return;
        display.textContent = RULES[i % RULES.length];
        await new Promise(resolve => setTimeout(resolve, 65));
      }
      if (!display.isConnected) return;
      this.rule = result; this.spins++; return this.renderBossSetup();
    }
    if (kind === "battle-start") { this.route = "boss"; return this.startBattle(); }
    if (kind === "battle-judge") return this.battleJudge(Number(value));
    if (kind === "battle-ready") return this.battleReady();
    if (kind === "battle-end-turn") return this.battleFinishListening();
    if (kind === "interfere") {
      const b = this.battle;
      const user = b.turn === "child" ? "teacher" : "child";
      if (b.used[user]) return;
      b.used[user] = true;
      b.maskUntil = Date.now() + 3000;
      clearTimeout(this.maskTimer);
      this.maskTimer = setTimeout(() => this.clock(), 3000);
      el.disabled = true;
      this.clock();
      return;
    }
    if (kind === "battle-finish") {
      this.a.sessionEnded = true;
      this.store.state.lessonStart = null;
      this.save();
      return this.navigate("home");
    }
    if (kind === "rest-skip") { this.a.restUntil = Date.now(); return this.clock(); }
    if (kind === "compose-key") {
      this.piano.note(Number(value));
      if (this.composing.length >= 8) return this.notify("8音できてるよ。「1音もどす」でかえられるよ。");
      this.composing.push(Number(value));
      this.create();
      return;
    }
    if (kind === "compose-undo") { this.composing.pop(); this.create(); return; }
    if (kind === "compose-play") return this.playComposition(this.composing);
    if (kind === "compose-save") {
      if (this.composing.length !== 8) return;
      this.a.compositions.push({ name: this.compositionName?.trim() || "ぼくのメロディー", notes: [...this.composing], at: Date.now() });
      this.save();
      this.sound("success");
      this.notify("きみのきょくを、ずかんにのこしたよ。");
      return;
    }
    if (kind === "compose-challenge") {
      this.root.querySelector("#compose-judge").innerHTML = `<p>先生のばん。きみがしんぱん！</p>${B("○ ひけた", "compose-judge:yes", "big-button")}${B("× もう1回", "compose-judge:no", "light-button")}`;
      return;
    }
    if (kind === "compose-judge") {
      this.notify(value === "yes" ? "先生、やるじゃん。" : "もう1回、きみのきょくを聞こう。");
      if (value === "no") this.playComposition(this.composing);
      else this.root.querySelector("#compose-judge").innerHTML = "<p>✓ 先生もひけた！</p>";
      return;
    }
    if (kind === "saved-song") return this.playComposition(this.a.compositions[Number(value)].notes);
    if (kind === "found-save") {
      const text = this.discoveryText?.trim();
      if (!text) { this.root.querySelector("#discovery-error").textContent = "見つけたことを一言、書いてね。"; return; }
      this.a.discoveries.push({ text, at: Date.now() });
      this.discoveryText = "";
      this.save();
      this.shell("見つけた！", `${this.say(`${text}って見つけたの、すごい。`)}${image("fx-4", "discovery-sparkles")}`, "center-stage");
      this.sound("success");
      this.autoReturn = setTimeout(() => this.navigate("collection"), 2400);
    }
  }
}
