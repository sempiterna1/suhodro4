import { Game } from './engine'
import { MAP_DEFS } from './config'
import { cellCenter } from './map'

export type FusionPlaytest = 'split' | 'fusion'
export const PLAYTEST_SEED = 20261029
export const PLAYTEST_FIRST_WAVE = 8
export const PLAYTEST_LAST_WAVE = 10

// All cells, purchases, upgrades and costs go through the ordinary game rules.
export function setupFusionPlaytest(game: Game, mode: FusionPlaytest) {
  game.setInfiniteGold(false)
  game.reset(PLAYTEST_SEED)
  game.selectMap(MAP_DEFS.find((map) => map.id === 'tract')!.seed)
  game.setDifficulty('veteran')
  game.setAvatar('hunter')
  game.setMetaBonus(null)
  const add = (defId: string, level: number, cx: number, cy: number) => {
    const buy = () => {
      game.shop = [defId]
      if (!game.buy(defId).ok) throw new Error('Playtest purchase failed: ' + defId)
      return game.hand.length - 1
    }
    const pad = cellCenter({ cx, cy })
    const placed = game.placeFromHand(buy(), pad.x, pad.y)
    if (!placed.ok || placed.towerId === undefined) throw new Error('Invalid playtest pad: ' + defId)
    for (let n = 1; n < level; n++) {
      if (!game.levelFromHand(buy(), placed.towerId).ok) throw new Error('Playtest upgrade failed: ' + defId)
    }
    return placed.towerId
  }
  game.gold = 7500 // Fixture setup only, replaced by the identical starting wallet below.
  const frost = add('frost', 5, 9, 5)
  const pyro = add('pyro', 5, 7, 5)
  add('sentry', 3, 5, 3)
  add('ballista', 3, 15, 5)
  add('mortar', 3, 23, 12)
  if (mode === 'fusion' && !game.merge(frost, pyro).ok) throw new Error('Fixture fusion is not legal')
  game.stats.merges = mode === 'fusion' ? 1 : 0
  game.wave = PLAYTEST_FIRST_WAVE
  game.gold = 0
  game.shop = []
  game.beginPreview()
  return game
}

export function newFusionPlaytest(mode: FusionPlaytest) {
  return setupFusionPlaytest(new Game(PLAYTEST_SEED, PLAYTEST_LAST_WAVE), mode)
}

export function fusionPlaytestMetrics(game: Game) {
  const started = game.events.find((event) => event.wave === 10 && event.type === 'waveStart')
  const ended = game.events.find((event) => event.wave === 10 && event.type === 'waveEnd')
  const damage = game.getUiState().stats.damageByTower
  return {
    wave10Seconds: started && ended ? Math.round(ended.t - started.t) : null,
    pairDamage: Math.round((damage.frost ?? 0) + (damage.pyro ?? 0) + (damage.steam_boiler ?? 0)),
  }
}
