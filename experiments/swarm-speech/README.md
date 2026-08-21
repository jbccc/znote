# Interruption swarm: what selecting for speech time actually optimizes

An agent-based simulation of the idea: a small swarm of speaking agents share one
channel, any agent can cut off a neighbour mid-sentence, and each generation the
agents that held the floor longest are the ones that get copied.

The question was how that optimizes in the long run. Short answer: it doesn't,
and it can't. Floor time is zero-sum, so the quantity being selected on is
mathematically pinned — mean floor share sits at exactly 1/n (0.0833 for n=12) at
generation 0 and at generation 300, unchanged. Selection can only redistribute it.
What does change over those 300 generations is everything that wasn't being
measured, and it goes one direction: down.

```bash
node run.mjs        # ~1 min, writes results.json
```

Deterministic (seeded PRNG), no dependencies, no network. 5 seeds × 2 topologies
× 4 selection regimes × 2 assumptions about the cost of content.

## The model

One floor, one speaker at a time, discrete ticks. Six evolvable genes per agent:
planned utterance length, aggression (chance of bidding for or attacking the
floor), patience (how long it lets a speaker run first), resistance (how hard it
is to cut off), substance (information density), and — on a ring — which
neighbour it prefers to attack.

The one load-bearing assumption: **an utterance's point lands when it finishes.**
Value saturates with length (so rambling buys floor time but little information),
and an agent cut off partway keeps only 30% of the payload, prorated. This is what
makes floor time and information delivered two different things, which is the
whole question.

Topology is either `ring` (you can only cut your two neighbours) or `full` (anyone).
Selection regimes:

| regime | fitness |
| --- | --- |
| `speech` | ticks of floor held — the proposal as stated |
| `speechCostly` | floor time minus a charge per interruption attempt |
| `infoSelf` | information the agent actually got across |
| `groups` | many independent channels; the channels that deliver most get copied |

`groups` needs separate demes to mean anything. Handing one population's channel
total to each of its own members is not selection — every agent gets the same
number, so the sort is arbitrary and it's pure drift. That was a bug in the first
version of this.

## What happens under speech-time selection

Two phases, and the second one is the surprise.

**Generations 0–10, the arms race.** Interruptions per 1000 ticks climb from 52 to
230. Everyone learns to cut everyone. Mean completed utterance length collapses,
and channel throughput has already halved (94 → 41) by generation 10.

**Generations 10–100, the armour.** The arms race doesn't stay an arms race,
because being loud is a worse investment than being uninterruptible. Resistance
climbs 0.50 → 0.98, verbosity climbs to the cap, and interruptions per 1000 ticks
fall back to **12** — lower than where they started. The swarm converges on
maximally long, maximally armoured monologues.

The interruption mechanism — the entire premise — evolves itself out of existence.
Rewarding floor time doesn't produce a fast, interrupt-driven conversation. It
produces filibusters that no one can break into.

| gen | info/1k | floor share | verbosity | resistance | substance | cuts/1k | diversity |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 93.7 | 0.0833 | 26.8 | 0.50 | 0.48 | 52 | 0.273 |
| 10 | 40.7 | 0.0833 | 31.1 | 0.56 | 0.35 | 230 | 0.092 |
| 40 | 16.7 | 0.0833 | 48.1 | 0.85 | 0.26 | 139 | 0.052 |
| 80 | 4.3 | 0.0833 | 55.1 | 0.98 | 0.06 | 28 | 0.058 |
| 299 | **1.3** | **0.0833** | 56.5 | 0.98 | 0.02 | 12 | 0.055 |

Final throughput is 1.4% of generation 0 — and 1.4% of an **unselected random
population** (94.9). Three hundred generations of optimization leave the swarm
roughly 70× worse at communicating than if it had never been optimized at all.
Genetic diversity falls 5× on the way: a monoculture of filibusterers.

## Selection versus drift on content quality

