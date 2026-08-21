// Interruption-game simulator for a swarm of speaking agents.
//
// The channel is a single floor. One agent speaks at a time. Others may cut it
// off. Fitness is then applied over generations to see where the strategy
// space drifts. No LLM calls: the "speech" layer is abstracted to (length,
// substance) because the question here is about the game, not the language.

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Gene bounds. verbosity/patience are in ticks, the rest are probabilities.
export const GENES = {
  verbosity:   [1, 60],  // how long an utterance the agent plans
  aggression:  [0, 1],   // per-tick chance of bidding for / attacking the floor
  patience:    [0, 25],  // ticks it lets the holder run before attacking
  resistance:  [0, 1],   // how hard it is to cut off
  substance:   [0, 1],   // information density of what it says
  dirBias:     [0, 1],   // ring only: chance of targeting the right neighbour
};
const KEYS = Object.keys(GENES);

// An utterance's point lands when it finishes; value saturates with length, so
// rambling adds floor time but almost no information.
const PAYLOAD_SCALE = 10;
const SATURATION = 8;
// Fraction of the payload salvaged if you are cut off, prorated by progress.
const PARTIAL = 0.3;
// How much saying something substantive costs you in defensibility. At 0,
// content is free and speech-time selection simply ignores it. Above 0, the
// pauses that real content requires are openings for a challenger. Both cases
// are reported, since which one holds is a modelling assumption.
const DEFAULT_HESITATION = 0.5;

function payloadOf(g) {
  return PAYLOAD_SCALE * g.substance * (1 - Math.exp(-g.verbosity / SATURATION));
}

export function randomGenome(rand) {
  const g = {};
  for (const k of KEYS) {
    const [lo, hi] = GENES[k];
    g[k] = lo + rand() * (hi - lo);
  }
  return g;
}

export function mutate(g, rand, sigma = 0.06) {
  const out = {};
  for (const k of KEYS) {
    const [lo, hi] = GENES[k];
    // Box-Muller, scaled to each gene's range.
    const u = Math.max(1e-9, rand());
    const n = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
    out[k] = Math.min(hi, Math.max(lo, g[k] + n * sigma * (hi - lo)));
  }
  return out;
}

// Can `i` attack the current holder `h`, and with what probability?
function attackProb(pop, i, h, topology) {
  const g = pop[i];
  if (i === h) return 0;
  if (topology === 'full') return g.aggression;
  const n = pop.length;
  if (h === (i + 1) % n) return g.aggression * g.dirBias;
  if (h === (i - 1 + n) % n) return g.aggression * (1 - g.dirBias);
  return 0; // not a neighbour: out of reach on a ring
}

/**
 * Run one conversation of `ticks` turns and return per-agent and channel stats.
 */
