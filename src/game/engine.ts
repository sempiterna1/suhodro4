// Игровой движок кооперативной игры «Последний горизонт»
// Чистый TypeScript без зависимости от React — в будущем переносится на Unity C#

import { ALL_DEFS, CHAIN_FALLOFF, CHAIN_RANGE, ECONOMY_TOWERS, LINE_WIDTH, MERGED_TOWERS, MIN_INTERVAL, RARITY_BY_ID, RARITY_DPS, RARITY_ECON_WEIGHT, SLAM_STUN, TOWERS, defFootprint } from './data/towers'
import { DAMAGE_MATRIX, ARMOR_HP_MULT, ARMOR_SPEED } from './data/combat'
import { AVATARS, SELL_RATIO_ENGINEER, VOEVODA_RADIUS, markBonusForLevel, type AvatarId } from './data/avatars'
import { BOSS_ESCORTS, BOSSES, BOSS_HP_MULT, BOSS_SPEED, TOTAL_WAVES, WAVES, armorsForWave, waveSpeedMult } from './data/waves'
import { DEFAULT_DIFFICULTY, DIFFICULTIES, type DifficultyId } from './data/difficulties'
import { MAP_H, MAP_W, MERGE_DIST, mapDefBySeed, type MapDef } from './data/maps'
import {
  BOSS_BUILDING_DAMAGE,
  BOSS_GOLD_MULT,
  BUILDING_BASE_HP,
  COOP_HP_MULT,
  FIRST_PREVIEW_TIME,
  goldForKill,
  hpForWave,
  HP_PLAYTEST_MULT,
  INFINITE_GOLD,
  LEAK_BUILDING_DAMAGE,
  LEVEL_MULT,
  MERGE_MIN_LEVEL,
  levelDamageMult,
  levelIntervalMult,
  levelRangeMult,
  PREVIEW_TIME,
  REPAIR_CHUNK_HP,
  REPAIR_GOLD_PER_HP,
  REPAIR_MAX_BUYS_PER_WAVE,
  ROLL_COST,
  SELL_RATIO,
  SHOP_SIZE,
  waveBonus,
} from './data/economy'
import { CREEP_KINDS, KINDS_BY_ARMOR } from './data/creeps'
import { ALL_ITEMS, ITEM_RARE_CHANCE, ITEM_RARE_WAVE, ITEM_REROLL_COST, ITEM_SHOP_SIZE, ITEM_SLOTS, ITEM_SLOTS_TOTAL, ITEMS, rareK, type ItemDef, type ItemOffer } from './data/items'
import { mulberry32, randInt } from './rng'
import {
  type Cell,
  type GameMap,
  cellOf,
  distToPath,
  generateMap,
  getMap,
  GRID_H,
  GRID_W,
  isPathCell,
  pathLength,
  pointAtLength,
  randomSeed,
  setMap,
  setSecondPathActive,
  snapToCell,
} from './map'
import type { GuestCmd, Snap } from './mp-protocol'
import type {
  ArmorType,
  AttackType,
  Creep,
  CreepKind,
  Effect,
  FloatText,
  GameEvent,
  MergeDef,
  Phase,
  Projectile,
  Tower,
  TowerDefinition,
  UiState,
  Vec,
} from './types'

// ─── Путь и сетка — в map.ts (тропа генерируется по зерну) ──────────────
export { distToPath, pointAtLength }

/** Расстояние от точки p до отрезка a–b */
export function distToSegment(p: Vec, a: Vec, b: Vec): number {
  const bx = b.x - a.x
  const by = b.y - a.y
  const len2 = bx * bx + by * by || 1
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * bx + (p.y - a.y) * by) / len2))
  return Math.hypot(p.x - (a.x + bx * t), p.y - (a.y + by * t))
}

/** Занимает ли башня блок footprint×footprint (якорь — клетка башни, блок идёт вправо-вниз) */
function towerFootprint(defId: string): number {
  return defFootprint(ALL_DEFS[defId])
}

/** Клетки блока башни по её якорной клетке (для проверки занятости) */
function blockCells(anchorCell: Cell, footprint: number): Cell[] {
  const out: Cell[] = []
  for (let dx = 0; dx < footprint; dx++) {
    for (let dy = 0; dy < footprint; dy++) out.push({ cx: anchorCell.cx + dx, cy: anchorCell.cy + dy })
  }
  return out
}

/**
 * Проверка блока footprint×footprint с якорем в клетке точки (координаты — любая точка внутри клетки).
 * null — строить можно, иначе строка с причиной запрета. ignoreId — башня вне учёта (её переносят).
 */
export function placementError(x: number, y: number, towers: Tower[], avatar: Vec, footprint = 1, ignoreId?: number): string | null {
  if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H) return 'За краем карты'
  const c = cellOf(x, y)
  // блок целиком на карте: этому 2×2 нужно место и справа, и снизу от якоря
  if (c.cx + footprint > GRID_W || c.cy + footprint > GRID_H) {
    return footprint > 1 ? `Нужен блок ${footprint}×${footprint}: впритык к краю карты не поставить` : 'За краем карты'
  }
  const block = blockCells(c, footprint)
  const acell = cellOf(avatar.x, avatar.y) // Сорока не должна стоять в блоке
  for (const b of block) {
    if (isPathCell(b)) return 'Нельзя строить на тракте'
    if (acell.cx === b.cx && acell.cy === b.cy) return 'Сорока стоит на этом месте'
  }
  for (const tw of towers) {
    if (tw.id === ignoreId) continue
    const fc = blockCells(cellOf(tw.x, tw.y), towerFootprint(tw.defId))
    for (const occ of fc) {
      if (block.some((b) => b.cx === occ.cx && b.cy === occ.cy)) return 'Место занято башней'
    }
  }
  return null
}

export function findRecipe(a: string, b: string): MergeDef | null {
  return (
    MERGED_TOWERS.find(
      (m) =>
        (m.parents[0] === a && m.parents[1] === b) ||
        (m.parents[0] === b && m.parents[1] === a)
    ) ?? null
  )
}

/** С какими башнями сливается эта и что получится: «Жаровня → Горящий гарпун, …» */
export function mergePartnersText(defId: string): string {
  const list = MERGED_TOWERS.filter((m) => m.parents.includes(defId)).map((m) => {
    const other = ALL_DEFS[m.parents[0] === defId ? m.parents[1] : m.parents[0]]
    return `${other.name} → ${m.name}`
  })
  return list.length ? list.join(', ') : 'ни с кем'
}

export function hybridMult(attacks: AttackType[], armor: ArmorType): { mult: number; attack: AttackType } {
  let best = { mult: -1, attack: attacks[0] }
  for (const a of attacks) {
    const m = DAMAGE_MATRIX[a][armor]
    if (m > best.mult) best = { mult: m, attack: a }
  }
  return best
}

/**
 * Случайный пул арсенала: SHOP_SIZE разных башен — боевых и экономических.
 * Выбор взвешенный по редкости (RARITY_*.weight; экономические — RARITY_ECON_WEIGHT),
 * без замены: одна и та же башня не может выпасть в пуле дважды.
 * Редкости открываются по волнам (fromWave): Минеральная с 8-й, Разломная с 15-й, гарантий (pity) нет.
 */
export function rollPool(rng: () => number, wave = 1): string[] {
  const available = [...TOWERS, ...ECONOMY_TOWERS].filter(
    (t) => !t.rarity || RARITY_BY_ID[t.rarity].fromWave <= wave
  )
  const rest = [...available]
  const pool: string[] = []
  const weightOf = (t: (typeof TOWERS)[number]) => (t.rarity ? RARITY_BY_ID[t.rarity].weight : RARITY_ECON_WEIGHT)
  while (pool.length < SHOP_SIZE && rest.length > 0) {
    const total = rest.reduce((s, t) => s + weightOf(t), 0)
    let roll = rng() * total
    for (let i = 0; i < rest.length; i++) {
      roll -= weightOf(rest[i])
      if (roll <= 0 || i === rest.length - 1) {
        pool.push(rest[i].id)
        rest.splice(i, 1)
        break
      }
    }
  }
  return pool
}

export interface ActionResult {
  ok: boolean
  error?: string
  towerId?: number // id построенной башни (при build)
}

interface SpawnOrder {
  t: number
  isBoss: boolean
  armor: ArmorType
  kind: CreepKind
  atDist?: number // стартовая позиция по тропе (призыв у босса), по умолчанию вход
  hpMult?: number // оверрайд множителя HP волны (призванные крипы слабее)
  pathIdx?: number // тропа призыва (наследует босса); для входящих распределяется поровну
}

/** Случайный вид врага для брони волны */
function kindFor(armor: ArmorType, rng: () => number): CreepKind {
  const list = KINDS_BY_ARMOR[armor]
  return list[randInt(rng, list.length)]
}

// ─── Игровое состояние ──────────────────────────────────────────────────
export class Game {
  phase: Phase = 'intro'
  /** Сложность выбирается в меню до старта и живёт после рестарта */
  difficulty: DifficultyId = DEFAULT_DIFFICULTY
  gold = DIFFICULTIES[DEFAULT_DIFFICULTY].startGold
  /** Эссенция: вторая валюта миссии (этап 3). Не конвертируется в золото */
  essence = 0
  /** HP главного здания: поражение при 0 (утечки и боссы) */
  buildingMaxHp = Math.round(BUILDING_BASE_HP * DIFFICULTIES[DEFAULT_DIFFICULTY].buildingHpMult)
  buildingHp = this.buildingMaxHp
  wave = 1 // 1-базный номер текущей/следующей волны
  speed = 1
  paused = false // пауза: время стоит, но строить/улучшать/роллить можно
  shop: string[] = [] // башни, доступные к покупке (пул арсенала + открытые слитые)
  hand: string[] = [] // купленные, но ещё не установленные башни («рука»)
  discovered: string[] = [] // открытые слитые башни — не теряются при ролле арсенала
  /** Режим «весь арсенал» (unlockAllTowers): покупка не требует карточки в ролл-пуле */
  fullArsenal = false
  /** Экипированные предметы (лавка, этап 3): 6 слотов по GDD */
  items: ItemOffer[] = []
  /** Витрина лавки: 4 случайных предмета, обновление за эссенцию */
  itemShop: ItemOffer[] = []
  infiniteGold = false // чит для тестов: золото не кончается (переживает рестарт)
  private goldBeforeCheat = 0
  time = 0
  previewRemaining = 0
  /** Осталось покупок ремонта в текущем превью (сбрасывается при входе в превью) */
  repairBuysLeft = 0

  creeps: Creep[] = []
  towers: Tower[] = []
  projectiles: Projectile[] = []
  effects: Effect[] = []
  floats: FloatText[] = []
  /** Выбранный аватар (GDD: 4 архетипа); меняется только до первой волны */
  avatarId: AvatarId = 'hunter'
  get av() {
    return AVATARS[this.avatarId]
  }
  get difficultyDef() {
    return DIFFICULTIES[this.difficulty]
  }

  /**
   * Множитель HP врагов на волне. На Кошмаре растёт с 1.0 до полного ×1.4
   * к 10-й волне: иначе старт с 120 золота превращается в стену.
   */
  creepHpMultForWave(n: number): number {
    const d = this.difficultyDef
    if (d.creepHpMult <= 1 || d.hpRampWaves <= 0) return d.creepHpMult
    const t = Math.min(1, Math.max(0, (n - 1) / d.hpRampWaves))
    return 1 + (d.creepHpMult - 1) * t
  }

