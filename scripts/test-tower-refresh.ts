
import assert from 'node:assert/strict'
import { Game } from '../src/game/engine'
import { CLASSIC_MAP, pointAtLength } from '../src/game/map'
import { ALL_DEFS, MERGED_TOWERS } from '../src/game/data/towers'
import type { ArmorType, Creep, Tower } from '../src/game/types'

const fixture = (armor: ArmorType, dist: number, uid: number, isBoss = false): Creep => ({
  uid, kind: isBoss ? 'titan' : 'trooper', armor, hp: 100000, maxHp: 100000, speed: 0,
  dist, pathIdx: 0, size: 12, isBoss, gold: 0, buildingDamage: 0, burnDps: 0,
  burnUntil: 0, burnSource: '', stunnedUntil: 0, markedUntil: 0, markedBonus: 0,
  goldMult: 1, slowPct: 0, slowUntil: 0, vulnBonus: 0, vulnUntil: 0,
})

function gun(defId: string, level: number, id = 1, x = 140, y = 140): Tower {
  return {
    id, defId, level, x, y, invested: ALL_DEFS[defId].price * level, cooldown: 0,
    shotCount: 0, hammerCd: 0, rampMult: 1, focusUid: 0, focusStacks: 0,
    lastShotAt: 0, aim: 0,
  }
}

function probe() {
  const g = new Game(3521)
  g.useMap(CLASSIC_MAP)
  g.wave = 15
  const run = g as unknown as {
    updateTowers(dt: number): void
    updateProjectiles(dt: number): void
    updateCreeps(dt: number): void
    applyStun(c: Creep, duration: number): boolean
  }
  return { g, run }
}

type Profile = [armor: ArmorType, count: number, first: number, gap: number]
const profiles: Record<string, Profile> = {
  flame_archer: ['heavy', 1, 200, 0],
  volcano: ['medium', 8, 190, 9],
  thunder_crossbow: ['heavy', 6, 190, 9],
  frost_hunter: ['heavy', 3, 195, 13],
  siege_engine: ['heavy', 5, 210, 8],
  time_guardian: ['heavy', 1, 185, 0],
  storm_mortar: ['medium', 8, 190, 10],
  steam_boiler: ['heavy', 6, 190, 9],
  bastion: ['universal', 1, 190, 0],
  eternity_prism: ['heavy', 1, 200, 0],
  auto_arsenal: ['light', 1, 200, 0],
  stone_titan: ['medium', 8, 180, 8],
}

function damage(recipeId: string, level: number, merge: boolean) {
  const recipe = MERGED_TOWERS.find((x) => x.id === recipeId)!
  const [armor, count, first, gap] = profiles[recipeId]
  const { g, run } = probe()
  g.creeps = Array.from({ length: count }, (_, i) => fixture(armor, first + i * gap, 100 + i))
  // Adjacent build locations, both covering the same fixture cluster.
  // Place the parent with the shorter range on the forward pad.
  const sorted = [...recipe.parents].sort((a, b) => ALL_DEFS[b].range - ALL_DEFS[a].range)
  g.towers = [gun(sorted[0], level, 1, 100), gun(sorted[1], level, 2, 140)]
  if (merge) {
    const invested = g.towers[0].invested + g.towers[1].invested
    assert.equal(g.merge(1, 2).ok, true)
    assert.equal(g.towers.length, 1)
    assert.equal(g.towers[0].invested, invested)
    assert.equal(g.towers[0].x, 140)
  }
  for (let frame = 0; frame < 440; frame++) {
    const dt = 0.05
    g.time += dt
    run.updateCreeps(dt)
    run.updateTowers(dt)
    run.updateProjectiles(dt)
    g.effects = []
  }
  return g.stats.damageDealt
}

const failed: string[] = []
for (const recipe of MERGED_TOWERS) {
  for (const level of [3, 5]) {
    const parents = damage(recipe.id, level, false)
    const result = damage(recipe.id, level, true)
    assert.ok(parents > 0, recipe.id + ': non-empty baseline')
    const ratio = result / parents
    console.log(recipe.id, level, 'x' + ratio.toFixed(2))
    if (ratio < 1.10) failed.push(recipe.id + ' L' + level + ' ratio ' + ratio.toFixed(2))
  }
}

{
  const { g, run } = probe()
  const main = fixture('medium', 180, 210)
  const fragmentOnly = fixture('medium', 255, 211)
  const far = fixture('medium', 270, 212)
  g.creeps = [main, fragmentOnly, far]
  const atRange = pointAtLength(180)
  g.towers = [gun('catapult', 5, 1, atRange.x, atRange.y - 20)]
  // Fire at the main target (the closer-to-exit fixtures are outside primary splash).
  const td = g as unknown as { fireTower(tower: Tower, def: typeof ALL_DEFS.catapult, targets: Creep[], range: number): void }
  td.fireTower(g.towers[0], ALL_DEFS.catapult, [main], 130)
  run.updateProjectiles(1)
  assert.ok(main.hp < main.maxHp, 'main splash')
  assert.ok(fragmentOnly.hp < fragmentOnly.maxHp, 'L5 fragments reach past original splash')
  assert.equal(far.hp, far.maxHp, 'fragments have a radius')
}

for (const [id, count] of [['mortar',3], ['storm_mortar',2]] as const) {
  const { g, run } = probe()
  g.creeps = [fixture('medium', 185, 210)]
  g.towers = [gun(id, 5)]
  run.updateTowers(0.05)
  assert.equal(g.projectiles.length, 1, id + ' does not pile barrels on one target')
  g.projectiles = []
  g.towers[0].cooldown = 0
  g.creeps.push(fixture('medium', 195, 211), fixture('medium', 205, 212))
  run.updateTowers(0.05)
  assert.equal(new Set(g.projectiles.map((p) => p.targetUid)).size, count, id + ' salvo chooses distinct targets')
}

{
  const { g, run } = probe()
  const b = fixture('heavy', 185, 215, true)
  const c = fixture('medium', 180, 217)
  assert.equal(run.applyStun(b, 1), true)
  assert.equal(b.stunnedUntil, 0.6)
  g.time = 0.7
  assert.equal(run.applyStun(b, 1), false)
  assert.equal(run.applyStun(c, 1), true, 'regular enemies keep full duration')
  assert.equal(c.stunnedUntil, 1.7)
  g.time = 2.01
  assert.equal(run.applyStun(b, 1), true, 'boss is vulnerable again after recovery')
}

{
  const { g } = probe()
  const main = fixture('medium', 180, 218)
  const allyOnTrail = fixture('medium', 175, 219)
  const otherTrail = { ...fixture('medium', 180, 220), pathIdx: 1 }
  g.creeps = [main, allyOnTrail, otherTrail]
  const tw = gun('golem', 5)
  const td = g as unknown as { fireTower(tower: Tower, def: typeof ALL_DEFS.golem, targets: Creep[], range: number): void }
  td.fireTower(tw, ALL_DEFS.golem, [main], 95)
  assert.deepEqual(g.projectiles.map((p) => p.targetUid), [218, 219], 'Golem follows the primary target’s trail')
}

{
  const { g, run } = probe()
  const rotary = { ...gun('auto_arsenal', 5), rampMult: 2.19 }
  g.creeps = [fixture('light', 185, 221)]
  g.towers = [rotary]
  run.updateTowers(0.05)
  assert.equal(rotary.rampMult, 2.2, 'Fire rate buff has a ceiling')
}

assert.deepEqual(failed, [], 'Role-specific local encounters need at least +10% damage to justify one slot')
console.log('24 same-stretch balance comparisons and edge-case regressions passed')
