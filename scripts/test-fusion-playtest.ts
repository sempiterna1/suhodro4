import assert from 'node:assert/strict'
import { Game } from '../src/game/engine'
import { fusionPlaytestMetrics, newFusionPlaytest, setupFusionPlaytest, type FusionPlaytest } from '../src/game/fusion-playtest'

function run(mode: FusionPlaytest) {
  const g = newFusionPlaytest(mode)
  assert.equal(g.mapDef.id, 'tract')
  assert.equal(g.difficulty, 'veteran')
  assert.equal(g.getUiState().totalWaves, 10)
  assert.equal(g.phase, 'preview')
  assert.equal(g.wave, 8)
  const initial = {
    treasury: g.gold, camp: g.buildingHp, hero: g.avatarId,
    support: g.towers.filter((t) => t.id > 2).map((t) => [t.defId, t.level, t.x, t.y]),
    investment: g.towers.reduce((gold,t) => gold + t.invested, 0),
    towers: g.towers.map((t) => t.defId),
  }
  const waves: number[] = []
  const spawns = new Map<number, string>()
  for (let frame = 0; frame < 36000 && !['won', 'over'].includes(g.phase); frame++) {
    if (g.phase === 'preview') { waves.push(g.wave); g.startWave() }
    g.update(1 / 30)
    for (const c of g.creeps) if (!spawns.has(c.uid)) spawns.set(c.uid, [g.wave, c.kind, c.armor].join(':'))
  }
  assert.deepEqual(waves, [8, 9, 10])
  assert.equal(g.phase, 'won', 'support must let both paths reach the end of wave 10')
  const outcome = { hp: g.buildingHp, leaks: g.stats.leaked, bossKills: g.stats.bossKills, ...fusionPlaytestMetrics(g), waveStarts: g.events.filter(e => e.type === 'waveStart').map(e => [e.wave, e.amount, e.text]) }
  setupFusionPlaytest(g, mode)
  assert.equal(g.phase, 'preview')
  assert.equal(g.wave, 8)
  assert.deepEqual(g.towers.map((t) => t.defId), initial.towers)
  return { initial, outcome, spawns: [...spawns.values()] }
}
const a = run('split')
const b = run('fusion')
assert.equal(new Game(1).getUiState().totalWaves, 30)
assert.deepEqual(a.initial.towers.slice(0, 2), ['frost', 'pyro'])
assert.equal(b.initial.towers[0], 'steam_boiler')
assert.deepEqual(a.initial.support, b.initial.support)
for (const key of ['treasury','camp','hero','investment'] as const) assert.equal(a.initial[key], b.initial[key])
assert.deepEqual(a.outcome.waveStarts, b.outcome.waveStarts)
assert.deepEqual(a.spawns, b.spawns)
assert.equal(a.outcome.bossKills, 0)
assert.equal(b.outcome.bossKills, 1)
assert.ok(b.outcome.pairDamage > a.outcome.pairDamage)
assert.ok((a.outcome.wave10Seconds ?? 0) > 0)
assert.ok((b.outcome.wave10Seconds ?? 0) > 0)
console.log(JSON.stringify({ split: a.outcome, fusion: b.outcome }, null, 2))