  /**
   * Множитель HP карты на волне (лесенка кампании). У карт с hpRampWaves
   * он растёт с 1.0 до полного значения — так финал с короткой тропой
   * не превращается в стену на первых волнах (Task 30).
   */
  mapHpMultForWave(n: number): number {
    const def = this.mapDef
    const ramp = def.hpRampWaves ?? 0
    if (def.hpMult <= 1 || ramp <= 0) return def.hpMult
    const t = Math.min(1, Math.max(0, (n - 1) / ramp))
    return 1 + (def.hpMult - 1) * t
  }

  /**
   * Сколько дополнительных универсальных врагов добавить в обычную волну.
   * С universalExtraRamp — ещё один универсальный добавляется каждые `ramp` волн
   * (с 1-й); полный размер пакета (1 → 2 → … → universalExtra) достигается на
   * первой волне + ramp × (universalExtra − 1) (Task 30).
   */
  universalExtraForWave(n: number): number {
    const def = this.mapDef
    if (def.universalExtra <= 0) return 0
    const ramp = def.universalExtraRamp ?? 0
    if (ramp <= 0) return def.universalExtra
    return Math.min(def.universalExtra, 1 + Math.floor((n - 1) / ramp))
  }
  avatar = {
    x: 90,
    y: 260,
    target: null as Vec | null,
    level: 1,
    xp: 0,
    cooldown: 0,
    attackCd: 0,
  }

  stats = { kills: 0, leaked: 0, goldEarned: 0, merges: 0, bossKills: 0, damageDealt: 0, damageByTower: {} }

  /**
   * Журнал событий партии (build/upgrade/merge/sell/leak/bossPhase/волны).
   * Это отладочный лог хоста: в снапшоты не входит, ограничен MAX_EVENTS.
   */
  events: GameEvent[] = []
  private static readonly MAX_EVENTS = 5000

  /** Зерно текущей карты (0 — классическая змейка). Хост передаёт его гостю в снапшоте */
  mapSeed = 0
  private mapLocked = false // useMap(): карта не меняется при рестарте (тесты)

  private uid = 1
  private spawnQueue: SpawnOrder[] = []
  private waveSpawned = 0
  private waveTotal = 0
  private waveStart = 0
  private spawnAlt = 0 // чередование троп при открытом втором выходе (поровну)
  /** Детерминированный генератор случайных чисел процесса (seed) */
  private rng: () => number

  constructor(seed: number = randomSeed(), readonly totalWaves: number = TOTAL_WAVES) {
    this.rng = mulberry32(seed)
    this.reset()
  }

  reset(seed?: number) {
    if (seed !== undefined) {
      this.rng = mulberry32(seed)
      this.uid = 1
    }
    this.phase = 'intro'
    this.gold = this.difficultyDef.startGold
    this.essence = 0
    this.buildingMaxHp = Math.round(BUILDING_BASE_HP * this.difficultyDef.buildingHpMult)
    this.buildingHp = this.buildingMaxHp
    this.wave = 1
    this.speed = 1
    this.paused = false
    // пул выпадает при старте игры (beginPreview), а не здесь: Game создаётся и на сервере
    // при SSR — случайный пул разошёлся бы с клиентским и сломал гидратацию React
    this.shop = []
    this.hand = []
    this.discovered = []
    this.fullArsenal = false
    this.items = []
    this.itemShop = []
    this.time = 0
    this.previewRemaining = 0
    this.repairBuysLeft = 0
    this.creeps = []
    this.towers = []
    this.projectiles = []
    this.effects = []
    this.floats = []
    this.avatar = { x: 90, y: 260, target: null, level: 1, xp: 0, cooldown: 0, attackCd: 0 }
    this.stats = { kills: 0, leaked: 0, goldEarned: 0, merges: 0, bossKills: 0, damageDealt: 0, damageByTower: {} }
    this.events = []
    this.spawnQueue = []
    this.waveSpawned = 0
    this.waveTotal = 0
    if (this.infiniteGold) {
      this.goldBeforeCheat = this.gold
      this.refillGold()
    }
    // каждая новая игра — новая тропа; если игрок выбрал карту на интро — она и дальше используется
    if (this.selectedSeed !== null) this.loadMap(generateMap(this.selectedSeed))
    else if (!this.mapLocked) this.loadMap(generateMap(randomSeed()))
  }

  /** Зерно выбранной игроком карты (null — случайная карта, как раньше) */
  selectedSeed: number | null = null

  /** Выбор карты из реестра MAP_DEFS: применяется сразу и живёт после рестарта */
  selectMap(seed: number) {
    this.selectedSeed = seed
    this.loadMap(generateMap(seed))
  }

  /**
   * Выбор сложности до старта миссии. Меняет стартовое золото и запас HP
   * главного здания; после первой волны сложность зафиксирована.
   */
  setDifficulty(id: DifficultyId): ActionResult {
    const def = DIFFICULTIES[id]
    if (!def) return { ok: false, error: 'Нет такой сложности' }
    if (this.phase !== 'intro') return { ok: false, error: 'Сложность меняется только до старта миссии' }
    this.difficulty = id
    this.gold = def.startGold
    this.buildingMaxHp = Math.round(BUILDING_BASE_HP * def.buildingHpMult)
    this.buildingHp = this.buildingMaxHp
    return { ok: true }
  }

  private loadMap(m: GameMap) {
    setMap(m)
    this.mapSeed = m.seed
    setSecondPathActive(this.secondExitOpen)
  }

  /** GDD «Второй выход»: волна открытия второй тропы на этой карте (null — выхода нет) */
  get secondExitWave(): number | null {
    return this.mapDef.secondExitWave ?? null
  }

  /** Второй выход открыт: волна открытия наступила (появляется в паузе перед ней) */
  get secondExitOpen(): boolean {
    const n = this.secondExitWave
    return n !== null && this.wave >= n
  }

  /** Определение текущей карты (реестр MAP_DEFS; чужое зерно → «Пограничный тракт») */
  get mapDef(): MapDef {
    return mapDefBySeed(this.mapSeed)
  }

  /** Зафиксировать карту (не меняется при рестарте) — для тестов и выбора конкретной карты */
  useMap(m: GameMap) {
    this.mapLocked = true
    this.loadMap(m)
  }

  get map(): GameMap {
    return getMap()
  }

  /** Чит «бесконечное золото»: при выключении возвращается золото, что было до включения */
  setInfiniteGold(on: boolean) {
    if (on === this.infiniteGold) return
    this.infiniteGold = on
    if (on) {
      this.goldBeforeCheat = this.gold
      this.refillGold()
    } else {
      this.gold = this.goldBeforeCheat
    }
  }

  private refillGold() {
    if (this.infiniteGold) this.gold = INFINITE_GOLD
  }

  beginPreview() {
    if (this.phase !== 'intro' && this.phase !== 'wave') return
    if (this.phase === 'intro' && this.shop.length === 0) this.shop = rollPool(this.rng, this.wave) // первый пул бесплатный
    if (this.phase === 'intro' && this.itemShop.length === 0) this.rollItemOffers() // первая витрина лавки бесплатна
    this.phase = 'preview'
    this.previewRemaining = this.wave === 1 ? FIRST_PREVIEW_TIME : PREVIEW_TIME
    this.repairBuysLeft = REPAIR_MAX_BUYS_PER_WAVE // квота ремонта обновляется в каждом превью
  }

  /**
   * Ремонт здания в превью между волнами: «+25 HP за 25 золота» (1 HP = 1 зол),
   * не более 2 покупок за волну. Доплата за частичный чанк не берётся:
   * если не хватает до 25 HP — чиним только недостающее и платим за него.
   */
  repairBuilding(): ActionResult {
    if (this.phase !== 'preview') return { ok: false, error: 'Ремонт возможен только между волнами' }
    if (this.repairBuysLeft <= 0) return { ok: false, error: 'На эту волну ремонт исчерпан (2 покупки)' }
    const missing = this.buildingMaxHp - this.buildingHp
    if (missing <= 0) return { ok: false, error: 'Здание цело — ремонт не нужен' }
    const chunk = Math.min(REPAIR_CHUNK_HP, missing)
    const cost = chunk * REPAIR_GOLD_PER_HP
    if (!this.infiniteGold && this.gold < cost) return { ok: false, error: `Нужно ${cost} золота` }
    this.gold -= cost
    this.buildingHp = Math.min(this.buildingMaxHp, this.buildingHp + chunk)
    this.repairBuysLeft--
    this.addFloat(pointAtLength(pathLength(0) - 30, 0).x, pointAtLength(pathLength(0) - 30, 0).y - 40, `+${chunk} HP`, '#a6f095')
    this.refillGold()
    return { ok: true }
  }

  startWave() {
    if (this.phase !== 'preview') return
    const def = WAVES[this.wave - 1]
    this.phase = 'wave'
    this.waveStart = this.time
    this.spawnQueue = []
    this.waveSpawned = 0
    this.spawnAlt = 0
    if (def.n === this.secondExitWave) {
      const p2 = pointAtLength(30, 1)
      this.addFloat(p2.x, p2.y - 26, 'Открылся второй выход!', '#a6f095')
    }

    if (def.kind === 'boss') {
      const boss = BOSSES[def.n]
      this.spawnQueue.push({ t: 0, isBoss: true, armor: boss?.baseArmor ?? 'heavy', kind: 'titan' })
      for (let i = 0; i < BOSS_ESCORTS; i++) {
        this.spawnQueue.push({ t: 3 + i * 1.2, isBoss: false, armor: 'medium', kind: kindFor('medium', this.rng) })
      }
    } else {
      // смешанные волны: типы брони чередуются внутри волны (на Кошмаре — уже с 11-й)
      const armors = armorsForWave(def, this.difficultyDef.mixedWavesFrom)
      for (let i = 0; i < def.count; i++) {
        const armor = armors[i % armors.length]
        this.spawnQueue.push({ t: i * def.spawnInterval, isBoss: false, armor, kind: kindFor(armor, this.rng) })
      }
      // Особенность карты («Пепельная долина»): дополнительные универсальные враги,
      // равномерно распределённые по волне
      const extra = this.universalExtraForWave(def.n)
      if (extra > 0) {
        const span = def.count * def.spawnInterval
        for (let i = 0; i < extra; i++) {
          this.spawnQueue.push({
            t: 0.6 + (i * span) / extra,
            isBoss: false,
            armor: 'universal',
            kind: kindFor('universal', this.rng),
          })
        }
      }
    }
    this.waveTotal = this.spawnQueue.length
    this.logEvent({ type: 'waveStart', armor: def.armor, amount: this.waveTotal, text: def.armors.join('+') })
  }

  setSpeed(s: number) {
    this.speed = s
  }

  setPaused(p: boolean) {
    this.paused = p
  }

  /** Открыть в арсенале все башни (тесты, будущий режим отладки) */
  unlockAllTowers() {
    this.shop = [...TOWERS.map((t) => t.id), ...ECONOMY_TOWERS.map((t) => t.id), ...MERGED_TOWERS.map((t) => t.id)]
    this.fullArsenal = true // полный арсенал живёт и после роллов: покупка не требует карточки в пуле
  }

  /** Ролл арсенала: новый пул из SHOP_SIZE башен за ROLL_COST золота */
  roll(): ActionResult {
    if (this.phase === 'over' || this.phase === 'won') return { ok: false, error: 'Игра окончена' }
    if (this.gold < ROLL_COST) return { ok: false, error: 'Не хватает золота' }
    this.gold -= ROLL_COST
    this.refillGold()
    this.shop = [...rollPool(this.rng, this.wave), ...this.discovered]
    this.logEvent({ type: 'roll', amount: ROLL_COST, text: this.shop.join(',') })
    return { ok: true }
  }

