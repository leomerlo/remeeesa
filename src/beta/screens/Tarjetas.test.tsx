import { fireEvent, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
import {
  createCard,
  createCardPurchase,
  markPendientePaidWithCard,
} from '@/lib/cards'
import type { CardCurrency, Currency } from '@/lib/money'
import { writeDolarBlueOverride } from '@/lib/dolarBlueOverride'
import { createMemoryHouseholdsDb } from '@/test/memoryHouseholdsDb'
import { renderWithProviders } from '@/test/renderWithProviders'
import { MonthProvider, useMonth } from '../MonthContext'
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
// the thing that made it. Twice in one afternoon it could not be done:
// "aaaah no encuentro ARBA", and then "lo que no encuentro es el ACA" --
// the line was right there on screen and finding its record meant
// guessing which screen and which month it had been loaded in.
describe('opening a line of a Resumen', () => {
  function Where(): ReactElement {
    const { pathname, search } = useLocation()
    const { monthStart } = useMonth()
    return (
      <>
        <span data-testid="at">{`${pathname}${search}`}</span>
        <span data-testid="mes">
          {`${String(monthStart.getFullYear())}-${String(monthStart.getMonth() + 1)}`}
        </span>
      </>
    )
  }

  async function houseWith(
    asServicio: boolean,
    dueDate = new Date(2026, 8, 20),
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
      currency: 'ARS',
    })
    if (asServicio) {
      const bill = await db.createPendiente({
        householdId: household.id,
        categoryId: casa.id,
        name: 'ACA',
        dueDate,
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

  function renderAt(session: BetaSession): void {
    renderWithProviders(
      <MemoryRouter>
        <MonthProvider>
          <Where />
          <Tarjetas session={session} />
        </MonthProvider>
      </MemoryRouter>,
    )
  }

  it('takes plain shopping to Gastos, on its card side', async () => {
    renderAt(await houseWith(false))

    fireEvent.click(await screen.findByRole('button', { name: /ACA/u }))

    expect(screen.getByTestId('at')).toHaveTextContent('/gastos?ver=tarjeta')
  })

  it('takes a cuenta paid with the card to Servicios instead', async () => {
    // The same line, to someone reading the Resumen. What tells them
    // apart is where the consumo came from, which is written on it.
    renderAt(await houseWith(true))

    fireEvent.click(await screen.findByRole('button', { name: /ACA/u }))

    expect(screen.getByTestId('at')).toHaveTextContent(
      '/servicios?ver=tarjetas',
    )
  })

  // The month comes along, or you land on the right screen looking at
  // the wrong thirty days. A servicio is filed under the month it fell
  // due, and the bank does not always charge it that month: hers fell
  // due in December and was charged on the 18th of November.
  it('jumps to the month the cuenta fell due, not the one it was charged', async () => {
    renderAt(await houseWith(true, new Date(2026, 7, 20)))
    expect(screen.getByTestId('mes')).toHaveTextContent('2026-9')

    fireEvent.click(await screen.findByRole('button', { name: /ACA/u }))

    expect(screen.getByTestId('mes')).toHaveTextContent('2026-8')
  })

  it('jumps to the month shopping was bought in', async () => {
    renderAt(await houseWith(false))

    fireEvent.click(await screen.findByRole('button', { name: /ACA/u }))

    expect(screen.getByTestId('mes')).toHaveTextContent('2026-9')
  })
})
