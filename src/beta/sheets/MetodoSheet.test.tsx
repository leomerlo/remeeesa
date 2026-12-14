import { fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  closingDayFor,
  createCard,
  createCardPurchase,
  listCards,
  setCardClosingDay,
} from '@/lib/cards'
import type { Card as PaymentMethod } from '@/lib/cards'
import { resumenIdFor } from '@/lib/cards/cuotas'
import { listCategories } from '@/lib/expenses'
import type { Household } from '@/lib/households'
import { createMemoryHouseholdsDb } from '@/test/memoryHouseholdsDb'
import { renderWithProviders } from '@/test/renderWithProviders'
import { MetodoSheet } from './MetodoSheet'
import type { BetaSession } from '../data'

const FLOR = 'flor'
const TODAY = new Date(2026, 10, 27, 12)
const DECEMBER = new Date(2026, 11, 1)
const JANUARY = new Date(2027, 0, 1)

beforeEach(() => {
  vi.setSystemTime(TODAY)
})

async function house(): Promise<{
  readonly session: BetaSession
  readonly household: Household
  readonly visa: PaymentMethod
  readonly buy: (day: number, name: string, total: number) => Promise<void>
}> {
  const db = createMemoryHouseholdsDb().asUser(FLOR)
  const { household } = await db.createHouseholdAndMembership({
    userId: FLOR,
    name: 'Casa Merlo',
    monthlyBudget: 500_000,
    displayName: 'Flor',
  })
  const visa = await createCard({
    db,
    householdId: household.id,
    name: 'Visa',
    kind: 'credito',
    currency: 'ARS',
  })
  const categories = await listCategories({ db, householdId: household.id })
  const category = categories[0]
  if (category === undefined) throw new Error('expected a seeded category')
  const buy = async (day: number, name: string, total: number) => {
    await createCardPurchase({
      db,
      householdId: household.id,
      cardId: visa.id,
      categoryId: category.id,
      memberId: FLOR,
      authorDisplayName: 'Flor',
      name,
      total,
      cuotas: 1,
      purchaseDate: new Date(2026, 10, day, 12),
      comments: '',
    })
  }
  return {
    household,
    visa,
    buy,
    session: {
      userId: FLOR,
      householdId: household.id,
      displayName: 'Flor',
      db,
      adopt: vi.fn(),
      rename: vi.fn(),
    },
  }
}

function open(
  it_: Awaited<ReturnType<typeof house>>,
  method: PaymentMethod,
  onClose = vi.fn(),
): void {
  renderWithProviders(
    <MetodoSheet
      open
      onClose={onClose}
      session={it_.session}
      method={method}
      existing={[method]}
    />,
  )
}

async function totalOf(
  it_: Awaited<ReturnType<typeof house>>,
  monthStart: Date,
): Promise<number | null> {
  const resumen = await it_.session.db.getPendiente({
    householdId: it_.household.id,
    pendienteId: resumenIdFor(it_.visa.id, monthStart),
  })
  return resumen?.estimatedAmount ?? null
}