  // ─── Лавка предметов (этап 3: эссенция → предметы) ─────────────────────

  /** Новая витрина: ITEM_SHOP_SIZE разных предметов; редкие версии — только после 10-й волны */
  private rollItemOffers() {
    const ids = ITEMS.map((i) => i.id)
    for (let i = ids.length - 1; i > 0; i--) {
      const j = randInt(this.rng, i + 1)
      ;[ids[i], ids[j]] = [ids[j], ids[i]]
    }
    const rareUnlocked = this.wave >= ITEM_RARE_WAVE
    this.itemShop = ids.slice(0, ITEM_SHOP_SIZE).map((id) => ({
      id,
      rare: rareUnlocked && this.rng() < ITEM_RARE_CHANCE,
    }))
  }

  /** Обновление витрины лавки за ITEM_REROLL_COST эссенции */
  rollItems(): ActionResult {
    if (this.phase === 'over' || this.phase === 'won') return { ok: false, error: 'Игра окончена' }
    if (this.essence < ITEM_REROLL_COST) return { ok: false, error: 'Не хватает эссенции' }
    this.essence -= ITEM_REROLL_COST
    this.rollItemOffers()
    this.logEvent({ type: 'itemRoll', amount: ITEM_REROLL_COST, text: this.itemShop.map((o) => o.id + (o.rare ? '*' : '')).join(',') })
    return { ok: true }
  }

  /** Покупка предмета из витрины: проверка эссенции и свободного слота (2 кольца, остальное по 1) */
  buyItem(idx: number): ActionResult {
    const offer = this.itemShop[idx]
    const def = offer && ALL_ITEMS[offer.id]
    if (!def) return { ok: false, error: 'Этого предмета нет в лавке' }
    if (this.phase === 'over' || this.phase === 'won') return { ok: false, error: 'Игра окончена' }
    if (this.essence < def.price) return { ok: false, error: 'Не хватает эссенции' }
    const slotCap = ITEM_SLOTS[def.slot].max
    const inSlot = this.items.filter((o) => ALL_ITEMS[o.id]?.slot === def.slot).length
    if (inSlot >= slotCap) {
      return { ok: false, error: `Слот «${ITEM_SLOTS[def.slot].name}» занят (макс. ${slotCap}) — продайте предмет` }
    }
    if (this.items.length >= ITEM_SLOTS_TOTAL) return { ok: false, error: 'Все 6 слотов заняты' }
    this.essence -= def.price
    this.items.push({ id: def.id, rare: offer.rare })
    this.itemShop.splice(idx, 1)
    this.logEvent({ type: 'itemBuy', defId: def.id, amount: def.price, text: offer.rare ? 'редкий' : '' })
    return { ok: true }
  }

  /** Продажа экипированного предмета: возврат 50% цены (GDD) */
  sellItem(idx: number): ActionResult {
    const owned = this.items[idx]
    const def = owned && ALL_ITEMS[owned.id]
    if (!def) return { ok: false, error: 'Такого предмета нет' }
    const refund = Math.floor(def.price * 0.5)
    this.essence += refund
    this.items.splice(idx, 1)
    this.logEvent({ type: 'itemSell', defId: def.id, amount: refund })
    return { ok: true }
  }

  /** Экипированные предметы с их определениями */
  private ownedItems(): Array<{ def: ItemDef; rare: boolean }> {
    const out: Array<{ def: ItemDef; rare: boolean }> = []
    for (const o of this.items) {
      const def = ALL_ITEMS[o.id]
      if (def) out.push({ def, rare: o.rare })
    }
    return out
  }

  /** Множитель урона предметов для башни: allDamage + бонус по типам (слитой получает оба своих типа) */
  private itemDamageMult(def: TowerDefinition): number {
    let mult = 1
    const attacks: AttackType[] = def.merged ? def.attacks : [def.attack]
    for (const { def: item, rare } of this.ownedItems()) {
      const e = item.effect
      if (e.kind === 'allDamage') mult *= 1 + e.mult * rareK(rare)
      if (e.kind === 'attackDamage' && attacks.includes(e.attack)) mult *= 1 + e.mult * rareK(rare)
    }
    return mult
  }

  /** +mult к скорости атаки: интервал делится на 1+mult (амулет ярости; башни и аватар) */
  private itemSpeedMult(): number {
    let m = 1
    for (const { def: item, rare } of this.ownedItems()) {
      if (item.effect.kind === 'attackSpeed') m *= 1 + item.effect.mult * rareK(rare)
    }
    return m
  }

  private itemRangeMult(): number {
    let m = 1
    for (const { def: item, rare } of this.ownedItems()) {
      if (item.effect.kind === 'range') m *= 1 + item.effect.mult * rareK(rare)
    }
    return m
  }

  /** Шанс и множитель крита от предметов (кольцо охотника; башни и аватар) */
  private itemCrit(): { chance: number; mult: number } {
    for (const { def: item, rare } of this.ownedItems()) {
      if (item.effect.kind === 'crit') return { chance: item.effect.chance * rareK(rare), mult: item.effect.mult }
    }
    return { chance: 0, mult: 2 }
  }

  private itemBossMult(): number {
    let m = 1
    for (const { def: item, rare } of this.ownedItems()) {
      if (item.effect.kind === 'bossDamage') m *= 1 + item.effect.mult * rareK(rare)
    }
    return m
  }

  private itemAbilityCdMult(): number {
    for (const { def: item, rare } of this.ownedItems()) {
      if (item.effect.kind === 'abilityCd') return item.effect.mult // перстень один — множитель один
    }
    return 1
  }

  private itemAllDamageMult(): number {
    let m = 1
    for (const { def: item, rare } of this.ownedItems()) {
      if (item.effect.kind === 'allDamage') m *= 1 + item.effect.mult * rareK(rare)
    }
    return m
  }

  /** +mult эссенции со всех шахт (гномья кирка) */
  private itemEssenceMult(): number {
    let m = 1
    for (const { def: item, rare } of this.ownedItems()) {
      if (item.effect.kind === 'essenceBonus') m *= 1 + item.effect.mult * rareK(rare)
    }
    return m
  }

  /** +эссенции за каждую ауру рядом с шахтой (сердце рудника) */
  private itemEssencePerAura(): number {
    let n = 0
    for (const { def: item, rare } of this.ownedItems()) {
      if (item.effect.kind === 'essencePerAura') n += item.effect.amount * rareK(rare)
    }
    return n
  }

  /** Сколько «аурирующих» построек в радиусе слияния от точки (Бастион; поддержка — этап 4) */
  private auraCountNear(tw: Tower): number {
    let n = 0
    for (const o of this.towers) {
      if (o.id === tw.id) continue
      const od = ALL_DEFS[o.defId]
      if (od.aura && Math.hypot(o.x - tw.x, o.y - tw.y) <= MERGE_DIST) n++
    }
    return n
  }

  /** Множитель урона по броне с учётом предметов (доспех равновесия, расколотый щит) */
  armorMult(attack: AttackType, armor: ArmorType): number {
    let v = DAMAGE_MATRIX[attack][armor]
    for (const { def: item, rare } of this.ownedItems()) {
      const e = item.effect
      const k = rareK(rare)
      if (e.kind === 'universalArmorUp' && attack === 'universal' && armor !== 'universal') {
        v = 0.8 + (e.to - 0.8) * k
      }
      if (e.kind === 'weakArmorUp' && attack !== 'universal' && DAMAGE_MATRIX[attack][armor] === 0.7) {
        v = 0.7 + (e.to - 0.7) * k
      }
    }
    return v
  }

  // ─── Действия игрока ──────────────────────────────────────────────────
  towerById(id: number): Tower | undefined {
    return this.towers.find((t) => t.id === id)
  }

  /** Проверка места для постройки (без цены). null — можно. footprint — размер блока 1×1 или 2×2 */
  canPlace(x: number, y: number, footprint = 1, ignoreId?: number): string | null {
    return placementError(x, y, this.towers, this.avatar, footprint, ignoreId)
  }

  /** Проверка «карточка в магазине + хватает золота + блок свободен» — для подсветки вне руки */
  canBuild(x: number, y: number, defId: string): boolean {
    const def = ALL_DEFS[defId]
    return !!def && this.shop.includes(defId) && this.gold >= def.price && this.canPlace(x, y, defFootprint(def)) === null
  }

  /** Покупка башни из арсенала: золото списывается сразу, копия ложится в «руку»;
   *  карточка убирается из пула — повторно купить её можно только после ролла */
  buy(defId: string): ActionResult {
    const def = ALL_DEFS[defId]
    if (!def) return { ok: false, error: 'Нет такой башни' }
    if (this.phase === 'over' || this.phase === 'won') return { ok: false, error: 'Игра окончена' }
    // В режиме «весь арсенал» боевые башни требуют карточку в ролл-пуле как обычно,
    // а экономические (шахта/стан/бур) покупаются свободно: симулятор меряет
    // верхнюю оценку вклада экономики, а не иллюзию бесконечного боевого пула
    if (!this.shop.includes(defId) && !(this.fullArsenal && ECONOMY_TOWERS.some((e) => e.id === defId))) {
      return { ok: false, error: 'Этой башни нет в арсенале — сделайте ролл' }
    }
    if (this.gold < def.price) return { ok: false, error: 'Не хватает золота' }
    this.gold -= def.price
    this.refillGold()
    this.hand.push(defId)
    this.shop = this.shop.filter((id) => id !== defId) // карточка выбывает и может вернуться только роллом
    this.logEvent({ type: 'buy', defId, amount: def.price })
    return { ok: true }
  }

  /** Установка башни из руки на свободную клетку: золото уже заплачено */
  placeFromHand(idx: number, x: number, y: number): ActionResult {
    const defId = this.hand[idx]
    const def = ALL_DEFS[defId]
    if (!def) return { ok: false, error: 'Этой башни уже нет в руке' }
    const placeErr = this.canPlace(x, y, defFootprint(def))
    if (placeErr) return { ok: false, error: placeErr }
    this.hand.splice(idx, 1)
    const at = snapToCell(x, y) // башня всегда в центре клетки
    const tower: Tower = {
      id: this.uid++,
      x: at.x,
      y: at.y,
      defId,
      level: 1,
      invested: def.price,
      cooldown: 0,
      shotCount: 0,
      hammerCd: 0,
      rampMult: 1,
      focusUid: 0,
      focusStacks: 0,
      lastShotAt: -1e9,
      aim: -Math.PI / 2,
    }
    this.towers.push(tower)
    this.logEvent({ type: 'build', defId, towerId: tower.id, x: at.x, y: at.y, amount: def.price, text: 'из руки' })
    return { ok: true, towerId: tower.id }
  }

  /** Прокачка копией из руки: однотипная башня на поле получает +1 уровень (до 5) */
  levelFromHand(idx: number, towerId: number): ActionResult {
    const defId = this.hand[idx]
    const tw = this.towerById(towerId)
    if (!defId) return { ok: false, error: 'Этой башни уже нет в руке' }
    if (!tw) return { ok: false, error: 'Башни нет на поле' }
    const def = ALL_DEFS[defId]
    if (tw.defId !== defId) {
      return { ok: false, error: `Копия «${def.name}» качает только башню того же вида — слияние делает только поле` }
    }
    if (tw.level >= 5) return { ok: false, error: 'Максимальный уровень' }
    this.hand.splice(idx, 1)
    tw.level += 1
    tw.invested += def.price
    this.logEvent({ type: 'upgrade', defId: tw.defId, towerId: tw.id, level: tw.level, x: tw.x, y: tw.y, amount: def.price })
    return { ok: true }
  }

