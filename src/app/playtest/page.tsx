'use client'

import { useState } from 'react'
import GameShell from '@/components/td/GameShell'
import { type FusionPlaytest } from '@/game/fusion-playtest'

export default function PlaytestPage() {
  const [mode, setMode] = useState<FusionPlaytest | null>(null)
  if (mode) return <GameShell key={mode} playtest={mode} />
  const button = 'rounded border border-amber-400/50 px-5 py-3 text-left hover:bg-amber-400/15'
  return (
    <main className="min-h-screen bg-slate-950 p-8 text-slate-100">
      <section className="mx-auto max-w-xl space-y-4">
        <p className="text-sm text-amber-300">Локальный плейтест · Ветеран · волны 8–10</p>
        <h1 className="text-3xl font-bold">Пограничный тракт: два варианта обороны</h1>
        <p>Один маршрут, Сорока, одинаковые волны и три башни поддержки. Меняется только пара у первого поворота.</p>
        <p>Для чистого сравнения не двигай героя и не меняй башни. Сравни здоровье лагеря, пропуски, урон пары и время 10-й волны. Прогресс кампании не меняется.</p>
        <div className="grid gap-3">
          <button className={button} onClick={() => setMode('split')}>А · Две позиции: Морозный конденсатор и Жаровня</button>
          <button className={button} onClick={() => setMode('fusion')}>Б · Слияние: Паровой котёл</button>
        </div>
        <a className="inline-block text-amber-300 underline" href="/">Вернуться в кампанию</a>
      </section>
    </main>
  )
}
