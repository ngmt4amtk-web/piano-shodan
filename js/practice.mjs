import { createMic, createHolder, detect, judgeNote, TOL } from "./pitch.js";

export const noteName = m =>
  ["ド", "ド♯", "レ", "レ♯", "ミ", "ファ", "ファ♯", "ソ", "ソ♯", "ラ", "ラ♯", "シ"][m % 12];
export function heardName(midi, target) {
  return (Math.floor(midi / 12) > Math.floor(target / 12) ? "高い" :
    Math.floor(midi / 12) < Math.floor(target / 12) ? "ひくい" : "") + noteName(midi);
}
const ALL_KEYS = Array.from({ length: 88 }, (_, i) => i + 21);

// iPhone では、問題ごとにマイクと AudioContext を作り直すと、タップの外で
// 音の部品が動き出さずに止まる。1回開いたマイクを、ピアノの音と同じ
// 動いている AudioContext の上で使い回す（判定の pitch.js は変えない）。
let shared = null;
let micGeneration = 0;
const withTimeout = (promise, ms, label) => Promise.race([promise,
  new Promise((_, reject) => setTimeout(() => reject(Error(label)), ms))]);
export function releaseMic() {
  micGeneration++;
  if (!shared) return;
  const { stream, nodes, piano } = shared;
  shared = null;
  if (piano) piano.micActive = false;
  stream.getTracks().forEach(track => { try { track.stop(); } catch {} });
  nodes.forEach(node => { try { node.disconnect(); } catch {} });
}
export async function openMic(piano) {
  const live = shared && shared.stream.getAudioTracks().some(t => t.readyState === "live" && !t.muted);
  if (live && shared.ctx === piano?.context && shared.ctx.state !== "closed") {
    if (shared.ctx.state !== "running") await withTimeout(piano.unlock(), 3000, "mic resume");
    return shared.handle;
  }
  releaseMic();
  if (!piano) return createMic();
  const generation = micGeneration;
  piano.micActive = true;
  if (navigator.audioSession) navigator.audioSession.type = "play-and-record";
  const stream = await navigator.mediaDevices.getUserMedia({ audio: {
    echoCancellation: false, autoGainControl: false, noiseSuppression: false, channelCount: 1 } });
  try {
    if (generation !== micGeneration) { stream.getTracks().forEach(track => track.stop()); throw Error("mic cancelled"); }
    await withTimeout(piano.unlock(), 3000, "mic resume");
    if (generation !== micGeneration) { stream.getTracks().forEach(track => track.stop()); throw Error("mic cancelled"); }
    const ctx = piano.context;
    const src = ctx.createMediaStreamSource(stream);
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 90;
    hp.Q.value = .707;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 4096;
    analyser.smoothingTimeConstant = 0;
    src.connect(hp);
    hp.connect(analyser);
    const buffer = new Float32Array(analyser.fftSize);
    const handle = {
      read() {
        analyser.getFloatTimeDomainData(buffer);
        return buffer.subarray(buffer.length - 2048);
      },
      sampleRate: ctx.sampleRate,
      close() {} // 使い回すので、問題の終わりでは閉じない。
    };
    shared = { stream, ctx, nodes: [src, hp, analyser], handle, piano };
    stream.getAudioTracks().forEach(track => track.addEventListener("ended", () => {
      if (shared?.stream === stream) releaseMic();
    }));
    return handle;
  } catch (error) {
    stream.getTracks().forEach(track => { try { track.stop(); } catch {} });
    if (generation === micGeneration && !shared) piano.micActive = false;
    throw error;
  }
}
// 画面を離れたらマイクを放す（iPhone の背景では止まるため）。戻った時は次の問題で開き直す。
if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => {
  if (document.hidden) releaseMic();
});

export class Practice {
  constructor({ drill, position, stage, piano, bpm, input, companion, count,
    onStatus, onProgress, onEnd, onLevel }) {
    Object.assign(this, { drill, position, stage, piano, bpm, input, companion,
      count, onStatus, onProgress, onEnd, onLevel });
    const events = position.events;
    this.events = stage.hand === "B" ?
      [...(events.R || []), ...(events.L || [])] : (events[stage.hand] || []);
    this.events.sort((a, b) => a.t - b.t || a.m - b.m);
    this.waitable = !stage.metro && stage.hand !== "B" &&
      new Set(this.events.map(n => n.t)).size === this.events.length;
    this.index = 0;
    this.active = false;
    this.completed = false;
    this.token = 0;
  }