  sell(id: number): ActionResult {
    const tw = this.towerById(id)
    if (!tw) return { ok: false, error: 'Башни нет' }
    const refund = Math.floor(tw.invested * (this.avatarId === 'engineer' ? SELL_RATIO_ENGINEER : SELL_RATIO))
    this.gold += refund
    this.towers = this.towers.filter((t) => t.id !== id)
    this.logEvent({ type: 'sell', defId: tw.defId, towerId: tw.id, level: tw.level, x: tw.x, y: tw.y, amount: refund })
    this.addFloat(tw.x, tw.y - 24, `+${refund}`, '#e8c170')
    return { ok: true }
  }

  /** Перенос башни на другую клетку — один раз для каждой башни, бесплатно */
  moveTower(id: number, x: number, y: number): ActionResult {
    const tw = this.towerById(id)
    if (!tw) return { ok: false, error: 'Башни нет' }
    if (tw.moved) return { ok: false, error: 'Эту башню уже переносили' }
    const err = placementError(x, y, this.towers.filter((t) => t.id !== id), this.avatar, towerFootprint(tw.defId))
    if (err) return { ok: false, error: err }
    const at = snapToCell(x, y)
    tw.x = at.x
    tw.y = at.y
    tw.moved = true
    return { ok: true }
  }

  canMerge(a: number, b: number): MergeDef | null {
    const ta = this.towerById(a)
    const tb = this.towerById(b)
    if (!ta || !tb || a === b) return null
    if (ta.level < MERGE_MIN_LEVEL || tb.level < MERGE_MIN_LEVEL) return null
    const da = ALL_DEFS[ta.defId]
    const db = ALL_DEFS[tb.defId]
    if (da.merged || db.merged) return null
    if (Math.hypot(ta.x - tb.x, ta.y - tb.y) > MERGE_DIST) return null
    return findRecipe(ta.defId, tb.defId)
  }

  /** Почему две башни нельзя слить (null — можно). Причины — в порядке проверки, первая найденная */
  mergeError(a: number, b: number): string | null {
    const ta = this.towerById(a)
    const tb = this.towerById(b)
    if (!ta || !tb) return 'Башни нет'
    if (a === b) return 'Выберите другую башню'
    const da = ALL_DEFS[ta.defId]
    const db = ALL_DEFS[tb.defId]
    if (da.merged || db.merged) return 'Уникальные (слитые) башни больше не сливаются'
    if (ta.defId === tb.defId) return 'Сливаются только разные башни'
    if (!findRecipe(ta.defId, tb.defId)) {
      return `Нет рецепта «${da.name} + ${db.name}». ${da.name} сливается с: ${mergePartnersText(ta.defId)}`
    }
    if (ta.level < MERGE_MIN_LEVEL || tb.level < MERGE_MIN_LEVEL) {
      return `Обе башни должны быть ${MERGE_MIN_LEVEL}+ уровня (сейчас ${ta.level} и ${tb.level})`
    }
    const d = Math.round(Math.hypot(ta.x - tb.x, ta.y - tb.y))
    if (d > MERGE_DIST) return `Слишком далеко: ${d} px, нужно не больше ${MERGE_DIST}`
    return null
  }

  merge(a: number, b: number): ActionResult {
    const recipe = this.canMerge(a, b)
    if (!recipe) return { ok: false, error: this.mergeError(a, b) ?? 'Слияние невозможно' }
    const ta = this.towerById(a)!
    const tb = this.towerById(b)!
    const level = Math.min(ta.level, tb.level)
    const invested = ta.invested + tb.invested
    const aDef = ALL_DEFS[ta.defId]
    const bDef = ALL_DEFS[tb.defId]
    tb.defId = recipe.id
    tb.level = level
    tb.invested = invested
    tb.cooldown = 0
    tb.shotCount = 0
    tb.hammerCd = 0
    tb.rampMult = 1
    tb.focusUid = 0
    tb.focusStacks = 0
    this.towers = this.towers.filter((t) => t.id !== a)
    this.stats.merges++
    // Открытие слитой башни: карточка появляется в арсенале и не теряется при ролле
    if (!this.discovered.includes(recipe.id)) {
      this.discovered.push(recipe.id)
      this.shop.push(recipe.id)
    }
    this.logEvent({
      type: 'merge',
      defId: recipe.id,
      towerId: tb.id,
      level: tb.level,
      x: tb.x,
      y: tb.y,
      amount: invested,
      text: `${aDef.name} + ${bDef.name}`,
    })
    this.addFloat(tb.x, tb.y - 30, recipe.glyph + ' ' + recipe.name, '#f0a44a')
    this.effects.push({ x: tb.x, y: tb.y, r: 46, born: this.time, dur: 0.8, color: '#f0a44a', kind: 'blast' })
    return { ok: true }
  }

  mergeTargetsFor(id: number): number[] {
    const tw = this.towerById(id)
    if (!tw || tw.level < MERGE_MIN_LEVEL) return []
    return this.towers
      .filter((t) => t.id !== id && Math.hypot(t.x - tw.x, t.y - tw.y) <= MERGE_DIST)
      .map((t) => t.id)
      .filter((tid) => !!this.canMerge(id, tid))
  }

  /** Выбор аватара: в меню перед стартом и до начала первой волны */
  setAvatar(id: AvatarId): ActionResult {
    if (!AVATARS[id]) return { ok: false, error: 'Нет такого аватара' }
    if (!(this.phase === 'intro' || (this.phase === 'preview' && this.wave === 1))) return { ok: false, error: 'Аватара можно сменить только до первой волны' }
    this.avatarId = id
    this.avatar.cooldown = 0
    this.avatar.target = null
    return { ok: true }
  }

  moveAvatar(p: Vec) {
    this.avatar.target = { x: p.x, y: p.y }
  }

  useAbility(): ActionResult {
    if (this.avatar.cooldown > 0) return { ok: false, error: 'Способность перезаряжается' }
    const av = this.av
    const lvlMult = 1 + 0.1 * (this.avatar.level - 1) // GDD: каждый уровень аватара +10% силы способности
    if (av.id === 'voevoda') {
      const near = this.towers.filter((t) => Math.hypot(t.x - this.avatar.x, t.y - this.avatar.y) <= VOEVODA_RADIUS)
      if (near.length === 0) return { ok: false, error: 'Нет башен рядом' }
      for (const t of near) {
        t.hasteUntil = this.time + av.abilityDur
        t.hasteMult = 1 + 0.4 * lvlMult
      }
      this.avatar.cooldown = av.abilityCd * this.itemAbilityCdMult()
      this.effects.push({ x: this.avatar.x, y: this.avatar.y, r: VOEVODA_RADIUS, born: this.time, dur: 0.8, color: av.color, kind: 'blast' })
      return { ok: true }
    }
    if (av.id === 'engineer') {
      let nearest: Tower | null = null
      let bd = Infinity
      for (const t of this.towers) {
        const d = Math.hypot(t.x - this.avatar.x, t.y - this.avatar.y)
        if (d < bd) {
          bd = d
          nearest = t
        }
      }
      if (!nearest) return { ok: false, error: 'Нет башен' }
      nearest.hasteUntil = this.time + av.abilityDur
      nearest.hasteMult = 2
      this.avatar.cooldown = av.abilityCd * this.itemAbilityCdMult()
      this.effects.push({ x: nearest.x, y: nearest.y, r: 36, born: this.time, dur: 0.8, color: av.color, kind: 'blast' })
      return { ok: true }
    }
    if (av.id === 'archmage') {
      // метеор падает в самое плотное скопление: цель с наибольшим числом врагов рядом (при равенстве — дальше по тропе)
      const R = 70
      let pick: Creep | null = null
      let bn = 0
      for (const c of this.creeps) {
        const p = pointAtLength(c.dist, c.pathIdx)
        let n = 0
        for (const o of this.creeps) {
          const q = pointAtLength(o.dist)
          if (Math.hypot(p.x - q.x, p.y - q.y) <= R) n++
        }
        if (n > bn || (n === bn && pick && c.dist > pick.dist)) {
          bn = n
          pick = c
        }
      }
      if (!pick) return { ok: false, error: 'Нет цели' }
      const spot = pointAtLength(pick.dist, pick.pathIdx)
      const dmg = av.damage * 5 * lvlMult
      for (const c of [...this.creeps]) {
        const q = pointAtLength(c.dist, c.pathIdx)
        if (Math.hypot(spot.x - q.x, spot.y - q.y) <= R) this.applyHit(c, { damage: dmg, attacks: ['magic'], sourceDefId: 'avatar' })
      }
      this.avatar.cooldown = av.abilityCd * this.itemAbilityCdMult()
      this.effects.push({ x: spot.x, y: spot.y, r: R, born: this.time, dur: 0.6, color: av.color, kind: 'blast' })
      return { ok: true }
    }
    let best: Creep | null = null
    for (const c of this.creeps) if (!best || c.hp > best.hp) best = c
    if (!best) return { ok: false, error: 'Нет цели' }
    best.markedUntil = this.time + av.abilityDur
    best.markedBonus = markBonusForLevel(this.avatar.level)
    best.goldMult = 2
    this.avatar.cooldown = av.abilityCd * this.itemAbilityCdMult()
    const p = pointAtLength(best.dist, best.pathIdx)
    this.effects.push({ x: p.x, y: p.y, r: 30, born: this.time, dur: 0.7, color: '#e8c170', kind: 'mark' })
    return { ok: true }
  }

  /** Записать событие партии (журнал ограничен, старые события вытесняются) */
  private logEvent(ev: Omit<GameEvent, 't' | 'wave'>) {
    this.events.push({ t: Math.round(this.time * 1000) / 1000, wave: this.wave, ...ev })
    if (this.events.length > Game.MAX_EVENTS) this.events.splice(0, this.events.length - Game.MAX_EVENTS)
  }

  /** Очистить журнал (симулятор/тесты); на игру не влияет */
  clearEvents() {
    this.events = []
  }

  addFloat(x: number, y: number, text: string, color: string) {
    // «+3», «+5» от убийств пачкой не наслаиваются: числа рядом складываются в одно («+8»)
    const num = /^([+−])(\d+)(.*)$/.exec(text)
    for (const f of this.floats) {
      if (this.time - f.born > 0.45 || Math.hypot(f.x - x, f.y - y) > 48) continue
      const fn = /^([+−])(\d+)(.*)$/.exec(f.text)
      if (num && fn && f.color === color && fn[1] === num[1] && fn[3] === num[3]) {
        f.text = `${num[1]}${Number(fn[2]) + Number(num[2])}${num[3]}`
        f.born = this.time
        return
      }
    }
    // прочие подписи рядом сдвигаем выше, чтобы не легли друг на друга
    while (this.floats.some((f) => this.time - f.born < 0.6 && Math.abs(f.x - x) < 40 && Math.abs(f.y - y) < 13)) y -= 14
    this.floats.push({ x, y, text, color, born: this.time })
    if (this.floats.length > 40) this.floats.shift()
  }

