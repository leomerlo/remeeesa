import { fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { listCategories } from '@/lib/expenses'
import { cuotasOf, resumenIdFor } from '@/lib/cards/cuotas'
import type { CardPurchase } from '@/lib/cards'
import { createMemoryHouseholdsDb } from '@/test/memoryHouseholdsDb'
import { renderWithProviders } from '@/test/renderWithProviders'
import { ReubicarSheet } from './ReubicarSheet'
import type { BetaSession } from '../data'

const FLOR = 'flor'
const TODAY = new Date(2026, 11, 2, 12)
// Bought on the day the card closed, so it belongs to the Resumen after
// the one the old code put it in.
const BOUGHT = new Date(2026, 10, 30, 12)

beforeEach(() => {
  vi.setSystemTime(TODAY)
})

// A household with one consumo whose cuotas were written a month early:
// the store holds them unshifted while the consumo reads as shifted, which
// is exactly the state the two broken write paths left behind. The store
// cannot produce it any more, so the consumo is reported as the broken
// document read -- everything else, the Resúmenes included, is the real
// in-memory database.
async function houseWithStrandedCuotas(cuotas = 1) {
  const db = createMemoryHouseholdsDb().asUser(FLOR)
  const { household } = await db.createHouseholdAndMembership({
    userId: FLOR,
    name: 'Casa Merlo',
    monthlyBudget: 500_000,
    displayName: 'Flor',
  })
  const categories = await listCategories({ db, householdId: household.id })
  const category = categories[0]
  if (category === undefined) throw new Error('expected a seeded category')

  const card = await db.createCard({
    householdId: household.id,
    name: 'Visa Flor',
    kind: 'credito',
    currency: 'ARS',
    brand: 'visa',
  })
  const purchase = await db.createCardPurchase({
    householdId: household.id,
    cardId: card.id,
    categoryId: category.id,
    resumenCategoryId: category.id,
    memberId: FLOR,
    authorDisplayName: 'Flor',
    name: 'Swiss Medical',
    total: 120000,
    cuotas,
    purchaseDate: BOUGHT,
    comments: '',
    currency: 'ARS',
    resumenShift: 0,
  })

  const repair = vi.fn(db.repairCardPurchasePlacement.bind(db))
  const session = {
    householdId: household.id,
    db: {
      ...db,
      // The consumo as the bug left it: saying it belongs a month later
      // than where its cuotas actually sit.
      getCardPurchases: async (input: {
        readonly householdId: string
        readonly purchaseIds: readonly string[]
      }) => {
        const found = await db.getCardPurchases(input)
        return found.map((one: CardPurchase | null) =>
          one === null ? null : { ...one, resumenShift: 1 },
        )
      },
      repairCardPurchasePlacement: repair,
    },
  } as unknown as BetaSession

  return { session, purchase, card, repair }
}

describe('ReubicarSheet', () => {
  it('names the consumo and the two months its cuotas move between', async () => {
    const { session } = await houseWithStrandedCuotas()
    renderWithProviders(
      <ReubicarSheet open onClose={() => undefined} session={session} />,
    )

    expect(await screen.findByText('Swiss Medical')).toBeInTheDocument()
    // Bought in November: the cuota sits in December's Resumen and belongs
    // in January's.
    expect(screen.getByText(/diciembre/i)).toBeInTheDocument()
    expect(screen.getByText(/enero/i)).toBeInTheDocument()
  })

  it('writes nothing until the button is pressed', async () => {
    const { session, repair } = await houseWithStrandedCuotas()
    renderWithProviders(
      <ReubicarSheet open onClose={() => undefined} session={session} />,
    )

    expect(await screen.findByText('Swiss Medical')).toBeInTheDocument()
    expect(repair).not.toHaveBeenCalled()
  })

  it('moves only what it listed, and says how many', async () => {
    const { session, purchase, card, repair } = await houseWithStrandedCuotas()
    renderWithProviders(
      <ReubicarSheet open onClose={() => undefined} session={session} />,
    )

    fireEvent.click(await screen.findByRole('button', { name: /Reacomodar 1/ }))

    await waitFor(() => {
      expect(repair).toHaveBeenCalledTimes(1)
    })
    expect(repair.mock.calls[0]?.[0]).toMatchObject({
      purchaseId: purchase.id,
      cardId: card.id,
      actualShift: 0,
    })
    expect(
      await screen.findByText(/se reacomodó 1 consumo/i),
    ).toBeInTheDocument()
  })

  it('says so when every consumo is already in the right month', async () => {
    const db = createMemoryHouseholdsDb().asUser(FLOR)
    const { household } = await db.createHouseholdAndMembership({
      userId: FLOR,
      name: 'Casa Merlo',
      monthlyBudget: 500_000,
      displayName: 'Flor',
    })
    const session = {
      householdId: household.id,
      db,
    } as unknown as BetaSession

    renderWithProviders(
      <ReubicarSheet open onClose={() => undefined} session={session} />,
    )

    expect(
      await screen.findByText(/están en el mes que corresponde/i),
    ).toBeInTheDocument()
  })

  it('lists every cuota month of a consumo in cuotas', async () => {
    const { session, purchase, card } = await houseWithStrandedCuotas(3)
    renderWithProviders(
      <ReubicarSheet open onClose={() => undefined} session={session} />,
    )

    expect(await screen.findByText('Swiss Medical')).toBeInTheDocument()
    expect(screen.getByText(/3 cuotas/)).toBeInTheDocument()
    // The three Resúmenes it currently sits in are real, so the scan had
    // something to read.
    const months = cuotasOf({
      total: 120000,
      cuotas: 3,
      purchaseDate: BOUGHT,
      resumenShift: 0,
    })
    expect(months).toHaveLength(3)
    expect(resumenIdFor(card.id, months[0]!.monthStart)).toContain(card.id)
    expect(purchase.cuotas).toBe(3)
  })
})
