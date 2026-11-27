// These functions do not depend on the microphone or the display.
const pitchClass = m => ((m % 12) + 12) % 12;
const samePitch = (a, b) => pitchClass(a.m) === pitchClass(b.m);

export function alignPerformance(expected, heard) {
  // Align insertions and omissions globally; a repeated matched note is a
  // cheaper insertion, and does not consume the next expected note.
  const dp = Array.from({ length: expected.length + 1 }, () => Array(heard.length + 1));
  dp[0][0] = { cost: 0, lastMatched: false };
  for (let i = 0; i <= expected.length; i++) for (let j = 0; j <= heard.length; j++) {
    if (!i && !j) continue;
    const options = [];
    // 同点なら「後ろの音符をぬかす」を先に選ぶ。途中まで弾いた所で、聞こえた音を
    // 課題の最後の同じ音へ当てず、前から順に当てるため。
    if (i) options.push({ cost: dp[i - 1][j].cost + 1, op: 'missed', lastMatched: false });
    if (i && j && samePitch(expected[i - 1], heard[j - 1]))
      options.push({ cost: dp[i - 1][j - 1].cost, op: 'match', lastMatched: true });
    if (j) {
      const prev = dp[i][j - 1];
      const retry = prev.lastMatched && i > 0 && samePitch(expected[i - 1], heard[j - 1]);
      options.push({ cost: prev.cost + (retry ? 0.1 : 1), op: retry ? 'retry' : 'wrong', lastMatched: retry });
    }
    dp[i][j] = options.reduce((a, b) => b.cost < a.cost ? b : a);
  }
  const matches = [];
  let missed = 0, wrong = 0, retries = 0;
  for (let i = expected.length, j = heard.length; i || j;) {
    const op = dp[i][j].op;
    if (op === 'match') { --i; --j; matches.push({ expectedIndex: i, heardIndex: j, expected: expected[i], heard: heard[j] }); }
    else if (op === 'missed') { missed++; i--; }
    else { if (op === 'retry') retries++; else wrong++; j--; }
  }
  matches.reverse();
  return { matches, missed, wrong, retries };
}

export function scorePerformance(expected, heard, bpm) {
  const { matches, missed, wrong, retries } = alignPerformance(expected, heard);
  const pitch = expected.length ? matches.length / expected.length : 0;
  const ratios = [];
  for (let i = 1; i < matches.length; i++) {
    const a = matches[i - 1], b = matches[i];
    if (b.expectedIndex !== a.expectedIndex + 1 || b.heardIndex !== a.heardIndex + 1) continue;
    const written = (b.expected.t - a.expected.t) * 4 * 60000 / bpm;
    const actual = b.heard.at - a.heard.at;
    if (written > 0 && actual > 0 && Number.isFinite(written)) ratios.push(actual / written);
  }
  const ordered = [...ratios].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  const median = ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
  const rhythmMarks = ratios.map(ratio => {
    const difference = Math.abs(Math.log2(ratio / median));
    return difference <= 0.4 ? '◎' : difference <= 0.8 ? '○' : '△';
  });
  const rhythm = rhythmMarks.length ? rhythmMarks.reduce((sum, mark) => sum + (mark === '◎' ? 1 : mark === '○' ? 0.5 : 0), 0) / rhythmMarks.length : 0;
  // Silence is a special case in the battle rules, not a 15-point clean performance.
  const total = heard.length ? Math.round(100 * (0.55 * pitch + 0.30 * rhythm + 0.15 * Math.max(0, 1 - 0.25 * wrong - 0.1 * retries))) : 0;
  return { hits: matches.length, missed, wrong, retries, pitch, rhythm, rhythmMarks, total, critical: total >= 90 };
}

export function damageFor(result, side, handicap) {
  let toOpponent = Math.round(result.total * 0.36) + (result.critical ? 8 : 0);
  let toSelf = result.teacherJudgment ? ({ 100: 0, 65: 4, 30: 10 }[result.total] ?? 0) : Math.min(20, result.wrong * 4 + result.missed * 4 + result.rhythmMarks.filter(mark => mark === '△').length + (result.retries || 0));
  if (!result.hits && !result.wrong && !result.total) toSelf = 0;
  if (side === 'teacher') {
    toOpponent = Math.round(toOpponent * (String(handicap).includes('こうげきは半分') ? 0.3 : 0.5));
    toSelf = Math.round(toSelf * 1.5);
  }
  return { toOpponent, toSelf };
}
