import { fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { listCategories } from '@/lib/expenses'
import { createPendiente, listPendientes } from '@/lib/pendientes'
import type { Pendiente } from '@/lib/pendientes'
import { createMemoryHouseholdsDb } from '@/test/memoryHouseholdsDb'
import { renderWithProviders } from '@/test/renderWithProviders'
import { TraerSheet } from './TraerSheet'
import type { BetaSession } from '../data'

const FLOR = 'flor'
// December, looking back at November.
const TODAY = new Date(2026, 11, 2, 12)
const DECEMBER = new Date(2026, 11, 1)

beforeEach(() => {
  vi.setSystemTime(TODAY)
})

async function house(): Promise<{
  readonly session: BetaSession
  readonly householdId: string
  readonly bill: (
    name: string,
    day: number,
    amount: number | null,
    recurring: boolean,
    month?: number,
  ) => Promise<Pendiente>
}> {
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
  const bill = async (
    name: string,
    day: number,
    amount: number | null,
    recurring: boolean,
    month = 10,
  ) =>
    createPendiente({
      db,
      householdId: household.id,
      categoryId: category.id,
      name,
      dueDate: new Date(2026, month, day, 12),
      expectedAmount: amount,
      recurring,
      autoDebit: false,
    })
  return {
    householdId: household.id,
    bill,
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
  onClose = vi.fn(),
): void {
  renderWithProviders(
    <TraerSheet
      open
      onClose={onClose}
      session={it_.session}
      monthStart={DECEMBER}
    />,
  )
}

describe('traer del mes pasado', () => {
  it('lists last month’s bills, the monthly ones first', async () => {
    const it_ = await house()
    await it_.bill('Swiss Medical', 14, 1_105_156.62, true)
    await it_.bill('Cotillón', 7, 26_300, false)

    open(it_)

    expect(
      await screen.findByRole('switch', { name: /Swiss Medical/ }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('switch', { name: /Cotillón/ }),
    ).toBeInTheDocument()
    // The monthly ones come ticked; a one-off is there to be ticked.
    expect(screen.getByRole('switch', { name: /Swiss Medical/ })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    expect(screen.getByRole('switch', { name: /Cotillón/ })).toHaveAttribute(
      'aria-checked',
      'false',
    )
  })

  it('brings the ticked ones into the month, due the same day', async () => {
    const it_ = await house()
    await it_.bill('Swiss Medical', 14, 1_105_156.62, true)

    open(it_)
    fireEvent.click(
      await screen.findByRole('button', { name: /Traer 1 servicio/ }),
    )

    await waitFor(async () => {
      const bills = await listPendientes({
        db: it_.session.db,
        householdId: it_.householdId,
      })
      const december = bills.filter(
        (one) => one.dueDate.getMonth() === 11 && one.name === 'Swiss Medical',
      )
      expect(december).toHaveLength(1)
      expect(december[0]?.dueDate.getDate()).toBe(14)
      expect(december[0]?.expectedAmount).toBe(1_105_156.62)
    })
  })

  it('leaves out the ones nobody ticked', async () => {
    const it_ = await house()
    await it_.bill('Swiss Medical', 14, 1_105_156.62, true)
    await it_.bill('Cotillón', 7, 26_300, false)

    open(it_)
    fireEvent.click(
      await screen.findByRole('button', { name: /Traer 1 servicio/ }),
    )

    await waitFor(async () => {
      const bills = await listPendientes({
        db: it_.session.db,
        householdId: it_.householdId,
      })
      expect(bills.filter((one) => one.dueDate.getMonth() === 11)).toHaveLength(
        1,
      )
    })
  })

  it('can untick one the app assumed repeats', async () => {
    const it_ = await house()
    await it_.bill('Swiss Medical', 14, 1_105_156.62, true)

    open(it_)
    fireEvent.click(
      await screen.findByRole('switch', { name: /Swiss Medical/ }),
    )

    expect(
      screen.getByRole('button', { name: /Elegí cuáles traer/ }),
    ).toBeDisabled()
  })

  it('will not bring one the month already has', async () => {
    const it_ = await house()
    await it_.bill('Swiss Medical', 14, 1_105_156.62, true)
    await it_.bill('Swiss Medical', 14, 1_105_156.62, true, 11)

    open(it_)

    const row = await screen.findByRole('switch', { name: /Swiss Medical/ })
    expect(row).toBeDisabled()
    expect(row).toHaveTextContent('Ya está en este mes')
    expect(
      screen.getByRole('button', { name: /Elegí cuáles traer/ }),
    ).toBeDisabled()
  })

  it('says so when last month has nothing', async () => {
    const it_ = await house()

    open(it_)

    expect(await screen.findByText(/No hay nada en noviembre/)).toBeInTheDocument()
  })
})