describe('telling a credit card what day it closes', () => {
  // November has 30 days, so the list runs 1..30 with no "El" in front --
  // "que no diga El x, que diga solo el número". The month it offers them
  // for is this one until another is picked.
  it('offers every day the month has, as bare numbers', async () => {
    const it_ = await house()
    open(it_, it_.visa)

    const field = await screen.findByLabelText('Qué día cerró el resumen')
    const labels = [...field.querySelectorAll('option')].map(
      (option) => option.textContent,
    )
    expect(labels[0]).toBe('Todavía no sé')
    expect(labels[1]).toBe('1')
    expect(labels.at(-1)).toBe('30')
    expect(labels).not.toContain('El 13')
  })

  it('is asked for on a credit card and nowhere else', async () => {
    const it_ = await house()
    open(it_, it_.visa)
    expect(
      await screen.findByLabelText('Qué día cerró el resumen'),
    ).toBeInTheDocument()

    fireEvent.click(screen.getByText('Efectivo'))
    await waitFor(() => {
      expect(screen.queryByLabelText('Qué día cerró el resumen')).toBeNull()
    })
  })

  it('moves what was bought on or after it, and says how many', async () => {
    const it_ = await house()
    await it_.buy(25, 'Antes', 1000)
    await it_.buy(26, 'El día', 2000)
    await it_.buy(27, 'Después', 3000)
    expect(await totalOf(it_, DECEMBER)).toBe(6000)

    open(it_, it_.visa)
    fireEvent.change(await screen.findByLabelText('Qué día cerró el resumen'), {
      target: { value: '26' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(
      await screen.findByText(/Se movieron 2 consumos al resumen siguiente/),
    ).toBeInTheDocument()
    expect(await totalOf(it_, DECEMBER)).toBe(1000)
    expect(await totalOf(it_, JANUARY)).toBe(5000)
  })

  it('stays open after moving something, so nobody misses it', async () => {
    const it_ = await house()
    await it_.buy(27, 'Después', 3000)
    const onClose = vi.fn()

    open(it_, it_.visa, onClose)
    fireEvent.change(await screen.findByLabelText('Qué día cerró el resumen'), {
      target: { value: '26' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))

    await screen.findByText(/Se movió 1 consumo/)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('closes as usual when the day moved nothing', async () => {
    const it_ = await house()
    await it_.buy(5, 'Temprano', 1000)
    const onClose = vi.fn()

    open(it_, it_.visa, onClose)
    fireEvent.change(await screen.findByLabelText('Qué día cerró el resumen'), {
      target: { value: '26' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => {
      expect(onClose).toHaveBeenCalled()
    })
    const cards = await listCards({
      db: it_.session.db,
      householdId: it_.household.id,
    })
    expect(closingDayFor(cards[0]?.closings ?? {}, '2026-11')).toBe(26)
  })

  // The card that set all this off closed the 27th in August, the 29th in
  // October and the 26th in November, and a household only ever sees that
  // once the statement arrives. Loading it was this month and only this
  // month: "yo no puedo volver atrás en la interfaz y cargar por mes,
  // solo cargo el mes que está."
  it('loads a month that already passed, and leaves this one alone', async () => {
    const it_ = await house()
    const onClose = vi.fn()

    open(it_, it_.visa, onClose)
    fireEvent.change(await screen.findByLabelText('De qué mes es el cierre'), {
      target: { value: '2026-08' },
    })
    fireEvent.change(await screen.findByLabelText('Qué día cerró el resumen'), {
      target: { value: '27' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => {
      expect(onClose).toHaveBeenCalled()
    })
    const cards = await listCards({
      db: it_.session.db,
      householdId: it_.household.id,
    })
    // August says the 27th and November has nothing of its own, so it
    // goes on using August's -- which is what carrying forward means.
    expect(cards[0]?.closings['2026-08']).toBe(27)
    expect(cards[0]?.closings['2026-11']).toBeUndefined()
    expect(closingDayFor(cards[0]?.closings ?? {}, '2026-11')).toBe(27)
  })

  it('offers the days that month has, not the ones this one has', async () => {
    const it_ = await house()
    open(it_, it_.visa)

    fireEvent.change(await screen.findByLabelText('De qué mes es el cierre'), {
      target: { value: '2026-02' },
    })
    const field = await screen.findByLabelText('Qué día cerró el resumen')
    const labels = [...field.querySelectorAll('option')].map(
      (option) => option.textContent,
    )
    expect(labels.at(-1)).toBe('28')
  })

  it('shows what is already loaded, month by month', async () => {
    const it_ = await house()
    await setCardClosingDay({
      db: it_.session.db,
      householdId: it_.household.id,
      cardId: it_.visa.id,
      day: 29,
      month: '2026-10',
    })
    const [card] = await listCards({
      db: it_.session.db,
      householdId: it_.household.id,
    })
    if (card === undefined) throw new Error('expected the card')

    open(it_, card)
    const loaded = (await screen.findByText('Los cierres cargados'))
      .parentElement
    expect(loaded).not.toBeNull()
    expect(loaded?.textContent).toMatch(/Octubre\b.*2026/)
    expect(loaded?.textContent).toMatch(/29/)
  })
})
