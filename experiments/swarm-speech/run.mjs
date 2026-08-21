// Experiment driver. Runs every selection regime across several seeds and both
// topologies, then writes results.json for the report.
import { writeFileSync } from 'node:fs';
import { evolve, evolveGroups, converse, rng, randomGenome, GENES } from './sim.mjs';

const REGIMES = ['speech', 'speechCostly', 'infoSelf', 'groups'];
const TOPOLOGIES = ['ring', 'full'];
const SEEDS = [1, 7, 13, 29, 41];
const CFG = { n: 12, generations: 300, ticks: 4000, episodes: 2 };
// Group selection evaluates many channels per generation, so each channel gets
// a shorter conversation to keep the total comparable.
const GROUP_CFG = { demes: 8, ticks: 3000, episodes: 1 };
// hesitation 0.5: making a real point exposes you. 0: content is free.
const HESITATIONS = [0.5, 0];

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs) => Math.sqrt(mean(xs.map((x) => (x - mean(xs)) ** 2)));

function averageTraces(traces) {
  const keys = Object.keys(traces[0][0]).filter((k) => k !== 'gen');
  return traces[0].map((_, g) => {
    const row = { gen: g };
    for (const k of keys) row[k] = mean(traces.map((t) => t[g][k]));
    return row;
  });
}

const runs = {}, finals = {}, popsBy = {};
for (const hesitation of HESITATIONS) {
  console.error(`\n=== hesitation ${hesitation} ` +
    `(${hesitation ? 'substance costs defensibility' : 'content is free'}) ===`);
  for (const topology of TOPOLOGIES) {
    for (const regime of REGIMES) {
      const key = `${regime}/${topology}/h${hesitation}`;
      const results = SEEDS.map((seed) => regime === 'groups'
        ? evolveGroups({ ...CFG, ...GROUP_CFG, topology, seed, hesitation })
        : evolve({ ...CFG, regime, topology, seed, hesitation }));
      runs[key] = averageTraces(results.map((r) => r.trace));
      const last = runs[key].at(-1), first = runs[key][0];
      // Per-seed endpoints: needed to tell selection from random drift.
      const spread = {};
      for (const g of ['substance', 'verbosity', 'resistance', 'aggression', 'patience'])
        spread[g] = { mean: mean(results.map((r) => r.trace.at(-1)[g])),
                      sd: sd(results.map((r) => r.trace.at(-1)[g])),
                      perSeed: results.map((r) => +r.trace.at(-1)[g].toFixed(3)) };
      finals[key] = { first, last, spread };
      popsBy[key] = results.map((r) => r.groups ? r.groups[0] : r.pop);
      console.error(`${key.padEnd(26)} info/1k ${first.infoPer1k.toFixed(0)}->` +
        `${last.infoPer1k.toFixed(0)}  len ${last.meanCompletedLen.toFixed(0)}` +
        `  cuts/1k ${last.interruptsPer1k.toFixed(0)}  compl ` +
        `${(last.completionRate * 100).toFixed(0)}%  | aggr ${last.aggression.toFixed(2)}` +
        ` resist ${last.resistance.toFixed(2)} verb ${last.verbosity.toFixed(0)}` +
        ` pat ${last.patience.toFixed(1)} subst ${last.substance.toFixed(2)}` +
        `±${spread.substance.sd.toFixed(2)}`);
    }
  }
}

// --- Invasion test -------------------------------------------------------
// Drop one agent that makes its point and lets others finish into each evolved
// population, and see whether it can get a word in.
const DOVE = { verbosity: 14, aggression: 0.25, patience: 12,
               resistance: 0.5, substance: 0.9, dirBias: 0.5 };
const invasion = {};
for (const key of Object.keys(popsBy)) {
  const topology = key.split('/')[1];
  const hesitation = +key.split('/h')[1];
  const t = popsBy[key].map((pop, i) => {
    const rand = rng(900 + i);
    const mixed = [DOVE, ...pop.slice(1)];
    const r = converse(mixed, { ticks: 20000, topology, rand, hesitation });
    const total = r.speech.reduce((a, b) => a + b, 0) || 1;
    return { s: r.speech[0] / total, inf: r.info[0] / (r.channelInfo || 1) };
  });
  invasion[key] = { doveSpeechShare: mean(t.map((x) => x.s)),
                    doveInfoShare: mean(t.map((x) => x.inf)),
                    fairShare: 1 / CFG.n };
}
console.error(`\ninvasion by one cooperative agent (fair share = ` +
  `${(1 / CFG.n).toFixed(3)}):`);
for (const k of Object.keys(invasion))
  console.error(`  ${k.padEnd(26)} floor ${invasion[k].doveSpeechShare.toFixed(3)}` +
    `  info ${invasion[k].doveInfoShare.toFixed(3)}`);

// --- Head-to-head --------------------------------------------------------
// Speech-time winners and group-selected agents sharing one channel: who takes
// the floor, and what does the channel as a whole manage to deliver?
const h2h = [];
for (const hesitation of HESITATIONS) {
  for (const topology of TOPOLOGIES) {
    const A = popsBy[`speech/${topology}/h${hesitation}`];
    const B = popsBy[`groups/${topology}/h${hesitation}`];
    const t = A.map((a, i) => {
      const b = B[i], rand = rng(500 + i), mixed = [];
      for (let j = 0; j < 6; j++) mixed.push(a[j % a.length], b[j % b.length]);
      const r = converse(mixed, { ticks: 20000, topology, rand, hesitation });
      let aS = 0, bS = 0;
      r.speech.forEach((s, j) => (j % 2 === 0 ? (aS += s) : (bS += s)));
      return { share: aS / (aS + bS || 1), info: r.infoPer1k, cuts: r.interruptsPer1k };
    });
    h2h.push({ topology, hesitation,
      speechPopFloorShare: mean(t.map((x) => x.share)),
      infoPer1k: mean(t.map((x) => x.info)),
      interruptsPer1k: mean(t.map((x) => x.cuts)) });
  }
}
console.error('\nhead-to-head, speech-selected vs group-selected in one channel:');
for (const x of h2h)
  console.error(`  ${x.topology}/h${x.hesitation}`.padEnd(14) +
    ` speech-pop floor share ${x.speechPopFloorShare.toFixed(3)}` +
    `  channel info/1k ${x.infoPer1k.toFixed(0)}  cuts/1k ${x.interruptsPer1k.toFixed(0)}`);

// Unselected random populations, as the reference point for "did it improve".
const baseline = {};
for (const hesitation of HESITATIONS)
  baseline[`h${hesitation}`] = mean(SEEDS.map((s) => {
    const rand = rng(s);
    const pop = Array.from({ length: CFG.n }, () => randomGenome(rand));
    return converse(pop, { ticks: 20000, topology: 'ring', rand, hesitation }).infoPer1k;
  }));
console.error(`\nunselected random baseline info/1k: ` +
  Object.entries(baseline).map(([k, v]) => `${k}=${v.toFixed(0)}`).join('  '));

writeFileSync(new URL('./results.json', import.meta.url), JSON.stringify({
  config: { ...CFG, group: GROUP_CFG, seeds: SEEDS, hesitations: HESITATIONS, genes: GENES, dove: DOVE },
  runs, finals, invasion, headToHead: h2h, baseline,
}, null, 1));
console.error('\nwrote results.json');