  // ─── Обновление мира ──────────────────────────────────────────────────
  update(dtRaw: number) {
    const dt = Math.min(dtRaw, 0.05) * this.speed
    this.refillGold() // доходы от убийств и продаж в режиме чита тоже не копятся сверх нормы
    if (this.paused) return
    if (this.phase === 'intro' || this.phase === 'over' || this.phase === 'won') return
    this.time += dt

    if (this.phase === 'preview') {
      this.previewRemaining -= dt
      if (this.previewRemaining <= 0) this.startWave()
    }

    if (this.phase === 'wave') {
      this.spawnFromQueue()
      this.updateCreeps(dt)
      // поражение — не продолжаем волну и не начисляем бонус
      if (this.phase !== 'wave') return
      this.updateTowers(dt)
      this.updateProjectiles(dt)
      this.updateAvatar(dt)

      if (this.waveSpawned >= this.waveTotal && this.creeps.length === 0) {
        this.finishWave()
      }
    }

    this.effects = this.effects.filter((e) => this.time - e.born < e.dur)
    this.floats = this.floats.filter((f) => this.time - f.born < 1.1)
  }

  private spawnFromQueue() {
    const def = WAVES[this.wave - 1]
    while (this.spawnQueue.length && this.time >= this.waveStart + this.spawnQueue[0].t) {
      const o = this.spawnQueue.shift()!
      let hp: number
      let speed: number
      let size: number
      let gold: number
      let buildingDamage: number
      const hpDifficultyMult = this.creepHpMultForWave(def.n) * this.mapHpMultForWave(def.n) // лесенка карт (docs/meta.md)
      if (o.isBoss) {
        hp = hpForWave(def.n) * BOSS_HP_MULT * def.hpMult * HP_PLAYTEST_MULT * this.coopMult() * hpDifficultyMult
        speed = BOSS_SPEED * this.mapDef.creepSpeedMult
        size = 26
        gold = goldForKill(def.n) * BOSS_GOLD_MULT
        buildingDamage = BOSS_BUILDING_DAMAGE
        const bd = BOSSES[def.n]
        if (bd) {
          const p0 = pointAtLength(o.atDist ?? 0, o.pathIdx ?? 0)
          this.addFloat(p0.x, p0.y - 44, `⚠ ${bd.name}`, '#ff8a4a')
        }
      } else {
        const kd = CREEP_KINDS[o.kind]
        hp =
          hpForWave(def.n) *
          ARMOR_HP_MULT[o.armor] *
          (o.hpMult ?? def.hpMult) *
          kd.hpMult *
          HP_PLAYTEST_MULT *
          this.coopMult() *
          hpDifficultyMult
        // GDD: скорость +1% за волну (макс +25%) × особенность карты (Ледяной перевал ×1.1)
        speed = ARMOR_SPEED[o.armor] * kd.speedMult * waveSpeedMult(def.n) * this.mapDef.creepSpeedMult
        size = kd.size
        gold = goldForKill(def.n) * def.goldMult
        buildingDamage = LEAK_BUILDING_DAMAGE
      }
      // призванные боссом идут по его тропе; входящие делятся между тропами поровну (GDD)
      const pathIdx =
        o.atDist !== undefined ? o.pathIdx ?? 0 : this.secondExitOpen ? (this.spawnAlt ^= 1) : 0
      this.creeps.push({
        uid: this.uid++,
        kind: o.kind,
        armor: o.armor,
        hp,
        maxHp: hp,
        speed,
        dist: o.atDist ?? 0,
        pathIdx,
        size,
        isBoss: o.isBoss,
        gold,
        buildingDamage,
        burnDps: 0,
        burnUntil: 0,
        burnSource: '',
        stunnedUntil: 0,
        markedUntil: 0,
        markedBonus: 0,
        goldMult: 1,
        slowPct: 0,
        slowUntil: 0,
        vulnBonus: 0,
        vulnUntil: 0,
      })
      this.waveSpawned++
    }
  }

  /**
   * Фазы босса (GDD: смена брони по здоровью, призыв крипов у финального).
   * Переходы необратимы: считаем целевую фазу по доле HP и проходим пропущенные.
   */
  private updateBossPhase(c: Creep) {
    const def = WAVES[this.wave - 1]
    if (!def || def.kind !== 'boss' || c.hp <= 0) return
    const boss = BOSSES[def.n]
    if (!boss) return
    const frac = c.hp / c.maxHp
    let target = 0
    for (let i = 0; i < boss.phases.length; i++) {
      if (frac <= boss.phases[i].atHp) target = i + 1
    }
    while ((c.bossPhase ?? 0) < target) {
      c.bossPhase = (c.bossPhase ?? 0) + 1
      const ph = boss.phases[c.bossPhase - 1]
      c.armor = ph.armor
      c.speed = BOSS_SPEED * this.mapDef.creepSpeedMult * ph.speedMult
      const p = pointAtLength(c.dist, c.pathIdx)
      this.logEvent({ type: 'bossPhase', phase: c.bossPhase, armor: ph.armor, x: p.x, y: p.y, text: `${boss.name}: ${ph.name}` })
      this.addFloat(p.x, p.y - 36, `${boss.name}: ${ph.name}!`, '#ff8a4a')
      if (ph.summon) c.nextSummonAt = this.time + 1.2 // первый призыв почти сразу
    }
    // призыв крипов текущей фазы — появляются у босса на тропе
    const cur = boss.phases[(c.bossPhase ?? 0) - 1]
    if (cur?.summon && this.time >= (c.nextSummonAt ?? Infinity)) {
      c.nextSummonAt = this.time + cur.summon.every
      for (let i = 0; i < cur.summon.count; i++) {
        this.spawnQueue.push({
          t: this.time - this.waveStart,
          isBoss: false,
          armor: cur.summon.armor,
          kind: kindFor(cur.summon.armor, this.rng),
          atDist: Math.max(0, c.dist - 20 * (i + 1)),
          hpMult: cur.summon.hpMult,
          pathIdx: c.pathIdx,
        })
      }
      // призыв должен выйти сразу, а не ждать сопровождающих, стоящих в очереди раньше
      this.spawnQueue.sort((a, b) => a.t - b.t)
      const p = pointAtLength(c.dist, c.pathIdx)
      this.addFloat(p.x, p.y - 16, 'Призыв!', '#c58aff')
    }
    // Кошмар: вторая способность босса — дополнительный призыв вне фаз
    const extra = this.difficultyDef.bossExtraAbility ? boss.nightmare : undefined
    if (extra) {
      if (c.nightmareSummonAt === undefined) c.nightmareSummonAt = this.time + extra.firstDelay
      if (this.time >= c.nightmareSummonAt) {
        c.nightmareSummonAt = this.time + extra.every
        for (let i = 0; i < extra.count; i++) {
          this.spawnQueue.push({
            t: this.time - this.waveStart,
            isBoss: false,
            armor: extra.armor,
            kind: kindFor(extra.armor, this.rng),
            atDist: Math.max(0, c.dist - 24 * (i + 1)),
            hpMult: extra.hpMult,
            pathIdx: c.pathIdx,
          })
        }
        this.spawnQueue.sort((a, b) => a.t - b.t)
        const p = pointAtLength(c.dist, c.pathIdx)
        this.logEvent({ type: 'bossAbility', phase: c.bossPhase ?? 0, armor: extra.armor, x: p.x, y: p.y, text: `${boss.name}: ${extra.name}` })
        this.addFloat(p.x, p.y - 30, `${extra.name}!`, '#ff6b6b')
      }
    }
  }

  private updateCreeps(dt: number) {
    const next: Creep[] = []
    for (const c of this.creeps) {
      if (c.isBoss) this.updateBossPhase(c)
      // горение
      if (this.time < c.burnUntil && c.burnDps > 0) {
        this.damageCreep(c, c.burnDps * dt, 'burn', c.burnSource)
        if (c.hp <= 0) continue
      }
      if (this.time >= c.stunnedUntil) {
        c.dist += c.speed * this.slowFactor(c) * dt
      }
      const len = pathLength(c.pathIdx)
      if (c.dist >= len) {
        // прорвался — у каждой тропы свой выход, урон идёт по главному зданию
        this.buildingHp -= c.buildingDamage
        this.stats.leaked++
        const exit = pointAtLength(len - 30, c.pathIdx)
        this.logEvent({ type: 'leak', creepKind: c.kind, armor: c.armor, amount: c.buildingDamage, x: exit.x, y: exit.y })
        this.addFloat(exit.x, exit.y - 20, `−${c.buildingDamage} HP`, '#e05252')
        if (this.buildingHp <= 0) {
          this.buildingHp = 0
          this.phase = 'over'
          this.logEvent({ type: 'lose' })
          return
        }
        continue
      }
      next.push(c)
    }
    this.creeps = next
  }

  private damageCreep(c: Creep, amount: number, attacks: AttackType[] | 'burn', source?: string) {
    if (c.hp <= 0) return
    let dmg = amount
    if (attacks !== 'burn') {
      // гибридная атака: против каждой цели — лучший множитель из двух типов (предметы учтены)
      let mult = 0
      for (const a of attacks) mult = Math.max(mult, this.armorMult(a, c.armor))
      dmg = amount * mult
    }
    if (this.time < c.markedUntil) dmg *= 1 + c.markedBonus
    if (this.time < c.vulnUntil) dmg *= 1 + c.vulnBonus
    if (c.isBoss) dmg *= this.itemBossMult() // Кольцо палача
    const dealt = Math.min(dmg, Math.max(0, c.hp))
    if (dealt > 0) {
      this.stats.damageDealt += dealt
      // копилка урона по источнику (башня/аватар) — для таблички HUD
      if (source) this.stats.damageByTower[source] = (this.stats.damageByTower[source] ?? 0) + dealt
    }
    c.hp -= dmg
    if (c.hp <= 0) this.killCreep(c)
  }

  private killCreep(c: Creep) {
    if (this.creeps.indexOf(c) < 0) return
    const g = Math.round(c.gold * c.goldMult) + this.av.passiveBonus
    this.gold += g
    this.stats.goldEarned += g
    this.stats.kills++
    if (c.isBoss) this.stats.bossKills++
    const p = pointAtLength(c.dist, c.pathIdx)
    this.addFloat(p.x, p.y - 18, `+${g}`, '#e8c170')
    // опыт аватара за убийства рядом
    if (Math.hypot(p.x - this.avatar.x, p.y - this.avatar.y) <= this.av.xpRadius) {
      this.avatar.xp++
      while (
        this.avatar.level < this.av.maxLevel &&
        this.avatar.xp >= this.av.xpThresholds[this.avatar.level]
      ) {
        this.avatar.level++
        this.addFloat(this.avatar.x, this.avatar.y - 30, `Ур. ${this.avatar.level}`, '#7fd0a0')
      }
    }
    this.effects.push({ x: p.x, y: p.y, r: 0, born: this.time, dur: 1, color: '', kind: 'corpse', creep: c.kind, uid: c.uid })
    this.creeps = this.creeps.filter((x) => x !== c)
  }

  private creepsInRange(x: number, y: number, range: number): Creep[] {
    return this.creeps.filter((c) => {
      const p = pointAtLength(c.dist, c.pathIdx)
      return Math.hypot(p.x - x, p.y - y) <= range + c.size
    })
  }

  private readonly bossStunReady = new WeakMap<Creep, number>()

  private applyStun(c: Creep, duration: number): boolean {
    if (c.isBoss) {
      if (this.time < (this.bossStunReady.get(c) ?? 0)) return false
      // Bosses keep moving between hard-control effects, even with multiple attackers.
      duration = Math.min(duration, 0.6)
      this.bossStunReady.set(c, this.time + duration + 1.4)
    }
    c.stunnedUntil = Math.max(c.stunnedUntil, this.time + duration)
    return true
  }