Whether content is actively destroyed or merely abandoned depends on one modelling
choice, so both were run. If saying something substantive costs you defensibility
(the pauses real content needs are openings — `hesitation 0.5`), substance is
actively selected to zero. If content is free (`hesitation 0`), it is simply
unmeasured, and random-walks. Same five seeds, final substance:

- costly content: `[0.022, 0.021, 0.031, 0.011, 0.019]` — tight. Directional selection.
- free content: `[0.797, 0.052, 0.713, 0.885, 0.186]` — everywhere. A random walk.

The structural result survives either assumption: verbosity → cap and resistance
→ 0.98 in both. Content quality is never *improved* in either. It is either
destroyed or left to chance, and which one you get is not something the swarm
decides.

## The stat that says it best

Drop one cooperative agent — makes a compact point, high substance, lets others
finish — into an evolved speech-selected population of 12. Its fair share of the
floor would be 8.3%. It gets **0.22%**, a 38× shortfall.

And it delivers **34% of all the information in the room.** Under
`speechCostly/full` the same agent holds 1.3% of the floor and delivers **80%** of
everything that gets across. The swarm has arranged itself so that the one agent
worth listening to is the one that can't get a word in.

## Head to head

Put the speech-time winners in a channel with the group-selected agents, six each:

| topology | floor taken by speech-selected | channel info/1k |
| --- | --- | --- |
| ring | 97.8% | 26 |
| full | 98.7% | 11 |

The group-selected population delivers 1014 info/1k on its own. Sharing a channel
with the speech-time winners drops it to 26. The strategy that wins under the
proposed rule is exactly the strategy that destroys the channel it wins — and it
wins overwhelmingly, so no amount of running it longer fixes it.

## What does work

Same mechanism, same interruptions, different fitness signal:

| regime (ring, costly content) | final info/1k | vs `speech` |
| --- | --- | --- |
| `speech` | 1.3 | — |
| `speechCostly` | 3.4 | 2.6× |
| `infoSelf` | 637 | 490× |
| `groups` | **1014** | **780×** |

Two things worth noting about the winners:

**Interruption is only useful when it's not the objective.** Under `infoSelf` with
costly content, utterances evolve *down* to ~2–3 ticks and interruptions rise to
238/1000. Constant cutting off, and throughput 490× better than the speech-time
regime. The pressure to finish before you're cut off selects for brevity. That is
the version of this idea that works: interruption as a deadline, not as a prize.

**Group selection is the only regime that stays open.** It's the only one where the
cooperative newcomer gets the floor at all — 18–25%, *above* its 8.3% fair share.
Populations selected on what the channel delivers evolve to yield to someone with
something to say. Every other regime, including `infoSelf`, locks newcomers out
below 2%.

Charging for interruptions (`speechCostly`) does not rescue it. Patience evolves to
~24.6 of a possible 25 — agents learn never to interrupt — and throughput stays
near zero. It converts filibustering into polite filibustering.

## Negative result

No chirality on the ring. The directional-attack gene loses variance (sd 0.31 →
0.10) without settling anywhere: mean 0.54 and 0.41 across the two content
assumptions. No "everyone cuts leftward" convention, no reciprocal
non-aggression pact between neighbours. Cutting is anonymous here — agents can't
condition on who they're talking to, which is probably the missing ingredient, and
is the obvious next thing to try.

## Scope

The speech layer is abstracted to (length, substance) rather than real model calls.
That's deliberate: 300 generations × 8000 ticks × 5 seeds × 16 conditions is ~10^9
utterance-ticks, and the question is about the game, not the language. The
zero-sum argument is exact and independent of the simulation; the collapse
trajectory depends on the saturating-payload and partial-credit assumptions
described above, which are the first things to vary if you want to stress it.

To run it on real models, the pieces that need replacing are `payloadOf`
(a judge or downstream task score instead of a substance gene) and the tick loop
(token streaming with a preemption signal instead of integer ticks). The
selection layer works unchanged — what it needs is a fitness signal, and this
says the one thing that must not be in it is how long each model talked.