  async start() {
    this.stop();
    const token = ++this.token;
    this.active = true;
    this.completed = false;
    this.index = 0;
    this.onProgress(0, this.events.length, this.events[0]);
    if (this.stage.metro) {
      await this.timed(false, token);
      return;
    }
    if (!this.waitable) {
      this.onStatus("先生とひこう。ひけたら「できた」をおしてね。", "teacher");
      return;
    }
    if (this.input === "keys") {
      this.onStatus("けんばんで「" + noteName(this.events[0].m) + "」をひこう。", "wait");
      return;
    }
    if (this.input === "teacher") {
      this.onStatus("先生とひこう。マイクなしでつづけられるよ。", "teacher");
      return;
    }
    this.onStatus("マイクをよういしています。先生のボタンでもつづけられるよ。", "loading");
    try {
      // マイクの許可や音の準備が終わらない時は、待ち続けずに「マイクをオンにする」ボタンを出す。
      const opening = openMic(this.piano);
      const mic = await Promise.race([opening, new Promise((_, reject) => setTimeout(() => reject(Error("mic timeout")), 10000))])
        .catch(error => { opening.then(late => late.close()).catch(() => {}); throw error; });
      if (token !== this.token || !this.active) {
        mic.close();
        return;
      }
      this.mic = mic;
      this.holder = createHolder(TOL.loose);
      this.onStatus("「" + noteName(this.events[0].m) + "」をまっているよ。", "wait");
      const frame = () => {
        if (!this.active || token !== this.token) return;
        if (this.piano.micBlocked()) {
          this.holder.reset();
          this.raf = requestAnimationFrame(frame);
          return;
        }
        const x = mic.read();
        if (this.onLevel) this.onLevel(Math.min(1, Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length) * 12));
        let det = detect(x, mic.sampleRate);
        // 移植元は150Hzから。周波数の単位だけ倍にして低いピアノ音も調べる。
        // pitch.js本体と判定の許容幅は変えない。
        const low = detect(x, mic.sampleRate * 2);
        if (low.f > 0 && low.f / 2 < 180 && low.conf > det.conf) {
          det = { ...low, f: low.f / 2 };
        }
        const result = this.holder.feed(performance.now(), det);
        if (result) {
          const judged = judgeNote({ freq: result.freq,
            targetMidi: this.events[this.index].m, candidates: ALL_KEYS,
            cfg: TOL.loose });
          this.hear(judged.ok ? this.events[this.index].m : judged.heard.midi);
          this.holder.reset();
        }
        if (this.active) this.raf = requestAnimationFrame(frame);
      };
      this.raf = requestAnimationFrame(frame);
    } catch {
      if (token !== this.token) return;
      this.onStatus("マイクがつかえません", "mic-error");
    }
  }

  hear(midi) {
    if (!this.active || !this.waitable || !this.events[this.index]) return false;
    const target = this.events[this.index];
    if (midi !== target.m) {
      this.onStatus(heardName(midi, target.m) + "に聞こえた。" + noteName(target.m) + "をひこう。", "wrong");
      return false;
    }
    if (this.companion) {
      const other = this.stage.hand === "R" ? "L" : "R";
      for (const n of this.position.events[other] || []) {
        if (n.t >= target.t - 1e-7 && n.t < target.t + target.d - 1e-7)
          this.piano.note(n.m, undefined, (n.soundD ?? n.d) * 240 / this.bpm);
      }
    }
    this.index++;
    this.onProgress(this.index, this.events.length, this.events[this.index]);
    if (this.index === this.events.length) {
      this.finish();
    } else {
      this.onStatus("あった！ つぎは「" + noteName(this.events[this.index].m) + "」。", "correct");
    }
    return true;
  }

  async timed(model = false, token = this.token) {
    try {
      await this.piano.unlock();
    } catch {
      if (token === this.token)
        this.onStatus("音が出せません。先生のボタンでつづけられるよ。", "teacher");
      return;
    }
    if (token !== this.token) return;
    const unit = 240 / this.bpm;
    const three = this.drill.time.startsWith("3/");
    const labels = three ? ["1", "2", "3"] :
      this.count === "1212" ? ["1", "2", "1", "2"] :
      this.count === "1・2・1・ハイ" ? ["1", "2", "1", "ハイ"] : ["1", "2", "3", "4"];
    const start = this.piano.context.currentTime + .06;
    const lead = model ? 0 : labels.length * 60 / this.bpm;
    const queue = [];
    if (!model) {
      labels.forEach((label, i) => queue.push({ at: start + i * 60 / this.bpm,
        click: true, strong: i === 0 }));
      for (let t = 0; t < this.position.end - 1e-7; t += .25)
        queue.push({ at: start + lead + t * unit, click: true,
          strong: Math.abs(t % (Number(this.drill.time.split("/")[0]) / 4)) < 1e-7 });
    }
    const other = this.stage.hand === "R" ? "L" : "R";
    for (const [h, notes] of Object.entries(this.position.events)) {
      if (!model && !(this.companion && this.stage.hand !== "B" && h === other)) continue;
      for (const n of notes)
        queue.push({ at: start + lead + n.t * unit, m: n.m, d: (n.soundD ?? n.d) * unit });
    }
    queue.sort((a, b) => a.at - b.at);
    let cursor = 0;
    const frame = () => {
      if (token !== this.token || !this.active) return;
      const now = this.piano.context.currentTime;
      while (cursor < queue.length && queue[cursor].at <= now + .12) {
        const e = queue[cursor++];
        if (e.click) this.piano.click(e.at, e.strong);
        else this.piano.note(e.m, e.at, e.d);
      }
      const elapsed = now - start;
      if (elapsed < lead) {
        this.onStatus(labels[Math.max(0, Math.floor(elapsed * this.bpm / 60))] || labels[0], "count");
      } else {
        const t = (elapsed - lead) / unit;
        this.index = this.events.filter(n => n.t <= t).length;
        this.onProgress(this.index, this.events.length,
          this.events.find(n => n.t + n.d > t));
        this.onStatus(model ? "おてほんをきいてね。" : "いっしょにひこう。", "playing");
        if (t >= this.position.end) {
          this.finish(model);
          return;
        }
      }
      this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
  }

  async model() {
    this.stop();
    this.active = true;
    const token = ++this.token;
    await this.timed(true, token);
  }

  finish(model = false) {
    this.stop();
    this.completed = !model;
    const message = model ? "こんどはひいてみよう。" :
      this.waitable ? "さいごまでひけた！ 先生、できたかな？" :
        "さいごまで進んだよ。先生、できたかな？";
    this.onStatus(message, "done");
    this.onEnd(model);
  }

  stop() {
    this.token++;
    this.active = false;
    cancelAnimationFrame(this.raf);
    this.mic?.close();
    this.mic = null;
    this.piano.stop();
  }
}