  /** Периодическая способность 5 ур.: оглушить/заморозить всех подходящих в радиусе */
  private groupStun(
    tw: Tower, range: number, dur: number, cd: number, color: string,
    filter: (c: Creep) => boolean = () => true, slowAfter?: { pct: number; dur: number }
  ) {
    tw.hammerCd -= this.lastDt
    if (tw.hammerCd > 0) return
    const hit = this.creepsInRange(tw.x, tw.y, range).filter(filter)
    if (hit.length === 0) return
    for (const c of hit) {
      const stunned = this.applyStun(c, dur)
      if (stunned && slowAfter) this.applySlow(c, slowAfter.pct, c.stunnedUntil + slowAfter.dur - this.time)
    }
    tw.hammerCd = cd
    this.effects.push({ x: tw.x, y: tw.y, r: range, born: this.time, dur: 0.5, color, kind: 'stun' })
  }

  private lastDt = 0

  /** Метапрогрессия «Верстак» (docs/meta.md): бонусы деталей башен, колбэк от UI.
   *  Null — мета выключена (headless-симулятор, кооп fair play, SSR). */
  metaBonus: ((towerId: string) => { damage: number; cadence: number; range: number }) | null = null

  /** UI подключает/отключает бонусы коллекции: null — мета выключена (кооп fair play, SSR, симулятор) */
  setMetaBonus(cb: ((towerId: string) => { damage: number; cadence: number; range: number }) | null): void {
    this.metaBonus = cb
  }

  private towerMeta(defId: string): { damage: number; cadence: number; range: number } {
    return this.metaBonus?.(defId) ?? { damage: 1, cadence: 1, range: 1 }
  }

  private updateTowers(dt: number) {
    this.lastDt = dt
    for (const tw of this.towers) {
      const def = ALL_DEFS[tw.defId]
      if (def.income || def.essence) continue // экономические постройки не атакуют (доход — в finishWave)
      tw.cooldown -= dt
      const range = def.range * levelRangeMult(tw.level) * this.itemRangeMult() * this.towerMeta(def.id).range

      // Периодические способности 5 уровня
      if (tw.level >= 5) {
        if (def.id === 'mauler') this.groupStun(tw, range, 1.2, 8, '#d09a4e')
        if (def.id === 'time_guardian') this.groupStun(tw, range, 1.2, 8, '#c49ad0', undefined, def.stunSlow)
        if (def.id === 'frost') this.groupStun(tw, range, 1, 6, '#7cc4e0')
        if (def.id === 'chrono') this.groupStun(tw, range, 1, 8, '#b48ad8', (c) => c.isBoss)
      }

      if (tw.cooldown > 0) continue
      // цели: крипы в радиусе, первым — кто дальше прошёл свою тропу (доли пути при двух тропах)
      const progress = (c: Creep) => c.dist / pathLength(c.pathIdx)
      const inRange = this.creepsInRange(tw.x, tw.y, range).sort((a, b) => progress(b) - progress(a))
      if (inRange.length === 0) continue

      tw.cooldown = Math.max(MIN_INTERVAL, (def.interval * levelIntervalMult(tw.level) * this.towerMeta(def.id).cadence) / (tw.rampMult * this.itemSpeedMult() * (tw.hasteUntil && this.time < tw.hasteUntil ? (tw.hasteMult ?? 1) : 1)))
      tw.shotCount++
      tw.lastShotAt = this.time
      const tp = pointAtLength(inRange[0].dist, inRange[0].pathIdx)
      tw.aim = Math.atan2(tp.y - tw.y, tp.x - tw.x)
      if (def.ramp) tw.rampMult = Math.min(2.2, tw.rampMult + def.ramp * (tw.level >= 5 ? 2 : 1))
      this.fireTower(tw, def, inRange, range)
    }
  }

  /** Аура Бастиона: +урон башням рядом. Одинаковые ауры не складываются — берём сильнейшую */
  private auraMult(tw: Tower): number {
    let best = 0
    for (const o of this.towers) {
      if (o.id === tw.id) continue
      const od = ALL_DEFS[o.defId]
      if (!od.aura || Math.hypot(o.x - tw.x, o.y - tw.y) > MERGE_DIST) continue
      best = Math.max(best, od.aura * (o.level >= 5 ? 2 : 1))
    }
    return 1 + best
  }

  /** Пассивки аватаров: Кузьма +5% башням рядом, Фитиль +10% магическим башням */
  private avatarPassiveMult(tw: Tower, def: TowerDefinition): number {
    if (this.avatarId === 'voevoda' && Math.hypot(tw.x - this.avatar.x, tw.y - this.avatar.y) <= VOEVODA_RADIUS) return 1.05
    if (this.avatarId === 'archmage' && (def.merged ? def.attacks.includes('magic') : def.attack === 'magic')) return 1.1
    return 1
  }

  private fireTower(tw: Tower, def: TowerDefinition, inRange: Creep[], range: number) {
    const target = inRange[0]
    const spot = { x: tw.x, y: tw.y }
    const l5 = tw.level >= 5
    const attacks: AttackType[] = def.merged ? [...def.attacks] : [def.attack]
    let dmg = def.damage * levelDamageMult(tw.level) * this.auraMult(tw) * this.avatarPassiveMult(tw, def) * this.itemDamageMult(def)
    // редкость башни: лёгкий множитель ДПС (Латунная ×1 → Разломная ×1.36)
    if (def.rarity) dmg *= RARITY_DPS[def.rarity]
    // метапрогрессия «Верстак»: детали коллекции усиливают конкретную башню (docs/meta.md)
    dmg *= this.towerMeta(def.id).damage
    if (def.waveGrowth) dmg *= 1 + def.waveGrowth * (this.wave - 1)
    if (l5 && def.id === 'bastion') dmg *= 1.5

    let burn = def.burn ? { ...def.burn } : undefined
    let splash = def.splash
    let slow = def.slow
    let freeze = def.freeze
    let vuln = def.vuln
    let chain = def.chain
    let crit = !!def.critEvery && tw.shotCount % def.critEvery === 0
    let critMult = 3
    // Кольцо охотника: шанс крита от предмета (множитель своего, ×2)
    const itemCrit = this.itemCrit()
    if (!crit && itemCrit.chance > 0 && this.rng() < itemCrit.chance) {
      crit = true
      critMult = itemCrit.mult
    }

    // Способности 5 уровня, меняющие параметры выстрела
    if (l5) {
      if (def.id === 'crossbow' && tw.shotCount % 5 === 0) crit = true
      if (def.id === 'pyro') {
        // огонь перекидывается — подожжём ещё одного крипа рядом с целью
        const tp = pointAtLength(target.dist, target.pathIdx)
        const near = this.creeps.find(
          (c) => c !== target && Math.hypot(pointAtLength(c.dist, c.pathIdx).x - tp.x, pointAtLength(c.dist, c.pathIdx).y - tp.y) <= 60
        )
        if (near) this.applyBurn(near, burn, def.id)
      }
      if (def.id === 'flame_archer' && burn) burn = { dps: burn.dps * 2, dur: burn.dur }
      if (def.id === 'volcano' && splash) splash = splash * 1.3
      if (def.id === 'hunter') slow = { pct: 0.3, dur: 2 }
      if (def.id === 'lightning') chain = 7
      if (def.id === 'frost_hunter') freeze = 1
      if (def.id === 'steam_boiler') vuln = { bonus: 0.35, dur: 3 }
    }

    const base = {
      damage: dmg, attacks, burn, slow, freeze, vuln,
      stunChance: def.stunChance, stunSlow: def.stunSlow, sourceDefId: def.id,
    }

    // ── Мгновенные атаки (без снаряда) ──
    if (def.line) {
      // болт насквозь по линии; на 5 ур. — через всю карту
      const tp = pointAtLength(target.dist, target.pathIdx)
      const len = l5 ? 2000 : range
      const d = Math.hypot(tp.x - spot.x, tp.y - spot.y) || 1
      const end = { x: spot.x + ((tp.x - spot.x) / d) * len, y: spot.y + ((tp.y - spot.y) / d) * len }
      for (const c of [...this.creeps]) {
        const p = pointAtLength(c.dist, c.pathIdx)
        if (distToSegment(p, spot, end) <= LINE_WIDTH + c.size) this.applyHit(c, { ...base, heavyBonus: def.heavyBonus })
      }
      this.effects.push({ x: spot.x, y: spot.y, r: 0, born: this.time, dur: 0.25, color: def.color, kind: 'beam', points: [spot, end] })
      return
    }
    if (def.slam) {
      for (const c of inRange) {
        this.applyHit(c, base)
        if (l5 && c.hp > 0) this.applyStun(c, SLAM_STUN)
      }
      this.effects.push({ x: spot.x, y: spot.y, r: range, born: this.time, dur: 0.4, color: def.color, kind: 'blast' })
      return
    }
    if (def.projSpeed === 0) {
      // молния (цепь) или луч призмы — попадание сразу
      const targets = def.id === 'prism' && l5 ? inRange.slice(0, 5) : [target]
      let mult = 1
      if (def.focus) {
        tw.focusStacks = tw.focusUid === target.uid ? tw.focusStacks + 1 : 0
        tw.focusUid = target.uid
        mult = Math.min(l5 ? 3 : def.focus.max, 1 + def.focus.perHit * tw.focusStacks)
      }
      for (const c of targets) {
        const p = pointAtLength(c.dist, c.pathIdx)
        this.applyHit(c, { ...base, damage: dmg * mult })
        if (chain) this.chainFrom(c, chain, dmg, attacks, spot, def.color, def.id)
        else this.effects.push({ x: spot.x, y: spot.y, r: 0, born: this.time, dur: 0.15, color: def.color, kind: 'beam', points: [spot, p] })
      }
      return
    }

    // ── Снаряды ──
    let targets: Creep[] = [target]
    let dmgEach = dmg
    if (def.targets) targets = inRange.slice(0, def.targets)
    if (l5) {
      if (def.id === 'archer') targets = [target, inRange[1] ?? target] // двойной выстрел
      if (def.id === 'mortar') targets = inRange.slice(0, 3)
      if (def.id === 'storm_mortar') targets = inRange.slice(0, 2)
      if (def.id === 'mech_guard') {
        targets = [target, target, target] // пулемётная очередь
        dmgEach = dmg * 0.6
      }
      if (def.id === 'golem') {
        // удар по 3 целям в линию: цель и ближайшие к ней по тропе
        targets = [...this.creeps]
          .filter((c) => c.pathIdx === target.pathIdx && Math.abs(c.dist - target.dist) <= 80)
          .sort((a, b) => Math.abs(a.dist - target.dist) - Math.abs(b.dist - target.dist))
          .slice(0, 3)
      }
    }
    // крит Громового арбалета вызывает цепную молнию от цели
    const critChain = def.id === 'thunder_crossbow' && crit ? (l5 ? 7 : 3) : undefined

    for (const c of targets) {
      let d = dmgEach
      if (def.id === 'sentry' && l5 && c.isBoss) d *= 1.2
      if (crit) d *= critMult
      this.projectiles.push({
        uid: this.uid++,
        x: spot.x,
        y: spot.y,
        targetUid: c.uid,
        targetPos: pointAtLength(c.dist, c.pathIdx),
        ox: spot.x,
        oy: spot.y,
        speed: def.projSpeed,
        damage: d,
        attacks,
        splash,
        burn,
        slow,
        freeze,
        vuln,
        stunChance: def.stunChance,
        stunSlow: def.stunSlow,
        chain: splash ? chain : critChain,
        sourceDefId: def.id,
        sourceLevel: tw.level,
        color: def.color,
        kind: def.proj ?? 'arrow',
        crit,
      })
    }
  }