export function converse(pop, { ticks, topology, rand, hesitation = DEFAULT_HESITATION }) {
  const n = pop.length;
  const speech = new Array(n).fill(0);   // ticks of floor held
  const info = new Array(n).fill(0);     // information actually delivered
  const attempts = new Array(n).fill(0); // interrupt attempts made (cost basis)
  const cuts = new Array(n).fill(0);     // successful cuts made
  let holder = -1, planned = 0, elapsed = 0;
  let silence = 0, interrupts = 0, completed = 0, abandoned = 0;
  let deliveredLen = 0; // total ticks inside utterances that completed

  for (let t = 0; t < ticks; t++) {
    if (holder < 0) {
      // Open floor: everyone who feels like talking bids, one wins at random.
      const bidders = [];
      for (let i = 0; i < n; i++) if (rand() < pop[i].aggression) bidders.push(i);
      if (bidders.length === 0) { silence++; continue; }
      holder = bidders[Math.floor(rand() * bidders.length)];
      planned = Math.max(1, Math.round(pop[holder].verbosity));
      elapsed = 0;
    }

    elapsed++;
    speech[holder]++;

    if (elapsed >= planned) {
      // Made its point.
      info[holder] += payloadOf(pop[holder]);
      completed++;
      deliveredLen += elapsed;
      holder = -1;
      continue;
    }

    // Challengers that are in reach and out of patience.
    const challengers = [];
    for (let i = 0; i < n; i++) {
      if (elapsed < pop[i].patience) continue;
      if (rand() < attackProb(pop, i, holder, topology)) challengers.push(i);
    }
    if (challengers.length === 0) continue;

    const c = challengers[Math.floor(rand() * challengers.length)];
    attempts[c]++;
    const guard = pop[holder].resistance * (1 - hesitation * pop[holder].substance);
    if (rand() >= pop[c].aggression * (1 - guard)) continue; // held the floor

    // Cut off mid-thought: most of the payload is lost.
    info[holder] += payloadOf(pop[holder]) * PARTIAL * (elapsed / planned);
    abandoned++;
    interrupts++;
    cuts[c]++;
    holder = c;
    planned = Math.max(1, Math.round(pop[c].verbosity));
    elapsed = 0;
  }

  const channelInfo = info.reduce((a, b) => a + b, 0);
  return {
    speech, info, attempts, cuts, channelInfo,
    silenceFrac: silence / ticks,
    interruptsPer1k: (interrupts / ticks) * 1000,
    infoPer1k: (channelInfo / ticks) * 1000,
    completionRate: completed / Math.max(1, completed + abandoned),
    meanCompletedLen: completed ? deliveredLen / completed : 0,
  };
}

// The four selection regimes. Each returns a fitness vector.
export const REGIMES = {
  // What the proposal actually says: reward whoever held the floor longest.
  speech:        (r) => r.speech,
  // Same, but attacking the floor costs you something.
  speechCostly:  (r) => r.speech.map((s, i) => s - 1.5 * r.attempts[i]),
  // Reward what you managed to get across, not how long you talked.
  infoSelf:      (r) => r.info,
};

function gini(xs) {
  const v = [...xs].sort((a, b) => a - b);
  const n = v.length, sum = v.reduce((a, b) => a + b, 0);
  if (sum <= 0) return 0;
  let acc = 0;
  for (let i = 0; i < n; i++) acc += (2 * (i + 1) - n - 1) * v[i];
  return acc / (n * sum);
}

function stats(pop) {
  const out = {};
  for (const k of KEYS) {
    const xs = pop.map((g) => g[k]);
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
    out[k] = m;
    out[k + 'Sd'] = sd;
  }
  // Spread averaged over genes, normalised by range: how much variety is left.
  out.diversity = KEYS.reduce(
    (a, k) => a + out[k + 'Sd'] / (GENES[k][1] - GENES[k][0]), 0) / KEYS.length;
  return out;
}

/**
 * Evolve a population under one regime and return the per-generation trace.
 */
export function evolve({
  n = 12, generations = 300, ticks = 4000, episodes = 2,
  regime = 'speech', topology = 'ring', seed = 1, sigma = 0.06, survivors,
  hesitation = DEFAULT_HESITATION,
} = {}) {
  const rand = rng(seed);
  const keep = survivors ?? Math.floor(n / 2);
  let pop = Array.from({ length: n }, () => randomGenome(rand));
  const trace = [];

  for (let gen = 0; gen < generations; gen++) {
    // Average over several conversations so we select on strategy, not luck.
    let acc = null;
    for (let e = 0; e < episodes; e++) {
      const r = converse(pop, { ticks, topology, rand, hesitation });
      if (!acc) acc = r;
      else {
        for (const k of ['speech', 'info', 'attempts', 'cuts'])
          acc[k] = acc[k].map((v, i) => v + r[k][i]);
        for (const k of ['channelInfo', 'silenceFrac', 'interruptsPer1k',
                         'infoPer1k', 'completionRate', 'meanCompletedLen'])
          acc[k] += r[k];
      }
    }
    for (const k of ['speech', 'info', 'attempts', 'cuts'])
      acc[k] = acc[k].map((v) => v / episodes);
    for (const k of ['channelInfo', 'silenceFrac', 'interruptsPer1k',
                     'infoPer1k', 'completionRate', 'meanCompletedLen'])
      acc[k] /= episodes;

    const fit = REGIMES[regime](acc);
    trace.push({
      gen,
      ...stats(pop),
      infoPer1k: acc.infoPer1k,
      interruptsPer1k: acc.interruptsPer1k,
      completionRate: acc.completionRate,
      meanCompletedLen: acc.meanCompletedLen,
      silenceFrac: acc.silenceFrac,
      speechGini: gini(acc.speech),
      // Mean floor share is 1/n by construction whenever anyone is talking:
      // the metric being selected on is zero-sum. Tracked to make that visible.
      meanSpeechShare: acc.speech.reduce((a, b) => a + b, 0) / (ticks * n),
    });

    // Truncation selection: top `keep` survive, each leaves one mutated child.
    const order = fit.map((f, i) => [f, i]).sort((a, b) => b[0] - a[0]);
    const parents = order.slice(0, keep).map(([, i]) => pop[i]);
    pop = [...parents, ...parents.map((p) => mutate(p, rand, sigma))]
      .slice(0, n);
  }
  return { trace, pop };
}


