import { fireEvent, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import {
  createCard,
  createCardPurchase,
  markPendientePaidWithCard,
} from '@/lib/cards'
import type { CardCurrency, Currency } from '@/lib/money'
import { writeDolarBlueOverride } from '@/lib/dolarBlueOverride'
import { createMemoryHouseholdsDb } from '@/test/memoryHouseholdsDb'
import { renderWithProviders } from '@/test/renderWithProviders'
import { MonthProvider } from '../MonthContext'
import { Tarjetas } from './Tarjetas'
import type { BetaSession } from '../data'

const FLOR = 'flor'

async function house(
  cardCurrency: CardCurrency,
  purchases: readonly { readonly total: number; readonly currency: Currency }[],
): Promise<BetaSession> {
  const db = createMemoryHouseholdsDb().asUser(FLOR)
  const { household } = await db.createHouseholdAndMembership({
    userId: FLOR,
    name: 'Casa Merlo',
    monthlyBudget: 500_000,
    displayName: 'Flor',
  })
  const casa = await db.findOrCreateCategory({
    householdId: household.id,
    name: 'Casa',
  })
  const card = await createCard({
    db,
    householdId: household.id,
    name: 'Visa',
    currency: cardCurrency,
  })
  for (const { total, currency } of purchases) {
    await createCardPurchase({
      db,
      householdId: household.id,
      cardId: card.id,
      categoryId: casa.id,
      memberId: FLOR,
      authorDisplayName: 'Flor',
      name: `Compra en ${currency}`,
      total,
      cuotas: 1,
      purchaseDate: new Date(2026, 8, 5, 12),
      comments: '',
      currency,
    })
  }
  return {
    userId: FLOR,
    householdId: household.id,
    displayName: 'Flor',
    db,
    adopt: vi.fn(),
    rename: vi.fn(),
  }
}

function render(session: BetaSession): void {
  renderWithProviders(
    <MemoryRouter>
      <MonthProvider>
        <Tarjetas session={session} />
      </MonthProvider>
    </MemoryRouter>,
  )
}

function normalized(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/gu, ' ').trim()
}

describe('the hero of the cards screen, in pesos', () => {
  it('adds the dollars at the blue rate to the pesos', async () => {
    writeDolarBlueOverride(1600, 'venta')
    render(
      await house('BOTH', [
        { total: 50_000, currency: 'ARS' },
        { total: 10, currency: 'USD' },
      ]),
    )

    const line = await screen.findByText(/con el dólar blue a/u)
    expect(normalized(line.textContent)).toBe(
      'En pesos, $ 66.000 con el dólar blue a $1.600',
    )
  })

  it('says nothing when the resúmenes are all in pesos', async () => {
    writeDolarBlueOverride(1600, 'venta')
    render(await house('ARS', [{ total: 50_000, currency: 'ARS' }]))

    await screen.findByText('Los resúmenes de octubre', { exact: false })
    expect(screen.queryByText(/con el dólar blue a/u)).not.toBeInTheDocument()
  })

  it('says nothing while there is no rate to convert at', async () => {
    render(await house('USD', [{ total: 10, currency: 'USD' }]))

    await screen.findByText('Los resúmenes de octubre', { exact: false })
    expect(screen.queryByText(/con el dólar blue a/u)).not.toBeInTheDocument()
  })
})

// Reading a Resumen is checking it, and checking a line means getting to
// the record behind it. It could not be done: the line sat there and
// finding it meant guessing which screen it had been loaded in and which
// month it was filed under. Twice in one afternoon -- "aaaah no
// encuentro ARBA", and then "lo que no encuentro es el ACA".
//
// Going to that screen was tried first and was no use: "no me sirve de
// nada eso, porque no lo filtra y además para qué me quiero ir de ahí".
// The form opens over the Resumen instead.
describe('opening a line of a Resumen', () => {
  async function houseWith(asServicio: boolean): Promise<BetaSession> {
    const db = createMemoryHouseholdsDb().asUser(FLOR)
    const { household } = await db.createHouseholdAndMembership({
      userId: FLOR,
      name: 'Casa Merlo',
      monthlyBudget: 500_000,
      displayName: 'Flor',
    })
    const casa = await db.findOrCreateCategory({
      householdId: household.id,
      name: 'Casa',
    })
    const card = await createCard({
      db,
      householdId: household.id,
      name: 'Visa',
      currency: 'ARS',
    })
    if (asServicio) {
      const bill = await db.createPendiente({
        householdId: household.id,
        categoryId: casa.id,
        name: 'ACA',
        dueDate: new Date(2026, 8, 20),
        expectedAmount: 91_900,
        recurring: true,
        autoDebit: false,
        paymentMethodId: card.id,
        currency: 'ARS',
      })
      await markPendientePaidWithCard({
        db,
        householdId: household.id,
        pendienteId: bill.id,
        cardId: card.id,
        memberId: FLOR,
        authorDisplayName: 'Flor',
        finalAmount: 91_900,
        cuotas: 1,
        paymentDate: new Date(2026, 8, 5, 12),
        currency: 'ARS',
      })
    } else {
      await createCardPurchase({
        db,
        householdId: household.id,
        cardId: card.id,
        categoryId: casa.id,
        memberId: FLOR,
        authorDisplayName: 'Flor',
        name: 'ACA',
        total: 91_900,
        cuotas: 1,
        purchaseDate: new Date(2026, 8, 5, 12),
        comments: '',
        currency: 'ARS',
      })
    }
    return {
      userId: FLOR,
      householdId: household.id,
      displayName: 'Flor',
      db,
      adopt: vi.fn(),
      rename: vi.fn(),
    }
  }

  it('opens the form over the Resumen, without leaving it', async () => {
    render(await houseWith(false))

    fireEvent.click(await screen.findByRole('button', { name: /ACA/u }))

    // The form is open, filled with the line that was tapped.
    expect(await screen.findByDisplayValue('ACA')).toBeInTheDocument()
    expect(screen.getByLabelText('Cuánto')).toHaveValue('91.900')
    // And the Resumen is still behind it.
    expect(screen.getByText(/Resumen de octubre/u)).toBeInTheDocument()
  })

  it('opens a cuenta paid with the card the same way', async () => {
    // The same line, to someone reading the Resumen, and the same form:
    // a consumo is a gasto that has not happened to the month yet.
    render(await houseWith(true))

    fireEvent.click(await screen.findByRole('button', { name: /ACA/u }))

    expect(await screen.findByDisplayValue('ACA')).toBeInTheDocument()
  })
})