  /** Попадание по одному крипу: урон + все эффекты */
  private applyHit(
    c: Creep,
    h: {
      damage: number
      attacks: AttackType[]
      burn?: { dps: number; dur: number }
      slow?: { pct: number; dur: number }
      freeze?: number
      vuln?: { bonus: number; dur: number }
      stunChance?: number
      stunSlow?: { pct: number; dur: number }
      heavyBonus?: number
      sourceDefId: string
    }
  ) {
    const amount = h.heavyBonus && c.armor === 'heavy' ? h.damage * h.heavyBonus : h.damage
    this.damageCreep(c, amount, h.attacks, h.sourceDefId)
    if (c.hp <= 0) return
    if (h.burn) this.applyBurn(c, h.burn, h.sourceDefId)
    if (h.slow) this.applySlow(c, h.slow.pct, h.slow.dur)
    if (h.vuln && (this.time >= c.vulnUntil || h.vuln.bonus >= c.vulnBonus)) {
      c.vulnBonus = h.vuln.bonus
      c.vulnUntil = this.time + h.vuln.dur
    }
    if (h.freeze) this.applyStun(c, h.freeze)
    if (h.stunChance && this.rng() < h.stunChance && this.applyStun(c, 1)) {
      if (h.stunSlow) this.applySlow(c, h.stunSlow.pct, c.stunnedUntil + h.stunSlow.dur - this.time)
    }
  }

  private applySlow(c: Creep, pct: number, dur: number) {
    if (this.time >= c.slowUntil || pct >= c.slowPct) c.slowPct = pct
    c.slowUntil = Math.max(c.slowUntil, this.time + dur)
  }

  private slowFactor(c: Creep): number {
    return this.time < c.slowUntil ? 1 - c.slowPct : 1
  }

  /** Цепная молния: от крипа `from` прыгает к ближайшим ещё не задетым */
  private chainFrom(from: Creep, jumps: number, dmg: number, attacks: AttackType[], start: Vec, color: string, source?: string) {
    const hit = new Set([from.uid])
    const points: Vec[] = [start, pointAtLength(from.dist, from.pathIdx)]
    let cur = points[1]
    let d = dmg
    for (let i = 0; i < jumps; i++) {
      let next: Creep | null = null
      let best = CHAIN_RANGE
      for (const c of this.creeps) {
        if (hit.has(c.uid)) continue
        const p = pointAtLength(c.dist, c.pathIdx)
        const dd = Math.hypot(p.x - cur.x, p.y - cur.y)
        if (dd <= best) {
          best = dd
          next = c
        }
      }
      if (!next) break
      d *= CHAIN_FALLOFF
      hit.add(next.uid)
      cur = pointAtLength(next.dist, next.pathIdx)
      points.push(cur)
      this.damageCreep(next, d, attacks, source)
    }
    this.effects.push({ x: start.x, y: start.y, r: 0, born: this.time, dur: 0.25, color, kind: 'chain', points })
  }

  private applyBurn(c: Creep, burn: { dps: number; dur: number } | undefined, sourceDefId: string) {
    if (!burn) return
    if (this.time >= c.burnUntil || burn.dps > c.burnDps) {
      c.burnDps = burn.dps
      c.burnSource = sourceDefId
    }
    c.burnUntil = Math.max(c.burnUntil, this.time + burn.dur)
  }

  private updateProjectiles(dt: number) {
    const next: Projectile[] = []
    for (const pr of this.projectiles) {
      const target = this.creeps.find((c) => c.uid === pr.targetUid)
      if (target) pr.targetPos = pointAtLength(target.dist, target.pathIdx)
      const tp = pr.targetPos
      if (!tp) continue // цель исчезла и точки нет
      const dx = tp.x - pr.x
      const dy = tp.y - pr.y
      const d = Math.hypot(dx, dy)
      const step = pr.speed * dt
      if (d <= step) {
        // попадание
        pr.x = tp.x
        pr.y = tp.y
        const hit = { ...pr }
        if (pr.splash) {
          const r = pr.splash
          for (const c of [...this.creeps]) {
            const p = pointAtLength(c.dist, c.pathIdx)
            if (Math.hypot(p.x - pr.x, p.y - pr.y) <= r + c.size) this.applyHit(c, hit)
          }
          this.effects.push({ x: pr.x, y: pr.y, r: r, born: this.time, dur: 0.35, color: pr.color, kind: 'blast' })
          // Грозовая мортира: молния от взрыва по N ближайшим
          if (pr.chain) {
            const near = [...this.creeps]
              .map((c) => ({ c, p: pointAtLength(c.dist, c.pathIdx) }))
              .map((o) => ({ ...o, d: Math.hypot(o.p.x - pr.x, o.p.y - pr.y) }))
              .filter((o) => o.d <= CHAIN_RANGE * 1.6)
              .sort((a, b) => a.d - b.d)
              .slice(0, pr.chain)
            for (const o of near) {
              this.damageCreep(o.c, pr.damage * 0.5, pr.attacks, pr.sourceDefId)
              this.effects.push({ x: pr.x, y: pr.y, r: 0, born: this.time, dur: 0.25, color: '#c9b8ff', kind: 'chain', points: [{ x: pr.x, y: pr.y }, o.p] })
            }
          }
        } else if (target) {
          this.applyHit(target, hit)
          if (pr.chain) this.chainFrom(target, pr.chain, pr.damage, pr.attacks, { x: pr.x, y: pr.y }, '#c9b8ff', pr.sourceDefId)
        }
        if (pr.kind === 'rock' && pr.sourceDefId === 'catapult' && pr.sourceLevel >= 5) {
          for (const c of [...this.creeps]) {
            const p = pointAtLength(c.dist, c.pathIdx)
            if (c !== target && Math.hypot(p.x - pr.x, p.y - pr.y) <= 80) {
              this.damageCreep(c, pr.damage * 0.4, ['crush'], 'catapult')
            }
          }
          this.effects.push({ x: pr.x, y: pr.y, r: 80, born: this.time, dur: 0.3, color: '#c2874f', kind: 'blast' })
        }
        if (pr.crit) this.addFloat(pr.x, pr.y - 26, 'КРИТ!', '#ffdf6b')
        continue
      }
      pr.x += (dx / d) * step
      pr.y += (dy / d) * step
      next.push(pr)
    }
    this.projectiles = next
  }

  private updateAvatar(dt: number) {
    const av = this.avatar
    av.cooldown = Math.max(0, av.cooldown - dt)
    av.attackCd -= dt
    if (av.target) {
      const dx = av.target.x - av.x
      const dy = av.target.y - av.y
      const d = Math.hypot(dx, dy)
      if (d < 4) {
        av.target = null
      } else {
        av.x += (dx / d) * this.av.speed * dt
        av.y += (dy / d) * this.av.speed * dt
      }
    }
    av.x = Math.max(14, Math.min(MAP_W - 14, av.x))
    av.y = Math.max(14, Math.min(MAP_H - 14, av.y))

    if (av.attackCd <= 0) {
      let target: Creep | null = null
      let bestDist = Infinity
      const avRange = this.av.range * this.itemRangeMult()
      for (const c of this.creeps) {
        const p = pointAtLength(c.dist, c.pathIdx)
        const d = Math.hypot(p.x - av.x, p.y - av.y)
        if (d <= avRange && d < bestDist) {
          bestDist = d
          target = c
        }
      }
      if (target) {
        av.attackCd = this.av.interval / this.itemSpeedMult()
        const ic = this.itemCrit()
        const crit = ic.chance > 0 && this.rng() < ic.chance
        this.projectiles.push({
          uid: this.uid++,
          x: av.x,
          y: av.y,
          targetUid: target.uid,
          targetPos: pointAtLength(target.dist, target.pathIdx),
          ox: av.x,
          oy: av.y,
          speed: 480,
          damage: this.av.damage * this.itemAllDamageMult() * (crit ? ic.mult : 1),
          attacks: ['universal'],
          color: '#e8c170',
          kind: 'arrow',
          crit,
          fromAvatar: true,
          sourceDefId: 'avatar',
          sourceLevel: 1,
        })
      }
    }
  }

  private finishWave() {
    const def = WAVES[this.wave - 1]
    const bonus = waveBonus(def.n) * def.bonusMult
    this.gold += bonus
    this.stats.goldEarned += bonus
    this.addFloat(MAP_W / 2, 60, `Волна ${def.n} пройдена! +${bonus} золота`, '#e8c170')
    this.logEvent({ type: 'waveEnd', amount: bonus, text: `волна ${def.n}` })
    // разгон Автоматического арсенала действует только до конца волны
    for (const tw of this.towers) tw.rampMult = 1
    // Экономические постройки (этап 3): доход за пройденную волну, растёт с уровнем,
    // на 5 ур. — ×2. Платят в конце волны, стоя на поле: стан — золото, шахта — эссенция.
    for (const tw of this.towers) {
      const def = ALL_DEFS[tw.defId]
      const l5mult = tw.level >= 5 ? 2 : 1
      if (def.income) {
        const amount = def.income * tw.level * l5mult
        this.gold += amount
        this.stats.goldEarned += amount
        this.addFloat(tw.x, tw.y - 26, `+${amount}`, '#e8c170')
        this.logEvent({ type: 'income', defId: tw.defId, towerId: tw.id, level: tw.level, amount })
      }
      if (def.essence) {
        // Гномья кирка: +20% с шахт; Сердце рудника: +эссенция за ауру рядом (Бастион, поддержка — этап 4)
        // incomeByLevel задаёт точную кривую (Глубинный бур 10→45), иначе «уровень × базу, на 5 ур. ×2»
        const raw = def.incomeByLevel?.[tw.level - 1] ?? def.essence * tw.level * l5mult
        let amount = raw
        amount = Math.round(amount * this.itemEssenceMult() + this.itemEssencePerAura() * this.auraCountNear(tw))
        this.essence += amount
        this.addFloat(tw.x, tw.y - 40, `+${amount} 💠`, '#a6f095')
        this.logEvent({ type: 'income', defId: tw.defId, towerId: tw.id, level: tw.level, amount, text: 'essence' })
      }
    }
    this.wave++
    // второй выход (GDD): пауза перед волной открытия — тропа подсвечивается и строить на ней нельзя
    setSecondPathActive(this.secondExitOpen)
    if (this.wave > this.totalWaves) {
      this.phase = 'won'
      this.logEvent({ type: 'win' })
    } else {
      this.phase = 'preview'
      this.previewRemaining = PREVIEW_TIME
      this.repairBuysLeft = REPAIR_MAX_BUYS_PER_WAVE // квота ремонта обновляется в каждом превью
    }
  }