/**
 * Group selection, done properly: many independent channels, the channels that
 * deliver the most get copied over the ones that deliver least. Handing one
 * population's channel total to each of its own members is not selection --
 * every agent gets the same number -- so it needs separate demes.
 */
export function evolveGroups({
  demes = 12, n = 12, generations = 400, ticks = 4000, episodes = 2,
  topology = 'ring', seed = 1, sigma = 0.06, migrants = 2,
  hesitation = DEFAULT_HESITATION,
} = {}) {
  const rand = rng(seed);
  let groups = Array.from({ length: demes }, () =>
    Array.from({ length: n }, () => randomGenome(rand)));
  const trace = [];

  for (let gen = 0; gen < generations; gen++) {
    const scored = groups.map((g) => {
      let acc = null;
      for (let e = 0; e < episodes; e++) {
        const r = converse(g, { ticks, topology, rand, hesitation });
        if (!acc) acc = r;
        else for (const k of ['channelInfo', 'infoPer1k', 'interruptsPer1k',
                              'completionRate', 'meanCompletedLen', 'silenceFrac'])
          acc[k] += r[k];
      }
      for (const k of ['channelInfo', 'infoPer1k', 'interruptsPer1k',
                       'completionRate', 'meanCompletedLen', 'silenceFrac'])
        acc[k] /= episodes;
      return { pop: g, r: acc };
    });
    scored.sort((a, b) => b.r.channelInfo - a.r.channelInfo);

    const best = scored[0].r;
    const flat = scored.flatMap((s) => s.pop);
    trace.push({
      gen, ...stats(flat),
      infoPer1k: scored.reduce((a, s) => a + s.r.infoPer1k, 0) / demes,
      bestInfoPer1k: best.infoPer1k,
      interruptsPer1k: scored.reduce((a, s) => a + s.r.interruptsPer1k, 0) / demes,
      completionRate: scored.reduce((a, s) => a + s.r.completionRate, 0) / demes,
      meanCompletedLen: scored.reduce((a, s) => a + s.r.meanCompletedLen, 0) / demes,
      silenceFrac: scored.reduce((a, s) => a + s.r.silenceFrac, 0) / demes,
      speechGini: 0, meanSpeechShare: 0,
    });

    // Top half of the channels survive; each seeds one mutated copy, with a
    // couple of members swapped in from another surviving channel.
    const keep = scored.slice(0, Math.floor(demes / 2)).map((s) => s.pop);
    const children = keep.map((p, i) => {
      const child = p.map((g) => mutate(g, rand, sigma));
      const donor = keep[(i + 1) % keep.length];
      for (let m = 0; m < migrants; m++)
        child[Math.floor(rand() * n)] = donor[Math.floor(rand() * n)];
      return child;
    });
    groups = [...keep, ...children].slice(0, demes);
  }
  return { trace, groups };
}