  // ─── Снимок для UI ────────────────────────────────────────────────────
  getUiState(): UiState {
    const def = WAVES[Math.min(this.wave, TOTAL_WAVES) - 1]
    const diff = this.difficultyDef
    const armors = armorsForWave(def, diff.mixedWavesFrom)
    const armorForecast: UiState['armorForecast'] = []
    for (let i = 0; i < diff.armorForecastWaves; i++) {
      const n = this.wave + i
      if (n > this.totalWaves) break
      const wd = WAVES[n - 1]
      armorForecast.push({ wave: n, armors: armorsForWave(wd, diff.mixedWavesFrom), kind: wd.kind })
    }
    const lvl = this.avatar.level
    return {
      phase: this.phase,
      gold: Math.floor(this.gold),
      essence: Math.floor(this.essence),
      items: this.items.map((o) => ({ ...o })),
      itemShop: this.itemShop.map((o) => ({ ...o })),
      buildingHp: Math.max(0, this.buildingHp),
      buildingMaxHp: this.buildingMaxHp,
      repairBuysLeft: this.repairBuysLeft,
      difficulty: this.difficulty,
      difficultyName: diff.name,
      wave: this.wave,
      totalWaves: this.totalWaves,
      coop: this.coop,
      previewRemaining: Math.max(0, this.previewRemaining),
      waveSpawned: this.waveSpawned,
      waveTotal: this.waveTotal,
      creepsAlive: this.creeps.length,
      speed: this.speed,
      paused: this.paused,
      infiniteGold: this.infiniteGold,
      shop: [...this.shop],
      hand: [...this.hand],
      rollCost: ROLL_COST,
      time: this.time,
      stats: { ...this.stats, damageByTower: { ...this.stats.damageByTower } },
      avatar: {
        level: lvl,
        xp: this.avatar.xp,
        xpNext: lvl < this.av.maxLevel ? this.av.xpThresholds[lvl] : null,
        cooldown: this.avatar.cooldown,
        id: this.avatarId,
      },
      nextWaveArmor: armors[0],
      nextWaveArmors: armors,
      armorForecast,
      nextWaveIsBoss: def.kind === 'boss',
      nextWaveBossName: def.kind === 'boss' ? (BOSSES[def.n]?.name ?? null) : null,
      nextWaveIsMoney: def.kind === 'money',
      nextWaveCount: def.kind === 'boss' ? 1 + BOSS_ESCORTS : def.count,
      mapName: this.mapDef.name,
      mapFeature: this.mapDef.feature,
      secondExitWave: this.secondExitWave,
    }
  }

  currentLevelMult(level: number) {
    return LEVEL_MULT[level - 1]
  }

  // ─── Мультиплеер (host-авторитарная модель) ──────────────────────────

  /** Подключён ли второй игрок (влияет на HP волн ×1.85) */
  coop = false

  private coopMult(): number {
    return this.coop ? COOP_HP_MULT : 1
  }

  setCoop(on: boolean) {
    this.coop = on
  }

  /** Полный снимок мира для гостя (JSON-совместимый) */
  serialize(): Snap {
    const def = WAVES[Math.min(this.wave, TOTAL_WAVES) - 1]
    const armors = armorsForWave(def, this.difficultyDef.mixedWavesFrom)
    return {
      seq: this.snapSeq++,
      phase: this.phase,
      wave: this.wave,
      gold: Math.floor(this.gold),
      essence: Math.floor(this.essence),
      items: this.items.map((o) => ({ ...o })),
      itemShop: this.itemShop.map((o) => ({ ...o })),
      buildingHp: Math.max(0, this.buildingHp),
      buildingMaxHp: this.buildingMaxHp,
      repairBuysLeft: this.repairBuysLeft,
      difficulty: this.difficulty,
      speed: this.speed,
      paused: this.paused,
      infiniteGold: this.infiniteGold,
      shop: [...this.shop],
      hand: [...this.hand],
      discovered: [...this.discovered],
      mapSeed: this.mapSeed,
      time: this.time,
      previewRemaining: Math.max(0, this.previewRemaining),
      waveSpawned: this.waveSpawned,
      waveTotal: this.waveTotal,
      coop: this.coop,
      stats: { ...this.stats, damageByTower: { ...this.stats.damageByTower } },
      avatarId: this.avatarId,
      avatar: {
        x: this.avatar.x, y: this.avatar.y, target: this.avatar.target,
        level: this.avatar.level, xp: this.avatar.xp,
        cooldown: this.avatar.cooldown, attackCd: this.avatar.attackCd,
      },
      towers: this.towers.map((t) => ({
        id: t.id, x: t.x, y: t.y, defId: t.defId, level: t.level,
        invested: t.invested, cooldown: t.cooldown,
        shotCount: t.shotCount, hammerCd: t.hammerCd,
        rampMult: t.rampMult, focusUid: t.focusUid, focusStacks: t.focusStacks,
        lastShotAt: t.lastShotAt, aim: t.aim, hasteUntil: t.hasteUntil, hasteMult: t.hasteMult, moved: t.moved,
      })),
      creeps: this.creeps.map((c) => ({
        uid: c.uid, kind: c.kind, armor: c.armor, hp: c.hp, maxHp: c.maxHp, speed: c.speed,
        dist: c.dist, pathIdx: c.pathIdx, size: c.size, isBoss: c.isBoss,
        burnDps: c.burnDps, burnUntil: c.burnUntil,
        stunnedUntil: c.stunnedUntil, markedUntil: c.markedUntil, markedBonus: c.markedBonus,
        slowPct: c.slowPct, slowUntil: c.slowUntil, vulnBonus: c.vulnBonus, vulnUntil: c.vulnUntil,
        bossPhase: c.bossPhase, nextSummonAt: c.nextSummonAt, nightmareSummonAt: c.nightmareSummonAt,
      })),
      projectiles: this.projectiles.map((p) => ({ ...p })),
      effects: this.effects.map((e) => ({ ...e })),
      floats: this.floats.map((f) => ({ ...f })),
      nextWaveArmor: armors[0],
      nextWaveArmors: armors,
      lastReject: this.lastReject,
    }
  }

  private snapSeq = 0
  private lastReject: string | undefined

  /**
   * Загрузка снапшота на стороне гостя. Полностью перезаписывает
   * публичное состояние — гость не симулирует, только рендерит.
   */
  applySnap(s: Snap) {
    this.phase = s.phase
    this.wave = s.wave
    this.gold = s.gold
    this.essence = s.essence ?? 0
    this.items = (s.items ?? []).map((o) => ({ ...o }))
    this.itemShop = (s.itemShop ?? []).map((o) => ({ ...o }))
    this.buildingHp = s.buildingHp
    this.buildingMaxHp = s.buildingMaxHp
    this.repairBuysLeft = s.repairBuysLeft ?? 0
    this.difficulty = s.difficulty ?? DEFAULT_DIFFICULTY
    this.speed = s.speed
    this.paused = s.paused
    this.infiniteGold = s.infiniteGold
    this.shop = [...s.shop]
    this.hand = [...(s.hand ?? [])]
    this.discovered = [...(s.discovered ?? [])]
    // карта гостя — та же, что у хоста: генерируем по его зерну
    if (s.mapSeed !== this.mapSeed) this.loadMap(generateMap(s.mapSeed))
    else setSecondPathActive(this.secondExitOpen) // волна могла открыть второй выход
    this.time = s.time
    this.previewRemaining = s.previewRemaining
    this.waveSpawned = s.waveSpawned
    this.waveTotal = s.waveTotal
    this.coop = s.coop
    this.stats = { ...s.stats }
    this.avatarId = s.avatarId ?? 'hunter'
    this.avatar = { ...s.avatar }
    this.towers = s.towers.map((t) => ({ ...t }))
    this.creeps = s.creeps.map((c) => ({
      uid: c.uid, kind: c.kind, armor: c.armor, hp: c.hp, maxHp: c.maxHp, speed: c.speed,
      dist: c.dist, pathIdx: c.pathIdx ?? 0, size: c.size, isBoss: c.isBoss,
      gold: 0, buildingDamage: LEAK_BUILDING_DAMAGE, burnSource: '',
      burnDps: c.burnDps, burnUntil: c.burnUntil,
      stunnedUntil: c.stunnedUntil, markedUntil: c.markedUntil, markedBonus: c.markedBonus,
      goldMult: 1,
      slowPct: c.slowPct, slowUntil: c.slowUntil, vulnBonus: c.vulnBonus, vulnUntil: c.vulnUntil,
      bossPhase: c.bossPhase, nextSummonAt: c.nextSummonAt, nightmareSummonAt: c.nightmareSummonAt,
    }))
    this.projectiles = s.projectiles.map((p) => ({ ...p }))
    this.effects = s.effects.map((e) => ({ ...e }))
    this.floats = s.floats.map((f) => ({ ...f }))
    if (s.lastReject) {
      this.addFloat(pointAtLength(pathLength() - 120).x, 60, s.lastReject, '#e05252')
      this.lastReject = undefined
    }
  }

  /**
   * Лёгкий тик гостя между снапшотами: только визуальная интерполяция
   * (движение крипов/снарядов/аватара), без урона, спавна и смертей —
   * следующая порция applySnap() всё исправит.
   */
  guestTick(dtRaw: number) {
    const dt = Math.min(dtRaw, 0.05) * this.speed
    if (this.paused) return
    if (this.phase === 'intro' || this.phase === 'over' || this.phase === 'won') return
    this.time += dt
    if (this.phase === 'preview') this.previewRemaining = Math.max(0, this.previewRemaining - dt)
    for (const c of this.creeps) {
      if (this.time >= c.stunnedUntil) c.dist += c.speed * this.slowFactor(c) * dt
    }
    for (const pr of this.projectiles) {
      const tp = pr.targetPos
      if (!tp) continue
      const dx = tp.x - pr.x
      const dy = tp.y - pr.y
      const d = Math.hypot(dx, dy)
      if (d <= pr.speed * dt) {
        pr.x = tp.x
        pr.y = tp.y
      } else {
        pr.x += (dx / d) * pr.speed * dt
        pr.y += (dy / d) * pr.speed * dt
      }
    }
    const av = this.avatar
    if (av.target) {
      const dx = av.target.x - av.x
      const dy = av.target.y - av.y
      const d = Math.hypot(dx, dy)
      if (d <= this.av.speed * dt) {
        av.x = av.target.x
        av.y = av.target.y
      } else {
        av.x += (dx / d) * this.av.speed * dt
        av.y += (dy / d) * this.av.speed * dt
      }
    }
  }

  /** Применение команды гостя на хосте. Возвращает ошибку для релея */
  applyGuestCmd(cmd: GuestCmd): string | null {
    let res: ActionResult
    switch (cmd.t) {
      case 'buy':
        res = this.buy(cmd.defId)
        break
      case 'placeHand':
        res = this.placeFromHand(cmd.idx, cmd.x, cmd.y)
        break
      case 'levelHand':
        res = this.levelFromHand(cmd.idx, cmd.id)
        break
      case 'sell':
        res = this.sell(cmd.id)
        break
      case 'move':
        res = this.moveTower(cmd.id, cmd.x, cmd.y)
        break
      case 'merge':
        res = this.merge(cmd.a, cmd.b)
        break
      case 'startWave':
        if (this.phase === 'preview') this.startWave()
        return null
      case 'repair':
        res = this.repairBuilding()
        break
      case 'setSpeed':
        this.speed = cmd.speed
        return null
      case 'setPaused':
        this.paused = cmd.paused
        return null
      case 'setInfiniteGold':
        this.setInfiniteGold(cmd.on)
        return null
      case 'roll':
        res = this.roll()
        break
      case 'itemBuy':
        res = this.buyItem(cmd.idx)
        break
      case 'itemSell':
        res = this.sellItem(cmd.idx)
        break
      case 'itemRoll':
        res = this.rollItems()
        break
      default:
        return 'Неизвестная команда'
    }
    if (!res.ok && res.error) {
      this.lastReject = res.error
      return res.error
    }
    return null
  }
}
